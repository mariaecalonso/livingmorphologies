/**
 * Slots for geometry the slice does not carry yet.
 * Readers return empty collections until a verified source exists.
 * Callers draw nothing from an empty collection.
 */

export const VERIFIED_ENCLOSURE_STATUS = "no-verified-enclosure" as const;
export const VERIFIED_OCCUPATION_STATUS = "no-verified-occupation" as const;
export const VERIFIED_SURFACE_STATUS = "no-verified-surface" as const;

export type VerifiedPoint = { x: number; y: number };

export type VerifiedRing = {
  points: VerifiedPoint[];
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

/** The evaluated slice has none of these fields. The layers stay empty. */
export function readVerifiedGeometry(): VerifiedGeometry {
  return {
    enclosure: { status: VERIFIED_ENCLOSURE_STATUS, curves: [] },
    occupied: { status: VERIFIED_OCCUPATION_STATUS, regions: [] },
    surfaces: { status: VERIFIED_SURFACE_STATUS, faces: [] },
  };
}
