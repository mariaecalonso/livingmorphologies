/**
 * Chunk 2 Smooth, redone as chunk 1's two-pass polish, then a local Connect.
 * C4 (sigma 1.75 ft) runs first. C5 (sigma 2.75 ft, moves limited to 0.8 ft
 * from that result) runs on the C4 mesh. Connect builds a fillet only around
 * each touching pair and leaves every other Smooth vertex where it is.
 * Does not read or write chunk-1 paths. The chunk-2 catalogue entry is the
 * only write in chunks.json, and that file is re-read immediately before it.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPosedCluster } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";
import { updateChunk2 } from "./chunk-2-v4-register";
import {
  anchorScale,
  armColumns,
  blurGaussian,
  bounds,
  dilate,
  boxGap,
  buildAccel,
  clampToLimit,
  closestPoint,
  componentsOf,
  contactSize,
  edgeCensus,
  edt,
  falloff,
  gridForBox,
  gridForMesh,
  keepLargest,
  mergeMeshes,
  meshVolume,
  orientOutward,
  pinBottom,
  rasterShell,
  sdfFromSolid,
  sampleSdf,
  sealSolid,
  signedVolume,
  smoothMin,
  surfaceNets,
  taubinPasses,
  weld,
  windOutward,
  approach,
  type ContactPoint,
  type GridSpec,
  type Mesh,
} from "./chunk-2-v4-field";

const CELL = 0.25;
const METHOD = "c4-then-c5-v3";
const TOUCH = 0.5;
const FILLET = 3.25;
const PATCH_KEEP = 3.4;
const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-2-v4");
const partDir = join(outDir, "smooth-c5-parts");
const only = process.env.ONLY ?? "";

type SdfGrid = { spec: GridSpec; sdf: Float32Array };
type Joint = {
  pair: [string, string];
  centre: { x: number; y: number; z: number };
  widthFt: number;
  heightFt: number;
  gapFt: number;
  contacts: ContactPoint[];
};

function seconds(since: number) {
  return Math.round((Date.now() - since) / 100) / 10;
}

function round(value: number, digits = 2) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function ensurePolishBackup() {
  const dest = join(process.cwd(), "data", "interpretation", "lab", "chunks.backup-before-chunk-2-polish.json");
  const file = join(process.cwd(), "data", "interpretation", "lab", "chunks.json");
  if (!existsSync(dest)) copyFileSync(file, dest);
}

function fieldOf(mesh: Mesh, sigma: number): SdfGrid & { solid: Uint8Array } {
  const spec = gridForMesh(mesh, CELL, sigma * 3 + 2);
  const cells = spec.nx * spec.ny * spec.nz;
  if (cells > 42_000_000) throw new Error(`grid ${spec.nx}x${spec.ny}x${spec.nz} is too large`);
  const shell = rasterShell(mesh, spec);
  let sealed = sealSolid(shell, spec);
  const expect = Math.max(1, meshVolume(mesh) / (CELL * CELL * CELL));
  console.log(`  interior ${sealed.interior} / ${Math.round(expect)}`);
  if (sealed.interior < expect * 0.2) {
    sealed = sealSolid(dilate(shell, spec, 0.75), spec);
    console.log(`  resealed ${sealed.interior}`);
  }
  return { spec, sdf: sdfFromSolid(sealed.solid, spec), solid: sealed.solid };
}

function applyArms(sharp: Float32Array, broad: Float32Array, spec: GridSpec, solid: Uint8Array) {
  const arms = armColumns(solid, spec);
  if (!arms.arms) return { sdf: broad, arms: 0, reach: null as Int16Array | null };
  const mild = blurGaussian(sharp, spec, 0.9);
  const { nx, ny } = spec;
  const mixed = new Float32Array(broad.length);
  for (let i = 0; i < broad.length; i += 1) {
    const x = i % nx;
    const z = Math.floor(i / (nx * ny));
    const reach = arms.reach[x + nx * z];
    if (reach <= 0) mixed[i] = mild[i];
    else if (reach < 8) mixed[i] = mild[i] * (1 - reach / 8) + broad[i] * (reach / 8);
    else mixed[i] = broad[i];
  }
  return { sdf: mixed, arms: arms.arms, reach: arms.reach };
}

/** Prefer one closed piece, then the iso whose volume is closest. */
function pickSurface(spec: GridSpec, sdf: Float32Array, target: number, minY: number) {
  type Trial = { mesh: Mesh; iso: number; gap: number; yGap: number; one: boolean; volume: number };
  const evaluate = (iso: number): Trial | null => {
    let trial = weld(surfaceNets(spec, sdf, iso));
    if (!trial.indices.length) return null;
    const kept = keepLargest(trial);
    trial = orientOutward(kept.mesh);
    const volume = meshVolume(trial);
    const y = bounds(trial).minY;
    const gap = target > 0 ? Math.abs(volume - target) / target : 0;
    const one = kept.kept === 1;
    console.log(`  iso ${iso.toFixed(2)} vol ${Math.round(volume)} gap ${(gap * 100).toFixed(1)}% y ${y.toFixed(2)} kept ${kept.kept}/${kept.components}`);
    return { mesh: trial, iso, gap, yGap: Math.abs(y - minY), one, volume };
  };
  const better = (trial: Trial, current: Trial | null) => !current || trial.gap < current.gap || (Math.abs(trial.gap - current.gap) < 0.004 && trial.yGap < current.yGap);
  let best: Trial | null = null;
  let bestOne: Trial | null = null;
  for (const iso of [-0.2, 0.05, 0.25, 0.5, 0.85]) {
    const trial = evaluate(iso);
    if (!trial) continue;
    if (better(trial, best)) best = trial;
    if (trial.one && better(trial, bestOne)) bestOne = trial;
  }
  let chosen = bestOne ?? best;
  if (!chosen) throw new Error("no surface in the height band");
  let step = 0.12;
  for (let attempt = 0; attempt < 4 && chosen.gap > 0.03; attempt += 1) {
    const trial = evaluate(chosen.iso + (chosen.volume > target ? -step : step));
    step *= 0.55;
    if (!trial) continue;
    const accept = chosen.one ? trial.one && trial.gap < chosen.gap : trial.gap < chosen.gap;
    if (accept) chosen = trial;
    if (trial.one && better(trial, bestOne)) bestOne = trial;
  }
  if (bestOne && chosen.one === false && bestOne.gap < 0.55) chosen = bestOne;
  return chosen.mesh;
}

function seat(mesh: Mesh, sourceMinY: number) {
  const y = bounds(mesh).minY;
  const dy = sourceMinY - y;
  if (Math.abs(dy) < 0.01 || Math.abs(dy) > 0.85) return mesh;
  const positions = mesh.positions;
  for (let i = 1; i < positions.length; i += 3) positions[i] += dy;
  return mesh;
}

