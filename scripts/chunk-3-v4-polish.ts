/**
 * Chunk 3 Smooth redone as chunk 1's two-pass polish, then a local Connect.
 * Close/open, then C4 (sigma 1.75 ft, 45 Taubin), then C5 (sigma 2.75 ft,
 * moves held to 0.8 ft from C4). Connect builds a fillet only around each
 * touching pair and leaves every other Smooth vertex where it is.
 * Writes chunk-3-v4 meshes only. The chunk-3 catalogue entry is the only
 * write in chunks.json, re-read immediately before that write.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";
import {
  anchorScale,
  armColumns,
  blurGaussian,
  bounds,
  capHoles,
  closestPoint,
  componentsOf,
  edgeCensus,
  edt,
  faceBuckets,
  gapAndPatch,
  largestMesh,
  occupy,
  outward,
  patchMetrics,
  pinBottom,
  sampleSdf,
  sdfOf,
  signedVolume,
  smin,
  surfaceNets,
  taubinPasses,
  weld,
  closeOpen,
  type Field,
} from "./chunk-3-v4-build";

const CELL = 0.25;
const METHOD = "c4-then-c5-v1";
const TOUCH = 0.5;
const FILLET = 3.25;
const CUT = 3.05;
const PATCH_KEEP = 3.45;
const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-3-v4");
const clusterDir = join(outDir, "clusters");
const partDir = join(outDir, "smooth-c5-parts");
const lab = join(process.cwd(), "data", "interpretation", "lab");
const only = process.env.ONLY ?? "";

type Joint = {
  pair: [string, string];
  centre: { x: number; y: number; z: number };
  widthFt: number;
  heightFt: number;
  gapFt: number;
  points: { x: number; y: number; z: number }[];
};

function seconds(since: number) {
  return Math.round((Date.now() - since) / 100) / 10;
}

function round(value: number, digits = 2) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function idOf(nx: number, ny: number, x: number, y: number, z: number) {
  return x + nx * (y + ny * z);
}

function finishClosed(mesh: Mesh) {
  let out = outward(largestMesh(weld(capHoles(mesh), 0.01)));
  const census = edgeCensus(out);
  if (census.open) out = outward(largestMesh(weld(capHoles(out), 0.04)));
  return out;
}

function fieldOf(mesh: Mesh, sigma: number) {
  const grid = occupy(mesh, CELL, sigma * 3 + CELL * 2);
  const cells = grid.nx * grid.ny * grid.nz;
  console.log(`  field ${grid.nx}x${grid.ny}x${grid.nz} (${(cells / 1e6).toFixed(1)}M) sigma ${sigma}`);
  return { grid, sdf: sdfOf(grid.solid, grid), solid: grid.solid };
}

function mixArms(sharp: Float32Array, broad: Float32Array, grid: Field, solid: Uint8Array) {
  const arms = armColumns(solid, grid);
  if (arms.arms <= 0) return { sdf: broad, arms: 0 };
  const mild = blurGaussian(sharp, grid, 0.9);
  const { nx, ny } = grid;
  const mixed = new Float32Array(broad.length);
  for (let i = 0; i < broad.length; i += 1) {
    const x = i % nx;
    const z = Math.floor(i / (nx * ny));
    const reach = arms.reach[x + nx * z];
    if (reach <= 0) mixed[i] = mild[i];
    else if (reach < 8) mixed[i] = mild[i] * (1 - reach / 8) + broad[i] * (reach / 8);
    else mixed[i] = broad[i];
  }
  return { sdf: mixed, arms: arms.arms };
}

function pickSurface(grid: Field, sdf: Float32Array, target: number, minY: number) {
  let best: Mesh | null = null;
  let bestAny: Mesh | null = null;
  let bestGap = Infinity;
  let bestScore = Infinity;
  let low = -0.45;
  let high = 1.35;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const iso = (low + high) / 2;
    let trial = surfaceNets(grid, sdf, iso);
    if (!trial.indices.length) { low = iso; continue; }
    trial = outward(largestMesh(weld(trial)));
    const volume = meshVolume(trial);
    const yGap = Math.abs(bounds(trial).minY - minY);
    const gap = target > 0 ? Math.abs(volume - target) / target : 0;
    const yOk = yGap <= 0.45;
    const score = gap + (yOk ? 0 : yGap);
    if (gap < bestGap) { bestAny = trial; bestGap = gap; }
    if (yOk && score < bestScore) { best = trial; bestScore = score; }
    if (volume > target) high = iso; else low = iso;
    if (gap <= 0.03 && yOk) { best = trial; break; }
  }
  if (!best) best = bestAny;
  if (!best) throw new Error("polish produced an empty surface");
  return best;
}

function seat(mesh: Mesh, sourceMinY: number) {
  const y = bounds(mesh).minY;
  const dy = sourceMinY - y;
  if (Math.abs(dy) < 0.01 || Math.abs(dy) > 0.85) return mesh;
  const positions = mesh.positions;
  for (let i = 1; i < positions.length; i += 3) positions[i] += dy;
  return mesh;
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

function clampToMesh(source: Mesh, result: Mesh, limit: number) {
  const buckets = faceBuckets(source, 4);
  const sp = source.positions;
  const p = result.positions;
  const cell = 1;
  const hash = new Map<string, number[]>();
  for (let v = 0; v < sp.length / 3; v += 1) {
    const key = `${Math.floor(sp[v * 3] / cell)},${Math.floor(sp[v * 3 + 1] / cell)},${Math.floor(sp[v * 3 + 2] / cell)}`;
    const list = hash.get(key);
    if (list) list.push(v); else hash.set(key, [v]);
  }
  let max = 0;
  let pulled = 0;
  for (let v = 0; v < p.length / 3; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const x0 = Math.floor(x / cell), y0 = Math.floor(y / cell), z0 = Math.floor(z / cell);
    let best = Infinity;
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = hash.get(`${x0 + dx},${y0 + dy},${z0 + dz}`);
      if (!list) continue;
      for (const u of list) {
        const d = Math.hypot(x - sp[u * 3], y - sp[u * 3 + 1], z - sp[u * 3 + 2]);
        if (d < best) best = d;
      }
    }
    if (best <= limit) { if (best > max) max = best; continue; }
    const hit = closestPoint(source, buckets, x, y, z);
    const d = hit.d < 30 ? hit.d : best;
    if (d > max) max = d;
    if (d > limit && d < 30) {
      const scale = limit / d;
      p[v * 3] = hit.x + (x - hit.x) * scale;
      p[v * 3 + 1] = hit.y + (y - hit.y) * scale;
      p[v * 3 + 2] = hit.z + (z - hit.z) * scale;
      pulled += 1;
      if (limit > max) max = limit;
    }
  }
  return { max, pulled };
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

/** Short-wave height against the surface's own low-pass. The slow bulge is removed, matching chunk 1's 4 ft ripple. */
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
    if (list) list.push(v); else buckets.set(key, [v]);
  }
  const sigma = 2.75;
  const rad = 8;
  const reach = Math.ceil(rad / cell);
  const step = Math.max(1, Math.floor(count / 4500));
  const samples: { x: number; y: number; z: number; h: number }[] = [];
  for (let v = 0; v < count; v += step) {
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
        if (d2 > rad * rad) continue;
        const w = Math.exp(-0.5 * d2 / (sigma * sigma));
        sx += p[u * 3] * w; sy += p[u * 3 + 1] * w; sz += p[u * 3 + 2] * w;
        wsum += w;
      }
    }
    if (wsum < 1e-6) continue;
    const h = (x - sx / wsum) * (nrm.nx[v] / nl) + (y - sy / wsum) * (nrm.ny[v] / nl) + (z - sz / wsum) * (nrm.nz[v] / nl);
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
    const pass = (input: Float64Array, axis: 0 | 1 | 2) => {
      const out = new Float64Array(input.length);
      const n = axis === 0 ? tnx : axis === 1 ? tny : tnz;
      const aN = axis === 0 ? tny : tnx;
      const bN = axis === 2 ? tny : tnz;
      for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
        for (let t = 0; t < n; t += 1) {
          let acc = 0, w = 0;
          const lo = Math.max(0, t - 2), hi = Math.min(n - 1, t + 2);
          for (let k = lo; k <= hi; k += 1) {
            const wk = 3 - Math.abs(k - t);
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

function polishC4(mesh: Mesh, floorY: number) {
  const target = meshVolume(mesh);
  const box = bounds(mesh);
  const built = fieldOf(mesh, 1.75);
  const broad = blurGaussian(built.sdf, built.grid, 1.75);
  const mixed = mixArms(built.sdf, broad, built.grid, built.solid);
  let out = pickSurface(built.grid, mixed.sdf, target, box.minY);
  out = taubinPasses(out, 45, pinBottom(out, bounds(out).minY));
  out = outward(out);
  anchorScale(out, target, bounds(out).minY);
  out = seat(out, floorY);
  out = finishClosed(out);
  const volume = meshVolume(out);
  return { mesh: out, volume, gap: target > 0 ? Math.abs(volume - target) / target : 0, arms: mixed.arms };
}

function polishC5(previous: Mesh, floorY: number) {
  const target = meshVolume(previous);
  const box = bounds(previous);
  const built = fieldOf(previous, 2.75);
  const broad = blurGaussian(built.sdf, built.grid, 2.75);
  const mixed = mixArms(built.sdf, broad, built.grid, built.solid);
  const field = new Float32Array(mixed.sdf.length);
  for (let i = 0; i < field.length; i += 1) {
    const sharp = built.sdf[i];
    const blurred = mixed.sdf[i];
    if (sharp > 0.8) field[i] = Math.max(blurred, sharp - 0.8);
    else if (sharp < -0.8) field[i] = Math.min(blurred, sharp + 0.8);
    else field[i] = blurred;
  }
  let out = pickSurface(built.grid, field, target, box.minY);
  const census = edgeCensus(out);
  const parts = componentsOf(out).length;
  const netGap = target > 0 ? Math.abs(meshVolume(out) - target) / target : 0;
  console.log(`  C5 net parts ${parts} open ${census.open} gap ${(netGap * 100).toFixed(1)}%`);
  if (parts !== 1 || census.open > 0 || netGap > 0.06) {
    const origin = Float32Array.from(previous.positions);
    out = taubinPasses({ positions: Float32Array.from(origin), indices: previous.indices }, 24, pinBottom(previous, box.minY));
    limitSpan(out, origin, 0.8);
    anchorScale(out, target, box.minY);
    limitSpan(out, origin, 0.8);
  } else {
    out = taubinPasses(out, 24, pinBottom(out, bounds(out).minY));
    out = outward(out);
    clampToMesh(previous, out, 0.8);
    anchorScale(out, target, bounds(out).minY);
    clampToMesh(previous, out, 0.8);
  }
  out = seat(out, floorY);
  const move = clampToMesh(previous, out, 0.8);
  anchorScale(out, target, bounds(previous).minY);
  const move2 = clampToMesh(previous, out, 0.8);
  out = finishClosed(out);
  const volume = meshVolume(out);
  return {
    mesh: out,
    volume,
    gap: target > 0 ? Math.abs(volume - target) / target : 0,
    arms: mixed.arms,
    maxFt: Math.max(move.max, move2.max),
  };
}

function relax(mesh: Mesh, steps: number) {
  const src = mesh.positions;
  const count = src.length / 3;
  const degree = new Int32Array(count);
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    degree[ix[i]] += 2; degree[ix[i + 1]] += 2; degree[ix[i + 2]] += 2;
  }
  const off = new Int32Array(count + 1);
  for (let v = 0; v < count; v += 1) off[v + 1] = off[v] + degree[v];
  const nbr = new Int32Array(off[count]);
  const fill = new Int32Array(count);
  const link = (a: number, b: number) => { const at = off[a] + fill[a]; nbr[at] = b; fill[a] += 1; };
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    link(a, b); link(b, a); link(b, c); link(c, b); link(c, a); link(a, c);
  }
  const floor = bounds(mesh).minY;
  let cur = Float32Array.from(src);
  for (let step = 0; step < steps; step += 1) {
    const next = Float32Array.from(cur);
    for (let v = 0; v < count; v += 1) {
      const start = off[v], end = off[v + 1];
      if (start === end || cur[v * 3 + 1] <= floor + 0.8) continue;
      let x = 0, y = 0, z = 0;
      for (let k = start; k < end; k += 1) {
        x += cur[nbr[k] * 3]; y += cur[nbr[k] * 3 + 1]; z += cur[nbr[k] * 3 + 2];
      }
      const inv = 1 / (end - start);
      const fade = cur[v * 3 + 1] < floor + 2.4 ? (cur[v * 3 + 1] - floor - 0.8) / 1.6 : 1;
      next[v * 3] = cur[v * 3] + 0.45 * fade * (x * inv - cur[v * 3]);
      next[v * 3 + 1] = cur[v * 3 + 1] + 0.45 * fade * (y * inv - cur[v * 3 + 1]);
      next[v * 3 + 2] = cur[v * 3 + 2] + 0.45 * fade * (z * inv - cur[v * 3 + 2]);
    }
    cur = next;
  }
  return { positions: cur, indices: mesh.indices };
}

function smoothCluster(source: Mesh) {
  const floorY = bounds(source).minY;
  console.log("  close/open");
  const morph = closeOpen(source).mesh;
  const morphFloor = bounds(morph).minY;
  console.log("  C4");
  const c4 = polishC4(morph, floorY);
  console.log(`  C4 volume ${Math.round(c4.volume)} gap ${(c4.gap * 100).toFixed(1)}% y ${bounds(c4.mesh).minY.toFixed(2)}`);
  console.log("  C5");
  const c5 = polishC5(c4.mesh, floorY);
  let mesh = seat(c5.mesh, floorY);
  let ripple = rippleRms(mesh);
  let extra = 0;
  while (ripple > 0.05 && extra < 3) {
    extra += 1;
    const before = { positions: Float32Array.from(mesh.positions), indices: mesh.indices };
    const beforeRipple = ripple;
    console.log(`  ripple ${beforeRipple.toFixed(3)}, relax ${extra}`);
    mesh = relax(mesh, 8);
    mesh = seat(mesh, floorY);
    clampToMesh(c4.mesh, mesh, 0.8);
    anchorScale(mesh, meshVolume(c4.mesh), morphFloor);
    clampToMesh(c4.mesh, mesh, 0.8);
    mesh = finishClosed(mesh);
    ripple = rippleRms(mesh);
    console.log(`  relax -> ${ripple.toFixed(3)}`);
    if (ripple >= beforeRipple - 0.001) {
      mesh = before;
      ripple = beforeRipple;
      break;
    }
  }
  const move = clampToMesh(c4.mesh, mesh, 0.8);
  const census = edgeCensus(mesh);
  const parts = componentsOf(mesh);
  return {
    mesh,
    ripple,
    openEdges: census.open,
    components: parts.length,
    outward: signedVolume(mesh) > 0,
    volume: meshVolume(mesh),
    c4Volume: c4.volume,
    gap: c5.gap,
    maxFt: Math.max(c5.maxFt, move.max),
    minY: bounds(mesh).minY,
    arms: c5.arms || c4.arms,
    extra,
  };
}

function thinPoints(points: { x: number; y: number; z: number }[]) {
  const cell = 0.4;
  const map = new Map<string, { x: number; y: number; z: number }>();
  for (const point of points) {
    const key = `${Math.floor(point.x / cell)},${Math.floor(point.y / cell)},${Math.floor(point.z / cell)}`;
    if (!map.has(key)) map.set(key, point);
  }
  return [...map.values()];
}

function distanceSampler(points: { x: number; y: number; z: number }[], cell = 0.5) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x; if (point.y < minY) minY = point.y; if (point.z < minZ) minZ = point.z;
    if (point.x > maxX) maxX = point.x; if (point.y > maxY) maxY = point.y; if (point.z > maxZ) maxZ = point.z;
  }
  const pad = 6;
  const ox = Math.floor((minX - pad) / cell) * cell;
  const oy = Math.floor((minY - pad) / cell) * cell;
  const oz = Math.floor((minZ - pad) / cell) * cell;
  const nx = Math.ceil((maxX + pad - ox) / cell) + 1;
  const ny = Math.ceil((maxY + pad - oy) / cell) + 1;
  const nz = Math.ceil((maxZ + pad - oz) / cell) + 1;
  if (nx * ny * nz > 12_000_000) return distanceSampler(points, cell * 2);
  const field: Field = { ox, oy, oz, nx, ny, nz, cell };
  const seed = new Uint8Array(nx * ny * nz);
  for (const point of points) {
    const x = Math.round((point.x - ox) / cell);
    const y = Math.round((point.y - oy) / cell);
    const z = Math.round((point.z - oz) / cell);
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
    seed[idOf(nx, ny, x, y, z)] = 1;
  }
  const squared = edt(seed, nx, ny, nz);
  const distance = new Float32Array(seed.length);
  for (let i = 0; i < distance.length; i += 1) distance[i] = Math.sqrt(Math.max(0, squared[i])) * cell;
  return (x: number, y: number, z: number) => {
    if (x < ox || y < oy || z < oz || x > ox + nx * cell || y > oy + ny * cell || z > oz + nz * cell) return 99;
    return sampleSdf(field, distance, x, y, z);
  };
}

