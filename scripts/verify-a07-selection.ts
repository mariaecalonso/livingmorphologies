/**
 * Read-only check of the 12 trial meshes against canonical A07.
 * No source mesh is rewritten, moved, or regenerated.
 */
import { mkdirSync, writeFileSync, copyFileSync, existsSync, readFileSync } from "node:fs";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { readPlacedMesh } from "@/lib/interpretation/engine/source-mesh";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { readRoomLocations } from "@/lib/interpretation/room-locations";

const PREVIEW = "C:/Users/renat/AppData/Local/Temp/a07-verify";
const RECORD = "data/interpretation/a07-selection-verification.json";
const TRIAL = "C:/Users/renat/AppData/Local/Temp/lobby-hub/morphology.bin";
const TRIAL_IDS = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h", "occ-z16--1q", "occ-z16--1r", "occ-z17--26", "occ-z17--27", "occ-z17--29", "occ-z17--2b", "occ-z17--2f", "occ-z17--2g"];

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function bounds(positions: Float32Array) {
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  let sx = 0; let sy = 0; let sz = 0;
  const count = positions.length / 3;
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index]; const y = positions[index + 1]; const z = positions[index + 2];
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    sx += x; sy += y; sz += z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ, cx: sx / count, cy: sy / count, cz: sz / count, vertices: count };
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
function compact(positions: Float32Array, indices: Uint32Array, stride: number) {
  if (stride <= 1) return { positions, indices };
  const used = new Map<number, number>();
  const nextPositions: number[] = [];
  const nextIndices: number[] = [];
  const map = (id: number) => {
    const found = used.get(id);
    if (found != null) return found;
    const index = nextPositions.length / 3;
    used.set(id, index);
    nextPositions.push(positions[id * 3], positions[id * 3 + 1], positions[id * 3 + 2]);
    return index;
  };
  for (let triangle = 0; triangle < indices.length; triangle += 3 * stride) {
    nextIndices.push(map(indices[triangle]), map(indices[triangle + 1]), map(indices[triangle + 2]));
  }
  return { positions: Float32Array.from(nextPositions), indices: Uint32Array.from(nextIndices) };
}
function readBin(file: string) {
  const bin = readFileSync(file);
  const meshes = new Map<string, { positions: Float32Array; indices: Uint32Array }>();
  let cursor = 4;
  const count = bin.readUInt32LE(0);
  for (let mesh = 0; mesh < count; mesh += 1) {
    const nameLen = bin.readUInt32LE(cursor);
    const vertCount = bin.readUInt32LE(cursor + 4);
    const indexCount = bin.readUInt32LE(cursor + 8);
    cursor += 16;
    const name = bin.subarray(cursor, cursor + nameLen).toString("utf8");
    cursor += nameLen + (4 - (nameLen % 4)) % 4;
    const positions = new Float32Array(bin.buffer, bin.byteOffset + cursor, vertCount * 3);
    cursor += vertCount * 12;
    const indices = new Uint32Array(bin.buffer, bin.byteOffset + cursor, indexCount);
    cursor += indexCount * 4;
    meshes.set(name, { positions: new Float32Array(positions), indices: new Uint32Array(indices) });
  }
  return meshes;
}

