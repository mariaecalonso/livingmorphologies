import { mkdirSync, writeFileSync, statSync } from "node:fs";
import path from "node:path";
import { buildCrawlSurfaceFast } from "@/lib/enclosure/crawl-sdf";
import { loadEnclosureDisplayBodies } from "@/lib/enclosure/test-substrate";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

const bridgeR = Number(process.argv[2] ?? 6);

function packF32(values: Float32Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}
function packU32(values: Uint32Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

const bodies = loadEnclosureDisplayBodies();
if (!bodies.voidMesh) throw new Error("No void mesh.");
const mesh = buildCrawlSurfaceFast(
  bodies.solids.map((solid) => ({ positions: solid.positions, indices: solid.indices })),
  bodies.voidMesh,
  bridgeR,
  console.log,
);
const assembly = selectedClusterAssembly();
const key = [
  assembly?.assemblyId ?? "none",
  assembly?.updatedAt ?? "0",
  assembly?.selectedNetworkId ?? "0",
  bridgeR.toFixed(2),
].join("__").replace(/[^\w.-]+/g, "_");
const dir = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");
mkdirSync(dir, { recursive: true });
const file = path.join(dir, `crawl-surface-v2-${key}.json`);
const payload = {
  contract: "enclosure-crawl-surface-v1",
  bridgeR: mesh.bridgeR,
  cell: mesh.cell,
  voxelCount: mesh.voxelCount,
  triangleCount: mesh.indices.length / 3,
  notes: ["seeded-offline"],
  positions: packF32(mesh.positions),
  normals: packF32(mesh.normals),
  indices: packU32(mesh.indices),
};
writeFileSync(file, JSON.stringify(payload));
console.log("wrote", file, "bytes", statSync(file).size, "tris", payload.triangleCount);
