import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { INTERPRETATION_STATIC_PREFIX, readTextOrStatic } from "@/lib/production-files";
import { readActiveProgram } from "@/lib/interpretation/active-program";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

/**
 * Designer transcription of where the twelve rooms sit on the current assembly.
 * This is not A07, zoning, program, or void data, and it does not move geometry.
 */
export const ROOM_LOCATION_CONTRACT = "interpretation-room-locations-v1" as const;

const FILE = path.join(process.cwd(), "data", "interpretation", "room-locations.json");
const MAX_CORNERS = 16;

function roomIds() {
  return readActiveProgram().rooms.map((room) => room.id);
}

export type PlanPoint = { x: number; z: number };

export type ConfirmedRoomLocation = {
  roomId: string;
  zoneIds: string[];
  occupancyIds: string[];
  boundary: { points: PlanPoint[] } | null;
  status: "confirmed";
};

export type ConfirmedExteriorPlace = {
  placeId: string;
  name: string;
  zoneIds: string[];
  status: "confirmed";
};

export type RoomLocationView = {
  contract: typeof ROOM_LOCATION_CONTRACT;
  assemblyId: string | null;
  rooms: ConfirmedRoomLocation[];
  exterior: ConfirmedExteriorPlace[];
  withheld: boolean;
  message: string | null;
};

type RoomLocationFile = {
  contract: typeof ROOM_LOCATION_CONTRACT;
  assemblyId: string;
  updatedAt: string;
  rooms: ConfirmedRoomLocation[];
  exterior: ConfirmedExteriorPlace[];
};

export class RoomLocationError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "RoomLocationError";
    this.status = status;
  }
}

function emptyView(assemblyId: string | null, message: string | null = null, withheld = false): RoomLocationView {
  return { contract: ROOM_LOCATION_CONTRACT, assemblyId, rooms: [], exterior: [], withheld, message };
}

function isPoint(value: unknown): value is PlanPoint {
  if (!value || typeof value !== "object") return false;
  const point = value as { x?: unknown; z?: unknown };
  return typeof point.x === "number" && Number.isFinite(point.x) && Math.abs(point.x) < 20000
    && typeof point.z === "number" && Number.isFinite(point.z) && Math.abs(point.z) < 20000;
}

function roundPoint(point: PlanPoint): PlanPoint {
  return { x: Math.round(point.x * 10) / 10, z: Math.round(point.z * 10) / 10 };
}

function readStored(): RoomLocationFile | null {
  try {
    const parsed = JSON.parse(existsSync(FILE) ? readFileSync(FILE, "utf8") : readTextOrStatic(FILE, INTERPRETATION_STATIC_PREFIX)) as Partial<RoomLocationFile>;
    if (parsed.contract !== ROOM_LOCATION_CONTRACT || typeof parsed.assemblyId !== "string" || !Array.isArray(parsed.rooms)) {
      throw new RoomLocationError("The room-location file is not a location record.", 500);
    }
    return {
      contract: ROOM_LOCATION_CONTRACT,
      assemblyId: parsed.assemblyId,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      rooms: parsed.rooms.filter(isConfirmedRoom),
      exterior: Array.isArray(parsed.exterior) ? parsed.exterior.filter(isExterior) : [],
    };
  } catch (caught) {
    if (caught instanceof RoomLocationError) throw caught;
    const code = (caught as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || (caught instanceof Error && caught.message.startsWith("Missing production file"))) return null;
    throw new RoomLocationError("The room-location file could not be read.", 500);
  }
}

function isExterior(value: unknown): value is ConfirmedExteriorPlace {
  if (!value || typeof value !== "object") return false;
  const place = value as Partial<ConfirmedExteriorPlace>;
  return typeof place.placeId === "string"
    && typeof place.name === "string"
    && place.status === "confirmed"
    && Array.isArray(place.zoneIds)
    && place.zoneIds.every((id) => typeof id === "string");
}

function isConfirmedRoom(value: unknown): value is ConfirmedRoomLocation {
  if (!value || typeof value !== "object") return false;
  const room = value as Partial<ConfirmedRoomLocation>;
  if (typeof room.roomId !== "string" || room.status !== "confirmed") return false;
  if (!Array.isArray(room.zoneIds) || !Array.isArray(room.occupancyIds)) return false;
  if (!room.zoneIds.every((id) => typeof id === "string")) return false;
  if (!room.occupancyIds.every((id) => typeof id === "string")) return false;
  if (room.boundary == null) return true;
  return typeof room.boundary === "object"
    && Array.isArray(room.boundary.points)
    && room.boundary.points.every(isPoint);
}

function writeStored(document: RoomLocationFile) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  rmSync(FILE, { force: true });
  renameSync(temporary, FILE);
}

function currentAssembly() {
  const assembly = selectedClusterAssembly();
  if (!assembly) throw new RoomLocationError("No selected assembly is saved.", 409);
  return assembly;
}

function ordered(rooms: ConfirmedRoomLocation[]) {
  const rank = new Map(roomIds().map((id, index) => [id, index]));
  return [...rooms].sort((a, b) => (rank.get(a.roomId) ?? 99) - (rank.get(b.roomId) ?? 99));
}

