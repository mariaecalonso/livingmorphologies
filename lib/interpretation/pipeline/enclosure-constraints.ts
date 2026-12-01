/**
 * Three-room constraints taken from Enclosure Reference V1.
 * Openings are classified in plan. Nothing here is approved, and no path is drawn.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { readEnclosureReferenceManifest, readEnclosureReferenceMesh } from "@/lib/interpretation/enclosure-reference";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { closestOnTriangle } from "@/lib/skill6/geometry";
import { pointInsideRing, zoneEnvelope } from "./constraint-geometry";

export const THREE_ROOM_ENCLOSURE_CONSTRAINTS = "interpretation-three-room-enclosure-constraints-v1" as const;

const ACCESS_MAX_Y_FT = 8;
const CELL_FT = 4;

const ROOMS = [
  { roomId: "private-staff-lobby", zoneIds: ["z13", "z15"] },
  { roomId: "interdisciplinary-collaboration-hub", zoneIds: ["z14", "z46"] },
  { roomId: "biological-research-lab", zoneIds: ["z16", "z17"] },
] as const;

export type JunctionCheck = {
  protectedAir: "clear" | "enters";
  access: "clear" | "covers";
  boundary: "inside-owner" | "outside-owner";
};

type RoomConstraint = {
  roomId: string;
  zoneIds: string[];
  accessTriangles: number;
  accessCells: number;
  otherOpeningTriangles: number;
};

type Built = {
  contract: typeof THREE_ROOM_ENCLOSURE_CONSTRAINTS;
  reference: "interpretation-enclosure-reference-v1";
  approved: false;
  accessMaxYFt: number;
  cellFt: number;
  roof: "excluded";
  protectedAir: "Open volume at or above 8 ft, inside the room zones and inside the reference exterior. The roof is not this air.";
  circulation: "Access-band openings stay clear. No circulation path is stored or invented.";
  wholeBuildingEntranceSqFt: number | null;
  entranceNote: "The reference entrance area is the whole-building veil audit. It is not a door for one of these rooms.";
  rooms: RoomConstraint[];
  internalBoundaries: { between: [string, string]; gapFt: number; source: string }[];
  cells: Map<string, Set<string>>;
  owners: Map<string, string>;
  rings: { roomId: string; polygon: { x: number; z: number }[] }[];
  staffOpenings: { ax: number; ay: number; az: number; bx: number; by: number; bz: number; cx: number; cy: number; cz: number }[];
};

let cached: Built | null = null;

function ownersOf() {
  const file = path.join(process.cwd(), "data", "interpretation", "three-room-configuration.json");
  const body = JSON.parse(readFileSync(file, "utf8")) as { classes?: { ownedLobby?: string[]; ownedBiology?: string[] } };
  const owners = new Map<string, string>();
  for (const id of body.classes?.ownedLobby ?? []) owners.set(id, "private-staff-lobby");
  for (const id of body.classes?.ownedBiology ?? []) owners.set(id, "biological-research-lab");
  return owners;
}

export function threeRoomEnclosureConstraints() {
  if (cached) return cached;
  const manifest = readEnclosureReferenceManifest();
  const mesh = readEnclosureReferenceMesh("openings");
  const rings = ROOMS.flatMap((room) => room.zoneIds.flatMap((zoneId) => {
    const envelope = zoneEnvelope(zoneId);
    return envelope ? [{ roomId: room.roomId, polygon: envelope.polygon }] : [];
  }));
  const cells = new Map<string, Set<string>>(ROOMS.map((room) => [room.roomId, new Set<string>()]));
  const staffOpenings: Built["staffOpenings"] = [];
  const counts = new Map(ROOMS.map((room) => [room.roomId, { accessTriangles: 0, otherOpeningTriangles: 0 }]));
  const { positions, indices } = mesh;
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const a = indices[triangle] * 3;
    const b = indices[triangle + 1] * 3;
    const c = indices[triangle + 2] * 3;
    const x = (positions[a] + positions[b] + positions[c]) / 3;
    const y = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
    const z = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
    const roomId = rings.find((ring) => pointInsideRing(ring.polygon, x, z))?.roomId;
    if (!roomId) continue;
    const count = counts.get(roomId);
    if (!count) continue;
    if (y >= 0 && y < ACCESS_MAX_Y_FT) {
      count.accessTriangles += 1;
      cells.get(roomId)?.add(`${Math.floor(x / CELL_FT)}:${Math.floor(z / CELL_FT)}`);
      if (roomId === "private-staff-lobby") {
        staffOpenings.push({
          ax: positions[a], ay: positions[a + 1], az: positions[a + 2],
          bx: positions[b], by: positions[b + 1], bz: positions[b + 2],
          cx: positions[c], cy: positions[c + 1], cz: positions[c + 2],
        });
      }
    } else count.otherOpeningTriangles += 1;
  }
  cached = {
    contract: THREE_ROOM_ENCLOSURE_CONSTRAINTS,
    reference: manifest.contract,
    approved: false,
    accessMaxYFt: ACCESS_MAX_Y_FT,
    cellFt: CELL_FT,
    roof: "excluded",
    protectedAir: "Open volume at or above 8 ft, inside the room zones and inside the reference exterior. The roof is not this air.",
    circulation: "Access-band openings stay clear. No circulation path is stored or invented.",
    wholeBuildingEntranceSqFt: typeof (manifest as { entranceSqFt?: unknown }).entranceSqFt === "number"
      ? (manifest as { entranceSqFt: number }).entranceSqFt
      : null,
    entranceNote: "The reference entrance area is the whole-building veil audit. It is not a door for one of these rooms.",
    rooms: ROOMS.map((room) => ({
      roomId: room.roomId,
      zoneIds: [...room.zoneIds],
      accessTriangles: counts.get(room.roomId)?.accessTriangles ?? 0,
      accessCells: cells.get(room.roomId)?.size ?? 0,
      otherOpeningTriangles: counts.get(room.roomId)?.otherOpeningTriangles ?? 0,
    })),
    internalBoundaries: [
      { between: ["private-staff-lobby", "interdisciplinary-collaboration-hub"], gapFt: 0.1, source: "data/interpretation/three-room-configuration.json" },
      { between: ["private-staff-lobby", "biological-research-lab"], gapFt: 0.2, source: "data/interpretation/three-room-configuration.json" },
      { between: ["interdisciplinary-collaboration-hub", "biological-research-lab"], gapFt: 1.1, source: "data/interpretation/three-room-configuration.json" },
    ],
    cells,
    owners: ownersOf(),
    rings,
    staffOpenings,
  };
  return cached;
}

/** A published view of the constraints. Cell keys and owner maps stay internal. */
export function publishedEnclosureConstraints() {
  const built = threeRoomEnclosureConstraints();
  return {
    contract: built.contract,
    reference: built.reference,
    approved: built.approved,
    accessMaxYFt: built.accessMaxYFt,
    cellFt: built.cellFt,
    roof: built.roof,
    protectedAir: built.protectedAir,
    circulation: built.circulation,
    wholeBuildingEntranceSqFt: built.wholeBuildingEntranceSqFt,
    entranceNote: built.entranceNote,
    rooms: built.rooms,
    internalBoundaries: built.internalBoundaries,
  };
}

