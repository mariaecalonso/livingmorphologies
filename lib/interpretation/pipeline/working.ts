import { assembleGeometricInput } from "./geometric-input";
import { readRefinedSolid } from "./provisional-model";
import type {
  CapabilityProduces,
  ExecutionMode,
  GeometryDecision,
  GeometryInstruction,
  InterventionCategory,
  OperationContext,
  ResolvedBase,
  RevisionRecord,
  VoidShellStanding,
} from "./contracts";
import { PipelineError } from "./contracts";
import { readMesh, saveStore, type PipelineStore } from "./store";

function stamp(at?: string) {
  return at ?? new Date().toISOString();
}

function revisionById(store: PipelineStore, id: string | null | undefined) {
  if (!id) return undefined;
  return store.document.revisions.find((revision) => revision.id === id);
}

function categoryOf(store: PipelineStore, revision: RevisionRecord): InterventionCategory | null {
  const instruction = store.document.instructions.find((item) => item.id === revision.instructionId);
  return instruction?.category ?? null;
}

export function subjectOccupancyIds(instruction: GeometryInstruction): string[] {
  return [...new Set([
    ...instruction.subjects.sourceRegions.map((region) => region.occupancyId),
    ...instruction.subjects.towardOccupancyIds,
    ...instruction.subjects.enclosureDomains.flatMap((domain) => domain.occupancyIds),
    ...instruction.subjects.openings.flatMap((opening) => opening.occupancyIds),
  ])].sort();
}

/** Keys an endorsement may move. A new element never takes an occupancy key. */
export function workingElementKeys(revision: RevisionRecord): string[] {
  if (revision.produces === "derived-copy") {
    const keys = revision.occupancyIds.map((id) => `occupancy:${id}`);
    return keys.length > 0 ? [...new Set(keys)] : [revision.elementKey];
  }
  if (revision.produces === "glazing") return [`glazing:${revision.instructionId ?? revision.id}`];
  return [revision.elementKey];
}

export function resultElementKey(instruction: GeometryInstruction, produces: CapabilityProduces): string {
  if (produces === "constraint") return `constraint:${instruction.id}`;
  if (produces === "glazing") return `glazing:${instruction.id}`;
  if (produces === "derived-copy") {
    const occupancyId = instruction.subjects.sourceRegions[0]?.occupancyId;
    return occupancyId ? `occupancy:${occupancyId}` : `part:${instruction.id}`;
  }
  return `part:${instruction.id}`;
}

export function satisfyingRevision(store: PipelineStore, instructionId: string, mode: ExecutionMode): RevisionRecord | null {
  const revisions = store.document.revisions.filter((revision) => revision.instructionId === instructionId && !revision.stale);
  if (mode === "experiment") {
    const endorsed = revisions.find((revision) => revision.standing === "endorsed" && revision.execution === "experiment");
    if (endorsed) return endorsed;
  }
  return revisions.find((revision) => (
    revision.standing === "accepted"
    && (revision.execution === "constraint" || revision.execution === "production")
  )) ?? null;
}

export function predecessorStanding(store: PipelineStore, instructionId: string, mode: ExecutionMode): "withheld" | "waiting" | "satisfied" {
  const instruction = store.document.instructions.find((item) => item.id === instructionId);
  if (!instruction || instruction.status === "withheld") return "withheld";
  return satisfyingRevision(store, instructionId, mode) ? "satisfied" : "waiting";
}

export function parentWorkingRevision(store: PipelineStore, instruction: GeometryInstruction, mode: ExecutionMode): string | null {
  const sourceId = instruction.subjects.sourceRegions[0]?.occupancyId;
  if (!sourceId) return null;
  if (mode === "experiment") {
    const working = revisionById(store, store.document.workingHeads[`occupancy:${sourceId}`]);
    if (working && !working.stale && working.standing === "endorsed") return working.id;
  }
  return store.document.heads[`occupancy:${sourceId}`] ?? null;
}

