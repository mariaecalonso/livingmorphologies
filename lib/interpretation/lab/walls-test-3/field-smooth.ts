import type { Mesh } from "../walls-test-2/load-clusters";
import { meshVolume, taubin } from "./smooth";

/** Coarse field for the bump dial. One cell is half a foot. */
export const CELL = 0.5;

export type Field = {
  ox: number;
  oy: number;
  oz: number;
  nx: number;
  ny: number;
  nz: number;
  sdf: Float32Array;
  medial: Uint8Array;
  cell?: number;
};

const INF = 1e12;

function id(f: { nx: number; ny: number }, x: number, y: number, z: number) {
  return x + f.nx * (y + f.ny * z);
}

function edt1d(src: Float64Array, n: number, out: Float64Array) {
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q += 1) {
    let s = ((src[q] + q * q) - (src[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (k > 0 && s <= z[k]) {
      k -= 1;
      s = ((src[q] + q * q) - (src[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1] < q) k += 1;
    const dx = q - v[k];
    out[q] = dx * dx + src[v[k]];
  }
}

function distanceTo(seed: Uint8Array, nx: number, ny: number, nz: number) {
  const dist = new Float32Array(seed.length);
  for (let i = 0; i < seed.length; i += 1) dist[i] = seed[i] ? 0 : INF;
  const span = Math.max(nx, ny, nz);
  const line = new Float64Array(span);
  const tmp = new Float64Array(span);
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) line[x] = dist[at(x, y, z)];
    edt1d(line, nx, tmp);
    for (let x = 0; x < nx; x += 1) dist[at(x, y, z)] = tmp[x];
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    for (let y = 0; y < ny; y += 1) line[y] = dist[at(x, y, z)];
    edt1d(line, ny, tmp);
    for (let y = 0; y < ny; y += 1) dist[at(x, y, z)] = tmp[y];
  }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    for (let z = 0; z < nz; z += 1) line[z] = dist[at(x, y, z)];
    edt1d(line, nz, tmp);
    for (let z = 0; z < nz; z += 1) dist[at(x, y, z)] = tmp[z];
  }
  return dist;
}

function floodSolid(surface: Uint8Array, nx: number, ny: number, nz: number) {
  const outside = new Uint8Array(surface.length);
  const queue: number[] = [];
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = x + nx * (y + ny * z);
    if (outside[i] || surface[i]) return;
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
  const solid = new Uint8Array(surface.length);
  let interior = 0;
  for (let i = 0; i < outside.length; i += 1) {
    solid[i] = outside[i] ? 0 : 1;
    if (solid[i] && !surface[i]) interior += 1;
  }
  return { solid, interior };
}

export function buildSdf(mesh: Mesh, cell = CELL, pad = 10): Field {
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
  const ox = Math.floor((minX - pad) / cell) * cell;
  const oy = Math.floor((Math.min(0, minY) - 2) / cell) * cell;
  const oz = Math.floor((minZ - pad) / cell) * cell;
  const nx = Math.ceil((maxX + pad - ox) / cell) + 1;
  const ny = Math.ceil((maxY + pad - oy) / cell) + 1;
  const nz = Math.ceil((maxZ + pad - oz) / cell) + 1;
  if (nx * ny * nz > 24_000_000) throw new Error(`Field ${nx}x${ny}x${nz} is too large`);
  const surface = new Uint8Array(nx * ny * nz);
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / cell);
    const j = Math.round((y - oy) / cell);
    const k = Math.round((z - oz) / cell);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    surface[id({ nx, ny }, i, j, k)] = 1;
  };
  const ix = mesh.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const edge = Math.max(Math.hypot(abx, aby, abz), Math.hypot(acx, acy, acz), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (cell * 0.45)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + abx * su + acx * sv, ay + aby * su + acy * sv, az + abz * su + acz * sv);
    }
  }
  let filled = floodSolid(surface, nx, ny, nz);
  if (filled.interior < 80) {
    const dilated = new Uint8Array(surface.length);
    for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
      if (!surface[id({ nx, ny }, x, y, z)]) continue;
      for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        dilated[id({ nx, ny }, x + dx, y + dy, z + dz)] = 1;
      }
    }
    filled = floodSolid(dilated, nx, ny, nz);
  }
  const empty = new Uint8Array(filled.solid.length);
  for (let i = 0; i < empty.length; i += 1) empty[i] = filled.solid[i] ? 0 : 1;
  const dOut = distanceTo(filled.solid, nx, ny, nz);
  const dIn = distanceTo(empty, nx, ny, nz);
  const sdf = new Float32Array(filled.solid.length);
  for (let i = 0; i < sdf.length; i += 1) {
    sdf[i] = filled.solid[i] ? -Math.sqrt(Math.max(0, dIn[i])) * cell : Math.sqrt(Math.max(0, dOut[i])) * cell;
  }
  const medial = new Uint8Array(sdf.length);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    const i = id({ nx, ny }, x, y, z);
    if (sdf[i] >= -0.15) continue;
    const here = sdf[i];
    let deeper = true;
    let stricter = false;
    for (const j of [
      id({ nx, ny }, x + 1, y, z), id({ nx, ny }, x - 1, y, z),
      id({ nx, ny }, x, y + 1, z), id({ nx, ny }, x, y - 1, z),
      id({ nx, ny }, x, y, z + 1), id({ nx, ny }, x, y, z - 1),
    ]) {
      if (sdf[j] < here - 1e-4) deeper = false;
      if (sdf[j] > here + 1e-4) stricter = true;
    }
    if (deeper && stricter) medial[i] = 1;
  }
  return { ox, oy, oz, nx, ny, nz, sdf, medial, cell };
}