function knownExterior(stored: RoomLocationFile | null) {
  return stored?.exterior ?? [];
}

export function readRoomLocations(): RoomLocationView {
  const assembly = selectedClusterAssembly();
  const stored = readStored();
  if (!stored) return emptyView(assembly?.assemblyId ?? null);
  if (!assembly || stored.assemblyId !== assembly.assemblyId) {
    return emptyView(
      assembly?.assemblyId ?? null,
      "Saved locations belong to another assembly and are not shown.",
      true,
    );
  }
  const expectedExterior = new Set(readActiveProgram().exterior.map((place) => place.id));
  if (stored.exterior.some((place) => !expectedExterior.has(place.placeId))) {
    throw new RoomLocationError("An exterior place is not in the active Architectural Interpretation program.", 500);
  }
  return {
    contract: ROOM_LOCATION_CONTRACT,
    assemblyId: assembly.assemblyId,
    rooms: ordered(stored.rooms.filter((room) => roomIds().includes(room.roomId))),
    exterior: stored.exterior,
    withheld: false,
    message: null,
  };
}

function cleanIds(values: unknown, label: string) {
  if (!Array.isArray(values) || !values.every((id) => typeof id === "string" && id.length > 0)) {
    throw new RoomLocationError(`${label} must be a list of existing ids.`);
  }
  return [...new Set(values)];
}

function cleanBoundary(value: unknown) {
  if (value == null) return null;
  if (typeof value !== "object" || !Array.isArray((value as { points?: unknown }).points)) {
    throw new RoomLocationError("A boundary is an optional closed plan outline.");
  }
  const points = (value as { points: unknown[] }).points;
  if (points.length === 0) return null;
  if (points.length < 3 || points.length > MAX_CORNERS || !points.every(isPoint)) {
    throw new RoomLocationError(`A boundary needs 3 to ${MAX_CORNERS} plan corners.`);
  }
  return { points: points.map(roundPoint) };
}

export function confirmRoomLocation(input: {
  roomId: unknown;
  zoneIds: unknown;
  occupancyIds: unknown;
  boundary: unknown;
}): RoomLocationView {
  const assembly = currentAssembly();
  const stored = readStored();
  if (stored && stored.assemblyId !== assembly.assemblyId) {
    throw new RoomLocationError("Saved locations belong to another assembly and were not changed.", 409);
  }
  if (typeof input.roomId !== "string" || !roomIds().includes(input.roomId)) {
    throw new RoomLocationError("Choose one of the twelve interior rooms.");
  }
  const zoneIds = cleanIds(input.zoneIds, "Zones");
  const occupancyIds = cleanIds(input.occupancyIds, "Occupancies");
  const boundary = cleanBoundary(input.boundary);
  const knownZones = new Set(assembly.zones.map((zone) => zone.id));
  const knownOccupancy = new Set(assembly.occupancy.map((record) => record.occupancyId));
  if (zoneIds.some((id) => !knownZones.has(id))) {
    throw new RoomLocationError("A zone id is not on the selected assembly.");
  }
  const exteriorZones = new Set(knownExterior(stored).flatMap((place) => place.zoneIds));
  if (zoneIds.some((id) => exteriorZones.has(id))) {
    throw new RoomLocationError("That zone is recorded as exterior and is not an interior room.");
  }
  if (occupancyIds.some((id) => !knownOccupancy.has(id))) {
    throw new RoomLocationError("An occupancy id is not on the selected assembly.");
  }
  if (zoneIds.length === 0 && occupancyIds.length === 0 && !boundary) {
    throw new RoomLocationError("Confirm needs a zone, an occupancy, or a boundary. Clear room removes a location.");
  }
  const next: ConfirmedRoomLocation = {
    roomId: input.roomId,
    zoneIds,
    occupancyIds,
    boundary,
    status: "confirmed",
  };
  const rooms = ordered([...(stored?.rooms ?? []).filter((room) => room.roomId !== input.roomId), next]);
  const exterior = knownExterior(stored);
  writeStored({
    contract: ROOM_LOCATION_CONTRACT,
    assemblyId: assembly.assemblyId,
    updatedAt: new Date().toISOString(),
    rooms,
    exterior,
  });
  return { contract: ROOM_LOCATION_CONTRACT, assemblyId: assembly.assemblyId, rooms, exterior, withheld: false, message: null };
}

export function clearRoomLocation(roomId: unknown): RoomLocationView {
  const assembly = currentAssembly();
  const stored = readStored();
  if (stored && stored.assemblyId !== assembly.assemblyId) {
    throw new RoomLocationError("Saved locations belong to another assembly and were not changed.", 409);
  }
  if (typeof roomId !== "string" || !roomIds().includes(roomId)) {
    throw new RoomLocationError("Choose one of the twelve interior rooms.");
  }
  const rooms = (stored?.rooms ?? []).filter((room) => room.roomId !== roomId);
  const exterior = knownExterior(stored);
  writeStored({
    contract: ROOM_LOCATION_CONTRACT,
    assemblyId: assembly.assemblyId,
    updatedAt: new Date().toISOString(),
    rooms,
    exterior,
  });
  return { contract: ROOM_LOCATION_CONTRACT, assemblyId: assembly.assemblyId, rooms, exterior, withheld: false, message: null };
}
