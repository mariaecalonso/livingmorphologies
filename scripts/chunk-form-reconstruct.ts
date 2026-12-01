/**
 * Reconstructs the stored Moderate and Strong surfaces.
 * Distance-field extraction, volume-matched blur, then the void calm pass.
 * The simplified occupancy is not rebuilt, so removed features stay gone.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { calmSurface } from "@/lib/skill4/cluster-void";
import { signedMeshVolume } from "@/lib/skill4/compact-measures";
import {
  blurDistanceLattice,
  buildDistanceLattice,
  dropDetachedSpecks,
  extractVolumeMatched,
} from "@/lib/skill4/film-wrap";

const RECORD = "data/interpretation/chunk-simplification.json";
const CELL = 0.45;
const BLUR = 2;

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
  const count = positions.length / 3 || 1;
  for (let index = 0; index < positions.length; index += 3) {
    x += positions[index];
    y += positions[index + 1];
    z += positions[index + 2];
  }
  return { x: x / count, y: y / count, z: z / count };
}

type Part = {
  occupancyId: string;
  zoneId: string;
  roomId: string;
  positions: string;
  indices: string;
  triangles: number;
};

function reconstruct(part: Part) {
  const positions = decode(part.positions, true) as Float32Array;
  const indices = decode(part.indices, false) as Uint32Array;
  const source = { positions, indices, normals: new Float32Array(positions.length), triangles: indices.length / 3 };
  const target = signedMeshVolume(source);
  const before = centroid(positions);
  const lattice = buildDistanceLattice([source], CELL);
  if (!lattice) return null;
  const matched = extractVolumeMatched(blurDistanceLattice(lattice, BLUR), target);
  if (!matched) return null;
  const calmed = calmSurface(matched.mesh);
  const kept = dropDetachedSpecks(calmed).mesh;
  const volume = signedMeshVolume(kept);
  const after = centroid(kept.positions);
  const shift = Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z);
  const ratio = target > 0 ? volume / target : 0;
  if (ratio < 0.96 || ratio > 1.04 || shift > 0.75) return null;
  return { mesh: kept, ratio, shift };
}

const document = JSON.parse(readFileSync(RECORD, "utf8")) as {
  variants: Record<string, Part[]>;
  report?: Record<string, unknown[]>;
  method?: string;
};
const report: Record<string, unknown[]> = {};
for (const level of ["moderate", "strong"] as const) {
  const rows = [];
  const next: Part[] = [];
  for (const part of document.variants[level] ?? []) {
    const started = Date.now();
    const rebuilt = reconstruct(part);
    if (!rebuilt) {
      next.push(part);
      rows.push({ occupancyId: part.occupancyId, kept: true });
      console.log(JSON.stringify({ level, occupancyId: part.occupancyId, kept: true, ms: Date.now() - started }));
      continue;
    }
    const encoded = encodeMesh(rebuilt.mesh.positions, rebuilt.mesh.indices);
    next.push({ ...part, positions: encoded.positions, indices: encoded.indices, triangles: encoded.triangles });
    const row = {
      occupancyId: part.occupancyId,
      triangles: encoded.triangles,
      volumeRatio: Number(rebuilt.ratio.toFixed(3)),
      shiftFt: Number(rebuilt.shift.toFixed(2)),
    };
    rows.push(row);
    console.log(JSON.stringify({ level, ...row, ms: Date.now() - started }));
  }
  document.variants[level] = next;
  report[level] = rows;
}
document.method = "film-wrap opening and closing, then distance-field reconstruction and calm surface";
document.report = { ...(document.report ?? {}), reconstruction: report };
writeFileSync(RECORD, `${JSON.stringify(document)}\n`);
console.log(JSON.stringify({
  wrote: RECORD,
  moderate: report.moderate.filter((row) => !(row as { kept?: boolean }).kept).length,
  strong: report.strong.filter((row) => !(row as { kept?: boolean }).kept).length,
}));
