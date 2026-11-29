import { readFileSync } from "node:fs";
import path from "node:path";

export const ACTIVE_PROGRAM_CONTRACT = "interpretation-active-program-v1" as const;

export type RoomRequirements = "client-record" | "interpretation-record";

export type ApprovedDesire = {
  criterionId: string;
  value: 0 | 1 | 2;
  weight: 1 | 2 | 3;
  source: "interpretation";
  reason: string;
};

export type ApprovedArea = { min: number; max: number };

export type ActiveProgramRoom = {
  id: string;
  name: string | null;
  requirements: RoomRequirements;
  access: string | null;
  spaces: string | null;
  operations: string | null;
  contexts: string[];
  desires: ApprovedDesire[];
  codeArea: ApprovedArea | null;
  storedArea: ApprovedArea | null;
};

export type RetiredProgramRoom = {
  id: string;
  name: string;
  reason: string;
};

export type ExteriorProgramPlace = {
  id: string;
  name: string;
  note: string;
};

export type AreaTargetDecision = {
  approvedSource: "lib/skill4/program-area.ts";
  approvedDate: "2026-11-23";
  preservedSources: ["lib/skill4/program-area.ts", "data/skill4/finished-programs"];
  statement: string;
  rooms: { id: string; min: number; max: number }[];
};

export type InterpretationMethodology = {
  organization: "zoning-and-site-strategy";
  geometry: "a07-morphology-and-habitable-clearance";
  groundFloor: "zoning-extent";
  areaRole: "reference-benchmark";
  statement: string;
};

export type ActiveProgram = {
  contract: typeof ACTIVE_PROGRAM_CONTRACT;
  rooms: ActiveProgramRoom[];
  retired: RetiredProgramRoom[];
  exterior: ExteriorProgramPlace[];
  areaTargets: AreaTargetDecision;
  methodology: InterpretationMethodology;
};

const FILE = path.join(process.cwd(), "data", "interpretation", "active-program.json");

export class ActiveProgramError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActiveProgramError";
  }
}

const SECONDARY_LOBBY = [
  ["complexity", 1, 2],
  ["proportionality", 2, 3],
  ["centrality", 1, 2],
  ["openness", 2, 3],
  ["connectivity", 2, 3],
  ["directionality", 2, 3],
  ["immersive", 1, 2],
  ["visibility", 2, 3],
  ["receptivity", 2, 3],
] as const;

function readArea(value: unknown): ApprovedArea | null {
  if (!value || typeof value !== "object") return null;
  const area = value as { min?: unknown; max?: unknown };
  if (typeof area.min !== "number" || typeof area.max !== "number" || area.min >= area.max) return null;
  return { min: area.min, max: area.max };
}

function readDesires(value: unknown): ApprovedDesire[] | null {
  if (!Array.isArray(value)) return null;
  const desires: ApprovedDesire[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const desire = item as Partial<ApprovedDesire>;
    if (typeof desire.criterionId !== "string" || (desire.value !== 0 && desire.value !== 1 && desire.value !== 2)) return null;
    if (desire.weight !== 1 && desire.weight !== 2 && desire.weight !== 3) return null;
    if (desire.source !== "interpretation" || typeof desire.reason !== "string" || desire.reason.trim().length < 12) return null;
    desires.push({ criterionId: desire.criterionId, value: desire.value, weight: desire.weight, source: "interpretation", reason: desire.reason.trim() });
  }
  return desires;
}

const APPROVED_AREA_ROOMS = [
  ["architecture-design-studio", 2000, 3200],
  ["product-design-studio", 1800, 3000],
  ["prototyping-fabrication-lab", 2000, 3500],
  ["biological-research-lab", 2000, 3500],
  ["interdisciplinary-collaboration-hub", 1500, 2500],
  ["indoor-public-gathering", 1500, 2500],
  ["waterfront-gathering", 1200, 2500],
  ["public-restaurant", 1500, 2500],
] as const;