function rayTriY(xw: number, zw: number, p: Float32Array, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const px = acz, pz = -acx;
  const det = abx * px + abz * pz;
  if (Math.abs(det) < 1e-8) return null;
  const inv = 1 / det;
  const tx = xw - ax, ty = -ay, tz = zw - az;
  const u = (tx * px + tz * pz) * inv;
  if (u < -1e-5 || u > 1 + 1e-5) return null;
  const qy = tz * abx - tx * abz;
  const v = qy * inv;
  if (v < -1e-5 || u + v > 1 + 1e-5) return null;
  const qz = tx * aby - ty * abx;
  const qx = ty * abz - tz * aby;
  return (acx * qx + acy * qy + acz * qz) * inv;
}

function solidByColumns(mesh: Mesh, field: Field) {
  const { ox, oy, oz, nx, ny, nz, cell } = field;
  const solid = new Uint8Array(nx * ny * nz);
  const p = mesh.positions;
  const ix = mesh.indices;
  const buckets = new Map<number, number[]>();
  const xOf = (x: number) => Math.floor((x - ox) / cell);
  const zOf = (z: number) => Math.floor((z - oz) / cell);
  const maxX = ox + nx * cell;
  const maxY = oy + ny * cell;
  const maxZ = oz + nz * cell;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cx = p[c], cy = p[c + 1], cz = p[c + 2];
    if (Math.max(ax, bx, cx) < ox || Math.min(ax, bx, cx) > maxX) continue;
    if (Math.max(ay, by, cy) < oy || Math.min(ay, by, cy) > maxY) continue;
    if (Math.max(az, bz, cz) < oz || Math.min(az, bz, cz) > maxZ) continue;
    let minGX = Math.max(0, Math.min(xOf(ax), xOf(bx), xOf(cx)) - 1);
    let maxGX = Math.min(nx - 1, Math.max(xOf(ax), xOf(bx), xOf(cx)) + 1);
    let minGZ = Math.max(0, Math.min(zOf(az), zOf(bz), zOf(cz)) - 1);
    let maxGZ = Math.min(nz - 1, Math.max(zOf(az), zOf(bz), zOf(cz)) + 1);
    for (let z = minGZ; z <= maxGZ; z += 1) for (let x = minGX; x <= maxGX; x += 1) {
      const key = x + nx * z;
      const list = buckets.get(key);
      if (list) list.push(t); else buckets.set(key, [t]);
    }
  }
  const hits: number[] = [];
  let odd = 0;
  let columns = 0;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    const list = buckets.get(x + nx * z);
    if (!list || !list.length) continue;
    columns += 1;
    const xw = ox + (x + 0.5) * cell;
    const zw = oz + (z + 0.5) * cell;
    hits.length = 0;
    for (const t of list) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const yHit = rayTriY(xw, zw, p, p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]);
      if (yHit !== null) hits.push(yHit);
    }
    if (hits.length < 2) continue;
    hits.sort((a, b) => a - b);
    const unique: number[] = [];
    for (const hit of hits) if (!unique.length || hit - unique[unique.length - 1] > 0.03) unique.push(hit);
    if (unique.length % 2 === 1) { odd += 1; unique.pop(); }
    for (let k = 0; k + 1 < unique.length; k += 2) {
      let j0 = Math.ceil((unique[k] - oy) / cell - 0.5);
      let j1 = Math.floor((unique[k + 1] - oy) / cell - 0.5);
      if (j0 < 0) j0 = 0;
      if (j1 >= ny) j1 = ny - 1;
      for (let y = j0; y <= j1; y += 1) solid[idOf(nx, ny, x, y, z)] = 1;
    }
  }
  if (columns && odd / columns > 0.08) console.log(`  column parity ${(100 * odd / columns).toFixed(0)}% odd`);
  return solid;
}