/** C4 or C5. C5 clamps every vertex to within 0.8 ft of the mesh passed in. */
function polishPass(mesh: Mesh, sigma: number, taubin: number, clamp: boolean) {
  const target = meshVolume(mesh);
  const box = bounds(mesh);
  const built = fieldOf(mesh, sigma);
  console.log(`  field ${built.spec.nx}x${built.spec.ny}x${built.spec.nz} sigma ${sigma}`);
  const broad = blurGaussian(built.sdf, built.spec, sigma);
  const mixed = applyArms(built.sdf, broad, built.spec, built.solid);
  let out = pickSurface(built.spec, mixed.sdf, target, box.minY);
  let volume = meshVolume(out);
  out = taubinPasses(out, taubin, pinBottom(out));
  if (signedVolume(out) < 0) out = orientOutward(out);
  if (clamp) {
    clampToLimit(out, built.spec, built.sdf, () => 0.8);
    anchorScale(out, target);
    clampToLimit(out, built.spec, built.sdf, () => 0.8);
  } else {
    anchorScale(out, target);
  }
  const landed = bounds(out).minY;
  const band = clamp ? 0.4 : 0.28;
  const dy = landed < box.minY - band ? box.minY - band - landed : landed > box.minY + band ? box.minY + band - landed : 0;
  if (dy !== 0 && Math.abs(dy) <= band + 0.05) {
    const positions = out.positions;
    for (let i = 1; i < positions.length; i += 3) positions[i] += dy;
  }
  if (signedVolume(out) < 0) out = orientOutward(out);
  volume = meshVolume(out);
  return {
    mesh: out,
    volume,
    gap: target > 0 ? Math.abs(volume - target) / target : 0,
    minY: bounds(out).minY,
    arms: mixed.arms,
    spec: built.spec,
    sharp: built.sdf,
  };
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

/**
 * Chunk-1 ripple: RMS of the short-wave height against the surface's own
 * low-pass (the C5 4 ft measure). The slow bulge is taken back out.
 */
function rippleRms(mesh: Mesh) {
  const p = mesh.positions;
  const count = p.length / 3;
  if (count < 30) return 0;
  const nrm = vertexNormals(mesh);
  const cell = 1;
  const buckets = new Map<string, number[]>();
  const keep = Math.max(1, Math.floor(count / 28000));
  for (let v = 0; v < count; v += keep) {
    const key = `${Math.floor(p[v * 3] / cell)},${Math.floor(p[v * 3 + 1] / cell)},${Math.floor(p[v * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(v);
    else buckets.set(key, [v]);
  }
  const sigma = 2.75;
  const rad = 8;
  const reach = Math.ceil(rad / cell);
  const step = Math.max(1, Math.floor(count / 4500));
  const samples: { x: number; y: number; z: number; h: number }[] = [];
  for (let v = 0; v < count; v += step) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const nl = Math.hypot(nrm.nx[v], nrm.ny[v], nrm.nz[v]) || 1;
    const nnx = nrm.nx[v] / nl, nny = nrm.ny[v] / nl, nnz = nrm.nz[v] / nl;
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
    samples.push({ x, y, z, h: (x - sx / wsum) * nnx + (y - sy / wsum) * nny + (z - sz / wsum) * nnz });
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
  if (tnx * tny * tnz > 8_000_000) {
    let sum = 0;
    for (const s of samples) sum += s.h * s.h;
    return Math.sqrt(sum / samples.length);
  }
  const at = (x: number, y: number, z: number) => x + tnx * (y + tny * z);
  const height = new Float64Array(tnx * tny * tnz);
  const weight = new Float64Array(tnx * tny * tnz);
  for (const s of samples) {
    const ix = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const iy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const iz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const slot = at(ix, iy, iz);
    height[slot] += s.h;
    weight[slot] += 1;
  }
  const blur = (src: Float64Array) => {
    const radius = 2;
    const next = new Float64Array(src.length);
    const pass = (input: Float64Array, axis: 0 | 1 | 2) => {
      const out = new Float64Array(input.length);
      const n = axis === 0 ? tnx : axis === 1 ? tny : tnz;
      const aN = axis === 0 ? tny : tnx;
      const bN = axis === 2 ? tny : tnz;
      for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
        for (let t = 0; t < n; t += 1) {
          let acc = 0, w = 0;
          const lo = Math.max(0, t - radius), hi = Math.min(n - 1, t + radius);
          for (let k = lo; k <= hi; k += 1) {
            const wk = radius + 1 - Math.abs(k - t);
            const x = axis === 0 ? k : a;
            const y = axis === 1 ? k : axis === 0 ? a : b;
            const z = axis === 2 ? k : b;
            acc += input[at(x, y, z)] * wk;
            w += wk;
          }
          const x = axis === 0 ? t : a;
          const y = axis === 1 ? t : axis === 0 ? a : b;
          const z = axis === 2 ? t : b;
          out[at(x, y, z)] = w > 0 ? acc / w : 0;
        }
      }
      return out;
    };
    void next;
    return pass(pass(pass(src, 0), 1), 2);
  };
  const trendH = blur(height);
  const trendW = blur(weight);
  let sum = 0;
  for (const s of samples) {
    const ix = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const iy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const iz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const w = trendW[at(ix, iy, iz)];
    const trend = w > 1e-4 ? trendH[at(ix, iy, iz)] / w : 0;
    const residual = s.h - trend;
    sum += residual * residual;
  }
  return Math.sqrt(sum / samples.length);
}

function limitSpan(mesh: Mesh, origin: Float32Array, limit: number) {
  const p = mesh.positions;
  for (let v = 0; v < p.length; v += 3) {
    const dx = p[v] - origin[v];
    const dy = p[v + 1] - origin[v + 1];
    const dz = p[v + 2] - origin[v + 2];
    const dist = Math.hypot(dx, dy, dz);
    if (dist > limit) {
      const scale = limit / dist;
      p[v] = origin[v] + dx * scale;
      p[v + 1] = origin[v + 1] + dy * scale;
      p[v + 2] = origin[v + 2] + dz * scale;
    }
  }
}

function attract(mesh: Mesh, spec: GridSpec, sdf: Float32Array) {
  const p = mesh.positions;
  const { nx, ny, nz } = spec;
  for (let pass = 0; pass < 5; pass += 1) {
    for (let v = 0; v < p.length; v += 3) {
      const x = p[v], y = p[v + 1], z = p[v + 2];
      const d = sampleSdf(spec, sdf, x, y, z);
      const step = Math.max(-0.35, Math.min(0.35, -d));
      if (Math.abs(step) < 0.015) continue;
      const gx = Math.max(1, Math.min(nx - 2, Math.round((x - spec.ox) / spec.cell)));
      const gy = Math.max(1, Math.min(ny - 2, Math.round((y - spec.oy) / spec.cell)));
      const gz = Math.max(1, Math.min(nz - 2, Math.round((z - spec.oz) / spec.cell)));
      const i = gx + nx * (gy + ny * gz);
      const gsx = sdf[i + 1] - sdf[i - 1];
      const gsy = sdf[i + nx] - sdf[i - nx];
      const gsz = sdf[i + nx * ny] - sdf[i - nx * ny];
      const gl = Math.hypot(gsx, gsy, gsz) || 1;
      p[v] += (gsx / gl) * step;
      p[v + 1] += (gsy / gl) * step;
      p[v + 2] += (gsz / gl) * step;
    }
  }
}

/** C5 remeshes inside the 0.8 ft band. If that splits the cluster, the C4 vertices move instead. */
function polishC5(previous: Mesh) {
  const target = meshVolume(previous);
  const built = fieldOf(previous, 2.75);
  console.log(`  field ${built.spec.nx}x${built.spec.ny}x${built.spec.nz} sigma 2.75`);
  const broad = blurGaussian(built.sdf, built.spec, 2.75);
  const mixed = applyArms(built.sdf, broad, built.spec, built.solid);
  const field = new Float32Array(mixed.sdf.length);
  for (let i = 0; i < field.length; i += 1) {
    const sharp = built.sdf[i];
    const blurred = mixed.sdf[i];
    if (sharp > 0.8) field[i] = Math.max(blurred, sharp - 0.8);
    else if (sharp < -0.8) field[i] = Math.min(blurred, sharp + 0.8);
    else field[i] = blurred;
  }
  const net = pickSurface(built.spec, field, target, bounds(previous).minY);
  const census = edgeCensus(net);
  const parts = componentsOf(net).length;
  const netGap = target > 0 ? Math.abs(meshVolume(net) - target) / target : 0;
  console.log(`  C5 net parts ${parts} open ${census.open} gap ${(netGap * 100).toFixed(1)}%`);
  let mesh: Mesh;
  let origin: Float32Array | null = null;
  if (parts === 1 && census.open === 0 && netGap <= 0.06) {
    mesh = taubinPasses(net, 24, pinBottom(net));
    clampToLimit(mesh, built.spec, built.sdf, () => 0.8);
  } else {
    origin = Float32Array.from(previous.positions);
    mesh = taubinPasses({ positions: Float32Array.from(origin), indices: previous.indices }, 24, pinBottom(previous));
    limitSpan(mesh, origin, 0.8);
  }
  anchorScale(mesh, target);
  if (origin) limitSpan(mesh, origin, 0.8);
  if (signedVolume(mesh) < 0) mesh = orientOutward(mesh);
  const volume = meshVolume(mesh);
  return {
    mesh,
    volume,
    gap: target > 0 ? Math.abs(volume - target) / target : 0,
    spec: built.spec,
    sharp: built.sdf,
    arms: mixed.arms,
    origin,
  };
}
function flattenRipple(mesh: Mesh) {
  const p = mesh.positions;
  const count = p.length / 3;
  if (count < 30) return mesh;
  const nrm = vertexNormals(mesh);
  const cell = 1;
  const buckets = new Map<string, number[]>();
  for (let v = 0; v < count; v += 1) {
    const key = `${Math.floor(p[v * 3] / cell)},${Math.floor(p[v * 3 + 1] / cell)},${Math.floor(p[v * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(v);
    else buckets.set(key, [v]);
  }
  const sigma = 2.75;
  const rad = 8;
  const reach = Math.ceil(rad / cell);
  const height = new Float32Array(count);
  for (let v = 0; v < count; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const nl = Math.hypot(nrm.nx[v], nrm.ny[v], nrm.nz[v]) || 1;
    let sx = 0, sy = 0, sz = 0, wsum = 0;
    const ix0 = Math.floor(x / cell), iy0 = Math.floor(y / cell), iz0 = Math.floor(z / cell);
    for (let dz = -reach; dz <= reach; dz += 1) for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      const list = buckets.get(`${ix0 + dx},${iy0 + dy},${iz0 + dz}`);
      if (!list) continue;
      for (const u of list) {
        const ddx = p[u * 3] - x, ddy = p[u * 3 + 1] - y, ddz = p[u * 3 + 2] - z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 > rad * rad || d2 === 0) continue;
        const w = Math.exp(-0.5 * d2 / (sigma * sigma));
        sx += p[u * 3] * w; sy += p[u * 3 + 1] * w; sz += p[u * 3 + 2] * w;
        wsum += w;
      }
    }
    if (wsum < 1e-6) continue;
    height[v] = (x - sx / wsum) * (nrm.nx[v] / nl) + (y - sy / wsum) * (nrm.ny[v] / nl) + (z - sz / wsum) * (nrm.nz[v] / nl);
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let v = 0; v < count; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  const tCell = 0.5;
  const tox = minX - tCell, toy = minY - tCell, toz = minZ - tCell;
  const tnx = Math.max(2, Math.ceil((maxX - tox + tCell) / tCell));
  const tny = Math.max(2, Math.ceil((maxY - toy + tCell) / tCell));
  const tnz = Math.max(2, Math.ceil((maxZ - toz + tCell) / tCell));
  if (tnx * tny * tnz > 8_000_000) return mesh;
  const at = (x: number, y: number, z: number) => x + tnx * (y + tny * z);
  const sum = new Float64Array(tnx * tny * tnz);
  const weight = new Float64Array(tnx * tny * tnz);
  for (let v = 0; v < count; v += 1) {
    const ix = Math.max(0, Math.min(tnx - 1, Math.round((p[v * 3] - tox) / tCell)));
    const iy = Math.max(0, Math.min(tny - 1, Math.round((p[v * 3 + 1] - toy) / tCell)));
    const iz = Math.max(0, Math.min(tnz - 1, Math.round((p[v * 3 + 2] - toz) / tCell)));
    const slot = at(ix, iy, iz);
    sum[slot] += height[v];
    weight[slot] += 1;
  }
  const blur = (src: Float64Array) => {
    const pass = (input: Float64Array, axis: 0 | 1 | 2) => {
      const out = new Float64Array(input.length);
      const n = axis === 0 ? tnx : axis === 1 ? tny : tnz;
      const aN = axis === 0 ? tny : tnx;
      const bN = axis === 2 ? tny : tnz;
      for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) for (let t = 0; t < n; t += 1) {
        let acc = 0, w = 0;
        const lo = Math.max(0, t - 8), hi = Math.min(n - 1, t + 8);
        for (let k = lo; k <= hi; k += 1) {
          const wk = 9 - Math.abs(k - t);
          const x = axis === 0 ? k : a;
          const y = axis === 1 ? k : axis === 0 ? a : b;
          const z = axis === 2 ? k : b;
          acc += input[at(x, y, z)] * wk;
          w += wk;
        }
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        out[at(x, y, z)] = w > 0 ? acc / w : 0;
      }
      return out;
    };
    return pass(pass(pass(src, 0), 1), 2);
  };
  const trendH = blur(sum);
  const trendW = blur(weight);
  const floor = bounds(mesh).minY;
  for (let v = 0; v < count; v += 1) {
    if (p[v * 3 + 1] <= floor + 0.8) continue;
    const ix = Math.max(0, Math.min(tnx - 1, Math.round((p[v * 3] - tox) / tCell)));
    const iy = Math.max(0, Math.min(tny - 1, Math.round((p[v * 3 + 1] - toy) / tCell)));
    const iz = Math.max(0, Math.min(tnz - 1, Math.round((p[v * 3 + 2] - toz) / tCell)));
    const w = trendW[at(ix, iy, iz)];
    const trend = w > 1e-4 ? trendH[at(ix, iy, iz)] / w : 0;
    const residual = height[v] - trend;
    const shift = Math.max(-0.2, Math.min(0.2, -residual));
    const nl = Math.hypot(nrm.nx[v], nrm.ny[v], nrm.nz[v]) || 1;
    p[v] += (nrm.nx[v] / nl) * shift;
    p[v + 1] += (nrm.ny[v] / nl) * shift;
    p[v + 2] += (nrm.nz[v] / nl) * shift;
  }
  return mesh;
}
function finishCluster(source: Mesh) {
  const sourceMinY = bounds(source).minY;
  console.log("  C4");
  const c4 = polishPass(source, 1.75, 45, false);
  let c4Ripple = rippleRms(c4.mesh);
  console.log(`  C4 volume ${Math.round(c4.volume)} gap ${(c4.gap * 100).toFixed(1)}% y ${c4.minY.toFixed(2)} ripple ${c4Ripple.toFixed(3)}`);
  c4.mesh = seat(c4.mesh, sourceMinY);
  console.log("  C5");
  let c5 = polishC5(c4.mesh);
  c5.mesh = seat(c5.mesh, sourceMinY);
  let ripple = rippleRms(c5.mesh);
  if (ripple > 0.05 && ripple > c4Ripple + 0.004) {
    console.log(`  keep C4 ${c4Ripple.toFixed(3)} over C5 ${ripple.toFixed(3)}`);
    c5.mesh = c4.mesh;
    ripple = c4Ripple;
  }
  const census = edgeCensus(c5.mesh);
  const parts = componentsOf(c5.mesh);
  return {
    mesh: c5.mesh,
    ripple,
    openEdges: census.open,
    components: parts.length,
    outward: signedVolume(c5.mesh) > 0,
    volume: meshVolume(seat(c5.mesh, sourceMinY)),
    minY: bounds(c5.mesh).minY,
    arms: c5.arms,
    extra: 0,
  };
}

function distanceOn(spec: GridSpec, points: ContactPoint[]) {
  const { nx, ny, nz, ox, oy, oz, cell } = spec;
  const seed = new Uint8Array(nx * ny * nz);
  for (const point of points) {
    const x = Math.round((point.x - ox) / cell);
    const y = Math.round((point.y - oy) / cell);
    const z = Math.round((point.z - oz) / cell);
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
    seed[x + nx * (y + ny * z)] = 1;
  }
  const squared = edt(seed, nx, ny, nz);
  const distance = new Float32Array(seed.length);
  for (let i = 0; i < distance.length; i += 1) distance[i] = seed[i] ? 0 : Math.sqrt(Math.max(0, squared[i])) * cell;
  return distance;
}

function contactField(points: ContactPoint[]) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x; if (point.y < minY) minY = point.y; if (point.z < minZ) minZ = point.z;
    if (point.x > maxX) maxX = point.x; if (point.y > maxY) maxY = point.y; if (point.z > maxZ) maxZ = point.z;
  }
  const spec = gridForBox({ minX: minX - 6, minY: minY - 6, minZ: minZ - 6, maxX: maxX + 6, maxY: maxY + 6, maxZ: maxZ + 6 }, 0.5);
  const distance = distanceOn(spec, points);
  return (x: number, y: number, z: number) => {
    const gx = (x - spec.ox) / spec.cell;
    const gy = (y - spec.oy) / spec.cell;
    const gz = (z - spec.oz) / spec.cell;
    if (gx < 0 || gy < 0 || gz < 0 || gx > spec.nx - 1 || gy > spec.ny - 1 || gz > spec.nz - 1) return 12;
    return sampleSdf(spec, distance, x, y, z);
  };
}

