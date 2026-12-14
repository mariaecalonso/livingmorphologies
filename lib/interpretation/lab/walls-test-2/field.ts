import { createWriteStream } from "node:fs";
import type { Mesh } from "./load-clusters";

export const CELL = 0.25;

export type Grid = {
  ox: number;
  oy: number;
  oz: number;
  nx: number;
  ny: number;
  nz: number;
  solid: Uint8Array;
};

export type Feature = { x: number; z: number; y: number; kind: string };

const INF = 1e12;

function id(g: Grid, x: number, y: number, z: number) {
  return x + g.nx * (y + g.ny * z);
}

function worldBox(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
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

export function voxelize(mesh: Mesh, pad = 5): Grid {
  const box = worldBox(mesh);
  const ox = Math.floor((Math.min(box.minX, box.minX) - pad) / CELL) * CELL;
  const oy = Math.floor((Math.min(0, box.minY) - 2) / CELL) * CELL;
  const oz = Math.floor((box.minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / CELL) + 1;
  if (nx * ny * nz > 14_000_000) throw new Error(`Grid ${nx}x${ny}x${nz} is too large`);
  const g: Grid = { ox, oy, oz, nx, ny, nz, solid: new Uint8Array(nx * ny * nz) };
  const p = mesh.positions;
  const ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / CELL);
    const j = Math.round((y - oy) / CELL);
    const k = Math.round((z - oz) / CELL);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return;
    g.solid[id(g, i, j, k)] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const edge = Math.max(Math.hypot(abx, aby, abz), Math.hypot(acx, acy, acz), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (CELL * 0.75)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + abx * su + acx * sv, ay + aby * su + acy * sv, az + abz * su + acz * sv);
    }
  }
  const shell = g.solid;
  const dilated = new Uint8Array(shell.length);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (!shell[id(g, x, y, z)]) continue;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx >= 0 && yy >= 0 && zz >= 0 && xx < nx && yy < ny && zz < nz) dilated[id(g, xx, yy, zz)] = 1;
    }
  }
  const outside = new Uint8Array(shell.length);
  const queue: number[] = [];
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = id(g, x, y, z);
    if (outside[i] || dilated[i]) return;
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
  let interior = 0;
  for (let i = 0; i < outside.length; i += 1) {
    g.solid[i] = outside[i] ? 0 : 1;
    if (g.solid[i] && !dilated[i]) interior += 1;
  }
  if (interior < 30) g.solid.set(dilated);
  return g;
}

function edt1d(f: Float64Array, out: Float64Array) {
  const n = f.length;
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q += 1) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (k > 0 && s <= z[k]) {
      k -= 1;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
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
    out[q] = dx * dx + f[v[k]];
  }
}

function edtToFeature(featureIsZero: Uint8Array, g: Grid) {
  const { nx, ny, nz } = g;
  const dist = new Float32Array(featureIsZero.length);
  const line = new Float64Array(Math.max(nx, ny, nz));
  const tmp = new Float64Array(Math.max(nx, ny, nz));
  for (let i = 0; i < featureIsZero.length; i += 1) dist[i] = featureIsZero[i] ? 0 : INF;
  const read = new Float64Array(line.length);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) read[x] = dist[id(g, x, y, z)];
    edt1d(read.subarray(0, nx) as Float64Array, tmp.subarray(0, nx) as Float64Array);
    for (let x = 0; x < nx; x += 1) dist[id(g, x, y, z)] = tmp[x];
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    for (let y = 0; y < ny; y += 1) read[y] = dist[id(g, x, y, z)];
    edt1d(read.subarray(0, ny) as Float64Array, tmp.subarray(0, ny) as Float64Array);
    for (let y = 0; y < ny; y += 1) dist[id(g, x, y, z)] = tmp[y];
  }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    for (let z = 0; z < nz; z += 1) read[z] = dist[id(g, x, y, z)];
    edt1d(read.subarray(0, nz) as Float64Array, tmp.subarray(0, nz) as Float64Array);
    for (let z = 0; z < nz; z += 1) dist[id(g, x, y, z)] = tmp[z];
  }
  return dist;
}

