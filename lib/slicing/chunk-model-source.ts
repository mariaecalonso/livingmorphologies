/**
 * Chunk handoff for the slicing ?model= parameter.
 * sourceKind stays preview. The final enclosed revision stays null.
 * A07 and building-v0 are unchanged; this file is only the chunk branch.
 */
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { INTERPRETATION_STATIC_PREFIX, hasTrackedOrStatic, repoRelative } from "@/lib/production-files";
import { readBoundaryIdentity } from "@/lib/interpretation/lab/load-boundary";
import { stageIsStale, stageUsesBoundary } from "@/lib/interpretation/lab/boundary-staleness";
import { chunkById, chunksFile, lastBuiltStage } from "@/lib/interpretation/lab/read-chunks";
import { loadStageMesh } from "@/lib/interpretation/lab/stage-mesh";
import type { ChunkRecord } from "@/lib/interpretation/lab/types";
import type { PreviewSession } from "./cache";
import { chunkFinalManifestPath, finalManifestStamp, finalSourceRevision, modelFromFinalManifest } from "./chunk-final-model";
import type { Bounds, MorphElement, PreviewModel } from "./types";

export type SlicingSource = "a07" | "building-v0" | `chunk:${string}`;

const CHUNK_PREFIX = "chunk:";

export function isChunkSlicingSource(model: string): model is `chunk:${string}` {
  return model.startsWith(CHUNK_PREFIX) && model.length > CHUNK_PREFIX.length;
}

export function resolveSlicingSource(model: string | undefined): SlicingSource {
  if (model === "building-v0") return "building-v0";
  if (model && isChunkSlicingSource(model)) return model;
  return "a07";
}

export function chunkIdFromSource(model: string) {
  return model.slice(CHUNK_PREFIX.length);
}

function boundsOf(positions: Float32Array): Bounds {
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let index = 0; index < positions.length; index += 3) {
    bounds.minX = Math.min(bounds.minX, positions[index]);
    bounds.maxX = Math.max(bounds.maxX, positions[index]);
    bounds.minY = Math.min(bounds.minY, positions[index + 1]);
    bounds.maxY = Math.max(bounds.maxY, positions[index + 1]);
    bounds.minZ = Math.min(bounds.minZ, positions[index + 2]);
    bounds.maxZ = Math.max(bounds.maxZ, positions[index + 2]);
  }
  return bounds;
}

function zoneOf(id: string, fallback: string) {
  return id.match(/z\d+/)?.[0] ?? fallback;
}

let cache: { stamp: string; model: PreviewModel; roomSubjects: Record<string, string[]> } | null = null;

function chunkStamp() {
  try {
    return String(statSync(chunksFile()).mtimeMs);
  } catch {
    return "production";
  }
}

function modelOf(chunk: ChunkRecord): PreviewModel {
  const stage = lastBuiltStage(chunk);
  if (!stage) throw new Error(`${chunk.label} has no built stage mesh.`);
  const loaded = loadStageMesh(chunk, stage);
  if (loaded.kind === "empty") throw new Error(`${chunk.label} has no built stage mesh.`);
  if (loaded.kind === "stub") throw new Error(loaded.label);
  const identity = stageUsesBoundary(stage) ? readBoundaryIdentity() : null;
  const stale = stageIsStale(stage, identity);
  const elements: MorphElement[] = loaded.parts.map((part) => ({
    id: part.id,
    zoneId: zoneOf(part.id, chunk.zoneIds[0] ?? chunk.id),
    programLabel: chunk.label,
    solidKind: "cluster" as const,
    positions: part.positions,
    indices: part.indices,
    bounds: boundsOf(part.positions),
  }));
  const bounds = elements.reduce((total, element) => ({
    minX: Math.min(total.minX, element.bounds.minX),
    maxX: Math.max(total.maxX, element.bounds.maxX),
    minY: Math.min(total.minY, element.bounds.minY),
    maxY: Math.max(total.maxY, element.bounds.maxY),
    minZ: Math.min(total.minZ, element.bounds.minZ),
    maxZ: Math.max(total.maxZ, element.bounds.maxZ),
  }), elements[0].bounds);
  const zones = (chunk.zones ?? []).flatMap((zone) => (
    zone.points.length >= 3 && typeof zone.baseFt === "number" && typeof zone.heightFt === "number"
      ? [{ id: zone.id, points: zone.points, baseFt: zone.baseFt, heightFt: zone.heightFt }]
      : []
  ));
  return {
    sourceKind: "preview",
    assemblyId: chunk.id,
    assemblyUpdatedAt: stage.id,
    morphologyContract: "interpretation-lab-chunk",
    morphologyRef: stage.mesh ?? stage.id,
    sourceRevision: `preview:chunk:${chunk.id}:${stage.id}${stale ? ":stale" : ""}`,
    finalEnclosedModelRevisionId: null,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    elements,
    zones,
    rooms: [{ roomId: chunk.id, zoneIds: [...chunk.zoneIds] }],
    bounds,
    anchor: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z: (bounds.minZ + bounds.maxZ) / 2 },
  };
}

