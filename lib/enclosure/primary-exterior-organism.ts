/**
 * Primary enclosure organism — three interconnected behaviors:
 * 1. Surface growth on exposed cluster exteriors (flush deposit / smooth)
 * 2. Free-space growth between clusters (never into interiors)
 * 3. Membrane formation — widen / merge into one continuous porous enclosure
 *
 * Habitable void is not a growth substrate or geometric constraint.
 * Independent of the locked primary-enclosure.ts offset membrane.
 */

import { depositClusterExterior, type ClusterMesh, type DepositedCluster } from "./cluster-deposit";
import {
  attractorsFromExterior,
  buildOrganismMembrane,
  buildSolidOccupancy,
  createFreeSpaceGrowth,
  freeSpaceFinished,
  stepFreeSpaceGrowth,
  type FreeSpaceGrowth,
  type OrganismMembrane,
  type SolidOccupancy,
} from "./free-space-membrane";
import {
  SOLID_SUPPORT_SPAN,
  createGrowth,
  stepGrowth,
  type GrowthSnapshot,
  type GrowthState,
} from "./growth";
import type { ExteriorSurface, GrowthSeed } from "./substrate";

const BRIDGE_FT = 32;
/** Keep crawling until nearly all exterior solid faces are covered. */
const MIN_SOLID_COVER = 0.92;

export type ExteriorOrganismPack = {
  surface: ExteriorSurface;
  seeds: GrowthSeed[];
  /** 0 on crawlable exterior solid, 1 elsewhere. */
  span: Float32Array;
};

export type PrimaryOrganismState = {
  growth: GrowthState;
  free: FreeSpaceGrowth;
  occupancy: SolidOccupancy | null;
};

export type PrimaryExteriorResult = {
  clusters: DepositedCluster[];
  membrane: OrganismMembrane | null;
  summary: string;
};

/**
 * Exterior crawl pack: solid-backed faces keep graph edges;
 * short exterior bridges connect nearby outer shells across open gaps.
 * Void-span faces are disconnected from the surface crawl graph.
 */
export function prepareExteriorOrganism(
  surface: ExteriorSurface,
  seeds: readonly GrowthSeed[],
  span: Float32Array,
): ExteriorOrganismPack {
  const exteriorSpan = new Float32Array(surface.faceCount);
  for (let face = 0; face < surface.faceCount; face += 1) {
    exteriorSpan[face] = (span[face] ?? 1) < SOLID_SUPPORT_SPAN ? 0 : 1;
  }

  const neighbors = Int32Array.from(surface.neighbors);
  for (let face = 0; face < surface.faceCount; face += 1) {
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const next = neighbors[base + slot];
      if (next < 0) continue;
      if (exteriorSpan[face] >= 1 || exteriorSpan[next] >= 1) {
        neighbors[base + slot] = -1;
      }
    }
  }

  addExteriorBridges(surface, exteriorSpan, neighbors);

  const remapped: ExteriorSurface = {
    ...surface,
    neighbors,
  };

  const lobbySeeds = seeds.slice(0, 3);
  const exteriorSeeds = lobbySeeds.map((seed) => {
    if (exteriorSpan[seed.face] < 1) return seed;
    const nearest = nearestExteriorFace(surface, exteriorSpan, seed.face);
    return nearest >= 0 ? { ...seed, face: nearest } : seed;
  });

  return { surface: remapped, seeds: exteriorSeeds, span: exteriorSpan };
}

export function createExteriorGrowth(pack: ExteriorOrganismPack, openness?: Float32Array) {
  return createGrowth(pack.surface, pack.seeds, openness, pack.span, { mode: "graph" });
}

/**
 * Full primary organism: surface crawl + free-space branches from the three lobby seeds.
 */
export function createPrimaryOrganism(
  pack: ExteriorOrganismPack,
  solids: readonly ClusterMesh[],
  openness?: Float32Array,
): PrimaryOrganismState {
  const growth = createExteriorGrowth(pack, openness);
  const occupancy = buildSolidOccupancy(solids);
  const attractors = attractorsFromExterior(pack.surface, pack.span);
  const free = createFreeSpaceGrowth(pack.seeds, attractors);
  return { growth, free, occupancy };
}

