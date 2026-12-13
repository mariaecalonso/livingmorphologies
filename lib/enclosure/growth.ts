import { labelCrawlFromField } from "./crawl-corridors";
import {
  centerlineAudit,
  crawlGradient,
  projectOntoCrawl,
  sampleClusterId,
  type CenterlineAudit,
  type CrawlField,
} from "./crawl-sdf";
import { enclosureOpenness } from "./program-openness";
import type { ExteriorSurface, GrowthSeed } from "./substrate";
import { surfaceArea } from "./substrate";

export const MAX_TIPS = 168;
const SLOTS = 4;
/** Crawl-SDF step length (feet) along the tangent. */
export const CRAWL_STEP_FT = 2.35;
/**
 * Stop when min tip geodesic-to-unvisited has not decreased for N steps.
 * Exposed for the enclosure toolbar / diagnose scripts.
 */
export const COVERAGE_STALL_N = 48;
/** Hard safety limit only — well above expected coverage finish. */
export const GROWTH_SAFETY_STEP_CAP = 2500;
/** Rebuild the geodesic attraction field at least this often (steps). */
export const GEODESIC_REBUILD_K = 8;
/** Min decrease (ft) in min tip geodesic that counts as progress. */
const GEO_PROGRESS_EPS_FT = 0.05;
/** Age refund (steps) when a tip reduces its geodesic-to-unvisited. */
const LIFE_REFILL_STEPS = 12;
/** Max respawn waves from centerlines toward leftover clusters. */
const MAX_RESPAWN_WAVES = 4;

export type GrowthFinishReason =
  | "all-reachable-visited"
  | "coverage-stall"
  | "safety-step-cap"
  | "exhausted"
  | "linked"
  | null;

/**
 * Default growth surface.
 * `"crawl-sdf"` — agents move on the crawl field and projectOntoCrawl every step.
 * `"graph"` — legacy extractOutermostSurface face walk (kept for fallback).
 */
export const GROWTH_SURFACE_MODE: "graph" | "crawl-sdf" = "crawl-sdf";

export type GrowthSurfaceMode = "graph" | "crawl-sdf";

export type GrowthAgent = {
  id: number;
  seed: 0 | 1 | 2;
  face: number;
  prevFace: number;
  prefer: number;
  hx: number;
  hy: number;
  hz: number;
  /** World position on the active growth surface (crawl SDF when mode is crawl-sdf). */
  px: number;
  py: number;
  pz: number;
  alive: boolean;
  generation: number;
  age: number;
  life: number;
  /** Active void tube, or -1 while the tip is on a solid. */
  tube: number;
  /** Wider void band, kept in step with the center vein. */
  flankL: number;
  flankR: number;
  /** Geodesic distance to nearest unvisited reachable cluster (ft). */
  geoDist: number;
  /** Recent geodesic improvement (higher = better progress). */
  geoProgress: number;
};

export type VoidTube = {
  radius: number;
  points: number[];
  normals: number[];
};

type TubeSprout = {
  tube: number;
  face: number;
  dir: { x: number; y: number; z: number };
  home: { x: number; y: number; z: number };
  age: number;
  life: number;
  forked: boolean;
};

export type GrowthState = {
  surface: ExteriorSurface;
  seeds: readonly GrowthSeed[];
  /** Active surface mode. Graph path remains available behind `"graph"`. */
  mode: GrowthSurfaceMode;
  /** Crawl SDF for projection; null on the legacy graph path. */
  crawl: CrawlField | null;
  covered: Uint8Array;
  lineage: Uint8Array;
  deposit: Float32Array;
  /** Program openness per face, before the roof rule. */
  openness: Float32Array;
  /** Steps from an agent tip. The sheet uses this to keep roof openings near real trails. */
  trail: Int16Array;
  coveredAt: Int32Array;
  agents: GrowthAgent[];
  step: number;
  coveredArea: number;
  totalArea: number;
  stall: number;
  cursor: number;
  pairs: [boolean, boolean, boolean];
  merged: boolean;
  reachableUncovered: number;
  finished: boolean;
  nextId: number;
  /** Display only. 0 sits on a cluster, 1 spans the void. */
  span: Float32Array;
  /** Branch centerlines (always recorded on crawl-sdf; void-span only on graph). */
  tubes: VoidTube[];
  /** Points where a tube can fuse into the same envelope. */
  joinPoints: number[];
  joinOwner: number[];
  joinCells: Map<string, number[]>;
  /** Side branches that lengthen with the crawl instead of appearing whole. */
  sprouts: TubeSprout[];
  /** Cluster-id → visited (crawl-sdf coverage drive). */
  clusterVisited: Uint8Array;
  /** Attraction strength while unvisited (decays to 0 on deposit). */
  clusterAttraction: Float32Array;
  clusterCentroids: { x: number; y: number; z: number }[];
  reachableClusterMask: Uint8Array;
  reachableClusterCount: number;
  visitedClusterCount: number;
  /** Steps since min tip geodesic last decreased. */
  coverageStall: number;
  coverageStallN: number;
  safetyStepCap: number;
  finishReason: GrowthFinishReason;
  tipCapDrops: number;
  /** Multi-source geodesic distance (ft) on crawl voxels → unvisited clusters. */
  geodesicField: Float32Array | null;
  geodesicDirty: boolean;
  geodesicBuiltAt: number;
  /** Best (lowest) min-tip geodesic seen recently — stall resets when this drops. */
  bestMinGeodesic: number;
  /** Respawn waves already fired toward leftover unvisited clusters. */
  respawnWaves: number;
};

export type GrowthSnapshot = {
  step: number;
  coverage: number;
  coveredArea: number;
  totalArea: number;
  /** Covered share of exterior faces sitting on a cluster solid. */
  solidCoverage: number;
  /** Covered share of exterior faces spanning the habitable void. */
  voidCoverage: number;
  merged: boolean;
  pairs: { publicPrivate: boolean; publicExperimental: boolean; privateExperimental: boolean };
  alive: number;
  reachableUncovered: number;
  finished: boolean;
  finishReason: GrowthFinishReason;
  visitedClusterCount: number;
  reachableClusterCount: number;
  coverageStall: number;
  tipCapDrops: number;
};

/**
 * Branching surface crawler.
 * Default mode (`crawl-sdf`) walks the crawl field and calls projectOntoCrawl
 * every step. Pass `{ mode: "graph" }` to keep the legacy face-graph path.
 */
