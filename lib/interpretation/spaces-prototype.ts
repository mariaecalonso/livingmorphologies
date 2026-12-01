import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { poseFinishedMesh } from "@/lib/skill5/placed-cluster";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { WORKING_CHUNK_ID } from "@/lib/interpretation/working-chunk";
import type { FloorCell } from "@/lib/interpretation/spaces-floor";

export const SPACES_DRAFT_CONTRACT = "interpretation-spaces-draft-v1" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "spaces-draft.json");
const CELL_FT = 2;
const HEADROOM_FT = 8;
const METHOD = "zoning-ground";
/** Private Staff Lobby reference benchmark. It does not trim, expand, or reject the floor. */
const TARGET = { min: 400, max: 800 };
const REGION_SF = 40;
const ROOM_ID = "private-staff-lobby";
const LOCATIONS = path.join(process.cwd(), "data", "interpretation", "room-locations.json");
const FOOTPRINT = "building-zoning";

export type SpacesProposal = {
  id: string;
  name: string;
  note: string;
  status: "preview" | "accepted" | "rejected";
  offsetFt: number;
  areaSf: number;
  /** Tightest cluster overhead above y = 0. Null when the floor column is open. */
  clearanceFt: number | null;
  cells: FloorCell[];
};

export type SpacesDraft = {
  contract: typeof SPACES_DRAFT_CONTRACT;
  status: "provisional";
  assemblyId: string;
  roomId: typeof ROOM_ID;
  /** The one working scope. The floor is not the room. */
  chunkId: typeof WORKING_CHUNK_ID;
  roomRefs: string[];
  elementKind: "continuous-ground-floor";
  /** The slab is the selected zoning union. A room or chunk references this draft. */
  footprint: typeof FOOTPRINT;
  zoneIds: string[];
  openToSkyZoneIds: string[];
  approvedOpenings: [];
  conflicts: { kind: "headroom"; clearanceFt: number; cellCount: number; areaSf: number; tightestFt: number | null; note: string }[];
  approvedArea: { min: number; max: number };
  method: typeof METHOD;
  cellFt: number;
  selectedId: string;
  proposals: SpacesProposal[];
  message: string;
};

type Sample = { ix: number; iz: number; y: number; x: number; z: number };

function inside(points: readonly { x: number; z: number }[], x: number, z: number) {
  let hit = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
    const yCurrent = points[index].z;
    const yPrevious = points[previous].z;
    const xCurrent = points[index].x;
    const xPrevious = points[previous].x;
    if ((yCurrent > z) !== (yPrevious > z) && x < ((xPrevious - xCurrent) * (z - yCurrent)) / (yPrevious - yCurrent) + xCurrent) hit = !hit;
  }
  return hit;
}

function unpack(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}

function readMesh(programId: string, clusterId: string) {
  const finalCluster = finalClusterMeshPath(programId, clusterId);
  const finished = path.join(process.cwd(), "data", "skill4", "finished", programId, `${clusterId.replaceAll(":", "__")}.json`);
  const file = existsSync(finalCluster) ? finalCluster : existsSync(finished) ? finished : "";
  if (!file) throw new Error(`No finished mesh for ${programId} ${clusterId}.`);
  const body = JSON.parse(readFileSync(file, "utf8")) as { mesh?: { positions?: string } };
  if (!body.mesh?.positions) throw new Error(`The mesh for ${clusterId} has no positions.`);
  return unpack(body.mesh.positions);
}