export function stepPrimaryOrganism(state: PrimaryOrganismState): GrowthSnapshot {
  const cover = solidExteriorCover(state.growth);
  const needMoreSurface = cover < MIN_SOLID_COVER && state.growth.step < 900;
  /**
   * Clear premature finish before stepping — growth.ts returns early when finished,
   * which would leave whole clusters uncoated.
   */
  if (state.growth.finished && needMoreSurface) {
    state.growth.finished = false;
    reseedExteriorTips(state.growth);
  }
  let snap = stepGrowth(state.growth);
  /** Stall recovery only while exterior coverage is still incomplete. */
  if (!state.growth.finished && needMoreSurface && state.growth.stall >= 5) {
    reseedExteriorTips(state.growth);
    snap = stepGrowth(state.growth);
  }
  if (state.growth.finished && solidExteriorCover(state.growth) < MIN_SOLID_COVER && state.growth.step < 900) {
    state.growth.finished = false;
    reseedExteriorTips(state.growth);
    snap = stepGrowth(state.growth);
  }
  /** Once exterior is covered, allow the surface crawl to rest and finish. */
  if (!state.growth.finished && solidExteriorCover(state.growth) >= MIN_SOLID_COVER && state.growth.stall >= 12) {
    state.growth.finished = true;
  }
  stepFreeSpaceGrowth(state.free, state.occupancy);
  return {
    ...snap,
    finished: primaryOrganismFinished(state),
  };
}

export function stepExteriorGrowth(state: GrowthState): GrowthSnapshot {
  return stepGrowth(state);
}

export function primaryOrganismFinished(state: PrimaryOrganismState) {
  const surfaceDone = state.growth.finished && solidExteriorCover(state.growth) >= MIN_SOLID_COVER;
  const surfaceCapped = state.growth.step >= 900;
  return (surfaceDone || surfaceCapped) && freeSpaceFinished(state.free);
}

function solidExteriorCover(growth: GrowthState) {
  const { surface, covered, span } = growth;
  let total = 0;
  let hit = 0;
  for (let face = 0; face < surface.faceCount; face += 1) {
    if ((span[face] ?? 1) >= SOLID_SUPPORT_SPAN) continue;
    total += 1;
    if (covered[face]) hit += 1;
  }
  return total > 0 ? hit / total : 1;
}

/** Plant fresh tips on uncovered exterior faces that border the live organism. */
function reseedExteriorTips(growth: GrowthState) {
  const { surface, covered, span, agents } = growth;
  const frontier: number[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if ((span[face] ?? 1) >= SOLID_SUPPORT_SPAN) continue;
    if (covered[face]) continue;
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next >= 0 && covered[next]) {
        frontier.push(face);
        break;
      }
    }
  }
  if (frontier.length === 0) {
    /** Isolated uncovered pockets — seed from any uncovered exterior face. */
    for (let face = 0; face < surface.faceCount; face += 1) {
      if ((span[face] ?? 1) >= SOLID_SUPPORT_SPAN) continue;
      if (!covered[face]) frontier.push(face);
      if (frontier.length >= 48) break;
    }
  }
  const room = Math.max(0, 120 - agents.length);
  const stride = Math.max(1, Math.floor(frontier.length / Math.max(1, Math.min(36, room))));
  for (let index = 0; index < frontier.length && agents.length < 120; index += stride) {
    const face = frontier[index];
    const seed = (index % 3) as 0 | 1 | 2;
    agents.push({
      id: growth.nextId++,
      seed,
      face,
      prevFace: face,
      prefer: -1,
      hx: 0,
      hy: 1,
      hz: 0,
      alive: true,
      generation: 0,
      age: 0,
      life: 360,
      tube: -1,
      flankL: -1,
      flankR: -1,
    });
    if (!covered[face]) {
      covered[face] = 1;
      growth.lineage[face] |= 1 << seed;
      growth.deposit[face] = Math.max(growth.deposit[face], 1.1);
      growth.coveredAt[face] = growth.step;
      growth.coveredArea += surface.areas[face];
    }
  }
  growth.stall = 0;
}

/** Progressive membrane while Play advances — surface + free-space together. */
export function previewPrimaryMembrane(state: PrimaryOrganismState): OrganismMembrane | null {
  if (state.growth.step < 4 && state.free.step < 4) return null;
  return buildOrganismMembrane(state.growth, state.free, state.occupancy);
}

/**
 * Final primary enclosure: flush cluster exterior deposits + continuous free-space membrane.
 */
