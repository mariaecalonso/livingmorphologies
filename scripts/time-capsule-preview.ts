import { readFileSync } from "node:fs";
import path from "node:path";
import { buildCapsuleNetwork, DEFAULT_PRUNE_L_FT } from "@/lib/enclosure/centerline-network";
import { composeEnclosureSdf, meshFromSdf } from "@/lib/enclosure/network-sdf-mesh";
import { CRAWL_SDF_CONTRACT } from "@/lib/enclosure/crawl-sdf";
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
const sub = loadTestSubstrate();
const state = createGrowth(sub.surface, sub.seeds, sub.openness, sub.span, { mode: "crawl-sdf", crawl });
while (!state.finished) stepGrowth(state);
const visited: number[] = [];
for (let id = 1; id < state.clusterVisited.length; id += 1) {
  if (state.clusterVisited[id]) visited.push(id);
}
const t0 = Date.now();
const built = buildCapsuleNetwork(state.tubes, crawl, visited, DEFAULT_PRUNE_L_FT);
const composed = composeEnclosureSdf(crawl, built.graph, { includeMembrane: false });
const mesh = meshFromSdf(composed.sdf, crawl.grid);
console.log(JSON.stringify({
  voxelSizeFt: crawl.grid.cell,
  triangleCount: mesh.indices.length / 3,
  buildMs: Date.now() - t0,
  removedEdges: built.removedEdges,
  edges: built.graph.edges.length,
}, null, 2));
