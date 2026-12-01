import type { VoidTube } from "./growth";

/** Round cross-section. More sides keep thick branches from reading as flat bands. */
const SIDES = 16;

/** Smooth round tubes along the void branch centerlines. */
export function buildVoidTubeMesh(paths: readonly VoidTube[]) {
  return buildRoundTubeMesh(paths.map((path) => ({ points: path.points, radius: path.radius })));
}

/**
 * Solid round rods from polylines (secondary pocket venation).
 * Same path + radius as before; the mesh is a filled cylinder with caps, not a hollow pipe shell.
 * `straighten` pulls centerlines toward the tip chord so secondary rods read as straight tubes.
 */
export function buildRoundTubeMesh(
  paths: readonly { points: ArrayLike<number>; radius: number }[],
  options?: { straighten?: boolean },
) {
  const positions: number[] = [];
  const normals: number[] = [];
  const along: number[] = [];
  const indices: number[] = [];
  const straight = options?.straighten === true;
  for (let path = 0; path < paths.length; path += 1) {
    const source = paths[path];
    if (source.points.length < 6) continue;
    const curve = straight
      ? resample(relax(chordStraighten(source.points, 0.72), 2), 1.7)
      : resample(relax(chaikin(source.points)), 1.7);
    if (curve.length < 6) continue;
    appendSolidTube(positions, normals, along, indices, curve, Math.max(0.45, source.radius));
  }
  if (indices.length === 0) return null;
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    along: Float32Array.from(along),
    indices: Uint32Array.from(indices),
  };
}

/** Blend interior knots toward the tip-to-tip chord — keeps rise, drops squiggle. */
function chordStraighten(points: ArrayLike<number>, amount: number) {
  const count = points.length / 3;
  if (count < 3) return Float32Array.from(points as ArrayLike<number>);
  const arc = new Float32Array(count);
  let total = 0;
  for (let index = 1; index < count; index += 1) {
    const at = index * 3;
    total += Math.hypot(
      points[at] - points[at - 3],
      points[at + 1] - points[at - 2],
      points[at + 2] - points[at - 1],
    );
    arc[index] = total;
  }
  const span = total > 1e-4 ? total : 1;
  const ax = points[0];
  const ay = points[1];
  const az = points[2];
  const end = (count - 1) * 3;
  const bx = points[end];
  const by = points[end + 1];
  const bz = points[end + 2];
  const out = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    const at = index * 3;
    const t = arc[index] / span;
    const cx = ax + (bx - ax) * t;
    const cy = ay + (by - ay) * t;
    const cz = az + (bz - az) * t;
    /** Keep endpoints on the pocket frame; only straighten the interior. */
    const pull = index === 0 || index === count - 1 ? 0 : amount;
    out[at] = points[at] + (cx - points[at]) * pull;
    out[at + 1] = points[at + 1] + (cy - points[at + 1]) * pull;
    out[at + 2] = points[at + 2] + (cz - points[at + 2]) * pull;
  }
  return out;
}

function relax(points: ArrayLike<number>, passes = 6) {
  const count = points.length / 3;
  const current = Float32Array.from(points as ArrayLike<number>);
  const next = new Float32Array(current.length);
  for (let pass = 0; pass < passes; pass += 1) {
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

function appendSolidTube(
  positions: number[],
  normals: number[],
  along: number[],
  indices: number[],
  curve: number[],
  radius: number,
) {
  const count = curve.length / 3;
  const frames: { tx: number; ty: number; tz: number; sx: number; sy: number; sz: number; bx: number; by: number; bz: number; ring: number }[] = [];
  let sideX = 0;
  let sideY = 0;
  let sideZ = 0;
  const arc = new Float32Array(count);
  let total = 0;
  for (let index = 1; index < count; index += 1) {
    const at = index * 3;
    total += Math.hypot(curve[at] - curve[at - 3], curve[at + 1] - curve[at - 2], curve[at + 2] - curve[at - 1]);
    arc[index] = total;
  }
  const span = total > 1e-4 ? total : 1;
  for (let index = 0; index < count; index += 1) {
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
    /** Full radius to the tips — capped ends, not sharp needles. */
    const taper = 1;
    frames.push({
      tx,
      ty,
      tz,
      sx: sideX,
      sy: sideY,
      sz: sideZ,
      bx,
      by,
      bz,
      ring: radius * taper,
    });
  }

  // Layout per station: [center][ring × SIDES]. Centers fill the interior; rings form the skin.
  const station = 1 + SIDES;
  const start = positions.length / 3;
  for (let index = 0; index < count; index += 1) {
    const at = index * 3;
    const frame = frames[index];
    const progress = arc[index] / span;
    positions.push(curve[at], curve[at + 1], curve[at + 2]);
    normals.push(frame.tx, frame.ty, frame.tz);
    along.push(progress);
    for (let side = 0; side < SIDES; side += 1) {
      const angle = (side / SIDES) * Math.PI * 2;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const nx = frame.sx * cosine + frame.bx * sine;
      const ny = frame.sy * cosine + frame.by * sine;
      const nz = frame.sz * cosine + frame.bz * sine;
      positions.push(curve[at] + nx * frame.ring, curve[at + 1] + ny * frame.ring, curve[at + 2] + nz * frame.ring);
      normals.push(nx, ny, nz);
      along.push(progress);
    }
  }

  for (let index = 0; index < count - 1; index += 1) {
    const aRing = start + index * station + 1;
    const bRing = start + (index + 1) * station + 1;
    for (let side = 0; side < SIDES; side += 1) {
      const a0 = aRing + side;
      const a1 = aRing + ((side + 1) % SIDES);
      const b0 = bRing + side;
      const b1 = bRing + ((side + 1) % SIDES);
      // Outer wall — round skin at the same radius as before.
      indices.push(a0, b0, a1, a1, b0, b1);
    }
  }

  // Closed ends only (no mid-span discs). Mid discs read as flat plates under transparent void shading.
  const first = frames[0];
  const last = frames[count - 1];
  const startCenter = start;
  const endCenter = start + (count - 1) * station;
  for (let side = 0; side < SIDES; side += 1) {
    const a0 = startCenter + 1 + side;
    const a1 = startCenter + 1 + ((side + 1) % SIDES);
    indices.push(startCenter, a1, a0);
    const b0 = endCenter + 1 + side;
    const b1 = endCenter + 1 + ((side + 1) % SIDES);
    indices.push(endCenter, b0, b1);
  }
  const startAt = startCenter * 3;
  normals[startAt] = -first.tx;
  normals[startAt + 1] = -first.ty;
  normals[startAt + 2] = -first.tz;
  const endAt = endCenter * 3;
  normals[endAt] = last.tx;
  normals[endAt + 1] = last.ty;
  normals[endAt + 2] = last.tz;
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
