import { CELL, cellId, footprint, type Feature, type Grid } from "./field";
import type { Mesh } from "./load-clusters";

function solidAt(g: Grid, x: number, y: number, z: number) {
  const ix = Math.round((x - g.ox) / CELL);
  const iy = Math.round((y - g.oy) / CELL);
  const iz = Math.round((z - g.oz) / CELL);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= g.nx || iy >= g.ny || iz >= g.nz) return false;
  return g.solid[cellId(g, ix, iy, iz)] === 1;
}

export function verticalShare(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const limit = Math.sin(25 * Math.PI / 180);
  let area = 0, steep = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) continue;
    const tri = len * 0.5;
    area += tri;
    if (Math.abs(ny) / len <= limit) steep += tri;
  }
  return area ? (100 * steep) / area : 0;
}

export function floorToTop(g: Grid) {
  const { fp } = footprint(g);
  const y0 = Math.max(0, Math.round((0 - g.oy) / CELL));
  const y1 = Math.min(g.ny - 1, Math.round((8 - g.oy) / CELL));
  let edge = 0, reach = 0;
  for (let z = 1; z < g.nz - 1; z += 1) for (let x = 1; x < g.nx - 1; x += 1) {
    const i = x + g.nx * z;
    if (!fp[i]) continue;
    if (fp[i + 1] && fp[i - 1] && fp[i + g.nx] && fp[i - g.nx]) continue;
    edge += 1;
    let continuous = true;
    for (let y = y0; y <= y1; y += 1) if (!g.solid[cellId(g, x, y, z)]) { continuous = false; break; }
    if (continuous) reach += 1;
  }
  return edge ? (100 * reach) / edge : 0;
}

export function thicknessStats(g: Grid, mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const widths: number[] = [];
  const stride = Math.max(1, Math.floor(ix.length / 3 / 900));
  for (let t = 0; t < ix.length; t += stride * 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    let nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    const x = (p[a] + p[b] + p[c]) / 3, y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    const run = (sign: number) => {
      let depth = 0;
      for (let s = 1; s <= 40; s += 1) {
        if (!solidAt(g, x + sign * nx * s * CELL, y + sign * ny * s * CELL, z + sign * nz * s * CELL)) break;
        depth = s * CELL;
      }
      return depth;
    };
    const inward = Math.max(run(-1), run(1));
    if (inward > 0.2) widths.push(inward);
  }
  widths.sort((a, b) => a - b);
  if (!widths.length) return { mean: 0, min: 0 };
  return { mean: widths.reduce((s, v) => s + v, 0) / widths.length, min: widths[0] };
}

export function openingsOf(original: Grid, built: Grid) {
  const src = footprint(original);
  const seen = new Uint8Array(original.nx * original.nz);
  let count = 0, total = 0, narrowest = Infinity;
  for (let z = 1; z < original.nz - 1; z += 1) for (let x = 1; x < original.nx - 1; x += 1) {
    const i = x + original.nx * z;
    if (seen[i] || !src.fp[i] || src.under[i] < 4) continue;
    const queue = [i];
    seen[i] = 1;
    let cells = 0, minX = x, maxX = x, minZ = z, maxZ = z, beside = false;
    for (let q = 0; q < queue.length; q += 1) {
      const cell = queue[q];
      const cx = cell % original.nx;
      const cz = Math.floor(cell / original.nx);
      cells += 1;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cz < minZ) minZ = cz;
      if (cz > maxZ) maxZ = cz;
      const wx = original.ox + cx * CELL, wz = original.oz + cz * CELL;
      const bx = Math.round((wx - built.ox) / CELL), bz = Math.round((wz - built.oz) / CELL);
      let empty = true;
      const y0 = Math.max(0, Math.round((0.4 - built.oy) / CELL));
      const y1 = Math.min(built.ny - 1, Math.round((src.under[cell] - 0.8 - built.oy) / CELL));
      for (let y = y0; y <= y1; y += 1) {
        if (bx >= 0 && bz >= 0 && bx < built.nx && bz < built.nz && built.solid[cellId(built, bx, y, bz)]) { empty = false; break; }
      }
      if (!empty) continue;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const xx = bx + dx, zz = bz + dz;
        if (xx >= 0 && zz >= 0 && xx < built.nx && zz < built.nz && built.solid[cellId(built, xx, y0, zz)]) beside = true;
        const nx0 = cx + dx, nz0 = cz + dz;
        if (nx0 < 0 || nz0 < 0 || nx0 >= original.nx || nz0 >= original.nz) continue;
        const j = nx0 + original.nx * nz0;
        if (seen[j] || !src.fp[j] || src.under[j] < 4) continue;
        seen[j] = 1;
        queue.push(j);
      }
    }
    const width = Math.max((maxX - minX) * CELL, (maxZ - minZ) * CELL);
    if (!beside || cells < 8 || width < 2) continue;
    count += 1;
    total += width;
    if (width < narrowest) narrowest = width;
  }
  return { count, total, narrowest: count ? narrowest : 0 };
}

