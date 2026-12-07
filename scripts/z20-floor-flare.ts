/**
 * Overlapping floor flares for zone z20.
 * The presentation cache is read only. This is not a boolean union.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();

function readBin(file: string) {
  const buf = readFileSync(file);
  const vertices = buf.readUInt32LE(0);
  const indexCount = buf.readUInt32LE(4);
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  positions.set(new Float32Array(buf.buffer, buf.byteOffset + 8, vertices * 3));
  indices.set(new Uint32Array(buf.buffer, buf.byteOffset + 8 + vertices * 12, indexCount));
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

const floor = readBin(path.join(root, "data/interpretation/presentation/cache/floor.bin"));
let floorMin = Infinity;
let floorMax = -Infinity;
for (let index = 1; index < floor.positions.length; index += 3) {
  floorMin = Math.min(floorMin, floor.positions[index]);
  floorMax = Math.max(floorMax, floor.positions[index]);
}
const floorTop = floorMax;
const mesh = readBin(path.join(root, "data/interpretation/presentation/cache/zone-z20.bin"));
const { positions, indices } = mesh;
const faceCount = indices.length / 3;
const normal = new Float32Array(faceCount * 3);
const centroidY = new Float32Array(faceCount);
for (let face = 0; face < faceCount; face += 1) {
  const a = indices[face * 3] * 3;
  const b = indices[face * 3 + 1] * 3;
  const c = indices[face * 3 + 2] * 3;
  const abx = positions[b] - positions[a];
  const aby = positions[b + 1] - positions[a + 1];
  const abz = positions[b + 2] - positions[a + 2];
  const acx = positions[c] - positions[a];
  const acy = positions[c + 1] - positions[a + 1];
  const acz = positions[c + 2] - positions[a + 2];
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  const length = Math.hypot(nx, ny, nz) || 1;
  normal[face * 3] = nx / length;
  normal[face * 3 + 1] = ny / length;
  normal[face * 3 + 2] = nz / length;
  centroidY[face] = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
}

type Edge = { a: number; b: number; faces: number[] };
const edges = new Map<string, Edge>();
for (let face = 0; face < faceCount; face += 1) {
  const corners = [indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]];
  for (let corner = 0; corner < 3; corner += 1) {
    const u = corners[corner];
    const v = corners[(corner + 1) % 3];
    const key = u < v ? `${u}:${v}` : `${v}:${u}`;
    const edge = edges.get(key) ?? { a: u, b: v, faces: [] };
    edge.faces.push(face);
    edges.set(key, edge);
  }
}

const columnMin = new Map<string, number>();
for (let vertex = 0; vertex < positions.length; vertex += 3) {
  const y = positions[vertex + 1];
  if (y <= 0.5 || y > 8) continue;
  const key = `${Math.floor(positions[vertex] / 2)}:${Math.floor(positions[vertex + 2] / 2)}`;
  const prior = columnMin.get(key);
  if (prior === undefined || y < prior) columnMin.set(key, y);
}
const localMin = (x: number, z: number) => {
  const ix = Math.floor(x / 2);
  const iz = Math.floor(z / 2);
  let low = Infinity;
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dz = -1; dz <= 1; dz += 1) {
      const value = columnMin.get(`${ix + dx}:${iz + dz}`);
      if (value !== undefined && value < low) low = value;
    }
  }
  return low;
};
const stations = 5;
const out: number[] = [];
const outIndex: number[] = [];
let used = 0;
let radiusMin = Infinity;
let radiusMax = 0;
let dropMin = Infinity;
let dropMax = 0;
const centroid = { x: 0, z: 0 };
for (const edge of edges.values()) {
  if (edge.faces.length !== 2) continue;
  const [first, second] = edge.faces;
  const upper = centroidY[first] >= centroidY[second] ? first : second;
  const ay = positions[edge.a * 3 + 1];
  const by = positions[edge.b * 3 + 1];
  const midY = (ay + by) / 2;
  const ax = (positions[edge.a * 3] + positions[edge.b * 3]) / 2;
  const az = (positions[edge.a * 3 + 2] + positions[edge.b * 3 + 2]) / 2;
  const low = localMin(ax, az);
  if (!Number.isFinite(low) || midY > low + 0.55 || ay > low + 0.8 || by > low + 0.8) continue;
  const drop = midY - floorTop;
  if (drop < 0.2 || drop > 2.2) continue;
  const nx = normal[upper * 3];
  const nz = normal[upper * 3 + 2];
  const horizontal = Math.hypot(nx, nz);
  if (horizontal < 0.25) continue;
  const ox = nx / horizontal;
  const oz = nz / horizontal;
  const radius = Math.min(1.25, Math.max(0.22, drop * 0.7));
  radiusMin = Math.min(radiusMin, radius);
  radiusMax = Math.max(radiusMax, radius);
  dropMin = Math.min(dropMin, drop);
  dropMax = Math.max(dropMax, drop);
  const base = out.length / 3;
  for (const vertex of [edge.a, edge.b]) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    for (let step = 0; step < stations; step += 1) {
      const theta = (step / (stations - 1)) * Math.PI / 2;
      out.push(
        x + ox * radius * (1 - Math.cos(theta)),
        floorTop + (y - floorTop) * (1 - Math.sin(theta)),
        z + oz * radius * (1 - Math.cos(theta)),
      );
    }
  }
  for (let step = 0; step < stations - 1; step += 1) {
    const a0 = base + step;
    const b0 = base + stations + step;
    outIndex.push(a0, b0, b0 + 1, a0, b0 + 1, a0 + 1);
  }
  used += 1;
  centroid.x += (positions[edge.a * 3] + positions[edge.b * 3]) / 2;
  centroid.z += (positions[edge.a * 3 + 2] + positions[edge.b * 3 + 2]) / 2;
}

const look = { x: 195.38, y: 1.4, z: -142.21 };
const positionsOut = Float32Array.from(out);
const indicesOut = Uint32Array.from(outIndex);
const flareFile = "data/interpretation/presentation/cache/zone-z20-floor-flare-v5.bin";
writeFileSync(path.join(root, flareFile), pack(positionsOut, indicesOut));
const note = {
  chunk: "zone-z20",
  kind: "overlapping-loft",
  floorTop,
  floorMin,
  floorMax,
  slabFilterFt: 0.45,
  flareEdges: used,
  faces: indicesOut.length / 3,
  dropFt: { min: dropMin, max: dropMax },
  radiusFt: { min: radiusMin, max: radiusMax },
  centroid: used ? { x: centroid.x / used, z: centroid.z / used } : null,
  look,
};
writeFileSync(path.join(root, "data/interpretation/presentation/cache/zone-z20-floor-flare.json"), `${JSON.stringify(note, null, 2)}\n`);
const manifestPath = path.join(root, "data/interpretation/presentation/a07-consolidation.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
manifest.junction = {
  id: "zone-z20-floor-flare",
  chunk: "zone-z20",
  file: flareFile,
  integration: "overlapping",
  look,
  note: "Separate loft from each low wall rim to the F5a top. Radius follows that rim. Source meshes are unchanged.",
};
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify(note));
