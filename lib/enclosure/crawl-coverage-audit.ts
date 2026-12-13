/**
 * Coverage diagnostics for crawl SDF + growth centerlines.
 * Read-only relative to growth — observes, does not change agent rules.
 */

import {
  CENTERLINE_COMPONENT_COLORS,
  crawlGradient,
  isBridgeSample,
  projectOntoCrawl,
  sampleCluster,
  sampleClusterId,
  type CenterlineAudit,
  type CenterlineComponentReport,
  type CrawlField,
  type CrawlGrid,
} from "./crawl-sdf";
import { sampleCorridorId } from "./crawl-corridors";
import {
  COVERAGE_STALL_N,
  GROWTH_SAFETY_STEP_CAP,
  MAX_TIPS,
  stepGrowth,
  type GrowthAgent,
  type GrowthState,
} from "./growth";
import type { GrowthSeed } from "./substrate";

export type CrawlIsland = {
  id: number;
  voxelCount: number;
  clusterIds: number[];
  clusterLabels: string[];
  hasSeed: boolean;
  seedLabels: string[];
  centroid: { x: number; y: number; z: number };
};

export type EmptyClusterIslandReport = {
  id: number;
  label: string;
  crawlComponentId: number | null;
  crawlComponentHasSeed: boolean;
  seedLabelsOnComponent: string[];
};

export type CrawlSurfaceConnectivity = {
  componentCount: number;
  islands: CrawlIsland[];
  /** Per-voxel component id (1…N), 0 = outside crawl. */
  labels: Int32Array;
  emptyClusters: EmptyClusterIslandReport[];
};

export type HighDcMarker = {
  x: number;
  y: number;
  z: number;
  absDc: number;
  /** Cluster label, corridor name, or "bridge/unlabeled". */
  where: string;
};

export type GrowthStopReason =
  | "life-budget"
  | "tip-cap-drop"
  | "alive-false"
  | "global-step-budget"
  | "safety-step-cap"
  | "all-reachable-visited"
  | "coverage-stall"
  | "exhausted"
  | "linked";

export type GrowthBudgetReport = {
  seeds: {
    id: string;
    label: string;
    source: { x: number; y: number; z: number };
    placed: { x: number; y: number; z: number };
    crawlComponentId: number | null;
  }[];
  initialAgents: number;
  maxTips: number;
  lifeBudgetGen0: number;
  stepBudget: number;
  coverageStallN: number;
  stepsRun: number;
  finishReason: GrowthStopReason | "running";
  peakAgents: number;
  branchSuppressedByTipCap: number;
  tipCapDrops: number;
  weakGradientSteps: number;
  stuckSteps: number;
  visitedClusterCount: number;
  reachableClusterCount: number;
  stops: Record<"life-budget" | "tip-cap-drop" | "alive-false", number>;
  agentsAliveAtFinish: number;
  agentsAgeAtFinish: { id: number; seed: number; generation: number; age: number; life: number }[];
};

export type CorridorProposal = {
  fromIsland: number;
  toIsland: number;
  lengthFt: number;
  widthFt: number;
  /** Polyline xyz… through the void. */
  path: number[];
};

export type CoverageAuditReport = {
  bridgeR: number;
  crawlConnectivity: {
    componentCount: number;
    islands: Omit<CrawlIsland, "centroid"> & { centroid: CrawlIsland["centroid"] }[];
    emptyClusters: EmptyClusterIslandReport[];
  };
  centerlineEndpointComponents: number;
  centerlineProximityComponents: number;
  proximityComponents: CenterlineComponentReport[];
  highDc: { count: number; thresholdFt: number; markers: HighDcMarker[] };
  growth: GrowthBudgetReport;
  corridors: CorridorProposal[];
};

