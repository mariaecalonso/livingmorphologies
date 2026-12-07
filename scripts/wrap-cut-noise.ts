/**
 * Whole studio: the wrap closes small tears, then source pores at least 1 ft wide are reopened.
 * Cell is 0.2 ft. Close is 1.25 ft. South pieces already wrapped are reused.
 *
 *   npx tsx scripts/wrap-cut-noise.ts
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeObj } from "@/lib/interpretation/reformation/extract";
import { measureSolidForm, simplifySolidForm, wrapRestoringWidePores } from "@/lib/skill4/film-wrap";

const SOURCE = "data/interpretation/reformed/studio-block/S2g-u01-b-void-finish";
const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-wrap";
const CACHE = "data/interpretation/presentation/cache";
const MANIFEST = "data/interpretation/presentation/a07-consolidation.json";
const CELL = 0.2;
const IDS = ["01", "03", "04", "05", "06", "07", "08", "09", "10"];
type Mesh = { positions: Float32Array; indices: Uint32Array };

const OPENINGS = [
  { x: 112, y: 12, z: -225 },
  { x: 42, y: 10, z: -236 },
  { x: 128, y: 10, z: -300 },
  { x: 11, y: 10, z: -232 },
  { x: 174, y: 12, z: -502 },
  { x: 32, y: 6, z: -533 },
  { x: 34, y: 6, z: -467 },
  { x: -18, y: 8, z: -563 },
  { x: 20, y: 8, z: -537 },
  { x: 120, y: 8, z: -439 },
  { x: 10, y: 6, z: -542 },
];

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function zSpan(mesh: Mesh) {
  let min = Infinity;
  let max = -Infinity;
  for (let index = 2; index < mesh.positions.length; index += 3) {
    min = Math.min(min, mesh.positions[index]);
    max = Math.max(max, mesh.positions[index]);
  }
  return { min, max };
}

function clippedPolygon(mesh: Mesh, triangle: number, south: boolean, cut: number) {
  const src = mesh.positions;
  const inside = (z: number) => (south ? z <= cut : z >= cut);
  const poly = [0, 1, 2].map((offset) => {
    const id = mesh.indices[triangle + offset];
    return { x: src[id * 3], y: src[id * 3 + 1], z: src[id * 3 + 2] };
  });
  const clipped: { x: number; y: number; z: number }[] = [];
  for (let edge = 0; edge < poly.length; edge += 1) {
    const current = poly[edge];
    const next = poly[(edge + 1) % poly.length];
    const currentIn = inside(current.z);
    const nextIn = inside(next.z);
    if (currentIn && nextIn) clipped.push(next);
    else if (currentIn !== nextIn) {
      const denom = next.z - current.z;
      const t = denom === 0 ? 0 : (cut - current.z) / denom;
      const hit = { x: current.x + (next.x - current.x) * t, y: current.y + (next.y - current.y) * t, z: cut };
      if (currentIn) clipped.push(hit);
      else {
        clipped.push(hit);
        clipped.push(next);
      }
    }
  }
  return clipped.length >= 3 ? clipped : null;
}

function clipZ(mesh: Mesh, south: boolean, cut: number): Mesh {
  let vertCount = 0;
  let indexCount = 0;
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const clipped = clippedPolygon(mesh, triangle, south, cut);
    if (!clipped) continue;
    vertCount += clipped.length;
    indexCount += (clipped.length - 2) * 3;
  }
  const positions = new Float32Array(vertCount * 3);
  const indices = new Uint32Array(indexCount);
  let vertex = 0;
  let index = 0;
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const clipped = clippedPolygon(mesh, triangle, south, cut);
    if (!clipped) continue;
    const base = vertex;
    for (const point of clipped) {
      positions[vertex * 3] = point.x;
      positions[vertex * 3 + 1] = point.y;
      positions[vertex * 3 + 2] = point.z;
      vertex += 1;
    }
    for (let fan = 1; fan < clipped.length - 1; fan += 1) {
      indices[index] = base;
      indices[index + 1] = base + fan;
      indices[index + 2] = base + fan + 1;
      index += 3;
    }
  }
  return { positions, indices };
}

function merge(base: Mesh, extra: Mesh): Mesh {
  if (!extra.indices.length) return base;
  if (!base.indices.length) return extra;
  const positions = new Float32Array(base.positions.length + extra.positions.length);
  positions.set(base.positions, 0);
  positions.set(extra.positions, base.positions.length);
  const indices = new Uint32Array(base.indices.length + extra.indices.length);
  indices.set(base.indices, 0);
  const offset = base.positions.length / 3;
  for (let index = 0; index < extra.indices.length; index += 1) indices[base.indices.length + index] = extra.indices[index] + offset;
  return { positions, indices };
}

function pack(positions: Float32Array, indices: Uint32Array) {
  const out = Buffer.alloc(8 + positions.byteLength + indices.byteLength);
  out.writeUInt32LE(positions.length / 3, 0);
  out.writeUInt32LE(indices.length, 4);
  Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).copy(out, 8);
  Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).copy(out, 8 + positions.byteLength);
  return out;
}

function publishWrap(files: string[]) {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; wrapFiles?: string[] }[] };
  const studio = manifest.parts.find((part) => part.id === "studio");
  if (!studio) throw new Error("studio part missing");
  const next = [...(studio.wrapFiles ?? [])];
  for (const file of files) {
    const id = file.match(/-(\d+)\.bin$/)?.[1];
    const index = next.findIndex((entry) => entry.endsWith(`-${id}.bin`));
    if (index >= 0) next[index] = file;
    else next.push(file);
  }
  studio.wrapFiles = next;
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
}

const started = performance.now();
mkdirSync(OUT, { recursive: true });
const sources = IDS.map((id) => readObj(path.join(SOURCE, `component-${id}-f03.obj`)));
let southMin = Infinity;
let southMax = -Infinity;
for (const mesh of sources) {
  const span = zSpan(mesh);
  southMin = Math.min(southMin, span.min);
  southMax = Math.max(southMax, span.max);
}
console.log(`south z ${southMin.toFixed(0)} to ${southMax.toFixed(0)} full pieces`);
const CELL_BUDGET = 100_000_000;

function spanOf(mesh: Mesh) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    minY = Math.min(minY, mesh.positions[index + 1]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxX = Math.max(maxX, mesh.positions[index]);
    maxY = Math.max(maxY, mesh.positions[index + 1]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function bands(mesh: Mesh) {
  const span = spanOf(mesh);
  const nx = Math.ceil((span.maxX - span.minX) / CELL);
  const ny = Math.ceil((span.maxY - span.minY) / CELL);
  const nz = Math.ceil((span.maxZ - span.minZ) / CELL);
  const count = Math.max(1, Math.ceil((nx * ny * nz) / CELL_BUDGET));
  if (count === 1) return [{ mesh, minZ: span.minZ, maxZ: span.maxZ }];
  const overlap = 4;
  const parts: { mesh: Mesh; minZ: number; maxZ: number }[] = [];
  for (let index = 0; index < count; index += 1) {
    const ownMin = span.minZ + ((span.maxZ - span.minZ) * index) / count;
    const ownMax = span.minZ + ((span.maxZ - span.minZ) * (index + 1)) / count;
    const clipMin = index === 0 ? span.minZ : ownMin - overlap;
    const clipMax = index === count - 1 ? span.maxZ : ownMax + overlap;
    parts.push({ mesh: clipZ(clipZ(mesh, true, clipMax), false, clipMin), minZ: ownMin, maxZ: ownMax });
  }
  return parts;
}
const wrapFiles: string[] = [];
sources.forEach((mesh, index) => {
  const id = IDS[index];
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  const bin = `${CACHE}/studio-wrap-pore1-${id}.bin`;
  if (existsSync(bin) && statSync(bin).size > 1_000_000) {
    wrapFiles.push(bin);
    console.log(`${id} REUSE ${elapsed()} s`);
    return;
  }
  const south = mesh;
  const parts = bands(mesh);
  console.log(`${id} bands ${parts.length}`);
  const measured = measureSolidForm(mesh, 1);
  if (!measured || !measured.shell) {
    console.log(`${id} KEEP ${elapsed()} s`);
    return;
  }
  const minor = Math.min(...(["x", "y", "z"] as const).map((axis) => {
    let min = Infinity;
    let max = -Infinity;
    const offset = axis === "x" ? 0 : axis === "y" ? 1 : 2;
    for (let vertex = offset; vertex < south.positions.length; vertex += 3) {
      min = Math.min(min, south.positions[vertex]);
      max = Math.max(max, south.positions[vertex]);
    }
    return max - min;
  }));
  const trappedFt = measured.enclosed / measured.shell;
  const porous = measured.survival[0] < 0.55 || trappedFt >= 0.35;
  let wrappedMesh: Mesh | null = null;
  let note = "";
  if (porous) {
    const fragmentFt = Math.min(2.25, Math.max(1.5, minor * 0.06));
    console.log(`${id} cell ${CELL} fragment ${fragmentFt.toFixed(2)} close 1.25 pore 1`);
    let kept = 0;
    let dropped = 0;
    let reopened = 0;
    let faces = 0;
    for (const part of parts) {
      const wrapped = wrapRestoringWidePores(part.mesh, CELL, fragmentFt, 1.25, 1);
      if (!wrapped) continue;
      const owned = parts.length === 1 ? wrapped.mesh : clipZ(clipZ(wrapped.mesh, true, part.maxZ), false, part.minZ);
      wrappedMesh = wrappedMesh ? merge(wrappedMesh, owned) : owned;
      kept += wrapped.kept;
      dropped += wrapped.dropped;
      reopened += wrapped.reopened;
      faces += owned.indices.length / 3;
    }
    if (!wrappedMesh) {
      console.log(`${id} KEEP ${elapsed()} s`);
      return;
    }
    note = `WRAP fragment ${fragmentFt.toFixed(2)} ft close 1.25 pore 1 kept ${kept} dropped ${dropped} reopened ${reopened} faces ${faces}`;
  } else {
    const openFt = measured.survival[1] >= 0.4 ? 1 : 0.5;
    const closeFt = 0.5;
    const wrapped = simplifySolidForm(south, CELL, openFt, OPENINGS, 0, closeFt);
    if (!wrapped) {
      console.log(`${id} KEEP ${elapsed()} s`);
      return;
    }
    wrappedMesh = wrapped.mesh;
    note = `SOLID open ${openFt} close ${closeFt} faces ${wrapped.mesh.triangles} filled ${(wrapped.filledAfter / wrapped.filledBefore).toFixed(2)}`;
  }
  writeFileSync(bin, pack(wrappedMesh.positions, wrappedMesh.indices));
  wrapFiles.push(bin);
  console.log(`${id} ${note} trapped ${trappedFt.toFixed(2)} minor ${minor.toFixed(0)} ${elapsed()} s`);
});
if (wrapFiles.length) publishWrap(wrapFiles);
console.log(`DONE ${((performance.now() - started) / 1000).toFixed(1)} s`);
