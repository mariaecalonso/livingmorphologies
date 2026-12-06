/**
 * Writes the current Enclosure mesh for Rhino at the site print scale.
 * 1/96 in = 1 ft (1:1152). One uniform scale: 1 ft = 25.4/96 mm.
 * Print axes, Z up: (x, y, z) → (x, −z, y), then the parcel bed shift.
 * Does not modify Enclosure.
 *
 * npx tsx scripts/export-envelope-rhino.ts
 */
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildPorousEnvelope } from "@/lib/enclosure/primary-enclosure";
import { prepareDisplayedEnclosureQuick, polishDisplayedEnclosure, writeShellNormals } from "@/lib/enclosure/display-shell";
import { NETWORK_THICKNESS_FT, seatNetworkMembraneThickness, solidifyDualMembrane } from "@/lib/enclosure/solidify-membrane";
import { loadTestSubstrate } from "@/lib/enclosure/test-substrate";
import siteFile from "@/data/skill5/herald-site.json";

const OUT = path.join(process.cwd(), "exports", "envelope-rhino");
const MM_PER_FT = 25.4 / 96;

const log = (message: string) => console.log(`[rhino] ${message}`);

function writeObj(file: string, positions: Float32Array, indices: Uint32Array) {
  return new Promise<void>((resolve, reject) => {
    const stream = createWriteStream(file);
    stream.on("error", reject);
    stream.on("finish", () => resolve());
    const header = [
      "# Living Morphologies enclosure",
      "# Units: millimeters",
      "# Scale: 1/96 in = 1 ft-0 in (1:1152). 1 ft = 25.4/96 mm, applied once on every axis.",
      "# Print axes, Z up. Architectural (x east, y up, z north) → (x, -z, y).",
      "# Shifted so the parcel sits 5 mm from the bed origin and ground is Z = 0.",
      "# Import in Rhino with model units in millimeters.",
      "",
    ].join("\n");
    stream.write(header);
    const used = new Uint8Array(positions.length / 3);
    for (let i = 0; i < indices.length; i += 1) used[indices[i]] = 1;
    const remap = new Uint32Array(used.length);
    let count = 0;
    let batch = "";
    const flush = () => {
      if (!batch) return;
      stream.write(batch);
      batch = "";
    };
    for (let i = 0; i < used.length; i += 1) {
      if (!used[i]) continue;
      count += 1;
      remap[i] = count;
      const o = i * 3;
      batch += `v ${positions[o].toFixed(4)} ${positions[o + 1].toFixed(4)} ${positions[o + 2].toFixed(4)}\n`;
      if (batch.length > 1_000_000) flush();
    }
    flush();
    log(`vertices ${count.toLocaleString()}`);
    for (let t = 0; t < indices.length; t += 3) {
      batch += `f ${remap[indices[t]]} ${remap[indices[t + 1]]} ${remap[indices[t + 2]]}\n`;
      if (batch.length > 1_000_000) flush();
    }
    flush();
    stream.end();
  });
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const substrate = loadTestSubstrate(log);
  log(`assembly ${substrate.assemblyId}`);
  const envelope = buildPorousEnvelope(substrate.surface, substrate.openness, substrate.span, substrate.seeds.map((seed) => seed.point));
  if (!envelope) throw new Error("The primary enclosure did not build.");
  const quick = prepareDisplayedEnclosureQuick(envelope);
  const thick = solidifyDualMembrane({ ...envelope, positions: quick.positions, normals: quick.normals });
  log("polishing the connected enclosure");
  polishDisplayedEnclosure(thick.positions, thick.indices, thick.span, thick.normals);
  seatNetworkMembraneThickness(thick.positions, thick.normals, thick.span, thick.basis, NETWORK_THICKNESS_FT, thick.rim);
  writeShellNormals(thick.positions, thick.indices, thick.normals);
  const ring = (siteFile as { site: { ring: [number, number][] } }).site.ring;
  let parcelMinX = Infinity, parcelMaxX = -Infinity, parcelMinZ = Infinity, parcelMaxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < parcelMinX) parcelMinX = x; if (x > parcelMaxX) parcelMaxX = x;
    if (z < parcelMinZ) parcelMinZ = z; if (z > parcelMaxZ) parcelMaxZ = z;
  }
  const shiftX = 5 - parcelMinX * MM_PER_FT;
  const shiftY = 5 + parcelMaxZ * MM_PER_FT;
  const positions = thick.positions;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i] * MM_PER_FT;
    const y = positions[i + 1] * MM_PER_FT;
    const z = positions[i + 2] * MM_PER_FT;
    positions[i] = x + shiftX;
    positions[i + 1] = -z + shiftY;
    positions[i + 2] = y;
  }
  const triangles = thick.indices.length / 3;
  log(`triangles ${triangles.toLocaleString()}`);
  log(`scale 1 ft = ${MM_PER_FT} mm`);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const seen = new Uint8Array(positions.length / 3);
  for (const id of thick.indices) seen[id] = 1;
  for (let i = 0; i < seen.length; i += 1) {
    if (!seen[i]) continue;
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  const file = path.join(OUT, "envelope-a07-1-96.obj");
  await writeObj(file, positions, thick.indices);
  const note = [
    "Living Morphologies enclosure for Rhino",
    "",
    "File: envelope-a07-1-96.obj",
    "Units: millimeters. Set the Rhino model to millimeters before import.",
    "Scale: 1/96 in = 1 ft-0 in, which is 1:1152.",
    `1 architectural foot = ${MM_PER_FT} mm, applied once on X, Y, and Z.`,
    "100 ft = 26.4583 mm.",
    "Axes: Z up, for Rhino and the printer. Architectural X east stays print X. Architectural north becomes −Y. Height is Z.",
    `Bed shift mm: ${shiftX.toFixed(3)}, ${shiftY.toFixed(3)}, 0`,
    "The One Herald Plaza parcel is 5 mm from the bed origin. Ground is Z = 0.",
    `Assembly: ${substrate.assemblyId}`,
    "Source: primary enclosure after the live display polish. Secondary interior venation is not included.",
    `Triangles: ${triangles.toLocaleString()}`,
    `Print bounds X ${minX.toFixed(2)} … ${maxX.toFixed(2)} mm`,
    `Print bounds Y ${minY.toFixed(2)} … ${maxY.toFixed(2)} mm`,
    `Print bounds Z ${minZ.toFixed(2)} … ${maxZ.toFixed(2)} mm`,
    `Print size ${(maxX - minX).toFixed(2)} × ${(maxY - minY).toFixed(2)} × ${(maxZ - minZ).toFixed(2)} mm`,
    "",
  ].join("\n");
  writeFileSync(path.join(OUT, "README.txt"), note);
  log(`wrote ${file}`);
  log(`print ${(maxX - minX).toFixed(2)} × ${(maxY - minY).toFixed(2)} × ${(maxZ - minZ).toFixed(2)} mm`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