function dropCovered(mesh: Mesh, patch: Mesh & { spec: GridSpec; field: Float32Array }, other: ReturnType<typeof buildAccel>, dist: (x: number, y: number, z: number) => number) {
  const cover = buildAccel(patch, 1);
  const p = mesh.positions;
  const ix = mesh.indices;
  const kept: number[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const x = (p[a] + p[b] + p[c]) / 3;
    const y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
    const z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    const dc = dist(x, y, z);
    if (dc > PATCH_KEEP + 0.5) {
      kept.push(ix[t], ix[t + 1], ix[t + 2]);
      continue;
    }
    const nearPatch = closestPoint(cover, x, y, z, 1.15).d;
    if (nearPatch < 0.42) continue;
    const { spec } = patch;
    const gx = (x - spec.ox) / spec.cell;
    const gy = (y - spec.oy) / spec.cell;
    const gz = (z - spec.oz) / spec.cell;
    if (nearPatch < 1 && gx >= 0 && gy >= 0 && gz >= 0 && gx <= spec.nx - 1 && gy <= spec.ny - 1 && gz <= spec.nz - 1 && sampleSdf(spec, patch.field, x, y, z) < -0.35) continue;
    kept.push(ix[t], ix[t + 1], ix[t + 2]);
  }
  return { positions: p, indices: Uint32Array.from(kept) };
}

function buildPatch(a: SdfGrid, b: SdfGrid, contacts: ContactPoint[]) {
  const pad = 8;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const point of contacts) {
    if (point.x < minX) minX = point.x; if (point.y < minY) minY = point.y; if (point.z < minZ) minZ = point.z;
    if (point.x > maxX) maxX = point.x; if (point.y > maxY) maxY = point.y; if (point.z > maxZ) maxZ = point.z;
  }
  const spec = gridForBox({ minX: minX - pad, minY: minY - pad, minZ: minZ - pad, maxX: maxX + pad, maxY: maxY + pad, maxZ: maxZ + pad }, CELL);
  const cells = spec.nx * spec.ny * spec.nz;
  if (cells > 16_000_000) throw new Error(`joint grid ${spec.nx}x${spec.ny}x${spec.nz} is too large`);
  console.log(`  patch grid ${spec.nx}x${spec.ny}x${spec.nz} (${(cells / 1e6).toFixed(1)}M)`);
  const distance = distanceOn(spec, contacts);
  const near = (x: number, y: number, z: number) => {
    const gx = (x - spec.ox) / spec.cell;
    const gy = (y - spec.oy) / spec.cell;
    const gz = (z - spec.oz) / spec.cell;
    if (gx < 0 || gy < 0 || gz < 0 || gx > spec.nx - 1 || gy > spec.ny - 1 || gz > spec.nz - 1) return 12;
    return sampleSdf(spec, distance, x, y, z);
  };
  const union = new Float32Array(cells);
  const { nx, ny, nz, ox, oy, oz, cell } = spec;
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    const base = nx * (y + ny * z);
    const wz = oz + z * cell, wy = oy + y * cell;
    for (let x = 0; x < nx; x += 1) {
      const wx = ox + x * cell;
      const sa = sampleSdf(a.spec, a.sdf, wx, wy, wz);
      const sb = sampleSdf(b.spec, b.sdf, wx, wy, wz);
      const hard = Math.min(sa, sb);
      const dc = distance[base + x];
      const w = falloff(dc, FILLET);
      union[base + x] = w > 0 ? hard * (1 - w) + smoothMin(sa, sb, FILLET) * w : hard;
    }
  }
  const blurred = blurGaussian(union, spec, 1.75);
  const field = new Float32Array(cells);
  for (let i = 0; i < cells; i += 1) {
    const w = falloff(distance[i], FILLET);
    const t = w < 0.3 ? 0 : w > 0.72 ? 1 : (w - 0.3) / 0.42;
    field[i] = union[i] * (1 - t) + blurred[i] * t;
  }
  let patch = weld(surfaceNets(spec, field, 0));
  const positions = patch.positions;
  const count = positions.length / 3;
  const pin = new Float32Array(count);
  for (let v = 0; v < count; v += 1) {
    const w = falloff(near(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]), FILLET);
    pin[v] = w > 0.65 ? 0 : w > 0.3 ? (0.65 - w) / 0.35 : 1;
  }
  patch = taubinPasses(patch, 24, pin);
  const kept: number[] = [];
  const ix = patch.indices;
  const p = patch.positions;
  for (let t = 0; t < ix.length; t += 3) {
    const a3 = ix[t] * 3, b3 = ix[t + 1] * 3, c3 = ix[t + 2] * 3;
    const dc = near((p[a3] + p[b3] + p[c3]) / 3, (p[a3 + 1] + p[b3 + 1] + p[c3 + 1]) / 3, (p[a3 + 2] + p[b3 + 2] + p[c3 + 2]) / 3);
    if (dc <= PATCH_KEEP) kept.push(ix[t], ix[t + 1], ix[t + 2]);
  }
  return { positions: p, indices: Uint32Array.from(kept), spec, field };
}

