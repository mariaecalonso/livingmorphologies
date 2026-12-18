/**
 * Chunk 1 floor v5. Same slab outline as v4, with a wider cove where the
 * clusters meet the floor and a light smooth in the lowest 8 ft.
 */
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";

const CELL = 0.5;
const THICK = 0.5;
const CUT = 4;
const FILLET = 5;
const SIGMA = 2.5;
const MOVE = 0.5;
const lab = join(process.cwd(), "data", "interpretation", "lab");
const dir = join(lab, "chunk-1-v4");
const massPath = join(dir, "stage-3b-connect-v3-repaired.obj");
const previousPath = join(dir, "stage-4-floor-v4.obj");
const chunksPath = join(lab, "chunks.json");
const backupPath = join(lab, "chunks.backup-before-floor-v5.json");

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const p = line.split(" ");
      positions.push(Number(p[1]), Number(p[2]), Number(p[3]));
    } else if (line.startsWith("f ")) {
      const p = line.trim().split(/\s+/);
      indices.push(Number(p[1]) - 1, Number(p[2]) - 1, Number(p[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function idOf(nx: number, ny: number, x: number, y: number, z: number) {
  return x + nx * (y + ny * z);
}

function fillPoly(points: { x: number; z: number }[], mask: Uint8Array, ox: number, oz: number, nx: number, nz: number) {
  for (let j = 0; j < nz; j += 1) {
    const z = oz + (j + 0.5) * CELL;
    const xs: number[] = [];
    for (let i = 0, k = points.length - 1; i < points.length; k = i, i += 1) {
      const a = points[k], b = points[i];
      if ((a.z > z) === (b.z > z)) continue;
      xs.push(a.x + ((z - a.z) * (b.x - a.x)) / (b.z - a.z || 1e-9));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - ox) / CELL - 1e-6));
      const i1 = Math.min(nx - 1, Math.floor((xs[k + 1] - ox) / CELL - 1e-6));
      for (let i = i0; i <= i1; i += 1) mask[i + nx * j] = 1;
    }
  }
}

function edt2(seedZero: Uint8Array, nx: number, nz: number) {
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

function signedPlan(mask: Uint8Array, nx: number, nz: number) {
  const outside = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) outside[i] = mask[i] ? 0 : 1;
  const toOut = edt2(outside, nx, nz);
  const toMask = edt2(mask, nx, nz);
  const signed = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) signed[i] = mask[i] ? -Math.sqrt(Math.max(0, toOut[i])) * CELL : Math.sqrt(Math.max(0, toMask[i])) * CELL;
  return signed;
}

function samplePlan(field: Float32Array, ox: number, oz: number, nx: number, nz: number, x: number, z: number) {
  const fx = (x - ox) / CELL, fz = (z - oz) / CELL;
  const x0 = Math.floor(fx), z0 = Math.floor(fz);
  const tx = fx - x0, tz = fz - z0;
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= nx || j >= nz) ? 40 : field[i + nx * j];
  return at(x0, z0) * (1 - tx) * (1 - tz) + at(x0 + 1, z0) * tx * (1 - tz) + at(x0, z0 + 1) * (1 - tx) * tz + at(x0 + 1, z0 + 1) * tx * tz;
}

function edt3(seedZero: Uint8Array, nx: number, ny: number, nz: number) {
  const dist = new Float32Array(nx * ny * nz);
  for (let i = 0; i < dist.length; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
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
    for (let q = 0; q < n; q += 1) { while (zpar[k + 1] < q) k += 1; const d = q - v[k]; out[q] = d * d + f[v[k]]; }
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

function occupy(mesh: Mesh, ox: number, oy: number, oz: number, nx: number, ny: number, nz: number) {
  const shell = new Uint8Array(nx * ny * nz);
  const p = mesh.positions, ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / CELL), j = Math.round((y - oy) / CELL), k = Math.round((z - oz) / CELL);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    shell[idOf(nx, ny, i, j, k)] = 1;
  };
  const yHi = oy + ny * CELL + 1;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    if (p[a + 1] > yHi && p[b + 1] > yHi && p[c + 1] > yHi) continue;
    if (p[a + 1] < oy - 1 && p[b + 1] < oy - 1 && p[c + 1] < oy - 1) continue;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cx = p[c], cy = p[c + 1], cz = p[c + 2];
    const edge = Math.max(Math.hypot(bx - ax, by - ay, bz - az), Math.hypot(cx - ax, cy - ay, cz - az), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (CELL * 0.28)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + (bx - ax) * su + (cx - ax) * sv, ay + (by - ay) * su + (cy - ay) * sv, az + (bz - az) * su + (cz - az) * sv);
    }
  }
  const barrier = new Uint8Array(shell.length);
  for (let i = 0; i < shell.length; i += 1) if (shell[i]) {
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) continue;
      barrier[idOf(nx, ny, xx, yy, zz)] = 1;
    }
  }
  const outside = new Uint8Array(shell.length);
  const queue = new Int32Array(shell.length);
  let qt = 0;
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = idOf(nx, ny, x, y, z);
    if (outside[i] || barrier[i]) return;
    outside[i] = 1;
    queue[qt] = i;
    qt += 1;
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) push(x, 0, z);
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) { push(x, y, 0); push(x, y, nz - 1); }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) { push(0, y, z); push(nx - 1, y, z); }
  for (let q = 0; q < qt; q += 1) {
    const i = queue[q], x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  for (let i = 0; i < solid.length; i += 1) solid[i] = outside[i] ? 0 : 1;
  const peeled = new Uint8Array(solid.length);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    const i = idOf(nx, ny, x, y, z);
    if (!solid[i]) continue;
    let exposed = false;
    for (let dz = -1; dz <= 1 && !exposed; dz += 1) for (let dy = -1; dy <= 1 && !exposed; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      if (!solid[idOf(nx, ny, x + dx, y + dy, z + dz)]) exposed = true;
    }
    if (!exposed) peeled[i] = 1;
  }
  return peeled;
}

function sdfFrom(solid: Uint8Array, nx: number, ny: number, nz: number) {
  const outside = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) outside[i] = solid[i] ? 0 : 1;
  const insideDist = edt3(outside, nx, ny, nz);
  const sdf = new Float32Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i]) sdf[i] = -Math.sqrt(Math.max(0, insideDist[i])) * CELL;
  const outsideDist = edt3(solid, nx, ny, nz);
  for (let i = 0; i < solid.length; i += 1) if (!solid[i]) sdf[i] = Math.sqrt(Math.max(0, outsideDist[i])) * CELL;
  return sdf;
}

