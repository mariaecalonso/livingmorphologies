import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readActiveProgram } from "@/lib/interpretation/active-program";
import { readAuthoritativeProgram } from "@/lib/interpretation/program-record";
import { readRoomLocations } from "@/lib/interpretation/room-locations";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { loadClientActivitiesRecord } from "@/lib/skill5/load-client-documents";

export const WORKING_CHUNK_CONTRACT = "interpretation-working-chunk-v1" as const;
export const WORKING_CHUNK_ID = "working" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "working-chunk.json");
const START_ROOM = "private-staff-lobby";
const STAGES = ["Spaces", "Circulation", "Architecture", "Refine"] as const;

export type WorkingChunk = {
  contract: typeof WORKING_CHUNK_CONTRACT;
  status: "provisional";
  id: typeof WORKING_CHUNK_ID;
  name: string;
  assemblyId: string;
  /** Room the scope was started from. The chunk is not that room. */
  startingRoomId: string;
  /** Rooms this scope refers to. A shared zone can add a room without making the chunk that room. */
  roomRefs: string[];
  zoneIds: string[];
  occupancyIds: string[];
  stages: typeof STAGES;
  buildingElements: {
    id: "ground-floor";
    kind: "continuous-ground-floor";
    draftContract: "interpretation-spaces-draft-v1";
    zoneIds: string[];
    separateFromRoomRequirements: true;
  }[];
  updatedAt: string;
  message: string;
};

export class WorkingChunkError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "WorkingChunkError";
    this.status = status;
  }
}

function writeChunk(chunk: WorkingChunk) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(chunk, null, 2)}\n`, "utf8");
  rmSync(FILE, { force: true });
  renameSync(temporary, FILE);
}

function activeRoomIds() {
  return readActiveProgram().rooms.map((room) => room.id);
}

function assemblyOf() {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new WorkingChunkError("The working scope needs the selected assembly A07.", 409);
  return assembly;
}

function locationsOf() {
  const locations = readRoomLocations();
  if (locations.withheld) throw new WorkingChunkError(locations.message || "Room locations are not available for this assembly.", 409);
  return locations;
}

function roomName(roomId: string) {
  const recorded = readActiveProgram().rooms.find((room) => room.id === roomId)?.name;
  if (recorded) return recorded;
  const activity = loadClientActivitiesRecord().document.activities.find((item) => item.id === roomId);
  return activity?.name ?? roomId;
}

function scopeFromRoom(roomId: string) {
  if (!activeRoomIds().includes(roomId)) throw new WorkingChunkError("That room is not one of the 12 active program rooms.");
  const assembly = assemblyOf();
  const locations = locationsOf();
  const room = locations.rooms.find((item) => item.roomId === roomId);
  if (!room || room.zoneIds.length === 0) throw new WorkingChunkError("That room has no confirmed zoning, so no working scope was opened.");
  const knownZones = new Set(assembly.zones.map((zone) => zone.id));
  if (room.zoneIds.some((id) => !knownZones.has(id))) throw new WorkingChunkError("A confirmed zone is not on A07.");
  const zoneIds = [...room.zoneIds];
  const occupancyIds = assembly.occupancy.filter((record) => zoneIds.includes(record.zoneId)).map((record) => record.occupancyId);
  const roomRefs = [...new Set([
    roomId,
    ...locations.rooms.filter((item) => item.zoneIds.some((id) => zoneIds.includes(id))).map((item) => item.roomId),
  ])];
  return { startingRoomId: roomId, roomRefs, zoneIds, occupancyIds };
}

function groundElement(zoneIds: readonly string[]): WorkingChunk["buildingElements"] {
  return [{
    id: "ground-floor",
    kind: "continuous-ground-floor",
    draftContract: "interpretation-spaces-draft-v1",
    zoneIds: [...zoneIds],
    separateFromRoomRequirements: true,
  }];
}

function describe(chunk: Pick<WorkingChunk, "startingRoomId" | "zoneIds" | "occupancyIds" | "roomRefs">) {
  const shared = chunk.roomRefs.filter((id) => id !== chunk.startingRoomId);
  const sharedLine = shared.length === 0
    ? "No other room records these zones."
    : `Rooms that share a zone: ${shared.join(", ")}.`;
  return `Working scope started from ${chunk.startingRoomId}. Zones ${chunk.zoneIds.join(", ")}. ${chunk.occupancyIds.length} placed clusters. ${sharedLine} The scope is not the room. The continuous ground floor remains a building element, separate from that room's area target. Spaces, Circulation, Architecture, and Refine share this scope. Circulation, Architecture, and Refine are not implemented. This is not an integrated architectural model and it is not sent to Enclosure.`;
}

function chunkFrom(scope: ReturnType<typeof scopeFromRoom>, name: string, elements: WorkingChunk["buildingElements"]): WorkingChunk {
  const assembly = assemblyOf();
  return {
    contract: WORKING_CHUNK_CONTRACT,
    status: "provisional",
    id: WORKING_CHUNK_ID,
    name,
    assemblyId: assembly.assemblyId,
    ...scope,
    stages: STAGES,
    buildingElements: elements,
    updatedAt: new Date().toISOString(),
    message: describe(scope),
  };
}

function ids(value: unknown, label: string) {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && item.length > 0)) {
    throw new WorkingChunkError(`${label} must be a list of ids.`);
  }
  return [...new Set(value)];
}

