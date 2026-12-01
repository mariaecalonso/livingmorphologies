/**
 * Display slices of the current lobby connection result.
 * Does not rebuild or replace the connection geometry.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";

const PREVIEW = "C:/Users/renat/AppData/Local/Temp/lobby-connect";
const LOBBY = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"];

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function readBin(file: string) {
  const bin = readFileSync(file);
  let cursor = 4;
  const count = bin.readUInt32LE(0);
  const meshes: { name: string; positions: Float32Array; indices: Uint32Array }[] = [];
  for (let mesh = 0; mesh < count; mesh += 1) {
    const nameLen = bin.readUInt32LE(cursor);
    const vertCount = bin.readUInt32LE(cursor + 4);
    const indexCount = bin.readUInt32LE(cursor + 8);
    cursor += 16 + nameLen + (4 - (nameLen % 4)) % 4;
    const positions = new Float32Array(vertCount * 3);
    new Uint8Array(positions.buffer).set(bin.subarray(cursor, cursor + vertCount * 12));
    cursor += vertCount * 12;
    const indices = new Uint32Array(indexCount);
    new Uint8Array(indices.buffer).set(bin.subarray(cursor, cursor + indexCount * 4));
    cursor += indexCount * 4;
    meshes.push({ name: bin.subarray(cursor - indexCount * 4 - vertCount * 12 - nameLen - ((4 - (nameLen % 4)) % 4), 0).toString(), positions, indices });
  }
  return meshes;
}

function writeMeshes(file: string, meshes: { name: string; positions: Float32Array; indices: Uint32Array }[]) {
  let bytes = 4;
  for (const mesh of meshes) {
    const nameBytes = Buffer.byteLength(mesh.name);
    bytes += 16 + nameBytes + (4 - (nameBytes % 4)) % 4 + mesh.positions.byteLength + mesh.indices.byteLength;
  }
  const out = Buffer.alloc(bytes);
  out.writeUInt32LE(meshes.length, 0);
  let cursor = 4;
  for (const mesh of meshes) {
    const name = Buffer.from(mesh.name);
    out.writeUInt32LE(name.length, cursor);
    out.writeUInt32LE(mesh.positions.length / 3, cursor + 4);
    out.writeUInt32LE(mesh.indices.length, cursor + 8);
    out.writeUInt32LE(0, cursor + 12);
    cursor += 16;
    name.copy(out, cursor);
    cursor += name.length + (4 - (name.length % 4)) % 4;
    Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength).copy(out, cursor);
    cursor += mesh.positions.byteLength;
    Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength).copy(out, cursor);
    cursor += mesh.indices.byteLength;
  }
  writeFileSync(file, out);
}

const scene = readFileSync(`${PREVIEW}/scene.bin`);
let cursor = 4;
const count = scene.readUInt32LE(0);
const modified = new Map<string, { positions: Float32Array; indices: Uint32Array }>();
for (let mesh = 0; mesh < count; mesh += 1) {
  const nameLen = scene.readUInt32LE(cursor);
  const vertCount = scene.readUInt32LE(cursor + 4);
  const indexCount = scene.readUInt32LE(cursor + 8);
  cursor += 16;
  const name = scene.subarray(cursor, cursor + nameLen).toString();
  cursor += nameLen + (4 - (nameLen % 4)) % 4;
  const positions = new Float32Array(vertCount * 3);
  new Uint8Array(positions.buffer).set(scene.subarray(cursor, cursor + vertCount * 12));
  cursor += vertCount * 12;
  const indices = new Uint32Array(indexCount);
  new Uint8Array(indices.buffer).set(scene.subarray(cursor, cursor + indexCount * 4));
  cursor += indexCount * 4;
  modified.set(name, { positions, indices });
}

const original = LOBBY.map((id) => {
  const part = readSmoothedPart(id);
  return { name: id, positions: floats(part.positions), indices: indicesOf(part.indices) };
});
const develop = LOBBY.map((id) => {
  const source = original.find((mesh) => mesh.name === id)!;
  const next = modified.get(id)!;
  const keep: number[] = [];
  for (let triangle = 0; triangle < source.indices.length; triangle += 3) {
    const ids = [source.indices[triangle], source.indices[triangle + 1], source.indices[triangle + 2]];
    const changed = ids.some((vertex) => {
      const offset = vertex * 3;
      return Math.hypot(
        next.positions[offset] - source.positions[offset],
        next.positions[offset + 1] - source.positions[offset + 1],
        next.positions[offset + 2] - source.positions[offset + 2],
      ) > 0.02;
    });
    if (changed) keep.push(...ids);
  }
  return { name: id, positions: next.positions, indices: Uint32Array.from(keep) };
});
writeMeshes(`${PREVIEW}/original.bin`, original);
writeMeshes(`${PREVIEW}/develop.bin`, develop);
console.log(develop.map((mesh) => `${mesh.name}:${mesh.indices.length / 3}`).join(" "));
void readBin;