function occupancyBase(store: PipelineStore, occupancyId: string, mode: ExecutionMode): ResolvedBase {
  const elementKey = `occupancy:${occupancyId}`;
  if (mode === "experiment") {
    const working = revisionById(store, store.document.workingHeads[elementKey]);
    if (working && !working.stale && working.standing === "endorsed") {
      const mesh = readMesh(store, working.meshRef);
      if (mesh) {
        return {
          elementKey,
          revisionId: working.id,
          origin: "working",
          produces: working.produces ?? "derived-copy",
          occupancyIds: working.occupancyIds,
          category: categoryOf(store, working),
          mesh,
        };
      }
    }
  }
  const head = revisionById(store, store.document.heads[elementKey]);
  if (head && !head.stale && head.standing === "accepted" && head.execution === "production") {
    const mesh = readMesh(store, head.meshRef);
    if (mesh) {
      return {
        elementKey,
        revisionId: head.id,
        origin: "accepted",
        produces: head.produces ?? "derived-copy",
        occupancyIds: head.occupancyIds,
        category: categoryOf(store, head),
        mesh,
      };
    }
  }
  const refined = readRefinedSolid(store.document.assemblyId ?? "", occupancyId);
  return {
    elementKey,
    revisionId: head?.execution === "source" ? head.id : null,
    origin: "source",
    produces: "source",
    occupancyIds: [occupancyId],
    category: null,
    mesh: "missing" in refined ? null : { positions: refined.positions, indices: refined.indices },
  };
}

function endorsedWorking(store: PipelineStore): ResolvedBase[] {
  const bases: ResolvedBase[] = [];
  for (const [elementKey, revisionId] of Object.entries(store.document.workingHeads)) {
    const revision = revisionById(store, revisionId);
    if (!revision || revision.stale || revision.standing !== "endorsed") continue;
    bases.push({
      elementKey,
      revisionId: revision.id,
      origin: "working",
      produces: revision.produces ?? "derived-copy",
      occupancyIds: revision.occupancyIds,
      category: categoryOf(store, revision),
      mesh: readMesh(store, revision.meshRef),
    });
  }
  return bases.sort((left, right) => left.elementKey.localeCompare(right.elementKey));
}

export function operationInputs(
  store: PipelineStore,
  instruction: GeometryInstruction,
  mode: ExecutionMode,
  voidStanding: VoidShellStanding,
  predecessorRevisionIds: readonly string[],
): { context: OperationContext; baseRevisionIds: string[] } {
  const occupancyIds = subjectOccupancyIds(instruction);
  const bases = occupancyIds.map((occupancyId) => occupancyBase(store, occupancyId, mode));
  const workingGeometry = mode === "experiment" ? endorsedWorking(store) : [];
  const ids = new Set<string>();
  for (const base of bases) {
    if ((base.origin === "working" || base.origin === "accepted") && base.revisionId) ids.add(base.revisionId);
  }
  if (mode === "experiment") {
    const named = new Set(occupancyIds);
    for (const item of workingGeometry) {
      if (!item.revisionId || item.elementKey.startsWith("occupancy:")) continue;
      if (item.occupancyIds.some((id) => named.has(id))) ids.add(item.revisionId);
    }
    for (const id of predecessorRevisionIds) ids.add(id);
  }
  return {
    context: {
      instruction,
      mode,
      voidStanding,
      bases,
      workingGeometry,
      geometry: assembleGeometricInput(store, instruction, mode, voidStanding, bases, workingGeometry),
    },
    baseRevisionIds: [...ids].sort(),
  };
}

/**
 * Mark experimental results that were built from this revision, then drop their working heads.
 * Accepted heads are left in place. The revision itself is not marked stale.
 */
export function invalidateDependents(store: PipelineStore, revisionId: string, except: ReadonlySet<string> = new Set()): void {
  const queue = [revisionId];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    for (const revision of store.document.revisions) {
      if (except.has(revision.id) || revision.stale) continue;
      if (revision.execution === "source" || revision.execution === "production" || revision.standing === "accepted" || revision.standing === "original") continue;
      const depends = revision.baseRevisionIds.includes(current) || revision.parentRevisionId === current;
      if (!depends) continue;
      revision.stale = true;
      queue.push(revision.id);
    }
  }
  for (const [key, id] of Object.entries(store.document.workingHeads)) {
    const revision = revisionById(store, id);
    if (!revision || revision.stale || revision.standing !== "endorsed") delete store.document.workingHeads[key];
  }
}

