/**
 * Retrieve and convert a few actual project assets into an isolated directory.
 *   npx --yes tsx scripts/academic/export-samples.mjs --out <scratch>
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile, copyFile, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { ffmpegPath } from "./local-paths.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outFlag = process.argv.indexOf("--out");
const out = outFlag >= 0 ? path.resolve(process.argv[outFlag + 1]) : path.join(root, "exports", "scratch", "academic-assets");
const ffmpeg = ffmpegPath();
await mkdir(out, { recursive: true });

const rasterPath = path.join(root, "data/analysis/filament-hair/34-hair.png");
const raster = await sharp(rasterPath).metadata();
const svgSource = path.join(root, "public/assets/skill0/generative-system.svg");
const svgText = await readFile(svgSource, "utf8");
await writeFile(path.join(out, "001_generative_system.svg"), svgText);

const drawing = JSON.parse(await readFile(path.join(root, "data/skill5/drawing-artifacts/D01-r6.json"), "utf8"));
if (!String(drawing.svg).startsWith("<svg")) throw new Error("D01 has no SVG drawing.");
await writeFile(path.join(out, "002_d01_floor_plan.svg"), drawing.svg);

const catalogue = JSON.parse(await readFile(path.join(root, "data/skill5/drawings.json"), "utf8"));
const csv = ["drawingId,revision,drawingType,sourceSliceId,status", ...catalogue.drawings.map((item) =>
  [item.drawingId, item.revision, item.drawingType, item.sourceSliceId, item.status].join(","))].join("\n");
await writeFile(path.join(out, "003_drawings.csv"), `${csv}\n`);
await copyFile(path.join(root, "data/skill5/drawings.json"), path.join(out, "004_drawings.json"));

const frame = path.join(out, "005_physarum_frame.jpg");
await frameOf(ffmpeg, path.join(root, "app/lab/physarum-video/clips/project.mp4"), frame);
const frameMeta = await sharp(frame).metadata();

const objPath = path.join(root, "exports/envelope-rhino/envelope-a07-1-96.obj");
const objInfo = await stat(objPath);
const mesh = await readObjVertices(objPath, 240);
const objSha = await hashStream(objPath);
const objSample = path.join(out, "006_envelope_a07_sample.obj");
await writeFile(objSample, mesh.obj);
const glbPath = path.join(out, "007_envelope_a07_sample.glb");
await writeGlb(mesh.positions, mesh.indices, glbPath);
const glb = await stat(glbPath);

const restored = path.join(out, "restored", "public/assets/skill0/physarum-growth.gif");
await mkdir(path.dirname(restored), { recursive: true });
const original = path.join(root, "public/assets/skill0/physarum-growth.gif");
await copyFile(original, restored);
const report = {
  raster: { path: "data/analysis/filament-hair/34-hair.png", width: raster.width, height: raster.height, format: raster.format },
  svg: { path: "public/assets/skill0/generative-system.svg", startsWithSvg: svgText.includes("<svg"), bytes: Buffer.byteLength(svgText) },
  drawing: { id: drawing.drawingId, revision: drawing.revision, svgBytes: Buffer.byteLength(drawing.svg) },
  csvRows: catalogue.drawings.length,
  videoFrame: { width: frameMeta.width, height: frameMeta.height },
  obj: { path: "exports/envelope-rhino/envelope-a07-1-96.obj", bytes: objInfo.size, units: "millimeters", scale: "1:1152", sha256: objSha, verticesSampled: mesh.vertices, sampleNote: "The sample keeps the first 240 vertices. Original faces sit after the full vertex block, so this sample triangulates those vertices in file order." },
  glb: { bytes: glb.size, sha256: await hash(glbPath) },
  restored: { match: await hash(original) === await hash(restored), sha256: await hash(restored) },
};
await writeFile(path.join(out, "asset-report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));

async function readObjVertices(file, limit) {
  const positions = [];
  const lines = ["o envelope-a07-sample", "# first vertices of exports/envelope-rhino/envelope-a07-1-96.obj"];
  const input = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of input) {
    if (!line.startsWith("v ")) continue;
    const [, x, y, z] = line.split(/\s+/);
    positions.push(Number(x), Number(y), Number(z));
    lines.push(line);
    if (positions.length / 3 >= limit) break;
  }
  input.close();
  const indices = [];
  for (let index = 0; index + 2 < positions.length / 3; index += 3) {
    indices.push(index, index + 1, index + 2);
    lines.push(`f ${index + 1} ${index + 2} ${index + 3}`);
  }
  return { positions, indices, vertices: positions.length / 3, obj: `${lines.join("\n")}\n` };
}

function hashStream(file) {
  return new Promise((resolve, reject) => {
    const digest = createHash("sha256");
    createReadStream(file).on("data", (chunk) => digest.update(chunk)).on("end", () => resolve(digest.digest("hex"))).on("error", reject);
  });
}

async function writeGlb(positions, indices, file) {
  const positionBytes = Buffer.from(new Float32Array(positions).buffer);
  const indexBytes = Buffer.from(new Uint16Array(indices).buffer);
  const pad = (length) => (4 - (length % 4)) % 4;
  const gap = Buffer.alloc(pad(positionBytes.length));
  const bin = Buffer.concat([positionBytes, gap, indexBytes, Buffer.alloc(pad(indexBytes.length))]);
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[index + axis]);
      max[axis] = Math.max(max[axis], positions[index + axis]);
    }
  }
  const json = Buffer.from(JSON.stringify({
    asset: { version: "2.0", generator: "living-morphologies-diagnostic" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5123, count: indices.length, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBytes.length, target: 34962 },
      { buffer: 0, byteOffset: positionBytes.length + gap.length, byteLength: indexBytes.length, target: 34963 },
    ],
    buffers: [{ byteLength: bin.length }],
  }));
  const jsonPad = Buffer.alloc(pad(json.length), 0x20);
  const jsonChunk = Buffer.concat([json, jsonPad]);
  const header = Buffer.alloc(12);
  const total = 12 + 8 + jsonChunk.length + 8 + bin.length;
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  await writeFile(file, Buffer.concat([header, jsonHeader, jsonChunk, binHeader, bin]));
}

function frameOf(ffmpeg, input, file) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ["-y", "-ss", "1", "-i", input, "-frames:v", "1", file], { stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`frame extract ${code}`)));
  });
}

async function hash(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}