export function createGrowth(
  surface: ExteriorSurface,
  seeds: readonly GrowthSeed[],
  openness?: Float32Array,
  span?: Float32Array,
  options?: {
    mode?: GrowthSurfaceMode;
    crawl?: CrawlField | null;
    coverageStallN?: number;
    safetyStepCap?: number;
  },
): GrowthState {
  if (seeds.length !== 3) throw new Error("Enclosure growth starts from the three lobby seeds.");
  const requested = options?.mode ?? GROWTH_SURFACE_MODE;
  const crawl = requested === "crawl-sdf" ? (options?.crawl ?? null) : null;
  /** Without a field, keep the legacy graph path instead of failing cold callers. */
  const mode: GrowthSurfaceMode = requested === "crawl-sdf" && crawl ? "crawl-sdf" : "graph";
  const coverage = initClusterCoverage(crawl, seeds);
  const state: GrowthState = {
    surface,
    seeds,
    mode,
    crawl,
    covered: new Uint8Array(surface.faceCount),
    lineage: new Uint8Array(surface.faceCount),
    deposit: new Float32Array(surface.faceCount),
    openness: openness && openness.length === surface.faceCount ? openness : new Float32Array(surface.faceCount).fill(0.45),
    trail: new Int16Array(surface.faceCount).fill(9999),
    coveredAt: new Int32Array(surface.faceCount).fill(-1),
    agents: [],
    step: 0,
    coveredArea: 0,
    totalArea: surfaceArea(surface),
    stall: 0,
    cursor: 0,
    pairs: [false, false, false],
    merged: false,
    reachableUncovered: surface.faceCount,
    finished: false,
    nextId: 1,
    span: span && span.length === surface.faceCount ? span : new Float32Array(surface.faceCount),
    tubes: [],
    joinPoints: [],
    joinOwner: [],
    joinCells: new Map(),
    sprouts: [],
    clusterVisited: coverage.visited,
    clusterAttraction: coverage.attraction,
    clusterCentroids: coverage.centroids,
    reachableClusterMask: coverage.reachable,
    reachableClusterCount: coverage.reachableCount,
    visitedClusterCount: 0,
    coverageStall: 0,
    coverageStallN: options?.coverageStallN ?? COVERAGE_STALL_N,
    safetyStepCap: options?.safetyStepCap ?? GROWTH_SAFETY_STEP_CAP,
    finishReason: null,
    tipCapDrops: 0,
    geodesicField: null,
    geodesicDirty: true,
    geodesicBuiltAt: -1,
    bestMinGeodesic: Number.POSITIVE_INFINITY,
    respawnWaves: 0,
  };
  seeds.forEach((seed, index) => {
    const origin = index as 0 | 1 | 2;
    visit(state, seed.face, 1 << origin, 1.4, true);
    const placed = crawl
      ? projectOntoCrawl(crawl, { x: seed.point.x, y: seed.point.y, z: seed.point.z })
      : { x: seed.point.x, y: seed.point.y, z: seed.point.z };
    noteClusterVisit(state, placed.x, placed.y, placed.z);
    const base = seed.face * SLOTS;
    let spawned = 0;
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next < 0) continue;
      const heading = direction(surface, seed.face, next) ?? { x: 0, y: 1, z: 0 };
      state.agents.push(tip(state, origin, next, seed.face, heading, 0, 420, placed));
      spawned += 1;
    }
    if (spawned === 0) {
      state.agents.push(tip(state, origin, seed.face, seed.face, { x: 0, y: 1, z: 0 }, 0, 420, placed));
    }
  });
  if (crawl) rebuildGeodesicField(state);
  for (const agent of state.agents) {
    agent.geoDist = sampleGeodesic(state, agent.px, agent.py, agent.pz);
  }
  refresh(state);
  return state;
}

export function stepGrowth(state: GrowthState): GrowthSnapshot {
  if (state.finished) return snapshot(state);
  if (state.mode === "crawl-sdf" && state.crawl) return stepGrowthCrawlSdf(state);
  return stepGrowthGraph(state);
}

function stepGrowthGraph(state: GrowthState): GrowthSnapshot {
  state.step += 1;
  const nextAgents: GrowthAgent[] = [];
  let fresh = 0;
  for (const agent of state.agents) {
    if (!agent.alive) continue;
    if (agent.age >= agent.life) continue;
    const choice = chooseStep(state, agent);
    if (!choice) continue;
    if (!state.covered[choice.face]) fresh += 1;
    const open = faceOpen(state, choice.face);
    const closed = 1 - open;
    const rate = (agent.generation === 0 ? 1 : agent.generation === 1 ? 0.72 : 0.42) * (0.62 + 1.25 * closed);
    const reinforce = state.deposit[choice.face] > 0.2 ? 0.35 + 0.7 * closed : 0;
    visit(state, choice.face, 1 << agent.seed, rate + reinforce, true);
    sheath(state, choice.face, agent, rate);
    agent.prevFace = agent.face;
    agent.face = choice.face;
    agent.hx = choice.heading.x;
    agent.hy = choice.heading.y;
    agent.hz = choice.heading.z;
    const at = facePoint(state, choice.face);
    agent.px = at[0];
    agent.py = at[1];
    agent.pz = at[2];
    agent.age += 1;
    recordTube(state, agent);
    nextAgents.push(agent);
    if (nextAgents.length >= MAX_TIPS) continue;
    const child = maybeBranch(state, agent);
    if (child) nextAgents.push(child);
  }
  state.agents = nextAgents.slice(0, MAX_TIPS);
  growSprouts(state);
  const closed = closeSheet(state);
  state.stall = fresh + closed < 8 ? state.stall + 1 : 0;
  const check = state.step % 6 === 0 || state.step >= 300;
  if (check) refresh(state);
  const regions = check ? regionSpread(state) : null;
  const linked = Boolean(
    regions
    && state.merged
    && state.step > 64
    && regions.closed > 0.9
    && regions.open > 0.5
    && regions.open + 0.08 < regions.closed
    && state.stall >= 6,
  );
  const exhausted = state.agents.length === 0 && state.step > 20 && state.stall >= 4;
  if (linked) {
    state.finished = true;
    state.finishReason = "linked";
  } else if (exhausted) {
    state.finished = true;
    state.finishReason = "exhausted";
  } else if (state.step >= state.safetyStepCap) {
    state.finished = true;
    state.finishReason = "safety-step-cap";
  }
  return snapshot(state);
}