function slabDistance(plan: number, y: number) {
  const dy = y > 0 ? y : y < -THICK ? -THICK - y : -Math.min(y + THICK, -y);
  if (plan > 0 && dy > 0) return Math.hypot(plan, dy);
  return Math.max(plan, dy);
}

function smoothMin(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function coveOffset(y: number, rx: number) {
  if (rx <= 0.02 || y >= FILLET) return 0;
  if (y <= 0) return rx;
  const u = (y - FILLET) / FILLET;
  return rx * (1 - Math.sqrt(Math.max(0, 1 - u * u)));
}

function blurGaussian(src: Float32Array, nx: number, ny: number, nz: number, sigmaXz: number, sigmaY: number) {
  const kernelOf = (sigmaFt: number) => {
    const sigma = Math.max(0.35, sigmaFt / CELL);
    const radius = Math.max(1, Math.ceil(sigma * 3));
    const kernel = new Float64Array(radius * 2 + 1);
    let sum = 0;
    for (let i = -radius; i <= radius; i += 1) { const w = Math.exp(-0.5 * (i / sigma) ** 2); kernel[i + radius] = w; sum += w; }
    for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
    return kernel;
  };
  const blur = (input: Float32Array, axis: 0 | 1 | 2) => {
    const kernel = kernelOf(axis === 1 ? sigmaY : sigmaXz);
    const radius = (kernel.length - 1) >> 1;
    const next = new Float32Array(input.length);
    const n = axis === 0 ? nx : axis === 1 ? ny : nz;
    const aN = axis === 0 ? ny : nx;
    const bN = axis === 2 ? ny : nz;
    for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
      for (let t = 0; t < n; t += 1) {
        let acc = 0, w = 0;
        const lo = Math.max(0, t - radius), hi = Math.min(n - 1, t + radius);
        for (let k = lo; k <= hi; k += 1) {
          const x = axis === 0 ? k : a;
          const y = axis === 1 ? k : axis === 0 ? a : b;
          const z = axis === 2 ? k : b;
          const weight = kernel[k - t + radius];
          acc += input[idOf(nx, ny, x, y, z)] * weight;
          w += weight;
        }
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        next[idOf(nx, ny, x, y, z)] = w > 0 ? acc / w : input[idOf(nx, ny, x, y, z)];
      }
    }
    return next;
  };
  return blur(blur(blur(src, 0), 1), 2);
}

