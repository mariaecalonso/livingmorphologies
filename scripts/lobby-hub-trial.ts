/**
 * Provisional cumulative trial: Private Staff Lobby and Collaboration Hub.
 * Floor integration is the objective. No exterior roof. The shared floor file is not written.
 */
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { readDisplayedFloorPlate } from "@/lib/interpretation/pipeline/provisional-model";
import { readRoomLocations } from "@/lib/interpretation/room-locations";
import { readAtlasIntent } from "@/lib/interpretation/pipeline/compile";
import { zoneEnvelope, entersHabitableEnvelope, pointInsideRing } from "@/lib/interpretation/pipeline/constraint-geometry";
import { closestOnTriangle } from "@/lib/skill6/geometry";

const PREVIEW = "C:/Users/renat/AppData/Local/Temp/lobby-hub";
const RECORD = "data/interpretation/lobby-hub-trial-provisional.json";
const ROOMS = ["private-staff-lobby", "interdisciplinary-collaboration-hub"];
const SLAB = 0.45;
const ENTRANCE = { x: 41.9, z: -421.8 };
const CELL = 4;

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function key(ix: number, iz: number) {
  return `${ix},${iz}`;
}
function writeMeshes(file: string, meshes: { name: string; positions: Float32Array; indices: Uint32Array }[]) {
  let bytes = 4;
  for (const mesh of meshes) {
    const nameBytes = Buffer.byteLength(mesh.name);
    bytes += 16 + nameBytes + (4 - (nameBytes % 4)) % 4 + mesh.positions.byteLength + mesh.indices.byteLength;
  }
  const out = Buffer.alloc(bytes);
  out.writeUInt32LE(meshes.length, 0);
  let cursor = 4;
  for (const mesh of meshes) {
    const name = Buffer.from(mesh.name);
    out.writeUInt32LE(name.length, cursor);
    out.writeUInt32LE(mesh.positions.length / 3, cursor + 4);
    out.writeUInt32LE(mesh.indices.length, cursor + 8);
    out.writeUInt32LE(0, cursor + 12);
    cursor += 16;
    name.copy(out, cursor);
    cursor += name.length + (4 - (name.length % 4)) % 4;
    Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength).copy(out, cursor);
    cursor += mesh.positions.byteLength;
    Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength).copy(out, cursor);
    cursor += mesh.indices.byteLength;
  }
  writeFileSync(file, out);
}

type Zone = { id: string; polygon: { x: number; z: number }[]; minY: number; maxY: number };
type Mesh = { id: string; positions: Float32Array; indices: Uint32Array; moved: Float32Array };

function inRooms(zones: Zone[], x: number, z: number) {
  return zones.some((zone) => pointInsideRing(zone.polygon, x, z));
}
function entrance(x: number, z: number, radius = 6) {
  return Math.hypot(x - ENTRANCE.x, z - ENTRANCE.z) < radius;
}

