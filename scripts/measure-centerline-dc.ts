import { readFileSync } from "node:fs";
import path from "node:path";
import { CRAWL_SDF_CONTRACT } from "@/lib/enclosure/crawl-sdf";
import { createGrowth, growthCenterlineClusterStats, stepGrowth } from "@/lib/enclosure/growth";
import { loadTestSubstrate } from "@/lib/enclosure/test-substrate";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

const bridgeR = Number(process.argv[2] ?? 6);
const assembly = selectedClusterAssembly();
const key = [
  assembly?.assemblyId ?? "none",
  assembly?.updatedAt ?? "0",
  assembly?.selectedNetworkId ?? "0",
  bridgeR.toFixed(2),
].join("__").replace(/[^\w.-]+/g, "_");
const file = path.join(process.cwd(), "data", "skill5", ".enclosure-cache", `crawl-field-v2-${key}.json`);
const packed = JSON.parse(readFileSync(file, "utf8")) as {
  grid: { originX: number; originY: number; originZ: number; cell: number; nx: number; ny: number; nz: number };
  dCrawl: string;
  dCluster: string;
  dVoid: string;
  clusterIds: string;
  clusterLabels: string[];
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
const sub = loadTestSubstrate((message) => console.log(message));
const state = createGrowth(sub.surface, sub.seeds, sub.openness, sub.span, { mode: "crawl-sdf", crawl });
let guard = 0;
while (!state.finished && guard < 260) {
  stepGrowth(state);
  guard += 1;
}
const stats = growthCenterlineClusterStats(state);
console.log(JSON.stringify({
  bridgeR,
  steps: state.step,
  finished: state.finished,
  tubes: state.tubes.length,
  mode: state.mode,
  nonBridge: {
    count: stats.count,
    bridgeCount: stats.bridgeCount,
    max: stats.max,
    mean: stats.mean,
    p95: stats.p95,
    p99: stats.p99,
  },
  connectivity: {
    componentCount: stats.componentCount,
    components: stats.components.map((component) => ({
      id: component.id,
      color: component.color,
      tubes: component.tubeCount,
      clustersTouched: component.clusterLabels,
    })),
  },
  emptyClusters: stats.emptyClusters,
}, null, 2));