function kernelFor(sigmaCells: number) {
  const radius = Math.max(1, Math.ceil(sigmaCells * 3));
  const k = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-0.5 * (i / sigmaCells) ** 2);
    k[i + radius] = w;
    sum += w;
  }
  for (let i = 0; i < k.length; i += 1) k[i] /= sum;
  return k;
}

export function blurSeparable(src: Float32Array, nx: number, ny: number, nz: number, sigmaCells: number) {
  const kernel = kernelFor(sigmaCells);
  const radius = (kernel.length - 1) >> 1;
  let cur = src;
  for (const axis of [0, 1, 2] as const) {
    const next = new Float32Array(cur.length);
    const n = axis === 0 ? nx : axis === 1 ? ny : nz;
    const aN = axis === 0 ? ny : nx;
    const bN = axis === 2 ? ny : nz;
    for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
      const sample = (t: number) => {
        const u = t < 0 ? 0 : t >= n ? n - 1 : t;
        const x = axis === 0 ? u : a;
        const y = axis === 1 ? u : axis === 0 ? a : b;
        const z = axis === 2 ? u : b;
        return cur[x + nx * (y + ny * z)];
      };
      for (let t = 0; t < n; t += 1) {
        let acc = 0;
        for (let k = -radius; k <= radius; k += 1) acc += kernel[k + radius] * sample(t + k);
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        next[x + nx * (y + ny * z)] = acc;
      }
    }
    cur = next;
  }
  return cur;
}

function protect(field: Field, src: Float32Array, blurred: Float32Array, limit: number, features: { x: number; y: number; z: number }[]) {
  const { nx, ny, nz, ox, oy, oz, medial } = field;
  const out = new Float32Array(blurred.length);
  for (let i = 0; i < blurred.length; i += 1) {
    const lo = src[i] - limit;
    const hi = src[i] + limit;
    out[i] = blurred[i] < lo ? lo : blurred[i] > hi ? hi : blurred[i];
  }
  const gap = new Uint8Array(src.length);
  const queue: number[] = [];
  const tryGap = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = id(field, x, y, z);
    if (gap[i] || src[i] <= 0.4) return;
    gap[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) tryGap(x, y, z);
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    const z = Math.floor(i / (nx * ny));
    tryGap(x + 1, y, z); tryGap(x - 1, y, z); tryGap(x, y + 1, z); tryGap(x, y - 1, z); tryGap(x, y, z + 1); tryGap(x, y, z - 1);
  }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    const i = id(field, x, y, z);
    const wy = oy + y * CELL;
    if (src[i] <= -0.75) out[i] = Math.min(out[i], -0.75);
    else if (medial[i]) out[i] = Math.min(out[i], -0.2);
    if (gap[i]) out[i] = Math.max(out[i], 0.12);
    if (wy < 0) out[i] = Math.max(out[i], 0.35);
  }
  for (const feature of features) {
    const x0 = Math.max(1, Math.floor((feature.x - 1.2 - ox) / CELL));
    const x1 = Math.min(nx - 2, Math.ceil((feature.x + 1.2 - ox) / CELL));
    const y0 = Math.max(1, Math.floor((feature.y - 3 - oy) / CELL));
    const y1 = Math.min(ny - 2, Math.ceil((feature.y + 3 - oy) / CELL));
    const z0 = Math.max(1, Math.floor((feature.z - 1.2 - oz) / CELL));
    const z1 = Math.min(nz - 2, Math.ceil((feature.z + 1.2 - oz) / CELL));
    for (let z = z0; z <= z1; z += 1) for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
      const wx = ox + x * CELL, wy = oy + y * CELL, wz = oz + z * CELL;
      if (Math.hypot(wx - feature.x, wz - feature.z) > 1.2 || Math.abs(wy - feature.y) > 3) continue;
      const i = id(field, x, y, z);
      const lo = src[i] - 1;
      const hi = src[i] + 1;
      out[i] = out[i] < lo ? lo : out[i] > hi ? hi : out[i];
    }
  }
  return out;
}

function voxelVolume(sdf: Float32Array, iso: number) {
  let n = 0;
  for (let i = 0; i < sdf.length; i += 1) if (sdf[i] < iso) n += 1;
  return n * CELL * CELL * CELL;
}