function surfaceNets(ox: number, oy: number, oz: number, nx: number, ny: number, nz: number, sdf: Float32Array, yMax: number): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const vert = new Int32Array(sdf.length);
  vert.fill(-1);
  const corner = (x: number, y: number, z: number) => sdf[idOf(nx, ny, x, y, z)];
  const edges: [number, number, number, number, number, number][] = [
    [0, 0, 0, 1, 0, 0], [1, 0, 0, 1, 1, 0], [0, 1, 0, 1, 1, 0], [0, 0, 0, 0, 1, 0],
    [0, 0, 1, 1, 0, 1], [1, 0, 1, 1, 1, 1], [0, 1, 1, 1, 1, 1], [0, 0, 1, 0, 1, 1],
    [0, 0, 0, 0, 0, 1], [1, 0, 0, 1, 0, 1], [0, 1, 0, 0, 1, 1], [1, 1, 0, 1, 1, 1],
  ];
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    if (oy + y * CELL > yMax) continue;
    let neg = false, pos = false, ax = 0, ay = 0, az = 0, count = 0;
    for (let dz = 0; dz < 2; dz += 1) for (let dy = 0; dy < 2; dy += 1) for (let dx = 0; dx < 2; dx += 1) {
      const value = corner(x + dx, y + dy, z + dz);
      if (value < 0) neg = true; else pos = true;
    }
    if (!neg || !pos) continue;
    for (const e of edges) {
      const va = corner(x + e[0], y + e[1], z + e[2]), vb = corner(x + e[3], y + e[4], z + e[5]);
      if ((va < 0) === (vb < 0) || va === vb) continue;
      const t = va / (va - vb);
      ax += (x + e[0]) + (e[3] - e[0]) * t;
      ay += (y + e[1]) + (e[4] - e[1]) * t;
      az += (z + e[2]) + (e[5] - e[2]) * t;
      count += 1;
    }
    if (!count) continue;
    vert[idOf(nx, ny, x, y, z)] = positions.length / 3;
    positions.push(ox + (ax / count) * CELL, oy + (ay / count) * CELL, oz + (az / count) * CELL);
  }
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vert[idOf(nx, ny, x, y, z)];
  const quad = (a: number, b: number, c: number, d: number, px: number, py: number, pz: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const ia = a * 3, ib = b * 3;
    const nx0 = (positions[ib + 1] - positions[ia + 1]) * (positions[c * 3 + 2] - positions[ia + 2]) - (positions[ib + 2] - positions[ia + 2]) * (positions[c * 3 + 1] - positions[ia + 1]);
    const ny0 = (positions[ib + 2] - positions[ia + 2]) * (positions[c * 3] - positions[ia]) - (positions[ib] - positions[ia]) * (positions[c * 3 + 2] - positions[ia + 2]);
    const nz0 = (positions[ib] - positions[ia]) * (positions[c * 3 + 1] - positions[ia + 1]) - (positions[ib + 1] - positions[ia + 1]) * (positions[c * 3] - positions[ia]);
    const gx = corner(Math.min(nx - 1, px + 1), py, pz) - corner(Math.max(0, px - 1), py, pz);
    const gy = corner(px, Math.min(ny - 1, py + 1), pz) - corner(px, Math.max(0, py - 1), pz);
    const gz = corner(px, py, Math.min(nz - 1, pz + 1)) - corner(px, py, Math.max(0, pz - 1));
    if (nx0 * gx + ny0 * gy + nz0 * gz > 0) indices.push(a, b, c, a, c, d);
    else indices.push(a, c, b, a, d, c);
  };
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    if (vert[idOf(nx, ny, x, y, z)] < 0 && corner(x, y, z) * corner(Math.min(nx - 1, x + 1), y, z) >= 0
      && corner(x, y, z) * corner(x, Math.min(ny - 1, y + 1), z) >= 0
      && corner(x, y, z) * corner(x, y, Math.min(nz - 1, z + 1)) >= 0) continue;
    if (x < nx - 1 && (corner(x, y, z) < 0) !== (corner(x + 1, y, z) < 0)) quad(at(x, y - 1, z - 1), at(x, y, z - 1), at(x, y, z), at(x, y - 1, z), x, y, z);
    if (y < ny - 1 && (corner(x, y, z) < 0) !== (corner(x, y + 1, z) < 0)) quad(at(x - 1, y, z - 1), at(x, y, z - 1), at(x, y, z), at(x - 1, y, z), x, y, z);
    if (z < nz - 1 && (corner(x, y, z) < 0) !== (corner(x, y, z + 1) < 0)) quad(at(x - 1, y - 1, z), at(x, y - 1, z), at(x, y, z), at(x - 1, y, z), x, y, z);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function weld(mesh: Mesh, tol = 1e-4): Mesh {
  const p = mesh.positions;
  const map = new Map<string, number>();
  const q = (v: number) => Math.round(v / tol);
  const remap = new Int32Array(p.length / 3);
  const positions: number[] = [];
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

function clipMesh(mesh: Mesh, yCut: number, keepAbove: boolean): Mesh {
  const p = mesh.positions, ix = mesh.indices;
  const positions: number[] = [];
  const indices: number[] = [];
  const inside = (y: number) => keepAbove ? y >= yCut - 1e-5 : y <= yCut + 1e-5;
  for (let t = 0; t < ix.length; t += 3) {
    const verts = [0, 1, 2].map((k) => {
      const v = ix[t + k] * 3;
      return [p[v], p[v + 1], p[v + 2]];
    });
    const out: number[][] = [];
    for (let i = 0; i < verts.length; i += 1) {
      const s = verts[i], e = verts[(i + 1) % verts.length];
      const sIn = inside(s[1]), eIn = inside(e[1]);
      if (sIn && eIn) out.push(e);
      else if (sIn && !eIn) {
        const u = (yCut - s[1]) / (e[1] - s[1] || 1e-9);
        out.push([s[0] + (e[0] - s[0]) * u, yCut, s[2] + (e[2] - s[2]) * u]);
      } else if (!sIn && eIn) {
        const u = (yCut - s[1]) / (e[1] - s[1] || 1e-9);
        out.push([s[0] + (e[0] - s[0]) * u, yCut, s[2] + (e[2] - s[2]) * u]);
        out.push(e);
      }
    }
    if (out.length < 3) continue;
    const base = positions.length / 3;
    for (const v of out) positions.push(v[0], v[1], v[2]);
    for (let k = 1; k < out.length - 1; k += 1) indices.push(base, base + k, base + k + 1);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function boundaryLoops(mesh: Mesh) {
  const ix = mesh.indices;
  const count = new Map<string, number>();
  const keyOf = (a: number, b: number) => a < b ? `${a},${b}` : `${b},${a}`;
  const bump = (a: number, b: number) => count.set(keyOf(a, b), (count.get(keyOf(a, b)) ?? 0) + 1);
  for (let i = 0; i < ix.length; i += 3) bump(ix[i], ix[i + 1]), bump(ix[i + 1], ix[i + 2]), bump(ix[i + 2], ix[i]);
  const next = new Map<number, number>();
  const add = (a: number, b: number) => { if (count.get(keyOf(a, b)) === 1) next.set(a, b); };
  for (let i = 0; i < ix.length; i += 3) add(ix[i], ix[i + 1]), add(ix[i + 1], ix[i + 2]), add(ix[i + 2], ix[i]);
  const used = new Set<number>();
  const loops: number[][] = [];
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop: number[] = [];
    let cur = start;
    for (let guard = 0; guard < ix.length && !used.has(cur); guard += 1) {
      used.add(cur);
      loop.push(cur);
      const nxt = next.get(cur);
      if (nxt === undefined || nxt === start) break;
      cur = nxt;
    }
    if (loop.length > 3) loops.push(loop);
  }
  return loops;
}

function loopCenter(mesh: Mesh, loop: number[]) {
  let x = 0, z = 0;
  for (const v of loop) { x += mesh.positions[v * 3]; z += mesh.positions[v * 3 + 2]; }
  return { x: x / loop.length, z: z / loop.length };
}

function stitchLoops(upper: Mesh, lower: Mesh) {
  const up = boundaryLoops(upper);
  const lo = boundaryLoops(lower);
  const sizes = (loops: number[][]) => loops.map((loop) => loop.length).sort((a, b) => b - a).slice(0, 6).join(",");
  console.log(`stitch loops upper ${up.length} lower ${lo.length} sizes ${sizes(up)} | ${sizes(lo)}`);
  const base = upper.positions.length / 3;
  const positions = new Float32Array(upper.positions.length + lower.positions.length);
  positions.set(upper.positions, 0);
  positions.set(lower.positions, upper.positions.length);
  const indices: number[] = [...upper.indices];
  for (const index of lower.indices) indices.push(index + base);
  const extra: number[] = [];
  const used = new Set<number>();
  for (const lowerLoop of lo) {
    const c = loopCenter(lower, lowerLoop);
    let best = -1, bestD = Infinity;
    up.forEach((loop, index) => {
      if (used.has(index)) return;
      const o = loopCenter(upper, loop);
      const d = Math.hypot(o.x - c.x, o.z - c.z);
      if (d < bestD) { bestD = d; best = index; }
    });
    if (best < 0 || bestD > 40) continue;
    used.add(best);
    const A = up[best];
    let B = lowerLoop.map((index) => index + base);
    const area = (loop: number[]) => {
      let sum = 0;
      for (let i = 0; i < loop.length; i += 1) {
        const j = (i + 1) % loop.length;
        sum += positions[loop[i] * 3] * positions[loop[j] * 3 + 2] - positions[loop[j] * 3] * positions[loop[i] * 3 + 2];
      }
      return sum;
    };
    if (area(A) * area(B) > 0) B = [...B].reverse();
    let j0 = 0, jBest = Infinity;
    for (let j = 0; j < A.length; j += 1) {
      const d = Math.hypot(positions[A[j] * 3] - positions[B[0] * 3], positions[A[j] * 3 + 2] - positions[B[0] * 3 + 2]);
      if (d < jBest) { jBest = d; j0 = j; }
    }
    const n = B.length, m = A.length;
    const dist = (bi: number, aj: number) => Math.hypot(positions[B[bi] * 3] - positions[A[aj] * 3], positions[B[bi] * 3 + 2] - positions[A[aj] * 3 + 2]);
    const local: number[] = [];
    let i = 0, j = j0, iMoves = 0, jMoves = 0, guard = 0;
    while ((iMoves < n || jMoves < m) && guard < n + m + 4) {
      guard += 1;
      const ni = (i + 1) % n, nj = (j + 1) % m;
      if (iMoves < n && (jMoves >= m || dist(ni, j) <= dist(i, nj))) {
        local.push(B[i], B[ni], A[j]); i = ni; iMoves += 1;
      } else {
        local.push(B[i], A[nj], A[j]); j = nj; jMoves += 1;
      }
    }
    const cc = loopCenter(upper, A);
    let agree = 0, disagree = 0;
    for (let t = 0; t + 2 < local.length; t += 12) {
      const a = local[t] * 3, b = local[t + 1] * 3, c = local[t + 2] * 3;
      const nx0 = (positions[b + 1] - positions[a + 1]) * (positions[c + 2] - positions[a + 2]) - (positions[b + 2] - positions[a + 2]) * (positions[c + 1] - positions[a + 1]);
      const nz0 = (positions[b] - positions[a]) * (positions[c + 1] - positions[a + 1]) - (positions[b + 1] - positions[a + 1]) * (positions[c] - positions[a]);
      const mx = (positions[a] + positions[b] + positions[c]) / 3;
      const mz = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
      if (nx0 * (mx - cc.x) + nz0 * (mz - cc.z) >= 0) agree += 1; else disagree += 1;
    }
    if (disagree > agree) {
      for (let t = 0; t + 2 < local.length; t += 3) { const swap = local[t + 1]; local[t + 1] = local[t + 2]; local[t + 2] = swap; }
    }
    extra.push(...local);
  }
  const all = new Uint32Array(indices.length + extra.length);
  all.set(indices);
  extra.forEach((value, index) => { all[indices.length + index] = value; });
  return { positions, indices: all };
}

function partCount(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number) => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const ra = find(ix[i]);
    const rb = find(ix[i + 1]);
    const rc = find(ix[i + 2]);
    if (ra !== rb) parent[rb] = ra;
    const r = find(ra);
    if (r !== find(rc)) parent[find(rc)] = r;
  }
  const roots = new Set<number>();
  for (let i = 0; i < ix.length; i += 3) roots.add(find(ix[i]));
  return roots.size;
}

