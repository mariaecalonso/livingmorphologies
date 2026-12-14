import { readFileSync } from "node:fs";
import type { Mesh } from "../walls-test-2/load-clusters";

export function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.charCodeAt(0) !== 118 && line.charCodeAt(0) !== 102) continue;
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

export function meshVolume(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]);
    v -= p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]);
    v += p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return Math.abs(v) / 6;
}

export function meshArea(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  let area = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    area += 0.5 * Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
  }
  return area;
}

function adjacency(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const ix = mesh.indices;
  const pairs: number[] = [];
  const add = (a: number, b: number) => {
    if (a === b) return;
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    pairs.push(lo, hi);
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]);
    add(ix[i + 1], ix[i + 2]);
    add(ix[i + 2], ix[i]);
  }
  const order = Array.from({ length: pairs.length / 2 }, (_, i) => i);
  order.sort((a, b) => pairs[a * 2] - pairs[b * 2] || pairs[a * 2 + 1] - pairs[b * 2 + 1]);
  const deg = new Uint16Array(count);
  let last = -1;
  for (const edge of order) {
    const a = pairs[edge * 2], b = pairs[edge * 2 + 1];
    const key = a * count + b;
    if (key === last) continue;
    last = key;
    deg[a] += 1;
    deg[b] += 1;
  }
  const off = new Uint32Array(count + 1);
  for (let i = 0; i < count; i += 1) off[i + 1] = off[i] + deg[i];
  const nbr = new Uint32Array(off[count]);
  const fill = new Uint32Array(count);
  last = -1;
  for (const edge of order) {
    const a = pairs[edge * 2], b = pairs[edge * 2 + 1];
    const key = a * count + b;
    if (key === last) continue;
    last = key;
    nbr[off[a] + fill[a]++] = b;
    nbr[off[b] + fill[b]++] = a;
  }
  return { off, nbr };
}

export function meanEdge(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  let sum = 0, n = 0;
  const stride = Math.max(1, Math.floor(ix.length / 3 / 4000));
  for (let i = 0; i < ix.length; i += stride * 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3;
    sum += Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
    n += 1;
  }
  return n ? sum / n : 0.25;
}

function faceNormals(pos: Float32Array, ix: Uint32Array) {
  const n = new Float32Array(pos.length);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const nx = (pos[b + 1] - pos[a + 1]) * (pos[c + 2] - pos[a + 2]) - (pos[b + 2] - pos[a + 2]) * (pos[c + 1] - pos[a + 1]);
    const ny = (pos[b + 2] - pos[a + 2]) * (pos[c] - pos[a]) - (pos[b] - pos[a]) * (pos[c + 2] - pos[a + 2]);
    const nz = (pos[b] - pos[a]) * (pos[c + 1] - pos[a + 1]) - (pos[b + 1] - pos[a + 1]) * (pos[c] - pos[a]);
    n[a] += nx; n[a + 1] += ny; n[a + 2] += nz;
    n[b] += nx; n[b + 1] += ny; n[b + 2] += nz;
    n[c] += nx; n[c + 1] += ny; n[c + 2] += nz;
  }
  return n;
}

