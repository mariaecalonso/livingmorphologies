/**
 * Milestone 3 geometric development.
 *
 * Works on a derived copy of a Skill 4 shrinkwrap. The stored file and its
 * index buffer are never written. Analytical normal arrays from the reading
 * are not treated as an editable solid.
 */
import type { Manifold, ManifoldToplevel } from "manifold-3d/manifold";
import { castRay, solidField, type BuildingAnalysis } from "./analyze-building";
import type { Vec3 } from "./building";
import { connectedRegions, type SurfaceRegion } from "./regions";
import { loadFinishedOccupancyMesh, posedAnalysisPositions } from "./selected-assembly";

export const DEVELOPMENT_CONTRACT = "architectural-interpretation-development-v1" as const;

/** A recess deeper than this, relative to the measured chord, is treated as a puncture. */
const RECESS_DEPTH = 1;
const RECESS_OUTSIDE = 0.15;
const RECESS_RADIUS = 2.1;
const MIN_CHORD = 4;
const MIN_AREA = 24;
const MAX_SLOPE = 12;
const MAX_Z_SPAN = 2;

/** An open gap can be studied as a local link only inside these limits. */
const LOCAL_GAP_FEET = 8;
const LOCAL_RISE_FEET = 4;

export type RepairReport = {
  boundaryEdges: number;
  nonManifoldEdges: number;
  orientationConflicts: number;
  trianglesFlipped: number;
  kernelStatus: string;
  algebraicVolume: number;
  kernelVolume: number;
  genus: number;
};

export type CrownSelection = {
  regionId: string;
  area: number;
  slopeDeg: number;
  zSpan: number;
  centroid: Vec3;
  normal: Vec3;
  chordFeet: number;
  triangles: number;
};

export type DerivedMesh = {
  positions: Float32Array;
  indices: Uint32Array;
  triangles: number;
  volume: number;
  genus: number;
  volumeRemoved: number;
  components: number;
};

export type ConnectionAssessment = {
  clusterIds: [string, string];
  existingConnection: false;
  horizontalGapFeet: number | null;
  groundDeltaFeet: number | null;
  blockedBy: string | null;
  decision: "blocked" | "preserve-candidate" | "not-a-candidate";
  reason: string;
  generated: false;
};

export type DevelopmentResult = {
  contract: typeof DEVELOPMENT_CONTRACT;
  generated: boolean;
  programId: string;
  clusterId: string;
  meshFile: string;
  repair: RepairReport | null;
  region: CrownSelection | null;
  operation: "crown-recess" | null;
  depthFeet: number | null;
  derived: DerivedMesh | null;
  failure: string | null;
  limitations: string[];
};

type MeshBuffers = { positions: Float32Array; indices: Uint32Array };

let kernelPromise: Promise<ManifoldToplevel> | null = null;

function kernel() {
  kernelPromise ??= import("manifold-3d/manifold").then(async (mod) => {
    const wasm = await mod.default();
    wasm.setup();
    return wasm;
  });
  return kernelPromise;
}

