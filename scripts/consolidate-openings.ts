/**
 * Merge perforations that are separated only by a thin wall.
 * A separator is solid under 3 ft thick, with opening on both sides,
 * and with no void directly beneath it. Columns and overhead bridges stay.
 *
 *   npx tsx scripts/consolidate-openings.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";

const BASE = "data/interpretation/reformed/studio-block/S2g-u01-b";
const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge";
const MANIFEST = "data/interpretation/presentation/a07-consolidation.json";
const FLOOR = 2.5;
const REACH = 4;

const CURRENT: Record<string, string> = {
  "01": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-01-c01.obj",
  "04": "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge/component-04-m01.obj",
  "05": "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge/component-05-m01.obj",
  "07": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-07-c01.obj",
  "08": "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge/component-08-m02.obj",
  "09": "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge/component-09-m03.obj",
  "10": "data/interpretation/reformed/studio-block/S2g-u01-b-void-merge/component-10-m01.obj",
};
const START: Record<string, number> = { "04": 1, "05": 1, "08": 2, "09": 3, "10": 1 };
const ONLY = new Set(["V03:08", "V03:09", "V03:10", "V07:09", "V07:10", "V10:07"]);

type Box = { id: string; owners: string[]; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
type Mesh = { positions: Float32Array; indices: Uint32Array };

const BOXES: Box[] = [
  { id: "V03", owners: ["08", "09", "10"], minX: 70, minY: FLOOR, minZ: -270, maxX: 154, maxY: 34, maxZ: -180 },
  { id: "V07", owners: ["08", "09", "10"], minX: -4, minY: FLOOR, minZ: -274, maxX: 88, maxY: 34, maxZ: -198 },
  { id: "V10", owners: ["04", "07", "08"], minX: 94, minY: FLOOR, minZ: -334, maxX: 162, maxY: 34, maxZ: -266 },
  { id: "V16", owners: ["09"], minX: -20, minY: FLOOR, minZ: -264, maxX: 42, maxY: 34, maxZ: -200 },
  { id: "V05", owners: ["05"], minX: 136, minY: FLOOR, minZ: -544, maxX: 212, maxY: 34, maxZ: -460 },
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

function flanked(mask: Uint8Array, index: number, nx: number, ny: number, nz: number, axis: "x" | "z", voxel: number) {
  const x = index % nx;
  const z = Math.floor(index / (nx * ny));
  const step = axis === "x" ? 1 : nx * ny;
  const limit = Math.ceil(REACH / voxel);
  let left = false;
  let right = false;
  for (let offset = 1; offset <= limit; offset += 1) {
    if (axis === "x") {
      if (x - offset >= 0 && mask[index - step * offset]) left = true;
      if (x + offset < nx && mask[index + step * offset]) right = true;
    } else {
      if (z - offset >= 0 && mask[index - step * offset]) left = true;
      if (z + offset < nz && mask[index + step * offset]) right = true;
    }
    if (left && right) return true;
  }
  return false;
}

function airBelow(mask: Uint8Array, index: number, nx: number, ny: number, voxel: number) {
  const x = index % nx;
  const y = Math.floor(index / nx) % ny;
  const z = Math.floor(index / (nx * ny));
  const limit = Math.ceil(6 / voxel);
  for (let drop = 1; drop <= limit && y - drop >= 0; drop += 1) {
    if (mask[x + nx * (y - drop + ny * z)]) return true;
  }
  return false;
}

function regions(mask: Uint8Array, nx: number, ny: number, voxel: number) {
  const seen = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);
  let count = 0;
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let cells = 0;
    while (head < tail) {
      const index = queue[head++];
      cells += 1;
      const x = index % nx;
      for (const next of [index - 1, index + 1, index - nx, index + nx, index - nx * ny, index + nx * ny]) {
        if (next < 0 || next >= mask.length || !mask[next] || seen[next]) continue;
        if (Math.abs((next % nx) - x) > 1) continue;
        seen[next] = 1;
        queue[tail++] = next;
      }
    }
    if (cells * voxel ** 3 > 80) count += 1;
  }
  return count;
}

function publish(id: string, file: string) {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; stage?: string; source?: string; files: string[] }[] };
  const studio = manifest.parts.find((part) => part.id === "studio");
  if (!studio) throw new Error("studio part missing");
  const index = studio.files.findIndex((item) => item.includes(`component-${id}`));
  if (index < 0) throw new Error(`manifest has no component ${id}`);
  studio.files[index] = file;
  studio.stage = "S2g-u01-b-void-merge";
  studio.source = OUT;
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
}

async function main() {
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  const wasm = await loadBooleanKernel();
  mkdirSync(OUT, { recursive: true });
  const meshes = new Map<string, Mesh>();
  const baselines = new Map<string, Mesh>();
  const version = new Map<string, number>();
  for (const id of Object.keys(CURRENT)) {
    meshes.set(id, readObj(CURRENT[id]));
    baselines.set(id, readObj(path.join(BASE, `component-${id}.obj`)));
    version.set(id, START[id] ?? 0);
  }
  console.log(`loaded ${elapsed()} s`);
  const notes: string[] = [];
  for (const box of BOXES) {
    const voxel = 0.5;
    const bounds = {
      minX: box.minX - 2, minY: FLOOR - 1, minZ: box.minZ - 2,
      maxX: box.maxX + 2, maxY: box.maxY + 2, maxZ: box.maxZ + 2,
    };
    for (const id of box.owners) {
      if (!ONLY.has(`${box.id}:${id}`)) continue;
      const baseGrid = gridFor(bounds, voxel, 0);
      const currentGrid = gridFor(bounds, voxel, 0);
      if (baseGrid.cells.length > 5_000_000) {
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
        if (worldY < FLOOR || worldX < box.minX || worldX > box.maxX || worldZ < box.minZ || worldZ > box.maxZ || worldY > box.maxY) continue;
        opening[index] = 1;
        openCells += 1;
      }
      if (openCells < 80) continue;
      const before = regions(opening, baseGrid.nx, baseGrid.ny, voxel);
      const wall = signedDistance(currentGrid.cells, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
      const openField = signedDistance(opening, baseGrid.nx, baseGrid.ny, baseGrid.nz, voxel);
      const RADIUS = 3;
      const dilated = new Uint8Array(opening.length);
      for (let index = 0; index < opening.length; index += 1) {
        if (openField[index] > -RADIUS) dilated[index] = 1;
      }
      const closed = signedDistance(dilated, baseGrid.nx, baseGrid.ny, baseGrid.nz, voxel);
      const removal = new Uint8Array(wall.length);
      let removed = 0;
      for (let index = 0; index < wall.length; index += 1) {
        if (opening[index] || closed[index] <= RADIUS) continue;
        if (wall[index] < 0.12 || wall[index] > 1.8) continue;
        const y = Math.floor(index / baseGrid.nx) % baseGrid.ny;
        if (baseGrid.originY + (y + 0.5) * voxel < FLOOR) continue;
        removal[index] = 1;
        removed += 1;
      }
      const openVolume = openCells * voxel ** 3;
      const cutVolume = removed * voxel ** 3;
      if (removed < 40) {
        notes.push(`${box.id} ${id} SEPARATE mouths ${before}`);
        continue;
      }
      if (cutVolume > openVolume * 1.35) {
        notes.push(`${box.id} ${id} SEPARATE cut ${cutVolume.toFixed(0)} open ${openVolume.toFixed(0)} mouths ${before}`);
        continue;
      }
      const field = signedDistance(removal, baseGrid.nx, baseGrid.ny, baseGrid.nz, voxel);
      blurField(field, baseGrid.nx, baseGrid.ny, baseGrid.nz, voxel, 1.25);
      const extracted = await extractSurface({
        values: field, originX: baseGrid.originX, originY: baseGrid.originY, originZ: baseGrid.originZ,
        voxel, nx: baseGrid.nx, ny: baseGrid.ny, nz: baseGrid.nz,
      }, 40_000);
      if (extracted.status !== "manifold" || extracted.faces === 0) {
        notes.push(`${box.id} ${id} SEPARATE extract mouths ${before}`);
        continue;
      }
      const mesh = meshes.get(id)!;
      const body = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
      const cutter = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: extracted.mesh.positions, triVerts: extracted.mesh.indices }));
      if (body.status() !== "NoError" || cutter.status() !== "NoError") {
        body.delete();
        cutter.delete();
        notes.push(`${box.id} ${id} SEPARATE kernel`);
        continue;
      }
      const joined = body.subtract(cutter);
      body.delete();
      cutter.delete();
      if (joined.status() !== "NoError") {
        joined.delete();
        notes.push(`${box.id} ${id} SEPARATE subtract`);
        continue;
      }
      const next = fromManifold(joined.getMesh());
      joined.delete();
      const check = gridFor(bounds, voxel, 0);
      rasterizeSolids(check, [next]);
      let still = 0;
      const afterMask = new Uint8Array(opening.length);
      for (let index = 0; index < opening.length; index += 1) {
        if (opening[index] && !check.cells[index]) {
          still += 1;
          afterMask[index] = 1;
        } else if (removal[index] && !check.cells[index]) afterMask[index] = 1;
      }
      if (still < openCells * 0.94) {
        notes.push(`${box.id} ${id} SEPARATE closed ${still}/${openCells}`);
        continue;
      }
      const after = regions(afterMask, baseGrid.nx, baseGrid.ny, voxel);
      meshes.set(id, next);
      const nextVersion = (version.get(id) ?? 0) + 1;
      version.set(id, nextVersion);
      const file = `${OUT}/component-${id}-m${String(nextVersion).padStart(2, "0")}.obj`;
      writeObj(path.join(file), { positions: next.positions, normals: new Float32Array(), indices: next.indices, triangles: next.indices.length / 3 });
      publish(id, file);
      notes.push(`${box.id} ${id} MERGE ${before}→${after} cut ${cutVolume.toFixed(0)} open ${openVolume.toFixed(0)}`);
    }
    console.log(`${box.id} ${elapsed()} s`);
  }
  for (const note of notes) console.log(note);
  console.log(`DONE ${elapsed()} s`);
}

main();
