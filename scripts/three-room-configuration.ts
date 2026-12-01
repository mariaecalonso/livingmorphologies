/**
 * Identification only. Canonical refined A07, classified by assembly zone.
 * No cluster is moved and no intervention is generated.
 */
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { readRoomLocations } from "@/lib/interpretation/room-locations";

const PREVIEW = "C:/Users/renat/AppData/Local/Temp/three-room-config";
const RECORD = "data/interpretation/three-room-configuration.json";
const STUDY = ["private-staff-lobby", "interdisciplinary-collaboration-hub", "biological-research-lab"];
const FACING_HUB = ["occ-z15--3", "occ-z15--5", "occ-z16--1q", "occ-z16--1r", "occ-z17--26", "occ-z17--27", "occ-z17--29", "occ-z17--2b", "occ-z17--2f", "occ-z17--2g"];

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function compact(positions: Float32Array, indices: Uint32Array, stride: number) {
  if (stride <= 1) return { positions, indices };
  const used = new Map<number, number>();
  const nextPositions: number[] = [];
  const nextIndices: number[] = [];
  const take = (id: number) => {
    const found = used.get(id);
    if (found != null) return found;
    const index = nextPositions.length / 3;
    used.set(id, index);
    nextPositions.push(positions[id * 3], positions[id * 3 + 1], positions[id * 3 + 2]);
    return index;
  };
  for (let triangle = 0; triangle < indices.length; triangle += 3 * stride) {
    nextIndices.push(take(indices[triangle]), take(indices[triangle + 1]), take(indices[triangle + 2]));
  }
  return { positions: Float32Array.from(nextPositions), indices: Uint32Array.from(nextIndices) };
}
function encode(name: string, positions: Float32Array, indices: Uint32Array, flags: number) {
  const nameBytes = Buffer.from(name);
  const pad = (4 - (nameBytes.length % 4)) % 4;
  const out = Buffer.alloc(16 + nameBytes.length + pad + positions.byteLength + indices.byteLength);
  out.writeUInt32LE(nameBytes.length, 0);
  out.writeUInt32LE(positions.length / 3, 4);
  out.writeUInt32LE(indices.length, 8);
  out.writeUInt32LE(flags, 12);
  nameBytes.copy(out, 16);
  Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).copy(out, 16 + nameBytes.length + pad);
  Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).copy(out, 16 + nameBytes.length + pad + positions.byteLength);
  return out;
}

