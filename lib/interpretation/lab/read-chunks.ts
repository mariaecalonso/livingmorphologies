import path from "node:path";
import { INTERPRETATION_STATIC_PREFIX, readTextOrStatic } from "@/lib/production-files";
import type { ChunkCatalogue, ChunkRecord, ChunkZone, StageRecord } from "./types";

const FILE = path.join(process.cwd(), "data", "interpretation", "lab", "chunks.json");

function isPoint(value: unknown): value is { x: number; z: number } {
  if (!value || typeof value !== "object") return false;
  const point = value as { x?: unknown; z?: unknown };
  return typeof point.x === "number" && typeof point.z === "number";
}

function readZone(value: unknown): ChunkZone | null {
  if (!value || typeof value !== "object") return null;
  const zone = value as { id?: unknown; points?: unknown; baseFt?: unknown; heightFt?: unknown };
  if (typeof zone.id !== "string" || !Array.isArray(zone.points) || !zone.points.every(isPoint)) return null;
  return {
    id: zone.id,
    points: zone.points.map((point) => ({ x: point.x, z: point.z })),
    baseFt: typeof zone.baseFt === "number" ? zone.baseFt : undefined,
    heightFt: typeof zone.heightFt === "number" ? zone.heightFt : undefined,
  };
}

function readStage(value: unknown): StageRecord | null {
  if (!value || typeof value !== "object") return null;
  const stage = value as Partial<StageRecord> & { mesh?: unknown };
  if (typeof stage.id !== "string" || typeof stage.label !== "string") return null;
  if (stage.mesh !== null && typeof stage.mesh !== "string") return null;
  const boundary = stage.boundary;
  const stamp = boundary == null
    ? null
    : typeof boundary === "object"
      && typeof boundary.version === "string"
      && typeof boundary.hash === "string"
      && typeof boundary.status === "string"
      ? { version: boundary.version, hash: boundary.hash, status: boundary.status }
      : null;
  const skin = (stage as { skin?: unknown }).skin;
  return {
    id: stage.id,
    label: stage.label,
    mesh: stage.mesh,
    caption: typeof stage.caption === "string" ? stage.caption : undefined,
    skin: skin === "shell" || skin === "ghost" || skin === "off" ? skin : undefined,
    metrics: stage.metrics && typeof stage.metrics === "object" ? stage.metrics : undefined,
    dependsOnBoundary: typeof stage.dependsOnBoundary === "boolean" ? stage.dependsOnBoundary : undefined,
    boundary: boundary == null ? null : stamp,
  };
}

function readChunk(value: unknown): ChunkRecord | null {
  if (!value || typeof value !== "object") return null;
  const chunk = value as Partial<ChunkRecord>;
  if (typeof chunk.id !== "string" || typeof chunk.label !== "string") return null;
  if (!Array.isArray(chunk.rooms) || !chunk.rooms.every((item) => typeof item === "string")) return null;
  if (!Array.isArray(chunk.zoneIds) || !chunk.zoneIds.every((item) => typeof item === "string")) return null;
  if (!Array.isArray(chunk.clusterIds) || !chunk.clusterIds.every((item) => typeof item === "string")) return null;
  if (!Array.isArray(chunk.stages)) return null;
  const stages = chunk.stages.flatMap((item) => {
    const stage = readStage(item);
    return stage ? [stage] : [];
  });
  if (stages.length !== chunk.stages.length) return null;
  const zones = Array.isArray(chunk.zones)
    ? chunk.zones.flatMap((item) => {
      const zone = readZone(item);
      return zone ? [zone] : [];
    })
    : [];
  const skinGhost = (chunk as { skinGhost?: unknown }).skinGhost;
  return {
    id: chunk.id,
    label: chunk.label,
    rooms: chunk.rooms,
    zoneIds: chunk.zoneIds,
    clusterIds: chunk.clusterIds,
    zones,
    stages,
    skinGhost: typeof skinGhost === "string" ? skinGhost : undefined,
  };
}

export function chunksFile() {
  return FILE;
}

export function readChunkCatalogue(): ChunkCatalogue {
  const body = JSON.parse(readTextOrStatic(FILE, INTERPRETATION_STATIC_PREFIX)) as Partial<ChunkCatalogue>;
  if (body.contract !== "interpretation-lab-chunks-v1" || !Array.isArray(body.chunks)) {
    throw new Error("The chunk catalogue is not an interpretation lab chunk file.");
  }
  const chunks = body.chunks.flatMap((item) => {
    const chunk = readChunk(item);
    return chunk ? [chunk] : [];
  });
  if (chunks.length !== body.chunks.length) throw new Error("A chunk record is missing its id, rooms, zones, clusters, or stages.");
  const site = Array.isArray(body.site) && body.site.every((point) => Array.isArray(point) && point.length >= 2 && point.every((value) => typeof value === "number"))
    ? body.site.map((point) => [point[0], point[1]] as [number, number])
    : [];
  return { contract: "interpretation-lab-chunks-v1", site, chunks };
}

export function chunkById(id: string) {
  return readChunkCatalogue().chunks.find((chunk) => chunk.id === id) ?? null;
}

/** Latest stage that names a mesh file. Earlier null stages are left stored. */
export function lastBuiltStage(chunk: ChunkRecord) {
  for (let index = chunk.stages.length - 1; index >= 0; index -= 1) {
    const stage = chunk.stages[index];
    if (typeof stage.mesh === "string" && stage.mesh.length > 0) return stage;
  }
  return null;
}