function localSdf(mesh: Mesh, field: Field) {
  const solid = solidByColumns(mesh, field);
  const sdf = sdfOf(solid, field);
  const p = mesh.positions;
  const step = Math.max(1, Math.floor(p.length / 3 / 500));
  let sum = 0, n = 0;
  const maxX = field.ox + field.nx * field.cell;
  const maxY = field.oy + field.ny * field.cell;
  const maxZ = field.oz + field.nz * field.cell;
  for (let v = 0; v < p.length / 3; v += step) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    if (x < field.ox + field.cell || y < field.oy + field.cell || z < field.oz + field.cell) continue;
    if (x > maxX - field.cell || y > maxY - field.cell || z > maxZ - field.cell) continue;
    sum += Math.abs(sampleSdf(field, sdf, x, y, z));
    n += 1;
  }
  const mean = n ? sum / n : 99;
  if (n < 8 || mean > 1.5) throw new Error(`local sdf missed the surface (mean ${mean.toFixed(2)} ft, samples ${n})`);
  if (mean > 0.55) console.log(`  sdf mean ${mean.toFixed(2)} ft on ${n} samples`);
  return sdf;
}

function vertexBuckets(mesh: Mesh, cell: number) {
  const map = new Map<string, number[]>();
  const p = mesh.positions;
  for (let v = 0; v < p.length / 3; v += 1) {
    const key = `${Math.floor(p[v * 3] / cell)},${Math.floor(p[v * 3 + 1] / cell)},${Math.floor(p[v * 3 + 2] / cell)}`;
    const list = map.get(key);
    if (list) list.push(v); else map.set(key, [v]);
  }
  return map;
}

function nearestVertex(map: Map<string, number[]>, src: Float32Array, x: number, y: number, z: number, cell: number, reach: number) {
  const x0 = Math.floor(x / cell), y0 = Math.floor(y / cell), z0 = Math.floor(z / cell);
  let best = Infinity;
  for (let dz = -reach; dz <= reach; dz += 1) for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
    const list = map.get(`${x0 + dx},${y0 + dy},${z0 + dz}`);
    if (!list) continue;
    for (const v of list) {
      const d = Math.hypot(x - src[v * 3], y - src[v * 3 + 1], z - src[v * 3 + 2]);
      if (d < best) best = d;
    }
  }
  return best;
}

function dropNearFaces(mesh: Mesh, other: Mesh, _buckets: Map<string, number[]>, dist: (x: number, y: number, z: number) => number) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const op = other.positions;
  const cell = 0.5;
  const hash = vertexBuckets(other, cell);
  const kept: number[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const x = (p[a] + p[b] + p[c]) / 3;
    const y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
    const z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    if (dist(x, y, z) >= CUT) {
      kept.push(ix[t], ix[t + 1], ix[t + 2]);
      continue;
    }
    if (nearestVertex(hash, op, x, y, z, cell, 4) <= 1.7) continue;
    kept.push(ix[t], ix[t + 1], ix[t + 2]);
  }
  return { positions: p, indices: Uint32Array.from(kept) };
}

function trimSkirt(patch: Mesh, meshA: Mesh, meshB: Mesh, _near: (x: number, y: number, z: number) => number) {
  const cell = 0.5;
  const hashA = vertexBuckets(meshA, cell);
  const hashB = vertexBuckets(meshB, cell);
  const pa = meshA.positions;
  const pb = meshB.positions;
  const p = patch.positions;
  const ix = patch.indices;
  const faces = ix.length / 3;
  const skirt = new Uint8Array(faces);
  for (let f = 0; f < faces; f += 1) {
    const a = ix[f * 3] * 3, b = ix[f * 3 + 1] * 3, c = ix[f * 3 + 2] * 3;
    const x = (p[a] + p[b] + p[c]) / 3;
    const y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
    const z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    const da = nearestVertex(hashA, pa, x, y, z, cell, 4);
    const db = nearestVertex(hashB, pb, x, y, z, cell, 4);
    if ((da <= 0.5 && db > 1.85) || (db <= 0.5 && da > 1.85)) skirt[f] = 1;
  }
  const neighbors = new Map<string, number[]>();
  const link = (a: number, b: number, face: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const list = neighbors.get(key);
    if (list) list.push(face); else neighbors.set(key, [face]);
  };
  for (let f = 0; f < faces; f += 1) {
    link(ix[f * 3], ix[f * 3 + 1], f);
    link(ix[f * 3 + 1], ix[f * 3 + 2], f);
    link(ix[f * 3 + 2], ix[f * 3], f);
  }
  const peel = new Uint8Array(faces);
  const queue: number[] = [];
  for (const list of neighbors.values()) {
    if (list.length === 1 && skirt[list[0]]) queue.push(list[0]);
  }
  for (let q = 0; q < queue.length; q += 1) {
    const face = queue[q];
    if (peel[face] || !skirt[face]) continue;
    peel[face] = 1;
    const grow = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      for (const other of neighbors.get(key) ?? []) if (skirt[other] && !peel[other]) queue.push(other);
    };
    grow(ix[face * 3], ix[face * 3 + 1]);
    grow(ix[face * 3 + 1], ix[face * 3 + 2]);
    grow(ix[face * 3 + 2], ix[face * 3]);
  }
  const kept: number[] = [];
  for (let f = 0; f < faces; f += 1) if (!peel[f]) kept.push(ix[f * 3], ix[f * 3 + 1], ix[f * 3 + 2]);
  console.log(`  skirt keep ${kept.length / 3} of ${faces}`);
  return { positions: p, indices: Uint32Array.from(kept) };
}

