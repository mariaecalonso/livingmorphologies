import type { ArchitecturalDependency, GeometryInstruction, InterventionCategory, PipelineScope } from "./contracts";
import { INTERVENTION_CATEGORIES } from "./contracts";

const SCOPE_RANK: Record<PipelineScope, number> = { room: 0, group: 1, building: 2 };

export function writeSet(instruction: GeometryInstruction): string[] {
  const keys = [
    ...instruction.subjects.sourceRegions.map((region) => `occupancy:${region.occupancyId}`),
    ...instruction.subjects.towardOccupancyIds.map((id) => `occupancy:${id}`),
    ...instruction.subjects.enclosureDomains.flatMap((domain) => [
      `domain:${domain.id}`,
      ...domain.occupancyIds.map((id) => `occupancy:${id}`),
    ]),
    ...instruction.subjects.protectedVolumes.map((volume) => `volume:${volume.id}`),
    ...instruction.subjects.openings.flatMap((opening) => [
      `opening:${opening.id}`,
      ...opening.occupancyIds.map((id) => `occupancy:${id}`),
    ]),
  ];
  return [...new Set(keys)].sort();
}

export type OrderEdge = { from: string; to: string; reason: string };

export type OrderResult = {
  /** Execution order from declared architectural dependencies. */
  orderedIds: string[];
  edges: OrderEdge[];
  blockedIds: string[];
  /** Pairs that write the same subject and have no declared dependency in either direction. */
  unorderedOverlaps: [string, string][];
  /** Category sequence is advisory. It does not create a blocking edge. */
  categorySuggestion: string[];
  cycle: boolean;
};

function rank(instruction: GeometryInstruction): number {
  const category = INTERVENTION_CATEGORIES.indexOf(instruction.category as InterventionCategory);
  return category * 10 + SCOPE_RANK[instruction.scope];
}

function overlaps(left: GeometryInstruction, right: GeometryInstruction): boolean {
  const keys = new Set(writeSet(left));
  return writeSet(right).some((key) => keys.has(key));
}

export function orderInstructions(
  instructions: readonly GeometryInstruction[],
  dependencies: readonly ArchitecturalDependency[] = [],
): OrderResult {
  const byId = new Map(instructions.map((instruction) => [instruction.id, instruction]));
  const edges: OrderEdge[] = [];
  for (const dependency of dependencies) {
    if (!byId.has(dependency.predecessorId) || !byId.has(dependency.successorId)) continue;
    edges.push({
      from: dependency.predecessorId,
      to: dependency.successorId,
      reason: dependency.reason,
    });
  }
  const unorderedOverlaps: [string, string][] = [];
  for (let index = 0; index < instructions.length; index += 1) {
    for (let later = index + 1; later < instructions.length; later += 1) {
      const left = instructions[index];
      const right = instructions[later];
      if (!overlaps(left, right)) continue;
      const declared = edges.some((edge) => (
        (edge.from === left.id && edge.to === right.id) || (edge.from === right.id && edge.to === left.id)
      ));
      if (!declared) {
        const pair = [left.id, right.id].sort() as [string, string];
        unorderedOverlaps.push(pair);
      }
    }
  }
  const incoming = new Map<string, number>(instructions.map((instruction) => [instruction.id, 0]));
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    next.set(edge.from, [...(next.get(edge.from) ?? []), edge.to]);
  }
  const ready = instructions.filter((instruction) => (incoming.get(instruction.id) ?? 0) === 0).map((instruction) => instruction.id).sort();
  const orderedIds: string[] = [];
  while (ready.length > 0) {
    const id = ready.shift()!;
    orderedIds.push(id);
    for (const successor of next.get(id) ?? []) {
      const count = (incoming.get(successor) ?? 1) - 1;
      incoming.set(successor, count);
      if (count === 0) {
        ready.push(successor);
        ready.sort();
      }
    }
  }
  return {
    orderedIds,
    edges,
    blockedIds: instructions.filter((instruction) => instruction.status === "withheld").map((instruction) => instruction.id),
    unorderedOverlaps,
    categorySuggestion: [...instructions].sort((left, right) => rank(left) - rank(right) || left.id.localeCompare(right.id)).map((instruction) => instruction.id),
    cycle: orderedIds.length !== instructions.length,
  };
}
