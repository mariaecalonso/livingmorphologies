import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { selectedClusterAssembly } from "../lib/skill5/cluster-assemblies";
import { designerZoningForNetwork } from "../lib/skill5/designer-zoning";
import { classifyVoidBoundary, packLayer, VOID_BOUNDARY_CLASS_CONTRACT } from "../lib/interpretation/void-boundary-class";

const ROOT = process.cwd();
const CACHE = path.join(ROOT, "data", "skill5", ".void-cache");
const PARTS = path.join(ROOT, "data", "interpretation", "smoothed-parts");
const ATLAS = path.join(ROOT, "data", "interpretation", "decision-atlas.json");
const OUT = path.join(ROOT, "data", "interpretation", "void-boundary-class.json");
const CELL = 4;

function unpackFloats(value: string) {
  const bytes = Buffer.from(value, "base64");
  return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
}

function unpackIndices(value: string) {
  const bytes = Buffer.from(value, "base64");
  return new Uint32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
}

function addSamples(positions: Float32Array, grid: Map<string, number[]>) {
  const count = positions.length / 3;
  const step = Math.max(1, Math.floor(count / 7000));
  for (let vertex = 0; vertex < count; vertex += step) {
    const index = vertex * 3;
    const x = positions[index];
    const y = positions[index + 1];
    const z = positions[index + 2];
    const key = `${Math.floor(x / CELL)}:${Math.floor(y / CELL)}:${Math.floor(z / CELL)}`;
    let bin = grid.get(key);
    if (!bin) {
      bin = [];
      grid.set(key, bin);
    }
    if (bin.length >= 18) continue;
    bin.push(x, y, z);
  }
}

const assembly = selectedClusterAssembly();
if (!assembly) throw new Error("No selected assembly.");
const atlas = JSON.parse(readFileSync(ATLAS, "utf8")) as {
  building?: { outdoorCourtyard?: { zoneIds?: string[] }; spatialConflicts?: { severity?: string; zones?: string[] }[] };
  rooms?: { roomId?: string; measuredConditions?: { zones?: { id?: string }[] } }[];
};
const outdoor = new Set(atlas.building?.outdoorCourtyard?.zoneIds ?? []);
const conflict = new Set(
  (atlas.building?.spatialConflicts ?? []).filter((item) => item.severity === "blocking").flatMap((item) => item.zones ?? []),
);
const lobby = (atlas.rooms ?? []).find((room) => room.roomId === "private-staff-lobby")?.measuredConditions?.zones?.map((zone) => zone.id).filter((id): id is string => typeof id === "string") ?? [];
const zones = designerZoningForNetwork(assembly.selectedNetworkId).map((zone) => ({
  id: zone.id,
  ring: zone.points,
  outdoor: outdoor.has(zone.id),
  conflict: conflict.has(zone.id),
}));
const cacheFile = readdirSync(CACHE).find((name) => name.endsWith(".json"));
if (!cacheFile) throw new Error("The stored void cache is missing.");
const stored = JSON.parse(readFileSync(path.join(CACHE, cacheFile), "utf8")) as {
  assemblyId?: string;
  voidMesh?: { positions?: string; normals?: string; indices?: string };
};
if (stored.assemblyId !== assembly.assemblyId || !stored.voidMesh?.positions || !stored.voidMesh.indices) {
  throw new Error("The stored void does not belong to the selected assembly.");
}
const samples = new Map<string, number[]>();
for (const name of readdirSync(PARTS)) {
  if (!name.endsWith(".json")) continue;
  const part = JSON.parse(readFileSync(path.join(PARTS, name), "utf8")) as { positions?: string };
  if (!part.positions) continue;
  addSamples(unpackFloats(part.positions), samples);
}
const positions = unpackFloats(stored.voidMesh.positions);
const indices = unpackIndices(stored.voidMesh.indices);
console.log(`void triangles ${indices.length / 3} samples ${samples.size}`);
const classified = classifyVoidBoundary({
  positions,
  indices,
  normals: stored.voidMesh.normals ? unpackFloats(stored.voidMesh.normals) : null,
  samples,
  zones,
  lobbyZoneIds: lobby,
});
const layers = Object.fromEntries(Object.entries(classified.layers).map(([kind, layer]) => [kind, packLayer(layer)]));
writeFileSync(OUT, JSON.stringify({
  contract: VOID_BOUNDARY_CLASS_CONTRACT,
  assemblyId: assembly.assemblyId,
  source: "Stored A07 void cache and the smoothed refined morphology. Neither source is modified.",
  lobbyZoneIds: lobby,
  areaSf: classified.areaSf,
  lobbyAreaSf: classified.lobbyAreaSf,
  unresolved: classified.unresolved,
  layers,
}));
console.log(JSON.stringify({ areaSf: classified.areaSf, lobbyAreaSf: classified.lobbyAreaSf, lobby }, null, 2));