function seatPatch(patch: Mesh, hosts: Mesh[]) {
  const cell = 0.5;
  const mids: { x: number; y: number; z: number }[] = [];
  const buckets = new Map<string, number[]>();
  for (const host of hosts) {
    const p = host.positions;
    for (const edge of boundaryEdges(host)) {
      const x = (p[edge.a * 3] + p[edge.b * 3]) / 2;
      const y = (p[edge.a * 3 + 1] + p[edge.b * 3 + 1]) / 2;
      const z = (p[edge.a * 3 + 2] + p[edge.b * 3 + 2]) / 2;
      const id = mids.length;
      mids.push({ x, y, z });
      const key = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
      const list = buckets.get(key);
      if (list) list.push(id); else buckets.set(key, [id]);
    }
  }
  const nearest = (x: number, y: number, z: number) => {
    const x0 = Math.floor(x / cell), y0 = Math.floor(y / cell), z0 = Math.floor(z / cell);
    let best = 99;
    for (let dz = -4; dz <= 4; dz += 1) for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) {
      const list = buckets.get(`${x0 + dx},${y0 + dy},${z0 + dz}`);
      if (!list) continue;
      for (const id of list) {
        const d = Math.hypot(x - mids[id].x, y - mids[id].y, z - mids[id].z);
        if (d < best) best = d;
      }
    }
    return best;
  };
  let current = patch;
  for (let pass = 0; pass < 24; pass += 1) {
    const loops = boundaryLoops(current);
    const far = new Set<number>();
    let farLoops = 0;
    for (const loop of loops) {
      const step = Math.max(1, Math.floor(loop.length / 24));
      const dists: number[] = [];
      const p = current.positions;
      for (let i = 0; i < loop.length; i += step) {
        const v = loop[i];
        dists.push(nearest(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]));
      }
      dists.sort((a, b) => a - b);
      const med = dists[Math.floor(dists.length / 2)] ?? 99;
      if (med > 1) {
        farLoops += 1;
        for (const v of loop) far.add(v);
      }
    }
    if (!farLoops) break;
    const ix = current.indices;
    const kept: number[] = [];
    for (let t = 0; t < ix.length; t += 3) {
      if (far.has(ix[t]) || far.has(ix[t + 1]) || far.has(ix[t + 2])) continue;
      kept.push(ix[t], ix[t + 1], ix[t + 2]);
    }
    console.log(`  seat pass ${pass} far loops ${farLoops} of ${loops.length}`);
    if (kept.length === ix.length) break;
    current = { positions: current.positions, indices: Uint32Array.from(kept) };
  }
  return current;
}

function buildPatch(meshA: Mesh, meshB: Mesh, points: { x: number; y: number; z: number }[]) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x; if (point.y < minY) minY = point.y; if (point.z < minZ) minZ = point.z;
    if (point.x > maxX) maxX = point.x; if (point.y > maxY) maxY = point.y; if (point.z > maxZ) maxZ = point.z;
  }
  const pad = 5.5;
  const ox = Math.floor((minX - pad) / CELL) * CELL;
  const oy = Math.floor((minY - pad) / CELL) * CELL;
  const oz = Math.floor((minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((maxY + pad - oy) / CELL) + 1;
  const nz = Math.ceil((maxZ + pad - oz) / CELL) + 1;
  const cells = nx * ny * nz;
  if (cells > 16_000_000) throw new Error(`joint grid ${nx}x${ny}x${nz} is too large`);
  console.log(`  patch grid ${nx}x${ny}x${nz} (${(cells / 1e6).toFixed(1)}M)`);
  const field: Field = { ox, oy, oz, nx, ny, nz, cell: CELL };
  const sdfA = localSdf(meshA, field);
  const sdfB = localSdf(meshB, field);
  const seed = new Uint8Array(cells);
  for (const point of points) {
    const x = Math.round((point.x - ox) / CELL);
    const y = Math.round((point.y - oy) / CELL);
    const z = Math.round((point.z - oz) / CELL);
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
    seed[idOf(nx, ny, x, y, z)] = 1;
  }
  const squared = edt(seed, nx, ny, nz);
  const distance = new Float32Array(cells);
  for (let i = 0; i < cells; i += 1) distance[i] = Math.sqrt(Math.max(0, squared[i])) * CELL;
  const union = new Float32Array(cells);
  for (let i = 0; i < cells; i += 1) {
    const hard = Math.min(sdfA[i], sdfB[i]);
    const dc = distance[i];
    if (dc >= FILLET) union[i] = hard;
    else {
      const t = dc / FILLET;
      const w = 1 - t * t * (3 - 2 * t);
      union[i] = hard * (1 - w) + smin(sdfA[i], sdfB[i], FILLET) * w;
    }
  }
  const blurred = blurGaussian(union, field, 1.75);
  const mixed = new Float32Array(cells);
  for (let i = 0; i < cells; i += 1) {
    const dc = distance[i];
    if (dc >= FILLET * 0.9) mixed[i] = union[i];
    else if (dc <= FILLET * 0.45) mixed[i] = blurred[i];
    else {
      const t = (dc - FILLET * 0.45) / (FILLET * 0.45);
      const w = t * t * (3 - 2 * t);
      mixed[i] = blurred[i] * (1 - w) + union[i] * w;
    }
  }
  let patch = weld(surfaceNets(field, mixed, 0));
  if (!patch.indices.length) throw new Error("joint fillet was empty");
  patch = outward(largestMesh(patch));
  const near = (x: number, y: number, z: number) => {
    if (x < ox || y < oy || z < oz || x > ox + nx * CELL || y > oy + ny * CELL || z > oz + nz * CELL) return 99;
    return sampleSdf(field, distance, x, y, z);
  };
  const count = patch.positions.length / 3;
  const pin = new Float32Array(count);
  const pos = patch.positions;
  for (let v = 0; v < count; v += 1) {
    const dc = near(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
    pin[v] = dc >= FILLET * 0.82 ? 1 : dc <= FILLET * 0.45 ? 0 : (dc - FILLET * 0.45) / (FILLET * 0.37);
  }
  const floor = Math.min(bounds(meshA).minY, bounds(meshB).minY);
  const pinFloor = pinBottom(patch, floor);
  for (let v = 0; v < count; v += 1) pin[v] = Math.max(pin[v], pinFloor[v]);
  patch = taubinPasses(patch, 16, pin);
  patch = outward(patch);
  const kept: number[] = [];
  const ix = patch.indices;
  const p = patch.positions;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const dc = near((p[a] + p[b] + p[c]) / 3, (p[a + 1] + p[b + 1] + p[c + 1]) / 3, (p[a + 2] + p[b + 2] + p[c + 2]) / 3);
    if (dc <= PATCH_KEEP) kept.push(ix[t], ix[t + 1], ix[t + 2]);
  }
  return { positions: p, indices: Uint32Array.from(kept) };
}

function boundaryEdges(mesh: Mesh) {
  const count = new Map<string, { a: number; b: number; n: number }>();
  const ix = mesh.indices;
  const add = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const hit = count.get(key);
    if (hit) hit.n += 1;
    else count.set(key, { a, b, n: 1 });
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
  }
  const edges: { a: number; b: number }[] = [];
  for (const edge of count.values()) if (edge.n === 1) edges.push({ a: edge.a, b: edge.b });
  return edges;
}

