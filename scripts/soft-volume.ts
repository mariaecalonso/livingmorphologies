/**
 * Interior simplification in the volume domain.
 * Usage: npx tsx scripts/soft-volume.ts
 * One component at a time. Stops before 16:22 so a report can be written.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { blurField, gridFor, maskFromField, rasterizeSolids, signedDistance } from "../lib/interpretation/reformation/volume";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "S2g-fuse");
const PRIOR = path.join(BLOCK, "S2g");
const OUT = path.join(BLOCK, "S2g-fuse-soft");
const VOXEL = 0.5;
const ORDER = ["02", "10", "06", "03", "01", "04", "05", "07", "08", "09"];

type Mesh = { positions: Float32Array; indices: Uint32Array };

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
  for (let index = 0; index < p.length; index += 3) lines.push(`v ${p[index]} ${p[index + 1]} ${p[index + 2]}`);
  const idx = mesh.indices;
  for (let face = 0; face < idx.length; face += 3) lines.push(`f ${idx[face] + 1} ${idx[face + 1] + 1} ${idx[face + 2] + 1}`);
  writeFileSync(file, lines.join("\n"));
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

function stamp(mesh: Mesh, faces: number[] | null, grid: ReturnType<typeof gridFor>) {
  const shell = new Uint8Array(grid.cells.length);
  const { positions, indices } = mesh;
  const { nx, ny, nz, voxel, originX, originY, originZ } = grid;
  const list = faces ?? Array.from({ length: indices.length / 3 }, (_, face) => face);
  for (const face of list) {
    const a = indices[face * 3] * 3;
    const b = indices[face * 3 + 1] * 3;
    const c = indices[face * 3 + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx0 = aby * acz - abz * acy;
    const ny0 = abz * acx - abx * acz;
    const nz0 = abx * acy - aby * acx;
    const nlen = Math.hypot(nx0, ny0, nz0) || 1;
    const px = nx0 / nlen, py = ny0 / nlen, pz = nz0 / nlen;
    const minX = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / voxel) - 1);
    const maxX = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / voxel) + 1);
    const minY = Math.max(0, Math.floor((Math.min(ay, by, cy) - originY) / voxel) - 1);
    const maxY = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - originY) / voxel) + 1);
    const minZ = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / voxel) - 1);
    const maxZ = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / voxel) + 1);
    for (let z = minZ; z <= maxZ; z += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
          const qx = originX + (x + 0.5) * voxel;
          const qy = originY + (y + 0.5) * voxel;
          const qz = originZ + (z + 0.5) * voxel;
          const vx = qx - ax, vy = qy - ay, vz = qz - az;
          const dist = Math.abs(px * vx + py * vy + pz * vz);
          if (dist > voxel) continue;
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
    }
  }
  return shell;
}

function nearShell(shell: Uint8Array, grid: ReturnType<typeof gridFor>, feet: number) {
  const sdf = signedDistance(shell, grid.nx, grid.ny, grid.nz, grid.voxel);
  const near = new Uint8Array(shell.length);
  for (let i = 0; i < shell.length; i += 1) if (sdf[i] >= -feet) near[i] = 1;
  return near;
}

function index(grid: ReturnType<typeof gridFor>, x: number, y: number, z: number) {
  return x + grid.nx * (y + grid.ny * z);
}

function clustersOf(removed: Uint8Array, grid: ReturnType<typeof gridFor>) {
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
      const x = at % nx;
      const y = Math.floor(at / nx) % ny;
      const z = Math.floor(at / (nx * ny));
      const next = [
        x > 0 ? at - 1 : -1,
        x + 1 < nx ? at + 1 : -1,
        y > 0 ? at - nx : -1,
        y + 1 < ny ? at + nx : -1,
        z > 0 ? at - nx * ny : -1,
        z + 1 < nz ? at + nx * ny : -1,
      ];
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

function locallySound(group: number[], solid: Uint8Array, grid: ReturnType<typeof gridFor>) {
  const { nx, ny, nz } = grid;
  const blocked = new Set(group);
  let minX = nx, minY = ny, minZ = nz, maxX = 0, maxY = 0, maxZ = 0;
  const solidSeeds: number[] = [];
  const airSeeds: number[] = [];
  const seedKey = new Set<number>();
  for (const at of group) {
    const x = at % nx;
    const y = Math.floor(at / nx) % ny;
    const z = Math.floor(at / (nx * ny));
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    const next = [
      x > 0 ? at - 1 : -1,
      x + 1 < nx ? at + 1 : -1,
      y > 0 ? at - nx : -1,
      y + 1 < ny ? at + nx : -1,
      z > 0 ? at - nx * ny : -1,
      z + 1 < nz ? at + nx * ny : -1,
    ];
    for (const neighbor of next) {
      if (neighbor < 0 || blocked.has(neighbor) || seedKey.has(neighbor)) continue;
      seedKey.add(neighbor);
      if (solid[neighbor]) solidSeeds.push(neighbor);
      else airSeeds.push(neighbor);
    }
  }
  if (!solidSeeds.length) return false;
  const pad = 3;
  minX = Math.max(0, minX - pad); maxX = Math.min(nx - 1, maxX + pad);
  minY = Math.max(0, minY - pad); maxY = Math.min(ny - 1, maxY + pad);
  minZ = Math.max(0, minZ - pad); maxZ = Math.min(nz - 1, maxZ + pad);
  if ((maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1) > 250000) return false;
  const reaches = (seeds: number[], wantSolid: boolean) => {
    if (seeds.length < 2) return true;
    const seen = new Set<number>([seeds[0]]);
    const queue = [seeds[0]];
    for (let head = 0; head < queue.length; head += 1) {
      const at = queue[head];
      const x = at % nx;
      const y = Math.floor(at / nx) % ny;
      const z = Math.floor(at / (nx * ny));
      const next = [
        x > minX ? at - 1 : -1,
        x < maxX ? at + 1 : -1,
        y > minY ? at - nx : -1,
        y < maxY ? at + nx : -1,
        z > minZ ? at - nx * ny : -1,
        z < maxZ ? at + nx * ny : -1,
      ];
      for (const neighbor of next) {
        if (neighbor < 0 || seen.has(neighbor) || blocked.has(neighbor)) continue;
        if (Boolean(solid[neighbor]) !== wantSolid) continue;
        seen.add(neighbor);
        queue.push(neighbor);
      }
    }
    return seeds.every((seed) => seen.has(seed));
  };
  if (!reaches(solidSeeds, true) || !reaches(airSeeds, false)) return false;
  const step = Math.max(1, Math.floor(group.length / 24));
  for (let i = 0; i < group.length; i += step) {
    const j = group[(i * 7 + step) % group.length];
    const a = group[i];
    const ax = a % nx, ay = Math.floor(a / nx) % ny, az = Math.floor(a / (nx * ny));
    const bx = j % nx, by = Math.floor(j / nx) % ny, bz = Math.floor(j / (nx * ny));
    const mx = Math.round((ax + bx) / 2), my = Math.round((ay + by) / 2), mz = Math.round((az + bz) / 2);
    const mid = index(grid, mx, my, mz);
    if (!blocked.has(mid) && !solid[mid]) return false;
  }
  return true;
}

function countPieces(solid: Uint8Array, grid: ReturnType<typeof gridFor>) {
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
      const x = at % nx;
      const y = Math.floor(at / nx) % ny;
      const z = Math.floor(at / (nx * ny));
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

function countHoles(solid: Uint8Array, grid: ReturnType<typeof gridFor>) {
  const seen = new Uint8Array(solid.length);
  const { nx, ny, nz } = grid;
  const queue: number[] = [];
  const push = (at: number) => {
    if (seen[at] || solid[at]) return;
    seen[at] = 1;
    queue.push(at);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    push(index(grid, 0, y, z));
    push(index(grid, nx - 1, y, z));
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    push(index(grid, x, 0, z));
    push(index(grid, x, ny - 1, z));
  }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    push(index(grid, x, y, 0));
    push(index(grid, x, y, nz - 1));
  }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head];
    const x = at % nx;
    const y = Math.floor(at / nx) % ny;
    const z = Math.floor(at / (nx * ny));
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
      const x = at % nx;
      const y = Math.floor(at / nx) % ny;
      const z = Math.floor(at / (nx * ny));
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

function pathMask(grid: ReturnType<typeof gridFor>, paths: { points: { x: number; z: number }[]; width?: number }[]) {
  const mask = new Uint8Array(grid.nx * grid.nz);
  const { nx, nz, originX, originZ, voxel } = grid;
  for (const route of paths) {
    const radius = (route.width ?? 8) / 2;
    for (let segment = 0; segment < route.points.length - 1; segment += 1) {
      const a = route.points[segment];
      const b = route.points[segment + 1];
      const minX = Math.max(0, Math.floor((Math.min(a.x, b.x) - radius - originX) / voxel));
      const maxX = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x) + radius - originX) / voxel));
      const minZ = Math.max(0, Math.floor((Math.min(a.z, b.z) - radius - originZ) / voxel));
      const maxZ = Math.min(nz - 1, Math.floor((Math.max(a.z, b.z) + radius - originZ) / voxel));
      const abx = b.x - a.x, abz = b.z - a.z;
      const ab = abx * abx + abz * abz || 1;
      for (let z = minZ; z <= maxZ; z += 1) for (let x = minX; x <= maxX; x += 1) {
        const px = originX + (x + 0.5) * voxel;
        const pz = originZ + (z + 0.5) * voxel;
        const t = Math.max(0, Math.min(1, ((px - a.x) * abx + (pz - a.z) * abz) / ab));
        if (Math.hypot(px - (a.x + abx * t), pz - (a.z + abz * t)) <= radius + voxel) mask[x + nx * z] = 1;
      }
    }
  }
  return mask;
}

function sampleField(field: Float32Array, grid: ReturnType<typeof gridFor>, x: number, y: number, z: number) {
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

function faceTags(mesh: Mesh, stored: Uint8Array | null, rings: number[][][]) {
  if (stored && stored.length === mesh.indices.length / 3) return stored;
  const sides = new Uint8Array(mesh.indices.length / 3);
  const p = mesh.positions;
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ia = mesh.indices[triangle] * 3;
    const ib = mesh.indices[triangle + 1] * 3;
    const ic = mesh.indices[triangle + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const horizontal = Math.hypot(nx, nz);
    const cx0 = (ax + bx + cx) / 3;
    const cz0 = (az + bz + cz) / 3;
    let out = false;
    if (horizontal > 1e-4 && Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1) < 0.75) {
      const ox = cx0 + (nx / horizontal) * 2;
      const oz = cz0 + (nz / horizontal) * 2;
      const here = evenOdd(rings, cx0, cz0);
      const ahead = evenOdd(rings, ox, oz);
      out = (here && !ahead) || (!here && !ahead && nearestBoundary(rings, ox, oz) >= nearestBoundary(rings, cx0, cz0));
    }
    if (out) sides[triangle / 3] = 1;
  }
  return sides;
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

function roughness(mesh: Mesh) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const count = p.length / 3;
  let edge = 0, edges = 0;
  const ring: number[][] = Array.from({ length: count }, () => []);
  const seen = new Set<string>();
  for (let face = 0; face < idx.length; face += 3) {
    const corners = [idx[face], idx[face + 1], idx[face + 2]];
    for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
      const a = corners[edgeIndex], b = corners[(edgeIndex + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ring[a].push(b);
      ring[b].push(a);
      edge += Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
      edges += 1;
    }
  }
  const mean = edges ? edge / edges : 1;
  const steps = Math.min(36, Math.max(8, Math.round((3 / mean) ** 2)));
  let cur = Float32Array.from(p);
  for (let step = 0; step < steps; step += 1) {
    const next = new Float32Array(cur.length);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const neighbors = ring[vertex];
      if (!neighbors.length) {
        next[vertex * 3] = cur[vertex * 3];
        next[vertex * 3 + 1] = cur[vertex * 3 + 1];
        next[vertex * 3 + 2] = cur[vertex * 3 + 2];
        continue;
      }
      let x = 0, y = 0, z = 0;
      for (const other of neighbors) {
        x += cur[other * 3]; y += cur[other * 3 + 1]; z += cur[other * 3 + 2];
      }
      next[vertex * 3] = x / neighbors.length;
      next[vertex * 3 + 1] = y / neighbors.length;
      next[vertex * 3 + 2] = z / neighbors.length;
    }
    cur = next;
  }
  let sum = 0;
  for (let vertex = 0; vertex < count; vertex += 1) sum += (p[vertex * 3] - cur[vertex * 3]) ** 2 + (p[vertex * 3 + 1] - cur[vertex * 3 + 1]) ** 2 + (p[vertex * 3 + 2] - cur[vertex * 3 + 2]) ** 2;
  return Math.sqrt(sum / Math.max(1, count));
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (existsSync(path.join(SOURCE, "floor.obj"))) copyFileSync(path.join(SOURCE, "floor.obj"), path.join(OUT, "floor.obj"));
  if (existsSync(path.join(SOURCE, "components.json"))) copyFileSync(path.join(SOURCE, "components.json"), path.join(OUT, "components.json"));
  const sides = JSON.parse(readFileSync(path.join(SOURCE, "face-sides.json"), "utf8")) as { components: Record<string, { encoding: string }> };
  const paths = (JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "circulation-paths.json"), "utf8")) as { paths: { points: { x: number; z: number }[]; width?: number }[] }).paths;
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const rings = (JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: number[][][] }).rings;
  const rows: Record<string, unknown>[] = existsSync(path.join(OUT, "soft-report.json")) ? JSON.parse(readFileSync(path.join(OUT, "soft-report.json"), "utf8")) : [];
  const done = new Set(rows.map((row) => String((row as { component: string }).component)));
  const only = process.env.ONLY?.split(",").map((item) => item.trim());
  for (const label of ORDER) {
    if (only && !only.includes(label)) continue;
    if (!only && done.has(label)) continue;
    const now = new Date();
    if (!only && (now.getHours() > 16 || (now.getHours() === 16 && now.getMinutes() >= 18))) {
      console.log(JSON.stringify({ stopped: label, reason: "time" }));
      break;
    }
    const started = Date.now();
    const mesh = readObj(path.join(SOURCE, `component-${label}.obj`));
    const stored = sides.components[label] ? new Uint8Array(Buffer.from(sides.components[label].encoding, "base64")) : null;
    const tags = faceTags(mesh, stored, rings);
    if (stored && stored.length !== tags.length) console.log(`${label} face tags recomputed (${stored.length} stored, ${tags.length} faces)`);
    const box = boundsOf(mesh);
    const grid = gridFor(box, VOXEL, 6);
    console.log(`${label} grid ${grid.nx}x${grid.ny}x${grid.nz}`);
    rasterizeSolids(grid, [{ ...mesh, id: label, faces: mesh.indices.length / 3, ...box } as never]);
    const original = Uint8Array.from(grid.cells);
    const priorFile = path.join(PRIOR, `component-${label}.obj`);
    let loftNear = new Uint8Array(grid.cells.length);
    if (existsSync(priorFile)) {
      const prior = readObj(priorFile);
      const priorGrid = { ...grid, cells: new Uint8Array(grid.cells.length) };
      rasterizeSolids(priorGrid, [{ ...prior, id: label, faces: prior.indices.length / 3, ...boundsOf(prior) } as never]);
      const loft = new Uint8Array(grid.cells.length);
      for (let i = 0; i < loft.length; i += 1) if (original[i] && !priorGrid.cells[i]) loft[i] = 1;
      loftNear = nearShell(loft, grid, 3);
    }
    const interiorFaces: number[] = [];
    const exteriorFaces: number[] = [];
    for (let face = 0; face < tags.length; face += 1) (tags[face] === 1 ? exteriorFaces : interiorFaces).push(face);
    const interiorNear = nearShell(stamp(mesh, interiorFaces, grid), grid, 4);
    const exteriorNear = exteriorFaces.length ? nearShell(stamp(mesh, exteriorFaces, grid), grid, 0.5) : new Uint8Array(grid.cells.length);
    const mask = new Uint8Array(grid.cells.length);
    for (let i = 0; i < mask.length; i += 1) {
      const y = Math.floor(i / grid.nx) % grid.ny;
      const feet = grid.originY + (y + 0.5) * grid.voxel;
      if (interiorNear[i] && !exteriorNear[i] && !loftNear[i] && feet >= 1.5) mask[i] = 1;
    }
    const eroded = maskFromField(signedDistance(original, grid.nx, grid.ny, grid.nz, grid.voxel), 1.5);
    const opened = maskFromField(signedDistance(eroded, grid.nx, grid.ny, grid.nz, grid.voxel), -1.5);
    const removed = new Uint8Array(original.length);
    for (let i = 0; i < original.length; i += 1) if (original[i] && !opened[i] && mask[i]) removed[i] = 1;
    const piecesBefore = countPieces(original, grid);
    const holesBefore = countHoles(original, grid);
    const edited = Uint8Array.from(original);
    let keptGroups = 0;
    let removedVoxels = 0;
    const groups = clustersOf(removed, grid).filter((group) => locallySound(group, original, grid));
    for (const group of groups) for (const at of group) edited[at] = 0;
    if (groups.length && (countPieces(edited, grid) !== piecesBefore || countHoles(edited, grid) !== holesBefore)) {
      edited.set(original);
      groups.length = 0;
    } else {
      keptGroups = groups.length;
      for (const group of groups) removedVoxels += group.length;
    }
    const paths2d = pathMask(grid, paths);
    for (let z = 0; z < grid.nz; z += 1) for (let x = 0; x < grid.nx; x += 1) {
      if (!paths2d[x + grid.nx * z]) continue;
      for (let y = 0; y < grid.ny; y += 1) {
        const feet = grid.originY + (y + 0.5) * grid.voxel;
        if (feet < 0 || feet > 10) continue;
        const at = index(grid, x, y, z);
        if (!original[at]) edited[at] = 0;
      }
    }
    const originalSdf = signedDistance(original, grid.nx, grid.ny, grid.nz, grid.voxel);
    const maskSdf = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
    const soft = Float32Array.from(edited, (value) => value);
    blurField(soft, grid.nx, grid.ny, grid.nz, grid.voxel, 1.2);
    const scale = 1.2 * Math.sqrt(2 * Math.PI);
    const blend = (iso: number) => {
      const field = new Float32Array(edited.length);
      for (let i = 0; i < field.length; i += 1) {
        const smoothed = (soft[i] - iso) * scale;
        const w = mask[i] ? 1 : maskSdf[i] <= -2 ? 0 : Math.max(0, 1 + maskSdf[i] / 2);
        field[i] = w * smoothed + (1 - w) * originalSdf[i];
        const x = i % grid.nx;
        const y = Math.floor(i / grid.nx) % grid.ny;
        const z = Math.floor(i / (grid.nx * grid.ny));
        const feet = grid.originY + (y + 0.5) * grid.voxel;
        if (paths2d[x + grid.nx * z] && feet >= 0 && feet <= 10 && !original[i]) field[i] = Math.min(field[i], -0.5);
        if (originalSdf[i] > 0.5 && mask[i] && field[i] < originalSdf[i] * 0.8) field[i] = originalSdf[i];
      }
      return field;
    };
    const sourceSolid = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    const sourceOk = sourceSolid.status() === "NoError";
    const sourceVolume = sourceOk ? sourceSolid.volume() : 0;
    const sourceParts = sourceOk ? sourceSolid.decompose() : [];
    const sourcePieces = sourceParts.length || 1;
    for (const part of sourceParts) part.delete();
    sourceSolid.delete();
    const bounds = { min: [grid.originX, grid.originY, grid.originZ] as [number, number, number], max: [grid.originX + grid.nx * grid.voxel, grid.originY + grid.ny * grid.voxel, grid.originZ + grid.nz * grid.voxel] as [number, number, number] };
    let iso = 0.5;
    let best: { mesh: Mesh; volume: number; faces: number; status: string; fragments: { volume: number }[] } | null = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const field = blend(iso);
      const solid = wasm.Manifold.levelSet((point) => sampleField(field, grid, point[0], point[1], point[2]), bounds, VOXEL, 0);
      const status = solid.status();
      if (status !== "NoError" || solid.isEmpty()) {
        solid.delete();
        break;
      }
      const parts = solid.decompose().map((part) => ({ part, volume: part.volume() })).sort((a, b) => b.volume - a.volume);
      const dropped = parts.slice(1);
      const tooBig = dropped.some((part) => part.volume > 20);
      const raw = parts[0].part.getMesh();
      const volume = parts[0].volume;
      for (const part of parts) part.part.delete();
      solid.delete();
      if (tooBig) {
        best = { mesh: { positions: new Float32Array(), indices: new Uint32Array() }, volume, faces: 0, status: "fragment", fragments: dropped.map((part) => ({ volume: part.volume })) };
        break;
      }
      const stride = raw.numProp || 3;
      const count = raw.vertProperties.length / stride;
      const positions = new Float32Array(count * 3);
      for (let vertex = 0; vertex < count; vertex += 1) {
        positions[vertex * 3] = raw.vertProperties[vertex * stride];
        positions[vertex * 3 + 1] = raw.vertProperties[vertex * stride + 1];
        positions[vertex * 3 + 2] = raw.vertProperties[vertex * stride + 2];
      }
      best = { mesh: { positions, indices: raw.triVerts }, volume, faces: raw.triVerts.length / 3, status, fragments: dropped.map((part) => ({ volume: part.volume })) };
      const delta = sourceVolume > 0 ? (volume - sourceVolume) / sourceVolume : 0;
      if (Math.abs(delta) <= 0.03) break;
      iso += delta > 0 ? 0.04 : -0.04;
    }
    let kept = best;
    const bigFragment = best?.fragments.some((fragment) => fragment.volume > 20);
    if (!best || best.status !== "NoError" || bigFragment) {
      console.log(JSON.stringify({ revert: label, status: best?.status ?? "none", bigFragment: Boolean(bigFragment), largestExtra: best?.fragments[0]?.volume ?? 0 }));
      copyFileSync(path.join(SOURCE, `component-${label}.obj`), path.join(OUT, `component-${label}.obj`));
      kept = null;
    } else {
      writeObj(path.join(OUT, `component-${label}.obj`), best.mesh);
    }
    const row = {
      component: label,
      openingRemovedCuFt: Number((removedVoxels * VOXEL ** 3).toFixed(1)),
      blurVolumeChangeCuFt: kept ? Number((kept.volume - sourceVolume).toFixed(1)) : 0,
      protuberances: keptGroups,
      roughnessBefore: Number(roughness(mesh).toFixed(4)),
      roughnessAfter: Number((kept ? roughness(kept.mesh) : roughness(mesh)).toFixed(4)),
      facesBefore: mesh.indices.length / 3,
      facesAfter: kept ? kept.faces : mesh.indices.length / 3,
      volumeCuFt: kept ? Number(kept.volume.toFixed(1)) : Number(sourceVolume.toFixed(1)),
      sourceVolumeCuFt: Number(sourceVolume.toFixed(1)),
      iso,
      fragments: kept?.fragments.filter((fragment) => fragment.volume <= 20).map((fragment) => Number(fragment.volume.toFixed(2))) ?? [],
      reverted: !kept,
      sec: Number(((Date.now() - started) / 1000).toFixed(1)),
    };
    const prior = rows.findIndex((row) => row.component === label);
    if (prior >= 0) rows.splice(prior, 1);
    rows.push(row);
    writeFileSync(path.join(OUT, "soft-report.json"), `${JSON.stringify(rows, null, 2)}\n`);
    console.log(JSON.stringify(row));
    grid.cells = new Uint8Array(0);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
