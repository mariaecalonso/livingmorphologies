/**
 * Chunk 3 v4, through Connect.
 * Does not read or write chunk-1 files, and does not edit chunks.json.
 * Clusters: closed solid per cluster (same field solidify as chunk 1), outward winding, no skirt, no fuse.
 * Smooth: close 1.5 ft, open 0.75 ft, then C5 polish, each cluster alone.
 * Connect: smooth-union of pairs whose gap is at most 0.5 ft, blend 2.5 ft at the contact only.
 */
import { mkdirSync, renameSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPosedCluster, mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { solidify } from "../lib/interpretation/lab/walls-test-3/field-smooth";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const CLOSE_FT = 1.5;
const OPEN_FT = 0.75;
const CELL_MORPH = 0.5;
const CELL_POLISH = 0.25;
const SIGMA_FT = 2.75;
const ARM_SIGMA_FT = 0.9;
const MOVE_LIMIT = 0.8;
const BLEND_FT = 2.5;
const TOUCH_FT = 0.5;
const LAMBDA = 0.5;
const MU = -0.53;

const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-3-v4");
const clusterDir = join(outDir, "clusters");
const smoothDir = join(outDir, "smooth");

export type Field = { ox: number; oy: number; oz: number; nx: number; ny: number; nz: number; cell: number };
type Grid = Field & { solid: Uint8Array };
type Def = { clusters: { id: string }[] };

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

function boxGap(a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>) {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  const dz = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ);
  return Math.hypot(dx, dy, dz);
}

function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
}

function signedVolume(mesh: Mesh) {
  const p = mesh.positions, ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]);
    v -= p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]);
    v += p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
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

function outward(mesh: Mesh): Mesh {
  return signedVolume(mesh) < 0 ? flip(mesh) : mesh;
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
  const parts = componentsOf(mesh).filter((part) => part.indices.length >= 12);
  if (parts.length <= 1) return mesh;
  parts.sort((a, b) => meshVolume(b) - meshVolume(a));
  return parts[0];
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
  let nonManifold = 0;
  for (const count of map.values()) {
    if (count === 1) open += 1;
    else if (count !== 2) nonManifold += 1;
  }
  return { open, nonManifold };
}

function capHoles(mesh: Mesh): Mesh {
  const ix = Array.from(mesh.indices);
  const count = new Map<string, number>();
  const add = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
  }
  const open = new Map<number, number[]>();
  for (const [key, n] of count) {
    if (n !== 1) continue;
    const [a, b] = key.split(",").map(Number);
    const listA = open.get(a) ?? [];
    listA.push(b);
    open.set(a, listA);
  }
  const seen = new Set<string>();
  for (const start of open.keys()) {
    let prev = -1;
    let cur = start;
    const loop: number[] = [];
    let guard = 0;
    while (guard < 24) {
      const nexts = open.get(cur) ?? [];
      const next = nexts.find((item) => item !== prev && !seen.has(cur < item ? `${cur},${item}` : `${item},${cur}`));
      if (next === undefined) break;
      seen.add(cur < next ? `${cur},${next}` : `${next},${cur}`);
      loop.push(cur);
      if (next === start) break;
      prev = cur;
      cur = next;
      guard += 1;
    }
    if (loop.length < 3 || loop.length > 8 || (cur !== start && (open.get(cur) ?? []).indexOf(start) < 0)) continue;
    for (let i = 1; i < loop.length - 1; i += 1) ix.push(loop[0], loop[i], loop[i + 1]);
  }
  return { positions: mesh.positions, indices: Uint32Array.from(ix) };
}

function weld(mesh: Mesh, tol = 0.02): Mesh {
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
  const dist = new Float64Array(nx * nz);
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
  const { nx, ny, nz, cell } = field;
  const kernel = gaussianKernel(sigmaFt / cell);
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
        let acc = 0;
        let w = 0;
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
  return blurAxis(blurAxis(blurAxis(src, 0), 1), 2);
}

function fillSolid(mesh: Mesh, field: Field) {
  const { ox, oy, oz, nx, ny, nz, cell } = field;
  const shell = new Uint8Array(nx * ny * nz);
  const at = (x: number, y: number, z: number) => idOf(nx, ny, x, y, z);
  const p = mesh.positions, ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / cell);
    const j = Math.round((y - oy) / cell);
    const k = Math.round((z - oz) / cell);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    shell[at(i, j, k)] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const edge = Math.max(Math.hypot(bx - ax, by - ay, bz - az), Math.hypot(cx - ax, cy - ay, cz - az), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (cell * 0.65)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + (bx - ax) * su + (cx - ax) * sv, ay + (by - ay) * su + (cy - ay) * sv, az + (bz - az) * su + (cz - az) * sv);
    }
  }
  const dilated = new Uint8Array(shell.length);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    if (!shell[at(x, y, z)]) continue;
    dilated[at(x, y, z)] = 1;
    dilated[at(x + 1, y, z)] = 1; dilated[at(x - 1, y, z)] = 1;
    dilated[at(x, y + 1, z)] = 1; dilated[at(x, y - 1, z)] = 1;
    dilated[at(x, y, z + 1)] = 1; dilated[at(x, y, z - 1)] = 1;
  }
  const outside = new Uint8Array(shell.length);
  const queue: number[] = [];
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = at(x, y, z);
    if (outside[i] || dilated[i]) return;
    outside[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) push(x, y, z);
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  let interior = 0;
  for (let i = 0; i < solid.length; i += 1) {
    solid[i] = outside[i] ? 0 : 1;
    if (solid[i] && !dilated[i]) interior += 1;
  }
  if (interior < 20) solid.set(dilated);
  return solid;
}

function occupy(mesh: Mesh, cell: number, pad: number, cap = 48_000_000): Grid {
  const box = bounds(mesh);
  const ox = Math.floor((box.minX - pad) / cell) * cell;
  const oy = Math.floor((box.minY - pad) / cell) * cell;
  const oz = Math.floor((box.minZ - pad) / cell) * cell;
  const nx = Math.ceil((box.maxX + pad - ox) / cell) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / cell) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / cell) + 1;
  if (nx * ny * nz > cap) throw new Error(`Grid ${nx}x${ny}x${nz} (${(nx * ny * nz / 1e6).toFixed(1)}M) is too large`);
  const field: Field = { ox, oy, oz, nx, ny, nz, cell };
  return { ...field, solid: fillSolid(mesh, field) };
}