function applySplits(mesh: Mesh, splits: Map<string, { t: number; x: number; y: number; z: number }[]>) {
  if (!splits.size) return mesh;
  const positions = Array.from(mesh.positions);
  const pointIndex = new Map<string, number>();
  const add = (x: number, y: number, z: number, key: string) => {
    const hit = pointIndex.get(key);
    if (hit !== undefined) return hit;
    const id = positions.length / 3;
    positions.push(x, y, z);
    pointIndex.set(key, id);
    return id;
  };
  const chain = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const list = splits.get(key);
    if (!list || !list.length) return [a, b];
    const mids = [...list].sort((p, q) => p.t - q.t).map((p) => add(p.x, p.y, p.z, `${key}:${Math.round(p.t * 400)}`));
    if (a > b) mids.reverse();
    return [a, ...mids, b];
  };
  const indices: number[] = [];
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const ab = chain(a, b), bc = chain(b, c), ca = chain(c, a);
    if (ab.length === 2 && bc.length === 2 && ca.length === 2) {
      indices.push(a, b, c);
      continue;
    }
    const loop = [...ab.slice(0, -1), ...bc.slice(0, -1), ...ca.slice(0, -1)];
    for (let k = 1; k < loop.length - 1; k += 1) indices.push(loop[0], loop[k], loop[k + 1]);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function attachPatch(pieces: Mesh[], patch: Mesh) {
  const cell = 0.75;
  const hash = new Map<string, { mesh: number; edge: number }[]>();
  const boundaries = pieces.map(boundaryEdges);
  boundaries.forEach((edges, mesh) => {
    const p = pieces[mesh].positions;
    edges.forEach((edge, index) => {
      const x = (p[edge.a * 3] + p[edge.b * 3]) * 0.5;
      const y = (p[edge.a * 3 + 1] + p[edge.b * 3 + 1]) * 0.5;
      const z = (p[edge.a * 3 + 2] + p[edge.b * 3 + 2]) * 0.5;
      const key = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
      const list = hash.get(key);
      const ref = { mesh, edge: index };
      if (list) list.push(ref); else hash.set(key, [ref]);
    });
  });
  const rim = new Set<number>();
  for (const edge of boundaryEdges(patch)) { rim.add(edge.a); rim.add(edge.b); }
  const positions = Float32Array.from(patch.positions);
  const splits = pieces.map(() => new Map<string, { t: number; x: number; y: number; z: number }[]>());
  let missed = 0;
  for (const v of rim) {
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    const x0 = Math.floor(x / cell), y0 = Math.floor(y / cell), z0 = Math.floor(z / cell);
    let best = 2.5;
    let pick: { mesh: number; a: number; b: number; t: number; x: number; y: number; z: number } | null = null;
    for (let dz = -3; dz <= 3; dz += 1) for (let dy = -3; dy <= 3; dy += 1) for (let dx = -3; dx <= 3; dx += 1) {
      const list = hash.get(`${x0 + dx},${y0 + dy},${z0 + dz}`);
      if (!list) continue;
      for (const ref of list) {
        const edge = boundaries[ref.mesh][ref.edge];
        const p = pieces[ref.mesh].positions;
        const ax = p[edge.a * 3], ay = p[edge.a * 3 + 1], az = p[edge.a * 3 + 2];
        const bx = p[edge.b * 3], by = p[edge.b * 3 + 1], bz = p[edge.b * 3 + 2];
        const abx = bx - ax, aby = by - ay, abz = bz - az;
        const ab2 = abx * abx + aby * aby + abz * abz || 1;
        let t = ((x - ax) * abx + (y - ay) * aby + (z - az) * abz) / ab2;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        const px = ax + abx * t, py = ay + aby * t, pz = az + abz * t;
        const d = Math.hypot(x - px, y - py, z - pz);
        if (d < best) { best = d; pick = { mesh: ref.mesh, a: edge.a, b: edge.b, t, x: px, y: py, z: pz }; }
      }
    }
    if (!pick) { missed += 1; continue; }
    const lo = Math.min(pick.a, pick.b);
    const hi = Math.max(pick.a, pick.b);
    const fromLo = pick.a < pick.b ? pick.t : 1 - pick.t;
    const p = pieces[pick.mesh].positions;
    if (fromLo <= 0.04) {
      positions[v * 3] = p[lo * 3]; positions[v * 3 + 1] = p[lo * 3 + 1]; positions[v * 3 + 2] = p[lo * 3 + 2];
      continue;
    }
    if (fromLo >= 0.96) {
      positions[v * 3] = p[hi * 3]; positions[v * 3 + 1] = p[hi * 3 + 1]; positions[v * 3 + 2] = p[hi * 3 + 2];
      continue;
    }
    positions[v * 3] = pick.x; positions[v * 3 + 1] = pick.y; positions[v * 3 + 2] = pick.z;
    const key = `${lo},${hi}`;
    const list = splits[pick.mesh].get(key) ?? [];
    if (!list.some((item) => Math.abs(item.t - fromLo) < 0.02)) list.push({ t: fromLo, x: pick.x, y: pick.y, z: pick.z });
    splits[pick.mesh].set(key, list);
  }
  console.log(`  seam ${rim.size - missed}/${rim.size}`);
  return {
    pieces: pieces.map((mesh, index) => applySplits(mesh, splits[index])),
    patch: { positions, indices: patch.indices },
  };
}

function boundaryLoops(mesh: Mesh) {
  const ix = mesh.indices;
  const count = new Map<string, number>();
  const touch = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < ix.length; i += 3) {
    touch(ix[i], ix[i + 1]); touch(ix[i + 1], ix[i + 2]); touch(ix[i + 2], ix[i]);
  }
  const fwd = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (count.get(key) !== 1) return;
    const list = fwd.get(a);
    if (list) list.push(b); else fwd.set(a, [b]);
  };
  for (let i = 0; i < ix.length; i += 3) {
    link(ix[i], ix[i + 1]); link(ix[i + 1], ix[i + 2]); link(ix[i + 2], ix[i]);
  }
  const used = new Set<string>();
  const loops: number[][] = [];
  for (const [start, outs] of fwd) {
    for (const first of outs) {
      const origin = `${start},${first}`;
      if (used.has(origin)) continue;
      const loop = [start];
      used.add(origin);
      let prev = start;
      let cur = first;
      let guard = 0;
      while (cur !== start && guard < 200000) {
        loop.push(cur);
        const options = fwd.get(cur) ?? [];
        const nxt = options.find((item) => item !== prev && !used.has(`${cur},${item}`)) ?? options.find((item) => !used.has(`${cur},${item}`));
        if (nxt === undefined) break;
        used.add(`${cur},${nxt}`);
        prev = cur;
        cur = nxt;
        guard += 1;
      }
      if (loop.length >= 3 && cur === start) loops.push(loop);
    }
  }
  return loops;
}

function loopGap(positions: Float32Array, a: number[], b: number[]) {
  const sa = Math.max(1, Math.floor(a.length / 36));
  const sb = Math.max(1, Math.floor(b.length / 36));
  let best = Infinity;
  for (let i = 0; i < a.length; i += sa) for (let j = 0; j < b.length; j += sb) {
    const d = Math.hypot(positions[a[i] * 3] - positions[b[j] * 3], positions[a[i] * 3 + 1] - positions[b[j] * 3 + 1], positions[a[i] * 3 + 2] - positions[b[j] * 3 + 2]);
    if (d < best) best = d;
  }
  return best;
}

function zipper(positions: Float32Array, loopA: number[], loopB: number[]) {
  const dist = (u: number, v: number) => Math.hypot(positions[u * 3] - positions[v * 3], positions[u * 3 + 1] - positions[v * 3 + 1], positions[u * 3 + 2] - positions[v * 3 + 2]);
  const rotate = (loop: number[], at: number) => loop.slice(at).concat(loop.slice(0, at));
  const build = (bLoop: number[]) => {
    let ia = 0, ib = 0, best = Infinity;
    const sa = Math.max(1, Math.floor(loopA.length / 48));
    const sb = Math.max(1, Math.floor(bLoop.length / 48));
    for (let i = 0; i < loopA.length; i += sa) for (let j = 0; j < bLoop.length; j += sb) {
      const d = dist(loopA[i], bLoop[j]);
      if (d < best) { best = d; ia = i; ib = j; }
    }
    const a = rotate(loopA, ia);
    const b = rotate(bLoop, ib);
    const tris: number[] = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      const a0 = a[i % a.length], a1 = a[(i + 1) % a.length];
      const b0 = b[j % b.length], b1 = b[(j + 1) % b.length];
      if (i < a.length && (j === b.length || dist(a1, b0) <= dist(a0, b1))) {
        tris.push(a1, a0, b0);
        i += 1;
      } else {
        tris.push(a0, b1, b0);
        j += 1;
      }
      if (i >= a.length && j >= b.length) break;
    }
    return tris;
  };
  const span = (tris: number[]) => {
    let sum = 0;
    for (let i = 0; i < tris.length; i += 3) sum += dist(tris[i], tris[i + 1]) + dist(tris[i + 1], tris[i + 2]) + dist(tris[i + 2], tris[i]);
    return sum;
  };
  const forward = build(loopB);
  const backward = build([...loopB].reverse());
  return span(forward) <= span(backward) ? forward : backward;
}

