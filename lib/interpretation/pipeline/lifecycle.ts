import type {
  ArchitecturalDependency,
  ArchitecturalIntent,
  ExecutionMode,
  GeometryDecision,
  GeometryInstruction,
  IntentApproval,
  JobRecord,
  RegisteredCapability,
  RevisionRecord,
  ScopeApproval,
  ZoneOwnershipConflict,
  ZoneResolution,
} from "./contracts";
import { isVolumeCategory, PipelineError, stableHash } from "./contracts";
import { compileInstruction } from "./compile";
import type { PipelineInputs } from "./inputs";
import { orderInstructions } from "./order";
import { selectOperation } from "./registry";
import { saveStore, writeMesh, type PipelineStore } from "./store";
import { productionAcceptanceAllowed, validateForAcceptance } from "./validate";
import {
  endorseGeometry,
  invalidateDependents,
  operationInputs,
  parentWorkingRevision,
  predecessorStanding,
  resultElementKey,
  satisfyingRevision,
} from "./working";

function stamp(at?: string) {
  return at ?? new Date().toISOString();
}

function requireVoid(store: PipelineStore) {
  if (!store.document.voidStanding || !store.document.assemblyRevision || !store.document.assemblyId) {
    throw new PipelineError("unbound", "Bind the pipeline inputs before recording revisions.");
  }
  return store.document.voidStanding;
}

export function bindInputs(store: PipelineStore, inputs: PipelineInputs): PipelineStore {
  const previous = store.document.assemblyRevision;
  store.document.assemblyId = inputs.assemblyId;
  store.document.assemblyRevision = inputs.assemblyRevision;
  store.document.voidStanding = inputs.voidStanding;
  store.document.occupancy = inputs.occupancy;
  if (previous && previous !== inputs.assemblyRevision) markStale(store);
  return saveStore(store);
}

export function markStale(store: PipelineStore): PipelineStore {
  const current = store.document.assemblyRevision;
  for (const revision of store.document.revisions) {
    if (revision.lineage && revision.lineage.assemblyRevision !== current) revision.stale = true;
  }
  for (const [key, revisionId] of Object.entries(store.document.workingHeads)) {
    const revision = store.document.revisions.find((item) => item.id === revisionId);
    if (!revision || revision.stale || revision.standing !== "endorsed") delete store.document.workingHeads[key];
  }
  return store;
}

export function recordOriginals(store: PipelineStore): PipelineStore {
  const revisionId = store.document.assemblyRevision;
  const assemblyId = store.document.assemblyId;
  const voidStanding = requireVoid(store);
  if (!revisionId || !assemblyId) throw new PipelineError("unbound", "Bind the pipeline inputs before recording originals.");
  for (const entry of store.document.occupancy) {
    const elementKey = `occupancy:${entry.occupancyId}`;
    let original = store.document.revisions.find((revision) => (
      revision.execution === "source"
      && revision.elementKey === elementKey
      && revision.lineage?.assemblyRevision === revisionId
    ));
    if (!original) {
      original = {
        id: `rev-${stableHash({ kind: "original", elementKey, revisionId }).slice(0, 12)}`,
        standing: "original",
        parentRevisionId: null,
        instructionId: null,
        elementKey,
        execution: "source",
        validated: true,
        unvalidatedReason: null,
        stale: false,
        occupancyIds: [entry.occupancyId],
        meshRef: `source:${entry.programId}/${entry.finishedClusterId}`,
        capabilityId: null,
        parameterHash: null,
        lineage: { assemblyId, assemblyRevision: revisionId, intentRevision: "source", voidStanding },
        supersededBy: null,
        produces: null,
        baseRevisionIds: [],
        replacedHeads: [],
        replacedWorking: [],
      };
      store.document.revisions.push(original);
    }
    const headId = store.document.heads[elementKey];
    const head = headId ? store.document.revisions.find((revision) => revision.id === headId) : undefined;
    if (!head || head.execution === "source") store.document.heads[elementKey] = original.id;
  }
  return saveStore(store);
}

