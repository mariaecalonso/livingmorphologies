import { createHash } from "node:crypto";

/**
 * Shared seam for Architectural Interpretation.
 * The Atlas (A02) supplies ArchitecturalIntent values and reads JobRecord / ValidationReport.
 * The Geometry Engine (A01) registers OperationCapability values.
 * Kernel names stay inside a capability. This module does not generate geometry.
 */
export const PIPELINE_CONTRACT = "interpretation-pipeline-v1" as const;
export const PIPELINE_STORE_CONTRACT = "interpretation-pipeline-store-v1" as const;

export const INTERVENTION_CATEGORIES = ["PROTECT", "PRESERVE", "DEVELOP", "EXTEND", "CONNECT", "CARVE", "GLAZE"] as const;
export type InterventionCategory = (typeof INTERVENTION_CATEGORIES)[number];

/** Categories that can add or remove building volume. Production acceptance waits on a verified void shell. */
export const VOLUME_CATEGORIES = ["DEVELOP", "EXTEND", "CONNECT", "CARVE", "GLAZE"] as const;
export type VolumeCategory = (typeof VOLUME_CATEGORIES)[number];

/** Categories the pipeline can record without a geometry kernel. */
export const CONSTRAINT_CATEGORIES = ["PROTECT", "PRESERVE"] as const;

export const PIPELINE_SCOPES = ["room", "group", "building"] as const;
export type PipelineScope = (typeof PIPELINE_SCOPES)[number];