/** Agents integrate on the crawl SDF; face coverage is sampled at the projected point. */
function stepGrowthCrawlSdf(state: GrowthState): GrowthSnapshot {
  const crawl = state.crawl!;
  state.step += 1;
  if (
    state.geodesicDirty
    || state.geodesicField == null
    || state.step - state.geodesicBuiltAt >= GEODESIC_REBUILD_K
  ) {
    rebuildGeodesicField(state);
  }
  const nextAgents: GrowthAgent[] = [];
  let fresh = 0;
  let minGeo = Number.POSITIVE_INFINITY;
  for (const agent of state.agents) {
    if (!agent.alive) continue;
    if (agent.age >= agent.life) continue;
    const normal = crawlGradient(crawl, agent.px, agent.py, agent.pz);
    let hx = agent.hx;
    let hy = agent.hy;
    let hz = agent.hz;
    const against = hx * normal.x + hy * normal.y + hz * normal.z;
    hx -= against * normal.x;
    hy -= against * normal.y;
    hz -= against * normal.z;
    const len = Math.hypot(hx, hy, hz);
    if (len < 1e-4) {
      const side = Math.abs(normal.y) < 0.9
        ? { x: normal.z, y: 0, z: -normal.x }
        : { x: 1, y: 0, z: 0 };
      const t = {
        x: normal.y * side.z - normal.z * side.y,
        y: normal.z * side.x - normal.x * side.z,
        z: normal.x * side.y - normal.y * side.x,
      };
      const tLen = Math.hypot(t.x, t.y, t.z) || 1;
      hx = t.x / tLen;
      hy = t.y / tLen;
      hz = t.z / tLen;
    } else {
      hx /= len;
      hy /= len;
      hz /= len;
    }
    /** Steer down the crawl-surface geodesic gradient (tangent to the surface). */
    const pull = geodesicPull(state, agent.px, agent.py, agent.pz, normal);
    if (pull) {
      hx = hx * 0.35 + pull.x * 0.65;
      hy = hy * 0.35 + pull.y * 0.65;
      hz = hz * 0.35 + pull.z * 0.65;
      const pullLen = Math.hypot(hx, hy, hz) || 1;
      hx /= pullLen;
      hy /= pullLen;
      hz /= pullLen;
    }
    const drifted = projectOntoCrawl(crawl, {
      x: agent.px + hx * CRAWL_STEP_FT,
      y: agent.py + hy * CRAWL_STEP_FT,
      z: agent.pz + hz * CRAWL_STEP_FT,
    });
    const face = nearestFace(state, drifted.x, drifted.y, drifted.z, agent.face);
    if (!state.covered[face]) fresh += 1;
    const open = faceOpen(state, face);
    const closed = 1 - open;
    const rate = (agent.generation === 0 ? 1 : agent.generation === 1 ? 0.72 : 0.42) * (0.62 + 1.25 * closed);
    const reinforce = state.deposit[face] > 0.2 ? 0.35 + 0.7 * closed : 0;
    visit(state, face, 1 << agent.seed, rate + reinforce, true);
    sheath(state, face, agent, rate);
    const dx = drifted.x - agent.px;
    const dy = drifted.y - agent.py;
    const dz = drifted.z - agent.pz;
    const travel = Math.hypot(dx, dy, dz);
    agent.prevFace = agent.face;
    agent.face = face;
    if (travel > 1e-4) {
      agent.hx = dx / travel;
      agent.hy = dy / travel;
      agent.hz = dz / travel;
    } else {
      agent.hx = hx;
      agent.hy = hy;
      agent.hz = hz;
    }
    agent.px = drifted.x;
    agent.py = drifted.y;
    agent.pz = drifted.z;
    const prevGeo = agent.geoDist;
    agent.geoDist = sampleGeodesic(state, agent.px, agent.py, agent.pz);
    const improved = Math.max(0, prevGeo - agent.geoDist);
    agent.geoProgress = agent.geoProgress * 0.65 + improved;
    /** Life refills when the tip closes geodesic distance to unvisited clusters. */
    if (improved >= GEO_PROGRESS_EPS_FT) {
      agent.age = Math.max(0, agent.age - LIFE_REFILL_STEPS);
    } else {
      agent.age += 1;
    }
    if (agent.geoDist < minGeo) minGeo = agent.geoDist;
    noteClusterVisit(state, agent.px, agent.py, agent.pz);
    recordTubeCrawl(state, agent, normal);
    nextAgents.push(agent);
    const child = maybeBranchCrawl(state, agent, crawl);
    if (child) nextAgents.push(child);
  }
  const beforeLen = nextAgents.length;
  state.agents = trimTipsByGeodesicProgress(nextAgents, MAX_TIPS);
  if (beforeLen > state.agents.length) state.tipCapDrops += beforeLen - state.agents.length;
  /** Sprouts stay graph-based for now; primary veins already sit on the crawl SDF. */
  growSprouts(state);
  const closedSheet = closeSheet(state);
  state.stall = fresh + closedSheet < 8 ? state.stall + 1 : 0;

  if (Number.isFinite(minGeo) && minGeo < state.bestMinGeodesic - GEO_PROGRESS_EPS_FT) {
    state.bestMinGeodesic = minGeo;
    state.coverageStall = 0;
  } else if (state.reachableClusterCount > state.visitedClusterCount) {
    state.coverageStall += 1;
  } else {
    state.coverageStall = 0;
  }

  const check = state.step % 6 === 0 || state.step >= 300;
  if (check) refresh(state);

  const leftover = state.reachableClusterCount > state.visitedClusterCount;
  const stalled = state.coverageStall >= state.coverageStallN && state.step > state.coverageStallN;
  const dead = state.agents.length === 0 && state.step > 20;

  if (state.reachableClusterCount > 0 && state.visitedClusterCount >= state.reachableClusterCount) {
    state.finished = true;
    state.finishReason = "all-reachable-visited";
  } else if (state.step >= state.safetyStepCap) {
    state.finished = true;
    state.finishReason = "safety-step-cap";
  } else if (leftover && (stalled || dead) && state.respawnWaves < MAX_RESPAWN_WAVES) {
    const spawned = respawnTipsTowardUnvisited(state);
    if (spawned > 0) {
      state.respawnWaves += 1;
      state.coverageStall = 0;
      state.bestMinGeodesic = Number.POSITIVE_INFINITY;
      state.geodesicDirty = true;
    } else if (stalled) {
      state.finished = true;
      state.finishReason = "coverage-stall";
    } else {
      state.finished = true;
      state.finishReason = "exhausted";
    }
  } else if (stalled) {
    state.finished = true;
    state.finishReason = "coverage-stall";
  } else if (dead) {
    state.finished = true;
    state.finishReason = "exhausted";
  }
  return snapshot(state);
}

/**
 * From the nearest existing centerline sample (by geodesic) to each unvisited
 * reachable cluster, spawn a tip that steers down the geodesic field.
 * No new lobby seeds.
 */
function respawnTipsTowardUnvisited(state: GrowthState) {
  const crawl = state.crawl;
  if (!crawl || !state.tubes.length) return 0;
  if (state.geodesicDirty || !state.geodesicField) rebuildGeodesicField(state);
  let spawned = 0;
  for (let clusterId = 1; clusterId < state.reachableClusterMask.length; clusterId += 1) {
    if (!state.reachableClusterMask[clusterId] || state.clusterVisited[clusterId]) continue;
    if (state.agents.length >= MAX_TIPS) break;
    let best: { x: number; y: number; z: number; geo: number; seed: 0 | 1 | 2 } | null = null;
    for (const tube of state.tubes) {
      const pts = tube.points;
      for (let i = 0; i + 2 < pts.length; i += 3) {
        const geo = sampleGeodesic(state, pts[i], pts[i + 1], pts[i + 2]);
        if (!best || geo < best.geo) {
          best = { x: pts[i], y: pts[i + 1], z: pts[i + 2], geo, seed: 0 };
        }
      }
    }
    if (!best || best.geo >= 1e8) continue;
    const normal = crawlGradient(crawl, best.x, best.y, best.z);
    const pull = geodesicPull(state, best.x, best.y, best.z, normal);
    const heading = pull ?? { x: 0, y: 1, z: 0 };
    const face = nearestFace(state, best.x, best.y, best.z, 0);
    const agent = tip(state, best.seed, face, face, heading, 0, 280, { x: best.x, y: best.y, z: best.z });
    agent.geoDist = best.geo;
    state.agents.push(agent);
    spawned += 1;
  }
  if (state.agents.length > MAX_TIPS) {
    const before = state.agents.length;
    state.agents = trimTipsByGeodesicProgress(state.agents, MAX_TIPS);
    state.tipCapDrops += Math.max(0, before - state.agents.length);
  }
  return spawned;
}

function initClusterCoverage(crawl: CrawlField | null, seeds: readonly GrowthSeed[]) {
  const empty = {
    visited: new Uint8Array(1),
    attraction: new Float32Array(1),
    centroids: [{ x: 0, y: 0, z: 0 }],
    reachable: new Uint8Array(1),
    reachableCount: 0,
  };
  if (!crawl) return empty;
  const n = crawl.clusterLabels.length;
  const visited = new Uint8Array(n + 1);
  const attraction = new Float32Array(n + 1);
  const reachable = new Uint8Array(n + 1);
  const sumX = new Float64Array(n + 1);
  const sumY = new Float64Array(n + 1);
  const sumZ = new Float64Array(n + 1);
  const count = new Float64Array(n + 1);
  const { labels } = labelCrawlFromField(crawl);
  const { grid, clusterIds } = crawl;
  for (let index = 0; index < clusterIds.length; index += 1) {
    const id = clusterIds[index];
    if (!id) continue;
    const x = index % grid.nx;
    const y = Math.floor(index / grid.nx) % grid.ny;
    const z = Math.floor(index / (grid.nx * grid.ny));
    sumX[id] += grid.originX + (x + 0.5) * grid.cell;
    sumY[id] += grid.originY + (y + 0.5) * grid.cell;
    sumZ[id] += grid.originZ + (z + 0.5) * grid.cell;
    count[id] += 1;
  }
  const centroids = Array.from({ length: n + 1 }, (_, id) => (
    count[id]
      ? { x: sumX[id] / count[id], y: sumY[id] / count[id], z: sumZ[id] / count[id] }
      : { x: 0, y: 0, z: 0 }
  ));

  const seedComponents = new Set<number>();
  for (const seed of seeds) {
    const placed = projectOntoCrawl(crawl, { x: seed.point.x, y: seed.point.y, z: seed.point.z });
    const ix = Math.round((placed.x - grid.originX) / grid.cell - 0.5);
    const iy = Math.round((placed.y - grid.originY) / grid.cell - 0.5);
    const iz = Math.round((placed.z - grid.originZ) / grid.cell - 0.5);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) continue;
    const component = labels[(iz * grid.ny + iy) * grid.nx + ix] ?? 0;
    if (component) seedComponents.add(component);
  }

  /** Cluster → majority crawl component. */
  const votes = new Map<number, Map<number, number>>();
  for (let index = 0; index < clusterIds.length; index += 1) {
    const id = clusterIds[index];
    const component = labels[index];
    if (!id || !component) continue;
    const map = votes.get(id) ?? new Map<number, number>();
    map.set(component, (map.get(component) ?? 0) + 1);
    votes.set(id, map);
  }
  let reachableCount = 0;
  for (let id = 1; id <= n; id += 1) {
    const map = votes.get(id);
    if (!map) continue;
    let best = 0;
    let bestN = -1;
    for (const [component, tally] of map) {
      if (tally > bestN) {
        bestN = tally;
        best = component;
      }
    }
    if (!seedComponents.has(best)) continue;
    reachable[id] = 1;
    attraction[id] = 1;
    reachableCount += 1;
  }
  return { visited, attraction, centroids, reachable, reachableCount };
}