export function recordIntentApproval(
  store: PipelineStore,
  approval: IntentApproval,
): PipelineStore {
  if (!approval.intentId || !approval.intentRevision || !approval.actor) {
    throw new PipelineError("approval", "An intention approval needs an intention, a revision, and an actor.");
  }
  const exists = store.document.intents.some((item) => item.intentId === approval.intentId && item.intentRevision === approval.intentRevision);
  if (!exists) store.document.intents.push(approval);
  return saveStore(store);
}

export function approveScope(store: PipelineStore, approval: ScopeApproval): PipelineStore {
  if (!approval.scopeId || !approval.actor) throw new PipelineError("approval", "A scope approval needs a scope and an actor.");
  const exists = store.document.scopes.some((item) => item.scope === approval.scope && item.scopeId === approval.scopeId);
  if (!exists) store.document.scopes.push(approval);
  return saveStore(store);
}

export function resolveZoneOwner(
  store: PipelineStore,
  resolution: ZoneResolution,
  conflicts: readonly ZoneOwnershipConflict[],
): PipelineStore {
  const conflict = conflicts.find((item) => item.zoneId === resolution.zoneId);
  if (!conflict) throw new PipelineError("zone-resolution", `${resolution.zoneId} is not an unresolved ownership conflict.`);
  if (!conflict.roomIds.includes(resolution.roomId)) {
    throw new PipelineError("zone-resolution", `${resolution.roomId} is not one of the rooms assigned to ${resolution.zoneId}.`);
  }
  store.document.zones = store.document.zones.filter((item) => item.zoneId !== resolution.zoneId);
  store.document.zones.push(resolution);
  return saveStore(store);
}

export function fileInstruction(
  store: PipelineStore,
  intent: ArchitecturalIntent,
  inputs: Pick<PipelineInputs, "assemblyId" | "assemblyRevision" | "voidStanding" | "zones" | "occupancy" | "ownershipConflicts">,
): { store: PipelineStore; instruction: GeometryInstruction } {
  const instruction = compileInstruction(intent, inputs, {
    intents: store.document.intents,
    zones: store.document.zones,
    scopes: store.document.scopes,
  });
  store.document.instructions = [
    ...store.document.instructions.filter((item) => item.id !== instruction.id),
    instruction,
  ];
  return { store: saveStore(store), instruction };
}

export function declareDependency(
  store: PipelineStore,
  input: { predecessorId: string; successorId: string; reason: string; actor: string; at?: string },
): { store: PipelineStore; dependency: ArchitecturalDependency } {
  if (!input.actor) throw new PipelineError("dependency", "A dependency needs an actor.");
  const reason = input.reason.trim();
  if (reason.length < 12) throw new PipelineError("dependency", "A dependency needs an architectural reason.");
  if (input.predecessorId === input.successorId) throw new PipelineError("dependency", "An instruction cannot depend on itself.");
  const known = new Set(store.document.instructions.map((instruction) => instruction.id));
  if (!known.has(input.predecessorId) || !known.has(input.successorId)) {
    throw new PipelineError("dependency", "Both instructions must already be filed.");
  }
  const dependency: ArchitecturalDependency = {
    id: `dep-${stableHash({ predecessorId: input.predecessorId, successorId: input.successorId, reason }).slice(0, 12)}`,
    predecessorId: input.predecessorId,
    successorId: input.successorId,
    reason,
    actor: input.actor,
    at: stamp(input.at),
  };
  const next = [...store.document.dependencies.filter((item) => item.id !== dependency.id), dependency];
  const ordered = orderInstructions(store.document.instructions, next);
  if (ordered.cycle) throw new PipelineError("dependency-cycle", "That dependency would cycle the instructions.");
  store.document.dependencies = next;
  return { store: saveStore(store), dependency };
}

function predecessorState(store: PipelineStore, instructionId: string, mode: ExecutionMode): "withheld" | "waiting" | "satisfied" {
  return predecessorStanding(store, instructionId, mode);
}

function jobBase(instruction: GeometryInstruction, mode: ExecutionMode, at: string, partial: Omit<JobRecord, "contract" | "id" | "instructionId" | "mode" | "at">): JobRecord {
  return {
    contract: "interpretation-pipeline-job-v1",
    id: `job-${stableHash({ instruction: instruction.id, mode, at, status: partial.status }).slice(0, 12)}`,
    instructionId: instruction.id,
    mode,
    at,
    ...partial,
  };
}

