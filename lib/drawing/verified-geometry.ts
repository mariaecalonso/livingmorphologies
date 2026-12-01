import { readTestVerifiedGeometry } from "./test-model/section";

/**
 * Slots for geometry the slice does not carry yet.
 * Project slices return empty collections.
 * The Drawing Lab Test Model fills them by sectioning its own meshes.
 * Callers draw nothing from an empty collection.
 */

export const VERIFIED_ENCLOSURE_STATUS = "no-verified-enclosure" as const;
export const VERIFIED_OCCUPATION_STATUS = "no-verified-occupation" as const;
export const VERIFIED_SURFACE_STATUS = "no-verified-surface" as const;

export type VerifiedPoint = { x: number; y: number };

export type VerifiedRing = {
  points: VerifiedPoint[];
  /** Open when an enclosure opening breaks the curve. Closed when omitted. */
  closed?: boolean;
};

/** Exterior boundary, in sheet feet. Distinct from the cut mass outline. */
export type VerifiedEnclosureCurve = {
  id: string;
  rings: VerifiedRing[];
};

/** A region with a stated use. A polygon hole is not enough. */
export type VerifiedOccupiedRegion = {
  id: string;
  use: string;
  rings: VerifiedRing[];
};

/** A surface that can take a near or far fill. A projected line is not a surface. */
export type VerifiedSurfaceFace = {
  id: string;
  depth: "near" | "far";
  rings: VerifiedRing[];
};

export type VerifiedGeometry = {
  enclosure: {
    status: typeof VERIFIED_ENCLOSURE_STATUS | "verified";
    curves: readonly VerifiedEnclosureCurve[];
  };
  occupied: {
    status: typeof VERIFIED_OCCUPATION_STATUS | "verified";
    regions: readonly VerifiedOccupiedRegion[];
  };
  surfaces: {
    status: typeof VERIFIED_SURFACE_STATUS | "verified";
    faces: readonly VerifiedSurfaceFace[];
  };
};

const EMPTY_VERIFIED: VerifiedGeometry = {
  enclosure: { status: VERIFIED_ENCLOSURE_STATUS, curves: [] },
  occupied: { status: VERIFIED_OCCUPATION_STATUS, regions: [] },
  surfaces: { status: VERIFIED_SURFACE_STATUS, faces: [] },
};

/**
 * Project slices carry no verified enclosure, occupation, or surface.
 * The Drawing Lab Test Model sections its own meshes when a slice from that model is passed.
 */
export function readVerifiedGeometry(slice?: { assemblyId?: string | null; sourceRevision?: string; plane?: import("@/lib/slicing/evaluated-slice").EvaluatedSlice["plane"]; sheet?: import("@/lib/slicing/evaluated-slice").EvaluatedSlice["sheet"] }): VerifiedGeometry {
  if (!slice || slice.assemblyId !== "drawing-lab-test" || !slice.plane || !slice.sheet || !slice.sourceRevision) return EMPTY_VERIFIED;
  const geometry = readTestVerifiedGeometry({ assemblyId: slice.assemblyId, sourceRevision: slice.sourceRevision, plane: slice.plane, sheet: slice.sheet });
  const enclosureStatus = geometry.enclosure.status;
  const occupiedStatus = geometry.occupied.status;
  const surfaceStatus = geometry.surfaces.status;
  if (
    (enclosureStatus !== "verified" && enclosureStatus !== VERIFIED_ENCLOSURE_STATUS)
    || (occupiedStatus !== "verified" && occupiedStatus !== VERIFIED_OCCUPATION_STATUS)
    || (surfaceStatus !== "verified" && surfaceStatus !== VERIFIED_SURFACE_STATUS)
  ) return EMPTY_VERIFIED;
  const faces: VerifiedSurfaceFace[] = [];
  for (const face of geometry.surfaces.faces) {
    if (face.depth !== "near" && face.depth !== "far") return EMPTY_VERIFIED;
    faces.push({ id: face.id, depth: face.depth, rings: face.rings });
  }
  return {
    enclosure: { status: enclosureStatus, curves: geometry.enclosure.curves },
    occupied: { status: occupiedStatus, regions: geometry.occupied.regions },
    surfaces: { status: surfaceStatus, faces },
  };
}
