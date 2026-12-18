/**
 * Polish the three fused Connect groups of chunk 1.
 * Reads stage-3b-connect.obj and stage-3-smooth-c5.obj.
 * Writes stage-3b-connect-v2.obj, connect-v2-report.json, and connect-plan-check.png.
 * Reuses the C5 field: 0.5 ft cells, Gaussian 2.75 ft (0.9 ft on the long arms),
 * 0.8 ft drift limit, surface nets, Taubin.
 * DRY=1 stops after the weld diagnosis and connector sections.
 */
import { crc32, deflateSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const CELL = 0.5;
const SIGMA_FT = 2.75;
const ARM_SIGMA_FT = 0.9;
const LIMIT = 0.8;
const LAMBDA = 0.5;
const MU = -0.53;
const ARM_IDS = ["occ-z15--1", "occ-z16--1u"];
const IDS = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];
const BRIDGES = [
  { name: "3-1u", a: "occ-z15--3", b: "occ-z16--1u" },
  { name: "3-21", a: "occ-z15--3", b: "occ-z16--21" },
  { name: "1h-1u", a: "occ-z15--1h", b: "occ-z16--1u" },
  { name: "1h-21", a: "occ-z15--1h", b: "occ-z16--21" },
  { name: "2b-26", a: "occ-z17--2b", b: "occ-z17--26" },
  { name: "1q-2g", a: "occ-z16--1q", b: "occ-z17--2g" },
];

type Field = { ox: number; oy: number; oz: number; nx: number; ny: number; nz: number; cell: number };
type Box = { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };

function idOf(nx: number, ny: number, x: number, y: number, z: number) {
  return x + nx * (y + ny * z);
}

function bounds(mesh: Mesh): Box {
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

function weld(mesh: Mesh, tol = 1e-4): Mesh {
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

function largestMesh(mesh: Mesh) {
  const parts = componentsOf(mesh);
  if (parts.length <= 1) return { mesh, parts: parts.length, second: 0 };
  parts.sort((a, b) => meshVolume(b) - meshVolume(a));
  const main = meshVolume(parts[0]);
  const second = parts.length > 1 ? meshVolume(parts[1]) : 0;
  if (second > main * 0.01) return { mesh, parts: parts.length, second };
  return { mesh: parts[0], parts: 1, second };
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
  let boundary = 0, nonManifold = 0;
  const links = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    const list = links.get(a);
    if (list) list.push(b); else links.set(a, [b]);
  };
  for (const [key, count] of map) {
    if (count === 2) continue;
    if (count === 1) {
      boundary += 1;
      const [a, b] = key.split(",").map(Number);
      link(a, b); link(b, a);
    } else nonManifold += 1;
  }
  return { boundary, nonManifold, open: boundary + nonManifold, links };
}

function fillSmallLoops(mesh: Mesh) {
  const census = edgeCensus(mesh);
  if (!census.boundary) return { mesh, filled: 0, skipped: 0, boundary: 0, nonManifold: census.nonManifold };
  const seen = new Set<string>();
  const loops: number[][] = [];
  for (const [start, nbs] of census.links) {
    for (const nxt of nbs) {
      const key = start < nxt ? `${start},${nxt}` : `${nxt},${start}`;
      if (seen.has(key)) continue;
      const loop = [start];
      let prev = start, cur = nxt;
      seen.add(key);
      let guard = 0;
      while (cur !== start && guard++ < 20000) {
        loop.push(cur);
        const opts = census.links.get(cur) ?? [];
        let pick = opts[0];
        for (const candidate of opts) if (candidate !== prev) { pick = candidate; break; }
        const edge = cur < pick ? `${cur},${pick}` : `${pick},${cur}`;
        if (seen.has(edge) && pick !== start) break;
        seen.add(edge);
        prev = cur;
        cur = pick;
      }
      if (cur === start && loop.length >= 3) loops.push(loop);
    }
  }
  const p = mesh.positions;
  const extraI: number[] = [];
  const extraP: number[] = [];
  let filled = 0, skipped = 0;
  for (const loop of loops) {
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const v of loop) {
      const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
      if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    }
    const span = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
    if (loop.length > 16 || span > 3) { skipped += 1; continue; }
    let cx = 0, cy = 0, cz = 0;
    for (const v of loop) { cx += p[v * 3]; cy += p[v * 3 + 1]; cz += p[v * 3 + 2]; }
    const n = loop.length;
    const id = p.length / 3 + extraP.length / 3;
    extraP.push(cx / n, cy / n, cz / n);
    for (let i = 0; i < n; i += 1) extraI.push(id, loop[i], loop[(i + 1) % n]);
    filled += 1;
  }
  if (!extraP.length) return { mesh, filled, skipped, boundary: census.boundary, nonManifold: census.nonManifold };
  const positions = new Float32Array(p.length + extraP.length);
  positions.set(p, 0);
  positions.set(extraP, p.length);
  const indices = new Uint32Array(mesh.indices.length + extraI.length);
  indices.set(mesh.indices, 0);
  indices.set(extraI, mesh.indices.length);
  return { mesh: { positions, indices }, filled, skipped, boundary: census.boundary, nonManifold: census.nonManifold };
}

function frameOf(dx: number, dy: number, dz: number) {
  let ux = -dx * dy, uy = 1 - dy * dy, uz = -dz * dy;
  if (Math.hypot(ux, uy, uz) < 0.25) { ux = 1 - dx * dx; uy = -dy * dx; uz = -dz * dx; }
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const sx = dy * uz - dz * uy, sy = dz * ux - dx * uz, sz = dx * uy - dy * ux;
  return { ux, uy, uz, sx, sy, sz };
}

function localSection(mesh: Mesh, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, halfLen: number, maxR: number) {
  const p = mesh.positions;
  const { ux, uy, uz, sx, sy, sz } = frameOf(dx, dy, dz);
  const radii: number[] = [];
  const angs: number[] = [];
  for (let i = 0; i < p.length; i += 3) {
    const vx = p[i] - ox, vy = p[i + 1] - oy, vz = p[i + 2] - oz;
    const along = vx * dx + vy * dy + vz * dz;
    if (Math.abs(along) > halfLen) continue;
    const w = vx * sx + vy * sy + vz * sz;
    const h = vx * ux + vy * uy + vz * uz;
    const r = Math.hypot(w, h);
    if (r < 0.15 || r > maxR) continue;
    radii.push(r);
    angs.push(Math.atan2(h, w));
  }
  if (radii.length < 12) return { n: radii.length, mean: 0, min: 0, max: 0, cv: 1, ellipse: false };
  const mean = radii.reduce((s, r) => s + r, 0) / radii.length;
  let variance = 0;
  for (const r of radii) variance += (r - mean) ** 2;
  const bins = 12;
  const sum = new Array(bins).fill(0);
  const cnt = new Array(bins).fill(0);
  for (let i = 0; i < radii.length; i += 1) {
    const bin = Math.min(bins - 1, Math.floor(((angs[i] + Math.PI) / (Math.PI * 2)) * bins));
    sum[bin] += radii[i];
    cnt[bin] += 1;
  }
  const ring = sum.map((value, i) => cnt[i] ? value / cnt[i] : 0).filter((r) => r > 0);
  const ringMean = ring.reduce((s, r) => s + r, 0) / Math.max(1, ring.length);
  let ringVar = 0;
  for (const r of ring) ringVar += (r - ringMean) ** 2;
  const cv = Math.sqrt(ringVar / Math.max(1, ring.length)) / ringMean;
  const min = Math.min(...ring);
  const max = Math.max(...ring);
  return {
    n: radii.length,
    mean: Math.round(mean * 100) / 100,
    min: Math.round(min * 100) / 100,
    max: Math.round(max * 100) / 100,
    cv: Math.round(cv * 1000) / 1000,
    ellipse: ring.length >= 8 && cv < 0.115 && max / min < 1.35 && mean > 1.2 && mean < 7,
  };
}