export function synthesizePrimaryExterior(
  solids: readonly ClusterMesh[],
  growth: GrowthState,
  voidMesh: { positions: Float32Array; indices: Uint32Array } | null,
  free?: FreeSpaceGrowth | null,
  occupancy?: SolidOccupancy | null,
): PrimaryExteriorResult {
  const clusters: DepositedCluster[] = [];
  let failed = 0;
  for (const solid of solids) {
    const built = depositClusterExterior(
      solid,
      growth.surface,
      growth.span,
      growth.covered,
      growth.deposit,
      voidMesh,
    );
    if (built) clusters.push(built);
    else failed += 1;
  }

  const occ = occupancy ?? buildSolidOccupancy(solids);
  const freeState = free ?? createFreeSpaceGrowth(growth.seeds, attractorsFromExterior(growth.surface, growth.span));
  if (!free) {
    /** If free-space was not stepped live, advance it to completion for a full building membrane. */
    let guard = 0;
    while (!freeSpaceFinished(freeState) && guard < 420) {
      stepFreeSpaceGrowth(freeState, occ);
      guard += 1;
    }
  }
  const membrane = buildOrganismMembrane(growth, freeState, occ);

  const parts: string[] = [];
  parts.push(`Surface deposit on ${clusters.length} clusters`);
  if (failed) parts.push(`${failed} skipped`);
  if (membrane) {
    parts.push(
      `free-space membrane ${Math.round(membrane.positions.length / 3)} verts · ${freeState.paths.length} spans`,
    );
  } else {
    parts.push("membrane pending");
  }
  return {
    clusters,
    membrane,
    summary: parts.join(" · "),
  };
}