function sdfOf(g: Grid) {
  const empty = new Uint8Array(g.solid.length);
  for (let i = 0; i < empty.length; i += 1) empty[i] = g.solid[i] ? 0 : 1;
  const dOut = edtToFeature(g.solid, g);
  const dIn = edtToFeature(empty, g);
  const sdf = new Float32Array(g.solid.length);
  for (let i = 0; i < sdf.length; i += 1) {
    sdf[i] = g.solid[i] ? -Math.sqrt(Math.max(0, dIn[i])) * CELL : Math.sqrt(Math.max(0, dOut[i])) * CELL;
  }
  return blurSdf(sdf, g, 2);
}

function boxAlong(src: Float32Array, g: Grid, axis: 0 | 1 | 2, radius: number) {
  const { nx, ny, nz } = g;
  const next = new Float32Array(src.length);
  const n = axis === 0 ? nx : axis === 1 ? ny : nz;
  const countA = axis === 0 ? ny : nx;
  const countB = axis === 2 ? ny : nz;
  for (let b = 0; b < countB; b += 1) for (let a = 0; a < countA; a += 1) {
    const at = (t: number) => {
      const u = Math.max(0, Math.min(n - 1, t));
      const x = axis === 0 ? u : a;
      const y = axis === 1 ? u : axis === 0 ? a : b;
      const z = axis === 2 ? u : axis === 1 ? b : b;
      return src[id(g, x, y, z)];
    };
    const write = (t: number, value: number) => {
      const x = axis === 0 ? t : a;
      const y = axis === 1 ? t : axis === 0 ? a : b;
      const z = axis === 2 ? t : axis === 1 ? b : b;
      next[id(g, x, y, z)] = value;
    };
    let sum = 0;
    for (let t = -radius; t <= radius; t += 1) sum += at(t);
    const span = radius * 2 + 1;
    for (let t = 0; t < n; t += 1) {
      write(t, sum / span);
      sum += at(t + radius + 1) - at(t - radius);
    }
  }
  return next;
}

function blurSdf(src: Float32Array, g: Grid, radius: number) {
  const { nx, ny, nz } = g;
  let cur = src;
  for (let pass = 0; pass < 2; pass += 1) {
    cur = boxAlong(cur, g, 0, radius);
    cur = boxAlong(cur, g, 1, radius);
    cur = boxAlong(cur, g, 2, radius);
  }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) cur[id(g, x, y, z)] = Math.abs(cur[id(g, x, y, z)]) + CELL;
  }
  return cur;
}

function surfaceNets(g: Grid, sdf: Float32Array): Mesh {
  const { nx, ny, nz } = g;
  const vertOf = new Int32Array(nx * ny * nz);
  vertOf.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = (x: number, y: number, z: number) => sdf[id(g, x, y, z)];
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
    vertOf[id(g, x, y, z)] = positions.length / 3;
    positions.push(g.ox + (ax / count) * CELL, g.oy + (ay / count) * CELL, g.oz + (az / count) * CELL);
  }
  const quad = (a: number, b: number, c: number, d: number, px: number, py: number, pz: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
    const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];
    const nx0 = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny0 = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz0 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const gx = corner(Math.min(nx - 1, px + 1), py, pz) - corner(Math.max(0, px - 1), py, pz);
    const gy = corner(px, Math.min(ny - 1, py + 1), pz) - corner(px, Math.max(0, py - 1), pz);
    const gz = corner(px, py, Math.min(nz - 1, pz + 1)) - corner(px, py, Math.max(0, pz - 1));
    if (nx0 * gx + ny0 * gy + nz0 * gz > 0) indices.push(a, b, c, a, c, d);
    else indices.push(a, c, b, a, d, c);
  };
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vertOf[id(g, x, y, z)];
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
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function smoothMesh(mesh: Mesh, iterations: number): Mesh {
  const p = mesh.positions;
  const count = p.length / 3;
  const adj: number[][] = Array.from({ length: count }, () => []);
  const ix = mesh.indices;
  const link = (a: number, b: number) => { if (!adj[a].includes(b)) adj[a].push(b); };
  for (let i = 0; i < ix.length; i += 3) {
    link(ix[i], ix[i + 1]); link(ix[i + 1], ix[i]);
    link(ix[i + 1], ix[i + 2]); link(ix[i + 2], ix[i + 1]);
    link(ix[i + 2], ix[i]); link(ix[i], ix[i + 2]);
  }
  let cur = Float32Array.from(p);
  const step = (src: Float32Array, lambda: number) => {
    const next = new Float32Array(src.length);
    for (let v = 0; v < count; v += 1) {
      const n = adj[v];
      if (!n.length) { next[v * 3] = src[v * 3]; next[v * 3 + 1] = src[v * 3 + 1]; next[v * 3 + 2] = src[v * 3 + 2]; continue; }
      let x = 0, y = 0, z = 0;
      for (const u of n) { x += src[u * 3]; y += src[u * 3 + 1]; z += src[u * 3 + 2]; }
      x /= n.length; y /= n.length; z /= n.length;
      next[v * 3] = src[v * 3] + lambda * (x - src[v * 3]);
      next[v * 3 + 1] = src[v * 3 + 1] + lambda * (y - src[v * 3 + 1]);
      next[v * 3 + 2] = src[v * 3 + 2] + lambda * (z - src[v * 3 + 2]);
    }
    return next;
  };
  for (let i = 0; i < iterations; i += 1) {
    cur = step(cur, 0.33);
    cur = step(cur, -0.34);
  }
  return { positions: cur, indices: mesh.indices };
}

