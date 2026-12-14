import { createWriteStream } from "node:fs";
import type { Mesh } from "./load-clusters";

const VOXEL = 0.5;

export type Grid = {
  ox: number;
  oy: number;
  oz: number;
  voxel: number;
  nx: number;
  ny: number;
  nz: number;
  solid: Uint8Array;
};

export type Sample = {
  x: number;
  z: number;
  s: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  top: number;
  underside: number;
  thickness: number;
  planK: number;
  peak: boolean;
  gap0: number;
  gap1: number;
};

export type Role = "pier" | "wall" | "ledge" | "canopy";

export type Stretch = { role: Role; fromFt: number; toFt: number };

export type Reading = {
  samples: Sample[];
  peaks: { x: number; z: number; top: number; planK: number }[];
  stretches: Stretch[];
};

function idx(g: Grid, x: number, y: number, z: number) {
  return x + g.nx * (y + g.ny * z);
}
function vx(g: Grid, x: number) { return Math.round((x - g.ox) / g.voxel); }
function vy(g: Grid, y: number) { return Math.round((y - g.oy) / g.voxel); }
function vz(g: Grid, z: number) { return Math.round((z - g.oz) / g.voxel); }

function inGrid(g: Grid, x: number, y: number, z: number) {
  return x >= 0 && y >= 0 && z >= 0 && x < g.nx && y < g.ny && z < g.nz;
}

function emptyGrid(ox: number, oy: number, oz: number, nx: number, ny: number, nz: number): Grid {
  return { ox, oy, oz, voxel: VOXEL, nx, ny, nz, solid: new Uint8Array(nx * ny * nz) };
}

export function worldBox(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function mark(g: Grid, x: number, y: number, z: number) {
  const ix = vx(g, x), iy = vy(g, y), iz = vz(g, z);
  if (!inGrid(g, ix, iy, iz)) return;
  g.solid[idx(g, ix, iy, iz)] = 1;
}

/** Shell the triangles, close 1 voxel gaps, flood the outside, keep the interior. */
export function voxelize(mesh: Mesh, pad = 8): Grid {
  const box = worldBox(mesh);
  const ox = Math.floor(box.minX - pad);
  const oy = Math.floor(Math.min(0, box.minY) - 1);
  const oz = Math.floor(box.minZ - pad);
  const nx = Math.ceil((box.maxX + pad - ox) / VOXEL) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / VOXEL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / VOXEL) + 1;
  if (nx * ny * nz > 12_000_000) throw new Error(`Voxel grid ${nx}x${ny}x${nz} is too large`);
  const g = emptyGrid(ox, oy, oz, nx, ny, nz);
  const p = mesh.positions;
  const id = mesh.indices;
  for (let t = 0; t < id.length; t += 3) {
    const ia = id[t] * 3, ib = id[t + 1] * 3, ic = id[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const edge = Math.max(Math.hypot(abx, aby, abz), Math.hypot(acx, acy, acz), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (VOXEL * 0.8)));
    for (let i = 0; i <= n; i += 1) {
      for (let j = 0; j <= n - i; j += 1) {
        const su = i / n, sv = j / n;
        mark(g, ax + abx * su + acx * sv, ay + aby * su + acy * sv, az + abz * su + acz * sv);
      }
    }
  }
  const shell = g.solid;
  const dilated = new Uint8Array(shell.length);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (!shell[idx(g, x, y, z)]) continue;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (inGrid(g, xx, yy, zz)) dilated[idx(g, xx, yy, zz)] = 1;
    }
  }
  const outside = new Uint8Array(shell.length);
  const queue: number[] = [];
  const push = (x: number, y: number, z: number) => {
    if (!inGrid(g, x, y, z)) return;
    const i = idx(g, x, y, z);
    if (outside[i] || dilated[i]) return;
    outside[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) push(x, y, z);
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    const z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  let interior = 0;
  for (let i = 0; i < outside.length; i += 1) {
    g.solid[i] = outside[i] ? 0 : 1;
    if (g.solid[i] && !dilated[i]) interior += 1;
  }
  if (interior < 20) g.solid.set(dilated);
  return g;
}

function columnIntervals(g: Grid, x: number, z: number) {
  const spans: [number, number][] = [];
  let start = -1;
  for (let y = 0; y < g.ny; y += 1) {
    const on = g.solid[idx(g, x, y, z)] === 1;
    if (on && start < 0) start = y;
    if (!on && start >= 0) { spans.push([start, y - 1]); start = -1; }
  }
  if (start >= 0) spans.push([start, g.ny - 1]);
  return spans;
}

function thin(mask: Uint8Array, w: number, h: number) {
  const on = (x: number, y: number, src: Uint8Array) => (x >= 0 && y >= 0 && x < w && y < h && src[y * w + x] ? 1 : 0);
  let changed = true;
  let guard = 0;
  while (changed && guard < 80) {
    changed = false;
    guard += 1;
    for (const step of [0, 1]) {
      const kill: number[] = [];
      for (let y = 1; y < h - 1; y += 1) for (let x = 1; x < w - 1; x += 1) {
        if (!mask[y * w + x]) continue;
        const p2 = on(x, y - 1, mask), p3 = on(x + 1, y - 1, mask), p4 = on(x + 1, y, mask), p5 = on(x + 1, y + 1, mask);
        const p6 = on(x, y + 1, mask), p7 = on(x - 1, y + 1, mask), p8 = on(x - 1, y, mask), p9 = on(x - 1, y - 1, mask);
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
        let A = 0;
        for (let k = 0; k < 8; k += 1) if (seq[k] === 0 && seq[k + 1] === 1) A += 1;
        if (A !== 1) continue;
        if (step === 0) {
          if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue;
        } else if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue;
        kill.push(y * w + x);
      }
      if (kill.length) changed = true;
      for (const i of kill) mask[i] = 0;
    }
  }
}

