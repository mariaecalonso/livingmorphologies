import type { VoidTube } from "./growth";

const SIDES = 12;

/** Smooth round tubes along the void branch centerlines. */
export function buildVoidTubeMesh(paths: readonly VoidTube[]) {
  return buildRoundTubeMesh(paths.map((path) => ({ points: path.points, radius: path.radius })));
}

/** Round freestanding tubes from polylines (secondary pocket venation). */
export function buildRoundTubeMesh(paths: readonly { points: ArrayLike<number>; radius: number }[]) {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let path = 0; path < paths.length; path += 1) {
    const source = paths[path];
    if (source.points.length < 6) continue;
    const curve = resample(relax(chaikin(source.points)), 1.7);
    if (curve.length < 6) continue;
    appendTube(positions, normals, indices, curve, Math.max(0.45, source.radius));
  }
  if (indices.length === 0) return null;
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    indices: Uint32Array.from(indices),
  };
}

function relax(points: ArrayLike<number>) {
  const count = points.length / 3;
  const current = Float32Array.from(points);
  const next = new Float32Array(current.length);
  for (let pass = 0; pass < 6; pass += 1) {
    next.set(current);
    for (let index = 1; index < count - 1; index += 1) {
      const at = index * 3;
      for (let axis = 0; axis < 3; axis += 1) {
        const average = (current[at - 3 + axis] + current[at + 3 + axis]) * 0.5;
        next[at + axis] = current[at + axis] * 0.42 + average * 0.58;
      }
    }
    current.set(next);
  }
  return current;
}

function chaikin(points: ArrayLike<number>) {
  const count = points.length / 3;
  if (count < 3) return points;
  const out = [points[0], points[1], points[2]];
  for (let index = 0; index < count - 1; index += 1) {
    const ax = points[index * 3];
    const ay = points[index * 3 + 1];
    const az = points[index * 3 + 2];
    const bx = points[(index + 1) * 3];
    const by = points[(index + 1) * 3 + 1];
    const bz = points[(index + 1) * 3 + 2];
    out.push(ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25, az * 0.75 + bz * 0.25);
    out.push(ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75, az * 0.25 + bz * 0.75);
  }
  const end = (count - 1) * 3;
  out.push(points[end], points[end + 1], points[end + 2]);
  return Float32Array.from(out);
}

function resample(points: Float32Array, spacing: number) {
  const count = points.length / 3;
  const out: number[] = [points[0], points[1], points[2]];
  let carried = 0;
  for (let index = 1; index < count; index += 1) {
    const ax = points[(index - 1) * 3];
    const ay = points[(index - 1) * 3 + 1];
    const az = points[(index - 1) * 3 + 2];
    const bx = points[index * 3];
    const by = points[index * 3 + 1];
    const bz = points[index * 3 + 2];
    const length = Math.hypot(bx - ax, by - ay, bz - az);
    if (length < 1e-4) continue;
    let distance = spacing - carried;
    while (distance <= length) {
      const t = distance / length;
      out.push(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t);
      distance += spacing;
    }
    carried = length - (distance - spacing);
  }
  const end = (count - 1) * 3;
  const last = out.length - 3;
  if (Math.hypot(out[last] - points[end], out[last + 1] - points[end + 1], out[last + 2] - points[end + 2]) > 0.4) {
    out.push(points[end], points[end + 1], points[end + 2]);
  }
  return out;
}