type SolidIndex = {
  buckets: Map<string, number[]>;
  positions: Float32Array;
  indices: Uint32Array;
};

function pointInTriangle(x: number, z: number, ax: number, az: number, bx: number, bz: number, cx: number, cz: number) {
  const ab = (bx - ax) * (z - az) - (bz - az) * (x - ax);
  const bc = (cx - bx) * (z - bz) - (cz - bz) * (x - bx);
  const ca = (ax - cx) * (z - cz) - (az - cz) * (x - cx);
  const same = (value: number) => value >= -0.05;
  return (same(ab) && same(bc) && same(ca)) || (same(-ab) && same(-bc) && same(-ca));
}

function indexSolid(positions: Float32Array, indices: Uint32Array): SolidIndex {
  const buckets = new Map<string, number[]>();
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const a = indices[triangle] * 3;
    const b = indices[triangle + 1] * 3;
    const c = indices[triangle + 2] * 3;
    if (positions[a + 1] >= ACCESS_MAX_Y_FT && positions[b + 1] >= ACCESS_MAX_Y_FT && positions[c + 1] >= ACCESS_MAX_Y_FT) continue;
    const minX = Math.min(positions[a], positions[b], positions[c]);
    const maxX = Math.max(positions[a], positions[b], positions[c]);
    const minZ = Math.min(positions[a + 2], positions[b + 2], positions[c + 2]);
    const maxZ = Math.max(positions[a + 2], positions[b + 2], positions[c + 2]);
    for (let ix = Math.floor(minX / CELL_FT); ix <= Math.floor(maxX / CELL_FT); ix += 1) {
      for (let iz = Math.floor(minZ / CELL_FT); iz <= Math.floor(maxZ / CELL_FT); iz += 1) {
        const key = `${ix}:${iz}`;
        const list = buckets.get(key) ?? [];
        list.push(triangle);
        buckets.set(key, list);
      }
    }
  }
  return { buckets, positions, indices };
}