export function runJob(
  store: PipelineStore,
  registry: readonly RegisteredCapability[],
  input: { instructionId: string; mode: ExecutionMode; at?: string },
): { store: PipelineStore; job: JobRecord } {
  const voidStanding = requireVoid(store);
  const instruction = store.document.instructions.find((item) => item.id === input.instructionId);
  if (!instruction) throw new PipelineError("instruction-missing", "That instruction is not in the pipeline store.");
  const at = stamp(input.at);
  const order = orderInstructions(store.document.instructions, store.document.dependencies);
  if (order.cycle) throw new PipelineError("dependency-cycle", "The declared dependencies cycle.");
  const undeclared = order.unorderedOverlaps.find((pair) => pair.includes(instruction.id));
  if (undeclared) {
    const other = undeclared[0] === instruction.id ? undeclared[1] : undeclared[0];
    const job = jobBase(instruction, input.mode, at, {
      status: "blocked",
      capabilityId: null,
      geometryGenerated: false,
      validation: "not-run",
      productionAcceptance: "blocked",
      reasons: [`Architectural dependency required with ${other}. Category order is not applied.`],
      revisionId: null,
    });
    store.document.jobs.push(job);
    return { store: saveStore(store), job };
  }
  const waiting = order.edges.filter((edge) => edge.to === instruction.id);
  for (const edge of waiting) {
    const state = predecessorState(store, edge.from, input.mode);
    if (state === "satisfied") continue;
    const job = jobBase(instruction, input.mode, at, {
      status: "blocked",
      capabilityId: null,
      geometryGenerated: false,
      validation: "not-run",
      productionAcceptance: "blocked",
      reasons: [state === "withheld" ? `Predecessor ${edge.from} is withheld.` : `Waiting on ${edge.from}.`],
      revisionId: null,
    });
    store.document.jobs.push(job);
    return { store: saveStore(store), job };
  }
  if (instruction.status === "withheld") {
    const job = jobBase(instruction, input.mode, at, {
      status: "withheld",
      capabilityId: null,
      geometryGenerated: false,
      validation: "not-run",
      productionAcceptance: "not-applicable",
      reasons: instruction.withhold.map((reason) => reason.message),
      revisionId: null,
    });
    store.document.jobs.push(job);
    return { store: saveStore(store), job };
  }
  const selection = selectOperation(registry, instruction, input.mode, voidStanding);
  if (selection.status !== "selected") {
    const report = validateForAcceptance({
      instructionId: instruction.id,
      category: instruction.category,
      mode: input.mode,
      voidStanding,
      geometryGenerated: false,
      ownershipUnresolved: false,
    });
    const job = jobBase(instruction, input.mode, at, {
      status: selection.status,
      capabilityId: null,
      geometryGenerated: false,
      validation: report.validated ? "validated" : "unvalidated",
      productionAcceptance: report.productionAcceptance,
      reasons: [selection.message],
      revisionId: null,
    });
    store.document.jobs.push(job);
    return { store: saveStore(store), job };
  }
  const capability = selection.capability;
  const predecessors = order.edges
    .filter((edge) => edge.to === instruction.id)
    .map((edge) => satisfyingRevision(store, edge.from, input.mode)?.id)
    .filter((id): id is string => Boolean(id));
  const prepared = operationInputs(store, instruction, input.mode, voidStanding, predecessors);
  if (capability.produces === "constraint") {
    const report = validateForAcceptance({
      instructionId: instruction.id,
      category: instruction.category,
      mode: input.mode,
      voidStanding,
      geometryGenerated: false,
      ownershipUnresolved: false,
    });
    const revision = provisionalRevision(store, instruction, input.mode, {
      elementKey: resultElementKey(instruction, "constraint"),
      execution: input.mode === "experiment" ? "experiment" : "constraint",
      capabilityId: capability.id,
      meshRef: null,
      validated: report.validated,
      unvalidatedReason: report.validated ? null : report.issues.filter((issue) => issue.severity !== "record").map((issue) => issue.message).join(" "),
      parameterHash: null,
      occupancyIds: instruction.subjects.sourceRegions.map((region) => region.occupancyId),
      produces: "constraint",
      baseRevisionIds: prepared.baseRevisionIds,
    });
    store.document.revisions.push(revision);
    const job = jobBase(instruction, input.mode, at, {
      status: "provisional",
      capabilityId: capability.id,
      geometryGenerated: false,
      validation: report.validated ? "validated" : "unvalidated",
      productionAcceptance: report.productionAcceptance,
      reasons: ["Constraint recorded. No mesh was generated."],
      revisionId: revision.id,
    });
    store.document.jobs.push(job);
    return { store: saveStore(store), job };
  }
  if (!capability.execute) {
    throw new PipelineError("capability-execute", "The selected capability is available but has no execute function.");
  }
  const result = capability.execute(prepared.context);
  if (result.status !== "produced" || !result.mesh) {
    const job = jobBase(instruction, input.mode, at, {
      status: "failed",
      capabilityId: capability.id,
      geometryGenerated: false,
      validation: "unvalidated",
      productionAcceptance: "blocked",
      reasons: [result.message || "The capability did not produce a mesh."],
      revisionId: null,
    });
    store.document.jobs.push(job);
    return { store: saveStore(store), job };
  }
  const meshRef = writeMesh(store, result.mesh.positions, result.mesh.indices);
  const report = validateForAcceptance({
    instructionId: instruction.id,
    category: instruction.category,
    mode: input.mode,
    voidStanding,
    geometryGenerated: true,
    ownershipUnresolved: false,
  });
  const revision = provisionalRevision(store, instruction, input.mode, {
    elementKey: resultElementKey(instruction, capability.produces),
    execution: input.mode,
    capabilityId: capability.id,
    meshRef,
    validated: report.validated,
    unvalidatedReason: report.validated ? null : report.issues.filter((issue) => issue.severity !== "record").map((issue) => issue.message).join(" "),
    parameterHash: stableHash(result.parameters),
    occupancyIds: [
      ...instruction.subjects.sourceRegions.map((region) => region.occupancyId),
      ...instruction.subjects.towardOccupancyIds,
    ],
    produces: capability.produces,
    baseRevisionIds: prepared.baseRevisionIds,
  });
  store.document.revisions.push(revision);
  const job = jobBase(instruction, input.mode, at, {
    status: "provisional",
    capabilityId: capability.id,
    geometryGenerated: true,
    validation: report.validated ? "validated" : "unvalidated",
    productionAcceptance: report.productionAcceptance,
    reasons: report.issues.filter((issue) => issue.severity !== "record").map((issue) => issue.message),
    revisionId: revision.id,
  });
  store.document.jobs.push(job);
  return { store: saveStore(store), job };
}