function addExteriorBridges(
  surface: ExteriorSurface,
  exteriorSpan: Float32Array,
  neighbors: Int32Array,
) {
  const solidFaces: number[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (exteriorSpan[face] < 1) solidFaces.push(face);
  }
  const cell = 12;
  const buckets = new Map<string, number[]>();
  for (const face of solidFaces) {
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}:${Math.floor(z / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(face);
  }

  /** Pass 1 — local exterior bridges wherever a free neighbor slot exists. */
  for (const face of solidFaces) {
    linkNearestNeighbor(surface, neighbors, buckets, cell, face, BRIDGE_FT);
  }

  /**
   * Pass 2 — connect exterior components so the crawl can reach every cluster.
   * Keeps bridges local (≤ BRIDGE_FT); never invents long floating spans.
   */
  for (let round = 0; round < 64; round += 1) {
    const { parent, components } = exteriorComponents(solidFaces, neighbors);
    if (components.length <= 1) break;
    let linked = false;
    for (let i = 0; i < components.length; i += 1) {
      const aFaces = components[i];
      let bestOther = -1;
      let bestFace = -1;
      let bestPeer = -1;
      let bestD = BRIDGE_FT;
      for (const face of aFaces) {
        const x = surface.centers[face * 3];
        const y = surface.centers[face * 3 + 1];
        const z = surface.centers[face * 3 + 2];
        const ix = Math.floor(x / cell);
        const iy = Math.floor(y / cell);
        const iz = Math.floor(z / cell);
        for (let oz = -2; oz <= 2; oz += 1) {
          for (let oy = -2; oy <= 2; oy += 1) {
            for (let ox = -2; ox <= 2; ox += 1) {
              const list = buckets.get(`${ix + ox}:${iy + oy}:${iz + oz}`);
              if (!list) continue;
              for (const other of list) {
                if (findRoot(parent, other) === findRoot(parent, face)) continue;
                if (alreadyLinked(neighbors, face, other)) continue;
                const d = Math.hypot(
                  surface.centers[other * 3] - x,
                  surface.centers[other * 3 + 1] - y,
                  surface.centers[other * 3 + 2] - z,
                );
                if (d < 2.5 || d >= bestD) continue;
                bestD = d;
                bestFace = face;
                bestPeer = other;
                bestOther = findRoot(parent, other);
              }
            }
          }
        }
      }
      if (bestFace < 0 || bestPeer < 0 || bestOther < 0) continue;
      if (forceLink(neighbors, bestFace, bestPeer)) {
        linked = true;
        unionRoot(parent, bestFace, bestPeer);
      }
    }
    if (!linked) break;
  }
}

function linkNearestNeighbor(
  surface: ExteriorSurface,
  neighbors: Int32Array,
  buckets: Map<string, number[]>,
  cell: number,
  face: number,
  maxDist: number,
) {
  const base = face * 4;
  let free = -1;
  for (let slot = 0; slot < 4; slot += 1) {
    if (neighbors[base + slot] < 0) {
      free = slot;
      break;
    }
  }
  if (free < 0) return;
  const x = surface.centers[face * 3];
  const y = surface.centers[face * 3 + 1];
  const z = surface.centers[face * 3 + 2];
  const ix = Math.floor(x / cell);
  const iy = Math.floor(y / cell);
  const iz = Math.floor(z / cell);
  let best = -1;
  let bestD = maxDist;
  for (let oz = -1; oz <= 1; oz += 1) {
    for (let oy = -1; oy <= 1; oy += 1) {
      for (let ox = -1; ox <= 1; ox += 1) {
        const list = buckets.get(`${ix + ox}:${iy + oy}:${iz + oz}`);
        if (!list) continue;
        for (const other of list) {
          if (other === face) continue;
          if (alreadyLinked(neighbors, face, other)) continue;
          const dx = surface.centers[other * 3] - x;
          const dy = surface.centers[other * 3 + 1] - y;
          const dz = surface.centers[other * 3 + 2] - z;
          const d = Math.hypot(dx, dy, dz);
          if (d < 2.5 || d >= bestD) continue;
          const nAlign = (dx * (surface.normals[face * 3] ?? 0)
            + dy * (surface.normals[face * 3 + 1] ?? 0)
            + dz * (surface.normals[face * 3 + 2] ?? 0)) / (d || 1);
          if (nAlign < -0.45) continue;
          bestD = d;
          best = other;
        }
      }
    }
  }
  if (best < 0) return;
  neighbors[base + free] = best;
  const otherBase = best * 4;
  for (let slot = 0; slot < 4; slot += 1) {
    if (neighbors[otherBase + slot] < 0) {
      neighbors[otherBase + slot] = face;
      break;
    }
  }
}

/** Force a reciprocal link, freeing one slot if needed (prefer already-empty). */
function forceLink(neighbors: Int32Array, a: number, b: number) {
  if (alreadyLinked(neighbors, a, b)) return false;
  const slotA = freeOrStealSlot(neighbors, a);
  const slotB = freeOrStealSlot(neighbors, b);
  if (slotA < 0 || slotB < 0) return false;
  neighbors[a * 4 + slotA] = b;
  neighbors[b * 4 + slotB] = a;
  return true;
}

function freeOrStealSlot(neighbors: Int32Array, face: number) {
  const base = face * 4;
  for (let slot = 0; slot < 4; slot += 1) {
    if (neighbors[base + slot] < 0) return slot;
  }
  /** Steal the last slot — component linking needs a path more than a redundant local edge. */
  return 3;
}

function exteriorComponents(solidFaces: number[], neighbors: Int32Array) {
  const parent = new Int32Array(neighbors.length / 4).fill(-1);
  for (const face of solidFaces) parent[face] = face;
  for (const face of solidFaces) {
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const next = neighbors[base + slot];
      if (next < 0 || parent[next] < 0) continue;
      unionRoot(parent, face, next);
    }
  }
  const groups = new Map<number, number[]>();
  for (const face of solidFaces) {
    const root = findRoot(parent, face);
    let list = groups.get(root);
    if (!list) {
      list = [];
      groups.set(root, list);
    }
    list.push(face);
  }
  return { parent, components: [...groups.values()] };
}

function findRoot(parent: Int32Array, face: number) {
  let root = face;
  while (parent[root] !== root) root = parent[root];
  let at = face;
  while (at !== root) {
    const next = parent[at];
    parent[at] = root;
    at = next;
  }
  return root;
}

function unionRoot(parent: Int32Array, a: number, b: number) {
  const ra = findRoot(parent, a);
  const rb = findRoot(parent, b);
  if (ra !== rb) parent[rb] = ra;
}
function alreadyLinked(neighbors: Int32Array, a: number, b: number) {
  const base = a * 4;
  for (let slot = 0; slot < 4; slot += 1) {
    if (neighbors[base + slot] === b) return true;
  }
  return false;
}

function nearestExteriorFace(surface: ExteriorSurface, exteriorSpan: Float32Array, from: number) {
  const x = surface.centers[from * 3];
  const y = surface.centers[from * 3 + 1];
  const z = surface.centers[from * 3 + 2];
  let best = -1;
  let bestD = Infinity;
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (exteriorSpan[face] >= 1) continue;
    const d = Math.hypot(
      surface.centers[face * 3] - x,
      surface.centers[face * 3 + 1] - y,
      surface.centers[face * 3 + 2] - z,
    );
    if (d < bestD) {
      bestD = d;
      best = face;
    }
  }
  return best;
}
