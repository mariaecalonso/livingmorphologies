/** Enclosure-degree coverage field painted onto the habitable void. */

import { defaultCoverage } from "@/lib/enclosure/program-assignment";

export type DegreeVolume = {
  key: string;
  name: string;
  coverage: number;
  min: [number, number, number];
  max: [number, number, number];
};

function distToAabb(
  x: number,
  y: number,
  z: number,
  min: [number, number, number],
  max: [number, number, number],
) {
  const dx = x < min[0] ? min[0] - x : x > max[0] ? x - max[0] : 0;
  const dy = y < min[1] ? min[1] - y : y > max[1] ? y - max[1] : 0;
  const dz = z < min[2] ? min[2] - z : z > max[2] ? z - max[2] : 0;
  return Math.hypot(dx, dy, dz);
}

/**
 * Continuous terracotta-degree coverage on void vertices.
 * Soft IDW blend across neighboring program volumes so boundaries interpolate
 * while enclosure degrees stay readable.
 */
export function paintVoidDegreeField(positions: Float32Array, volumes: readonly DegreeVolume[]) {
  const count = positions.length / 3;
  const coverage = new Float32Array(count);
  if (!volumes.length) {
    coverage.fill(0.3);
    return coverage;
  }

  for (let vertex = 0; vertex < count; vertex += 1) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    let sum = 0;
    let weight = 0;
    let nearest = volumes[0].coverage;
    let nearestDist = Infinity;
    for (const volume of volumes) {
      const d = distToAabb(x, y, z, volume.min, volume.max);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = volume.coverage;
      }
      // Tight falloff so neighboring rooms keep distinct enclosure steps.
      const w = d < 1e-4 ? 120 : 1 / (d * d + 8);
      sum += volume.coverage * w;
      weight += w;
    }
    const blended = weight > 0 ? sum / weight : nearest;
    // Nearest room dominates — blend only softens the shared boundary.
    coverage[vertex] = Math.max(0, Math.min(1, blended * 0.28 + nearest * 0.72));
  }
  return coverage;
}

/** Ray–AABB entry distance in the same space as the volume bounds. */
export function rayAabbDistance(
  origin: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
  min: [number, number, number],
  max: [number, number, number],
) {
  let tMin = 0;
  let tMax = Infinity;
  const axes: Array<"x" | "y" | "z"> = ["x", "y", "z"];
  for (let axis = 0; axis < 3; axis += 1) {
    const o = origin[axes[axis]];
    const d = dir[axes[axis]];
    const a = min[axis];
    const b = max[axis];
    if (Math.abs(d) < 1e-8) {
      if (o < a || o > b) return null;
      continue;
    }
    let t0 = (a - o) / d;
    let t1 = (b - o) / d;
    if (t0 > t1) {
      const swap = t0;
      t0 = t1;
      t1 = swap;
    }
    tMin = Math.max(tMin, t0);
    tMax = Math.min(tMax, t1);
    if (tMax < tMin) return null;
  }
  return tMin >= 0 ? tMin : tMax >= 0 ? 0 : null;
}

export function nearestDegreeVolume(
  x: number,
  y: number,
  z: number,
  volumes: readonly DegreeVolume[],
): DegreeVolume | null {
  if (!volumes.length) return null;
  let best = volumes[0];
  let bestDist = Infinity;
  for (const volume of volumes) {
    const d = distToAabb(x, y, z, volume.min, volume.max);
    if (d < bestDist) {
      bestDist = d;
      best = volume;
    }
  }
  return best;
}

export function degreeVolumesFromAssignment(
  clusters: readonly {
    roomId: string | null;
    kinds: string[];
    min: [number, number, number];
    max: [number, number, number];
  }[],
  rooms: readonly { id: string; name: string }[],
  openness: Record<string, number>,
): DegreeVolume[] {
  const nameOf = (id: string) => rooms.find((room) => room.id === id)?.name ?? id;
  return clusters.map((cluster) => {
    const key = cluster.roomId ?? cluster.kinds[0] ?? "unassigned";
    const open = openness[key];
    const coverage = open == null
      ? defaultCoverage(key)
      : Math.max(0, Math.min(1, 1 - open));
    return {
      key,
      name: nameOf(key),
      coverage,
      min: cluster.min,
      max: cluster.max,
    };
  });
}