function sdfOf(mask: Uint8Array, field: Field) {
  const outsideSeed = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) outsideSeed[i] = mask[i] ? 0 : 1;
  const inside = edt(outsideSeed, field.nx, field.ny, field.nz);
  const outside = edt(mask, field.nx, field.ny, field.nz);
  const sdf = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) {
    sdf[i] = mask[i] ? -Math.sqrt(Math.max(0, inside[i])) * field.cell : Math.sqrt(Math.max(0, outside[i])) * field.cell;
  }
  return sdf;
}

function sumBits(mask: Uint8Array) {
  let n = 0;
  for (let i = 0; i < mask.length; i += 1) n += mask[i];
  return n;
}

function closeMask(solid: Uint8Array, field: Field, radiusFt: number) {
  const r2 = (radiusFt / field.cell) ** 2;
  const distSolid = edt(solid, field.nx, field.ny, field.nz);
  const dilated = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (distSolid[i] <= r2 + 1e-6) dilated[i] = 1;
  const voidSeed = new Uint8Array(dilated.length);
  for (let i = 0; i < dilated.length; i += 1) voidSeed[i] = dilated[i] ? 0 : 1;
  const distVoid = edt(voidSeed, field.nx, field.ny, field.nz);
  const closed = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (dilated[i] && distVoid[i] >= r2 - 1e-4) closed[i] = 1;
  return closed;
}

function openMask(solid: Uint8Array, field: Field, radiusFt: number) {
  const r2 = (radiusFt / field.cell) ** 2;
  const voidSeed = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) voidSeed[i] = solid[i] ? 0 : 1;
  const distVoid = edt(voidSeed, field.nx, field.ny, field.nz);
  const eroded = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i] && distVoid[i] >= r2 - 1e-4) eroded[i] = 1;
  const distCore = edt(eroded, field.nx, field.ny, field.nz);
  const opened = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i] && distCore[i] <= r2 + 1e-6) opened[i] = 1;
  return opened;
}

function clipHeight(mask: Uint8Array, field: Field, minY: number, maxY: number) {
  const { nx, ny, nz, oy, cell } = field;
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    const wy = oy + y * cell;
    if (wy >= minY - 0.3 && wy <= maxY + 0.3) continue;
    for (let x = 0; x < nx; x += 1) mask[idOf(nx, ny, x, y, z)] = 0;
  }
}

function labelMask(mask: Uint8Array, field: Field) {
  const { nx, ny, nz } = field;
  const label = new Int32Array(mask.length).fill(-1);
  const sizes: number[] = [];
  const queue: number[] = [];
  for (let i = 0; i < mask.length; i += 1) {
    if (!mask[i] || label[i] >= 0) continue;
    const id = sizes.length;
    sizes.push(0);
    label[i] = id;
    queue.length = 0;
    queue.push(i);
    for (let q = 0; q < queue.length; q += 1) {
      const cell = queue[q];
      sizes[id] += 1;
      const x = cell % nx, y = Math.floor(cell / nx) % ny, z = Math.floor(cell / (nx * ny));
      const step = (xx: number, yy: number, zz: number) => {
        if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) return;
        const j = idOf(nx, ny, xx, yy, zz);
        if (!mask[j] || label[j] >= 0) return;
        label[j] = id;
        queue.push(j);
      };
      step(x + 1, y, z); step(x - 1, y, z); step(x, y + 1, z); step(x, y - 1, z); step(x, y, z + 1); step(x, y, z - 1);
    }
  }
  return { label, sizes };
}

function keepLargest(mask: Uint8Array, field: Field) {
  const { label, sizes } = labelMask(mask, field);
  if (!sizes.length) return;
  let main = 0;
  for (let i = 1; i < sizes.length; i += 1) if (sizes[i] > sizes[main]) main = i;
  for (let i = 0; i < mask.length; i += 1) if (label[i] >= 0 && label[i] !== main) mask[i] = 0;
}

function bridgeGaps(mask: Uint8Array, field: Field) {
  const { nx, ny, nz, cell } = field;
  const limit = Math.ceil(3.05 / cell);
  for (let pass = 0; pass < 4; pass += 1) {
    const { label, sizes } = labelMask(mask, field);
    if (sizes.length <= 1) return;
    let main = 0;
    for (let i = 1; i < sizes.length; i += 1) if (sizes[i] > sizes[main]) main = i;
    let piece = -1;
    for (let i = 0; i < sizes.length; i += 1) {
      if (i === main || sizes[i] * cell ** 3 < 30) continue;
      if (piece < 0 || sizes[i] > sizes[piece]) piece = i;
    }
    if (piece < 0) { keepLargest(mask, field); return; }
    const depth = new Int16Array(mask.length).fill(-1);
    const parent = new Int32Array(mask.length).fill(-1);
    const queue: number[] = [];
    for (let i = 0; i < label.length; i += 1) if (label[i] === piece) { depth[i] = 0; queue.push(i); }
    let found = -1;
    for (let q = 0; q < queue.length && found < 0; q += 1) {
      const cellIndex = queue[q];
      if (label[cellIndex] === main) { found = cellIndex; break; }
      if (depth[cellIndex] >= limit) continue;
      const x = cellIndex % nx, y = Math.floor(cellIndex / nx) % ny, z = Math.floor(cellIndex / (nx * ny));
      const step = (xx: number, yy: number, zz: number) => {
        if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) return;
        const j = idOf(nx, ny, xx, yy, zz);
        if (depth[j] >= 0) return;
        depth[j] = depth[cellIndex] + 1;
        parent[j] = cellIndex;
        queue.push(j);
      };
      step(x + 1, y, z); step(x - 1, y, z); step(x, y + 1, z); step(x, y - 1, z); step(x, y, z + 1); step(x, y, z - 1);
    }
    if (found < 0) {
      for (let i = 0; i < label.length; i += 1) if (label[i] === piece) mask[i] = 0;
      continue;
    }
    let cellIndex = found;
    let guard = 0;
    while (cellIndex >= 0 && label[cellIndex] !== piece && guard < limit + 2) {
      const x = cellIndex % nx, y = Math.floor(cellIndex / nx) % ny, z = Math.floor(cellIndex / (nx * ny));
      for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const xx = x + dx, yy = y + dy, zz = z + dz;
        if (xx < 1 || yy < 1 || zz < 1 || xx >= nx - 1 || yy >= ny - 1 || zz >= nz - 1) continue;
        mask[idOf(nx, ny, xx, yy, zz)] = 1;
      }
      cellIndex = parent[cellIndex];
      guard += 1;
    }
  }
  keepLargest(mask, field);
}