function nearSolid(index: SolidIndex, x: number, y: number, z: number, limit = 0.5) {
  const ix = Math.floor(x / CELL_FT);
  const iz = Math.floor(z / CELL_FT);
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dz = -1; dz <= 1; dz += 1) {
      for (const triangle of index.buckets.get(`${ix + dx}:${iz + dz}`) ?? []) {
        const a = index.indices[triangle] * 3;
        const b = index.indices[triangle + 1] * 3;
        const c = index.indices[triangle + 2] * 3;
        const hit = closestOnTriangle(
          [x, y, z],
          [index.positions[a], index.positions[a + 1], index.positions[a + 2]],
          [index.positions[b], index.positions[b + 1], index.positions[b + 2]],
          [index.positions[c], index.positions[c + 1], index.positions[c + 2]],
        );
        if (Math.hypot(hit[0] - x, hit[1] - y, hit[2] - z) <= limit) return true;
      }
    }
  }
  return false;
}

function solidCovers(index: SolidIndex, x: number, z: number) {
  const ix = Math.floor(x / CELL_FT);
  const iz = Math.floor(z / CELL_FT);
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dz = -1; dz <= 1; dz += 1) {
      for (const triangle of index.buckets.get(`${ix + dx}:${iz + dz}`) ?? []) {
        const a = index.indices[triangle] * 3;
        const b = index.indices[triangle + 1] * 3;
        const c = index.indices[triangle + 2] * 3;
        if (pointInTriangle(x, z, index.positions[a], index.positions[a + 2], index.positions[b], index.positions[b + 2], index.positions[c], index.positions[c + 2])) return true;
      }
    }
  }
  return false;
}

function triangleGap(
  opening: Built["staffOpenings"][number],
  p: number, q: number, r: number,
  positions: number[],
) {
  const corners = [p, q, r].map((index) => [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]] as [number, number, number]);
  const openingCorners: [number, number, number][] = [
    [opening.ax, opening.ay, opening.az],
    [opening.bx, opening.by, opening.bz],
    [opening.cx, opening.cy, opening.cz],
  ];
  let best = Infinity;
  for (const corner of corners) {
    const hit = closestOnTriangle(corner, openingCorners[0], openingCorners[1], openingCorners[2]);
    best = Math.min(best, Math.hypot(hit[0] - corner[0], hit[1] - corner[1], hit[2] - corner[2]));
  }
  for (const corner of openingCorners) {
    const hit = closestOnTriangle(corner, corners[0], corners[1], corners[2]);
    best = Math.min(best, Math.hypot(hit[0] - corner[0], hit[1] - corner[1], hit[2] - corner[2]));
  }
  return best;
}

export type JunctionSample = {
  occupancyId: string;
  foot: { x: number; y: number; z: number };
  floor: { x: number; y: number; z: number };
  radius: number;
};

export type JunctionAssessment = {
  junctions: number;
  walkableInOwner: number;
  intrusion: number;
  sharedWall: number;
  insideOwner: number;
  outsideZones: number;
  entranceFt: number | null;
  entranceOccupancyId: string | null;
  findings: string[];
};

