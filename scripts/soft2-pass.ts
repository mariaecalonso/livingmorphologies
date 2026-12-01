/**
 * Taubin smoothing and quadric decimation of S2g-fuse-soft.
 * Usage: npx tsx scripts/soft2-pass.ts
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gridFor, maskFromField, rasterizeSolids, signedDistance } from "../lib/interpretation/reformation/volume";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const FUSE = path.join(BLOCK, "S2g-fuse");
const PRIOR = path.join(BLOCK, "S2g");
const SOURCE = path.join(BLOCK, "S2g-fuse-soft");
const OUT = path.join(BLOCK, "S2g-fuse-soft2");
const PRIMARY = path.join(ROOT, "data", "interpretation", "enclosure-reference", "v1", "primary.bin");
const ORDER = ["06", "02", "10", "03", "01", "04", "05", "07", "08", "09"];
const LAMBDA = 0.5;
const MU = -0.53;

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Skin = { cell: number; originX: number; originY: number; originZ: number; nx: number; ny: number; nz: number; bins: number[][]; tri: Float32Array };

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

function manifold(indices: Uint32Array | number[]) {
  const edges = new Map<string, number>();
  const add = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  for (let face = 0; face < indices.length; face += 3) {
    add(indices[face], indices[face + 1]);
    add(indices[face + 1], indices[face + 2]);
    add(indices[face + 2], indices[face]);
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
      const dx = bx - ax, dz = bz - az, length = dx * dx + dz * dz;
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
      const here = evenOdd(rings, cx0, cz0), ahead = evenOdd(rings, ox, oz);
      out = (here && !ahead) || (!here && !ahead && nearestBoundary(rings, ox, oz) >= nearestBoundary(rings, cx0, cz0));
    }
    if (out) sides[triangle / 3] = 1;
  }
  return sides;
}

function stamp(mesh: Mesh, faces: number[] | null, grid: ReturnType<typeof gridFor>) {
  const shell = new Uint8Array(grid.cells.length);
  const { positions, indices } = mesh;
  const { nx, ny, nz, voxel, originX, originY, originZ } = grid;
  const list = faces ?? Array.from({ length: indices.length / 3 }, (_, face) => face);
  for (const face of list) {
    const a = indices[face * 3] * 3, b = indices[face * 3 + 1] * 3, c = indices[face * 3 + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx0 = aby * acz - abz * acy, ny0 = abz * acx - abx * acz, nz0 = abx * acy - aby * acx;
    const nlen = Math.hypot(nx0, ny0, nz0) || 1;
    const px = nx0 / nlen, py = ny0 / nlen, pz = nz0 / nlen;
    const minX = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / voxel) - 1);
    const maxX = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / voxel) + 1);
    const minY = Math.max(0, Math.floor((Math.min(ay, by, cy) - originY) / voxel) - 1);
    const maxY = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - originY) / voxel) + 1);
    const minZ = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / voxel) - 1);
    const maxZ = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / voxel) + 1);
    for (let z = minZ; z <= maxZ; z += 1) for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
      const qx = originX + (x + 0.5) * voxel, qy = originY + (y + 0.5) * voxel, qz = originZ + (z + 0.5) * voxel;
      const vx = qx - ax, vy = qy - ay, vz = qz - az;
      if (Math.abs(px * vx + py * vy + pz * vz) > voxel) continue;
      const d00 = abx * abx + aby * aby + abz * abz, d01 = abx * acx + aby * acy + abz * acz, d11 = acx * acx + acy * acy + acz * acz;
      const d20 = vx * abx + vy * aby + vz * abz, d21 = vx * acx + vy * acy + vz * acz, denom = d00 * d11 - d01 * d01 || 1;
      const v = (d11 * d20 - d01 * d21) / denom, w = (d00 * d21 - d01 * d20) / denom;
      if (v < -0.15 || w < -0.15 || v + w > 1.15) continue;
      shell[x + nx * (y + ny * z)] = 1;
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

function loadSkin(): Skin {
  const bytes = readFileSync(PRIMARY);
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  const positions = new Float32Array(bytes.buffer, bytes.byteOffset + 8, vertices * 3);
  const indices = new Uint32Array(bytes.buffer, bytes.byteOffset + 8 + vertices * 12, indexCount);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    minX = Math.min(minX, positions[i]); minY = Math.min(minY, positions[i + 1]); minZ = Math.min(minZ, positions[i + 2]);
    maxX = Math.max(maxX, positions[i]); maxY = Math.max(maxY, positions[i + 1]); maxZ = Math.max(maxZ, positions[i + 2]);
  }
  const cell = 8;
  const originX = Math.floor(minX / cell) * cell, originY = Math.floor(minY / cell) * cell, originZ = Math.floor(minZ / cell) * cell;
  const nx = Math.max(1, Math.ceil((maxX - originX) / cell));
  const ny = Math.max(1, Math.ceil((maxY - originY) / cell));
  const nz = Math.max(1, Math.ceil((maxZ - originZ) / cell));
  const tri = new Float32Array(indices.length * 3);
  const bins: number[][] = Array.from({ length: nx * ny * nz }, () => []);
  for (let face = 0; face < indices.length; face += 3) {
    const ia = indices[face] * 3, ib = indices[face + 1] * 3, ic = indices[face + 2] * 3;
    const at = face * 3;
    tri[at] = positions[ia]; tri[at + 1] = positions[ia + 1]; tri[at + 2] = positions[ia + 2];
    tri[at + 3] = positions[ib]; tri[at + 4] = positions[ib + 1]; tri[at + 5] = positions[ib + 2];
    tri[at + 6] = positions[ic]; tri[at + 7] = positions[ic + 1]; tri[at + 8] = positions[ic + 2];
    const cx = (tri[at] + tri[at + 3] + tri[at + 6]) / 3;
    const cy = (tri[at + 1] + tri[at + 4] + tri[at + 7]) / 3;
    const cz = (tri[at + 2] + tri[at + 5] + tri[at + 8]) / 3;
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((cx - originX) / cell)));
    const iy = Math.min(ny - 1, Math.max(0, Math.floor((cy - originY) / cell)));
    const iz = Math.min(nz - 1, Math.max(0, Math.floor((cz - originZ) / cell)));
    bins[ix + nx * (iy + ny * iz)].push(face);
  }
  return { cell, originX, originY, originZ, nx, ny, nz, bins, tri };
}

function pointTri(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return Math.hypot(apx, apy, apz);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return Math.hypot(bpx, bpy, bpz);
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return Math.hypot(cpx, cpy, cpz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return Math.hypot(ax + abx * v - px, ay + aby * v - py, az + abz * v - pz);
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return Math.hypot(ax + acx * w - px, ay + acy * w - py, az + acz * w - pz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return Math.hypot(bx + (cx - bx) * w - px, by + (cy - by) * w - py, bz + (cz - bz) * w - pz);
  }
  const n = [aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx];
  const nl = Math.hypot(n[0], n[1], n[2]) || 1;
  return Math.abs(n[0] * apx + n[1] * apy + n[2] * apz) / nl;
}

function contactArea(mesh: Mesh, skin: Skin) {
  const p = mesh.positions;
  const idx = mesh.indices;
  let area = 0;
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face] * 3, b = idx[face + 1] * 3, c = idx[face + 2] * 3;
    const cx = (p[a] + p[b] + p[c]) / 3, cy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    const ix = Math.floor((cx - skin.originX) / skin.cell);
    const iy = Math.floor((cy - skin.originY) / skin.cell);
    const iz = Math.floor((cz - skin.originZ) / skin.cell);
    let best = Infinity;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const x = ix + dx, y = iy + dy, z = iz + dz;
      if (x < 0 || y < 0 || z < 0 || x >= skin.nx || y >= skin.ny || z >= skin.nz) continue;
      for (const tri of skin.bins[x + skin.nx * (y + skin.ny * z)]) {
        const at = tri * 3;
        best = Math.min(best, pointTri(cx, cy, cz, skin.tri[at], skin.tri[at + 1], skin.tri[at + 2], skin.tri[at + 3], skin.tri[at + 4], skin.tri[at + 5], skin.tri[at + 6], skin.tri[at + 7], skin.tri[at + 8]));
        if (best <= 0.5) break;
      }
    }
    if (best > 0.5) continue;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    area += Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) * 0.5;
  }
  return area;
}

function stairShare(mesh: Mesh) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const count = p.length / 3;
  const nx = new Float32Array(count), ny = new Float32Array(count), nz = new Float32Array(count);
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face], b = idx[face + 1], c = idx[face + 2];
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    nx[a] += cx; ny[a] += cy; nz[a] += cz;
    nx[b] += cx; ny[b] += cy; nz[b] += cz;
    nx[c] += cx; ny[c] += cy; nz[c] += cz;
  }
  for (let vertex = 0; vertex < count; vertex += 1) {
    const length = Math.hypot(nx[vertex], ny[vertex], nz[vertex]) || 1;
    nx[vertex] /= length; ny[vertex] /= length; nz[vertex] /= length;
  }
  const ring: number[][] = Array.from({ length: count }, () => []);
  const seen = new Set<string>();
  for (let face = 0; face < idx.length; face += 3) {
    const corners = [idx[face], idx[face + 1], idx[face + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge], b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ring[a].push(b); ring[b].push(a);
    }
  }
  const limit = Math.cos(30 * Math.PI / 180);
  let turned = 0, used = 0;
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (!ring[vertex].length) continue;
    used += 1;
    for (const other of ring[vertex]) {
      if (nx[vertex] * nx[other] + ny[vertex] * ny[other] + nz[vertex] * nz[other] < limit) {
        turned += 1;
        break;
      }
    }
  }
  return used ? turned / used : 0;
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

function taubin(mesh: Mesh, weight: Float32Array, baseVolume: number) {
  const count = mesh.positions.length / 3;
  const ring = neighborsOf(mesh.indices, count);
  const source = Float32Array.from(mesh.positions);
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
      let x = p[base] + w * factor * (sx / n - p[base]);
      let y = p[base + 1] + w * factor * (sy / n - p[base + 1]);
      let z = p[base + 2] + w * factor * (sz / n - p[base + 2]);
      const dx = x - source[base], dy = y - source[base + 1], dz = z - source[base + 2];
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 0.8) {
        const scale = 0.8 / dist;
        x = source[base] + dx * scale; y = source[base + 1] + dy * scale; z = source[base + 2] + dz * scale;
      }
      next[base] = x; next[base + 1] = y; next[base + 2] = z;
    }
    p.set(next);
  };
  for (let step = 0; step < 25; step += 1) {
    const snapshot = Float32Array.from(mesh.positions);
    diffuse(LAMBDA);
    diffuse(MU);
    const change = baseVolume > 0 ? Math.abs(volumeOf(mesh) - baseVolume) / baseVolume : 0;
    if (change > 0.01) {
      mesh.positions.set(snapshot);
      break;
    }
    applied += 1;
  }
  return applied;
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
  for (let pass = 0; pass < 48 && current > targetFaces; pass += 1) {
    const used = new Uint8Array(vcount);
    let removed = 0;
    for (let face = 0; face < faceCount && current > targetFaces; face += 1) {
      if (!alive[face]) continue;
      const tri = faces[face];
      let best = -1, bestLength = Infinity, bestRemove = -1, bestKeep = -1;
      for (let edge = 0; edge < 3; edge += 1) {
        const a = tri[edge], b = tri[(edge + 1) % 3];
        if (used[a] || used[b]) continue;
        const length = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
        if (length < bestLength) {
          bestLength = length; best = edge; bestRemove = locked[b] ? a : b; bestKeep = bestRemove === b ? a : b;
        }
      }
      if (best < 0 || locked[bestRemove]) continue;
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

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (existsSync(path.join(FUSE, "floor.obj"))) copyFileSync(path.join(FUSE, "floor.obj"), path.join(OUT, "floor.obj"));
  if (existsSync(path.join(FUSE, "components.json"))) copyFileSync(path.join(FUSE, "components.json"), path.join(OUT, "components.json"));
  const sides = JSON.parse(readFileSync(path.join(FUSE, "face-sides.json"), "utf8")) as { components: Record<string, { encoding: string }> };
  const rings = (JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: number[][][] }).rings;
  console.log("skin");
  const skin = loadSkin();
  const rows: Record<string, unknown>[] = [];
  const only = process.env.ONLY?.split(",").map((item) => item.trim());
  for (const label of ORDER) {
    if (only && !only.includes(label)) continue;
    const now = new Date();
    if (!only && (now.getHours() > 16 || (now.getHours() === 16 && now.getMinutes() >= 31))) {
      console.log(JSON.stringify({ stopped: label }));
      break;
    }
    const started = Date.now();
    const fuse = readObj(path.join(FUSE, `component-${label}.obj`));
    const soft = readObj(path.join(SOURCE, `component-${label}.obj`));
    const beforeStairs = stairShare(soft);
    const beforeFaces = soft.indices.length / 3;
    const stored = sides.components[label] ? new Uint8Array(Buffer.from(sides.components[label].encoding, "base64")) : null;
    const tags = faceTags(fuse, stored, rings);
    const box = boundsOf(fuse);
    const grid = gridFor(box, 0.5, 4);
    console.log(`${label} mask ${grid.nx}x${grid.ny}x${grid.nz}`);
    rasterizeSolids(grid, [{ ...fuse, id: label, faces: fuse.indices.length / 3, ...box } as never]);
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
    const interiorFaces: number[] = [], exteriorFaces: number[] = [];
    for (let face = 0; face < tags.length; face += 1) (tags[face] === 1 ? exteriorFaces : interiorFaces).push(face);
    const interiorNear = nearShell(stamp(fuse, interiorFaces, grid), grid, 4);
    const exteriorNear = exteriorFaces.length ? nearShell(stamp(fuse, exteriorFaces, grid), grid, 0.5) : new Uint8Array(grid.cells.length);
    const mask = new Uint8Array(grid.cells.length);
    for (let i = 0; i < mask.length; i += 1) {
      const y = Math.floor(i / grid.nx) % grid.ny;
      if (interiorNear[i] && !exteriorNear[i] && !loftNear[i] && grid.originY + (y + 0.5) * grid.voxel >= 1.5) mask[i] = 1;
    }
    const maskSdf = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
    const count = soft.positions.length / 3;
    const weight = new Float32Array(count);
    const locked = new Uint8Array(count);
    const boundary = new Uint8Array(count);
    const edgeCount = new Map<string, number>();
    for (let face = 0; face < soft.indices.length; face += 3) {
      const corners = [soft.indices[face], soft.indices[face + 1], soft.indices[face + 2]];
      for (let edge = 0; edge < 3; edge += 1) {
        const a = corners[edge], b = corners[(edge + 1) % 3];
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
      }
    }
    for (const [key, times] of edgeCount) {
      if (times === 2) continue;
      const [a, b] = key.split(":").map(Number);
      boundary[a] = 1; boundary[b] = 1;
    }
    for (let vertex = 0; vertex < count; vertex += 1) {
      const x = soft.positions[vertex * 3], y = soft.positions[vertex * 3 + 1], z = soft.positions[vertex * 3 + 2];
      const ix = Math.min(grid.nx - 1, Math.max(0, Math.floor((x - grid.originX) / grid.voxel)));
      const iy = Math.min(grid.ny - 1, Math.max(0, Math.floor((y - grid.originY) / grid.voxel)));
      const iz = Math.min(grid.nz - 1, Math.max(0, Math.floor((z - grid.originZ) / grid.voxel)));
      const at = ix + grid.nx * (iy + grid.ny * iz);
      const slab = y < 1.5;
      const roof = loftNear[at] === 1;
      const exterior = exteriorNear[at] === 1;
      if (boundary[vertex] || slab) locked[vertex] = 1;
      if (boundary[vertex] || slab || roof) continue;
      const depth = maskSdf[at];
      if (depth <= -0.5 && exterior) continue;
      weight[vertex] = exterior ? Math.max(weight[vertex], 0.65) : Math.max(0, Math.min(1, (depth + 0.5) / 2));
    }
    const baseVolume = volumeOf(soft);
    const steps = taubin(soft, weight, baseVolume);
    let moving = 0;
    for (let vertex = 0; vertex < weight.length; vertex += 1) if (weight[vertex] > 0.2) moving += 1;
    console.log(`${label} weighted ${moving}`);
    const built = decimate(soft, locked, 150000);
    const result: Mesh = { positions: soft.positions, indices: built.indices };
    const isManifold = manifold(result.indices);
    if (isManifold) writeObj(path.join(OUT, `component-${label}.obj`), result);
    else copyFileSync(path.join(SOURCE, `component-${label}.obj`), path.join(OUT, `component-${label}.obj`));
    const fuseContact = contactArea(fuse, skin);
    const softContact = isManifold ? contactArea(result, skin) : fuseContact;
    const row = {
      component: label,
      taubinSteps: steps,
      volumeChange: Number((baseVolume > 0 ? (volumeOf(result) - baseVolume) / baseVolume : 0).toFixed(4)),
      stairsBefore: Number(beforeStairs.toFixed(4)),
      stairsAfter: Number(stairShare(isManifold ? result : soft).toFixed(4)),
      facesBefore: beforeFaces,
      facesAfter: isManifold ? built.faces : beforeFaces,
      manifold: isManifold,
      skinContactFuseSqFt: Number(fuseContact.toFixed(1)),
      skinContactSoft2SqFt: Number(softContact.toFixed(1)),
      sec: Number(((Date.now() - started) / 1000).toFixed(1)),
    };
    rows.push(row);
    writeFileSync(path.join(OUT, "soft2-report.json"), `${JSON.stringify(rows, null, 2)}\n`);
    console.log(JSON.stringify(row));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
