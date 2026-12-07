/**
 * Replace fragmented openings with one smooth void, then fillet the walls onto the floor.
 *
 *   npx tsx scripts/finish-architecture.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";

const BASE = "data/interpretation/reformed/studio-block/S2g-u01-b";
const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-finish";
const MANIFEST = "data/interpretation/presentation/a07-consolidation.json";
const FLOOR_BIN = "data/interpretation/presentation/cache/floor-finish-4.bin";

const CURRENT: Record<string, string> = {
  "01": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-01-c01.obj",
  "03": "data/interpretation/reformed/studio-block/S2g-u01-b/component-03.obj",
  "04": "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge/component-04-m01.obj",
  "05": "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge/component-05-m01.obj",
  "06": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-06-c01.obj",
  "07": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-07-c01.obj",
  "08": "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge/component-08-m02.obj",
  "09": "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge/component-09-m03.obj",
  "10": "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge/component-10-m01.obj",
};

type Box = { id: string; owners: string[]; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
type Mesh = { positions: Float32Array; indices: Uint32Array };

const BOXES: Box[] = [
  { id: "V03", owners: ["08", "09", "10"], minX: 70, minY: 1, minZ: -270, maxX: 154, maxY: 32, maxZ: -180 },
  { id: "V07", owners: ["08", "09", "10"], minX: -4, minY: 1, minZ: -274, maxX: 88, maxY: 32, maxZ: -198 },
  { id: "V10", owners: ["04", "07", "08"], minX: 94, minY: 1, minZ: -334, maxX: 162, maxY: 32, maxZ: -266 },
  { id: "V16", owners: ["09"], minX: -20, minY: 1, minZ: -264, maxX: 42, maxY: 32, maxZ: -200 },
  { id: "V05", owners: ["05"], minX: 136, minY: 1, minZ: -544, maxX: 212, maxY: 36, maxZ: -460 },
  { id: "S01", owners: ["01", "05"], minX: 0, minY: 1, minZ: -555, maxX: 65, maxY: 16, maxZ: -510 },
  { id: "S04", owners: ["01"], minX: 12, minY: 1, minZ: -482, maxX: 56, maxY: 14, maxZ: -452 },
  { id: "L01", owners: ["01"], minX: -41, minY: 1, minZ: -578, maxX: 6, maxY: 18, maxZ: -547 },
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

function fromManifold(stitched: { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array }): Mesh {
  const stride = stitched.numProp || 3;
  const count = stitched.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = stitched.vertProperties[index * stride];
    positions[index * 3 + 1] = stitched.vertProperties[index * stride + 1];
    positions[index * 3 + 2] = stitched.vertProperties[index * stride + 2];
  }
  return { positions, indices: Uint32Array.from(stitched.triVerts) };
}

function airBelow(mask: Uint8Array, index: number, nx: number, ny: number, voxel: number) {
  const x = index % nx;
  const y = Math.floor(index / nx) % ny;
  const z = Math.floor(index / (nx * ny));
  const limit = Math.ceil(8 / voxel);
  for (let drop = 1; drop <= limit && y - drop >= 0; drop += 1) {
    if (mask[x + nx * (y - drop + ny * z)]) return true;
  }
  return false;
}

function bridge(x: number, y: number, z: number) {
  return x > 48 && x < 64 && y < 16 && z > -454 && z < -442;
}

function publishStudio(id: string, file: string) {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as {
    floor: { file: string; source: string };
    parts: { id: string; stage?: string; source?: string; files: string[] }[];
    cache: { id: string; cache: string; source: string }[];
  };
  const studio = manifest.parts.find((part) => part.id === "studio");
  if (!studio) throw new Error("studio part missing");
  const index = studio.files.findIndex((item) => item.includes(`component-${id}`));
  if (index < 0) throw new Error(`manifest has no component ${id}`);
  studio.files[index] = file;
  studio.stage = "S2g-u01-b-void-finish";
  studio.source = OUT;
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
}

function publishFloor(file: string) {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as {
    floor: { file: string; source: string };
    cache: { id: string; cache: string; source: string }[];
  };
  manifest.floor.file = file;
  manifest.floor.source = file;
  const cache = manifest.cache.find((item) => item.id === "floor");
  if (cache) {
    cache.cache = file;
    cache.source = file;
  }
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
}

async function carve(meshes: Map<string, Mesh>, baselines: Map<string, Mesh>, notes: string[]) {
  const wasm = await loadBooleanKernel();
  for (const box of BOXES) {
    const voxel = 0.8;
    const bounds = {
      minX: box.minX - 3, minY: 0, minZ: box.minZ - 3,
      maxX: box.maxX + 3, maxY: box.maxY + 3, maxZ: box.maxZ + 3,
    };
    for (const id of box.owners) {
      const baseGrid = gridFor(bounds, voxel, 0);
      const currentGrid = gridFor(bounds, voxel, 0);
      if (baseGrid.cells.length > 6_000_000) {
        notes.push(`${box.id} ${id} SKIP grid`);
        continue;
      }
      rasterizeSolids(baseGrid, [baselines.get(id)!]);
      rasterizeSolids(currentGrid, [meshes.get(id)!]);
      const opening = new Uint8Array(baseGrid.cells.length);
      let openCells = 0;
      for (let index = 0; index < opening.length; index += 1) {
        if (!baseGrid.cells[index] || currentGrid.cells[index]) continue;
        const x = index % baseGrid.nx;
        const y = Math.floor(index / baseGrid.nx) % baseGrid.ny;
        const z = Math.floor(index / (baseGrid.nx * baseGrid.ny));
        const worldX = baseGrid.originX + (x + 0.5) * voxel;
        const worldY = baseGrid.originY + (y + 0.5) * voxel;
        const worldZ = baseGrid.originZ + (z + 0.5) * voxel;
        if (worldY < box.minY || worldX < box.minX || worldX > box.maxX || worldZ < box.minZ || worldZ > box.maxZ || worldY > box.maxY) continue;
        opening[index] = 1;
        openCells += 1;
      }
      if (openCells < 40) continue;
      const wall = signedDistance(currentGrid.cells, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
      const field = signedDistance(opening, baseGrid.nx, baseGrid.ny, baseGrid.nz, voxel);
      blurField(field, baseGrid.nx, baseGrid.ny, baseGrid.nz, voxel, 3.25);
      let removed = 0;
      for (let index = 0; index < wall.length; index += 1) {
        const x = index % baseGrid.nx;
        const y = Math.floor(index / baseGrid.nx) % baseGrid.ny;
        const z = Math.floor(index / (baseGrid.nx * baseGrid.ny));
        const worldX = baseGrid.originX + (x + 0.5) * voxel;
        const worldY = baseGrid.originY + (y + 0.5) * voxel;
        const worldZ = baseGrid.originZ + (z + 0.5) * voxel;
        const keepSolid = worldY < 0.8 || bridge(worldX, worldY, worldZ) || wall[index] > 2.4;
        if (keepSolid) field[index] = Math.min(field[index], -1);
        else if (wall[index] > 0.12 && wall[index] < 1.7 && field[index] > -1.5) field[index] = Math.max(field[index], 0.45);
        if (field[index] > 0 && wall[index] > 0.12 && !keepSolid) removed += 1;
      }
      const openVolume = openCells * voxel ** 3;
      const cutVolume = removed * voxel ** 3;
      if (removed < 30) {
        notes.push(`${box.id} ${id} KEEP cut ${cutVolume.toFixed(0)} open ${openVolume.toFixed(0)}`);
        continue;
      }
      const extracted = await extractSurface({
        values: field, originX: baseGrid.originX, originY: baseGrid.originY, originZ: baseGrid.originZ,
        voxel, nx: baseGrid.nx, ny: baseGrid.ny, nz: baseGrid.nz,
      }, 40_000);
      if (extracted.status !== "manifold" || extracted.faces === 0) {
        notes.push(`${box.id} ${id} KEEP extract`);
        continue;
      }
      const mesh = meshes.get(id)!;
      const body = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
      const cutter = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: extracted.mesh.positions, triVerts: extracted.mesh.indices }));
      if (body.status() !== "NoError" || cutter.status() !== "NoError") {
        body.delete();
        cutter.delete();
        notes.push(`${box.id} ${id} KEEP kernel`);
        continue;
      }
      const before = Math.abs(body.volume());
      const joined = body.subtract(cutter);
      body.delete();
      cutter.delete();
      if (joined.status() !== "NoError" || Math.abs(joined.volume()) > before * 1.02) {
        joined.delete();
        notes.push(`${box.id} ${id} KEEP subtract`);
        continue;
      }
      meshes.set(id, fromManifold(joined.getMesh()));
      joined.delete();
      notes.push(`${box.id} ${id} OPEN cut ${cutVolume.toFixed(0)} open ${openVolume.toFixed(0)}`);
    }
    console.log(`${box.id} done`);
  }
}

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

function pack(positions: Float32Array, indices: Uint32Array) {
  const out = Buffer.alloc(8 + positions.byteLength + indices.byteLength);
  out.writeUInt32LE(positions.length / 3, 0);
  out.writeUInt32LE(indices.length, 4);
  Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).copy(out, 8);
  Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).copy(out, 8 + positions.byteLength);
  return out;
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
    if (y <= 0.15 || y > 10) continue;
    const key = `${Math.floor(positions[vertex] / 2)}:${Math.floor(positions[vertex + 2] / 2)}`;
    const prior = columnMin.get(key);
    if (prior === undefined || y < prior) columnMin.set(key, y);
  }
  const out: number[] = [];
  const outIndex: number[] = [];
  let used = 0;
  const stations = 5;
  for (const edge of edges.values()) {
    if (edge.faces.length !== 2) continue;
    const [first, second] = edge.faces;
    const upper = centroidY[first] >= centroidY[second] ? first : second;
    const ay = positions[edge.a * 3 + 1];
    const by = positions[edge.b * 3 + 1];
    const midY = (ay + by) / 2;
    const ax = (positions[edge.a * 3] + positions[edge.b * 3]) / 2;
    const az = (positions[edge.a * 3 + 2] + positions[edge.b * 3 + 2]) / 2;
    const ix = Math.floor(ax / 2);
    const iz = Math.floor(az / 2);
    let low = Infinity;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        const value = columnMin.get(`${ix + dx}:${iz + dz}`);
        if (value !== undefined && value < low) low = value;
      }
    }
    if (!Number.isFinite(low) || midY > low + 0.7 || ay > low + 1.1 || by > low + 1.1) continue;
    const drop = midY;
    if (drop < 0.15 || drop > 6) continue;
    const nx = normal[upper * 3];
    const nz = normal[upper * 3 + 2];
    const horizontal = Math.hypot(nx, nz);
    if (horizontal < 0.25 || !onFloor(ax, az)) continue;
    const radius = Math.min(2.4, Math.max(0.35, drop * 0.85));
    const ox = nx / horizontal;
    const oz = nz / horizontal;
    const base = out.length / 3;
    for (const vertex of [edge.a, edge.b]) {
      const x = positions[vertex * 3];
      const y = positions[vertex * 3 + 1];
      const z = positions[vertex * 3 + 2];
      for (let step = 0; step < stations; step += 1) {
        const theta = (step / (stations - 1)) * Math.PI / 2;
        out.push(x + ox * radius * (1 - Math.cos(theta)), y * (1 - Math.sin(theta)), z + oz * radius * (1 - Math.cos(theta)));
      }
    }
    for (let step = 0; step < stations - 1; step += 1) {
      const a0 = base + step;
      const b0 = base + stations + step;
      outIndex.push(a0, b0, b0 + 1, a0, b0 + 1, a0 + 1);
    }
    used += 1;
  }
  return { positions: Float32Array.from(out), indices: Uint32Array.from(outIndex), edges: used };
}

function finishFloor(meshes: Map<string, Mesh>) {
  const floor = readBin("data/interpretation/presentation/cache/floor.bin");
  const cell = 2;
  const covered = new Set<string>();
  for (let face = 0; face < floor.indices.length; face += 3) {
    const ys = [0, 1, 2].map((corner) => floor.positions[floor.indices[face + corner] * 3 + 1]);
    if ((ys[0] + ys[1] + ys[2]) / 3 < -0.4) continue;
    const xs = [0, 1, 2].map((corner) => floor.positions[floor.indices[face + corner] * 3]);
    const zs = [0, 1, 2].map((corner) => floor.positions[floor.indices[face + corner] * 3 + 2]);
    for (let ix = Math.floor(Math.min(...xs) / cell); ix <= Math.floor(Math.max(...xs) / cell); ix += 1) {
      for (let iz = Math.floor(Math.min(...zs) / cell); iz <= Math.floor(Math.max(...zs) / cell); iz += 1) covered.add(`${ix}:${iz}`);
    }
  }
  const low = new Map<string, number>();
  for (const mesh of meshes.values()) {
    const { positions } = mesh;
    for (let vertex = 1; vertex < positions.length; vertex += 3) {
      const y = positions[vertex];
      if (y < 0.2 || y > 10) continue;
      const key = `${Math.floor(positions[vertex - 1] / cell)}:${Math.floor(positions[vertex + 1] / cell)}`;
      const prior = low.get(key);
      if (prior === undefined || y < prior) low.set(key, y);
    }
  }
  const grown = new Set(low.keys());
  for (const key of low.keys()) {
    const [ix, iz] = key.split(":").map(Number);
    for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) grown.add(`${ix + dx}:${iz + dz}`);
  }
  const fill: number[] = [];
  const fillIndex: number[] = [];
  let added = 0;
  for (const key of grown) {
    if (covered.has(key)) continue;
    const [ix, iz] = key.split(":").map(Number);
    const x = ix * cell;
    const z = iz * cell;
    const base = fill.length / 3;
    fill.push(x, 0, z, x + cell, 0, z, x + cell, 0, z + cell, x, 0, z + cell);
    fillIndex.push(base, base + 1, base + 2, base, base + 2, base + 3);
    added += 1;
  }
  const skirt: number[] = [];
  const skirtIndex: number[] = [];
  let edges = 0;
  const stations = 5;
  const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const key of low.keys()) {
    const [ix, iz] = key.split(":").map(Number);
    const drop = low.get(key)!;
    if (drop < 0.2 || drop > 6) continue;
    const radius = Math.min(2.2, Math.max(0.4, drop * 0.85));
    for (const [dx, dz] of sides) {
      if (low.has(`${ix + dx}:${iz + dz}`)) continue;
      const outwardX = dx;
      const outwardZ = dz;
      const x0 = dx === 1 ? (ix + 1) * cell : dx === -1 ? ix * cell : ix * cell;
      const x1 = dx === 0 ? (ix + 1) * cell : x0;
      const z0 = dz === 1 ? (iz + 1) * cell : dz === -1 ? iz * cell : iz * cell;
      const z1 = dz === 0 ? (iz + 1) * cell : z0;
      const base = skirt.length / 3;
      for (const [x, z] of [[x0, z0], [x1, z1]]) {
        for (let step = 0; step < stations; step += 1) {
          const theta = (step / (stations - 1)) * Math.PI / 2;
          skirt.push(x + outwardX * radius * (1 - Math.cos(theta)), drop * (1 - Math.sin(theta)), z + outwardZ * radius * (1 - Math.cos(theta)));
        }
      }
      for (let step = 0; step < stations - 1; step += 1) {
        const a0 = base + step;
        const b0 = base + stations + step;
        skirtIndex.push(a0, b0, b0 + 1, a0, b0 + 1, a0 + 1);
      }
      edges += 1;
    }
  }
  const positions = [floor.positions, Float32Array.from(fill), Float32Array.from(skirt)];
  const indices = [floor.indices, Uint32Array.from(fillIndex), Uint32Array.from(skirtIndex)];
  let vertexBase = 0;
  const joinedPositions = new Float32Array(positions.reduce((sum, item) => sum + item.length, 0));
  const joinedIndices = new Uint32Array(indices.reduce((sum, item) => sum + item.length, 0));
  let positionCursor = 0;
  let indexCursor = 0;
  for (let part = 0; part < positions.length; part += 1) {
    joinedPositions.set(positions[part], positionCursor);
    const partIndices = indices[part];
    for (let index = 0; index < partIndices.length; index += 1) joinedIndices[indexCursor + index] = partIndices[index] + vertexBase;
    vertexBase += positions[part].length / 3;
    positionCursor += positions[part].length;
    indexCursor += partIndices.length;
  }
  writeFileSync(FLOOR_BIN, pack(joinedPositions, joinedIndices));
  publishFloor(FLOOR_BIN);
  return { added, edges };
}
async function main() {
  if (process.argv.includes("--floor")) {
    const meshes = new Map<string, Mesh>();
    for (const id of Object.keys(CURRENT)) meshes.set(id, readObj(`${OUT}/component-${id}-f03.obj`));
    const floor = finishFloor(meshes);
    console.log(`floor cells ${floor.added} skirt edges ${floor.edges}`);
    return;
  }
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  mkdirSync(OUT, { recursive: true });
  const meshes = new Map<string, Mesh>();
  const baselines = new Map<string, Mesh>();
  for (const id of Object.keys(CURRENT)) {
    meshes.set(id, readObj(CURRENT[id]));
    if (id !== "03" && id !== "06") baselines.set(id, readObj(path.join(BASE, `component-${id}.obj`)));
  }
  console.log(`loaded ${elapsed()} s`);
  const notes: string[] = [];
  await carve(meshes, baselines, notes);
  for (const id of meshes.keys()) {
    const mesh = meshes.get(id)!;
    const file = `${OUT}/component-${id}-f03.obj`;
    writeObj(path.join(file), { positions: mesh.positions, normals: new Float32Array(), indices: mesh.indices, triangles: mesh.indices.length / 3 });
    publishStudio(id, file);
  }
  console.log(`meshes ${elapsed()} s`);
  const floor = finishFloor(meshes);
  for (const note of notes) console.log(note);
  console.log(`floor cells ${floor.added} skirt edges ${floor.edges}`);
  console.log(`DONE ${elapsed()} s`);
}

main();
