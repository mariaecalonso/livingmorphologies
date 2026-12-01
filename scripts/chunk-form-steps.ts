/**
 * Writes the unsmoothed Moderate and Strong solids beside the reconstructed surfaces.
 * Same opening, closing, and opening protection. No distance-field pass.
 */
import { writeFileSync } from "node:fs";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { readEnclosureReferenceMesh } from "@/lib/interpretation/enclosure-reference";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { simplifySolidForm } from "@/lib/skill4/film-wrap";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

const RECORD = "data/interpretation/chunk-simplification-steps.json";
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
for (const [name, level] of Object.entries(LEVELS)) {
  const parts = [];
  for (const solid of solids) {
    const box = bounds(solid.positions);
    const simplified = simplifySolidForm(solid, level.cell, level.radius, openings.filter((point) => point.x >= box.minX - 3 && point.x <= box.maxX + 3 && point.y >= box.minY - 2 && point.y <= box.maxY + 2 && point.z >= box.minZ - 3 && point.z <= box.maxZ + 3));
    if (!simplified) {
      console.log(JSON.stringify({ level: name, occupancyId: solid.occupancyId, kept: true }));
      continue;
    }
    const encoded = encodeMesh(simplified.mesh.positions, simplified.mesh.indices);
    parts.push({
      occupancyId: solid.occupancyId,
      zoneId: solid.zoneId,
      roomId: solid.roomId,
      positions: encoded.positions,
      indices: encoded.indices,
      triangles: encoded.triangles,
    });
    console.log(JSON.stringify({ level: name, occupancyId: solid.occupancyId, triangles: encoded.triangles }));
  }
  variants[name] = parts;
}
writeFileSync(RECORD, `${JSON.stringify({
  contract: "chunk-form-simplification-steps-v1",
  status: "provisional",
  approved: false,
  assemblyId: assembly.assemblyId,
  slab: "unchanged",
  variants,
})}\n`);
console.log(JSON.stringify({ wrote: RECORD, moderate: variants.moderate.length, strong: variants.strong.length }));
