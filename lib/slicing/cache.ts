import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { readActiveProgram } from "@/lib/interpretation/active-program";
import { loadA07Preview } from "./preview-source";
import { resolveScope } from "./scope";
import type { Bounds, PreviewModel, Vec3 } from "./types";

const PARTS = path.join(process.cwd(), "data", "interpretation", "smoothed-parts");
const MORPH = path.join(process.cwd(), "data", "interpretation", "smoothed-morphology.json");
const SLAB = path.join(process.cwd(), "data", "interpretation", "spaces-draft.json");

export type PreviewElement = { id: string; zoneId: string; programLabel: string };
export type PreviewRoom = { roomId: string; name: string; zoneIds: string[] };

export type PreviewSession = {
  sourceKind: "preview";
  sourceRevision: string;
  assemblyId: string;
  assemblyUpdatedAt: string;
  units: "foot";
  axes: { x: "east"; y: "up"; z: "north" };
  finalEnclosedModelRevisionId: null;
  notice: string;
  bounds: Bounds;
  anchor: Vec3;
  elements: PreviewElement[];
  rooms: PreviewRoom[];
  roomSubjects: Record<string, string[]>;
};

let cache: { stamp: number; model: PreviewModel; roomSubjects: Record<string, string[]> } | null = null;

function stamp() {
  try {
    let max = Math.max(statSync(MORPH).mtimeMs, statSync(SLAB).mtimeMs);
    for (const name of readdirSync(PARTS)) max = Math.max(max, statSync(path.join(PARTS, name)).mtimeMs);
    return max;
  } catch {
    return 0;
  }
}

function roomSubjectsOf(model: PreviewModel) {
  const subjects: Record<string, string[]> = {};
  for (const room of model.rooms) {
    subjects[room.roomId] = resolveScope(model, { scope: "room-program", roomId: room.roomId })
      .filter((item) => item.role === "subject")
      .map((item) => item.id);
  }
  return subjects;
}

function ensure() {
  const current = stamp();
  if (!cache || cache.stamp !== current) {
    const model = loadA07Preview();
    cache = { stamp: current, model, roomSubjects: roomSubjectsOf(model) };
  }
  return cache;
}

/** One decoded copy of the smooth refined A07 meshes. Reloads when those files change. */
export function cachedPreview(): PreviewModel {
  return ensure().model;
}

export function previewSession(model = cachedPreview()): PreviewSession {
  const names = new Map(readActiveProgram().rooms.map((room) => [room.id, room.name?.trim() || room.id]));
  const subjects = cache && cache.model === model ? cache.roomSubjects : roomSubjectsOf(model);
  return {
    sourceKind: "preview",
    sourceRevision: model.sourceRevision,
    assemblyId: model.assemblyId,
    assemblyUpdatedAt: model.assemblyUpdatedAt,
    units: model.units,
    axes: model.axes,
    finalEnclosedModelRevisionId: null,
    notice: "Smooth refined A07 and the provisional ground slab are a preview source. These cuts are not the Final Enclosed Model.",
    bounds: model.bounds,
    anchor: model.anchor,
    elements: model.elements.map((element) => ({ id: element.id, zoneId: element.zoneId, programLabel: element.programLabel })),
    rooms: model.rooms.map((room) => ({ roomId: room.roomId, name: names.get(room.roomId) ?? room.roomId, zoneIds: room.zoneIds })),
    roomSubjects: subjects,
  };
}