/** Pull each vertex along its normal toward the local average, so bumps smaller than `radius` flatten and the wall thickness stays. */
export function normalSmooth(mesh: Mesh, radius: number, passes: number, pin: Float32Array | null): Mesh {
  const ix = mesh.indices;
  let cur = Float32Array.from(mesh.positions);
  const cell = 0.5;
  const reach = Math.ceil(radius / cell);
  for (let pass = 0; pass < passes; pass += 1) {
    const normals = faceNormals(cur, ix);
    const buckets = new Map<string, { x: number; y: number; z: number; nx: number; ny: number; nz: number; n: number }>();
    const count = cur.length / 3;
    const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    for (let v = 0; v < count; v += 1) {
      const k = key(cur[v * 3], cur[v * 3 + 1], cur[v * 3 + 2]);
      const bucket = buckets.get(k) ?? { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, n: 0 };
      bucket.x += cur[v * 3]; bucket.y += cur[v * 3 + 1]; bucket.z += cur[v * 3 + 2];
      bucket.nx += normals[v * 3]; bucket.ny += normals[v * 3 + 1]; bucket.nz += normals[v * 3 + 2];
      bucket.n += 1;
      buckets.set(k, bucket);
    }
    const next = Float32Array.from(cur);
    for (let v = 0; v < count; v += 1) {
      const hold = pin ? pin[v] : 0;
      if (hold > 0.92) continue;
      const nx = normals[v * 3], ny = normals[v * 3 + 1], nz = normals[v * 3 + 2];
      const nl = Math.hypot(nx, ny, nz) || 1;
      const x = cur[v * 3], y = cur[v * 3 + 1], z = cur[v * 3 + 2];
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
      let sx = 0, sy = 0, sz = 0, c = 0;
      const step = Math.max(1, Math.floor(reach / 4));
      for (let dz = -reach; dz <= reach; dz += step) for (let dy = -reach; dy <= reach; dy += step) for (let dx = -reach; dx <= reach; dx += step) {
        if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
        const bucket = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (!bucket) continue;
        const dot = (bucket.nx * nx + bucket.ny * ny + bucket.nz * nz) / (Math.hypot(bucket.nx, bucket.ny, bucket.nz) * nl || 1);
        if (dot < 0.55) continue;
        sx += bucket.x; sy += bucket.y; sz += bucket.z; c += bucket.n;
      }
      if (c < 12) continue;
      const along = ((sx / c - x) * nx + (sy / c - y) * ny + (sz / c - z) * nz) / nl;
      let shift = 0.85 * (1 - hold) * along;
      const cap = 0.12;
      if (shift > cap) shift = cap;
      if (shift < -cap) shift = -cap;
      next[v * 3] = x + shift * nx / nl;
      next[v * 3 + 1] = y + shift * ny / nl;
      next[v * 3 + 2] = z + shift * nz / nl;
    }
    cur = next;
  }
  return taubin({ positions: cur, indices: ix }, 4, pin);
}

/** RMS of the normal offset a one-pass smooth of this radius would still remove. */
export function remainingRelief(mesh: Mesh, radius: number) {
  const once = normalSmooth(mesh, radius, 1, null);
  const a = mesh.positions;
  const b = once.positions;
  let sum = 0, n = 0;
  const stride = Math.max(1, Math.floor(a.length / 3 / 5000));
  for (let i = 0; i < a.length; i += stride * 3) {
    sum += Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]) ** 2;
    n += 1;
  }
  return n ? Math.sqrt(sum / n) : 0;
}

/** Low-pass Taubin. `iterations` is tuned so features finer than the cutoff fall away and the mass stays. */
export function taubin(mesh: Mesh, iterations: number, pin: Float32Array | null): Mesh {
  const src = mesh.positions;
  const count = src.length / 3;
  const { off, nbr } = adjacency(mesh);
  let cur = Float32Array.from(src);
  const step = (pos: Float32Array, lambda: number) => {
    const next = new Float32Array(pos.length);
    for (let v = 0; v < count; v += 1) {
      const start = off[v], end = off[v + 1];
      if (start === end) {
        next[v * 3] = pos[v * 3];
        next[v * 3 + 1] = pos[v * 3 + 1];
        next[v * 3 + 2] = pos[v * 3 + 2];
        continue;
      }
      let x = 0, y = 0, z = 0;
      for (let k = start; k < end; k += 1) {
        const u = nbr[k] * 3;
        x += pos[u]; y += pos[u + 1]; z += pos[u + 2];
      }
      const inv = 1 / (end - start);
      x *= inv; y *= inv; z *= inv;
      const w = pin ? pin[v] : 0;
      const sx = pos[v * 3] + lambda * (x - pos[v * 3]);
      const sy = pos[v * 3 + 1] + lambda * (y - pos[v * 3 + 1]);
      const sz = pos[v * 3 + 2] + lambda * (z - pos[v * 3 + 2]);
      next[v * 3] = sx * (1 - w) + src[v * 3] * w;
      next[v * 3 + 1] = sy * (1 - w) + src[v * 3 + 1] * w;
      next[v * 3 + 2] = sz * (1 - w) + src[v * 3 + 2] * w;
    }
    return next;
  };
  for (let i = 0; i < iterations; i += 1) {
    cur = step(cur, 0.33);
    cur = step(cur, -0.34);
  }
  return { positions: cur, indices: mesh.indices };
}

