/**
 * Moderate and strong form simplification of the five-room chunk.
 * Uses the film-wrap fill, opening, and closing, then the distance-field reconstruction.
 * The slab and the source meshes are only read.
 */
import { writeFileSync } from "node:fs";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { readEnclosureReferenceMesh } from "@/lib/interpretation/enclosure-reference";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { calmSurface } from "@/lib/skill4/cluster-void";
import { signedMeshVolume } from "@/lib/skill4/compact-measures";
import { blurDistanceLattice, buildDistanceLattice, dropDetachedSpecks, extractVolumeMatched, simplifySolidForm } from "@/lib/skill4/film-wrap";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

const RECORD = "data/interpretation/chunk-simplification.json";
const ROOMS = [
  { id: "private-staff-lobby", zones: ["z15", "z13"] },
  { id: "architecture-design-studio", zones: ["z45", "z44", "z42"] },
  { id: "product-design-studio", zones: ["z18", "z19"] },
  { id: "biological-research-lab", zones: ["z16", "z17"] },
  { id: "interdisciplinary-collaboration-hub", zones: ["z14", "z46"] },
];
const LEVELS = {
  moderate: { cell: 1, radius: 1 },
  strong: { cell: 0.8, radius: 1.6 },
} as const;

function decode(value: string, floats: boolean) {
  const bytes = Buffer.from(value, "base64");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return floats ? new Float32Array(copy.buffer) : new Uint32Array(copy.buffer);
}

function centroid(positions: Float32Array) {
  let x = 0;
  let y = 0;
  let z = 0;
  const count = positions.length / 3;
  for (let index = 0; index < positions.length; index += 3) {
    x += positions[index];
    y += positions[index + 1];
    z += positions[index + 2];
  }
  return { x: x / count, y: y / count, z: z / count };
}

function bounds(positions: Float32Array) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function openingSamples() {
  const mesh = readEnclosureReferenceMesh("openings");
  const points: { x: number; y: number; z: number }[] = [];
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    let x = 0;
    let y = 0;
    let z = 0;
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = mesh.indices[triangle + corner] * 3;
      x += mesh.positions[vertex];
      y += mesh.positions[vertex + 1];
      z += mesh.positions[vertex + 2];
    }
    y /= 3;
    if (y < 0 || y > 16) continue;
    points.push({ x: x / 3, y, z: z / 3 });
  }
  return points;
}

function nearbyOpenings(points: { x: number; y: number; z: number }[], box: ReturnType<typeof bounds>) {
  return points.filter((point) => point.x >= box.minX - 3 && point.x <= box.maxX + 3
    && point.y >= box.minY - 2 && point.y <= box.maxY + 2
    && point.z >= box.minZ - 3 && point.z <= box.maxZ + 3);
}

function fairSurface(positions: Float32Array, indices: Uint32Array) {
  const source = { positions, indices, normals: new Float32Array(positions.length), triangles: indices.length / 3 };
  const target = signedMeshVolume(source);
  const lattice = buildDistanceLattice([source], 0.45);
  if (!lattice) return null;
  const matched = extractVolumeMatched(blurDistanceLattice(lattice, 2), target);
  if (!matched) return null;
  const kept = dropDetachedSpecks(calmSurface(matched.mesh)).mesh;
  const ratio = target > 0 ? signedMeshVolume(kept) / target : 0;
  if (ratio < 0.96 || ratio > 1.04) return null;
  return kept;
}

const assembly = selectedClusterAssembly();
if (!assembly || assembly.assemblyId !== "A07") throw new Error("The simplification needs the selected assembly A07.");
const zoneRoom = new Map(ROOMS.flatMap((room) => room.zones.map((zone) => [zone, room.id])));
const solids = assembly.occupancy.flatMap((record) => {
  const roomId = zoneRoom.get(record.zoneId);
  if (!roomId) return [];
  try {
    const part = readSmoothedPart(record.occupancyId);
    return [{
      occupancyId: record.occupancyId,
      zoneId: record.zoneId,
      roomId,
      positions: decode(part.positions, true) as Float32Array,
      indices: decode(part.indices, false) as Uint32Array,
    }];
  } catch {
    return [];
  }
});
const openings = openingSamples();
const variants: Record<string, unknown[]> = {};
const report: Record<string, unknown[]> = {};
for (const [name, level] of Object.entries(LEVELS)) {
  const parts = [];
  const rows = [];
  for (const solid of solids) {
    const box = bounds(solid.positions);
    const before = centroid(solid.positions);
    const simplified = simplifySolidForm(
      solid,
      level.cell,
      level.radius,
      nearbyOpenings(openings, box),
    );
    if (!simplified) {
      rows.push({ occupancyId: solid.occupancyId, kept: true });
      console.log(JSON.stringify({ level: name, occupancyId: solid.occupancyId, kept: true }));
      continue;
    }
    const after = centroid(simplified.mesh.positions);
    const shift = Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z);
    const surfaced = fairSurface(simplified.mesh.positions, simplified.mesh.indices) ?? simplified.mesh;
    const encoded = encodeMesh(surfaced.positions, surfaced.indices);
    parts.push({
      occupancyId: solid.occupancyId,
      zoneId: solid.zoneId,
      roomId: solid.roomId,
      positions: encoded.positions,
      indices: encoded.indices,
      triangles: encoded.triangles,
    });
    const row = {
      occupancyId: solid.occupancyId,
      roomId: solid.roomId,
      triangles: encoded.triangles,
      filledRatio: Number((simplified.filledAfter / simplified.filledBefore).toFixed(3)),
      shiftFt: Number(shift.toFixed(2)),
    };
    rows.push(row);
    console.log(JSON.stringify({ level: name, ...row }));
  }
  variants[name] = parts;
  report[name] = rows;
}
writeFileSync(RECORD, `${JSON.stringify({
  contract: "chunk-form-simplification-v1",
  status: "provisional",
  approved: false,
  assemblyId: assembly.assemblyId,
  slab: "unchanged",
  method: "film-wrap fill, then morphological opening and closing",
  levels: LEVELS,
  rooms: ROOMS.map((room) => room.id),
  report,
  variants,
})}\n`);
console.log(JSON.stringify({
  wrote: RECORD,
  solids: solids.length,
  moderate: variants.moderate.length,
  strong: variants.strong.length,
}));
