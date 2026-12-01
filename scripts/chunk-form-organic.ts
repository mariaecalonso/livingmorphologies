/**
 * Organic simplification of the refined baseline cluster.
 * A wide distance-field blur melts small protrusions. Volume is matched back to the baseline.
 * A calm-surface fairing then removes the lattice grain. The other variant files are not written.
 */
import { writeFileSync } from "node:fs";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { calmSurface } from "@/lib/skill4/cluster-void";
import { signedMeshVolume } from "@/lib/skill4/compact-measures";
import { blurDistanceLattice, buildDistanceLattice, dropDetachedSpecks, extractDistanceLattice } from "@/lib/skill4/film-wrap";

const RECORD = "data/interpretation/chunk-organic.json";
const ID = "occ-z16--1y";
const CELL = 0.85;
const BAND = 9;
const PASSES = 55;

function decode(value: string, floats: boolean) {
  const bytes = Buffer.from(value, "base64");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return floats ? new Float32Array(copy.buffer) : new Uint32Array(copy.buffer);
}

function centroid(positions: Float32Array) {
  let x = 0;
  let y = 0;
  let z = 0;
  const count = positions.length / 3;
  for (let index = 0; index < positions.length; index += 3) {
    x += positions[index];
    y += positions[index + 1];
    z += positions[index + 2];
  }
  return { x: x / count, y: y / count, z: z / count };
}

function extent(positions: Float32Array) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function matched(lattice: NonNullable<ReturnType<typeof buildDistanceLattice>>, target: number) {
  const at = (iso: number) => {
    const wrap = extractDistanceLattice(lattice, iso);
    if (!wrap) return null;
    return { iso, mesh: wrap.mesh, volume: signedMeshVolume(wrap.mesh) };
  };
  const start = at(0);
  if (!start) return null;
  if (Math.abs(start.volume - target) / Math.abs(target) <= 0.03) return start;
  let lo = start.volume > target ? -2.5 : 0;
  let hi = start.volume > target ? 0 : 2.5;
  let best = start;
  for (let step = 0; step < 8; step += 1) {
    const sample = at((lo + hi) / 2);
    if (!sample) break;
    if (Math.abs(sample.volume - target) < Math.abs(best.volume - target)) best = sample;
    if (Math.abs(sample.volume - target) / Math.abs(target) <= 0.03) return sample;
    if (sample.volume > target) hi = sample.iso;
    else lo = sample.iso;
  }
  return best;
}

const part = readSmoothedPart(ID);
const positions = decode(part.positions, true) as Float32Array;
const indices = decode(part.indices, false) as Uint32Array;
const source = { positions, indices, normals: new Float32Array(positions.length), triangles: indices.length / 3 };
const target = signedMeshVolume(source);
const before = centroid(positions);
const box = extent(positions);
const lattice = buildDistanceLattice([source], CELL, 96, BAND);
if (!lattice) throw new Error("The baseline cluster has no distance field.");
const blurred = blurDistanceLattice(lattice, PASSES);
const surface = matched(blurred, target);
if (!surface) throw new Error("The organic surface could not be extracted.");
const faired = dropDetachedSpecks(calmSurface(surface.mesh)).mesh;
const after = centroid(faired.positions);
const next = extent(faired.positions);
const shift = Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z);
const edges = {
  minX: next.minX - box.minX,
  maxX: next.maxX - box.maxX,
  minY: next.minY - box.minY,
  maxY: next.maxY - box.maxY,
  minZ: next.minZ - box.minZ,
  maxZ: next.maxZ - box.maxZ,
};
const encoded = encodeMesh(faired.positions, faired.indices);
const report = {
  occupancyId: ID,
  triangles: encoded.triangles,
  volumeRatio: Number((signedMeshVolume(faired) / target).toFixed(3)),
  iso: Number(surface.iso.toFixed(3)),
  shiftFt: Number(shift.toFixed(2)),
  edges,
};
writeFileSync(RECORD, `${JSON.stringify({
  contract: "chunk-form-organic-v1",
  status: "provisional",
  approved: false,
  assemblyId: "A07",
  slab: "unchanged",
  baseline: "refined",
  occupancyId: ID,
  method: "distance-field blur of the refined cluster, volume matched, then calm-surface fairing",
  level: { cell: CELL, band: BAND, passes: PASSES },
  report,
  variants: {
    organic: [{
      occupancyId: ID,
      positions: encoded.positions,
      indices: encoded.indices,
      triangles: encoded.triangles,
    }],
  },
})}\n`);
console.log(JSON.stringify({ wrote: RECORD, ...report }));