function worldOf(grid: CrawlGrid, index: number) {
  const x = index % grid.nx;
  const y = Math.floor(index / grid.nx) % grid.ny;
  const z = Math.floor(index / (grid.nx * grid.ny));
  return {
    x: grid.originX + (x + 0.5) * grid.cell,
    y: grid.originY + (y + 0.5) * grid.cell,
    z: grid.originZ + (z + 0.5) * grid.cell,
    ix: x,
    iy: y,
    iz: z,
  };
}

function indexOf(grid: CrawlGrid, x: number, y: number, z: number) {
  return (z * grid.ny + y) * grid.nx + x;
}

function sampleCrawlComponent(labels: Int32Array, grid: CrawlGrid, x: number, y: number, z: number) {
  const ix = Math.round((x - grid.originX) / grid.cell - 0.5);
  const iy = Math.round((y - grid.originY) / grid.cell - 0.5);
  const iz = Math.round((z - grid.originZ) / grid.cell - 0.5);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return 0;
  return labels[indexOf(grid, ix, iy, iz)] ?? 0;
}

/** 6-connected components of the crawl solid (dCrawl ≤ 0). */
export function labelCrawlSurfaceComponents(field: CrawlField): { labels: Int32Array; componentCount: number } {
  const { grid, dCrawl } = field;
  const { nx, ny, nz } = grid;
  const labels = new Int32Array(dCrawl.length);
  let componentCount = 0;
  const queue = new Int32Array(dCrawl.length);
  for (let seed = 0; seed < dCrawl.length; seed += 1) {
    if (dCrawl[seed] > 0 || labels[seed]) continue;
    componentCount += 1;
    let head = 0;
    let tail = 0;
    labels[seed] = componentCount;
    queue[tail++] = seed;
    while (head < tail) {
      const index = queue[head++];
      const x = index % nx;
      const y = Math.floor(index / nx) % ny;
      const z = Math.floor(index / (nx * ny));
      const tryPush = (next: number) => {
        if (dCrawl[next] > 0 || labels[next]) return;
        labels[next] = componentCount;
        queue[tail++] = next;
      };
      if (x > 0) tryPush(index - 1);
      if (x + 1 < nx) tryPush(index + 1);
      if (y > 0) tryPush(index - nx);
      if (y + 1 < ny) tryPush(index + nx);
      if (z > 0) tryPush(index - nx * ny);
      if (z + 1 < nz) tryPush(index + nx * ny);
    }
  }
  return { labels, componentCount };
}

