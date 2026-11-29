import type { ExteriorSurface } from "./substrate";

/**
 * How much of the exterior is spanning the habitable void rather than sitting
 * on a cluster solid. 0 is a solid-backed face. 1 is void-backed.
 * The value ramps between them so thickness can change continuously.
 */
export function assignSurfaceSpan(surface: ExteriorSurface, solids: readonly Float32Array[]) {
  const span = new Float32Array(surface.faceCount);
  if (solids.length === 0) return span;
  const cell = 6;
  const buckets = new Map<string, { x: number; y: number; z: number }[]>();
  for (let solid = 0; solid < solids.length; solid += 1) {
    const positions = solids[solid];
    const count = positions.length / 3;
    const stride = Math.max(1, Math.floor(count / 2400));
    for (let index = 0; index < count; index += stride) {
      const x = positions[index * 3];
      const y = positions[index * 3 + 1];
      const z = positions[index * 3 + 2];
      const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}:${Math.floor(z / cell)}`;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      if (list.length >= 4) continue;
      list.push({ x, y, z });
    }
  }
  const nearest = (x: number, y: number, z: number) => {
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    let best = Infinity;
    for (let radius = 0; radius <= 6; radius += 1) {
      const reach = (radius + 1) * cell;
      if (best < reach * reach * 0.5 && radius > 0) break;
      for (let dx = -radius; dx <= radius; dx += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          for (let dz = -radius; dz <= radius; dz += 1) {
            if (radius > 0 && Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== radius) continue;
            const list = buckets.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
            if (!list) continue;
            for (let sample = 0; sample < list.length; sample += 1) {
              const other = list[sample];
              const distance = (other.x - x) ** 2 + (other.y - y) ** 2 + (other.z - z) ** 2;
              if (distance < best) best = distance;
            }
          }
        }
      }
    }
    return Math.sqrt(best);
  };
  for (let face = 0; face < surface.faceCount; face += 1) {
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const nx = surface.normals[face * 3] ?? 0;
    const ny = surface.normals[face * 3 + 1] ?? 0;
    const nz = surface.normals[face * 3 + 2] ?? 0;
    const outside = nearest(x, y, z);
    const inside = nearest(x - nx * 1.8, y - ny * 1.8, z - nz * 1.8);
    const distance = Math.min(outside, inside);
    const t = (distance - 3.4) / 4.8;
    span[face] = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  }
  const next = new Float32Array(span.length);
  const raw = new Float32Array(span);
  for (let pass = 0; pass < 5; pass += 1) {
    for (let face = 0; face < surface.faceCount; face += 1) {
      let sum = span[face];
      let count = 1;
      const base = face * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const neighbor = surface.neighbors[base + slot];
        if (neighbor < 0) continue;
        sum += span[neighbor];
        count += 1;
      }
      const average = sum / count;
      const blend = raw[face] < 0.08 || raw[face] > 0.92 ? 0.22 : 0.62;
      next[face] = span[face] * (1 - blend) + average * blend;
    }
    span.set(next);
  }
  return span;
}

/** Skin depth in feet. Solids stay a thin veil. Void membrane thickens where the crawl is reinforced. */
export function skinGaugeFt(span: number, deposit: number) {
  const across = span < 0 ? 0 : span > 1 ? 1 : span;
  const reinforce = deposit <= 0.3 ? 0 : Math.min(1, (deposit - 0.3) / 1.7);
  return 0.16 + 0.05 * reinforce + across * (0.38 + 1.2 * reinforce);
}
