/**
 * Save the cached enclosure as a provisional reference.
 * Reads the enclosure cache and builds the same primary and secondary sheets the lab builds once.
 * Does not call exterior extraction, growth, or the live Enclosure page.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { unpackSubstrate } from "@/lib/enclosure/codec";
import { buildSecondaryEnclosure } from "@/lib/enclosure/derived-enclosure";
import { buildPorousEnvelope } from "@/lib/enclosure/porous-envelope";
import { roofWeight } from "@/lib/enclosure/program-openness";
import { programSamples } from "@/lib/enclosure/program-zoning-source";
import type { PackedSubstrate } from "@/lib/enclosure/substrate";
import { zoneEnvelope } from "@/lib/interpretation/pipeline/constraint-geometry";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { readdirSync } from "node:fs";

const CACHE = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");
const OUT = path.join(process.cwd(), "data", "interpretation", "enclosure-reference", "v1");
const ZONES = ["z13", "z15", "z14", "z46", "z16", "z17"];

function decodeField(file: string, expectedKey: string) {
  const body = JSON.parse(readFileSync(file, "utf8")) as { key?: string; values?: string };
  if (body.key !== expectedKey || !body.values) throw new Error(`Cache field ${path.basename(file)} does not match the substrate key.`);
  const bytes = Buffer.from(body.values, "base64");
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return new Float32Array(copy);
}

function bounds(positions: Float32Array) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index], y = positions[index + 1], z = positions[index + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function writeMesh(name: string, positions: Float32Array, indices: Uint32Array) {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(positions.length / 3, 0);
  header.writeUInt32LE(indices.length, 4);
  const file = path.join(OUT, `${name}.bin`);
  writeFileSync(file, Buffer.concat([
    header,
    Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength),
    Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength),
  ]));
  return { file: `${name}.bin`, vertices: positions.length / 3, triangles: indices.length / 3, bounds: bounds(positions) };
}

function quads(surface: { faceCount: number; corners: Float32Array }, keep: (face: number) => boolean) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!keep(face)) continue;
    const base = positions.length / 3;
    const at = face * 12;
    for (let corner = 0; corner < 12; corner += 1) positions.push(surface.corners[at + corner]);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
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

function main() {
  const substrateFile = path.join(CACHE, "test-substrate-v1.json");
  const stored = JSON.parse(readFileSync(substrateFile, "utf8")) as { key?: string; payload?: PackedSubstrate };
  if (!stored.key || !stored.payload) throw new Error("The enclosure substrate cache has no payload.");
  const substrate = unpackSubstrate(stored.payload);
  substrate.openness = decodeField(path.join(CACHE, "program-openness-v1.json"), `${stored.key}|program-openness-v1`);
  substrate.span = decodeField(path.join(CACHE, "surface-span-v1.json"), `${stored.key}|surface-span-v1`);
  if (substrate.openness.length !== substrate.surface.faceCount || substrate.span.length !== substrate.surface.faceCount) {
    throw new Error("Cached openness or span does not match the exterior face count.");
  }
  const envelope = buildPorousEnvelope(
    substrate.surface,
    substrate.openness,
    substrate.span,
    substrate.seeds.map((seed) => seed.point),
  );
  if (!envelope) throw new Error("The cached exterior did not produce a primary shell.");
  const samples = programSamples();
  const secondary = buildSecondaryEnclosure(envelope, samples, substrate.seeds.map((seed) => seed.point));
  const exterior = quads(substrate.surface, () => true);
  const roof = quads(substrate.surface, (face) => roofWeight(substrate.surface.normals[face * 3 + 1] ?? 0) > 0);
  const entrance = quads(substrate.surface, (face) => {
    if ((substrate.span[face] ?? 1) >= 0.5) return false;
    const x = substrate.surface.centers[face * 3];
    const y = substrate.surface.centers[face * 3 + 1];
    const z = substrate.surface.centers[face * 3 + 2];
    return substrate.seeds.some((seed) => {
      const dx = x - seed.point.x;
      const dy = y - seed.point.y;
      const dz = z - seed.point.z;
      return Math.hypot(dx, dz) <= 14 && dy >= -4 && dy <= 18;
    });
  });
  const openingPositions: number[] = [];
  const openingIndices: number[] = [];
  const copyVertex = new Map<number, number>();
  const take = (id: number) => {
    const found = copyVertex.get(id);
    if (found != null) return found;
    const next = openingPositions.length / 3;
    openingPositions.push(envelope.positions[id * 3], envelope.positions[id * 3 + 1], envelope.positions[id * 3 + 2]);
    copyVertex.set(id, next);
    return next;
  };
  for (let index = 0; index < envelope.indices.length; index += 3) {
    const ids = [envelope.indices[index], envelope.indices[index + 1], envelope.indices[index + 2]];
    const rims = ids.filter((id) => (envelope.rim[id] ?? 0) >= 1).length;
    if (rims < 2) continue;
    openingIndices.push(take(ids[0]), take(ids[1]), take(ids[2]));
  }
  for (let index = 0; index < entrance.indices.length; index += 1) {
    const source = entrance.indices[index];
    const next = openingPositions.length / 3;
    openingPositions.push(entrance.positions[source * 3], entrance.positions[source * 3 + 1], entrance.positions[source * 3 + 2]);
    openingIndices.push(next);
  }
  mkdirSync(OUT, { recursive: true });
  const meshes = {
    exterior: writeMesh("exterior", exterior.positions, exterior.indices),
    primary: writeMesh("primary", envelope.positions, envelope.indices),
    secondary: writeMesh("secondary", secondary.positions, secondary.indices),
    roof: writeMesh("roof", roof.positions, roof.indices),
    openings: writeMesh("openings", Float32Array.from(openingPositions), Uint32Array.from(openingIndices)),
  };
  const parts = path.join(process.cwd(), "data", "interpretation", "smoothed-parts");
  let refined = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity, solids: 0 };
  for (const name of readdirSync(parts)) {
    if (!name.endsWith(".json")) continue;
    const part = readSmoothedPart(name.replace(/\.json$/, ""));
    if (!part.positions) continue;
    const bytes = Buffer.from(part.positions, "base64");
    const copy = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copy).set(bytes);
    const positions = new Float32Array(copy);
    const box = bounds(positions);
    refined.minX = Math.min(refined.minX, box.minX);
    refined.minY = Math.min(refined.minY, box.minY);
    refined.minZ = Math.min(refined.minZ, box.minZ);
    refined.maxX = Math.max(refined.maxX, box.maxX);
    refined.maxY = Math.max(refined.maxY, box.maxY);
    refined.maxZ = Math.max(refined.maxZ, box.maxZ);
    refined.solids += 1;
  }
  const zones = ZONES.flatMap((id) => {
    const envelopeZone = zoneEnvelope(id);
    return envelopeZone ? [envelopeZone] : [];
  });
  let insideZones = 0;
  let sampled = 0;
  for (let face = 0; face < substrate.surface.faceCount; face += 40) {
    const x = substrate.surface.centers[face * 3];
    const z = substrate.surface.centers[face * 3 + 2];
    sampled += 1;
    if (zones.some((zone) => inside(zone.polygon, x, z))) insideZones += 1;
  }
  const exteriorBox = meshes.exterior.bounds;
  const manifest = {
    contract: "interpretation-enclosure-reference-v1",
    version: 1,
    status: "provisional",
    approved: false,
    acceptedModel: false,
    coordinates: { frame: "site", x: "east", y: "up", z: "north", unit: "foot" },
    source: {
      cacheKey: stored.key,
      substrate: "data/skill5/.enclosure-cache/test-substrate-v1.json",
      openness: "data/skill5/.enclosure-cache/program-openness-v1.json",
      span: "data/skill5/.enclosure-cache/surface-span-v1.json",
      files: ["test-substrate-v1.json", "program-openness-v1.json", "surface-span-v1.json"].map((name) => ({
        name,
        sha256: createHash("sha256").update(readFileSync(path.join(CACHE, name))).digest("hex"),
      })),
    },
    capture: "Primary and secondary sheets are the lab constructors run once on the cached exterior. Growth was not run. Exterior extraction was not run.",
    cellFt: substrate.cell,
    exteriorFaces: substrate.surface.faceCount,
    roofRule: "A face is roof where roofWeight(normal Y) is above 0. That begins at normal Y 0.4 and is full at 0.78.",
    openings: "Primary rim triangles where a pore is cut, plus exterior faces removed at the three lobby seeds.",
    secondarySummary: secondary.summary,
    entranceSqFt: envelope.veilAudit.entranceSqFt,
    meshes,
    alignment: {
      refinedSolids: refined.solids,
      refinedBoundsFt: refined,
      exteriorBoundsFt: exteriorBox,
      centerDeltaFt: {
        x: (exteriorBox.minX + exteriorBox.maxX) / 2 - (refined.minX + refined.maxX) / 2,
        y: (exteriorBox.minY + exteriorBox.maxY) / 2 - (refined.minY + refined.maxY) / 2,
        z: (exteriorBox.minZ + exteriorBox.maxZ) / 2 - (refined.minZ + refined.maxZ) / 2,
      },
      threeRoomZones: zones.map((zone) => zone.zoneId),
      exteriorSamplesInsideThreeRoomZones: { sampled, inside: insideZones },
    },
  };
  writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify({
    faces: substrate.surface.faceCount,
    primaryTriangles: meshes.primary.triangles,
    secondaryTriangles: meshes.secondary.triangles,
    roofTriangles: meshes.roof.triangles,
    openingTriangles: meshes.openings.triangles,
    centerDeltaFt: manifest.alignment.centerDeltaFt,
    entranceSqFt: envelope.veilAudit.entranceSqFt,
  }));
}

main();
