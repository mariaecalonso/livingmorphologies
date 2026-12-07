/**
 * Additional south workspace and private-lobby cuts.
 * S2g-clean-openings and S2g-sw-b2 locate the openings. The current
 * void-clean meshes are the bodies. The cutter is the D01 smooth subtractor.
 *
 *   npx tsx scripts/south-reference-cuts.ts
 *   npx tsx scripts/south-reference-cuts.ts --cut
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";

const BOUNDS = { minX: -50, minY: -1, minZ: -586, maxX: 220, maxY: 40, maxZ: -400 };
const VOXEL = 1.5;
const BLEND = 2.75;
const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-south";
const CLEAN = "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean";
const BASE = "data/interpretation/reformed/studio-block/S2g-u01-b";
const CURRENT: Record<string, string> = {
  "01": `${CLEAN}/component-01-v03.obj`,
  "03": `${BASE}/component-03.obj`,
  "04": `${CLEAN}/component-04-v03.obj`,
  "05": `${CLEAN}/component-05-v04.obj`,
  "06": `${CLEAN}/component-06-v01.obj`,
  "07": `${CLEAN}/component-07-v01.obj`,
};
const REFERENCES = [
  "data/interpretation/reformed/studio-block/S2g-clean-openings/component-01.obj",
  "data/interpretation/reformed/studio-block/S2g-sw-b2/component-01.obj",
];

type Mesh = { id: string; positions: Float32Array; indices: Uint32Array };

function readObj(file: string, id: string): Mesh {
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
  return { id, positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function near(field: Float32Array, index: number, nx: number, ny: number, nz: number, axis: "x" | "z") {
  const x = index % nx;
  const y = Math.floor(index / nx) % ny;
  const z = Math.floor(index / (nx * ny));
  const step = axis === "x" ? 1 : nx * ny;
  const limit = Math.ceil(16 / VOXEL);
  let left = false;
  let right = false;
  for (let offset = 1; offset <= limit; offset += 1) {
    const a = index - step * offset;
    const b = index + step * offset;
    if (axis === "x") {
      if (x - offset >= 0 && field[a] > 0) left = true;
      if (x + offset < nx && field[b] > 0) right = true;
    } else {
      if (z - offset >= 0 && field[a] > 0) left = true;
      if (z + offset < nz && field[b] > 0) right = true;
    }
    if (left && right) return true;
  }
  return false;
}

async function main() {
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  const grid = gridFor(BOUNDS, VOXEL, 0);
  const current = new Uint8Array(grid.cells.length);
  const ownerOf = new Uint8Array(grid.cells.length);
  const ids = Object.keys(CURRENT);
  const meshes = new Map<string, Mesh>();
  ids.forEach((id, index) => {
    const mesh = readObj(CURRENT[id], id);
    meshes.set(id, mesh);
    const solid = gridFor(BOUNDS, VOXEL, 0);
    rasterizeSolids(solid, [mesh]);
    for (let cell = 0; cell < solid.cells.length; cell += 1) {
      if (!solid.cells[cell]) continue;
      current[cell] = 1;
      if (!ownerOf[cell]) ownerOf[cell] = index + 1;
    }
  });
  console.log(`current south, ${elapsed()} s`);
  const open = new Uint8Array(grid.cells.length);
  for (const file of REFERENCES) {
    const mesh = readObj(file, "reference");
    const solid = gridFor(BOUNDS, VOXEL, 0);
    rasterizeSolids(solid, [mesh]);
    const distance = signedDistance(solid.cells, solid.nx, solid.ny, solid.nz, solid.voxel);
    for (let index = 0; index < distance.length; index += 1) {
      if (distance[index] > -1 || distance[index] < -14 || !current[index]) continue;
      const x = index % grid.nx;
      const y = Math.floor(index / grid.nx) % grid.ny;
      const z = Math.floor(index / (grid.nx * grid.ny));
      let under = false;
      for (let above = y + 1; above < grid.ny && (above - y) * VOXEL < 28; above += 1) {
        if (distance[x + grid.nx * (above + grid.ny * z)] > 0) {
          under = true;
          break;
        }
      }
      if (under || near(distance, index, grid.nx, grid.ny, grid.nz, "x") || near(distance, index, grid.nx, grid.ny, grid.nz, "z")) open[index] = 1;
    }
    console.log(`referenced ${path.basename(path.dirname(file))}, ${elapsed()} s`);
  }
  const seen = new Uint8Array(open.length);
  const queue = new Int32Array(open.length);
  const regions: { id: string; volume: number; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number; owners: string[] }[] = [];
  for (let start = 0; start < open.length; start += 1) {
    if (!open[start] || seen[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let cells = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const owners = new Set<string>();
    while (head < tail) {
      const index = queue[head++];
      cells += 1;
      const x = index % grid.nx;
      const y = Math.floor(index / grid.nx) % grid.ny;
      const z = Math.floor(index / (grid.nx * grid.ny));
      minX = Math.min(minX, grid.originX + (x + 0.5) * VOXEL);
      maxX = Math.max(maxX, grid.originX + (x + 0.5) * VOXEL);
      minY = Math.min(minY, grid.originY + (y + 0.5) * VOXEL);
      maxY = Math.max(maxY, grid.originY + (y + 0.5) * VOXEL);
      minZ = Math.min(minZ, grid.originZ + (z + 0.5) * VOXEL);
      maxZ = Math.max(maxZ, grid.originZ + (z + 0.5) * VOXEL);
      if (ownerOf[index]) owners.add(ids[ownerOf[index] - 1]);
      for (const next of [index - 1, index + 1, index - grid.nx, index + grid.nx, index - grid.nx * grid.ny, index + grid.nx * grid.ny]) {
        if (next < 0 || next >= open.length || !open[next] || seen[next]) continue;
        if (Math.abs((next % grid.nx) - x) > 1) continue;
        seen[next] = 1;
        queue[tail++] = next;
      }
    }
    const volume = cells * VOXEL ** 3;
    const span = Math.max(maxX - minX, maxZ - minZ);
    if (volume < 700 || span > 90 || maxY - minY < 6) continue;
    regions.push({
      id: `S${String(regions.length + 1).padStart(2, "0")}`,
      volume: Math.round(volume),
      minX: Math.round(minX), minY: Math.round(minY), minZ: Math.round(minZ),
      maxX: Math.round(maxX), maxY: Math.round(maxY), maxZ: Math.round(maxZ),
      owners: [...owners],
    });
  }
  regions.sort((a, b) => b.volume - a.volume);
  for (const region of regions.slice(0, 16)) {
    console.log(`${region.id} ${region.volume} cu ft  ${region.maxX - region.minX}x${region.maxY - region.minY}x${region.maxZ - region.minZ}  ${region.owners.join(",")}  (${region.minX},${region.minZ})`);
  }
  console.log(`south regions ${regions.length}, ${elapsed()} s`);
  if (!process.argv.includes("--cut")) return;
  const references = REFERENCES.map((file) => readObj(file, "reference"));
  await cut(regions.slice(0, 8), meshes, references, elapsed);
}

async function cut(regions: { id: string; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number; owners: string[] }[], meshes: Map<string, Mesh>, references: Mesh[], elapsed: () => string) {
  const wasm = await loadBooleanKernel();
  mkdirSync(OUT, { recursive: true });
  const saved = new Map<string, number>();
  for (const region of regions) {
    const bounds = {
      minX: region.minX - 4, minY: Math.max(-0.4, region.minY - 2), minZ: region.minZ - 4,
      maxX: region.maxX + 4, maxY: region.maxY + 4, maxZ: region.maxZ + 4,
    };
    const voxel = 0.45;
    const local = gridFor(bounds, voxel, 0);
    if (local.cells.length > 8_000_000) {
      console.log(`${region.id} SKIP grid`);
      continue;
    }
    const owners = region.owners.filter((id) => meshes.has(id));
    const referenceSolid = gridFor(bounds, voxel, 0);
    rasterizeSolids(referenceSolid, references);
    const referenceDistance = signedDistance(referenceSolid.cells, referenceSolid.nx, referenceSolid.ny, referenceSolid.nz, referenceSolid.voxel);
    local.cells.fill(0);
    for (const id of owners) rasterizeSolids(local, [meshes.get(id)!]);
    const wall = signedDistance(local.cells, local.nx, local.ny, local.nz, local.voxel);
    const removal = new Uint8Array(local.cells.length);
    for (let index = 0; index < wall.length; index += 1) {
      const worldY = local.originY + ((Math.floor(index / local.nx) % local.ny) + 0.5) * voxel;
      if (worldY < -0.15 || wall[index] < 0.15) continue;
      if (referenceDistance[index] < -1 && referenceDistance[index] > -14) removal[index] = 1;
    }
    let removed = 0;
    for (const cell of removal) removed += cell;
    if (removed < 80) {
      console.log(`${region.id} SKIP thin`);
      continue;
    }
    const opening = signedDistance(removal, local.nx, local.ny, local.nz, local.voxel);
    const carved = wall.slice();
    const weight = new Float32Array(wall.length);
    for (let index = 0; index < wall.length; index += 1) {
      const influence = opening[index] > -0.5 ? 1 : Math.max(0, 1 - (-opening[index] - 0.5) / 4);
      weight[index] = influence;
      if (influence <= 0) continue;
      const outside = -opening[index];
      const blendSpan = Math.max(BLEND - Math.abs(wall[index] - outside), 0) / BLEND;
      const opened = Math.min(wall[index], outside) - blendSpan * blendSpan * BLEND * 0.25;
      carved[index] = wall[index] * (1 - influence) + opened * influence;
    }
    blurField(carved, local.nx, local.ny, local.nz, local.voxel, 1.25);
    const cutterMask = new Uint8Array(wall.length);
    for (let index = 0; index < wall.length; index += 1) {
      const mixed = weight[index] > 0.2 ? wall[index] * (1 - weight[index]) + carved[index] * weight[index] : wall[index];
      if (weight[index] > 0.55 && wall[index] > 0.15 && mixed < -0.05) cutterMask[index] = 1;
    }
    const field = signedDistance(cutterMask, local.nx, local.ny, local.nz, local.voxel);
    blurField(field, local.nx, local.ny, local.nz, local.voxel, 0.55);
    const extracted = await extractSurface({
      values: field, originX: local.originX, originY: local.originY, originZ: local.originZ,
      voxel, nx: local.nx, ny: local.ny, nz: local.nz,
    }, 80_000);
    if (extracted.status !== "manifold" || extracted.faces === 0) {
      console.log(`${region.id} REJECT extract ${extracted.status}`);
      continue;
    }
    for (const id of owners) {
      const mesh = meshes.get(id)!;
      const body = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
      const cutter = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: extracted.mesh.positions, triVerts: extracted.mesh.indices }));
      if (body.status() !== "NoError" || cutter.status() !== "NoError") {
        body.delete();
        cutter.delete();
        continue;
      }
      const joined = body.subtract(cutter);
      body.delete();
      cutter.delete();
      if (joined.status() !== "NoError") {
        joined.delete();
        console.log(`${region.id} REJECT ${id}`);
        continue;
      }
      const stitched = joined.getMesh();
      joined.delete();
      const stride = stitched.numProp || 3;
      const count = stitched.vertProperties.length / stride;
      const positions = new Float32Array(count * 3);
      for (let index = 0; index < count; index += 1) {
        positions[index * 3] = stitched.vertProperties[index * stride];
        positions[index * 3 + 1] = stitched.vertProperties[index * stride + 1];
        positions[index * 3 + 2] = stitched.vertProperties[index * stride + 2];
      }
      if (stitched.triVerts.length / 3 === mesh.indices.length / 3) continue;
      const next = { id, positions, indices: Uint32Array.from(stitched.triVerts) };
      meshes.set(id, next);
      const version = (saved.get(id) ?? 0) + 1;
      saved.set(id, version);
      await writeObj(path.join(OUT, `component-${id}-s${String(version).padStart(2, "0")}.obj`), { positions, normals: new Float32Array(), indices: next.indices, triangles: next.indices.length / 3 });
      console.log(`${region.id} ${id} s${version} faces ${next.indices.length / 3} cutter ${extracted.faces} ${elapsed()} s`);
    }
  }
  console.log(`DONE ${[...saved.entries()].map(([id, version]) => `${id}-s${version}`).join(" ")}`);
}

main();
