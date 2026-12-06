/**
 * Skill 4 adapter. Boolean-unions posed meshes and refines only the joint band.
 * Initial Cluster stays as written. This file calls it and does not change it.
 */
import { SKILL6_PATCH_DEFAULTS, type Skill6Pose, type Vec3 } from "../skill6/contract";
import { closestOnTriangle, dist, hashTriangles, queryHash, readTriangle, type Bounds } from "../skill6/geometry";
import {
  blendPatch,
  collectInterface,
  translateMesh,
  unionSolids,
  type PatchMesh,
} from "../skill6/patch";
import { refineClusterMesh, type RefinedMesh } from "../skill6/refine-mesh";
import type { ArchetypeMesh } from "../skill6/source";

const IDENTITY: Skill6Pose = {
  quarterZ: 0,
  mirrorX: false,
  basis: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  translation: [0, 0, 0],
};

/** Skill 6 pins and clamps Z at 0. A hybrid is not a grounded cluster, so the frame sits above that plane and is reversed. */
const FRAME_CLEARANCE = 2;

export type JointGap = { a: number; b: number; gap: number; patched: boolean; note: string };

export type JointSolidifyResult = {
  mesh: PatchMesh | null;
  unionStatus: string;
  components: number | null;
  cavities: number | null;
  volume: number | null;
  rejected: number[];
  gaps: JointGap[];
  frameLift: number;
  /** Seam samples in the original frame. The refiner fades from these. */
  seam: PatchMesh;
  refined: RefinedMesh | null;
  milliseconds: { gaps: number; patches: number; union: number; refine: number; total: number };
};

function boundsGap(left: PatchMesh, right: PatchMesh) {
  const box = (mesh: PatchMesh) => {
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let index = 0; index < mesh.positions.length; index += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis], mesh.positions[index + axis]);
        max[axis] = Math.max(max[axis], mesh.positions[index + axis]);
      }
    }
    return { min, max };
  };
  const a = box(left);
  const b = box(right);
  const dx = Math.max(0, a.min[0] - b.max[0], b.min[0] - a.max[0]);
  const dy = Math.max(0, a.min[1] - b.max[1], b.min[1] - a.max[1]);
  const dz = Math.max(0, a.min[2] - b.max[2], b.min[2] - a.max[2]);
  return Math.hypot(dx, dy, dz);
}

