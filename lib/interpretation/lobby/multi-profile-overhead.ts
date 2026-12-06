import { loftSectionRings } from "@/lib/skill4/hybrid-spine";
import type { Vec3 } from "@/lib/skill4/contract";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { solveLimit, subdivideGrid, type GridMesh } from "@/lib/interpretation/engine/catmull-clark";
import { EXTERIOR_ROOF_STOPPED } from "@/lib/interpretation/pipeline/scope";

/**
 * One overhead for the Private Staff Lobby.
 * Profiles are sampled from the existing upper surfaces around the three pockets.
 * The stations are lofted with the Hybrid Connection section loft, opened along the
 * sample seam because that loft closes and caps a connector. Catmull–Clark then
 * fair the same grid. Skill 4 and Skill 6 implementations are not modified.
 */

export const LOBBY_LOFT_CONTRACT = "lobby-multi-profile-overhead-v1" as const;

export const LOBBY_LOFT_PARAMETERS = {
  stationFt: 3.5,
  samples: 28,
  halfWidthFt: 36,
  pinFt: 4.2,
  crownPullFt: 6,
  idwReachFt: 22,
  clearanceFt: 8,
  thicknessFt: 0.32,
  smoothPasses: 12,
  subdivisionLevel: 1,
} as const;

export type OverheadSample = { x: number; y: number; z: number };

export type LobbyOverheadInput = {
  samples: readonly OverheadSample[];
  pockets: readonly { id: string; ring: ReadonlyArray<readonly [number, number]> }[];
  spine: ReadonlyArray<readonly [number, number]>;
};

export type LobbyOverheadBuild = {
  status: "ready" | "failed";
  reason: string;
  profiles: Vec3[][];
  ruled: IsoMesh | null;
  overhead: { positions: Float32Array; indices: Uint32Array } | null;
  stations: number;
  sampleCount: number;
  yMin: number;
  yMax: number;
  rimDriftFt: number;
  belowClearance: number;
  limitError: number | null;
  limitReverted: boolean;
};

function inside(ring: ReadonlyArray<readonly [number, number]>, x: number, z: number) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi) hit = !hit;
  }
  return hit;
}

function resample(spine: ReadonlyArray<readonly [number, number]>, step: number) {
  const points: Array<[number, number]> = [];
  for (let index = 0; index < spine.length - 1; index += 1) {
    const [ax, az] = spine[index];
    const [bx, bz] = spine[index + 1];
    const length = Math.hypot(bx - ax, bz - az);
    const count = Math.max(1, Math.round(length / step));
    for (let stepIndex = 0; stepIndex < count; stepIndex += 1) {
      const t = stepIndex / count;
      points.push([ax + (bx - ax) * t, az + (bz - az) * t]);
    }
  }
  const last = spine[spine.length - 1];
  points.push([last[0], last[1]]);
  return points;
}

function tangentAt(points: Array<[number, number]>, index: number) {
  const previous = points[Math.max(0, index - 1)];
  const next = points[Math.min(points.length - 1, index + 1)];
  const dx = next[0] - previous[0];
  const dz = next[1] - previous[1];
  const length = Math.hypot(dx, dz) || 1;
  return { x: dx / length, z: dz / length };
}

/** Drop the closing seam and the end caps. What remains is the open station strip. */
export function openSectionLoft(rings: Vec3[][]): IsoMesh {
  const closed = loftSectionRings(rings);
  const count = rings[0].length;
  const indices: number[] = [];
  for (let triangle = 0; triangle < closed.indices.length; triangle += 3) {
    const a = closed.indices[triangle];
    const b = closed.indices[triangle + 1];
    const c = closed.indices[triangle + 2];
    const stations = new Set([Math.floor(a / count), Math.floor(b / count), Math.floor(c / count)]);
    if (stations.size < 2) continue;
    const samples = [a % count, b % count, c % count];
    if (samples.includes(0) && samples.includes(count - 1)) continue;
    indices.push(a, b, c);
  }
  return {
    positions: closed.positions,
    normals: closed.normals,
    indices: Uint32Array.from(indices),
    triangles: indices.length / 3,
  };
}