function census(mesh: Mesh) {
  const p = mesh.positions, ix = mesh.indices;
  const edges = new Map<string, number>();
  const add = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  let cx = 0, cy = 0, cz = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) { cx += p[i]; cy += p[i + 1]; cz += p[i + 2]; n += 1; }
  cx /= n || 1; cy /= n || 1; cz /= n || 1;
  let volume = 0, open = 0, nonManifold = 0;
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz;
    const bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz;
    const cxv = p[c] - cx, cyv = p[c + 1] - cy, czv = p[c + 2] - cz;
    volume += ax * (by * czv - bz * cyv) - ay * (bx * czv - bz * cxv) + az * (bx * cyv - by * cxv);
  }
  volume /= 6;
  for (const count of edges.values()) {
    if (count === 1) open += 1;
    else if (count !== 2) nonManifold += 1;
  }
  return { open, nonManifold, parts: partCount(mesh), outward: volume > 0, volume };
}

function flipMesh(mesh: Mesh): Mesh {
  const indices = new Uint32Array(mesh.indices);
  for (let i = 0; i < indices.length; i += 3) { const t = indices[i + 1]; indices[i + 1] = indices[i + 2]; indices[i + 2] = t; }
  return { positions: mesh.positions, indices };
}

function creases(mesh: Mesh, yMax: number) {
  const p = mesh.positions, ix = mesh.indices;
  const faces = ix.length / 3;
  const normals = new Float32Array(faces * 3);
  for (let f = 0; f < faces; f += 1) {
    const a = ix[f * 3] * 3, b = ix[f * 3 + 1] * 3, c = ix[f * 3 + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    const x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    const len = Math.hypot(x, y, z) || 1;
    normals[f * 3] = x / len; normals[f * 3 + 1] = y / len; normals[f * 3 + 2] = z / len;
  }
  const map = new Map<string, number>();
  let sharp = 0;
  const buckets = [0, 0, 0, 0];
  const byY = [0, 0, 0, 0];
  for (let f = 0; f < faces; f += 1) {
    const tri = [ix[f * 3], ix[f * 3 + 1], ix[f * 3 + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const prev = map.get(key);
      if (prev === undefined) { map.set(key, f); continue; }
      const my = (p[a * 3 + 1] + p[b * 3 + 1]) * 0.5;
      if (my > yMax) continue;
      const dot = normals[prev * 3] * normals[f * 3] + normals[prev * 3 + 1] * normals[f * 3 + 1] + normals[prev * 3 + 2] * normals[f * 3 + 2];
      const deg = Math.acos(Math.min(1, Math.max(-1, dot))) * 180 / Math.PI;
      if (deg > 60) sharp += 1;
      if (my <= CUT) {
        if (deg < 20) buckets[0] += 1;
        else if (deg < 60) buckets[1] += 1;
        else if (deg < 120) buckets[2] += 1;
        else buckets[3] += 1;
        if (deg > 60) {
          if (my < 0) byY[0] += 1;
          else if (my < 0.35) byY[1] += 1;
          else if (my < 1) byY[2] += 1;
          else byY[3] += 1;
        }
      }
    }
  }
  if (buckets[0] + buckets[1] + buckets[2] + buckets[3] > 0) console.log(`angles <20 ${buckets[0]} <60 ${buckets[1]} <120 ${buckets[2]} over ${buckets[3]} y ${byY.join("/")}`);
  return sharp;
}

function sampleGrid(sdf: Float32Array, ox: number, oy: number, oz: number, nx: number, ny: number, nz: number, x: number, y: number, z: number) {
  const fx = (x - ox) / CELL, fy = (y - oy) / CELL, fz = (z - oz) / CELL;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
  const tx = fx - x0, ty = fy - y0, tz = fz - z0;
  const at = (i: number, j: number, k: number) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) ? 4 : sdf[idOf(nx, ny, i, j, k)];
  const c00 = at(x0, y0, z0) * (1 - tx) + at(x0 + 1, y0, z0) * tx;
  const c10 = at(x0, y0 + 1, z0) * (1 - tx) + at(x0 + 1, y0 + 1, z0) * tx;
  const c01 = at(x0, y0, z0 + 1) * (1 - tx) + at(x0 + 1, y0, z0 + 1) * tx;
  const c11 = at(x0, y0 + 1, z0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1, z0 + 1) * tx;
  return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
}

function taubinLow(mesh: Mesh) {
  const src = mesh.positions;
  const count = src.length / 3;
  const ix = mesh.indices;
  const degree = new Int32Array(count);
  const touch = (a: number, b: number) => { if (a !== b) { degree[a] += 1; degree[b] += 1; } };
  for (let i = 0; i < ix.length; i += 3) touch(ix[i], ix[i + 1]), touch(ix[i + 1], ix[i + 2]), touch(ix[i + 2], ix[i]);
  const off = new Int32Array(count + 1);
  for (let i = 0; i < count; i += 1) off[i + 1] = off[i] + degree[i];
  const nbr = new Int32Array(off[count]);
  const fill = new Int32Array(count);
  const add = (a: number, b: number) => {
    if (a === b) return;
    nbr[off[a] + fill[a]] = b; fill[a] += 1;
    nbr[off[b] + fill[b]] = a; fill[b] += 1;
  };
  for (let i = 0; i < ix.length; i += 3) add(ix[i], ix[i + 1]), add(ix[i + 1], ix[i + 2]), add(ix[i + 2], ix[i]);
  let cur = Float32Array.from(src);
  const step = (pos: Float32Array, lambda: number) => {
    const next = new Float32Array(pos.length);
    for (let v = 0; v < count; v += 1) {
      const y = src[v * 3 + 1];
      const pin = y >= CUT - 0.35 ? 1 : y <= CUT - 1.2 ? 0 : (y - (CUT - 1.2)) / 0.85;
      const start = off[v], end = off[v + 1];
      if (end === start || pin >= 1) {
        next[v * 3] = pos[v * 3]; next[v * 3 + 1] = pos[v * 3 + 1]; next[v * 3 + 2] = pos[v * 3 + 2];
        continue;
      }
      let x = 0, yy = 0, z = 0;
      for (let k = start; k < end; k += 1) { const u = nbr[k] * 3; x += pos[u]; yy += pos[u + 1]; z += pos[u + 2]; }
      const inv = 1 / (end - start);
      const w = 1 - pin;
      next[v * 3] = pos[v * 3] + lambda * w * (x * inv - pos[v * 3]);
      next[v * 3 + 1] = pos[v * 3 + 1] + lambda * w * (yy * inv - pos[v * 3 + 1]);
      next[v * 3 + 2] = pos[v * 3 + 2] + lambda * w * (z * inv - pos[v * 3 + 2]);
    }
    return next;
  };
  for (let i = 0; i < 18; i += 1) { cur = step(cur, 0.5); cur = step(cur, -0.53); }
  return { positions: cur, indices: mesh.indices };
}

function meltLanding(mesh: Mesh) {
  const src = mesh.positions;
  const count = src.length / 3;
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
  for (let i = 0; i < ix.length; i += 3) add(ix[i], ix[i + 1]), add(ix[i + 1], ix[i + 2]), add(ix[i + 2], ix[i]);
  let cur = Float32Array.from(src);
  for (let pass = 0; pass < 24; pass += 1) {
    const next = new Float32Array(cur.length);
    for (let v = 0; v < count; v += 1) {
      const y = cur[v * 3 + 1];
      const w = y <= 1.4 ? 1 : y >= 2.4 ? 0 : (2.4 - y);
      const start = off[v], end = off[v + 1];
      if (end === start || w <= 0) {
        next[v * 3] = cur[v * 3]; next[v * 3 + 1] = cur[v * 3 + 1]; next[v * 3 + 2] = cur[v * 3 + 2];
        continue;
      }
      let x = 0, yy = 0, z = 0;
      for (let k = start; k < end; k += 1) { const u = nbr[k] * 3; x += cur[u]; yy += cur[u + 1]; z += cur[u + 2]; }
      const inv = 1 / (end - start);
      next[v * 3] = cur[v * 3] + 0.55 * w * (x * inv - cur[v * 3]);
      next[v * 3 + 1] = cur[v * 3 + 1] + 0.55 * w * (yy * inv - cur[v * 3 + 1]);
      next[v * 3 + 2] = cur[v * 3 + 2] + 0.55 * w * (z * inv - cur[v * 3 + 2]);
      const dx = next[v * 3] - src[v * 3], dy = next[v * 3 + 1] - src[v * 3 + 1], dz = next[v * 3 + 2] - src[v * 3 + 2];
      const moved = Math.hypot(dx, dy, dz);
      if (moved > MOVE) { const s = MOVE / moved; next[v * 3] = src[v * 3] + dx * s; next[v * 3 + 1] = src[v * 3 + 1] + dy * s; next[v * 3 + 2] = src[v * 3 + 2] + dz * s; }
    }
    cur = next;
  }
  return { positions: cur, indices: ix };
}

function limitDrift(mesh: Mesh, sharp: Float32Array, ox: number, oy: number, oz: number, nx: number, ny: number, nz: number) {
  const p = mesh.positions;
  const at = (x: number, y: number, z: number) => sampleGrid(sharp, ox, oy, oz, nx, ny, nz, x, y, z);
  for (let pass = 0; pass < 8; pass += 1) for (let v = 0; v < p.length; v += 3) {
    const y = p[v + 1];
    if (y > CUT - 1.2) continue;
    const s = at(p[v], y, p[v + 2]);
    if (Math.abs(s) <= MOVE) continue;
    const gx = at(p[v] + 0.25, y, p[v + 2]) - at(p[v] - 0.25, y, p[v + 2]);
    const gy = at(p[v], y + 0.25, p[v + 2]) - at(p[v], y - 0.25, p[v + 2]);
    const gz = at(p[v], y, p[v + 2] + 0.25) - at(p[v], y, p[v + 2] - 0.25);
    const glen = Math.hypot(gx, gy, gz) || 1;
    const step = Math.min(0.35, Math.abs(s) - MOVE);
    const sign = s > 0 ? 1 : -1;
    p[v] -= (gx / glen) * step * sign;
    p[v + 1] -= (gy / glen) * step * sign;
    p[v + 2] -= (gz / glen) * step * sign;
  }
}

function clampOutline(mesh: Mesh, plan: Float32Array, mass: Float32Array, box: { ox: number; oy: number; oz: number; nx: number; ny: number; nz: number; px: number; pz: number; pnx: number; pnz: number }) {
  const p = mesh.positions;
  const massAt = (x: number, y: number, z: number) => sampleGrid(mass, box.ox, box.oy, box.oz, box.nx, box.ny, box.nz, x, y, z);
  let moved = 0;
  for (let v = 0; v < p.length; v += 3) {
    const y = p[v + 1];
    if (y > 6 || y < -1) continue;
    let x = p[v], z = p[v + 2];
    let d = samplePlan(plan, box.px, box.pz, box.pnx, box.pnz, x, z);
    if (d <= 0.5 || y > 5.5) continue;
    if (massAt(x, y, z) < 0.15) continue;
    for (let step = 0; step < 16 && d > 0.5; step += 1) {
      const gx = samplePlan(plan, box.px, box.pz, box.pnx, box.pnz, x + 0.2, z) - samplePlan(plan, box.px, box.pz, box.pnx, box.pnz, x - 0.2, z);
      const gz = samplePlan(plan, box.px, box.pz, box.pnx, box.pnz, x, z + 0.2) - samplePlan(plan, box.px, box.pz, box.pnx, box.pnz, x, z - 0.2);
      const glen = Math.hypot(gx, gz) || 1;
      const before = d;
      x -= (gx / glen) * Math.max(0.15, Math.min(0.4, d - 0.5));
      z -= (gz / glen) * Math.max(0.15, Math.min(0.4, d - 0.5));
      d = samplePlan(plan, box.px, box.pz, box.pnx, box.pnz, x, z);
      if (d > before - 0.02) break;
    }
    if (x !== p[v] || z !== p[v + 2]) moved += 1;
    p[v] = x; p[v + 2] = z;
  }
  let maxPlan = 0;
  for (let v = 0; v < p.length; v += 3) {
    const y = p[v + 1];
    if (y < -0.7 || y > 4) continue;
    if (massAt(p[v], y, p[v + 2]) < 0.15) continue;
    const d = samplePlan(plan, box.px, box.pz, box.pnx, box.pnz, p[v], p[v + 2]);
    if (d > maxPlan) maxPlan = d;
  }
  return { moved, maxPlan };
}

function rippleLow(mesh: Mesh, yLo = -1, yHi = CUT) {
  const p = mesh.positions, count = p.length / 3, ix = mesh.indices;
  const nx = new Float32Array(count), ny = new Float32Array(count), nz = new Float32Array(count);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
    const acx = p[c * 3] - p[a * 3], acy = p[c * 3 + 1] - p[a * 3 + 1], acz = p[c * 3 + 2] - p[a * 3 + 2];
    const x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    nx[a] += x; ny[a] += y; nz[a] += z; nx[b] += x; ny[b] += y; nz[b] += z; nx[c] += x; ny[c] += y; nz[c] += z;
  }
  const keep = Math.max(1, Math.floor(count / 24000));
  const buckets = new Map<string, number[]>();
  for (let v = 0; v < count; v += keep) {
    if (p[v * 3 + 1] > yHi || p[v * 3 + 1] < yLo) continue;
    const key = `${Math.floor(p[v * 3])},${Math.floor(p[v * 3 + 1])},${Math.floor(p[v * 3 + 2])}`;
    const list = buckets.get(key);
    if (list) list.push(v); else buckets.set(key, [v]);
  }
  const step = Math.max(1, Math.floor(count / 4000));
  const samples: { x: number; y: number; z: number; h: number }[] = [];
  for (let v = 0; v < count; v += step) {
    const y = p[v * 3 + 1];
    if (y > yHi || y < yLo) continue;
    const x = p[v * 3], z = p[v * 3 + 2];
    const nl = Math.hypot(nx[v], ny[v], nz[v]) || 1;
    let sx = 0, sy = 0, sz = 0, wsum = 0;
    for (let dz = -6; dz <= 6; dz += 1) for (let dy = -3; dy <= 3; dy += 1) for (let dx = -6; dx <= 6; dx += 1) {
      const list = buckets.get(`${Math.floor(x) + dx},${Math.floor(y) + dy},${Math.floor(z) + dz}`);
      if (!list) continue;
      for (const u of list) {
        const ddx = p[u * 3] - x, ddy = p[u * 3 + 1] - y, ddz = p[u * 3 + 2] - z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 > 36 || d2 === 0) continue;
        const w = Math.exp(-0.5 * d2 / (2.75 * 2.75));
        sx += p[u * 3] * w; sy += p[u * 3 + 1] * w; sz += p[u * 3 + 2] * w; wsum += w;
      }
    }
    if (wsum < 1e-4) continue;
    const h = ((x - sx / wsum) * nx[v] + (y - sy / wsum) * ny[v] + (z - sz / wsum) * nz[v]) / nl;
    samples.push({ x, y, z, h });
  }
  if (samples.length < 20) return 0;
  let sum = 0;
  for (const s of samples) {
    let hs = 0, hn = 0;
    for (const other of samples) {
      const dx = other.x - s.x, dy = other.y - s.y, dz = other.z - s.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > 36) continue;
      const w = Math.exp(-0.5 * d2 / (2.5 * 2.5));
      hs += other.h * w; hn += w;
    }
    const residual = s.h - (hn > 1e-6 ? hs / hn : 0);
    sum += residual * residual;
  }
  return Math.sqrt(sum / samples.length);
}