function footprintOf(g: Grid) {
  const fp = new Uint8Array(g.nx * g.nz);
  let minX = g.nx, maxX = 0, minZ = g.nz, maxZ = 0;
  for (let z = 0; z < g.nz; z += 1) for (let x = 0; x < g.nx; x += 1) {
    for (let y = 0; y < g.ny; y += 1) {
      if (!g.solid[idx(g, x, y, z)]) continue;
      const wy = g.oy + y * g.voxel;
      if (wy < -0.25) continue;
      fp[z * g.nx + x] = 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      break;
    }
  }
  return { fp, minX, maxX, minZ, maxZ };
}

function traceSkeleton(fp: Uint8Array, w: number, h: number) {
  const sk = new Uint8Array(fp);
  thin(sk, w, h);
  const neigh = (x: number, y: number) => {
    const out: [number, number][] = [];
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      if (!dx && !dy) continue;
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && sk[yy * w + xx]) out.push([xx, yy]);
    }
    return out;
  };
  const used = new Set<string>();
  const key = (a: number, b: number, c: number, d: number) => (a < c || (a === c && b <= d) ? `${a},${b},${c},${d}` : `${c},${d},${a},${b}`);
  const lines: [number, number][][] = [];
  const cells: [number, number][] = [];
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (sk[y * w + x]) cells.push([x, y]);
  const starts = cells.filter(([x, y]) => neigh(x, y).length !== 2);
  const seeds = starts.length ? starts : cells.slice(0, 1);
  for (const [sx, sy] of seeds) {
    for (const [nx, ny] of neigh(sx, sy)) {
      const ek = key(sx, sy, nx, ny);
      if (used.has(ek)) continue;
      const line: [number, number][] = [[sx, sy], [nx, ny]];
      used.add(ek);
      let px = sx, py = sy, cx = nx, cy = ny;
      for (let guard = 0; guard < cells.length + 2; guard += 1) {
        const next = neigh(cx, cy).filter(([x, y]) => !(x === px && y === py));
        if (next.length !== 1) break;
        const [nx2, ny2] = next[0];
        const ek2 = key(cx, cy, nx2, ny2);
        if (used.has(ek2)) break;
        used.add(ek2);
        line.push([nx2, ny2]);
        px = cx; py = cy; cx = nx2; cy = ny2;
      }
      if (line.length > 3) lines.push(line);
    }
  }
  return lines;
}

function profileAt(g: Grid, x: number, z: number) {
  const ix = vx(g, x), iz = vz(g, z);
  let top = 0, under = Infinity, thick = 0, any = false;
  const y0 = Math.max(0, vy(g, -0.25));
  for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) {
    const xx = ix + dx, zz = iz + dz;
    if (!inGrid(g, xx, 0, zz)) continue;
    const spans = columnIntervals(g, xx, zz).filter((span) => g.oy + span[1] * g.voxel >= -0.25);
    if (!spans.length) continue;
    any = true;
    const low = g.oy + spans[0][0] * g.voxel;
    const high = g.oy + spans[spans.length - 1][1] * g.voxel;
    if (high > top) top = high;
    if (low < under) under = low;
  }
  let gap0 = 0, gap1 = 0;
  if (inGrid(g, ix, 0, iz)) {
    const spans = columnIntervals(g, ix, iz).filter((span) => g.oy + span[1] * g.voxel >= -0.25);
    let widest = 0;
    for (let s = 0; s < spans.length - 1; s += 1) {
      const a = g.oy + (spans[s][1] + 1) * g.voxel;
      const b = g.oy + spans[s + 1][0] * g.voxel;
      if (b - a > widest) { widest = b - a; gap0 = a; gap1 = b; }
    }
  }
  if (!any) return { top: 0, underside: 0, thickness: 0, gap0: 0, gap1: 0 };
  if (under < 0.4) under = 0;
  const ix0 = vx(g, x), iz0 = vz(g, z);
  let radius = 0;
  for (let r = 1; r < 40; r += 1) {
    let hit = false;
    for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r]]) {
      const xx = ix0 + dx, zz = iz0 + dz;
      if (!inGrid(g, xx, y0, zz) || !columnSolid(g, xx, zz)) { hit = true; break; }
    }
    if (hit) { radius = (r - 1) * g.voxel; break; }
    radius = r * g.voxel;
  }
  thick = radius * 2;
  return { top, underside: under, thickness: thick, gap0, gap1 };
}

function columnSolid(g: Grid, x: number, z: number) {
  if (!inGrid(g, x, 0, z)) return false;
  for (let y = 0; y < g.ny; y += 1) if (g.solid[idx(g, x, y, z)] && g.oy + y * g.voxel >= -0.25) return true;
  return false;
}

