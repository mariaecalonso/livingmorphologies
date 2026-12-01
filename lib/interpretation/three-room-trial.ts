/**
 * Provisional three-room geometry for the Architectural Interpretation viewport.
 * The file is a proposal. It is not endorsed, not accepted, and not the exterior roof.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ProvisionalElement, ProvisionalGeometry } from "./pipeline/provisional-model";

export const THREE_ROOM_TRIAL_GEOMETRY_CONTRACT = "three-room-trial-geometry-v1" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "three-room-trial-geometry.json");

type StoredElement = {
  id?: string;
  occupancyId?: string | null;
  zoneId?: string | null;
  note?: string;
  positions?: string;
  indices?: string;
  triangles?: number;
};

type StoredTrial = {
  contract?: string;
  status?: string;
  approved?: boolean;
  exteriorRoof?: string;
  elements?: StoredElement[];
};

export function readThreeRoomTrialElements(): ProvisionalElement[] {
  if (!existsSync(FILE)) return [];
  const body = JSON.parse(readFileSync(FILE, "utf8")) as StoredTrial;
  if (body.contract !== THREE_ROOM_TRIAL_GEOMETRY_CONTRACT || body.status !== "provisional" || body.approved !== false) return [];
  if (body.exteriorRoof !== "excluded") return [];
  return (body.elements ?? []).flatMap((element) => {
    if (!element.id || !element.positions || !element.indices || typeof element.triangles !== "number") return [];
    const geometry: ProvisionalGeometry = {
      positions: element.positions,
      indices: element.indices,
      triangles: element.triangles,
    };
    return [{
      id: element.id,
      material: "architectural-element" as const,
      occupancyId: element.occupancyId ?? null,
      elementKey: element.id,
      replacesOccupancyId: null,
      revisionId: null,
      parentRevisionId: null,
      standing: "provisional",
      execution: "experiment",
      instructionId: null,
      capabilityId: null,
      produces: "new-solid" as const,
      meshRef: `trial:${element.id}`,
      stale: false,
      zoneId: element.zoneId ?? null,
      geometry,
    }];
  });
}