function edgeCounts(indices: Uint32Array) {
  const counts = new Map<string, number>();
  for (let index = 0; index < indices.length; index += 3) {
    const corners = [indices[index], indices[index + 1], indices[index + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      if (a === b) continue;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of counts.values()) {
    if (count === 1) boundaryEdges += 1;
    else if (count !== 2) nonManifoldEdges += 1;
  }
  return { boundaryEdges, nonManifoldEdges };
}

function algebraicVolume(positions: Float32Array, indices: Uint32Array) {
  let volume = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const ia = indices[index] * 3;
    const ib = indices[index + 1] * 3;
    const ic = indices[index + 2] * 3;
    const ax = positions[ia];
    const ay = positions[ia + 1];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const by = positions[ib + 1];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cy = positions[ic + 1];
    const cz = positions[ic + 2];
    volume += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return volume / 6;
}

function faceNormal(positions: Float32Array, a: number, b: number, c: number): Vec3 {
  const ia = a * 3;
  const ib = b * 3;
  const ic = c * 3;
  const ux = positions[ib] - positions[ia];
  const uy = positions[ib + 1] - positions[ia + 1];
  const uz = positions[ib + 2] - positions[ia + 2];
  const vx = positions[ic] - positions[ia];
  const vy = positions[ic + 1] - positions[ia + 1];
  const vz = positions[ic + 2] - positions[ia + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

/**
 * One consistent orientation on a copy of the index buffer.
 * Neighboring triangles must cross each shared edge in opposite directions.
 * The seed is flipped when a point just off its front is inside the solid.
 */
export function orientClosedCopy(positions: Float32Array, indices: Uint32Array): {
  indices: Uint32Array;
  flipped: number;
  conflicts: number;
  unvisited: number;
} {
  const triangleCount = indices.length / 3;
  const edges = new Map<string, { triangle: number; from: number; to: number }[]>();
  const touch = (triangle: number, from: number, to: number) => {
    const key = from < to ? `${from}:${to}` : `${to}:${from}`;
    const list = edges.get(key) ?? [];
    list.push({ triangle, from, to });
    edges.set(key, list);
  };
  let seed = 0;
  let seedArea = -1;
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const a = indices[triangle * 3];
    const b = indices[triangle * 3 + 1];
    const c = indices[triangle * 3 + 2];
    touch(triangle, a, b);
    touch(triangle, b, c);
    touch(triangle, c, a);
    const normal = faceNormal(positions, a, b, c);
    const area = Math.hypot(normal[0], normal[1], normal[2]) / 2;
    if (area > seedArea) {
      seedArea = area;
      seed = triangle;
    }
  }
  const flipped = new Uint8Array(triangleCount);
  const seen = new Uint8Array(triangleCount);
  const seedCorners = [indices[seed * 3], indices[seed * 3 + 1], indices[seed * 3 + 2]];
  const seedNormal = faceNormal(positions, seedCorners[0], seedCorners[1], seedCorners[2]);
  const seedLength = Math.hypot(seedNormal[0], seedNormal[1], seedNormal[2]) || 1;
  const front: Vec3 = [0, 1, 2].map((axis) => (
    (positions[seedCorners[0] * 3 + axis] + positions[seedCorners[1] * 3 + axis] + positions[seedCorners[2] * 3 + axis]) / 3
    + seedNormal[axis] / seedLength * 0.2
  )) as Vec3;
  const field = solidField(positions, indices);
  if (field(front) > 0) flipped[seed] = 1;
  const queue = [seed];
  seen[seed] = 1;
  let conflicts = 0;
  while (queue.length > 0) {
    const triangle = queue.pop() as number;
    const corners = [indices[triangle * 3], indices[triangle * 3 + 1], indices[triangle * 3 + 2]];
    if (flipped[triangle]) corners.reverse();
    for (let edge = 0; edge < 3; edge += 1) {
      const from = corners[edge];
      const to = corners[(edge + 1) % 3];
      const key = from < to ? `${from}:${to}` : `${to}:${from}`;
      for (const other of edges.get(key) ?? []) {
        if (other.triangle === triangle) continue;
        const shouldFlip = other.from === to && other.to === from ? 0 : 1;
        if (seen[other.triangle]) {
          if (flipped[other.triangle] !== shouldFlip) conflicts += 1;
          continue;
        }
        flipped[other.triangle] = shouldFlip;
        seen[other.triangle] = 1;
        queue.push(other.triangle);
      }
    }
  }
  const copy = new Uint32Array(indices);
  let flipCount = 0;
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    if (!flipped[triangle]) continue;
    const swap = copy[triangle * 3 + 1];
    copy[triangle * 3 + 1] = copy[triangle * 3 + 2];
    copy[triangle * 3 + 2] = swap;
    flipCount += 1;
  }
  if (algebraicVolume(positions, copy) < 0) {
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const swap = copy[triangle * 3 + 1];
      copy[triangle * 3 + 1] = copy[triangle * 3 + 2];
      copy[triangle * 3 + 2] = swap;
    }
    flipCount = triangleCount - flipCount;
  }
  let unvisited = 0;
  for (let triangle = 0; triangle < triangleCount; triangle += 1) if (!seen[triangle]) unvisited += 1;
  return { indices: copy, flipped: flipCount, conflicts, unvisited };
}

function selectCrown(positions: Float32Array, indices: Uint32Array, meshFile: string): { region: SurfaceRegion; chord: number } | { failure: string } {
  const regions = connectedRegions("working-copy", meshFile, positions, indices, false);
  const candidates = regions.filter((region) => region.facing === "up" && region.area >= MIN_AREA && region.slopeDeg <= MAX_SLOPE && region.zSpan <= MAX_Z_SPAN);
  candidates.sort((left, right) => right.area - left.area);
  const region = candidates[0];
  if (!region) return { failure: "No upward region is large enough, flat enough, and vertically tight enough to adapt." };
  const inward: Vec3 = [-region.normal[0], -region.normal[1], -region.normal[2]];
  const origin: Vec3 = [
    region.centroid[0] - region.normal[0] * 0.08,
    region.centroid[1] - region.normal[1] * 0.08,
    region.centroid[2] - region.normal[2] * 0.08,
  ];
  const field = solidField(positions, indices);
  if (field(origin) <= 0) return { failure: "The sample under the chosen crown is not inside the solid, so the patch is not adapted." };
  const chord = castRay(positions, indices, origin, inward, 1e6);
  if (chord == null || chord + 0.08 < MIN_CHORD) {
    return { failure: `The crown's inward chord is ${chord == null ? "unmeasured" : chord.toFixed(2)} ft, below ${MIN_CHORD} ft, so a recess could puncture the mass.` };
  }
  return { region, chord: chord + 0.08 };
}

function alignedCorners(positions: Float32Array, indices: Uint32Array, triangle: number, outward: Vec3): [number, number, number] {
  let a = indices[triangle * 3];
  let b = indices[triangle * 3 + 1];
  let c = indices[triangle * 3 + 2];
  const normal = faceNormal(positions, a, b, c);
  if (normal[0] * outward[0] + normal[1] * outward[1] + normal[2] * outward[2] < 0) {
    const swap = b;
    b = c;
    c = swap;
  }
  return [a, b, c];
}

/** A thin solid whose outer cap is the chosen patch, pushed just outside, and whose inner cap is the same patch set back. */
function centralTriangles(positions: Float32Array, indices: Uint32Array, region: SurfaceRegion): number[] {
  const chosen: number[] = [];
  const normal = region.normal;
  for (const triangle of region.triangleIds) {
    const a = indices[triangle * 3];
    const b = indices[triangle * 3 + 1];
    const c = indices[triangle * 3 + 2];
    const centroid = [0, 1, 2].map((axis) => (
      positions[a * 3 + axis] + positions[b * 3 + axis] + positions[c * 3 + axis]
    ) / 3);
    const offset = centroid.map((value, axis) => value - region.centroid[axis]);
    const along = offset[0] * normal[0] + offset[1] * normal[1] + offset[2] * normal[2];
    const planar = Math.hypot(
      offset[0] - normal[0] * along,
      offset[1] - normal[1] * along,
      offset[2] - normal[2] * along,
    );
    if (planar <= RECESS_RADIUS) chosen.push(triangle);
  }
  return chosen;
}

function crownPrism(positions: Float32Array, indices: Uint32Array, region: SurfaceRegion): MeshBuffers | null {
  const outward = region.normal;
  const out: number[] = [];
  const tris: number[] = [];
  const topOf = new Map<number, number>();
  const bottomOf = new Map<number, number>();
  const place = (vertex: number, along: number) => {
    const cache = along > 0 ? topOf : bottomOf;
    const existing = cache.get(vertex);
    if (existing != null) return existing;
    const id = out.length / 3;
    cache.set(vertex, id);
    out.push(
      positions[vertex * 3] + outward[0] * along,
      positions[vertex * 3 + 1] + outward[1] * along,
      positions[vertex * 3 + 2] + outward[2] * along,
    );
    return id;
  };
  const directed = new Map<string, number>();
  const patch = centralTriangles(positions, indices, region);
  if (patch.length < 8) return null;
  for (const triangle of patch) {
    const [a, b, c] = alignedCorners(positions, indices, triangle, outward);
    const top = [place(a, RECESS_OUTSIDE), place(b, RECESS_OUTSIDE), place(c, RECESS_OUTSIDE)];
    const bottom = [place(a, -RECESS_DEPTH), place(b, -RECESS_DEPTH), place(c, -RECESS_DEPTH)];
    tris.push(top[0], top[1], top[2]);
    tris.push(bottom[0], bottom[2], bottom[1]);
    const corners = [a, b, c];
    for (let edge = 0; edge < 3; edge += 1) {
      const from = corners[edge];
      const to = corners[(edge + 1) % 3];
      const forward = `${from}:${to}`;
      const back = `${to}:${from}`;
      if (directed.has(back)) directed.delete(back);
      else directed.set(forward, 1);
    }
  }
  for (const key of directed.keys()) {
    const [from, to] = key.split(":").map(Number);
    const topFrom = place(from, RECESS_OUTSIDE);
    const topTo = place(to, RECESS_OUTSIDE);
    const bottomFrom = place(from, -RECESS_DEPTH);
    const bottomTo = place(to, -RECESS_DEPTH);
    tris.push(topTo, topFrom, bottomFrom);
    tris.push(topTo, bottomFrom, bottomTo);
  }
  if (tris.length < 3) return null;
  return { positions: Float32Array.from(out), indices: Uint32Array.from(tris) };
}

function readMesh(solid: Manifold): MeshBuffers | null {
  if (solid.status() !== "NoError" || solid.isEmpty() || !Number.isFinite(solid.volume())) return null;
  const raw = solid.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let vertex = 0; vertex < count; vertex += 1) {
    positions[vertex * 3] = raw.vertProperties[vertex * stride];
    positions[vertex * 3 + 1] = raw.vertProperties[vertex * stride + 1];
    positions[vertex * 3 + 2] = raw.vertProperties[vertex * stride + 2];
  }
  return { positions, indices: new Uint32Array(raw.triVerts) };
}

