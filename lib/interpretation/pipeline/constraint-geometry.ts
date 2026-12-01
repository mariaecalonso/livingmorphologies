import { readFileSync } from "node:fs";
import path from "node:path";
import type { PlanPoint, ProtectedVolumeRef } from "./contracts";
import { readSpatialIntentions, type SpatialIntention } from "./scope";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { designerZoningForNetwork } from "@/lib/skill5/designer-zoning";

/**
 * Enforceable geometry for PROTECT and PRESERVE.
 * A zoning ring is a provisional envelope. It is not the habitable volume.
 * Region protection is scoped per room. The Private Staff Lobby is the reference case.
 * This module does not write the void, the zoning, or the refined meshes, and it does not approve an intention.
 */

export type ZoneEnvelope = {
  zoneId: string;
  polygon: PlanPoint[];
  minY: number;
  maxY: number;
};

export type OpenSkyZone = ZoneEnvelope & {
  standing: "provisional";
  note: string;
};

const MOVE_FT = 1e-4;

let envelopes: Map<string, ZoneEnvelope> | null = null;

function loadEnvelopes() {
  if (envelopes) return envelopes;
  const assembly = selectedClusterAssembly();
  const regions = assembly ? designerZoningForNetwork(assembly.selectedNetworkId) : [];
  envelopes = new Map();
  for (const region of regions) {
    if (region.points.length < 3 || !Number.isFinite(region.baseFt) || !Number.isFinite(region.heightFt) || region.heightFt <= 0) continue;
    envelopes.set(region.id, {
      zoneId: region.id,
      polygon: region.points.map((point) => ({ x: point.x, z: point.z })),
      minY: region.baseFt,
      maxY: region.baseFt + region.heightFt,
    });
  }
  return envelopes;
}

export function zoneEnvelope(zoneId: string): ZoneEnvelope | null {
  return loadEnvelopes().get(zoneId) ?? null;
}

/** Courtyard polygons the floor draft already keeps open to the sky. The record is provisional, not a new requirement. */
export function openSkyZones(): OpenSkyZone[] {
  const file = path.join(process.cwd(), "data", "interpretation", "decision-atlas.json");
  const document = JSON.parse(readFileSync(file, "utf8")) as { building?: { outdoorCourtyard?: { zoneIds?: unknown } } };
  const ids = Array.isArray(document.building?.outdoorCourtyard?.zoneIds)
    ? document.building.outdoorCourtyard.zoneIds.filter((id): id is string => typeof id === "string")
    : [];
  return ids.flatMap((zoneId) => {
    const envelope = zoneEnvelope(zoneId);
    if (!envelope) return [];
    return [{
      ...envelope,
      standing: "provisional" as const,
      note: "The floor draft keeps this courtyard open to the sky. No later intention covers it. It is not an approved decision.",
    }];
  });
}

export function pointInsideRing(ring: readonly PlanPoint[], x: number, z: number) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[index];
    const b = ring[previous];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z + 1e-12) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * A new point violates a habitable envelope when it lies inside the plan ring and between the zone base and the zone height.
 * A point above the zone height is an overhead and is not a violation. Protection does not forbid an overhead extension.
 */
export function entersHabitableEnvelope(point: { x: number; y: number; z: number }, volume: Pick<ProtectedVolumeRef, "polygon" | "minY" | "maxY">) {
  if (!volume.polygon || volume.polygon.length < 3 || volume.minY == null || volume.maxY == null) return false;
  if (point.y < volume.minY || point.y >= volume.maxY) return false;
  return pointInsideRing(volume.polygon, point.x, point.z);
}

export const CONSTRAINT_SCOPE_CONTRACT = "interpretation-constraint-scope-v1" as const;

export type RegionDisposition = "protected" | "developable" | "recorded";

/** A named region from an existing morphology reading. A null area was not split out of a group total. */
export type ScopedRegion = {
  occupancyId: string | null;
  regionId: string;
  disposition: RegionDisposition;
  areaSf: number | null;
  trianglesLocated: boolean;
  note: string;
};