function varyConnectors(mesh: Mesh, centers: Map<string, { x: number; y: number; z: number }>, joints: { clusterA: string; clusterB: string; x: number; y: number; z: number; gapFt: number; bridge: boolean }[]) {
  const notes = [];
  const p = mesh.positions;
  for (const bridge of BRIDGES) {
    const meta = joints.find((pair) => pair.clusterA === bridge.a && pair.clusterB === bridge.b && pair.bridge);
    const A = centers.get(bridge.a), B = centers.get(bridge.b);
    if (!meta || !A || !B) { notes.push({ name: bridge.name, skipped: "missing" }); continue; }
    let dx = B.x - A.x, dy = B.y - A.y, dz = B.z - A.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    const half = Math.max(1.2, meta.gapFt * 0.22);
    const section = localSection(mesh, meta.x, meta.y, meta.z, dx, dy, dz, half, 8);
    const thin = section.n >= 12 && (section.min < 1.7 || section.mean < 2.15);
    const vary = section.ellipse || thin;
    notes.push({ name: bridge.name, gap: meta.gapFt, ...section, thin, varied: vary });
    if (!vary) continue;
    const { ux, uy, uz, sx, sy, sz } = frameOf(dx, dy, dz);
    const reach = Math.max(2.4, meta.gapFt * 0.46);
    let hash = 0;
    for (const ch of bridge.name) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0;
    const phase = (hash % 628) / 100;
    let moved = 0;
    for (let i = 0; i < p.length; i += 3) {
      const vx = p[i] - meta.x, vy = p[i + 1] - meta.y, vz = p[i + 2] - meta.z;
      const along = vx * dx + vy * dy + vz * dz;
      if (Math.abs(along) > reach) continue;
      const w = vx * sx + vy * sy + vz * sz;
      const h = vx * ux + vy * uy + vz * uz;
      const r = Math.hypot(w, h);
      if (r < 0.2 || r > 8) continue;
      const ang = Math.atan2(h, w);
      const t = along / reach;
      const organic = 1 + 0.11 * Math.sin(2 * ang + phase) + 0.07 * Math.sin(3 * ang - phase * 1.3 + t * 2.2);
      const add = section.ellipse ? 0.55 : 0.35;
      const target = Math.min(r + 0.7, Math.max(r, (section.mean || r) * 0.15 + r * organic + add * (thin ? 1.15 : 1)));
      const push = Math.max(0, Math.min(0.7, target - r)) * (1 - Math.abs(along) / reach);
      if (push < 0.02) continue;
      const scale = (r + push) / r;
      p[i] = meta.x + dx * along + (w * scale) * sx + (h * scale) * ux;
      p[i + 1] = meta.y + dy * along + (w * scale) * sy + (h * scale) * uy;
      p[i + 2] = meta.z + dz * along + (w * scale) * sz + (h * scale) * uz;
      moved += 1;
    }
    notes[notes.length - 1] = { ...notes[notes.length - 1], moved };
  }
  return notes;
}

function occupy(mesh: Mesh, dilateSteps = 1): Field & { solid: Uint8Array; interior: number } {
  const box = bounds(mesh);
  const pad = SIGMA_FT * 3 + CELL * 2;
  const ox = Math.floor((box.minX - pad) / CELL) * CELL;
  const oy = Math.floor((box.minY - pad) / CELL) * CELL;
  const oz = Math.floor((box.minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / CELL) + 1;
  if (nx * ny * nz > 40_000_000) throw new Error(`Grid ${nx}x${ny}x${nz} is too large`);
  console.log(`  grid ${nx}x${ny}x${nz} ${(nx * ny * nz / 1e6).toFixed(2)}M`);
  const shell = new Uint8Array(nx * ny * nz);
  const at = (x: number, y: number, z: number) => idOf(nx, ny, x, y, z);
  const p = mesh.positions, ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / CELL);
    const j = Math.round((y - oy) / CELL);
    const k = Math.round((z - oz) / CELL);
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
  for (let step = 0; step < dilateSteps; step += 1) {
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
    outside[i] = 1;
    queue[qt] = i;
    qt += 1;
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) push(x, y, z);
  }
  for (let q = 0; q < qt; q += 1) {
    const i = queue[q];
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  let interior = 0;
  for (let i = 0; i < solid.length; i += 1) {
    solid[i] = outside[i] ? 0 : 1;
    if (solid[i] && !barrier[i]) interior += 1;
  }
  if (interior < 20) { solid.set(barrier); interior = 0; }
  return { ox, oy, oz, nx, ny, nz, cell: CELL, solid, interior };
}