export function surfaceNets(field: Field, sdf: Float32Array): Mesh {
  const { nx, ny, nz, ox, oy, oz } = field;
  const cell = field.cell ?? CELL;
  const vertOf = new Int32Array(nx * ny * nz);
  vertOf.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = (x: number, y: number, z: number) => sdf[id(field, x, y, z)];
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
    vertOf[id(field, x, y, z)] = positions.length / 3;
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
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vertOf[id(field, x, y, z)];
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
  const pos = Float32Array.from(positions);
  let minY = Infinity;
  for (let i = 1; i < pos.length; i += 3) if (pos[i] < minY) minY = pos[i];
  if (minY > -0.8 && minY < 0.8 && Math.abs(minY) > 0.001) {
    for (let i = 1; i < pos.length; i += 3) pos[i] -= minY;
  }
  return { positions: pos, indices: Uint32Array.from(indices) };
}

function bake(field: Field, guarded: Float32Array, iso: number) {
  const baked = new Float32Array(guarded.length);
  for (let i = 0; i < baked.length; i += 1) {
    let value = guarded[i] - iso;
    if (field.medial[i] && field.sdf[i] > -0.75) value = Math.min(value, -0.12);
    if (field.sdf[i] > 0.4 && guarded[i] >= 0.1) value = Math.max(value, 0.08);
    baked[i] = value;
  }
  return baked;
}

function seekIso(sdf: Float32Array, volumeTarget: number, lo: number, hi: number) {
  let iso = 0;
  for (let step = 0; step < 10; step += 1) {
    iso = (lo + hi) / 2;
    if (voxelVolume(sdf, iso) < volumeTarget) lo = iso;
    else hi = iso;
  }
  return iso;
}

/** Shift the zero level so the voxel solid matches the mesh volume before any blur. */
export function calibrate(field: Field, volumeTarget: number) {
  const iso = seekIso(field.sdf, volumeTarget, -1, 1);
  for (let i = 0; i < field.sdf.length; i += 1) field.sdf[i] -= iso;
  return iso;
}

export function smoothField(
  field: Field,
  cutoffFt: number,
  volumeTarget: number,
  features: { x: number; y: number; z: number }[],
  silhouetteFt: number,
) {
  const started = Date.now();
  const sigmaCells = (cutoffFt / 4) / CELL;
  const blurred = blurSeparable(field.sdf, field.nx, field.ny, field.nz, sigmaCells);
  let moved = 0;
  let movedN = 0;
  for (let i = 0; i < blurred.length; i += 1) {
    if (Math.abs(field.sdf[i]) > 1) continue;
    moved += Math.abs(blurred[i] - field.sdf[i]);
    movedN += 1;
  }
  for (let i = 0; i < blurred.length; i += 1) {
    if (field.sdf[i] <= -0.75 && blurred[i] > -0.2) blurred[i] = -0.2;
  }
  const gap = new Uint8Array(blurred.length);
  const queue: number[] = [];
  const tryGap = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= field.nx || y >= field.ny || z >= field.nz) return;
    const i = id(field, x, y, z);
    if (gap[i] || field.sdf[i] <= 1) return;
    gap[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < field.nz; z += 1) for (let y = 0; y < field.ny; y += 1) for (let x = 0; x < field.nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === field.nx - 1 || y === field.ny - 1 || z === field.nz - 1) tryGap(x, y, z);
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    const x = i % field.nx;
    const y = Math.floor(i / field.nx) % field.ny;
    const z = Math.floor(i / (field.nx * field.ny));
    tryGap(x + 1, y, z); tryGap(x - 1, y, z); tryGap(x, y + 1, z); tryGap(x, y - 1, z); tryGap(x, y, z + 1); tryGap(x, y, z - 1);
  }
  let iso = seekIso(blurred, volumeTarget, -1.2, 1.2);
  const baked = new Float32Array(blurred.length);
  for (let i = 0; i < baked.length; i += 1) {
    baked[i] = blurred[i] - iso;
    if (gap[i]) baked[i] = Math.max(baked[i], 0.08);
  }
  let mesh = surfaceNets(field, baked);
  mesh = taubin(mesh, 2, null);
  return {
    mesh,
    seconds: (Date.now() - started) / 1000,
    iso,
    sigmaFt: cutoffFt / 4,
    volume: meshVolume(mesh),
    fieldMoveFt: movedN ? moved / movedN : 0,
  };
}

/** Close a mesh on the 0.5 ft field without blurring it. */
export function solidify(mesh: Mesh): Mesh {
  const field = buildSdf(mesh);
  return taubin(surfaceNets(field, field.sdf), 2, null);
}

export function extractEdited(mesh: Mesh, edit: (field: Field, sdf: Float32Array) => void): Mesh {
  const field = buildSdf(mesh);
  const sdf = Float32Array.from(field.sdf);
  edit(field, sdf);
  return taubin(surfaceNets(field, sdf), 2, null);
}

/** Blur and extract only, with no clamps and no Taubin. Used to see whether spikes come from the level set itself. */
export function blurExtract(field: Field, cutoffFt: number) {
  const sigmaCells = (cutoffFt / 4) / CELL;
  const blurred = blurSeparable(field.sdf, field.nx, field.ny, field.nz, sigmaCells);
  return surfaceNets(field, blurred);
}