function provisionalRevision(
  store: PipelineStore,
  instruction: GeometryInstruction,
  mode: ExecutionMode,
  fields: Pick<RevisionRecord, "elementKey" | "execution" | "capabilityId" | "meshRef" | "validated" | "unvalidatedReason" | "parameterHash" | "occupancyIds" | "produces" | "baseRevisionIds">,
): RevisionRecord {
  return {
    id: `rev-${stableHash({ instruction: instruction.id, elementKey: fields.elementKey, mesh: fields.meshRef, execution: fields.execution, jobs: store.document.jobs.length }).slice(0, 12)}`,
    standing: "provisional",
    parentRevisionId: parentWorkingRevision(store, instruction, mode),
    instructionId: instruction.id,
    stale: false,
    lineage: instruction.lineage,
    supersededBy: null,
    replacedHeads: [],
    replacedWorking: [],
    ...fields,
  };
}

export function decideGeometry(
  store: PipelineStore,
  input: { revisionId: string; decision: "accept" | "reject" | "endorse"; actor: string; at?: string; voidStanding?: PipelineInputs["voidStanding"] },
): { store: PipelineStore; decision: GeometryDecision } {
  if (!input.actor) throw new PipelineError("approval", "A geometry decision needs an actor.");
  const revision = store.document.revisions.find((item) => item.id === input.revisionId);
  if (!revision) throw new PipelineError("revision-missing", "That revision is not in the store.");
  if (input.decision === "endorse") return endorseGeometry(store, input);
  if (revision.standing !== "provisional") throw new PipelineError("revision-standing", "Only a provisional revision can be accepted or rejected.");
  const at = stamp(input.at);
  if (input.decision === "reject") {
    revision.standing = "rejected";
    const decision: GeometryDecision = { revisionId: revision.id, action: "reject", actor: input.actor, at, restoredRevisionId: null };
    store.document.decisions.push(decision);
    return { store: saveStore(store), decision };
  }
  if (revision.execution === "experiment") {
    throw new PipelineError("experiment-not-acceptance", "Experimental geometry stays provisional and unvalidated. It cannot enter the integrated model.");
  }
  const voidStanding = input.voidStanding ?? requireVoid(store);
  const instruction = store.document.instructions.find((item) => item.id === revision.instructionId);
  if (!instruction) throw new PipelineError("instruction-missing", "The revision has no instruction.");
  const report = validateForAcceptance({
    instructionId: instruction.id,
    category: instruction.category,
    mode: "production",
    voidStanding,
    geometryGenerated: revision.meshRef !== null && !revision.meshRef.startsWith("source:"),
    ownershipUnresolved: instruction.withhold.some((reason) => reason.code === "zone-ownership-unresolved"),
  });
  if (isVolumeCategory(instruction.category) && !productionAcceptanceAllowed(report)) {
    throw new PipelineError("production-blocked", report.issues.find((issue) => issue.severity === "block-production")?.message ?? "Production acceptance is blocked.");
  }
  if (revision.execution === "constraint" && !report.validated) {
    throw new PipelineError("production-blocked", "The constraint is not valid for acceptance.");
  }
  if (revision.execution === "production" && !productionAcceptanceAllowed(report)) {
    throw new PipelineError("production-blocked", "The provisional geometry is not eligible for production acceptance.");
  }
  const replaced = elementKeysForAcceptance(revision).map((elementKey) => ({
    elementKey,
    previousRevisionId: store.document.heads[elementKey] ?? null,
  }));
  for (const previous of replaced) {
    if (!previous.previousRevisionId) continue;
    const prior = store.document.revisions.find((item) => item.id === previous.previousRevisionId);
    if (prior && prior.standing === "accepted") {
      prior.standing = "superseded";
      prior.supersededBy = revision.id;
    }
  }
  revision.standing = "accepted";
  revision.replacedHeads = replaced;
  for (const head of replaced) store.document.heads[head.elementKey] = revision.id;
  const decision: GeometryDecision = { revisionId: revision.id, action: "accept", actor: input.actor, at, restoredRevisionId: null };
  store.document.decisions.push(decision);
  return { store: saveStore(store), decision };
}