function resample(points: { x: number; z: number }[], step: number) {
  if (points.length < 2) return points;
  const out = [points[0]];
  let prev = points[0];
  let remain = step;
  for (let i = 1; i < points.length; i += 1) {
    let x = prev.x, z = prev.z;
    let tx = points[i].x - x, tz = points[i].z - z;
    let dist = Math.hypot(tx, tz);
    while (dist >= remain && dist > 1e-6) {
      x += (tx / dist) * remain;
      z += (tz / dist) * remain;
      out.push({ x, z });
      tx = points[i].x - x;
      tz = points[i].z - z;
      dist = Math.hypot(tx, tz);
      remain = step;
    }
    remain -= dist;
    prev = points[i];
  }
  const last = points[points.length - 1];
  if (Math.hypot(last.x - out[out.length - 1].x, last.z - out[out.length - 1].z) > step * 0.4) out.push(last);
  return out;
}

export function readForm(g: Grid): Reading {
  const { fp, minX, maxX, minZ, maxZ } = footprintOf(g);
  const w = maxX - minX + 3;
  const h = maxZ - minZ + 3;
  const local = new Uint8Array(w * h);
  for (let z = minZ; z <= maxZ; z += 1) for (let x = minX; x <= maxX; x += 1) {
    if (fp[z * g.nx + x]) local[(z - minZ + 1) * w + (x - minX + 1)] = 1;
  }
  const lines = traceSkeleton(local, w, h);
  const branches: Sample[][] = [];
  for (const line of lines) {
    const raw = line.map(([x, y]) => ({ x: g.ox + (x + minX - 1) * g.voxel, z: g.oz + (y + minZ - 1) * g.voxel }));
    let length = 0;
    for (let i = 1; i < raw.length; i += 1) length += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].z - raw[i - 1].z);
    if (length < 4) continue;
    const pts = resample(raw, VOXEL);
    let s = 0;
    const samples: Sample[] = pts.map((p, i) => {
      if (i > 0) s += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      let tx = next.x - prev.x, tz = next.z - prev.z;
      const L = Math.hypot(tx, tz) || 1;
      tx /= L; tz /= L;
      const prof = profileAt(g, p.x, p.z);
      return { x: p.x, z: p.z, s, tx, tz, nx: -tz, nz: tx, top: prof.top, underside: prof.underside, thickness: prof.thickness, planK: 0, peak: false, gap0: prof.gap0, gap1: prof.gap1 };
    });
    for (let i = 1; i < samples.length - 1; i += 1) {
      const ax = samples[i].x - samples[i - 1].x, az = samples[i].z - samples[i - 1].z;
      const bx = samples[i + 1].x - samples[i].x, bz = samples[i + 1].z - samples[i].z;
      const al = Math.hypot(ax, az) || 1, bl = Math.hypot(bx, bz) || 1;
      const cross = (ax / al) * (bz / bl) - (az / al) * (bx / bl);
      const dot = (ax / al) * (bx / bl) + (az / al) * (bz / bl);
      const ds = (al + bl) / 2;
      samples[i].planK = Math.abs(Math.atan2(cross, dot) / ds);
    }
    branches.push(samples);
  }
  branches.sort((a, b) => b[b.length - 1].s - a[a.length - 1].s);
  const samples = branches.flat();
  const ranked = samples
    .map((sample, index) => {
      const lobe = sample.thickness > 0 && samples.every((other, j) => j === index || Math.hypot(other.x - sample.x, other.z - sample.z) > 6 || other.thickness <= sample.thickness + 0.2);
      return { sample, score: sample.planK * 8 + (lobe ? sample.thickness * 0.15 : 0) };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  const peaks: Reading["peaks"] = [];
  for (const item of ranked) {
    if (peaks.length >= 5) break;
    if (peaks.some((peak) => Math.hypot(peak.x - item.sample.x, peak.z - item.sample.z) < 8)) continue;
    item.sample.peak = true;
    peaks.push({ x: item.sample.x, z: item.sample.z, top: item.sample.top, planK: item.sample.planK });
  }
  if (samples.length === 0) {
    const cx = g.ox + ((minX + maxX) / 2) * g.voxel;
    const cz = g.oz + ((minZ + maxZ) / 2) * g.voxel;
    const longX = maxX - minX >= maxZ - minZ;
    const span = (longX ? maxX - minX : maxZ - minZ) * g.voxel;
    const count = Math.max(2, Math.round(span / VOXEL));
    const made: Sample[] = [];
    for (let i = 0; i <= count; i += 1) {
      const t = count === 0 ? 0 : i / count;
      const x = longX ? g.ox + (minX + (maxX - minX) * t) * g.voxel : cx;
      const z = longX ? cz : g.oz + (minZ + (maxZ - minZ) * t) * g.voxel;
      const prof = profileAt(g, x, z);
      made.push({ x, z, s: t * span, tx: longX ? 1 : 0, tz: longX ? 0 : 1, nx: longX ? 0 : 1, nz: longX ? -1 : 0, top: prof.top, underside: prof.underside, thickness: prof.thickness, planK: 0, peak: false, gap0: prof.gap0, gap1: prof.gap1 });
    }
    branches.push(made);
    samples.push(...made);
    for (const index of [0, Math.floor(made.length / 2), made.length - 1]) {
      made[index].peak = true;
      peaks.push({ x: made[index].x, z: made[index].z, top: made[index].top, planK: 0 });
    }
  }
  if (peaks.length < 3) {
    for (const item of ranked) {
      if (peaks.length >= 3) break;
      if (item.sample.peak) continue;
      if (peaks.some((peak) => Math.hypot(peak.x - item.sample.x, peak.z - item.sample.z) < 5)) continue;
      item.sample.peak = true;
      peaks.push({ x: item.sample.x, z: item.sample.z, top: item.sample.top, planK: item.sample.planK });
    }
  }
  const smoothed = samples.map((sample) => sample.top);
  for (let i = 0; i < samples.length; i += 1) {
    if (samples[i].peak) continue;
    let sum = 0, n = 0;
    for (let k = -2; k <= 2; k += 1) {
      const j = i + k;
      if (j < 0 || j >= samples.length) continue;
      if (Math.abs(samples[j].s - samples[i].s) > 3) continue;
      sum += samples[j].top;
      n += 1;
    }
    if (n) smoothed[i] = sum / n;
  }
  for (let i = 0; i < samples.length; i += 1) samples[i].top = samples[i].peak ? samples[i].top : smoothed[i];
  return { samples, peaks, stretches: assignRoles(samples) };
}

function assignRoles(samples: Sample[]): Stretch[] {
  const roles: Role[] = samples.map((sample) => {
    if (sample.underside > 6 && sample.top > sample.underside + 1) return "canopy";
    if (sample.top < 4.5 && sample.underside < 2) return "ledge";
    if (sample.thickness >= 8) return "pier";
    return "wall";
  });
  let i = 0;
  while (i < roles.length) {
    let j = i + 1;
    while (j < roles.length && roles[j] === roles[i] && samples[j].s - samples[j - 1].s < 2) j += 1;
    const span = samples[Math.min(j, samples.length) - 1].s - samples[i].s;
    if (roles[i] === "pier" && span > 16) for (let k = i; k < j; k += 1) roles[k] = "wall";
    if (roles[i] === "ledge" && span < 4) for (let k = i; k < j; k += 1) roles[k] = "wall";
    i = j;
  }
  for (let n = 0; n < samples.length; n += 1) (samples[n] as Sample & { role?: Role }).role = roles[n];
  const stretches: Stretch[] = [];
  for (let n = 0; n < roles.length; n += 1) {
    const last = stretches[stretches.length - 1];
    const broke = n > 0 && samples[n].s < samples[n - 1].s;
    if (!last || last.role !== roles[n] || broke) stretches.push({ role: roles[n], fromFt: samples[n].s, toFt: samples[n].s });
    else last.toFt = samples[n].s;
  }
  return stretches;
}

function roleOf(samples: Sample[], index: number): Role {
  return (samples[index] as Sample & { role?: Role }).role ?? "wall";
}

function section(sample: Sample, role: Role) {
  if (role === "pier") return { half: Math.min(2.5, Math.max(1.5, sample.thickness * 0.22)), y0: 0, y1: Math.max(sample.top, 8), slab: false };
  if (role === "ledge") return { half: 1, y0: 0, y1: 1.5, slab: false };
  if (role === "canopy") {
    const y1 = Math.max(sample.top, sample.underside + 1);
    return { half: Math.min(6, Math.max(2, sample.thickness * 0.5)), y0: y1 - 1, y1, slab: true };
  }
  const half = sample.thickness < 5 ? 0.6 : 1;
  return { half, y0: 0, y1: Math.max(1.2, sample.top), slab: false };
}

function blended(samples: Sample[], index: number) {
  const here = section(samples[index], roleOf(samples, index));
  let half = here.half, y0 = here.y0, y1 = here.y1, weight = 1;
  for (let j = 0; j < samples.length; j += 1) {
    const ds = Math.abs(samples[j].s - samples[index].s);
    if (ds === 0 || ds > 3) continue;
    if (Math.hypot(samples[j].x - samples[index].x, samples[j].z - samples[index].z) > 4) continue;
    const other = section(samples[j], roleOf(samples, j));
    const w = 1 - ds / 3;
    half += other.half * w;
    y0 += other.y0 * w;
    y1 += other.y1 * w;
    weight += w;
  }
  return { half: half / weight, y0: y0 / weight, y1: y1 / weight, slab: here.slab };
}

function blankLike(g: Grid): Grid {
  return emptyGrid(g.ox, g.oy, g.oz, g.nx, g.ny, g.nz);
}

function fillBox(g: Grid, sample: Sample, half: number, y0: number, y1: number, along: number, opening: Uint8Array | null, carve = false) {
  const stepsN = Math.max(0, Math.ceil(half / g.voxel));
  const stepsT = Math.max(0, Math.ceil(along / g.voxel));
  const ya = vy(g, Math.max(0, y0));
  const yb = vy(g, y1);
  for (let t = -stepsT; t <= stepsT; t += 1) for (let n = -stepsN; n <= stepsN; n += 1) {
    const dn = Math.abs(n) * g.voxel;
    const dt = Math.abs(t) * g.voxel;
    if (dn > half + 1e-3 || dt > along + 1e-3) continue;
    if (half > 0 && along > 0 && dn > half * 0.78 && dt > along * 0.78) continue;
    const x = vx(g, sample.x + sample.nx * n * g.voxel + sample.tx * t * g.voxel);
    const z = vz(g, sample.z + sample.nz * n * g.voxel + sample.tz * t * g.voxel);
    for (let y = ya; y <= yb; y += 1) {
      if (!inGrid(g, x, y, z)) continue;
      const i = idx(g, x, y, z);
      if (carve) {
        g.solid[i] = 0;
        if (opening) opening[i] = 1;
      } else g.solid[i] = 1;
    }
  }
}

function nearPeak(samples: Sample[], index: number) {
  const here = samples[index];
  return samples.some((sample) => sample.peak && Math.hypot(sample.x - here.x, sample.z - here.z) < 2.2);
}

export function buildA(source: Grid, reading: Reading) {
  const g = blankLike(source);
  const opening = new Uint8Array(g.solid.length);
  const samples = reading.samples;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    let half = sample.thickness < 5 ? 0.58 : sample.thickness < 9 ? 0.9 : Math.min(2.75, 1 + (sample.thickness - 9) * 0.18);
    let y1 = sample.top;
    if (sample.thickness < 3.5 && sample.top < 5) y1 = Math.min(y1, 1.8);
    if (sample.peak) y1 = Math.max(y1, sample.top);
    fillBox(g, sample, half, 0, Math.max(y1, 1), VOXEL, null, false);
  }
  const runs: { a: number; b: number; y0: number; y1: number; length: number }[] = [];
  let cursor = 0;
  while (cursor < samples.length) {
    const sample = samples[cursor];
    const lifted = sample.underside > 3 ? [0.5, sample.underside - 0.4] as [number, number] : null;
    const split = sample.gap1 - sample.gap0 > 2.5 ? [sample.gap0 + 0.3, sample.gap1 - 0.3] as [number, number] : null;
    const gap = split ?? lifted;
    if (!gap || gap[1] - gap[0] < 2 || nearPeak(samples, cursor)) { cursor += 1; continue; }
    const openAt = (sample: Sample) => (sample.gap1 - sample.gap0 > 2.5) || sample.underside > 3;
    let end = cursor;
    while (end + 1 < samples.length && samples[end + 1].s - samples[end].s < 1.2 && openAt(samples[end + 1]) && !nearPeak(samples, end + 1)) end += 1;
    const length = samples[end].s - samples[cursor].s;
    if (length >= 3) runs.push({ a: cursor, b: end, y0: gap[0], y1: gap[1], length });
    cursor = end + 1;
  }
  runs.sort((a, b) => b.length - a.length);
  for (const run of runs.slice(0, 6)) {
    for (let i = run.a; i <= run.b; i += 1) {
      const sample = samples[i];
      const keepTop = Math.max(run.y0, sample.top - 1.5);
      fillBox(g, sample, 3, run.y0, Math.min(run.y1, keepTop), VOXEL, opening, true);
    }
  }
  sealPeaks(g, samples);
  return { grid: g, opening };
}