function edt(seedZero: Uint8Array, nx: number, ny: number, nz: number) {
  const vol = nx * ny * nz;
  const dist = new Float32Array(vol);
  for (let i = 0; i < vol; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const maxN = Math.max(nx, ny, nz);
  const f = new Float64Array(maxN);
  const out = new Float64Array(maxN);
  const v = new Int32Array(maxN);
  const zpar = new Float64Array(maxN + 1);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0;
    v[0] = 0;
    zpar[0] = -Infinity;
    zpar[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) {
        k -= 1;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k += 1;
      v[k] = q;
      zpar[k] = s;
      zpar[k + 1] = Infinity;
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

function edtPlan(seedZero: Uint8Array, nx: number, nz: number) {
  const dist = new Float32Array(nx * nz);
  for (let i = 0; i < dist.length; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const nMax = Math.max(nx, nz);
  const f = new Float64Array(nMax);
  const out = new Float64Array(nMax);
  const v = new Int32Array(nMax);
  const zpar = new Float64Array(nMax + 1);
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
  for (let z = 0; z < nz; z += 1) pass(nx, (t, into) => { into[t] = dist[t + nx * z]; }, (t, from) => { dist[t + nx * z] = from[t]; });
  for (let x = 0; x < nx; x += 1) pass(nz, (t, into) => { into[t] = dist[x + nx * t]; }, (t, from) => { dist[x + nx * t] = from[t]; });
  return dist;
}

function gaussianKernel(sigmaCells: number) {
  const radius = Math.max(1, Math.ceil(sigmaCells * 3));
  const kernel = new Float64Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const weight = Math.exp(-0.5 * (i / sigmaCells) ** 2);
    kernel[i + radius] = weight;
    sum += weight;
  }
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
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        line[t] = input[idOf(nx, ny, x, y, z)];
      }
      for (let t = 0; t < n; t += 1) {
        let acc = 0, w = 0;
        const lo = Math.max(0, t - radius);
        const hi = Math.min(n - 1, t + radius);
        for (let k = lo; k <= hi; k += 1) {
          const weight = kernel[k - t + radius];
          acc += line[k] * weight;
          w += weight;
        }
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        next[idOf(nx, ny, x, y, z)] = w > 0 ? acc / w : line[t];
      }
    }
    return next;
  };
  console.log(`  blur sigma ${sigmaFt}`);
  return blurAxis(blurAxis(blurAxis(src, 0), 1), 2);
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

function armReach(mesh: Mesh) {
  const box = bounds(mesh);
  const pad = CELL * 2;
  const ox = Math.floor((box.minX - pad) / CELL) * CELL;
  const oz = Math.floor((box.minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY - box.minY + pad * 2) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / CELL) + 1;
  const columns = new Uint8Array(nx * nz);
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    const x = Math.round((p[i] - ox) / CELL);
    const z = Math.round((p[i + 2] - oz) / CELL);
    if (x >= 0 && z >= 0 && x < nx && z < nz) columns[x + nx * z] = 1;
  }
  const outside = new Uint8Array(columns.length);
  for (let i = 0; i < columns.length; i += 1) outside[i] = columns[i] ? 0 : 1;
  const dist = edtPlan(outside, nx, nz);
  const radius = Math.round(5 / CELL);
  const core = new Uint8Array(columns.length);
  for (let i = 0; i < columns.length; i += 1) if (columns[i] && dist[i] >= radius * radius) core[i] = 1;
  const seen = new Int32Array(columns.length);
  const arm = new Uint8Array(columns.length);
  const stamp = (x: number, z: number, bag: number[]) => {
    if (x < 0 || z < 0 || x >= nx || z >= nz) return;
    const i = x + nx * z;
    if (seen[i] || !columns[i] || core[i]) return;
    seen[i] = 1;
    bag.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!columns[x + nx * z] || core[x + nx * z] || seen[x + nx * z]) continue;
    const bag: number[] = [];
    stamp(x, z, bag);
    let minX = x, maxX = x, minZ = z, maxZ = z;
    for (let q = 0; q < bag.length; q += 1) {
      const i = bag[q], xx = i % nx, zz = Math.floor(i / nx);
      if (xx < minX) minX = xx; if (xx > maxX) maxX = xx;
      if (zz < minZ) minZ = zz; if (zz > maxZ) maxZ = zz;
      stamp(xx + 1, zz, bag); stamp(xx - 1, zz, bag); stamp(xx, zz + 1, bag); stamp(xx, zz - 1, bag);
    }
    const span = Math.max(maxX - minX, maxZ - minZ) * CELL;
    if (span < 8) continue;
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
      reach[j] = reach[i] + 1;
      seeds.push(j);
    }
  }
  const map = new Map<number, number>();
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    const d = reach[x + nx * z];
    if (d > blend) continue;
    const wx = Math.round((ox + x * CELL) / CELL);
    const wz = Math.round((oz + z * CELL) / CELL);
    map.set((wx + 20000) * 100000 + (wz + 20000), d);
  }
  void ny;
  return map;
}

function cornerRange(sdf: Float32Array, field: Field) {
  const { nx, ny, nz } = field;
  const lo = new Float32Array(sdf.length);
  const hi = new Float32Array(sdf.length);
  lo.fill(Infinity);
  hi.fill(-Infinity);
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    let min = Infinity, max = -Infinity;
    for (let dz = 0; dz < 2; dz += 1) for (let dy = 0; dy < 2; dy += 1) for (let dx = 0; dx < 2; dx += 1) {
      const value = sdf[idOf(nx, ny, x + dx, y + dy, z + dz)];
      if (value < min) min = value;
      if (value > max) max = value;
    }
    const i = idOf(nx, ny, x, y, z);
    lo[i] = min;
    hi[i] = max;
  }
  return { lo, hi };
}

function mixedCells(lo: Float32Array, hi: Float32Array, iso: number) {
  const list: number[] = [];
  for (let i = 0; i < lo.length; i += 1) if (lo[i] < iso && hi[i] >= iso) list.push(i);
  return list;
}

function surfaceNets(field: Field, sdf: Float32Array, iso: number, cells: number[]): Mesh {
  const { nx, ny, nz, ox, oy, oz, cell } = field;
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
    if (x < nx - 1 && (corner(x, y, z) < 0) !== (corner(x + 1, y, z) < 0)) {
      quad(at(x, y - 1, z - 1), at(x, y, z - 1), at(x, y, z), at(x, y - 1, z), x, y, z);
    }
    if (y < ny - 1 && (corner(x, y, z) < 0) !== (corner(x, y + 1, z) < 0)) {
      quad(at(x - 1, y, z - 1), at(x, y, z - 1), at(x, y, z), at(x - 1, y, z), x, y, z);
    }
    if (z < nz - 1 && (corner(x, y, z) < 0) !== (corner(x, y, z + 1) < 0)) {
      quad(at(x - 1, y - 1, z), at(x, y - 1, z), at(x, y, z), at(x - 1, y, z), x, y, z);
    }
  }
  const kept: number[] = [];
  const remap = new Int32Array(Math.max(1, positions.length / 3)).fill(-1);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
    if (Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) < 1e-8) continue;
    kept.push(indices[i], indices[i + 1], indices[i + 2]);
  }
  const outP: number[] = [];
  const outI: number[] = [];
  for (const vertex of kept) {
    let next = remap[vertex];
    if (next < 0) {
      next = outP.length / 3;
      remap[vertex] = next;
      outP.push(positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
    }
    outI.push(next);
  }
  return { positions: Float32Array.from(outP), indices: Uint32Array.from(outI) };
}

function adjacency(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const ix = mesh.indices;
  const degree = new Int32Array(count);
  const touch = (a: number, b: number) => { if (a !== b) { degree[a] += 1; degree[b] += 1; } };
  for (let i = 0; i < ix.length; i += 3) {
    touch(ix[i], ix[i + 1]); touch(ix[i + 1], ix[i + 2]); touch(ix[i + 2], ix[i]);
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

function taubinPasses(mesh: Mesh, iterations: number) {
  const src = mesh.positions;
  const count = src.length / 3;
  const { off, nbr } = adjacency(mesh);
  const pin = new Float32Array(count);
  const box = bounds(mesh);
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
      if (start === end) {
        next[v * 3] = pos[v * 3]; next[v * 3 + 1] = pos[v * 3 + 1]; next[v * 3 + 2] = pos[v * 3 + 2];
        continue;
      }
      let x = 0, y = 0, z = 0;
      for (let k = start; k < end; k += 1) {
        const u = nbr[k] * 3;
        x += pos[u]; y += pos[u + 1]; z += pos[u + 2];
      }
      const inv = 1 / (end - start);
      const w = pin[v];
      const sx = pos[v * 3] + lambda * (x * inv - pos[v * 3]);
      const sy = pos[v * 3 + 1] + lambda * (y * inv - pos[v * 3 + 1]);
      const sz = pos[v * 3 + 2] + lambda * (z * inv - pos[v * 3 + 2]);
      next[v * 3] = sx * (1 - w) + src[v * 3] * w;
      next[v * 3 + 1] = sy * (1 - w) + src[v * 3 + 1] * w;
      next[v * 3 + 2] = sz * (1 - w) + src[v * 3 + 2] * w;
    }
    return next;
  };
  for (let i = 0; i < iterations; i += 1) {
    cur = step(cur, LAMBDA);
    cur = step(cur, MU);
  }
  return { positions: cur, indices: mesh.indices };
}

