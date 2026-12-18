import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { readRoomLocations } from "@/lib/interpretation/room-locations";
import { readActiveProgram } from "@/lib/interpretation/active-program";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { resolveScope } from "./scope";
import type { Bounds, MorphElement, PreviewModel } from "./types";
import type { PreviewSession } from "./cache";

const DIR = path.join(process.cwd(), "data", "interpretation", "final", "building-v0");

type Manifest = {
  sets: { id: string; file: string }[];
  floor: { file: string };
};

let cache: { stamp: number; model: PreviewModel; roomSubjects: Record<string, string[]> } | null = null;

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

function readObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Saved building-v0 copies. sourceKind stays preview and the final enclosed revision stays null. */
export function loadBuildingV0(): PreviewModel {
  const stamp = statSync(path.join(DIR, "manifest.json")).mtimeMs;
  if (cache && cache.stamp === stamp) return cache.model;
  const manifest = JSON.parse(readFileSync(path.join(DIR, "manifest.json"), "utf8")) as Manifest;
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("Building v0 needs the selected assembly A07 for its zone volumes.");
  const locations = readRoomLocations();
  const elements: MorphElement[] = manifest.sets.map((set) => {
    const mesh = readObj(path.join(DIR, set.file));
    return {
      id: set.id,
      zoneId: set.id,
      programLabel: set.id,
      solidKind: "cluster" as const,
      positions: mesh.positions,
      indices: mesh.indices,
      bounds: boundsOf(mesh.positions),
    };
  });
  const floor = readObj(path.join(DIR, manifest.floor.file));
  elements.push({
    id: "floor",
    zoneId: "building-v0",
    programLabel: "floor",
    solidKind: "ground-slab",
    positions: floor.positions,
    indices: floor.indices,
    bounds: boundsOf(floor.positions),
  });
  const bounds = elements.reduce((total, element) => ({
    minX: Math.min(total.minX, element.bounds.minX),
    maxX: Math.max(total.maxX, element.bounds.maxX),
    minY: Math.min(total.minY, element.bounds.minY),
    maxY: Math.max(total.maxY, element.bounds.maxY),
    minZ: Math.min(total.minZ, element.bounds.minZ),
    maxZ: Math.max(total.maxZ, element.bounds.maxZ),
  }), elements[0].bounds);
  const model: PreviewModel = {
    sourceKind: "preview",
    assemblyId: "building-v0",
    assemblyUpdatedAt: "building-v0",
    morphologyContract: "building-v0",
    morphologyRef: "building-v0",
    sourceRevision: "preview:building-v0",
    finalEnclosedModelRevisionId: null,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    elements,
    zones: assembly.zones.map((zone) => ({ id: zone.id, points: zone.points.map((point) => ({ x: point.x, z: point.z })), baseFt: zone.baseFt, heightFt: zone.heightFt })),
    rooms: locations.rooms.map((room) => ({ roomId: room.roomId, zoneIds: [...room.zoneIds] })),
    bounds,
    anchor: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z: (bounds.minZ + bounds.maxZ) / 2 },
  };
  const roomSubjects: Record<string, string[]> = {};
  for (const room of model.rooms) {
    roomSubjects[room.roomId] = resolveScope(model, { scope: "room-program", roomId: room.roomId })
      .filter((item) => item.role === "subject")
      .map((item) => item.id);
  }
  cache = { stamp, model, roomSubjects };
  return model;
}

export function buildingV0Session(): PreviewSession {
  const model = loadBuildingV0();
  const names = new Map(readActiveProgram().rooms.map((room) => [room.id, room.name?.trim() || room.id]));
  return {
    sourceKind: "preview",
    sourceRevision: model.sourceRevision,
    assemblyId: model.assemblyId,
    assemblyUpdatedAt: model.assemblyUpdatedAt,
    units: model.units,
    axes: model.axes,
    finalEnclosedModelRevisionId: null,
    notice: "Building v0 is a preview assembled from saved meshes. It is not the Final Enclosed Model.",
    bounds: model.bounds,
    anchor: model.anchor,
    elements: model.elements.map((element) => ({ id: element.id, zoneId: element.zoneId, programLabel: element.programLabel })),
    rooms: model.rooms.map((room) => ({ roomId: room.roomId, name: names.get(room.roomId) ?? room.roomId, zoneIds: room.zoneIds })),
    roomSubjects: cache?.roomSubjects ?? {},
  };
}
