/**
 * Chunk 1 Connect. Fuses the listed pairs on stage-3-smooth-c5.obj.
 * A joint is a local smooth-union (2.5 ft blend). Gap pairs get an elliptical
 * bridge. Clusters that are not in a fused group are copied unchanged.
 * Does not edit chunks.json.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const CELL = 0.5;
const PAD = 6.5;
const CUT = 5;
const SIGMA = 1.5;
const BRIDGE_W = 3.5;
const BRIDGE_H = 4.5;
const ids = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];

type Joint = {
  pair: string;
  a: string;
  b: string;
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  gap: number;
  x: number; y: number; z: number;
  width: number; height: number;
  bridge: boolean;
};

function idOf(nx: number, ny: number, x: number, y: number, z: number) {
  return x + nx * (y + ny * z);
}

function bounds(mesh: Mesh) {
  const p = mesh.positions;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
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

function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
}

function componentsOf(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    let x = a;
    while (parent[x] !== r) { const n = parent[x]; parent[x] = r; x = n; }
    return r;
  };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const ra = find(ix[i]), rb = find(ix[i + 1]), rc = find(ix[i + 2]);
    if (ra !== rb) parent[rb] = ra;
    if (ra !== rc) parent[rc] = ra;
  }
  const groups = new Map<number, number[]>();
  const order: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    let list = groups.get(root);
    if (!list) { list = []; groups.set(root, list); order.push(root); }
    list.push(ix[i], ix[i + 1], ix[i + 2]);
  }
  return order.map((root) => {
    const faces = groups.get(root)!;
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let next = map.get(vertex);
      if (next === undefined) {
        next = positions.length / 3;
        map.set(vertex, next);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(next);
    }
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  });
}

function signedVolume(mesh: Mesh) {
  const c = center(mesh);
  const p = mesh.positions, ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c2 = ix[i + 2] * 3;
    const ax = p[a] - c.x, ay = p[a + 1] - c.y, az = p[a + 2] - c.z;
    const bx = p[b] - c.x, by = p[b + 1] - c.y, bz = p[b + 2] - c.z;
    const cx = p[c2] - c.x, cy = p[c2 + 1] - c.y, cz = p[c2 + 2] - c.z;
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

function flip(mesh: Mesh): Mesh {
  const indices = new Uint32Array(mesh.indices);
  for (let i = 0; i < indices.length; i += 3) {
    const t = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = t;
  }
  return { positions: mesh.positions, indices };
}

function edgeCensus(mesh: Mesh) {
  const ix = mesh.indices;
  const map = new Map<string, number>();
  const add = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
  }
  let open = 0;
  for (const count of map.values()) if (count === 1) open += 1;
  return open;
}

function weld(mesh: Mesh, tol: number): Mesh {
  const p = mesh.positions;
  const map = new Map<string, number>();
  const remap = new Int32Array(p.length / 3);
  const positions: number[] = [];
  const q = (value: number) => Math.round(value / tol);
  for (let i = 0; i < p.length; i += 3) {
    const key = `${q(p[i])},${q(p[i + 1])},${q(p[i + 2])}`;
    let id = map.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      map.set(key, id);
      positions.push(p[i], p[i + 1], p[i + 2]);
    }
    remap[i / 3] = id;
  }
  const indices: number[] = [];
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = remap[ix[i]], b = remap[ix[i + 1]], c = remap[ix[i + 2]];
    if (a !== b && b !== c && c !== a) indices.push(a, b, c);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function distPointSeg(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const ab2 = abx * abx + aby * aby + abz * abz || 1;
  let t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / ab2;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const x = ax + abx * t - px, y = ay + aby * t - py, z = az + abz * t - pz;
  return Math.hypot(x, y, z);
}

function nearestSamples(a: Mesh, b: Mesh) {
  const pack = (mesh: Mesh) => {
    const p = mesh.positions;
    const fine = 1.6;
    const coarse = 12;
    const picked = new Map<string, number>();
    for (let i = 0; i < p.length / 3; i += 1) {
      const key = `${Math.floor(p[i * 3] / fine)},${Math.floor(p[i * 3 + 1] / fine)},${Math.floor(p[i * 3 + 2] / fine)}`;
      if (!picked.has(key)) picked.set(key, i);
    }
    const buckets = new Map<string, number[]>();
    for (const index of picked.values()) {
      const key = `${Math.floor(p[index * 3] / coarse)},${Math.floor(p[index * 3 + 1] / coarse)},${Math.floor(p[index * 3 + 2] / coarse)}`;
      const list = buckets.get(key);
      if (list) { if (list.length < 64) list.push(index); }
      else buckets.set(key, [index]);
    }
    return { p, buckets };
  };
  const A = pack(a), B = pack(b);
  let best = Infinity, ia = 0, ib = 0;
  for (const [key, listA] of A.buckets) {
    const [cx, cy, cz] = key.split(",").map(Number);
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const listB = B.buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!listB) continue;
      for (const i of listA) for (const j of listB) {
        const d = Math.hypot(B.p[j * 3] - A.p[i * 3], B.p[j * 3 + 1] - A.p[i * 3 + 1], B.p[j * 3 + 2] - A.p[i * 3 + 2]);
        if (d < best) { best = d; ia = i; ib = j; }
      }
    }
  }
  return {
    ax: A.p[ia * 3], ay: A.p[ia * 3 + 1], az: A.p[ia * 3 + 2],
    bx: B.p[ib * 3], by: B.p[ib * 3 + 1], bz: B.p[ib * 3 + 2],
    gap: best,
  };
}

function contactPatch(a: Mesh, b: Mesh, ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  const pa = a.positions;
  const reach = 1.6;
  const cell = 2;
  const buckets = new Map<string, number[]>();
  const pb = b.positions;
  const stepB = Math.max(1, Math.floor(pb.length / 3 / 12000));
  for (let i = 0; i < pb.length / 3; i += stepB) {
    const key = `${Math.floor(pb[i * 3] / cell)},${Math.floor(pb[i * 3 + 1] / cell)},${Math.floor(pb[i * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(i); else buckets.set(key, [i]);
  }
  const pts: number[] = [];
  const stepA = Math.max(1, Math.floor(pa.length / 3 / 12000));
  for (let i = 0; i < pa.length / 3; i += stepA) {
    const x = pa[i * 3], y = pa[i * 3 + 1], z = pa[i * 3 + 2];
    if (distPointSeg(x, y, z, ax, ay, az, bx, by, bz) > reach + 2) continue;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let near = false;
    for (let dz = -1; dz <= 1 && !near; dz += 1) for (let dy = -1; dy <= 1 && !near; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const j of list) {
        if (Math.hypot(pb[j * 3] - x, pb[j * 3 + 1] - y, pb[j * 3 + 2] - z) <= reach) { near = true; break; }
      }
    }
    if (near) pts.push(x, y, z);
  }
  return pts;
}

function patchExtents(pts: number[], ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  let dx = bx - ax, dy = by - ay, dz = bz - az;
  const len = Math.hypot(dx, dy, dz) || 1;
  dx /= len; dy /= len; dz /= len;
  let ux = -dy, uy = dx, uz = 0;
  if (Math.hypot(ux, uy, uz) < 0.2) { ux = 0; uy = -dz; uz = dy; }
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const sx = dy * uz - dz * uy, sy = dz * ux - dx * uz, sz = dx * uy - dy * ux;
  let minS = Infinity, maxS = -Infinity, minU = Infinity, maxU = -Infinity;
  let cx = 0, cy = 0, cz = 0;
  const n = pts.length / 3;
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1], z = pts[i + 2];
    cx += x; cy += y; cz += z;
    const s = x * sx + y * sy + z * sz;
    const u = x * ux + y * uy + z * uz;
    if (s < minS) minS = s; if (s > maxS) maxS = s;
    if (u < minU) minU = u; if (u > maxU) maxU = u;
  }
  return { x: cx / n, y: cy / n, z: cz / n, width: Math.max(0.5, maxS - minS), height: Math.max(0.5, maxU - minU) };
}

function edt(seedZero: Uint8Array, nx: number, ny: number, nz: number) {
  const vol = nx * ny * nz;
  const dist = new Float64Array(vol);
  for (let i = 0; i < vol; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const maxN = Math.max(nx, ny, nz);
  const f = new Float64Array(maxN);
  const out = new Float64Array(maxN);
  const v = new Int32Array(maxN);
  const zpar = new Float64Array(maxN + 1);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0;
    v[0] = 0; zpar[0] = -Infinity; zpar[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) {
        k -= 1;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k += 1; v[k] = q; zpar[k] = s; zpar[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q += 1) {
      while (zpar[k + 1] < q) k += 1;
      const d = q - v[k];
      out[q] = d * d + f[v[k]];
    }
    for (let t = 0; t < n; t += 1) push(t, out);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    const base = nx * (y + ny * z);
    pass(nx, (t, into) => { into[t] = dist[base + t]; }, (t, from) => { dist[base + t] = from[t]; });
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    pass(ny, (t, into) => { into[t] = dist[idOf(nx, ny, x, t, z)]; }, (t, from) => { dist[idOf(nx, ny, x, t, z)] = from[t]; });
  }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    pass(nz, (t, into) => { into[t] = dist[idOf(nx, ny, x, y, t)]; }, (t, from) => { dist[idOf(nx, ny, x, y, t)] = from[t]; });
  }
  return dist;
}

function raster(mesh: Mesh, joint: Joint) {
  const bridge = joint.bridge;
  let ax = joint.ax, ay = joint.ay, az = joint.az, bx = joint.bx, by = joint.by, bz = joint.bz;
  if (bridge) {
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    ax -= dx * 2.5; ay -= dy * 2.5; az -= dz * 2.5;
    bx += dx * 2.5; by += dy * 2.5; bz += dz * 2.5;
  }
  const minX = Math.min(ax, bx) - PAD, minY = Math.min(ay, by) - PAD, minZ = Math.min(az, bz) - PAD;
  const maxX = Math.max(ax, bx) + PAD, maxY = Math.max(ay, by) + PAD, maxZ = Math.max(az, bz) + PAD;
  const ox = Math.floor(minX / CELL) * CELL;
  const oy = Math.floor(minY / CELL) * CELL;
  const oz = Math.floor(minZ / CELL) * CELL;
  const nx = Math.ceil((maxX - ox) / CELL) + 1;
  const ny = Math.ceil((maxY - oy) / CELL) + 1;
  const nz = Math.ceil((maxZ - oz) / CELL) + 1;
  if (nx * ny * nz > 3_500_000) throw new Error(`Joint ${joint.pair} grid ${nx}x${ny}x${nz} is too large`);
  const at = (x: number, y: number, z: number) => idOf(nx, ny, x, y, z);
  const p = mesh.positions, ix = mesh.indices;
  const bins = new Map<string, number[]>();
  for (let t = 0; t < ix.length; t += 3) {
    const y0 = p[ix[t] * 3 + 1], z0 = p[ix[t] * 3 + 2];
    const y1 = p[ix[t + 1] * 3 + 1], z1 = p[ix[t + 1] * 3 + 2];
    const y2 = p[ix[t + 2] * 3 + 1], z2 = p[ix[t + 2] * 3 + 2];
    const yLo = Math.max(0, Math.floor((Math.min(y0, y1, y2) - oy) / CELL) - 1);
    const yHi = Math.min(ny - 1, Math.floor((Math.max(y0, y1, y2) - oy) / CELL) + 1);
    const zLo = Math.max(0, Math.floor((Math.min(z0, z1, z2) - oz) / CELL) - 1);
    const zHi = Math.min(nz - 1, Math.floor((Math.max(z0, z1, z2) - oz) / CELL) + 1);
    for (let y = yLo; y <= yHi; y += 1) for (let z = zLo; z <= zHi; z += 1) {
      const key = `${y},${z}`;
      const list = bins.get(key);
      if (list) list.push(t); else bins.set(key, [t]);
    }
  }
  const solid = new Uint8Array(nx * ny * nz);
  for (let y = 0; y < ny; y += 1) for (let z = 0; z < nz; z += 1) {
    const list = bins.get(`${y},${z}`);
    if (!list) continue;
    const y0 = oy + y * CELL + CELL * 0.37;
    const z0 = oz + z * CELL + CELL * 0.37;
    const hits: number[] = [];
    for (const t of list) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const ay = p[a + 1], az = p[a + 2], by = p[b + 1], bz = p[b + 2], cy = p[c + 1], cz = p[c + 2];
      const aby = by - ay, abz = bz - az, acy = cy - ay, acz = cz - az;
      const det = aby * acz - abz * acy;
      if (Math.abs(det) < 1e-8) continue;
      const py = y0 - ay, pz = z0 - az;
      const u = (py * acz - pz * acy) / det;
      const v = (aby * pz - abz * py) / det;
      if (u < -1e-4 || v < -1e-4 || u + v > 1 + 1e-4) continue;
      hits.push(p[a] + u * (p[b] - p[a]) + v * (p[c] - p[a]));
    }
    hits.sort((u, v) => u - v);
    const uniq: number[] = [];
    for (const hit of hits) if (!uniq.length || hit - uniq[uniq.length - 1] > 0.02) uniq.push(hit);
    for (let h = 0; h + 1 < uniq.length; h += 2) {
      const x0 = Math.max(0, Math.ceil((uniq[h] - ox) / CELL));
      const x1 = Math.min(nx - 1, Math.floor((uniq[h + 1] - ox) / CELL));
      for (let x = x0; x <= x1; x += 1) solid[at(x, y, z)] = 1;
    }
  }
  if (bridge) {
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    let ux = -dx * dy, uy = 1 - dy * dy, uz = -dz * dy;
    if (Math.hypot(ux, uy, uz) < 0.25) { ux = 1 - dx * dx; uy = -dy * dx; uz = -dz * dx; }
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const sx = dy * uz - dz * uy, sy = dz * ux - dx * uz, sz = dx * uy - dy * ux;
    for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
      const px = ox + x * CELL, py = oy + y * CELL, pz = oz + z * CELL;
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const ab2 = abx * abx + aby * aby + abz * abz || 1;
      let t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / ab2;
      if (t < 0 || t > 1) continue;
      const qx = px - (ax + abx * t), qy = py - (ay + aby * t), qz = pz - (az + abz * t);
      const w = qx * sx + qy * sy + qz * sz;
      const h = qx * ux + qy * uy + qz * uz;
      const ang = Math.atan2(h, w);
      const er = (BRIDGE_W * BRIDGE_H) / Math.hypot(BRIDGE_H * Math.cos(ang), BRIDGE_W * Math.sin(ang));
      if (Math.hypot(w, h) <= er) solid[at(x, y, z)] = 1;
    }
  }
  const outsideSeed = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) outsideSeed[i] = solid[i] ? 0 : 1;
  const distIn = edt(outsideSeed, nx, ny, nz);
  const sdf = new Float32Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i]) sdf[i] = -Math.sqrt(Math.max(0, distIn[i])) * CELL;
  const distOut = edt(solid, nx, ny, nz);
  for (let i = 0; i < solid.length; i += 1) if (!solid[i]) sdf[i] = Math.sqrt(Math.max(0, distOut[i])) * CELL;
  const sigmaCells = SIGMA / CELL;
  const radius = Math.max(1, Math.ceil(sigmaCells * 2));
  const kernel = new Float64Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const weight = Math.exp(-0.5 * (i / sigmaCells) ** 2);
    kernel[i + radius] = weight;
    sum += weight;
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
  const blurAxis = (input: Float32Array, axis: 0 | 1 | 2) => {
    const next = new Float32Array(input.length);
    const n = axis === 0 ? nx : axis === 1 ? ny : nz;
    const aN = axis === 0 ? ny : nx;
    const bN = axis === 2 ? ny : nz;
    const line = new Float64Array(n);
    for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
      for (let t = 0; t < n; t += 1) {
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        line[t] = input[at(x, y, z)];
      }
      for (let t = 0; t < n; t += 1) {
        let acc = 0, w = 0;
        const lo = Math.max(0, t - radius), hi = Math.min(n - 1, t + radius);
        for (let k = lo; k <= hi; k += 1) {
          const wk = kernel[k - t + radius];
          acc += line[k] * wk;
          w += wk;
        }
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        next[at(x, y, z)] = w > 0 ? acc / w : line[t];
      }
    }
    return next;
  };
  const blurred = blurAxis(blurAxis(blurAxis(sdf, 0), 1), 2);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    const px = ox + x * CELL, py = oy + y * CELL, pz = oz + z * CELL;
    const d = distPointSeg(px, py, pz, joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz);
    let w = 0;
    if (d < 3.2) w = 1;
    else if (d < 4.6) w = (4.6 - d) / 1.4;
    const i = at(x, y, z);
    sdf[i] = sdf[i] * (1 - w) + blurred[i] * w;
  }
  return { ox, oy, oz, nx, ny, nz, sdf, ax, ay, az, bx, by, bz };
}

function surfaceNets(field: { ox: number; oy: number; oz: number; nx: number; ny: number; nz: number; sdf: Float32Array; cell?: number }): Mesh {
  const { nx, ny, nz, ox, oy, oz, sdf } = field;
  const cell = field.cell ?? CELL;
  const vertOf = new Int32Array(nx * ny * nz);
  vertOf.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = (x: number, y: number, z: number) => sdf[idOf(nx, ny, x, y, z)];
  const edges: [number, number, number, number, number, number][] = [
    [0, 0, 0, 1, 0, 0], [1, 0, 0, 1, 1, 0], [0, 1, 0, 1, 1, 0], [0, 0, 0, 0, 1, 0],
    [0, 0, 1, 1, 0, 1], [1, 0, 1, 1, 1, 1], [0, 1, 1, 1, 1, 1], [0, 0, 1, 0, 1, 1],
    [0, 0, 0, 0, 0, 1], [1, 0, 0, 1, 0, 1], [0, 1, 0, 0, 1, 1], [1, 1, 0, 1, 1, 1],
  ];
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    let inside = 0;
    for (let dz = 0; dz < 2; dz += 1) for (let dy = 0; dy < 2; dy += 1) for (let dx = 0; dx < 2; dx += 1) {
      if (corner(x + dx, y + dy, z + dz) < 0) inside += 1;
    }
    if (inside === 0 || inside === 8) continue;
    let ax = 0, ay = 0, az = 0, count = 0;
    for (const e of edges) {
      const va = corner(x + e[0], y + e[1], z + e[2]);
      const vb = corner(x + e[3], y + e[4], z + e[5]);
      if ((va < 0) === (vb < 0)) continue;
      const t = va / (va - vb);
      ax += (x + e[0]) + (e[3] - e[0]) * t;
      ay += (y + e[1]) + (e[4] - e[1]) * t;
      az += (z + e[2]) + (e[5] - e[2]) * t;
      count += 1;
    }
    if (!count) continue;
    vertOf[idOf(nx, ny, x, y, z)] = positions.length / 3;
    positions.push(ox + (ax / count) * cell, oy + (ay / count) * cell, oz + (az / count) * cell);
  }
  const quad = (a: number, b: number, c: number, d: number, px: number, py: number, pz: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const ia = a * 3, ib = b * 3, ic = c * 3;
    const nx0 = (positions[ib + 1] - positions[ia + 1]) * (positions[ic + 2] - positions[ia + 2]) - (positions[ib + 2] - positions[ia + 2]) * (positions[ic + 1] - positions[ia + 1]);
    const ny0 = (positions[ib + 2] - positions[ia + 2]) * (positions[ic] - positions[ia]) - (positions[ib] - positions[ia]) * (positions[ic + 2] - positions[ia + 2]);
    const nz0 = (positions[ib] - positions[ia]) * (positions[ic + 1] - positions[ia + 1]) - (positions[ib + 1] - positions[ia + 1]) * (positions[ic] - positions[ia]);
    const gx = corner(Math.min(nx - 1, px + 1), py, pz) - corner(Math.max(0, px - 1), py, pz);
    const gy = corner(px, Math.min(ny - 1, py + 1), pz) - corner(px, Math.max(0, py - 1), pz);
    const gz = corner(px, py, Math.min(nz - 1, pz + 1)) - corner(px, py, Math.max(0, pz - 1));
    if (nx0 * gx + ny0 * gy + nz0 * gz > 0) indices.push(a, b, c, a, c, d);
    else indices.push(a, c, b, a, d, c);
  };
  const lookup = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vertOf[idOf(nx, ny, x, y, z)];
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x + 1, y, z) < 0)) continue;
    quad(lookup(x, y - 1, z - 1), lookup(x, y, z - 1), lookup(x, y, z), lookup(x, y - 1, z), x, y, z);
  }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y + 1, z) < 0)) continue;
    quad(lookup(x - 1, y, z - 1), lookup(x, y, z - 1), lookup(x, y, z), lookup(x - 1, y, z), x, y, z);
  }
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y, z + 1) < 0)) continue;
    quad(lookup(x - 1, y - 1, z), lookup(x, y - 1, z), lookup(x, y, z), lookup(x - 1, y, z), x, y, z);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function adjacency(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const ix = mesh.indices;
  const degree = new Int32Array(count);
  for (let i = 0; i < ix.length; i += 3) {
    degree[ix[i]] += 2; degree[ix[i + 1]] += 2; degree[ix[i + 2]] += 2;
  }
  const off = new Int32Array(count + 1);
  for (let i = 0; i < count; i += 1) off[i + 1] = off[i] + degree[i];
  const nbr = new Int32Array(off[count]);
  const fill = new Int32Array(count);
  const add = (a: number, b: number) => {
    if (a === b) return;
    nbr[off[a] + fill[a]] = b; fill[a] += 1;
    nbr[off[b] + fill[b]] = a; fill[b] += 1;
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
  }
  return { off, nbr };
}

function polishZone(mesh: Mesh, joint: Joint) {
  const src = mesh.positions;
  const count = src.length / 3;
  const pin = new Float32Array(count);
  for (let v = 0; v < count; v += 1) {
    const d = distPointSeg(src[v * 3], src[v * 3 + 1], src[v * 3 + 2], joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz);
    if (d >= 3.4) pin[v] = 1;
    else if (d > 2.2) pin[v] = (d - 2.2) / 1.2;
  }
  const { off, nbr } = adjacency(mesh);
  let cur = Float32Array.from(src);
  const step = (pos: Float32Array, lambda: number) => {
    const next = new Float32Array(pos.length);
    for (let v = 0; v < count; v += 1) {
      const start = off[v], end = off[v + 1];
      const w = pin[v];
      if (start === end || w >= 1) {
        next[v * 3] = pos[v * 3]; next[v * 3 + 1] = pos[v * 3 + 1]; next[v * 3 + 2] = pos[v * 3 + 2];
        continue;
      }
      let x = 0, y = 0, z = 0, n = 0;
      for (let k = start; k < end; k += 1) {
        const u = nbr[k] * 3;
        x += pos[u]; y += pos[u + 1]; z += pos[u + 2];
        n += 1;
      }
      const inv = 1 / n;
      const sx = pos[v * 3] + lambda * (x * inv - pos[v * 3]);
      const sy = pos[v * 3 + 1] + lambda * (y * inv - pos[v * 3 + 1]);
      const sz = pos[v * 3 + 2] + lambda * (z * inv - pos[v * 3 + 2]);
      next[v * 3] = sx * (1 - w) + pos[v * 3] * w;
      next[v * 3 + 1] = sy * (1 - w) + pos[v * 3 + 1] * w;
      next[v * 3 + 2] = sz * (1 - w) + pos[v * 3 + 2] * w;
    }
    return next;
  };
  for (let i = 0; i < 6; i += 1) {
    cur = step(cur, 0.5);
    cur = step(cur, -0.53);
  }
  return { positions: cur, indices: mesh.indices };
}

function keepFaces(mesh: Mesh, joint: Joint, inside: boolean): Mesh {
  const p = mesh.positions, ix = mesh.indices;
  const map = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t], b = ix[t + 1], c = ix[t + 2];
    const x = (p[a * 3] + p[b * 3] + p[c * 3]) / 3;
    const y = (p[a * 3 + 1] + p[b * 3 + 1] + p[c * 3 + 1]) / 3;
    const z = (p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3;
    const d = distPointSeg(x, y, z, joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz);
    if (inside ? d < CUT : d >= CUT) continue;
    for (const vertex of [a, b, c]) {
      let next = map.get(vertex);
      if (next === undefined) {
        next = positions.length / 3;
        map.set(vertex, next);
        positions.push(p[vertex * 3], p[vertex * 3 + 1], p[vertex * 3 + 2]);
      }
      indices.push(next);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function stitch(original: Mesh, fresh: Mesh, joint: Joint): Mesh {
  const kept = keepFaces(original, joint, true);
  const added = polishZone(keepFaces(fresh, joint, false), joint);
  const addedP = added.positions;
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < addedP.length / 3; i += 1) {
    const key = `${Math.floor(addedP[i * 3] / 0.75)},${Math.floor(addedP[i * 3 + 1] / 0.75)},${Math.floor(addedP[i * 3 + 2] / 0.75)}`;
    const list = buckets.get(key);
    if (list) list.push(i); else buckets.set(key, [i]);
  }
  const keptP = kept.positions;
  for (let i = 0; i < keptP.length / 3; i += 1) {
    const x = keptP[i * 3], y = keptP[i * 3 + 1], z = keptP[i * 3 + 2];
    const d = distPointSeg(x, y, z, joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz);
    if (d < CUT - 0.2 || d > CUT + 1.4) continue;
    const cx = Math.floor(x / 0.75), cy = Math.floor(y / 0.75), cz = Math.floor(z / 0.75);
    let best = 1.3, bx = x, by = y, bz = z;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const j of list) {
        const dd = Math.hypot(addedP[j * 3] - x, addedP[j * 3 + 1] - y, addedP[j * 3 + 2] - z);
        if (dd < best) { best = dd; bx = addedP[j * 3]; by = addedP[j * 3 + 1]; bz = addedP[j * 3 + 2]; }
      }
    }
    if (best < 1.3) { keptP[i * 3] = bx; keptP[i * 3 + 1] = by; keptP[i * 3 + 2] = bz; }
  }
  const combined = mergeMeshes([kept, added]);
  let mesh = weld(combined, 0.35);
  if (edgeCensus(mesh) > 0) mesh = weld(mesh, 0.55);
  if (signedVolume(mesh) < 0) mesh = flip(mesh);
  return mesh;
}

function remeshGroup(meshes: Mesh[], groupJoints: Joint[]): Mesh {
  const mesh = mergeMeshes(meshes);
  const box = bounds(mesh);
  const pad = 3;
  let cell = 0.7;
  const span = (lo: number, hi: number) => Math.ceil((hi - lo + pad * 2) / cell) + 2;
  while (span(box.minX, box.maxX) * span(box.minY, box.maxY) * span(box.minZ, box.maxZ) > 3_200_000) cell *= 1.15;
  const ox = Math.floor((box.minX - pad) / cell) * cell;
  const oy = Math.floor((box.minY - pad) / cell) * cell;
  const oz = Math.floor((box.minZ - pad) / cell) * cell;
  const nx = Math.ceil((box.maxX + pad - ox) / cell) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / cell) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / cell) + 1;
  console.log(`grid ${nx}x${ny}x${nz} cell ${Math.round(cell * 100) / 100}`);
  const at = (x: number, y: number, z: number) => idOf(nx, ny, x, y, z);
  const solid = new Uint8Array(nx * ny * nz);
  for (const one of meshes) {
  const p = one.positions, ix = one.indices;
  const bins = new Map<string, number[]>();
  for (let t = 0; t < ix.length; t += 3) {
    const y0 = p[ix[t] * 3 + 1], z0 = p[ix[t] * 3 + 2];
    const y1 = p[ix[t + 1] * 3 + 1], z1 = p[ix[t + 1] * 3 + 2];
    const y2 = p[ix[t + 2] * 3 + 1], z2 = p[ix[t + 2] * 3 + 2];
    const yLo = Math.max(0, Math.floor((Math.min(y0, y1, y2) - oy) / cell) - 1);
    const yHi = Math.min(ny - 1, Math.floor((Math.max(y0, y1, y2) - oy) / cell) + 1);
    const zLo = Math.max(0, Math.floor((Math.min(z0, z1, z2) - oz) / cell) - 1);
    const zHi = Math.min(nz - 1, Math.floor((Math.max(z0, z1, z2) - oz) / cell) + 1);
    for (let y = yLo; y <= yHi; y += 1) for (let z = zLo; z <= zHi; z += 1) {
      const key = `${y},${z}`;
      const list = bins.get(key);
      if (list) list.push(t); else bins.set(key, [t]);
    }
  }
  const markColumn = (y: number, z: number, yOff: number, zOff: number) => {
    const list = bins.get(`${y},${z}`);
    if (!list) return;
    const y0 = oy + y * cell + cell * yOff;
    const z0 = oz + z * cell + cell * zOff;
    const hits: number[] = [];
    for (const t of list) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const ay = p[a + 1], az = p[a + 2], by = p[b + 1], bz = p[b + 2], cy = p[c + 1], cz = p[c + 2];
      const det = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      if (Math.abs(det) < 1e-8) continue;
      const py = y0 - ay, pz = z0 - az;
      const u = (py * (cz - az) - pz * (cy - ay)) / det;
      const v = ((by - ay) * pz - (bz - az) * py) / det;
      if (u < -1e-4 || v < -1e-4 || u + v > 1 + 1e-4) continue;
      hits.push(p[a] + u * (p[b] - p[a]) + v * (p[c] - p[a]));
    }
    hits.sort((u, v) => u - v);
    const uniq: number[] = [];
    for (const hit of hits) if (!uniq.length || hit - uniq[uniq.length - 1] > cell * 0.15) uniq.push(hit);
    for (let h = 0; h + 1 < uniq.length; h += 2) {
      const x0 = Math.max(1, Math.ceil((uniq[h] - ox) / cell));
      const x1 = Math.min(nx - 2, Math.floor((uniq[h + 1] - ox) / cell));
      for (let x = x0; x <= x1; x += 1) solid[at(x, y, z)] = 1;
    }
  };
  for (let y = 1; y < ny - 1; y += 1) for (let z = 1; z < nz - 1; z += 1) {
    markColumn(y, z, 0.37, 0.37);
    markColumn(y, z, 0.71, 0.23);
  }
  }
  for (const joint of groupJoints) {
    let ax = joint.ax, ay = joint.ay, az = joint.az, bx = joint.bx, by = joint.by, bz = joint.bz;
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    const inset = joint.bridge ? 2.5 : 1.2;
    ax -= dx * inset; ay -= dy * inset; az -= dz * inset;
    bx += dx * inset; by += dy * inset; bz += dz * inset;
    const filletR = joint.bridge ? 0 : Math.min(4.2, Math.max(2.4, joint.gap * 0.5 + 1.4));
    const rw = joint.bridge ? BRIDGE_W : filletR;
    const rh = joint.bridge ? BRIDGE_H : filletR;
    let ux = -dx * dy, uy = 1 - dy * dy, uz = -dz * dy;
    if (Math.hypot(ux, uy, uz) < 0.25) { ux = 1 - dx * dx; uy = -dy * dx; uz = -dz * dx; }
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const sx = dy * uz - dz * uy, sy = dz * ux - dx * uz, sz = dx * uy - dy * ux;
    const reach = Math.max(rw, rh) + cell;
    const xLo = Math.max(1, Math.floor((Math.min(ax, bx) - reach - ox) / cell));
    const xHi = Math.min(nx - 2, Math.ceil((Math.max(ax, bx) + reach - ox) / cell));
    const yLo = Math.max(1, Math.floor((Math.min(ay, by) - reach - oy) / cell));
    const yHi = Math.min(ny - 2, Math.ceil((Math.max(ay, by) + reach - oy) / cell));
    const zLo = Math.max(1, Math.floor((Math.min(az, bz) - reach - oz) / cell));
    const zHi = Math.min(nz - 2, Math.ceil((Math.max(az, bz) + reach - oz) / cell));
    for (let z = zLo; z <= zHi; z += 1) for (let y = yLo; y <= yHi; y += 1) for (let x = xLo; x <= xHi; x += 1) {
      const px = ox + x * cell, py = oy + y * cell, pz = oz + z * cell;
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const ab2 = abx * abx + aby * aby + abz * abz || 1;
      const t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / ab2;
      if (t < 0 || t > 1) continue;
      const qx = px - (ax + abx * t), qy = py - (ay + aby * t), qz = pz - (az + abz * t);
      const wv = qx * sx + qy * sy + qz * sz;
      const hv = qx * ux + qy * uy + qz * uz;
      const ang = Math.atan2(hv, wv);
      const er = (rw * rh) / Math.hypot(rh * Math.cos(ang), rw * Math.sin(ang));
      if (Math.hypot(wv, hv) <= er) solid[at(x, y, z)] = 1;
    }
  }
  let voxels = 0;
  for (let i = 0; i < solid.length; i += 1) if (solid[i]) voxels += 1;
  console.log(`solid ${Math.round(voxels * cell * cell * cell)}`);
  const outsideSeed = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) outsideSeed[i] = solid[i] ? 0 : 1;
  const distIn = edt(outsideSeed, nx, ny, nz);
  const sdf = new Float32Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i]) sdf[i] = -Math.sqrt(Math.max(0, distIn[i])) * cell;
  const distOut = edt(solid, nx, ny, nz);
  for (let i = 0; i < solid.length; i += 1) if (!solid[i]) sdf[i] = Math.sqrt(Math.max(0, distOut[i])) * cell;
  const sigma = 2.2;
  const sigmaCells = sigma / cell;
  const radius = Math.max(1, Math.ceil(sigmaCells * 2));
  const kernel = new Float64Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const weight = Math.exp(-0.5 * (i / sigmaCells) ** 2);
    kernel[i + radius] = weight;
    sum += weight;
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
  const blurAxis = (input: Float32Array, axis: 0 | 1 | 2) => {
    const next = new Float32Array(input.length);
    const n = axis === 0 ? nx : axis === 1 ? ny : nz;
    const line = new Float64Array(n);
    const planes = axis === 2 ? 1 : nz;
    const rows = axis === 1 ? 1 : ny;
    const cols = axis === 0 ? 1 : nx;
    for (let a = 0; a < (axis === 0 ? ny * nz : axis === 1 ? nx * nz : nx * ny); a += 1) {
      const u = axis === 0 ? a % ny : axis === 1 ? a % nx : a % nx;
      const v = axis === 0 ? Math.floor(a / ny) : axis === 1 ? Math.floor(a / nx) : Math.floor(a / nx);
      for (let t = 0; t < n; t += 1) {
        const x = axis === 0 ? t : axis === 1 ? u : u;
        const y = axis === 0 ? u : axis === 1 ? t : v;
        const z = axis === 0 ? v : axis === 1 ? v : t;
        line[t] = input[at(x, y, z)];
      }
      for (let t = 0; t < n; t += 1) {
        let acc = 0, w = 0;
        const lo = Math.max(0, t - radius), hi = Math.min(n - 1, t + radius);
        for (let k = lo; k <= hi; k += 1) {
          const wk = kernel[k - t + radius];
          acc += line[k] * wk;
          w += wk;
        }
        const x = axis === 0 ? t : axis === 1 ? u : u;
        const y = axis === 0 ? u : axis === 1 ? t : v;
        const z = axis === 0 ? v : axis === 1 ? v : t;
        next[at(x, y, z)] = w > 0 ? acc / w : line[t];
      }
    }
    void planes; void rows; void cols;
    return next;
  };
  const blurred = blurAxis(blurAxis(blurAxis(sdf, 0), 1), 2);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    const px = ox + x * cell, py = oy + y * cell, pz = oz + z * cell;
    let d = Infinity;
    for (const joint of groupJoints) d = Math.min(d, distPointSeg(px, py, pz, joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz));
    let w = 0;
    if (d < 2.6) w = 1;
    else if (d < 4.2) w = (4.2 - d) / 1.6;
    const i = at(x, y, z);
    sdf[i] = sdf[i] * (1 - w) + blurred[i] * w;
  }
  let out = surfaceNets({ ox, oy, oz, nx, ny, nz, sdf, cell });
  const pos = out.positions;
  const count = pos.length / 3;
  const pin = new Float32Array(count);
  for (let v = 0; v < count; v += 1) {
    let d = Infinity;
    for (const joint of groupJoints) d = Math.min(d, distPointSeg(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz));
    if (d >= 3.4) pin[v] = 1;
    else if (d > 2.2) pin[v] = (d - 2.2) / 1.2;
  }
  const { off, nbr } = adjacency(out);
  let cur = Float32Array.from(pos);
  const step = (src: Float32Array, lambda: number) => {
    const next = new Float32Array(src.length);
    for (let v = 0; v < count; v += 1) {
      const start = off[v], end = off[v + 1];
      const w = pin[v];
      if (start === end || w >= 1) {
        next[v * 3] = src[v * 3]; next[v * 3 + 1] = src[v * 3 + 1]; next[v * 3 + 2] = src[v * 3 + 2];
        continue;
      }
      let x = 0, y = 0, z = 0, n = 0;
      for (let k = start; k < end; k += 1) {
        const u = nbr[k] * 3;
        x += src[u]; y += src[u + 1]; z += src[u + 2];
        n += 1;
      }
      const inv = 1 / n;
      const sx = src[v * 3] + lambda * (x * inv - src[v * 3]);
      const sy = src[v * 3 + 1] + lambda * (y * inv - src[v * 3 + 1]);
      const sz = src[v * 3 + 2] + lambda * (z * inv - src[v * 3 + 2]);
      next[v * 3] = sx * (1 - w) + src[v * 3] * w;
      next[v * 3 + 1] = sy * (1 - w) + src[v * 3 + 1] * w;
      next[v * 3 + 2] = sz * (1 - w) + src[v * 3 + 2] * w;
    }
    return next;
  };
  for (let i = 0; i < 4; i += 1) {
    cur = step(cur, 0.5);
    cur = step(cur, -0.53);
  }
  out = { positions: cur, indices: out.indices };
  if (signedVolume(out) < 0) out = flip(out);
  return out;
}

function fuse(source: Mesh, joint: Joint) {
  const field = raster(source, joint);
  const fresh = surfaceNets(field);
  return stitch(source, fresh, joint);
}

function parsePairs(dir: string) {
  const lines = readFileSync(join(dir, "..", "connect-sheet", "pairs.csv"), "utf8").trim().split(/\r?\n/);
  const header = lines[0].split(",");
  const col = (name: string) => header.indexOf(name);
  const extra = new Set(["P19", "P20", "P24", "P25", "P26", "P33"]);
  const chosen = [];
  for (const line of lines.slice(1)) {
    const cell = line.split(",");
    const pair = cell[col("pair")];
    const n = Number(pair.slice(1));
    if (!((n >= 1 && n <= 16) || extra.has(pair))) continue;
    chosen.push({ pair, a: cell[col("clusterA")], b: cell[col("clusterB")] });
  }
  return chosen;
}

async function main() {
  const startedAll = Date.now();
  const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
  const source = readObj(join(dir, "stage-3-smooth-c5.obj"));
  const parts0 = componentsOf(source);
  if (parts0.length !== ids.length) throw new Error(`Expected ${ids.length} components, found ${parts0.length}`);
  const { loadPosedCluster } = await import("../lib/interpretation/lab/walls-test-2/load-clusters");
  const posed = ids.map((id) => center(loadPosedCluster(id)));
  const labels = parts0.map((part) => {
    const c = center(part);
    let best = 0, dist = Infinity;
    posed.forEach((point, index) => {
      const d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z);
      if (d < dist) { dist = d; best = index; }
    });
    return ids[best];
  });
  if (new Set(labels).size !== ids.length) throw new Error(`labels collided: ${labels.join(",")}`);
  const byId = new Map<string, Mesh>();
  parts0.forEach((part, index) => byId.set(labels[index], part));
  const volumes = new Map<string, number>();
  for (const id of ids) volumes.set(id, meshVolume(byId.get(id)!));
  const chosen = parsePairs(dir);
  const joints: Joint[] = [];
  for (const item of chosen) {
    const hit = nearestSamples(byId.get(item.a)!, byId.get(item.b)!);
    const bridge = ["P19", "P20", "P24", "P25", "P26", "P33"].includes(item.pair);
    let x = (hit.ax + hit.bx) / 2, y = (hit.ay + hit.by) / 2, z = (hit.az + hit.bz) / 2;
    const fillet = Math.min(4.2, Math.max(2.4, hit.gap * 0.5 + 1.4));
    let width = bridge ? BRIDGE_W * 2 : Math.round(fillet * 2 * 10) / 10;
    let height = bridge ? BRIDGE_H * 2 : width;
    if (!bridge) {
      const pts = contactPatch(byId.get(item.a)!, byId.get(item.b)!, hit.ax, hit.ay, hit.az, hit.bx, hit.by, hit.bz);
      if (pts.length >= 15) {
        const patch = patchExtents(pts, hit.ax, hit.ay, hit.az, hit.bx, hit.by, hit.bz);
        x = patch.x; y = patch.y; z = patch.z;
        width = patch.width; height = patch.height;
      }
    }
    joints.push({
      pair: item.pair, a: item.a, b: item.b,
      ax: hit.ax, ay: hit.ay, az: hit.az, bx: hit.bx, by: hit.by, bz: hit.bz,
      gap: Math.round(hit.gap * 100) / 100,
      x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, z: Math.round(z * 100) / 100,
      width: Math.round(width * 10) / 10, height: Math.round(height * 10) / 10,
      bridge,
    });
  }
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const p = parent.get(id) ?? id;
    if (p === id) return id;
    const root = find(p);
    parent.set(id, root);
    return root;
  };
  for (const joint of joints) {
    const ra = find(joint.a), rb = find(joint.b);
    if (ra !== rb) parent.set(rb, ra);
  }
  for (const joint of joints) {
    console.log(`${joint.pair} ${joint.a.split("--")[1]}-${joint.b.split("--")[1]} gap ${joint.gap} bridge ${joint.bridge} w ${joint.width} h ${joint.height}`);
  }
  const partOf = new Map<string, { ids: string[]; mesh: Mesh }>();
  const seen = new Set<string>();
  for (const id of ids) {
    const root = find(id);
    if (seen.has(root)) continue;
    seen.add(root);
    const members = ids.filter((item) => find(item) === root);
    const meshes = members.map((item) => byId.get(item)!);
    const groupJoints = joints.filter((joint) => members.includes(joint.a) && members.includes(joint.b));
    const started = Date.now();
    const fused = members.length === 1 ? meshes[0] : remeshGroup(meshes, groupJoints);
    const next = { ids: members, mesh: fused };
    for (const item of members) partOf.set(item, next);
    const open = members.length === 1 ? 0 : edgeCensus(fused);
    const parts = members.length === 1 ? 1 : componentsOf(fused).length;
    console.log(`fused ${members.map((item) => item.split("--")[1]).join(" ")} open ${open} parts ${parts} ${Math.round((Date.now() - started) / 100) / 10}s`);
  }
  const groups = new Map<string, { ids: string[]; mesh: Mesh }>();
  for (const id of ids) {
    const root = find(id);
    const part = partOf.get(id)!;
    if (!groups.has(root)) groups.set(root, part);
  }
  const rows = [];
  const out: Mesh[] = [];
  for (const group of groups.values()) {
    const before = group.ids.reduce((sum, id) => sum + (volumes.get(id) ?? 0), 0);
    const after = meshVolume(group.mesh);
    const fused = group.ids.length > 1;
    const open = fused ? edgeCensus(group.mesh) : 0;
    const components = fused ? componentsOf(group.mesh).length : 1;
    rows.push({
      clusters: group.ids.map((id) => id.split("--")[1]).join(" "),
      components,
      closed: open === 0,
      openEdges: open,
      volumeBefore: Math.round(before),
      volumeAfter: Math.round(after),
      volumeGap: before ? Math.round((after - before) / before * 1000) / 1000 : 0,
    });
    out.push(group.mesh);
    console.log(`group ${rows[rows.length - 1].clusters} parts ${components} open ${open} vol ${rows[rows.length - 1].volumeBefore}->${rows[rows.length - 1].volumeAfter}`);
  }
  const failed = rows.filter((row) => row.clusters.includes(" ") && (!row.closed || row.components !== 1 || row.volumeGap > 0.2));
  const seconds = Math.round((Date.now() - startedAll) / 100) / 10;
  writeFileSync(join(dir, "connect-joints.json"), JSON.stringify({
    pairs: joints.map((joint) => ({
      pair: joint.pair,
      clusterA: joint.a,
      clusterB: joint.b,
      x: joint.x,
      y: joint.y,
      z: joint.z,
      widthFt: joint.width,
      heightFt: joint.height,
      gapFt: joint.gap,
      bridge: joint.bridge,
    })),
  }, null, 2));
  writeFileSync(join(dir, "connect-report.json"), JSON.stringify({ seconds, rows, failed: failed.map((row) => row.clusters) }, null, 2));
  if (failed.length) {
    console.log("GATES", failed.map((row) => row.clusters).join(" | "));
    process.exitCode = 1;
    return;
  }
  writeObj(join(dir, "stage-3b-connect.obj"), mergeMeshes(out));
  console.log(`wrote stage-3b-connect.obj in ${seconds}s`);
}

void main();