function restoreBase(mask: Uint8Array, original: Uint8Array, field: Field, minY: number) {
  const { nx, ny, nz, oy, cell } = field;
  const { label, sizes } = labelMask(mask, field);
  let main = 0;
  for (let i = 1; i < sizes.length; i += 1) if (sizes[i] > sizes[main]) main = i;
  let openedMin = Infinity;
  if (sizes.length) {
    for (let i = 0; i < mask.length; i += 1) {
      if (label[i] !== main) continue;
      const y = Math.floor(i / nx) % ny;
      const wy = oy + y * cell;
      if (wy < openedMin) openedMin = wy;
    }
  }
  if (openedMin <= minY + 0.4) return;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    let lo = Infinity, hi = -Infinity, maskLo = Infinity;
    for (let y = 0; y < ny; y += 1) {
      const i = idOf(nx, ny, x, y, z);
      const wy = oy + y * cell;
      if (original[i]) { if (wy < lo) lo = wy; if (wy > hi) hi = wy; }
      if (label[i] === main && wy < maskLo) maskLo = wy;
    }
    if (!Number.isFinite(lo) || hi - lo < 4 || lo > minY + 1) continue;
    if (maskLo <= lo + 0.6) continue;
    for (let y = 0; y < ny; y += 1) {
      const wy = oy + y * cell;
      const i = idOf(nx, ny, x, y, z);
      if (!original[i] || mask[i]) continue;
      if (wy >= lo - 0.01 && wy <= maskLo + cell) mask[i] = 1;
    }
  }
}

function surfaceNets(field: Field, sdf: Float32Array, iso: number): Mesh {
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
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vertOf[idOf(nx, ny, x, y, z)];
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x + 1, y, z) < 0)) continue;
    quad(at(x, y - 1, z - 1), at(x, y, z - 1), at(x, y, z), at(x, y - 1, z), x, y, z);
  }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y + 1, z) < 0)) continue;
    quad(at(x - 1, y, z - 1), at(x, y, z - 1), at(x, y, z), at(x - 1, y, z), x, y, z);
  }
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y, z + 1) < 0)) continue;
    quad(at(x - 1, y - 1, z), at(x, y - 1, z), at(x, y, z), at(x - 1, y, z), x, y, z);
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

function taubinPasses(mesh: Mesh, iterations: number, pin: Float32Array | null) {
  const src = mesh.positions;
  const count = src.length / 3;
  const { off, nbr } = adjacency(mesh);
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
      const w = pin ? pin[v] : 0;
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

function pinBottom(mesh: Mesh, minY: number) {
  const pin = new Float32Array(mesh.positions.length / 3);
  const p = mesh.positions;
  for (let i = 0; i < pin.length; i += 1) {
    const y = p[i * 3 + 1];
    if (y <= minY + 0.8) pin[i] = 1;
    else if (y < minY + 2.4) pin[i] = (minY + 2.4 - y) / 1.6;
  }
  return pin;
}

function armColumns(solid: Uint8Array, field: Field) {
  const { nx, ny, nz, cell } = field;
  const columns = new Uint8Array(nx * nz);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    for (let y = 0; y < ny; y += 1) if (solid[idOf(nx, ny, x, y, z)]) { columns[x + nx * z] = 1; break; }
  }
  const outside = new Uint8Array(columns.length);
  for (let i = 0; i < columns.length; i += 1) outside[i] = columns[i] ? 0 : 1;
  const dist = edtPlan(outside, nx, nz);
  const radius = Math.round(5 / cell);
  const core = new Uint8Array(columns.length);
  for (let i = 0; i < columns.length; i += 1) if (columns[i] && dist[i] >= radius * radius) core[i] = 1;
  const seen = new Int32Array(columns.length).fill(-1);
  const arm = new Uint8Array(columns.length);
  const stamp = (x: number, z: number, bag: number[]) => {
    if (x < 0 || z < 0 || x >= nx || z >= nz) return;
    const i = x + nx * z;
    if (seen[i] !== -1 || !columns[i] || core[i]) return;
    seen[i] = 1;
    bag.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!columns[x + nx * z] || core[x + nx * z] || seen[x + nx * z] !== -1) continue;
    const bag: number[] = [];
    stamp(x, z, bag);
    let minX = x, maxX = x, minZ = z, maxZ = z;
    for (let q = 0; q < bag.length; q += 1) {
      const i = bag[q], xx = i % nx, zz = Math.floor(i / nx);
      if (xx < minX) minX = xx; if (xx > maxX) maxX = xx;
      if (zz < minZ) minZ = zz; if (zz > maxZ) maxZ = zz;
      stamp(xx + 1, zz, bag); stamp(xx - 1, zz, bag); stamp(xx, zz + 1, bag); stamp(xx, zz - 1, bag);
    }
    const span = Math.max(maxX - minX, maxZ - minZ) * cell;
    if (span < 8) continue;
    for (const i of bag) arm[i] = 1;
  }
  const reach = new Int16Array(arm.length).fill(9999);
  const seeds: number[] = [];
  for (let i = 0; i < arm.length; i += 1) if (arm[i]) { reach[i] = 0; seeds.push(i); }
  for (let q = 0; q < seeds.length; q += 1) {
    const i = seeds[q], x = i % nx, z = Math.floor(i / nx);
    if (reach[i] >= 8) continue;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      const j = xx + nx * zz;
      if (reach[j] <= reach[i] + 1) continue;
      reach[j] = reach[i] + 1;
      seeds.push(j);
    }
  }
  let arms = 0;
  for (let i = 0; i < arm.length; i += 1) if (arm[i]) arms += 1;
  return { reach, arms };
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