function readAreaTargets(value: unknown): AreaTargetDecision {
  if (!value || typeof value !== "object") throw new ActiveProgramError("The approved area-target decision is missing.");
  const body = value as { approvedSource?: unknown; approvedDate?: unknown; preservedSources?: unknown; statement?: unknown; rooms?: unknown };
  if (body.approvedSource !== "lib/skill4/program-area.ts" || body.approvedDate !== "2026-11-23") {
    throw new ActiveProgramError("The approved area targets are the November 23 program-area ranges.");
  }
  if (!Array.isArray(body.preservedSources) || body.preservedSources.join("|") !== "lib/skill4/program-area.ts|data/skill4/finished-programs") {
    throw new ActiveProgramError("Both original area sources must stay recorded.");
  }
  if (!readName(body.statement) || !Array.isArray(body.rooms)) throw new ActiveProgramError("The area-target decision is incomplete.");
  const rooms = body.rooms.map((item) => {
    if (!item || typeof item !== "object") throw new ActiveProgramError("An approved area target is missing.");
    const room = item as { id?: unknown; min?: unknown; max?: unknown };
    if (typeof room.id !== "string" || typeof room.min !== "number" || typeof room.max !== "number") {
      throw new ActiveProgramError("An approved area target needs a room and a range.");
    }
    return { id: room.id, min: room.min, max: room.max };
  });
  const recorded = rooms.map((room) => `${room.id}:${room.min}-${room.max}`).join(",");
  const expected = APPROVED_AREA_ROOMS.map(([id, min, max]) => `${id}:${min}-${max}`).join(",");
  if (recorded !== expected) throw new ActiveProgramError("The approved area targets do not match the November 23 ranges.");
  return {
    approvedSource: "lib/skill4/program-area.ts",
    approvedDate: "2026-11-23",
    preservedSources: ["lib/skill4/program-area.ts", "data/skill4/finished-programs"],
    statement: readName(body.statement)!,
    rooms,
  };
}