function sampleSdf(field: Field, sdf: Float32Array, x: number, y: number, z: number) {
  const gx = (x - field.ox) / field.cell;
  const gy = (y - field.oy) / field.cell;
  const gz = (z - field.oz) / field.cell;
  const clampI = (v: number, n: number) => Math.max(0, Math.min(n - 1, v));
  const x0 = clampI(Math.floor(gx), field.nx);
  const y0 = clampI(Math.floor(gy), field.ny);
  const z0 = clampI(Math.floor(gz), field.nz);
  const x1 = clampI(x0 + 1, field.nx);
  const y1 = clampI(y0 + 1, field.ny);
  const z1 = clampI(z0 + 1, field.nz);
  const tx = Math.min(1, Math.max(0, gx - Math.floor(gx)));
  const ty = Math.min(1, Math.max(0, gy - Math.floor(gy)));
  const tz = Math.min(1, Math.max(0, gz - Math.floor(gz)));
  const at = (ix: number, iy: number, iz: number) => sdf[idOf(field.nx, field.ny, ix, iy, iz)];
  const c00 = at(x0, y0, z0) * (1 - tx) + at(x1, y0, z0) * tx;
  const c01 = at(x0, y0, z1) * (1 - tx) + at(x1, y0, z1) * tx;
  const c10 = at(x0, y1, z0) * (1 - tx) + at(x1, y1, z0) * tx;
  const c11 = at(x0, y1, z1) * (1 - tx) + at(x1, y1, z1) * tx;
  return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
}

function vertexNormals(mesh: Mesh) {
  const p = mesh.positions, ix = mesh.indices, count = p.length / 3;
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
  return { nx, ny, nz };
}

function limitDrift(mesh: Mesh, field: Field, sharp: Float32Array) {
  const p = mesh.positions;
  const count = p.length / 3;
  const normals = vertexNormals(mesh);
  const stride = Math.max(1, Math.floor(count / 12000));
  const samples: number[] = [];
  for (let v = 0; v < count; v += stride) samples.push(v);
  const cell = 1;
  const box = bounds(mesh);
  const ox = box.minX - 2, oy = box.minY - 2, oz = box.minZ - 2;
  const nx = Math.max(2, Math.ceil((box.maxX - ox + 2) / cell));
  const ny = Math.max(2, Math.ceil((box.maxY - oy + 2) / cell));
  const nz = Math.max(2, Math.ceil((box.maxZ - oz + 2) / cell));
  const weight = new Float32Array(nx * ny * nz);
  const drift = new Float32Array(nx * ny * nz);
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  for (const v of samples) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const signed = sampleSdf(field, sharp, x, y, z);
    const ix = Math.max(0, Math.min(nx - 1, Math.round((x - ox) / cell)));
    const iy = Math.max(0, Math.min(ny - 1, Math.round((y - oy) / cell)));
    const iz = Math.max(0, Math.min(nz - 1, Math.round((z - oz) / cell)));
    const i = at(ix, iy, iz);
    weight[i] += 1;
    drift[i] += signed;
  }
  const sigma = 3;
  const kernel = gaussianKernel(sigma);
  const k0 = (kernel.length - 1) >> 1;
  const radius = k0;
  const blur = (src: Float32Array) => {
    const pass = (input: Float32Array, axis: 0 | 1 | 2) => {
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
            const wk = kernel[k - t + k0];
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
    return pass(pass(pass(src, 0), 1), 2);
  };
  const wBlur = blur(weight);
  const dBlur = blur(drift);
  let moved = 0;
  for (let v = 0; v < count; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const ix = Math.max(0, Math.min(nx - 1, Math.round((x - ox) / cell)));
    const iy = Math.max(0, Math.min(ny - 1, Math.round((y - oy) / cell)));
    const iz = Math.max(0, Math.min(nz - 1, Math.round((z - oz) / cell)));
    const w = wBlur[at(ix, iy, iz)];
    if (w < 1e-4) continue;
    const signed = dBlur[at(ix, iy, iz)] / w;
    const nl = Math.hypot(normals.nx[v], normals.ny[v], normals.nz[v]) || 1;
    let pull = 0;
    if (signed > LIMIT) pull = -(signed - LIMIT);
    else if (signed < -LIMIT) pull = -signed - LIMIT;
    if (Math.abs(pull) < 0.02) continue;
    pull = Math.max(-2, Math.min(2, pull));
    p[v * 3] = x + (normals.nx[v] / nl) * pull;
    p[v * 3 + 1] = y + (normals.ny[v] / nl) * pull;
    p[v * 3 + 2] = z + (normals.nz[v] / nl) * pull;
    moved += 1;
  }
  return moved;
}

function pointTri(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return Math.hypot(apx, apy, apz);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return Math.hypot(bpx, bpy, bpz);
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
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
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return Math.hypot(bx + (cx - bx) * w - px, by + (cy - by) * w - py, bz + (cz - bz) * w - pz);
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  return Math.hypot(ax + abx * v + acx * w - px, ay + aby * v + acy * w - py, az + abz * v + acz * w - pz);
}

function maxDrift(source: Mesh, result: Mesh) {
  const buckets = new Map<string, number[]>();
  const sp = source.positions, ix = source.indices;
  const size = 4;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const key = `${Math.floor((sp[a] + sp[b] + sp[c]) / (3 * size))},${Math.floor((sp[a + 1] + sp[b + 1] + sp[c + 1]) / (3 * size))},${Math.floor((sp[a + 2] + sp[b + 2] + sp[c + 2]) / (3 * size))}`;
    const list = buckets.get(key);
    if (list) list.push(t); else buckets.set(key, [t]);
  }
  const p = result.positions;
  const step = Math.max(1, Math.floor(p.length / 3 / 2500));
  let sum = 0, max = 0, n = 0, over = 0;
  for (let i = 0; i < p.length; i += step * 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    const sx = Math.floor(x / size), sy = Math.floor(y / size), sz = Math.floor(z / size);
    let best = 48;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
      if (!list) continue;
      for (const t of list) {
        const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
        const d = pointTri(x, y, z, sp[a], sp[a + 1], sp[a + 2], sp[b], sp[b + 1], sp[b + 2], sp[c], sp[c + 1], sp[c + 2]);
        if (d < best) best = d;
      }
    }
    sum += best; n += 1; if (best > max) max = best; if (best > LIMIT) over += 1;
  }
  return { mean: n ? sum / n : 0, max, over: n ? over / n : 0 };
}