function pointTri(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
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

function faceBuckets(mesh: Mesh, size: number) {
  const buckets = new Map<string, number[]>();
  const sp = mesh.positions, ix = mesh.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const key = `${Math.floor((sp[a] + sp[b] + sp[c]) / (3 * size))},${Math.floor((sp[a + 1] + sp[b + 1] + sp[c + 1]) / (3 * size))},${Math.floor((sp[a + 2] + sp[b + 2] + sp[c + 2]) / (3 * size))}`;
    const list = buckets.get(key);
    if (list) list.push(t); else buckets.set(key, [t]);
  }
  return buckets;
}

function closestPoint(mesh: Mesh, buckets: Map<string, number[]>, x: number, y: number, z: number, size = 4) {
  const sp = mesh.positions, ix = mesh.indices;
  const sx = Math.floor(x / size), sy = Math.floor(y / size), sz = Math.floor(z / size);
  let bestD = 48;
  let bx = x, by = y, bz = z;
  const scan = (rad: number) => {
    for (let dz = -rad; dz <= rad; dz += 1) for (let dy = -rad; dy <= rad; dy += 1) for (let dx = -rad; dx <= rad; dx += 1) {
      if (rad > 1 && Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) < rad) continue;
      const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
      if (!list) continue;
      for (const t of list) {
        const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
        const hit = pointTri(x, y, z, sp[a], sp[a + 1], sp[a + 2], sp[b], sp[b + 1], sp[b + 2], sp[c], sp[c + 1], sp[c + 2]);
        if (hit.d < bestD) { bestD = hit.d; bx = hit.x; by = hit.y; bz = hit.z; }
      }
    }
  };
  scan(1);
  if (bestD > 1) scan(2);
  return { d: bestD, x: bx, y: by, z: bz };
}

function vertexNormals(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const count = p.length / 3;
  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const nz = new Float32Array(count);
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
  const weight = new Float64Array(nx * ny * nz);
  const drift = new Float64Array(nx * ny * nz);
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
  const sigma = 3 / cell;
  const kernel = gaussianKernel(sigma);
  const k0 = (kernel.length - 1) >> 1;
  const radius = k0;
  const blur = (src: Float64Array) => {
    const pass = (input: Float64Array, axis: 0 | 1 | 2) => {
      const next = new Float64Array(input.length);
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
          const lo = Math.max(0, t - radius);
          const hi = Math.min(n - 1, t + radius);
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
  const sample = (grid: Float64Array, x: number, y: number, z: number) => {
    const ix = Math.max(0, Math.min(nx - 1, Math.round((x - ox) / cell)));
    const iy = Math.max(0, Math.min(ny - 1, Math.round((y - oy) / cell)));
    const iz = Math.max(0, Math.min(nz - 1, Math.round((z - oz) / cell)));
    return grid[at(ix, iy, iz)];
  };
  for (let v = 0; v < count; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const w = sample(wBlur, x, y, z);
    if (w < 1e-4) continue;
    const signed = sample(dBlur, x, y, z) / w;
    const nl = Math.hypot(normals.nx[v], normals.ny[v], normals.nz[v]) || 1;
    let pull = 0;
    if (signed > MOVE_LIMIT) pull = -(signed - MOVE_LIMIT);
    else if (signed < -MOVE_LIMIT) pull = -signed - MOVE_LIMIT;
    if (Math.abs(pull) < 0.02) continue;
    pull = Math.max(-2, Math.min(2, pull));
    p[v * 3] = x + (normals.nx[v] / nl) * pull;
    p[v * 3 + 1] = y + (normals.ny[v] / nl) * pull;
    p[v * 3 + 2] = z + (normals.nz[v] / nl) * pull;
  }
}

function pullTail(mesh: Mesh, source: Mesh, field: Field, sharp: Float32Array) {
  const buckets = faceBuckets(source, 4);
  const p = mesh.positions;
  const count = p.length / 3;
  for (let v = 0; v < count; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    if (Math.abs(sampleSdf(field, sharp, x, y, z)) <= MOVE_LIMIT * 0.65) continue;
    const hit = closestPoint(source, buckets, x, y, z);
    if (hit.d <= MOVE_LIMIT || hit.d > 8) continue;
    const scale = MOVE_LIMIT / hit.d;
    p[v * 3] = hit.x + (x - hit.x) * scale;
    p[v * 3 + 1] = hit.y + (y - hit.y) * scale;
    p[v * 3 + 2] = hit.z + (z - hit.z) * scale;
  }
}

function scaleAbout(mesh: Mesh, target: number, minY: number, limit: number) {
  const volume = meshVolume(mesh);
  if (!volume || Math.abs(volume - target) / target <= limit) return;
  const scale = Math.cbrt(target / volume);
  const maxScale = limit === 0.03 ? 1.02 : 1.16;
  const minScale = limit === 0.03 ? 0.98 : 0.84;
  if (scale < minScale || scale > maxScale) return;
  const c = center(mesh);
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    p[i] = c.x + (p[i] - c.x) * scale;
    p[i + 1] = minY + (p[i + 1] - minY) * scale;
    p[i + 2] = c.z + (p[i + 2] - c.z) * scale;
  }
}

function anchorScale(mesh: Mesh, target: number, minY: number) {
  const volume = meshVolume(mesh);
  if (!volume) return;
  const gap = Math.abs(volume - target) / target;
  if (gap <= 0.03) return;
  const scale = Math.cbrt(target / volume);
  if (scale < 0.98 || scale > 1.02) return;
  const c = center(mesh);
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    p[i] = c.x + (p[i] - c.x) * scale;
    p[i + 1] = minY + (p[i + 1] - minY) * scale;
    p[i + 2] = c.z + (p[i + 2] - c.z) * scale;
  }
}

function maxMove(source: Mesh, result: Mesh) {
  const buckets = faceBuckets(source, 4);
  const p = result.positions;
  const step = Math.max(1, Math.floor(p.length / 3 / 4000));
  let max = 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < p.length; i += step * 3) {
    const hit = closestPoint(source, buckets, p[i], p[i + 1], p[i + 2]);
    if (hit.d < 40) { if (hit.d > max) max = hit.d; sum += hit.d; n += 1; }
  }
  return { max, mean: n ? sum / n : 0 };
}

