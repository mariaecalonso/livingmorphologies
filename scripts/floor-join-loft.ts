/**
 * The zone z20 waterfront floor join, reused on another mesh.
 * Same overlapping quarter-circle loft as scripts/z20-floor-flare.ts.
 * Source meshes and the saved z20 flare are not changed.
 *
 *   npx tsx scripts/floor-join-loft.ts <output.bin> <mesh.obj|mesh.bin> [...]
 */
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";

const root = process.cwd();
const outputFile = process.argv[2];
const sources = process.argv.slice(3);
if (!outputFile || sources.length === 0) throw new Error("Pass an output bin and one or more source meshes.");

type Mesh = { positions: Float32Array; indices: Uint32Array };

function readBin(file: string): Mesh {
  const buf = readFileSync(file);
  const vertices = buf.readUInt32LE(0);
  const indexCount = buf.readUInt32LE(4);
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  positions.set(new Float32Array(buf.buffer, buf.byteOffset + 8, vertices * 3));
  indices.set(new Uint32Array(buf.buffer, buf.byteOffset + 8 + vertices * 12, indexCount));
  return { positions, indices };
}

function readObj(file: string): Promise<Mesh> {
  const positions: number[] = [];
  const indices: number[] = [];
  return new Promise((resolve, reject) => {
    const stream = readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity });
    stream.on("line", (line) => {
      if (line.startsWith("v ")) {
        const part = line.trim().split(/\s+/);
        positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
      } else if (line.startsWith("f ")) {
        const part = line.trim().split(/\s+/);
        const corner = (token: string) => Number(token.split("/")[0]) - 1;
        if (part.length >= 4) indices.push(corner(part[1]), corner(part[2]), corner(part[3]));
      }
    });
    stream.on("close", () => resolve({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }));
    stream.on("error", reject);
  });
}

function readMesh(file: string) {
  const absolute = path.resolve(root, file);
  return absolute.endsWith(".bin") ? Promise.resolve(readBin(absolute)) : readObj(absolute);
}

function pack(positions: Float32Array, indices: Uint32Array) {
  const out = Buffer.alloc(8 + positions.byteLength + indices.byteLength);
  out.writeUInt32LE(positions.length / 3, 0);
  out.writeUInt32LE(indices.length, 4);
  Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).copy(out, 8);
  Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).copy(out, 8 + positions.byteLength);
  return out;
}

function floorCells(floor: Mesh) {
  const cells = new Set<string>();
  const { positions, indices } = floor;
  const cell = 2;
  for (let face = 0; face < indices.length; face += 3) {
    const a = indices[face] * 3;
    const b = indices[face + 1] * 3;
    const c = indices[face + 2] * 3;
    const y = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
    if (y < -0.25) continue;
    const xs = [positions[a], positions[b], positions[c]];
    const zs = [positions[a + 2], positions[b + 2], positions[c + 2]];
    const minX = Math.floor(Math.min(...xs) / cell);
    const maxX = Math.floor(Math.max(...xs) / cell);
    const minZ = Math.floor(Math.min(...zs) / cell);
    const maxZ = Math.floor(Math.max(...zs) / cell);
    for (let ix = minX; ix <= maxX; ix += 1) {
      for (let iz = minZ; iz <= maxZ; iz += 1) cells.add(`${ix}:${iz}`);
    }
  }
  return cells;
}

function loft(mesh: Mesh, onFloor: (x: number, z: number) => boolean) {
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
  const edges = new Map<string, { a: number; b: number; faces: number[] }>();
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
  const floorTop = 0;
  const stations = 5;
  const out: number[] = [];
  const outIndex: number[] = [];
  let used = 0;
  let offFloor = 0;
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
    if (!onFloor(ax, az)) {
      offFloor += 1;
      continue;
    }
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
    centroid.x += ax;
    centroid.z += az;
  }
  return {
    positions: Float32Array.from(out),
    indices: Uint32Array.from(outIndex),
    edges: used,
    offFloor,
    faces: outIndex.length / 3,
    dropFt: used ? { min: dropMin, max: dropMax } : null,
    radiusFt: used ? { min: radiusMin, max: radiusMax } : null,
    look: used ? { x: Number((centroid.x / used).toFixed(2)), y: 1.4, z: Number((centroid.z / used).toFixed(2)) } : null,
  };
}

async function main() {
  const started = performance.now();
  const floor = readBin(path.join(root, "data/interpretation/presentation/cache/floor.bin"));
  const cells = floorCells(floor);
  const onFloor = (x: number, z: number) => cells.has(`${Math.floor(x / 2)}:${Math.floor(z / 2)}`);
  const positions: number[] = [];
  const indices: number[] = [];
  const parts: unknown[] = [];
  for (const source of sources) {
    const mesh = await readMesh(source);
    const piece = loft(mesh, onFloor);
    const offset = positions.length / 3;
    for (let index = 0; index < piece.positions.length; index += 1) positions.push(piece.positions[index]);
    for (let index = 0; index < piece.indices.length; index += 1) indices.push(piece.indices[index] + offset);
    parts.push({
      source: source.replaceAll("\\", "/"),
      edges: piece.edges,
      offFloor: piece.offFloor,
      faces: piece.faces,
      dropFt: piece.dropFt,
      radiusFt: piece.radiusFt,
      look: piece.look,
    });
  }
  const packedPositions = Float32Array.from(positions);
  const packedIndices = Uint32Array.from(indices);
  const destination = path.resolve(root, outputFile);
  writeFileSync(destination, pack(packedPositions, packedIndices));
  const report = {
    reused: "scripts/z20-floor-flare.ts overlapping quarter-circle loft",
    parameters: "floorTop 0, drop 0.2–2.2 ft, radius clamp(drop * 0.7, 0.22, 1.25), 5 stations, upper-face horizontal normal",
    floor: "F5a top cells at 2 ft. Bases outside the slab are counted and skipped.",
    parts,
    faces: packedIndices.length / 3,
    seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
  };
  writeFileSync(destination.replace(/\.bin$/, ".json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