/** Walkable air is open plan below 8 ft. Shared wall means the refined solid already stands in the neighboring room. */
export function assessJunctions(
  meshes: readonly { id: string; positions: Float32Array; indices: Uint32Array }[],
  samples: readonly JunctionSample[],
): JunctionAssessment {
  const built = threeRoomEnclosureConstraints();
  const solids = new Map(meshes.map((mesh) => [mesh.id, indexSolid(mesh.positions, mesh.indices)]));
  const anyCovers = (x: number, z: number) => {
    for (const index of solids.values()) if (solidCovers(index, x, z)) return true;
    return false;
  };
  let walkableInOwner = 0;
  let walkableClear = 0;
  let intrusion = 0;
  let sharedWall = 0;
  let insideOwner = 0;
  let outsideZones = 0;
  let entranceFt = Infinity;
  let entranceOccupancyId: string | null = null;
  for (const sample of samples) {
    const owner = built.owners.get(sample.occupancyId) ?? null;
    const ownerSolid = solids.get(sample.occupancyId);
    const ring: { x: number; y: number; z: number }[] = [];
    for (let step = 0; step < 6; step += 1) {
      const angle = (step / 6) * Math.PI * 2;
      ring.push({
        x: sample.foot.x + Math.cos(angle) * sample.radius,
        y: sample.foot.y,
        z: sample.foot.z + Math.sin(angle) * sample.radius,
      });
    }
    const positions = [
      sample.floor.x, sample.floor.y, sample.floor.z,
      sample.foot.x, sample.foot.y, sample.foot.z,
      ...ring.flatMap((point) => [point.x, point.y, point.z]),
    ];
    const fan = (offset: number) => {
      for (let step = 0; step < 6; step += 1) {
        const gap = Math.min(
          ...built.staffOpenings.map((opening) => triangleGap(opening, offset, 2 + step, 2 + ((step + 1) % 6), positions)),
        );
        if (built.staffOpenings.length > 0 && gap < entranceFt) {
          entranceFt = gap;
          entranceOccupancyId = sample.occupancyId;
        }
      }
    };
    fan(0);
    fan(1);
    let entered: "intrusion" | "shared-wall" | null = null;
    let ownerAir = false;
    const probes = [sample.foot, ...ring];
    for (const probe of probes) {
      if (probe.y >= ACCESS_MAX_Y_FT) continue;
      const rooms = built.rings.filter((item) => pointInsideRing(item.polygon, probe.x, probe.z)).map((item) => item.roomId);
      const neighbors = rooms.filter((roomId) => roomId !== owner);
      const covered = ownerSolid ? solidCovers(ownerSolid, probe.x, probe.z) : false;
      if (neighbors.length > 0 && !covered) entered = "intrusion";
      else if (neighbors.length > 0 && covered && entered !== "intrusion") entered = "shared-wall";
      if (rooms.includes(owner ?? "") && !anyCovers(probe.x, probe.z)) ownerAir = true;
    }
    if (entered === "intrusion") intrusion += 1;
    else if (entered === "shared-wall") sharedWall += 1;
    else if (owner != null && built.rings.some((item) => item.roomId === owner && pointInsideRing(item.polygon, sample.foot.x, sample.foot.z))) {
      if (ownerAir) walkableInOwner += 1;
      else insideOwner += 1;
    } else outsideZones += 1;
  }
  const entrance = Number.isFinite(entranceFt) ? Math.round(entranceFt * 10) / 10 : null;
  const findings = [
    `Walkable air below 8 ft: ${walkableInOwner} of ${samples.length} junctions put their ring in open air inside the owning room. ${intrusion} put geometry into a neighboring room beyond the owning solid.`,
    entrance == null
      ? "Staff entrance: Enclosure Reference V1 has no access-band opening triangle inside the staff zones."
      : `Staff entrance: the nearest junction, on ${entranceOccupancyId}, is ${entrance} ft from the access-band opening triangle. The test uses the triangle and the junction faces, not a grid cell.`,
    `Boundaries: ${sharedWall} junctions meet a neighboring room where the refined solid already stands. ${intrusion} extend into a neighboring room the solid does not occupy. ${insideOwner + walkableInOwner} stay in the owning room. ${outsideZones} fall outside the six room zones.`,
  ];
  return {
    junctions: samples.length,
    walkableInOwner,
    intrusion,
    sharedWall,
    insideOwner,
    outsideZones,
    entranceFt: entrance,
    entranceOccupancyId,
    findings,
  };
}

