/**
 * Find current studio solid that fills original z15 private-lobby air.
 * Analysis only. The four posed A07 clusters are the reference.
 *
 *   npx tsx scripts/z15-lobby-check.ts
 */
import { readFileSync } from "node:fs";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";
import { readClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh, type PlacedCluster } from "@/lib/skill5/placed-cluster";

const IDS = ["occ-z15--1", "occ-z15--1h", "occ-z15--3", "occ-z15--5"];
const CURRENT = [
  "data/interpretation/reformed/studio-block/S2g-u01-b-void-south/component-01-s03.obj",
  "data/interpretation/reformed/studio-block/S2g-u01-b-void-south/component-05-s03.obj",
  "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-04-v03.obj",
];
const VOXEL = 1.5;
const SKIN = 2.5;
const REACH = 14;

type Mesh = { id: string; positions: Float32Array; indices: Uint32Array };

function unpack(value: string, kind: "f32" | "u32") {
  const bytes = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return kind === "f32" ? new Float32Array(copy) : new Uint32Array(copy);
}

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
  return { id: file, positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function loadPosed(record: PlacedCluster): Mesh {
  const file = finalClusterMeshPath(record.programId, record.finishedClusterId);
  const body = JSON.parse(readFileSync(file, "utf8")) as { mesh: { positions: string; indices: string } };
  return {
    id: record.occupancyId,
    positions: poseFinishedMesh(unpack(body.mesh.positions, "f32") as Float32Array, record.transform),
    indices: unpack(body.mesh.indices, "u32") as Uint32Array,
  };
}

function boundsOf(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    maxX = Math.max(maxX, mesh.positions[index]);
    minY = Math.min(minY, mesh.positions[index + 1]);
    maxY = Math.max(maxY, mesh.positions[index + 1]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function flanked(field: Float32Array, index: number, nx: number, ny: number, nz: number, axis: "x" | "z") {
  const x = index % nx;
  const z = Math.floor(index / (nx * ny));
  const step = axis === "x" ? 1 : nx * ny;
  const limit = Math.ceil(REACH / VOXEL);
  let left = false;
  let right = false;
  for (let offset = 1; offset <= limit; offset += 1) {
    if (axis === "x") {
      if (x - offset >= 0 && field[index - step * offset] > 0) left = true;
      if (x + offset < nx && field[index + step * offset] > 0) right = true;
    } else if (z - offset >= 0 && field[index - step * offset] > 0) left = true;
    else if (z + offset < nz && field[index + step * offset] > 0) right = true;
    if (left && right) return true;
  }
  return false;
}

function main() {
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  const assembly = readClusterAssembly("A07");
  if (!assembly) throw new Error("A07 is missing");
  const wanted = new Set(IDS);
  const posed = assembly.occupancy.filter((record) => wanted.has(record.occupancyId)).map(loadPosed);
  if (posed.length !== IDS.length) throw new Error(`posed ${posed.length} of ${IDS.length}`);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const mesh of posed) {
    const box = boundsOf(mesh);
    console.log(`${mesh.id}  x ${box.minX.toFixed(0)}..${box.maxX.toFixed(0)}  y ${box.minY.toFixed(0)}..${box.maxY.toFixed(0)}  z ${box.minZ.toFixed(0)}..${box.maxZ.toFixed(0)}`);
    minX = Math.min(minX, box.minX); maxX = Math.max(maxX, box.maxX);
    minY = Math.min(minY, box.minY); maxY = Math.max(maxY, box.maxY);
    minZ = Math.min(minZ, box.minZ); maxZ = Math.max(maxZ, box.maxZ);
  }
  const bounds = {
    minX: minX - REACH, minY: Math.max(-1, minY - 2), minZ: minZ - REACH,
    maxX: maxX + REACH, maxY: maxY + 4, maxZ: maxZ + REACH,
  };
  const grid = gridFor(bounds, VOXEL, 0);
  console.log(`grid ${grid.nx}x${grid.ny}x${grid.nz}, ${elapsed()} s`);
  const distances = posed.map((mesh) => {
    const solid = gridFor(bounds, VOXEL, 0);
    rasterizeSolids(solid, [mesh]);
    return signedDistance(solid.cells, solid.nx, solid.ny, solid.nz, solid.voxel);
  });
  const original = new Float32Array(grid.cells.length);
  for (let index = 0; index < original.length; index += 1) {
    original[index] = Math.max(...distances.map((field) => field[index]));
  }
  const current = new Uint8Array(grid.cells.length);
  for (const file of CURRENT) {
    const solid = gridFor(bounds, VOXEL, 0);
    rasterizeSolids(solid, [readObj(file)]);
    for (let index = 0; index < solid.cells.length; index += 1) if (solid.cells[index]) current[index] = 1;
    console.log(`current ${file.split("/").at(-1)}, ${elapsed()} s`);
  }
  const open = new Uint8Array(grid.cells.length);
  for (let index = 0; index < open.length; index += 1) {
    const distance = original[index];
    if (!current[index] || distance > -SKIN || distance < -REACH) continue;
    const x = index % grid.nx;
    const y = Math.floor(index / grid.nx) % grid.ny;
    const z = Math.floor(index / (grid.nx * grid.ny));
    if (grid.originY + y * VOXEL < -0.15) continue;
    let under = false;
    for (let above = y + 1; above < grid.ny && (above - y) * VOXEL <= 24; above += 1) {
      if (original[x + grid.nx * (above + grid.ny * z)] > 0) {
        under = true;
        break;
      }
    }
    if (under || flanked(original, index, grid.nx, grid.ny, grid.nz, "x") || flanked(original, index, grid.nx, grid.ny, grid.nz, "z")) open[index] = 1;
  }
  const seen = new Uint8Array(open.length);
  const queue = new Int32Array(open.length);
  const regions: { volume: number; box: string; clusters: string; height: number }[] = [];
  for (let start = 0; start < open.length; start += 1) {
    if (!open[start] || seen[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let cells = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const tally = new Map<string, number>();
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
      let nearest = 0;
      for (let item = 1; item < distances.length; item += 1) if (distances[item][index] > distances[nearest][index]) nearest = item;
      tally.set(posed[nearest].id, (tally.get(posed[nearest].id) ?? 0) + 1);
      for (const next of [index - 1, index + 1, index - grid.nx, index + grid.nx, index - grid.nx * grid.ny, index + grid.nx * grid.ny]) {
        if (next < 0 || next >= open.length || !open[next] || seen[next]) continue;
        if (Math.abs((next % grid.nx) - x) > 1) continue;
        seen[next] = 1;
        queue[tail++] = next;
      }
    }
    const volume = cells * VOXEL ** 3;
    if (volume < 120 || maxY - minY < 5) continue;
    const clusters = [...tally.entries()].sort((a, b) => b[1] - a[1]).map(([id, count]) => `${id.replace("occ-", "")} ${Math.round(100 * count / cells)}%`).join(", ");
    regions.push({
      volume: Math.round(volume),
      height: Math.round(maxY - minY),
      box: `${Math.round(maxX - minX)} x ${Math.round(maxY - minY)} x ${Math.round(maxZ - minZ)} ft  at (${Math.round(minX)}, ${Math.round(minZ)})`,
      clusters,
    });
  }
  regions.sort((a, b) => b.volume - a.volume);
  for (const region of regions) console.log(`${region.volume} cu ft  h ${region.height}  ${region.box}  ${region.clusters}`);
  console.log(`regions ${regions.length}, ${elapsed()} s`);
}

main();
