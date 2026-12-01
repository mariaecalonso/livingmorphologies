/**
 * Display copies for the viewer context. Does not modify source meshes.
 *   npx tsx scripts/pack-context-display.ts
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const partsDir = path.join(root, "data/interpretation/smoothed-parts");
const cache = path.join(process.env.TEMP ?? "", "lm-reform-view", "cache");
const display = path.join(root, "data/interpretation/final/building/display");
const MAX = 150_000;

function unpack(value: string, floats: boolean) {
  const bytes = Buffer.from(value, "base64");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return floats ? new Float32Array(copy.buffer) : new Uint32Array(copy.buffer);
}

function decimate(positions: Float32Array, indices: Uint32Array) {
  if (indices.length / 3 <= MAX) return { positions, indices };
  let cell = 0.75;
  let nextPos = positions;
  let nextIdx = indices;
  for (let attempt = 0; attempt < 10 && nextIdx.length / 3 > MAX; attempt += 1) {
    const map = new Map<string, number>();
    const packed: number[] = [];
    const remap = new Int32Array(nextPos.length / 3);
    for (let index = 0; index < nextPos.length; index += 3) {
      const key = `${Math.round(nextPos[index] / cell)}:${Math.round(nextPos[index + 1] / cell)}:${Math.round(nextPos[index + 2] / cell)}`;
      let id = map.get(key);
      if (id === undefined) {
        id = packed.length / 3;
        map.set(key, id);
        packed.push(nextPos[index], nextPos[index + 1], nextPos[index + 2]);
      }
      remap[index / 3] = id;
    }
    const faces: number[] = [];
    for (let index = 0; index < nextIdx.length; index += 3) {
      const a = remap[nextIdx[index]];
      const b = remap[nextIdx[index + 1]];
      const c = remap[nextIdx[index + 2]];
      if (a !== b && b !== c && a !== c) faces.push(a, b, c);
    }
    nextPos = Float32Array.from(packed);
    nextIdx = Uint32Array.from(faces);
    cell *= 1.45;
  }
  return { positions: nextPos, indices: nextIdx };
}

function readObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return decimate(Float32Array.from(positions), Uint32Array.from(indices));
}

function writeObj(file: string, positions: Float32Array, indices: Uint32Array) {
  const lines: string[] = [];
  for (let index = 0; index < positions.length; index += 3) lines.push(`v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}`);
  for (let index = 0; index < indices.length; index += 3) lines.push(`f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

mkdirSync(cache, { recursive: true });
mkdirSync(display, { recursive: true });
const chunks: Buffer[] = [Buffer.alloc(4)];
let count = 0;
let faces = 0;
for (const name of readdirSync(partsDir).filter((file) => file.endsWith(".json")).sort()) {
  const body = JSON.parse(readFileSync(path.join(partsDir, name), "utf8")) as { positions?: string; indices?: string };
  if (!body.positions || !body.indices) continue;
  const mesh = decimate(unpack(body.positions, true) as Float32Array, unpack(body.indices, false) as Uint32Array);
  const id = Buffer.from(name.slice(0, -5), "utf8");
  const header = Buffer.alloc(12);
  header.writeUInt32LE(id.length, 0);
  header.writeUInt32LE(mesh.positions.length / 3, 4);
  header.writeUInt32LE(mesh.indices.length, 8);
  chunks.push(header, id, Buffer.from(mesh.positions.buffer), Buffer.from(mesh.indices.buffer));
  count += 1;
  faces += mesh.indices.length / 3;
}
chunks[0].writeUInt32LE(count, 0);
writeFileSync(path.join(cache, "context-display.bin"), Buffer.concat(chunks));
const studio = readObj(path.join(root, "data/interpretation/reformed/studio-block/S2g-final-v2/component-01.obj"));
writeObj(path.join(display, "studio-block.obj"), studio.positions, studio.indices);
const finished = {
  chunks: [
    {
      id: "studio-block",
      occupancyIds: JSON.parse(readFileSync(path.join(root, "data/interpretation/reformed/studio-block/S2g-fuse-interior-v3-joined/components.json"), "utf8")).components.flatMap((component: { occupancyIds: string[] }) => component.occupancyIds).concat(["occ-z33--d"]),
      files: ["data/interpretation/final/building/display/studio-block.obj", "data/interpretation/reformed/building/floor-F5a.obj"],
    },
  ],
};
writeFileSync(path.join(root, "data/interpretation/final/building/finished.json"), `${JSON.stringify(finished, null, 2)}\n`);
console.log(`context ${count} clusters, ${faces.toLocaleString()} faces; studio display ${studio.indices.length / 3} faces`);
