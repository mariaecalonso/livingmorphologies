/**
 * Rebuild every join as a masked morphological closing.
 * Usage: npx tsx scripts/organic-joins.ts
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
function flagValue(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const SOURCE = flagValue("--source") ? path.resolve(flagValue("--source")!) : path.join(BLOCK, "S2g-fuse-interior-v3");
const OUT = flagValue("--out") ? path.resolve(flagValue("--out")!) : path.join(BLOCK, "S2g-fuse-interior-v3-joined");
const UNIONS = flagValue("--unions") ? path.resolve(flagValue("--unions")!) : path.join(ROOT, "data", "interpretation", "unions.json");
const PATHS = path.join(ROOT, "data", "interpretation", "circulation-paths.json");
const PLAN = path.join(ROOT, "data", "interpretation", "circulation-plan.json");
const REVIEW = flagValue("--review") ? path.resolve(flagValue("--review")!) : path.join(BLOCK, "review");
const NO_CIRCULATION = process.argv.includes("--no-circulation");
const SHOT = "C:\\Users\\renat\\.cursor\\projects\\c-Users-renat-livingmorphologies-main\\assets\\image-2fd8edfd-409e-4fbe-8a41-5363fef96aa9.png";
const CELL = 0.5;

type Pt = { x: number; z: number };
type Mesh = { positions: Float32Array; indices: Uint32Array };
type Join = {
  id: string;
  components: string[];
  pieces?: string[];
  site?: Pt;
  gap?: number;
  axis?: "x" | "z";
  status?: string;
  applied?: boolean;
  droppedReason?: string;
  method?: string;
  lofts?: { sections: { z: number; x1: number; x2: number; top: number }[]; filletRadius: number; overlap: number }[];
};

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

function writeObj(file: string, positions: Float32Array, indices: Uint32Array) {
  const lines: string[] = [];
  for (let index = 0; index < positions.length; index += 3) lines.push(`v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}`);
  for (let index = 0; index < indices.length; index += 3) lines.push(`f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function edt1(f: Float64Array) {
  const n = f.length;
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const d = new Float64Array(n);
  let k = 0;
  v[0] = 0;
  z[0] = -1e20;
  z[1] = 1e20;
  for (let q = 1; q < n; q += 1) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k -= 1;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = 1e20;
  }
  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1] < q) k += 1;
    const dx = q - v[k];
    d[q] = dx * dx + f[v[k]];
  }
  return d;
}

function distanceTo(mask: Uint8Array, nx: number, ny: number, nz: number, solidIsZero: boolean) {
  const inf = 1e8;
  const dist = new Float64Array(mask.length);
  const line = new Float64Array(Math.max(nx, ny, nz));
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      const on = mask[x + nx * (y + ny * z)] === 1;
      line[x] = on === solidIsZero ? 0 : inf;
    }
    const row = edt1(line.subarray(0, nx));
    for (let x = 0; x < nx; x += 1) dist[x + nx * (y + ny * z)] = row[x];
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    for (let y = 0; y < ny; y += 1) line[y] = dist[x + nx * (y + ny * z)];
    const row = edt1(line.subarray(0, ny));
    for (let y = 0; y < ny; y += 1) dist[x + nx * (y + ny * z)] = row[y];
  }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    for (let z = 0; z < nz; z += 1) line[z] = dist[x + nx * (y + ny * z)];
    const row = edt1(line.subarray(0, nz));
    for (let z = 0; z < nz; z += 1) dist[x + nx * (y + ny * z)] = row[z];
  }
  return dist;
}

function stamp(mesh: Mesh, origin: Pt & { y: number }, nx: number, ny: number, nz: number, solid: Uint8Array, side: Uint8Array, sideBit: number) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const reachX = origin.x + nx * CELL;
  const reachY = origin.y + ny * CELL;
  const reachZ = origin.z + nz * CELL;
  for (let face = 0; face < ix.length; face += 3) {
    const a = ix[face] * 3, b = ix[face + 1] * 3, c = ix[face + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cx = p[c], cy = p[c + 1], cz = p[c + 2];
    if (Math.max(ax, bx, cx) < origin.x || Math.min(ax, bx, cx) > reachX) continue;
    if (Math.max(az, bz, cz) < origin.z || Math.min(az, bz, cz) > reachZ) continue;
    if (Math.max(ay, by, cy) < origin.y || Math.min(ay, by, cy) > reachY) continue;
    const ab = Math.hypot(bx - ax, by - ay, bz - az);
    const ac = Math.hypot(cx - ax, cy - ay, cz - az);
    const steps = Math.max(2, Math.ceil(Math.max(ab, ac) / 0.25));
    for (let i = 0; i <= steps; i += 1) for (let j = 0; j <= steps - i; j += 1) {
      const u = i / steps;
      const v = j / steps;
      const x = ax + (bx - ax) * u + (cx - ax) * v;
      const y = ay + (by - ay) * u + (cy - ay) * v;
      const z = az + (bz - az) * u + (cz - az) * v;
      const ixv = Math.round((x - origin.x) / CELL - 0.5);
      const iyv = Math.round((y - origin.y) / CELL - 0.5);
      const izv = Math.round((z - origin.z) / CELL - 0.5);
      if (ixv < 0 || iyv < 0 || izv < 0 || ixv >= nx || iyv >= ny || izv >= nz) continue;
      const index = ixv + nx * (iyv + ny * izv);
      solid[index] = 1;
      side[index] |= sideBit;
    }
  }
}

function blur(field: Float32Array, nx: number, ny: number, nz: number) {
  const sigma = 0.6 / CELL;
  const radius = 3;
  const kernel: number[] = [];
  let sum = 0;
  for (let d = -radius; d <= radius; d += 1) {
    const weight = Math.exp(-(d * d) / (2 * sigma * sigma));
    kernel.push(weight);
    sum += weight;
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
  const pass = (axis: 0 | 1 | 2) => {
    const next = new Float32Array(field.length);
    const n = [nx, ny, nz][axis];
    for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
      let value = 0;
      for (let d = -radius; d <= radius; d += 1) {
        const coord = [x, y, z][axis] + d;
        if (coord < 0 || coord >= n) continue;
        const xx = axis === 0 ? coord : x;
        const yy = axis === 1 ? coord : y;
        const zz = axis === 2 ? coord : z;
        value += field[xx + nx * (yy + ny * zz)] * kernel[d + radius];
      }
      next[x + nx * (y + ny * z)] = value;
    }
    field.set(next);
  };
  pass(0);
  pass(1);
  pass(2);
}

function surfaceNets(field: Float32Array, nx: number, ny: number, nz: number, origin: { x: number; y: number; z: number }) {
  const level = 0.5;
  const cw = nx - 1, ch = ny - 1, cd = nz - 1;
  const vid = new Int32Array(cw * ch * cd).fill(-1);
  const positions: number[] = [];
  const at = (x: number, y: number, z: number) => field[x + nx * (y + ny * z)];
  const cell = (x: number, y: number, z: number) => x + cw * (y + ch * z);
  for (let z = 0; z < cd; z += 1) for (let y = 0; y < ch; y += 1) for (let x = 0; x < cw; x += 1) {
    const corners = [
      at(x, y, z), at(x + 1, y, z), at(x, y + 1, z), at(x + 1, y + 1, z),
      at(x, y, z + 1), at(x + 1, y, z + 1), at(x, y + 1, z + 1), at(x + 1, y + 1, z + 1),
    ];
    let inside = 0;
    for (const value of corners) if (value >= level) inside += 1;
    if (inside === 0 || inside === 8) continue;
    const edges: [number, number, number, number][] = [
      [0, 1, 1, 0], [0, 2, 0, 1], [0, 4, 0, 0],
    ];
    const cornerPos = [
      [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
    ];
    let sx = 0, sy = 0, sz = 0, count = 0;
    const pairs: [number, number][] = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    for (const [left, right] of pairs) {
      const a = corners[left], b = corners[right];
      if ((a >= level) === (b >= level)) continue;
      const t = (level - a) / (b - a || 1e-6);
      const pa = cornerPos[left], pb = cornerPos[right];
      sx += x + pa[0] + (pb[0] - pa[0]) * t;
      sy += y + pa[1] + (pb[1] - pa[1]) * t;
      sz += z + pa[2] + (pb[2] - pa[2]) * t;
      count += 1;
    }
    if (!count) continue;
    vid[cell(x, y, z)] = positions.length / 3;
    positions.push(origin.x + (sx / count + 0.5) * CELL, origin.y + (sy / count + 0.5) * CELL, origin.z + (sz / count + 0.5) * CELL);
    void edges;
  }
  const indices: number[] = [];
  const quad = (ids: number[], flip: boolean) => {
    if (ids.some((id) => id < 0)) return;
    if (flip) indices.push(ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]);
    else indices.push(ids[0], ids[2], ids[1], ids[0], ids[3], ids[2]);
  };
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    const a = at(x, y, z), b = at(x + 1, y, z);
    if ((a >= level) === (b >= level)) continue;
    quad([
      vid[cell(x, y - 1, z - 1)], vid[cell(x, y, z - 1)], vid[cell(x, y, z)], vid[cell(x, y - 1, z)],
    ], a >= level);
  }
  for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) for (let y = 0; y < ny - 1; y += 1) {
    const a = at(x, y, z), b = at(x, y + 1, z);
    if ((a >= level) === (b >= level)) continue;
    quad([
      vid[cell(x - 1, y, z - 1)], vid[cell(x - 1, y, z)], vid[cell(x, y, z)], vid[cell(x, y, z - 1)],
    ], a >= level);
  }
  for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) for (let z = 0; z < nz - 1; z += 1) {
    const a = at(x, y, z), b = at(x, y, z + 1);
    if ((a >= level) === (b >= level)) continue;
    quad([
      vid[cell(x - 1, y - 1, z)], vid[cell(x, y - 1, z)], vid[cell(x, y, z)], vid[cell(x - 1, y, z)],
    ], a >= level);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function distToSegments(segments: { ox: number; oz: number; dx: number; dz: number; length: number; width: number }[], x: number, z: number) {
  let best = Infinity;
  let width = 8;
  for (const segment of segments) {
    const t = Math.max(0, Math.min(segment.length, (x - segment.ox) * segment.dx + (z - segment.oz) * segment.dz));
    const d = Math.hypot(x - (segment.ox + segment.dx * t), z - (segment.oz + segment.dz * t));
    if (d < best) { best = d; width = segment.width; }
  }
  return { distance: best, width };
}

function segmentsOf(points: Pt[], width: number) {
  const out: { ox: number; oz: number; dx: number; dz: number; length: number; width: number }[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    let dx = to.x - from.x, dz = to.z - from.z;
    let length = Math.hypot(dx, dz);
    if (length < 0.5) continue;
    dx /= length; dz /= length;
    let ox = from.x, oz = from.z;
    if (index === 1) { ox -= dx * 10; oz -= dz * 10; length += 10; }
    else { ox -= dx * (width / 2); oz -= dz * (width / 2); length += width / 2; }
    if (index === points.length - 1) length += 10;
    else length += width / 2;
    out.push({ ox, oz, dx, dz, length, width });
  }
  return out;
}

function clipOpenings(segment: { ox: number; oz: number; dx: number; dz: number; length: number; width: number }, openings: { x: number; z: number; radius: number }[]) {
  const cut: [number, number][] = [];
  for (const opening of openings) {
    const ax = segment.ox - opening.x, az = segment.oz - opening.z;
    const b = 2 * (ax * segment.dx + az * segment.dz);
    const c = ax * ax + az * az - opening.radius * opening.radius;
    const disc = b * b - 4 * c;
    if (disc < 0) continue;
    const root = Math.sqrt(disc);
    const t0 = Math.max(0, (-b - root) / 2);
    const t1 = Math.min(segment.length, (-b + root) / 2);
    if (t1 - t0 > 0.2) cut.push([t0, t1]);
  }
  if (!cut.length) return [segment];
  cut.sort((a, b) => a[0] - b[0]);
  const kept: typeof segment[] = [];
  let cursor = 0;
  const emit = (from: number, to: number) => {
    if (to - from < 0.5) return;
    kept.push({ ...segment, ox: segment.ox + segment.dx * from, oz: segment.oz + segment.dz * from, length: to - from });
  };
  for (const [from, to] of cut) { emit(cursor, from); cursor = to; }
  emit(cursor, segment.length);
  return kept;
}

function closeJoin(meshes: Map<string, Mesh>, job: { x: number; z: number; gap: number; components: string[] }) {
  const reach = job.gap / 2 + 12;
  const origin = { x: job.x - reach, y: 0, z: job.z - reach };
  const nx = Math.ceil((reach * 2) / CELL) + 3;
  const ny = Math.ceil(28 / CELL) + 2;
  const nz = nx;
  const solid = new Uint8Array(nx * ny * nz);
  const side = new Uint8Array(nx * ny * nz);
  job.components.forEach((label, index) => {
    const mesh = meshes.get(label);
    if (mesh) stamp(mesh, origin, nx, ny, nz, solid, side, index === 0 ? 1 : 2);
  });
  let topA = 0, topB = 0;
  const near = job.gap / 2 + 3;
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    const index = x + nx * (y + ny * z);
    if (!solid[index]) continue;
    const wx = origin.x + (x + 0.5) * CELL;
    const wy = origin.y + (y + 0.5) * CELL;
    const wz = origin.z + (z + 0.5) * CELL;
    if (Math.hypot(wx - job.x, wz - job.z) > near) continue;
    if (side[index] & 1) topA = Math.max(topA, wy);
    if (side[index] & 2) topB = Math.max(topB, wy);
    if (job.components.length < 2) topB = Math.max(topB, wy);
  }
  if (job.components.length < 2) topA = topB;
  const lowerTop = Math.min(topA || 24, topB || 24);
  const radius = Math.max(job.gap / 2 + 1, 1.5);
  const radiusCells = radius / CELL;
  const distSolid = distanceTo(solid, nx, ny, nz, true);
  const dilated = new Uint8Array(solid.length);
  for (let index = 0; index < solid.length; index += 1) if (distSolid[index] <= radiusCells * radiusCells) dilated[index] = 1;
  const distEmpty = distanceTo(dilated, nx, ny, nz, false);
  const added = new Uint8Array(solid.length);
  const sphere = job.gap + 4;
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    const index = x + nx * (y + ny * z);
    if (!dilated[index] || distEmpty[index] < radiusCells * radiusCells || solid[index]) continue;
    const wx = origin.x + (x + 0.5) * CELL;
    const wy = origin.y + (y + 0.5) * CELL;
    const wz = origin.z + (z + 0.5) * CELL;
    if (wy > lowerTop) continue;
    const midY = Math.max(1, Math.min(lowerTop * 0.45, 8));
    if (Math.hypot(wx - job.x, wy - midY, wz - job.z) > sphere) continue;
    added[index] = 1;
  }
  const fillet = Math.min(3, Math.max(1, job.gap * 0.35));
  const filletCells = fillet / CELL;
  const foot = new Uint8Array(nx * nz);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    for (let y = 0; y < ny; y += 1) if (added[x + nx * (y + ny * z)]) { foot[x + nx * z] = 1; break; }
  }
  const footDist = new Float64Array(nx * nz).fill(1e8);
  const line = new Float64Array(Math.max(nx, nz));
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) line[x] = foot[x + nx * z] ? 0 : 1e8;
    const row = edt1(line.subarray(0, nx));
    for (let x = 0; x < nx; x += 1) footDist[x + nx * z] = row[x];
  }
  for (let x = 0; x < nx; x += 1) {
    for (let z = 0; z < nz; z += 1) line[z] = footDist[x + nx * z];
    const row = edt1(line.subarray(0, nz));
    for (let z = 0; z < nz; z += 1) footDist[x + nx * z] = row[z];
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    const d = Math.sqrt(footDist[x + nx * z]);
    if (d >= filletCells) continue;
    for (let y = 0; y < ny; y += 1) {
      const yCell = (origin.y + (y + 0.5) * CELL) / CELL;
      if (yCell >= filletCells) break;
      if ((d - filletCells) ** 2 + (yCell - filletCells) ** 2 < filletCells * filletCells) added[x + nx * (y + ny * z)] = 0;
    }
  }
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    const index = x + nx * (y + ny * z);
    if (added[index] || !solid[index]) continue;
    const neighbor = added[index - 1] || added[index + 1] || added[index - nx] || added[index + nx] || added[index - nx * ny] || added[index + nx * ny];
    if (neighbor) added[index] = 1;
  }
  const field = new Float32Array(added.length);
  for (let index = 0; index < added.length; index += 1) field[index] = added[index] ? 1 : 0;
  blur(field, nx, ny, nz);
  return { mesh: surfaceNets(field, nx, ny, nz, origin), lowerTop: Number(lowerTop.toFixed(1)) };
}

async function locateCircles(points: Pt[]) {
  const image = sharp(SHOT);
  const meta = await image.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const raw = await image.removeAlpha().raw().toBuffer();
  const step = 3;
  const sw = Math.ceil(width / step);
  const sh = Math.ceil(height / step);
  const lum = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y += 1) for (let x = 0; x < sw; x += 1) {
    const px = Math.min(width - 1, x * step), py = Math.min(height - 1, y * step);
    const i = (py * width + px) * 3;
    lum[y * sw + x] = raw[i] + raw[i + 1] + raw[i + 2];
  }
  const edge = new Uint8Array(sw * sh);
  for (let y = 1; y < sh - 1; y += 1) for (let x = 1; x < sw - 1; x += 1) {
    const gx = lum[y * sw + x + 1] - lum[y * sw + x - 1];
    const gy = lum[(y + 1) * sw + x] - lum[(y - 1) * sw + x];
    if (lum[y * sw + x] > 80 && gx * gx + gy * gy > 35 * 35) edge[y * sw + x] = 1;
  }
  const dist = new Float32Array(sw * sh).fill(1e6);
  const queue: number[] = [];
  for (let i = 0; i < edge.length; i += 1) if (edge[i]) { dist[i] = 0; queue.push(i); }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head];
    const x = at % sw, y = Math.floor(at / sw);
    for (const neighbor of [x > 0 ? at - 1 : -1, x + 1 < sw ? at + 1 : -1, y > 0 ? at - sw : -1, y + 1 < sh ? at + sw : -1]) {
      if (neighbor < 0 || dist[neighbor] <= dist[at] + 1) continue;
      dist[neighbor] = dist[at] + 1;
      queue.push(neighbor);
    }
  }
  const scale = 50 / 106.4;
  const samples = points.filter((_, index) => index % 40 === 0);
  const orientations = [
    (x: number, z: number, ox: number, oz: number) => [(z - oz) / scale, (x - ox) / scale],
    (x: number, z: number, ox: number, oz: number) => [(x - ox) / scale, (oz - z) / scale],
    (x: number, z: number, ox: number, oz: number) => [(oz - z) / scale, (ox - x) / scale],
    (x: number, z: number, ox: number, oz: number) => [(ox - x) / scale, (z - oz) / scale],
  ];
  let best = { score: Infinity, orient: 0, ox: 0, oz: 0 };
  for (let orient = 0; orient < orientations.length; orient += 1) {
    const project = orientations[orient];
    for (let ox = -80; ox <= 280; ox += 12) for (let oz = -620; oz <= -120; oz += 12) {
      let sum = 0, n = 0;
      for (const point of samples) {
        const [px, py] = project(point.x, point.z, ox, oz);
        const x = Math.round(px / step), y = Math.round(py / step);
        if (x < 1 || y < 1 || x >= sw - 1 || y >= sh - 1) continue;
        sum += dist[y * sw + x];
        n += 1;
      }
      if (n < samples.length * 0.45) continue;
      const score = (sum / n) * step * scale;
      if (score < best.score) best = { score, orient, ox, oz };
    }
  }
  const circles = [
    { px: 83.4, py: 174.2 }, { px: 391.3, py: 252.6 }, { px: 302.7, py: 279.9 }, { px: 372.6, py: 414.8 }, { px: 633.1, py: 418.1 },
  ];
  const project = orientations[best.orient];
  const sites = circles.map((circle) => {
    let site = { x: 0, z: 0 };
    let found = 1e9;
    for (const point of points) {
      const [px, py] = project(point.x, point.z, best.ox, best.oz);
      const d = Math.hypot(px - circle.px, py - circle.py);
      if (d < found) { found = d; site = point; }
    }
    return { ...circle, x: Number(site.x.toFixed(1)), z: Number(site.z.toFixed(1)), snapFt: Number((found * scale).toFixed(1)) };
  });
  const inverse = [
    (px: number, py: number, ox: number, oz: number) => ({ x: ox + py * scale, z: oz + px * scale }),
    (px: number, py: number, ox: number, oz: number) => ({ x: ox + px * scale, z: oz - py * scale }),
    (px: number, py: number, ox: number, oz: number) => ({ x: ox - py * scale, z: oz - px * scale }),
    (px: number, py: number, ox: number, oz: number) => ({ x: ox - px * scale, z: oz + py * scale }),
  ];
  const placed = circles.map((circle) => {
    const site = inverse[best.orient](circle.px, circle.py, best.ox, best.oz);
    return { px: circle.px, py: circle.py, x: Number(site.x.toFixed(1)), z: Number(site.z.toFixed(1)) };
  });
  return { residualFt: Number(best.score.toFixed(2)), orient: best.orient, circles: placed, snapped: sites };
}

async function main() {
  const book = JSON.parse(readFileSync(UNIONS, "utf8")) as { unions: Join[] };
  const report = JSON.parse(readFileSync(path.join(REVIEW, "joins-report.json"), "utf8")) as { widerThanLimit: { pieces: string[]; gap: number; x: number; z: number }[] };
  const pathBook = NO_CIRCULATION ? { paths: [] as { id: string; kind?: string; points: Pt[] }[] } : JSON.parse(readFileSync(PATHS, "utf8")) as { paths: { id: string; kind?: string; points: Pt[] }[] };
  const plan = NO_CIRCULATION ? { doors: [] as { id: string; kind?: string; width?: number; position?: Pt }[] } : JSON.parse(readFileSync(PLAN, "utf8")) as { doors: { id: string; kind?: string; width?: number; position?: Pt }[] };
  const openings = plan.doors.filter((door) => door.kind === "existing" && door.position).map((door) => ({ x: door.position!.x, z: door.position!.z, radius: (door.width ?? 8) / 2 + 4 + 10 }));
  const swept = pathBook.paths.filter((item) => item.kind !== "entrance" && item.id !== "P02" && item.id !== "P07" && item.points.length >= 2)
    .flatMap((item) => segmentsOf(item.points, item.kind === "main" ? 10 : 8).flatMap((segment) => clipOpenings(segment, openings.map((opening) => ({ ...opening, radius: opening.radius + segment.width / 2 - 4 })))));
  const files = readdirSync(SOURCE).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  const meshes = new Map<string, Mesh>();
  const dots: { x: number; z: number; label: string }[] = [];
  for (const file of files) {
    const label = file.match(/(\d+)/)?.[1] ?? file;
    const mesh = readObj(path.join(SOURCE, file));
    meshes.set(label, mesh);
    for (let index = 0; index < mesh.positions.length; index += 90) {
      const y = mesh.positions[index + 1];
      if (y > 1 && y < 18) dots.push({ x: mesh.positions[index], z: mesh.positions[index + 2], label });
    }
  }
  const located = await locateCircles(dots);
  console.log(`circle residual ${located.residualFt} ft`);
  const jobs: { id: string; x: number; z: number; gap: number; components: string[]; pieces: string[]; status: "proposed" | "approved"; record: Join | null }[] = [];
  for (const join of book.unions) {
    if (join.droppedReason && !join.droppedReason.includes("redundant") && !join.droppedReason.startsWith("D03")) delete join.droppedReason;
    if (!join.id.startsWith("J") || join.droppedReason || !join.site || !join.gap) continue;
    jobs.push({ id: join.id, x: join.site.x, z: join.site.z, gap: join.gap, components: join.components, pieces: join.pieces ?? [], status: "proposed", record: join });
  }
  let next = Math.max(0, ...book.unions.map((join) => Number(join.id.replace(/\D/g, "")) || 0)) + 1;
  for (const wider of report.widerThanLimit) {
    if (wider.gap > 15) continue;
    if (jobs.some((job) => Math.hypot(job.x - wider.x, job.z - wider.z) < 8)) continue;
    const components = [...new Set(wider.pieces.map((piece) => piece.split(":")[0]))];
    const id = `J${String(next).padStart(2, "0")}`;
    next += 1;
    const record: Join = { id, components, pieces: wider.pieces, site: { x: wider.x, z: wider.z }, gap: wider.gap, status: "proposed", method: "closing", applied: false };
    book.unions.push(record);
    jobs.push({ id, x: wider.x, z: wider.z, gap: wider.gap, components, pieces: wider.pieces, status: "proposed", record });
  }
  const circled: { id: string; x: number; z: number }[] = [];
  if (located.residualFt <= 8) {
    for (const circle of located.circles) {
      const near = jobs.find((job) => Math.hypot(job.x - circle.x, job.z - circle.z) < 12);
      if (near) {
        near.status = "approved";
        circled.push({ id: near.id, x: near.x, z: near.z });
        continue;
      }
      const id = `J${String(next).padStart(2, "0")}`;
      next += 1;
      const nearDots = dots.filter((dot) => Math.hypot(dot.x - circle.x, dot.z - circle.z) < 22);
      let measured: { gap: number; x: number; z: number; components: string[] } | null = null;
      for (let a = 0; a < nearDots.length; a += 4) for (let b = a + 1; b < nearDots.length; b += 6) {
        const left = nearDots[a], right = nearDots[b];
        const gap = Math.hypot(left.x - right.x, left.z - right.z);
        if (gap < 1.5 || gap > 15) continue;
        const x = (left.x + right.x) / 2, z = (left.z + right.z) / 2;
        if (Math.hypot(x - circle.x, z - circle.z) > 6) continue;
        if (!measured || gap < measured.gap) measured = { gap, x, z, components: [...new Set([left.label, right.label])] };
      }
      if (!measured) {
        console.log(`${id} circle at ${circle.x}, ${circle.z} has no facing pair within 25 ft`);
        continue;
      }
      const record: Join = { id, components: measured.components, site: { x: Number(measured.x.toFixed(1)), z: Number(measured.z.toFixed(1)) }, gap: Number(measured.gap.toFixed(1)), status: "approved", method: "closing", applied: false };
      book.unions.push(record);
      jobs.push({ id, x: record.site!.x, z: record.site!.z, gap: record.gap!, components: measured.components, pieces: [], status: "approved", record });
      circled.push({ id, x: record.site!.x, z: record.site!.z });
      console.log(`${id} circled gap ${record.gap} ft at ${record.site!.x}, ${record.site!.z}`);
    }
  }
  const skipped: { id: string; reason: string }[] = [];
  const built: { id: string; mesh: Mesh; volume: number }[] = [];
  const wasm = await loadBooleanKernel();
  for (const job of jobs) {
    if (job.gap > 15) {
      skipped.push({ id: job.id, reason: "gap over 15 ft" });
      continue;
    }
    const hit = distToSegments(swept, job.x, job.z);
    const opening = plan.doors.find((door) => door.kind === "existing" && door.position && Math.hypot(door.position.x - job.x, door.position.z - job.z) <= (door.width ?? 8) / 2);
    if (job.id === "J30" || hit.distance < hit.width / 2) {
      const reason = job.id === "J30" ? "sits in front of the P01 tunnel" : `sits in a swept tunnel, ${hit.distance.toFixed(1)} ft from the centerline`;
      skipped.push({ id: job.id, reason });
      if (job.record) { job.record.applied = false; job.record.droppedReason = reason; job.record.status = "removed"; }
      console.log(`${job.id} skipped, tunnel`);
      continue;
    }
    if (opening && Math.hypot(opening.position!.x - job.x, opening.position!.z - job.z) <= (opening.width ?? 8) / 2) {
      skipped.push({ id: job.id, reason: `sits in existing opening ${opening.id}` });
      if (job.record) { job.record.applied = false; job.record.droppedReason = skipped[skipped.length - 1].reason; job.record.status = "removed"; }
      console.log(`${job.id} skipped, ${opening.id}`);
      continue;
    }
    const closed = closeJoin(meshes, job);
    let mesh = closed.mesh;
    if (mesh.indices.length < 12) {
      skipped.push({ id: job.id, reason: job.gap <= 2 ? "closing misbehaved on a slit" : "closing produced no surface" });
      if (job.record) { job.record.applied = false; job.record.droppedReason = skipped[skipped.length - 1].reason; }
      console.log(`${job.id} empty`);
      continue;
    }
    let probe = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    if (probe.volume() < 0) {
      const flipped = Uint32Array.from(mesh.indices);
      for (let index = 0; index < flipped.length; index += 3) [flipped[index + 1], flipped[index + 2]] = [flipped[index + 2], flipped[index + 1]];
      mesh = { positions: mesh.positions, indices: flipped };
      probe.delete();
      probe = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    }
    const volume = probe.volume();
    const ok = probe.status() === "NoError" && volume > 2;
    probe.delete();
    if (!ok) {
      skipped.push({ id: job.id, reason: job.gap <= 2 ? "closing misbehaved on a slit; no clean fallback volume" : "closing misbehaved" });
      if (job.record) { job.record.applied = false; job.record.droppedReason = skipped[skipped.length - 1].reason; }
      console.log(`${job.id} misbehaved`);
      continue;
    }
    built.push({ id: job.id, mesh, volume });
    if (job.record) {
      job.record.method = "closing";
      job.record.status = job.status;
      job.record.applied = true;
      delete job.record.droppedReason;
    }
    console.log(`${job.id} closing ${volume.toFixed(1)} cu ft, top ${closed.lowerTop}`);
  }
  const batch: unknown[] = [];
  const originals = new Map<string, { manifold: { volume: () => number; delete: () => void } }>();
  for (const [label, mesh] of meshes) {
    const manifold = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    originals.set(label, { manifold });
    batch.push(manifold);
  }
  const bridges = new Map<string, { manifold: { volume: () => number; delete: () => void; status: () => string } }>();
  for (const bridge of built) {
    const manifold = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: bridge.mesh.positions, triVerts: bridge.mesh.indices }));
    if (manifold.status() !== "NoError") {
      skipped.push({ id: bridge.id, reason: manifold.status() });
      manifold.delete();
      continue;
    }
    bridges.set(bridge.id, { manifold });
    batch.push(manifold);
  }
  const united = wasm.Manifold.union(batch as never);
  console.log(`batch ${united.status()} volume ${united.volume().toFixed(1)}`);
  if (united.status() !== "NoError") throw new Error(`Batch union ${united.status()}`);
  mkdirSync(OUT, { recursive: true });
  mkdirSync(path.join(OUT, "bridges"), { recursive: true });
  for (const name of readdirSync(OUT)) if (/^component-\d+\.obj$/.test(name)) unlinkSync(path.join(OUT, name));
  for (const bridge of built) if (bridges.has(bridge.id)) writeObj(path.join(OUT, "bridges", `bridge-${bridge.id}.obj`), bridge.mesh.positions, bridge.mesh.indices);
  const parts = united.decompose();
  const claimed = new Set<string>();
  for (const part of parts) {
    const owners: string[] = [];
    for (const [label, original] of originals) {
      const hit = wasm.Manifold.intersection(part, original.manifold as never);
      const volume = hit.volume();
      hit.delete();
      if (volume > 5) owners.push(label);
    }
    if (!owners.length || part.volume() < 20) { part.delete(); continue; }
    owners.sort();
    const raw = part.getMesh();
    const stride = raw.numProp || 3;
    const count = raw.vertProperties.length / stride;
    const positions = new Float32Array(count * 3);
    for (let index = 0; index < count; index += 1) {
      positions[index * 3] = raw.vertProperties[index * stride];
      positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
      positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
    }
    writeObj(path.join(OUT, `component-${owners[0]}.obj`), positions, raw.triVerts);
    for (const owner of owners) claimed.add(owner);
    console.log(`part ${part.volume().toFixed(0)} -> ${owners.join("+")}`);
    part.delete();
  }
  for (const label of meshes.keys()) if (!claimed.has(label)) copyFileSync(path.join(SOURCE, `component-${label}.obj`), path.join(OUT, `component-${label}.obj`));
  copyFileSync(path.join(SOURCE, "floor.obj"), path.join(OUT, "floor.obj"));
  writeFileSync(UNIONS, `${JSON.stringify(book, null, 2)}\n`);
  mkdirSync(REVIEW, { recursive: true });
  writeFileSync(path.join(REVIEW, "organic-joins.json"), `${JSON.stringify({ circleResidualFt: located.residualFt, circles: located.circles, circled, built: built.map((bridge) => bridge.id), skipped }, null, 2)}\n`);
  united.delete();
  console.log(JSON.stringify({ built: built.length, skipped, circleResidualFt: located.residualFt, circled }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