function weld(mesh: PatchMesh, tolerance = 1e-5): PatchMesh {
  const map = new Map<string, number>();
  const positions: number[] = [];
  const remap = new Int32Array(mesh.positions.length / 3);
  for (let index = 0; index < mesh.positions.length; index += 3) {
    const key = `${Math.round(mesh.positions[index] / tolerance)}:${Math.round(mesh.positions[index + 1] / tolerance)}:${Math.round(mesh.positions[index + 2] / tolerance)}`;
    const found = map.get(key);
    if (found != null) {
      remap[index / 3] = found;
      continue;
    }
    const next = positions.length / 3;
    map.set(key, next);
    remap[index / 3] = next;
    positions.push(mesh.positions[index], mesh.positions[index + 1], mesh.positions[index + 2]);
  }
  const indices: number[] = [];
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const a = remap[mesh.indices[triangle]];
    const b = remap[mesh.indices[triangle + 1]];
    const c = remap[mesh.indices[triangle + 2]];
    if (a === b || b === c || a === c) continue;
    indices.push(a, b, c);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

async function kernelAccepts(mesh: PatchMesh): Promise<boolean> {
  try {
    const probe = await unionSolids([mesh]);
    return Boolean(probe.mesh && probe.status === "NoError");
  } catch {
    return false;
  }
}

/** The kernel throws on a non-manifold part. Try the mesh, then one exact-epsilon weld, then leave it out. */
async function manifoldParts(parts: readonly PatchMesh[]): Promise<{ parts: PatchMesh[]; refused: number[] }> {
  const kept: PatchMesh[] = [];
  const refused: number[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    if (await kernelAccepts(parts[index])) {
      kept.push(parts[index]);
      continue;
    }
    const welded = weld(parts[index]);
    if (await kernelAccepts(welded)) kept.push(welded);
    else refused.push(index);
  }
  return { parts: kept, refused };
}

function lowestZ(parts: readonly PatchMesh[]) {
  let lowest = Infinity;
  for (const mesh of parts) {
    for (let index = 2; index < mesh.positions.length; index += 3) lowest = Math.min(lowest, mesh.positions[index]);
  }
  return lowest;
}

function asWorldArchetype(id: string, mesh: PatchMesh): ArchetypeMesh {
  const triangles = mesh.indices.length / 3;
  const empty: Bounds = { min: [0, 0, 0], max: [0, 0, 0] };
  return {
    archetypeId: id,
    name: id,
    typologyId: "hybrid",
    moduleId: id,
    candidateId: 0,
    continuationId: id,
    triangles,
    positions: mesh.positions,
    indices: mesh.indices,
    tight: empty,
    solidVolume: 0,
    solidVolumeSource: "repaired-mesh",
    cellVoidFraction: null,
    cellVoidSource: "repaired-mesh",
    surfaceArea: 0,
    registration: empty,
    proportions: [0, 0, 0],
    patches: [],
    hash: hashTriangles(mesh.positions, mesh.indices, triangles, 0.55),
  };
}

/** Nearest sampled distance from one mesh to another. Stops early once the pair is already in contact. */
function sampledGap(from: PatchMesh, to: PatchMesh, samples = 1800): number {
  const triangles = to.indices.length / 3;
  const hash = hashTriangles(to.positions, to.indices, triangles, 0.55);
  const step = Math.max(1, Math.floor(from.positions.length / 3 / samples));
  let best = Infinity;
  for (let vertex = 0; vertex < from.positions.length / 3; vertex += step) {
    const point: Vec3 = [from.positions[vertex * 3], from.positions[vertex * 3 + 1], from.positions[vertex * 3 + 2]];
    const near = queryHash(hash, point, 0.9);
    for (const triangle of near) {
      const [a, b, c] = readTriangle(to.positions, to.indices, triangle);
      const closest = closestOnTriangle(point, a, b, c);
      const distance = dist(point, closest);
      if (!Number.isFinite(distance)) continue;
      best = Math.min(best, distance);
      if (best <= 0.05) return best;
    }
  }
  return best;
}

/** Vertices the Boolean introduced. Present only along an intersection. */
function cutVertices(union: PatchMesh, parts: readonly PatchMesh[]): PatchMesh {
  const known = new Set<string>();
  const keyOf = (x: number, y: number, z: number) => `${Math.round(x / 1e-4)}:${Math.round(y / 1e-4)}:${Math.round(z / 1e-4)}`;
  for (const part of parts) {
    for (let index = 0; index < part.positions.length; index += 3) {
      known.add(keyOf(part.positions[index], part.positions[index + 1], part.positions[index + 2]));
    }
  }
  const kept = new Map<string, Vec3>();
  for (let index = 0; index < union.positions.length; index += 3) {
    const point: Vec3 = [union.positions[index], union.positions[index + 1], union.positions[index + 2]];
    if (known.has(keyOf(point[0], point[1], point[2]))) continue;
    const thin = point.map((value) => Math.floor(value / 0.4)).join(":");
    if (!kept.has(thin)) kept.set(thin, point);
  }
  const positions = new Float32Array(kept.size * 3);
  let cursor = 0;
  for (const point of kept.values()) {
    positions[cursor] = point[0];
    positions[cursor + 1] = point[1];
    positions[cursor + 2] = point[2];
    cursor += 3;
  }
  return { positions, indices: new Uint32Array() };
}

/** Contact vertices, thinned to one per 0.4 cell. These are the seam samples the refiner fades from. */
function contactCloud(parts: readonly PatchMesh[], reach = 0.4): PatchMesh {
  const hashes = parts.map((mesh) => hashTriangles(mesh.positions, mesh.indices, mesh.indices.length / 3, 0.55));
  const kept = new Map<string, Vec3>();
  parts.forEach((mesh, index) => {
    const step = Math.max(1, Math.floor(mesh.positions.length / 3 / 8000));
    for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += step) {
      const point: Vec3 = [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
      let close = false;
      for (let other = 0; other < parts.length; other += 1) {
        if (other === index) continue;
        const triangles = queryHash(hashes[other], point, reach);
        for (const triangle of triangles) {
          const [a, b, c] = readTriangle(parts[other].positions, parts[other].indices, triangle);
          if (dist(point, closestOnTriangle(point, a, b, c)) <= reach) {
            close = true;
            break;
          }
        }
        if (close) break;
      }
      if (!close) continue;
      const key = point.map((value) => Math.floor(value / 0.4)).join(":");
      if (!kept.has(key)) kept.set(key, point);
    }
  });
  const positions = new Float32Array(kept.size * 3);
  let cursor = 0;
  for (const point of kept.values()) {
    positions[cursor] = point[0];
    positions[cursor + 1] = point[1];
    positions[cursor + 2] = point[2];
    cursor += 3;
  }
  return { positions, indices: new Uint32Array() };
}

/**
 * Union the posed parts. A residual gap above the direct-contact allowance gets one local blend.
 * Refinement is restricted to the joint band. The temporary ground lift is removed before return.
 */
export async function solidifyJointLocal(parts: readonly PatchMesh[], bridges?: readonly [number, number][]): Promise<JointSolidifyResult> {
  const started = Date.now();
  const minZ = lowestZ(parts);
  const frameLift = minZ < FRAME_CLEARANCE ? FRAME_CLEARANCE - minZ : 0;
  const lifted = parts.map((mesh) => (frameLift === 0 ? mesh : translateMesh(mesh, frameLift)));
  const gapStarted = Date.now();
  const gaps: JointGap[] = [];
  const patches: PatchMesh[] = [];
  const pairs = bridges ?? lifted.flatMap((_, left) => lifted.map((__, right) => (right > left ? [left, right] as [number, number] : null)).filter((pair): pair is [number, number] => pair != null));
  for (const [left, right] of pairs) {
      const separation = boundsGap(lifted[left], lifted[right]);
      if (separation > 0.55) {
        gaps.push({ a: left, b: right, gap: separation, patched: false, note: "Farther than the blend reach. Left for the Boolean." });
        continue;
      }
      const gap = Math.min(sampledGap(lifted[left], lifted[right]), sampledGap(lifted[right], lifted[left]));
      if (gap <= 0.05) {
        gaps.push({ a: left, b: right, gap, patched: false, note: "Overlap or direct contact. Boolean only." });
        continue;
      }
      if (!Number.isFinite(gap) || gap > 0.55) {
        gaps.push({ a: left, b: right, gap: Number.isFinite(gap) ? gap : separation, patched: false, note: Number.isFinite(gap) ? "Farther than the blend reach. Left for the Boolean." : "Samples did not resolve a gap. Boolean only." });
        continue;
      }
      const host = asWorldArchetype(`part-${left}`, lifted[left]);
      const guest = asWorldArchetype(`part-${right}`, lifted[right]);
      const samples = collectInterface(host, guest, IDENTITY, IDENTITY, SKILL6_PATCH_DEFAULTS.regionMinArea);
      const built = blendPatch(host, guest, IDENTITY, IDENTITY, samples, SKILL6_PATCH_DEFAULTS);
      const accepted = Boolean(built.mesh);
      if (accepted && built.mesh) patches.push(built.mesh);
      gaps.push({ a: left, b: right, gap, patched: accepted, note: built.note });
  }
  const patchDone = Date.now();
  const prepared = await manifoldParts([...lifted, ...patches]);
  const union = await unionSolids(prepared.parts);
  union.rejected.push(...prepared.refused);
  const unionDone = Date.now();
  if (!union.mesh) {
    return {
      mesh: null,
      unionStatus: union.status,
      components: union.components,
      cavities: union.cavities,
      volume: union.volume,
      rejected: union.rejected,
      gaps,
      frameLift,
      seam: { positions: new Float32Array(), indices: new Uint32Array() },
      refined: null,
      milliseconds: { gaps: patchDone - gapStarted, patches: patchDone - gapStarted, union: unionDone - patchDone, refine: 0, total: unionDone - started },
    };
  }
  const contact = contactCloud(lifted);
  const seam = contact.positions.length > 0 ? contact : cutVertices(union.mesh, lifted);
  const seamMeshes = seam.positions.length > 0 ? [seam, ...patches] : patches;
  const refined = refineClusterMesh(union.mesh, seamMeshes, { restrictToJoint: true });
  const refineDone = Date.now();
  const mesh = frameLift === 0 ? refined.mesh : translateMesh(refined.mesh, -frameLift);
  const seamHome = frameLift === 0 ? seam : translateMesh(seam, -frameLift);
  return {
    mesh,
    unionStatus: union.rejected.length ? `${union.status}; ${union.rejected.length} parts refused` : union.status,
    components: union.components,
    cavities: union.cavities,
    volume: union.volume,
    rejected: union.rejected,
    gaps,
    frameLift,
    seam: seamHome,
    refined,
    milliseconds: {
      gaps: patchDone - gapStarted,
      patches: patchDone - gapStarted,
      union: unionDone - patchDone,
      refine: refineDone - unionDone,
      total: refineDone - started,
    },
  };
}