function pullTail(mesh: Mesh, source: Mesh, field: Field, sharp: Float32Array) {
  const buckets = new Map<string, number[]>();
  const sp = source.positions, six = source.indices;
  const size = 4;
  for (let t = 0; t < six.length; t += 3) {
    const a = six[t] * 3, b = six[t + 1] * 3, c = six[t + 2] * 3;
    const key = `${Math.floor((sp[a] + sp[b] + sp[c]) / (3 * size))},${Math.floor((sp[a + 1] + sp[b + 1] + sp[c + 1]) / (3 * size))},${Math.floor((sp[a + 2] + sp[b + 2] + sp[c + 2]) / (3 * size))}`;
    const list = buckets.get(key);
    if (list) list.push(t); else buckets.set(key, [t]);
  }
  const p = mesh.positions;
  let moved = 0;
  for (let v = 0; v < p.length / 3; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    if (Math.abs(sampleSdf(field, sharp, x, y, z)) <= LIMIT * 0.65) continue;
    const sx = Math.floor(x / size), sy = Math.floor(y / size), sz = Math.floor(z / size);
    let best = 48, bx = x, by = y, bz = z;
    const scan = (rad: number) => {
      for (let dz = -rad; dz <= rad; dz += 1) for (let dy = -rad; dy <= rad; dy += 1) for (let dx = -rad; dx <= rad; dx += 1) {
        if (rad > 1 && Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) < rad) continue;
        const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
        if (!list) continue;
        for (const t of list) {
          const a = six[t] * 3, b = six[t + 1] * 3, c = six[t + 2] * 3;
          const hit = closest(x, y, z, sp[a], sp[a + 1], sp[a + 2], sp[b], sp[b + 1], sp[b + 2], sp[c], sp[c + 1], sp[c + 2]);
          if (hit.d < best) { best = hit.d; bx = hit.x; by = hit.y; bz = hit.z; }
        }
      }
    };
    scan(1);
    if (best > 1) scan(2);
    if (best <= LIMIT || best > 8) continue;
    const scale = LIMIT / best;
    p[v * 3] = bx + (x - bx) * scale;
    p[v * 3 + 1] = by + (y - by) * scale;
    p[v * 3 + 2] = bz + (z - bz) * scale;
    moved += 1;
  }
  return moved;
}

function closest(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return { d: Math.hypot(apx, apy, apz), x: ax, y: ay, z: az };
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return { d: Math.hypot(bpx, bpy, bpz), x: bx, y: by, z: bz };
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return { d: Math.hypot(cpx, cpy, cpz), x: cx, y: cy, z: cz };
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const x = ax + abx * v, y = ay + aby * v, z = az + abz * v;
    return { d: Math.hypot(x - px, y - py, z - pz), x, y, z };
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const x = ax + acx * w, y = ay + acy * w, z = az + acz * w;
    return { d: Math.hypot(x - px, y - py, z - pz), x, y, z };
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const x = bx + (cx - bx) * w, y = by + (cy - by) * w, z = bz + (cz - bz) * w;
    return { d: Math.hypot(x - px, y - py, z - pz), x, y, z };
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  const x = ax + abx * v + acx * w, y = ay + aby * v + acy * w, z = az + abz * v + acz * w;
  return { d: Math.hypot(x - px, y - py, z - pz), x, y, z };
}

function castRay(mesh: Mesh, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) {
  const p = mesh.positions, ix = mesh.indices;
  let best = Infinity, dot = 0, hits = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c2 = ix[i + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const e1x = p[b] - ax, e1y = p[b + 1] - ay, e1z = p[b + 2] - az;
    const e2x = p[c2] - ax, e2y = p[c2 + 1] - ay, e2z = p[c2 + 2] - az;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-8) continue;
    const inv = 1 / det;
    const tx = ox - ax, ty = oy - ay, tz = oz - az;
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
  return hits > 0 && hits % 2 === 0 && dot < 0;
}

function outward(mesh: Mesh) {
  const box = bounds(mesh);
  const midY = (box.minY + box.maxY) / 2;
  const midZ = (box.minZ + box.maxZ) / 2;
  const midX = (box.minX + box.maxX) / 2;
  return castRay(mesh, box.minX - 8, midY, midZ, 1, 0, 0)
    || castRay(mesh, box.minX - 8, box.minY + (box.maxY - box.minY) * 0.35, box.minZ + (box.maxZ - box.minZ) * 0.35, 1, 0, 0)
    || castRay(mesh, midX, box.minY - 8, midZ, 0, 1, 0);
}