export function extract(g: Grid, iterations = 8, blurRadius = 3): Mesh {
  const empty = new Uint8Array(g.solid.length);
  for (let i = 0; i < empty.length; i += 1) empty[i] = g.solid[i] ? 0 : 1;
  const dOut = edtToFeature(g.solid, g);
  const dIn = edtToFeature(empty, g);
  const sdf = new Float32Array(g.solid.length);
  for (let i = 0; i < sdf.length; i += 1) {
    sdf[i] = g.solid[i] ? -Math.sqrt(Math.max(0, dIn[i])) * CELL : Math.sqrt(Math.max(0, dOut[i])) * CELL;
  }
  return smoothMesh(surfaceNets(g, blurSdf(sdf, g, blurRadius)), iterations);
}

/** Drop single-cell plan jags so a vertical face does not read as corduroy. */
export function relaxPlan(g: Grid, passes = 2) {
  for (let pass = 0; pass < passes; pass += 1) {
    const next = new Uint8Array(g.solid);
    for (let y = 1; y < g.ny - 1; y += 1) for (let z = 1; z < g.nz - 1; z += 1) for (let x = 1; x < g.nx - 1; x += 1) {
      let sum = 0;
      for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) sum += g.solid[id(g, x + dx, y, z + dz)];
      next[id(g, x, y, z)] = sum >= 5 ? 1 : 0;
    }
    g.solid.set(next);
  }
}

function yIndex(g: Grid, y: number) {
  return Math.round((y - g.oy) / CELL);
}

function footprint(g: Grid) {
  const fp = new Uint8Array(g.nx * g.nz);
  const under = new Float32Array(g.nx * g.nz);
  const top = new Float32Array(g.nx * g.nz);
  under.fill(Infinity);
  for (let z = 0; z < g.nz; z += 1) for (let x = 0; x < g.nx; x += 1) {
    for (let y = 0; y < g.ny; y += 1) {
      if (!g.solid[id(g, x, y, z)]) continue;
      const wy = g.oy + y * CELL;
      if (wy < -0.2) continue;
      const i = x + g.nx * z;
      fp[i] = 1;
      if (wy < under[i]) under[i] = wy;
      if (wy > top[i]) top[i] = wy;
    }
  }
  return { fp, under, top };
}