export const EXECUTION_MODES = ["experiment", "production"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export type VoidShellStanding = "verified" | "missing" | "identity-mismatch" | "pose-unverified";

export type SurfaceRegionRef = {
  occupancyId: string;
  /**
   * Null is the whole solid. A role (`overhead`, `underside`, `wall`, `support`)
   * or `${occupancyId}:region:N` resolves through the surface-region resolver.
   * The Atlas does not yet author these ids.
   */
  regionId: string | null;
};

/** Plan point in site feet. X is east, Z is north. */
export type PlanPoint = { x: number; z: number };

export type EnclosureDomainRef = {
  id: string;
  zoneIds: string[];
  occupancyIds: string[];
  /** Plan boundary of the court. Zone ids do not define this polygon. */
  polygon?: PlanPoint[] | null;
};

export type ProtectedVolumeRef = {
  id: string;
  zoneIds: string[];
  statement: string;
  /** Measurable plan boundary. A statement alone cannot be enforced. */
  polygon?: PlanPoint[] | null;
  minY?: number | null;
  maxY?: number | null;
};

export type OpeningRef = {
  id: string;
  zoneIds: string[];
  occupancyIds: string[];
  /** Plan segment that must remain a free edge. Zone ids do not locate it. */
  segment?: { start: PlanPoint; end: PlanPoint } | null;
};

/** A recorded role on a solid. A null region is the whole solid and is not a measured role. */
export type MorphologyReading = {
  occupancyId: string;
  regionId: string | null;
};

/** A sampled approach between rooms. A null gap was not measured and must not be filled in. */
export type SpatialRelationship = {
  roomId: string;
  zoneIds: string[];
  closestSampledGapFt: number | null;
};

/**
 * measured: a number already recorded on the Atlas.
 * unmeasured: the Atlas names a gap and no existing geometry supplies the number.
 * engine: the future Geometry Engine derives it from the refined morphology and the void.
 */
export type TargetOrigin = "measured" | "unmeasured" | "engine";

/** A number the Atlas recorded, or an explicit gap in that record. */
export type GeometricTarget = {
  id: string;
  value: number | null;
  unresolved: string | null;
  origin: TargetOrigin;
};

/** A multi-sided intervention. A direction from one solid to another is optional, not the shape of every instruction. */
export type GeometrySubjects = {
  sourceRegions: SurfaceRegionRef[];
  enclosureDomains: EnclosureDomainRef[];
  protectedVolumes: ProtectedVolumeRef[];
  openings: OpeningRef[];
  towardOccupancyIds: string[];
  readings: MorphologyReading[];
  relationships: SpatialRelationship[];
  targets: GeometricTarget[];
};

export type ArchitecturalIntent = {
  id: string;
  category: InterventionCategory;
  name: string;
  scope: PipelineScope;
  scopeIds: string[];
  zoneIds: string[];
  subjects: GeometrySubjects;
  /**
   * Names which operation serves this category when more than one is registered.
   * Absent means the category has a single ready operation. The Atlas does not author this yet.
   */
  capabilityId?: string | null;
};

export type InstructionLineage = {
  assemblyId: string;
  assemblyRevision: string;
  intentRevision: string;
  voidStanding: VoidShellStanding;
};

export type WithholdReason = {
  code: "intent-not-approved" | "zone-ownership-unresolved" | "scope-not-approved" | "unknown-occupancy" | "unknown-zone" | "empty-subjects" | "targets-unresolved";
  message: string;
  zoneId?: string;
  roomIds?: string[];
};

export type GeometryInstruction = {
  contract: "interpretation-geometry-instruction-v1";
  id: string;
  intentId: string;
  category: InterventionCategory;
  name: string;
  scope: PipelineScope;
  scopeIds: string[];
  zoneIds: string[];
  subjects: GeometrySubjects;
  capabilityId: string | null;
  status: "ready" | "withheld";
  withhold: WithholdReason[];
  lineage: InstructionLineage;
};

export type ZoneOwnershipConflict = {
  zoneId: string;
  zoneName: string;
  kind: string;
  roomIds: string[];
  zoning: "skill5-designer-zoning-v1";
  assignment: "interpretation-room-locations-v1";
};

export type IntentApproval = {
  intentId: string;
  intentRevision: string;
  actor: string;
  at: string;
};

export type ScopeApproval = {
  scope: "group" | "building";
  scopeId: string;
  actor: string;
  at: string;
};

export type ZoneResolution = {
  zoneId: string;
  roomId: string;
  actor: string;
  at: string;
};

/**
 * An architectural requirement that one instruction is settled before another.
 * Experiment runs settle when the predecessor is endorsed. Production runs still wait for acceptance.
 * Category order does not create this edge.
 */
export type ArchitecturalDependency = {
  id: string;
  predecessorId: string;
  successorId: string;
  reason: string;
  actor: string;
  at: string;
};

export type CapabilityProduces = "constraint" | "derived-copy" | "new-solid" | "opening" | "glazing";

export type OperationCapability = {
  id: string;
  categories: InterventionCategory[];
  scopes: PipelineScope[];
  requires: string[];
  produces: CapabilityProduces;
  defaultForCategory: InterventionCategory[];
  available: boolean;
};

export type OperationMesh = {
  positions: Float32Array;
  indices: Uint32Array;
};

export type OperationResult = {
  status: "produced" | "failed";
  mesh: OperationMesh | null;
  parameters: Record<string, number | string | boolean>;
  message: string;
};

/** A mesh the operation may read. `working` is endorsed experiment geometry. Production bases never use that origin. */
export type ResolvedBase = {
  elementKey: string;
  revisionId: string | null;
  origin: "working" | "accepted" | "source";
  produces: CapabilityProduces | "source";
  occupancyIds: string[];
  category: InterventionCategory | null;
  mesh: OperationMesh | null;
};

export type OperationContext = {
  instruction: GeometryInstruction;
  mode: ExecutionMode;
  /** Shell standing only. The mesh and its unverified identity are on `geometry.voidShell`. */
  voidStanding: VoidShellStanding;
  /**
   * Resolved input for each occupancy the instruction names.
   * Experiment mode prefers an endorsed working mesh, then an accepted production mesh, then the refined copy.
   * Production mode never reads an endorsed mesh.
   */
  bases: ResolvedBase[];
  /**
   * Every endorsed working element while mode is experiment, including modified solids, internal elements, connections, and glazing.
   * Empty during production so an unvalidated mesh cannot be copied into a production result.
   */
  workingGeometry: ResolvedBase[];
  /** Shared geometric input. Production acceptance does not read this as an accepted model. */
  geometry: import("./geometric-input").GeometricInput;
};

export type OperationExecute = (context: OperationContext) => OperationResult;

export type RegisteredCapability = OperationCapability & {
  execute?: OperationExecute;
};

export type Selection =
  | { status: "selected"; capability: RegisteredCapability }
  | { status: "unavailable"; category: InterventionCategory; message: string }
  | { status: "blocked"; category: InterventionCategory; message: string };

export type ValidationSeverity = "block-production" | "mark-unvalidated" | "record";

export type ValidationIssue = {
  code: string;
  severity: ValidationSeverity;
  message: string;
};

export type ValidationReport = {
  contract: "interpretation-pipeline-validation-v1";
  instructionId: string;
  mode: ExecutionMode;
  validated: boolean;
  experimentAllowed: boolean;
  productionAcceptance: "blocked" | "eligible" | "not-applicable";
  issues: ValidationIssue[];
};

export type GeometryStanding = "original" | "provisional" | "endorsed" | "rejected" | "accepted" | "superseded";

export type RevisionExecution = "source" | "experiment" | "production" | "constraint";

export type RevisionRecord = {
  id: string;
  standing: GeometryStanding;
  parentRevisionId: string | null;
  instructionId: string | null;
  elementKey: string;
  execution: RevisionExecution;
  validated: boolean;
  unvalidatedReason: string | null;
  stale: boolean;
  occupancyIds: string[];
  meshRef: string | null;
  capabilityId: string | null;
  parameterHash: string | null;
  lineage: InstructionLineage | null;
  supersededBy: string | null;
  produces: CapabilityProduces | null;
  /** Endorsed or accepted revisions this result was built from. */
  baseRevisionIds: string[];
  /** Heads this acceptance replaced. Undo restores them. */
  replacedHeads: { elementKey: string; previousRevisionId: string | null }[];
  /** Working heads this endorsement replaced. Retract restores them. */
  replacedWorking: { elementKey: string; previousRevisionId: string | null }[];
};

export type JobStatus = "withheld" | "unavailable" | "blocked" | "provisional" | "failed";

export type JobRecord = {
  contract: "interpretation-pipeline-job-v1";
  id: string;
  instructionId: string;
  mode: ExecutionMode;
  status: JobStatus;
  capabilityId: string | null;
  geometryGenerated: boolean;
  validation: "unvalidated" | "validated" | "not-run";
  productionAcceptance: "blocked" | "eligible" | "not-applicable";
  reasons: string[];
  revisionId: string | null;
  at: string;
};

export type GeometryDecision = {
  revisionId: string;
  action: "accept" | "reject" | "undo" | "endorse" | "retract";
  actor: string;
  at: string;
  restoredRevisionId: string | null;
};

export type OccupancyIndexEntry = {
  occupancyId: string;
  zoneId: string;
  programId: string;
  finishedClusterId: string;
};

export function isInterventionCategory(value: unknown): value is InterventionCategory {
  return typeof value === "string" && (INTERVENTION_CATEGORIES as readonly string[]).includes(value);
}

export function isVolumeCategory(value: InterventionCategory): value is VolumeCategory {
  return (VOLUME_CATEGORIES as readonly string[]).includes(value);
}

export function stableString(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableString(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableString(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function stableHash(value: unknown): string {
  return createHash("sha1").update(stableString(value)).digest("hex");
}

export function intentRevision(intent: ArchitecturalIntent): string {
  return stableHash({
    id: intent.id,
    category: intent.category,
    name: intent.name,
    scope: intent.scope,
    scopeIds: intent.scopeIds,
    zoneIds: intent.zoneIds,
    subjects: intent.subjects,
    ...(intent.capabilityId ? { capabilityId: intent.capabilityId } : {}),
  });
}

export function emptySubjects(): GeometrySubjects {
  return {
    sourceRegions: [],
    enclosureDomains: [],
    protectedVolumes: [],
    openings: [],
    towardOccupancyIds: [],
    readings: [],
    relationships: [],
    targets: [],
  };
}

export class PipelineError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PipelineError";
    this.code = code;
  }
}