function finishMesh(mesh: Mesh) {
  let out = largestMesh(weld(capHoles(mesh)));
  out = outward(out);
  const census = edgeCensus(out);
  return { mesh: out, ...census, components: componentsOf(out).length };
}

function closeOpen(mesh: Mesh) {
  const box = bounds(mesh);
  const grid = occupy(mesh, CELL_MORPH, CLOSE_FT + CELL_MORPH * 3);
  let closed = closeMask(grid.solid, grid, CLOSE_FT);
  clipHeight(closed, grid, box.minY, box.maxY);
  let radius = OPEN_FT;
  let opened = openMask(closed, grid, radius);
  let openedCount = sumBits(opened);
  const solidCount = sumBits(grid.solid);
  while (openedCount < solidCount * 0.45 && radius > 0.3) {
    radius = Math.round((radius - 0.25) * 100) / 100;
    opened = openMask(closed, grid, radius);
    openedCount = sumBits(opened);
  }
  if (openedCount < 30) opened = closed;
  clipHeight(opened, grid, box.minY, box.maxY);
  restoreBase(opened, grid.solid, grid, box.minY);
  keepLargest(opened, grid);
  bridgeGaps(opened, grid);
  clipHeight(opened, grid, box.minY, box.maxY);
  const sdf = sdfOf(opened, grid);
  const target = meshVolume(mesh);
  let best: Mesh | null = null;
  let bestGap = Infinity;
  let low = -2.2;
  let high = 0.8;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const iso = (low + high) / 2;
    let trial = surfaceNets(grid, sdf, iso);
    if (!trial.indices.length) { low = iso; continue; }
    trial = outward(largestMesh(weld(trial)));
    const volume = meshVolume(trial);
    const gap = target > 0 ? Math.abs(volume - target) / target : 0;
    const yOk = Math.abs(bounds(trial).minY - box.minY) <= 0.75;
    if (gap < bestGap && (yOk || !best)) { best = trial; bestGap = gap; }
    if (volume > target) high = iso; else low = iso;
    if (gap <= 0.05 && yOk) { best = trial; break; }
  }
  if (!best) throw new Error("close/open produced an empty surface");
  scaleAbout(best, target, box.minY, 0.05);
  const floor = bounds(best).minY;
  const out = outward(largestMesh(taubinPasses(best, 8, pinBottom(best, floor))));
  return { mesh: out, openRadius: radius };
}

function polish(mesh: Mesh) {
  const box = bounds(mesh);
  const target = meshVolume(mesh);
  const grid = occupy(mesh, CELL_POLISH, SIGMA_FT * 3 + CELL_POLISH * 2);
  console.log(`    field ${grid.nx}x${grid.ny}x${grid.nz} (${((grid.nx * grid.ny * grid.nz) / 1e6).toFixed(1)}M)`);
  const field: Field = grid;
  const sharp = sdfOf(grid.solid, field);
  let sdf = blurGaussian(sharp, field, SIGMA_FT);
  const arms = armColumns(grid.solid, field);
  if (arms.arms > 0) {
    const mild = blurGaussian(sharp, field, ARM_SIGMA_FT);
    const { nx, ny } = field;
    const mixed = new Float32Array(sdf.length);
    for (let i = 0; i < sdf.length; i += 1) {
      const x = i % nx;
      const z = Math.floor(i / (nx * ny));
      const d = arms.reach[x + nx * z];
      if (d <= 0) mixed[i] = mild[i];
      else if (d < 8) mixed[i] = mild[i] * (1 - d / 8) + sdf[i] * (d / 8);
      else mixed[i] = sdf[i];
    }
    sdf = mixed;
  }
  let best: Mesh | null = null;
  let bestAny: Mesh | null = null;
  let bestScore = Infinity;
  let bestGap = Infinity;
  let lowIso = -0.6, highIso = 1.6;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const iso = (lowIso + highIso) / 2;
    let trial = surfaceNets(field, sdf, iso);
    if (!trial.indices.length) { lowIso = iso; continue; }
    trial = outward(largestMesh(weld(trial)));
    const volume = meshVolume(trial);
    const y = bounds(trial).minY;
    const gap = target > 0 ? Math.abs(volume - target) / target : 0;
    const yGap = Math.abs(y - box.minY);
    const yOk = yGap <= 0.5;
    const score = gap + (yOk ? 0 : yGap);
    if (gap < bestGap) { bestAny = trial; bestGap = gap; }
    if (yOk && score < bestScore) { best = trial; bestScore = score; }
    if (volume > target) highIso = iso; else lowIso = iso;
    if (gap <= 0.03 && yOk) { best = trial; break; }
  }
  if (!best) best = bestAny;
  if (!best) throw new Error("no surface within the height band");
  const floor = bounds(best).minY;
  let meshOut = outward(taubinPasses(best, 24, pinBottom(best, floor)));
  limitDrift(meshOut, field, sharp);
  anchorScale(meshOut, target, bounds(meshOut).minY);
  limitDrift(meshOut, field, sharp);
  const landed = bounds(meshOut).minY;
  const floorLimit = box.minY - 0.4;
  const ceilLimit = box.minY + 0.4;
  const dy = landed < floorLimit ? floorLimit - landed : landed > ceilLimit ? ceilLimit - landed : 0;
  if (dy !== 0 && Math.abs(dy) <= 0.5) {
    const pos = meshOut.positions;
    for (let i = 1; i < pos.length; i += 3) pos[i] += dy;
  }
  pullTail(meshOut, mesh, field, sharp);
  const farBuckets = faceBuckets(mesh, 4);
  const pos = meshOut.positions;
  for (let v = 0; v < pos.length / 3; v += 1) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (Math.abs(sampleSdf(field, sharp, x, y, z)) <= MOVE_LIMIT) continue;
    const hit = closestPoint(mesh, farBuckets, x, y, z);
    if (hit.d <= MOVE_LIMIT || hit.d > 6) continue;
    const scale = MOVE_LIMIT / hit.d;
    pos[v * 3] = hit.x + (x - hit.x) * scale;
    pos[v * 3 + 1] = hit.y + (y - hit.y) * scale;
    pos[v * 3 + 2] = hit.z + (z - hit.z) * scale;
  }
  meshOut = outward(largestMesh(capHoles(meshOut)));
  const volume = meshVolume(meshOut);
  const gap = target > 0 ? Math.abs(volume - target) / target : 0;
  const move = maxMove(mesh, meshOut);
  return { mesh: meshOut, volume, gap, move, arms: arms.arms > 0 };
}