export function iterationsFor(cutoffFt: number, edge: number) {
  const e = Math.max(0.18, edge);
  const nAt = cutoffFt === 3 ? 8 : cutoffFt === 6 ? 30 : 84;
  return Math.max(4, Math.round(nAt * (e / 0.25) ** 2));
}

export function pinFeatures(mesh: Mesh, features: { x: number; y: number; z: number }[]) {
  const pin = new Float32Array(mesh.positions.length / 3);
  const p = mesh.positions;
  for (let v = 0; v < pin.length; v += 1) {
    let w = 0;
    for (const feature of features) {
      const d = Math.hypot(p[v * 3] - feature.x, p[v * 3 + 2] - feature.z);
      if (d < 2.2 && Math.abs(p[v * 3 + 1] - feature.y) < 3) w = Math.max(w, 1 - d / 2.2);
    }
    pin[v] = w;
  }
  return pin;
}

export function clampToSource(mesh: Mesh, source: Mesh, limit: number) {
  const p = mesh.positions;
  const s = source.positions;
  const next = Float32Array.from(p);
  for (let i = 0; i < p.length; i += 3) {
    let dx = p[i] - s[i], dy = p[i + 1] - s[i + 1], dz = p[i + 2] - s[i + 2];
    const horiz = Math.hypot(dx, dz);
    if (horiz > limit) {
      const scale = limit / horiz;
      dx *= scale;
      dz *= scale;
    }
    const span = Math.hypot(dx, dy, dz);
    if (span > limit + 0.4) {
      const scale = (limit + 0.4) / span;
      dx *= scale; dy *= scale; dz *= scale;
    }
    next[i] = s[i] + dx;
    next[i + 1] = s[i + 1] + dy;
    next[i + 2] = s[i + 2] + dz;
  }
  return { positions: next, indices: mesh.indices };
}

function vertexNormals(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const n = new Float32Array(p.length);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    n[a] += nx; n[a + 1] += ny; n[a + 2] += nz;
    n[b] += nx; n[b + 1] += ny; n[b + 2] += nz;
    n[c] += nx; n[c + 1] += ny; n[c + 2] += nz;
  }
  return n;
}

export function restoreVolume(mesh: Mesh, target: number) {
  const current = meshVolume(mesh);
  const area = meshArea(mesh) || 1;
  let delta = (target - current) / area;
  if (Math.abs(delta) < 0.02 || Math.abs(current - target) / target < 0.01) return mesh;
  delta = Math.max(-0.25, Math.min(0.25, delta));
  const n = vertexNormals(mesh);
  const moved = (sign: number) => {
    const p = Float32Array.from(mesh.positions);
    for (let i = 0; i < p.length; i += 3) {
      const len = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
      p[i] += sign * delta * n[i] / len;
      p[i + 1] += sign * delta * n[i + 1] / len;
      p[i + 2] += sign * delta * n[i + 2] / len;
    }
    return { positions: p, indices: mesh.indices };
  };
  const forth = moved(1);
  const back = moved(-1);
  const err = (item: Mesh) => Math.abs(meshVolume(item) - target);
  if (err(back) < err(forth) && err(back) < Math.abs(current - target)) return back;
  if (err(forth) < Math.abs(current - target)) return forth;
  return mesh;
}

