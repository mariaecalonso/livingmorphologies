/**
 * Loads the mesh path named by a chunk stage.
 * Cluster ids come from the chunk file. A07 occupancy is read only to pose those ids.
 * Envelope files are refused here.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { INTERPRETATION_STATIC_PREFIX, readTrackedOrStatic, repoRelative } from "@/lib/production-files";
import { readClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh, type ClusterSitePose } from "@/lib/skill5/placed-cluster";
import type { ChunkRecord, StageRecord } from "./types";
import type { PackedPart } from "./stage-pack";

export type StageMesh =
  | { kind: "empty" }
  | { kind: "stub"; label: string; anchor: { x: number; y: number; z: number } | null }
  | { kind: "mesh"; parts: PackedPart[] };

type StoredMesh = { positions: Float32Array; indices: Uint32Array };

const storedMeshes = new Map<string, StoredMesh | null>();
const stageResults = new Map<string, StageMesh>();

function insideRepo(file: string) {
  const relative = repoRelative(file);
  if (relative.includes("enclosure-reference/") || relative.includes("lib/enclosure/")) {
    throw new Error("Stage meshes cannot read the envelope. The boundary loader owns that file.");
  }
  return relative;
}

function meshExists(relative: string) {
  return existsSync(path.join(process.cwd(), relative))
    || existsSync(path.join(process.cwd(), "public", INTERPRETATION_STATIC_PREFIX, `${relative}.gz`));
}

function readMeshBytes(relative: string) {
  return readTrackedOrStatic(relative, INTERPRETATION_STATIC_PREFIX);
}

function floatsFrom(value: string) {
  const binary = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(binary.byteLength);
  Buffer.from(copy).set(binary);
  return new Float32Array(copy);
}

function indicesFrom(value: string) {
  const binary = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(binary.byteLength - (binary.byteLength % 4));
  Buffer.from(copy).set(binary.subarray(0, copy.byteLength));
  return new Uint32Array(copy);
}

function readStoredMesh(programId: string, clusterId: string): StoredMesh | null {
  const key = `${programId}:${clusterId}`;
  const cached = storedMeshes.get(key);
  if (cached !== undefined) return cached;
  const relative = `data/skill4/final-clusters/${programId}/${clusterId.replaceAll(":", "__")}.json`;
  const finished = `data/skill4/finished/${programId}/${clusterId.replaceAll(":", "__")}.json`;
  let body: { mesh?: { positions?: string; indices?: string } } | null = null;
  try {
    body = JSON.parse(readMeshBytes(meshExists(relative) ? relative : finished).toString("utf8")) as { mesh?: { positions?: string; indices?: string } };
  } catch {
    storedMeshes.set(key, null);
    return null;
  }
  if (!body.mesh?.positions || !body.mesh.indices) {
    storedMeshes.set(key, null);
    return null;
  }
  const mesh = { positions: floatsFrom(body.mesh.positions), indices: indicesFrom(body.mesh.indices) };
  storedMeshes.set(key, mesh);
  return mesh;
}

function anchorOf(chunk: ChunkRecord) {
  const zones = chunk.zones ?? [];
  let count = 0;
  let x = 0;
  let z = 0;
  let y = 0;
  let levels = 0;
  for (const zone of zones) {
    if (typeof zone.baseFt === "number") {
      y += zone.baseFt;
      levels += 1;
    }
    for (const point of zone.points) {
      x += point.x;
      z += point.z;
      count += 1;
    }
  }
  if (count === 0) return null;
  return { x: x / count, y: levels > 0 ? y / levels : 0, z: z / count };
}

function stub(chunk: ChunkRecord, label: string): StageMesh {
  return { kind: "stub", label, anchor: anchorOf(chunk) };
}

function loadClusters(chunk: ChunkRecord, assemblyId: string): StageMesh {
  if (chunk.clusterIds.length === 0) return stub(chunk, "Stub shape · no cluster ids were found");
  const assembly = readClusterAssembly(assemblyId);
  if (!assembly) return stub(chunk, `Stub shape · ${assemblyId} is not in cluster-assemblies.json`);
  const parts: PackedPart[] = [];
  for (const id of chunk.clusterIds) {
    const record = assembly.occupancy.find((item) => item.occupancyId === id);
    if (!record) continue;
    const stored = readStoredMesh(record.programId, record.finishedClusterId);
    if (!stored) continue;
    parts.push({
      id,
      positions: poseFinishedMesh(stored.positions, record.transform as ClusterSitePose),
      indices: stored.indices,
    });
  }
  if (parts.length === 0) return stub(chunk, "Stub shape · the listed cluster ids have no A07 mesh");
  return { kind: "mesh", parts };
}

function loadObj(relative: string, id: string): PackedPart {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readMeshBytes(relative).toString("utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
    }
  }
  return { id, positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function loadBin(relative: string, id: string): PackedPart {
  const bytes = readMeshBytes(relative);
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  const positionBytes = vertices * 12;
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  Buffer.from(positions.buffer).set(bytes.subarray(8, 8 + positionBytes));
  Buffer.from(indices.buffer).set(bytes.subarray(8 + positionBytes, 8 + positionBytes + indexCount * 4));
  return { id, positions, indices };
}

export function loadStageMesh(chunk: ChunkRecord, stage: StageRecord): StageMesh {
  if (!stage.mesh) return { kind: "empty" };
  const key = `${chunk.id}:${stage.id}:${stage.mesh}:${chunk.clusterIds.join(",")}`;
  const cached = stageResults.get(key);
  if (cached) return cached;
  const loaded = readStageFile(chunk, stage);
  if (loaded.kind === "mesh") stageResults.set(key, loaded);
  return loaded;
}

function readStageFile(chunk: ChunkRecord, stage: StageRecord): StageMesh {
  if (!stage.mesh) return { kind: "empty" };
  const file = insideRepo(stage.mesh);
  if (!meshExists(file)) return stub(chunk, "Stub shape · the stage mesh file is missing");
  if (file.endsWith(".json")) {
    const body = JSON.parse(readMeshBytes(file).toString("utf8")) as { kind?: string; assemblyId?: string };
    if (body.kind === "a07-clusters") return loadClusters(chunk, body.assemblyId || "A07");
    return stub(chunk, "Stub shape · the mesh description is not a known stage source");
  }
  if (file.endsWith(".obj")) return { kind: "mesh", parts: [loadObj(file, stage.id)] };
  if (file.endsWith(".bin")) return { kind: "mesh", parts: [loadBin(file, stage.id)] };
  return stub(chunk, "Stub shape · the mesh file is not obj, bin, or a cluster source");
}