function readName(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function readActiveProgram(): ActiveProgram {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(FILE, "utf8"));
  } catch {
    throw new ActiveProgramError("The Architectural Interpretation program could not be read.");
  }
  if (!parsed || typeof parsed !== "object") throw new ActiveProgramError("The Architectural Interpretation program is not a record.");
  const body = parsed as { contract?: unknown; rooms?: unknown; retired?: unknown; exterior?: unknown; areaTargets?: unknown; methodology?: unknown };
  if (body.contract !== ACTIVE_PROGRAM_CONTRACT || !Array.isArray(body.rooms) || !Array.isArray(body.retired) || !Array.isArray(body.exterior)) {
    throw new ActiveProgramError("The Architectural Interpretation program is not the active-program record.");
  }
  const areaTargets = readAreaTargets(body.areaTargets);
  const rooms: ActiveProgramRoom[] = body.rooms.map((item) => {
    if (!item || typeof item !== "object") throw new ActiveProgramError("An active room is missing.");
    const room = item as { id?: unknown; name?: unknown; requirements?: unknown; access?: unknown; spaces?: unknown; operations?: unknown; contexts?: unknown; desires?: unknown; codeArea?: unknown; storedArea?: unknown };
    if (typeof room.id !== "string" || (room.requirements !== "client-record" && room.requirements !== "interpretation-record")) {
      throw new ActiveProgramError("An active room has no id or requirement status.");
    }
    const contexts = Array.isArray(room.contexts) && room.contexts.every((item) => item === "lobby" || item === "workspace" || item === "gathering")
      ? room.contexts
      : [];
    const desires = room.requirements === "interpretation-record" ? readDesires(room.desires) : [];
    if (room.requirements === "client-record" && (room.desires != null || room.codeArea != null || room.storedArea != null)) {
      throw new ActiveProgramError("A client-record room keeps its requirements in the client brief.");
    }
    if (room.requirements === "interpretation-record" && !desires) {
      throw new ActiveProgramError("Secondary Public Lobby is missing its approved ratings and weights.");
    }
    return {
      id: room.id,
      name: readName(room.name),
      requirements: room.requirements,
      access: readName(room.access),
      spaces: readName(room.spaces),
      operations: readName(room.operations),
      contexts,
      desires: desires ?? [],
      codeArea: room.requirements === "interpretation-record" ? readArea(room.codeArea) : null,
      storedArea: room.requirements === "interpretation-record" ? readArea(room.storedArea) : null,
    };
  });
  const retired: RetiredProgramRoom[] = body.retired.map((item) => {
    if (!item || typeof item !== "object") throw new ActiveProgramError("A retired room is missing.");
    const room = item as { id?: unknown; name?: unknown; reason?: unknown };
    if (typeof room.id !== "string" || !readName(room.name) || !readName(room.reason)) {
      throw new ActiveProgramError("A retired room needs an id, a name, and a reason.");
    }
    return { id: room.id, name: readName(room.name)!, reason: readName(room.reason)! };
  });
  const exterior: ExteriorProgramPlace[] = body.exterior.map((item) => {
    if (!item || typeof item !== "object") throw new ActiveProgramError("An exterior place is missing.");
    const place = item as { id?: unknown; name?: unknown; note?: unknown };
    if (typeof place.id !== "string" || !readName(place.name) || !readName(place.note)) {
      throw new ActiveProgramError("An exterior place needs an id, a name, and a note.");
    }
    return { id: place.id, name: readName(place.name)!, note: readName(place.note)! };
  });
  const ids = rooms.map((room) => room.id);
  if (ids.length !== 12 || new Set(ids).size !== ids.length) {
    throw new ActiveProgramError("Architectural Interpretation must have twelve distinct interior rooms.");
  }
  if (ids.includes("staff-dining") || !retired.some((room) => room.id === "staff-dining")) {
    throw new ActiveProgramError("Staff Dining + Break Area is not an active Architectural Interpretation room.");
  }
  const lobby = rooms.find((room) => room.id === "secondary-public-lobby");
  if (!lobby || lobby.requirements !== "interpretation-record" || !lobby.name) {
    throw new ActiveProgramError("Secondary Public Lobby is missing from the active program.");
  }
  if (lobby.access !== "Public" || lobby.contexts.join(",") !== "lobby" || !lobby.spaces || !lobby.operations) {
    throw new ActiveProgramError("Secondary Public Lobby is missing its approved lobby description.");
  }
  const approved = lobby.desires.map((desire) => `${desire.criterionId}:${desire.value}/${desire.weight}`).join(",");
  const expected = SECONDARY_LOBBY.map(([id, value, weight]) => `${id}:${value}/${weight}`).join(",");
  if (approved !== expected) {
    throw new ActiveProgramError("Secondary Public Lobby ratings or weights do not match the approved lobby record.");
  }
  if (lobby.codeArea?.min !== 600 || lobby.codeArea.max !== 1200 || lobby.storedArea?.min !== 600 || lobby.storedArea.max !== 1200) {
    throw new ActiveProgramError("Secondary Public Lobby area targets must be 600–1,200 sf in both authorities.");
  }
  if (!rooms.some((room) => room.id === "private-staff-lobby" && room.requirements === "client-record")) {
    throw new ActiveProgramError("Private Staff Lobby is missing from the active program.");
  }
  if (rooms.some((room) => room.requirements === "interpretation-record" && room.id !== "secondary-public-lobby")) {
    throw new ActiveProgramError("Only Secondary Public Lobby carries an Interpretation requirement record.");
  }
  if (rooms.some((room) => room.requirements === "client-record" && room.name)) {
    throw new ActiveProgramError("A client-record room takes its name from the client brief.");
  }
  const exteriorIds = exterior.map((place) => place.id);
  if (exteriorIds.length !== 1 || exteriorIds[0] !== "outdoor-courtyard" || ids.includes("outdoor-courtyard")) {
    throw new ActiveProgramError("Outdoor Courtyard stays outside the twelve interior rooms.");
  }
  const retiredIds = new Set(retired.map((room) => room.id));
  if ([...retiredIds].some((id) => ids.includes(id) || exteriorIds.includes(id))) {
    throw new ActiveProgramError("A retired room is still listed as active.");
  }
  return { contract: ACTIVE_PROGRAM_CONTRACT, rooms, retired, exterior, areaTargets, methodology: readMethodology(body.methodology) };
}

function readMethodology(value: unknown): InterpretationMethodology {
  if (!value || typeof value !== "object") throw new ActiveProgramError("The Architectural Interpretation methodology is missing.");
  const body = value as { organization?: unknown; geometry?: unknown; groundFloor?: unknown; areaRole?: unknown; statement?: unknown };
  if (body.organization !== "zoning-and-site-strategy" || body.geometry !== "a07-morphology-and-habitable-clearance" || body.groundFloor !== "zoning-extent" || body.areaRole !== "reference-benchmark") {
    throw new ActiveProgramError("The methodology no longer matches the approved zoning, morphology, and reference-area record.");
  }
  const statement = readName(body.statement);
  if (!statement) throw new ActiveProgramError("The methodology statement is missing.");
  return {
    organization: "zoning-and-site-strategy",
    geometry: "a07-morphology-and-habitable-clearance",
    groundFloor: "zoning-extent",
    areaRole: "reference-benchmark",
    statement,
  };
}

export function interpretationRoomIds() {
  return readActiveProgram().rooms.map((room) => room.id);
}