function appendTube(
  positions: number[],
  normals: number[],
  indices: number[],
  curve: number[],
  radius: number,
) {
  const count = curve.length / 3;
  const start = positions.length / 3;
  let sideX = 0;
  let sideY = 0;
  let sideZ = 0;
  for (let index = 0; index < count; index += 1) {
    const at = index * 3;
    const prev = Math.max(0, index - 1) * 3;
    const next = Math.min(count - 1, index + 1) * 3;
    let tx = curve[next] - curve[prev];
    let ty = curve[next + 1] - curve[prev + 1];
    let tz = curve[next + 2] - curve[prev + 2];
    const length = Math.hypot(tx, ty, tz) || 1;
    tx /= length;
    ty /= length;
    tz /= length;
    if (index === 0) {
      const helperX = Math.abs(ty) < 0.9 ? 0 : 1;
      const helperY = Math.abs(ty) < 0.9 ? 1 : 0;
      sideX = helperY * tz;
      sideY = -helperX * tz;
      sideZ = helperX * ty - helperY * tx;
    } else {
      const along = sideX * tx + sideY * ty + sideZ * tz;
      sideX -= tx * along;
      sideY -= ty * along;
      sideZ -= tz * along;
    }
    let sideLength = Math.hypot(sideX, sideY, sideZ);
    if (sideLength < 1e-4) {
      const helperX = Math.abs(ty) < 0.9 ? 0 : 1;
      const helperY = Math.abs(ty) < 0.9 ? 1 : 0;
      sideX = helperY * tz;
      sideY = -helperX * tz;
      sideZ = helperX * ty - helperY * tx;
      sideLength = Math.hypot(sideX, sideY, sideZ) || 1;
    }
    sideX /= sideLength;
    sideY /= sideLength;
    sideZ /= sideLength;
    const bx = ty * sideZ - tz * sideY;
    const by = tz * sideX - tx * sideZ;
    const bz = tx * sideY - ty * sideX;
    const sx = sideX;
    const sy = sideY;
    const sz = sideZ;
    const end = Math.min(index, count - 1 - index);
    const taper = end >= 4 ? 1 : 0.42 + 0.58 * (end / 4);
    const ring = radius * taper;
    for (let side = 0; side < SIDES; side += 1) {
      const angle = (side / SIDES) * Math.PI * 2;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const nx = sx * cosine + bx * sine;
      const ny = sy * cosine + by * sine;
      const nz = sz * cosine + bz * sine;
      positions.push(curve[at] + nx * ring, curve[at + 1] + ny * ring, curve[at + 2] + nz * ring);
      normals.push(nx, ny, nz);
    }
  }
  for (let index = 0; index < count - 1; index += 1) {
    const ring = start + index * SIDES;
    const next = ring + SIDES;
    for (let side = 0; side < SIDES; side += 1) {
      const a = ring + side;
      const b = ring + ((side + 1) % SIDES);
      const c = next + side;
      const d = next + ((side + 1) % SIDES);
      indices.push(a, c, b, b, c, d);
    }
  }
}

const VEIL_CELL = 8;
const VEIL_NEAR = 20;
const VEIL_FAR = 4.2;

/** One skin over the crawl. Close branches fuse. Wider gaps stay open. */
export function buildPorousVeil(paths: readonly VoidTube[]) {
  const samples = sampleWeb(paths, 5.2);
  const count = samples.length / 3;
  if (count < 12) return null;
  const cells = new Map<string, number[]>();
  for (let index = 0; index < count; index += 1) {
    const key = veilKey(samples[index * 3], samples[index * 3 + 1], samples[index * 3 + 2]);
    const list = cells.get(key);
    if (list) list.push(index);
    else cells.set(key, [index]);
  }
  const indices: number[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < count; index += 1) {
    const neighbors = veilNeighbors(samples, cells, index);
    for (let a = 0; a < neighbors.length; a += 1) {
      for (let b = a + 1; b < neighbors.length; b += 1) {
        const left = neighbors[a];
        const right = neighbors[b];
        const span = veilDistance(samples, left, right);
        if (span < VEIL_FAR || span > VEIL_NEAR) continue;
        if (!veilOpen(samples, index, left, right)) continue;
        const key = triangleKey(index, left, right);
        if (seen.has(key)) continue;
        seen.add(key);
        indices.push(index, left, right);
      }
    }
  }
  if (indices.length < 3) return null;
  relaxVeil(samples, indices);
  const normals = veilNormals(samples, indices);
  return {
    positions: Float32Array.from(samples),
    normals,
    indices: Uint32Array.from(indices),
  };
}

function sampleWeb(paths: readonly VoidTube[], spacing: number) {
  const out: number[] = [];
  for (const path of paths) {
    const points = path.points;
    if (points.length < 6) continue;
    out.push(points[0], points[1], points[2]);
    let carried = 0;
    for (let index = 3; index + 2 < points.length; index += 3) {
      const length = Math.hypot(points[index] - points[index - 3], points[index + 1] - points[index - 2], points[index + 2] - points[index - 1]);
      carried += length;
      if (carried < spacing) continue;
      out.push(points[index], points[index + 1], points[index + 2]);
      carried = 0;
    }
  }
  return out;
}

function veilKey(x: number, y: number, z: number) {
  return `${Math.floor(x / VEIL_CELL)}|${Math.floor(y / VEIL_CELL)}|${Math.floor(z / VEIL_CELL)}`;
}

