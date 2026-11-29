import { FINAL_CLUSTER_PAIRS } from "@/lib/skill4/final-cluster-pairs";
import type { ExteriorSurface } from "./substrate";

const KIND_OPENNESS = { lobby: 1, gathering: 0.58, workspace: 0.08 } as const;

/** Openness of one placed cluster from its pair. Mixed pairs sit between their two kinds. */
export function pairProgramOpenness(programId: string) {
  const pair = FINAL_CLUSTER_PAIRS.find((item) => item.id === programId);
  if (!pair) return 0.4;
  return (KIND_OPENNESS[pair.a] + KIND_OPENNESS[pair.b]) / 2;
}

type ClusterSample = { positions: Float32Array; openness: number };

/**
 * Each exterior face takes the program of the nearest placed cluster.
 * Void-derived exterior uses the same rule, so the skin over a lobby void
 * stays open and the skin over a workspace void closes.
 */
export function assignProgramOpenness(surface: ExteriorSurface, clusters: readonly ClusterSample[]) {
  const field = new Float32Array(surface.faceCount);
  if (clusters.length === 0) {
    field.fill(0.4);
    return field;
  }
  const cell = 8;
  const buckets = new Map<string, { x: number; y: number; z: number; openness: number }[]>();
  for (const cluster of clusters) {
    const count = cluster.positions.length / 3;
    const stride = Math.max(1, Math.floor(count / 2800));
    for (let index = 0; index < count; index += stride) {
      const x = cluster.positions[index * 3];
      const y = cluster.positions[index * 3 + 1];
      const z = cluster.positions[index * 3 + 2];
      const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}:${Math.floor(z / cell)}`;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      if (list.length >= 5) {
        let near = false;
        for (let sample = 0; sample < list.length; sample += 1) {
          const other = list[sample];
          if (Math.hypot(other.x - x, other.y - y, other.z - z) < 5) {
            near = true;
            break;
          }
        }
        if (near) continue;
        list.shift();
      }
      list.push({ x, y, z, openness: cluster.openness });
    }
  }
  for (let face = 0; face < surface.faceCount; face += 1) {
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    let best = Infinity;
    let openness = 0.4;
    for (let radius = 0; radius <= 8; radius += 1) {
      const reach = (radius + 1) * cell;
      if (best < reach * reach * 0.64 && radius > 0) break;
      for (let dx = -radius; dx <= radius; dx += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          for (let dz = -radius; dz <= radius; dz += 1) {
            if (radius > 0 && Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== radius) continue;
            const list = buckets.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
            if (!list) continue;
            for (let sample = 0; sample < list.length; sample += 1) {
              const other = list[sample];
              const distance = (other.x - x) ** 2 + (other.y - y) ** 2 + (other.z - z) ** 2;
              if (distance >= best) continue;
              best = distance;
              openness = other.openness;
            }
          }
        }
      }
    }
    field[face] = openness;
  }
  const next = new Float32Array(field.length);
  for (let pass = 0; pass < 2; pass += 1) {
    for (let face = 0; face < surface.faceCount; face += 1) {
      let sum = field[face];
      let count = 1;
      const base = face * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const neighbor = surface.neighbors[base + slot];
        if (neighbor < 0) continue;
        sum += field[neighbor];
        count += 1;
      }
      next[face] = sum / count;
    }
    field.set(next);
  }
  return field;
}