export function crawlSurfaceConnectivity(
  field: CrawlField,
  seeds: readonly GrowthSeed[],
  emptyClusterIds: readonly number[],
): CrawlSurfaceConnectivity {
  const { labels, componentCount } = labelCrawlSurfaceComponents(field);
  const { grid, clusterIds, clusterLabels } = field;
  const voxelCounts = new Float64Array(componentCount + 1);
  const sumX = new Float64Array(componentCount + 1);
  const sumY = new Float64Array(componentCount + 1);
  const sumZ = new Float64Array(componentCount + 1);
  const clusterSets = Array.from({ length: componentCount + 1 }, () => new Set<number>());

  for (let index = 0; index < labels.length; index += 1) {
    const cid = labels[index];
    if (!cid) continue;
    voxelCounts[cid] += 1;
    const w = worldOf(grid, index);
    sumX[cid] += w.x;
    sumY[cid] += w.y;
    sumZ[cid] += w.z;
    const clusterId = clusterIds[index];
    if (clusterId > 0) clusterSets[cid].add(clusterId);
  }

  /** Cluster id → majority crawl component among its voxels. */
  const clusterToComponent = new Map<number, number>();
  const clusterVotes = new Map<number, Map<number, number>>();
  for (let index = 0; index < clusterIds.length; index += 1) {
    const clusterId = clusterIds[index];
    if (!clusterId) continue;
    const component = labels[index];
    if (!component) continue;
    const votes = clusterVotes.get(clusterId) ?? new Map<number, number>();
    votes.set(component, (votes.get(component) ?? 0) + 1);
    clusterVotes.set(clusterId, votes);
  }
  for (const [clusterId, votes] of clusterVotes) {
    let best = 0;
    let bestN = -1;
    for (const [component, n] of votes) {
      if (n > bestN) {
        bestN = n;
        best = component;
      }
    }
    clusterToComponent.set(clusterId, best);
  }

  const seedByComponent = new Map<number, string[]>();
  for (const seed of seeds) {
    const placed = projectOntoCrawl(field, { x: seed.point.x, y: seed.point.y, z: seed.point.z });
    let cid = sampleCrawlComponent(labels, grid, placed.x, placed.y, placed.z);
    if (!cid) {
      /** Walk a few cells toward the projected point if the voxel round misses the solid. */
      for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
        cid = sampleCrawlComponent(
          labels,
          grid,
          placed.x + dx * grid.cell,
          placed.y + dy * grid.cell,
          placed.z + dz * grid.cell,
        );
        if (cid) break;
      }
    }
    if (!cid) continue;
    const list = seedByComponent.get(cid) ?? [];
    list.push(seed.label);
    seedByComponent.set(cid, list);
  }

  const islands: CrawlIsland[] = [];
  for (let id = 1; id <= componentCount; id += 1) {
    const n = voxelCounts[id] || 1;
    const ids = [...clusterSets[id]].sort((a, b) => a - b);
    const seedLabels = seedByComponent.get(id) ?? [];
    islands.push({
      id,
      voxelCount: voxelCounts[id],
      clusterIds: ids,
      clusterLabels: ids.map((clusterId) => clusterLabels[clusterId - 1] ?? `cluster-${clusterId}`),
      hasSeed: seedLabels.length > 0,
      seedLabels,
      centroid: { x: sumX[id] / n, y: sumY[id] / n, z: sumZ[id] / n },
    });
  }

  const emptyClusters: EmptyClusterIslandReport[] = emptyClusterIds.map((id) => {
    const crawlComponentId = clusterToComponent.get(id) ?? null;
    const seedLabelsOnComponent = crawlComponentId ? (seedByComponent.get(crawlComponentId) ?? []) : [];
    return {
      id,
      label: clusterLabels[id - 1] ?? `cluster-${id}`,
      crawlComponentId,
      crawlComponentHasSeed: seedLabelsOnComponent.length > 0,
      seedLabelsOnComponent,
    };
  });

  return { componentCount, islands, labels, emptyClusters };
}

/**
 * Merge tubes when any sample of one lies within one voxel of any sample of another.
 */