/** Shift each slice sideways, same direction through the thickness, so the face leans and the wall does not get thinner or fatter. */
export function leanFaces(mesh: Mesh, source: Mesh): Mesh {
  const p = mesh.positions;
  const count = p.length / 3;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, maxY = 0;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i + 2] > maxZ) maxZ = p[i + 2];
    if (p[i + 1] > maxY) maxY = p[i + 1];
  }
  const cell = 4;
  const nx = Math.max(1, Math.ceil((maxX - minX) / cell) + 1);
  const nz = Math.max(1, Math.ceil((maxZ - minZ) / cell) + 1);
  const key = (x: number, z: number) => `${Math.round(x)},${Math.round(z)}`;
  const buckets = new Map<string, number[]>();
  for (let v = 0; v < count; v += 1) {
    const k = key(Math.floor((p[v * 3] - minX) / cell), Math.floor((p[v * 3 + 2] - minZ) / cell));
    const list = buckets.get(k);
    if (list) list.push(v);
    else buckets.set(k, [v]);
  }
  const sn = vertexNormals(source);
  const srcLean = new Map<string, { lx: number; lz: number; lean: number; n: number }>();
  const sp = source.positions;
  for (let v = 0; v < sp.length / 3; v += 1) {
    const nx0 = sn[v * 3], ny0 = sn[v * 3 + 1], nz0 = sn[v * 3 + 2];
    const horiz = Math.hypot(nx0, nz0) || 1;
    const angle = Math.atan2(Math.abs(ny0), horiz) * 180 / Math.PI;
    if (!(angle > 8 && angle < 40 && Math.abs(ny0) < horiz)) continue;
    const k = key(Math.floor((sp[v * 3] - minX) / cell), Math.floor((sp[v * 3 + 2] - minZ) / cell));
    const bin = srcLean.get(k) ?? { lx: 0, lz: 0, lean: 0, n: 0 };
    bin.lx += nx0 / horiz; bin.lz += nz0 / horiz; bin.lean += angle; bin.n += 1;
    srcLean.set(k, bin);
  }
  const dir = new Map<string, [number, number, number]>();
  for (const [k, verts] of buckets) {
    let cx = 0, cz = 0;
    for (const v of verts) { cx += p[v * 3]; cz += p[v * 3 + 2]; }
    cx /= verts.length; cz /= verts.length;
    let xx = 0, xz = 0, zz = 0;
    for (const v of verts) {
      const dx = p[v * 3] - cx, dz = p[v * 3 + 2] - cz;
      xx += dx * dx; xz += dx * dz; zz += dz * dz;
    }
    const prior = srcLean.get(k);
    const lean = prior && prior.n ? prior.lean / prior.n : 0;
    const lx = prior?.lx ?? 0;
    const lz = prior?.lz ?? 0;
    const ln = prior?.n ?? 0;
    const trace = xx + zz;
    const det = xx * zz - xz * xz;
    const disc = Math.max(0, trace * trace / 4 - det);
    const minor = trace / 2 - Math.sqrt(disc);
    let vx = xz, vz = minor - xx;
    if (Math.hypot(vx, vz) < 1e-4) { vx = 1; vz = 0; }
    const len = Math.hypot(vx, vz) || 1;
    vx /= len; vz /= len;
    if (ln > 4 && lx * vx + lz * vz < 0) { vx = -vx; vz = -vz; }
    dir.set(k, [vx, vz, lean]);
  }
  const next = Float32Array.from(p);
  const alongX = maxX - minX >= maxZ - minZ;
  for (let v = 0; v < count; v += 1) {
    const k = key(Math.floor((p[v * 3] - minX) / cell), Math.floor((p[v * 3 + 2] - minZ) / cell));
    const field = dir.get(k) ?? [1, 0, 0];
    const y = Math.max(0, p[v * 3 + 1]);
    const s = alongX ? p[v * 3] : p[v * 3 + 2];
    const wobble = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(s / 8.5) * Math.sin(s / 17 + 1.1));
    const follow = field[2] > 12 ? 0.35 : 1;
    const flare = 1.05 * wobble * follow * Math.exp(-y / 3.4);
    const taper = 0.75 * wobble * follow * Math.max(0, (y - 0.5 * maxY) / Math.max(2, 0.5 * maxY));
    let shift = flare - taper;
    if (shift > 1.6) shift = 1.6;
    if (shift < -1.2) shift = -1.2;
    next[v * 3] += field[0] * shift;
    next[v * 3 + 2] += field[1] * shift;
  }
  return { positions: next, indices: mesh.indices };
}

export function reliefRms(mesh: Mesh, cell: number) {
  const p = mesh.positions;
  const buckets = new Map<string, { x: number; y: number; z: number; n: number }>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let i = 0; i < p.length; i += 3) {
    const k = key(p[i], p[i + 1], p[i + 2]);
    const bucket = buckets.get(k) ?? { x: 0, y: 0, z: 0, n: 0 };
    bucket.x += p[i]; bucket.y += p[i + 1]; bucket.z += p[i + 2]; bucket.n += 1;
    buckets.set(k, bucket);
  }
  let sum = 0, n = 0;
  const stride = Math.max(1, Math.floor(p.length / 3 / 6000));
  for (let i = 0; i < p.length; i += stride * 3) {
    const cx = Math.floor(p[i] / cell), cy = Math.floor(p[i + 1] / cell), cz = Math.floor(p[i + 2] / cell);
    let x = 0, y = 0, z = 0, c = 0;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const bucket = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!bucket) continue;
      x += bucket.x; y += bucket.y; z += bucket.z; c += bucket.n;
    }
    if (!c) continue;
    sum += Math.hypot(p[i] - x / c, p[i + 1] - y / c, p[i + 2] - z / c) ** 2;
    n += 1;
  }
  return n ? Math.sqrt(sum / n) : 0;
}

