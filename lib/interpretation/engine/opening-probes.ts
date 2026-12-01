/**
 * Unregistered CARVE and GLAZE probes. A01 owns this file.
 * These functions are not installed in the pipeline and do not choose an architectural opening.
 */
import type { Manifold, ManifoldToplevel } from "manifold-3d/manifold";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import type { GeometricInput, SolidBasis } from "@/lib/interpretation/pipeline/geometric-input";

export const LOBBY_SOLIDS = ["occ-z15--1", "occ-z15--1h", "occ-z15--3", "occ-z15--5"] as const;
/** Smaller lobby solid used only so the Boolean can finish. Not a chosen host. */
export const CARVE_PROBE_SOLID = "occ-z15--1h";
/** Measured facing pair. The skin follows their facing outline. It is not an approved glazing condition. */
export const GLAZE_PROBE_PAIR = ["occ-z15--3", "occ-z15--5"] as const;

export type ProbeMesh = { positions: Float32Array; indices: Uint32Array };

export type CarveProbe = {
  occupancyId: string;
  approved: false;
  solidBasis: SolidBasis | "missing";
  voidStanding: GeometricInput["voidShell"]["standing"] | null;
  voidVerified: boolean;
  probe: { x: number; y: number; z: number };
  cutter: ProbeMesh;
  before: { triangles: number; volume: number; genus: number };
  after: { triangles: number; volume: number; genus: number; positions: Float32Array; indices: Uint32Array } | null;
  volumeRemoved: number | null;
  boundaryEdges: number | null;
  nonManifoldEdges: number | null;
  watertight: boolean | null;
  farSamples: number;
  farWithinQuarterFoot: number;
  maxFarDistanceFt: number | null;
  failure: string | null;
};

export type GlazeProbe = {
  pair: readonly [string, string];
  approved: false;
  solidBasis: [SolidBasis | "missing", SolidBasis | "missing"];
  voidStanding: GeometricInput["voidShell"]["standing"] | null;
  voidVerified: boolean;
  boundaryEdges: [number, number];
  facingTriangles: [number, number];
  loopVertices: number;
  offsetFt: number;
  conformsToMeshOpening: boolean;
  ribbon: ProbeMesh | null;
  outline: ProbeMesh | null;
  facing: ProbeMesh | null;
  direction: { x: number; y: number; z: number } | null;
  failure: string | null;
};

let kernelPromise: Promise<ManifoldToplevel> | null = null;

function kernel() {
  kernelPromise ??= import("manifold-3d/manifold").then(async (mod) => {
    const wasm = await mod.default();
    wasm.setup();
    return wasm;
  });
  return kernelPromise;
}

function unpack(positions: string, indices: string): ProbeMesh {
  const positionBytes = Buffer.from(positions, "base64");
  const indexBytes = Buffer.from(indices, "base64");
  return {
    positions: new Float32Array(positionBytes.buffer.slice(positionBytes.byteOffset, positionBytes.byteOffset + positionBytes.byteLength)),
    indices: new Uint32Array(indexBytes.buffer.slice(indexBytes.byteOffset, indexBytes.byteOffset + indexBytes.byteLength)),
  };
}

function solidFrom(geometry: GeometricInput, occupancyId: string): { mesh: ProbeMesh | null; basis: SolidBasis | "missing" } {
  const solid = geometry.solids.find((item) => item.occupancyIds.includes(occupancyId));
  if (!solid?.mesh) return { mesh: null, basis: solid?.basis ?? "missing" };
  return { mesh: { positions: solid.mesh.positions, indices: solid.mesh.indices }, basis: solid.basis };
}

export function readRefinedLobbySolid(occupancyId: string): ProbeMesh {
  const part = readSmoothedPart(occupancyId);
  return unpack(part.positions, part.indices);
}

function readSolid(solid: Manifold): ProbeMesh | null {
  if (solid.status() !== "NoError" || solid.isEmpty()) return null;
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

function bounds(positions: Float32Array) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[index + axis]);
      max[axis] = Math.max(max[axis], positions[index + axis]);
    }
  }
  return { min, max };
}