function components(samples: Map<string, Sample>) {
  const keys = [...samples.keys()];
  const parent = new Map(keys.map((key) => [key, key]));
  const find = (key: string): string => {
    let cursor = key;
    while (parent.get(cursor) !== cursor) cursor = parent.get(cursor) ?? cursor;
    return cursor;
  };
  const join = (left: string, right: string) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(b, a);
  };
  for (const key of keys) {
    const [ix, iz] = key.split(",").map(Number);
    for (const next of [`${ix + 1},${iz}`, `${ix},${iz + 1}`]) if (samples.has(next)) join(key, next);
  }
  const groups = new Map<string, string[]>();
  for (const key of keys) {
    const root = find(key);
    const list = groups.get(root) ?? [];
    list.push(key);
    groups.set(root, list);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

function exteriorZoneIds() {
  if (!existsSync(LOCATIONS)) return new Set<string>();
  const body = JSON.parse(readFileSync(LOCATIONS, "utf8")) as { exterior?: { zoneIds?: string[] }[] };
  return new Set((body.exterior ?? []).flatMap((place) => place.zoneIds ?? []));
}

function pair(left: string, right: string) {
  const [ix, iz] = left.split(",").map(Number);
  const [jx, jz] = right.split(",").map(Number);
  return { ix, iz, jx, jz, score: (jx - ix) ** 2 + (jz - iz) ** 2 };
}

function closest(from: readonly string[], to: readonly string[]) {
  let best = pair(from[0] ?? "0,0", to[0] ?? "0,0");
  for (const left of from) {
    for (const right of to) {
      const next = pair(left, right);
      if (next.score < best.score) best = next;
    }
  }
  return best;
}

function compass(dx: number, dz: number) {
  const east = Math.abs(dx) >= Math.abs(dz) / 2 ? (dx > 0 ? "east" : dx < 0 ? "west" : "") : "";
  const north = Math.abs(dz) >= Math.abs(dx) / 2 ? (dz > 0 ? "north" : dz < 0 ? "south" : "") : "";
  if (north && east) return `${north} and ${east}`;
  return north || east || "beside it";
}

function separation(link: ReturnType<typeof closest>, blocked: ReadonlySet<string>, openings: ReadonlySet<string>, clear: ReadonlySet<string>) {
  const steps = Math.max(Math.abs(link.jx - link.ix), Math.abs(link.jz - link.iz));
  let solid = 0;
  let opening = 0;
  let outside = 0;
  for (let step = 1; step < steps; step += 1) {
    const key = `${Math.round(link.ix + ((link.jx - link.ix) * step) / steps)},${Math.round(link.iz + ((link.jz - link.iz) * step) / steps)}`;
    if (clear.has(key)) continue;
    if (blocked.has(key)) solid += 1;
    else if (openings.has(key)) opening += 1;
    else outside += 1;
  }
  const across = [
    solid > 0 ? "occupied mass" : "",
    opening > 0 ? "a program opening" : "",
    outside > 0 ? "ground outside the zoning outline" : "",
  ].filter(Boolean);
  const feet = Math.max(0, Math.round(Math.sqrt(link.score) * CELL_FT - CELL_FT));
  const corner = steps === 1 && Math.abs(link.jx - link.ix) + Math.abs(link.jz - link.iz) === 2;
  return { feet, corner, across: across.join(" and ") || "a gap" };
}

function regionReport(groups: string[][], blocked: ReadonlySet<string>, openings: ReadonlySet<string>, clear: ReadonlySet<string>) {
  const ranked = groups.map((keys) => ({ keys, area: keys.length * CELL_FT * CELL_FT }));
  const main = ranked.filter((region) => region.area >= REGION_SF);
  const fragments = ranked.length - main.length;
  const fragment = fragments === 0 ? "" : ` ${fragments} sampled ${fragments === 1 ? "fragment" : "fragments"} under ${REGION_SF} sf ${fragments === 1 ? "is" : "are"} included.`;
  if (main.length <= 1) {
    if (fragments === 0 || !main[0]) return "The clear ground is one connected region.";
    const gaps = ranked.filter((region) => region.area < REGION_SF).map((region) => separation(closest(region.keys, main[0].keys), blocked, openings, clear).feet);
    const near = Math.min(...gaps);
    const far = Math.max(...gaps);
    const span = near === far ? `${near} ft` : `${near}–${far} ft`;
    return `The habitable ground is one connected region of ${main[0].area.toLocaleString("en-US")} sf. ${fragments} sampled ${fragments === 1 ? "fragment" : "fragments"} under ${REGION_SF} sf sit about ${span} from it and stay in the floor. They are edge samples, not separate rooms. No connection is drawn.`;
  }
  const areas = main.map((region) => `${region.area.toLocaleString("en-US")} sf`).join(", ");
  const links = main.slice(1).map((region) => {
    let best = closest(region.keys, main[0]?.keys ?? []);
    let host = main[0]?.area ?? 0;
    for (const other of main) {
      if (other === region) continue;
      const link = closest(region.keys, other.keys);
      if (link.score < best.score) {
        best = link;
        host = other.area;
      }
    }
    const gap = separation(best, blocked, openings, clear);
    const way = compass(best.jx - best.ix, best.jz - best.iz);
    if (gap.corner) return `The ${region.area.toLocaleString("en-US")} sf region meets the ${host.toLocaleString("en-US")} sf region at a corner, so a walkable connection is still open.`;
    return `The ${region.area.toLocaleString("en-US")} sf region lies about ${gap.feet} ft ${way} of the ${host.toLocaleString("en-US")} sf region, across ${gap.across}.`;
  });
  return `${main.length} regions, ${areas}.${fragment} ${links.join(" ")} No connection is drawn.`;
}

function proposal(id: string, name: string, note: string, keys: readonly string[], samples: Map<string, Sample>, clearanceFt: number | null): SpacesProposal {
  const cells = keys.map((key) => {
    const sample = samples.get(key);
    if (!sample) throw new Error("A floor sample is missing.");
    return { ix: sample.ix, iz: sample.iz, y: Math.round(sample.y * 10) / 10 };
  });
  return {
    id,
    name,
    note,
    status: "preview",
    offsetFt: 0,
    areaSf: cells.length * CELL_FT * CELL_FT,
    clearanceFt,
    cells,
  };
}

function emptyDraft(assemblyId: string, message: string): SpacesDraft {
  return {
    contract: SPACES_DRAFT_CONTRACT,
    status: "provisional",
    assemblyId,
    roomId: ROOM_ID,
    chunkId: WORKING_CHUNK_ID,
    roomRefs: [ROOM_ID],
    elementKind: "continuous-ground-floor",
    footprint: FOOTPRINT,
    zoneIds: [],
    openToSkyZoneIds: [],
    approvedOpenings: [],
    conflicts: [],
    approvedArea: TARGET,
    method: METHOD,
    cellFt: CELL_FT,
    selectedId: "",
    proposals: [],
    message,
  };
}

export function deriveSpacesDraft(): SpacesDraft {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("Spaces needs the selected assembly A07.");
  const zones = assembly.zones;
  if (zones.length === 0) throw new Error("A07 has no zoning polygons for the ground floor.");
  const bases = [...new Set(zones.map((zone) => zone.baseFt))];
  const zonePolygons = zones.map((zone) => zone.points);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const points of zonePolygons) {
    for (const point of points) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z);
      maxZ = Math.max(maxZ, point.z);
    }
  }
  const exterior = exteriorZoneIds();
  const openingPolygons = assembly.zones.filter((zone) => exterior.has(zone.id)).map((zone) => zone.points);
  const lows = new Map<string, number>();
  const meshes = new Map<string, Float32Array>();
  for (const record of assembly.occupancy) {
    if (record.transform.x < minX - 80 || record.transform.x > maxX + 80 || record.transform.z < minZ - 80 || record.transform.z > maxZ + 80) continue;
    const key = `${record.programId}:${record.finishedClusterId}`;
    let positions = meshes.get(key);
    if (!positions) {
      positions = readMesh(record.programId, record.finishedClusterId);
      meshes.set(key, positions);
    }
    const posed = poseFinishedMesh(positions, record.transform);
    for (let index = 0; index < posed.length; index += 3) {
      const ix = Math.floor(posed[index] / CELL_FT);
      const iz = Math.floor(posed[index + 2] / CELL_FT);
      const cellKey = `${ix},${iz}`;
      const y = posed[index + 1];
      const current = lows.get(cellKey);
      if (current === undefined || y < current) lows.set(cellKey, y);
    }
  }
  const clear = new Map<string, Sample>();
  const blocked = new Set<string>();
  const openings = new Set<string>();
  const x0 = Math.floor(minX / CELL_FT) * CELL_FT;
  const x1 = Math.ceil(maxX / CELL_FT) * CELL_FT;
  const z0 = Math.floor(minZ / CELL_FT) * CELL_FT;
  const z1 = Math.ceil(maxZ / CELL_FT) * CELL_FT;
  for (let x = x0; x < x1; x += CELL_FT) {
    for (let z = z0; z < z1; z += CELL_FT) {
      const centerX = x + CELL_FT / 2;
      const centerZ = z + CELL_FT / 2;
      if (!zonePolygons.some((points) => inside(points, centerX, centerZ))) continue;
      const ix = x / CELL_FT;
      const iz = z / CELL_FT;
      const cellKey = `${ix},${iz}`;
      if (openingPolygons.some((points) => inside(points, centerX, centerZ))) openings.add(cellKey);
      const low = lows.get(cellKey);
      if (low !== undefined && low < HEADROOM_FT) blocked.add(cellKey);
      clear.set(cellKey, { ix, iz, y: 0, x: centerX, z: centerZ });
    }
  }
  const groups = components(clear);
  if (groups.length === 0) {
    return emptyDraft(assembly.assemblyId, "No ground cell falls inside the selected zoning polygons. No floor was generated.");
  }
  const chosen = groups.flat();
  let clearanceFt: number | null = null;
  for (const key of chosen) {
    const low = lows.get(key);
    if (low === undefined) continue;
    clearanceFt = clearanceFt === null ? low : Math.min(clearanceFt, low);
  }
  if (clearanceFt !== null) clearanceFt = Math.round(clearanceFt * 10) / 10;
  const floor = proposal(
    "ground",
    "Ground floor",
    "One slab at site elevation y = 0, 0.45 ft thick, on the union of the selected zoning polygons. Courtyard polygons stay in the slab and keep their open-to-sky record. Headroom under 8 ft is recorded and does not cut the slab. No approved floor opening is removed.",
    chosen,
    clear,
    clearanceFt,
  );
  const openToSkyZoneIds = zones.filter((zone) => exterior.has(zone.id)).map((zone) => zone.id);
  const missingCourts = [...exterior].filter((id) => !zones.some((zone) => zone.id === id));
  const conflicts = [{
    kind: "headroom" as const,
    clearanceFt: HEADROOM_FT,
    cellCount: blocked.size,
    areaSf: blocked.size * CELL_FT * CELL_FT,
    tightestFt: clearanceFt,
    note: "These cells stay in the slab. A07 overhead below 8 ft is a conflict, not a floor opening.",
  }];
  const elevation = bases.length === 1
    ? `Every zoning base is ${bases[0]} ft, so the slab sits on that grade.`
    : `Zoning bases differ (${bases.join(", ")} ft). The slab stays at y = 0.`;
  const courts = openToSkyZoneIds.length === 0
    ? "No courtyard zone is on this assembly."
    : `${openToSkyZoneIds.join(", ")} stay open to the sky and remain walkable ground.`;
  const absent = missingCourts.length === 0 ? "" : ` Missing courtyard zones: ${missingCourts.join(", ")}.`;
  return {
    contract: SPACES_DRAFT_CONTRACT,
    status: "provisional",
    assemblyId: assembly.assemblyId,
    roomId: ROOM_ID,
    chunkId: WORKING_CHUNK_ID,
    roomRefs: [ROOM_ID],
    elementKind: "continuous-ground-floor",
    footprint: FOOTPRINT,
    zoneIds: zones.map((zone) => zone.id),
    openToSkyZoneIds,
    approvedOpenings: [],
    conflicts,
    approvedArea: TARGET,
    method: METHOD,
    cellFt: CELL_FT,
    selectedId: floor.id,
    proposals: [floor],
    message: `Shared ground floor. ${zones.length} zoning polygons, ${floor.areaSf.toLocaleString("en-US")} sf at y = 0, 0.45 ft thick. ${elevation} ${courts}${absent} ${blocked.size.toLocaleString("en-US")} cells (${(blocked.size * CELL_FT * CELL_FT).toLocaleString("en-US")} sf) have cluster mass below 8 ft and stay in the slab. No approved floor opening is on record, so none was cut. ${regionReport(groups, blocked, openings, new Set(clear.keys()))} The Private Staff Lobby benchmark does not size this floor. Rooms and chunks reference this slab. A07 is unchanged. This is not an approved building and it is not sent to Enclosure.`,
  };
}