export function bumpCount(mesh: Mesh) {
  const cell = 1.2;
  const p = mesh.positions;
  const buckets = new Map<string, { x: number; y: number; z: number; n: number }>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / 3)},${Math.floor(y / 3)},${Math.floor(z / 3)}`;
  for (let i = 0; i < p.length; i += 3) {
    const k = key(p[i], p[i + 1], p[i + 2]);
    const bucket = buckets.get(k) ?? { x: 0, y: 0, z: 0, n: 0 };
    bucket.x += p[i]; bucket.y += p[i + 1]; bucket.z += p[i + 2]; bucket.n += 1;
    buckets.set(k, bucket);
  }
  const peaks: { x: number; y: number; z: number; h: number }[] = [];
  const seen = new Map<string, number>();
  const stride = Math.max(1, Math.floor(p.length / 3 / 8000));
  for (let i = 0; i < p.length; i += stride * 3) {
    const cx = Math.floor(p[i] / 3), cy = Math.floor(p[i + 1] / 3), cz = Math.floor(p[i + 2] / 3);
    let x = 0, y = 0, z = 0, c = 0;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const bucket = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!bucket) continue;
      x += bucket.x; y += bucket.y; z += bucket.z; c += bucket.n;
    }
    if (!c) continue;
    const h = Math.hypot(p[i] - x / c, p[i + 1] - y / c, p[i + 2] - z / c);
    if (h < 0.5) continue;
    const bk = `${Math.floor(p[i] / cell)},${Math.floor(p[i + 1] / cell)},${Math.floor(p[i + 2] / cell)}`;
    const prev = seen.get(bk) ?? 0;
    if (h > prev) seen.set(bk, h);
  }
  for (const [bk, h] of seen) {
    const [x, y, z] = bk.split(",").map(Number);
    peaks.push({ x, y, z, h });
  }
  peaks.sort((a, b) => b.h - a.h);
  let kept = 0;
  const chosen: typeof peaks = [];
  for (const peak of peaks) {
    if (chosen.some((other) => Math.hypot(other.x - peak.x, other.y - peak.y, other.z - peak.z) < 2)) continue;
    chosen.push(peak);
    kept += 1;
  }
  const per = meshArea(mesh) / 1000;
  return per ? kept / per : 0;
}

export function leanStats(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const bins = [0, 0, 0, 0];
  let area = 0, flat = 0;
  const normals: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) { normals.push(0, 0, 0); continue; }
    const tri = len * 0.5;
    area += tri;
    const lean = Math.atan2(Math.abs(ny), Math.hypot(nx, nz)) * 180 / Math.PI;
    if (lean < 5) bins[0] += tri;
    else if (lean < 15) bins[1] += tri;
    else if (lean < 30) bins[2] += tri;
    else bins[3] += tri;
    normals.push(nx / len, ny / len, nz / len);
  }
  for (let i = 0; i < ix.length; i += 3) {
    const leanN = normals[i];
    if (!leanN && leanN !== 0) continue;
    const nx = normals[i], ny = normals[i + 1], nz = normals[i + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len < 0.5) continue;
    const lean = Math.atan2(Math.abs(ny), Math.hypot(nx, nz)) * 180 / Math.PI;
    if (lean > 3) continue;
    const tri = 0.5 * Math.hypot(
      (p[ix[i + 1] * 3 + 1] - p[ix[i] * 3 + 1]) * (p[ix[i + 2] * 3 + 2] - p[ix[i] * 3 + 2]) - (p[ix[i + 1] * 3 + 2] - p[ix[i] * 3 + 2]) * (p[ix[i + 2] * 3 + 1] - p[ix[i] * 3 + 1]),
      0,
      0,
    );
    void tri;
    flat += lean < 3 ? 1 : 0;
  }
  const faceArea = (i: number) => {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    return 0.5 * Math.hypot(nx, ny, nz);
  };
  let planar = 0;
  const stride = Math.max(1, Math.floor(ix.length / 3 / 2500));
  for (let t = 0; t < ix.length; t += stride * 3) {
    const nx = normals[t], ny = normals[t + 1], nz = normals[t + 2];
    if (Math.hypot(nx, ny, nz) < 0.5) continue;
    const lean = Math.atan2(Math.abs(ny), Math.hypot(nx, nz)) * 180 / Math.PI;
    if (lean > 3) continue;
    let agree = 0, seen = 0;
    const ax = p[ix[t] * 3], ay = p[ix[t] * 3 + 1], az = p[ix[t] * 3 + 2];
    for (let u = 0; u < ix.length; u += stride * 12) {
      if (u === t) continue;
      const d = Math.hypot(p[ix[u] * 3] - ax, p[ix[u] * 3 + 1] - ay, p[ix[u] * 3 + 2] - az);
      if (d > 2.5) continue;
      const dot = nx * normals[u] + ny * normals[u + 1] + nz * normals[u + 2];
      seen += 1;
      if (dot > 0.996) agree += 1;
    }
    if (seen >= 2 && agree / seen > 0.7) planar += faceArea(t);
  }
  const pct = (v: number) => area ? (100 * v) / area : 0;
  return {
    b0: pct(bins[0]),
    b5: pct(bins[1]),
    b15: pct(bins[2]),
    b30: pct(bins[3]),
    planar: pct(planar * stride),
    flatFaces: flat,
  };
}

export function upwardOnly(mesh: Mesh): Mesh {
  const p = mesh.positions;
  const ix = mesh.indices;
  const indices: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    if (ny / (Math.hypot(nx, ny, nz) || 1) > 0.45) indices.push(ix[i], ix[i + 1], ix[i + 2]);
  }
  return { positions: p, indices: Uint32Array.from(indices) };
}

export function speckleStats(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const cell = 1;
  const tops = new Map<string, number[]>();
  let opposed = 0, tested = 0;
  const samples: { x: number; y: number; z: number; ny: number }[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    const len = Math.hypot(nx, ny, nz) || 1;
    const x = (p[a] + p[b] + p[c]) / 3, y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    if (ny / len > 0.55) {
      const k = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
      const list = tops.get(k);
      if (list) list.push(y);
      else tops.set(k, [y]);
    }
    if (samples.length < 2500 && i % 12 === 0) samples.push({ x, y, z, ny: ny / len });
  }
  let residual = 0, n = 0, spike = 0;
  for (const [k, heights] of tops) {
    const [ix0, iz] = k.split(",").map(Number);
    let sum = 0, c = 0;
    for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const other = tops.get(`${ix0 + dx},${iz + dz}`);
      if (!other) continue;
      for (const h of other) { sum += h; c += 1; }
    }
    if (!c) continue;
    const mean = sum / c;
    for (const h of heights) {
      const d = h - mean;
      residual += d * d;
      n += 1;
      if (Math.abs(d) > 0.35) spike += 1;
    }
  }
  for (let i = 0; i < samples.length; i += 1) for (let j = i + 1; j < samples.length; j += 40) {
    const a = samples[i], b = samples[j];
    if (Math.abs(a.y - b.y) > 0.2 || Math.hypot(a.x - b.x, a.z - b.z) > 0.35) continue;
    tested += 1;
    if (a.ny * b.ny < -0.2) opposed += 1;
  }
  return {
    rmsUnder1ft: n ? Math.sqrt(residual / n) : 0,
    spikeShare: n ? spike / n : 0,
    opposed,
    tested,
    topCells: tops.size,
  };
}

export function safeDecimate(mesh: Mesh, cell = 0.42): Mesh {
  const p = mesh.positions;
  const n = vertexNormals(mesh);
  const map = new Map<string, number>();
  const positions: number[] = [];
  const remap = new Int32Array(p.length / 3);
  for (let i = 0; i < p.length; i += 3) {
    const len = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    const sx = n[i] / len >= 0 ? "p" : "n";
    const sy = n[i + 1] / len >= 0 ? "p" : "n";
    const sz = n[i + 2] / len >= 0 ? "p" : "n";
    const k = `${Math.round(p[i] / cell)},${Math.round(p[i + 1] / cell)},${Math.round(p[i + 2] / cell)},${sx}${sy}${sz}`;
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
