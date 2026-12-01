import type { PipelineStore } from "./store";

export const ACCEPTED_CONTEXT_CONTRACT = "interpretation-accepted-context-v1" as const;

export type AcceptedHead = {
  elementKey: string;
  revisionId: string;
  standing: string;
  execution: string;
  meshRef: string | null;
  instructionId: string | null;
  intentId: string | null;
  category: string | null;
  validated: boolean;
  stale: boolean;
  occupancyIds: string[];
};

export type WorkingHead = {
  elementKey: string;
  revisionId: string;
  standing: string;
  execution: string;
  produces: string | null;
  meshRef: string | null;
  instructionId: string | null;
  category: string | null;
  occupancyIds: string[];
  stale: boolean;
};

/**
 * The accepted model and the provisional working building are separate.
 * engineBases, constraintsInForce, and acceptedGeometry are the only production-current geometry.
 * workingGeometry lists endorsed experiments. It is not acceptance.
 * This does not write the Atlas.
 */
export function acceptedContext(store: PipelineStore) {
  const heads: AcceptedHead[] = Object.entries(store.document.heads).map(([elementKey, revisionId]) => {
    const revision = store.document.revisions.find((item) => item.id === revisionId);
    const instruction = store.document.instructions.find((item) => item.id === revision?.instructionId);
    return {
      elementKey,
      revisionId,
      standing: revision?.standing ?? "missing",
      execution: revision?.execution ?? "missing",
      meshRef: revision?.meshRef ?? null,
      instructionId: revision?.instructionId ?? null,
      intentId: instruction?.intentId ?? null,
      category: instruction?.category ?? null,
      validated: revision?.validated ?? false,
      stale: revision?.stale ?? false,
      occupancyIds: revision?.occupancyIds ?? [],
    };
  });
  const excluded = store.document.revisions
    .filter((revision) => revision.standing === "provisional" || revision.standing === "rejected" || revision.execution === "experiment")
    .map((revision) => ({
      revisionId: revision.id,
      standing: revision.standing,
      execution: revision.execution,
      instructionId: revision.instructionId,
    }));
  return {
    contract: ACCEPTED_CONTEXT_CONTRACT,
    assemblyId: store.document.assemblyId,
    assemblyRevision: store.document.assemblyRevision,
    voidStanding: store.document.voidStanding,
    engineBases: heads.filter((head) => head.elementKey.startsWith("occupancy:") && (head.execution === "source" || head.execution === "production") && head.standing !== "superseded"),
    constraintsInForce: heads.filter((head) => head.execution === "constraint" && head.standing === "accepted" && !head.stale),
    acceptedGeometry: heads.filter((head) => head.execution === "production" && head.standing === "accepted" && !head.stale),
    excludedFromCurrent: excluded,
    workingGeometry: Object.entries(store.document.workingHeads).flatMap(([elementKey, revisionId]): WorkingHead[] => {
      const revision = store.document.revisions.find((item) => item.id === revisionId);
      if (!revision || revision.standing !== "endorsed" || revision.stale) return [];
      const instruction = store.document.instructions.find((item) => item.id === revision.instructionId);
      return [{
        elementKey,
        revisionId,
        standing: revision.standing,
        execution: revision.execution,
        produces: revision.produces,
        meshRef: revision.meshRef,
        instructionId: revision.instructionId,
        category: instruction?.category ?? null,
        occupancyIds: revision.occupancyIds,
        stale: revision.stale,
      }];
    }),
    guidance: {
      atlas: "The accepted model is engineBases, constraintsInForce, and acceptedGeometry. workingGeometry is the provisional building and is not accepted.",
      engine: "Experiment solids use the endorsed working mesh, then an accepted mesh, then the refined copy. Production solids use an accepted mesh, then the refined copy. context.geometry also carries the stored void mesh and its standing, room zoning, readings, approved intentions, constraints, and endorsed elements.",
    },
  };
}