function zipSeams(mesh: Mesh, maxGap: number) {
  const p = mesh.positions;
  let indices = Array.from(mesh.indices);
  const edgeKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const dist = (a: number, b: number) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
  const cell = 0.5;
  const reach = Math.ceil(maxGap / cell) + 1;
  for (let pass = 0; pass < 8; pass += 1) {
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
    const buckets = new Map<string, number[]>();
    open.forEach((edge, index) => {
      const x = (p[edge[0] * 3] + p[edge[1] * 3]) / 2;
      const y = (p[edge[0] * 3 + 1] + p[edge[1] * 3 + 1]) / 2;
      const z = (p[edge[0] * 3 + 2] + p[edge[1] * 3 + 2]) / 2;
      const key = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
      const list = buckets.get(key);
      if (list) list.push(index); else buckets.set(key, [index]);
    });
    const cand: { i: number; j: number; d: number }[] = [];
    for (let i = 0; i < open.length; i += 1) {
      const [a, b] = open[i];
      const x = (p[a * 3] + p[b * 3]) / 2;
      const y = (p[a * 3 + 1] + p[b * 3 + 1]) / 2;
      const z = (p[a * 3 + 2] + p[b * 3 + 2]) / 2;
      const sx = Math.floor(x / cell), sy = Math.floor(y / cell), sz = Math.floor(z / cell);
      let best = maxGap;
      let at = -1;
      for (let dz = -reach; dz <= reach; dz += 1) for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
        const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
        if (!list) continue;
        for (const j of list) {
          if (j <= i) continue;
          const [c, d] = open[j];
          if (c === a || c === b || d === a || d === b) continue;
          const gap = Math.hypot((p[c * 3] + p[d * 3]) / 2 - x, (p[c * 3 + 1] + p[d * 3 + 1]) / 2 - y, (p[c * 3 + 2] + p[d * 3 + 2]) / 2 - z);
          if (gap < best) { best = gap; at = j; }
        }
      }
      if (at >= 0) cand.push({ i, j: at, d: best });
    }
    cand.sort((a, b) => a.d - b.d);
    const used = new Set<number>();
    let quads = 0;
    for (const pair of cand) {
      if (used.has(pair.i) || used.has(pair.j)) continue;
      const [a, b] = open[pair.i];
      const [c, d] = open[pair.j];
      const u = dist(a, c) <= dist(a, d) ? c : d;
      const v = u === c ? d : c;
      if (dist(a, u) > maxGap * 1.5 || dist(b, v) > maxGap * 1.5) continue;
      const abl = dist(a, b) || 1;
      const cdl = dist(c, d) || 1;
      const parallel = Math.abs(((p[b * 3] - p[a * 3]) * (p[d * 3] - p[c * 3]) + (p[b * 3 + 1] - p[a * 3 + 1]) * (p[d * 3 + 1] - p[c * 3 + 1]) + (p[b * 3 + 2] - p[a * 3 + 2]) * (p[d * 3 + 2] - p[c * 3 + 2])) / (abl * cdl));
      if (pair.d > 0.45 && parallel < 0.45) continue;
      const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
      const avx = p[v * 3] - p[a * 3], avy = p[v * 3 + 1] - p[a * 3 + 1], avz = p[v * 3 + 2] - p[a * 3 + 2];
      const nx = aby * avz - abz * avy, ny = abz * avx - abx * avz, nz = abx * avy - aby * avx;
      if (nx * nx + ny * ny + nz * nz < 1e-8) continue;
      const face = faceOf.get(edgeKey(a, b));
      let flip = false;
      if (face !== undefined) {
        const fa = indices[face], fb = indices[face + 1], fc = indices[face + 2];
        const fx = p[fb * 3] - p[fa * 3], fy = p[fb * 3 + 1] - p[fa * 3 + 1], fz = p[fb * 3 + 2] - p[fa * 3 + 2];
        const gx = p[fc * 3] - p[fa * 3], gy = p[fc * 3 + 1] - p[fa * 3 + 1], gz = p[fc * 3 + 2] - p[fa * 3 + 2];
        flip = nx * (fy * gz - fz * gy) + ny * (fz * gx - fx * gz) + nz * (fx * gy - fy * gx) < 0;
      }
      used.add(pair.i);
      used.add(pair.j);
      if (flip) indices.push(a, v, b, a, u, v);
      else indices.push(a, b, v, a, v, u);
      quads += 1;
    }
    console.log(`  seam pass ${pass} quads ${quads} of ${open.length}`);
    if (!quads) break;
  }
  return { positions: p, indices: Uint32Array.from(indices) };
}

function loopMedian(positions: Float32Array, a: number[], b: number[]) {
  const cell = 0.5;
  const buckets = new Map<string, number[]>();
  for (const v of b) {
    const key = `${Math.floor(positions[v * 3] / cell)},${Math.floor(positions[v * 3 + 1] / cell)},${Math.floor(positions[v * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(v); else buckets.set(key, [v]);
  }
  const step = Math.max(1, Math.floor(a.length / 32));
  const dists: number[] = [];
  for (let i = 0; i < a.length; i += step) {
    const v = a[i];
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    const x0 = Math.floor(x / cell), y0 = Math.floor(y / cell), z0 = Math.floor(z / cell);
    let best = 99;
    for (let dz = -8; dz <= 8; dz += 1) for (let dy = -8; dy <= 8; dy += 1) for (let dx = -8; dx <= 8; dx += 1) {
      const list = buckets.get(`${x0 + dx},${y0 + dy},${z0 + dz}`);
      if (!list) continue;
      for (const u of list) {
        const d = Math.hypot(x - positions[u * 3], y - positions[u * 3 + 1], z - positions[u * 3 + 2]);
        if (d < best) best = d;
      }
    }
    dists.push(best);
  }
  dists.sort((p, q) => p - q);
  return dists.length ? dists[Math.floor(dists.length / 2)] : 99;
}

function closeSeams(mesh: Mesh) {
  const positions = mesh.positions;
  const indices = Array.from(mesh.indices);
  for (let pass = 0; pass < 24; pass += 1) {
    const loops = boundaryLoops({ positions, indices: Uint32Array.from(indices) });
    if (loops.length < 2) break;
    let best = Infinity, ia = -1, ib = -1, nearest = Infinity;
    for (let i = 0; i < loops.length; i += 1) for (let j = i + 1; j < loops.length; j += 1) {
      const gap = loopGap(positions, loops[i], loops[j]);
      if (gap < nearest) nearest = gap;
      if (gap > 2.5) continue;
      const short = Math.min(loops[i].length, loops[j].length);
      const ratio = Math.max(loops[i].length, loops[j].length) / short;
      if (ratio > 3.5 && short < 40) continue;
      const med = Math.max(loopMedian(positions, loops[i], loops[j]), loopMedian(positions, loops[j], loops[i]));
      if (med < best) { best = med; ia = i; ib = j; }
    }
    if (ia < 0 || best > 2) {
      console.log(`  open loops ${loops.length} nearest ${Number.isFinite(nearest) ? nearest.toFixed(2) : "none"} median ${Number.isFinite(best) ? best.toFixed(2) : "none"}`);
      break;
    }
    console.log(`  bridge ${loops[ia].length}+${loops[ib].length} median ${best.toFixed(2)}`);
    indices.push(...zipper(positions, loops[ia], loops[ib]));
  }
  return { positions, indices: Uint32Array.from(indices) };
}

function stitch(pieces: Mesh[], anchorsFrom: number, snap: number) {
  let anchorCount = 0;
  for (let i = 0; i < anchorsFrom; i += 1) anchorCount += pieces[i].positions.length / 3;
  let vertexCount = anchorCount;
  for (let i = anchorsFrom; i < pieces.length; i += 1) vertexCount += pieces[i].positions.length / 3;
  const positions = new Float32Array(vertexCount * 3);
  const ranges: { start: number; mesh: Mesh }[] = [];
  let cursor = 0;
  for (const mesh of pieces) {
    ranges.push({ start: cursor, mesh });
    positions.set(mesh.positions, cursor * 3);
    cursor += mesh.positions.length / 3;
  }
  const cell = 0.4;
  const buckets = new Map<string, number[]>();
  for (let v = 0; v < anchorCount; v += 1) {
    const key = `${Math.floor(positions[v * 3] / cell)},${Math.floor(positions[v * 3 + 1] / cell)},${Math.floor(positions[v * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(v); else buckets.set(key, [v]);
  }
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
        const ddx = positions[u * 3] - x, ddy = positions[u * 3 + 1] - y, ddz = positions[u * 3 + 2] - z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 < best) { best = d2; at = u; }
      }
    }
    if (at >= 0) remap[v] = at;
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
  for (let v = 0; v < vertexCount; v += 1) if (used[v]) {
    compact[v] = outP.length / 3;
    outP.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
  }
  return { positions: Float32Array.from(outP), indices: Uint32Array.from(indices.map((index) => compact[index])) };
}