async function saveMesh(file: string, mesh: Mesh) {
  const part = `${file}.part`;
  await writeObj(part, mesh);
  renameSync(part, file);
}

function smin(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * h * k) / 6;
}

function gapAndPatch(a: Mesh, b: Mesh) {
  const cell = 0.5;
  const box = bounds(b);
  const pb = b.positions;
  const hash = new Map<string, number[]>();
  for (let v = 0; v < pb.length / 3; v += 1) {
    const key = `${Math.floor(pb[v * 3] / cell)},${Math.floor(pb[v * 3 + 1] / cell)},${Math.floor(pb[v * 3 + 2] / cell)}`;
    const list = hash.get(key);
    if (list) list.push(v); else hash.set(key, [v]);
  }
  const p = a.positions;
  const ix = a.indices;
  const points: { x: number; y: number; z: number }[] = [];
  const seen = new Uint8Array(p.length / 3);
  let gap = Infinity;
  const near = (x: number, y: number, z: number) => x >= box.minX - 0.9 && x <= box.maxX + 0.9 && y >= box.minY - 0.9 && y <= box.maxY + 0.9 && z >= box.minZ - 0.9 && z <= box.maxZ + 0.9;
  const consider = (x: number, y: number, z: number) => {
    if (!near(x, y, z)) return Infinity;
    const x0 = Math.floor(x / cell), y0 = Math.floor(y / cell), z0 = Math.floor(z / cell);
    let local = Infinity;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = hash.get(`${x0 + dx},${y0 + dy},${z0 + dz}`);
      if (!list) continue;
      for (const v of list) {
        const d = Math.hypot(x - pb[v * 3], y - pb[v * 3 + 1], z - pb[v * 3 + 2]);
        if (d < local) local = d;
      }
    }
    if (local < gap) gap = local;
    if (local <= TOUCH_FT) points.push({ x, y, z });
    return local;
  };
  const unsure: { x: number; y: number; z: number }[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const a0 = ix[t], b0 = ix[t + 1], c0 = ix[t + 2];
    const ax = p[a0 * 3], ay = p[a0 * 3 + 1], az = p[a0 * 3 + 2];
    const bx = p[b0 * 3], by = p[b0 * 3 + 1], bz = p[b0 * 3 + 2];
    const cx = p[c0 * 3], cy = p[c0 * 3 + 1], cz = p[c0 * 3 + 2];
    if (!near(ax, ay, az) && !near(bx, by, bz) && !near(cx, cy, cz)) continue;
    const take = (id: number, x: number, y: number, z: number) => {
      if (id >= 0 && seen[id]) return;
      if (id >= 0) seen[id] = 1;
      const d = consider(x, y, z);
      if (d > TOUCH_FT && d <= 0.9) unsure.push({ x, y, z });
    };
    take(a0, ax, ay, az); take(b0, bx, by, bz); take(c0, cx, cy, cz);
  }
  if (gap > TOUCH_FT && unsure.length) {
    const buckets = faceBuckets(b, 4);
    const step = Math.max(1, Math.floor(unsure.length / 800));
    for (let i = 0; i < unsure.length; i += step) {
      const point = unsure[i];
      const hit = closestPoint(b, buckets, point.x, point.y, point.z);
      if (hit.d < gap) gap = hit.d;
      if (hit.d <= TOUCH_FT) points.push(point);
    }
  }
  return { gap, points };
}

function patchMetrics(points: { x: number; y: number; z: number }[]) {
  const n = points.length || 1;
  let cx = 0, cy = 0, cz = 0;
  for (const p of points) { cx += p.x; cy += p.y; cz += p.z; }
  cx /= n; cy /= n; cz /= n;
  let minY = Infinity, maxY = -Infinity;
  let cxx = 0, czz = 0, cxz = 0;
  for (const p of points) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    const x = p.x - cx, z = p.z - cz;
    cxx += x * x; czz += z * z; cxz += x * z;
  }
  const theta = 0.5 * Math.atan2(2 * cxz, cxx - czz);
  const c = Math.cos(theta), s = Math.sin(theta);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const p of points) {
    const x = p.x - cx, z = p.z - cz;
    const u = x * c + z * s;
    const v = -x * s + z * c;
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    x: round(cx),
    y: round(cy),
    z: round(cz),
    widthFt: round(Math.max(maxU - minU, maxV - minV)),
    heightFt: round(Math.max(0, maxY - minY)),
  };
}

