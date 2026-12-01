import { readFileSync } from "node:fs";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";

function unpackFloats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function unpackIndices(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}

const body = JSON.parse(readFileSync("data/skill5/.void-cache/098f48dc5827c19f42f836eccc256976d0cd0564.json", "utf8")) as {
  cell: number;
  voidMesh: { triangles: number; positions: string; indices?: string };
};
const positions = unpackFloats(body.voidMesh.positions);
const indices = body.voidMesh.indices ? unpackIndices(body.voidMesh.indices) : null;
console.log("void", { triangles: body.voidMesh.triangles, cell: body.cell, positionFloats: positions.length, indexCount: indices?.length ?? 0 });
let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
for (let i = 0; i < positions.length; i += 3) {
  minX = Math.min(minX, positions[i]); minY = Math.min(minY, positions[i + 1]); minZ = Math.min(minZ, positions[i + 2]);
  maxX = Math.max(maxX, positions[i]); maxY = Math.max(maxY, positions[i + 1]); maxZ = Math.max(maxZ, positions[i + 2]);
}
console.log("void bounds", { minX, minY, minZ, maxX, maxY, maxZ });

const lobby = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"].map((id) => {
  const part = readSmoothedPart(id);
  const meshPositions = unpackFloats(part.positions);
  const meshIndices = unpackIndices(part.indices);
  return { id, positions: meshPositions, indices: meshIndices };
});
console.log(lobby.map((mesh) => `${mesh.id}:${mesh.indices.length / 3}`).join(" "));

let lobbyVerts = 0;
let ymin = Infinity;
let ymax = -Infinity;
for (let i = 0; i < positions.length; i += 3) {
  const x = positions[i];
  const y = positions[i + 1];
  const z = positions[i + 2];
  if (x > -60 && x < 70 && z < -400 && z > -590) {
    lobbyVerts += 1;
    ymin = Math.min(ymin, y);
    ymax = Math.max(ymax, y);
  }
}
console.log("lobby void vertices", lobbyVerts, "y", ymin, ymax);
console.log("index sample", indices ? [indices[0], indices[1], indices[2], indices[indices.length - 1]] : null, "maxIndex", indices ? Math.max(...indices.subarray(0, 30)) : null);
let lobbyVoid = 0;
let ySum = 0;
for (let triangle = 0; triangle < (indices?.length ?? 0); triangle += 3) {
  const ax = positions[indices![triangle] * 3];
  const ay = positions[indices![triangle] * 3 + 1];
  const az = positions[indices![triangle] * 3 + 2];
  const bx = positions[indices![triangle + 1] * 3];
  const by = positions[indices![triangle + 1] * 3 + 1];
  const bz = positions[indices![triangle + 1] * 3 + 2];
  const cx = positions[indices![triangle + 2] * 3];
  const cy = positions[indices![triangle + 2] * 3 + 1];
  const cz = positions[indices![triangle + 2] * 3 + 2];
  const x = (ax + bx + cx) / 3;
  const y = (ay + by + cy) / 3;
  const z = (az + bz + cz) / 3;
  if (x < -55 || x > 60 || z < -590 || z > -400 || y < -2 || y > 40) continue;
  lobbyVoid += 1;
  ySum += y;
}
console.log("lobby void triangles", lobbyVoid, "meanY", lobbyVoid ? (ySum / lobbyVoid).toFixed(2) : "none");
const probes = [
  ["south", -19, -534.6],
  ["mid", 20.2, -498.5],
  ["north", 19, -452.9],
] as const;
for (const [name, px, pz] of probes) {
  const bins = [0, 0, 0, 0, 0, 0];
  let nearest = Infinity;
  for (let triangle = 0; triangle < indices!.length; triangle += 3) {
    const x = (positions[indices![triangle] * 3] + positions[indices![triangle + 1] * 3] + positions[indices![triangle + 2] * 3]) / 3;
    const y = (positions[indices![triangle] * 3 + 1] + positions[indices![triangle + 1] * 3 + 1] + positions[indices![triangle + 2] * 3 + 1]) / 3;
    const z = (positions[indices![triangle] * 3 + 2] + positions[indices![triangle + 1] * 3 + 2] + positions[indices![triangle + 2] * 3 + 2]) / 3;
    const d = Math.hypot(x - px, z - pz);
    if (d > 12) continue;
    nearest = Math.min(nearest, d);
    const bin = Math.max(0, Math.min(5, Math.floor(y / 6)));
    bins[bin] += 1;
  }
  console.log(name, "nearestPlan", nearest.toFixed(1), "yBins0-6-12-18-24-30", bins.join(","));
}