function thicken(positions: Float32Array, indices: Uint32Array, amount: Float32Array) {
  const count = positions.length / 3;
  const normals = new Float32Array(positions.length);
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const a = indices[triangle] * 3;
    const b = indices[triangle + 1] * 3;
    const c = indices[triangle + 2] * 3;
    const nx = (positions[b + 1] - positions[a + 1]) * (positions[c + 2] - positions[a + 2]) - (positions[b + 2] - positions[a + 2]) * (positions[c + 1] - positions[a + 1]);
    const ny = (positions[b + 2] - positions[a + 2]) * (positions[c] - positions[a]) - (positions[b] - positions[a]) * (positions[c + 2] - positions[a + 2]);
    const nz = (positions[b] - positions[a]) * (positions[c + 1] - positions[a + 1]) - (positions[b + 1] - positions[a + 1]) * (positions[c] - positions[a]);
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
  const bottom = new Float32Array(positions.length);
  for (let index = 0; index < count; index += 1) {
    const ox = index * 3;
    let nx = normals[ox];
    let ny = normals[ox + 1];
    let nz = normals[ox + 2];
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    if (ny < 0) {
      nx *= -1;
      ny *= -1;
      nz *= -1;
    }
    const drop = amount[index];
    bottom[ox] = positions[ox] - nx * drop;
    bottom[ox + 1] = positions[ox + 1] - ny * drop;
    bottom[ox + 2] = positions[ox + 2] - nz * drop;
  }
  const edges = new Map<string, { a: number; b: number; count: number }>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const corners = [indices[triangle], indices[triangle + 1], indices[triangle + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const key = edgeKey(a, b);
      const found = edges.get(key);
      if (found) found.count += 1;
      else edges.set(key, { a, b, count: 1 });
    }
  }
  const outPositions = new Float32Array(count * 2 * 3);
  outPositions.set(positions);
  outPositions.set(bottom, positions.length);
  const out: number[] = [];
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    out.push(indices[triangle], indices[triangle + 1], indices[triangle + 2]);
    out.push(indices[triangle] + count, indices[triangle + 2] + count, indices[triangle + 1] + count);
  }
  for (const edge of edges.values()) {
    if (edge.count !== 1) continue;
    const a = edge.a;
    const b = edge.b;
    out.push(a, b, b + count, a, b + count, a + count);
  }
  return { positions: outPositions, indices: Uint32Array.from(out) };
}

function overheadFailure(reason: string): LobbyOverheadBuild {
  return {
    status: "failed",
    reason,
    profiles: [],
    ruled: null,
    overhead: null,
    stations: 0,
    sampleCount: 0,
    yMin: 0,
    yMax: 0,
    rimDriftFt: 0,
    belowClearance: 0,
    limitError: null,
    limitReverted: false,
  };
}

export function buildMultiProfileOverhead(input: LobbyOverheadInput): LobbyOverheadBuild {
  return overheadFailure(EXTERIOR_ROOF_STOPPED);
  return retainedMultiProfileOverhead(input);
}

