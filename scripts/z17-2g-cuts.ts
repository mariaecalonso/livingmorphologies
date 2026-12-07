/**
 * Cut original negative space around occ-z17--2g.
 * The posed studio clusters locate the air. The current meshes are the bodies.
 * The cutter is the D01 smooth subtractor.
 *
 *   npx tsx scripts/z17-2g-cuts.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";
import { readClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh, type PlacedCluster } from "@/lib/skill5/placed-cluster";

const TARGET = "occ-z17--2g";
const STUDIO = [
  "occ-z15--1", "occ-z15--1h", "occ-z15--3", "occ-z15--5",
  "occ-z16--1q", "occ-z16--1r", "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1y", "occ-z16--1z",
  "occ-z17--26", "occ-z17--27", "occ-z17--29", "occ-z17--2b", "occ-z17--2c", "occ-z17--2e", "occ-z17--2f", "occ-z17--2g", "occ-z17--2h", "occ-z17--2i", "occ-z17--2j", "occ-z17--2k",
  "occ-z27--15", "occ-z27--16", "occ-z30--g", "occ-z30--i", "occ-z43--b", "occ-z43--i",
];
const CURRENT: Record<string, string> = {
  "01": "data/interpretation/reformed/studio-block/S2g-u01-b-void-z15/component-01-l03.obj",
  "03": "data/interpretation/reformed/studio-block/S2g-u01-b/component-03.obj",
  "04": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-04-v03.obj",
  "05": "data/interpretation/reformed/studio-block/S2g-u01-b-void-south/component-05-s03.obj",
  "06": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-06-v01.obj",
  "07": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-07-v01.obj",
  "08": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-08-v04.obj",
  "09": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-09-v03.obj",
  "10": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-10-v02.obj",
};
const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-z17-2g";
const MANIFEST = "data/interpretation/presentation/a07-consolidation.json";
const U01 = { minX: 50, maxX: 62, minY: 0, maxY: 14, minZ: -452, maxZ: -444 };
const VOXEL = 1.5;
const SKIN = 2.5;
const REACH = 16;
const BLEND = 2.75;

type Mesh = { id: string; positions: Float32Array; indices: Uint32Array };
type Region = {
  id: string;
  volume: number;
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
  owners: string[];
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

function loadPosed(record: PlacedCluster): Mesh | null {
  const file = finalClusterMeshPath(record.programId, record.finishedClusterId);
  try {
    const body = JSON.parse(readFileSync(file, "utf8")) as { mesh?: { positions?: string; indices?: string } };
    if (!body.mesh?.positions || !body.mesh.indices) return null;
    return {
      id: record.occupancyId,
      positions: poseFinishedMesh(unpack(body.mesh.positions, "f32") as Float32Array, record.transform),
      indices: unpack(body.mesh.indices, "u32") as Uint32Array,
    };
  } catch {
    return null;
  }
}

function boxOf(mesh: Mesh) {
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

function overlaps(a: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }, b: typeof a) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY && a.minZ <= b.maxZ && a.maxZ >= b.minZ;
}

function flanked(field: Float32Array, index: number, nx: number, ny: number, nz: number, axis: "x" | "z", voxel: number) {
  const x = index % nx;
  const z = Math.floor(index / (nx * ny));
  const step = axis === "x" ? 1 : nx * ny;
  const limit = Math.ceil(REACH / voxel);
  let left = false;
  let right = false;
  for (let offset = 1; offset <= limit; offset += 1) {
    if (axis === "x") {
      if (x - offset >= 0 && field[index - step * offset] > 0) left = true;
      if (x + offset < nx && field[index + step * offset] > 0) right = true;
    } else {
      if (z - offset >= 0 && field[index - step * offset] > 0) left = true;
      if (z + offset < nz && field[index + step * offset] > 0) right = true;
    }
    if (left && right) return true;
  }
  return false;
}

function pocket(subject: Float32Array, union: Float32Array, index: number, nx: number, ny: number, nz: number, originX: number, originY: number, originZ: number, voxel: number) {
  const near = subject[index];
  if (near > -SKIN || near < -REACH || union[index] > -SKIN) return false;
  const x = index % nx;
  const y = Math.floor(index / nx) % ny;
  const z = Math.floor(index / (nx * ny));
  const worldX = originX + (x + 0.5) * voxel;
  const worldY = originY + (y + 0.5) * voxel;
  const worldZ = originZ + (z + 0.5) * voxel;
  if (worldY < -0.15) return false;
  if (worldX > U01.minX && worldX < U01.maxX && worldY > U01.minY && worldY < U01.maxY && worldZ > U01.minZ && worldZ < U01.maxZ) return false;
  for (let above = y + 1; above < ny && (above - y) * voxel <= 28; above += 1) {
    if (subject[x + nx * (above + ny * z)] > 0) return true;
  }
  return flanked(union, index, nx, ny, nz, "x", voxel) || flanked(union, index, nx, ny, nz, "z", voxel);
}

async function main() {
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  const assembly = readClusterAssembly("A07");
  if (!assembly) throw new Error("A07 is missing");
  const wanted = new Set(STUDIO);
  const posed = assembly.occupancy.filter((record) => wanted.has(record.occupancyId)).map(loadPosed).filter((mesh): mesh is Mesh => mesh !== null);
  const subjectMesh = posed.find((mesh) => mesh.id === TARGET);
  if (!subjectMesh) throw new Error("z17--2g is missing");
  const subjectBox = boxOf(subjectMesh);
  console.log(`z17--2g  x ${subjectBox.minX.toFixed(0)}..${subjectBox.maxX.toFixed(0)}  y ${subjectBox.minY.toFixed(0)}..${subjectBox.maxY.toFixed(0)}  z ${subjectBox.minZ.toFixed(0)}..${subjectBox.maxZ.toFixed(0)}`);
  const bounds = {
    minX: subjectBox.minX - REACH, minY: Math.max(-1, subjectBox.minY - 2), minZ: subjectBox.minZ - REACH,
    maxX: subjectBox.maxX + REACH, maxY: subjectBox.maxY + 4, maxZ: subjectBox.maxZ + REACH,
  };
  const nearby = posed.filter((mesh) => mesh.id === TARGET || overlaps(boxOf(mesh), bounds));
  console.log(`nearby ${nearby.map((mesh) => mesh.id.replace("occ-", "")).join(", ")}`);
  const grid = gridFor(bounds, VOXEL, 0);
  const subjectSolid = gridFor(bounds, VOXEL, 0);
  rasterizeSolids(subjectSolid, [subjectMesh]);
  const subject = signedDistance(subjectSolid.cells, grid.nx, grid.ny, grid.nz, VOXEL);
  const unionSolid = gridFor(bounds, VOXEL, 0);
  rasterizeSolids(unionSolid, nearby);
  const union = signedDistance(unionSolid.cells, grid.nx, grid.ny, grid.nz, VOXEL);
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
    console.log(`current ${id}, ${elapsed()} s`);
  });
  const open = new Uint8Array(grid.cells.length);
  for (let index = 0; index < open.length; index += 1) {
    if (current[index] && pocket(subject, union, index, grid.nx, grid.ny, grid.nz, grid.originX, grid.originY, grid.originZ, VOXEL)) open[index] = 1;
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
    if (volume < 120 || maxY - minY < 5 || span > 70) {
      if (volume >= 120) console.log(`skip ${Math.round(volume)} cu ft span ${span.toFixed(0)} h ${(maxY - minY).toFixed(0)}`);
      continue;
    }
    regions.push({
      id: `G${String(regions.length + 1).padStart(2, "0")}`,
      volume: Math.round(volume),
      minX, minY, minZ, maxX, maxY, maxZ,
      owners: [...owners],
    });
  }
  regions.sort((a, b) => b.volume - a.volume);
  for (const region of regions) {
    console.log(`${region.id} ${region.volume} cu ft  ${Math.round(region.maxX - region.minX)}x${Math.round(region.maxY - region.minY)}x${Math.round(region.maxZ - region.minZ)}  ${region.owners.join(",")}  (${Math.round(region.minX)}, ${Math.round(region.minZ)})`);
  }
  console.log(`found ${regions.length}, ${elapsed()} s`);
  if (regions.length === 0) return;
  await cut(regions, meshes, subjectMesh, nearby, elapsed);
}

async function cut(regions: Region[], meshes: Map<string, Mesh>, subjectMesh: Mesh, nearby: Mesh[], elapsed: () => string) {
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
    const subjectSolid = gridFor(bounds, voxel, 0);
    rasterizeSolids(subjectSolid, [subjectMesh]);
    const subject = signedDistance(subjectSolid.cells, local.nx, local.ny, local.nz, voxel);
    const unionSolid = gridFor(bounds, voxel, 0);
    rasterizeSolids(unionSolid, nearby);
    const union = signedDistance(unionSolid.cells, local.nx, local.ny, local.nz, voxel);
    local.cells.fill(0);
    for (const id of region.owners) rasterizeSolids(local, [meshes.get(id)!]);
    const wall = signedDistance(local.cells, local.nx, local.ny, local.nz, local.voxel);
    const removal = new Uint8Array(local.cells.length);
    for (let index = 0; index < wall.length; index += 1) {
      if (wall[index] < 0.15) continue;
      if (pocket(subject, union, index, local.nx, local.ny, local.nz, local.originX, local.originY, local.originZ, voxel)) removal[index] = 1;
    }
    let removed = 0;
    for (const cell of removal) removed += cell;
    console.log(`${region.id} removal cells ${removed}`);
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
    let cutterCells = 0;
    for (const cell of cutterMask) cutterCells += cell;
    console.log(`${region.id} cutter cells ${cutterCells} extract ${extracted.status} faces ${extracted.faces}`);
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
      writeObj(path.join(OUT, `component-${id}-g${String(version).padStart(2, "0")}.obj`), { positions, normals: new Float32Array(), indices: next.indices, triangles: next.indices.length / 3 });
      console.log(`${region.id} ${id} g${version} faces ${next.indices.length / 3} cutter ${extracted.faces} ${elapsed()} s`);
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
    const file = `${OUT}/component-${id}-g${String(version).padStart(2, "0")}.obj`;
    const index = studio.files.findIndex((item) => item.includes(`component-${id}`));
    if (index < 0) throw new Error(`manifest has no component ${id}`);
    studio.files[index] = file;
  }
  studio.stage = "S2g-u01-b-void-z17-2g";
  studio.source = OUT;
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`DONE ${[...saved.entries()].map(([id, version]) => `${id}-g${version}`).join(" ")}`);
}

main();
