/**
 * Shared geometric input for the Geometry Engine.
 * A01 reads this from OperationContext. A02's approved intentions and constraint subjects are included as written.
 * This module does not generate geometry, write the Atlas, or write the void cache.
 */
import { resolveSurfaceRegion } from "@/lib/interpretation/engine/region-resolve";
import { readRoomLocations } from "@/lib/interpretation/room-locations";
import type {
  ArchitecturalIntent,
  ExecutionMode,
  GeometricTarget,
  GeometryInstruction,
  GeometrySubjects,
  MorphologyReading,
  PlanPoint,
  ResolvedBase,
  SpatialRelationship,
  VoidShellStanding,
} from "./contracts";
import { intentRevision } from "./contracts";
import { publishedEnclosureConstraints } from "./enclosure-constraints";
import { readSpatialIntentions, THREE_ROOM_TRIAL, type SpatialIntention } from "./scope";
import { communicateSpatialIntentions, zoneEnvelope, type ConstraintScope, type ZoneEnvelope } from "./constraint-geometry";
import { enforcedStaffScope } from "./staff-enforcement";
import { readAtlasIntents } from "./compile";
import type { PipelineStore } from "./store";
import { readStoredVoidMesh } from "./void-report";
import { ENCLOSURE_REFERENCE_CONTRACT, readEnclosureReferenceManifest, readEnclosureReferenceMesh, type EnclosureReferenceMeshName } from "@/lib/interpretation/enclosure-reference";

export const GEOMETRIC_INPUT_CONTRACT = "interpretation-geometric-input-v1" as const;

export type SolidBasis = "endorsed" | "accepted" | "refined" | "missing";

export type GeometricSolid = ResolvedBase & { basis: SolidBasis };

export type GeometricVoid = {
  source: "skill5-placement-network-void-v1";
  cacheFile: string | null;
  standing: VoidShellStanding;
  verified: boolean;
  minimumGapFt: number | null;
  minSolidGapFt: number | null;
  mesh: { positions: Float32Array; indices: Uint32Array } | null;
  message: string;
};

export type RoomZoneGeometry = {
  roomId: string;
  zoneIds: string[];
  occupancyIds: string[];
  boundary: PlanPoint[] | null;
  zones: ZoneEnvelope[];
};

export type ResolvedReading = {
  occupancyId: string;
  regionId: string | null;
  ok: boolean;
  message: string | null;
  triangles: number;
};

export type GeometricConstraint = {
  elementKey: string;
  revisionId: string;
  category: "PROTECT" | "PRESERVE";
  standing: "endorsed" | "accepted";
  subjects: GeometrySubjects;
  zones: ZoneEnvelope[];
};

export type GeometricInput = {
  contract: typeof GEOMETRIC_INPUT_CONTRACT;
  assemblyId: string | null;
  assemblyRevision: string | null;
  mode: ExecutionMode;
  solids: GeometricSolid[];
  voidShell: GeometricVoid;
  rooms: RoomZoneGeometry[];
  roomMessage: string | null;
  readings: ResolvedReading[];
  targets: GeometricTarget[];
  relationships: SpatialRelationship[];
  approvedIntentions: ArchitecturalIntent[];
  /** Unapproved spatial intentions. Approval still lives only in approvedIntentions. */
  spatialIntentions: SpatialIntention[];
  /** Zoning domains for those intentions. A domain is not an approved protected volume. */
  intentionConstraints: ReturnType<typeof communicateSpatialIntentions>;
  constraints: GeometricConstraint[];
  /** Region scope for the Private Staff Lobby. Null on every other room until that case is accepted. */
  constraintScope: ConstraintScope | null;
  endorsedElements: ResolvedBase[];
  /** Provisional enclosure reference. It is not an accepted model and it does not replace the void outer shell. */
  enclosureReference: EnclosureSpatialReference;
  /** Three-room access, air, and boundary constraints from that reference. Null outside the trial. */
  enclosureConstraints: ReturnType<typeof publishedEnclosureConstraints> | null;
};

export type EnclosureDemandPart = "shell" | "roof" | "openings";

export type EnclosureMeshRecord = { file: string; vertices: number; triangles: number };

