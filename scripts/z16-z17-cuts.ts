/**
 * Cut original air still filled in z17--2g, z16--1q, and z16--1r.
 * The posed clusters locate the air. The loaded studio meshes are the bodies.
 * The cutter is the D01 smooth subtractor. The U01 loft is left closed.
 *
 *   npx tsx scripts/z16-z17-cuts.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";
import { readClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh, type PlacedCluster } from "@/lib/skill5/placed-cluster";

const IDS = ["occ-z17--2g", "occ-z16--1q", "occ-z16--1r"];
const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-z16";
const U01 = { minX: 50, maxX: 62, minY: -1, maxY: 14, minZ: -452, maxZ: -444 };
const MANIFEST = "data/interpretation/presentation/a07-consolidation.json";
const VOXEL = 1.5;
const SKIN = 2.5;
const REACH = 14;
const BLEND = 2.75;

type Mesh = { id: string; positions: Float32Array; indices: Uint32Array };
type Region = {
  id: string;
  volume: number;
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
  owners: string[];
  clusters: string;
};

function unpack(value: string, kind: "f32" | "u32") {
  const bytes = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return kind === "f32" ? new Float32Array(copy) : new Uint32Array(copy);
}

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

function loadPosed(record: PlacedCluster): Mesh {
  const file = finalClusterMeshPath(record.programId, record.finishedClusterId);
  const body = JSON.parse(readFileSync(file, "utf8")) as { mesh: { positions: string; indices: string } };
  return {
    id: record.occupancyId,
    positions: poseFinishedMesh(unpack(body.mesh.positions, "f32") as Float32Array, record.transform),
    indices: unpack(body.mesh.indices, "u32") as Uint32Array,
  };
}

function flanked(field: Float32Array, index: number, nx: number, ny: number, nz: number, axis: "x" | "z", voxel: number) {
  const x = index % nx;
  const z = Math.floor(index / (nx * ny));
  const step = axis === "x" ? 1 : nx * ny;
  const limit = Math.ceil(REACH / voxel);
  let left = false;
  let right = false;
  for (let offset = 1; offset <= limit; offset += 1) {
    const before = index - step * offset;
    const after = index + step * offset;
    if (axis === "x") {
      if (x - offset >= 0 && field[before] > 0) left = true;
      if (x + offset < nx && field[after] > 0) right = true;
    } else {
      if (z - offset >= 0 && field[before] > 0) left = true;
      if (z + offset < nz && field[after] > 0) right = true;
    }
    if (left && right) return true;
  }
  return false;
}

function airPocket(field: Float32Array, index: number, nx: number, ny: number, nz: number, originX: number, originY: number, originZ: number, voxel: number) {
  const distance = field[index];
  if (distance > -SKIN || distance < -REACH) return false;
  const x = index % nx;
  const y = Math.floor(index / nx) % ny;
  const z = Math.floor(index / (nx * ny));
  const worldX = originX + (x + 0.5) * voxel;
  const worldY = originY + (y + 0.5) * voxel;
  const worldZ = originZ + (z + 0.5) * voxel;
  if (worldX >= U01.minX && worldX <= U01.maxX && worldY >= U01.minY && worldY <= U01.maxY && worldZ >= U01.minZ && worldZ <= U01.maxZ) return false;
  if (worldY < -0.15) return false;
  for (let above = y + 1; above < ny && (above - y) * voxel <= 24; above += 1) {
    if (field[x + nx * (above + ny * Math.floor(index / (nx * ny)))] > 0) return true;
  }
  return flanked(field, index, nx, ny, nz, "x", voxel) || flanked(field, index, nx, ny, nz, "z", voxel);
}

async function main() {
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  const assembly = readClusterAssembly("A07");
  if (!assembly) throw new Error("A07 is missing");
  const wanted = new Set(IDS);
  const posed = assembly.occupancy.filter((record) => wanted.has(record.occupancyId)).map(loadPosed);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const mesh of posed) {
    let aX = Infinity, aY = Infinity, aZ = Infinity, bX = -Infinity, bY = -Infinity, bZ = -Infinity;
    for (let index = 0; index < mesh.positions.length; index += 3) {
      aX = Math.min(aX, mesh.positions[index]); bX = Math.max(bX, mesh.positions[index]);
      aY = Math.min(aY, mesh.positions[index + 1]); bY = Math.max(bY, mesh.positions[index + 1]);
      aZ = Math.min(aZ, mesh.positions[index + 2]); bZ = Math.max(bZ, mesh.positions[index + 2]);
    }
    console.log(`${mesh.id}  x ${aX.toFixed(0)}..${bX.toFixed(0)}  y ${aY.toFixed(0)}..${bY.toFixed(0)}  z ${aZ.toFixed(0)}..${bZ.toFixed(0)}`);
    for (let index = 0; index < mesh.positions.length; index += 3) {
      minX = Math.min(minX, mesh.positions[index]);
      maxX = Math.max(maxX, mesh.positions[index]);
      minY = Math.min(minY, mesh.positions[index + 1]);
      maxY = Math.max(maxY, mesh.positions[index + 1]);
      minZ = Math.min(minZ, mesh.positions[index + 2]);
      maxZ = Math.max(maxZ, mesh.positions[index + 2]);
    }
  }
  const bounds = {
    minX: minX - REACH, minY: Math.max(-1, minY - 2), minZ: minZ - REACH,
    maxX: maxX + REACH, maxY: maxY + 4, maxZ: maxZ + REACH,
  };
  const grid = gridFor(bounds, VOXEL, 0);
  const distances = posed.map((mesh) => {
    const solid = gridFor(bounds, VOXEL, 0);
    rasterizeSolids(solid, [mesh]);
    return signedDistance(solid.cells, solid.nx, solid.ny, solid.nz, solid.voxel);
  });
  const original = new Float32Array(grid.cells.length);
  for (let index = 0; index < original.length; index += 1) original[index] = Math.max(...distances.map((field) => field[index]));
  const manifestNow = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; files: string[] }[] };
  const studioFiles = manifestNow.parts.find((part) => part.id === "studio")?.files ?? [];
  const CURRENT: Record<string, string> = {};
  for (const file of studioFiles) {
    const match = file.match(/component-(\d+)/);
    if (match) CURRENT[match[1]] = file;
  }
  const ids = Object.keys(CURRENT);
  const meshes = new Map<string, Mesh>();
  const ownerOf = new Uint8Array(grid.cells.length);
  const current = new Uint8Array(grid.cells.length);
  ids.forEach((id, index) => {
    const mesh = readObj(CURRENT[id], id);
    meshes.set(id, mesh);
    const solid = gridFor(bounds, VOXEL, 0);
    rasterizeSolids(solid, [mesh]);
    for (let cell = 0; cell < solid.cells.length; cell += 1) {
      if (!solid.cells[cell]) continue;
      current[cell] = 1;
      if (!ownerOf[cell]) ownerOf[cell] = index + 1;
    }
  });
  const open = new Uint8Array(grid.cells.length);
  for (let index = 0; index < open.length; index += 1) {
    if (current[index] && airPocket(original, index, grid.nx, grid.ny, grid.nz, grid.originX, grid.originY, grid.originZ, VOXEL)) open[index] = 1;
  }
  const seen = new Uint8Array(open.length);
  const queue = new Int32Array(open.length);
  const regions: Region[] = [];
  for (let start = 0; start < open.length; start += 1) {
    if (!open[start] || seen[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let cells = 0;
    let boxMinX = Infinity, boxMinY = Infinity, boxMinZ = Infinity, boxMaxX = -Infinity, boxMaxY = -Infinity, boxMaxZ = -Infinity;
    const owners = new Set<string>();
    const tally = new Map<string, number>();
    while (head < tail) {
      const index = queue[head++];
      cells += 1;
      const x = index % grid.nx;
      const y = Math.floor(index / grid.nx) % grid.ny;
      const z = Math.floor(index / (grid.nx * grid.ny));
      boxMinX = Math.min(boxMinX, grid.originX + (x + 0.5) * VOXEL);
      boxMaxX = Math.max(boxMaxX, grid.originX + (x + 0.5) * VOXEL);
      boxMinY = Math.min(boxMinY, grid.originY + (y + 0.5) * VOXEL);
      boxMaxY = Math.max(boxMaxY, grid.originY + (y + 0.5) * VOXEL);
      boxMinZ = Math.min(boxMinZ, grid.originZ + (z + 0.5) * VOXEL);
      boxMaxZ = Math.max(boxMaxZ, grid.originZ + (z + 0.5) * VOXEL);
      if (ownerOf[index]) owners.add(ids[ownerOf[index] - 1]);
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
    const span = Math.max(boxMaxX - boxMinX, boxMaxZ - boxMinZ);
    if (volume < 120 || boxMaxY - boxMinY < 5 || span > 90) continue;
    regions.push({
      id: `L${String(regions.length + 1).padStart(2, "0")}`,
      volume: Math.round(volume),
      minX: boxMinX, minY: boxMinY, minZ: boxMinZ, maxX: boxMaxX, maxY: boxMaxY, maxZ: boxMaxZ,
      owners: [...owners],
      clusters: [...tally.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id.replace("occ-", "")).join(", "),
    });
  }
  regions.sort((a, b) => b.volume - a.volume);
  for (const region of regions) {
    console.log(`${region.id} ${region.volume} cu ft  ${region.owners.join(",")}  ${region.clusters}  (${Math.round(region.minX)}, ${Math.round(region.minZ)})`);
  }
  console.log(`found ${regions.length}, ${elapsed()} s`);
  await cut(regions, meshes, posed, elapsed);
}

async function cut(regions: Region[], meshes: Map<string, Mesh>, posed: Mesh[], elapsed: () => string) {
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
    const distances = posed.map((mesh) => {
      const solid = gridFor(bounds, voxel, 0);
      rasterizeSolids(solid, [mesh]);
      return signedDistance(solid.cells, solid.nx, solid.ny, solid.nz, solid.voxel);
    });
    const original = new Float32Array(local.cells.length);
    for (let index = 0; index < original.length; index += 1) original[index] = Math.max(...distances.map((field) => field[index]));
    local.cells.fill(0);
    for (const id of region.owners) rasterizeSolids(local, [meshes.get(id)!]);
    const wall = signedDistance(local.cells, local.nx, local.ny, local.nz, local.voxel);
    const removal = new Uint8Array(local.cells.length);
    for (let index = 0; index < wall.length; index += 1) {
      const worldY = local.originY + ((Math.floor(index / local.nx) % local.ny) + 0.5) * voxel;
      if (worldY < -0.15 || wall[index] < 0.15) continue;
      if (airPocket(original, index, local.nx, local.ny, local.nz, local.originX, local.originY, local.originZ, voxel)) removal[index] = 1;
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
    for (const id of region.owners) {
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
      const file = path.join(OUT, `component-${id}-l${String(version).padStart(2, "0")}.obj`);
      writeObj(file, { positions, normals: new Float32Array(), indices: next.indices, triangles: next.indices.length / 3 });
      console.log(`${region.id} ${id} l${version} faces ${next.indices.length / 3} cutter ${extracted.faces} ${elapsed()} s`);
    }
  }
  if (saved.size === 0) {
    console.log("DONE none");
    return;
  }
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; stage?: string; source?: string; files: string[] }[] };
  const studio = manifest.parts.find((part) => part.id === "studio");
  if (!studio) throw new Error("studio part missing");
  for (const [id, version] of saved) {
    const file = `${OUT}/component-${id}-l${String(version).padStart(2, "0")}.obj`;
    const index = studio.files.findIndex((item) => item.includes(`component-${id}`));
    if (index < 0) throw new Error(`manifest has no component ${id}`);
    studio.files[index] = file.replaceAll("\\", "/");
  }
  studio.stage = "S2g-u01-b-void-z16";
  studio.source = OUT;
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`DONE ${[...saved.entries()].map(([id, version]) => `${id}-l${version}`).join(" ")}`);
}

main();