function decodeMesh(positions: string, indices: string) {
  const positionBytes = Buffer.from(positions, "base64");
  const indexBytes = Buffer.from(indices, "base64");
  return {
    positions: new Float32Array(positionBytes.buffer, positionBytes.byteOffset, Math.floor(positionBytes.byteLength / 4)),
    indices: new Uint32Array(indexBytes.buffer, indexBytes.byteOffset, Math.floor(indexBytes.byteLength / 4)),
  };
}

function inDomain(rings: Built["rings"], x: number, z: number) {
  return rings.some((ring) => pointInsideRing(ring.polygon, x, z));
}

/** Violations in the stored 220 panels and 48 bridges. Clean results are omitted. */
export function assessTrialPieces(): string[] {
  const file = path.join(process.cwd(), "data", "interpretation", "three-room-trial-geometry.json");
  const body = JSON.parse(readFileSync(file, "utf8")) as {
    counts?: { wallPanels?: number; connections?: number };
    elements?: { positions?: string; indices?: string }[];
  };
  const element = body.elements?.[0];
  const panels = body.counts?.wallPanels ?? 0;
  const bridges = body.counts?.connections ?? 0;
  if (!element?.positions || !element.indices || panels + bridges === 0) return [];
  const mesh = decodeMesh(element.positions, element.indices);
  const built = threeRoomEnclosureConstraints();
  const solids = [...built.owners.keys()].map((id) => {
    const part = readSmoothedPart(id);
    const decoded = decodeMesh(part.positions, part.indices);
    return { id, index: indexSolid(decoded.positions, decoded.indices) };
  });
  const nearAny = (x: number, y: number, z: number) => solids.some((solid) => nearSolid(solid.index, x, y, z));
  const ownerAt = (x: number, y: number, z: number) => solids.find((solid) => nearSolid(solid.index, x, y, z))?.id ?? null;
  let panelAir = 0;
  let panelOutside = 0;
  let panelIntrusion = 0;
  let bridgeAir = 0;
  let bridgeOutside = 0;
  let bridgeUnnecessary = 0;
  let entrance = 0;
  const piece = (quad: number) => {
    const base = quad * 4;
    return [0, 1, 2, 3].map((offset) => ({
      x: mesh.positions[(base + offset) * 3],
      y: mesh.positions[(base + offset) * 3 + 1],
      z: mesh.positions[(base + offset) * 3 + 2],
    }));
  };
  const entranceHit = (corners: { x: number; y: number; z: number }[]) => {
    if (built.staffOpenings.length === 0) return false;
    const positions = corners.flatMap((corner) => [corner.x, corner.y, corner.z]);
    for (const opening of built.staffOpenings) {
      if (triangleGap(opening, 0, 1, 2, positions) < 0.5) return true;
      if (corners.length > 3 && triangleGap(opening, 0, 2, 3, positions) < 0.5) return true;
    }
    return false;
  };
  for (let quad = 0; quad < panels; quad += 1) {
    const corners = piece(quad);
    if (corners.some((corner) => !inDomain(built.rings, corner.x, corner.z))) panelOutside += 1;
    const top = {
      x: (corners[2].x + corners[3].x) / 2,
      y: (corners[2].y + corners[3].y) / 2,
      z: (corners[2].z + corners[3].z) / 2,
    };
    const floor = {
      x: (corners[0].x + corners[1].x) / 2,
      y: (corners[0].y + corners[1].y) / 2,
      z: (corners[0].z + corners[1].z) / 2,
    };
    const owner = ownerAt(top.x, top.y, top.z);
    const ownerRoom = owner ? built.owners.get(owner) ?? null : null;
    const ownerIndex = owner ? solids.find((solid) => solid.id === owner)?.index ?? null : null;
    let air = false;
    let intrusion = false;
    for (const step of [0.25, 0.5, 0.75]) {
      const probe = {
        x: floor.x + (top.x - floor.x) * step,
        y: floor.y + (top.y - floor.y) * step,
        z: floor.z + (top.z - floor.z) * step,
      };
      if (probe.y >= ACCESS_MAX_Y_FT || !inDomain(built.rings, probe.x, probe.z)) continue;
      if (!nearAny(probe.x, probe.y, probe.z)) air = true;
      const rooms = built.rings.filter((ring) => pointInsideRing(ring.polygon, probe.x, probe.z)).map((ring) => ring.roomId);
      if (ownerRoom && rooms.some((roomId) => roomId !== ownerRoom) && !(ownerIndex && nearSolid(ownerIndex, probe.x, probe.y, probe.z))) intrusion = true;
    }
    if (air) panelAir += 1;
    if (intrusion) panelIntrusion += 1;
    if (entranceHit(corners)) entrance += 1;
  }
  for (let quad = panels; quad < panels + bridges; quad += 1) {
    const corners = piece(quad);
    if (corners.some((corner) => !inDomain(built.rings, corner.x, corner.z))) bridgeOutside += 1;
    const start = corners[0];
    const end = corners[3];
    const startOwner = ownerAt(start.x, start.y, start.z);
    const endOwner = ownerAt(end.x, end.y, end.z);
    const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, z: (start.z + end.z) / 2 };
    if (startOwner != null && startOwner === endOwner && nearAny(mid.x, mid.y, mid.z)) bridgeUnnecessary += 1;
    const low = { x: (corners[1].x + corners[2].x) / 2, y: (corners[1].y + corners[2].y) / 2, z: (corners[1].z + corners[2].z) / 2 };
    if (low.y < ACCESS_MAX_Y_FT && inDomain(built.rings, low.x, low.z) && !nearAny(low.x, low.y, low.z)) bridgeAir += 1;
    if (entranceHit(corners)) entrance += 1;
  }
  const findings: string[] = [];
  if (panelAir > 0) findings.push(`${panelAir} of ${panels} panels obstruct walkable air below 8 ft.`);
  if (panelIntrusion > 0) findings.push(`${panelIntrusion} of ${panels} panels extend into a neighboring room the owning solid does not occupy.`);
  if (bridgeAir > 0) findings.push(`${bridgeAir} of ${bridges} bridges obstruct walkable air below 8 ft.`);
  if (bridgeUnnecessary > 0) findings.push(`${bridgeUnnecessary} of ${bridges} bridges repeat a connection the solids already occupy.`);
  if (panelOutside > 0) findings.push(`${panelOutside} of ${panels} panels leave the six-room domain.`);
  if (bridgeOutside > 0) findings.push(`${bridgeOutside} of ${bridges} bridges leave the six-room domain.`);
  if (entrance > 0) findings.push(`${entrance} panels or bridges meet the staff entrance opening.`);
  return findings;
}

export function readJunctionFindings(): string[] {
  const file = path.join(process.cwd(), "data", "interpretation", "three-room-trial-geometry.json");
  try {
    const body = JSON.parse(readFileSync(file, "utf8")) as { findings?: unknown };
    return Array.isArray(body.findings) ? body.findings.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function checkJunction(occupancyId: string, x: number, y: number, z: number): JunctionCheck {
  const built = threeRoomEnclosureConstraints();
  const owner = built.owners.get(occupancyId) ?? null;
  const cell = `${Math.floor(x / CELL_FT)}:${Math.floor(z / CELL_FT)}`;
  const covers = owner != null && (built.cells.get(owner)?.has(cell) ?? false);
  const insideOwner = owner != null && built.rings.some((ring) => ring.roomId === owner && pointInsideRing(ring.polygon, x, z));
  return {
    protectedAir: y >= ACCESS_MAX_Y_FT ? "enters" : "clear",
    access: covers ? "covers" : "clear",
    boundary: insideOwner ? "inside-owner" : "outside-owner",
  };
}