/** Counts and paths only. Mesh bytes stay on demand. */
export type EnclosureSpatialReference = {
  contract: typeof ENCLOSURE_REFERENCE_CONTRACT;
  version: 1;
  status: "provisional";
  approved: false;
  acceptedModel: false;
  role: "provisional-spatial-reference";
  coordinates: { frame: "site"; x: "east"; y: "up"; z: "north"; unit: "foot" };
  exterior: EnclosureMeshRecord & { role: "provisional-spatial-reference" };
  onDemand: Record<EnclosureDemandPart, EnclosureMeshRecord>;
};

const DEMAND_MESH: Record<EnclosureDemandPart | "exterior", EnclosureReferenceMeshName> = {
  exterior: "exterior",
  shell: "primary",
  roof: "roof",
  openings: "openings",
};

function meshRecord(name: EnclosureReferenceMeshName): EnclosureMeshRecord {
  const record = readEnclosureReferenceManifest().meshes[name];
  return {
    file: `data/interpretation/enclosure-reference/v1/${record.file}`,
    vertices: record.vertices,
    triangles: record.triangles,
  };
}

/** The saved reference. Does not read a mesh. */
export function enclosureSpatialReference(): EnclosureSpatialReference {
  const manifest = readEnclosureReferenceManifest();
  return {
    contract: manifest.contract,
    version: 1,
    status: "provisional",
    approved: false,
    acceptedModel: false,
    role: "provisional-spatial-reference",
    coordinates: manifest.coordinates,
    exterior: { role: "provisional-spatial-reference", ...meshRecord("exterior") },
    onDemand: {
      shell: meshRecord("primary"),
      roof: meshRecord("roof"),
      openings: meshRecord("openings"),
    },
  };
}

/** Read one saved mesh. Exterior is the spatial reference. Shell, roof, and openings are the on-demand parts. */
export function readEnclosureDemand(part: "exterior" | EnclosureDemandPart) {
  return readEnclosureReferenceMesh(DEMAND_MESH[part]);
}

function basisOf(base: ResolvedBase): SolidBasis {
  if (base.origin === "working") return "endorsed";
  if (base.origin === "accepted") return "accepted";
  if (base.mesh) return "refined";
  return "missing";
}

function zonesFor(zoneIds: readonly string[]): ZoneEnvelope[] {
  return zoneIds.flatMap((zoneId) => {
    const envelope = zoneEnvelope(zoneId);
    return envelope ? [envelope] : [];
  });
}

function approvedIntentions(store: PipelineStore): ArchitecturalIntent[] {
  const approvals = new Set(store.document.intents.map((item) => `${item.intentId}:${item.intentRevision}`));
  if (approvals.size === 0) return [];
  return readAtlasIntents().filter((intent) => approvals.has(`${intent.id}:${intentRevision(intent)}`));
}

function constraintOf(
  store: PipelineStore,
  revisionId: string | undefined,
  standing: "endorsed" | "accepted",
): GeometricConstraint | null {
  const revision = store.document.revisions.find((item) => item.id === revisionId);
  if (!revision || revision.stale || revision.produces !== "constraint") return null;
  if (standing === "endorsed" && (revision.standing !== "endorsed" || revision.execution !== "experiment")) return null;
  if (standing === "accepted" && (revision.standing !== "accepted" || revision.execution !== "constraint")) return null;
  const instruction = store.document.instructions.find((item) => item.id === revision.instructionId);
  if (!instruction || (instruction.category !== "PROTECT" && instruction.category !== "PRESERVE")) return null;
  return {
    elementKey: revision.elementKey,
    revisionId: revision.id,
    category: instruction.category,
    standing,
    subjects: instruction.subjects,
    zones: zonesFor(instruction.zoneIds),
  };
}

function constraints(store: PipelineStore, mode: ExecutionMode): GeometricConstraint[] {
  const records: GeometricConstraint[] = [];
  const seen = new Set<string>();
  const add = (record: GeometricConstraint | null) => {
    if (!record || seen.has(record.revisionId)) return;
    seen.add(record.revisionId);
    records.push(record);
  };
  if (mode === "experiment") {
    for (const revisionId of Object.values(store.document.workingHeads)) add(constraintOf(store, revisionId, "endorsed"));
  }
  for (const revisionId of Object.values(store.document.heads)) add(constraintOf(store, revisionId, "accepted"));
  return records.sort((left, right) => left.elementKey.localeCompare(right.elementKey));
}

