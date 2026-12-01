/**
 * Architectural Interpretation scope after the Enclosure audit.
 * The seven operations stay. Exterior roof generation does not.
 * This module does not approve an intention, bind the pipeline, or write upstream geometry.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { InterventionCategory } from "./contracts";

export const INTERPRETATION_SCOPE_CONTRACT = "interpretation-scope-v1" as const;

export const SPATIAL_INTENTION_KINDS = [
  "enclosed-interior",
  "open-courtyard",
  "circulation",
  "entrance",
  "protected-habitable-volume",
] as const;

export type SpatialIntentionKind = (typeof SPATIAL_INTENTION_KINDS)[number];

export const OPERATION_SCOPE: Record<InterventionCategory, string> = {
  PROTECT: "Protected habitable volumes, circulation, and entrances stay open.",
  PRESERVE: "Refined solids that already act as walls, supports, or internal boundaries stay exact.",
  DEVELOP: "Morphological walls and supports meet the floor. Feet and junctions are the work.",
  EXTEND: "Floor integration and internal reach. An exterior roof is not generated.",
  CONNECT: "Internal connections between rooms and between a solid and the floor.",
  CARVE: "Entrances and openings in refined or endorsed morphology.",
  GLAZE: "Internal glazing on an existing opening. Exterior skin is not glazed here.",
};

export const THREE_ROOM_TRIAL = {
  record: "data/interpretation/three-room-configuration.json",
  rooms: ["private-staff-lobby", "interdisciplinary-collaboration-hub", "biological-research-lab"],
  standing: "continued",
  geometry: "floor-to-wall",
  exteriorRoof: "stopped",
  approved: false,
} as const;

export const EXTERIOR_ROOF_STOPPED = "Exterior roof generation is stopped. Architectural Interpretation develops the inhabitable model inside the Solid–Void outer limit. Enclosure owns the exterior skin, including exterior walls and the roof.";

/** Exterior roof and shell records kept for reference. The loft in lobby-connect-provisional.json stays the first DEVELOP and CONNECT reference. */
export const STOPPED_EXTERIOR_ROOF_RECORDS = [
  "data/interpretation/lobby-void-enclosure-provisional.json",
  "data/interpretation/lobby-void-emergence-provisional.json",
  "data/interpretation/lobby-extend-volume-provisional.json",
  "data/interpretation/extend-shell-perimeter.json",
  "data/interpretation/extend-shell-perimeter-overhead.json",
  "data/interpretation/extend-shell-cage.json",
  "data/interpretation/sdf-shell.json",
] as const;

export type SpatialIntention = {
  kind: SpatialIntentionKind;
  id: string;
  approved: false;
  source: string;
  zoneIds: string[];
  occupancyIds: string[];
  statement: string;
  /** Older callers read `note`. It repeats `statement`. */
  note: string;
};

type AtlasIntention = {
  kind?: unknown;
  id?: unknown;
  zoneIds?: unknown;
  occupancyIds?: unknown;
  statement?: unknown;
};

type AtlasShape = {
  building?: {
    outdoorCourtyard?: { zoneIds?: unknown; note?: unknown };
    spatialIntentions?: unknown;
  };
  rooms?: {
    roomId?: string;
    spatialIntentions?: unknown;
    proposedInterventions?: { id?: string; category?: string; approved?: boolean; name?: string }[];
  }[];
};

function stringList(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
}

function authored(value: unknown, source: string): SpatialIntention[] {
  if (!Array.isArray(value)) return [];
  const parsed: SpatialIntention[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const body = item as AtlasIntention;
    if (typeof body.id !== "string" || typeof body.kind !== "string") continue;
    if (!SPATIAL_INTENTION_KINDS.includes(body.kind as SpatialIntentionKind)) continue;
    const statement = typeof body.statement === "string" ? body.statement : "";
    parsed.push({
      kind: body.kind as SpatialIntentionKind,
      id: body.id,
      approved: false,
      source,
      zoneIds: stringList(body.zoneIds),
      occupancyIds: stringList(body.occupancyIds),
      statement,
      note: statement,
    });
  }
  return parsed;
}

/** Atlas-authored intentions. A true `approved` flag in the file is ignored. */
export function readSpatialIntentions(roomIds: readonly string[] = THREE_ROOM_TRIAL.rooms): SpatialIntention[] {
  const file = path.join(process.cwd(), "data", "interpretation", "decision-atlas.json");
  const atlas = JSON.parse(readFileSync(file, "utf8")) as AtlasShape;
  const wanted = new Set(roomIds);
  const intentions = authored(atlas.building?.spatialIntentions, "decision-atlas building.spatialIntentions")
    .filter((item) => item.kind === "open-courtyard");
  for (const room of atlas.rooms ?? []) {
    if (!room.roomId || !wanted.has(room.roomId)) continue;
    intentions.push(...authored(room.spatialIntentions, `decision-atlas ${room.roomId}`));
  }
  return intentions;
}
