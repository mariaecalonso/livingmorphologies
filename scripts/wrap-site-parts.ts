/**
 * The same pore wrap as the studio, on the rest of the site masses.
 * Studio wrap files are left as they are.
 *
 *   npx tsx scripts/wrap-site-parts.ts
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { measureSolidForm, simplifySolidForm, wrapRestoringWidePores } from "@/lib/skill4/film-wrap";

const CACHE = path.join(process.cwd(), "data/interpretation/presentation/cache");
const MANIFEST = path.join(process.cwd(), "data/interpretation/presentation/a07-consolidation.json");
const CELL = 0.2;

type Mesh = { positions: Float32Array; indices: Uint32Array };

const PARTS: { id: string; files: { source: string; bin: string }[] }[] = [
  {
    id: "zone-z20",
    files: [1, 2, 3, 4].map((number) => ({
      source: `data/interpretation/reformed/zone-z20-z22-z25-z27/base/component-0${number}.obj`,
      bin: `zone-z20-wrap-pore1-0${number}.bin`,
    })),
  },
  {
    id: "public-lobby-01",
    files: [{ source: "data/interpretation/reformed/public-lobby/B/component-01.obj", bin: "lobby-01-wrap-pore1.bin" }],
  },
  {
    id: "public-lobby-02",
    files: [{ source: "data/interpretation/reformed/public-lobby/B/component-02.obj", bin: "lobby-02-wrap-pore1.bin" }],
  },
  {
    id: "public-lobby-03",
    files: [{ source: "data/interpretation/reformed/public-lobby/B/component-03.obj", bin: "lobby-03-wrap-pore1.bin" }],
  },
  {
    id: "zone-z38",
    files: [{ source: "data/interpretation/reformed/zone-z38/base/component-01.obj", bin: "zone-z38-wrap-pore1.bin" }],
  },
  {
    id: "occ-z33--d",
    files: [{ source: "data/interpretation/reformed/occ-z33--d/B/component-01.obj", bin: "occ-z33-d-wrap-pore1.bin" }],
  },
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

function pack(positions: Float32Array, indices: Uint32Array) {
  const out = Buffer.alloc(8 + positions.byteLength + indices.byteLength);
  out.writeUInt32LE(positions.length / 3, 0);
  out.writeUInt32LE(indices.length, 4);
  Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).copy(out, 8);
  Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).copy(out, 8 + positions.byteLength);
  return out;
}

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

function bands(mesh: Mesh) {
  const span = spanOf(mesh);
  const nx = Math.ceil((span.maxX - span.minX) / CELL);
  const ny = Math.ceil((span.maxY - span.minY) / CELL);
  const nz = Math.ceil((span.maxZ - span.minZ) / CELL);
  const count = Math.max(1, Math.ceil((nx * ny * nz) / 100_000_000));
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

function minorSpan(mesh: Mesh) {
  const span = spanOf(mesh);
  return Math.min(span.maxX - span.minX, span.maxY - span.minY, span.maxZ - span.minZ);
}

function wrapOne(mesh: Mesh) {
  const measured = measureSolidForm(mesh, 1);
  if (!measured?.shell) return null;
  const minor = minorSpan(mesh);
  const trappedFt = measured.enclosed / measured.shell;
  const porous = measured.survival[0] < 0.55 || trappedFt >= 0.35;
  if (!porous) {
    const openFt = measured.survival[1] >= 0.4 ? 1 : 0.5;
    const wrapped = simplifySolidForm(mesh, CELL, openFt, [], 0, 0.5);
    return wrapped ? { mesh: wrapped.mesh, note: `SOLID open ${openFt} close 0.5 trapped ${trappedFt.toFixed(2)}` } : null;
  }
  const fragmentFt = Math.min(2.25, Math.max(1.5, minor * 0.06));
  const parts = bands(mesh);
  let wrappedMesh: Mesh | null = null;
  let kept = 0;
  let dropped = 0;
  let reopened = 0;
  for (const part of parts) {
    const wrapped = wrapRestoringWidePores(part.mesh, CELL, fragmentFt, 1.25, 1);
    if (!wrapped) continue;
    const owned = parts.length === 1 ? wrapped.mesh : clipZ(clipZ(wrapped.mesh, true, part.maxZ), false, part.minZ);
    wrappedMesh = wrappedMesh ? merge(wrappedMesh, owned) : owned;
    kept += wrapped.kept;
    dropped += wrapped.dropped;
    reopened += wrapped.reopened;
  }
  if (!wrappedMesh) return null;
  return {
    mesh: wrappedMesh,
    note: `POROUS bands ${parts.length} fragment ${fragmentFt.toFixed(2)} close 1.25 pore 1 kept ${kept} dropped ${dropped} reopened ${reopened} trapped ${trappedFt.toFixed(2)}`,
  };
}

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; wrapFiles?: string[] }[] };
const started = performance.now();

for (const part of PARTS) {
  const record = manifest.parts.find((item) => item.id === part.id);
  if (!record) throw new Error(part.id);
  const written: string[] = [];
  for (const file of part.files) {
    const target = path.join(CACHE, file.bin);
    const relative = `data/interpretation/presentation/cache/${file.bin}`;
    if (existsSync(target) && statSync(target).size > 50_000) {
      written.push(relative);
      console.log(`${part.id} ${file.bin} REUSE`);
      continue;
    }
    const mesh = readObj(path.join(process.cwd(), file.source));
    const span = spanOf(mesh);
    console.log(`${part.id} ${file.bin} span x ${(span.maxX - span.minX).toFixed(0)} y ${(span.maxY - span.minY).toFixed(0)} z ${(span.maxZ - span.minZ).toFixed(0)}`);
    const wrapped = wrapOne(mesh);
    if (!wrapped) {
      console.log(`${part.id} ${file.bin} KEEP`);
      continue;
    }
    writeFileSync(target, pack(wrapped.mesh.positions, wrapped.mesh.indices));
    written.push(relative);
    console.log(`${part.id} ${file.bin} ${wrapped.note} mb ${(statSync(target).size / 1024 / 1024).toFixed(1)} ${((performance.now() - started) / 1000).toFixed(1)}s`);
  }
  if (written.length) record.wrapFiles = written;
}

writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`DONE ${((performance.now() - started) / 1000).toFixed(1)}s`);