function fuseGroup(members: { id: string; mesh: Mesh }[]) {
  const boxes = members.map((member) => bounds(member.mesh));
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const box of boxes) {
    minX = Math.min(minX, box.minX); minY = Math.min(minY, box.minY); minZ = Math.min(minZ, box.minZ);
    maxX = Math.max(maxX, box.maxX); maxY = Math.max(maxY, box.maxY); maxZ = Math.max(maxZ, box.maxZ);
  }
  const pad = BLEND_FT + 1;
  const spanX = maxX - minX + pad * 2, spanY = maxY - minY + pad * 2, spanZ = maxZ - minZ + pad * 2;
  let cell = CELL_POLISH;
  if ((spanX / cell) * (spanY / cell) * (spanZ / cell) > 24_000_000) cell = 0.5;
  const fake: Mesh = {
    positions: Float32Array.from([minX, minY, minZ, maxX, maxY, maxZ]),
    indices: new Uint32Array(),
  };
  const box = bounds(fake);
  const ox = Math.floor((box.minX - pad) / cell) * cell;
  const oy = Math.floor((box.minY - pad) / cell) * cell;
  const oz = Math.floor((box.minZ - pad) / cell) * cell;
  const nx = Math.ceil((box.maxX + pad - ox) / cell) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / cell) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / cell) + 1;
  if (nx * ny * nz > 48_000_000) throw new Error(`Connect grid ${nx}x${ny}x${nz} is too large`);
  console.log(`    fuse ${members.map((member) => member.id).join(" + ")} on ${cell} ft, ${nx}x${ny}x${nz}`);
  const field: Field = { ox, oy, oz, nx, ny, nz, cell };
  const sdfs = members.map((member) => sdfOf(fillSolid(member.mesh, field), field));
  const hard = Float32Array.from(sdfs[0]);
  const blended = Float32Array.from(sdfs[0]);
  for (let s = 1; s < sdfs.length; s += 1) {
    const next = sdfs[s];
    for (let i = 0; i < hard.length; i += 1) {
      hard[i] = Math.min(hard[i], next[i]);
      blended[i] = smin(blended[i], next[i], BLEND_FT);
    }
  }
  const seeds = new Uint8Array(hard.length);
  for (let a = 0; a < sdfs.length; a += 1) for (let b = a + 1; b < sdfs.length; b += 1) {
    const da = sdfs[a], db = sdfs[b];
    for (let i = 0; i < seeds.length; i += 1) {
      if (da[i] <= TOUCH_FT && db[i] <= TOUCH_FT && da[i] >= -0.4 && db[i] >= -0.4 && da[i] + db[i] <= TOUCH_FT + 0.05) seeds[i] = 1;
    }
  }
  const seedDist = edt(seeds, nx, ny, nz);
  const mixed = new Float32Array(hard.length);
  const blendCells = BLEND_FT / cell;
  for (let i = 0; i < mixed.length; i += 1) {
    const d = Math.sqrt(Math.max(0, seedDist[i]));
    if (!seeds[i] && d >= blendCells) mixed[i] = hard[i];
    else if (d <= blendCells * 0.35) mixed[i] = blended[i];
    else {
      const t = Math.min(1, (d - blendCells * 0.35) / (blendCells * 0.65));
      const w = t * t * (3 - 2 * t);
      mixed[i] = blended[i] * (1 - w) + hard[i] * w;
    }
  }
  let mesh = surfaceNets(field, mixed, 0);
  if (!mesh.indices.length) throw new Error("smooth-union produced an empty surface");
  mesh = outward(largestMesh(weld(mesh)));
  const buckets = members.map((member) => faceBuckets(member.mesh, 4));
  const pos = mesh.positions;
  const pin = new Float32Array(pos.length / 3);
  for (let v = 0; v < pin.length; v += 1) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const gx = Math.max(0, Math.min(nx - 1, Math.round((x - ox) / cell)));
    const gy = Math.max(0, Math.min(ny - 1, Math.round((y - oy) / cell)));
    const gz = Math.max(0, Math.min(nz - 1, Math.round((z - oz) / cell)));
    const d = Math.sqrt(Math.max(0, seedDist[idOf(nx, ny, gx, gy, gz)])) * cell;
    if (d >= BLEND_FT * 0.65) {
      let owner = 0, best = Infinity;
      for (let s = 0; s < sdfs.length; s += 1) {
        const value = sampleSdf(field, sdfs[s], x, y, z);
        if (value < best) { best = value; owner = s; }
      }
      const hit = closestPoint(members[owner].mesh, buckets[owner], x, y, z);
      if (hit.d < 3) {
        const t = d >= BLEND_FT ? 1 : (d - BLEND_FT * 0.65) / (BLEND_FT * 0.35);
        const w = t * t * (3 - 2 * t);
        pos[v * 3] = x * (1 - w) + hit.x * w;
        pos[v * 3 + 1] = y * (1 - w) + hit.y * w;
        pos[v * 3 + 2] = z * (1 - w) + hit.z * w;
      }
      pin[v] = 1;
    } else if (d > BLEND_FT * 0.35) {
      pin[v] = (d - BLEND_FT * 0.35) / (BLEND_FT * 0.3);
    }
  }
  mesh = outward(taubinPasses(mesh, 6, pin));
  return finishMesh(mesh).mesh;
}