export type ConstraintScope = {
  contract: typeof CONSTRAINT_SCOPE_CONTRACT;
  roomId: "private-staff-lobby";
  appliedBuildingWide: false;
  preserve: {
    entireSolid: false;
    reason: string;
    sourceOccupancyIds: string[];
    regions: ScopedRegion[];
  };
  protect: {
    habitable: {
      areaSf: 1530;
      polygon: null;
      located: false;
      minSampleClearanceFt: 8;
      note: string;
    };
    zoningEnvelopes: Array<ZoneEnvelope & { standing: "provisional"; habitable: false; areaSf: number }>;
    voidShell: { standing: "pose-unverified"; locatesHabitableSpace: false; note: string };
    /** Candidate air from the refined footprints, the zoning rings, and the stored void. Null until enforcement is attached. */
    habitableCandidate: HabitableCandidate | null;
  };
  /** Support triangles from the surface-region resolver. Null until enforcement is attached. */
  preservationMasks: PreservationMask[] | null;
  /** Unapproved Atlas intentions for this room. A zoning domain is not the measured habitable volume. */
  spatialIntentions: SpatialIntention[];
};

export type PreservationMask = {
  occupancyId: string;
  classifierRole: "support";
  standing: "provisional";
  method: "interpretation-surface-region-resolver-v1";
  triangles: number;
  areaSf: number;
  recordedSupportSf: 184;
  columnLocated: false;
};

export type HabitableCandidate = {
  standing: "provisional";
  cellFt: number;
  solidCells: number;
  airCells: number;
  airSf: number;
  recordedAirSf: 1530;
  voidVerticesInAir: number;
  voidStanding: "pose-unverified";
  note: string;
};

const STAFF_REGIONS: ScopedRegion[] = [
  { occupancyId: "occ-z15--1", regionId: "column", disposition: "protected", areaSf: 37, trianglesLocated: false, note: "One shaft, 7 ft high and about 2.5 ft in radius." },
  { occupancyId: "occ-z15--3", regionId: "column", disposition: "protected", areaSf: 37, trianglesLocated: false, note: "One shaft, 7 ft high and about 2.5 ft in radius." },
  { occupancyId: "occ-z15--5", regionId: "column", disposition: "protected", areaSf: 37, trianglesLocated: false, note: "One shaft, 7 ft high and about 2.5 ft in radius." },
  { occupancyId: null, regionId: "support", disposition: "protected", areaSf: 184, trianglesLocated: false, note: "Ground contact on occ-z15--1, occ-z15--3, and occ-z15--5. The 184 sf is the group. It is not split per solid." },
  { occupancyId: "occ-z15--3", regionId: "facing-overhead", disposition: "developable", areaSf: 146, trianglesLocated: false, note: "Elevated surface the facing-overhead extension already names." },
  { occupancyId: "occ-z15--5", regionId: "facing-overhead", disposition: "developable", areaSf: 198, trianglesLocated: false, note: "Elevated surface the facing-overhead extension already names." },
  { occupancyId: "occ-z15--3", regionId: "overhead", disposition: "developable", areaSf: 99, trianglesLocated: false, note: "Downward surface above 8 ft with open space beneath." },
  { occupancyId: "occ-z15--5", regionId: "overhead", disposition: "developable", areaSf: 141, trianglesLocated: false, note: "Downward surface above 8 ft with open space beneath." },
  { occupancyId: "occ-z15--1", regionId: "overhead", disposition: "developable", areaSf: 141, trianglesLocated: false, note: "The same overhead reading. This solid is not the designated extension pair." },
  { occupancyId: "occ-z15--3", regionId: "rim", disposition: "developable", areaSf: 615, trianglesLocated: false, note: "Named on the facing-overhead extension." },
  { occupancyId: "occ-z15--5", regionId: "rim", disposition: "developable", areaSf: 223, trianglesLocated: false, note: "Named on the facing-overhead extension." },
  { occupancyId: "occ-z15--3", regionId: "unassigned", disposition: "developable", areaSf: 2630, trianglesLocated: false, note: "About 2,630 sf. The reading leaves it available as wall or boundary." },
  { occupancyId: "occ-z15--3", regionId: "crown", disposition: "recorded", areaSf: 346, trianglesLocated: false, note: "Upward skin within 6 ft of a soffit. Not locked and not a development subject." },
  { occupancyId: "occ-z15--5", regionId: "crown", disposition: "recorded", areaSf: 444, trianglesLocated: false, note: "Upward skin within 6 ft of a soffit. Not locked and not a development subject." },
];