/** Carry the outer surface down to the floor along its own lean. Leave the undercroft open. */
export function addSkirt(g: Grid) {
  const { fp, under } = footprint(g);
  const outside = new Uint8Array(fp.length);
  const queue: number[] = [];
  const push = (x: number, z: number) => {
    if (x < 0 || z < 0 || x >= g.nx || z >= g.nz) return;
    const i = x + g.nx * z;
    if (outside[i] || fp[i]) return;
    outside[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < g.nz; z += 1) for (let x = 0; x < g.nx; x += 1) if (x === 0 || z === 0 || x === g.nx - 1 || z === g.nz - 1) push(x, z);
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    const x = i % g.nx;
    const z = Math.floor(i / g.nx);
    push(x + 1, z); push(x - 1, z); push(x, z + 1); push(x, z - 1);
  }
  const dist = new Int16Array(fp.length);
  dist.fill(9999);
  const q2: number[] = [];
  for (let i = 0; i < fp.length; i += 1) if (outside[i]) { dist[i] = 0; q2.push(i); }
  for (let q = 0; q < q2.length; q += 1) {
    const i = q2[q];
    const x = i % g.nx;
    const z = Math.floor(i / g.nx);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= g.nx || zz >= g.nz) continue;
      const j = xx + g.nx * zz;
      if (dist[j] <= dist[i] + 1) continue;
      dist[j] = dist[i] + 1;
      q2.push(j);
    }
  }
  const band = Math.round(1.6 / CELL);
  const rise = Math.round(3 / CELL);
  for (let z = 1; z < g.nz - 1; z += 1) for (let x = 1; x < g.nx - 1; x += 1) {
    const i = x + g.nx * z;
    if (!fp[i] || dist[i] > band) continue;
    const uy = under[i];
    if (!Number.isFinite(uy) || uy <= 0.45) continue;
    const y0 = yIndex(g, uy);
    const y1 = Math.min(g.ny - 1, y0 + rise);
    let ux = x, uz = z, best = 1e9;
    for (let dz = -6; dz <= 6; dz += 1) for (let dx = -6; dx <= 6; dx += 1) {
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= g.nx || zz >= g.nz) continue;
      if (!g.solid[id(g, xx, y1, zz)]) continue;
      const d = dx * dx + dz * dz;
      if (d < best) { best = d; ux = xx; uz = zz; }
    }
    const span = Math.max(0.5, (y1 - y0) * CELL);
    let driftX = ((x - ux) * CELL) / span;
    let driftZ = ((z - uz) * CELL) / span;
    const drift = Math.hypot(driftX, driftZ);
    if (drift > 0.55) { driftX *= 0.55 / drift; driftZ *= 0.55 / drift; }
    for (let step = 0; step <= Math.ceil(uy / CELL); step += 1) {
      const wy = uy - step * CELL;
      if (wy < 0) break;
      const px = g.ox + x * CELL + driftX * (uy - wy);
      const pz = g.oz + z * CELL + driftZ * (uy - wy);
      const cx = Math.round((px - g.ox) / CELL);
      const cz = Math.round((pz - g.oz) / CELL);
      const yy = yIndex(g, Math.max(0, wy));
      for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
        if (dx * dx + dz * dz > 2) continue;
        const xx = cx + dx, zz = cz + dz;
        if (xx < 1 || zz < 1 || xx >= g.nx - 1 || zz >= g.nz - 1 || yy < 0 || yy >= g.ny) continue;
        const j = xx + g.nx * zz;
        if (dist[j] > band) continue;
        g.solid[id(g, xx, yy, zz)] = 1;
      }
    }
  }
}

function insideDistance(g: Grid) {
  const empty = new Uint8Array(g.solid.length);
  for (let i = 0; i < empty.length; i += 1) empty[i] = g.solid[i] ? 0 : 1;
  return edtToFeature(empty, g);
}

export function normalizeThickness(g: Grid) {
  let dIn = insideDistance(g);
  const add: number[] = [];
  for (let z = 0; z < g.nz; z += 1) for (let y = 0; y < g.ny; y += 1) for (let x = 0; x < g.nx; x += 1) {
    const i = id(g, x, y, z);
    if (!g.solid[i]) continue;
    const thick = 2 * Math.sqrt(Math.max(0, dIn[i])) * CELL;
    if (thick >= 1.5) continue;
    const rad = Math.ceil(((1.5 - thick) / 2) / CELL);
    add.push(x, y, z, rad);
  }
  for (let n = 0; n < add.length; n += 4) {
    const x = add[n], y = add[n + 1], z = add[n + 2], rad = add[n + 3];
    for (let dz = -rad; dz <= rad; dz += 1) for (let dy = -rad; dy <= rad; dy += 1) for (let dx = -rad; dx <= rad; dx += 1) {
      if (dx * dx + dy * dy + dz * dz > rad * rad) continue;
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 1 || yy < 1 || zz < 1 || xx >= g.nx - 1 || yy >= g.ny - 1 || zz >= g.nz - 1) continue;
      g.solid[id(g, xx, yy, zz)] = 1;
    }
  }
  dIn = insideDistance(g);
  const limit = (1.75 / CELL) ** 2;
  for (let i = 0; i < g.solid.length; i += 1) if (g.solid[i] && dIn[i] > limit) g.solid[i] = 0;
}