function boundsOf(positions: Float32Array) {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[index + axis]);
      max[axis] = Math.max(max[axis], positions[index + axis]);
    }
  }
  return { min, max };
}

/**
 * Adapt the largest suitable upward crown by setting that patch back into the mass.
 * The cutter is the patch itself, not a floor plate. A failed Boolean stays a failure.
 */
export async function developCrownRecess(programId: string, clusterId: string, pose: { x: number; y: number; z: number; rotationY: number }): Promise<DevelopmentResult> {
  const loaded = loadFinishedOccupancyMesh(programId, clusterId);
  const base: DevelopmentResult = {
    contract: DEVELOPMENT_CONTRACT,
    generated: false,
    programId,
    clusterId,
    meshFile: loaded?.file ?? "",
    repair: null,
    region: null,
    operation: null,
    depthFeet: null,
    derived: null,
    failure: null,
    limitations: [
      "The recess is a geometric setback of one measured crown. It is not a floor, a rated opening, or a structural thinning.",
      "Accessibility, drainage, and structure are unresolved.",
    ],
  };
  if (!loaded) return { ...base, failure: "The finished cluster has no stored mesh." };
  const sourcePositions = posedAnalysisPositions(loaded.positions, pose);
  const topology = edgeCounts(loaded.indices);
  if (topology.boundaryEdges > 0 || topology.nonManifoldEdges > 0) {
    return { ...base, failure: `The stored mesh is not a closed manifold (${topology.boundaryEdges} boundary edges, ${topology.nonManifoldEdges} non-manifold edges).` };
  }
  const oriented = orientClosedCopy(sourcePositions, loaded.indices);
  if (oriented.conflicts > 0 || oriented.unvisited > 0) {
    return {
      ...base,
      failure: `Winding could not be made consistent (${oriented.conflicts} conflicts, ${oriented.unvisited} unvisited triangles). No substitute solid was built.`,
    };
  }
  const wasm = await kernel();
  const trash: { delete(): void }[] = [];
  const own = <T extends { delete(): void }>(value: T) => {
    trash.push(value);
    return value;
  };
  try {
    let source: Manifold;
    try {
      source = own(wasm.Manifold.ofMesh(new wasm.Mesh({
        numProp: 3,
        vertProperties: sourcePositions,
        triVerts: oriented.indices,
      })));
    } catch (error) {
      const message = error instanceof Error ? error.message : "not manifold";
      return { ...base, failure: `The oriented copy is not editable (${message}). The stored file was not replaced.` };
    }
    if (source.status() !== "NoError") return { ...base, failure: `The oriented copy is not editable (${source.status()}).` };
    const repair: RepairReport = {
      ...topology,
      orientationConflicts: oriented.conflicts,
      trianglesFlipped: oriented.flipped,
      kernelStatus: source.status(),
      algebraicVolume: algebraicVolume(sourcePositions, oriented.indices),
      kernelVolume: source.volume(),
      genus: source.genus(),
    };
    const chosen = selectCrown(sourcePositions, oriented.indices, loaded.file);
    if ("failure" in chosen) return { ...base, repair, failure: chosen.failure };
    const region = chosen.region;
    const selection: CrownSelection = {
      regionId: region.id,
      area: region.area,
      slopeDeg: region.slopeDeg,
      zSpan: region.zSpan,
      centroid: region.centroid,
      normal: region.normal,
      chordFeet: chosen.chord,
      triangles: region.triangles,
    };
    if (RECESS_DEPTH > chosen.chord * 0.45) {
      return { ...base, repair, region: selection, failure: "The fixed recess depth is too large for the measured chord. No opening was cut." };
    }
    const prism = crownPrism(sourcePositions, oriented.indices, region);
    if (!prism) return { ...base, repair, region: selection, failure: "The crown patch did not produce a cutter." };
    let tool: Manifold;
    try {
      tool = own(wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: prism.positions, triVerts: prism.indices })));
    } catch (error) {
      const message = error instanceof Error ? error.message : "not manifold";
      return { ...base, repair, region: selection, operation: "crown-recess", failure: `The crown cutter is not a solid (${message}). No box was substituted.` };
    }
    if (tool.status() !== "NoError" || tool.volume() < 1) {
      return { ...base, repair, region: selection, operation: "crown-recess", failure: "The crown cutter has no solid volume. No box was substituted." };
    }
    const carved = own(source.subtract(tool));
    if (carved.status() !== "NoError") {
      return { ...base, repair, region: selection, operation: "crown-recess", failure: `The recess Boolean failed (${carved.status()}).` };
    }
    const mesh = readMesh(carved);
    const pieces = carved.decompose();
    pieces.forEach((piece) => own(piece));
    const removed = source.volume() - carved.volume();
    if (!mesh || pieces.length !== 1 || carved.genus() !== source.genus() || removed < 8 || removed > region.area * RECESS_DEPTH * 1.8) {
      return {
        ...base,
        repair,
        region: selection,
        operation: "crown-recess",
        depthFeet: RECESS_DEPTH,
        failure: `The recess did not stay a single local setback (components ${pieces.length}, genus ${carved.genus()} from ${source.genus()}, volume removed ${removed.toFixed(1)}).`,
      };
    }
    const sourceBounds = boundsOf(sourcePositions);
    const derivedBounds = boundsOf(mesh.positions);
    for (let axis = 0; axis < 3; axis += 1) {
      if (derivedBounds.max[axis] > sourceBounds.max[axis] + 0.2 || derivedBounds.min[axis] < sourceBounds.min[axis] - 0.2) {
        return { ...base, repair, region: selection, operation: "crown-recess", failure: "The derived solid grew outside the source bounds." };
      }
    }
    return {
      ...base,
      generated: true,
      repair,
      region: selection,
      operation: "crown-recess",
      depthFeet: RECESS_DEPTH,
      derived: {
        positions: mesh.positions,
        indices: mesh.indices,
        triangles: mesh.indices.length / 3,
        volume: carved.volume(),
        genus: carved.genus(),
        volumeRemoved: removed,
        components: pieces.length,
      },
      failure: null,
    };
  } finally {
    trash.forEach((item) => item.delete());
  }
}

