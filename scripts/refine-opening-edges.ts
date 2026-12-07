/**
 * Round the lips of the recorded A07 openings.
 * The cutter is the D01 blend, limited to the solid within 1.75 ft of the
 * existing cut. The throat is not remeshed. A box that closes the opening
 * or bites off more than a lip is discarded.
 *
 *   npx tsx scripts/refine-opening-edges.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";

const BASE = "data/interpretation/reformed/studio-block/S2g-u01-b";
const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-edge";
const MANIFEST = "data/interpretation/presentation/a07-consolidation.json";
const U01 = { minX: 50, maxX: 62, minY: 0, maxY: 14, minZ: -452, maxZ: -444 };

const CURRENT: Record<string, string> = {
  "01": "data/interpretation/reformed/studio-block/S2g-u01-b-void-z17-2g/component-01-g01.obj",
  "04": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-04-v03.obj",
  "05": "data/interpretation/reformed/studio-block/S2g-u01-b-void-z17-2g/component-05-g01.obj",
  "06": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-06-v01.obj",
  "07": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-07-v01.obj",
  "08": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-08-v04.obj",
  "09": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-09-v03.obj",
  "10": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-10-v02.obj",
};

type Box = { id: string; owners: string[]; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
type Mesh = { positions: Float32Array; indices: Uint32Array };

const BOXES: Box[] = [
  { id: "G01", owners: ["01", "05"], minX: 108, minY: -0.4, minZ: -456, maxX: 131, maxY: 18, maxZ: -422 },
  { id: "S01", owners: ["01", "05"], minX: 0, minY: -0.4, minZ: -555, maxX: 65, maxY: 16, maxZ: -510 },
  { id: "L01", owners: ["01"], minX: -41, minY: -0.4, minZ: -578, maxX: 6, maxY: 18, maxZ: -547 },
  { id: "V03", owners: ["08", "09", "10"], minX: 70, minY: -0.4, minZ: -270, maxX: 154, maxY: 36, maxZ: -180 },
  { id: "V05", owners: ["01", "05", "06", "08"], minX: 136, minY: -0.4, minZ: -544, maxX: 212, maxY: 40, maxZ: -460 },
  { id: "V07", owners: ["05", "08", "09", "10"], minX: -4, minY: -0.4, minZ: -274, maxX: 88, maxY: 36, maxZ: -198 },
  { id: "V08", owners: ["01", "04", "05"], minX: 6, minY: -0.4, minZ: -502, maxX: 78, maxY: 36, maxZ: -432 },
  { id: "V09", owners: ["01", "04", "05"], minX: -48, minY: -0.4, minZ: -520, maxX: 22, maxY: 36, maxZ: -448 },
  { id: "V10", owners: ["04", "07", "08"], minX: 94, minY: -0.4, minZ: -334, maxX: 162, maxY: 36, maxZ: -266 },
  { id: "S04", owners: ["01"], minX: 12, minY: -0.4, minZ: -482, maxX: 56, maxY: 16, maxZ: -452 },
  { id: "S02", owners: ["05"], minX: 64, minY: -0.4, minZ: -516, maxX: 102, maxY: 14, maxZ: -496 },
  { id: "S03", owners: ["05"], minX: 148, minY: -0.4, minZ: -509, maxX: 171, maxY: 14, maxZ: -484 },
  { id: "S05", owners: ["01"], minX: 121, minY: -0.4, minZ: -423, maxX: 147, maxY: 14, maxZ: -409 },
  { id: "L03", owners: ["01"], minX: 10, minY: -0.4, minZ: -548, maxX: 29, maxY: 20, maxZ: -526 },
  { id: "L02", owners: ["01"], minX: -15, minY: -0.4, minZ: -560, maxX: 10, maxY: 14, maxZ: -540 },
  { id: "V16", owners: ["09"], minX: -20, minY: -0.4, minZ: -264, maxX: 42, maxY: 36, maxZ: -200 },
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

function meshFromManifold(stitched: { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array }): Mesh {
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

async function main() {
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  const wasm = await loadBooleanKernel();
  mkdirSync(OUT, { recursive: true });
  const meshes = new Map<string, Mesh>();
  const baselines = new Map<string, Mesh>();
  for (const id of Object.keys(CURRENT)) {
    meshes.set(id, readObj(CURRENT[id]));
    baselines.set(id, readObj(path.join(BASE, `component-${id}.obj`)));
  }
  console.log(`loaded, ${elapsed()} s`);
  const changed = new Set<string>();
  const notes: string[] = [];
  for (const box of BOXES) {
    const span = Math.max(box.maxX - box.minX, box.maxZ - box.minZ, box.maxY - box.minY);
    const voxel = span > 80 ? 0.55 : 0.45;
    const bounds = {
      minX: box.minX - 3, minY: Math.max(-0.4, box.minY - 1), minZ: box.minZ - 3,
      maxX: box.maxX + 3, maxY: box.maxY + 3, maxZ: box.maxZ + 3,
    };
    const probe = gridFor(bounds, voxel, 0);
    if (probe.cells.length > 6_000_000) {
      notes.push(`${box.id} SKIP grid`);
      continue;
    }
    for (const id of box.owners) {
      const baselineGrid = gridFor(bounds, voxel, 0);
      const currentGrid = gridFor(bounds, voxel, 0);
      rasterizeSolids(baselineGrid, [baselines.get(id)!]);
      rasterizeSolids(currentGrid, [meshes.get(id)!]);
      const opening = new Uint8Array(baselineGrid.cells.length);
      let openCells = 0;
      for (let index = 0; index < opening.length; index += 1) {
        if (!baselineGrid.cells[index] || currentGrid.cells[index]) continue;
        const x = index % baselineGrid.nx;
        const y = Math.floor(index / baselineGrid.nx) % baselineGrid.ny;
        const z = Math.floor(index / (baselineGrid.nx * baselineGrid.ny));
        const worldX = baselineGrid.originX + (x + 0.5) * voxel;
        const worldY = baselineGrid.originY + (y + 0.5) * voxel;
        const worldZ = baselineGrid.originZ + (z + 0.5) * voxel;
        if (worldY < -0.15) continue;
        if (worldX > U01.minX && worldX < U01.maxX && worldY < U01.maxY && worldZ > U01.minZ && worldZ < U01.maxZ) continue;
        if (worldX < box.minX || worldX > box.maxX || worldZ < box.minZ || worldZ > box.maxZ || worldY > box.maxY) continue;
        opening[index] = 1;
        openCells += 1;
      }
      if (openCells < 40) continue;
      const exterior = new Uint8Array(baselineGrid.cells.length);
      for (let index = 0; index < exterior.length; index += 1) {
        if (!baselineGrid.cells[index] && !currentGrid.cells[index]) exterior[index] = 1;
      }
      const wall = signedDistance(currentGrid.cells, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
      const voidField = signedDistance(opening, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
      const outsideField = signedDistance(exterior, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
      const removal = new Uint8Array(wall.length);
      let removed = 0;
      for (let index = 0; index < wall.length; index += 1) {
        if (wall[index] < 0.12 || wall[index] > 0.85) continue;
        if (voidField[index] < -0.85 || outsideField[index] < -0.85) continue;
        removal[index] = 1;
        removed += 1;
      }
      const lip = removed * voxel ** 3;
      const openVolume = openCells * voxel ** 3;
      if (removed < 30 || lip > 220 || lip > openVolume * 0.12) {
        notes.push(`${box.id} ${id} KEEP lip ${lip.toFixed(0)} open ${openVolume.toFixed(0)}`);
        continue;
      }
      const field = signedDistance(removal, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
      blurField(field, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel, 0.55);
      const extracted = await extractSurface({
        values: field, originX: currentGrid.originX, originY: currentGrid.originY, originZ: currentGrid.originZ,
        voxel, nx: currentGrid.nx, ny: currentGrid.ny, nz: currentGrid.nz,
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
      const next = meshFromManifold(joined.getMesh());
      joined.delete();
      if (next.indices.length === mesh.indices.length) {
        notes.push(`${box.id} ${id} KEEP unchanged`);
        continue;
      }
      const check = gridFor(bounds, voxel, 0);
      rasterizeSolids(check, [next]);
      let stillOpen = 0;
      for (let index = 0; index < opening.length; index += 1) if (opening[index] && !check.cells[index]) stillOpen += 1;
      if (stillOpen < openCells * 0.98) {
        notes.push(`${box.id} ${id} KEEP closed ${stillOpen}/${openCells}`);
        continue;
      }
      meshes.set(id, next);
      changed.add(id);
      notes.push(`${box.id} ${id} lip ${lip.toFixed(0)} cu ft, open ${openVolume.toFixed(0)} stays ${stillOpen}/${openCells}`);
    }
    console.log(`${box.id} ${elapsed()} s`);
  }
  for (const id of changed) {
    const mesh = meshes.get(id)!;
    writeObj(path.join(OUT, `component-${id}-e01.obj`), { positions: mesh.positions, normals: new Float32Array(), indices: mesh.indices, triangles: mesh.indices.length / 3 });
  }
  if (changed.size > 0) {
    const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; stage?: string; source?: string; files: string[] }[] };
    const studio = manifest.parts.find((part) => part.id === "studio");
    if (!studio) throw new Error("studio part missing");
    studio.stage = "S2g-u01-b-void-edge";
    studio.source = OUT;
    for (const id of Object.keys(CURRENT)) {
      const index = studio.files.findIndex((item) => item.includes(`component-${id}`));
      if (index < 0) continue;
      studio.files[index] = changed.has(id) ? `${OUT}/component-${id}-e01.obj` : CURRENT[id];
    }
    writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  }
  for (const note of notes) console.log(note);
  console.log(`DONE ${[...changed].join(" ") || "none"} ${elapsed()} s`);
}

main();