function veilNeighbors(samples: number[], cells: Map<string, number[]>, index: number) {
  const x = samples[index * 3];
  const y = samples[index * 3 + 1];
  const z = samples[index * 3 + 2];
  const cx = Math.floor(x / VEIL_CELL);
  const cy = Math.floor(y / VEIL_CELL);
  const cz = Math.floor(z / VEIL_CELL);
  const found: { index: number; distance: number }[] = [];
  for (let ix = -2; ix <= 2; ix += 1) {
    for (let iy = -2; iy <= 2; iy += 1) {
      for (let iz = -2; iz <= 2; iz += 1) {
        const list = cells.get(`${cx + ix}|${cy + iy}|${cz + iz}`);
        if (!list) continue;
        for (const other of list) {
          if (other === index) continue;
          const distance = veilDistance(samples, index, other);
          if (distance < VEIL_FAR || distance > VEIL_NEAR) continue;
          found.push({ index: other, distance });
        }
      }
    }
  }
  found.sort((a, b) => a.distance - b.distance);
  return found.slice(0, 7).map((item) => item.index);
}

function veilDistance(samples: number[], a: number, b: number) {
  const ax = samples[a * 3] - samples[b * 3];
  const ay = samples[a * 3 + 1] - samples[b * 3 + 1];
  const az = samples[a * 3 + 2] - samples[b * 3 + 2];
  return Math.hypot(ax, ay, az);
}

function veilOpen(samples: number[], a: number, b: number, c: number) {
  const abx = samples[b * 3] - samples[a * 3];
  const aby = samples[b * 3 + 1] - samples[a * 3 + 1];
  const abz = samples[b * 3 + 2] - samples[a * 3 + 2];
  const acx = samples[c * 3] - samples[a * 3];
  const acy = samples[c * 3 + 1] - samples[a * 3 + 1];
  const acz = samples[c * 3 + 2] - samples[a * 3 + 2];
  const cross = Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
  return cross > 7;
}

function triangleKey(a: number, b: number, c: number) {
  const first = Math.min(a, b, c);
  const third = Math.max(a, b, c);
  const second = a + b + c - first - third;
  return `${first}.${second}.${third}`;
}

function relaxVeil(samples: number[], indices: number[]) {
  const count = samples.length / 3;
  const next = new Float32Array(samples.length);
  const degree = new Float32Array(count);
  for (let pass = 0; pass < 2; pass += 1) {
    next.fill(0);
    degree.fill(0);
    for (let index = 0; index < indices.length; index += 3) {
      const a = indices[index];
      const b = indices[index + 1];
      const c = indices[index + 2];
      addVeil(next, degree, samples, a, b);
      addVeil(next, degree, samples, a, c);
      addVeil(next, degree, samples, b, a);
      addVeil(next, degree, samples, b, c);
      addVeil(next, degree, samples, c, a);
      addVeil(next, degree, samples, c, b);
    }
    for (let index = 0; index < count; index += 1) {
      const weight = degree[index];
      if (weight < 1) continue;
      const at = index * 3;
      samples[at] = samples[at] * 0.62 + (next[at] / weight) * 0.38;
      samples[at + 1] = samples[at + 1] * 0.62 + (next[at + 1] / weight) * 0.38;
      samples[at + 2] = samples[at + 2] * 0.62 + (next[at + 2] / weight) * 0.38;
    }
  }
}

function addVeil(next: Float32Array, degree: Float32Array, samples: number[], index: number, other: number) {
  const at = index * 3;
  const from = other * 3;
  next[at] += samples[from];
  next[at + 1] += samples[from + 1];
  next[at + 2] += samples[from + 2];
  degree[index] += 1;
}

function veilNormals(samples: number[], indices: number[]) {
  const normals = new Float32Array(samples.length);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const abx = samples[b] - samples[a];
    const aby = samples[b + 1] - samples[a + 1];
    const abz = samples[b + 2] - samples[a + 2];
    const acx = samples[c] - samples[a];
    const acy = samples[c + 1] - samples[a + 1];
    const acz = samples[c + 2] - samples[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    normals[a] += nx;
    normals[a + 1] += ny;
    normals[a + 2] += nz;
    normals[b] += nx;
    normals[b + 1] += ny;
    normals[b + 2] += nz;
    normals[c] += nx;
    normals[c + 1] += ny;
    normals[c + 2] += nz;
  }
  return normals;
}
