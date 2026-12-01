/**
 * Provisional floor-to-wall junctions for the verified three rooms.
 * The shared floor file and the refined solids are read and not rewritten.
 * No exterior roof, no cluster move, no approval.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { closestOnTriangle } from "@/lib/skill6/geometry";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { zoneEnvelope } from "@/lib/interpretation/pipeline/constraint-geometry";
import { readDisplayedFloorPlate } from "@/lib/interpretation/pipeline/provisional-model";
import { assessJunctions, publishedEnclosureConstraints, type JunctionSample } from "@/lib/interpretation/pipeline/enclosure-constraints";
import { readSpatialIntentions } from "@/lib/interpretation/pipeline/scope";

const PREVIEW = "C:/Users/renat/AppData/Local/Temp/three-room-floor";
const RECORD = "data/interpretation/three-room-floor-provisional.json";
const ZONES = ["z13", "z15", "z14", "z46", "z16", "z17"];
const LOBBY = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"];
const BIOLOGY = [
  "occ-z16--1q", "occ-z16--1r", "occ-z16--1u", "occ-z16--1y", "occ-z16--1z", "occ-z16--21", "occ-z16--22", "occ-z16--23",
  "occ-z17--26", "occ-z17--27", "occ-z17--29", "occ-z17--2b", "occ-z17--2c", "occ-z17--2e", "occ-z17--2f", "occ-z17--2g", "occ-z17--2h", "occ-z17--2i", "occ-z17--2j", "occ-z17--2k",
];

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function inside(ring: { x: number; z: number }[], x: number, z: number) {
  let hit = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[index];
    const b = ring[previous];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z + 1e-12) + a.x) hit = !hit;
  }
  return hit;
}
function encode(name: string, positions: number[], indices: number[]) {
  const nameBytes = Buffer.from(name);
  const pad = (4 - (nameBytes.length % 4)) % 4;
  const out = Buffer.alloc(16 + nameBytes.length + pad + positions.length * 4 + indices.length * 4);
  out.writeUInt32LE(nameBytes.length, 0);
  out.writeUInt32LE(positions.length / 3, 4);
  out.writeUInt32LE(indices.length, 8);
  out.writeUInt32LE(1, 12);
  nameBytes.copy(out, 16);
  let cursor = 16 + nameBytes.length + pad;
  for (const value of positions) {
    out.writeFloatLE(value, cursor);
    cursor += 4;
  }
  for (const value of indices) {
    out.writeUInt32LE(value, cursor);
    cursor += 4;
  }
  return out;
}

async function main() {
  const plate = await readDisplayedFloorPlate();
  if ("missing" in plate) throw new Error(plate.missing);
  const floorPositions = floats(plate.positions);
  const floorIndices = indicesOf(plate.indices);
  const envelopes = ZONES.flatMap((id) => {
    const envelope = zoneEnvelope(id);
    return envelope ? [envelope] : [];
  });
  const cell = 8;
  const buckets = new Map<string, number[]>();
  const keyOf = (x: number, z: number) => `${Math.floor(x / cell)}:${Math.floor(z / cell)}`;
  let kept = 0;
  const floorOutP: number[] = [];
  const floorOutI: number[] = [];
  const used = new Map<number, number>();
  const take = (id: number) => {
    const found = used.get(id);
    if (found != null) return found;
    const index = floorOutP.length / 3;
    used.set(id, index);
    floorOutP.push(floorPositions[id * 3], floorPositions[id * 3 + 1], floorPositions[id * 3 + 2]);
    return index;
  };
  const covered = (x: number, z: number) => envelopes.some((envelope) => inside(envelope.polygon, x, z));
  let floorMinX = Infinity; let floorMaxX = -Infinity; let floorMinZ = Infinity; let floorMaxZ = -Infinity;
  for (let triangle = 0; triangle < floorIndices.length; triangle += 3) {
    const ids = [floorIndices[triangle], floorIndices[triangle + 1], floorIndices[triangle + 2]];
    const xs = ids.map((id) => floorPositions[id * 3]);
    const zs = ids.map((id) => floorPositions[id * 3 + 2]);
    floorMinX = Math.min(floorMinX, ...xs);
    floorMaxX = Math.max(floorMaxX, ...xs);
    floorMinZ = Math.min(floorMinZ, ...zs);
    floorMaxZ = Math.max(floorMaxZ, ...zs);
    const cx = (xs[0] + xs[1] + xs[2]) / 3;
    const cz = (zs[0] + zs[1] + zs[2]) / 3;
    if (covered(cx, cz) || ids.some((id, index) => covered(xs[index], zs[index]))) {
      kept += 1;
      floorOutI.push(take(ids[0]), take(ids[1]), take(ids[2]));
    }
    const minCellX = Math.floor(Math.min(...xs) / cell);
    const maxCellX = Math.floor(Math.max(...xs) / cell);
    const minCellZ = Math.floor(Math.min(...zs) / cell);
    const maxCellZ = Math.floor(Math.max(...zs) / cell);
    for (let ix = minCellX; ix <= maxCellX; ix += 1) {
      for (let iz = minCellZ; iz <= maxCellZ; iz += 1) {
        const bucket = buckets.get(`${ix}:${iz}`) ?? [];
        bucket.push(triangle);
        buckets.set(`${ix}:${iz}`, bucket);
      }
    }
  }
  const nearest = (x: number, z: number) => {
    let best = 1e9;
    let point = { x, y: 0, z };
    const ix = Math.floor(x / cell);
    const iz = Math.floor(z / cell);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        const list = buckets.get(`${ix + dx}:${iz + dz}`) ?? [];
        for (const triangle of list) {
          const a = floorIndices[triangle];
          const b = floorIndices[triangle + 1];
          const c = floorIndices[triangle + 2];
          const hit = closestOnTriangle(
            [x, 0, z],
            [floorPositions[a * 3], 0, floorPositions[a * 3 + 2]],
            [floorPositions[b * 3], 0, floorPositions[b * 3 + 2]],
            [floorPositions[c * 3], 0, floorPositions[c * 3 + 2]],
          );
          const gap = Math.hypot(hit[0] - x, hit[2] - z);
          if (gap < best) {
            best = gap;
            point = { x: hit[0], y: floorPositions[a * 3 + 1], z: hit[2] };
          }
        }
      }
    }
    return { gap: best, point };
  };
  const junctionP: number[] = [];
  const junctionI: number[] = [];
  const counts: Record<string, { feet: number; junctions: number }> = {};
  const samples: JunctionSample[] = [];
  const meshes: { id: string; positions: Float32Array; indices: Uint32Array }[] = [];
  for (const occupancyId of [...LOBBY, ...BIOLOGY]) {
    const part = readSmoothedPart(occupancyId);
    const positions = floats(part.positions);
    const indices = indicesOf(part.indices);
    meshes.push({ id: occupancyId, positions, indices });
    const neighbors = new Map<number, number[]>();
    const link = (from: number, to: number) => {
      const list = neighbors.get(from) ?? [];
      list.push(to);
      neighbors.set(from, list);
    };
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      link(indices[triangle], indices[triangle + 1]);
      link(indices[triangle + 1], indices[triangle + 2]);
      link(indices[triangle + 2], indices[triangle]);
    }
    const clusters = new Map<string, { x: number; y: number; z: number; n: number }>();
    let feet = 0;
    for (let vertex = 0; vertex < positions.length; vertex += 3) {
      const x = positions[vertex];
      const y = positions[vertex + 1];
      const z = positions[vertex + 2];
      if (y > 3.2) continue;
      const found = nearest(x, z);
      if (found.gap > 2.2) continue;
      let rise = 0;
      const seen = new Set<number>([vertex / 3]);
      let ring = [vertex / 3];
      for (let step = 0; step < 4; step += 1) {
        const nextRing: number[] = [];
        for (const current of ring) {
          for (const next of neighbors.get(current) ?? []) {
            if (seen.has(next)) continue;
            seen.add(next);
            nextRing.push(next);
            rise = Math.max(rise, positions[next * 3 + 1] - y);
          }
        }
        ring = nextRing;
      }
      if (rise < 1) continue;
      feet += 1;
      const key = `${Math.floor(x / 4)}:${Math.floor(z / 4)}`;
      const cluster = clusters.get(key) ?? { x: 0, y: 0, z: 0, n: 0 };
      cluster.x += x;
      cluster.y += y;
      cluster.z += z;
      cluster.n += 1;
      clusters.set(key, cluster);
    }
    let junctions = 0;
    for (const cluster of clusters.values()) {
      if (cluster.n < 6) continue;
      const x = cluster.x / cluster.n;
      const y = cluster.y / cluster.n;
      const z = cluster.z / cluster.n;
      const found = nearest(x, z);
      if (found.gap > 1.6 || y < 0.2 || y > 2.4) continue;
      samples.push({
        occupancyId,
        foot: { x, y, z },
        floor: { x: found.point.x, y: found.point.y, z: found.point.z },
        radius: 1.4,
      });
      const base = junctionP.length / 3;
      const radius = 1.4;
      junctionP.push(found.point.x, 0.45, found.point.z, x, y, z);
      for (let step = 0; step < 6; step += 1) {
        const angle = (step / 6) * Math.PI * 2;
        junctionP.push(x + Math.cos(angle) * radius, y, z + Math.sin(angle) * radius);
      }
      for (let step = 0; step < 6; step += 1) {
        junctionI.push(base, base + 2 + step, base + 2 + ((step + 1) % 6));
        junctionI.push(base + 1, base + 2 + step, base + 2 + ((step + 1) % 6));
      }
      junctions += 1;
    }
    counts[occupancyId] = { feet, junctions };
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(2, 0);
  mkdirSync(PREVIEW, { recursive: true });
  writeFileSync(`${PREVIEW}/floor.bin`, Buffer.concat([
    header,
    encode("floor", floorOutP, floorOutI),
    encode("junctions", junctionP, junctionI),
  ]));
  const focusX = envelopes.reduce((sum, envelope) => sum + envelope.polygon.reduce((inner, point) => inner + point.x, 0) / envelope.polygon.length, 0) / envelopes.length;
  const focusZ = envelopes.reduce((sum, envelope) => sum + envelope.polygon.reduce((inner, point) => inner + point.z, 0) / envelope.polygon.length, 0) / envelopes.length;
  writeFileSync(`${PREVIEW}/view.json`, JSON.stringify({
    focus: [focusX, 4, focusZ],
    span: 180,
    zones: envelopes.map((envelope) => ({ id: envelope.zoneId, points: envelope.polygon.map((point) => [point.x, point.z]) })),
  }));
  const junctionCount = Object.values(counts).reduce((sum, item) => sum + item.junctions, 0);
  const assessment = assessJunctions(meshes, samples);
  writeFileSync(RECORD, JSON.stringify({
    contract: "three-room-floor-provisional-v1",
    status: "provisional",
    approved: false,
    acceptedModel: false,
    exteriorRoof: "stopped",
    sharedFloor: "unchanged",
    sourceMeshes: "unchanged",
    operations: {
      PROTECT: "Habitable air and the Hub remainder stay unfilled. No volume was occupied.",
      PRESERVE: "The refined solids and the zoning-union floor file stay exact.",
      DEVELOP: `${junctionCount} support-to-floor junctions, one per 4 ft cluster of rising feet within 1.6 ft of the plate.`,
      EXTEND: "Not executed. An exterior roof is not generated.",
      CONNECT: "Not executed. Room approaches stay the Atlas gaps.",
      CARVE: "Not executed. No entrance coordinate is stored.",
      GLAZE: "Not executed. No internal opening is confirmed.",
    },
    floorTrianglesInsideZones: kept,
    junctions: counts,
    intentions: readSpatialIntentions().map((item) => ({ id: item.id, kind: item.kind, approved: item.approved })),
    hubOccupancyIds: [],
    enclosureConstraints: publishedEnclosureConstraints(),
    assessment,
    findings: assessment.findings,
  }, null, 2));
  console.log("floor triangles", kept, "junctions", junctionCount);
  for (const line of assessment.findings) console.log(line);
}

main();