export function centerlineProximityComponents(
  field: CrawlField,
  tubes: readonly { points: number[] }[],
): Pick<CenterlineAudit, "componentCount" | "components" | "tubeComponent"> {
  const { cell, originX, originY, originZ } = field.grid;
  const parent = tubes.map((_, index) => index);
  const find = (a: number): number => {
    let cur = a;
    while (parent[cur] !== cur) cur = parent[cur];
    let walk = a;
    while (walk !== cur) {
      const next = parent[walk];
      parent[walk] = cur;
      walk = next;
    }
    return cur;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  type Sample = { tubeIndex: number; x: number; y: number; z: number };
  const samples: Sample[] = [];
  const tubeClusterSets: number[][] = tubes.map(() => []);
  tubes.forEach((tube, tubeIndex) => {
    const pts = tube.points;
    const seen = new Set<number>();
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const x = pts[i];
      const y = pts[i + 1];
      const z = pts[i + 2];
      samples.push({ tubeIndex, x, y, z });
      if (isBridgeSample(field, x, y, z)) continue;
      const id = sampleClusterId(field, x, y, z);
      if (id > 0 && !seen.has(id)) {
        seen.add(id);
        tubeClusterSets[tubeIndex].push(id);
      }
    }
  });

  const buckets = new Map<string, Sample[]>();
  const keyOf = (x: number, y: number, z: number) => {
    const ix = Math.floor((x - originX) / cell);
    const iy = Math.floor((y - originY) / cell);
    const iz = Math.floor((z - originZ) / cell);
    return `${ix},${iy},${iz}`;
  };
  for (const sample of samples) {
    const key = keyOf(sample.x, sample.y, sample.z);
    const list = buckets.get(key) ?? [];
    list.push(sample);
    buckets.set(key, list);
  }

  const cutoff = cell * 1.01;
  for (const sample of samples) {
    const ix = Math.floor((sample.x - originX) / cell);
    const iy = Math.floor((sample.y - originY) / cell);
    const iz = Math.floor((sample.z - originZ) / cell);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const neighbor = buckets.get(`${ix + dx},${iy + dy},${iz + dz}`);
          if (!neighbor) continue;
          for (const other of neighbor) {
            if (other.tubeIndex === sample.tubeIndex) continue;
            if (Math.hypot(sample.x - other.x, sample.y - other.y, sample.z - other.z) <= cutoff) {
              unite(sample.tubeIndex, other.tubeIndex);
            }
          }
        }
      }
    }
  }

  const groups = new Map<number, number[]>();
  tubes.forEach((tube, tubeIndex) => {
    if (tube.points.length < 3) return;
    const root = find(tubeIndex);
    const list = groups.get(root) ?? [];
    list.push(tubeIndex);
    groups.set(root, list);
  });

  const components: CenterlineComponentReport[] = [];
  const tubeComponent = tubes.map(() => -1);
  let componentId = 0;
  for (const tubeIndices of groups.values()) {
    const clusterIdSet = new Set<number>();
    for (const tubeIndex of tubeIndices) {
      for (const id of tubeClusterSets[tubeIndex]) clusterIdSet.add(id);
      tubeComponent[tubeIndex] = componentId;
    }
    const ids = [...clusterIdSet].sort((a, b) => a - b);
    components.push({
      id: componentId,
      color: CENTERLINE_COMPONENT_COLORS[componentId % CENTERLINE_COMPONENT_COLORS.length],
      tubeCount: tubeIndices.length,
      tubeIndices,
      clusterIds: ids,
      clusterLabels: ids.map((id) => field.clusterLabels[id - 1] ?? `cluster-${id}`),
    });
    componentId += 1;
  }

  return { componentCount: components.length, components, tubeComponent };
}

export function highDcMarkers(
  field: CrawlField,
  tubes: readonly { points: number[] }[],
  thresholdFt = 0.5,
): { count: number; markers: HighDcMarker[]; byWhere: Record<string, number> } {
  const markers: HighDcMarker[] = [];
  const byWhere: Record<string, number> = {};
  const corridorMeta = field.corridorsBaked ?? [];
  for (const tube of tubes) {
    const pts = tube.points;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const x = pts[i];
      const y = pts[i + 1];
      const z = pts[i + 2];
      if (isBridgeSample(field, x, y, z)) continue;
      const absDc = Math.abs(sampleCluster(field, x, y, z));
      if (absDc <= thresholdFt) continue;
      const corridorId = sampleCorridorId(field.corridorIds, field.grid, x, y, z);
      let where: string;
      if (corridorId > 0) {
        const meta = corridorMeta[corridorId - 1];
        where = meta
          ? `corridor ${meta.fromIsland}↔${meta.toIsland}`
          : `corridor #${corridorId}`;
      } else {
        const clusterId = sampleClusterId(field, x, y, z);
        where = clusterId > 0
          ? (field.clusterLabels[clusterId - 1] ?? `cluster-${clusterId}`)
          : "unlabeled";
      }
      markers.push({ x, y, z, absDc, where });
      byWhere[where] = (byWhere[where] ?? 0) + 1;
    }
  }
  return { count: markers.length, markers, byWhere };
}

const LIFE_GEN0 = 420;

/**
 * Observe existing growth exits without changing agent rules.
 * Call createGrowth first, then this while stepping.
 */