function writeDraft(draft: SpacesDraft) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(draft, null, 2)}\n`, "utf8");
  rmSync(FILE, { force: true });
  renameSync(temporary, FILE);
}

export function readSpacesDraft(): SpacesDraft {
  if (!existsSync(FILE)) {
    const draft = deriveSpacesDraft();
    writeDraft(draft);
    return draft;
  }
  const parsed = JSON.parse(readFileSync(FILE, "utf8")) as SpacesDraft;
  if (parsed.contract !== SPACES_DRAFT_CONTRACT || parsed.roomId !== ROOM_ID || parsed.status !== "provisional") {
    throw new Error("The spaces draft is not the provisional ground-floor record.");
  }
  if (parsed.cellFt !== CELL_FT || parsed.method !== METHOD || parsed.footprint !== FOOTPRINT) {
    const draft = deriveSpacesDraft();
    writeDraft(draft);
    return draft;
  }
  if (parsed.chunkId === WORKING_CHUNK_ID && parsed.elementKind === "continuous-ground-floor" && parsed.roomRefs?.length) return parsed;
  const linked = {
    ...parsed,
    chunkId: WORKING_CHUNK_ID,
    roomRefs: parsed.roomRefs?.length ? parsed.roomRefs : [parsed.roomId],
    elementKind: "continuous-ground-floor" as const,
  };
  writeDraft(linked);
  return linked;
}

export function updateSpacesDraft(input: { action?: unknown; id?: unknown; offsetFt?: unknown }): SpacesDraft {
  const draft = readSpacesDraft();
  const id = typeof input.id === "string" ? input.id : draft.selectedId;
  const proposal = draft.proposals.find((item) => item.id === id);
  if (!proposal) throw new Error("That floor proposal is not in the draft.");
  if (input.action === "preview") draft.selectedId = proposal.id;
  else if (input.action === "adjust") {
    if (typeof input.offsetFt !== "number" || !Number.isFinite(input.offsetFt) || input.offsetFt < -3 || input.offsetFt > 6) {
      throw new Error("The floor offset stays within 3 ft below and 6 ft above the measured surface.");
    }
    proposal.offsetFt = Math.round(input.offsetFt * 10) / 10;
    draft.selectedId = proposal.id;
  } else if (input.action === "accept") {
    proposal.status = "accepted";
    draft.selectedId = proposal.id;
  } else if (input.action === "reject") proposal.status = "rejected";
  else if (input.action === "restore") proposal.status = "preview";
  else throw new Error("Choose preview, adjust, accept, reject, or restore.");
  draft.status = "provisional";
  writeDraft(draft);
  return draft;
}