function main() {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The selected assembly is not A07.");
  const locations = readRoomLocations();
  const roomOf = (zoneId: string) => locations.rooms.find((room) => room.zoneIds.includes(zoneId))?.roomId ?? null;
  const trial = existsSync(TRIAL) ? readBin(TRIAL) : new Map();
  const rows = [];
  const originalChunks: Buffer[] = [];
  const refinedChunks: Buffer[] = [];
  const trialChunks: Buffer[] = [];
  let buildingMinX = Infinity; let buildingMaxX = -Infinity; let buildingMinZ = Infinity; let buildingMaxZ = -Infinity;
  for (const record of assembly.occupancy) {
    const placed = readPlacedMesh(record.occupancyId);
    const refinedPart = readSmoothedPart(record.occupancyId);
    const refinedPositions = floats(refinedPart.positions);
    const refinedIndices = indicesOf(refinedPart.indices);
    if (!placed) throw new Error(`${record.occupancyId} has no canonical placed mesh.`);
    const placedBounds = bounds(placed.positions);
    const refinedBounds = bounds(refinedPositions);
    let maxDelta = 0;
    let meanDelta = 0;
    const sameTopology = placed.positions.length === refinedPositions.length && placed.indices.length === refinedIndices.length;
    if (sameTopology) {
      for (let index = 0; index < placed.positions.length; index += 3) {
        const delta = Math.hypot(
          refinedPositions[index] - placed.positions[index],
          refinedPositions[index + 1] - placed.positions[index + 1],
          refinedPositions[index + 2] - placed.positions[index + 2],
        );
        maxDelta = Math.max(maxDelta, delta);
        meanDelta += delta;
      }
      meanDelta /= placed.positions.length / 3;
    }
    const trialMesh = trial.get(record.occupancyId);
    let trialMax = 0;
    let trialMoved = 0;
    if (trialMesh && trialMesh.positions.length === refinedPositions.length) {
      for (let index = 0; index < refinedPositions.length; index += 3) {
        const delta = Math.hypot(
          trialMesh.positions[index] - refinedPositions[index],
          trialMesh.positions[index + 1] - refinedPositions[index + 1],
          trialMesh.positions[index + 2] - refinedPositions[index + 2],
        );
        if (delta > 0.01) trialMoved += 1;
        trialMax = Math.max(trialMax, delta);
      }
    }
    const roomId = roomOf(record.zoneId);
    const selected = TRIAL_IDS.includes(record.occupancyId);
    const domain = roomId === "private-staff-lobby" || roomId === "interdisciplinary-collaboration-hub";
    rows.push({
      occupancyId: record.occupancyId,
      zoneId: record.zoneId,
      roomId,
      programId: record.programId,
      finishedClusterId: record.finishedClusterId,
      provenance: record.provenance,
      pose: record.transform,
      source: "posed finished cluster via readPlacedMesh; refined copy is data/interpretation/smoothed-parts",
      placed: { centroid: [placedBounds.cx, placedBounds.cy, placedBounds.cz], size: [placedBounds.maxX - placedBounds.minX, placedBounds.maxY - placedBounds.minY, placedBounds.maxZ - placedBounds.minZ], vertices: placedBounds.vertices },
      refined: { centroid: [refinedBounds.cx, refinedBounds.cy, refinedBounds.cz], size: [refinedBounds.maxX - refinedBounds.minX, refinedBounds.maxY - refinedBounds.minY, refinedBounds.maxZ - refinedBounds.minZ], vertices: refinedBounds.vertices },
      sameTopology,
      refinedVersusPlaced: { maxFt: Number(maxDelta.toFixed(3)), meanFt: Number(meanDelta.toFixed(3)) },
      selectedForTrial: selected,
      assignedToInterventionRooms: domain,
      trialVersusRefined: trialMesh ? { maxFt: Number(trialMax.toFixed(3)), movedVertices: trialMoved } : null,
    });
    const flags = selected ? 1 : 0;
    const stride = selected ? 1 : 8;
    const shown = trialMesh ?? { positions: refinedPositions, indices: refinedIndices };
    const placedShow = compact(placed.positions, placed.indices, stride);
    const refinedShow = compact(refinedPositions, refinedIndices, stride);
    const trialShow = compact(shown.positions, shown.indices, stride);
    originalChunks.push(encode(record.occupancyId, placedShow.positions, placedShow.indices, flags));
    refinedChunks.push(encode(record.occupancyId, refinedShow.positions, refinedShow.indices, flags));
    trialChunks.push(encode(record.occupancyId, trialShow.positions, trialShow.indices, flags));
    buildingMinX = Math.min(buildingMinX, refinedBounds.minX);
    buildingMaxX = Math.max(buildingMaxX, refinedBounds.maxX);
    buildingMinZ = Math.min(buildingMinZ, refinedBounds.minZ);
    buildingMaxZ = Math.max(buildingMaxZ, refinedBounds.maxZ);
    console.log(record.occupancyId, record.zoneId, roomId, "delta", maxDelta.toFixed(2));
  }
  const zones = ["z15", "z13", "z14", "z46"].map((id) => {
    const zone = assembly.zones.find((item) => item.id === id);
    return zone ? { id, roomId: roomOf(id), points: zone.points.map((point) => [point.x, point.z]) } : null;
  }).filter((zone) => zone != null);
  const write = (file: string, chunks: Buffer[]) => {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(chunks.length, 0);
    writeFileSync(file, Buffer.concat([header, ...chunks]));
  };
  mkdirSync(PREVIEW, { recursive: true });
  write(`${PREVIEW}/original.bin`, originalChunks);
  write(`${PREVIEW}/refined.bin`, refinedChunks);
  write(`${PREVIEW}/trial.bin`, trialChunks);
  const source = "C:/Users/renat/AppData/Local/Temp/lobby-connect";
  if (existsSync(`${source}/three.module.js`)) {
    copyFileSync(`${source}/three.module.js`, `${PREVIEW}/three.module.js`);
    copyFileSync(`${source}/three.core.js`, `${PREVIEW}/three.core.js`);
  }
  const focus = [(buildingMinX + buildingMaxX) / 2, 8, (buildingMinZ + buildingMaxZ) / 2];
  writeFileSync(`${PREVIEW}/view.json`, JSON.stringify({
    focus,
    bounds: { minX: buildingMinX, maxX: buildingMaxX, minZ: buildingMinZ, maxZ: buildingMaxZ },
    zones,
    labels: rows.filter((row) => row.selectedForTrial).map((row) => ({ id: row.occupancyId, at: row.refined.centroid, roomId: row.roomId, zoneId: row.zoneId })),
  }));
  writeFileSync(RECORD, JSON.stringify({
    contract: "a07-selection-verification-v1",
    status: "verification",
    assemblyId: assembly.assemblyId,
    occupancyCount: rows.length,
    interventionRooms: {
      "private-staff-lobby": { zoneIds: ["z15", "z13"], occupancyIdsInRoomRecord: [] },
      "interdisciplinary-collaboration-hub": { zoneIds: ["z14", "z46"], occupancyIdsInRoomRecord: [] },
    },
    rule: "A cluster belongs to a room only when its assembly zoneId is one of that room's confirmed zoneIds. Sampled intrusion is not ownership.",
    display: "The twelve selected meshes are shown in full. The other 42 clusters are shown at every eighth triangle so the building can be drawn on the available disk. The census uses every vertex.",
    rows,
  }, null, 2));
  console.log("occupancy", rows.length, "selected outside domain", rows.filter((row) => row.selectedForTrial && !row.assignedToInterventionRooms).map((row) => row.occupancyId).join(", "));
}

main();
