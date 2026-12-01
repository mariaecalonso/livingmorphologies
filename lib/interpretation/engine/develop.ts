import type { GeometryInstruction, OperationResult, RegisteredCapability, ResolvedBase } from "@/lib/interpretation/pipeline/contracts";
import { partitionSurfaceRoles, ROLE_CODE } from "./region-resolve";

export const DEVELOP_CAPABILITY_ID = "engine.develop" as const;
export const DEVELOP_CONTRACT = "interpretation-develop-building-v1" as const;

const PASSES = 10;
const FACTOR = 0.4;
const MAX_MOVE_FT = 0.55;

export type DevelopedMorphology = {
  positions: Float32Array;
  indices: Uint32Array;
  labels: Uint8Array;
  maxMoveFt: number;
  meanMoveFt: number;
  supportMaxMoveFt: number;
  roleArea: { overhead: number; wall: number; support: number; underside: number };
  largestShare: { overhead: number; wall: number; support: number; underside: number };
};

/**
 * Develop one solid in place. Supports stay on the source.
 * Wall and overhead vertices move only inside their region, and never more than 0.55 ft.
 */
export function developMorphology(sourcePositions: Float32Array, indices: Uint32Array): DevelopedMorphology {
  const partition = partitionSurfaceRoles(sourcePositions, indices);
  const vertexCount = sourcePositions.length / 3;
  const tally = new Uint16Array(vertexCount * 5);
  for (let triangle = 0; triangle < partition.labels.length; triangle += 1) {
    const code = partition.labels[triangle];
    for (let corner = 0; corner < 3; corner += 1) tally[indices[triangle * 3 + corner] * 5 + code] += 1;
  }
  const pin = new Uint8Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const base = vertex * 5;
    const support = tally[base + ROLE_CODE.support];
    const underside = tally[base + ROLE_CODE.underside];
    const wall = tally[base + ROLE_CODE.wall];
    const overhead = tally[base + ROLE_CODE.overhead];
    const architectural = (wall > 0 ? 1 : 0) + (overhead > 0 ? 1 : 0);
    if (support > 0 || underside > 0 || architectural !== 1) pin[vertex] = 1;
  }
  const positions = Float32Array.from(sourcePositions);
  let maxMoveFt = 0;
  let moveSum = 0;
  let moved = 0;
  for (let pass = 0; pass < PASSES; pass += 1) {
    const sum = new Float32Array(sourcePositions.length);
    const count = new Uint16Array(vertexCount);
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const a = indices[triangle];
      const b = indices[triangle + 1];
      const c = indices[triangle + 2];
      for (const [from, to] of [[a, b], [b, a], [b, c], [c, b], [c, a], [a, c]] as const) {
        sum[from * 3] += positions[to * 3];
        sum[from * 3 + 1] += positions[to * 3 + 1];
        sum[from * 3 + 2] += positions[to * 3 + 2];
        count[from] += 1;
      }
    }
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      if (pin[vertex] || count[vertex] === 0) continue;
      const index = vertex * 3;
      const next = [
        positions[index] + FACTOR * (sum[index] / count[vertex] - positions[index]),
        positions[index + 1] + FACTOR * (sum[index + 1] / count[vertex] - positions[index + 1]),
        positions[index + 2] + FACTOR * (sum[index + 2] / count[vertex] - positions[index + 2]),
      ];
      const reach = Math.hypot(next[0] - sourcePositions[index], next[1] - sourcePositions[index + 1], next[2] - sourcePositions[index + 2]);
      const scale = reach > MAX_MOVE_FT ? MAX_MOVE_FT / reach : 1;
      positions[index] = sourcePositions[index] + (next[0] - sourcePositions[index]) * scale;
      positions[index + 1] = sourcePositions[index + 1] + (next[1] - sourcePositions[index + 1]) * scale;
      positions[index + 2] = sourcePositions[index + 2] + (next[2] - sourcePositions[index + 2]) * scale;
    }
  }
  let supportMax = 0;
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const index = vertex * 3;
    const distance = Math.hypot(
      positions[index] - sourcePositions[index],
      positions[index + 1] - sourcePositions[index + 1],
      positions[index + 2] - sourcePositions[index + 2],
    );
    if (tally[vertex * 5 + ROLE_CODE.support] > 0) supportMax = Math.max(supportMax, distance);
    if (distance > 0) {
      maxMoveFt = Math.max(maxMoveFt, distance);
      moveSum += distance;
      moved += 1;
    }
  }
  return {
    positions,
    indices,
    labels: partition.labels,
    maxMoveFt,
    meanMoveFt: moved ? moveSum / moved : 0,
    supportMaxMoveFt: supportMax,
    roleArea: partition.roleArea,
    largestShare: partition.largestShare,
  };
}

function inheritedSolid(occupancyId: string, bases: readonly ResolvedBase[]) {
  const base = bases.find((item) => item.mesh && item.elementKey === `occupancy:${occupancyId}`);
  if (base?.mesh) return { mesh: base.mesh, origin: base.origin };
  return null;
}

export function developFromInstruction(instruction: GeometryInstruction, bases: readonly ResolvedBase[] = []): OperationResult {
  const sources = [...new Set(instruction.subjects.sourceRegions.map((region) => region.occupancyId))];
  if (sources.length !== 1) {
    return {
      status: "failed",
      mesh: null,
      parameters: { sourceCount: sources.length },
      message: "DEVELOP takes one solid. A building pass runs that operation on each placed cluster.",
    };
  }
  const inherited = inheritedSolid(sources[0], bases);
  if (!inherited) {
    return { status: "failed", mesh: null, parameters: {}, message: `${sources[0]} has no refined copy. Raw A07 is not used.` };
  }
  const developed = developMorphology(inherited.mesh.positions, inherited.mesh.indices);
  return {
    status: "produced",
    mesh: { positions: developed.positions, indices: developed.indices },
    parameters: {
      maxMoveFt: Number(developed.maxMoveFt.toFixed(3)),
      meanMoveFt: Number(developed.meanMoveFt.toFixed(3)),
      supportMaxMoveFt: Number(developed.supportMaxMoveFt.toFixed(3)),
      provisional: true,
      inherited: inherited.origin === "working",
    },
    message: "Provisional developed copy. Supports stay on the source. Walls and overheads are faired within 0.55 ft. This is not an accepted model.",
  };
}

export function developCapability(): RegisteredCapability {
  return {
    id: DEVELOP_CAPABILITY_ID,
    categories: ["DEVELOP"],
    scopes: ["room", "group", "building"],
    requires: ["verified-void-shell"],
    produces: "derived-copy",
    defaultForCategory: [],
    available: true,
    execute: (context) => developFromInstruction(context.instruction, context.bases),
  };
}
