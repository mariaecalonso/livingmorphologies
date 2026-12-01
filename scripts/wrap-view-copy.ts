/**
 * Viewing copies of the two giant pore-wrap bins.
 * The full studio-wrap-pore1-01.bin and studio-wrap-pore1-05.bin stay on disk.
 * A 0.5 ft cluster keeps openings around 1 ft. A larger cell is used only if that copy is still too heavy to open.
 */
import { readFileSync, writeFileSync, statSync } from "node:fs";
import path from "node:path";

const CACHE = path.join(process.cwd(), "data/interpretation/presentation/cache");
const MANIFEST = path.join(process.cwd(), "data/interpretation/presentation/a07-consolidation.json");
const IDS = ["01", "05"];
const CELLS = [0.5, 0.65, 0.8];
const MAX_BYTES = 160 * 1024 * 1024;

function cluster(buffer: Buffer, cell: number) {
  const vertices = buffer.readUInt32LE(0);
  const indexCount = buffer.readUInt32LE(4);
  const posAt = 8;
  const idxAt = 8 + vertices * 12;
  const px = (vertex: number) => buffer.readFloatLE(posAt + vertex * 12);
  const py = (vertex: number) => buffer.readFloatLE(posAt + vertex * 12 + 4);
  const pz = (vertex: number) => buffer.readFloatLE(posAt + vertex * 12 + 8);
  const indexOf = (slot: number) => buffer.readUInt32LE(idxAt + slot * 4);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let vertex = 0; vertex < vertices; vertex += 1) {
    const x = px(vertex);
    const y = py(vertex);
    const z = pz(vertex);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const originX = Math.floor(minX / cell) - 1;
  const originY = Math.floor(minY / cell) - 1;
  const originZ = Math.floor(minZ / cell) - 1;
  const nx = Math.ceil((maxX - minX) / cell) + 3;
  const ny = Math.ceil((maxY - minY) / cell) + 3;
  const strideY = nx;
  const strideZ = nx * ny;
  const map = new Map<number, number>();
  const remap = new Int32Array(vertices);
  remap.fill(-1);
  const packed: number[] = [];
  const idFor = (vertex: number) => {
    const existing = remap[vertex];
    if (existing !== -1) return existing;
    const key = (Math.round(px(vertex) / cell) - originX)
      + (Math.round(py(vertex) / cell) - originY) * strideY
      + (Math.round(pz(vertex) / cell) - originZ) * strideZ;
    let id = map.get(key);
    if (id === undefined) {
      id = packed.length / 3;
      map.set(key, id);
      packed.push(px(vertex), py(vertex), pz(vertex));
    }
    remap[vertex] = id;
    return id;
  };
  let count = 0;
  for (let slot = 0; slot < indexCount; slot += 3) {
    const a = idFor(indexOf(slot));
    const b = idFor(indexOf(slot + 1));
    const c = idFor(indexOf(slot + 2));
    if (a !== b && b !== c && a !== c) count += 3;
    if (slot > 0 && slot % 6_000_000 === 0) console.log(`  faces ${(slot / 3).toFixed(0)} / ${(indexCount / 3).toFixed(0)}`);
  }
  const nextIndices = new Uint32Array(count);
  let write = 0;
  for (let slot = 0; slot < indexCount; slot += 3) {
    const a = remap[indexOf(slot)];
    const b = remap[indexOf(slot + 1)];
    const c = remap[indexOf(slot + 2)];
    if (a === b || b === c || a === c) continue;
    nextIndices[write] = a;
    nextIndices[write + 1] = b;
    nextIndices[write + 2] = c;
    write += 3;
  }
  return {
    positions: Float32Array.from(packed),
    indices: nextIndices.subarray(0, write),
  };
}

function pack(positions: Float32Array, indices: Uint32Array) {
  const out = Buffer.alloc(8 + positions.byteLength + indices.byteLength);
  out.writeUInt32LE(positions.length / 3, 0);
  out.writeUInt32LE(indices.length, 4);
  Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).copy(out, 8);
  Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).copy(out, 8 + positions.byteLength);
  return out;
}