function elementKeysForAcceptance(revision: RevisionRecord): string[] {
  if (revision.execution === "constraint") return [revision.elementKey];
  const occupancyKeys = revision.occupancyIds.map((id) => `occupancy:${id}`);
  return [...new Set([revision.elementKey, ...occupancyKeys])];
}

export function undoAcceptance(
  store: PipelineStore,
  input: { elementKey: string; actor: string; at?: string },
): { store: PipelineStore; decision: GeometryDecision } {
  if (!input.actor) throw new PipelineError("approval", "Undo needs an actor.");
  const headId = store.document.heads[input.elementKey];
  const revision = headId ? store.document.revisions.find((item) => item.id === headId) : undefined;
  if (!revision || revision.standing !== "accepted") {
    throw new PipelineError("undo", "That element has no accepted revision to undo.");
  }
  invalidateDependents(store, revision.id);
  revision.standing = "superseded";
  const replacement = revision.replacedHeads.find((item) => item.elementKey === input.elementKey);
  const restored = replacement ? replacement.previousRevisionId : revision.parentRevisionId;
  if (restored) store.document.heads[input.elementKey] = restored;
  else delete store.document.heads[input.elementKey];
  for (const head of revision.replacedHeads) {
    if (head.elementKey === input.elementKey) continue;
    if (head.previousRevisionId) store.document.heads[head.elementKey] = head.previousRevisionId;
    else delete store.document.heads[head.elementKey];
  }
  revision.supersededBy = restored;
  const decision: GeometryDecision = {
    revisionId: revision.id,
    action: "undo",
    actor: input.actor,
    at: stamp(input.at),
    restoredRevisionId: restored,
  };
  store.document.decisions.push(decision);
  return { store: saveStore(store), decision };
}
