/**
 * Staged capsule graph build with input-keyed caches.
 * Preview skips the SDF mesh; final meshes the cached Murray graph.
 */

import {
  adaptiveTero,
  applyMurrayRadii,
  centerlineLengthOverlap,
  DEFAULT_PRUNE_L_FT,
  DEFAULT_TERO_ITERS,
  DEFAULT_TERO_MU,
  graphComponentCount,
  graphFromSkeleton,
  graphFromSnappedCenterlines,
  meshComponentCount,
  meshSparseCapsules,
  MIN_CAPSULE_VOXEL_FT,
  POLYLINE_SNAP_FT,
  rasterizeTrailMap,
  skeletonizeSparse,
  TRAIL_CELL_FT,
  voxelComponentCount,
  type ConsolidateOptions,
} from "./centerline-consolidate";
import { pruneDeadEnds, type TubeLine } from "./centerline-network";
import { centerlineProximityComponents } from "./crawl-coverage-audit";
import type { CrawlField } from "./crawl-sdf";
import { R_MAX_FT, R_MIN_FT, type NetworkGraph, type NetworkMesh } from "./network-sdf-mesh";

export type CapsuleBuildMode = "preview" | "final";

export type CapsuleStageTiming = {
  name: string;
  ms: number;
  cached: boolean;
};

export type CapsuleStageResult = {
  length: ReturnType<typeof centerlineLengthOverlap>;
  graph: NetworkGraph;
  mesh: NetworkMesh | null;
  voxelSizeFt: number;
  requestedVoxelSizeFt: number;
  voxelCapped: boolean;
  warning: string | null;
  activeVoxels: number;
  triangleCount: number;
  meshBuildMs: number;
  graphComponents: number;
  meshComponents: number;
  centerlineComponents: number;
  trailComponents: number;
  graphSource: "skeleton" | "polyline";
  trailCellFt: number;
  afterSkeleton: { nodes: number; edges: number };
  afterPrune: { nodes: number; edges: number; removedEdges: number };
  afterTero: { nodes: number; edges: number; removedByD: number; belowThreshold: number; mu: number; iters: number };
  stages: CapsuleStageTiming[];
  reran: string[];
};

type GraphStage = {
  length: ReturnType<typeof centerlineLengthOverlap>;
  graph: NetworkGraph;
  centerlineComponents: number;
  trailComponents: number;
  graphSource: "skeleton" | "polyline";
  trailCellFt: number;
};

type PruneStage = {
  graph: NetworkGraph;
  removedEdges: number;
};

type TeroStage = {
  graph: NetworkGraph;
  removedByD: number;
  belowThreshold: number;
  mu: number;
  iters: number;
};

type MeshStage = {
  mesh: NetworkMesh;
  voxelSizeFt: number;
  requestedVoxelSizeFt: number;
  voxelCapped: boolean;
  warning: string | null;
  activeVoxels: number;
  triangleCount: number;
  buildMs: number;
  meshComponents: number;
};

const graphCache = new Map<string, GraphStage>();
const pruneCache = new Map<string, PruneStage>();
const teroCache = new Map<string, TeroStage>();
const radiiCache = new Map<string, NetworkGraph>();
const meshCache = new Map<string, MeshStage>();

function mixHash(hash: number, value: number) {
  return Math.imul(hash ^ (value | 0), 16777619) >>> 0;
}

export function tubesFingerprint(tubes: readonly TubeLine[]) {
  let hash = 2166136261;
  hash = mixHash(hash, tubes.length);
  for (const tube of tubes) {
    const pts = tube.points;
    hash = mixHash(hash, pts.length);
    if (!pts.length) continue;
    hash = mixHash(hash, Math.round(pts[0] * 100));
    hash = mixHash(hash, Math.round(pts[1] * 100));
    hash = mixHash(hash, Math.round(pts[2] * 100));
    hash = mixHash(hash, Math.round(pts[pts.length - 3] * 100));
    hash = mixHash(hash, Math.round(pts[pts.length - 2] * 100));
    hash = mixHash(hash, Math.round(pts[pts.length - 1] * 100));
  }
  return hash.toString(16);
}