function farMiss(original: Mesh, result: Mesh, dist: (x: number, y: number, z: number) => number) {
  const p = original.positions;
  const rp = result.positions;
  const cell = 0.02;
  const hash = new Set<string>();
  const keyOf = (x: number, y: number, z: number) => `${Math.round(x / cell)},${Math.round(y / cell)},${Math.round(z / cell)}`;
  for (let v = 0; v < rp.length / 3; v += 1) hash.add(keyOf(rp[v * 3], rp[v * 3 + 1], rp[v * 3 + 2]));
  let checked = 0;
  let miss = 0;
  for (let v = 0; v < p.length / 3; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    if (dist(x, y, z) < CUT + 0.35) continue;
    checked += 1;
    if (!hash.has(keyOf(x, y, z))) miss += 1;
  }
  return { checked, miss };
}

function endOfObject(text: string, start: number) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i += 1) {
    const c = text[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === "\"") inStr = false;
      continue;
    }
    if (c === "\"") { inStr = true; continue; }
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  throw new Error("chunk-3 object does not close");
}

function findChunk(text: string) {
  const token = "\"id\": \"chunk-3\"";
  let from = 0;
  while (from < text.length) {
    const at = text.indexOf(token, from);
    if (at < 0) return null;
    const brace = text.lastIndexOf("{", at);
    if (/^\s*$/.test(text.slice(brace + 1, at))) return { start: brace, end: endOfObject(text, brace) };
    from = at + token.length;
  }
  return null;
}

function updateCatalogue(smoothCaption: string, connectCaption: string, smoothClosed: boolean, connectClosed: boolean) {
  const file = join(lab, "chunks.json");
  const backup = join(lab, "chunks.backup-before-chunk-3-polish.json");
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const text = readFileSync(file, "utf8");
    if (!existsSync(backup)) writeFileSync(backup, text);
    const span = findChunk(text);
    if (!span) throw new Error("chunk-3 is not in chunks.json");
    let body = text.slice(span.start, span.end);
    const meshFrom = "\"mesh\": \"data/interpretation/lab/chunk-3-v4/stage-3-smooth.obj\"";
    const meshTo = "\"mesh\": \"data/interpretation/lab/chunk-3-v4/stage-3-smooth-c5.obj\"";
    if (!body.includes(meshFrom) && !body.includes(meshTo)) throw new Error("chunk-3 Smooth mesh path was not the v4 smooth stage");
    body = body.replace(meshFrom, meshTo);
    const smooth = body.match(/"id": "smooth"[\s\S]*?"caption": "([^"]*)"/);
    const connect = body.match(/"id": "connect"[\s\S]*?"caption": "([^"]*)"/);
    if (!smooth || !connect) throw new Error("chunk-3 Smooth or Connect caption was not found");
    body = body.replace(`"caption": "${smooth[1]}"`, `"caption": "${smoothCaption}"`);
    body = body.replace(`"caption": "${connect[1]}"`, `"caption": "${connectCaption}"`);
    if (!smoothClosed) body = body.replace(/"id": "smooth"[\s\S]*?"closedSolid": "yes"/, (hit) => hit.replace("\"closedSolid\": \"yes\"", "\"closedSolid\": \"no\""));
    body = body.replace(/("id": "connect"[\s\S]*?"closedSolid": ")(?:yes|no)(")/, `$1${connectClosed ? "yes" : "no"}$2`);
    const next = text.slice(0, span.start) + body + text.slice(span.end);
    const before = JSON.parse(text) as { contract: string; site: unknown; chunks: { id: string }[] };
    const after = JSON.parse(next) as { contract: string; site: unknown; chunks: { id: string; stages?: { id: string; mesh?: string }[] }[] };
    if (before.contract !== after.contract) throw new Error("contract changed");
    if (JSON.stringify(before.site) !== JSON.stringify(after.site)) throw new Error("site changed");
    if (before.chunks.length !== after.chunks.length) throw new Error("chunk count changed");
    const oldRest = before.chunks.filter((chunk) => chunk.id !== "chunk-3");
    const newRest = after.chunks.filter((chunk) => chunk.id !== "chunk-3");
    if (JSON.stringify(oldRest) !== JSON.stringify(newRest)) throw new Error("a chunk other than chunk-3 changed");
    const chunk = after.chunks.find((item) => item.id === "chunk-3");
    const smoothStage = chunk?.stages?.find((stage) => stage.id === "smooth");
    if (smoothStage?.mesh !== "data/interpretation/lab/chunk-3-v4/stage-3-smooth-c5.obj") throw new Error("Smooth stage was not retargeted");
    if (readFileSync(file, "utf8") !== text) continue;
    writeFileSync(file, next);
    if (readFileSync(file, "utf8") === next) return;
  }
  throw new Error("chunks.json changed while chunk-3 was being written");
}

