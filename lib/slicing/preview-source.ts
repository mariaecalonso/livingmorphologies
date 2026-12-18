import { existsSync } from "node:fs";
import path from "node:path";
import { readSmoothedMorphology, readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { INTERPRETATION_STATIC_PREFIX, readTrackedOrStaticAsync } from "@/lib/production-files";
import { readRoomLocations } from "@/lib/interpretation/room-locations";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { groundSlabCellCount, readGroundSlab } from "./slab";
import type { Bounds, MorphElement, PreviewModel } from "./types";

function decodeFloats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}

function decodeIndices(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}

function boundsOf(positions: Float32Array): Bounds {
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let index = 0; index < positions.length; index += 3) {
    bounds.minX = Math.min(bounds.minX, positions[index]);
    bounds.maxX = Math.max(bounds.maxX, positions[index]);
    bounds.minY = Math.min(bounds.minY, positions[index + 1]);
    bounds.maxY = Math.max(bounds.maxY, positions[index + 1]);
    bounds.minZ = Math.min(bounds.minZ, positions[index + 2]);
    bounds.maxZ = Math.max(bounds.maxZ, positions[index + 2]);
  }
  return bounds;
}

/** Revision stamp only. Does not decode A07 part meshes. */
export function a07PreviewRevision() {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The slicing preview needs the selected assembly A07.");
  const morphology = readSmoothedMorphology();
  if (!morphology || morphology.assemblyId !== "A07" || morphology.status !== "provisional") {
    throw new Error("The slicing preview needs the provisional smooth refined A07 morphology.");
  }
  const ref = morphology.message.match(/Ref ([0-9a-f]+)/)?.[1] ?? "unref";
  return `preview:A07:${assembly.updatedAt}:smoothed:${ref}:slab:${groundSlabCellCount()}`;
}

/** Pull saved A07 files from the public gzip copy when the serverless disk does not have them. */
export async function warmA07Preview() {
  const files = [
    "data/interpretation/smoothed-morphology.json",
    "data/interpretation/room-locations.json",
    "data/interpretation/spaces-draft.json",
  ];
  await Promise.all(files.map(async (relative) => {
    if (existsSync(path.join(process.cwd(), relative))) return;
    await readTrackedOrStaticAsync(relative, INTERPRETATION_STATIC_PREFIX).catch(() => null);
  }));
  const morphology = readSmoothedMorphology();
  if (!morphology) return;
  await Promise.all(morphology.parts.filter((part) => !part.fusedInto).map(async (part) => {
    const relative = `data/interpretation/smoothed-parts/${part.id}.json`;
    if (existsSync(path.join(process.cwd(), relative))) return;
    await readTrackedOrStaticAsync(relative, INTERPRETATION_STATIC_PREFIX).catch(() => null);
  }));
}

/** Reads stored smooth refined A07 copies. Does not rebuild them or register a Final Enclosed Model. */
export function loadA07Preview(): PreviewModel {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The slicing preview needs the selected assembly A07.");
  const morphology = readSmoothedMorphology();
  if (!morphology || morphology.assemblyId !== "A07" || morphology.status !== "provisional") {
    throw new Error("The slicing preview needs the provisional smooth refined A07 morphology.");
  }
  const locations = readRoomLocations();
  if (locations.assemblyId !== "A07" || locations.withheld) throw new Error("Room locations for A07 are not available.");
  const ref = morphology.message.match(/Ref ([0-9a-f]+)/)?.[1] ?? "unref";
  const byId = new Map(assembly.occupancy.map((record) => [record.occupancyId, record]));
  const elements: MorphElement[] = morphology.parts.filter((part) => !part.fusedInto).map((part) => {
    const record = byId.get(part.id);
    if (!record) throw new Error(`${part.id} is in the refined layer and not on A07.`);
    const stored = readSmoothedPart(part.id);
    const positions = decodeFloats(stored.positions);
    return {
      id: part.id,
      zoneId: record.zoneId,
      programLabel: record.programId,
      solidKind: "cluster",
      positions,
      indices: decodeIndices(stored.indices),
      bounds: boundsOf(positions),
    };
  });
  const zones = assembly.zones.map((zone) => ({ id: zone.id, points: zone.points.map((point) => ({ x: point.x, z: point.z })), baseFt: zone.baseFt, heightFt: zone.heightFt }));
  const slab = readGroundSlab(zones);
  elements.push(...slab.elements);
  const bounds = elements.reduce((total, element) => ({
    minX: Math.min(total.minX, element.bounds.minX),
    maxX: Math.max(total.maxX, element.bounds.maxX),
    minY: Math.min(total.minY, element.bounds.minY),
    maxY: Math.max(total.maxY, element.bounds.maxY),
    minZ: Math.min(total.minZ, element.bounds.minZ),
    maxZ: Math.max(total.maxZ, element.bounds.maxZ),
  }), elements[0].bounds);
  return {
    sourceKind: "preview",
    assemblyId: "A07",
    assemblyUpdatedAt: assembly.updatedAt,
    morphologyContract: morphology.contract,
    morphologyRef: ref,
    sourceRevision: `preview:A07:${assembly.updatedAt}:smoothed:${ref}:slab:${slab.cellCount}`,
    finalEnclosedModelRevisionId: null,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    elements,
    zones,
    rooms: locations.rooms.map((room) => ({ roomId: room.roomId, zoneIds: [...room.zoneIds] })),
    bounds,
    anchor: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z: (bounds.minZ + bounds.maxZ) / 2 },
  };
}