function readingsOf(instruction: GeometryInstruction, solids: readonly GeometricSolid[]): ResolvedReading[] {
  const meshes = new Map(solids.map((solid) => [solid.occupancyIds[0], solid.mesh]));
  return instruction.subjects.readings.map((reading: MorphologyReading) => {
    const mesh = meshes.get(reading.occupancyId) ?? solids.find((solid) => solid.occupancyIds.includes(reading.occupancyId))?.mesh ?? null;
    if (!mesh) {
      return { occupancyId: reading.occupancyId, regionId: reading.regionId, ok: false, message: `${reading.occupancyId} has no refined or endorsed mesh.`, triangles: 0 };
    }
    const resolved = resolveSurfaceRegion(reading.occupancyId, reading.regionId, mesh.positions, mesh.indices);
    if (!resolved.ok) {
      return { occupancyId: reading.occupancyId, regionId: reading.regionId, ok: false, message: resolved.message, triangles: 0 };
    }
    return {
      occupancyId: reading.occupancyId,
      regionId: reading.regionId,
      ok: true,
      message: null,
      triangles: resolved.region.triangles,
    };
  });
}

function rooms(): { rooms: RoomZoneGeometry[]; roomMessage: string | null } {
  const locations = readRoomLocations();
  if (locations.withheld) return { rooms: [], roomMessage: locations.message };
  return {
    roomMessage: null,
    rooms: locations.rooms.map((room) => ({
      roomId: room.roomId,
      zoneIds: [...room.zoneIds],
      occupancyIds: [...room.occupancyIds],
      boundary: room.boundary ? room.boundary.points.map((point) => ({ x: point.x, z: point.z })) : null,
      zones: zonesFor(room.zoneIds),
    })),
  };
}

function spatialScope(scopeIds: readonly string[]) {
  const trial = THREE_ROOM_TRIAL.rooms.some((id) => scopeIds.includes(id));
  if (trial || scopeIds.length === 0) return THREE_ROOM_TRIAL.rooms;
  return scopeIds;
}

export function assembleGeometricInput(
  store: PipelineStore,
  instruction: GeometryInstruction,
  mode: ExecutionMode,
  voidStanding: VoidShellStanding,
  bases: ResolvedBase[],
  workingGeometry: ResolvedBase[],
): GeometricInput {
  const stored = readStoredVoidMesh();
  const solids = bases.map((base) => ({ ...base, basis: basisOf(base) }));
  const located = rooms();
  const endorsedElements = mode === "experiment"
    ? workingGeometry.filter((item) => !item.elementKey.startsWith("occupancy:") && item.produces !== "constraint")
    : [];
  return {
    contract: GEOMETRIC_INPUT_CONTRACT,
    assemblyId: store.document.assemblyId,
    assemblyRevision: store.document.assemblyRevision,
    mode,
    solids,
    voidShell: {
      source: stored.source,
      cacheFile: stored.cacheFile,
      standing: voidStanding,
      verified: voidStanding === "verified",
      minimumGapFt: stored.minimumGapFt,
      minSolidGapFt: stored.minSolidGapFt,
      mesh: stored.mesh,
      message: stored.message,
    },
    rooms: located.rooms,
    roomMessage: located.roomMessage,
    readings: readingsOf(instruction, solids),
    targets: instruction.subjects.targets,
    relationships: instruction.subjects.relationships,
    approvedIntentions: approvedIntentions(store),
    spatialIntentions: readSpatialIntentions(spatialScope(instruction.scopeIds)),
    intentionConstraints: communicateSpatialIntentions(spatialScope(instruction.scopeIds)),
    constraints: constraints(store, mode),
    constraintScope: instruction.scopeIds.includes("private-staff-lobby") ? enforcedStaffScope() : null,
    endorsedElements,
    enclosureReference: enclosureSpatialReference(),
    enclosureConstraints: THREE_ROOM_TRIAL.rooms.some((id) => spatialScope(instruction.scopeIds).includes(id))
      ? publishedEnclosureConstraints()
      : null,
  };
}