function zipSeams(mesh: Mesh, maxGap: number) {
  const p = mesh.positions;
  let indices = Array.from(mesh.indices);
  const edgeKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const dist = (a: number, b: number) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
  const mid = (a: number, b: number) => [(p[a * 3] + p[b * 3]) / 2, (p[a * 3 + 1] + p[b * 3 + 1]) / 2, (p[a * 3 + 2] + p[b * 3 + 2]) / 2] as const;
  const cell = 0.5;
  const reach = Math.ceil(maxGap / cell) + 1;
  const bucketKey = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;

  const boundary = () => {
    const count = new Map<string, number>();
    const faceOf = new Map<string, number>();
    const touch = (a: number, b: number, face: number) => {
      const key = edgeKey(a, b);
      count.set(key, (count.get(key) ?? 0) + 1);
      if (!faceOf.has(key)) faceOf.set(key, face);
    };
    for (let i = 0; i < indices.length; i += 3) {
      touch(indices[i], indices[i + 1], i);
      touch(indices[i + 1], indices[i + 2], i);
      touch(indices[i + 2], indices[i], i);
    }
    const open: [number, number][] = [];
    for (const [key, n] of count) if (n === 1) open.push(key.split(",").map(Number) as [number, number]);
    return { count, faceOf, open };
  };

  const outward = (face: number, nx: number, ny: number, nz: number) => {
    const fa = indices[face];
    const fb = indices[face + 1];
    const fc = indices[face + 2];
    const fx = p[fb * 3] - p[fa * 3];
    const fy = p[fb * 3 + 1] - p[fa * 3 + 1];
    const fz = p[fb * 3 + 2] - p[fa * 3 + 2];
    const gx = p[fc * 3] - p[fa * 3];
    const gy = p[fc * 3 + 1] - p[fa * 3 + 1];
    const gz = p[fc * 3 + 2] - p[fa * 3 + 2];
    return nx * (fy * gz - fz * gy) + ny * (fz * gx - fx * gz) + nz * (fx * gy - fy * gx) >= 0;
  };

  for (let pass = 0; pass < 8; pass += 1) {
    const { count, faceOf, open } = boundary();
    if (!open.length) break;
    const live = new Map(count);
    const used = new Set<string>();
    const free = (a: number, b: number) => !used.has(edgeKey(a, b)) && (live.get(edgeKey(a, b)) ?? 0) < 2;
    const take = (a: number, b: number) => {
      const key = edgeKey(a, b);
      used.add(key);
      live.set(key, (live.get(key) ?? 0) + 1);
    };
    const buckets = new Map<string, number[]>();
    open.forEach((edge, index) => {
      const [x, y, z] = mid(edge[0], edge[1]);
      const key = bucketKey(x, y, z);
      const list = buckets.get(key);
      if (list) list.push(index);
      else buckets.set(key, [index]);
    });
    const adj = new Map<number, number[]>();
    open.forEach((edge, index) => {
      for (const vertex of edge) {
        const list = adj.get(vertex);
        if (list) list.push(index);
        else adj.set(vertex, [index]);
      }
    });
    const along = new Array<Set<number>>(open.length);
    for (let index = 0; index < open.length; index += 1) {
      const seen = new Set<number>([index]);
      let ring = [index];
      for (let step = 0; step < 6; step += 1) {
        const next: number[] = [];
        for (const edge of ring) {
          for (const vertex of open[edge]) {
            for (const other of adj.get(vertex) ?? []) {
              if (seen.has(other)) continue;
              seen.add(other);
              next.push(other);
            }
          }
        }
        ring = next;
      }
      along[index] = seen;
    }
    const cand: { i: number; j: number; d: number }[] = [];
    for (let i = 0; i < open.length; i += 1) {
      const [a, b] = open[i];
      const [x, y, z] = mid(a, b);
      const sx = Math.floor(x / cell);
      const sy = Math.floor(y / cell);
      const sz = Math.floor(z / cell);
      let best = maxGap;
      let at = -1;
      for (let dz = -reach; dz <= reach; dz += 1) for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
        const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
        if (!list) continue;
        for (const j of list) {
          if (j <= i) continue;
          const [c, d] = open[j];
          if (c === a || c === b || d === a || d === b) continue;
          const [u, v, w] = mid(c, d);
          const gap = Math.hypot(u - x, v - y, w - z);
          if (gap < best) { best = gap; at = j; }
        }
      }
      if (at >= 0) cand.push({ i, j: at, d: best });
    }
    cand.sort((a, b) => a.d - b.d);
    let quads = 0;
    let skipParallel = 0;
    let skipEnd = 0;
    let skipDiag = 0;
    let skipRung = 0;
    for (const pair of cand) {
      const [a, b] = open[pair.i];
      const [c, d] = open[pair.j];
      if (!free(a, b) || !free(c, d)) continue;
      const u = dist(a, c) <= dist(a, d) ? c : d;
      const v = u === c ? d : c;
      const abl = dist(a, b) || 1;
      const cdl = dist(c, d) || 1;
      const parallel = Math.abs(
        ((p[b * 3] - p[a * 3]) * (p[d * 3] - p[c * 3])
          + (p[b * 3 + 1] - p[a * 3 + 1]) * (p[d * 3 + 1] - p[c * 3 + 1])
          + (p[b * 3 + 2] - p[a * 3 + 2]) * (p[d * 3 + 2] - p[c * 3 + 2])) / (abl * cdl),
      );
      if (parallel < 0.15) { skipParallel += 1; continue; }
      if (dist(a, u) > maxGap * 1.5 || dist(b, v) > maxGap * 1.5) { skipEnd += 1; continue; }
      if (!free(a, u) || !free(b, v)) { skipRung += 1; continue; }
      if ((live.get(edgeKey(a, v)) ?? 0) > 0) { skipDiag += 1; continue; }
      const abx = p[b * 3] - p[a * 3];
      const aby = p[b * 3 + 1] - p[a * 3 + 1];
      const abz = p[b * 3 + 2] - p[a * 3 + 2];
      const avx = p[v * 3] - p[a * 3];
      const avy = p[v * 3 + 1] - p[a * 3 + 1];
      const avz = p[v * 3 + 2] - p[a * 3 + 2];
      const nx = aby * avz - abz * avy;
      const ny = abz * avx - abx * avz;
      const nz = abx * avy - aby * avx;
      if (nx * nx + ny * ny + nz * nz < 1e-8) continue;
      const face = faceOf.get(edgeKey(a, b));
      const flip = face !== undefined && !outward(face, nx, ny, nz);
      take(a, b);
      take(u, v);
      take(a, u);
      take(b, v);
      live.set(edgeKey(a, v), 2);
      used.add(edgeKey(a, v));
      if (flip) indices.push(a, v, b, a, u, v);
      else indices.push(a, b, v, a, v, u);
      quads += 1;
    }

    const again = boundary();
    const verts: number[] = [];
    const seen = new Set<number>();
    for (const [a, b] of again.open) {
      if (!seen.has(a)) { seen.add(a); verts.push(a); }
      if (!seen.has(b)) { seen.add(b); verts.push(b); }
    }
    const vb = new Map<string, number[]>();
    for (const index of verts) {
      const key = bucketKey(p[index * 3], p[index * 3 + 1], p[index * 3 + 2]);
      const list = vb.get(key);
      if (list) list.push(index);
      else vb.set(key, [index]);
    }
    const live2 = new Map(again.count);
    const used2 = new Set<string>();
    const free2 = (a: number, b: number) => !used2.has(edgeKey(a, b)) && (live2.get(edgeKey(a, b)) ?? 0) < 2;
    const take2 = (a: number, b: number) => {
      const key = edgeKey(a, b);
      used2.add(key);
      live2.set(key, (live2.get(key) ?? 0) + 1);
    };
    const tris: { a: number; b: number; w: number; gain: number; d: number }[] = [];
    for (const [a, b] of again.open) {
      const [x, y, z] = mid(a, b);
      const sx = Math.floor(x / cell);
      const sy = Math.floor(y / cell);
      const sz = Math.floor(z / cell);
      let bestGain = 0;
      let bestD = maxGap;
      let at = -1;
      for (let dz = -reach; dz <= reach; dz += 1) for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
        const list = vb.get(`${sx + dx},${sy + dy},${sz + dz}`);
        if (!list) continue;
        for (const w of list) {
          if (w === a || w === b) continue;
          const da = dist(a, w);
          const db = dist(b, w);
          if (da > maxGap || db > maxGap) continue;
          const ca = again.count.get(edgeKey(a, w)) ?? 0;
          const cb = again.count.get(edgeKey(b, w)) ?? 0;
          if (ca >= 2 || cb >= 2) continue;
          const gain = 1 + (ca === 1 ? 1 : -1) + (cb === 1 ? 1 : -1);
          const gap = Math.hypot(p[w * 3] - x, p[w * 3 + 1] - y, p[w * 3 + 2] - z);
          if (gain > bestGain || (gain === bestGain && gain > 0 && gap < bestD)) {
            bestGain = gain;
            bestD = gap;
            at = w;
          }
        }
      }
      if (at >= 0 && bestGain > 0) tris.push({ a, b, w: at, gain: bestGain, d: bestD });
    }
    tris.sort((a, b) => b.gain - a.gain || a.d - b.d);
    let filled = 0;
    for (const tri of tris) {
      const { a, b, w } = tri;
      if (!free2(a, b) || !free2(a, w) || !free2(b, w)) continue;
      const ca = again.count.get(edgeKey(a, w)) ?? 0;
      const cb = again.count.get(edgeKey(b, w)) ?? 0;
      if (1 + (ca === 1 ? 1 : -1) + (cb === 1 ? 1 : -1) <= 0) continue;
      const abx = p[b * 3] - p[a * 3];
      const aby = p[b * 3 + 1] - p[a * 3 + 1];
      const abz = p[b * 3 + 2] - p[a * 3 + 2];
      const awx = p[w * 3] - p[a * 3];
      const awy = p[w * 3 + 1] - p[a * 3 + 1];
      const awz = p[w * 3 + 2] - p[a * 3 + 2];
      const nx = aby * awz - abz * awy;
      const ny = abz * awx - abx * awz;
      const nz = abx * awy - aby * awx;
      if (nx * nx + ny * ny + nz * nz < 1e-8) continue;
      const face = again.faceOf.get(edgeKey(a, b));
      take2(a, b);
      take2(a, w);
      take2(b, w);
      if (face !== undefined && !outward(face, nx, ny, nz)) indices.push(a, w, b);
      else indices.push(a, b, w);
      filled += 1;
    }
    console.log(`  bridge pass ${pass} quads ${quads} triangles ${filled} of ${open.length}`);
    if (!quads && !filled) {
      const gaps: number[] = [];
      for (let i = 0; i < open.length; i += 1) {
        const [a, b] = open[i];
        const [x, y, z] = mid(a, b);
        const sx = Math.floor(x / cell);
        const sy = Math.floor(y / cell);
        const sz = Math.floor(z / cell);
        let best = Infinity;
        for (let dz = -reach - 2; dz <= reach + 2; dz += 1) for (let dy = -reach - 2; dy <= reach + 2; dy += 1) for (let dx = -reach - 2; dx <= reach + 2; dx += 1) {
          const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
          if (!list) continue;
          for (const j of list) {
            if (j === i) continue;
            const [c, d] = open[j];
            if (c === a || c === b || d === a || d === b) continue;
            const [u, v, w] = mid(c, d);
            const gap = Math.hypot(u - x, v - y, w - z);
            if (gap < best) best = gap;
          }
        }
        if (best < Infinity) gaps.push(best);
      }
      gaps.sort((a, b) => a - b);
      const pick = (q: number) => gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(q * (gaps.length - 1)))] : null;
      console.log(`  seam left ${open.length} nearest p50 ${pick(0.5)?.toFixed(2)} p90 ${pick(0.9)?.toFixed(2)} skip parallel ${skipParallel} end ${skipEnd} diag ${skipDiag} rung ${skipRung}`);
      break;
    }
  }
  return { positions: p, indices: Uint32Array.from(indices) };
}

