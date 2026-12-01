/**
 * Architectural Interpretation pipeline.
 *
 * Atlas (A02) sends intentions to /api/interpretation/pipeline and reads accepted context.
 * Geometry Engine (A01) registers an operation in process with installCapability.
 * engine.develop serves DEVELOP. engine.perimeter remains EXTEND and refuses an exterior roof. GLAZE, CONNECT, and CARVE stay unavailable until an
 * execute function is registered. When a category has more than one operation, the instruction names the capability.
 * Experiment runs receive endorsed working meshes. HTTP cannot mark a category available.
 */
export {
  CONSTRAINT_CATEGORIES,
  EXECUTION_MODES,
  INTERVENTION_CATEGORIES,
  PIPELINE_CONTRACT,
  PIPELINE_SCOPES,
  PIPELINE_STORE_CONTRACT,
  PipelineError,
  VOLUME_CATEGORIES,
  emptySubjects,
  intentRevision,
  isInterventionCategory,
  isVolumeCategory,
  stableHash,
} from "./contracts";
export type {
  ArchitecturalIntent,
  CapabilityProduces,
  EnclosureDomainRef,
  ExecutionMode,
  GeometryDecision,
  GeometryInstruction,
  GeometryStanding,
  GeometrySubjects,
  IntentApproval,
  InterventionCategory,
  JobRecord,
  OccupancyIndexEntry,
  OpeningRef,
  OperationCapability,
  OperationContext,
  OperationExecute,
  OperationMesh,
  OperationResult,
  ResolvedBase,
  PipelineScope,
  PlanPoint,
  ProtectedVolumeRef,
  RegisteredCapability,
  RevisionExecution,
  RevisionRecord,
  ScopeApproval,
  Selection,
  SurfaceRegionRef,
  ValidationIssue,
  ValidationReport,
  VoidShellStanding,
  VolumeCategory,
  WithholdReason,
  ZoneOwnershipConflict,
  ZoneResolution,
  ArchitecturalDependency,
} from "./contracts";
export { compileInstruction, intentFromAtlasRoom, readAtlasIntent } from "./compile";
export { readAtlasDocument, readPipelineInputs } from "./inputs";
export type { PipelineInputs } from "./inputs";
export { acceptedContext } from "./context";
export type { AcceptedHead, WorkingHead } from "./context";
export { currentRegistry, installCapability, publishedRegistry, CAPABILITY_REGISTRATION_CONTRACT, REMOTE_REGISTRATION_REFUSAL } from "./registration";
export type { CapabilityRegistration } from "./registration";
export { readStoredVoidMesh, readVoidVerification } from "./void-report";
export type { StoredVoidMesh, VoidVerification, VoidRequirement } from "./void-report";
export { assembleGeometricInput, enclosureSpatialReference, GEOMETRIC_INPUT_CONTRACT, readEnclosureDemand } from "./geometric-input";
export { enclosureHandoff, ENCLOSURE_HANDOFF_CONTRACT } from "./enclosure-handoff";
export type { EnclosureHandoff, EnclosureHandoffRequirement } from "./enclosure-handoff";
export { INTERPRETATION_SCOPE_CONTRACT, OPERATION_SCOPE, readSpatialIntentions, SPATIAL_INTENTION_KINDS, THREE_ROOM_TRIAL } from "./scope";
export type { SpatialIntention, SpatialIntentionKind } from "./scope";
export type { EnclosureDemandPart, EnclosureSpatialReference, GeometricConstraint, GeometricInput, GeometricSolid, GeometricVoid, ResolvedReading, RoomZoneGeometry, SolidBasis } from "./geometric-input";
export { EXECUTION_PIPELINE_STAGES, LAB_WORKFLOW, LAB_WORKFLOW_CONTRACT } from "./workflow";
export type { WorkflowStage, WorkflowStanding } from "./workflow";
export { approveScope, bindInputs, decideGeometry, declareDependency, fileInstruction, markStale, recordIntentApproval, recordOriginals, resolveZoneOwner, runJob, undoAcceptance } from "./lifecycle";
export { endorseGeometry, operationInputs, retractEndorsement, subjectOccupancyIds, workingElementKeys } from "./working";
export { orderInstructions, writeSet } from "./order";
export type { OrderEdge, OrderResult } from "./order";
export { duplicateZoneIds, roomZonesMissingFromZoning, zoneOwnershipConflicts } from "./ownership";
export { createRegistry, listedCategories, registerCapability, selectOperation } from "./registry";
export { assembleProvisionalModel, PROVISIONAL_COORDINATES, PROVISIONAL_FLOOR_MESH_REF, PROVISIONAL_MATERIALS, PROVISIONAL_MODEL_CONTRACT, readDisplayedFloorPlate, readProvisionalModel, readRefinedSolid, readStoredSharedFloor } from "./provisional-model";
export type { FloorPlate, MissingRefinedPart, ProvisionalElement, ProvisionalGeometry, ProvisionalMaterial, ProvisionalModel, RefinedSolid, StoredFloor } from "./provisional-model";
export { loadStore, pipelineRoot, saveStore } from "./store";
export type { PipelineDocument, PipelineStore } from "./store";
export { productionAcceptanceAllowed, validateForAcceptance } from "./validate";