function main() {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The selected assembly is not A07.");
  const locations = readRoomLocations();
  const roomOf = (zoneId: string) => locations.rooms.find((room) => room.zoneIds.includes(zoneId))?.roomId ?? null;
  const neighborRooms = new Set(["architecture-design-studio", "product-design-studio", "prototyping-fabrication-lab"]);
  const chunks: Buffer[] = [];
  const owned: { id: string; zoneId: string; roomId: string; at: number[] }[] = [];
  const classes = { ownedLobby: [] as string[], ownedBiology: [] as string[], neighboring: [] as string[], context: [] as string[] };
  let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
  let studyMinX = Infinity; let studyMaxX = -Infinity; let studyMinZ = Infinity; let studyMaxZ = -Infinity;
  for (const record of assembly.occupancy) {
    const roomId = roomOf(record.zoneId);
    const ownedStudy = roomId === "private-staff-lobby" || roomId === "biological-research-lab";
    const neighbor = roomId != null && neighborRooms.has(roomId);
    const flags = roomId === "private-staff-lobby" ? 1 : roomId === "biological-research-lab" ? 2 : neighbor ? 3 : 0;
    const part = readSmoothedPart(record.occupancyId);
    const positions = floats(part.positions);
    const indices = indicesOf(part.indices);
    let sx = 0; let sy = 0; let sz = 0;
    for (let index = 0; index < positions.length; index += 3) {
      sx += positions[index]; sy += positions[index + 1]; sz += positions[index + 2];
      minX = Math.min(minX, positions[index]); maxX = Math.max(maxX, positions[index]);
      minZ = Math.min(minZ, positions[index + 2]); maxZ = Math.max(maxZ, positions[index + 2]);
    }
    const count = positions.length / 3;
    const at = [sx / count, sy / count, sz / count];
    if (ownedStudy) {
      studyMinX = Math.min(studyMinX, at[0]); studyMaxX = Math.max(studyMaxX, at[0]);
      studyMinZ = Math.min(studyMinZ, at[2]); studyMaxZ = Math.max(studyMaxZ, at[2]);
      owned.push({ id: record.occupancyId, zoneId: record.zoneId, roomId: roomId!, at });
      if (roomId === "private-staff-lobby") classes.ownedLobby.push(record.occupancyId);
      else classes.ownedBiology.push(record.occupancyId);
    } else if (neighbor) classes.neighboring.push(`${record.occupancyId}:${record.zoneId}:${roomId}`);
    else classes.context.push(record.occupancyId);
    const shown = compact(positions, indices, ownedStudy ? 1 : neighbor ? 3 : 10);
    chunks.push(encode(record.occupancyId, shown.positions, shown.indices, flags));
  }
  const zoneIds = ["z15", "z13", "z14", "z46", "z16", "z17", "z18", "z19", "z42", "z44", "z45", "z43"];
  const zones = zoneIds.flatMap((id) => {
    const zone = assembly.zones.find((item) => item.id === id);
    if (!zone) return [];
    for (const point of zone.points) {
      studyMinX = Math.min(studyMinX, point.x); studyMaxX = Math.max(studyMaxX, point.x);
      studyMinZ = Math.min(studyMinZ, point.z); studyMaxZ = Math.max(studyMaxZ, point.z);
    }
    const roomId = roomOf(id);
    const role = roomId === "interdisciplinary-collaboration-hub" || id === "z13" ? "unassigned-domain" : roomId === "private-staff-lobby" || roomId === "biological-research-lab" ? "owned-room" : "neighbor";
    return [{ id, roomId, kind: role, points: zone.points.map((point) => [point.x, point.z]) }];
  });
  const header = Buffer.alloc(4);
  header.writeUInt32LE(chunks.length, 0);
  mkdirSync(PREVIEW, { recursive: true });
  writeFileSync(`${PREVIEW}/scene.bin`, Buffer.concat([header, ...chunks]));
  const source = "C:/Users/renat/AppData/Local/Temp/a07-verify";
  if (existsSync(`${source}/three.module.js`)) {
    copyFileSync(`${source}/three.module.js`, `${PREVIEW}/three.module.js`);
    copyFileSync(`${source}/three.core.js`, `${PREVIEW}/three.core.js`);
  }
  const view = {
    building: [(minX + maxX) / 2, 8, (minZ + maxZ) / 2],
    buildingSpan: Math.max(maxX - minX, maxZ - minZ) * 0.56,
    study: [(studyMinX + studyMaxX) / 2, 6, (studyMinZ + studyMaxZ) / 2],
    studySpan: Math.max(studyMaxX - studyMinX, studyMaxZ - studyMinZ) * 0.62,
    zones,
    labels: owned.map((item) => ({ ...item, facesHub: FACING_HUB.includes(item.id) })),
  };
  writeFileSync(`${PREVIEW}/view.json`, JSON.stringify(view));
  writeFileSync(RECORD, JSON.stringify({
    contract: "three-room-configuration-v1",
    status: "continued",
    scope: "interpretation-scope-v1",
    approved: false,
    acceptedModel: false,
    operations: "redirected",
    exteriorRoof: "stopped",
    geometry: "floor-to-wall",
    priorTrial: { record: "data/interpretation/lobby-hub-trial-provisional.json", standing: "discarded-reference" },
    source: "Canonical refined A07 in data/interpretation/smoothed-parts. Poses are the assembly poses. No cluster was relocated.",
    ownership: "A cluster is owned by the room whose confirmed zoneIds contain its assembly zoneId.",
    classes,
    unassignedDomains: [
      { id: "z13", roomId: "private-staff-lobby", note: "Lobby zone with zoning and no assigned cluster." },
      { id: "z14", roomId: "interdisciplinary-collaboration-hub", note: "Hub zone with zoning and no assigned cluster." },
      { id: "z46", roomId: "interdisciplinary-collaboration-hub", note: "Hub zone with zoning and no assigned cluster." },
    ],
    facingHub: {
      source: "Decision Atlas role reading, neighboring solids sampled inside the Hub zones. This does not transfer ownership.",
      z14: ["occ-z15--3", "occ-z15--5", "occ-z16--1q", "occ-z16--1r", "occ-z17--26", "occ-z17--27", "occ-z17--29", "occ-z17--2b", "occ-z17--2f", "occ-z17--2g"],
      z46: ["occ-z15--5"],
    },
    relationships: [
      "Lobby approaches the Hub at 0.1 ft, Biology at 0.2 ft, and Product Design and Prototyping at 0.2 ft. These are sampled boundary gaps, not shared-edge lengths.",
      "The Hub approaches Biology at 1.1 ft, Architecture at 0.4 ft, and Product Design and Prototyping at 0.1 ft.",
      "Architecture, Product Design, and the Hub have no assigned clusters. Prototyping has two clusters in z43.",
      "Circulation, openings, and habitable air are named duties in the Atlas. They are not yet measured volumes on these meshes.",
    ],
  }, null, 2));
  console.log("lobby", classes.ownedLobby.length, "biology", classes.ownedBiology.length, "neighbors", classes.neighboring.length);
}

main();