function flattenBottom(mesh: Mesh): Mesh {
  const p = Float32Array.from(mesh.positions);
  for (let v = 1; v < p.length; v += 3) {
    if (p[v] < -0.28) p[v] = -THICK;
  }
  return { positions: p, indices: mesh.indices };
}

function orientMesh(mesh: Mesh): Mesh {
  const ix = Uint32Array.from(mesh.indices);
  const p = mesh.positions;
  const faces = ix.length / 3;
  const normal = (f: number) => {
    const a = ix[f * 3] * 3, b = ix[f * 3 + 1] * 3, c = ix[f * 3 + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    return [aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx];
  };
  const edges = new Map<string, number[]>();
  for (let f = 0; f < faces; f += 1) for (let e = 0; e < 3; e += 1) {
    const a = ix[f * 3 + e], b = ix[f * 3 + (e + 1) % 3];
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const list = edges.get(key);
    if (list) list.push(f); else edges.set(key, [f]);
  }
  const seen = new Uint8Array(faces);
  let seed = 0, best = -Infinity;
  for (let f = 0; f < faces; f += 1) {
    const y = (p[ix[f * 3] * 3 + 1] + p[ix[f * 3 + 1] * 3 + 1] + p[ix[f * 3 + 2] * 3 + 1]) / 3;
    const n = normal(f);
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    if (n[1] / len > 0.6 && y > best) { best = y; seed = f; }
  }
  const queue = [seed];
  seen[seed] = 1;
  for (let q = 0; q < queue.length; q += 1) {
    const f = queue[q];
    const n0 = normal(f);
    for (let e = 0; e < 3; e += 1) {
      const a = ix[f * 3 + e], b = ix[f * 3 + (e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      for (const g of edges.get(key) ?? []) {
        if (g === f || seen[g]) continue;
        const n1 = normal(g);
        if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] < 0) {
          const swap = ix[g * 3 + 1]; ix[g * 3 + 1] = ix[g * 3 + 2]; ix[g * 3 + 2] = swap;
        }
        seen[g] = 1;
        queue.push(g);
      }
    }
  }
  return { positions: p, indices: ix };
}

function capSmallLoops(mesh: Mesh, maxVerts: number) {
  const loops = boundaryLoops(mesh);
  const positions = Array.from(mesh.positions);
  const indices = Array.from(mesh.indices);
  let capped = 0;
  for (const loop of loops) {
    if (loop.length < 3 || loop.length > maxVerts) continue;
    let x = 0, y = 0, z = 0;
    for (const v of loop) { x += positions[v * 3]; y += positions[v * 3 + 1]; z += positions[v * 3 + 2]; }
    const c = positions.length / 3;
    positions.push(x / loop.length, y / loop.length, z / loop.length);
    const fan: number[] = [];
    for (let i = 0; i < loop.length; i += 1) fan.push(loop[i], loop[(i + 1) % loop.length], c);
    let up = 0;
    for (let t = 0; t + 2 < fan.length; t += 3) {
      const a = fan[t] * 3, b = fan[t + 1] * 3, cv = fan[t + 2] * 3;
      const ny0 = (positions[b + 2] - positions[a + 2]) * (positions[cv] - positions[a]) - (positions[b] - positions[a]) * (positions[cv + 2] - positions[a + 2]);
      if (ny0 >= 0) up += 1; else up -= 1;
    }
    if (up < 0) {
      for (let t = 0; t + 2 < fan.length; t += 3) { const swap = fan[t]; fan[t] = fan[t + 1]; fan[t + 1] = swap; }
    }
    indices.push(...fan);
    capped += 1;
  }
  return { mesh: { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }, capped, loops: loops.length };
}

function pointFloor(area: number) {
  const raw = readFileSync(chunksPath, "utf8");
  const start = raw.indexOf('"id": "chunk-1"');
  const end = raw.indexOf('"id": "chunk-2"');
  const region = raw.slice(start, end);
  const floorAt = region.indexOf('"id": "floor"');
  const after = region.indexOf('"id": "', floorAt + 16);
  const block = region.slice(floorAt, after);
  const caption = `One continuous slab, top at y = 0, 0.5 ft thick, with a soft cove where the clusters meet the floor. ${Math.round(area)} sq ft.`;
  const next = block
    .replace(/"mesh": "data\/interpretation\/lab\/chunk-1-v4\/[^"]+"/, '"mesh": "data/interpretation/lab/chunk-1-v4/stage-4-floor-v5.obj"')
    .replace(/"caption": "[^"]+"/, `"caption": "${caption}"`)
    .replace(/"floorArea": "[^"]+"/, `"floorArea": "${Math.round(area)}"`);
  const updated = raw.slice(0, start) + region.slice(0, floorAt) + next + region.slice(after) + raw.slice(end);
  const parsed = JSON.parse(updated) as { chunks: { id: string; stages?: { id: string; mesh: string }[] }[] };
  const chunk = parsed.chunks.find((item) => item.id === "chunk-1");
  const floor = chunk?.stages?.find((stage) => stage.id === "floor");
  const connect = chunk?.stages?.find((stage) => stage.id === "connect");
  if (floor?.mesh !== "data/interpretation/lab/chunk-1-v4/stage-4-floor-v5.obj") throw new Error("floor path was not updated");
  if (!connect?.mesh.endsWith("stage-3b-connect-v3-repaired.obj")) throw new Error("connect path changed");
  writeFileSync(chunksPath, updated);
}

async function main() {
  const branch = execSync("git branch --show-current", { encoding: "utf8" }).trim();
  if (branch !== "interp-on-authoritative-2026-12-17") throw new Error(`wrong branch ${branch}`);
  const started = Date.now();
  if (!existsSync(backupPath)) copyFileSync(chunksPath, backupPath);
  console.log("reading floor v4 for the crease count");
  const previous = readObj(previousPath);
  const beforeRow = census(previous);
  const beforeCrease = creases(previous, 8);
  console.log(`v4 open ${beforeRow.open} parts ${beforeRow.parts} vol ${Math.round(beforeRow.volume)} creases ${beforeCrease}`);
  console.log("reading repaired connect");
  const mass = readObj(massPath);
  const outline = JSON.parse(readFileSync(join(dir, "floor-outline.json"), "utf8")) as { loops: { x: number; z: number }[][] };
  const loop = outline.loops[0];
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, minY = Infinity;
  const mp = mass.positions;
  for (let i = 0; i < mp.length; i += 3) {
    if (mp[i] < minX) minX = mp[i]; if (mp[i] > maxX) maxX = mp[i];
    if (mp[i + 2] < minZ) minZ = mp[i + 2]; if (mp[i + 2] > maxZ) maxZ = mp[i + 2];
    if (mp[i + 1] < minY) minY = mp[i + 1];
  }
  for (const p of loop) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
  }
  const px = Math.floor(minX) - 8, pz = Math.floor(minZ) - 8;
  const pnx = Math.ceil((maxX - px) / CELL) + 20, pnz = Math.ceil((maxZ - pz) / CELL) + 20;
  const mask = new Uint8Array(pnx * pnz);
  fillPoly(loop, mask, px, pz, pnx, pnz);
  let cells = 0;
  for (let i = 0; i < mask.length; i += 1) cells += mask[i];
  const seen = new Uint8Array(mask.length);
  let planPieces = 0;
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    planPieces += 1;
    const queue = [start];
    seen[start] = 1;
    for (let q = 0; q < queue.length; q += 1) {
      const i = queue[q], x = i % pnx, z = Math.floor(i / pnx);
      for (const j of [i + 1, i - 1, i + pnx, i - pnx]) {
        if (j < 0 || j >= mask.length || seen[j] || !mask[j]) continue;
        if (j === i + 1 && x === pnx - 1) continue;
        if (j === i - 1 && x === 0) continue;
        seen[j] = 1;
        queue.push(j);
      }
    }
  }
  const area = cells * CELL * CELL;
  console.log(`outline area ${Math.round(area)} pieces ${planPieces}`);
  const plan = signedPlan(mask, pnx, pnz);
  const oy = Math.floor(Math.min(minY, -THICK) - 1) - CELL * 0.5;
  const yTop = 8;
  const ny = Math.ceil((yTop - oy) / CELL) + 2;
  const gx = Math.floor(minX) - 6, gz = Math.floor(minZ) - 6;
  const gnx = Math.ceil((maxX - gx) / CELL) + 14, gnz = Math.ceil((maxZ - gz) / CELL) + 14;
  console.log(`band ${gnx}x${ny}x${gnz}`);
  if (gnx * ny * gnz > 8_000_000) throw new Error("fusion grid is too large");
  const solid = occupy(mass, gx, oy, gz, gnx, ny, gnz);
  let massCells = 0;
  for (let i = 0; i < solid.length; i += 1) massCells += solid[i];
  console.log(`mass solid cells ${massCells}`);
  const massSdf = sdfFrom(solid, gnx, ny, gnz);
  const sharp = Float32Array.from(massSdf);
  for (let z = 0; z < gnz; z += 1) for (let y = 0; y < ny; y += 1) {
    const wy = oy + y * CELL;
    if (wy >= 8) continue;
    const wz = gz + z * CELL;
    for (let x = 0; x < gnx; x += 1) {
      const i = idOf(gnx, ny, x, y, z);
      const signed = samplePlan(plan, px, pz, pnx, pnz, gx + x * CELL, wz);
      const plate = signed > 1 ? 40 : slabDistance(signed, wy);
      const rx = Math.min(FILLET, Math.max(0, massSdf[i] + 0.5 - signed));
      const widened = massSdf[i] - coveOffset(wy, rx);
      const floor = signed > 0.55 ? signed - 0.5 : wy;
      let field = wy >= 0 ? smoothMin(widened, floor, 1.25) : Math.min(massSdf[i], plate);
      if (wy < -THICK) field = Math.max(field, -(wy + THICK));
      if (wy >= 3.5) field = massSdf[i];
      sharp[i] = field;
    }
  }
  let added = 0;
  for (let z = 0; z < gnz; z += 1) for (let y = 0; y < ny; y += 1) {
    const wy = oy + y * CELL;
    if (wy < -0.6 || wy > 0.2) continue;
    for (let x = 0; x < gnx; x += 1) {
      const i = idOf(gnx, ny, x, y, z);
      if (sharp[i] < 0 && massSdf[i] > 0) added += 1;
    }
  }
  console.log(`slab cells added under the masses ${added}`);
  console.log("blurring the blend");
  const blurred = blurGaussian(sharp, gnx, ny, gnz, SIGMA, 1.2);
  for (let z = 0; z < gnz; z += 1) for (let y = 0; y < ny; y += 1) {
    const wy = oy + y * CELL;
    const hold = wy >= CUT - CELL ? 0 : wy <= CUT - 1.6 ? 1 : Math.max(0, (CUT - CELL - wy) / (1.6 - CELL));
    const wz = gz + z * CELL;
    for (let x = 0; x < gnx; x += 1) {
      const i = idOf(gnx, ny, x, y, z);
      let value = sharp[i] * (1 - hold) + blurred[i] * hold;
      const signed = samplePlan(plan, px, pz, pnx, pnz, gx + x * CELL, wz);
      if (signed < 0.15 && wy <= -0.32) value = Math.min(massSdf[i], -(wy + THICK));
      else if (signed < -0.2 && wy <= -0.08 && wy >= -THICK) value = Math.min(value, slabDistance(signed, wy));
      blurred[i] = value;
    }
  }
  console.log("meshing the cove");
  let lower = weld(clipMesh(surfaceNets(gx, oy, gz, gnx, ny, gnz, blurred, CUT + 1.5), CUT, false), 1e-4);
  const lowerRow = census(lower);
  console.log(`lower open ${lowerRow.open} parts ${lowerRow.parts} vol ${Math.round(lowerRow.volume)}`);
  lower = taubinLow(lower);
  const clamped = clampOutline(lower, plan, massSdf, { ox: gx, oy, oz: gz, nx: gnx, ny, nz: gnz, px, pz, pnx, pnz });
  console.log(`outline clamp moved ${clamped.moved} skirt verts, slab-band max plan ${clamped.maxPlan.toFixed(2)}`);
  const upper = weld(clipMesh(mass, CUT, true), 1e-4);
  const upperRow = census(upper);
  console.log(`upper open ${upperRow.open} parts ${upperRow.parts}`);
  let fused = weld(stitchLoops(upper, lower), 1e-4);
  const capped = capSmallLoops(fused, 500);
  fused = capped.mesh;
  console.log(`capped ${capped.capped} of ${capped.loops} leftover loops`);
  let row = census(fused);
  if (row.nonManifold) {
    const seen = new Map<string, number>();
    const ix = fused.indices;
    const touch = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    };
    for (let i = 0; i < ix.length; i += 3) touch(ix[i], ix[i + 1]), touch(ix[i + 1], ix[i + 2]), touch(ix[i + 2], ix[i]);
    for (const [key, count] of seen) {
      if (count === 2) continue;
      const [a, b] = key.split(",").map(Number);
      const y = (fused.positions[a * 3 + 1] + fused.positions[b * 3 + 1]) * 0.5;
      console.log(`nonmanifold x${count} at y ${y.toFixed(2)}`);
    }
  }
  if (!row.outward) { fused = flipMesh(fused); row = census(fused); }
  const afterCrease = creases(fused, 8);
  const ripple = rippleLow(fused);
  console.log(`ripple bands ${rippleLow(fused, 1, 4).toFixed(3)} / ${rippleLow(fused, 0, 1).toFixed(3)} / ${rippleLow(fused, -1, 0).toFixed(3)}`);
  const flush = clamped.maxPlan;
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const report = {
    seconds,
    filletFt: FILLET,
    sigmaFt: SIGMA,
    cutFt: CUT,
    areaSqFt: Math.round(area),
    volumeBefore: Math.round(beforeRow.volume),
    volumeAfter: Math.round(row.volume),
    volumeChange: Math.round(row.volume - beforeRow.volume),
    creasesBefore: beforeCrease,
    creasesAfter: afterCrease,
    rippleLowFt: Math.round(ripple * 1000) / 1000,
    outlineFlushFt: Math.round(flush * 100) / 100,
    open: row.open,
    nonManifold: row.nonManifold,
    components: row.parts,
    outward: row.outward,
  };
  writeFileSync(join(dir, "floor-v5-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  const gate = row.open || row.nonManifold || row.parts !== 1 || !row.outward || flush > 0.55 || afterCrease >= beforeCrease || ripple > 0.06;
  if (gate) throw new Error("fused floor missed a gate");
  await writeObj(join(dir, "stage-4-floor-v5.obj"), fused);
  pointFloor(area);
  console.log(`wrote floor v5 in ${seconds}s`);
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