function remember<T>(cache: Map<string, T>, key: string, value: T, limit = 24) {
  cache.set(key, value);
  if (cache.size > limit) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
  }
}

function timed<T>(name: string, cached: boolean, stages: CapsuleStageTiming[], reran: string[], run: () => T): T {
  const started = Date.now();
  const value = run();
  const ms = Date.now() - started;
  stages.push({ name, ms, cached });
  if (!cached) reran.push(name);
  return value;
}

function connectivityError(graph: NetworkGraph, graphCC: number, centerlineCC: number, trailCC: number, source: string) {
  return `Graph connectivity check failed before Tero (${source}): graph ${graphCC} components, centerlines ${centerlineCC}, trail map ${trailCC}.`;
}

export function buildCapsuleStages(
  tubes: readonly TubeLine[],
  field: CrawlField | null,
  visitedClusterIds: readonly number[],
  options: ConsolidateOptions & { bridgeR?: number; mode?: CapsuleBuildMode },
): CapsuleStageResult {
  const rMin = options.rMin ?? R_MIN_FT;
  const rMax = options.rMax ?? R_MAX_FT;
  const pruneL = options.pruneL ?? DEFAULT_PRUNE_L_FT;
  const mu = options.mu ?? DEFAULT_TERO_MU;
  const teroIters = options.teroIters ?? DEFAULT_TERO_ITERS;
  const trailCellFt = options.trailCellFt ?? TRAIL_CELL_FT;
  const mode = options.mode ?? "preview";
  const stages: CapsuleStageTiming[] = [];
  const reran: string[] = [];
  const tubesKey = tubesFingerprint(tubes);
  const crawlKey = `${options.bridgeR?.toFixed(2) ?? "na"}:${field?.grid.cell ?? 0}:${field?.bridgeR ?? 0}`;
  const graphKey = `${crawlKey}|${tubesKey}|${trailCellFt}`;

  let graphStage = graphCache.get(graphKey);
  if (graphStage) {
    stages.push({ name: "skeleton/graph", ms: 0, cached: true });
  } else {
    graphStage = timed("skeleton/graph", false, stages, reran, () => {
      const length = centerlineLengthOverlap(tubes, trailCellFt);
      const occupied = rasterizeTrailMap(tubes, trailCellFt);
      const trailComponents = voxelComponentCount(occupied);
      const centerlineComponents = field
        ? centerlineProximityComponents(field, tubes).componentCount
        : trailComponents;
      const skeleton = skeletonizeSparse(occupied);
      let graphSource: "skeleton" | "polyline" = "skeleton";
      let graph = graphFromSkeleton(skeleton, trailCellFt);
      let graphCC = graphComponentCount(graph);
      if (graphCC !== centerlineComponents) {
        graph = graphFromSnappedCenterlines(tubes, POLYLINE_SNAP_FT);
        graphSource = "polyline";
        graphCC = graphComponentCount(graph);
      }
      if (graphCC !== centerlineComponents) {
        throw new Error(connectivityError(graph, graphCC, centerlineComponents, trailComponents, graphSource));
      }
      return { length, graph, centerlineComponents, trailComponents, graphSource, trailCellFt };
    });
    remember(graphCache, graphKey, graphStage);
  }

  const pruneKey = `${graphKey}|${pruneL}`;
  let pruneStage = pruneCache.get(pruneKey);
  if (pruneStage) {
    stages.push({ name: "prune", ms: 0, cached: true });
  } else {
    pruneStage = timed("prune", false, stages, reran, () => {
      const pruned = pruneDeadEnds(graphStage!.graph, field, pruneL);
      const prunedCC = graphComponentCount(pruned.graph);
      if (prunedCC !== graphStage!.centerlineComponents) {
        throw new Error(connectivityError(pruned.graph, prunedCC, graphStage!.centerlineComponents, graphStage!.trailComponents, graphStage!.graphSource));
      }
      return { graph: pruned.graph, removedEdges: pruned.removedEdges };
    });
    remember(pruneCache, pruneKey, pruneStage);
  }

  const visitedKey = visitedClusterIds.join(",");
  const teroKey = `${pruneKey}|${mu}|${teroIters}|${visitedKey}`;
  let teroStage = teroCache.get(teroKey);
  if (teroStage) {
    stages.push({ name: "Tero flux", ms: 0, cached: true });
  } else {
    teroStage = timed("Tero flux", false, stages, reran, () => {
      const tero = adaptiveTero(pruneStage!.graph, field, visitedClusterIds, { mu, iters: teroIters });
      return {
        graph: tero.graph,
        removedByD: tero.removedByD,
        belowThreshold: tero.belowThreshold,
        mu: tero.mu,
        iters: tero.iters,
      };
    });
    remember(teroCache, teroKey, teroStage);
  }

  const radiiKey = `${teroKey}|${rMin}|${rMax}`;
  let sized = radiiCache.get(radiiKey);
  if (sized) {
    stages.push({ name: "radii", ms: 0, cached: true });
  } else {
    sized = timed("radii", false, stages, reran, () => applyMurrayRadii(teroStage!.graph, rMin, rMax));
    remember(radiiCache, radiiKey, sized);
  }

  const requestedVoxel = rMin / 2;
  const cellFt = Math.max(MIN_CAPSULE_VOXEL_FT, requestedVoxel);
  let meshStage: MeshStage | null = null;
  if (mode === "final") {
    const meshKey = `${radiiKey}|${cellFt}`;
    meshStage = meshCache.get(meshKey) ?? null;
    if (meshStage) {
      stages.push({ name: "mesh", ms: 0, cached: true });
    } else {
      meshStage = timed("mesh", false, stages, reran, () => {
        const meshed = meshSparseCapsules(sized!, rMin, rMax, cellFt);
        return {
          mesh: meshed.mesh,
          voxelSizeFt: meshed.voxelSizeFt,
          requestedVoxelSizeFt: meshed.requestedVoxelSizeFt,
          voxelCapped: meshed.voxelCapped,
          warning: meshed.warning,
          activeVoxels: meshed.activeVoxels,
          triangleCount: meshed.mesh.indices.length / 3,
          buildMs: meshed.buildMs,
          meshComponents: meshComponentCount(meshed.mesh),
        };
      });
      remember(meshCache, meshKey, meshStage, 8);
    }
  }

  return {
    length: graphStage.length,
    graph: sized,
    mesh: meshStage?.mesh ?? null,
    voxelSizeFt: meshStage?.voxelSizeFt ?? 0,
    requestedVoxelSizeFt: meshStage?.requestedVoxelSizeFt ?? requestedVoxel,
    voxelCapped: meshStage?.voxelCapped ?? false,
    warning: meshStage?.warning ?? null,
    activeVoxels: meshStage?.activeVoxels ?? 0,
    triangleCount: meshStage?.triangleCount ?? 0,
    meshBuildMs: meshStage?.buildMs ?? 0,
    graphComponents: graphComponentCount(sized),
    meshComponents: meshStage?.meshComponents ?? 0,
    centerlineComponents: graphStage.centerlineComponents,
    trailComponents: graphStage.trailComponents,
    graphSource: graphStage.graphSource,
    trailCellFt: graphStage.trailCellFt,
    afterSkeleton: { nodes: graphStage.graph.nodes.length, edges: graphStage.graph.edges.length },
    afterPrune: { nodes: pruneStage.graph.nodes.length, edges: pruneStage.graph.edges.length, removedEdges: pruneStage.removedEdges },
    afterTero: {
      nodes: teroStage.graph.nodes.length,
      edges: teroStage.graph.edges.length,
      removedByD: teroStage.removedByD,
      belowThreshold: teroStage.belowThreshold,
      mu: teroStage.mu,
      iters: teroStage.iters,
    },
    stages,
    reran,
  };
}
