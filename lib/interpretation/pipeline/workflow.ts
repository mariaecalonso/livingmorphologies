export const LAB_WORKFLOW_CONTRACT = "interpretation-lab-workflow-v1" as const;

export type WorkflowStanding = "implemented" | "pending-integration" | "blocked";

export type WorkflowStage = {
  id: string;
  name: string;
  owner: "existing-lab" | "A02" | "pipeline" | "A01";
  standing: WorkflowStanding;
  note: string;
};

/**
 * The complete Architectural Interpretation Lab workflow.
 * The backend execution pipeline is the orchestration, validation, and approval
 * stages. It does not perform morphological interpretation, author the Atlas,
 * or generate geometry.
 */
export const LAB_WORKFLOW: readonly WorkflowStage[] = [
  {
    id: "morphology",
    name: "Morphological interpretation",
    owner: "existing-lab",
    standing: "pending-integration",
    note: "Role readings and measured conditions already exist outside this pipeline. They are not executed here.",
  },
  {
    id: "atlas",
    name: "Decision Atlas recommendations",
    owner: "A02",
    standing: "pending-integration",
    note: "The Atlas file remains A02's. The pipeline reads an intention and returns accepted context. It does not write recommendations.",
  },
  {
    id: "intention-approval",
    name: "Intention approval",
    owner: "pipeline",
    standing: "implemented",
    note: "recordIntentApproval, approveScope, and an explicit resolveZoneOwner. Shared zones are not resolved automatically.",
  },
  {
    id: "orchestration",
    name: "Pipeline orchestration",
    owner: "pipeline",
    standing: "implemented",
    note: "Compile, declared architectural dependencies, capability selection, and job records.",
  },
  {
    id: "engine",
    name: "Geometry Engine execution",
    owner: "A01",
    standing: "implemented",
    note: "engine.develop is registered for DEVELOP. engine.perimeter remains EXTEND and refuses an exterior roof. execute receives interpretation-geometric-input-v1. The work is floor integration, morphological walls, supports, internal boundaries, circulation, connections, entrances, openings, and internal glazing. Production acceptance stays blocked while the void outer shell is unverified. CONNECT, CARVE, and GLAZE still have no execute function.",
  },
  {
    id: "validation",
    name: "Validation",
    owner: "pipeline",
    standing: "implemented",
    note: "Production acceptance of volume-changing work stays blocked while the void outer shell is unverified. Experiments stay unvalidated.",
  },
  {
    id: "geometry-approval",
    name: "Geometry approval",
    owner: "pipeline",
    standing: "implemented",
    note: "Endorse keeps a provisional experiment on the working heads. Accept, reject, and undo apply to the accepted model. An experiment cannot be accepted.",
  },
  {
    id: "model",
    name: "Progressive architectural model",
    owner: "pipeline",
    standing: "pending-integration",
    note: "interpretation-provisional-model-v1 reads working heads, the Proposed Only refined copies, and the zoning-union floor plate Proposed Only displays. A missing refined part or plate is reported and is not replaced with raw A07 or cell boxes. It does not fulfill the Current Integrated Architectural Model, and the downstream pointer stays null.",
  },
];

export const EXECUTION_PIPELINE_STAGES = ["intention-approval", "orchestration", "validation", "geometry-approval"] as const;