export function tiltSolid(g: Grid, original: Grid, maxDeg: number, maxFt: number, pins: Feature[]) {
  const tanA = Math.tan(maxDeg * Math.PI / 180);
  const base = new Uint8Array(g.nx * g.nz);
  const yFloor = Math.max(0, yIndex(g, 0));
  const yBand = Math.min(g.ny - 1, yFloor + Math.round(1.5 / CELL));
  for (let z = 0; z < g.nz; z += 1) for (let x = 0; x < g.nx; x += 1) {
    for (let y = yFloor; y <= yBand; y += 1) if (g.solid[id(g, x, y, z)]) { base[x + g.nx * z] = 1; break; }
  }
  const orig = new Uint8Array(original.nx * original.nz);
  for (let z = 0; z < original.nz; z += 1) for (let x = 0; x < original.nx; x += 1) {
    for (let y = 0; y < original.ny; y += 1) {
      if (!original.solid[id(original, x, y, z)]) continue;
      if (original.oy + y * CELL < -0.2) continue;
      const wx = original.ox + x * CELL, wz = original.oz + z * CELL;
      const ix = Math.round((wx - g.ox) / CELL), iz = Math.round((wz - g.oz) / CELL);
      if (ix >= 0 && iz >= 0 && ix < g.nx && iz < g.nz) orig[ix + g.nx * iz] = 1;
    }
  }
  const origDist = new Int16Array(orig.length);
  origDist.fill(9999);
  const q: number[] = [];
  for (let i = 0; i < orig.length; i += 1) if (orig[i]) { origDist[i] = 0; q.push(i); }
  for (let n = 0; n < q.length; n += 1) {
    const i = q[n];
    const x = i % g.nx, z = Math.floor(i / g.nx);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= g.nx || zz >= g.nz) continue;
      const j = xx + g.nx * zz;
      if (origDist[j] <= origDist[i] + 1) continue;
      origDist[j] = origDist[i] + 1;
      q.push(j);
    }
  }
  const outline = new Uint8Array(base.length);
  for (let z = 1; z < g.nz - 1; z += 1) for (let x = 1; x < g.nx - 1; x += 1) {
    const i = x + g.nx * z;
    if (!base[i]) continue;
    if (!base[i + 1] || !base[i - 1] || !base[i + g.nx] || !base[i - g.nx]) outline[i] = 1;
  }
  const edgeDist = new Int16Array(base.length);
  const srcX = new Int16Array(base.length);
  const srcZ = new Int16Array(base.length);
  edgeDist.fill(9999);
  const bq: number[] = [];
  for (let i = 0; i < outline.length; i += 1) if (outline[i]) {
    edgeDist[i] = 0;
    srcX[i] = i % g.nx;
    srcZ[i] = Math.floor(i / g.nx);
    bq.push(i);
  }
  for (let n = 0; n < bq.length; n += 1) {
    const i = bq[n];
    const x = i % g.nx, z = Math.floor(i / g.nx);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= g.nx || zz >= g.nz) continue;
      const j = xx + g.nx * zz;
      if (edgeDist[j] <= edgeDist[i] + 1) continue;
      edgeDist[j] = edgeDist[i] + 1;
      srcX[j] = srcX[i];
      srcZ[j] = srcZ[i];
      bq.push(j);
    }
  }
  const maxCells = Math.round(maxFt / CELL);
  const next = new Uint8Array(g.solid);
  const clear: number[] = [];
  const fill: number[] = [];
  for (let y = yFloor; y < g.ny; y += 1) {
    const wy = Math.max(0, g.oy + y * CELL);
    const moveCap = Math.max(0, Math.round(Math.min(wy * tanA, maxFt) / CELL));
    if (moveCap === 0) continue;
    for (let z = 1; z < g.nz - 1; z += 1) for (let x = 1; x < g.nx - 1; x += 1) {
      const i = id(g, x, y, z);
      if (!g.solid[i]) continue;
      const xz = x + g.nx * z;
      if (base[xz]) continue;
      const pinned = pins.some((pin) => Math.hypot(g.ox + x * CELL - pin.x, g.oz + z * CELL - pin.z) < 2 && Math.abs(g.oy + y * CELL - pin.y) < 3);
      if (pinned) continue;
      const d = edgeDist[xz];
      if (d < 1 || d > 9000) continue;
      const move = Math.min(d, moveCap);
      const vx = srcX[xz] - x, vz = srcZ[xz] - z;
      const len = Math.hypot(vx, vz) || 1;
      const nx = Math.max(1, Math.min(g.nx - 2, Math.round(x + (vx / len) * move)));
      const nz = Math.max(1, Math.min(g.nz - 2, Math.round(z + (vz / len) * move)));
      if (nx === x && nz === z) continue;
      if (origDist[nx + g.nx * nz] > maxCells) continue;
      clear.push(i);
      fill.push(id(g, nx, y, nz));
    }
  }
  for (const i of clear) next[i] = 0;
  for (const i of fill) next[i] = 1;
  g.solid.set(next);
  for (const pin of pins) {
    const cx = Math.round((pin.x - g.ox) / CELL);
    const cz = Math.round((pin.z - g.oz) / CELL);
    const y0 = Math.max(0, yIndex(g, 0));
    const y1 = Math.min(g.ny - 1, yIndex(g, Math.max(pin.y, 2)));
    const rad = Math.round(1.2 / CELL);
    for (let y = y0; y <= y1; y += 1) for (let dz = -rad; dz <= rad; dz += 1) for (let dx = -rad; dx <= rad; dx += 1) {
      if (dx * dx + dz * dz > rad * rad) continue;
      const x = cx + dx, z = cz + dz;
      if (x < 1 || z < 1 || x >= g.nx - 1 || z >= g.nz - 1) continue;
      g.solid[id(g, x, y, z)] = 1;
    }
  }
}