export function buildB(source: Grid, reading: Reading) {
  const g = blankLike(source);
  const opening = new Uint8Array(g.solid.length);
  const { fp } = footprintOf(source);
  const outside = new Uint8Array(fp.length);
  const queue: number[] = [];
  const push = (x: number, z: number) => {
    if (x < 0 || z < 0 || x >= source.nx || z >= source.nz) return;
    const i = z * source.nx + x;
    if (outside[i] || fp[i]) return;
    outside[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < source.nz; z += 1) for (let x = 0; x < source.nx; x += 1) {
    if (x === 0 || z === 0 || x === source.nx - 1 || z === source.nz - 1) push(x, z);
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    const x = i % source.nx;
    const z = Math.floor(i / source.nx);
    push(x + 1, z); push(x - 1, z); push(x, z + 1); push(x, z - 1);
  }
  for (let z = 1; z < source.nz - 1; z += 1) for (let x = 1; x < source.nx - 1; x += 1) {
    const cell = z * source.nx + x;
    const spans = columnIntervals(source, x, z).filter((span) => source.oy + span[1] * source.voxel >= -0.25);
    if (!fp[cell] && !outside[cell]) {
      const yTop = spans.length ? vy(g, source.oy + spans[spans.length - 1][1] * source.voxel) : vy(g, 8);
      for (let y = vy(g, 0); y <= yTop; y += 1) if (inGrid(g, x, y, z)) opening[idx(g, x, y, z)] = 1;
    }
    if (!spans.length) continue;
    const under = source.oy + spans[0][0] * source.voxel;
    const y1 = vy(g, Math.max(0, under));
    const y0 = vy(g, 0);
    if (under > 0.4) {
      for (let y = y0; y < y1; y += 1) if (inGrid(g, x, y, z)) g.solid[idx(g, x, y, z)] = 1;
    }
    for (let s = 0; s < spans.length - 1; s += 1) {
      const gap0 = source.oy + (spans[s][1] + 1) * source.voxel;
      const gap1 = source.oy + spans[s + 1][0] * source.voxel;
      if (gap1 - gap0 < 2) continue;
      for (let y = vy(g, gap0); y <= vy(g, gap1); y += 1) if (inGrid(g, x, y, z)) opening[idx(g, x, y, z)] = 1;
    }
  }
  hollow(g, 4);
  chamferCorners(g);
  sealPeaks(g, reading.samples);
  return { grid: g, opening };
}

export function buildC(source: Grid, reading: Reading) {
  const g = blankLike(source);
  const opening = new Uint8Array(g.solid.length);
  const samples = reading.samples;
  for (let i = 0; i < samples.length; i += 1) {
    const shape = blended(samples, i);
    fillBox(g, samples[i], shape.half, shape.y0, shape.y1, VOXEL, null, false);
    if (roleOf(samples, i) === "canopy") {
      for (let y = vy(g, 0); y < vy(g, shape.y0); y += 1) {
        const x = vx(g, samples[i].x), z = vz(g, samples[i].z);
        if (inGrid(g, x, y, z)) opening[idx(g, x, y, z)] = 1;
      }
    }
  }
  chamferCorners(g);
  sealPeaks(g, samples);
  return { grid: g, opening };
}

function hollow(g: Grid, maxFt: number) {
  const dist = new Float32Array(g.solid.length);
  dist.fill(1e6);
  for (let i = 0; i < g.solid.length; i += 1) if (!g.solid[i]) dist[i] = 0;
  const relax = (forward: boolean) => {
    const z0 = forward ? 0 : g.nz - 1;
    const z1 = forward ? g.nz : -1;
    const dz = forward ? 1 : -1;
    for (let z = z0; z !== z1; z += dz) for (let y = forward ? 0 : g.ny - 1; y !== (forward ? g.ny : -1); y += (forward ? 1 : -1)) {
      for (let x = forward ? 0 : g.nx - 1; x !== (forward ? g.nx : -1); x += (forward ? 1 : -1)) {
        const i = idx(g, x, y, z);
        let best = dist[i];
        for (const [dx, dy, dz2, w] of [[1, 0, 0, 1], [0, 1, 0, 1], [0, 0, 1, 1], [1, 1, 0, 1.42], [1, 0, 1, 1.42], [0, 1, 1, 1.42]] as const) {
          const xx = x + (forward ? -dx : dx);
          const yy = y + (forward ? -dy : dy);
          const zz = z + (forward ? -dz2 : dz2);
          if (!inGrid(g, xx, yy, zz)) continue;
          best = Math.min(best, dist[idx(g, xx, yy, zz)] + w);
        }
        dist[i] = best;
      }
    }
  };
  relax(true);
  relax(false);
  const limit = maxFt / g.voxel;
  for (let i = 0; i < dist.length; i += 1) if (g.solid[i] && dist[i] > limit) g.solid[i] = 0;
}

function chamferCorners(g: Grid) {
  const kill: number[] = [];
  for (let z = 1; z < g.nz - 1; z += 1) for (let y = 1; y < g.ny - 1; y += 1) for (let x = 1; x < g.nx - 1; x += 1) {
    const i = idx(g, x, y, z);
    if (!g.solid[i]) continue;
    const exposed = [g.solid[idx(g, x + 1, y, z)], g.solid[idx(g, x - 1, y, z)], g.solid[idx(g, x, y + 1, z)], g.solid[idx(g, x, y - 1, z)], g.solid[idx(g, x, y, z + 1)], g.solid[idx(g, x, y, z - 1)]].filter((v) => !v).length;
    if (exposed >= 3) kill.push(i);
  }
  for (const i of kill) g.solid[i] = 0;
}

function sealPeaks(g: Grid, samples: Sample[]) {
  for (const sample of samples) {
    if (!sample.peak) continue;
    fillBox(g, sample, 1, 0, Math.max(sample.top, 2), VOXEL, null, false);
  }
}

export function meshFromGrid(g: Grid): Mesh {
  const map = new Map<string, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  const vert = (x: number, y: number, z: number) => {
    const k = `${x},${y},${z}`;
    const found = map.get(k);
    if (found !== undefined) return found;
    const idv = positions.length / 3;
    positions.push(g.ox + x * g.voxel, g.oy + y * g.voxel, g.oz + z * g.voxel);
    map.set(k, idv);
    return idv;
  };
  const solidAt = (x: number, y: number, z: number) => inGrid(g, x, y, z) && g.solid[idx(g, x, y, z)] === 1;
  const quad = (a: number, b: number, c: number, d: number) => { indices.push(a, b, c, a, c, d); };
  for (let z = 0; z < g.nz; z += 1) for (let y = 0; y < g.ny; y += 1) for (let x = 0; x < g.nx; x += 1) {
    if (!solidAt(x, y, z)) continue;
    if (!solidAt(x - 1, y, z)) quad(vert(x, y, z), vert(x, y + 1, z), vert(x, y + 1, z + 1), vert(x, y, z + 1));
    if (!solidAt(x + 1, y, z)) quad(vert(x + 1, y, z + 1), vert(x + 1, y + 1, z + 1), vert(x + 1, y + 1, z), vert(x + 1, y, z));
    if (!solidAt(x, y - 1, z)) quad(vert(x, y, z + 1), vert(x + 1, y, z + 1), vert(x + 1, y, z), vert(x, y, z));
    if (!solidAt(x, y + 1, z)) quad(vert(x, y + 1, z), vert(x + 1, y + 1, z), vert(x + 1, y + 1, z + 1), vert(x, y + 1, z + 1));
    if (!solidAt(x, y, z - 1)) quad(vert(x + 1, y, z), vert(x + 1, y + 1, z), vert(x, y + 1, z), vert(x, y, z));
    if (!solidAt(x, y, z + 1)) quad(vert(x, y, z + 1), vert(x, y + 1, z + 1), vert(x + 1, y + 1, z + 1), vert(x + 1, y, z + 1));
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

export function writeObj(file: string, mesh: Mesh) {
  return new Promise<void>((resolve, reject) => {
    const stream = createWriteStream(file);
    stream.on("error", reject);
    stream.on("finish", () => resolve());
    const put = (chunk: string) => {
      if (!stream.write(chunk)) return new Promise<void>((resume) => stream.once("drain", () => resume()));
      return Promise.resolve();
    };
    void (async () => {
      const p = mesh.positions;
      let batch = "";
      for (let i = 0; i < p.length; i += 3) {
        batch += `v ${p[i].toFixed(3)} ${p[i + 1].toFixed(3)} ${p[i + 2].toFixed(3)}\n`;
        if (batch.length > 1_000_000) { await put(batch); batch = ""; }
      }
      const id = mesh.indices;
      for (let i = 0; i < id.length; i += 3) {
        batch += `f ${id[i] + 1} ${id[i + 1] + 1} ${id[i + 2] + 1}\n`;
        if (batch.length > 1_000_000) { await put(batch); batch = ""; }
      }
      if (batch) await put(batch);
      stream.end();
    })().catch(reject);
  });
}

export function chainsAt(g: Grid, height: number) {
  const y = vy(g, height);
  if (y < 0 || y >= g.ny) return 0;
  const degree = new Map<string, number>();
  const add = (a: string, b: string) => {
    degree.set(a, (degree.get(a) ?? 0) + 1);
    degree.set(b, (degree.get(b) ?? 0) + 1);
  };
  const k = (x: number, z: number) => `${x},${z}`;
  for (let z = 0; z < g.nz; z += 1) for (let x = 0; x < g.nx; x += 1) {
    if (!g.solid[idx(g, x, y, z)]) continue;
    if (!inGrid(g, x - 1, y, z) || !g.solid[idx(g, x - 1, y, z)]) add(k(x, z), k(x, z + 1));
    if (!inGrid(g, x + 1, y, z) || !g.solid[idx(g, x + 1, y, z)]) add(k(x + 1, z), k(x + 1, z + 1));
    if (!inGrid(g, x, y, z - 1) || !g.solid[idx(g, x, y, z - 1)]) add(k(x, z), k(x + 1, z));
    if (!inGrid(g, x, y, z + 1) || !g.solid[idx(g, x, y, z + 1)]) add(k(x, z + 1), k(x + 1, z + 1));
  }
  let odd = 0;
  for (const value of degree.values()) if (value % 2 === 1) odd += 1;
  return odd / 2;
}

function nearestSolid(g: Grid, x: number, z: number, reach: number) {
  const ix = vx(g, x), iz = vz(g, z);
  const r = Math.ceil(reach / g.voxel);
  let best = Infinity, top = -Infinity, found = false;
  for (let dz = -r; dz <= r; dz += 1) for (let dx = -r; dx <= r; dx += 1) {
    const xx = ix + dx, zz = iz + dz;
    if (!inGrid(g, xx, 0, zz)) continue;
    const dist = Math.hypot(dx, dz) * g.voxel;
    if (dist > reach || !columnSolid(g, xx, zz)) continue;
    found = true;
    if (dist < best) best = dist;
    for (let y = g.ny - 1; y >= 0; y -= 1) {
      if (!g.solid[idx(g, xx, y, zz)]) continue;
      const wy = g.oy + y * g.voxel;
      if (wy > top) top = wy;
      break;
    }
  }
  return { found, dist: found ? best : Infinity, top: found ? top : 0 };
}

export function measureForm(source: Grid, reading: Reading, built: Grid, opening: Uint8Array) {
  const samples = reading.samples;
  let outline = 0, walled = 0;
  const { fp } = footprintOf(source);
  for (let z = 1; z < source.nz - 1; z += 1) for (let x = 1; x < source.nx - 1; x += 1) {
    const i = z * source.nx + x;
    if (!fp[i]) continue;
    const edge = !fp[i + 1] || !fp[i - 1] || !fp[i + source.nx] || !fp[i - source.nx];
    if (!edge) continue;
    outline += 1;
    const hit = nearestSolid(built, source.ox + x * source.voxel, source.oz + z * source.voxel, 3);
    if (!hit.found) continue;
    let tall = 0;
    const ix = vx(built, source.ox + x * source.voxel), iz = vz(built, source.oz + z * source.voxel);
    for (let dx = -6; dx <= 6; dx += 1) for (let dz = -6; dz <= 6; dz += 1) {
      const xx = ix + dx, zz = iz + dz;
      if (!inGrid(built, xx, 0, zz) || Math.hypot(dx, dz) > 6) continue;
      let low = Infinity, high = -Infinity;
      for (let y = 0; y < built.ny; y += 1) {
        if (!built.solid[idx(built, xx, y, zz)]) continue;
        const wy = built.oy + y * built.voxel;
        if (wy < low) low = wy;
        if (wy > high) high = wy;
      }
      if (high - low >= 8) tall = 1;
    }
    walled += tall;
  }
  const widths: number[] = [];
  let kept = 0, topSum = 0, topN = 0;
  for (const sample of samples) {
    const hit = nearestSolid(built, sample.x, sample.z, 2);
    if (hit.found) kept += 1;
    topSum += Math.abs((hit.found ? hit.top : 0) - sample.top);
    topN += 1;
    const width = wallWidth(built, sample);
    if (width > 0.2) widths.push(width);
  }
  widths.sort((a, b) => a - b);
  const openings = openingStats(built, opening, samples);
  const peaksOk = reading.peaks.every((peak) => nearestSolid(built, peak.x, peak.z, 2).found);
  return {
    wallShare: outline ? (100 * walled) / outline : 0,
    meanThickness: widths.length ? widths.reduce((a, b) => a + b, 0) / widths.length : 0,
    minThickness: widths.length ? widths[0] : 0,
    centerlineKept: samples.length ? kept / samples.length : 0,
    topProfileMae: topN ? topSum / topN : 0,
    openings: openings.count,
    openingWidth: openings.total,
    narrowest: openings.narrowest,
    chains4: chainsAt(built, 4.01),
    chains12: chainsAt(built, 12.01),
    chains24: chainsAt(built, 24.01),
    peaksOk,
  };
}

function wallWidth(g: Grid, sample: Sample) {
  const ix = vx(g, sample.x), iz = vz(g, sample.z);
  if (!inGrid(g, ix, 0, iz)) return 0;
  let vertical = 0;
  const widths: number[] = [];
  for (let y = 0; y < g.ny; y += 1) {
    if (!g.solid[idx(g, ix, y, iz)]) continue;
    vertical += g.voxel;
    let left = 0, right = 0;
    for (let s = 1; s < 40; s += 1) {
      const x = vx(g, sample.x + sample.nx * s * g.voxel);
      const z = vz(g, sample.z + sample.nz * s * g.voxel);
      if (!inGrid(g, x, y, z) || !g.solid[idx(g, x, y, z)]) break;
      right = s * g.voxel;
    }
    for (let s = 1; s < 40; s += 1) {
      const x = vx(g, sample.x - sample.nx * s * g.voxel);
      const z = vz(g, sample.z - sample.nz * s * g.voxel);
      if (!inGrid(g, x, y, z) || !g.solid[idx(g, x, y, z)]) break;
      left = s * g.voxel;
    }
    widths.push(left + right + g.voxel);
  }
  if (!widths.length) return 0;
  return Math.min(Math.min(...widths), vertical);
}

function openingStats(g: Grid, opening: Uint8Array, samples: Sample[]) {
  if (samples.length === 0) return { count: 0, total: 0, narrowest: 0 };
  const seen = new Uint8Array(opening.length);
  let count = 0, total = 0, narrowest = Infinity;
  for (let i = 0; i < opening.length; i += 1) {
    if (!opening[i] || seen[i] || g.solid[i]) continue;
    const queue = [i];
    seen[i] = 1;
    let minS = Infinity, maxS = -Infinity, cells = 0;
    for (let q = 0; q < queue.length; q += 1) {
      const cell = queue[q];
      cells += 1;
      const x = cell % g.nx;
      const y = Math.floor(cell / g.nx) % g.ny;
      const z = Math.floor(cell / (g.nx * g.ny));
      const wx = g.ox + x * g.voxel, wz = g.oz + z * g.voxel;
      let best = samples[0];
      let bestD = Infinity;
      for (const sample of samples) {
        const d = Math.hypot(sample.x - wx, sample.z - wz);
        if (d < bestD) { bestD = d; best = sample; }
      }
      if (best && bestD < 8) {
        const along = best.s + (wx - best.x) * best.tx + (wz - best.z) * best.tz;
        if (along < minS) minS = along;
        if (along > maxS) maxS = along;
      }
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
        const xx = x + dx, yy = y + dy, zz = z + dz;
        if (!inGrid(g, xx, yy, zz)) continue;
        const j = idx(g, xx, yy, zz);
        if (!opening[j] || seen[j] || g.solid[j]) continue;
        seen[j] = 1;
        queue.push(j);
      }
      void y;
    }
    const width = maxS > minS ? maxS - minS : 0;
    if (cells < 8 || width < 1.5) continue;
    count += 1;
    total += width;
    if (width < narrowest) narrowest = width;
  }
  return { count, total, narrowest: count ? narrowest : 0 };
}

export function surfaceSamples(mesh: Mesh, budget: number) {
  const p = mesh.positions;
  const id = mesh.indices;
  const step = Math.max(1, Math.floor(id.length / 3 / budget));
  const points: [number, number, number][] = [];
  for (let t = 0; t < id.length; t += step * 3) {
    const ia = id[t] * 3, ib = id[t + 1] * 3, ic = id[t + 2] * 3;
    points.push([(p[ia] + p[ib] + p[ic]) / 3, (p[ia + 1] + p[ib + 1] + p[ic + 1]) / 3, (p[ia + 2] + p[ib + 2] + p[ic + 2]) / 3]);
  }
  return points;
}

export function within3(points: [number, number, number][], g: Grid) {
  let hit = 0;
  for (const [x, y, z] of points) {
    const ix = vx(g, x), iy = vy(g, y), iz = vz(g, z);
    let found = false;
    for (let dz = -6; dz <= 6 && !found; dz += 1) for (let dy = -6; dy <= 6 && !found; dy += 1) for (let dx = -6; dx <= 6; dx += 1) {
      if (Math.hypot(dx, dy, dz) * g.voxel > 3) continue;
      const xx = ix + dx, yy = iy + dy, zz = iz + dz;
      if (inGrid(g, xx, yy, zz) && g.solid[idx(g, xx, yy, zz)]) { found = true; break; }
    }
    if (found) hit += 1;
  }
  return points.length ? hit / points.length : 0;
}

export { VOXEL };