export function endorseGeometry(
  store: PipelineStore,
  input: { revisionId: string; actor: string; at?: string },
): { store: PipelineStore; decision: GeometryDecision } {
  if (!input.actor) throw new PipelineError("endorsement", "An architectural endorsement needs an actor.");
  const revision = revisionById(store, input.revisionId);
  if (!revision) throw new PipelineError("revision-missing", "That revision is not in the store.");
  if (revision.stale) throw new PipelineError("endorsement", "A stale revision cannot be endorsed.");
  if (revision.standing !== "provisional") throw new PipelineError("endorsement", "Only a provisional experiment can be endorsed.");
  if (revision.execution !== "experiment") {
    throw new PipelineError("endorsement", "Endorsement is for experimental geometry. Production acceptance is a separate decision.");
  }
  const keys = workingElementKeys(revision);
  const replaced = keys.map((elementKey) => ({
    elementKey,
    previousRevisionId: store.document.workingHeads[elementKey] ?? null,
  }));
  const previousIds = [...new Set(replaced.map((item) => item.previousRevisionId).filter((id): id is string => Boolean(id)))];
  for (const previousId of previousIds) {
    if (previousId === revision.id) continue;
    invalidateDependents(store, previousId, new Set([revision.id]));
  }
  if (revision.stale) throw new PipelineError("endorsement", "The replacement was invalidated by its own predecessor.");
  for (const item of replaced) store.document.workingHeads[item.elementKey] = revision.id;
  for (const previousId of previousIds) {
    if (Object.values(store.document.workingHeads).includes(previousId)) continue;
    const previous = revisionById(store, previousId);
    if (!previous || previous.standing === "accepted") continue;
    previous.standing = "superseded";
    previous.supersededBy = revision.id;
  }
  revision.standing = "endorsed";
  revision.replacedWorking = replaced;
  const decision: GeometryDecision = {
    revisionId: revision.id,
    action: "endorse",
    actor: input.actor,
    at: stamp(input.at),
    restoredRevisionId: null,
  };
  store.document.decisions.push(decision);
  return { store: saveStore(store), decision };
}

export function retractEndorsement(
  store: PipelineStore,
  input: { elementKey: string; actor: string; at?: string },
): { store: PipelineStore; decision: GeometryDecision } {
  if (!input.actor) throw new PipelineError("endorsement", "Retract needs an actor.");
  const headId = store.document.workingHeads[input.elementKey];
  const revision = revisionById(store, headId);
  if (!revision || revision.standing !== "endorsed") {
    throw new PipelineError("endorsement", "That element has no endorsed revision to retract.");
  }
  invalidateDependents(store, revision.id);
  revision.standing = "provisional";
  revision.supersededBy = null;
  let restored: string | null = null;
  for (const item of revision.replacedWorking) {
    if (store.document.workingHeads[item.elementKey] && store.document.workingHeads[item.elementKey] !== revision.id) continue;
    const previous = revisionById(store, item.previousRevisionId);
    if (item.elementKey === input.elementKey) restored = previous && !previous.stale ? previous.id : null;
    if (previous && !previous.stale && (previous.standing === "endorsed" || previous.standing === "superseded")) {
      previous.standing = "endorsed";
      previous.supersededBy = null;
      store.document.workingHeads[item.elementKey] = previous.id;
    } else {
      delete store.document.workingHeads[item.elementKey];
    }
  }
  if (revision.replacedWorking.length === 0) {
    for (const key of workingElementKeys(revision)) {
      if (store.document.workingHeads[key] === revision.id) delete store.document.workingHeads[key];
    }
  }
  const decision: GeometryDecision = {
    revisionId: revision.id,
    action: "retract",
    actor: input.actor,
    at: stamp(input.at),
    restoredRevisionId: restored,
  };
  store.document.decisions.push(decision);
  return { store: saveStore(store), decision };
}