function retainedMultiProfileOverhead(input: LobbyOverheadInput): LobbyOverheadBuild {
  if (input.samples.length < 30 || input.spine.length < 2 || input.pockets.length < 1) {
    return overheadFailure("The overhead needs the lobby surfaces, the three pockets, and a spine.");
  }
  const cell = 4;
  const hash = new Map<string, number[]>();
  input.samples.forEach((sample, index) => {
    const key = `${Math.round(sample.x / cell)}:${Math.round(sample.z / cell)}`;
    const list = hash.get(key) ?? [];
    list.push(index);
    hash.set(key, list);
  });
  const nearest = (x: number, z: number, radius: number) => {
    const reach = Math.ceil(radius / cell);
    const cx = Math.round(x / cell);
    const cz = Math.round(z / cell);
    let best = Infinity;
    let chosen: OverheadSample | null = null;
    for (let dz = -reach; dz <= reach; dz += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        const list = hash.get(`${cx + dx}:${cz + dz}`);
        if (!list) continue;
        for (const index of list) {
          const sample = input.samples[index];
          const distance = Math.hypot(sample.x - x, sample.z - z);
          if (distance < best && distance <= radius) {
            best = distance;
            chosen = sample;
          }
        }
      }
    }
    return chosen ? { sample: chosen, distance: best } : null;
  };
  const heightAt = (x: number, z: number) => {
    const reach = Math.ceil(LOBBY_LOFT_PARAMETERS.idwReachFt / cell);
    const cx = Math.round(x / cell);
    const cz = Math.round(z / cell);
    let weight = 0;
    let weighted = 0;
    let best = Infinity;
    let chosen: OverheadSample | null = null;
    for (let dz = -reach; dz <= reach; dz += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        const list = hash.get(`${cx + dx}:${cz + dz}`);
        if (!list) continue;
        for (const index of list) {
          const sample = input.samples[index];
          const distance = Math.hypot(sample.x - x, sample.z - z);
          if (distance > LOBBY_LOFT_PARAMETERS.idwReachFt) continue;
          const value = 1 / (distance * distance + 4);
          weight += value;
          weighted += sample.y * value;
          if (distance < best) {
            best = distance;
            chosen = sample;
          }
        }
      }
    }
    if (!chosen || weight === 0) return null;
    const pinned = best < LOBBY_LOFT_PARAMETERS.pinFt;
    return { y: pinned ? chosen.y : weighted / weight, distance: best, sample: chosen, pinned };
  };

  const stations = resample(input.spine, LOBBY_LOFT_PARAMETERS.stationFt);
  const count = LOBBY_LOFT_PARAMETERS.samples;
  const half = LOBBY_LOFT_PARAMETERS.halfWidthFt;
  const profiles: Vec3[][] = [];
  for (let index = 0; index < stations.length; index += 1) {
    const [ox, oz] = stations[index];
    const tangent = tangentAt(stations, index);
    const px = -tangent.z;
    const pz = tangent.x;
    const probes: Array<{ x: number; z: number; height: NonNullable<ReturnType<typeof heightAt>> | null; pocket: boolean }> = [];
    for (let distance = -half; distance <= half; distance += 2) {
      const x = ox + px * distance;
      const z = oz + pz * distance;
      const height = heightAt(x, z);
      const pocket = input.pockets.some((item) => inside(item.ring, x, z));
      probes.push({ x, z, height, pocket });
    }
    let start = -1;
    let bestStart = 0;
    let bestEnd = -1;
    for (let probe = 0; probe <= probes.length; probe += 1) {
      let usable = false;
      if (probe < probes.length) {
        const current = probes[probe];
        const probeHeight = current.height;
        if (probeHeight) usable = current.pocket || probeHeight.distance < 12;
      }
      if (usable && start < 0) start = probe;
      if (!usable && start >= 0) {
        if (probe - start > bestEnd - bestStart) {
          bestStart = start;
          bestEnd = probe - 1;
        }
        start = -1;
      }
    }
    if (bestEnd - bestStart < 4) continue;
    const ring: Vec3[] = [];
    for (let sample = 0; sample < count; sample += 1) {
      const t = sample / (count - 1);
      const probeIndex = bestStart + (bestEnd - bestStart) * t;
      const leftIndex = Math.floor(probeIndex);
      const rightIndex = Math.min(probes.length - 1, leftIndex + 1);
      const mix = probeIndex - leftIndex;
      const left = probes[leftIndex];
      const right = probes[rightIndex];
      const x = left.x + (right.x - left.x) * mix;
      const z = left.z + (right.z - left.z) * mix;
      const height = heightAt(x, z);
      const end = sample === 0 || sample === count - 1;
      if (height && end && height.distance < 3.5) ring.push({ x: height.sample.x, y: Math.max(height.sample.y, LOBBY_LOFT_PARAMETERS.clearanceFt), z: height.sample.z });
      else ring.push({ x, y: Math.max(LOBBY_LOFT_PARAMETERS.clearanceFt, height?.y ?? LOBBY_LOFT_PARAMETERS.clearanceFt), z });
    }
    profiles.push(ring);
  }
  if (profiles.length < 4) return overheadFailure("Fewer than four profiles met the surrounding surfaces.");

  for (let pass = 0; pass < LOBBY_LOFT_PARAMETERS.smoothPasses; pass += 1) {
    const next = profiles.map((ring) => ring.map((point) => ({ ...point })));
    for (let station = 1; station < profiles.length - 1; station += 1) {
      for (let sample = 2; sample < count - 2; sample += 1) {
        const current = profiles[station][sample];
        const around = [
          profiles[station - 1][sample],
          profiles[station + 1][sample],
          profiles[station][sample - 1],
          profiles[station][sample + 1],
        ];
        next[station][sample] = {
          x: current.x * 0.48 + around.reduce((sum, point) => sum + point.x, 0) * 0.13,
          y: current.y * 0.42 + around.reduce((sum, point) => sum + point.y, 0) * 0.145,
          z: current.z * 0.48 + around.reduce((sum, point) => sum + point.z, 0) * 0.13,
        };
      }
    }
    for (let station = 0; station < profiles.length; station += 1) profiles[station] = next[station];
  }

  const ruled = openSectionLoft(profiles);
  const nu = count - 1;
  const nv = profiles.length - 1;
  const cage = new Float32Array(count * profiles.length * 3);
  profiles.forEach((ring, station) => {
    ring.forEach((point, sample) => {
      const offset = (station * count + sample) * 3;
      cage[offset] = point.x;
      cage[offset + 1] = point.y;
      cage[offset + 2] = point.z;
    });
  });
  const solved = solveLimit({ nu, nv, positions: cage }, cage);
  const grid: GridMesh = { nu, nv, positions: solved.positions };
  const divided = subdivideGrid(grid, LOBBY_LOFT_PARAMETERS.subdivisionLevel);
  let rimDrift = 0;
  let rimCount = 0;
  let below = 0;
  let yMin = Infinity;
  let yMax = -Infinity;
  const drop = new Float32Array(divided.positions.length / 3);
  for (let index = 0; index < drop.length; index += 1) {
    const x = divided.positions[index * 3];
    const y = divided.positions[index * 3 + 1];
    const z = divided.positions[index * 3 + 2];
    const found = nearest(x, z, 6);
    const overPocket = input.pockets.some((pocket) => inside(pocket.ring, x, z));
    if (found && found.distance < 3) {
      rimDrift += Math.hypot(found.sample.x - x, found.sample.y - y, found.sample.z - z);
      rimCount += 1;
      drop[index] = 0;
    } else {
      drop[index] = overPocket ? Math.min(LOBBY_LOFT_PARAMETERS.thicknessFt, Math.max(0, y - LOBBY_LOFT_PARAMETERS.clearanceFt - 0.3)) : LOBBY_LOFT_PARAMETERS.thicknessFt;
    }
    let placed = divided.positions[index * 3 + 1];
    const snapped = found && found.distance < 2.4 && Math.hypot(found.sample.x - x, found.sample.y - y, found.sample.z - z) < 1.6;
    if (!snapped && placed < LOBBY_LOFT_PARAMETERS.clearanceFt) {
      placed = LOBBY_LOFT_PARAMETERS.clearanceFt;
      divided.positions[index * 3 + 1] = placed;
      if (overPocket) below += 1;
    }
    yMin = Math.min(yMin, placed);
    yMax = Math.max(yMax, placed);
  }
  const shell = thicken(divided.positions, divided.indices, drop);
  return {
    status: "ready",
    reason: "",
    profiles,
    ruled,
    overhead: shell,
    stations: profiles.length,
    sampleCount: count,
    yMin,
    yMax,
    rimDriftFt: rimCount ? rimDrift / rimCount : 0,
    belowClearance: below,
    limitError: solved.error,
    limitReverted: solved.reverted,
  };
}
