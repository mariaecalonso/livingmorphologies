import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  buildCapsuleNetwork,
  lobbyProximityComponents,
  reportEmptyClusterGeo,
  DEFAULT_PRUNE_L_FT,
} from "@/lib/enclosure/centerline-network";
import {
  centerlineProximityComponents,
  crawlSurfaceConnectivity,
  highDcMarkers,
  observeGrowthBudget,
  type CoverageAuditReport,
} from "@/lib/enclosure/crawl-coverage-audit";
import { CRAWL_SDF_CONTRACT, centerlineAudit } from "@/lib/enclosure/crawl-sdf";
import { COVERAGE_STALL_N, createGrowth } from "@/lib/enclosure/growth";
import { loadTestSubstrate } from "@/lib/enclosure/test-substrate";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

const bridgeR = Number(process.argv[2] ?? 6);
const includeLongCorridor = process.argv.includes("--long");
const stallN = Number(process.argv.find((arg) => arg.startsWith("--stall="))?.slice(8) ?? COVERAGE_STALL_N);
const pruneL = Number(process.argv.find((arg) => arg.startsWith("--prune="))?.slice(8) ?? DEFAULT_PRUNE_L_FT);
const assembly = selectedClusterAssembly();
const key = [
  assembly?.assemblyId ?? "none",
  assembly?.updatedAt ?? "0",
  assembly?.selectedNetworkId ?? "0",
  bridgeR.toFixed(2),
  includeLongCorridor ? "long" : "short",
].join("__").replace(/[^\w.-]+/g, "_");

const cacheDir = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");
const fieldFile = path.join(cacheDir, `crawl-field-v3-${key}.json`);
const packed = JSON.parse(readFileSync(fieldFile, "utf8")) as {
  grid: { originX: number; originY: number; originZ: number; cell: number; nx: number; ny: number; nz: number };
  dCrawl: string;
  dCluster: string;
  dVoid: string;
  clusterIds: string;
  corridorIds?: string | null;
  clusterLabels: string[];
  corridorsBaked?: { fromIsland: number; toIsland: number; lengthFt: number; widthFt: number; path: number[] }[];
  corridorsSkipped?: { fromIsland: number; toIsland: number; lengthFt: number; widthFt: number; path: number[] }[];
  includeLongCorridor?: boolean;
  bridgeR: number;
};

function unpackF32(b64: string) {
  const buf = Buffer.from(b64, "base64");
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}
function unpackU16(b64: string) {
  const buf = Buffer.from(b64, "base64");
  return new Uint16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
}
function unpackU8(b64: string) {
  const buf = Buffer.from(b64, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

const crawl = {
  contract: CRAWL_SDF_CONTRACT,
  grid: packed.grid,
  dCluster: unpackF32(packed.dCluster),
  dVoid: unpackF32(packed.dVoid),
  dClosed: unpackF32(packed.dCrawl),
  dCrawl: unpackF32(packed.dCrawl),
  clusterIds: unpackU16(packed.clusterIds),
  clusterLabels: packed.clusterLabels ?? [],
  bridgeR: packed.bridgeR,
  corridorIds: packed.corridorIds ? unpackU8(packed.corridorIds) : undefined,
  corridorsBaked: packed.corridorsBaked,
  corridorsSkipped: packed.corridorsSkipped,
  includeLongCorridor: packed.includeLongCorridor === true,
};

console.log("loading substrate…");
const sub = loadTestSubstrate((message) => console.log(message));
const state = createGrowth(sub.surface, sub.seeds, sub.openness, sub.span, {
  mode: "crawl-sdf",
  crawl,
  coverageStallN: stallN,
});

console.log("running growth…");
const connectivityWarm = crawlSurfaceConnectivity(crawl, sub.seeds, []);
const growth = observeGrowthBudget(state, connectivityWarm.labels);

console.log("centerline audits…");
const endpointAudit = centerlineAudit(crawl, state.tubes);
const proximity = centerlineProximityComponents(crawl, state.tubes);
const highDc = highDcMarkers(crawl, state.tubes, 0.5);
const lobbies = lobbyProximityComponents(
  state.tubes,
  proximity.tubeComponent,
  proximity.components,
  sub.seeds.map((seed) => ({ label: seed.label, point: seed.point })),
);

const emptyReachable = endpointAudit.emptyClusters.filter((item) => {
  const id = item.id;
  return state.reachableClusterMask[id] === 1;
});
const emptyGeo = reportEmptyClusterGeo(crawl, state.tubes, emptyReachable);

const visitedIds: number[] = [];
for (let id = 1; id < state.clusterVisited.length; id += 1) {
  if (state.clusterVisited[id]) visitedIds.push(id);
}
const capsule = buildCapsuleNetwork(state.tubes, crawl, visitedIds, pruneL);

const connectivity = crawlSurfaceConnectivity(
  crawl,
  sub.seeds,
  endpointAudit.emptyClusters.map((item) => item.id),
);

const report: CoverageAuditReport = {
  bridgeR,
  crawlConnectivity: {
    componentCount: connectivity.componentCount,
    islands: connectivity.islands.map(({ id, voxelCount, clusterIds, clusterLabels, hasSeed, seedLabels, centroid }) => ({
      id,
      voxelCount,
      clusterIds,
      clusterLabels,
      hasSeed,
      seedLabels,
      centroid,
    })),
    emptyClusters: connectivity.emptyClusters,
  },
  centerlineEndpointComponents: endpointAudit.componentCount,
  centerlineProximityComponents: proximity.componentCount,
  proximityComponents: proximity.components,
  highDc: { count: highDc.count, thresholdFt: 0.5, markers: highDc.markers },
  growth,
  corridors: [
    ...(crawl.corridorsBaked ?? []).map((c) => ({ ...c, path: c.path })),
    ...(crawl.corridorsSkipped ?? []).map((c) => ({ ...c, path: c.path })),
  ],
};

const outFile = path.join(cacheDir, `crawl-coverage-audit-v1-${key}.json`);
mkdirSync(cacheDir, { recursive: true });
writeFileSync(outFile, JSON.stringify({ ...report, emptyGeo, lobbies, capsule: {
  pruneL,
  removedEdges: capsule.removedEdges,
  removedNodes: capsule.removedNodes,
  edges: capsule.graph.edges.length,
  nodes: capsule.graph.nodes.length,
} }));

console.log(JSON.stringify({
  wrote: outFile,
  growth: {
    finishReason: growth.finishReason,
    stepsRun: growth.stepsRun,
    visitedClusterCount: state.visitedClusterCount,
    reachableClusterCount: state.reachableClusterCount,
    tipCapDrops: growth.tipCapDrops,
    respawnWaves: state.respawnWaves,
  },
  centerlines: {
    proximityComponents: proximity.componentCount,
    p99: endpointAudit.p99,
    emptyTotal: endpointAudit.emptyClusters.length,
    emptyList: endpointAudit.emptyClusters.map((item) => item.label),
  },
  lobbiesByProximityComponent: lobbies,
  emptyReachableGeo: emptyGeo,
  prune: {
    pruneL,
    removedEdges: capsule.removedEdges,
    removedNodes: capsule.removedNodes,
    remainingEdges: capsule.graph.edges.length,
  },
  fluxNote: "Was tube.radius (generation gauge). Now Tero |flow| with G~1/length.",
}, null, 2));
