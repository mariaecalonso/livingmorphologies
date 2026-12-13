import { mkdirSync, writeFileSync, statSync } from "node:fs";
import path from "node:path";
import { buildCrawlField } from "@/lib/enclosure/crawl-sdf";
import { loadEnclosureDisplayBodies } from "@/lib/enclosure/test-substrate";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

const bridgeR = Number(process.argv[2] ?? 6);
const includeLongCorridor = process.argv.includes("--long");

function packF32(values: Float32Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

function packU16(values: Uint16Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

function packU8(values: Uint8Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

const bodies = loadEnclosureDisplayBodies();
if (!bodies.voidMesh) throw new Error("No void mesh.");
const field = buildCrawlField(
  bodies.solids.map((solid) => ({ positions: solid.positions, indices: solid.indices })),
  bodies.voidMesh,
  bridgeR,
  {
    cell: Math.max(3.25, Math.min(5, bridgeR / 1.6)),
    clusterLabels: bodies.clusterLabels,
    includeLongCorridor,
    log: console.log,
  },
);
const assembly = selectedClusterAssembly();
const key = [
  assembly?.assemblyId ?? "none",
  assembly?.updatedAt ?? "0",
  assembly?.selectedNetworkId ?? "0",
  bridgeR.toFixed(2),
  includeLongCorridor ? "long" : "short",
].join("__").replace(/[^\w.-]+/g, "_");
const dir = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");
mkdirSync(dir, { recursive: true });
const file = path.join(dir, `crawl-field-v3-${key}.json`);
const payload = {
  contract: "enclosure-crawl-field-v3",
  bridgeR: field.bridgeR,
  includeLongCorridor: field.includeLongCorridor === true,
  notes: ["seeded-offline"],
  grid: field.grid,
  clusterLabels: field.clusterLabels,
  corridorsBaked: field.corridorsBaked ?? [],
  corridorsSkipped: field.corridorsSkipped ?? [],
  dCrawl: packF32(field.dCrawl),
  dCluster: packF32(field.dCluster),
  dVoid: packF32(field.dVoid),
  clusterIds: packU16(field.clusterIds),
  corridorIds: field.corridorIds ? packU8(field.corridorIds) : null,
};
writeFileSync(file, JSON.stringify(payload));
console.log(
  "wrote",
  file,
  "bytes",
  statSync(file).size,
  "voxels",
  field.dCrawl.length,
  "baked",
  field.corridorsBaked?.length ?? 0,
  "skipped",
  field.corridorsSkipped?.length ?? 0,
);