export function crownTop(g: Grid) {
  const kill: number[] = [];
  for (let z = 1; z < g.nz - 1; z += 1) for (let x = 1; x < g.nx - 1; x += 1) {
    let top = -1;
    for (let y = g.ny - 1; y >= 0; y -= 1) if (g.solid[id(g, x, y, z)]) { top = y; break; }
    if (top < 0) continue;
    for (let y = top; y >= 0 && (top - y) * CELL < 1.3; y -= 1) {
      let side = 0;
      let empty = false;
      for (let r = 1; r <= 6; r += 1) {
        if (!g.solid[id(g, x + r, y, z)] || !g.solid[id(g, x - r, y, z)] || !g.solid[id(g, x, y, z + r)] || !g.solid[id(g, x, y, z - r)]) { side = r; empty = true; break; }
      }
      if (empty && side * CELL + (top - y) * CELL < 1.15) kill.push(id(g, x, y, z));
    }
  }
  for (const i of kill) g.solid[i] = 0;
}

export function findFeatures(g: Grid): Feature[] {
  const { fp, top } = footprint(g);
  const pts: { x: number; z: number; y: number; score: number; kind: string }[] = [];
  for (let z = 1; z < g.nz - 1; z += 1) for (let x = 1; x < g.nx - 1; x += 1) {
    const i = x + g.nx * z;
    if (!fp[i]) continue;
    const edge = !fp[i + 1] || !fp[i - 1] || !fp[i + g.nx] || !fp[i - g.nx];
    if (!edge) continue;
    let nx0 = 0, nz0 = 0;
    if (!fp[i + 1]) nx0 += 1;
    if (!fp[i - 1]) nx0 -= 1;
    if (!fp[i + g.nx]) nz0 += 1;
    if (!fp[i - g.nx]) nz0 -= 1;
    const ahead = fp[(x + nx0) + g.nx * (z + nz0)] ? 1 : 0;
    const left = fp[(x - nz0) + g.nx * (z + nx0)] ? 1 : 0;
    const right = fp[(x + nz0) + g.nx * (z - nx0)] ? 1 : 0;
    const turn = Math.abs(left - right) + (1 - ahead);
    const h = top[i];
    const lobe = h > top[i + 1] && h > top[i - 1] && h > top[i + g.nx] && h > top[i - g.nx] ? h : 0;
    if (turn === 0 && lobe === 0) continue;
    pts.push({ x: g.ox + x * CELL, z: g.oz + z * CELL, y: h, score: turn * 4 + lobe * 0.15, kind: lobe > turn * 4 ? "lobe" : "bend" });
  }
  pts.sort((a, b) => b.score - a.score);
  const kept: Feature[] = [];
  const take = (gap: number, limit: number) => {
    for (const pt of pts) {
      if (kept.length >= limit) break;
      if (kept.some((other) => Math.hypot(other.x - pt.x, other.z - pt.z) < gap)) continue;
      kept.push({ x: pt.x, z: pt.z, y: pt.y, kind: pt.kind });
    }
  };
  take(8, 5);
  if (kept.length < 3) take(4, 5);
  return kept;
}