async function main() {
  mkdirSync(partDir, { recursive: true });
  const definition = JSON.parse(readFileSync(join(lab, "chunk-3-definition.json"), "utf8")) as { clusters: { id: string }[] };
  const ids = definition.clusters.map((cluster) => cluster.id);
  const connectOnly = process.argv.includes("--connect-only");
  const started = Date.now();
  const meshes: Mesh[] = [];
  const rows: {
    method: string;
    id: string;
    sourceVolume: number;
    volume: number;
    volumeGap: number;
    ripple: number;
    openEdges: number;
    components: number;
    outward: boolean;
    minY: number;
    sourceMinY: number;
    maxFt: number;
    arms: number;
    extra: number;
    seconds: number;
  }[] = [];
  for (const id of ids) {
    if (only && id !== only) continue;
    const sidecar = join(partDir, `${id}.json`);
    const partFile = join(partDir, `${id}.obj`);
    if (connectOnly) {
      if (!existsSync(partFile) || !existsSync(sidecar)) throw new Error(`polished cluster ${id} is not on disk`);
      const saved = JSON.parse(readFileSync(sidecar, "utf8")) as (typeof rows)[number];
      meshes.push(readObj(partFile));
      rows.push(saved);
      console.log(`${id} reused ripple ${saved.ripple}`);
      continue;
    }
    if (!only && existsSync(sidecar) && existsSync(partFile)) {
      const saved = JSON.parse(readFileSync(sidecar, "utf8")) as (typeof rows)[number];
      if (saved.method === METHOD && saved.ripple <= 0.05 && saved.volumeGap <= 0.03 && !saved.openEdges && saved.components === 1 && saved.outward) {
        meshes.push(readObj(partFile));
        rows.push(saved);
        console.log(`${id} reused ripple ${saved.ripple}`);
        continue;
      }
    }
    const mark = Date.now();
    const source = readObj(join(clusterDir, `${id}.obj`));
    console.log(`${id} source ${Math.round(meshVolume(source))}`);
    const done = smoothCluster(source);
    const sourceVolume = meshVolume(source);
    const row = {
      method: METHOD,
      id,
      sourceVolume: Math.round(sourceVolume),
      volume: Math.round(done.volume),
      volumeGap: round(Math.abs(done.volume - done.c4Volume) / Math.max(done.c4Volume, 1), 3),
      ripple: round(done.ripple, 3),
      openEdges: done.openEdges,
      components: done.components,
      outward: done.outward,
      minY: round(done.minY, 2),
      sourceMinY: round(bounds(source).minY, 2),
      maxFt: round(done.maxFt, 2),
      arms: done.arms,
      extra: done.extra,
      seconds: seconds(mark),
    };
    console.log(`${id} ripple ${row.ripple} vol ${row.sourceVolume}->${row.volume} c4gap ${row.volumeGap} max ${row.maxFt} open ${row.openEdges} parts ${row.components} out ${row.outward} y ${row.sourceMinY}->${row.minY} ${row.seconds}s`);
    await writeObj(partFile, done.mesh);
    writeFileSync(sidecar, JSON.stringify(row, null, 2));
    meshes.push(done.mesh);
    rows.push(row);
  }
  const smoothSeconds = connectOnly ? round(rows.reduce((sum, row) => sum + row.seconds, 0), 1) : seconds(started);
  if (only) {
    console.log(`probe ${smoothSeconds}s`);
    return;
  }
  if (meshes.length !== ids.length) throw new Error(`smoothed ${meshes.length} of ${ids.length}`);
  await writeObj(join(outDir, "stage-3-smooth-c5.obj"), mergeMeshes(meshes));
  writeFileSync(join(outDir, "smooth-c5-report.json"), JSON.stringify({ method: METHOD, seconds: smoothSeconds, rows }, null, 2));

  const connectStarted = Date.now();
  const boxes = meshes.map((mesh) => bounds(mesh));
  const buckets = meshes.map((mesh) => faceBuckets(mesh, 4));
  const joints: Joint[] = [];
  for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) {
    const gapBox = Math.max(0, boxes[i].minX - boxes[j].maxX, boxes[j].minX - boxes[i].maxX);
    const gapY = Math.max(0, boxes[i].minY - boxes[j].maxY, boxes[j].minY - boxes[i].maxY);
    const gapZ = Math.max(0, boxes[i].minZ - boxes[j].maxZ, boxes[j].minZ - boxes[i].maxZ);
    if (Math.hypot(gapBox, gapY, gapZ) > 0.75) continue;
    const mark = Date.now();
    const forward = gapAndPatch(meshes[i], meshes[j]);
    const back = gapAndPatch(meshes[j], meshes[i]);
    const gapFt = Math.min(forward.gap, back.gap);
    const points = thinPoints(forward.points.concat(back.points));
    console.log(`gap ${ids[i]} ${ids[j]} ${Number.isFinite(gapFt) ? gapFt.toFixed(2) : "none"} points ${points.length} ${seconds(mark)}s`);
    if (gapFt > TOUCH || points.length < 8) continue;
    const size = patchMetrics(points);
    joints.push({
      pair: [ids[i], ids[j]].sort() as [string, string],
      centre: { x: size.x, y: size.y, z: size.z },
      widthFt: size.widthFt,
      heightFt: size.heightFt,
      gapFt: round(gapFt),
      points,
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
  ids.forEach((_, index) => {
    const root = find(index);
    const list = groups.get(root);
    if (list) list.push(index); else groups.set(root, [index]);
  });
  const working = meshes.map((mesh) => ({ positions: mesh.positions, indices: Uint32Array.from(mesh.indices) }));
  const patches: { group: number; mesh: Mesh }[] = [];
  for (const joint of joints) {
    const mark = Date.now();
    const left = ids.indexOf(joint.pair[0]);
    const right = ids.indexOf(joint.pair[1]);
    console.log(`joint ${joint.pair[0]} ${joint.pair[1]}`);
    const dist = distanceSampler(joint.points);
    working[left] = dropNearFaces(working[left], meshes[right], buckets[right], dist);
    working[right] = dropNearFaces(working[right], meshes[left], buckets[left], dist);
    const patch = seatPatch(buildPatch(meshes[left], meshes[right], joint.points), [working[left], working[right]]);
    patches.push({ group: find(left), mesh: patch });
    console.log(`  joint ${seconds(mark)}s faces ${patch.indices.length / 3}`);
  }
  const output: Mesh[] = [];
  const seen = new Set<number>();
  let farChecked = 0;
  let farMissed = 0;
  for (let index = 0; index < ids.length; index += 1) {
    if (seen.has(index)) continue;
    const group = groups.get(find(index))!;
    for (const member of group) seen.add(member);
    if (group.length === 1) {
      output.push(working[group[0]]);
      const miss = farMiss(meshes[group[0]], working[group[0]], () => 99);
      farChecked += miss.checked;
      farMissed += miss.miss;
      continue;
    }
    const root = find(index);
    const pieces = group.map((member) => working[member]);
    const local = patches.filter((patch) => patch.group === root).map((patch) => patch.mesh);
    let fused = zipSeams(weld(mergeMeshes(pieces.concat(local)), 0.02), 1.05);
    if (edgeCensus(fused).open) fused = closeSeams(fused);
    if (edgeCensus(fused).open) fused = capHoles(fused);
    if (signedVolume(fused) < 0) fused = outward(fused);
    const parts = componentsOf(fused);
    console.log(`group ${group.map((member) => ids[member]).join(" + ")} open ${edgeCensus(fused).open} parts ${parts.length}`);
    const mesh = parts.length === 1 ? fused : mergeMeshes(parts);
    output.push(mesh);
    const memberPoints = joints.filter((joint) => group.some((member) => ids[member] === joint.pair[0] || ids[member] === joint.pair[1])).flatMap((joint) => joint.points);
    const dist = memberPoints.length ? distanceSampler(memberPoints) : () => 99;
    for (const member of group) {
      const miss = farMiss(meshes[member], mesh, dist);
      farChecked += miss.checked;
      farMissed += miss.miss;
    }
  }
  const connected = mergeMeshes(output);
  await writeObj(join(outDir, "stage-4-connect.obj"), connected);
  const census = edgeCensus(connected);
  const components = componentsOf(connected);
  const connectOutward = components.every((part) => signedVolume(part) > 0);
  const fusedGroups = [...groups.values()].filter((group) => group.length > 1);
  const smoothClosed = rows.every((row) => row.openEdges === 0 && row.components === 1 && row.outward);
  const connectClosed = census.open === 0 && connectOutward && components.length === output.length;
  const sourceVolume = rows.reduce((sum, row) => sum + row.sourceVolume, 0);
  const smoothVolume = rows.reduce((sum, row) => sum + row.volume, 0);
  const connectVolume = Math.round(meshVolume(connected));
  const jointFile = joints.map((joint) => ({
    pair: joint.pair,
    centre: joint.centre,
    widthFt: joint.widthFt,
    heightFt: joint.heightFt,
    gapFt: joint.gapFt,
  }));
  writeFileSync(join(outDir, "connect-joints.json"), JSON.stringify({ touchFt: TOUCH, blendFt: FILLET, joints: jointFile }, null, 2));
  const connectSeconds = seconds(connectStarted);
  const smoothChange = sourceVolume ? (smoothVolume - sourceVolume) / sourceVolume : 0;
  const connectChange = smoothVolume ? (connectVolume - smoothVolume) / smoothVolume : 0;
  const rippleMax = Math.max(...rows.map((row) => row.ripple));
  const summary = {
    clusters: ids.length,
    ripple: rows.map((row) => ({ id: row.id, ripple: row.ripple })),
    rippleMax,
    fusedGroups: fusedGroups.length,
    groups: [...groups.values()].map((group) => group.map((member) => ids[member])),
    components: components.length,
    closed: connectClosed,
    smoothClosed,
    sourceVolume,
    smoothVolume,
    connectVolume,
    smoothVolumeChange: round(smoothChange, 3),
    connectVolumeChange: round(connectChange, 3),
    openEdges: census.open,
    joints: jointFile.length,
    farChecked,
    farMissed,
    smoothSeconds,
    connectSeconds,
  };
  writeFileSync(join(outDir, "polish-summary.json"), JSON.stringify(summary, null, 2));
  const smoothPct = round(smoothChange * 100, 1);
  const connectPct = round(connectChange * 100, 1);
  if (connectClosed) {
    updateCatalogue(
      `C4 then C5 on each cluster, moves held to 0.8 ft. Ripple at most ${rippleMax.toFixed(3)} ft. Volume ${smoothPct}% against the clusters.`,
      `${fusedGroups.length} fused groups, ${jointFile.length} contacts, ${components.length} components. Fillet ${FILLET} ft at the contact only. Volume ${connectPct}% against Smooth.`,
      smoothClosed,
      connectClosed,
    );
  } else {
    console.log("connect left open; chunk-3 catalogue entry left unchanged");
  }
  console.log(JSON.stringify(summary));
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