/** A surface point nearest the solid's own center. A test bite, not an opening location. */
function probePoint(mesh: ProbeMesh) {
  const box = bounds(mesh.positions);
  const center = box.min.map((value, axis) => (value + box.max[axis]) / 2);
  let best = Infinity;
  let point = { x: center[0], y: center[1], z: center[2] };
  let normal = { x: 0, y: 1, z: 0 };
  const step = Math.max(3, Math.floor(mesh.indices.length / 24000) * 3);
  for (let index = 0; index < mesh.indices.length; index += step) {
    const a = mesh.indices[index] * 3;
    const b = mesh.indices[index + 1] * 3;
    const c = mesh.indices[index + 2] * 3;
    const x = (mesh.positions[a] + mesh.positions[b] + mesh.positions[c]) / 3;
    const y = (mesh.positions[a + 1] + mesh.positions[b + 1] + mesh.positions[c + 1]) / 3;
    const z = (mesh.positions[a + 2] + mesh.positions[b + 2] + mesh.positions[c + 2]) / 3;
    const distance = (x - center[0]) ** 2 + (y - center[1]) ** 2 + (z - center[2]) ** 2;
    if (distance >= best) continue;
    const ux = mesh.positions[b] - mesh.positions[a];
    const uy = mesh.positions[b + 1] - mesh.positions[a + 1];
    const uz = mesh.positions[b + 2] - mesh.positions[a + 2];
    const vx = mesh.positions[c] - mesh.positions[a];
    const vy = mesh.positions[c + 1] - mesh.positions[a + 1];
    const vz = mesh.positions[c + 2] - mesh.positions[a + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    best = distance;
    point = { x, y, z };
    normal = { x: nx / length, y: ny / length, z: nz / length };
  }
  return { point, normal };
}

function cutterBox(point: { x: number; y: number; z: number }, normal: { x: number; y: number; z: number }): ProbeMesh {
  const hint = Math.abs(normal.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const tx = hint.y * normal.z - hint.z * normal.y;
  const ty = hint.z * normal.x - hint.x * normal.z;
  const tz = hint.x * normal.y - hint.y * normal.x;
  const tangentLength = Math.hypot(tx, ty, tz) || 1;
  const tangent = { x: tx / tangentLength, y: ty / tangentLength, z: tz / tangentLength };
  const bitangent = {
    x: normal.y * tangent.z - normal.z * tangent.y,
    y: normal.z * tangent.x - normal.x * tangent.z,
    z: normal.x * tangent.y - normal.y * tangent.x,
  };
  const half = { u: 1.25, v: 1.25, n: 2.5 };
  const positions = new Float32Array(24);
  const corners = [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1];
  for (let corner = 0; corner < 8; corner += 1) {
    const u = corners[corner * 3] * half.u;
    const v = corners[corner * 3 + 1] * half.v;
    const n = corners[corner * 3 + 2] * half.n;
    positions[corner * 3] = point.x + tangent.x * u + bitangent.x * v + normal.x * n;
    positions[corner * 3 + 1] = point.y + tangent.y * u + bitangent.y * v + normal.y * n;
    positions[corner * 3 + 2] = point.z + tangent.z * u + bitangent.z * v + normal.z * n;
  }
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6,
    0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2,
    2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
  ]);
  return { positions, indices };
}