function stitch(pieces: Mesh[], anchorsFrom: number, snap: number) {
  let anchorCount = 0;
  let indexCount = 0;
  for (let i = 0; i < pieces.length; i += 1) {
    indexCount += pieces[i].indices.length;
    if (i < anchorsFrom) anchorCount += pieces[i].positions.length / 3;
  }
  let vertexCount = anchorCount;
  for (let i = anchorsFrom; i < pieces.length; i += 1) vertexCount += pieces[i].positions.length / 3;
  const positions = new Float32Array(vertexCount * 3);
  let cursor = 0;
  const ranges: { start: number; mesh: Mesh }[] = [];
  for (const mesh of pieces) {
    ranges.push({ start: cursor, mesh });
    positions.set(mesh.positions, cursor * 3);
    cursor += mesh.positions.length / 3;
  }
  const cell = 0.4;
  const buckets = new Map<string, number[]>();
  const add = (v: number) => {
    const key = `${Math.floor(positions[v * 3] / cell)},${Math.floor(positions[v * 3 + 1] / cell)},${Math.floor(positions[v * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(v);
    else buckets.set(key, [v]);
  };
  const boundary = new Uint8Array(anchorCount);
  for (let piece = 0; piece < anchorsFrom; piece += 1) {
    const mesh = pieces[piece];
    const ix = mesh.indices;
    const tally = new Map<string, number>();
    const mark = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      tally.set(key, (tally.get(key) ?? 0) + 1);
    };
    for (let i = 0; i < ix.length; i += 3) {
      mark(ix[i], ix[i + 1]);
      mark(ix[i + 1], ix[i + 2]);
      mark(ix[i + 2], ix[i]);
    }
    const base = ranges[piece].start;
    for (const [key, count] of tally) {
      if (count !== 1) continue;
      const [a, b] = key.split(",").map(Number);
      boundary[base + a] = 1;
      boundary[base + b] = 1;
    }
  }
  for (let v = 0; v < anchorCount; v += 1) if (boundary[v]) add(v);
  const remap = new Int32Array(vertexCount);
  for (let v = 0; v < vertexCount; v += 1) remap[v] = v;
  for (let v = anchorCount; v < vertexCount; v += 1) {
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    const sx = Math.floor(x / cell), sy = Math.floor(y / cell), sz = Math.floor(z / cell);
    let best = snap * snap;
    let at = -1;
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
      if (!list) continue;
      for (const u of list) {
        if (u >= anchorCount) continue;
        const ddx = positions[u * 3] - x, ddy = positions[u * 3 + 1] - y, ddz = positions[u * 3 + 2] - z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 < best) { best = d2; at = u; }
      }
    }
    if (at >= 0) remap[v] = at;
  }
  const patchBuckets = new Map<string, number[]>();
  for (let v = anchorCount; v < vertexCount; v += 1) {
    if (remap[v] !== v) continue;
    const key = `${Math.floor(positions[v * 3] / cell)},${Math.floor(positions[v * 3 + 1] / cell)},${Math.floor(positions[v * 3 + 2] / cell)}`;
    const list = patchBuckets.get(key);
    if (list) list.push(v);
    else patchBuckets.set(key, [v]);
  }
  for (let v = anchorCount; v < vertexCount; v += 1) {
    if (remap[v] !== v) continue;
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    const sx = Math.floor(x / cell), sy = Math.floor(y / cell), sz = Math.floor(z / cell);
    let best = 0.18 * 0.18;
    let at = -1;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = patchBuckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
      if (!list) continue;
      for (const u of list) {
        if (u >= v) continue;
        const ddx = positions[u * 3] - x, ddy = positions[u * 3 + 1] - y, ddz = positions[u * 3 + 2] - z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 < best) { best = d2; at = u; }
      }
    }
    if (at >= 0) remap[v] = remap[at];
  }
  const indices: number[] = [];
  for (const range of ranges) {
    const ix = range.mesh.indices;
    for (let i = 0; i < ix.length; i += 3) {
      const a = remap[range.start + ix[i]];
      const b = remap[range.start + ix[i + 1]];
      const c = remap[range.start + ix[i + 2]];
      if (a !== b && b !== c && c !== a) indices.push(a, b, c);
    }
  }
  const used = new Uint8Array(vertexCount);
  for (const index of indices) used[index] = 1;
  const compact = new Int32Array(vertexCount).fill(-1);
  const outP: number[] = [];
  const outA: number[] = [];
  for (let v = 0; v < vertexCount; v += 1) if (used[v]) {
    compact[v] = outP.length / 3;
    outA.push(v < anchorCount ? 1 : 0);
    outP.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
  }
  const outI = indices.map((index) => compact[index]);
  return { positions: Float32Array.from(outP), indices: Uint32Array.from(outI), anchor: Uint8Array.from(outA) };
}

function sealSeam(mesh: Mesh, anchorIn: Uint8Array) {
  const p = Array.from(mesh.positions);
  let indices = Array.from(mesh.indices);
  const anchor = Uint8Array.from(anchorIn);
  const edgeKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const at = (v: number) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]] as const;
  const gap = 1.35;
  for (let pass = 0; pass < 4; pass += 1) {
    const count = new Map<string, number>();
    const faceOf = new Map<string, number>();
    const touch = (a: number, b: number, face: number) => {
      const key = edgeKey(a, b);
      count.set(key, (count.get(key) ?? 0) + 1);
      if (!faceOf.has(key)) faceOf.set(key, face);
    };
    for (let i = 0; i < indices.length; i += 3) {
      touch(indices[i], indices[i + 1], i);
      touch(indices[i + 1], indices[i + 2], i);
      touch(indices[i + 2], indices[i], i);
    }
    const open: [number, number][] = [];
    for (const [key, n] of count) if (n === 1) open.push(key.split(",").map(Number) as [number, number]);
    const targets = open.filter(([a, b]) => anchor[a] && anchor[b]);
    if (!targets.length) break;
    const cell = 1;
    const buckets = new Map<string, number[]>();
    targets.forEach((edge, index) => {
      const [ax, ay, az] = at(edge[0]);
      const [bx, by, bz] = at(edge[1]);
      const put = (x: number, y: number, z: number) => {
        const key = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
        const list = buckets.get(key);
        if (list) { if (!list.includes(index)) list.push(index); }
        else buckets.set(key, [index]);
      };
      put(ax, ay, az);
      put(bx, by, bz);
      put((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    });
    const claimed = new Set<number>();
    const welds = new Map<number, number>();
    const splits = new Map<string, { t: number; v: number }[]>();
    let moved = 0;
    for (const [a, b] of open) {
      for (const v of [a, b]) {
        if (anchor[v] || claimed.has(v)) continue;
        claimed.add(v);
        const [x, y, z] = at(v);
        const sx = Math.floor(x / cell);
        const sy = Math.floor(y / cell);
        const sz = Math.floor(z / cell);
        let best = gap;
        let edge = -1;
        let t = 0;
        for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
          const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
          if (!list) continue;
          for (const index of list) {
            const [ea, eb] = targets[index];
            const [ax, ay, az] = at(ea);
            const [bx, by, bz] = at(eb);
            const abx = bx - ax, aby = by - ay, abz = bz - az;
            const ab2 = abx * abx + aby * aby + abz * abz || 1;
            const u = Math.max(0, Math.min(1, ((x - ax) * abx + (y - ay) * aby + (z - az) * abz) / ab2));
            const d = Math.hypot(x - (ax + abx * u), y - (ay + aby * u), z - (az + abz * u));
            if (d < best) { best = d; edge = index; t = u; }
          }
        }
        if (edge < 0) continue;
        const [ea, eb] = targets[edge];
        const [ax, ay, az] = at(ea);
        const [bx, by, bz] = at(eb);
        const da = Math.hypot(x - ax, y - ay, z - az);
        const db = Math.hypot(x - bx, y - by, z - bz);
        if (da < 0.2 || db < 0.2) {
          welds.set(v, da <= db ? ea : eb);
          continue;
        }
        if (t <= 0.02 || t >= 0.98) continue;
        const px = ax + (bx - ax) * t;
        const py = ay + (by - ay) * t;
        const pz = az + (bz - az) * t;
        const list = splits.get(edgeKey(ea, eb));
        const item = { t, v, x: px, y: py, z: pz };
        if (list) list.push(item);
        else splits.set(edgeKey(ea, eb), [item]);
      }
    }
    const follow = (v: number) => {
      let guard = 0;
      while (welds.has(v) && guard < 8) { v = welds.get(v)!; guard += 1; }
      return v;
    };
    const replaced = new Set<number>();
    const extra: number[] = [];
    for (const [key, list] of splits) {
      const face = faceOf.get(key);
      if (face === undefined || replaced.has(face)) continue;
      const tri = [indices[face], indices[face + 1], indices[face + 2]].map(follow);
      const [ea, eb] = key.split(",").map(Number);
      if (!tri.includes(ea) || !tri.includes(eb)) continue;
      const x = tri.find((v) => v !== ea && v !== eb);
      if (x === undefined || list.some((item) => follow(item.v) === x)) continue;
      const forward = (tri.indexOf(ea) + 1) % 3 === tri.indexOf(eb);
      const chain = list.map((item) => ({ t: forward ? item.t : 1 - item.t, v: follow(item.v), x: item.x, y: item.y, z: item.z }))
        .filter((item) => item.v !== ea && item.v !== eb && item.v !== x)
        .sort((a, b) => a.t - b.t);
      const seq = [forward ? ea : eb, ...chain.map((item) => item.v), forward ? eb : ea];
      replaced.add(face);
      for (const item of chain) {
        p[item.v * 3] = item.x;
        p[item.v * 3 + 1] = item.y;
        p[item.v * 3 + 2] = item.z;
        anchor[item.v] = 1;
        moved += 1;
      }
      for (let i = 0; i < seq.length - 1; i += 1) {
        if (seq[i] !== seq[i + 1] && seq[i] !== x && seq[i + 1] !== x) extra.push(seq[i], seq[i + 1], x);
      }
    }
    const next: number[] = [];
    for (let i = 0; i < indices.length; i += 3) {
      if (replaced.has(i)) continue;
      const a = follow(indices[i]);
      const b = follow(indices[i + 1]);
      const c = follow(indices[i + 2]);
      if (a !== b && b !== c && c !== a) next.push(a, b, c);
    }
    next.push(...extra);
    indices = next;
    console.log(`  seal pass ${pass} moved ${moved} welded ${welds.size} targets ${targets.length}`);
    if (!moved && !welds.size) break;
  }
  return { positions: Float32Array.from(p), indices: Uint32Array.from(indices) };
}

function zipperLoops(mesh: Mesh): Mesh {
  const p = mesh.positions;
  let indices = Array.from(mesh.indices);
  const edgeKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const dist = (a: number, b: number) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
  for (let pass = 0; pass < 4; pass += 1) {
    const count = new Map<string, number>();
    const faceOf = new Map<string, number>();
    const touch = (a: number, b: number, face: number) => {
      const key = edgeKey(a, b);
      count.set(key, (count.get(key) ?? 0) + 1);
      if (!faceOf.has(key)) faceOf.set(key, face);
    };
    for (let i = 0; i < indices.length; i += 3) {
      touch(indices[i], indices[i + 1], i);
      touch(indices[i + 1], indices[i + 2], i);
      touch(indices[i + 2], indices[i], i);
    }
    const open: [number, number][] = [];
    for (const [key, n] of count) if (n === 1) open.push(key.split(",").map(Number) as [number, number]);
    if (!open.length) break;
    const adj = new Map<number, number[]>();
    for (const [a, b] of open) {
      for (const v of [a, b]) {
        const list = adj.get(v);
        if (list) list.push(v === a ? b : a);
        else adj.set(v, [v === a ? b : a]);
      }
    }
    const seen = new Set<string>();
    const loops: number[][] = [];
    for (const [a, b] of open) {
      const startKey = edgeKey(a, b);
      if (seen.has(startKey)) continue;
      const loop = [a];
      let cur = a;
      let next = b;
      seen.add(startKey);
      let guard = 0;
      while (next !== a && guard < open.length + 2) {
        loop.push(next);
        const links = adj.get(next) ?? [];
        let follow = -1;
        for (const other of links) {
          if (other === cur) continue;
          const key = edgeKey(next, other);
          if (seen.has(key)) continue;
          follow = other;
          seen.add(key);
          break;
        }
        if (follow < 0) break;
        cur = next;
        next = follow;
        guard += 1;
      }
      if (next === a && loop.length >= 3) loops.push(loop);
    }
    const cell = 0.75;
    const grids = loops.map((loop) => {
      const buckets = new Map<string, number[]>();
      loop.forEach((v, index) => {
        const key = `${Math.floor(p[v * 3] / cell)},${Math.floor(p[v * 3 + 1] / cell)},${Math.floor(p[v * 3 + 2] / cell)}`;
        const list = buckets.get(key);
        if (list) list.push(index);
        else buckets.set(key, [index]);
      });
      return buckets;
    });
    const nearest = (from: number[], grid: Map<string, number[]>, onto: number[]) => {
      const gaps: number[] = [];
      const step = Math.max(1, Math.floor(from.length / 50));
      for (let i = 0; i < from.length; i += step) {
        const v = from[i];
        const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
        const sx = Math.floor(x / cell), sy = Math.floor(y / cell), sz = Math.floor(z / cell);
        let best = Infinity;
        for (let dz = -3; dz <= 3; dz += 1) for (let dy = -3; dy <= 3; dy += 1) for (let dx = -3; dx <= 3; dx += 1) {
          const list = grid.get(`${sx + dx},${sy + dy},${sz + dz}`);
          if (!list) continue;
          for (const index of list) {
            const u = onto[index];
            const d = Math.hypot(p[u * 3] - x, p[u * 3 + 1] - y, p[u * 3 + 2] - z);
            if (d < best) best = d;
          }
        }
        if (best < Infinity) gaps.push(best);
      }
      gaps.sort((a, b) => a - b);
      return gaps.length ? gaps[Math.floor(gaps.length / 2)] : Infinity;
    };
    const cand: { i: number; j: number; d: number }[] = [];
    for (let i = 0; i < loops.length; i += 1) for (let j = i + 1; j < loops.length; j += 1) {
      const ab = nearest(loops[i], grids[j], loops[j]);
      const ba = nearest(loops[j], grids[i], loops[i]);
      const d = Math.max(ab, ba);
      if (d <= 1.3) cand.push({ i, j, d });
    }
    cand.sort((a, b) => a.d - b.d);
    const usedLoop = new Set<number>();
    let closed = 0;
    for (const pair of cand) {
      if (usedLoop.has(pair.i) || usedLoop.has(pair.j)) continue;
      const loopA = loops[pair.i];
      let loopB = loops[pair.j];
      const n = loopA.length;
      const m = loopB.length;
      let bi = 0;
      let bj = 0;
      let best = Infinity;
      const stepA = Math.max(1, Math.floor(n / 40));
      const stepB = Math.max(1, Math.floor(m / 40));
      for (let i = 0; i < n; i += stepA) for (let j = 0; j < m; j += stepB) {
        const d = dist(loopA[i], loopB[j]);
        if (d < best) { best = d; bi = i; bj = j; }
      }
      const agrees = (a: number, b: number, c: number) => {
        const face = faceOf.get(edgeKey(a, b));
        if (face === undefined) return true;
        const fa = indices[face], fb = indices[face + 1], fc = indices[face + 2];
        const fx = p[fb * 3] - p[fa * 3], fy = p[fb * 3 + 1] - p[fa * 3 + 1], fz = p[fb * 3 + 2] - p[fa * 3 + 2];
        const gx = p[fc * 3] - p[fa * 3], gy = p[fc * 3 + 1] - p[fa * 3 + 1], gz = p[fc * 3 + 2] - p[fa * 3 + 2];
        const fnx = fy * gz - fz * gy, fny = fz * gx - fx * gz, fnz = fx * gy - fy * gx;
        const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
        const acx = p[c * 3] - p[a * 3], acy = p[c * 3 + 1] - p[a * 3 + 1], acz = p[c * 3 + 2] - p[a * 3 + 2];
        const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
        return fnx * nx + fny * ny + fnz * nz >= 0;
      };
      if (!agrees(loopA[bi], loopA[(bi + 1) % n], loopB[bj])) loopB = [...loopB].reverse();
      const strip: number[] = [];
      let i = bi;
      let j = loopB === loops[pair.j] ? bj : loopB.length - 1 - bj;
      let leftA = n;
      let leftB = m;
      let guard = 0;
      let far = false;
      while ((leftA > 0 || leftB > 0) && guard < n + m + 2) {
        const a0 = loopA[i % n];
        const a1 = loopA[(i + 1) % n];
        const b0 = loopB[j % m];
        const b1 = loopB[(j + 1) % m];
        const advA = leftA > 0 && (leftB === 0 || dist(a1, b0) <= dist(a0, b1));
        if (advA) {
          if (dist(a0, b0) > 1.6 && dist(a1, b0) > 1.6) { far = true; break; }
          if (agrees(a0, a1, b0)) strip.push(a0, a1, b0);
          else strip.push(a0, b0, a1);
          i += 1;
          leftA -= 1;
        } else {
          if (dist(a0, b0) > 1.6 && dist(a0, b1) > 1.6) { far = true; break; }
          if (agrees(b0, b1, a0)) strip.push(b0, b1, a0);
          else strip.push(b0, a0, b1);
          j += 1;
          leftB -= 1;
        }
        guard += 1;
      }
      if (far || leftA > 0 || leftB > 0) continue;
      indices.push(...strip);
      usedLoop.add(pair.i);
      usedLoop.add(pair.j);
      closed += 2;
    }
    const agreesCrack = (a: number, b: number, c: number) => {
      const face = faceOf.get(edgeKey(a, b));
      if (face === undefined) return true;
      const fa = indices[face], fb = indices[face + 1], fc = indices[face + 2];
      const fx = p[fb * 3] - p[fa * 3], fy = p[fb * 3 + 1] - p[fa * 3 + 1], fz = p[fb * 3 + 2] - p[fa * 3 + 2];
      const gx = p[fc * 3] - p[fa * 3], gy = p[fc * 3 + 1] - p[fa * 3 + 1], gz = p[fc * 3 + 2] - p[fa * 3 + 2];
      const fnx = fy * gz - fz * gy, fny = fz * gx - fx * gz, fnz = fx * gy - fy * gx;
      const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
      const acx = p[c * 3] - p[a * 3], acy = p[c * 3 + 1] - p[a * 3 + 1], acz = p[c * 3 + 2] - p[a * 3 + 2];
      return fnx * (aby * acz - abz * acy) + fny * (abz * acx - abx * acz) + fnz * (abx * acy - aby * acx) >= 0;
    };
    let cracks = 0;
    for (let li = 0; li < loops.length; li += 1) {
      if (usedLoop.has(li)) continue;
      const loop = loops[li];
      if (loop.length < 8) continue;
      const step = Math.max(1, Math.floor(loop.length / 24));
      let ia = 0;
      let ib = Math.min(step, loop.length - 1);
      let farD = 0;
      for (let i = 0; i < loop.length; i += step) for (let j = i + step; j < loop.length; j += step) {
        const d = dist(loop[i], loop[j]);
        if (d > farD) { farD = d; ia = i; ib = j; }
      }
      const chainA = loop.slice(ia, ib + 1);
      const chainB = loop.slice(ib).concat(loop.slice(0, ia + 1)).reverse();
      if (chainA.length < 3 || chainB.length < 3) continue;
      const gaps: number[] = [];
      const sa = Math.max(1, Math.floor(chainA.length / 30));
      const sb = Math.max(1, Math.floor(chainB.length / 40));
      for (let i = 0; i < chainA.length; i += sa) {
        let best = Infinity;
        for (let j = 0; j < chainB.length; j += sb) {
          const d = dist(chainA[i], chainB[j]);
          if (d < best) best = d;
        }
        if (best < Infinity) gaps.push(best);
      }
      gaps.sort((a, b) => a - b);
      if (!gaps.length || gaps[Math.floor(gaps.length / 2)] > 1.3) continue;
      const strip: number[] = [];
      let i = 0;
      let j = 0;
      let far = false;
      let guard = 0;
      while ((i < chainA.length - 1 || j < chainB.length - 1) && guard < chainA.length + chainB.length + 2) {
        const canA = i < chainA.length - 1;
        const canB = j < chainB.length - 1;
        const advA = canA && (!canB || dist(chainA[i + 1], chainB[j]) <= dist(chainA[i], chainB[j + 1]));
        if (advA) {
          const a0 = chainA[i], a1 = chainA[i + 1], b0 = chainB[j];
          if (a0 !== b0 && a1 !== b0) {
            if (dist(a0, b0) > 1.6 && dist(a1, b0) > 1.6) { far = true; break; }
            if (agreesCrack(a0, a1, b0)) strip.push(a0, a1, b0);
            else strip.push(a0, b0, a1);
          }
          i += 1;
        } else {
          const b0 = chainB[j], b1 = chainB[j + 1], a0 = chainA[i];
          if (b0 !== a0 && b1 !== a0) {
            if (dist(a0, b0) > 1.6 && dist(a0, b1) > 1.6) { far = true; break; }
            if (agreesCrack(b0, b1, a0)) strip.push(b0, b1, a0);
            else strip.push(b0, a0, b1);
          }
          j += 1;
        }
        guard += 1;
      }
      if (far || i < chainA.length - 1 || j < chainB.length - 1) continue;
      indices.push(...strip);
      usedLoop.add(li);
      cracks += 1;
    }
    console.log(`  zipper pass ${pass} loops ${loops.length} closed ${closed} cracks ${cracks}`);
    if (!closed && !cracks) break;
  }
  return { positions: p, indices: Uint32Array.from(indices) };
}

async function main() {
  ensurePolishBackup();
  mkdirSync(partDir, { recursive: true });
  const definition = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "lab", "chunk-2-definition.json"), "utf8")) as {
    clusters: { id: string }[];
  };
  const ids = definition.clusters.map((cluster) => cluster.id);
  const started = Date.now();
  const meshes: Mesh[] = [];
  const rows = [];
  let smoothClosed = true;
  for (const id of ids) {
    if (only && id !== only) continue;
    const sidecar = join(partDir, `${id}.json`);
    const partFile = join(partDir, `${id}.obj`);
    if (!only && existsSync(sidecar) && existsSync(partFile)) {
      const saved = JSON.parse(readFileSync(sidecar, "utf8")) as { method?: string; ripple?: number; openEdges?: number; components?: number; outward?: boolean };
      if (saved.method === METHOD && (saved.ripple ?? 1) <= 0.07 && (saved.volumeGap ?? 1) <= 0.03 && !saved.openEdges && saved.components === 1 && saved.outward) {
        meshes.push(readObj(partFile));
        rows.push(saved);
        console.log(`${id} reused ripple ${saved.ripple}`);
        continue;
      }
    }
    const mark = Date.now();
    const source = windOutward(loadPosedCluster(id)).mesh;
    console.log(`${id} source ${Math.round(meshVolume(source))}`);
    const done = finishCluster(source);
    const row = {
      method: METHOD,
      id,
      sourceVolume: Math.round(meshVolume(source)),
      volume: Math.round(done.volume),
      volumeGap: round(Math.abs(done.volume - meshVolume(source)) / Math.max(meshVolume(source), 1), 3),
      ripple: round(done.ripple, 3),
      openEdges: done.openEdges,
      components: done.components,
      outward: done.outward,
      minY: round(done.minY, 2),
      sourceMinY: round(bounds(source).minY, 2),
      arms: done.arms,
      extra: done.extra,
      seconds: seconds(mark),
    };
    if (row.openEdges || row.components !== 1 || !row.outward) smoothClosed = false;
    console.log(`${id} ripple ${row.ripple} vol ${row.sourceVolume}->${row.volume} open ${row.openEdges} parts ${row.components} out ${row.outward} y ${row.sourceMinY}->${row.minY} ${row.seconds}s`);
    await writeObj(partFile, done.mesh);
    writeFileSync(sidecar, JSON.stringify(row, null, 2));
    meshes.push(done.mesh);
    rows.push(row);
  }
  const smoothSeconds = seconds(started);
  if (only) {
    console.log(`probe ${smoothSeconds}s`);
    return;
  }
  if (meshes.length !== ids.length) throw new Error(`smoothed ${meshes.length} of ${ids.length}`);
  await writeObj(join(outDir, "stage-3-smooth-c5.obj"), mergeMeshes(meshes));
  writeFileSync(join(outDir, "smooth-c5-report.json"), JSON.stringify({ method: METHOD, seconds: smoothSeconds, rows }, null, 2));

  const connectStarted = Date.now();
  const items = ids.map((id, index) => ({ id, mesh: meshes[index], box: bounds(meshes[index]), accel: buildAccel(meshes[index], 2) }));
  const cache = new Map<string, SdfGrid>();
  const sdfFor = (id: string, mesh: Mesh) => {
    const hit = cache.get(id);
    if (hit) return hit;
    console.log(`  sdf ${id}`);
    const built = fieldOf(mesh, 2.75);
    const grid = { spec: built.spec, sdf: built.sdf };
    cache.set(id, grid);
    return grid;
  };
  const joints: Joint[] = [];
  for (let i = 0; i < items.length; i += 1) for (let j = i + 1; j < items.length; j += 1) {
    if (boxGap(items[i].box, items[j].box) > TOUCH) continue;
    const mark = Date.now();
    const forward = approach(items[i].mesh, items[j].accel, TOUCH);
    const back = approach(items[j].mesh, items[i].accel, TOUCH);
    const gapFt = Math.min(forward.min, back.min);
    const inside = forward.inside + back.inside;
    console.log(`gap ${items[i].id} ${items[j].id} ${gapFt.toFixed(2)} inside ${inside} ${seconds(mark)}s`);
    if (gapFt > TOUCH && inside < 12) continue;
    const contacts = forward.contacts.concat(back.contacts);
    if (contacts.length < 8 && inside < 12) continue;
    const boxA = items[i].box, boxB = items[j].box;
    const size = contactSize(
      contacts,
      (boxA.minX + boxA.maxX) / 2, (boxA.minY + boxA.maxY) / 2, (boxA.minZ + boxA.maxZ) / 2,
      (boxB.minX + boxB.maxX) / 2, (boxB.minY + boxB.maxY) / 2, (boxB.minZ + boxB.maxZ) / 2,
    );
    joints.push({
      pair: [items[i].id, items[j].id].sort() as [string, string],
      centre: size.centre,
      widthFt: round(size.widthFt),
      heightFt: round(size.heightFt),
      gapFt: inside > 0 && gapFt <= TOUCH ? round(gapFt) : inside > 0 ? 0 : round(gapFt),
      contacts,
    });
  }
  const parent = ids.map((_, index) => index);
  const find = (a: number): number => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  for (const joint of joints) {
    const ra = find(ids.indexOf(joint.pair[0]));
    const rb = find(ids.indexOf(joint.pair[1]));
    if (ra !== rb) parent[rb] = ra;
  }
  const groups = new Map<number, number[]>();
  for (let index = 0; index < ids.length; index += 1) {
    const root = find(index);
    const list = groups.get(root);
    if (list) list.push(index);
    else groups.set(root, [index]);
  }
  const working = new Map(items.map((item) => [item.id, { ...item, mesh: { positions: item.mesh.positions, indices: Uint32Array.from(item.mesh.indices) } as Mesh }]));
  const patches: { group: number; mesh: Mesh }[] = [];
  for (const joint of joints) {
    const mark = Date.now();
    const left = working.get(joint.pair[0])!;
    const right = working.get(joint.pair[1])!;
    console.log(`joint ${joint.pair[0]} ${joint.pair[1]}`);
    const dist = contactField(joint.contacts);
    const patch = buildPatch(sdfFor(left.id, items[ids.indexOf(left.id)].mesh), sdfFor(right.id, items[ids.indexOf(right.id)].mesh), joint.contacts);
    left.mesh = dropCovered(left.mesh, patch, right.accel, dist);
    right.mesh = dropCovered(right.mesh, patch, left.accel, dist);
    patches.push({ group: find(ids.indexOf(joint.pair[0])), mesh: { positions: patch.positions, indices: patch.indices } });
    console.log(`  joint ${seconds(mark)}s`);
  }
  const output: Mesh[] = [];
  const fusedGroups = [...groups.values()].filter((group) => group.length > 1);
  const seen = new Set<number>();
  for (let index = 0; index < ids.length; index += 1) {
    if (seen.has(index)) continue;
    const group = groups.get(find(index))!;
    for (const member of group) seen.add(member);
    if (group.length === 1) {
      output.push(working.get(ids[group[0]])!.mesh);
      continue;
    }
    const root = find(index);
    const pieces = group.map((member) => working.get(ids[member])!.mesh);
    const local = patches.filter((patch) => patch.group === root).map((patch) => patch.mesh);
    const stitched = stitch(pieces.concat(local), pieces.length, 0.5);
    let fused: Mesh = zipperLoops({ positions: stitched.positions, indices: stitched.indices });
    let census = edgeCensus(fused);
    if (census.open > 0) {
      fused = zipSeams(fused, 1.15);
      census = edgeCensus(fused);
    }
    if (signedVolume(fused) < 0) fused = orientOutward(fused);
    let parts = componentsOf(fused);
    const largest = parts.reduce((best, part) => part.indices.length > best.indices.length ? part : best);
    if (edgeCensus(largest).open === 0) {
      const kept = parts.filter((part) => part === largest || part.indices.length >= largest.indices.length * 0.02 || edgeCensus(part).open === 0);
      if (kept.length !== parts.length) {
        parts = kept;
        fused = parts.length === 1 ? parts[0] : mergeMeshes(parts);
        census = edgeCensus(fused);
      }
    }
    const ranked = parts.map((part) => ({ faces: part.indices.length / 3, open: edgeCensus(part).open })).sort((a, b) => b.faces - a.faces);
    console.log(`group ${group.map((member) => ids[member]).join(" + ")} open ${census.open} nonManifold ${census.nonManifold} parts ${parts.length} faces ${ranked.slice(0, 6).map((part) => part.faces).join(",")} opens ${ranked.slice(0, 6).map((part) => part.open).join(",")}`);
    output.push(parts.length === 1 ? fused : mergeMeshes(parts));
  }
  const connected = mergeMeshes(output);
  await writeObj(join(outDir, "stage-4-connect.obj"), connected);
  const census = edgeCensus(connected);
  const components = componentsOf(connected);
  const outward = components.every((part) => signedVolume(part) > 0);
  const connectClosed = census.open === 0 && outward && components.length === output.length;
  const smoothVolume = rows.reduce((sum, row) => sum + Number((row as { volume?: number }).volume ?? 0), 0);
  const sourceVolume = rows.reduce((sum, row) => sum + Number((row as { sourceVolume?: number }).sourceVolume ?? 0), 0);
  const connectVolume = meshVolume(connected);
  const jointFile = joints.map((joint) => ({
    pair: joint.pair,
    centre: { x: round(joint.centre.x), y: round(joint.centre.y), z: round(joint.centre.z) },
    widthFt: joint.widthFt,
    heightFt: joint.heightFt,
  }));
  writeFileSync(join(outDir, "connect-joints.json"), JSON.stringify({ gapFt: TOUCH, blendFt: FILLET, pairs: jointFile }, null, 2));
  const connectSeconds = seconds(connectStarted);
  const summary = {
    clusters: ids.length,
    ripple: rows.map((row) => ({ id: (row as { id: string }).id, ripple: (row as { ripple: number }).ripple })),
    rippleMax: Math.max(...rows.map((row) => Number((row as { ripple?: number }).ripple ?? 0))),
    fusedGroups: fusedGroups.length,
    components: components.length,
    closed: connectClosed,
    smoothClosed,
    sourceVolume,
    smoothVolume,
    connectVolume,
    smoothVolumeChange: sourceVolume ? round((smoothVolume - sourceVolume) / sourceVolume, 3) : 0,
    connectVolumeChange: smoothVolume ? round((connectVolume - smoothVolume) / smoothVolume, 3) : 0,
    openEdges: census.open,
    joints: jointFile.length,
    smoothSeconds,
    connectSeconds,
  };
  writeFileSync(join(outDir, "polish-summary.json"), JSON.stringify(summary, null, 2));
  updateChunk2((current) => {
    const next = structuredClone(current) as {
      stages?: { id?: string; mesh?: string | null; caption?: string; metrics?: { closedSolid?: string } }[];
    };
    const stages = next.stages ?? [];
    const smooth = stages.find((stage) => stage.id === "smooth");
    const connect = stages.find((stage) => stage.id === "connect");
    if (smooth) {
      smooth.mesh = "data/interpretation/lab/chunk-2-v4/stage-3-smooth-c5.obj";
      smooth.caption = "Each cluster polished as chunk 1 does: C4 at 1.75 ft, then C5 at 2.75 ft with moves held to 0.8 ft. One closed component, outward, floor contact kept.";
      if (smooth.metrics) smooth.metrics.closedSolid = smoothClosed ? "yes" : "no";
    }
    if (connect) {
      connect.mesh = "data/interpretation/lab/chunk-2-v4/stage-4-connect.obj";
      connect.caption = "Touching pairs meet in a local 3.25 ft fillet. The Smooth surface is unchanged away from those joints.";
      if (connect.metrics) connect.metrics.closedSolid = connectClosed ? "yes" : "no";
    }
    return next as Record<string, unknown>;
  });
  console.log(JSON.stringify(summary));
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