function noteClusterVisit(state: GrowthState, x: number, y: number, z: number) {
  if (!state.crawl) return;
  const id = sampleClusterId(state.crawl, x, y, z);
  if (!id || !state.reachableClusterMask[id]) return;
  if (!state.clusterVisited[id]) {
    state.clusterVisited[id] = 1;
    state.visitedClusterCount += 1;
    state.geodesicDirty = true;
    state.clusterAttraction[id] = 0;
  } else {
    state.clusterAttraction[id] *= 0.35;
    if (state.clusterAttraction[id] < 0.02) state.clusterAttraction[id] = 0;
  }
}

/**
 * Multi-source BFS on crawl solid voxels from every unvisited reachable cluster.
 * Distance is in feet along the crawl volume (6-connected).
 */
function rebuildGeodesicField(state: GrowthState) {
  const crawl = state.crawl;
  if (!crawl) {
    state.geodesicField = null;
    state.geodesicDirty = false;
    state.geodesicBuiltAt = state.step;
    return;
  }
  const { grid, dCrawl, clusterIds } = crawl;
  const { nx, ny, nz, cell } = grid;
  const count = dCrawl.length;
  const field = state.geodesicField && state.geodesicField.length === count
    ? state.geodesicField
    : new Float32Array(count);
  field.fill(1e9);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  for (let index = 0; index < count; index += 1) {
    if (dCrawl[index] > 0) continue;
    const id = clusterIds[index];
    if (!id || !state.reachableClusterMask[id] || state.clusterVisited[id]) continue;
    field[index] = 0;
    queue[tail++] = index;
  }
  while (head < tail) {
    const index = queue[head++];
    const base = field[index] + cell;
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / (nx * ny));
    const tryPush = (next: number) => {
      if (dCrawl[next] > 0) return;
      if (base + 1e-6 >= field[next]) return;
      field[next] = base;
      queue[tail++] = next;
    };
    if (x > 0) tryPush(index - 1);
    if (x + 1 < nx) tryPush(index + 1);
    if (y > 0) tryPush(index - nx);
    if (y + 1 < ny) tryPush(index + nx);
    if (z > 0) tryPush(index - nx * ny);
    if (z + 1 < nz) tryPush(index + nx * ny);
  }
  state.geodesicField = field;
  state.geodesicDirty = false;
  state.geodesicBuiltAt = state.step;
  /** Field units changed — re-baseline stall against the new distances. */
  state.bestMinGeodesic = Number.POSITIVE_INFINITY;
}

function sampleGeodesic(state: GrowthState, x: number, y: number, z: number) {
  const field = state.geodesicField;
  const crawl = state.crawl;
  if (!field || !crawl) return 1e9;
  const { grid } = crawl;
  const ix = Math.round((x - grid.originX) / grid.cell - 0.5);
  const iy = Math.round((y - grid.originY) / grid.cell - 0.5);
  const iz = Math.round((z - grid.originZ) / grid.cell - 0.5);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return 1e9;
  return field[(iz * grid.ny + iy) * grid.nx + ix] ?? 1e9;
}

/** Unit direction of decreasing geodesic distance, projected into the surface tangent. */
function geodesicPull(
  state: GrowthState,
  px: number,
  py: number,
  pz: number,
  normal: { x: number; y: number; z: number },
) {
  const field = state.geodesicField;
  const crawl = state.crawl;
  if (!field || !crawl) return null;
  const e = crawl.grid.cell * 0.85;
  const gx = sampleGeodesic(state, px + e, py, pz) - sampleGeodesic(state, px - e, py, pz);
  const gy = sampleGeodesic(state, px, py + e, pz) - sampleGeodesic(state, px, py - e, pz);
  const gz = sampleGeodesic(state, px, py, pz + e) - sampleGeodesic(state, px, py, pz - e);
  /** Descend the field. */
  let dx = -gx;
  let dy = -gy;
  let dz = -gz;
  const against = dx * normal.x + dy * normal.y + dz * normal.z;
  dx -= against * normal.x;
  dy -= against * normal.y;
  dz -= against * normal.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return null;
  return { x: dx / len, y: dy / len, z: dz / len };
}

/**
 * Drop tips with the worst recent geodesic progress first.
 * Never drop the tip currently closest to an unvisited cluster.
 */
function trimTipsByGeodesicProgress(agents: GrowthAgent[], maxTips: number) {
  if (agents.length <= maxTips) return agents;
  let closestIndex = 0;
  for (let i = 1; i < agents.length; i += 1) {
    if (agents[i].geoDist < agents[closestIndex].geoDist) closestIndex = i;
  }
  const ranked = agents
    .map((agent, index) => ({ agent, index }))
    .filter((item) => item.index !== closestIndex)
    .sort((a, b) => {
      if (a.agent.geoProgress !== b.agent.geoProgress) return a.agent.geoProgress - b.agent.geoProgress;
      return b.agent.geoDist - a.agent.geoDist;
    });
  const dropCount = agents.length - maxTips;
  const dropSet = new Set<number>();
  for (let i = 0; i < ranked.length && dropSet.size < dropCount; i += 1) {
    dropSet.add(ranked[i].index);
  }
  return agents.filter((_, index) => !dropSet.has(index));
}

export function readGrowth(state: GrowthState) {
  return snapshot(state);
}

export function runGrowthToCover(
  surface: ExteriorSurface,
  seeds: readonly GrowthSeed[],
  openness?: Float32Array,
  span?: Float32Array,
  options?: { mode?: GrowthSurfaceMode; crawl?: CrawlField | null },
) {
  const state = createGrowth(surface, seeds, openness, span, options ?? { mode: "graph" });
  const maxSteps = 560;
  let snap = snapshot(state);
  for (let step = 0; step < maxSteps && !state.finished; step += 1) snap = stepGrowth(state);
  return { state, snapshot: snap };
}

/**
 * Jump to a finished crawl so display edits can land on a complete enclosure
 * without replaying generation. Marks every face covered.
 */
export function finishGrowthImmediate(state: GrowthState): GrowthSnapshot {
  if (state.finished) return snapshot(state);
  state.finishReason = state.finishReason ?? "all-reachable-visited";
  for (let face = 0; face < state.surface.faceCount; face += 1) {
    if (state.covered[face]) continue;
    const origin = face % 3;
    visit(state, face, 1 << origin, 1, true);
  }
  state.agents = [];
  state.finished = true;
  state.step = Math.max(state.step, 1);
  refresh(state);
  return snapshot(state);
}

function chooseStep(state: GrowthState, agent: GrowthAgent) {
  const { surface } = state;
  const base = agent.face * SLOTS;
  let forward = 0;
  const options: { face: number; align: number; heading: { x: number; y: number; z: number } }[] = [];
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = surface.neighbors[base + slot];
    if (next < 0 || next === agent.prevFace) continue;
    const heading = direction(surface, agent.face, next);
    if (!heading) continue;
    const align = heading.x * agent.hx + heading.y * agent.hy + heading.z * agent.hz;
    if (align > 0.12) forward += 1;
    options.push({ face: next, align, heading });
  }
  let best: { face: number; heading: { x: number; y: number; z: number } } | null = null;
  let bestScore = -Infinity;
  const turning = forward === 0;
  for (const option of options) {
    if (!turning && option.align < 0.05) continue;
    const open = faceOpen(state, option.face);
    let score = option.align * (turning ? 1.35 : 1.7);
    if (!state.covered[option.face] && option.align > -0.05) {
      score += open < 0.3 ? 3.2 : open < 0.62 ? 1.55 : 0.7;
    }
    if ((state.surface.normals[option.face * 3 + 1] ?? 0) > 0.62 && !state.covered[option.face]) score += 0.45;
    const other = state.lineage[option.face] & ~(1 << agent.seed);
    if (other) score += 1.15;
    if (state.deposit[option.face] > 0.15 && state.deposit[option.face] < 2.6 && open > 0.45) score += 0.3;
    if (state.deposit[option.face] > 3.8 && open > 0.55) score -= 0.85;
    score += (hashUnit(state.step, agent.id, option.face) - 0.5) * 0.28;
    if (score > bestScore) {
      bestScore = score;
      best = { face: option.face, heading: option.heading };
    }
  }
  return best;
}