export function cloneGrid(g: Grid): Grid {
  return { ox: g.ox, oy: g.oy, oz: g.oz, nx: g.nx, ny: g.ny, nz: g.nz, solid: new Uint8Array(g.solid) };
}

export function writeObj(file: string, mesh: Mesh) {
  return new Promise<void>((resolve, reject) => {
    const stream = createWriteStream(file);
    stream.on("error", reject);
    stream.on("finish", () => resolve());
    const put = (chunk: string) => stream.write(chunk) ? Promise.resolve() : new Promise<void>((resume) => stream.once("drain", () => resume()));
    void (async () => {
      const p = mesh.positions;
      let batch = "";
      for (let i = 0; i < p.length; i += 3) {
        batch += `v ${p[i].toFixed(3)} ${p[i + 1].toFixed(3)} ${p[i + 2].toFixed(3)}\n`;
        if (batch.length > 1_000_000) { await put(batch); batch = ""; }
      }
      const ix = mesh.indices;
      for (let i = 0; i < ix.length; i += 3) {
        batch += `f ${ix[i] + 1} ${ix[i + 1] + 1} ${ix[i + 2] + 1}\n`;
        if (batch.length > 1_000_000) { await put(batch); batch = ""; }
      }
      if (batch) await put(batch);
      stream.end();
    })().catch(reject);
  });
}

export function openChains(mesh: Mesh, height: number) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const degree = new Map<string, number>();
  const key = (x: number, z: number) => `${Math.round(x / 0.05)},${Math.round(z / 0.05)}`;
  const add = (a: string, b: string) => {
    if (a === b) return;
    degree.set(a, (degree.get(a) ?? 0) + 1);
    degree.set(b, (degree.get(b) ?? 0) + 1);
  };
  for (let i = 0; i < ix.length; i += 3) {
    const pts: [number, number][] = [];
    const vs = [ix[i], ix[i + 1], ix[i + 2], ix[i]];
    for (let e = 0; e < 3; e += 1) {
      const y0 = p[vs[e] * 3 + 1], y1 = p[vs[e + 1] * 3 + 1];
      if ((y0 - height) * (y1 - height) >= 0) continue;
      const t = (height - y0) / (y1 - y0);
      pts.push([
        p[vs[e] * 3] + (p[vs[e + 1] * 3] - p[vs[e] * 3]) * t,
        p[vs[e] * 3 + 2] + (p[vs[e + 1] * 3 + 2] - p[vs[e] * 3 + 2]) * t,
      ]);
    }
    if (pts.length === 2) add(key(pts[0][0], pts[0][1]), key(pts[1][0], pts[1][1]));
  }
  let odd = 0;
  for (const value of degree.values()) if (value % 2 === 1) odd += 1;
  return odd / 2;
}

export function decimate(mesh: Mesh, cell = 0.45): Mesh {
  const p = mesh.positions;
  const map = new Map<string, number>();
  const positions: number[] = [];
  const remap = new Int32Array(p.length / 3);
  for (let i = 0; i < p.length; i += 3) {
    const k = `${Math.round(p[i] / cell)},${Math.round(p[i + 1] / cell)},${Math.round(p[i + 2] / cell)}`;
    let idv = map.get(k);
    if (idv === undefined) {
      idv = positions.length / 3;
      map.set(k, idv);
      positions.push(0, 0, 0);
    }
    positions[idv * 3] += p[i];
    positions[idv * 3 + 1] += p[i + 1];
    positions[idv * 3 + 2] += p[i + 2];
    remap[i / 3] = idv;
  }
  const tally = new Float32Array(positions.length / 3);
  for (let i = 0; i < remap.length; i += 1) tally[remap[i]] += 1;
  for (let i = 0; i < tally.length; i += 1) {
    positions[i * 3] /= tally[i];
    positions[i * 3 + 1] /= tally[i];
    positions[i * 3 + 2] /= tally[i];
  }
  const indices: number[] = [];
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = remap[ix[i]], b = remap[ix[i + 1]], c = remap[ix[i + 2]];
    if (a === b || b === c || a === c) continue;
    indices.push(a, b, c);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

export { footprint, id as cellId, yIndex };