function farDeviation(source: ProbeMesh, carved: ProbeMesh, point: { x: number; y: number; z: number }) {
  const cells = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x)}:${Math.floor(y)}:${Math.floor(z)}`;
  for (let index = 0; index < carved.positions.length; index += 3) {
    const id = key(carved.positions[index], carved.positions[index + 1], carved.positions[index + 2]);
    const list = cells.get(id) ?? [];
    list.push(index);
    cells.set(id, list);
  }
  let samples = 0;
  let within = 0;
  let max = 0;
  const step = Math.max(3, Math.floor(source.positions.length / 6000) * 3);
  for (let index = 0; index < source.positions.length; index += step) {
    const x = source.positions[index];
    const y = source.positions[index + 1];
    const z = source.positions[index + 2];
    if (Math.hypot(x - point.x, y - point.y, z - point.z) < 8) continue;
    samples += 1;
    let best = Infinity;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const cz = Math.floor(z);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const list = cells.get(`${cx + dx}:${cy + dy}:${cz + dz}`);
          if (!list) continue;
          for (const vertex of list) {
            const distance = Math.hypot(x - carved.positions[vertex], y - carved.positions[vertex + 1], z - carved.positions[vertex + 2]);
            if (distance < best) best = distance;
          }
        }
      }
    }
    if (best <= 0.25) within += 1;
    if (best > max) max = best;
  }
  return { samples, within, max: Number.isFinite(max) ? max : null };
}

export async function probeCarve(geometry: GeometricInput, occupancyId = CARVE_PROBE_SOLID): Promise<CarveProbe> {
  const host = solidFrom(geometry, occupancyId);
  const mesh = host.mesh;
  if (!mesh) {
    return {
      occupancyId,
      approved: false,
      solidBasis: host.basis,
      voidStanding: geometry.voidShell.standing,
      voidVerified: geometry.voidShell.verified,
      probe: { x: 0, y: 0, z: 0 },
      cutter: { positions: new Float32Array(), indices: new Uint32Array() },
      before: { triangles: 0, volume: 0, genus: 0 },
      after: null,
      volumeRemoved: null,
      boundaryEdges: null,
      nonManifoldEdges: null,
      watertight: null,
      farSamples: 0,
      farWithinQuarterFoot: 0,
      maxFarDistanceFt: null,
      failure: `${occupancyId} has no mesh in the shared geometric input.`,
    };
  }
  const { point, normal } = probePoint(mesh);
  const cutter = cutterBox(point, normal);
  const empty: CarveProbe = {
    occupancyId,
    approved: false,
    solidBasis: host.basis,
    voidStanding: geometry.voidShell.standing,
    voidVerified: geometry.voidShell.verified,
    probe: point,
    cutter,
    before: { triangles: mesh.indices.length / 3, volume: 0, genus: 0 },
    after: null,
    volumeRemoved: null,
    boundaryEdges: null,
    nonManifoldEdges: null,
    watertight: null,
    farSamples: 0,
    farWithinQuarterFoot: 0,
    maxFarDistanceFt: null,
    failure: null,
  };
  const wasm = await kernel();
  const trash: { delete(): void }[] = [];
  const own = <T extends { delete(): void }>(value: T) => {
    trash.push(value);
    return value;
  };
  try {
    let source: Manifold;
    const load = (indices: Uint32Array) => own(wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: indices })));
    try {
      source = load(mesh.indices);
      if (source.volume() < 0) {
        const flipped = mesh.indices.slice();
        for (let index = 0; index < flipped.length; index += 3) {
          const swap = flipped[index + 1];
          flipped[index + 1] = flipped[index + 2];
          flipped[index + 2] = swap;
        }
        source = load(flipped);
      }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "not manifold";
      return { ...empty, failure: `The refined solid is not editable (${message}).` };
    }
    if (source.status() !== "NoError") return { ...empty, failure: `The refined solid is not editable (${source.status()}).` };
    let tool: Manifold;
    try {
      tool = own(wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: cutter.positions, triVerts: cutter.indices })));
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "not manifold";
      return { ...empty, before: { triangles: empty.before.triangles, volume: source.volume(), genus: source.genus() }, failure: `The probe cutter is not a solid (${message}).` };
    }
    if (tool.status() !== "NoError") return { ...empty, before: { triangles: empty.before.triangles, volume: source.volume(), genus: source.genus() }, failure: `The probe cutter is not a solid (${tool.status()}).` };
    if (tool.volume() < 0) {
      const flipped = cutter.indices.slice();
      for (let index = 0; index < flipped.length; index += 3) {
        const swap = flipped[index + 1];
        flipped[index + 1] = flipped[index + 2];
        flipped[index + 2] = swap;
      }
      tool = own(wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: cutter.positions, triVerts: flipped })));
    }
    if (tool.volume() <= 0) return { ...empty, before: { triangles: empty.before.triangles, volume: source.volume(), genus: source.genus() }, failure: "The probe cutter has no positive volume." };
    const carved = own(source.subtract(tool));
    if (carved.status() !== "NoError") return { ...empty, before: { triangles: empty.before.triangles, volume: source.volume(), genus: source.genus() }, failure: `The Boolean failed (${carved.status()}).` };
    const result = readSolid(carved);
    if (!result) return { ...empty, failure: "The Boolean returned an empty solid." };
    const removed = source.volume() - carved.volume();
    if (removed <= 0) return { ...empty, before: { triangles: empty.before.triangles, volume: source.volume(), genus: source.genus() }, failure: "The subtraction did not remove volume. No opening was kept." };
    const deviation = farDeviation(mesh, result, point);
    const edges = edgeCensus(result.indices);
    return {
      ...empty,
      before: { triangles: empty.before.triangles, volume: source.volume(), genus: source.genus() },
      after: { triangles: result.indices.length / 3, volume: carved.volume(), genus: carved.genus(), positions: result.positions, indices: result.indices },
      volumeRemoved: removed,
      boundaryEdges: edges.boundary,
      nonManifoldEdges: edges.nonManifold,
      watertight: edges.boundary === 0 && edges.nonManifold === 0,
      farSamples: deviation.samples,
      farWithinQuarterFoot: deviation.within,
      maxFarDistanceFt: deviation.max,
      failure: null,
    };
  } finally {
    trash.forEach((item) => item.delete());
  }
}

function centroid(mesh: ProbeMesh) {
  const box = bounds(mesh.positions);
  return {
    x: (box.min[0] + box.max[0]) / 2,
    y: (box.min[1] + box.max[1]) / 2,
    z: (box.min[2] + box.max[2]) / 2,
  };
}

function edgeCensus(indices: Uint32Array) {
  const counts = new Map<string, number>();
  for (let index = 0; index < indices.length; index += 3) {
    const corners = [indices[index], indices[index + 1], indices[index + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let boundary = 0;
  let nonManifold = 0;
  for (const count of counts.values()) {
    if (count === 1) boundary += 1;
    else if (count > 2) nonManifold += 1;
  }
  return { boundary, nonManifold };
}

function facingRibbon(mesh: ProbeMesh, toward: { x: number; y: number; z: number }): {
  ribbon: ProbeMesh;
  outline: ProbeMesh;
  facing: ProbeMesh;
  edges: number;
  openingEdges: number;
  facingTriangles: number;
  direction: { x: number; y: number; z: number };
} | null {
  const from = centroid(mesh);
  const dx = toward.x - from.x;
  const dy = toward.y - from.y;
  const dz = toward.z - from.z;
  const length = Math.hypot(dx, dy, dz) || 1;
  const direction = { x: dx / length, y: dy / length, z: dz / length };
  const faces: number[] = [];
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const a = mesh.indices[index] * 3;
    const b = mesh.indices[index + 1] * 3;
    const c = mesh.indices[index + 2] * 3;
    const ux = mesh.positions[b] - mesh.positions[a];
    const uy = mesh.positions[b + 1] - mesh.positions[a + 1];
    const uz = mesh.positions[b + 2] - mesh.positions[a + 2];
    const vx = mesh.positions[c] - mesh.positions[a];
    const vy = mesh.positions[c + 1] - mesh.positions[a + 1];
    const vz = mesh.positions[c + 2] - mesh.positions[a + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const normal = Math.hypot(nx, ny, nz) || 1;
    if ((nx / normal) * direction.x + (ny / normal) * direction.y + (nz / normal) * direction.z > 0.55) faces.push(index);
  }
  if (faces.length < 12) return null;
  const uses = new Map<string, number>();
  const touch = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    uses.set(key, (uses.get(key) ?? 0) + 1);
  };
  for (const index of faces) {
    touch(mesh.indices[index], mesh.indices[index + 1]);
    touch(mesh.indices[index + 1], mesh.indices[index + 2]);
    touch(mesh.indices[index + 2], mesh.indices[index]);
  }
  const edges: [number, number][] = [];
  for (const [key, count] of uses) {
    if (count !== 1) continue;
    const [a, b] = key.split(":").map(Number);
    edges.push([a, b]);
  }
  if (edges.length < 8) return null;
  const boundary = new Set<string>();
  const meshUses = new Map<string, number>();
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const corners = [mesh.indices[index], mesh.indices[index + 1], mesh.indices[index + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      meshUses.set(key, (meshUses.get(key) ?? 0) + 1);
    }
  }
  for (const [key, count] of meshUses) if (count === 1) boundary.add(key);
  const openingEdges = edges.filter(([a, b]) => boundary.has(a < b ? `${a}:${b}` : `${b}:${a}`)).length;
  const faceList: number[] = [];
  for (const index of faces) faceList.push(mesh.indices[index], mesh.indices[index + 1], mesh.indices[index + 2]);
  const facing = compact(mesh, faceList);
  const outlinePositions = new Float32Array(edges.length * 6);
  edges.forEach(([a, b], edge) => {
    outlinePositions.set(mesh.positions.subarray(a * 3, a * 3 + 3), edge * 6);
    outlinePositions.set(mesh.positions.subarray(b * 3, b * 3 + 3), edge * 6 + 3);
  });
  const positions = new Float32Array(edges.length * 12);
  const indices = new Uint32Array(edges.length * 6);
  edges.forEach(([a, b], edge) => {
    const ax = mesh.positions[a * 3];
    const ay = mesh.positions[a * 3 + 1];
    const az = mesh.positions[a * 3 + 2];
    const bx = mesh.positions[b * 3];
    const by = mesh.positions[b * 3 + 1];
    const bz = mesh.positions[b * 3 + 2];
    const ox = direction.x * 0.35;
    const oy = direction.y * 0.35;
    const oz = direction.z * 0.35;
    const base = edge * 4;
    const write = (slot: number, x: number, y: number, z: number) => {
      positions[(base + slot) * 3] = x;
      positions[(base + slot) * 3 + 1] = y;
      positions[(base + slot) * 3 + 2] = z;
    };
    write(0, ax, ay, az);
    write(1, bx, by, bz);
    write(2, ax + ox, ay + oy, az + oz);
    write(3, bx + ox, by + oy, bz + oz);
    const face = edge * 6;
    indices[face] = base;
    indices[face + 1] = base + 1;
    indices[face + 2] = base + 2;
    indices[face + 3] = base + 1;
    indices[face + 4] = base + 3;
    indices[face + 5] = base + 2;
  });
  return {
    ribbon: { positions, indices },
    outline: { positions: outlinePositions, indices: new Uint32Array() },
    facing,
    edges: edges.length,
    openingEdges,
    facingTriangles: faces.length,
    direction,
  };
}

function compact(mesh: ProbeMesh, faces: number[]): ProbeMesh {
  const used = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (const vertex of faces) {
    let slot = used.get(vertex);
    if (slot === undefined) {
      slot = positions.length / 3;
      used.set(vertex, slot);
      positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
    }
    indices.push(slot);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

export function probeGlaze(geometry: GeometricInput, pair: readonly [string, string] = GLAZE_PROBE_PAIR): GlazeProbe {
  const left = solidFrom(geometry, pair[0]);
  const right = solidFrom(geometry, pair[1]);
  const context = {
    solidBasis: [left.basis, right.basis] as [SolidBasis | "missing", SolidBasis | "missing"],
    voidStanding: geometry.voidShell.standing,
    voidVerified: geometry.voidShell.verified,
  };
  if (!left.mesh || !right.mesh) {
    return {
      pair,
      approved: false,
      ...context,
      boundaryEdges: [0, 0],
      facingTriangles: [0, 0],
      loopVertices: 0,
      offsetFt: 0.35,
      conformsToMeshOpening: false,
      ribbon: null,
      outline: null,
      facing: null,
      direction: null,
      failure: "The facing pair has no mesh in the shared geometric input.",
    };
  }
  const ribbon = facingRibbon(left.mesh, centroid(right.mesh));
  return {
    pair,
    approved: false,
    ...context,
    boundaryEdges: [edgeCensus(left.mesh.indices).boundary, edgeCensus(right.mesh.indices).boundary],
    facingTriangles: [ribbon?.facingTriangles ?? 0, 0],
    loopVertices: ribbon?.edges ?? 0,
    offsetFt: 0.35,
    conformsToMeshOpening: Boolean(ribbon && ribbon.openingEdges === ribbon.edges && ribbon.edges > 0),
    ribbon: ribbon?.ribbon ?? null,
    outline: ribbon?.outline ?? null,
    facing: ribbon?.facing ?? null,
    direction: ribbon?.direction ?? null,
    failure: ribbon ? null : "The facing outline did not produce a boundary.",
  };
}