/** Same residual as C5: height against a ~4 ft low-pass, with the longer bulge taken out. */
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
  const cell = 1;
  const keep = Math.max(1, Math.floor(count / 35000));
  for (let v = 0; v < count; v += keep) {
    const key = `${Math.floor(p[v * 3] / cell)},${Math.floor(p[v * 3 + 1] / cell)},${Math.floor(p[v * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(v); else buckets.set(key, [v]);
  }
  const step = Math.max(1, Math.floor(count / 5000));
  const sigma = 2.75;
  const rad = 8;
  const reach = Math.ceil(rad / cell);
  const samples: { x: number; y: number; z: number; h: number }[] = [];
  for (let v = 0; v < count; v += step) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const nl = Math.hypot(nx[v], ny[v], nz[v]) || 1;
    let sx = 0, sy = 0, sz = 0, wsum = 0;
    const ix0 = Math.floor(x / cell), iy0 = Math.floor(y / cell), iz0 = Math.floor(z / cell);
    for (let dz = -reach; dz <= reach; dz += 1) for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      const list = buckets.get(`${ix0 + dx},${iy0 + dy},${iz0 + dz}`);
      if (!list) continue;
      for (const u of list) {
        const ddx = p[u * 3] - x, ddy = p[u * 3 + 1] - y, ddz = p[u * 3 + 2] - z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 > rad * rad) continue;
        const w = Math.exp(-0.5 * d2 / (sigma * sigma));
        sx += p[u * 3] * w; sy += p[u * 3 + 1] * w; sz += p[u * 3 + 2] * w;
        wsum += w;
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
  const tCell = 0.5;
  const tox = minX - tCell, toy = minY - tCell, toz = minZ - tCell;
  const tnx = Math.max(2, Math.ceil((maxX - tox + tCell) / tCell));
  const tny = Math.max(2, Math.ceil((maxY - toy + tCell) / tCell));
  const tnz = Math.max(2, Math.ceil((maxZ - toz + tCell) / tCell));
  if (tnx * tny * tnz > 24_000_000) {
    let sum = 0;
    for (const s of samples) sum += s.h * s.h;
    return Math.sqrt(sum / samples.length);
  }
  const tAt = (x: number, y: number, z: number) => x + tnx * (y + tny * z);
  const heightSum = new Float64Array(tnx * tny * tnz);
  const heightW = new Float64Array(tnx * tny * tnz);
  for (const s of samples) {
    const ix = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const iy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const iz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const slot = tAt(ix, iy, iz);
    heightSum[slot] += s.h;
    heightW[slot] += 1;
  }
  const sigmaCells = 0.75 / tCell;
  const kernel = gaussianKernel(sigmaCells);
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
          const x = axis === 0 ? t : a;
          const y = axis === 1 ? t : axis === 0 ? a : b;
          const z = axis === 2 ? t : b;
          line[t] = input[tAt(x, y, z)];
        }
        for (let t = 0; t < n; t += 1) {
          let acc = 0, w = 0;
          const lo = Math.max(0, t - k0), hi = Math.min(n - 1, t + k0);
          for (let k = lo; k <= hi; k += 1) {
            const wk = kernel[k - t + k0];
            acc += line[k] * wk;
            w += wk;
          }
          const x = axis === 0 ? t : a;
          const y = axis === 1 ? t : axis === 0 ? a : b;
          const z = axis === 2 ? t : b;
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
    const ix = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const iy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const iz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const w = trendW[tAt(ix, iy, iz)];
    const trend = w > 1e-4 ? trendSum[tAt(ix, iy, iz)] / w : 0;
    const residual = s.h - trend;
    sum += residual * residual;
  }
  return Math.sqrt(sum / samples.length);
}

function polish(mesh: Mesh, arms: Map<number, number>) {
  const box = bounds(mesh);
  const target = meshVolume(mesh);
  let grid = occupy(mesh, 1);
  console.log(`  interior voxels ${grid.interior} expected ~${Math.round(target / (CELL ** 3))}`);
  if (grid.interior * CELL ** 3 < target * 0.45) {
    console.log("  flood looked open, dilating the shell and retrying");
    grid = occupy(mesh, 2);
    console.log(`  interior voxels ${grid.interior}`);
  }
  const field: Field = grid;
  const sharp = sharpSdf(grid.solid, field);
  let sdf = blurGaussian(sharp, field, SIGMA_FT);
  if (arms.size) {
    const mild = blurGaussian(sharp, field, ARM_SIGMA_FT);
    const { nx, ny, ox, oz } = field;
    const blend = Math.max(1, Math.round(2 / CELL));
    for (let i = 0; i < sdf.length; i += 1) {
      const x = i % nx;
      const z = Math.floor(i / (nx * ny));
      const key = (Math.round((ox + x * CELL) / CELL) + 20000) * 100000 + (Math.round((oz + z * CELL) / CELL) + 20000);
      const d = arms.get(key);
      if (d === undefined) continue;
      if (d <= 0) sdf[i] = mild[i];
      else sdf[i] = mild[i] * (1 - d / blend) + sdf[i] * (d / blend);
    }
  }
  const range = cornerRange(sdf, field);
  let best: Mesh | null = null;
  let bestGap = Infinity;
  let lowIso = -1.2, highIso = 2.2;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const iso = (lowIso + highIso) / 2;
    const cells = mixedCells(range.lo, range.hi, iso);
    let trial = surfaceNets(field, sdf, iso, cells);
    if (!trial.indices.length) { lowIso = iso; continue; }
    if (signedVolume(trial) < 0) trial = flip(trial);
    const kept = largestMesh(weld(trial, 1e-4));
    trial = kept.mesh;
    const volume = meshVolume(trial);
    const y = bounds(trial).minY;
    const gap = Math.abs(volume - target) / target;
    const yOk = Math.abs(y - box.minY) <= 0.55;
    const split = kept.parts !== 1;
    console.log(`  iso ${iso.toFixed(3)} vol ${Math.round(volume)} gap ${gap.toFixed(3)} y ${y.toFixed(2)} parts ${kept.parts} cells ${cells.length}`);
    if (!split && yOk && gap < bestGap) { best = trial; bestGap = gap; }
    if (split || volume < target) lowIso = iso; else highIso = iso;
    if (!split && yOk && gap <= 0.03) { best = trial; break; }
  }
  if (!best) throw new Error("no closed surface within the volume band");
  let meshOut = taubinPasses(best, 16);
  if (signedVolume(meshOut) < 0) meshOut = flip(meshOut);
  limitDrift(meshOut, field, sharp);
  const landed = bounds(meshOut).minY;
  const dy = landed < box.minY - 0.4 ? (box.minY - 0.4) - landed : landed > box.minY + 0.4 ? (box.minY + 0.4) - landed : 0;
  if (dy !== 0) {
    const pos = meshOut.positions;
    for (let i = 1; i < pos.length; i += 3) pos[i] += dy;
  }
  pullTail(meshOut, mesh, field, sharp);
  if (signedVolume(meshOut) < 0) meshOut = flip(meshOut);
  return { mesh: meshOut, field, sharp, target };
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

function sourcePack(source: Mesh) {
  const buckets = new Map<string, number[]>();
  const sp = source.positions, ix = source.indices;
  const size = 4;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const key = `${Math.floor((sp[a] + sp[b] + sp[c]) / (3 * size))},${Math.floor((sp[a + 1] + sp[b + 1] + sp[c + 1]) / (3 * size))},${Math.floor((sp[a + 2] + sp[b + 2] + sp[c + 2]) / (3 * size))}`;
    const list = buckets.get(key);
    if (list) list.push(t); else buckets.set(key, [t]);
  }
  return { buckets, sp, ix, size };
}

function nearestOn(pack: ReturnType<typeof sourcePack>, x: number, y: number, z: number) {
  const { buckets, sp, ix, size } = pack;
  const sx = Math.floor(x / size), sy = Math.floor(y / size), sz = Math.floor(z / size);
  let best = 64, bx = x, by = y, bz = z;
  const scan = (rad: number) => {
    for (let dz = -rad; dz <= rad; dz += 1) for (let dy = -rad; dy <= rad; dy += 1) for (let dx = -rad; dx <= rad; dx += 1) {
      if (rad > 1 && Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) < rad) continue;
      const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
      if (!list) continue;
      for (const t of list) {
        const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
        const hit = closest(x, y, z, sp[a], sp[a + 1], sp[a + 2], sp[b], sp[b + 1], sp[b + 2], sp[c], sp[c + 1], sp[c + 2]);
        if (hit.d < best) { best = hit.d; bx = hit.x; by = hit.y; bz = hit.z; }
      }
    }
  };
  scan(1);
  if (best > 1.2) scan(2);
  if (best > 4) scan(3);
  return { d: best, x: bx, y: by, z: bz };
}

function clampToSource(mesh: Mesh, pack: ReturnType<typeof sourcePack>) {
  const p = mesh.positions;
  let max = 0;
  for (let v = 0; v < p.length / 3; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const hit = nearestOn(pack, x, y, z);
    if (hit.d < 16 && hit.d > max) max = hit.d;
    if (hit.d <= LIMIT || hit.d > 16) continue;
    const scale = LIMIT / hit.d;
    p[v * 3] = hit.x + (x - hit.x) * scale;
    p[v * 3 + 1] = hit.y + (y - hit.y) * scale;
    p[v * 3 + 2] = hit.z + (z - hit.z) * scale;
  }
  return max;
}

function fitVolume(mesh: Mesh, source: Mesh, target: number) {
  const pack = sourcePack(source);
  let max = clampToSource(mesh, pack);
  let vol = meshVolume(mesh);
  let gap = Math.abs(vol - target) / Math.max(target, 1);
  console.log(`  clamp max ${max.toFixed(2)} vol ${Math.round(vol)} gap ${gap.toFixed(3)}`);
  if (gap <= 0.03) return;
  const normals = vertexNormals(mesh);
  const base = Float32Array.from(mesh.positions);
  let offset = 0;
  for (let pass = 0; pass < 4; pass += 1) {
    const area = Math.max(meshArea(mesh), 1);
    offset = Math.max(-0.45, Math.min(0.45, offset + (target - vol) / area));
    const p = mesh.positions;
    for (let v = 0; v < p.length / 3; v += 1) {
      const nl = Math.hypot(normals.nx[v], normals.ny[v], normals.nz[v]) || 1;
      p[v * 3] = base[v * 3] + (normals.nx[v] / nl) * offset;
      p[v * 3 + 1] = base[v * 3 + 1] + (normals.ny[v] / nl) * offset;
      p[v * 3 + 2] = base[v * 3 + 2] + (normals.nz[v] / nl) * offset;
    }
    max = clampToSource(mesh, pack);
    vol = meshVolume(mesh);
    gap = Math.abs(vol - target) / Math.max(target, 1);
    console.log(`  fit offset ${offset.toFixed(3)} max ${max.toFixed(2)} vol ${Math.round(vol)} gap ${gap.toFixed(3)}`);
    if (gap <= 0.03) return;
  }
}

function roundBox(box: Box) {
  const n = (v: number) => Math.round(v * 10) / 10;
  return { minX: n(box.minX), minY: n(box.minY), minZ: n(box.minZ), maxX: n(box.maxX), maxY: n(box.maxY), maxZ: n(box.maxZ) };
}

function sliceSegments(mesh: Mesh, yPlane: number) {
  const p = mesh.positions, ix = mesh.indices;
  const segs: { x0: number; z0: number; x1: number; z1: number }[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const verts = [ix[t], ix[t + 1], ix[t + 2]];
    const hit: { x: number; z: number }[] = [];
    for (let e = 0; e < 3; e += 1) {
      const a = verts[e] * 3, b = verts[(e + 1) % 3] * 3;
      const ya = p[a + 1], yb = p[b + 1];
      if ((ya - yPlane) * (yb - yPlane) > 0) continue;
      if (ya === yb) continue;
      const u = (yPlane - ya) / (yb - ya);
      if (u < -1e-5 || u > 1 + 1e-5) continue;
      hit.push({ x: p[a] + (p[b] - p[a]) * u, z: p[a + 2] + (p[b + 2] - p[a + 2]) * u });
    }
    if (hit.length >= 2) segs.push({ x0: hit[0].x, z0: hit[0].z, x1: hit[1].x, z1: hit[1].z });
  }
  return segs;
}

function writePng(path: string, width: number, height: number, rgb: Uint8Array) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(body.length - 4, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, 4 + body.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    raw[y * (1 + width * 3)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, y * (1 + width * 3) + 1);
  }
  writeFileSync(path, Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

function paintPlan(connect: Mesh, c5: Mesh, path: string) {
  const a = bounds(connect), b = bounds(c5);
  const minX = Math.min(a.minX, b.minX) - 2, maxX = Math.max(a.maxX, b.maxX) + 2;
  const minZ = Math.min(a.minZ, b.minZ) - 2, maxZ = Math.max(a.maxZ, b.maxZ) + 2;
  const width = 1600;
  const spanX = maxX - minX || 1, spanZ = maxZ - minZ || 1;
  const height = Math.max(2, Math.round(width * spanZ / spanX));
  const rgb = new Uint8Array(width * height * 3);
  const px = (x: number) => (x - minX) / spanX * (width - 1);
  const pz = (z: number) => (z - minZ) / spanZ * (height - 1);
  const rows: number[][] = Array.from({ length: height }, () => []);
  for (const seg of sliceSegments(connect, 4.01)) {
    const z0 = pz(seg.z0), z1 = pz(seg.z1);
    if (Math.abs(z1 - z0) < 1e-6) continue;
    const downward = z0 < z1;
    const za = downward ? z0 : z1, zb = downward ? z1 : z0;
    const xa = downward ? px(seg.x0) : px(seg.x1), xb = downward ? px(seg.x1) : px(seg.x0);
    const row0 = Math.ceil(za - 1e-6), row1 = Math.floor(zb - 1e-6);
    for (let row = row0; row <= row1; row += 1) {
      if (row < 0 || row >= height) continue;
      const u = (row + 0.5 - za) / (zb - za);
      rows[row].push(xa + (xb - xa) * u);
    }
  }
  for (let row = 0; row < height; row += 1) {
    const hits = rows[row].sort((a0, b0) => a0 - b0);
    const uniq: number[] = [];
    for (const hit of hits) if (!uniq.length || hit - uniq[uniq.length - 1] > 1.25) uniq.push(hit);
    const pairs = uniq.length - (uniq.length % 2);
    for (let h = 0; h < pairs; h += 2) {
      const x0 = Math.max(0, Math.ceil(uniq[h]));
      const x1 = Math.min(width - 1, Math.floor(uniq[h + 1]));
      for (let x = x0; x <= x1; x += 1) {
        const i = (row * width + x) * 3;
        rgb[i] = 255; rgb[i + 1] = 255; rgb[i + 2] = 255;
      }
    }
  }
  const plot = (x: number, y: number) => {
    const ix = Math.round(x), iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) return;
    const i = (iy * width + ix) * 3;
    rgb[i] = 150; rgb[i + 1] = 150; rgb[i + 2] = 150;
  };
  for (const seg of sliceSegments(c5, 4.01)) {
    const x0 = px(seg.x0), z0 = pz(seg.z0), x1 = px(seg.x1), z1 = pz(seg.z1);
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0)));
    for (let s = 0; s <= steps; s += 1) {
      const u = s / steps;
      plot(x0 + (x1 - x0) * u, z0 + (z1 - z0) * u);
    }
  }
  writePng(path, width, height, rgb);
  return { width, height };
}

function pointChunks(dir: string) {
  const chunksPath = join(dir, "..", "chunks.json");
  const backup = join(dir, "..", "chunks.backup-before-connect-v2.json");
  const fresh = readFileSync(chunksPath, "utf8");
  writeFileSync(backup, fresh);
  const from = "data/interpretation/lab/chunk-1-v4/stage-3b-connect.obj";
  const to = "data/interpretation/lab/chunk-1-v4/stage-3b-connect-v2.obj";
  const hits = fresh.split(from).length - 1;
  if (hits !== 1) throw new Error(`chunk 1 Connect path occurred ${hits} times; chunks.json was left unchanged`);
  const marker = fresh.indexOf(from);
  const window = fresh.slice(Math.max(0, marker - 400), marker);
  if (!window.includes('"id": "connect"')) throw new Error("Connect path was not inside the Connect stage");
  writeFileSync(chunksPath, fresh.replace(from, to));
}

async function main() {
  const started = Date.now();
  const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
  console.log("DIAGNOSIS before polish");
  const { loadPosedCluster } = await import("../lib/interpretation/lab/walls-test-2/load-clusters");
  const posed = new Map(IDS.map((id) => [id, center(loadPosedCluster(id))]));
  console.log("reading c5 for arm masks and cluster match");
  const c5 = readObj(join(dir, "stage-3-smooth-c5.obj"));
  const c5parts = componentsOf(c5);
  const arms = new Map<number, number>();
  const c5labeled: { id: string; box: Box; center: { x: number; y: number; z: number } }[] = [];
  for (const part of c5parts) {
    const c = center(part);
    let best = IDS[0], dist = Infinity;
    for (const id of IDS) {
      const p = posed.get(id)!;
      const d = Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z);
      if (d < dist) { dist = d; best = id; }
    }
    c5labeled.push({ id: best, box: bounds(part), center: c });
    if (ARM_IDS.includes(best)) {
      const reach = armReach(part);
      for (const [key, value] of reach) {
        const prev = arms.get(key);
        if (prev === undefined || value < prev) arms.set(key, value);
      }
      console.log(`  arm cells ${best.split("--")[1]} ${reach.size}`);
    }
  }
  console.log("reading connect");
  const connect = weld(readObj(join(dir, "stage-3b-connect.obj")), 1e-4);
  const groups = componentsOf(connect).sort((a, b) => meshVolume(b) - meshVolume(a));
  const hosts = c5labeled.map(() => -1);
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const box = bounds(groups[index]);
    c5labeled.forEach((item, itemIndex) => {
      if (hosts[itemIndex] !== -1) return;
      if (item.center.x < box.minX - 3 || item.center.x > box.maxX + 3) return;
      if (item.center.z < box.minZ - 3 || item.center.z > box.maxZ + 3) return;
      if (item.center.y < box.minY - 6 || item.center.y > box.maxY + 6) return;
      hosts[itemIndex] = index;
    });
  }
  const diagnosis = groups.map((part, index) => {
    const box = bounds(part);
    const census = edgeCensus(part);
    const owned = c5labeled.filter((_, itemIndex) => hosts[itemIndex] === index).map((item) => item.id.split("--")[1]);
    const row = {
      index,
      volume: Math.round(meshVolume(part)),
      boundary: census.boundary,
      nonManifold: census.nonManifold,
      box: roundBox(box),
      clusters: owned,
    };
    console.log(`CONNECT #${index} vol ${row.volume} boundary ${row.boundary} nonManifold ${row.nonManifold} box x ${row.box.minX}..${row.box.maxX} y ${row.box.minY}..${row.box.maxY} z ${row.box.minZ}..${row.box.maxZ} clusters ${owned.join(" ") || "NONE"}`);
    return row;
  });
  const ownedIds = new Set(diagnosis.flatMap((row) => row.clusters));
  const missing = c5labeled.map((item) => item.id.split("--")[1]).filter((id) => !ownedIds.has(id));
  console.log(`welded components ${groups.length}; missing C5 clusters: ${missing.join(" ") || "none"}`);
  if (groups.length !== 3 || missing.length) {
    console.log("STOP: pieces are disconnected or C5 clusters are missing. Not polishing.");
    process.exitCode = 2;
    return;
  }
  const joints = JSON.parse(readFileSync(join(dir, "connect-joints.json"), "utf8")).pairs as { clusterA: string; clusterB: string; x: number; y: number; z: number; gapFt: number; bridge: boolean }[];
  const volumeBefore = groups.map((part) => meshVolume(part));
  const connectorNotes = varyConnectors(groups[0], posed, joints);
  for (const note of connectorNotes) console.log(`connector ${JSON.stringify(note)}`);
  if (process.env.DRY === "1") {
    console.log("DRY stop before polish");
    return;
  }
  const rows = [];
  const polished: Mesh[] = new Array(groups.length);
  for (const index of [2, 1, 0]) {
    const t0 = Date.now();
    console.log(`POLISH group ${index}`);
    const sealed = fillSmallLoops(groups[index]);
    console.log(`  holes filled ${sealed.filled} skipped ${sealed.skipped} boundary ${sealed.boundary} nonManifold ${sealed.nonManifold}`);
    groups[index] = { positions: new Float32Array(0), indices: new Uint32Array(0) };
    const source = sealed.mesh;
    const useArms = index === 0 ? arms : new Map<number, number>();
    const done = polish(source, useArms);
    let meshOut = done.mesh;
    if (signedVolume(meshOut) < 0) meshOut = flip(meshOut);
    const welded = weld(meshOut, 1e-4);
    const parts = componentsOf(welded).sort((a, b) => meshVolume(b) - meshVolume(a));
    let finalMesh = parts[0];
    if (signedVolume(finalMesh) < 0) finalMesh = flip(finalMesh);
    fitVolume(finalMesh, source, volumeBefore[index]);
    let ripple = rippleOf(finalMesh);
    console.log(`  ripple ${ripple.toFixed(3)}`);
    if (ripple > 0.05) {
      finalMesh = taubinPasses(finalMesh, 8);
      if (signedVolume(finalMesh) < 0) finalMesh = flip(finalMesh);
      fitVolume(finalMesh, source, volumeBefore[index]);
      ripple = rippleOf(finalMesh);
      console.log(`  ripple after extra taubin ${ripple.toFixed(3)}`);
    }
    const census = edgeCensus(finalMesh);
    const after = meshVolume(finalMesh);
    const drift = maxDrift(source, finalMesh);
    const row = {
      index,
      clusters: diagnosis[index].clusters,
      components: parts.length > 1 && meshVolume(parts[1]) > meshVolume(parts[0]) * 0.01 ? parts.length : 1,
      boundary: census.boundary,
      nonManifold: census.nonManifold,
      volumeBefore: Math.round(volumeBefore[index]),
      volumeAfter: Math.round(after),
      volumeGap: Math.round(Math.abs(after - volumeBefore[index]) / volumeBefore[index] * 1000) / 1000,
      ripple: Math.round(ripple * 1000) / 1000,
      meanFt: Math.round(drift.mean * 100) / 100,
      maxFt: Math.round(drift.max * 100) / 100,
      windingOk: signedVolume(finalMesh) > 0 && outward(finalMesh),
      box: roundBox(bounds(finalMesh)),
      seconds: Math.round((Date.now() - t0) / 100) / 10,
    };
    console.log(`GROUP ${index} ${JSON.stringify(row)}`);
    rows[index] = row;
    polished[index] = finalMesh;
    if (row.components !== 1 || row.boundary !== 0 || !row.windingOk || row.volumeGap > 0.03 || row.ripple > 0.05) {
      console.log("STOP this group missed a gate; later groups were not polished");
      writeFileSync(join(dir, "connect-v2-report.json"), JSON.stringify({ diagnosis, connectors: connectorNotes, rows }, null, 2));
      process.exitCode = 1;
      return;
    }
  }
  const merged = mergeMeshes(polished);
  const outPath = join(dir, "stage-3b-connect-v2.obj");
  await writeObj(outPath, merged);
  console.log("reading c5 outline");
  const c5again = readObj(join(dir, "stage-3-smooth-c5.obj"));
  const png = paintPlan(merged, c5again, join(dir, "connect-plan-check.png"));
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const report = {
    diagnosis: { components: diagnosis, missing, connected: missing.length === 0 && diagnosis.length === 3 },
    connectors: connectorNotes,
    cellFt: CELL,
    sigmaFt: SIGMA_FT,
    armSigmaFt: ARM_SIGMA_FT,
    limitFt: LIMIT,
    rows,
    png,
    seconds,
  };
  writeFileSync(join(dir, "connect-v2-report.json"), JSON.stringify(report, null, 2));
  const failed = rows.filter((row) => row.components !== 1 || row.boundary !== 0 || !row.windingOk || row.volumeGap > 0.03 || row.ripple > 0.05);
  if (failed.length) {
    console.log(`GATES ${failed.map((row) => `#${row.index} parts ${row.components} boundary ${row.boundary} gap ${row.volumeGap} ripple ${row.ripple} wind ${row.windingOk}`).join(" | ")}`);
    console.log("obj written; chunks.json not changed");
    process.exitCode = 1;
    return;
  }
  pointChunks(dir);
  console.log(`wrote stage-3b-connect-v2.obj and pointed chunk 1 Connect at it in ${seconds}s`);
}

void main();
