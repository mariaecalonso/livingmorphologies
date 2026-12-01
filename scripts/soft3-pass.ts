/**
 * Composition pass v2. Large folds stay; small bumps go; grain is smoothed.
 * Usage: npx tsx scripts/soft3-pass.ts
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { blurField, gridFor, maskFromField, rasterizeSolids, signedDistance } from "../lib/interpretation/reformation/volume";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "S2g-fuse");
const PRIOR = path.join(BLOCK, "S2g");
const OUT = path.join(BLOCK, "S2g-fuse-soft3");
const VOXEL = 0.5;
const OPENING = 3;
const ORDER = ["02", "10", "06", "03", "01", "04", "05", "07", "08", "09"];
const COS40 = Math.cos(40 * Math.PI / 180);

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Grid = ReturnType<typeof gridFor>;
type Segment = { ax: number; ay: number; az: number; bx: number; by: number; bz: number };

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function writeObj(file: string, mesh: Mesh) {
  const lines: string[] = [];
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) lines.push(`v ${p[i]} ${p[i + 1]} ${p[i + 2]}`);
  const idx = mesh.indices;
  for (let i = 0; i < idx.length; i += 3) lines.push(`f ${idx[i] + 1} ${idx[i + 1] + 1} ${idx[i + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function boundsOf(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]); minY = Math.min(minY, p[i + 1]); minZ = Math.min(minZ, p[i + 2]);
    maxX = Math.max(maxX, p[i]); maxY = Math.max(maxY, p[i + 1]); maxZ = Math.max(maxZ, p[i + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function volumeOf(mesh: Mesh) {
  const p = mesh.positions;
  const idx = mesh.indices;
  let sum = 0;
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face] * 3, b = idx[face + 1] * 3, c = idx[face + 2] * 3;
    sum += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]);
    sum += p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]);
    sum += p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return Math.abs(sum) / 6;
}

function weld(mesh: Mesh): Mesh {
  const map = new Map<string, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  const p = mesh.positions;
  for (let corner = 0; corner < mesh.indices.length; corner += 1) {
    const vertex = mesh.indices[corner];
    const key = `${p[vertex * 3].toFixed(3)}:${p[vertex * 3 + 1].toFixed(3)}:${p[vertex * 3 + 2].toFixed(3)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      map.set(key, id);
      positions.push(p[vertex * 3], p[vertex * 3 + 1], p[vertex * 3 + 2]);
    }
    indices.push(id);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function isManifold(indices: Uint32Array) {
  const edges = new Map<string, number>();
  for (let face = 0; face < indices.length; face += 3) {
    const corners = [indices[face], indices[face + 1], indices[face + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge], b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  for (const count of edges.values()) if (count !== 2) return false;
  return indices.length > 0;
}

function evenOdd(rings: number[][][], x: number, z: number) {
  let inside = false;
  for (const ring of rings) {
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
      const ax = ring[index][0], az = ring[index][1], bx = ring[previous][0], bz = ring[previous][1];
      if ((az > z) !== (bz > z) && x < ((bx - ax) * (z - az)) / (bz - az + 1e-12) + ax) inside = !inside;
    }
  }
  return inside;
}

function nearestBoundary(rings: number[][][], x: number, z: number) {
  let best = Infinity;
  for (const ring of rings) {
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
      const ax = ring[previous][0], az = ring[previous][1], bx = ring[index][0], bz = ring[index][1];
      const dx = bx - ax, dz = bz - az;
      const length = dx * dx + dz * dz;
      const t = length < 1e-8 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / length));
      best = Math.min(best, Math.hypot(x - (ax + dx * t), z - (az + dz * t)));
    }
  }
  return best;
}

function faceTags(mesh: Mesh, stored: Uint8Array | null, rings: number[][][]) {
  if (stored && stored.length === mesh.indices.length / 3) return stored;
  const sides = new Uint8Array(mesh.indices.length / 3);
  const p = mesh.positions;
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ia = mesh.indices[triangle] * 3, ib = mesh.indices[triangle + 1] * 3, ic = mesh.indices[triangle + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const horizontal = Math.hypot(nx, nz);
    const cx0 = (ax + bx + cx) / 3, cz0 = (az + bz + cz) / 3;
    let out = false;
    if (horizontal > 1e-4 && Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1) < 0.75) {
      const ox = cx0 + (nx / horizontal) * 2, oz = cz0 + (nz / horizontal) * 2;
      const here = evenOdd(rings, cx0, cz0);
      const ahead = evenOdd(rings, ox, oz);
      out = (here && !ahead) || (!here && !ahead && nearestBoundary(rings, ox, oz) >= nearestBoundary(rings, cx0, cz0));
    }
    if (out) sides[triangle / 3] = 1;
  }
  return sides;
}

function stamp(mesh: Mesh, faces: number[] | null, grid: Grid) {
  const shell = new Uint8Array(grid.cells.length);
  const { positions, indices } = mesh;
  const { nx, ny, voxel, originX, originY, originZ } = grid;
  const list = faces ?? Array.from({ length: indices.length / 3 }, (_, face) => face);
  for (const face of list) {
    const a = indices[face * 3] * 3, b = indices[face * 3 + 1] * 3, c = indices[face * 3 + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx0 = aby * acz - abz * acy, ny0 = abz * acx - abx * acz, nz0 = abx * acy - aby * acx;
    const nlen = Math.hypot(nx0, ny0, nz0) || 1;
    const px = nx0 / nlen, py = ny0 / nlen, pz = nz0 / nlen;
    const minX = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / voxel) - 1);
    const maxX = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / voxel) + 1);
    const minY = Math.max(0, Math.floor((Math.min(ay, by, cy) - originY) / voxel) - 1);
    const maxY = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - originY) / voxel) + 1);
    const minZ = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / voxel) - 1);
    const maxZ = Math.min(grid.nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / voxel) + 1);
    for (let z = minZ; z <= maxZ; z += 1) for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
      const qx = originX + (x + 0.5) * voxel, qy = originY + (y + 0.5) * voxel, qz = originZ + (z + 0.5) * voxel;
      const vx = qx - ax, vy = qy - ay, vz = qz - az;
      if (Math.abs(px * vx + py * vy + pz * vz) > voxel) continue;
      const d00 = abx * abx + aby * aby + abz * abz;
      const d01 = abx * acx + aby * acy + abz * acz;
      const d11 = acx * acx + acy * acy + acz * acz;
      const d20 = vx * abx + vy * aby + vz * abz;
      const d21 = vx * acx + vy * acy + vz * acz;
      const denom = d00 * d11 - d01 * d01 || 1;
      const v = (d11 * d20 - d01 * d21) / denom;
      const w = (d00 * d21 - d01 * d20) / denom;
      if (v < -0.15 || w < -0.15 || v + w > 1.15) continue;
      shell[x + nx * (y + ny * z)] = 1;
    }
  }
  return shell;
}

function nearShell(shell: Uint8Array, grid: Grid, feet: number) {
  const sdf = signedDistance(shell, grid.nx, grid.ny, grid.nz, grid.voxel);
  const near = new Uint8Array(shell.length);
  for (let i = 0; i < shell.length; i += 1) if (sdf[i] >= -feet) near[i] = 1;
  return near;
}

function indexOf(grid: Grid, x: number, y: number, z: number) {
  return x + grid.nx * (y + grid.ny * z);
}

function countPieces(solid: Uint8Array, grid: Grid) {
  const seen = new Uint8Array(solid.length);
  let pieces = 0;
  const { nx, ny, nz } = grid;
  for (let start = 0; start < solid.length; start += 1) {
    if (!solid[start] || seen[start]) continue;
    pieces += 1;
    const queue = [start];
    seen[start] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      const at = queue[head];
      const x = at % nx, y = Math.floor(at / nx) % ny, z = Math.floor(at / (nx * ny));
      const next = [x > 0 ? at - 1 : -1, x + 1 < nx ? at + 1 : -1, y > 0 ? at - nx : -1, y + 1 < ny ? at + nx : -1, z > 0 ? at - nx * ny : -1, z + 1 < nz ? at + nx * ny : -1];
      for (const neighbor of next) {
        if (neighbor < 0 || seen[neighbor] || !solid[neighbor]) continue;
        seen[neighbor] = 1;
        queue.push(neighbor);
      }
    }
  }
  return pieces;
}

function countHoles(solid: Uint8Array, grid: Grid) {
  const seen = new Uint8Array(solid.length);
  const { nx, ny, nz } = grid;
  const queue: number[] = [];
  const push = (at: number) => {
    if (seen[at] || solid[at]) return;
    seen[at] = 1;
    queue.push(at);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) { push(indexOf(grid, 0, y, z)); push(indexOf(grid, nx - 1, y, z)); }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) { push(indexOf(grid, x, 0, z)); push(indexOf(grid, x, ny - 1, z)); }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) { push(indexOf(grid, x, y, 0)); push(indexOf(grid, x, y, nz - 1)); }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head];
    const x = at % nx, y = Math.floor(at / nx) % ny, z = Math.floor(at / (nx * ny));
    const next = [x > 0 ? at - 1 : -1, x + 1 < nx ? at + 1 : -1, y > 0 ? at - nx : -1, y + 1 < ny ? at + nx : -1, z > 0 ? at - nx * ny : -1, z + 1 < nz ? at + nx * ny : -1];
    for (const neighbor of next) if (neighbor >= 0) push(neighbor);
  }
  let holes = 0;
  for (let start = 0; start < solid.length; start += 1) {
    if (solid[start] || seen[start]) continue;
    holes += 1;
    const hole = [start];
    seen[start] = 1;
    for (let head = 0; head < hole.length; head += 1) {
      const at = hole[head];
      const x = at % nx, y = Math.floor(at / nx) % ny, z = Math.floor(at / (nx * ny));
      const next = [x > 0 ? at - 1 : -1, x + 1 < nx ? at + 1 : -1, y > 0 ? at - nx : -1, y + 1 < ny ? at + nx : -1, z > 0 ? at - nx * ny : -1, z + 1 < nz ? at + nx * ny : -1];
      for (const neighbor of next) {
        if (neighbor < 0 || seen[neighbor] || solid[neighbor]) continue;
        seen[neighbor] = 1;
        hole.push(neighbor);
      }
    }
  }
  return holes;
}

function clustersOf(removed: Uint8Array, grid: Grid) {
  const seen = new Uint8Array(removed.length);
  const groups: number[][] = [];
  const { nx, ny, nz } = grid;
  for (let start = 0; start < removed.length; start += 1) {
    if (!removed[start] || seen[start]) continue;
    const group: number[] = [];
    const queue = [start];
    seen[start] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      const at = queue[head];
      group.push(at);
      const x = at % nx, y = Math.floor(at / nx) % ny, z = Math.floor(at / (nx * ny));
      const next = [x > 0 ? at - 1 : -1, x + 1 < nx ? at + 1 : -1, y > 0 ? at - nx : -1, y + 1 < ny ? at + nx : -1, z > 0 ? at - nx * ny : -1, z + 1 < nz ? at + nx * ny : -1];
      for (const neighbor of next) {
        if (neighbor < 0 || seen[neighbor] || !removed[neighbor]) continue;
        seen[neighbor] = 1;
        queue.push(neighbor);
      }
    }
    groups.push(group);
  }
  return groups;
}

function pathMask(grid: Grid, paths: { points: { x: number; z: number }[]; width?: number }[]) {
  const mask = new Uint8Array(grid.nx * grid.nz);
  const { nx, nz, originX, originZ, voxel } = grid;
  for (const route of paths) {
    const radius = (route.width ?? 8) / 2;
    for (let segment = 0; segment < route.points.length - 1; segment += 1) {
      const a = route.points[segment], b = route.points[segment + 1];
      const minX = Math.max(0, Math.floor((Math.min(a.x, b.x) - radius - originX) / voxel));
      const maxX = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x) + radius - originX) / voxel));
      const minZ = Math.max(0, Math.floor((Math.min(a.z, b.z) - radius - originZ) / voxel));
      const maxZ = Math.min(nz - 1, Math.floor((Math.max(a.z, b.z) + radius - originZ) / voxel));
      const abx = b.x - a.x, abz = b.z - a.z, ab = abx * abx + abz * abz || 1;
      for (let z = minZ; z <= maxZ; z += 1) for (let x = minX; x <= maxX; x += 1) {
        const px = originX + (x + 0.5) * voxel, pz = originZ + (z + 0.5) * voxel;
        const t = Math.max(0, Math.min(1, ((px - a.x) * abx + (pz - a.z) * abz) / ab));
        if (Math.hypot(px - (a.x + abx * t), pz - (a.z + abz * t)) <= radius + voxel) mask[x + nx * z] = 1;
      }
    }
  }
  return mask;
}

function sampleField(field: Float32Array, grid: Grid, x: number, y: number, z: number) {
  const fx = (x - grid.originX) / grid.voxel - 0.5;
  const fy = (y - grid.originY) / grid.voxel - 0.5;
  const fz = (z - grid.originZ) / grid.voxel - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
  const tx = fx - x0, ty = fy - y0, tz = fz - z0;
  const at = (ix: number, iy: number, iz: number) => field[Math.min(grid.nx - 1, Math.max(0, ix)) + grid.nx * (Math.min(grid.ny - 1, Math.max(0, iy)) + grid.ny * Math.min(grid.nz - 1, Math.max(0, iz)))];
  const c00 = at(x0, y0, z0) * (1 - tx) + at(x0 + 1, y0, z0) * tx;
  const c10 = at(x0, y0 + 1, z0) * (1 - tx) + at(x0 + 1, y0 + 1, z0) * tx;
  const c01 = at(x0, y0, z0 + 1) * (1 - tx) + at(x0 + 1, y0, z0 + 1) * tx;
  const c11 = at(x0, y0 + 1, z0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1, z0 + 1) * tx;
  return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
}

function faceRecords(mesh: Mesh) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const faces = idx.length / 3;
  const normals = new Float32Array(faces * 3);
  const edges = new Map<string, { a: number; b: number; faces: number[]; length: number }>();
  for (let face = 0; face < faces; face += 1) {
    const a = idx[face * 3], b = idx[face * 3 + 1], c = idx[face * 3 + 2];
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[face * 3] = nx / length; normals[face * 3 + 1] = ny / length; normals[face * 3 + 2] = nz / length;
    const corners = [a, b, c];
    for (let edge = 0; edge < 3; edge += 1) {
      const u = corners[edge], v = corners[(edge + 1) % 3];
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      const found = edges.get(key);
      if (found) found.faces.push(face);
      else edges.set(key, { a: u, b: v, faces: [face], length: Math.hypot(p[u * 3] - p[v * 3], p[u * 3 + 1] - p[v * 3 + 1], p[u * 3 + 2] - p[v * 3 + 2]) });
    }
  }
  return { normals, edges };
}

function designCreases(mesh: Mesh) {
  const { normals, edges } = faceRecords(mesh);
  const sharp: { a: number; b: number; length: number }[] = [];
  const boundary: { a: number; b: number; length: number }[] = [];
  let sharpEdges = 0;
  for (const edge of edges.values()) {
    if (edge.faces.length === 1) boundary.push(edge);
    if (edge.faces.length !== 2) continue;
    const n0 = edge.faces[0] * 3, n1 = edge.faces[1] * 3;
    const dot = normals[n0] * normals[n1] + normals[n0 + 1] * normals[n1 + 1] + normals[n0 + 2] * normals[n1 + 2];
    if (dot < COS40) {
      sharpEdges += 1;
      sharp.push(edge);
    }
  }
  const used = new Uint8Array(sharp.length);
  const touch = new Map<number, number[]>();
  sharp.forEach((edge, index) => {
    for (const vertex of [edge.a, edge.b]) {
      const list = touch.get(vertex);
      if (list) list.push(index);
      else touch.set(vertex, [index]);
    }
  });
  const kept: Segment[] = [];
  let length = 0;
  for (let start = 0; start < sharp.length; start += 1) {
    if (used[start]) continue;
    const run = [start];
    used[start] = 1;
    for (let head = 0; head < run.length; head += 1) {
      const edge = sharp[run[head]];
      for (const vertex of [edge.a, edge.b]) {
        for (const other of touch.get(vertex) ?? []) {
          if (used[other]) continue;
          used[other] = 1;
          run.push(other);
        }
      }
    }
    const runLength = run.reduce((sum, index) => sum + sharp[index].length, 0);
    if (runLength < 5) continue;
    length += runLength;
    const p = mesh.positions;
    for (const index of run) {
      const edge = sharp[index];
      kept.push({ ax: p[edge.a * 3], ay: p[edge.a * 3 + 1], az: p[edge.a * 3 + 2], bx: p[edge.b * 3], by: p[edge.b * 3 + 1], bz: p[edge.b * 3 + 2] });
    }
  }
  const p = mesh.positions;
  for (const edge of boundary) {
    length += edge.length;
    kept.push({ ax: p[edge.a * 3], ay: p[edge.a * 3 + 1], az: p[edge.a * 3 + 2], bx: p[edge.b * 3], by: p[edge.b * 3 + 1], bz: p[edge.b * 3 + 2] });
  }
  return { segments: kept, length, sharpShare: edges.size ? sharpEdges / edges.size : 0, edges: edges.size };
}

function segmentBins(segments: Segment[]) {
  const bins = new Map<string, number[]>();
  const add = (key: string, index: number) => {
    const list = bins.get(key);
    if (list) list.push(index);
    else bins.set(key, [index]);
  };
  segments.forEach((segment, index) => {
    const minX = Math.floor(Math.min(segment.ax, segment.bx) / 2) - 1;
    const maxX = Math.floor(Math.max(segment.ax, segment.bx) / 2) + 1;
    const minY = Math.floor(Math.min(segment.ay, segment.by) / 2) - 1;
    const maxY = Math.floor(Math.max(segment.ay, segment.by) / 2) + 1;
    const minZ = Math.floor(Math.min(segment.az, segment.bz) / 2) - 1;
    const maxZ = Math.floor(Math.max(segment.az, segment.bz) / 2) + 1;
    for (let z = minZ; z <= maxZ; z += 1) for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) add(`${x}:${y}:${z}`, index);
  });
  return bins;
}

function nearSegment(segments: Segment[], bins: Map<string, number[]>, x: number, y: number, z: number, radius: number) {
  const key = `${Math.floor(x / 2)}:${Math.floor(y / 2)}:${Math.floor(z / 2)}`;
  const list = bins.get(key);
  if (!list) return false;
  const radiusSq = radius * radius;
  for (const index of list) {
    const segment = segments[index];
    const dx = segment.bx - segment.ax, dy = segment.by - segment.ay, dz = segment.bz - segment.az;
    const length = dx * dx + dy * dy + dz * dz;
    const t = length < 1e-8 ? 0 : Math.max(0, Math.min(1, ((x - segment.ax) * dx + (y - segment.ay) * dy + (z - segment.az) * dz) / length));
    const qx = segment.ax + dx * t - x, qy = segment.ay + dy * t - y, qz = segment.az + dz * t - z;
    if (qx * qx + qy * qy + qz * qz <= radiusSq) return true;
  }
  return false;
}

function vertexNormals(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const normals = new Float32Array(count * 3);
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face], b = idx[face + 1], c = idx[face + 2];
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const vertex of [a, b, c]) {
      normals[vertex * 3] += nx; normals[vertex * 3 + 1] += ny; normals[vertex * 3 + 2] += nz;
    }
  }
  for (let vertex = 0; vertex < count; vertex += 1) {
    const length = Math.hypot(normals[vertex * 3], normals[vertex * 3 + 1], normals[vertex * 3 + 2]) || 1;
    normals[vertex * 3] /= length; normals[vertex * 3 + 1] /= length; normals[vertex * 3 + 2] /= length;
  }
  return normals;
}

function neighborsOf(indices: Uint32Array, count: number) {
  const ring: number[][] = Array.from({ length: count }, () => []);
  const seen = new Set<string>();
  for (let face = 0; face < indices.length; face += 3) {
    const corners = [indices[face], indices[face + 1], indices[face + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge], b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ring[a].push(b); ring[b].push(a);
    }
  }
  return ring;
}

function bilateral(mesh: Mesh, free: Uint8Array) {
  const count = mesh.positions.length / 3;
  const ring = neighborsOf(mesh.indices, count);
  const sigmaS = 0.85;
  const sigmaR = 0.4;
  for (let step = 0; step < 5; step += 1) {
    const normals = vertexNormals(mesh);
    const next = Float32Array.from(mesh.positions);
    const p = mesh.positions;
    for (let vertex = 0; vertex < count; vertex += 1) {
      if (!free[vertex] || !ring[vertex].length) continue;
      const base = vertex * 3;
      const px = p[base], py = p[base + 1], pz = p[base + 2];
      const nx = normals[base], ny = normals[base + 1], nz = normals[base + 2];
      let weight = 0, along = 0;
      for (const other of ring[vertex]) {
        const qx = p[other * 3] - px, qy = p[other * 3 + 1] - py, qz = p[other * 3 + 2] - pz;
        const offset = qx * nx + qy * ny + qz * nz;
        const align = nx * normals[other * 3] + ny * normals[other * 3 + 1] + nz * normals[other * 3 + 2];
        if (align < 0.35) continue;
        const spatial = Math.exp(-(qx * qx + qy * qy + qz * qz) / (2 * sigmaS * sigmaS));
        const range = Math.exp(-(offset * offset) / (2 * sigmaR * sigmaR));
        const edge = Math.hypot(qx, qy, qz);
        const guideSigma = edge < 0.8 ? 0.55 : 0.12;
        const guide = Math.exp(-((1 - align) * (1 - align)) / (2 * guideSigma * guideSigma));
        const w = spatial * range * guide;
        weight += w;
        along += w * offset;
      }
      if (weight < 1e-5) continue;
      const move = Math.max(-0.3, Math.min(0.3, along / weight));
      next[base] = px + nx * move;
      next[base + 1] = py + ny * move;
      next[base + 2] = pz + nz * move;
    }
    mesh.positions.set(next);
  }
}

function taubinAway(mesh: Mesh, weight: Float32Array, sourceVolume: number) {
  const count = mesh.positions.length / 3;
  const ring = neighborsOf(mesh.indices, count);
  let applied = 0;
  const diffuse = (factor: number) => {
    const p = mesh.positions;
    const next = new Float32Array(p.length);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const base = vertex * 3;
      const w = weight[vertex];
      if (w <= 0 || !ring[vertex].length) {
        next[base] = p[base]; next[base + 1] = p[base + 1]; next[base + 2] = p[base + 2];
        continue;
      }
      let sx = 0, sy = 0, sz = 0;
      for (const other of ring[vertex]) {
        sx += p[other * 3]; sy += p[other * 3 + 1]; sz += p[other * 3 + 2];
      }
      const n = ring[vertex].length;
      next[base] = p[base] + w * factor * (sx / n - p[base]);
      next[base + 1] = p[base + 1] + w * factor * (sy / n - p[base + 1]);
      next[base + 2] = p[base + 2] + w * factor * (sz / n - p[base + 2]);
    }
    p.set(next);
  };
  for (let step = 0; step < 15; step += 1) {
    const snapshot = Float32Array.from(mesh.positions);
    diffuse(0.5);
    diffuse(-0.53);
    const volume = volumeOf(mesh);
    if (sourceVolume > 0 && Math.abs(volume - sourceVolume) / sourceVolume > 0.03) {
      mesh.positions.set(snapshot);
      break;
    }
    applied += 1;
  }
  return applied;
}

function heldDistance(mesh: Mesh, held: Uint8Array) {
  const bins = new Map<string, number[]>();
  const p = mesh.positions;
  for (let vertex = 0; vertex < held.length; vertex += 1) {
    if (!held[vertex]) continue;
    const key = `${Math.floor(p[vertex * 3])}:${Math.floor(p[vertex * 3 + 1])}:${Math.floor(p[vertex * 3 + 2])}`;
    const list = bins.get(key);
    if (list) list.push(vertex);
    else bins.set(key, [vertex]);
  }
  const distance = new Float32Array(held.length);
  distance.fill(99);
  for (let vertex = 0; vertex < held.length; vertex += 1) {
    if (held[vertex]) {
      distance[vertex] = 0;
      continue;
    }
    const x = p[vertex * 3], y = p[vertex * 3 + 1], z = p[vertex * 3 + 2];
    let best = 99;
    for (let dz = -2; dz <= 2 && best > 1.5; dz += 1) for (let dy = -2; dy <= 2 && best > 1.5; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = bins.get(`${Math.floor(x) + dx}:${Math.floor(y) + dy}:${Math.floor(z) + dz}`);
      if (!list) continue;
      for (const other of list) {
        best = Math.min(best, Math.hypot(x - p[other * 3], y - p[other * 3 + 1], z - p[other * 3 + 2]));
      }
    }
    distance[vertex] = best;
  }
  return distance;
}

function stairShare(mesh: Mesh) {
  const normals = vertexNormals(mesh);
  const ring = neighborsOf(mesh.indices, mesh.positions.length / 3);
  const limit = Math.cos(30 * Math.PI / 180);
  let turned = 0, used = 0;
  for (let vertex = 0; vertex < ring.length; vertex += 1) {
    if (!ring[vertex].length) continue;
    used += 1;
    for (const other of ring[vertex]) {
      if (normals[vertex * 3] * normals[other * 3] + normals[vertex * 3 + 1] * normals[other * 3 + 1] + normals[vertex * 3 + 2] * normals[other * 3 + 2] < limit) {
        turned += 1;
        break;
      }
    }
  }
  return used ? turned / used : 0;
}

function sharpShare(mesh: Mesh) {
  const { normals, edges } = faceRecords(mesh);
  let sharp = 0;
  for (const edge of edges.values()) {
    if (edge.faces.length !== 2) continue;
    const n0 = edge.faces[0] * 3, n1 = edge.faces[1] * 3;
    const dot = normals[n0] * normals[n1] + normals[n0 + 1] * normals[n1 + 1] + normals[n0 + 2] * normals[n1 + 2];
    if (dot < COS40) sharp += 1;
  }
  return edges.size ? sharp / edges.size : 0;
}

function decimate(mesh: Mesh, locked: Uint8Array, targetFaces: number) {
  const indices = mesh.indices;
  const positions = mesh.positions;
  const faceCount = indices.length / 3;
  const vcount = positions.length / 3;
  const faces: number[][] = [];
  const alive = new Uint8Array(faceCount);
  const incident: number[][] = Array.from({ length: vcount }, () => []);
  for (let face = 0; face < faceCount; face += 1) {
    alive[face] = 1;
    const tri = [indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]];
    faces.push(tri);
    incident[tri[0]].push(face); incident[tri[1]].push(face); incident[tri[2]].push(face);
  }
  const planeOf = (face: number) => {
    const tri = faces[face];
    const a = tri[0] * 3, b = tri[1] * 3, c = tri[2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length; ny /= length; nz /= length;
    return { nx, ny, nz, d: nx * positions[a] + ny * positions[a + 1] + nz * positions[a + 2] };
  };
  const within = (vertex: number, x: number, y: number, z: number) => {
    for (const face of incident[vertex]) {
      if (!alive[face]) continue;
      const plane = planeOf(face);
      if (Math.abs(plane.nx * x + plane.ny * y + plane.nz * z - plane.d) > 0.15) return false;
    }
    return true;
  };
  const neighborSet = (vertex: number) => {
    const set = new Set<number>();
    for (const face of incident[vertex]) {
      if (!alive[face]) continue;
      for (const other of faces[face]) if (other !== vertex) set.add(other);
    }
    return set;
  };
  let current = faceCount;
  const collapse = (remove: number, keep: number) => {
    if (locked[remove] || remove === keep) return false;
    const x = positions[keep * 3], y = positions[keep * 3 + 1], z = positions[keep * 3 + 2];
    if (!within(remove, x, y, z) || !within(keep, x, y, z)) return false;
    const edgeFaces: number[] = [];
    for (const face of incident[remove]) {
      if (!alive[face]) continue;
      const tri = faces[face];
      if (tri[0] === keep || tri[1] === keep || tri[2] === keep) edgeFaces.push(face);
    }
    if (edgeFaces.length < 1 || edgeFaces.length > 2) return false;
    const around = neighborSet(remove);
    const keepNeighbors = neighborSet(keep);
    let apex = 0;
    for (const vertex of around) if (vertex !== keep && keepNeighbors.has(vertex)) apex += 1;
    if (apex !== edgeFaces.length) return false;
    for (const face of incident[remove]) {
      if (!alive[face] || edgeFaces.includes(face)) continue;
      const next = faces[face].map((vertex) => (vertex === remove ? keep : vertex));
      if (new Set(next).size < 3) continue;
      for (const other of incident[keep]) {
        if (!alive[other]) continue;
        const tri = faces[other];
        if (tri.includes(next[0]) && tri.includes(next[1]) && tri.includes(next[2])) return false;
      }
    }
    for (const face of edgeFaces) alive[face] = 0;
    current -= edgeFaces.length;
    for (const face of incident[remove]) {
      if (!alive[face]) continue;
      const tri = faces[face];
      for (let corner = 0; corner < 3; corner += 1) if (tri[corner] === remove) tri[corner] = keep;
      if (new Set(tri).size < 3) {
        alive[face] = 0;
        current -= 1;
        continue;
      }
      incident[keep].push(face);
    }
    incident[remove] = [];
    return true;
  };
  for (let pass = 0; pass < 20 && current > targetFaces; pass += 1) {
    const used = new Uint8Array(vcount);
    let removed = 0;
    for (let face = 0; face < faceCount && current > targetFaces; face += 1) {
      if (!alive[face]) continue;
      const tri = faces[face];
      let bestLength = Infinity, bestRemove = -1, bestKeep = -1;
      for (let edge = 0; edge < 3; edge += 1) {
        const a = tri[edge], b = tri[(edge + 1) % 3];
        if (used[a] || used[b] || (locked[a] && locked[b])) continue;
        const length = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
        if (length < bestLength) {
          bestLength = length; bestRemove = locked[b] ? a : b; bestKeep = bestRemove === b ? a : b;
        }
      }
      if (bestRemove < 0 || locked[bestRemove]) continue;
      if (!collapse(bestRemove, bestKeep)) {
        if (locked[bestKeep] || !collapse(bestKeep, bestRemove)) continue;
        used[bestKeep] = 1; used[bestRemove] = 1; removed += 1;
        continue;
      }
      used[bestRemove] = 1; used[bestKeep] = 1; removed += 1;
    }
    if (!removed) break;
  }
  const out: number[] = [];
  for (let face = 0; face < faceCount; face += 1) if (alive[face]) out.push(faces[face][0], faces[face][1], faces[face][2]);
  return { indices: Uint32Array.from(out), faces: out.length / 3 };
}

function atVoxel(grid: Grid, x: number, y: number, z: number) {
  const ix = Math.floor((x - grid.originX) / grid.voxel);
  const iy = Math.floor((y - grid.originY) / grid.voxel);
  const iz = Math.floor((z - grid.originZ) / grid.voxel);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return -1;
  return indexOf(grid, ix, iy, iz);
}

function late() {
  const now = new Date();
  return now.getHours() > 17 || (now.getHours() === 17 && now.getMinutes() >= 40);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (existsSync(path.join(SOURCE, "floor.obj"))) copyFileSync(path.join(SOURCE, "floor.obj"), path.join(OUT, "floor.obj"));
  if (existsSync(path.join(SOURCE, "components.json"))) copyFileSync(path.join(SOURCE, "components.json"), path.join(OUT, "components.json"));
  const sides = JSON.parse(readFileSync(path.join(SOURCE, "face-sides.json"), "utf8")) as { components: Record<string, { encoding: string }> };
  const paths = (JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "circulation-paths.json"), "utf8")) as { paths: { points: { x: number; z: number }[]; width?: number }[] }).paths;
  const rings = (JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: number[][][] }).rings;
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const reportPath = path.join(OUT, "soft3-report.json");
  const rows: Record<string, unknown>[] = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : [];
  const done = new Set(rows.map((row) => String(row.component)));
  const only = process.env.ONLY?.split(",").map((item) => item.trim()).filter(Boolean);
  for (const label of ORDER) {
    if (only?.length && !only.includes(label)) continue;
    if (!only?.length && (done.has(label) || late())) {
      if (late() && !done.has(label)) console.log(JSON.stringify({ stopped: label }));
      if (late()) break;
      continue;
    }
    const started = Date.now();
    const mesh = readObj(path.join(SOURCE, `component-${label}.obj`));
    const beforeSharp = sharpShare(mesh);
    const beforeStairs = stairShare(mesh);
    const creases = designCreases(mesh);
    const bins = segmentBins(creases.segments);
    const stored = sides.components[label] ? new Uint8Array(Buffer.from(sides.components[label].encoding, "base64")) : null;
    const tags = faceTags(mesh, stored, rings);
    const box = boundsOf(mesh);
    const grid = gridFor(box, VOXEL, 6);
    console.log(`${label} grid ${grid.nx}x${grid.ny}x${grid.nz} creases ${creases.length.toFixed(0)} ft`);
    rasterizeSolids(grid, [{ ...mesh, id: label, faces: mesh.indices.length / 3, ...box } as never]);
    const original = Uint8Array.from(grid.cells);
    let loftNear = new Uint8Array(grid.cells.length);
    const priorFile = path.join(PRIOR, `component-${label}.obj`);
    if (existsSync(priorFile)) {
      const prior = readObj(priorFile);
      const priorGrid = { ...grid, cells: new Uint8Array(grid.cells.length) };
      rasterizeSolids(priorGrid, [{ ...prior, id: label, faces: prior.indices.length / 3, ...boundsOf(prior) } as never]);
      const loft = new Uint8Array(grid.cells.length);
      for (let i = 0; i < loft.length; i += 1) if (original[i] && !priorGrid.cells[i]) loft[i] = 1;
      loftNear = nearShell(loft, grid, 3);
    }
    const interiorFaces: number[] = [], exteriorFaces: number[] = [];
    for (let face = 0; face < tags.length; face += 1) (tags[face] === 1 ? exteriorFaces : interiorFaces).push(face);
    const interiorNear = nearShell(stamp(mesh, interiorFaces, grid), grid, 4);
    const exteriorNear = exteriorFaces.length ? nearShell(stamp(mesh, exteriorFaces, grid), grid, 0.5) : new Uint8Array(grid.cells.length);
    const mask = new Uint8Array(grid.cells.length);
    for (let i = 0; i < mask.length; i += 1) {
      const y = Math.floor(i / grid.nx) % grid.ny;
      if (interiorNear[i] && !exteriorNear[i] && !loftNear[i] && grid.originY + (y + 0.5) * grid.voxel >= 1.5) mask[i] = 1;
    }
    const paths2d = pathMask(grid, paths);
    const piecesBefore = countPieces(original, grid);
    const holesBefore = countHoles(original, grid);
    const eroded = maskFromField(signedDistance(original, grid.nx, grid.ny, grid.nz, grid.voxel), OPENING);
    const opened = maskFromField(signedDistance(eroded, grid.nx, grid.ny, grid.nz, grid.voxel), -OPENING);
    const removed = new Uint8Array(original.length);
    for (let i = 0; i < original.length; i += 1) {
      const x = i % grid.nx;
      const y = Math.floor(i / grid.nx) % grid.ny;
      const z = Math.floor(i / (grid.nx * grid.ny));
      const feet = grid.originY + (y + 0.5) * grid.voxel;
      const onPath = paths2d[x + grid.nx * z] === 1 && feet >= 0 && feet <= 10;
      if (original[i] && !opened[i] && mask[i] && !onPath) removed[i] = 1;
    }
    const candidates = clustersOf(removed, grid).sort((a, b) => a.length - b.length);
    const keepsTopology = (count: number) => {
      const trial = Uint8Array.from(original);
      for (let group = 0; group < count; group += 1) for (const at of candidates[group]) trial[at] = 0;
      return countPieces(trial, grid) === piecesBefore && countHoles(trial, grid) === holesBefore;
    };
    let acceptedGroups = candidates.length && keepsTopology(candidates.length) ? candidates.length : 0;
    if (!acceptedGroups && candidates.length) {
      let lo = 1;
      let hi = candidates.length;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (keepsTopology(mid)) {
          acceptedGroups = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
    }
    const groups = candidates.slice(0, acceptedGroups);
    const edited = Uint8Array.from(original);
    removed.fill(0);
    for (const group of groups) for (const at of group) {
      edited[at] = 0;
      removed[at] = 1;
    }
    const openingReverted = candidates.length > 0 && acceptedGroups === 0;
    const protuberanceVolume = groups.reduce((sum, group) => sum + group.length, 0) * VOXEL ** 3;
    const originalSdf = signedDistance(original, grid.nx, grid.ny, grid.nz, grid.voxel);
    const maskSdf = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
    const occupancy = Float32Array.from(edited, (value) => value);
    blurField(occupancy, grid.nx, grid.ny, grid.nz, grid.voxel, 0.6);
    const scale = 0.6 * Math.sqrt(2 * Math.PI);
    const sourceSolid = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    const sourceVolume = sourceSolid.status() === "NoError" ? sourceSolid.volume() : volumeOf(mesh);
    sourceSolid.delete();
    const bounds = {
      min: [grid.originX, grid.originY, grid.originZ] as [number, number, number],
      max: [grid.originX + grid.nx * grid.voxel, grid.originY + grid.ny * grid.voxel, grid.originZ + grid.nz * grid.voxel] as [number, number, number],
    };
    let iso = 0.5;
    let extracted: Mesh | null = null;
    let extractVolume = 0;
    let bestDelta = Infinity;
    for (let attempt = 0; attempt < 7; attempt += 1) {
      const field = new Float32Array(edited.length);
      for (let i = 0; i < field.length; i += 1) {
        const smoothed = (occupancy[i] - iso) * scale;
        const w = mask[i] ? 1 : maskSdf[i] <= -2 ? 0 : Math.max(0, 1 + maskSdf[i] / 2);
        field[i] = w * smoothed + (1 - w) * originalSdf[i];
        const x = i % grid.nx;
        const y = Math.floor(i / grid.nx) % grid.ny;
        const z = Math.floor(i / (grid.nx * grid.ny));
        const feet = grid.originY + (y + 0.5) * grid.voxel;
        if (paths2d[x + grid.nx * z] && feet >= 0 && feet <= 10 && !original[i]) field[i] = Math.min(field[i], -0.5);
        if (originalSdf[i] > 0.5 && mask[i] && edited[i] && field[i] < originalSdf[i] * 0.8) field[i] = originalSdf[i];
      }
      const solid = wasm.Manifold.levelSet((point: [number, number, number]) => sampleField(field, grid, point[0], point[1], point[2]), bounds, VOXEL, 0);
      if (solid.status() !== "NoError" || solid.isEmpty()) {
        solid.delete();
        break;
      }
      const parts = solid.decompose().map((part: { volume: () => number; getMesh: () => { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array }; delete: () => void }) => ({ part, volume: part.volume() })).sort((a: { volume: number }, b: { volume: number }) => b.volume - a.volume);
      const raw = parts[0].part.getMesh();
      extractVolume = parts[0].volume;
      const stride = raw.numProp || 3;
      const count = raw.vertProperties.length / stride;
      const positions = new Float32Array(count * 3);
      for (let vertex = 0; vertex < count; vertex += 1) {
        positions[vertex * 3] = raw.vertProperties[vertex * stride];
        positions[vertex * 3 + 1] = raw.vertProperties[vertex * stride + 1];
        positions[vertex * 3 + 2] = raw.vertProperties[vertex * stride + 2];
      }
      for (const part of parts) part.part.delete();
      solid.delete();
      const delta = sourceVolume > 0 ? (extractVolume - sourceVolume) / sourceVolume : 0;
      if (Math.abs(delta) < Math.abs(bestDelta)) {
        bestDelta = delta;
        extracted = { positions, indices: raw.triVerts };
      }
      if (Math.abs(delta) <= 0.03) break;
      iso += delta > 0 ? 0.04 : -0.04;
    }
    if (!extracted) {
      copyFileSync(path.join(SOURCE, `component-${label}.obj`), path.join(OUT, `component-${label}.obj`));
      console.log(JSON.stringify({ revert: label, reason: "extract" }));
      continue;
    }
    console.log(`${label} extract ${extracted.indices.length / 3} faces`);
    const count = extracted.positions.length / 3;
    const normals = vertexNormals(extracted);
    const held = new Uint8Array(count);
    const locked = new Uint8Array(count);
    const free = new Uint8Array(count);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const x = extracted.positions[vertex * 3], y = extracted.positions[vertex * 3 + 1], z = extracted.positions[vertex * 3 + 2];
      const at = atVoxel(grid, x, y, z);
      const crease = nearSegment(creases.segments, bins, x, y, z, 0.55);
      const slab = y < 1.5;
      const fillet = y < 2.5 && normals[vertex * 3 + 1] > 0.35 && normals[vertex * 3 + 1] < 0.92;
      const roof = at >= 0 && loftNear[at] === 1;
      const exterior = at >= 0 && exteriorNear[at] === 1 && !(at >= 0 && mask[at]);
      const ix = Math.floor((x - grid.originX) / grid.voxel);
      const iz = Math.floor((z - grid.originZ) / grid.voxel);
      const onPath = ix >= 0 && iz >= 0 && ix < grid.nx && iz < grid.nz && paths2d[ix + grid.nx * iz] === 1 && y >= 0 && y <= 10;
      if (crease) held[vertex] = 1;
      if (crease || slab || fillet || roof || exterior || onPath) locked[vertex] = 1;
      else if (at >= 0 && (mask[at] || maskSdf[at] > -0.5)) free[vertex] = 1;
    }
    const edgeUse = new Map<string, number>();
    for (let face = 0; face < extracted.indices.length; face += 3) {
      const corners = [extracted.indices[face], extracted.indices[face + 1], extracted.indices[face + 2]];
      for (let edge = 0; edge < 3; edge += 1) {
        const a = corners[edge], b = corners[(edge + 1) % 3];
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        edgeUse.set(key, (edgeUse.get(key) ?? 0) + 1);
      }
    }
    for (const [key, times] of edgeUse) {
      if (times === 2) continue;
      const [a, b] = key.split(":").map(Number);
      held[a] = 1; held[b] = 1; locked[a] = 1; locked[b] = 1; free[a] = 0; free[b] = 0;
    }
    bilateral(extracted, free);
    const away = heldDistance(extracted, held);
    const taubinWeight = new Float32Array(count);
    for (let vertex = 0; vertex < count; vertex += 1) if (free[vertex] && away[vertex] > 1.5) taubinWeight[vertex] = 1;
    const taubinSteps = taubinAway(extracted, taubinWeight, sourceVolume);
    const built = decimate(extracted, locked, 150000);
    let result: Mesh = { positions: extracted.positions, indices: built.indices };
    let facesOut = built.faces;
    if (!isManifold(result.indices) || facesOut > 150000) {
      const solid = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: extracted.positions, triVerts: extracted.indices }));
      if (solid.status() === "NoError") {
        const simple = solid.simplify(0.15);
        if (simple.status() === "NoError" && !simple.isEmpty()) {
          const raw = simple.getMesh();
          const stride = raw.numProp || 3;
          const simplifiedCount = raw.vertProperties.length / stride;
          const positions = new Float32Array(simplifiedCount * 3);
          for (let vertex = 0; vertex < simplifiedCount; vertex += 1) {
            positions[vertex * 3] = raw.vertProperties[vertex * stride];
            positions[vertex * 3 + 1] = raw.vertProperties[vertex * stride + 1];
            positions[vertex * 3 + 2] = raw.vertProperties[vertex * stride + 2];
          }
          const welded = weld({ positions, indices: raw.triVerts });
          if (isManifold(welded.indices) && welded.indices.length / 3 <= Math.max(facesOut, 150000)) {
            result = welded;
            facesOut = welded.indices.length / 3;
          }
        }
        simple.delete();
      }
      solid.delete();
    }
    result = weld(result);
    facesOut = result.indices.length / 3;
    const manifoldOk = isManifold(result.indices);
    const volume = volumeOf(result);
    const delta = sourceVolume > 0 ? (volume - sourceVolume) / sourceVolume : 0;
    const accepted = manifoldOk && Math.abs(delta) <= 0.034;
    if (accepted) writeObj(path.join(OUT, `component-${label}.obj`), result);
    else copyFileSync(path.join(SOURCE, `component-${label}.obj`), path.join(OUT, `component-${label}.obj`));
    const row = {
      component: label,
      protuberances: groups.length,
      protuberanceVolumeCuFt: Number(protuberanceVolume.toFixed(1)),
      openingReverted,
      creaseLengthFt: Number(creases.length.toFixed(1)),
      stairsBefore: Number(beforeStairs.toFixed(4)),
      stairsAfter: Number(stairShare(accepted ? result : mesh).toFixed(4)),
      sharpEdgeShareBefore: Number(beforeSharp.toFixed(4)),
      sharpEdgeShareAfter: Number(sharpShare(accepted ? result : mesh).toFixed(4)),
      faces: accepted ? facesOut : mesh.indices.length / 3,
      volumeChange: Number(delta.toFixed(4)),
      manifold: accepted,
      taubinSteps,
      iso,
      sec: Number(((Date.now() - started) / 1000).toFixed(1)),
    };
    const prior = rows.findIndex((item) => item.component === label);
    if (prior >= 0) rows.splice(prior, 1);
    rows.push(row);
    writeFileSync(reportPath, `${JSON.stringify(rows, null, 2)}\n`);
    console.log(JSON.stringify(row));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