const HEAVY = [
  { source: "zone-z20-wrap-pore1-01.bin", out: "zone-z20-wrap-pore1-01-view.bin", part: "zone-z20", match: "zone-z20-wrap-pore1-01.bin" },
  { source: "lobby-03-wrap-pore1.bin", out: "lobby-03-wrap-pore1-view.bin", part: "public-lobby-03", match: "lobby-03-wrap-pore1.bin" },
];

function pointPart(partId: string, match: string, file: string) {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; wrapFiles?: string[] }[] };
  const part = manifest.parts.find((item) => item.id === partId);
  if (!part?.wrapFiles) throw new Error(partId);
  const index = part.wrapFiles.findIndex((entry) => entry.endsWith(match) || entry.endsWith(match.replace(".bin", "-view.bin")));
  if (index < 0) throw new Error(match);
  part.wrapFiles[index] = file;
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
}

function pointWrap(id: string, file: string) {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; wrapFiles?: string[] }[] };
  const studio = manifest.parts.find((part) => part.id === "studio");
  if (!studio?.wrapFiles) throw new Error("studio wrapFiles missing");
  const index = studio.wrapFiles.findIndex((entry) => entry.endsWith(`studio-wrap-pore1-${id}.bin`) || entry.endsWith(`studio-wrap-pore1-${id}-view.bin`));
  if (index < 0) throw new Error(`wrap file ${id} missing`);
  studio.wrapFiles[index] = file;
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
}

function copyOne(id: string) {
  const source = path.join(CACHE, `studio-wrap-pore1-${id}.bin`);
  const buffer = readFileSync(source);
  const vertices = buffer.readUInt32LE(0);
  const faces = buffer.readUInt32LE(4) / 3;
  console.log(`${id} source vertices ${vertices} faces ${faces} mb ${(statSync(source).size / 1024 / 1024).toFixed(1)}`);
  let chosen: { positions: Float32Array; indices: Uint32Array; cell: number } | null = null;
  for (const cell of CELLS) {
    const started = performance.now();
    const next = cluster(buffer, cell);
    const bytes = 8 + next.positions.byteLength + next.indices.byteLength;
    console.log(`${id} cell ${cell} vertices ${next.positions.length / 3} faces ${next.indices.length / 3} mb ${(bytes / 1024 / 1024).toFixed(1)} ${(performance.now() - started) / 1000}s`);
    chosen = { ...next, cell };
    if (bytes <= MAX_BYTES) break;
  }
  if (!chosen) throw new Error(id);
  const relative = `data/interpretation/presentation/cache/studio-wrap-pore1-${id}-view.bin`;
  writeFileSync(path.join(process.cwd(), relative), pack(chosen.positions, chosen.indices));
  pointWrap(id, relative);
  console.log(`${id} view cell ${chosen.cell} -> ${relative}`);
}

if (!process.argv.includes("--heavy-only")) {
  for (const id of IDS) copyOne(id);
}

for (const item of HEAVY) {
  const source = path.join(CACHE, item.source);
  const buffer = readFileSync(source);
  console.log(`${item.part} source mb ${(statSync(source).size / 1024 / 1024).toFixed(1)}`);
  let chosen: { positions: Float32Array; indices: Uint32Array; cell: number } | null = null;
  for (const cell of CELLS) {
    const next = cluster(buffer, cell);
    const bytes = 8 + next.positions.byteLength + next.indices.byteLength;
    console.log(`${item.out} cell ${cell} faces ${next.indices.length / 3} mb ${(bytes / 1024 / 1024).toFixed(1)}`);
    chosen = { ...next, cell };
    if (bytes <= MAX_BYTES) break;
  }
  if (!chosen) throw new Error(item.out);
  const relative = `data/interpretation/presentation/cache/${item.out}`;
  writeFileSync(path.join(process.cwd(), relative), pack(chosen.positions, chosen.indices));
  pointPart(item.part, item.match, relative);
  console.log(`${item.part} view cell ${chosen.cell} -> ${relative}`);
}
