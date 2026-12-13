import { readFileSync } from "node:fs";
import path from "node:path";
import {
  consolidateAndMeshCapsules,
  centerlineLengthOverlap,
  DEFAULT_PRUNE_L_FT,
  DEFAULT_TERO_ITERS,
  DEFAULT_TERO_MU,
} from "@/lib/enclosure/centerline-consolidate";
import { CRAWL_SDF_CONTRACT } from "@/lib/enclosure/crawl-sdf";
import { R_MAX_FT, R_MIN_FT } from "@/lib/enclosure/network-sdf-mesh";
import { createGrowth, stepGrowth } from "@/lib/enclosure/growth";
import { loadTestSubstrate } from "@/lib/enclosure/test-substrate";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

const bridgeR = 6;
const assembly = selectedClusterAssembly();
const key = [
  assembly?.assemblyId ?? "none",
  assembly?.updatedAt ?? "0",
  assembly?.selectedNetworkId ?? "0",
  bridgeR.toFixed(2),
  "short",
].join("__").replace(/[^\w.-]+/g, "_");

const packed = JSON.parse(readFileSync(path.join("data/skill5/.enclosure-cache", `crawl-field-v3-${key}.json`), "utf8"));
function unpackF32(b64: string) {
  const buf = Buffer.from(b64, "base64");
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}
function unpackU16(b64: string) {
  const buf = Buffer.from(b64, "base64");
  return new Uint16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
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
};

console.error("growing…");
const sub = loadTestSubstrate();
const state = createGrowth(sub.surface, sub.seeds, sub.openness, sub.span, { mode: "crawl-sdf", crawl });
let lastLog = Date.now();
while (!state.finished) {
  stepGrowth(state);
  if (Date.now() - lastLog > 5000) {
    console.error(`growth step ${state.step} · visited ${state.visitedClusterCount}/${state.reachableClusterCount} · tubes ${state.tubes.length}`);
    lastLog = Date.now();
  }
}
console.error(`growth done · ${state.finishReason} · tubes ${state.tubes.length}`);

const visited: number[] = [];
for (let id = 1; id < state.clusterVisited.length; id += 1) {
  if (state.clusterVisited[id]) visited.push(id);
}

const cellFt = R_MIN_FT / 2;
const length = centerlineLengthOverlap(state.tubes, cellFt);
console.log("consolidating + meshing…");
const report = consolidateAndMeshCapsules(state.tubes, crawl, visited, {
  pruneL: DEFAULT_PRUNE_L_FT,
  mu: DEFAULT_TERO_MU,
  teroIters: DEFAULT_TERO_ITERS,
  rMin: R_MIN_FT,
  rMax: R_MAX_FT,
});

console.log(JSON.stringify({
  longCorridor: "off",
  finishReason: state.finishReason,
  visited: state.visitedClusterCount,
  reachable: state.reachableClusterCount,
  length,
  afterSkeleton: report.afterSkeleton,
  afterPrune: report.afterPrune,
  afterTero: report.afterTero,
  mesh: report.mesh,
  defaults: { pruneL: DEFAULT_PRUNE_L_FT, mu: DEFAULT_TERO_MU, teroIters: DEFAULT_TERO_ITERS, rMin: R_MIN_FT, rMax: R_MAX_FT },
}, null, 2));