function ringArea(ring: readonly PlanPoint[]) {
  let sum = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const from = ring[index];
    const to = ring[(index + 1) % ring.length];
    sum += from.x * to.z - to.x * from.z;
  }
  return Math.abs(sum) / 2;
}

/** The Private Staff Lobby reference. Other rooms are not given this region split. */
export function staffLobbyConstraintScope(): ConstraintScope {
  const zoningEnvelopes = ["z15", "z13"].flatMap((zoneId) => {
    const envelope = zoneEnvelope(zoneId);
    if (!envelope) return [];
    return [{ ...envelope, standing: "provisional" as const, habitable: false as const, areaSf: Math.round(ringArea(envelope.polygon)) }];
  });
  return {
    contract: CONSTRAINT_SCOPE_CONTRACT,
    roomId: "private-staff-lobby",
    appliedBuildingWide: false,
    preserve: {
      entireSolid: false,
      reason: "The four solids stay the source. The reading locks columns and supports, and leaves facing overheads, rims, and unassigned surface available. No sentence locks an entire solid.",
      sourceOccupancyIds: ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"],
      regions: STAFF_REGIONS,
    },
    protect: {
      habitable: {
        areaSf: 1530,
        polygon: null,
        located: false,
        minSampleClearanceFt: 8,
        note: "Inside z15 and z13, within 42 ft of the elevated midpoint and outside the solids, about 1,530 sf has nothing overhead. The sample window boundary is not stored.",
      },
      zoningEnvelopes,
      voidShell: {
        standing: "pose-unverified",
        locatesHabitableSpace: false,
        note: "The stored void can be read. Its poses are unverified, so it does not locate the 1,530 sf of habitable air.",
      },
      habitableCandidate: null,
    },
    preservationMasks: null,
    spatialIntentions: readSpatialIntentions(["private-staff-lobby"]),
  };
}

export const CONSTRAINT_COMMUNICATION_CONTRACT = "interpretation-constraint-communication-v1" as const;

/** Zoning domains that carry the Atlas spatial intentions. None of these volumes is approved or measured as habitable air. */
export function communicateSpatialIntentions(roomIds: readonly string[]) {
  const intentions = readSpatialIntentions(roomIds);
  const zoneIds = [...new Set(intentions.flatMap((item) => item.zoneIds))];
  return {
    contract: CONSTRAINT_COMMUNICATION_CONTRACT,
    approved: false as const,
    intentions,
    domains: zoneIds.flatMap((zoneId) => {
      const envelope = zoneEnvelope(zoneId);
      if (!envelope) return [];
      return [{
        ...envelope,
        standing: "provisional" as const,
        habitable: false as const,
        note: "Zoning domain for a spatial intention. Not a measured habitable volume.",
      }];
    }),
  };
}

export function regionDisposition(scope: ConstraintScope, occupancyId: string, regionId: string): RegionDisposition | null {
  const match = scope.preserve.regions.find((region) => region.regionId === regionId && (region.occupancyId === occupancyId || region.occupancyId === null));
  return match?.disposition ?? null;
}

/** A generator may change a region only when the staff reading marks it developable. An entire solid is not developable as a whole. */
export function mayDevelopRegion(scope: ConstraintScope, occupancyId: string, regionId: string | null) {
  if (regionId === null) return false;
  return regionDisposition(scope, occupancyId, regionId) === "developable";
}

/** A preserved solid is unchanged when every vertex stays on the refined mesh. Use this only where entireSolid is true. */
export function preserveChanged(before: Float32Array, after: Float32Array) {
  if (before.length !== after.length) return true;
  for (let index = 0; index < before.length; index += 1) {
    if (Math.abs(before[index] - after[index]) > MOVE_FT) return true;
  }
  return false;
}
