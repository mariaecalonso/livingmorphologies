import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath, isFinalClusterCategory, readFinalClusterRecord } from "@/lib/skill4/final-cluster-placement";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh, type PlacedCluster } from "@/lib/skill5/placed-cluster";
import {
  colorByTiles,
  kindOfArchetype,
  meshCenter,
  programsBehind,
  tileSitePoint,
  unassignedRooms,
  type PocketSeed,
  type ProgramSample,
} from "./program-zoning";

const FILE = path.join(process.cwd(), "data", "skill5", "enclosure-program-zoning-v1.json");

export type StoredProgramZoning = {
  contract: "enclosure-program-zoning-v1";
  assemblyId: string;
  /** Named client rooms that are not the program of any placed cluster. */
  unassignedRooms: { id: string; name: string; kind: string }[];
  pockets: ReturnType<typeof programsBehind>[];
  unassignedPockets: number;
};

function unpackF32(value: string) {
  const bytes = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return new Float32Array(copy);
}

function rawMesh(record: PlacedCluster) {
  const category = isFinalClusterCategory(record.programId)
    ? record.programId
    : isFinalClusterCategory(record.finishedClusterId.split(":")[0] ?? "")
      ? record.finishedClusterId.split(":")[0]
      : null;
  if (!category) return null;
  const file = finalClusterMeshPath(category, record.finishedClusterId);
  if (!existsSync(file)) return null;
  const body = JSON.parse(readFileSync(file, "utf8")) as { mesh?: { triangles?: number; positions?: string } };
  const packed = body.mesh;
  if (!packed?.positions || !(packed.triangles && packed.triangles > 4)) return null;
  return unpackF32(packed.positions);
}

function samplesFor(record: PlacedCluster, raw: Float32Array): ProgramSample[] {
  const stored = readFinalClusterRecord(record.programId, record.finishedClusterId);
  if (!stored?.tiles) return [];
  const center = meshCenter(raw);
  const samples: ProgramSample[] = [];
  for (const tile of stored.tiles) {
    const kind = kindOfArchetype(tile.archetypeId);
    if (!kind) continue;
    const site = tileSitePoint(tile.transform.x, tile.transform.y, tile.transform.z, center, record.transform);
    samples.push({ ...site, kind, occupancyId: record.occupancyId });
  }
  return samples;
}

/** One color buffer per display solid, in the same order as the enclosure bodies. */
export function programColorBuffers() {
  const assembly = selectedClusterAssembly();
  if (!assembly) return [];
  const colors: Float32Array[] = [];
  for (const record of assembly.occupancy) {
    const raw = rawMesh(record);
    if (!raw) continue;
    const posed = poseFinishedMesh(raw, record.transform);
    colors.push(colorByTiles(posed, samplesFor(record, raw)).colors);
  }
  return colors;
}

export function programSamples(): ProgramSample[] {
  const assembly = selectedClusterAssembly();
  if (!assembly) return [];
  const samples: ProgramSample[] = [];
  for (const record of assembly.occupancy) {
    const raw = rawMesh(record);
    if (!raw) continue;
    samples.push(...samplesFor(record, raw));
  }
  return samples;
}

export function zoningLegend(samples = programSamples()) {
  const present = new Set(samples.map((sample) => sample.kind));
  return {
    assigned: (["lobby", "gathering", "workspace"] as const).map((kind) => ({
      id: kind,
      label: kind === "lobby" ? "Lobby" : kind === "gathering" ? "Gathering" : "Workspace",
      assigned: present.has(kind),
    })),
    unassignedRooms: unassignedRooms(),
    tileKinds: [...present],
  };
}

export function storePocketPrograms(seeds: PocketSeed[]): StoredProgramZoning {
  const assembly = selectedClusterAssembly();
  const samples = programSamples();
  const pockets = seeds.map((seed) => programsBehind(seed, samples));
  const record: StoredProgramZoning = {
    contract: "enclosure-program-zoning-v1",
    assemblyId: assembly?.assemblyId ?? "",
    unassignedRooms: unassignedRooms(),
    pockets,
    unassignedPockets: pockets.filter((pocket) => pocket.unassigned).length,
  };
  mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(record));
  return record;
}

export function readStoredZoning(): StoredProgramZoning | null {
  if (!existsSync(FILE)) return null;
  try {
    const body = JSON.parse(readFileSync(FILE, "utf8")) as StoredProgramZoning;
    if (body.contract !== "enclosure-program-zoning-v1") return null;
    return body;
  } catch {
    return null;
  }
}