async function main() {
  mkdirSync(clusterDir, { recursive: true });
  mkdirSync(smoothDir, { recursive: true });
  const def = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "lab", "chunk-3-definition.json"), "utf8")) as Def;
  const ids = def.clusters.map((cluster) => cluster.id);
  const started = Date.now();
  const clusterRows: { id: string; volume: number; open: number; components: number; seconds: number }[] = [];
  const clusters: Mesh[] = [];
  console.log(`clusters ${ids.length}`);
  for (const id of ids) {
    const file = join(clusterDir, `${id}.obj`);
    const t = Date.now();
    let mesh: Mesh;
    if (existsSync(file)) mesh = readObj(file);
    else {
      mesh = outward(largestMesh(solidify(loadPosedCluster(id))));
      const done = finishMesh(mesh);
      mesh = done.mesh;
      await saveMesh(file, mesh);
    }
    const census = edgeCensus(mesh);
    const row = {
      id,
      volume: Math.round(meshVolume(mesh)),
      open: census.open,
      components: componentsOf(mesh).length,
      seconds: Math.round((Date.now() - t) / 100) / 10,
    };
    clusterRows.push(row);
    clusters.push(mesh);
    console.log(`  ${id} vol ${row.volume} parts ${row.components} open ${row.open} ${row.seconds}s`);
  }
  const clustersAt = Date.now();
  await saveMesh(join(outDir, "stage-2-clusters-outward.obj"), mergeMeshes(clusters));
  console.log(`clusters stage ${(clustersAt - started) / 1000}s`);

  const smoothRows: { id: string; volume: number; gap: number; maxFt: number; open: number; components: number; arms: boolean; seconds: number }[] = [];
  const smoothMeshes: Mesh[] = [];
  const smoothStarted = Date.now();
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index];
    const file = join(smoothDir, `${id}.obj`);
    const t = Date.now();
    if (existsSync(file)) {
      const mesh = readObj(file);
      const census = edgeCensus(mesh);
      const volume = meshVolume(mesh);
      const gap = clusterRows[index].volume ? Math.abs(volume - clusterRows[index].volume) / clusterRows[index].volume : 0;
      smoothRows.push({
        id,
        volume: Math.round(volume),
        gap: Math.round(gap * 1000) / 1000,
        maxFt: 0,
        open: census.open,
        components: componentsOf(mesh).length,
        arms: false,
        seconds: Math.round((Date.now() - t) / 100) / 10,
      });
      smoothMeshes.push(mesh);
      console.log(`  reuse ${id}`);
      continue;
    }
    console.log(`smooth ${id}`);
    const morph = closeOpen(clusters[index]);
    const polished = polish(morph.mesh);
    const done = finishMesh(polished.mesh);
    const volume = meshVolume(done.mesh);
    const gap = clusterRows[index].volume ? Math.abs(volume - clusterRows[index].volume) / clusterRows[index].volume : polished.gap;
    const row = {
      id,
      volume: Math.round(volume),
      gap: Math.round((polished.gap) * 1000) / 1000,
      maxFt: Math.round(polished.move.max * 100) / 100,
      open: done.open,
      components: done.components,
      arms: polished.arms,
      seconds: Math.round((Date.now() - t) / 100) / 10,
    };
    void gap;
    smoothRows.push(row);
    smoothMeshes.push(done.mesh);
    await saveMesh(file, done.mesh);
    console.log(`  ${id} vol ${row.volume} c5gap ${row.gap} max ${row.maxFt} parts ${row.components} open ${row.open} arms ${row.arms} ${row.seconds}s`);
  }
  const smoothAt = Date.now();
  await saveMesh(join(outDir, "stage-3-smooth.obj"), mergeMeshes(smoothMeshes));
  console.log(`smooth stage ${((smoothAt - smoothStarted) / 1000).toFixed(1)}s`);

  const boxes = smoothMeshes.map(bounds);
  const parent = ids.map((_, index) => index);
  const find = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    let x = a;
    while (parent[x] !== r) { const n = parent[x]; parent[x] = r; x = n; }
    return r;
  };
  const joints: { pair: [string, string]; gapFt: number; centre: { x: number; y: number; z: number }; widthFt: number; heightFt: number }[] = [];
  const connectStarted = Date.now();
  for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) {
    if (boxGap(boxes[i], boxes[j]) > TOUCH_FT + 0.25) continue;
    const ab = gapAndPatch(smoothMeshes[i], smoothMeshes[j]);
    const ba = gapAndPatch(smoothMeshes[j], smoothMeshes[i]);
    const gap = Math.min(ab.gap, ba.gap);
    const points = [...ab.points, ...ba.points];
    console.log(`  gap ${ids[i]} ${ids[j]} ${gap.toFixed(2)} ft (${points.length} contact samples)`);
    if (gap > TOUCH_FT || points.length < 3) continue;
    const patch = patchMetrics(points);
    joints.push({
      pair: [ids[i], ids[j]],
      gapFt: Math.round(gap * 100) / 100,
      centre: { x: patch.x, y: patch.y, z: patch.z },
      widthFt: patch.widthFt,
      heightFt: patch.heightFt,
    });
    parent[find(j)] = find(i);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ids.length; i += 1) {
    const root = find(i);
    const list = groups.get(root) ?? [];
    list.push(i);
    groups.set(root, list);
  }
  const pieces: Mesh[] = [];
  const fused: string[][] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      pieces.push(smoothMeshes[group[0]]);
      continue;
    }
    const members = group.map((index) => ({ id: ids[index], mesh: smoothMeshes[index] }));
    fused.push(members.map((member) => member.id));
    pieces.push(fuseGroup(members));
  }
  const connected = mergeMeshes(pieces);
  const connectCensus = edgeCensus(connected);
  const connectParts = componentsOf(connected);
  await saveMesh(join(outDir, "stage-4-connect.obj"), connected);
  const connectAt = Date.now();
  const clusterVolume = clusterRows.reduce((sum, row) => sum + row.volume, 0);
  const smoothVolume = smoothRows.reduce((sum, row) => sum + row.volume, 0);
  const connectVolume = Math.round(meshVolume(connected));
  const report = {
    clusters: ids.length,
    fusedGroups: fused.length,
    fused,
    components: connectParts.length,
    closed: connectCensus.open === 0 && connectParts.every((part) => signedVolume(part) > 0),
    openEdges: connectCensus.open,
    volume: {
      clusters: clusterVolume,
      smooth: smoothVolume,
      connect: connectVolume,
      smoothVsClusters: clusterVolume ? Math.round((smoothVolume - clusterVolume) / clusterVolume * 1000) / 1000 : 0,
      connectVsSmooth: smoothVolume ? Math.round((connectVolume - smoothVolume) / smoothVolume * 1000) / 1000 : 0,
    },
    seconds: {
      clusters: Math.round((clustersAt - started) / 100) / 10,
      smooth: Math.round((smoothAt - smoothStarted) / 100) / 10,
      connect: Math.round((connectAt - connectStarted) / 100) / 10,
      smoothPlusConnect: Math.round((smoothAt - smoothStarted + connectAt - connectStarted) / 100) / 10,
    },
    joints: joints.length,
    clusterRows,
    smoothRows,
  };
  writeFileSync(join(outDir, "connect-joints.json"), JSON.stringify({
    touchFt: TOUCH_FT,
    blendFt: BLEND_FT,
    joints: joints.map((joint) => ({
      pair: joint.pair,
      centre: joint.centre,
      widthFt: joint.widthFt,
      heightFt: joint.heightFt,
      gapFt: joint.gapFt,
    })),
  }, null, 2));
  writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

export {
  closeOpen,
  occupy,
  sdfOf,
  blurGaussian,
  armColumns,
  surfaceNets,
  taubinPasses,
  pinBottom,
  anchorScale,
  weld,
  edgeCensus,
  componentsOf,
  outward,
  bounds,
  gapAndPatch,
  patchMetrics,
  sampleSdf,
  smin,
  edt,
  capHoles,
  largestMesh,
  signedVolume,
  faceBuckets,
  closestPoint,
  maxMove,
};

const invoked = process.argv[1]?.replaceAll("\\", "/").includes("chunk-3-v4-build");
if (invoked) {
  void main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