function maybeBranch(state: GrowthState, agent: GrowthAgent) {
  const open = faceOpen(state, agent.face);
  if (agent.generation >= 2) return null;
  if (agent.generation === 1 && open < 0.34) return null;
  const period = open > 0.55 ? 4 : 9;
  if (agent.age < 8 || agent.age % period !== 0) return null;
  const chance = agent.generation === 0 ? 0.1 + 0.78 * open : 0.04 + 0.36 * open;
  if (hashUnit(state.step, agent.id, 17) > chance) return null;
  const { surface } = state;
  const base = agent.face * SLOTS;
  let best = -1;
  let bestAlign = 1;
  let heading = { x: agent.hx, y: agent.hy, z: agent.hz };
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = surface.neighbors[base + slot];
    if (next < 0 || next === agent.prevFace || state.covered[next]) continue;
    const dir = direction(surface, agent.face, next);
    if (!dir) continue;
    const align = dir.x * agent.hx + dir.y * agent.hy + dir.z * agent.hz;
    if (align > 0.55 || align < -0.35) continue;
    if (align < bestAlign) {
      bestAlign = align;
      best = next;
      heading = dir;
    }
  }
  if (best < 0) return null;
  const life = Math.max(16, Math.round((agent.generation === 0 ? 72 : 30) * (0.22 + 0.78 * open)));
  return tip(state, agent.seed, best, agent.face, heading, agent.generation + 1, life);
}

function sheath(state: GrowthState, face: number, agent: GrowthAgent, rate: number) {
  const open = faceOpen(state, face);
  const closed = 1 - open;
  const amount = rate * (0.5 + 1.05 * closed) * (agent.generation === 0 ? 1 : 0.7);
  paintSheath(state, face, agent, amount, true);
  if (closed < 0.32) {
    widen(state, face, agent, amount * 0.4);
    return;
  }
  const second = amount * (0.48 + 0.28 * closed);
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next < 0 || next === agent.prevFace) continue;
    const dir = direction(state.surface, face, next);
    if (!dir) continue;
    const align = dir.x * agent.hx + dir.y * agent.hy + dir.z * agent.hz;
    if (align < -0.2 || align >= 0.55) continue;
    paintSheath(state, next, agent, second, false);
    if (closed < 0.42) continue;
    const outer = next * SLOTS;
    for (let side = 0; side < SLOTS; side += 1) {
      const beyond = state.surface.neighbors[outer + side];
      if (beyond < 0 || beyond === face || beyond === agent.face) continue;
      const forward = direction(state.surface, agent.face, beyond);
      if (forward && forward.x * agent.hx + forward.y * agent.hy + forward.z * agent.hz >= 0.5) continue;
      visit(state, beyond, 1 << agent.seed, second * 0.55, false);
    }
  }
}

function widen(state: GrowthState, face: number, agent: GrowthAgent, amount: number) {
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next < 0 || next === agent.prevFace) continue;
    const dir = direction(state.surface, face, next);
    if (!dir) continue;
    const align = dir.x * agent.hx + dir.y * agent.hy + dir.z * agent.hz;
    if (align < -0.2 || align >= 0.55) continue;
    paintSheath(state, next, agent, amount, true);
  }
}

function paintSheath(state: GrowthState, face: number, agent: GrowthAgent, amount: number, skipForward: boolean) {
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next < 0 || next === agent.prevFace) continue;
    const dir = direction(state.surface, face, next);
    if (!dir) continue;
    const align = dir.x * agent.hx + dir.y * agent.hy + dir.z * agent.hz;
    if (align < -0.15) continue;
    if (skipForward && align >= 0.55) continue;
    visit(state, next, 1 << agent.seed, amount, false);
  }
}

function faceOpen(state: GrowthState, face: number) {
  return enclosureOpenness(state.openness[face] ?? 0.45, state.surface.normals[face * 3 + 1] ?? 0);
}

/** Closed programs and roofs grow outward into a sheet. Open walls keep a narrower gap. */
function closeSheet(state: GrowthState) {
  const { surface } = state;
  let workspace = 420;
  let gathering = 300;
  let lobby = 240;
  let roof = 400;
  let added = 0;
  const start = state.cursor % Math.max(1, surface.faceCount);
  /** Cap the scan so a dense mesh cannot stall a Play frame. */
  const scanLimit = Math.min(surface.faceCount, 1400);
  for (let index = 0; index < scanLimit; index += 1) {
    if (workspace <= 0 && gathering <= 0 && roof <= 0 && lobby <= 0) break;
    const face = (start + index) % surface.faceCount;
    if (!state.covered[face]) continue;
    const base = face * SLOTS;
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next < 0 || state.covered[next]) continue;
      const open = faceOpen(state, next);
      const up = surface.normals[next * 3 + 1] ?? 0;
      const onRoof = up > 0.62;
      if (onRoof) {
        if (roof <= 0) continue;
        const program = state.openness[next] ?? 0.45;
        const nearest = nearestTrail(state, next);
        if (program > 0.8 && nearest > 14) continue;
        visit(state, next, state.lineage[face], program > 0.8 ? 0.8 : 0.95, false);
        if (program > 0.8) state.trail[next] = Math.min(state.trail[next], nearest + 1);
        roof -= 1;
        added += 1;
        continue;
      }
      if (open < 0.42) {
        if (workspace <= 0) continue;
        visit(state, next, state.lineage[face], 0.7, false);
        workspace -= 1;
        added += 1;
        continue;
      }
      if (open < 0.76 && coveredNeighbors(state, next) >= 1) {
        if (gathering <= 0) continue;
        visit(state, next, state.lineage[face], 0.95, false);
        gathering -= 1;
        added += 1;
        continue;
      }
      if (coveredNeighbors(state, next) >= 2 && open < 0.9) {
        if (gathering <= 0) continue;
        visit(state, next, state.lineage[face], 0.85, false);
        gathering -= 1;
        added += 1;
        continue;
      }
      if (lobby > 0) {
        const nearest = nearestTrail(state, next);
        if (nearest <= 22 || coveredNeighbors(state, next) >= 3) {
          visit(state, next, state.lineage[face], 1.45, false);
          state.trail[next] = Math.min(state.trail[next], nearest + 1);
          lobby -= 1;
          added += 1;
        }
      }
    }
  }
  state.cursor = start + 409;
  return added;
}

function nearestTrail(state: GrowthState, face: number) {
  let best = state.trail[face] ?? 9999;
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next < 0 || !state.covered[next]) continue;
    if (state.trail[next] < best) best = state.trail[next];
  }
  return best;
}

function coveredNeighbors(state: GrowthState, face: number) {
  let count = 0;
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next >= 0 && state.covered[next]) count += 1;
  }
  return count;
}

function regionSpread(state: GrowthState) {
  let closedArea = 0;
  let closedCovered = 0;
  let openArea = 0;
  let openCovered = 0;
  for (let face = 0; face < state.surface.faceCount; face += 1) {
    const area = state.surface.areas[face];
    const open = faceOpen(state, face);
    if (open < 0.34) {
      closedArea += area;
      if (state.covered[face]) closedCovered += area;
    } else {
      openArea += area;
      if (state.covered[face]) openCovered += area;
    }
  }
  return {
    closed: closedArea > 0 ? closedCovered / closedArea : 1,
    open: openArea > 0 ? openCovered / openArea : 0,
  };
}

