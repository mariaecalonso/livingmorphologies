/**
 * Rebuild each damaged opening as one smooth void.
 * The profile is the existing opening, closed across gaps under 4 ft and
 * blurred. Only the bridges and the immediate rim are subtracted.
 * The ground band below y = 2.5 is left for the floor.
 *
 *   npx tsx scripts/reconstruct-openings.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";

const BASE = "data/interpretation/reformed/studio-block/S2g-u01-b";
const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-profile";
const MANIFEST = "data/interpretation/presentation/a07-consolidation.json";
const BLEND = 2.75;
const GAP = 2.2;
const FLOOR = 2.5;

const CURRENT: Record<string, string> = {
  "08": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-08-c01.obj",
  "09": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-09-c01.obj",
  "10": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-10-c01.obj",
  "05": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-05-c01.obj",
  "07": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-07-c01.obj",
  "04": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-04-c01.obj",
  "01": "data/interpretation/reformed/studio-block/S2g-u01-b-void-surface/component-01-c01.obj",
};

type Box = { id: string; owners: string[]; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
type Mesh = { positions: Float32Array; indices: Uint32Array };

const BOXES: Box[] = [
  { id: "V03", owners: ["08", "09", "10"], minX: 70, minY: FLOOR, minZ: -270, maxX: 154, maxY: 36, maxZ: -180 },
  { id: "V07", owners: ["09", "10", "08"], minX: -4, minY: FLOOR, minZ: -274, maxX: 88, maxY: 36, maxZ: -198 },
  { id: "V10", owners: ["04", "07", "08"], minX: 94, minY: FLOOR, minZ: -334, maxX: 162, maxY: 36, maxZ: -266 },
  { id: "V05", owners: ["05", "01"], minX: 136, minY: FLOOR, minZ: -544, maxX: 212, maxY: 36, maxZ: -460 },
  { id: "V16", owners: ["09"], minX: -20, minY: FLOOR, minZ: -264, maxX: 42, maxY: 36, maxZ: -200 },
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

function publish(id: string, file: string) {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; stage?: string; source?: string; files: string[] }[] };
  const studio = manifest.parts.find((part) => part.id === "studio");
  if (!studio) throw new Error("studio part missing");
  const index = studio.files.findIndex((item) => item.includes(`component-${id}`));
  if (index < 0) throw new Error(`manifest has no component ${id}`);
  studio.files[index] = file;
  studio.stage = "S2g-u01-b-void-profile";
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
    version.set(id, 0);
  }
  console.log(`loaded ${elapsed()} s`);
  const notes: string[] = [];
  for (const box of BOXES) {
    const voxel = 0.5;
    const bounds = {
      minX: box.minX - 3, minY: FLOOR - 1, minZ: box.minZ - 3,
      maxX: box.maxX + 3, maxY: box.maxY + 2, maxZ: box.maxZ + 3,
    };
    for (const id of box.owners) {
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
      const openField = signedDistance(opening, baseGrid.nx, baseGrid.ny, baseGrid.nz, voxel);
      const soft = Float32Array.from(opening);
      blurField(soft, baseGrid.nx, baseGrid.ny, baseGrid.nz, voxel, 1.75);
      const wall = signedDistance(currentGrid.cells, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
      const removal = new Uint8Array(wall.length);
      let removed = 0;
      for (let index = 0; index < wall.length; index += 1) {
        const y = Math.floor(index / baseGrid.nx) % baseGrid.ny;
        if (baseGrid.originY + (y + 0.5) * voxel < FLOOR) continue;
        if (opening[index] || wall[index] < 0.12 || wall[index] > 1.15) continue;
        if (soft[index] < 0.45 || openField[index] < -1.4) continue;
        removal[index] = 1;
        removed += 1;
      }
      const openVolume = openCells * voxel ** 3;
      const cutVolume = removed * voxel ** 3;
      if (removed < 40 || cutVolume > openVolume * 0.22) {
        notes.push(`${box.id} ${id} KEEP cut ${cutVolume.toFixed(0)} open ${openVolume.toFixed(0)}`);
        continue;
      }
      const field = signedDistance(removal, baseGrid.nx, baseGrid.ny, baseGrid.nz, voxel);
      blurField(field, baseGrid.nx, baseGrid.ny, baseGrid.nz, voxel, 0.55);
      const extracted = await extractSurface({
        values: field, originX: baseGrid.originX, originY: baseGrid.originY, originZ: baseGrid.originZ,
        voxel, nx: baseGrid.nx, ny: baseGrid.ny, nz: baseGrid.nz,
      }, 40_000);
      if (extracted.status !== "manifold" || extracted.faces === 0) {
        notes.push(`${box.id} ${id} KEEP extract ${extracted.status}`);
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
      const joined = body.subtract(cutter);
      body.delete();
      cutter.delete();
      if (joined.status() !== "NoError") {
        joined.delete();
        notes.push(`${box.id} ${id} KEEP subtract`);
        continue;
      }
      const next = fromManifold(joined.getMesh());
      joined.delete();
      const check = gridFor(bounds, voxel, 0);
      rasterizeSolids(check, [next]);
      let still = 0;
      for (let index = 0; index < opening.length; index += 1) if (opening[index] && !check.cells[index]) still += 1;
      if (still < openCells * 0.97) {
        notes.push(`${box.id} ${id} KEEP closed ${still}/${openCells}`);
        continue;
      }
      meshes.set(id, next);
      const nextVersion = (version.get(id) ?? 0) + 1;
      version.set(id, nextVersion);
      const file = `${OUT}/component-${id}-p${String(nextVersion).padStart(2, "0")}.obj`;
      writeObj(path.join(file), { positions: next.positions, normals: new Float32Array(), indices: next.indices, triangles: next.indices.length / 3 });
      publish(id, file);
      notes.push(`${box.id} ${id} cut ${cutVolume.toFixed(0)} open ${openVolume.toFixed(0)} stays ${still}/${openCells}`);
    }
    console.log(`${box.id} ${elapsed()} s`);
  }
  for (const note of notes) console.log(note);
  console.log(`DONE ${[...version.entries()].filter(([, count]) => count > 0).map(([id, count]) => `${id}-p${count}`).join(" ") || "none"} ${elapsed()} s`);
}

main();
