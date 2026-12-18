/**
 * Chunk 1 Connect v3. Direct fusion of C5 clusters that touch (gap <= 0.5 ft).
 * No bridges, tubes, or connectors. Writes stage-3b-connect-v3.obj.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const CELL = 0.5;
const TOUCH = 0.5;
const FILLET = 2;
const SIGMA = 2.75;
const ARM_SIGMA = 0.9;
const LIMIT = 0.8;
const LAMBDA = 0.5;
const MU = -0.53;
const IDS = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];
const ARMS = new Set(["occ-z15--1", "occ-z16--1u"]);
const DENY = new Set(["P19", "P20", "P24", "P25", "P26", "P33", "P39", "P42"]);

type Field = { ox: number; oy: number; oz: number; nx: number; ny: number; nz: number; cell: number };
type Box = { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
type Pt = { x: number; y: number; z: number };

function idOf(nx: number, ny: number, x: number, y: number, z: number) {
  return x + nx * (y + ny * z);
}
function bounds(mesh: Mesh): Box {
  const p = mesh.positions;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i]; if (p[i + 1] < minY) minY = p[i + 1]; if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i] > maxX) maxX = p[i]; if (p[i + 1] > maxY) maxY = p[i + 1]; if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}
function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
}
function weld(mesh: Mesh, tol = 1e-4): Mesh {
  const p = mesh.positions;
  const map = new Map<string, number>();
  const remap = new Int32Array(p.length / 3);
  const positions: number[] = [];
  const q = (v: number) => Math.round(v / tol);
  for (let i = 0; i < p.length; i += 3) {
    const key = `${q(p[i])},${q(p[i + 1])},${q(p[i + 2])}`;
    let id = map.get(key);
    if (id === undefined) { id = positions.length / 3; map.set(key, id); positions.push(p[i], p[i + 1], p[i + 2]); }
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
function componentsOf(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let r = a; while (parent[r] !== r) r = parent[r];
    let x = a; while (parent[x] !== r) { const n = parent[x]; parent[x] = r; x = n; }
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
  for (let i = 0; i < indices.length; i += 3) { const t = indices[i + 1]; indices[i + 1] = indices[i + 2]; indices[i + 2] = t; }
  return { positions: mesh.positions, indices };
}
function boundaryCount(mesh: Mesh) {
  const ix = mesh.indices;
  const map = new Map<string, number>();
  const add = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < ix.length; i += 3) { add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]); }
  let boundary = 0;
  for (const n of map.values()) if (n === 1) boundary += 1;
  return boundary;
}
function closest(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return { d: Math.hypot(apx, apy, apz), x: ax, y: ay, z: az };
  const bpx = px - bx, bpy = py - by, bpz = pz - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return { d: Math.hypot(bpx, bpy, bpz), x: bx, y: by, z: bz };
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return { d: Math.hypot(cpx, cpy, cpz), x: cx, y: cy, z: cz };
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); const x = ax + abx * v, y = ay + aby * v, z = az + abz * v; return { d: Math.hypot(x - px, y - py, z - pz), x, y, z }; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); const x = ax + acx * w, y = ay + acy * w, z = az + acz * w; return { d: Math.hypot(x - px, y - py, z - pz), x, y, z }; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); const x = bx + (cx - bx) * w, y = by + (cy - by) * w, z = bz + (cz - bz) * w; return { d: Math.hypot(x - px, y - py, z - pz), x, y, z }; }
  const denom = 1 / (va + vb + vc), v = vb * denom, w = vc * denom;
  const x = ax + abx * v + acx * w, y = ay + aby * v + acy * w, z = az + abz * v + acz * w;
  return { d: Math.hypot(x - px, y - py, z - pz), x, y, z };
}
function triPack(mesh: Mesh) {
  const p = mesh.positions, ix = mesh.indices, size = 4;
  const buckets = new Map<string, number[]>();
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const key = `${Math.floor((p[a] + p[b] + p[c]) / (3 * size))},${Math.floor((p[a + 1] + p[b + 1] + p[c + 1]) / (3 * size))},${Math.floor((p[a + 2] + p[b + 2] + p[c + 2]) / (3 * size))}`;
    const list = buckets.get(key);
    if (list) list.push(t); else buckets.set(key, [t]);
  }
  return { p, ix, buckets, size };
}
function nearest(pack: ReturnType<typeof triPack>, x: number, y: number, z: number, rad = 2) {
  const { p, ix, buckets, size } = pack;
  const sx = Math.floor(x / size), sy = Math.floor(y / size), sz = Math.floor(z / size);
  let best = 80, bx = x, by = y, bz = z;
  for (let dz = -rad; dz <= rad; dz += 1) for (let dy = -rad; dy <= rad; dy += 1) for (let dx = -rad; dx <= rad; dx += 1) {
    const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
    if (!list) continue;
    for (const t of list) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const hit = closest(x, y, z, p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]);
      if (hit.d < best) { best = hit.d; bx = hit.x; by = hit.y; bz = hit.z; }
    }
  }
  return { d: best, x: bx, y: by, z: bz };
}
function surfaceGap(a: Mesh, b: Mesh) {
  const pack = triPack(b);
  const p = a.positions;
  let best = 80, ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
  const step = Math.max(1, Math.floor(p.length / 3 / 4000));
  for (let i = 0; i < p.length; i += step * 3) {
    const hit = nearest(pack, p[i], p[i + 1], p[i + 2], 2);
    if (hit.d < best) { best = hit.d; ax = p[i]; ay = p[i + 1]; az = p[i + 2]; bx = hit.x; by = hit.y; bz = hit.z; }
  }
  if (best < 2) {
    for (let i = 0; i < p.length; i += 3) {
      if (Math.hypot(p[i] - ax, p[i + 1] - ay, p[i + 2] - az) > 8) continue;
      const hit = nearest(pack, p[i], p[i + 1], p[i + 2], 1);
      if (hit.d < best) { best = hit.d; ax = p[i]; ay = p[i + 1]; az = p[i + 2]; bx = hit.x; by = hit.y; bz = hit.z; }
    }
  }
  return { gap: best, ax, ay, az, bx, by, bz };
}
function contactPoints(a: Mesh, b: Mesh, limit: number) {
  const pack = triPack(b);
  const p = a.positions;
  const pts: Pt[] = [];
  const step = Math.max(1, Math.floor(p.length / 3 / 8000));
  for (let i = 0; i < p.length; i += step * 3) {
    const hit = nearest(pack, p[i], p[i + 1], p[i + 2], 1);
    if (hit.d <= limit) pts.push({ x: (p[i] + hit.x) / 2, y: (p[i + 1] + hit.y) / 2, z: (p[i + 2] + hit.z) / 2 });
  }
  return pts;
}
function frameOf(dx: number, dy: number, dz: number) {
  let ux = -dx * dy, uy = 1 - dy * dy, uz = -dz * dy;
  if (Math.hypot(ux, uy, uz) < 0.25) { ux = 1 - dx * dx; uy = -dy * dx; uz = -dz * dx; }
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const sx = dy * uz - dz * uy, sy = dz * ux - dx * uz, sz = dx * uy - dy * ux;
  return { sx, sy, sz, ux, uy, uz };
}
function sectionSize(pts: Pt[], dx: number, dy: number, dz: number) {
  const { sx, sy, sz, ux, uy, uz } = frameOf(dx, dy, dz);
  let minW = Infinity, maxW = -Infinity, minH = Infinity, maxH = -Infinity;
  for (const p of pts) {
    const w = p.x * sx + p.y * sy + p.z * sz, h = p.x * ux + p.y * uy + p.z * uz;
    if (w < minW) minW = w; if (w > maxW) maxW = w; if (h < minH) minH = h; if (h > maxH) maxH = h;
  }
  const width = pts.length ? Math.max(0.1, maxW - minW) : 0;
  const height = pts.length ? Math.max(0.1, maxH - minH) : 0;
  return { width, height };
}

function edt(seedZero: Uint8Array, nx: number, ny: number, nz: number) {
  const vol = nx * ny * nz;
  const dist = new Float32Array(vol);
  for (let i = 0; i < vol; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const maxN = Math.max(nx, ny, nz);
  const f = new Float64Array(maxN), out = new Float64Array(maxN), zpar = new Float64Array(maxN + 1);
  const v = new Int32Array(maxN);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0; v[0] = 0; zpar[0] = -Infinity; zpar[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) { k -= 1; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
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
function gridFor(box: Box, pad: number): Field {
  const ox = Math.floor((box.minX - pad) / CELL) * CELL;
  const oy = Math.floor((box.minY - pad) / CELL) * CELL;
  const oz = Math.floor((box.minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / CELL) + 1;
  if (nx * ny * nz > 20_000_000) throw new Error(`grid ${nx}x${ny}x${nz} is too large`);
  return { ox, oy, oz, nx, ny, nz, cell: CELL };
}
function occupy(mesh: Mesh, field: Field, rounds = 1) {
  const { ox, oy, oz, nx, ny, nz } = field;
  const shell = new Uint8Array(nx * ny * nz);
  const at = (x: number, y: number, z: number) => idOf(nx, ny, x, y, z);
  const p = mesh.positions, ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / CELL), j = Math.round((y - oy) / CELL), k = Math.round((z - oz) / CELL);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    shell[at(i, j, k)] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const edge = Math.max(Math.hypot(bx - ax, by - ay, bz - az), Math.hypot(cx - ax, cy - ay, cz - az), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (CELL * 0.45)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + (bx - ax) * su + (cx - ax) * sv, ay + (by - ay) * su + (cy - ay) * sv, az + (bz - az) * su + (cz - az) * sv);
    }
  }
  let barrier = shell;
  for (let round = 0; round < rounds; round += 1) {
    const next = new Uint8Array(shell.length);
    for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
      if (!barrier[at(x, y, z)]) continue;
      next[at(x, y, z)] = 1;
      next[at(x + 1, y, z)] = 1; next[at(x - 1, y, z)] = 1;
      next[at(x, y + 1, z)] = 1; next[at(x, y - 1, z)] = 1;
      next[at(x, y, z + 1)] = 1; next[at(x, y, z - 1)] = 1;
    }
    barrier = next;
  }
  const outside = new Uint8Array(shell.length);
  const queue = new Int32Array(shell.length);
  let qt = 0;
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = at(x, y, z);
    if (outside[i] || barrier[i]) return;
    outside[i] = 1; queue[qt] = i; qt += 1;
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) { push(x, 0, z); push(x, ny - 1, z); }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) { push(x, y, 0); push(x, y, nz - 1); }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) { push(0, y, z); push(nx - 1, y, z); }
  for (let q = 0; q < qt; q += 1) {
    const i = queue[q], x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  for (let i = 0; i < solid.length; i += 1) solid[i] = outside[i] ? 0 : 1;
  return solid;
}
function solidCount(solid: Uint8Array) {
  let n = 0;
  for (let i = 0; i < solid.length; i += 1) n += solid[i];
  return n;
}
function fieldSdf(mesh: Mesh, field: Field) {
  let solid = occupy(mesh, field, 1);
  const expect = meshVolume(mesh) / (CELL * CELL * CELL);
  if (solidCount(solid) < expect * 0.45) {
    console.log("  reseal");
    solid = occupy(mesh, field, 2);
  }
  return sharpSdf(solid, field);
}
function sharpSdf(solid: Uint8Array, field: Field) {
  const { nx, ny, nz } = field;
  const outside = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) outside[i] = solid[i] ? 0 : 1;
  const distIn = edt(outside, nx, ny, nz);
  const sdf = new Float32Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i]) sdf[i] = -Math.sqrt(Math.max(0, distIn[i])) * CELL;
  const distOut = edt(solid, nx, ny, nz);
  for (let i = 0; i < solid.length; i += 1) if (!solid[i]) sdf[i] = Math.sqrt(Math.max(0, distOut[i])) * CELL;
  return sdf;
}
function smoothMin(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
function falloff(d: number, k: number) {
  if (d >= k) return 0;
  const t = 1 - d / k;
  return t * t * (3 - 2 * t);
}
function pointDistance(field: Field, pts: Pt[]) {
  const { nx, ny, nz, ox, oy, oz } = field;
  const seed = new Uint8Array(nx * ny * nz);
  for (const p of pts) {
    const x = Math.round((p.x - ox) / CELL), y = Math.round((p.y - oy) / CELL), z = Math.round((p.z - oz) / CELL);
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
    seed[idOf(nx, ny, x, y, z)] = 1;
  }
  const squared = edt(seed, nx, ny, nz);
  const dist = new Float32Array(seed.length);
  for (let i = 0; i < dist.length; i += 1) dist[i] = seed[i] ? 0 : Math.sqrt(Math.max(0, squared[i])) * CELL;
  return dist;
}

function gaussianKernel(sigmaCells: number) {
  const radius = Math.max(1, Math.ceil(sigmaCells * 3));
  const kernel = new Float64Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) { const w = Math.exp(-0.5 * (i / sigmaCells) ** 2); kernel[i + radius] = w; sum += w; }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
  return kernel;
}
function blurGaussian(src: Float32Array, field: Field, sigmaFt: number) {
  const { nx, ny, nz } = field;
  const kernel = gaussianKernel(sigmaFt / CELL);
  const radius = (kernel.length - 1) >> 1;
  const blurAxis = (input: Float32Array, axis: 0 | 1 | 2) => {
    const next = new Float32Array(input.length);
    const n = axis === 0 ? nx : axis === 1 ? ny : nz;
    const aN = axis === 0 ? ny : nx;
    const bN = axis === 2 ? ny : nz;
    const line = new Float64Array(n);
    for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
      for (let t = 0; t < n; t += 1) {
        const x = axis === 0 ? t : a, y = axis === 1 ? t : axis === 0 ? a : b, z = axis === 2 ? t : b;
        line[t] = input[idOf(nx, ny, x, y, z)];
      }
      for (let t = 0; t < n; t += 1) {
        let acc = 0, w = 0;
        const lo = Math.max(0, t - radius), hi = Math.min(n - 1, t + radius);
        for (let k = lo; k <= hi; k += 1) { const weight = kernel[k - t + radius]; acc += line[k] * weight; w += weight; }
        const x = axis === 0 ? t : a, y = axis === 1 ? t : axis === 0 ? a : b, z = axis === 2 ? t : b;
        next[idOf(nx, ny, x, y, z)] = w > 0 ? acc / w : line[t];
      }
    }
    return next;
  };
  return blurAxis(blurAxis(blurAxis(src, 0), 1), 2);
}
function edtPlan(seedZero: Uint8Array, nx: number, nz: number) {
  const dist = new Float32Array(nx * nz);
  for (let i = 0; i < dist.length; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const nMax = Math.max(nx, nz);
  const f = new Float64Array(nMax), out = new Float64Array(nMax), zpar = new Float64Array(nMax + 1);
  const v = new Int32Array(nMax);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0; v[0] = 0; zpar[0] = -Infinity; zpar[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) { k -= 1; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k += 1; v[k] = q; zpar[k] = s; zpar[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q += 1) { while (zpar[k + 1] < q) k += 1; const d = q - v[k]; out[q] = d * d + f[v[k]]; }
    for (let t = 0; t < n; t += 1) push(t, out);
  };
  for (let z = 0; z < nz; z += 1) pass(nx, (t, into) => { into[t] = dist[t + nx * z]; }, (t, from) => { dist[t + nx * z] = from[t]; });
  for (let x = 0; x < nx; x += 1) pass(nz, (t, into) => { into[t] = dist[x + nx * t]; }, (t, from) => { dist[x + nx * t] = from[t]; });
  return dist;
}
function armReach(mesh: Mesh) {
  const box = bounds(mesh);
  const ox = Math.floor((box.minX - CELL) / CELL) * CELL;
  const oz = Math.floor((box.minZ - CELL) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + CELL - ox) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + CELL - oz) / CELL) + 1;
  const columns = new Uint8Array(nx * nz);
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    const x = Math.round((p[i] - ox) / CELL), z = Math.round((p[i + 2] - oz) / CELL);
    if (x >= 0 && z >= 0 && x < nx && z < nz) columns[x + nx * z] = 1;
  }
  const outside = new Uint8Array(columns.length);
  for (let i = 0; i < columns.length; i += 1) outside[i] = columns[i] ? 0 : 1;
  const dist = edtPlan(outside, nx, nz);
  const radius = Math.round(5 / CELL);
  const core = new Uint8Array(columns.length);
  for (let i = 0; i < columns.length; i += 1) if (columns[i] && dist[i] >= radius * radius) core[i] = 1;
  const seen = new Uint8Array(columns.length);
  const arm = new Uint8Array(columns.length);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!columns[x + nx * z] || core[x + nx * z] || seen[x + nx * z]) continue;
    const bag: number[] = [];
    const stamp = (xx: number, zz: number) => {
      if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) return;
      const i = xx + nx * zz;
      if (seen[i] || !columns[i] || core[i]) return;
      seen[i] = 1; bag.push(i);
    };
    stamp(x, z);
    let minX = x, maxX = x, minZ = z, maxZ = z;
    for (let q = 0; q < bag.length; q += 1) {
      const i = bag[q], xx = i % nx, zz = Math.floor(i / nx);
      if (xx < minX) minX = xx; if (xx > maxX) maxX = xx; if (zz < minZ) minZ = zz; if (zz > maxZ) maxZ = zz;
      stamp(xx + 1, zz); stamp(xx - 1, zz); stamp(xx, zz + 1); stamp(xx, zz - 1);
    }
    if (Math.max(maxX - minX, maxZ - minZ) * CELL < 8) continue;
    for (const i of bag) arm[i] = 1;
  }
  const blend = Math.round(2 / CELL);
  const reach = new Int16Array(arm.length).fill(9999);
  const seeds: number[] = [];
  for (let i = 0; i < arm.length; i += 1) if (arm[i]) { reach[i] = 0; seeds.push(i); }
  for (let q = 0; q < seeds.length; q += 1) {
    const i = seeds[q], x = i % nx, z = Math.floor(i / nx);
    if (reach[i] >= blend) continue;
    for (const [ddx, ddz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + ddx, zz = z + ddz;
      if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      const j = xx + nx * zz;
      if (reach[j] <= reach[i] + 1) continue;
      reach[j] = reach[i] + 1; seeds.push(j);
    }
  }
  const map = new Map<number, number>();
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    const d = reach[x + nx * z];
    if (d > blend) continue;
    map.set((Math.round((ox + x * CELL) / CELL) + 20000) * 100000 + (Math.round((oz + z * CELL) / CELL) + 20000), d);
  }
  return map;
}
function cornerRange(sdf: Float32Array, field: Field) {
  const { nx, ny, nz } = field;
  const lo = new Float32Array(sdf.length), hi = new Float32Array(sdf.length);
  lo.fill(Infinity); hi.fill(-Infinity);
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    let min = Infinity, max = -Infinity;
    for (let dz = 0; dz < 2; dz += 1) for (let dy = 0; dy < 2; dy += 1) for (let dx = 0; dx < 2; dx += 1) {
      const value = sdf[idOf(nx, ny, x + dx, y + dy, z + dz)];
      if (value < min) min = value; if (value > max) max = value;
    }
    const i = idOf(nx, ny, x, y, z);
    lo[i] = min; hi[i] = max;
  }
  return { lo, hi };
}
function surfaceNets(field: Field, sdf: Float32Array, iso: number): Mesh {
  const { nx, ny, nz, ox, oy, oz, cell } = field;
  const cells: number[] = [];
  for (let i = 0; i < sdf.length; i += 1) {
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    if (x >= nx - 1 || y >= ny - 1 || z >= nz - 1) continue;
    let neg = false, pos = false;
    for (let dz = 0; dz < 2 && !(neg && pos); dz += 1) for (let dy = 0; dy < 2 && !(neg && pos); dy += 1) for (let dx = 0; dx < 2; dx += 1) {
      if (sdf[idOf(nx, ny, x + dx, y + dy, z + dz)] < iso) neg = true; else pos = true;
    }
    if (neg && pos) cells.push(i);
  }
  const vertOf = new Int32Array(nx * ny * nz);
  vertOf.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = (x: number, y: number, z: number) => sdf[idOf(nx, ny, x, y, z)] - iso;
  const edges: [number, number, number, number, number, number][] = [
    [0, 0, 0, 1, 0, 0], [1, 0, 0, 1, 1, 0], [0, 1, 0, 1, 1, 0], [0, 0, 0, 0, 1, 0],
    [0, 0, 1, 1, 0, 1], [1, 0, 1, 1, 1, 1], [0, 1, 1, 1, 1, 1], [0, 0, 1, 0, 1, 1],
    [0, 0, 0, 0, 0, 1], [1, 0, 0, 1, 0, 1], [0, 1, 0, 0, 1, 1], [1, 1, 0, 1, 1, 1],
  ];
  for (const i of cells) {
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    let ax = 0, ay = 0, az = 0, count = 0;
    for (const e of edges) {
      const va = corner(x + e[0], y + e[1], z + e[2]), vb = corner(x + e[3], y + e[4], z + e[5]);
      if ((va < 0) === (vb < 0)) continue;
      const t = va / (va - vb);
      ax += (x + e[0]) + (e[3] - e[0]) * t; ay += (y + e[1]) + (e[4] - e[1]) * t; az += (z + e[2]) + (e[5] - e[2]) * t;
      count += 1;
    }
    if (!count) continue;
    vertOf[i] = positions.length / 3;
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
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vertOf[idOf(nx, ny, x, y, z)];
  for (const i of cells) {
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    if (x < nx - 1 && (corner(x, y, z) < 0) !== (corner(x + 1, y, z) < 0)) quad(at(x, y - 1, z - 1), at(x, y, z - 1), at(x, y, z), at(x, y - 1, z), x, y, z);
    if (y < ny - 1 && (corner(x, y, z) < 0) !== (corner(x, y + 1, z) < 0)) quad(at(x - 1, y, z - 1), at(x, y, z - 1), at(x, y, z), at(x - 1, y, z), x, y, z);
    if (z < nz - 1 && (corner(x, y, z) < 0) !== (corner(x, y, z + 1) < 0)) quad(at(x - 1, y - 1, z), at(x, y - 1, z), at(x, y, z), at(x - 1, y, z), x, y, z);
  }
  return weld({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }, 1e-4);
}
function taubin(mesh: Mesh, iterations: number) {
  const src = mesh.positions;
  const count = src.length / 3;
  const ix = mesh.indices;
  const degree = new Int32Array(count);
  const touch = (a: number, b: number) => { if (a !== b) { degree[a] += 1; degree[b] += 1; } };
  for (let i = 0; i < ix.length; i += 3) { touch(ix[i], ix[i + 1]); touch(ix[i + 1], ix[i + 2]); touch(ix[i + 2], ix[i]); }
  const off = new Int32Array(count + 1);
  for (let i = 0; i < count; i += 1) off[i + 1] = off[i] + degree[i];
  const nbr = new Int32Array(off[count]);
  const fill = new Int32Array(count);
  const add = (a: number, b: number) => { if (a === b) return; nbr[off[a] + fill[a]] = b; fill[a] += 1; nbr[off[b] + fill[b]] = a; fill[b] += 1; };
  for (let i = 0; i < ix.length; i += 3) { add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]); }
  const box = bounds(mesh);
  const pin = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const y = src[i * 3 + 1];
    if (y <= box.minY + 0.8) pin[i] = 1;
    else if (y < box.minY + 2.4) pin[i] = (box.minY + 2.4 - y) / 1.6;
  }
  let cur = Float32Array.from(src);
  const step = (pos: Float32Array, lambda: number) => {
    const next = new Float32Array(pos.length);
    for (let v = 0; v < count; v += 1) {
      const start = off[v], end = off[v + 1];
      if (start === end) { next[v * 3] = pos[v * 3]; next[v * 3 + 1] = pos[v * 3 + 1]; next[v * 3 + 2] = pos[v * 3 + 2]; continue; }
      let x = 0, y = 0, z = 0;
      for (let k = start; k < end; k += 1) { const u = nbr[k] * 3; x += pos[u]; y += pos[u + 1]; z += pos[u + 2]; }
      const inv = 1 / (end - start), w = pin[v];
      next[v * 3] = (pos[v * 3] + lambda * (x * inv - pos[v * 3])) * (1 - w) + src[v * 3] * w;
      next[v * 3 + 1] = (pos[v * 3 + 1] + lambda * (y * inv - pos[v * 3 + 1])) * (1 - w) + src[v * 3 + 1] * w;
      next[v * 3 + 2] = (pos[v * 3 + 2] + lambda * (z * inv - pos[v * 3 + 2])) * (1 - w) + src[v * 3 + 2] * w;
    }
    return next;
  };
  for (let i = 0; i < iterations; i += 1) { cur = step(cur, LAMBDA); cur = step(cur, MU); }
  return { positions: cur, indices: mesh.indices };
}
function meshArea(mesh: Mesh) {
  const p = mesh.positions, ix = mesh.indices;
  let area = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    area += 0.5 * Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
  }
  return area;
}
function clampTo(mesh: Mesh, pack: ReturnType<typeof triPack>) {
  const p = mesh.positions;
  let max = 0, missed = 0;
  for (let v = 0; v < p.length / 3; v += 1) {
    let hit = nearest(pack, p[v * 3], p[v * 3 + 1], p[v * 3 + 2], 2);
    if (hit.d > 16) hit = nearest(pack, p[v * 3], p[v * 3 + 1], p[v * 3 + 2], 4);
    if (hit.d > 16) { missed += 1; continue; }
    const used = Math.min(hit.d, LIMIT);
    if (used > max) max = used;
    if (hit.d <= LIMIT) continue;
    const s = LIMIT / hit.d;
    p[v * 3] = hit.x + (p[v * 3] - hit.x) * s;
    p[v * 3 + 1] = hit.y + (p[v * 3 + 1] - hit.y) * s;
    p[v * 3 + 2] = hit.z + (p[v * 3 + 2] - hit.z) * s;
  }
  if (missed) console.log(`  clamp missed ${missed} vertices`);
  return max;
}
function fitVolume(mesh: Mesh, source: Mesh, target: number) {
  const pack = triPack(source);
  let max = clampTo(mesh, pack);
  let vol = meshVolume(mesh);
  let gap = Math.abs(vol - target) / Math.max(target, 1);
  console.log(`  clamp max ${max.toFixed(2)} vol ${Math.round(vol)} gap ${gap.toFixed(3)}`);
  if (gap <= 0.03) return max;
  const p0 = mesh.positions;
  const count = p0.length / 3;
  const nx = new Float32Array(count), ny = new Float32Array(count), nz = new Float32Array(count);
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const abx = p0[b * 3] - p0[a * 3], aby = p0[b * 3 + 1] - p0[a * 3 + 1], abz = p0[b * 3 + 2] - p0[a * 3 + 2];
    const acx = p0[c * 3] - p0[a * 3], acy = p0[c * 3 + 1] - p0[a * 3 + 1], acz = p0[c * 3 + 2] - p0[a * 3 + 2];
    const x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    nx[a] += x; ny[a] += y; nz[a] += z; nx[b] += x; ny[b] += y; nz[b] += z; nx[c] += x; ny[c] += y; nz[c] += z;
  }
  const base = Float32Array.from(p0);
  let offset = 0;
  for (let pass = 0; pass < 4; pass += 1) {
    offset = Math.max(-0.45, Math.min(0.45, offset + (target - vol) / Math.max(meshArea(mesh), 1)));
    for (let v = 0; v < count; v += 1) {
      const nl = Math.hypot(nx[v], ny[v], nz[v]) || 1;
      p0[v * 3] = base[v * 3] + (nx[v] / nl) * offset;
      p0[v * 3 + 1] = base[v * 3 + 1] + (ny[v] / nl) * offset;
      p0[v * 3 + 2] = base[v * 3 + 2] + (nz[v] / nl) * offset;
    }
    max = clampTo(mesh, pack);
    vol = meshVolume(mesh);
    gap = Math.abs(vol - target) / Math.max(target, 1);
    console.log(`  fit ${offset.toFixed(3)} max ${max.toFixed(2)} vol ${Math.round(vol)} gap ${gap.toFixed(3)}`);
    if (gap <= 0.03) return max;
  }
  return max;
}
function rippleOf(mesh: Mesh) {
  const p = mesh.positions;
  const count = p.length / 3;
  const ix = mesh.indices;
  const nx = new Float32Array(count), ny = new Float32Array(count), nz = new Float32Array(count);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
    const acx = p[c * 3] - p[a * 3], acy = p[c * 3 + 1] - p[a * 3 + 1], acz = p[c * 3 + 2] - p[a * 3 + 2];
    const x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    nx[a] += x; ny[a] += y; nz[a] += z;
    nx[b] += x; ny[b] += y; nz[b] += z;
    nx[c] += x; ny[c] += y; nz[c] += z;
  }
  const buckets = new Map<string, number[]>();
  const keep = Math.max(1, Math.floor(count / 35000));
  for (let v = 0; v < count; v += keep) {
    const key = `${Math.floor(p[v * 3])},${Math.floor(p[v * 3 + 1])},${Math.floor(p[v * 3 + 2])}`;
    const list = buckets.get(key);
    if (list) list.push(v); else buckets.set(key, [v]);
  }
  const step = Math.max(1, Math.floor(count / 5000));
  const sigma = 2.75, rad = 8, reach = rad;
  const samples: { x: number; y: number; z: number; h: number }[] = [];
  for (let v = 0; v < count; v += step) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const nl = Math.hypot(nx[v], ny[v], nz[v]) || 1;
    let sx = 0, sy = 0, sz = 0, wsum = 0;
    const ix0 = Math.floor(x), iy0 = Math.floor(y), iz0 = Math.floor(z);
    for (let dz = -reach; dz <= reach; dz += 1) for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      const list = buckets.get(`${ix0 + dx},${iy0 + dy},${iz0 + dz}`);
      if (!list) continue;
      for (const u of list) {
        const ddx = p[u * 3] - x, ddy = p[u * 3 + 1] - y, ddz = p[u * 3 + 2] - z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 > rad * rad) continue;
        const w = Math.exp(-0.5 * d2 / (sigma * sigma));
        sx += p[u * 3] * w; sy += p[u * 3 + 1] * w; sz += p[u * 3 + 2] * w; wsum += w;
      }
    }
    if (wsum < 1e-6) continue;
    const h = (x - sx / wsum) * nx[v] / nl + (y - sy / wsum) * ny[v] / nl + (z - sz / wsum) * nz[v] / nl;
    samples.push({ x, y, z, h });
  }
  if (samples.length < 20) return 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const s of samples) {
    if (s.x < minX) minX = s.x; if (s.y < minY) minY = s.y; if (s.z < minZ) minZ = s.z;
    if (s.x > maxX) maxX = s.x; if (s.y > maxY) maxY = s.y; if (s.z > maxZ) maxZ = s.z;
  }
  let tCell = 0.5;
  let tox = 0, toy = 0, toz = 0, tnx = 2, tny = 2, tnz = 2;
  for (;;) {
    tox = minX - tCell; toy = minY - tCell; toz = minZ - tCell;
    tnx = Math.max(2, Math.ceil((maxX - tox + tCell) / tCell));
    tny = Math.max(2, Math.ceil((maxY - toy + tCell) / tCell));
    tnz = Math.max(2, Math.ceil((maxZ - toz + tCell) / tCell));
    if (tnx * tny * tnz <= 8_000_000 || tCell >= 2) break;
    tCell *= 2;
  }
  if (tnx * tny * tnz > 24_000_000) {
    let sum = 0;
    for (const s of samples) sum += s.h * s.h;
    return Math.sqrt(sum / samples.length);
  }
  const tAt = (x: number, y: number, z: number) => x + tnx * (y + tny * z);
  const heightSum = new Float64Array(tnx * tny * tnz);
  const heightW = new Float64Array(tnx * tny * tnz);
  for (const s of samples) {
    const gx = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const gy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const gz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const slot = tAt(gx, gy, gz);
    heightSum[slot] += s.h;
    heightW[slot] += 1;
  }
  const kernel = gaussianKernel(0.75 / tCell);
  const k0 = (kernel.length - 1) >> 1;
  const blur = (src: Float64Array) => {
    const pass = (input: Float64Array, axis: 0 | 1 | 2) => {
      const next = new Float64Array(input.length);
      const n = axis === 0 ? tnx : axis === 1 ? tny : tnz;
      const aN = axis === 0 ? tny : tnx;
      const bN = axis === 2 ? tny : tnz;
      const line = new Float64Array(n);
      for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
        for (let t = 0; t < n; t += 1) {
          const x = axis === 0 ? t : a, y = axis === 1 ? t : axis === 0 ? a : b, z = axis === 2 ? t : b;
          line[t] = input[tAt(x, y, z)];
        }
        for (let t = 0; t < n; t += 1) {
          let acc = 0, w = 0;
          const lo = Math.max(0, t - k0), hi = Math.min(n - 1, t + k0);
          for (let k = lo; k <= hi; k += 1) { const wk = kernel[k - t + k0]; acc += line[k] * wk; w += wk; }
          const x = axis === 0 ? t : a, y = axis === 1 ? t : axis === 0 ? a : b, z = axis === 2 ? t : b;
          next[tAt(x, y, z)] = w > 0 ? acc / w : line[t];
        }
      }
      return next;
    };
    return pass(pass(pass(src, 0), 1), 2);
  };
  const trendSum = blur(heightSum);
  const trendW = blur(heightW);
  let sum = 0;
  for (const s of samples) {
    const gx = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const gy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const gz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const w = trendW[tAt(gx, gy, gz)];
    const residual = s.h - (w > 1e-4 ? trendSum[tAt(gx, gy, gz)] / w : 0);
    sum += residual * residual;
  }
  return Math.sqrt(sum / samples.length);
}
function outward(mesh: Mesh) {
  const box = bounds(mesh);
  const c = center(mesh);
  const p = mesh.positions, ix = mesh.indices;
  const cast = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) => {
    let best = Infinity, dot = 0, hits = 0;
    for (let i = 0; i < ix.length; i += 3) {
      const a = ix[i] * 3, b = ix[i + 1] * 3, c2 = ix[i + 2] * 3;
      const ax = p[a], ay = p[a + 1], az = p[a + 2];
      const e1x = p[b] - ax, e1y = p[b + 1] - ay, e1z = p[b + 2] - az;
      const e2x = p[c2] - ax, e2y = p[c2 + 1] - ay, e2z = p[c2 + 2] - az;
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-8) continue;
      const inv = 1 / det, tx = ox - ax, ty = oy - ay, tz = oz - az;
      const u = (tx * px + ty * py + tz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t <= 1e-4) continue;
      hits += 1;
      if (t < best) {
        best = t;
        const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
        dot = nx * dx + ny * dy + nz * dz;
      }
    }
    if (hits === 0 || hits % 2 === 1) return "miss" as const;
    return dot < 0 ? "out" as const : "in" as const;
  };
  const rays: [number, number, number, number, number, number][] = [
    [box.minX - 8, c.y, c.z, 1, 0, 0],
    [box.maxX + 8, c.y, c.z, -1, 0, 0],
    [c.x, box.minY - 8, c.z, 0, 1, 0],
    [c.x, box.maxY + 8, c.z, 0, -1, 0],
    [c.x, c.y, box.minZ - 8, 0, 0, 1],
    [c.x, c.y, box.maxZ + 8, 0, 0, -1],
  ];
  const count = p.length / 3;
  const fnx = new Float32Array(count), fny = new Float32Array(count), fnz = new Float32Array(count);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c2 = ix[i + 2];
    const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
    const acx = p[c2 * 3] - p[a * 3], acy = p[c2 * 3 + 1] - p[a * 3 + 1], acz = p[c2 * 3 + 2] - p[a * 3 + 2];
    const x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    fnx[a] += x; fny[a] += y; fnz[a] += z; fnx[b] += x; fny[b] += y; fnz[b] += z; fnx[c2] += x; fny[c2] += y; fnz[c2] += z;
  }
  let tip = 0, tipL = 0;
  for (let v = 0; v < count; v += 1) {
    const l = Math.hypot(fnx[v], fny[v], fnz[v]);
    if (l > tipL) { tipL = l; tip = v; }
  }
  const inv = 1 / (tipL || 1);
  const nxx = fnx[tip] * inv, nyy = fny[tip] * inv, nzz = fnz[tip] * inv;
  rays.push([p[tip * 3] + nxx * 4, p[tip * 3 + 1] + nyy * 4, p[tip * 3 + 2] + nzz * 4, -nxx, -nyy, -nzz]);
  let outN = 0, inN = 0;
  for (const ray of rays) {
    const hit = cast(ray[0], ray[1], ray[2], ray[3], ray[4], ray[5]);
    if (hit === "out") outN += 1;
    if (hit === "in") inN += 1;
  }
  return inN === 0 && outN > 0;
}

function fuseGroup(members: string[], byId: Map<string, Mesh>, pairPts: Map<string, Pt[]>) {
  const box = members.reduce((acc, id) => {
    const b = bounds(byId.get(id)!);
    return {
      minX: Math.min(acc.minX, b.minX), minY: Math.min(acc.minY, b.minY), minZ: Math.min(acc.minZ, b.minZ),
      maxX: Math.max(acc.maxX, b.maxX), maxY: Math.max(acc.maxY, b.maxY), maxZ: Math.max(acc.maxZ, b.maxZ),
    };
  }, { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity });
  const field = gridFor(box, FILLET + 1);
  console.log(`  union grid ${field.nx}x${field.ny}x${field.nz} ${(field.nx * field.ny * field.nz / 1e6).toFixed(2)}M`);
  const order = [members[0]];
  const seen = new Set(order);
  while (order.length < members.length) {
    let added = false;
    for (const id of members) {
      if (seen.has(id)) continue;
      const touches = order.some((have) => pairPts.has([have, id].sort().join("|")));
      if (!touches) continue;
      seen.add(id); order.push(id); added = true;
    }
    if (!added) throw new Error(`group is not connected: ${members.join(" ")}`);
  }
  let acc = fieldSdf(byId.get(order[0])!, field);
  for (let n = 1; n < order.length; n += 1) {
    const id = order[n];
    const add = fieldSdf(byId.get(id)!, field);
    const pts: Pt[] = [];
    for (const have of order.slice(0, n)) {
      const extra = pairPts.get([have, id].sort().join("|"));
      if (extra) pts.push(...extra);
    }
    const dist = pts.length ? pointDistance(field, pts) : null;
    for (let i = 0; i < acc.length; i += 1) {
      const hard = Math.min(acc[i], add[i]);
      const w = dist ? falloff(dist[i], FILLET + 0.75) : 0;
      acc[i] = w > 0 ? hard * (1 - w) + smoothMin(acc[i], add[i], FILLET) * w : hard;
    }
    console.log(`  fused ${id.split("--")[1]} contacts ${pts.length}`);
  }
  const target = members.reduce((sum, id) => sum + meshVolume(byId.get(id)!), 0);
  let best: Mesh | null = null;
  let bestGap = Infinity;
  let low = -1.6;
  let high = 0.8;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const iso = (low + high) / 2;
    let trial = surfaceNets(field, acc, iso);
    if (!trial.indices.length) { low = iso; continue; }
    if (signedVolume(trial) < 0) trial = flip(trial);
    const parts = componentsOf(trial).sort((a, b) => meshVolume(b) - meshVolume(a));
    const split = parts.length > 1 && meshVolume(parts[1]) > meshVolume(parts[0]) * 0.01;
    trial = parts[0];
    const volume = meshVolume(trial);
    const gap = Math.abs(volume - target) / Math.max(target, 1);
    console.log(`  union iso ${iso.toFixed(3)} vol ${Math.round(volume)} gap ${gap.toFixed(3)} parts ${parts.length}`);
    if (!split && gap < bestGap) { best = trial; bestGap = gap; }
    if (split || volume < target) low = iso; else high = iso;
    if (!split && gap <= 0.02) { best = trial; break; }
  }
  if (!best) throw new Error("union did not close");
  return best;
}

function polish(mesh: Mesh, arms: Map<number, number>) {
  const box = bounds(mesh);
  const target = meshVolume(mesh);
  const field = gridFor(box, SIGMA * 3 + CELL * 2);
  console.log(`  polish grid ${field.nx}x${field.ny}x${field.nz}`);
  const sharp = fieldSdf(mesh, field);
  let sdf = blurGaussian(sharp, field, SIGMA);
  if (arms.size) {
    const mild = blurGaussian(sharp, field, ARM_SIGMA);
    const blend = Math.max(1, Math.round(2 / CELL));
    for (let i = 0; i < sdf.length; i += 1) {
      const x = i % field.nx, z = Math.floor(i / (field.nx * field.ny));
      const key = (Math.round((field.ox + x * CELL) / CELL) + 20000) * 100000 + (Math.round((field.oz + z * CELL) / CELL) + 20000);
      const d = arms.get(key);
      if (d === undefined) continue;
      sdf[i] = d <= 0 ? mild[i] : mild[i] * (1 - d / blend) + sdf[i] * (d / blend);
    }
  }
  const range = cornerRange(sdf, field);
  let best: Mesh | null = null;
  let bestGap = Infinity;
  let low = -1.2, high = 2.2;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const iso = (low + high) / 2;
    const cells: number[] = [];
    for (let i = 0; i < range.lo.length; i += 1) if (range.lo[i] < iso && range.hi[i] >= iso) cells.push(i);
    let trial = surfaceNets(field, sdf, iso);
    if (!trial.indices.length) { low = iso; continue; }
    if (signedVolume(trial) < 0) trial = flip(trial);
    const parts = componentsOf(trial).sort((a, b) => meshVolume(b) - meshVolume(a));
    const split = parts.length > 1 && meshVolume(parts[1]) > meshVolume(parts[0]) * 0.01;
    trial = parts[0];
    const volume = meshVolume(trial);
    const gap = Math.abs(volume - target) / target;
    const yOk = Math.abs(bounds(trial).minY - box.minY) <= 0.55;
    console.log(`  iso ${iso.toFixed(3)} vol ${Math.round(volume)} gap ${gap.toFixed(3)} parts ${parts.length} cells ${cells.length}`);
    if (!split && yOk && gap < bestGap) { best = trial; bestGap = gap; }
    if (split || volume < target) low = iso; else high = iso;
    if (!split && yOk && gap <= 0.03) { best = trial; break; }
  }
  if (!best) throw new Error("no union surface");
  let out = taubin(best, 12);
  if (signedVolume(out) < 0) out = flip(out);
  return { mesh: out, target };
}

function pointChunks() {
  const chunksPath = join(process.cwd(), "data", "interpretation", "lab", "chunks.json");
  const fresh = readFileSync(chunksPath, "utf8");
  const start = fresh.indexOf('"id": "chunk-1"');
  const end = fresh.indexOf('"id": "chunk-2"');
  if (start < 0 || end < start) throw new Error("chunk bounds missing");
  const region = fresh.slice(start, end);
  const connectAt = region.indexOf('"id": "connect"');
  const after = region.indexOf('"id": "', connectAt + 12);
  const block = region.slice(connectAt, after > 0 ? after : region.length);
  if (!/"mesh": "data\/interpretation\/lab\/chunk-1-v4\/[^"]+"/.test(block)) throw new Error("chunk 1 Connect mesh missing");
  const nextBlock = block
    .replace(/"mesh": "data\/interpretation\/lab\/chunk-1-v4\/[^"]+"/, '"mesh": "data/interpretation/lab/chunk-1-v4/stage-3b-connect-v3.obj"')
    .replace(/"caption": "[^"]+"/, '"caption": "Touching clusters fused directly. No bridges. Passages are not cut yet."');
  const nextRegion = region.slice(0, connectAt) + nextBlock + region.slice(connectAt + block.length);
  writeFileSync(chunksPath, fresh.slice(0, start) + nextRegion + fresh.slice(end));
}

async function main() {
  const started = Date.now();
  const root = join(process.cwd(), "data", "interpretation", "lab");
  const dir = join(root, "chunk-1-v4");
  const chunksBackup = join(root, "chunks.backup-before-connect-v3.json");
  if (!existsSync(chunksBackup)) copyFileSync(join(root, "chunks.json"), chunksBackup);
  const { loadPosedCluster } = await import("../lib/interpretation/lab/walls-test-2/load-clusters");
  const posed = IDS.map((id) => center(loadPosedCluster(id)));
  console.log("reading C5");
  const c5 = readObj(join(dir, "stage-3-smooth-c5.obj"));
  const byId = new Map<string, Mesh>();
  for (const part of componentsOf(c5)) {
    const c = center(part);
    let best = 0, dist = Infinity;
    posed.forEach((point, index) => {
      const d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z);
      if (d < dist) { dist = d; best = index; }
    });
    byId.set(IDS[best], part);
  }
  if (byId.size !== IDS.length) throw new Error(`labeled ${byId.size} clusters`);
  const lines = readFileSync(join(root, "connect-sheet", "pairs.csv"), "utf8").trim().split(/\r?\n/).slice(1);
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const p = parent.get(id) ?? id;
    if (p === id) return id;
    const rootId = find(p);
    parent.set(id, rootId);
    return rootId;
  };
  const touches: { pair: string; a: string; b: string; gap: number; x: number; y: number; z: number; widthFt: number; heightFt: number }[] = [];
  const pairPts = new Map<string, Pt[]>();
  const skipped: { pair: string; a: string; b: string; gap: number }[] = [];
  for (const line of lines) {
    const cell = line.split(",");
    const pair = cell[0], a = cell[1], b = cell[2];
    const n = Number(pair.slice(1));
    if (n > 16 && Number(cell[3]) > 1) continue;
    const A = byId.get(a)!, B = byId.get(b)!;
    const forward = surfaceGap(A, B);
    const back = surfaceGap(B, A);
    const hit = forward.gap <= back.gap ? forward : back;
    const gap = Math.min(forward.gap, back.gap);
    const touch = gap <= TOUCH && !DENY.has(pair);
    console.log(`${pair} ${a.split("--")[1]}-${b.split("--")[1]} gap ${gap.toFixed(2)} ${touch ? "FUSE" : "apart"}`);
    if (!touch) { skipped.push({ pair, a, b, gap: Math.round(gap * 100) / 100 }); continue; }
    const ca = center(A), cb = center(B);
    let dx = cb.x - ca.x, dy = cb.y - ca.y, dz = cb.z - ca.z;
    const span = Math.hypot(dx, dy, dz) || 1;
    dx /= span; dy /= span; dz /= span;
    const pts = [...contactPoints(A, B, Math.max(0.55, gap + 0.35)), ...contactPoints(B, A, Math.max(0.55, gap + 0.35))];
    if (!pts.length) pts.push({ x: (hit.ax + hit.bx) / 2, y: (hit.ay + hit.by) / 2, z: (hit.az + hit.bz) / 2 });
    let sx = 0, sy = 0, sz = 0;
    for (const p of pts) { sx += p.x; sy += p.y; sz += p.z; }
    const size = sectionSize(pts, dx, dy, dz);
    touches.push({
      pair, a, b, gap: Math.round(gap * 100) / 100,
      x: Math.round(sx / pts.length * 100) / 100,
      y: Math.round(sy / pts.length * 100) / 100,
      z: Math.round(sz / pts.length * 100) / 100,
      widthFt: Math.round(size.width * 10) / 10,
      heightFt: Math.round(size.height * 10) / 10,
    });
    pairPts.set([a, b].sort().join("|"), pts);
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  }
  const groups = new Map<string, string[]>();
  for (const id of IDS) {
    const rootId = find(id);
    const list = groups.get(rootId) ?? [];
    list.push(id);
    groups.set(rootId, list);
  }
  if (process.env.JOINTS_ONLY === "1") {
    writeFileSync(join(dir, "connect-joints.json"), JSON.stringify({
      gapFt: TOUCH,
      filletFt: FILLET,
      pairs: touches.map((item) => ({
        pair: item.pair, clusterA: item.a, clusterB: item.b,
        x: item.x, y: item.y, z: item.z, widthFt: item.widthFt, heightFt: item.heightFt,
      })),
    }, null, 2));
    for (const item of touches) console.log(`${item.pair} ${item.widthFt} x ${item.heightFt}`);
    return;
  }
  const fused = [...groups.values()].filter((ids) => ids.length > 1).sort((a, b) => a.length - b.length);
  const alone = [...groups.values()].filter((ids) => ids.length === 1).map((ids) => ids[0]);
  for (const ids of fused) console.log(`GROUP ${ids.map((id) => id.split("--")[1]).join(" ")}`);
  console.log(`unchanged ${alone.map((id) => id.split("--")[1]).join(" ")}`);
  const out = new Map<string, Mesh>();
  const rows = [];
  for (const members of fused) {
    const t0 = Date.now();
    console.log(`FUSE ${members.map((id) => id.split("--")[1]).join(" ")}`);
    const union = fuseGroup(members, byId, pairPts);
    const unionVol = meshVolume(union);
    const arms = new Map<number, number>();
    for (const id of members) if (ARMS.has(id)) {
      const reach = armReach(byId.get(id)!);
      for (const [key, value] of reach) {
        const prev = arms.get(key);
        if (prev === undefined || value < prev) arms.set(key, value);
      }
    }
    const done = polish(union, arms);
    let mesh = done.mesh;
    const maxFt = fitVolume(mesh, union, unionVol);
    let ripple = rippleOf(mesh);
    if (ripple > 0.05) {
      mesh = taubin(mesh, 8);
      if (signedVolume(mesh) < 0) mesh = flip(mesh);
      fitVolume(mesh, union, unionVol);
      ripple = rippleOf(mesh);
    }
    if (signedVolume(mesh) < 0) mesh = flip(mesh);
    const parts = componentsOf(weld(mesh, 1e-4)).sort((a, b) => meshVolume(b) - meshVolume(a));
    mesh = parts[0];
    if (signedVolume(mesh) < 0) mesh = flip(mesh);
    const before = members.reduce((sum, id) => sum + meshVolume(byId.get(id)!), 0);
    const after = meshVolume(mesh);
    const row = {
      clusters: members.map((id) => id.split("--")[1]),
      components: parts.length > 1 && meshVolume(parts[1]) > meshVolume(parts[0]) * 0.01 ? parts.length : 1,
      closed: boundaryCount(mesh) === 0,
      ripple: Math.round(ripple * 1000) / 1000,
      volumeBefore: Math.round(before),
      volumeUnion: Math.round(unionVol),
      volumeAfter: Math.round(after),
      volumeGap: Math.round(Math.abs(after - unionVol) / unionVol * 1000) / 1000,
      maxFt: Math.round(maxFt * 100) / 100,
      windingOk: signedVolume(mesh) > 0 && outward(mesh),
      seconds: Math.round((Date.now() - t0) / 100) / 10,
    };
    console.log(`DONE ${JSON.stringify(row)}`);
    rows.push(row);
    for (const id of members) out.set(id, mesh);
    if (row.components !== 1 || !row.closed || !row.windingOk || row.volumeGap > 0.03 || row.ripple > 0.05) {
      console.log("STOP group missed a gate");
      writeFileSync(join(dir, "connect-v3-report.json"), JSON.stringify({ touches, skipped, rows }, null, 2));
      process.exitCode = 1;
      return;
    }
  }
  for (const id of alone) out.set(id, byId.get(id)!);
  const pieces: Mesh[] = [];
  for (const id of IDS) {
    const mesh = out.get(id);
    if (!mesh || pieces.includes(mesh)) continue;
    pieces.push(mesh);
  }
  const merged = mergeMeshes(pieces);
  await writeObj(join(dir, "stage-3b-connect-v3.obj"), merged);
  const jointsBackup = join(dir, "connect-joints.backup-before-v3.json");
  if (!existsSync(jointsBackup)) copyFileSync(join(dir, "connect-joints.json"), jointsBackup);
  writeFileSync(join(dir, "connect-joints.json"), JSON.stringify({
    gapFt: TOUCH,
    filletFt: FILLET,
    pairs: touches.map((item) => ({
      pair: item.pair,
      clusterA: item.a,
      clusterB: item.b,
      x: item.x,
      y: item.y,
      z: item.z,
      widthFt: item.widthFt,
      heightFt: item.heightFt,
    })),
  }, null, 2));
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  writeFileSync(join(dir, "connect-v3-report.json"), JSON.stringify({
    touches, skipped, rows, unchanged: alone.map((id) => id.split("--")[1]), seconds,
  }, null, 2));
  pointChunks();
  console.log(`wrote stage-3b-connect-v3.obj in ${seconds}s`);
}

void main();