function visit(state: GrowthState, face: number, bits: number, amount: number, leading: boolean) {
  const next = state.lineage[face] | bits;
  state.lineage[face] = next;
  noteBits(state, next);
  if (!state.covered[face]) {
    state.covered[face] = 1;
    state.coveredArea += state.surface.areas[face];
  }
  if (leading) {
    state.coveredAt[face] = state.step;
    state.trail[face] = 0;
  } else if (state.coveredAt[face] < 0) state.coveredAt[face] = Math.max(0, state.step - 5);
  state.deposit[face] = Math.min(5, state.deposit[face] + amount);
}

function noteBits(state: GrowthState, bits: number) {
  if ((bits & 3) === 3) state.pairs[0] = true;
  if ((bits & 5) === 5) state.pairs[1] = true;
  if ((bits & 6) === 6) state.pairs[2] = true;
}

function tip(
  state: GrowthState,
  seed: 0 | 1 | 2,
  face: number,
  prevFace: number,
  heading: { x: number; y: number; z: number },
  generation: number,
  life: number,
  world?: { x: number; y: number; z: number },
): GrowthAgent {
  const id = state.nextId;
  state.nextId += 1;
  const at = world ?? (() => {
    const point = facePoint(state, face);
    return { x: point[0], y: point[1], z: point[2] };
  })();
  return {
    id,
    seed,
    face,
    prevFace,
    prefer: -1,
    hx: heading.x,
    hy: heading.y,
    hz: heading.z,
    px: at.x,
    py: at.y,
    pz: at.z,
    alive: true,
    generation,
    age: 0,
    life,
    tube: -1,
    flankL: -1,
    flankR: -1,
    geoDist: sampleGeodesic(state, at.x, at.y, at.z),
    geoProgress: 0,
  };
}

function nearestFace(state: GrowthState, x: number, y: number, z: number, hint: number) {
  let best = Math.max(0, Math.min(state.surface.faceCount - 1, hint));
  let bestDist = faceDistance(state, best, x, y, z);
  let current = best;
  for (let hop = 0; hop < 10; hop += 1) {
    const base = current * SLOTS;
    let stepped = false;
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const next = state.surface.neighbors[base + slot];
      if (next < 0) continue;
      const distance = faceDistance(state, next, x, y, z);
      if (distance + 0.02 < bestDist) {
        bestDist = distance;
        best = next;
        current = next;
        stepped = true;
      }
    }
    if (!stepped) break;
  }
  return best;
}

/** Always record centerlines on the crawl SDF (cluster + bridge). */
function recordTubeCrawl(
  state: GrowthState,
  agent: GrowthAgent,
  normal: { x: number; y: number; z: number },
) {
  if (agent.tube < 0 || !state.tubes[agent.tube]) {
    const radius = agent.generation === 0 ? VEIN_RADIUS : agent.generation === 1 ? 0.7 : TWIG_RADIUS;
    agent.tube = openTube(state, radius, [agent.px, agent.py, agent.pz], normal);
    agent.flankL = -1;
    agent.flankR = -1;
  }
  pushOnto(state, agent.tube, [agent.px, agent.py, agent.pz], normal);
}

function maybeBranchCrawl(state: GrowthState, agent: GrowthAgent, crawl: CrawlField) {
  const open = faceOpen(state, agent.face);
  if (agent.generation >= 2) return null;
  if (agent.generation === 1 && open < 0.34) return null;
  const period = open > 0.55 ? 4 : 9;
  if (agent.age < 8 || agent.age % period !== 0) return null;
  const chance = agent.generation === 0 ? 0.1 + 0.78 * open : 0.04 + 0.36 * open;
  if (hashUnit(state.step, agent.id, 17) > chance) return null;
  const normal = crawlGradient(crawl, agent.px, agent.py, agent.pz);
  const angle = (hashUnit(state.step, agent.id, 29) > 0.5 ? 1 : -1) * (0.7 + hashUnit(state.step, agent.id, 31) * 0.9);
  const heading = normalize(reject(rotateAround(normal, { x: agent.hx, y: agent.hy, z: agent.hz }, angle), normal));
  if (lengthOf(heading) < 0.2) return null;
  const life = Math.max(16, Math.round((agent.generation === 0 ? 72 : 30) * (0.22 + 0.78 * open)));
  return tip(
    state,
    agent.seed,
    agent.face,
    agent.face,
    heading,
    agent.generation + 1,
    life,
    { x: agent.px, y: agent.py, z: agent.pz },
  );
}

/** Origin-based bridge + |dC| percentiles + centerline connectivity. */
export function growthCenterlineClusterStats(state: GrowthState): CenterlineAudit {
  if (!state.crawl) {
    return {
      count: 0,
      bridgeCount: 0,
      max: 0,
      mean: 0,
      p95: 0,
      p99: 0,
      componentCount: 0,
      components: [],
      tubeComponent: state.tubes.map(() => -1),
      emptyClusters: [],
    };
  }
  return centerlineAudit(state.crawl, state.tubes);
}

const MAX_TUBES = 980;
const VEIN_RADIUS = 0.92;
const FORK_RADIUS = 0.58;
const TWIG_RADIUS = 0.36;

function recordTube(state: GrowthState, agent: GrowthAgent) {
  const across = (state.span[agent.face] ?? 0) > 0.55;
  if (!across) {
    if (agent.tube < 0) return;
    const landing = facePoint(state, agent.face);
    const landingNormal = unitNormal(state, agent.face);
    pushOnto(state, agent.tube, landing, landingNormal);
    if (agent.flankL >= 0) pushOnto(state, agent.flankL, landing, landingNormal);
    if (agent.flankR >= 0) pushOnto(state, agent.flankR, landing, landingNormal);
    agent.tube = -1;
    agent.flankL = -1;
    agent.flankR = -1;
    return;
  }
  if (agent.tube < 0 || !state.tubes[agent.tube]) {
    const radius = agent.generation === 0 ? VEIN_RADIUS : agent.generation === 1 ? 0.7 : TWIG_RADIUS;
    const opened = facePoint(state, agent.prevFace);
    const openedNormal = unitNormal(state, agent.prevFace);
    agent.tube = openTube(state, radius, opened, openedNormal);
    agent.flankL = openTube(state, radius * 0.82, opened, openedNormal);
    agent.flankR = openTube(state, radius * 0.82, opened, openedNormal);
  }
  const frame = stepAlong(state, agent.face, state.tubes[agent.tube].points, veinDrift(agent), agent.age);
  if (frame) {
    const normal = unitNormal(state, agent.face);
    const lane = radiusOf(state, agent.tube) * 1.15;
    pushOnto(state, agent.tube, frame.point, normal);
    pushOnto(state, agent.flankL, shift(frame.point, frame.side, lane), normal);
    pushOnto(state, agent.flankR, shift(frame.point, frame.side, -lane), normal);
  }
  if (agent.age > 2 && agent.age % 3 === 0 && hashUnit(state.step, agent.id, 41) > 0.08) {
    const origin = frame?.point ?? facePoint(state, agent.face);
    fork(state, agent.face, { x: agent.hx, y: agent.hy, z: agent.hz }, branchAngle(state, agent, state.step), origin, FORK_RADIUS, 15);
  }
}

function openTube(
  state: GrowthState,
  radius: number,
  origin: number[],
  normal: { x: number; y: number; z: number },
) {
  const index = state.tubes.length;
  state.tubes.push({ radius, points: [...origin], normals: [normal.x, normal.y, normal.z] });
  rememberTube(state, index, state.tubes[index].points);
  return index;
}

function radiusOf(state: GrowthState, index: number) {
  return state.tubes[index]?.radius ?? VEIN_RADIUS;
}

function shift(point: number[], side: { x: number; y: number; z: number }, amount: number) {
  return [point[0] + side.x * amount, point[1] + side.y * amount, point[2] + side.z * amount];
}