export function observeGrowthBudget(
  state: GrowthState,
  crawlLabels: Int32Array,
): GrowthBudgetReport {
  const crawl = state.crawl;
  const seeds = state.seeds.map((seed, seedIndex) => {
    const projected = crawl
      ? projectOntoCrawl(crawl, { x: seed.point.x, y: seed.point.y, z: seed.point.z })
      : { x: seed.point.x, y: seed.point.y, z: seed.point.z };
    const agent = state.agents.find((item) => item.seed === seedIndex && item.generation === 0);
    const at = agent ? { x: agent.px, y: agent.py, z: agent.pz } : projected;
    const cid = crawl && crawlLabels.length
      ? sampleCrawlComponent(crawlLabels, crawl.grid, at.x, at.y, at.z)
      : 0;
    return {
      id: seed.id,
      label: seed.label,
      source: { ...seed.source },
      placed: at,
      crawlComponentId: cid || null,
    };
  });

  const stops = { "life-budget": 0, "tip-cap-drop": 0, "alive-false": 0 };
  let branchSuppressedByTipCap = 0;
  let weakGradientSteps = 0;
  let stuckSteps = 0;
  let peakAgents = state.agents.length;
  const initialAgents = state.agents.length;
  while (!state.finished) {
    const before = new Map<number, GrowthAgent>();
    for (const agent of state.agents) before.set(agent.id, { ...agent });
    const tipsFull = state.agents.length >= MAX_TIPS;

    if (state.mode === "crawl-sdf" && state.crawl) {
      for (const agent of state.agents) {
        if (!agent.alive || agent.age >= agent.life) continue;
        const normal = crawlGradient(state.crawl, agent.px, agent.py, agent.pz);
        const against = agent.hx * normal.x + agent.hy * normal.y + agent.hz * normal.z;
        const hx = agent.hx - against * normal.x;
        const hy = agent.hy - against * normal.y;
        const hz = agent.hz - against * normal.z;
        if (Math.hypot(hx, hy, hz) < 1e-4) weakGradientSteps += 1;
      }
    }

    stepGrowth(state);
    peakAgents = Math.max(peakAgents, state.agents.length);
    if (tipsFull) branchSuppressedByTipCap += 1;

    const afterIds = new Set(state.agents.map((agent) => agent.id));
    for (const [id, prev] of before) {
      if (afterIds.has(id)) {
        const next = state.agents.find((agent) => agent.id === id);
        if (next) {
          const travel = Math.hypot(next.px - prev.px, next.py - prev.py, next.pz - prev.pz);
          if (travel < 1e-4) stuckSteps += 1;
        }
        continue;
      }
      if (!prev.alive) stops["alive-false"] += 1;
      else if (prev.age >= prev.life - 1) stops["life-budget"] += 1;
      else stops["tip-cap-drop"] += 1;
    }
  }

  const finishReason = (state.finishReason ?? (
    state.agents.length === 0 && state.step > 20
      ? "exhausted"
      : state.step >= state.safetyStepCap
        ? "safety-step-cap"
        : "linked"
  )) as GrowthBudgetReport["finishReason"];

  return {
    seeds,
    initialAgents,
    maxTips: MAX_TIPS,
    lifeBudgetGen0: LIFE_GEN0,
    stepBudget: state.safetyStepCap ?? GROWTH_SAFETY_STEP_CAP,
    coverageStallN: state.coverageStallN ?? COVERAGE_STALL_N,
    stepsRun: state.step,
    finishReason,
    peakAgents,
    branchSuppressedByTipCap,
    tipCapDrops: state.tipCapDrops ?? stops["tip-cap-drop"],
    weakGradientSteps,
    stuckSteps,
    visitedClusterCount: state.visitedClusterCount,
    reachableClusterCount: state.reachableClusterCount,
    stops,
    agentsAliveAtFinish: state.agents.length,
    agentsAgeAtFinish: state.agents.slice(0, 24).map((agent) => ({
      id: agent.id,
      seed: agent.seed,
      generation: agent.generation,
      age: agent.age,
      life: agent.life,
    })),
  };
}