function edtSolid(g: Grid) {
  const { nx, ny, nz } = g;
  const dist = new Int16Array(g.solid.length);
  dist.fill(9999);
  const q: number[] = [];
  for (let i = 0; i < g.solid.length; i += 1) if (g.solid[i]) { dist[i] = 0; q.push(i); }
  for (let n = 0; n < q.length; n += 1) {
    const i = q[n];
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) continue;
      const j = cellId(g, xx, yy, zz);
      if (dist[j] <= dist[i] + 1) continue;
      dist[j] = dist[i] + 1;
      q.push(j);
    }
  }
  return dist;
}

export function within2(mesh: Mesh, g: Grid) {
  const dist = edtSolid(g);
  const p = mesh.positions;
  const ix = mesh.indices;
  let hit = 0, n = 0;
  const stride = Math.max(1, Math.floor(ix.length / 3 / 1400));
  for (let t = 0; t < ix.length; t += stride * 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const x = (p[a] + p[b] + p[c]) / 3, y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    const ix0 = Math.round((x - g.ox) / CELL), iy = Math.round((y - g.oy) / CELL), iz = Math.round((z - g.oz) / CELL);
    n += 1;
    if (ix0 < 0 || iy < 0 || iz < 0 || ix0 >= g.nx || iy >= g.ny || iz >= g.nz) continue;
    if (dist[cellId(g, ix0, iy, iz)] * CELL <= 2) hit += 1;
  }
  return n ? hit / n : 0;
}

export function featureShift(features: Feature[], mesh: Mesh) {
  if (!features.length) return 0;
  const p = mesh.positions;
  let worst = 0;
  for (const feature of features) {
    let best = Infinity;
    const stride = Math.max(1, Math.floor(p.length / 3 / 20000));
    for (let i = 0; i < p.length; i += stride * 3) {
      const d = Math.hypot(p[i] - feature.x, p[i + 1] - feature.y, p[i + 2] - feature.z);
      if (d < best) best = d;
    }
    if (best > worst) worst = best;
  }
  return worst;
}

export function reliefRms(mesh: Mesh) {
  const p = mesh.positions;
  const buckets = new Map<string, { x: number; y: number; z: number; n: number }>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / 6)},${Math.floor(y / 6)},${Math.floor(z / 6)}`;
  for (let i = 0; i < p.length; i += 3) {
    const k = key(p[i], p[i + 1], p[i + 2]);
    const bucket = buckets.get(k) ?? { x: 0, y: 0, z: 0, n: 0 };
    bucket.x += p[i]; bucket.y += p[i + 1]; bucket.z += p[i + 2]; bucket.n += 1;
    buckets.set(k, bucket);
  }
  let sum = 0, n = 0;
  const stride = Math.max(1, Math.floor(p.length / 3 / 4000));
  for (let i = 0; i < p.length; i += stride * 3) {
    const cx = Math.floor(p[i] / 6), cy = Math.floor(p[i + 1] / 6), cz = Math.floor(p[i + 2] / 6);
    let x = 0, y = 0, z = 0, c = 0;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const bucket = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!bucket) continue;
      x += bucket.x; y += bucket.y; z += bucket.z; c += bucket.n;
    }
    if (!c) continue;
    sum += Math.hypot(p[i] - x / c, p[i + 1] - y / c, p[i + 2] - z / c) ** 2;
    n += 1;
  }
  return n ? Math.sqrt(sum / n) : 0;
}