function branchAngle(state: GrowthState, agent: GrowthAgent, salt: number) {
  const unit = hashUnit(state.step + salt, agent.id, salt + 5);
  const span = unit < 0.5 ? [0.42, 1.15] : [1.95, 2.72];
  const along = hashUnit(state.step, agent.id, salt + 17);
  const magnitude = span[0] + along * (span[1] - span[0]);
  const sign = hashUnit(state.step, agent.id, salt + 91) > 0.5 ? 1 : -1;
  return magnitude * sign;
}

function veinDrift(agent: GrowthAgent) {
  const unit = hashUnit(0, agent.id, 4);
  const span = unit < 0.5 ? [0.48, 1.12] : [2.02, 2.66];
  const along = hashUnit(0, agent.id, 9);
  const sign = hashUnit(0, agent.id, 12) > 0.5 ? 1 : -1;
  return sign * (span[0] + along * (span[1] - span[0]));
}

function stepAlong(state: GrowthState, face: number, points: number[], angle: number, age: number) {
  const home = unitNormal(state, face);
  const center = facePoint(state, face);
  const last = points.length >= 3
    ? [points[points.length - 3], points[points.length - 2], points[points.length - 1]]
    : center;
  const heading = { x: center[0] - last[0], y: center[1] - last[1], z: center[2] - last[2] };
  const travel = lengthOf(heading) > 0.35 ? normalize(heading) : { x: 1, y: 0, z: 0 };
  const side = normalize(cross(home, travel));
  const wave = Math.sin(age * 0.58 + angle * 2.4) * 3.6 + Math.sin(age * 0.19 + angle) * 1.5;
  return {
    point: [
      center[0] + side.x * wave,
      center[1] + side.y * wave,
      center[2] + side.z * wave,
    ],
    side,
  };
}

function cross(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function fork(
  state: GrowthState,
  face: number,
  heading: { x: number; y: number; z: number },
  angle: number,
  origin: number[],
  radius: number,
  life: number,
) {
  if (state.tubes.length >= MAX_TUBES || state.sprouts.length >= 220) return;
  const home = unitNormal(state, face);
  let tangent = reject(heading, home);
  if (lengthOf(tangent) < 1e-4) tangent = reject({ x: 1, y: 0, z: 0 }, home);
  if (lengthOf(tangent) < 1e-4) tangent = { x: home.y, y: home.z, z: home.x };
  const dir = normalize(reject(rotateAround(home, normalize(tangent), angle), home));
  if (lengthOf(dir) < 0.2) return;
  const tube = state.tubes.length;
  state.tubes.push({ radius, points: [...origin], normals: [home.x, home.y, home.z] });
  rememberTube(state, tube, state.tubes[tube].points);
  state.sprouts.push({ tube, face, dir, home, age: 0, life, forked: false });
}

function growSprouts(state: GrowthState) {
  const alive: TubeSprout[] = [];
  for (const sprout of state.sprouts) {
    sprout.age += 1;
    const points = state.tubes[sprout.tube]?.points;
    if (!points || points.length < 3) continue;
    const last = [points[points.length - 3], points[points.length - 2], points[points.length - 1]];
    sprout.dir = bendTowardWeb(state, sprout, last);
    if (lengthOf(sprout.dir) < 0.2 || sprout.age > sprout.life) {
      const hit = nearestJoin(state, last, 6.5, sprout.tube);
      if (hit) pushOnto(state, sprout.tube, hit, sprout.home);
      continue;
    }
    const aim = [last[0] + sprout.dir.x * 2.8, last[1] + sprout.dir.y * 2.8, last[2] + sprout.dir.z * 2.8];
    const next = walkToward(state, sprout.face, aim[0], aim[1], aim[2], sprout.home);
    if (next < 0 || faceDistance(state, next, aim[0], aim[1], aim[2]) > 9) {
      const hit = nearestJoin(state, last, 6.5, sprout.tube);
      if (hit) pushOnto(state, sprout.tube, hit, sprout.home);
      continue;
    }
    const center = facePoint(state, next);
    const placed = cling(sprout.home, aim, center);
    const hit = sprout.age > 4 ? nearestJoin(state, placed, 4.2, sprout.tube) : null;
    if (hit) {
      pushOnto(state, sprout.tube, hit, sprout.home);
      continue;
    }
    if ((state.span[next] ?? 0) < 0.42 && sprout.age > 3) {
      pushOnto(state, sprout.tube, center, unitNormal(state, next));
      continue;
    }
    pushOnto(state, sprout.tube, placed, sprout.home);
    sprout.face = next;
    if (!sprout.forked && sprout.age === 6 && hashUnit(state.step, next, 13) > 0.22) {
      sprout.forked = true;
      const child = (hashUnit(state.step, next, 19) > 0.5 ? 1 : -1) * (1.05 + hashUnit(state.step, next, 23) * 0.55);
      fork(state, next, sprout.dir, child, placed, TWIG_RADIUS, 12);
    }
    alive.push(sprout);
  }
  state.sprouts = alive;
}

function bendTowardWeb(state: GrowthState, sprout: TubeSprout, last: number[]) {
  let dir = steerTowardSolid(state, sprout.face, sprout.dir);
  const hit = nearestJoin(state, last, 14, sprout.tube);
  if (hit) {
    const pull = normalize({ x: hit[0] - last[0], y: hit[1] - last[1], z: hit[2] - last[2] });
    if (pull.x * dir.x + pull.y * dir.y + pull.z * dir.z > 0.05) {
      dir = normalize({ x: dir.x * 0.84 + pull.x * 0.28, y: dir.y * 0.84 + pull.y * 0.28, z: dir.z * 0.84 + pull.z * 0.28 });
    }
  }
  const turn = (hashUnit(sprout.age, sprout.face, sprout.tube) - 0.5) * 0.62;
  return normalize(reject(rotateAround(sprout.home, dir, turn), sprout.home));
}

function cling(
  home: { x: number; y: number; z: number },
  aim: number[],
  center: number[],
) {
  const signed = (aim[0] - center[0]) * home.x + (aim[1] - center[1]) * home.y + (aim[2] - center[2]) * home.z;
  return [
    aim[0] - home.x * (signed - 0.5),
    aim[1] - home.y * (signed - 0.5),
    aim[2] - home.z * (signed - 0.5),
  ];
}

function pushOnto(
  state: GrowthState,
  index: number,
  point: number[],
  normal: { x: number; y: number; z: number },
) {
  const tube = state.tubes[index];
  if (!tube) return;
  const points = tube.points;
  if (points.length >= 3) {
    const dx = point[0] - points[points.length - 3];
    const dy = point[1] - points[points.length - 2];
    const dz = point[2] - points[points.length - 1];
    if (dx * dx + dy * dy + dz * dz < 1.2) return;
  }
  points.push(point[0], point[1], point[2]);
  tube.normals.push(normal.x, normal.y, normal.z);
  rememberPoint(state, index, point[0], point[1], point[2]);
}

function steerTowardSolid(
  state: GrowthState,
  face: number,
  dir: { x: number; y: number; z: number },
) {
  const span = state.span[face] ?? 1;
  let pullX = 0;
  let pullY = 0;
  let pullZ = 0;
  let found = false;
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next < 0) continue;
    if ((state.span[next] ?? 1) > span - 0.06) continue;
    const step = direction(state.surface, face, next);
    if (!step) continue;
    if (step.x * dir.x + step.y * dir.y + step.z * dir.z < 0.25) continue;
    pullX += step.x;
    pullY += step.y;
    pullZ += step.z;
    found = true;
  }
  if (!found) return dir;
  return normalize({ x: dir.x * 0.84 + pullX, y: dir.y * 0.84 + pullY, z: dir.z * 0.84 + pullZ });
}

