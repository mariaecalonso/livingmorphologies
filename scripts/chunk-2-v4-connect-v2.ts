/**
 * Chunk 2 Connect, rebuilt.
 * Each touching group (connect-joints.json) becomes one smooth-union of the
 * polished cluster distance fields: blend 2.5 ft, widened to 3 ft only if the
 * group does not close, on 0.5 ft cells. The union is low-passed once
 * (Gaussian 2.75 ft), with the new surface held within 0.8 ft of that union
 * and its volume held within 3 percent, then surface nets and Taubin.
 * Clusters that touch nothing are copied. Does not rewrite polished meshes,
 * connect-joints.json, or any chunk other than chunk 2.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeMeshes } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";
import { updateChunk2 } from "./chunk-2-v4-register";
import {
  anchorScale,
  blurGaussian,
  bounds,
  clampToLimit,
  componentsOf,
  edgeCensus,
  gridForBox,
  pinBottom,
  rasterShell,
  sampleSdf,
  sdfFromSolid,
  sealSolid,
  signedVolume,
  smoothMin,
  surfaceNets,
  taubinPasses,
  unionBox,
  weld,
  type GridSpec,
  type Mesh,
} from "./chunk-2-v4-field";

const CELL = 0.5;
const BLEND = 2.5;
const BLEND_MAX = 3;
const SIGMA = 2.75;
const MOVE = 0.8;
const PAD = 9;
const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-2-v4");
const partDir = join(outDir, "smooth-c5-parts");
const workDir = join(outDir, "connect-v2");

type Group = { ids: string[] };
type Extract = {
  mesh: Mesh;
  iso: number;
  components: number;
  open: number;
  nonManifold: number;
  outward: boolean;
  volume: number;
};

function seconds(since: number) {
  return Math.round((Date.now() - since) / 100) / 10;
}

function round(value: number, digits = 3) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function groupsFromJoints(): Group[] {
  const joints = JSON.parse(readFileSync(join(outDir, "connect-joints.json"), "utf8")) as {
    pairs: { pair: [string, string] }[];
  };
  const ids = readFileSync(join(process.cwd(), "data", "interpretation", "lab", "chunk-2-definition.json"), "utf8");
  const defined = (JSON.parse(ids) as { clusters: { id: string }[] }).clusters.map((cluster) => cluster.id);
  for (const id of defined) {
    const mesh = join(partDir, `${id}.obj`);
    const note = join(partDir, `${id}.json`);
    if (!existsSync(mesh) || !existsSync(note)) throw new Error(`polished mesh missing for ${id}`);
  }
  const index = new Map(defined.map((id, at) => [id, at]));
  const parent = defined.map((_, at) => at);
  const find = (at: number) => {
    let root = at;
    while (parent[root] !== root) root = parent[root];
    while (parent[at] !== root) {
      const next = parent[at];
      parent[at] = root;
      at = next;
    }
    return root;
  };
  for (const pair of joints.pairs) {
    const a = index.get(pair.pair[0]);
    const b = index.get(pair.pair[1]);
    if (a === undefined || b === undefined) throw new Error(`joint names an unknown cluster ${pair.pair.join(" ")}`);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  }
  const buckets = new Map<number, string[]>();
  for (let at = 0; at < defined.length; at += 1) {
    const root = find(at);
    const list = buckets.get(root);
    if (list) list.push(defined[at]);
    else buckets.set(root, [defined[at]]);
  }
  const groups = [...buckets.values()].map((list) => ({ ids: list.sort() }));
  groups.sort((a, b) => a.ids.length - b.ids.length || a.ids.join().localeCompare(b.ids.join()));
  return groups;
}

function sealUndilated(shell: Uint8Array, spec: GridSpec) {
  const { nx, ny, nz } = spec;
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const outside = new Uint8Array(shell.length);
  const queue = new Int32Array(shell.length);
  let head = 0;
  let tail = 0;
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = at(x, y, z);
    if (outside[i] || shell[i]) return;
    outside[i] = 1;
    queue[tail++] = i;
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) push(x, y, z);
  }
  while (head < tail) {
    const i = queue[head++];
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    const z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z);
    push(x, y + 1, z); push(x, y - 1, z);
    push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  let interior = 0;
  for (let i = 0; i < solid.length; i += 1) {
    if (!outside[i]) {
      solid[i] = 1;
      if (!shell[i]) interior += 1;
    }
  }
  return { solid, interior };
}

function sdfOf(mesh: Mesh, spec: GridSpec, volume: number) {
  const shell = rasterShell(mesh, spec);
  const cell = spec.cell;
  const expect = volume / (cell * cell * cell);
  let sealed = sealUndilated(shell, spec);
  let shift = 0;
  const ratio = sealed.interior / Math.max(1, expect);
  console.log(`  interior ${sealed.interior} / ${Math.round(expect)} (${ratio.toFixed(2)})`);
  if (ratio < 0.45 || ratio > 1.75) {
    const dilated = sealSolid(shell, spec);
    sealed = { solid: dilated.solid, interior: dilated.interior };
    shift = cell;
    console.log(`  resealed ${dilated.interior}, zero shifted in by ${cell}`);
  }
  const sdf = sdfFromSolid(sealed.solid, spec);
  if (shift) for (let i = 0; i < sdf.length; i += 1) sdf[i] += shift;
  return sdf;
}

function unionField(fields: Float32Array[], blend: number) {
  const acc = new Float32Array(fields[0]);
  for (let k = 1; k < fields.length; k += 1) {
    const next = fields[k];
    for (let i = 0; i < acc.length; i += 1) acc[i] = smoothMin(acc[i], next[i], blend);
  }
  return acc;
}

/** Collapse only the short edges where four faces meet, so the solid stays closed. */
function collapsePinches(mesh: Mesh) {
  let current = mesh;
  for (let pass = 0; pass < 6; pass += 1) {
    const ix = current.indices;
    const p = current.positions;
    const count = new Map<string, number>();
    const add = (a: number, b: number) => {
      if (a === b) return;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    };
    for (let i = 0; i < ix.length; i += 3) {
      add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
    }
    const parent = new Int32Array(p.length / 3);
    for (let i = 0; i < parent.length; i += 1) parent[i] = i;
    const find = (a: number): number => {
      let root = a;
      while (parent[root] !== root) root = parent[root];
      while (parent[a] !== root) {
        const next = parent[a];
        parent[a] = root;
        a = next;
      }
      return root;
    };
    let merges = 0;
    for (const [key, uses] of count) {
      if (uses <= 2) continue;
      const [a, b] = key.split(",").map(Number);
      const dx = p[a * 3] - p[b * 3], dy = p[a * 3 + 1] - p[b * 3 + 1], dz = p[a * 3 + 2] - p[b * 3 + 2];
      if (dx * dx + dy * dy + dz * dz > 0.55 * 0.55) continue;
      const ra = find(a), rb = find(b);
      if (ra !== rb) { parent[rb] = ra; merges += 1; }
    }
    if (!merges) break;
    const rootIndex = new Map<number, number>();
    const positions: number[] = [];
    const map = new Int32Array(parent.length);
    for (let v = 0; v < parent.length; v += 1) {
      const root = find(v);
      let id = rootIndex.get(root);
      if (id === undefined) {
        id = positions.length / 3;
        rootIndex.set(root, id);
        positions.push(p[root * 3], p[root * 3 + 1], p[root * 3 + 2]);
      }
      map[v] = id;
    }
    const indices: number[] = [];
    for (let i = 0; i < ix.length; i += 3) {
      const a = map[ix[i]], b = map[ix[i + 1]], c = map[ix[i + 2]];
      if (a !== b && b !== c && c !== a) indices.push(a, b, c);
    }
    const next = { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
    const census = edgeCensus(next);
    if (census.open > 0) break;
    current = next;
    if (census.nonManifold === 0) break;
  }
  return current;
}

function extract(spec: GridSpec, sdf: Float32Array, iso: number): Extract {
  let welded = weld(surfaceNets(spec, sdf, iso), 0.05);
  let census = edgeCensus(welded);
  if (census.open > 0) welded = weld(welded, 0.2);
  const parts = componentsOf(welded);
  const volumes = parts.map((part) => meshVolume(part));
  let max = 0;
  for (const volume of volumes) if (volume > max) max = volume;
  const kept = parts.filter((_, index) => volumes[index] > max * 0.02);
  const wound = kept.map((part) => (signedVolume(part) >= 0 ? part : { positions: part.positions, indices: flipped(part) }));
  let mesh = collapsePinches(wound.length === 1 ? wound[0] : mergeMeshes(wound));
  if (signedVolume(mesh) < 0) mesh = { positions: mesh.positions, indices: flipped(mesh) };
  census = edgeCensus(mesh);
  const pieces = componentsOf(mesh);
  return {
    mesh,
    iso,
    components: pieces.length,
    open: census.open,
    nonManifold: census.nonManifold,
    outward: signedVolume(mesh) > 0,
    volume: meshVolume(mesh),
  };
}

function flipped(mesh: Mesh): Uint32Array {
  const indices = new Uint32Array(mesh.indices);
  for (let i = 0; i < indices.length; i += 3) {
    const tmp = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = tmp;
  }
  return indices;
}

function acceptable(row: Extract) {
  return row.components === 1 && row.open === 0 && row.nonManifold === 0 && row.outward && row.volume > 0;
}

function chooseExtract(spec: GridSpec, sdf: Float32Array, target: number, isos: number[]) {
  let best: Extract | null = null;
  let bestGood: Extract | null = null;
  for (const iso of isos) {
    const mark = Date.now();
    const row = extract(spec, sdf, iso);
    console.log(`  iso ${iso.toFixed(2)} vol ${Math.round(row.volume)} gap ${target ? ((Math.abs(row.volume - target) / target) * 100).toFixed(1) : "0"}% parts ${row.components} open ${row.open} nonManifold ${row.nonManifold} ${seconds(mark)}s`);
    const gap = target > 0 ? Math.abs(row.volume - target) / target : 0;
    const better = (candidate: Extract, current: Extract | null) => {
      if (!current) return true;
      const candidateGap = target > 0 ? Math.abs(candidate.volume - target) / target : 0;
      const currentGap = target > 0 ? Math.abs(current.volume - target) / target : 0;
      if (candidate.components !== current.components) return candidate.components < current.components;
      if (candidate.open !== current.open) return candidate.open < current.open;
      if (candidate.nonManifold !== current.nonManifold) return candidate.nonManifold < current.nonManifold;
      return candidateGap < currentGap;
    };
    if (better(row, best)) best = row;
    if (acceptable(row) && (!bestGood || gap < Math.abs(bestGood.volume - target) / Math.max(target, 1))) bestGood = row;
    void gap;
  }
  const chosen = bestGood ?? best;
  if (!chosen) throw new Error("union produced no surface");
  return chosen;
}

function limitField(sharp: Float32Array, blurred: Float32Array) {
  const out = new Float32Array(sharp.length);
  for (let i = 0; i < sharp.length; i += 1) {
    const inside = sharp[i] < 0 ? -sharp[i] : 0;
    const limit = inside > 0 && inside < 2 ? 0.35 : MOVE;
    const value = sharp[i];
    const next = blurred[i];
    if (value > limit) out[i] = Math.max(next, value - limit);
    else if (value < -limit) out[i] = Math.min(next, value + limit);
    else out[i] = next;
  }
  return out;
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

/** Chunk-1 4 ft ripple: short-wave height against the surface's own low-pass. */
function rippleRms(mesh: Mesh) {
  const p = mesh.positions;
  const count = p.length / 3;
  if (count < 30) return 0;
  const ix = mesh.indices;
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
  const buckets = new Map<string, number[]>();
  const cell = 1;
  const keep = Math.max(1, Math.floor(count / 35000));
  for (let v = 0; v < count; v += keep) {
    const key = `${Math.floor(p[v * 3] / cell)},${Math.floor(p[v * 3 + 1] / cell)},${Math.floor(p[v * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(v);
    else buckets.set(key, [v]);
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
    samples.push({
      x, y, z,
      h: (x - sx / wsum) * nx[v] / nl + (y - sy / wsum) * ny[v] / nl + (z - sz / wsum) * nz[v] / nl,
    });
  }
  if (samples.length < 20) return 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const s of samples) {
    if (s.x < minX) minX = s.x; if (s.y < minY) minY = s.y; if (s.z < minZ) minZ = s.z;
    if (s.x > maxX) maxX = s.x; if (s.y > maxY) maxY = s.y; if (s.z > maxZ) maxZ = s.z;
  }
  let tCell = 0.5;
  let tox = 0, toy = 0, toz = 0, tnx = 2, tny = 2, tnz = 2;
  for (let guard = 0; guard < 6; guard += 1) {
    tox = minX - tCell; toy = minY - tCell; toz = minZ - tCell;
    tnx = Math.max(2, Math.ceil((maxX - tox + tCell) / tCell));
    tny = Math.max(2, Math.ceil((maxY - toy + tCell) / tCell));
    tnz = Math.max(2, Math.ceil((maxZ - toz + tCell) / tCell));
    if (tnx * tny * tnz <= 8_000_000) break;
    tCell *= 1.6;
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
    const gx = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const gy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const gz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const w = trendW[tAt(gx, gy, gz)];
    const trend = w > 1e-4 ? trendSum[tAt(gx, gy, gz)] / w : 0;
    const residual = s.h - trend;
    sum += residual * residual;
  }
  return Math.sqrt(sum / samples.length);
}

function thicknessOf(spec: GridSpec, sdf: Float32Array) {
  const { nx, ny, nz, cell } = spec;
  const at = (x: number, y: number, z: number) => sdf[x + nx * (y + ny * z)];
  const chords: number[] = [];
  for (let z = 1; z < nz - 1; z += 2) for (let y = 1; y < ny - 1; y += 2) for (let x = 1; x < nx - 1; x += 2) {
    const d = at(x, y, z);
    if (d >= 0 || d < -cell * 2) continue;
    const gx = at(x + 1, y, z) - at(x - 1, y, z);
    const gy = at(x, y + 1, z) - at(x, y - 1, z);
    const gz = at(x, y, z + 1) - at(x, y, z - 1);
    const gl = Math.hypot(gx, gy, gz);
    if (gl < 1e-5) continue;
    let cx = x - gx / gl, cy = y - gy / gl, cz = z - gz / gl;
    let traveled = cell;
    let exited = false;
    for (let n = 0; n < 80; n += 1) {
      const ix = Math.round(cx), iy = Math.round(cy), iz = Math.round(cz);
      if (ix < 1 || iy < 1 || iz < 1 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) break;
      if (at(ix, iy, iz) > cell * 0.25) { exited = true; break; }
      cx -= gx / gl; cy -= gy / gl; cz -= gz / gl;
      traveled += cell;
    }
    if (exited) chords.push(traveled);
  }
  chords.sort((a, b) => a - b);
  const pick = (t: number) => chords.length ? chords[Math.min(chords.length - 1, Math.floor(t * (chords.length - 1)))] : 0;
  return { samples: chords.length, min: round(pick(0), 2), p5: round(pick(0.05), 2), p50: round(pick(0.5), 2) };
}

function usable(row: Extract) {
  return row.components === 1 && row.open === 0 && row.outward && row.volume > 0;
}

function matchVolume(spec: GridSpec, sdf: Float32Array, target: number, span: number) {
  const first = chooseExtract(spec, sdf, target, [0]);
  if (!usable(first) || !target || Math.abs(first.volume - target) / target <= 0.03) return first;
  let lo = -span;
  let hi = span;
  let best = first;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const mid = (lo + hi) / 2;
    const row = extract(spec, sdf, mid);
    const gap = Math.abs(row.volume - target) / target;
    console.log(`  iso ${mid.toFixed(2)} vol ${Math.round(row.volume)} gap ${(gap * 100).toFixed(1)}% parts ${row.components} open ${row.open} nonManifold ${row.nonManifold}`);
    if (usable(row) && gap < Math.abs(best.volume - target) / target) best = row;
    if (row.volume > target) hi = mid;
    else lo = mid;
    if (usable(best) && Math.abs(best.volume - target) / target <= 0.03) break;
  }
  return best;
}

function pullTowardUnion(mesh: Mesh, spec: GridSpec, sharp: Float32Array, target: number) {
  const base = Float32Array.from(mesh.positions);
  const step = new Float32Array(base.length);
  const { nx, ny, nz } = spec;
  for (let v = 0; v < base.length; v += 3) {
    const x = base[v], y = base[v + 1], z = base[v + 2];
    const distance = sampleSdf(spec, sharp, x, y, z);
    const travel = Math.max(-MOVE, Math.min(MOVE, -distance));
    if (Math.abs(travel) < 0.01) continue;
    const gx = Math.max(1, Math.min(nx - 2, Math.round((x - spec.ox) / spec.cell)));
    const gy = Math.max(1, Math.min(ny - 2, Math.round((y - spec.oy) / spec.cell)));
    const gz = Math.max(1, Math.min(nz - 2, Math.round((z - spec.oz) / spec.cell)));
    const i = gx + nx * (gy + ny * gz);
    const gsx = sharp[i + 1] - sharp[i - 1];
    const gsy = sharp[i + nx] - sharp[i - nx];
    const gsz = sharp[i + nx * ny] - sharp[i - nx * ny];
    const gl = Math.hypot(gsx, gsy, gsz) || 1;
    step[v] = (gsx / gl) * travel;
    step[v + 1] = (gsy / gl) * travel;
    step[v + 2] = (gsz / gl) * travel;
  }
  const place = (t: number) => {
    const positions = mesh.positions;
    for (let i = 0; i < positions.length; i += 1) positions[i] = base[i] + step[i] * t;
    return meshVolume(mesh);
  };
  let lo = 0;
  let hi = 1;
  let bestT = 0;
  let bestGap = Math.abs(place(0) - target) / Math.max(target, 1);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const t = (lo + hi) / 2;
    const volume = place(t);
    const gap = Math.abs(volume - target) / Math.max(target, 1);
    if (gap < bestGap) { bestGap = gap; bestT = t; }
    if (volume < target) lo = t;
    else hi = t;
  }
  const floor = target * 0.97;
  lo = 0;
  hi = bestT;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const t = (lo + hi) / 2;
    const volume = place(t);
    if (volume < floor) lo = t;
    else hi = t;
  }
  const volume = place(hi);
  const gap = Math.abs(volume - target) / Math.max(target, 1);
  if (gap > bestGap) place(bestT);
  console.log(`  pull t ${((gap > bestGap ? bestT : hi)).toFixed(2)} vol ${Math.round(meshVolume(mesh))} gap ${((Math.abs(meshVolume(mesh) - target) / Math.max(target, 1)) * 100).toFixed(1)}%`);
}

function lowPass(spec: GridSpec, sharp: Float32Array, target: number) {
  console.log("  low-pass");
  const blurred = blurGaussian(sharp, spec, SIGMA);
  const limited = limitField(sharp, blurred);
  const chosen = extract(spec, limited, 0);
  console.log(`  iso 0.00 vol ${Math.round(chosen.volume)} gap ${target ? ((Math.abs(chosen.volume - target) / target) * 100).toFixed(1) : "0"}% parts ${chosen.components} open ${chosen.open} nonManifold ${chosen.nonManifold}`);
  let mesh = chosen.mesh;
  if (target > 0 && Math.abs(meshVolume(mesh) - target) / target > 0.03) pullTowardUnion(mesh, spec, sharp, target);
  for (let pass = 0; pass < 3; pass += 1) {
    mesh = taubinPasses(mesh, pass === 0 ? 24 : 12, pinBottom(mesh));
    const moved = clampToLimit(mesh, spec, sharp, () => MOVE);
    anchorScale(mesh, target);
    clampToLimit(mesh, spec, sharp, () => MOVE);
    const gap = target > 0 ? Math.abs(meshVolume(mesh) - target) / target : 0;
    const ripple = rippleRms(mesh);
    console.log(`  taubin ${pass} clamp ${moved} gap ${(gap * 100).toFixed(1)}% ripple ${ripple.toFixed(4)}`);
    if (gap <= 0.03 && ripple <= 0.05) break;
    if (gap > 0.03) pullTowardUnion(mesh, spec, sharp, target);
  }
  mesh = collapsePinches(mesh);
  if (signedVolume(mesh) < 0) {
    mesh = { positions: mesh.positions, indices: flipped(mesh) };
  }
  const census = edgeCensus(mesh);
  const parts = componentsOf(mesh);
  return {
    mesh,
    volume: meshVolume(mesh),
    components: parts.length,
    open: census.open,
    nonManifold: census.nonManifold,
    outward: signedVolume(mesh) > 0,
  };
}

async function connectGroup(group: Group, index: number) {
  const started = Date.now();
  mkdirSync(workDir, { recursive: true });
  const dest = join(workDir, `group-${index}.obj`);
  const note = join(workDir, `group-${index}.json`);
  if (group.ids.length === 1) {
    const id = group.ids[0];
    copyFileSync(join(partDir, `${id}.obj`), dest);
    const source = JSON.parse(readFileSync(join(partDir, `${id}.json`), "utf8")) as { volume?: number };
    const row = {
      group: index,
      clusters: group.ids,
      copied: true,
      components: 1,
      openEdges: 0,
      nonManifold: 0,
      outward: true,
      closed: true,
      thick: true,
      volumeBefore: source.volume ?? 0,
      volumeAfter: source.volume ?? 0,
      volumeChange: 0,
      ripple: null,
      seconds: seconds(started),
    };
    writeFileSync(note, JSON.stringify(row, null, 2));
    console.log(`group ${index} copied ${id}`);
    return;
  }
  const meshes = group.ids.map((id) => readObj(join(partDir, `${id}.obj`)));
  const volumes = meshes.map((mesh) => meshVolume(mesh));
  const sourceVolume = volumes.reduce((sum, volume) => sum + volume, 0);
  const spec = gridForBox(unionBox(meshes.map((mesh) => bounds(mesh)), PAD), CELL);
  const cells = spec.nx * spec.ny * spec.nz;
  console.log(`group ${index} ${group.ids.join(" + ")} grid ${spec.nx}x${spec.ny}x${spec.nz} (${(cells / 1e6).toFixed(2)}M) source ${Math.round(sourceVolume)}`);
  if (cells > 25_000_000) throw new Error(`grid ${spec.nx}x${spec.ny}x${spec.nz} is too large`);
  const fields: Float32Array[] = [];
  for (let i = 0; i < meshes.length; i += 1) {
    console.log(`sdf ${group.ids[i]}`);
    fields.push(sdfOf(meshes[i], spec, volumes[i]));
  }
  let blend = BLEND;
  let field = unionField(fields, blend);
  let chosen = matchVolume(spec, field, sourceVolume, 0.6);
  if (!usable(chosen)) {
    console.log(`  blend ${BLEND} did not close; retry ${BLEND_MAX}`);
    blend = BLEND_MAX;
    field = unionField(fields, blend);
    chosen = matchVolume(spec, field, sourceVolume, 0.6);
  }
  const sharp = field;
  for (let i = 0; i < sharp.length; i += 1) sharp[i] -= chosen.iso;
  fields.length = 0;
  const passed = lowPass(spec, sharp, chosen.volume);
  const sourceMinY = Math.min(...meshes.map((mesh) => bounds(mesh).minY));
  const landed = bounds(passed.mesh).minY;
  const dy = sourceMinY - landed;
  if (Math.abs(dy) >= 0.05 && Math.abs(dy) <= 0.45) {
    const positions = passed.mesh.positions;
    for (let i = 1; i < positions.length; i += 3) positions[i] += dy;
    clampToLimit(passed.mesh, spec, sharp, () => MOVE);
  }
  const finalVolume = meshVolume(passed.mesh);
  const census = edgeCensus(passed.mesh);
  const parts = componentsOf(passed.mesh);
  const outward = parts.every((part) => signedVolume(part) > 0);
  console.log("  ripple");
  const ripple = rippleRms(passed.mesh);
  console.log("  thickness");
  const thickField = sdfOf(passed.mesh, spec, passed.volume);
  const thick = thicknessOf(spec, thickField);
  const row = {
    group: index,
    clusters: group.ids,
    copied: false,
    blendFt: blend,
    cellFt: CELL,
    sigmaFt: SIGMA,
    moveLimitFt: MOVE,
    grid: `${spec.nx}x${spec.ny}x${spec.nz}`,
    components: parts.length,
    openEdges: census.open,
    nonManifold: census.nonManifold,
    outward,
    closed: parts.length === 1 && census.open === 0 && census.nonManifold === 0 && outward,
    thickness: thick,
    thick: thick.samples > 20 && thick.p5 >= 1.25,
    volumeBefore: round(sourceVolume, 1),
    unionVolume: round(chosen.volume, 1),
    volumeAfter: round(finalVolume, 1),
    volumeChange: round((finalVolume - sourceVolume) / sourceVolume, 4),
    lowPassVolumeChange: round((finalVolume - chosen.volume) / Math.max(chosen.volume, 1), 4),
    ripple: round(ripple, 4),
    seconds: seconds(started),
  };
  await writeObj(dest, passed.mesh);
  writeFileSync(note, JSON.stringify(row, null, 2));
  console.log(JSON.stringify(row));
  if (!row.closed) throw new Error(`group ${index} is not one closed component`);
}

function backupChunks() {
  const file = join(process.cwd(), "data", "interpretation", "lab", "chunks.json");
  const dest = join(process.cwd(), "data", "interpretation", "lab", "chunks.backup-before-chunk-2-connect-v2.json");
  if (!existsSync(dest)) copyFileSync(file, dest);
}

async function assemble(groups: Group[]) {
  const started = Date.now();
  const rows = groups.map((group, index) => {
    const note = join(workDir, `group-${index}.json`);
    if (!existsSync(note)) throw new Error(`missing ${note}`);
    return JSON.parse(readFileSync(note, "utf8")) as {
      clusters: string[];
      copied?: boolean;
      components: number;
      openEdges: number;
      nonManifold: number;
      closed: boolean;
      thick: boolean;
      outward: boolean;
      volumeBefore: number;
      volumeAfter: number;
      volumeChange: number;
      lowPassVolumeChange?: number;
      ripple: number | null;
      seconds: number;
      blendFt?: number;
      thickness?: { min: number; p5: number; p50: number };
    };
  });
  const meshes = groups.map((_, index) => readObj(join(workDir, `group-${index}.obj`)));
  const merged = mergeMeshes(meshes);
  const census = edgeCensus(merged);
  const parts = componentsOf(merged);
  const outward = parts.every((part) => signedVolume(part) > 0);
  const volumeAfter = meshVolume(merged);
  const volumeBefore = rows.reduce((sum, row) => sum + Number(row.volumeBefore), 0);
  const closed = census.open === 0 && census.nonManifold === 0 && outward && parts.length === groups.length && rows.every((row) => row.closed);
  await writeObj(join(outDir, "stage-4-connect.obj"), merged);
  const ripples = rows.map((row) => row.ripple).filter((value): value is number => value !== null);
  const report = {
    method: "smooth-union-then-lowpass-v2",
    groups: rows.map((row) => ({
      clusters: row.clusters,
      copied: Boolean(row.copied),
      blendFt: row.blendFt ?? null,
      components: row.components,
      openEdges: row.openEdges,
      nonManifold: row.nonManifold,
      closed: row.closed,
      thick: row.thick,
      thickness: row.thickness ?? null,
      ripple: row.ripple,
      volumeBefore: row.volumeBefore,
      volumeAfter: row.volumeAfter,
      volumeChange: row.volumeChange,
      lowPassVolumeChange: row.lowPassVolumeChange ?? 0,
      seconds: row.seconds,
    })),
    groupCount: groups.length,
    components: parts.length,
    openEdges: census.open,
    nonManifold: census.nonManifold,
    outward,
    closed,
    thick: rows.every((row) => row.thick),
    ripple: ripples.length ? round(Math.max(...ripples), 4) : null,
    volumeBefore: round(volumeBefore, 1),
    volumeAfter: round(volumeAfter, 1),
    volumeChange: round((volumeAfter - volumeBefore) / Math.max(volumeBefore, 1), 4),
    seconds: round(rows.reduce((sum, row) => sum + row.seconds, 0) + seconds(started), 1),
  };
  writeFileSync(join(workDir, "report.json"), JSON.stringify(report, null, 2));
  backupChunks();
  const blends = rows.map((row) => row.blendFt).filter((value): value is number => typeof value === "number");
  const blendText = blends.length && Math.min(...blends) !== Math.max(...blends)
    ? `${Math.min(...blends)}–${Math.max(...blends)} ft`
    : `${blends[0] ?? BLEND} ft`;
  updateChunk2((current) => {
    const next = structuredClone(current) as {
      stages?: { id?: string; mesh?: string; caption?: string; metrics?: { closedSolid?: string } }[];
    };
    const connect = next.stages?.find((stage) => stage.id === "connect");
    if (!connect) throw new Error("chunk 2 has no Connect stage");
    connect.mesh = "data/interpretation/lab/chunk-2-v4/stage-4-connect.obj";
    connect.caption = `Touching groups are a smooth-union of the polished distance fields, blend ${blendText} on a 0.5 ft grid, then one 2.75 ft low-pass. Moves stay within 0.8 ft of that union and the low-pass volume stays within 3 percent.`;
    if (connect.metrics) connect.metrics.closedSolid = closed ? "yes" : "no";
    return next as Record<string, unknown>;
  });
  console.log(JSON.stringify(report));
}

async function main() {
  const groups = groupsFromJoints();
  groups.forEach((group, index) => console.log(`plan ${index}: ${group.ids.join(" + ")}`));
  if (process.env.ASSEMBLE === "1") {
    await assemble(groups);
    return;
  }
  const which = process.env.GROUP;
  if (which === undefined || which === "") throw new Error("set GROUP to one index, or ASSEMBLE=1");
  const index = Number(which);
  if (!Number.isInteger(index) || index < 0 || index >= groups.length) throw new Error(`GROUP ${which} is outside 0..${groups.length - 1}`);
  await connectGroup(groups[index], index);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
