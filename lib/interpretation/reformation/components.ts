import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { readSmoothedMorphology } from "@/lib/interpretation/smoothed-morphology";

export type ReformMesh = {
  id: string;
  positions: Float32Array;
  indices: Uint32Array;
  faces: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
};

export type ReformComponent = {
  ids: string[];
  meshes: ReformMesh[];
  faces: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
};

function unpack(value: string, floats: boolean) {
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

const PARTS_ROOT = path.join(process.cwd(), "data", "interpretation");

/** Original refined copies when present, so a published reformation is never the baseline. */
export function baselinePartsDir() {
  const original = path.join(PARTS_ROOT, "smoothed-parts-original");
  return existsSync(original) ? original : path.join(PARTS_ROOT, "smoothed-parts");
}

function readBaselinePart(id: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(id)) throw new Error(`${id} is not a placed cluster id.`);
  const document = readSmoothedMorphology();
  if (!document?.parts.some((part) => part.id === id)) throw new Error(`${id} is not in the refined layer.`);
  const directory = baselinePartsDir();
  const file = path.resolve(directory, `${id}.json`);
  if (path.dirname(file) !== path.resolve(directory)) throw new Error("The refined copy path is outside the derived layer.");
  if (!existsSync(file)) throw new Error(`The refined copy for ${id} is not written in ${path.basename(directory)}.`);
  const body = JSON.parse(readFileSync(file, "utf8")) as { positions?: string; indices?: string };
  if (!body.positions || !body.indices) throw new Error(`The refined copy for ${id} has no triangles.`);
  return { positions: body.positions, indices: body.indices };
}

export function loadRefinedMeshes(occupancyIds: readonly string[]): ReformMesh[] {
  return occupancyIds.map((id) => {
    const part = readBaselinePart(id);
    const positions = unpack(part.positions, true) as Float32Array;
    const indices = unpack(part.indices, false) as Uint32Array;
    return { id, positions, indices, faces: indices.length / 3, ...bounds(positions) };
  });
}

function zoneOf(occupancyId: string) {
  const zone = /^occ-(z\d+)--/.exec(occupancyId)?.[1];
  if (!zone) throw new Error(`${occupancyId} has no zone.`);
  return zone;
}

function roomSets() {
  const file = path.join(PARTS_ROOT, "room-locations.json");
  const body = JSON.parse(readFileSync(file, "utf8")) as { rooms?: { roomId?: string; zoneIds?: string[] }[] };
  const lists = new Map<string, string[]>();
  for (const room of body.rooms ?? []) {
    if (!room.roomId) continue;
    for (const zone of room.zoneIds ?? []) {
      const list = lists.get(zone);
      if (list) list.push(room.roomId);
      else lists.set(zone, [room.roomId]);
    }
  }
  const sets = new Map<string, string>();
  for (const [zone, list] of lists) sets.set(zone, [...new Set(list)].sort().join("|"));
  return sets;
}

function sameRoomSet(left: string, right: string, rooms: Map<string, string>) {
  const leftRooms = rooms.get(zoneOf(left));
  const rightRooms = rooms.get(zoneOf(right));
  if (leftRooms === undefined) throw new Error(`${left} is not listed in a room in room-locations.json.`);
  if (rightRooms === undefined) throw new Error(`${right} is not listed in a room in room-locations.json.`);
  return leftRooms === rightRooms;
}

function boxGap(a: ReformMesh, b: ReformMesh) {
  const dx = Math.max(0, Math.max(a.minX, b.minX) - Math.min(a.maxX, b.maxX));
  const dy = Math.max(0, Math.max(a.minY, b.minY) - Math.min(a.maxY, b.maxY));
  const dz = Math.max(0, Math.max(a.minZ, b.minZ) - Math.min(a.maxZ, b.maxZ));
  return Math.hypot(dx, dy, dz);
}

function vertexGap(a: ReformMesh, b: ReformMesh, mergeGap: number) {
  const cell = mergeGap;
  const buckets = new Map<string, number[]>();
  const keyOf = (x: number, y: number, z: number) => `${Math.floor(x / cell)}:${Math.floor(y / cell)}:${Math.floor(z / cell)}`;
  for (let index = 0; index < a.positions.length; index += 3) {
    const key = keyOf(a.positions[index], a.positions[index + 1], a.positions[index + 2]);
    const list = buckets.get(key);
    if (list) list.push(index);
    else buckets.set(key, [index]);
  }
  const limit = mergeGap * mergeGap;
  for (let index = 0; index < b.positions.length; index += 3) {
    const x = b.positions[index];
    const y = b.positions[index + 1];
    const z = b.positions[index + 2];
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const list = buckets.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
          if (!list) continue;
          for (const at of list) {
            const gap = (a.positions[at] - x) ** 2 + (a.positions[at + 1] - y) ** 2 + (a.positions[at + 2] - z) ** 2;
            if (gap <= limit) return Math.sqrt(gap);
          }
        }
      }
    }
  }
  return Infinity;
}

export function groupComponents(meshes: readonly ReformMesh[], mergeGap: number, noCrossRoom = false): ReformComponent[] {
  const rooms = noCrossRoom ? roomSets() : null;
  const parent = meshes.map((_, index) => index);
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    return cursor;
  };
  for (let left = 0; left < meshes.length; left += 1) {
    for (let right = left + 1; right < meshes.length; right += 1) {
      if (rooms && !sameRoomSet(meshes[left].id, meshes[right].id, rooms)) continue;
      if (boxGap(meshes[left], meshes[right]) > mergeGap) continue;
      if (vertexGap(meshes[left], meshes[right], mergeGap) > mergeGap) continue;
      parent[find(right)] = find(left);
    }
  }
  const groups = new Map<number, ReformMesh[]>();
  for (let index = 0; index < meshes.length; index += 1) {
    const root = find(index);
    const list = groups.get(root);
    if (list) list.push(meshes[index]);
    else groups.set(root, [meshes[index]]);
  }
  return [...groups.values()].map((items) => {
    const ids = items.map((item) => item.id).sort();
    const ordered = ids.map((id) => items.find((item) => item.id === id)!);
    return {
      ids,
      meshes: ordered,
      faces: ordered.reduce((sum, item) => sum + item.faces, 0),
      minX: Math.min(...ordered.map((item) => item.minX)),
      minY: Math.min(...ordered.map((item) => item.minY)),
      minZ: Math.min(...ordered.map((item) => item.minZ)),
      maxX: Math.max(...ordered.map((item) => item.maxX)),
      maxY: Math.max(...ordered.map((item) => item.maxY)),
      maxZ: Math.max(...ordered.map((item) => item.maxZ)),
    };
  }).sort((a, b) => a.ids[0].localeCompare(b.ids[0]));
}