function walkToward(
  state: GrowthState,
  face: number,
  x: number,
  y: number,
  z: number,
  home: { x: number; y: number; z: number },
) {
  let current = face;
  let best = faceDistance(state, face, x, y, z);
  for (let hop = 0; hop < 6; hop += 1) {
    const base = current * SLOTS;
    let step = -1;
    let stepDistance = best;
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const next = state.surface.neighbors[base + slot];
      if (next < 0) continue;
      const normal = unitNormal(state, next);
      if (normal.x * home.x + normal.y * home.y + normal.z * home.z < 0.55) continue;
      const distance = faceDistance(state, next, x, y, z);
      if (distance + 0.04 < stepDistance) {
        stepDistance = distance;
        step = next;
      }
    }
    if (step < 0) break;
    current = step;
    best = stepDistance;
  }
  return current;
}

function faceDistance(state: GrowthState, face: number, x: number, y: number, z: number) {
  const center = facePoint(state, face);
  return Math.hypot(center[0] - x, center[1] - y, center[2] - z);
}

function rememberTube(state: GrowthState, index: number, points: number[]) {
  for (let at = 0; at < points.length; at += 3) rememberPoint(state, index, points[at], points[at + 1], points[at + 2]);
}

function rememberPoint(state: GrowthState, index: number, x: number, y: number, z: number) {
  const id = state.joinOwner.length;
  state.joinPoints.push(x, y, z);
  state.joinOwner.push(index);
  const key = `${Math.floor(x / 8)}|${Math.floor(y / 8)}|${Math.floor(z / 8)}`;
  const list = state.joinCells.get(key);
  if (list) list.push(id);
  else state.joinCells.set(key, [id]);
}

function nearestJoin(state: GrowthState, point: number[], reach: number, ignore = -1) {
  const [x, y, z] = point;
  const cx = Math.floor(x / 8);
  const cy = Math.floor(y / 8);
  const cz = Math.floor(z / 8);
  let best = reach * reach;
  let found: number[] | null = null;
  for (let ix = -1; ix <= 1; ix += 1) {
    for (let iy = -1; iy <= 1; iy += 1) {
      for (let iz = -1; iz <= 1; iz += 1) {
        const list = state.joinCells.get(`${cx + ix}|${cy + iy}|${cz + iz}`);
        if (!list) continue;
        for (const id of list) {
          if (state.joinOwner[id] === ignore) continue;
          const px = state.joinPoints[id * 3];
          const py = state.joinPoints[id * 3 + 1];
          const pz = state.joinPoints[id * 3 + 2];
          const distance = (px - x) * (px - x) + (py - y) * (py - y) + (pz - z) * (pz - z);
          if (distance < best && distance > 0.16) {
            best = distance;
            found = [px, py, pz];
          }
        }
      }
    }
  }
  return found;
}

function unitNormal(state: GrowthState, face: number) {
  return normalize({
    x: state.surface.normals[face * 3] ?? 0,
    y: state.surface.normals[face * 3 + 1] ?? 0,
    z: state.surface.normals[face * 3 + 2] ?? 0,
  });
}

function reject(
  vector: { x: number; y: number; z: number },
  axis: { x: number; y: number; z: number },
) {
  const along = vector.x * axis.x + vector.y * axis.y + vector.z * axis.z;
  return { x: vector.x - axis.x * along, y: vector.y - axis.y * along, z: vector.z - axis.z * along };
}

function rotateAround(
  axis: { x: number; y: number; z: number },
  vector: { x: number; y: number; z: number },
  angle: number,
) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const along = axis.x * vector.x + axis.y * vector.y + axis.z * vector.z;
  const crossX = axis.y * vector.z - axis.z * vector.y;
  const crossY = axis.z * vector.x - axis.x * vector.z;
  const crossZ = axis.x * vector.y - axis.y * vector.x;
  return {
    x: vector.x * cosine + crossX * sine + axis.x * along * (1 - cosine),
    y: vector.y * cosine + crossY * sine + axis.y * along * (1 - cosine),
    z: vector.z * cosine + crossZ * sine + axis.z * along * (1 - cosine),
  };
}

function lengthOf(vector: { x: number; y: number; z: number }) {
  return Math.hypot(vector.x, vector.y, vector.z);
}

function normalize(vector: { x: number; y: number; z: number }) {
  const length = lengthOf(vector) || 1;
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

function facePoint(state: GrowthState, face: number) {
  return [
    state.surface.centers[face * 3] ?? 0,
    state.surface.centers[face * 3 + 1] ?? 0,
    state.surface.centers[face * 3 + 2] ?? 0,
  ];
}

function direction(surface: ExteriorSurface, from: number, to: number) {
  const x = surface.centers[to * 3] - surface.centers[from * 3];
  const y = surface.centers[to * 3 + 1] - surface.centers[from * 3 + 1];
  const z = surface.centers[to * 3 + 2] - surface.centers[from * 3 + 2];
  const length = Math.hypot(x, y, z);
  if (length < 1e-5) return null;
  return { x: x / length, y: y / length, z: z / length };
}

function hashUnit(step: number, id: number, salt: number) {
  let x = Math.imul(step + 1, 374761393) ^ Math.imul(id + 1, 668265263) ^ Math.imul(salt + 3, 1440671771);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function refresh(state: GrowthState) {
  const { surface, covered, lineage } = state;
  const seen = new Uint8Array(surface.faceCount);
  const queue = new Int32Array(surface.faceCount);
  let merged = false;
  for (let start = 0; start < surface.faceCount; start += 1) {
    if (!covered[start] || seen[start]) continue;
    let bits = 0;
    let head = 0;
    let tail = 0;
    seen[start] = 1;
    queue[tail] = start;
    tail += 1;
    while (head < tail) {
      const face = queue[head];
      head += 1;
      bits |= lineage[face];
      const base = face * SLOTS;
      for (let slot = 0; slot < SLOTS; slot += 1) {
        const next = surface.neighbors[base + slot];
        if (next < 0 || seen[next] || !covered[next]) continue;
        seen[next] = 1;
        queue[tail] = next;
        tail += 1;
      }
    }
    if ((bits & 7) === 7) merged = true;
  }
  let reachable = 0;
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (covered[face]) continue;
    const base = face * SLOTS;
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next >= 0 && covered[next]) {
        reachable += 1;
        break;
      }
    }
  }
  state.merged = merged;
  state.reachableUncovered = reachable;
}

/** Span below this is solid-supported. Span at or above it is void-supported. */
export const SOLID_SUPPORT_SPAN = 0.5;

function supportCoverage(state: GrowthState) {
  let solidArea = 0;
  let solidCovered = 0;
  let voidArea = 0;
  let voidCovered = 0;
  for (let face = 0; face < state.surface.faceCount; face += 1) {
    const area = state.surface.areas[face];
    const onSolid = (state.span[face] ?? 0) < SOLID_SUPPORT_SPAN;
    if (onSolid) {
      solidArea += area;
      if (state.covered[face]) solidCovered += area;
    } else {
      voidArea += area;
      if (state.covered[face]) voidCovered += area;
    }
  }
  return {
    solidCoverage: solidArea > 0 ? (solidCovered / solidArea) * 100 : 0,
    voidCoverage: voidArea > 0 ? (voidCovered / voidArea) * 100 : 0,
  };
}

function snapshot(state: GrowthState): GrowthSnapshot {
  const coverage = state.totalArea > 0 ? (state.coveredArea / state.totalArea) * 100 : 0;
  const support = supportCoverage(state);
  let alive = 0;
  for (const agent of state.agents) if (agent.alive && agent.age < agent.life) alive += 1;
  return {
    step: state.step,
    coverage,
    coveredArea: state.coveredArea,
    totalArea: state.totalArea,
    solidCoverage: support.solidCoverage,
    voidCoverage: support.voidCoverage,
    merged: state.merged,
    pairs: {
      publicPrivate: state.pairs[0],
      publicExperimental: state.pairs[1],
      privateExperimental: state.pairs[2],
    },
    alive,
    reachableUncovered: state.reachableUncovered,
    finished: state.finished,
    finishReason: state.finishReason,
    visitedClusterCount: state.visitedClusterCount,
    reachableClusterCount: state.reachableClusterCount,
    coverageStall: state.coverageStall,
    tipCapDrops: state.tipCapDrops,
  };
}