export function readWorkingChunk(): WorkingChunk {
  if (!existsSync(FILE)) {
    const scope = scopeFromRoom(START_ROOM);
    const chunk = chunkFrom(scope, "Scope from Private Staff Lobby", groundElement(scope.zoneIds));
    writeChunk(chunk);
    return chunk;
  }
  const parsed = JSON.parse(readFileSync(FILE, "utf8")) as WorkingChunk;
  if (parsed.contract !== WORKING_CHUNK_CONTRACT || parsed.id !== WORKING_CHUNK_ID || parsed.status !== "provisional") {
    throw new WorkingChunkError("The working scope is not the provisional chunk record.", 500);
  }
  return parsed;
}

export async function readWorkingChunkView() {
  const chunk = readWorkingChunk();
  const program = await readAuthoritativeProgram();
  const byId = new Map(program.rooms.map((room) => [room.id, room]));
  const rooms = chunk.roomRefs.map((id) => {
    const room = byId.get(id);
    return {
      id,
      name: room?.name ?? id,
      role: id === chunk.startingRoomId ? "starting-room" : "shared-zone",
      approvedArea: room?.approvedArea ?? null,
      access: room?.access ?? "",
      requirements: room?.requirements ?? null,
    };
  });
  const exterior = new Set(readRoomLocations().exterior.flatMap((place) => place.zoneIds));
  return {
    chunk,
    rooms,
    exteriorZoneIds: chunk.zoneIds.filter((id) => exterior.has(id)),
  };
}

export function updateWorkingChunk(input: { action?: unknown; roomId?: unknown; name?: unknown; zoneIds?: unknown; occupancyIds?: unknown; roomRefs?: unknown; zoneId?: unknown; occupancyId?: unknown }): WorkingChunk {
  const current = readWorkingChunk();
  if (input.action === "start") {
    if (typeof input.roomId !== "string") throw new WorkingChunkError("Choose one of the 12 active rooms.");
    const scope = scopeFromRoom(input.roomId);
    const name = `Scope from ${roomName(input.roomId)}`;
    const next = chunkFrom(scope, name, current.buildingElements);
    writeChunk(next);
    return next;
  }
  if (input.action === "rename") {
    if (typeof input.name !== "string" || input.name.trim().length === 0 || input.name.trim().length > 80) {
      throw new WorkingChunkError("The scope name needs 1 to 80 characters.");
    }
    const next = { ...current, name: input.name.trim(), updatedAt: new Date().toISOString() };
    writeChunk(next);
    return next;
  }
  const assembly = assemblyOf();
  const next = { ...current, updatedAt: new Date().toISOString() };
  if (input.action === "include-room") {
    if (typeof input.roomId !== "string") throw new WorkingChunkError("Choose one of the 12 active rooms.");
    const scope = scopeFromRoom(input.roomId);
    next.zoneIds = [...new Set([...current.zoneIds, ...scope.zoneIds])];
    next.occupancyIds = [...new Set([...current.occupancyIds, ...scope.occupancyIds])];
    next.roomRefs = [...new Set([current.startingRoomId, ...current.roomRefs, input.roomId])];
  } else if (input.action === "include-zone" || input.action === "omit-zone") {
    if (typeof input.zoneId !== "string") throw new WorkingChunkError("Choose a zone that already exists on A07.");
    const known = new Set(assembly.zones.map((zone) => zone.id));
    if (!known.has(input.zoneId)) throw new WorkingChunkError("That zone is not on A07.");
    if (input.action === "omit-zone" && current.zoneIds.length < 2) throw new WorkingChunkError("The scope keeps at least one zone.");
    next.zoneIds = input.action === "include-zone"
      ? [...new Set([...current.zoneIds, input.zoneId])]
      : current.zoneIds.filter((id) => id !== input.zoneId);
  } else if (input.action === "include-occupancy" || input.action === "omit-occupancy") {
    if (typeof input.occupancyId !== "string") throw new WorkingChunkError("Choose a cluster that is already placed on A07.");
    const known = new Set(assembly.occupancy.map((record) => record.occupancyId));
    if (!known.has(input.occupancyId)) throw new WorkingChunkError("That cluster is not placed on A07.");
    next.occupancyIds = input.action === "include-occupancy"
      ? [...new Set([...current.occupancyIds, input.occupancyId])]
      : current.occupancyIds.filter((id) => id !== input.occupancyId);
  } else if (input.action === "zones") {
    const zoneIds = ids(input.zoneIds, "Zones");
    const known = new Set(assembly.zones.map((zone) => zone.id));
    if (zoneIds.length === 0 || zoneIds.some((id) => !known.has(id))) throw new WorkingChunkError("Every zone must already exist on A07.");
    next.zoneIds = zoneIds;
  } else if (input.action === "occupancy") {
    const occupancyIds = ids(input.occupancyIds, "Clusters");
    const known = new Set(assembly.occupancy.map((record) => record.occupancyId));
    if (occupancyIds.some((id) => !known.has(id))) throw new WorkingChunkError("Every cluster must already be placed on A07.");
    next.occupancyIds = occupancyIds;
  } else if (input.action === "rooms") {
    const roomRefs = ids(input.roomRefs, "Rooms");
    const known = new Set(activeRoomIds());
    if (roomRefs.some((id) => !known.has(id))) throw new WorkingChunkError("Every room reference must be an active program room.");
    next.roomRefs = [...new Set([current.startingRoomId, ...roomRefs])];
  } else throw new WorkingChunkError("Choose start, include, or omit.");
  next.message = describe(next);
  writeChunk(next);
  return next;
}