async function main() {
  const locations = readRoomLocations();
  const rooms = locations.rooms.filter((room) => ROOMS.includes(room.roomId));
  const zoneIds = [...new Set(rooms.flatMap((room) => room.zoneIds))];
  const zones = zoneIds.flatMap((id) => {
    const envelope = zoneEnvelope(id);
    return envelope ? [{ id, polygon: envelope.polygon, minY: envelope.minY, maxY: envelope.maxY }] : [];
  });
  const volumes: ProtectedVolumeRef[] = [];
  for (const room of rooms) {
    const intent = readAtlasIntent(`${room.roomId}:protect-volume`);
    for (const volume of intent.subjects.protectedVolumes) {
      for (const zoneId of volume.zoneIds) {
        const zone = zones.find((item) => item.id === zoneId);
        if (!zone) continue;
        volumes.push({ ...volume, id: `${volume.id}:${zoneId}`, zoneIds: [zoneId], polygon: zone.polygon, minY: zone.minY, maxY: zone.maxY });
      }
    }
  }
  console.log("rooms", rooms.map((room) => `${room.roomId} zones ${room.zoneIds.join(",")} solids ${room.occupancyIds.join(",") || "none"}`).join(" || "));
  console.log("envelopes", zones.map((zone) => `${zone.id} ${zone.minY}-${zone.maxY} n${zone.polygon.length}`).join(" | "));

  const plate = await readDisplayedFloorPlate();
  if ("missing" in plate) throw new Error(plate.missing);
  const floorPositions = floats(plate.positions);
  const floorIndices = indicesOf(plate.indices);
  const floorHash = new Map<string, number[]>();
  let floorMinX = Infinity;
  let floorMaxX = -Infinity;
  let floorMinZ = Infinity;
  let floorMaxZ = -Infinity;
  for (let triangle = 0; triangle < floorIndices.length; triangle += 3) {
    const a = floorIndices[triangle] * 3;
    const b = floorIndices[triangle + 1] * 3;
    const c = floorIndices[triangle + 2] * 3;
    const x = (floorPositions[a] + floorPositions[b] + floorPositions[c]) / 3;
    const z = (floorPositions[a + 2] + floorPositions[b + 2] + floorPositions[c + 2]) / 3;
    floorMinX = Math.min(floorMinX, x);
    floorMaxX = Math.max(floorMaxX, x);
    floorMinZ = Math.min(floorMinZ, z);
    floorMaxZ = Math.max(floorMaxZ, z);
    const bucket = key(Math.floor(x / CELL), Math.floor(z / CELL));
    const list = floorHash.get(bucket);
    if (list) list.push(triangle);
    else floorHash.set(bucket, [triangle]);
  }
  function floorNear(x: number, z: number, reach: number) {
    let best = reach;
    let top = SLAB;
    const ix = Math.floor(x / CELL);
    const iz = Math.floor(z / CELL);
    const rings = Math.ceil(reach / CELL);
    for (let dx = -rings; dx <= rings; dx += 1) {
      for (let dz = -rings; dz <= rings; dz += 1) {
        const list = floorHash.get(key(ix + dx, iz + dz));
        if (!list) continue;
        for (const triangle of list) {
          const ax = floorPositions[floorIndices[triangle] * 3];
          const ay = floorPositions[floorIndices[triangle] * 3 + 1];
          const az = floorPositions[floorIndices[triangle] * 3 + 2];
          const bx = floorPositions[floorIndices[triangle + 1] * 3];
          const by = floorPositions[floorIndices[triangle + 1] * 3 + 1];
          const bz = floorPositions[floorIndices[triangle + 1] * 3 + 2];
          const cx = floorPositions[floorIndices[triangle + 2] * 3];
          const cy = floorPositions[floorIndices[triangle + 2] * 3 + 1];
          const cz = floorPositions[floorIndices[triangle + 2] * 3 + 2];
          const point = closestOnTriangle([x, 0, z], [ax, 0, az], [bx, 0, bz], [cx, 0, cz]);
          const distance = Math.hypot(point[0] - x, point[2] - z);
          if (distance >= best) continue;
          best = distance;
          top = Math.max(ay, by, cy);
        }
      }
    }
    return best < reach ? { distance: best, top } : null;
  }

  const occupancyIds = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h", ...rooms.flatMap((room) => room.occupancyIds)];
  const neighborIds = ["occ-z16--1q", "occ-z16--1r", "occ-z17--26", "occ-z17--27", "occ-z17--29", "occ-z17--2b", "occ-z17--2f", "occ-z17--2g"];
  const ids = [...new Set([...occupancyIds, ...neighborIds])];
  const meshes: Mesh[] = [];
  for (const id of ids) {
    try {
      const part = readSmoothedPart(id);
      const positions = floats(part.positions);
      meshes.push({ id, positions, indices: indicesOf(part.indices), moved: new Float32Array(positions) });
    } catch {
      console.log("missing refined", id);
    }
  }
  console.log("meshes", meshes.map((mesh) => mesh.id).join(", "));

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const zone of zones) {
    for (const point of zone.polygon) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z);
      maxZ = Math.max(maxZ, point.z);
    }
  }
  const lowHash = new Map<string, { mesh: number; vertex: number }[]>();
  const gapBins = [0, 0, 0, 0, 0, 0];
  const report = { vertices: 0, overFloor: 0, intersecting: 0, feet: 0, hovering: 0, clear: 0, gapBins };
  const footEdges: number[] = [];
  let developed = 0;
  let maxDrop = 0;
  for (const mesh of meshes) {
    const neighbors: number[][] = Array.from({ length: mesh.positions.length / 3 }, () => []);
    for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
      const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
      neighbors[ids[0]].push(ids[1], ids[2]);
      neighbors[ids[1]].push(ids[0], ids[2]);
      neighbors[ids[2]].push(ids[0], ids[1]);
    }
    const foot = new Uint8Array(mesh.positions.length / 3);
    for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += 1) {
      const x = mesh.positions[vertex * 3];
      const y = mesh.positions[vertex * 3 + 1];
      const z = mesh.positions[vertex * 3 + 2];
      if (x < minX - 12 || x > maxX + 12 || z < minZ - 12 || z > maxZ + 12) continue;
      if (!inRooms(zones, x, z) && !zones.some((zone) => {
        let best = Infinity;
        const ring = zone.polygon;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
          const abx = ring[i].x - ring[j].x;
          const abz = ring[i].z - ring[j].z;
          const t = Math.max(0, Math.min(1, ((x - ring[j].x) * abx + (z - ring[j].z) * abz) / (abx * abx + abz * abz + 1e-9)));
          best = Math.min(best, Math.hypot(x - (ring[j].x + abx * t), z - (ring[j].z + abz * t)));
        }
        return best < 8;
      })) continue;
      report.vertices += 1;
      const floor = floorNear(x, z, 2.4);
      if (!floor) {
        report.clear += 1;
        continue;
      }
      report.overFloor += 1;
      const gap = y - floor.top;
      const bin = gap < 0.5 ? 0 : gap < 1 ? 1 : gap < 1.5 ? 2 : gap < 2.5 ? 3 : gap < 4 ? 4 : gap < 8 ? 5 : -1;
      if (bin >= 0 && y < 8) gapBins[bin] += 1;
      if (gap < -0.05) {
        report.intersecting += 1;
        const bucket = key(Math.floor(x / CELL), Math.floor(z / CELL));
        const list = lowHash.get(bucket);
        const hit = { mesh: meshes.indexOf(mesh), vertex };
        if (list) list.push(hit);
        else lowHash.set(bucket, [hit]);
        continue;
      }
      if (gap > 2.2 || y > 3.2 || entrance(x, z)) {
        if (gap > 2.2 && gap < 6 && y < 4) report.hovering += 1;
        continue;
      }
      let risen = 0;
      const seen = [vertex];
      let cursor = 0;
      for (let ring = 0; ring < 5; ring += 1) {
        const end = seen.length;
        for (; cursor < end; cursor += 1) {
          for (const neighbor of neighbors[seen[cursor]]) {
            risen = Math.max(risen, mesh.positions[neighbor * 3 + 1] - y);
            if (seen.length < 48 && !seen.includes(neighbor)) seen.push(neighbor);
          }
        }
      }
      if (risen < 1.2) continue;
      foot[vertex] = 1;
      report.feet += 1;
      if (gap <= 0.75) {
        mesh.moved[vertex * 3 + 1] = floor.top;
        developed += 1;
        maxDrop = Math.max(maxDrop, gap);
      }
    }
    for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
      const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
      for (let edge = 0; edge < 3; edge += 1) {
        const a = ids[edge];
        const b = ids[(edge + 1) % 3];
        if (!foot[a] || !foot[b]) continue;
        const ay = mesh.positions[a * 3 + 1];
        const by = mesh.positions[b * 3 + 1];
        if (ay - SLAB <= 0.75 && by - SLAB <= 0.75) continue;
        if (ay - SLAB > 2.2 || by - SLAB > 2.2) continue;
        footEdges.push(
          mesh.positions[a * 3], ay, mesh.positions[a * 3 + 2],
          mesh.positions[b * 3], by, mesh.positions[b * 3 + 2],
        );
      }
    }
  }
  console.log("floor contact", report, "developed", developed, "maxDrop", maxDrop.toFixed(2), "skirts", footEdges.length / 6);

  const keptFloor: number[] = [];
  let roomFloor = 0;
  let carved = 0;
  let exposed = 0;
  const edgeUse = new Map<string, number>();
  for (let triangle = 0; triangle < floorIndices.length; triangle += 3) {
    const ids = [floorIndices[triangle], floorIndices[triangle + 1], floorIndices[triangle + 2]];
    const x = (floorPositions[ids[0] * 3] + floorPositions[ids[1] * 3] + floorPositions[ids[2] * 3]) / 3;
    const z = (floorPositions[ids[0] * 3 + 2] + floorPositions[ids[1] * 3 + 2] + floorPositions[ids[2] * 3 + 2]) / 3;
    if (!inRooms(zones, x, z)) continue;
    roomFloor += 1;
    let blocked = false;
    const ix = Math.floor(x / CELL);
    const iz = Math.floor(z / CELL);
    for (let dx = -1; dx <= 1 && !blocked; dx += 1) {
        for (let dz = -1; dz <= 1 && !blocked; dz += 1) {
          const list = lowHash.get(key(ix + dx, iz + dz));
          if (!list) continue;
          for (const hit of list) {
            const host = meshes[hit.mesh];
            if (Math.hypot(host.positions[hit.vertex * 3] - x, host.positions[hit.vertex * 3 + 2] - z) < 1.1) blocked = true;
          }
        }
      }
    if (blocked) {
      carved += 1;
      continue;
    }
    keptFloor.push(ids[0], ids[1], ids[2]);
    for (let edge = 0; edge < 3; edge += 1) {
      const pair = [ids[edge], ids[(edge + 1) % 3]].sort((left, right) => left - right).join(":");
      edgeUse.set(pair, (edgeUse.get(pair) ?? 0) + 1);
    }
  }
  for (const [pair, count] of edgeUse) {
    if (count !== 1) continue;
    const [a, b] = pair.split(":").map(Number);
    const x = (floorPositions[a * 3] + floorPositions[b * 3]) / 2;
    const z = (floorPositions[a * 3 + 2] + floorPositions[b * 3 + 2]) / 2;
    if (floorNear(x, z, 3.5) && floorNear(x, z, 3.5)!.distance > 0.2) exposed += 1;
  }
  console.log("room floor triangles", roomFloor, "carved", carved, "exposed edges", exposed, "plate", floorMinX.toFixed(0), floorMaxX.toFixed(0), floorMinZ.toFixed(0), floorMaxZ.toFixed(0));

  let samples = 0;
  let covered = 0;
  const step = 3.2;
  const nx = Math.ceil((maxX - minX) / step) + 1;
  const nz = Math.ceil((maxZ - minZ) / step) + 1;
  const slot = new Int32Array(nx * nz);
  slot.fill(-1);
  const fillPositions: number[] = [];
  for (let ix = 0; ix < nx; ix += 1) {
    for (let iz = 0; iz < nz; iz += 1) {
      const x = minX + ix * step;
      const z = minZ + iz * step;
      if (!inRooms(zones, x, z) || entrance(x, z, 7)) continue;
      samples += 1;
      if (floorNear(x, z, 2.2)) {
        covered += 1;
        continue;
      }
      let solid = false;
      const bucket = lowHash.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
      if (bucket) {
        for (const hit of bucket) {
          const host = meshes[hit.mesh];
          if (Math.hypot(host.positions[hit.vertex * 3] - x, host.positions[hit.vertex * 3 + 2] - z) < 1.6) solid = true;
        }
      }
      if (solid || !floorNear(x, z, 12)) continue;
      slot[ix * nz + iz] = fillPositions.length / 3;
      fillPositions.push(x, 0, z, x, SLAB, z);
    }
  }
  const fillIndices: number[] = [];
  const at = (ix: number, iz: number, layer: number) => {
    if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) return -1;
    const id = slot[ix * nz + iz];
    return id < 0 ? -1 : id + layer;
  };
  for (let ix = 0; ix < nx - 1; ix += 1) {
    for (let iz = 0; iz < nz - 1; iz += 1) {
      const a = at(ix, iz, 0);
      const b = at(ix + 1, iz, 0);
      const c = at(ix + 1, iz + 1, 0);
      const d = at(ix, iz + 1, 0);
      if (a < 0 || b < 0 || c < 0 || d < 0) continue;
      fillIndices.push(a, d, c, a, c, b, a + 1, b + 1, c + 1, a + 1, c + 1, d + 1);
      if (at(ix - 1, iz, 0) < 0) fillIndices.push(a, a + 1, d + 1, a, d + 1, d);
      if (at(ix + 2, iz, 0) < 0) fillIndices.push(b, c, c + 1, b, c + 1, b + 1);
      if (at(ix, iz - 1, 0) < 0) fillIndices.push(a, b, b + 1, a, b + 1, a + 1);
      if (at(ix, iz + 2, 0) < 0) fillIndices.push(d, d + 1, c + 1, d, c + 1, c);
    }
  }
  console.log("walk coverage", covered, "/", samples, "fill columns", fillPositions.length / 6);

  const skirtPositions: number[] = [];
  const skirtIndices: number[] = [];
  for (let index = 0; index < footEdges.length; index += 6) {
    const ax = footEdges[index];
    const ay = footEdges[index + 1];
    const az = footEdges[index + 2];
    const bx = footEdges[index + 3];
    const by = footEdges[index + 4];
    const bz = footEdges[index + 5];
    if (Math.hypot(ax - bx, az - bz) > 2.4 || entrance(ax, az) || entrance(bx, bz)) continue;
    const base = skirtPositions.length / 3;
    skirtPositions.push(ax, ay, az, bx, by, bz, bx, SLAB, bz, ax, SLAB, az);
    skirtIndices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  let glass: { positions: number[]; indices: number[] } | null = null;
  const hub = zones.find((zone) => zone.id === "z14");
  if (hub) {
    const samplesGlass: { x: number; y: number; z: number; nx: number; nz: number }[] = [];
    for (const mesh of meshes) {
      if (!mesh.id.startsWith("occ-z15")) continue;
      for (let triangle = 0; triangle < mesh.indices.length; triangle += 80) {
        const a = mesh.indices[triangle] * 3;
        const b = mesh.indices[triangle + 1] * 3;
        const c = mesh.indices[triangle + 2] * 3;
        const x = (mesh.positions[a] + mesh.positions[b] + mesh.positions[c]) / 3;
        const y = (mesh.positions[a + 1] + mesh.positions[b + 1] + mesh.positions[c + 1]) / 3;
        const z = (mesh.positions[a + 2] + mesh.positions[b + 2] + mesh.positions[c + 2]) / 3;
        if (y < 3.2 || y > 8 || !pointInsideRing(hub.polygon, x, z)) continue;
        let nx = (mesh.positions[b + 1] - mesh.positions[a + 1]) * (mesh.positions[c + 2] - mesh.positions[a + 2]) - (mesh.positions[b + 2] - mesh.positions[a + 2]) * (mesh.positions[c + 1] - mesh.positions[a + 1]);
        let nz = (mesh.positions[b] - mesh.positions[a]) * (mesh.positions[c + 1] - mesh.positions[a + 1]) - (mesh.positions[b + 1] - mesh.positions[a + 1]) * (mesh.positions[c] - mesh.positions[a]);
        const span = Math.hypot(nx, nz) || 1;
        nx /= span;
        nz /= span;
        samplesGlass.push({ x, y, z, nx, nz });
      }
    }
    if (samplesGlass.length > 12) {
      const origin = samplesGlass[0];
      const group = samplesGlass.filter((sample) => Math.hypot(sample.x - origin.x, sample.z - origin.z) < 7);
      let sx = 0;
      let sz = 0;
      let snx = 0;
      let snz = 0;
      for (const sample of group) {
        sx += sample.x;
        sz += sample.z;
        snx += sample.nx;
        snz += sample.nz;
      }
      sx /= group.length;
      sz /= group.length;
      const span = Math.hypot(snx, snz) || 1;
      snx /= span;
      snz /= span;
      const tx = -snz;
      const tz = snx;
      const positions: number[] = [];
      const width = 5.5;
      for (const y of [4.2, 7.6]) {
        positions.push(sx - tx * width / 2, y, sz - tz * width / 2, sx + tx * width / 2, y, sz + tz * width / 2);
      }
      if (!entrance(sx, sz, 8)) {
        glass = { positions, indices: [0, 1, 3, 0, 3, 2] };
      }
    }
  }
  console.log("glass", glass ? "one panel" : "none");

  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const section = footEdges.length > 6
    ? { x: footEdges[0], y: SLAB + 1, z: footEdges[2], nx: footEdges[3] - footEdges[0], nz: footEdges[5] - footEdges[2] }
    : { x: cx, y: 2, z: cz, nx: 1, nz: 0 };
  const span = Math.hypot(section.nx, section.nz) || 1;
  section.nx /= span;
  section.nz /= span;

  mkdirSync(PREVIEW, { recursive: true });
  writeMeshes(`${PREVIEW}/morphology.bin`, meshes.map((mesh) => ({ name: mesh.id, positions: mesh.moved, indices: mesh.indices })));
  writeMeshes(`${PREVIEW}/floor.bin`, [{ name: "provisional-floor", positions: floorPositions, indices: Uint32Array.from(keptFloor) }]);
  writeMeshes(`${PREVIEW}/fill.bin`, [{ name: "floor-bridge", positions: Float32Array.from(fillPositions), indices: Uint32Array.from(fillIndices) }]);
  writeMeshes(`${PREVIEW}/junction.bin`, [{ name: "floor-junction", positions: Float32Array.from(skirtPositions), indices: Uint32Array.from(skirtIndices) }]);
  writeMeshes(`${PREVIEW}/glass.bin`, [{ name: "internal-glazing", positions: Float32Array.from(glass?.positions ?? []), indices: Uint32Array.from(glass?.indices ?? []) }]);
  const source = "C:/Users/renat/AppData/Local/Temp/lobby-connect";
  if (existsSync(`${source}/three.module.js`)) {
    copyFileSync(`${source}/three.module.js`, `${PREVIEW}/three.module.js`);
    copyFileSync(`${source}/three.core.js`, `${PREVIEW}/three.core.js`);
  }
  writeFileSync(RECORD, JSON.stringify({
    contract: "lobby-hub-trial-provisional-v1",
    status: "provisional",
    approved: false,
    acceptedModel: false,
    rooms: rooms.map((room) => ({ roomId: room.roomId, zoneIds: room.zoneIds, occupancyIds: room.occupancyIds })),
    floor: { source: plate.meshRef, written: false, thicknessFt: SLAB },
    protected: volumes.map((volume) => ({ id: volume.id, zoneIds: volume.zoneIds, minY: volume.minY, maxY: volume.maxY })),
    analysis: { ...report, roomFloorTriangles: roomFloor, carvedFloorTriangles: carved, exposedSlabEdges: exposed, walkSamples: samples, walkCovered: covered, fillColumns: fillPositions.length / 6, junctionQuads: skirtIndices.length / 6, developedVertices: developed, maxDropFt: Number(maxDrop.toFixed(2)) },
    operations: {
      PROTECT: "Habitable envelopes of z13, z15, z14, and z46 stay open above the slab. The staff entrance radius is kept clear. Hovering morphology is not pulled down.",
      PRESERVE: "Refined vertices outside measured feet stay exact.",
      DEVELOP: "Feet within 0.75 ft of the slab, where a neighbor rises at least 0.55 ft, are lowered onto the slab.",
      EXTEND: "Missing walk inside the two rooms is filled only within 12 ft of the existing zoning-union plate. No roof is generated.",
      CONNECT: "Foot edges between 0.75 and 2.2 ft above the slab get a skirt down to the slab. Wider gaps stay open.",
      CARVE: "Zoning-union triangles whose centroid lies within 1.1 ft of a solid that intersects the slab are omitted from the provisional floor.",
      GLAZE: glass ? "One internal panel, 4.2–7.6 ft, on the hub side of the lobby. The walk beneath it stays open." : "No opening met the measured gap, height, and hub-zone tests, so no glass was added.",
    },
    cameras: { center: [cx, 8, cz], section, entrance: ENTRANCE },
    assumptions: [
      "The Collaboration Hub has no cluster. Neighboring refined solids named by the Atlas as already inside z14 and z46 are included.",
      "The staff entrance remains the previously measured point (41.9, -421.8).",
      "The void outer shell is still unverified. This trial does not write the void or the shared floor.",
      "This is not registered as an A03 operation and it is not the Current Integrated Architectural Model.",
    ],
  }, null, 2));
  writeFileSync(`${PREVIEW}/view.json`, JSON.stringify({ center: [cx, 6, cz], section, entrance: ENTRANCE, bounds: { minX, maxX, minZ, maxZ } }));
  console.log("center", cx.toFixed(1), cz.toFixed(1));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
