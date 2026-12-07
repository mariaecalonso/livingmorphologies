/**
 * Inspect the live studio meshes for overlap, open edges, and tiny shells.
 *   npx tsx scripts/diagnose-surface.ts
 */
import { readFileSync } from "node:fs";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { gridFor, rasterizeSolids } from "@/lib/interpretation/reformation/volume";

const FILES = [
  ["01", "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-01-r08.obj"],
  ["03", "data/interpretation/reformed/studio-block/S2g-u01-b/component-03.obj"],
  ["04", "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-04-r02.obj"],
  ["05", "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-05-r07.obj"],
  ["06", "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-06-v01.obj"],
  ["07", "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-07-r01.obj"],
  ["08", "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-08-r02.obj"],
  ["09", "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-09-r03.obj"],
  ["10", "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-10-r02.obj"],
] as const;

function readObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  let low = 0;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      const y = Number(part[2]);
      positions.push(Number(part[1]), y, Number(part[3]));
      if (y < 1.2) low += 1;
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices), low };
}

async function main() {
  const wasm = await loadBooleanKernel();
  const meshes = FILES.map(([id, file]) => ({ id, ...readObj(file) }));
  for (const mesh of meshes) {
    const body = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    const status = body.status();
    const pieces = status === "NoError" ? body.decompose().length : 0;
    if (status === "NoError") for (const piece of body.decompose()) piece.delete();
    console.log(`${mesh.id} faces ${mesh.indices.length / 3} lowY ${mesh.low} status ${status} shells ${pieces}`);
    body.delete();
  }
  const bounds = { minX: -50, minY: -1, minZ: -590, maxX: 220, maxY: 45, maxZ: -180 };
  const grid = gridFor(bounds, 2, 0);
  const owners = new Uint16Array(grid.cells.length);
  for (const mesh of meshes) {
    const solid = gridFor(bounds, 2, 0);
    rasterizeSolids(solid, [mesh]);
    for (let index = 0; index < solid.cells.length; index += 1) {
      if (solid.cells[index]) owners[index] += 1;
    }
  }
  let shared = 0;
  let floorShared = 0;
  for (let index = 0; index < owners.length; index += 1) {
    if (owners[index] < 2) continue;
    shared += 1;
    const y = Math.floor(index / grid.nx) % grid.ny;
    if (grid.originY + y * 2 < 3) floorShared += 1;
  }
  console.log(`overlap cells ${shared} (${shared * 8} cu ft), within 3 ft of the floor ${floorShared}`);
}

main();