function numeric(report: BuildingAnalysis, id: string, key: string): number | null {
  const value = report.findings.find((item) => item.id === id)?.values[key];
  return typeof value === "number" ? value : null;
}

/** Decisions only. This milestone does not emit a connector mesh. */
export function assessPlacedConnections(report: BuildingAnalysis): ConnectionAssessment[] {
  const assessments: ConnectionAssessment[] = [];
  for (let left = 0; left < report.sources.length; left += 1) {
    for (let right = left + 1; right < report.sources.length; right += 1) {
      const a = report.sources[left].id;
      const b = report.sources[right].id;
      const relation = report.findings.find((item) => item.id === `${a}__${b}:relation`);
      const clearance = report.findings.find((item) => item.id === `${a}__${b}:clearance`);
      const gap = numeric(report, `${a}__${b}:clearance`, "lowerFeet");
      const ground = numeric(report, `${a}__${b}:relation`, "groundDeltaFeet");
      const blockedBy = typeof clearance?.values.blockedBy === "string" ? clearance.values.blockedBy : null;
      const open = clearance?.values.openInterval === 1;
      let decision: ConnectionAssessment["decision"] = "not-a-candidate";
      let reason = "The pair has no measured open interval.";
      if (blockedBy) {
        decision = "blocked";
        reason = `${blockedBy} occupies the interval. An apparent link between ${a} and ${b} is not generated.`;
      } else if (relation?.values.intervalClass === "overlapping") {
        decision = "not-a-candidate";
        reason = "Overlapping bounds are not an existing joint and are not turned into one.";
      } else if (open && gap != null && ground != null && gap <= LOCAL_GAP_FEET && Math.abs(ground) <= LOCAL_RISE_FEET) {
        decision = "preserve-candidate";
        reason = "The gap is short enough to study later. This milestone does not extrude a connector from proximity alone.";
      } else if (open && gap != null && ground != null) {
        decision = "preserve-candidate";
        reason = `Open separation is ${gap.toFixed(1)} ft with a ground difference of ${ground.toFixed(1)} ft. A localized walking link is not supported, and no bridge is generated.`;
      }
      assessments.push({
        clusterIds: [a, b],
        existingConnection: false,
        horizontalGapFeet: gap,
        groundDeltaFeet: ground,
        blockedBy,
        decision,
        reason,
        generated: false,
      });
    }
  }
  return assessments;
}