/**
 * MST corridors through the void between crawl islands.
 * Walkable = void interior (dVoid ≤ 0). Corridor width is metadata (~BRIDGE_R);
 * paths are centerlines for the debug view — not applied to growth.
 */
export function proposeVoidCorridors(
  field: CrawlField,
  connectivity: CrawlSurfaceConnectivity,
  widthFt = field.bridgeR,
): CorridorProposal[] {
  const islands = connectivity.islands;
  if (islands.length <= 1) return [];
  const { grid, dVoid } = field;
  const { nx, ny, nz, cell } = grid;
  const labels = connectivity.labels;

  /** Multi-source BFS from each island into the void (and onto other islands). */
  type Edge = { a: number; b: number; lengthFt: number; path: number[] };
  const edges: Edge[] = [];

  for (let ai = 0; ai < islands.length; ai += 1) {
    const islandA = islands[ai].id;
    const dist = new Float32Array(dVoid.length);
    const prev = new Int32Array(dVoid.length);
    dist.fill(1e9);
    prev.fill(-1);
    const queue = new Int32Array(dVoid.length);
    let head = 0;
    let tail = 0;
    for (let index = 0; index < labels.length; index += 1) {
      if (labels[index] !== islandA) continue;
      dist[index] = 0;
      queue[tail++] = index;
    }
    const reached = new Map<number, number>();
    while (head < tail) {
      const index = queue[head++];
      const d = dist[index];
      const label = labels[index];
      if (label && label !== islandA && !reached.has(label)) {
        reached.set(label, index);
      }
      const x = index % nx;
      const y = Math.floor(index / nx) % ny;
      const z = Math.floor(index / (nx * ny));
      const tryPush = (next: number) => {
        /** Through void, or onto any crawl solid (to land on another island). */
        const onCrawl = labels[next] !== 0;
        const inVoid = dVoid[next] <= 0;
        if (!onCrawl && !inVoid) return;
        const nextD = d + cell;
        if (nextD + 1e-6 >= dist[next]) return;
        dist[next] = nextD;
        prev[next] = index;
        queue[tail++] = next;
      };
      if (x > 0) tryPush(index - 1);
      if (x + 1 < nx) tryPush(index + 1);
      if (y > 0) tryPush(index - nx);
      if (y + 1 < ny) tryPush(index + nx);
      if (z > 0) tryPush(index - nx * ny);
      if (z + 1 < nz) tryPush(index + nx * ny);
    }

    for (const [islandB, endIndex] of reached) {
      if (islandB <= islandA) continue;
      const pathIdx: number[] = [];
      let cur = endIndex;
      while (cur >= 0) {
        pathIdx.push(cur);
        if (dist[cur] === 0) break;
        cur = prev[cur];
      }
      pathIdx.reverse();
      const path: number[] = [];
      for (const index of pathIdx) {
        const w = worldOf(grid, index);
        path.push(w.x, w.y, w.z);
      }
      edges.push({
        a: islandA,
        b: islandB,
        lengthFt: dist[endIndex],
        path,
      });
    }
  }

  edges.sort((left, right) => left.lengthFt - right.lengthFt);
  const parent = new Map<number, number>();
  for (const island of islands) parent.set(island.id, island.id);
  const find = (id: number): number => {
    const p = parent.get(id) ?? id;
    if (p === id) return id;
    const root = find(p);
    parent.set(id, root);
    return root;
  };
  const corridors: CorridorProposal[] = [];
  for (const edge of edges) {
    const ra = find(edge.a);
    const rb = find(edge.b);
    if (ra === rb) continue;
    parent.set(rb, ra);
    corridors.push({
      fromIsland: edge.a,
      toIsland: edge.b,
      lengthFt: edge.lengthFt,
      widthFt,
      path: edge.path,
    });
    if (corridors.length >= islands.length - 1) break;
  }
  return corridors;
}