/** Revision only. Does not read the piece meshes. */
export function chunkPreviewRevision(chunkId: string): string | null {
  const chunk = chunkById(chunkId);
  if (!chunk) return null;
  const manifest = chunkFinalManifestPath(chunkId);
  if (existsSync(manifest) || hasTrackedOrStatic(repoRelative(manifest), INTERPRETATION_STATIC_PREFIX)) return finalSourceRevision(chunkId, manifest);
  const stage = lastBuiltStage(chunk);
  if (!stage) return null;
  const identity = stageUsesBoundary(stage) ? readBoundaryIdentity() : null;
  const stale = stageIsStale(stage, identity);
  return `preview:chunk:${chunk.id}:${stage.id}${stale ? ":stale" : ""}`;
}

export function loadChunkSlicingModel(model: string): PreviewModel {
  const id = chunkIdFromSource(model);
  const chunk = chunkById(id);
  if (!chunk) throw new Error(`No chunk is named ${id}.`);
  const manifest = chunkFinalManifestPath(id);
  if (existsSync(manifest) || hasTrackedOrStatic(repoRelative(manifest), INTERPRETATION_STATIC_PREFIX)) {
    const stamp = `${chunkStamp()}:${finalManifestStamp(manifest)}`;
    if (cache && cache.stamp === stamp && cache.model.assemblyId === id) return cache.model;
    const built = modelFromFinalManifest(chunk, manifest);
    const roomSubjects: Record<string, string[]> = {
      [chunk.id]: built.elements.map((element) => element.id),
    };
    cache = { stamp, model: built, roomSubjects };
    return built;
  }
  const stage = lastBuiltStage(chunk);
  let meshStamp = 0;
  if (stage?.mesh) {
    try {
      meshStamp = statSync(path.resolve(process.cwd(), stage.mesh)).mtimeMs;
    } catch {
      meshStamp = 0;
    }
  }
  const stamp = `${chunkStamp()}:${stage?.id ?? ""}:${meshStamp}`;
  if (cache && cache.stamp === stamp && cache.model.assemblyId === id) return cache.model;
  const built = modelOf(chunk);
  const roomSubjects: Record<string, string[]> = {
    [chunk.id]: built.elements.map((element) => element.id),
  };
  cache = { stamp, model: built, roomSubjects };
  return built;
}

export function chunkSlicingSession(model: string): PreviewSession {
  const built = loadChunkSlicingModel(model);
  const chunk = chunkById(built.assemblyId);
  return {
    sourceKind: "preview",
    sourceRevision: built.sourceRevision,
    assemblyId: built.assemblyId,
    assemblyUpdatedAt: built.assemblyUpdatedAt,
    units: built.units,
    axes: built.axes,
    finalEnclosedModelRevisionId: null,
    notice: built.sourceRevision.includes(":final:")
      ? `${chunk?.label ?? built.assemblyId} final pieces are a preview. They are not the Final Enclosed Model.`
      : chunk
        ? `${chunk.label} is the last built chunk stage. It is not the Final Enclosed Model.`
        : "This chunk preview is not the Final Enclosed Model.",
    bounds: built.bounds,
    anchor: built.anchor,
    elements: built.elements.map((element) => ({ id: element.id, zoneId: element.zoneId, programLabel: element.programLabel })),
    rooms: built.rooms.map((room) => ({ roomId: room.roomId, name: chunk?.label ?? room.roomId, zoneIds: room.zoneIds })),
    roomSubjects: cache?.roomSubjects ?? {},
  };
}
