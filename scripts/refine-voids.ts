/**
 * Round the remaining recorded openings and remove thin fragments between them.
 * The cutter is the D01 smooth subtract, applied only around each recorded mouth.
 * A mouth is skipped only when this component barely owns it, or the cutter
 * would remove more solid than the opening itself.
 *
 *   npx tsx scripts/refine-voids.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";

const BASE = "data/interpretation/reformed/studio-block/S2g-u01-b";
const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine";
const MANIFEST = "data/interpretation/presentation/a07-consolidation.json";
const BLEND = 2.75;
const U01 = { minX: 50, maxX: 62, minY: 0, maxY: 14, minZ: -452, maxZ: -444 };

const CURRENT: Record<string, string> = {
  "01": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-01-r06.obj",
  "04": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-04-r01.obj",
  "05": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-05-r07.obj",
  "06": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-06-v01.obj",
  "07": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-07-v01.obj",
  "08": "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean/component-08-v04.obj",
  "09": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-09-r03.obj",
  "10": "data/interpretation/reformed/studio-block/S2g-u01-b-void-refine/component-10-r02.obj",
};
const START: Record<string, number> = { "01": 6, "04": 1, "05": 7, "09": 3, "10": 2 };
const ONLY = new Set(["V10:04"]);

type Box = { id: string; owners: string[]; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
type Mesh = { positions: Float32Array; indices: Uint32Array };

const BOXES: Box[] = [
  { id: "V03", owners: ["08", "09", "10"], minX: 70, minY: -0.4, minZ: -270, maxX: 154, maxY: 36, maxZ: -180 },
  { id: "V07", owners: ["05", "08", "09", "10"], minX: -4, minY: -0.4, minZ: -274, maxX: 88, maxY: 36, maxZ: -198 },
  { id: "V05", owners: ["01", "05", "06", "08"], minX: 136, minY: -0.4, minZ: -544, maxX: 212, maxY: 40, maxZ: -460 },
  { id: "V10", owners: ["04", "07", "08"], minX: 94, minY: -0.4, minZ: -334, maxX: 162, maxY: 36, maxZ: -266 },
  { id: "V16", owners: ["09"], minX: -20, minY: -0.4, minZ: -264, maxX: 42, maxY: 36, maxZ: -200 },
  { id: "S01", owners: ["01", "05"], minX: 0, minY: -0.4, minZ: -555, maxX: 65, maxY: 16, maxZ: -510 },
  { id: "L01", owners: ["01"], minX: -41, minY: -0.4, minZ: -578, maxX: 6, maxY: 18, maxZ: -547 },
  { id: "G01", owners: ["01", "05"], minX: 108, minY: -0.4, minZ: -456, maxX: 131, maxY: 18, maxZ: -422 },
  { id: "S04", owners: ["01"], minX: 12, minY: -0.4, minZ: -482, maxX: 56, maxY: 16, maxZ: -452 },
  { id: "S05", owners: ["01"], minX: 121, minY: -0.4, minZ: -423, maxX: 147, maxY: 14, maxZ: -409 },
  { id: "L03", owners: ["01"], minX: 10, minY: -0.4, minZ: -548, maxX: 29, maxY: 20, maxZ: -526 },
  { id: "V08", owners: ["01", "04", "05"], minX: 6, minY: -0.4, minZ: -502, maxX: 78, maxY: 36, maxZ: -432 },
  { id: "V09", owners: ["01", "04", "05"], minX: -48, minY: -0.4, minZ: -520, maxX: 22, maxY: 36, maxZ: -448 },
  { id: "S02", owners: ["05"], minX: 64, minY: -0.4, minZ: -516, maxX: 102, maxY: 14, maxZ: -496 },
  { id: "S03", owners: ["05"], minX: 148, minY: -0.4, minZ: -509, maxX: 171, maxY: 14, maxZ: -484 },
  { id: "L02", owners: ["01"], minX: -15, minY: -0.4, minZ: -560, maxX: 10, maxY: 14, maxZ: -540 },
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

function flanked(mask: Uint8Array, index: number, nx: number, ny: number, nz: number, axis: "x" | "z", voxel: number) {
  const x = index % nx;
  const z = Math.floor(index / (nx * ny));
  const step = axis === "x" ? 1 : nx * ny;
  const limit = Math.ceil(4 / voxel);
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

function publish(id: string, file: string) {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { parts: { id: string; stage?: string; source?: string; files: string[] }[] };
  const studio = manifest.parts.find((part) => part.id === "studio");
  if (!studio) throw new Error("studio part missing");
  const index = studio.files.findIndex((item) => item.includes(`component-${id}`));
  if (index < 0) throw new Error(`manifest has no component ${id}`);
  studio.files[index] = file;
  studio.stage = "S2g-u01-b-void-refine";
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
  console.log(`loaded, ${elapsed()} s`);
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
      if (!ONLY.has(`${box.id}:${id}`)) continue;
      const baselineGrid = gridFor(bounds, voxel, 0);
      const currentGrid = gridFor(bounds, voxel, 0);
      rasterizeSolids(baselineGrid, [baselines.get(id)!]);
      rasterizeSolids(currentGrid, [meshes.get(id)!]);
      const opening = new Uint8Array(baselineGrid.cells.length);
      const exterior = new Uint8Array(baselineGrid.cells.length);
      let openCells = 0;
      for (let index = 0; index < opening.length; index += 1) {
        const x = index % baselineGrid.nx;
        const y = Math.floor(index / baselineGrid.nx) % baselineGrid.ny;
        const z = Math.floor(index / (baselineGrid.nx * baselineGrid.ny));
        const worldX = baselineGrid.originX + (x + 0.5) * voxel;
        const worldY = baselineGrid.originY + (y + 0.5) * voxel;
        const worldZ = baselineGrid.originZ + (z + 0.5) * voxel;
        const inside = worldY >= -0.15 && worldX >= box.minX && worldX <= box.maxX && worldZ >= box.minZ && worldZ <= box.maxZ && worldY <= box.maxY;
        const protectedJoin = worldX > U01.minX && worldX < U01.maxX && worldY < U01.maxY && worldZ > U01.minZ && worldZ < U01.maxZ;
        if (!baselineGrid.cells[index] && !currentGrid.cells[index]) exterior[index] = 1;
        if (!inside || protectedJoin || !baselineGrid.cells[index] || currentGrid.cells[index]) continue;
        opening[index] = 1;
        openCells += 1;
      }
      if (openCells < 40) continue;
      const wall = signedDistance(currentGrid.cells, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
      const voidField = signedDistance(opening, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
      const outsideField = signedDistance(exterior, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
      const carved = wall.slice();
      const weight = new Float32Array(wall.length);
      for (let index = 0; index < wall.length; index += 1) {
        const influence = voidField[index] > -0.5 ? 1 : Math.max(0, 1 - (-voidField[index] - 0.5) / 4);
        weight[index] = influence;
        if (influence <= 0) continue;
        const outside = -voidField[index];
        const blendSpan = Math.max(BLEND - Math.abs(wall[index] - outside), 0) / BLEND;
        const opened = Math.min(wall[index], outside) - blendSpan * blendSpan * BLEND * 0.25;
        carved[index] = wall[index] * (1 - influence) + opened * influence;
      }
      blurField(carved, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel, 1.25);
      const removal = new Uint8Array(wall.length);
      let lipCells = 0;
      let fragmentCells = 0;
      for (let index = 0; index < wall.length; index += 1) {
        if (wall[index] < 0.12) continue;
        const mixed = weight[index] > 0.2 ? wall[index] * (1 - weight[index]) + carved[index] * weight[index] : wall[index];
        const lip = weight[index] > 0.55 && wall[index] < 2.4 && mixed < -0.05 && voidField[index] > -2 && outsideField[index] > -2.5;
        const fragment = wall[index] < 1.5 && !airBelow(opening, index, currentGrid.nx, currentGrid.ny, voxel)
          && (flanked(opening, index, currentGrid.nx, currentGrid.ny, currentGrid.nz, "x", voxel) || flanked(opening, index, currentGrid.nx, currentGrid.ny, currentGrid.nz, "z", voxel));
        if (!lip && !fragment) continue;
        removal[index] = 1;
        if (fragment && !lip) fragmentCells += 1;
        else lipCells += 1;
      }
      const openVolume = openCells * voxel ** 3;
      const lip = (lipCells + fragmentCells) * voxel ** 3;
      const share = lip / openVolume;
      const tooDeep = share > 0.8;
      if (lipCells + fragmentCells < 30 || tooDeep) {
        notes.push(`${box.id} ${id} KEEP share ${(share * 100).toFixed(0)}% lip ${lip.toFixed(0)} open ${openVolume.toFixed(0)}`);
        continue;
      }
      let mask = removal;
      let extracted = await extractCut(mask, wall, currentGrid, voxel);
      if (extracted.status !== "manifold" || extracted.faces === 0) {
        const distance = signedDistance(removal, currentGrid.nx, currentGrid.ny, currentGrid.nz, voxel);
        const dilated = new Uint8Array(removal.length);
        let grown = 0;
        for (let index = 0; index < dilated.length; index += 1) {
          if (distance[index] > -0.6 && wall[index] > 0.1 && wall[index] < 1.6) {
            dilated[index] = 1;
            grown += 1;
          }
        }
        const grownVolume = grown * voxel ** 3;
        if (grown > 30 && grownVolume < openVolume * 0.5) {
          mask = dilated;
          extracted = await extractCut(mask, wall, currentGrid, voxel);
          notes.push(`${box.id} ${id} retry`);
        }
      }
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
      const check = gridFor(bounds, voxel, 0);
      rasterizeSolids(check, [next]);
      let stillOpen = 0;
      for (let index = 0; index < opening.length; index += 1) if (opening[index] && !check.cells[index]) stillOpen += 1;
      if (stillOpen < openCells * 0.95) {
        notes.push(`${box.id} ${id} KEEP closed ${stillOpen}/${openCells}`);
        continue;
      }
      meshes.set(id, next);
      const nextVersion = (version.get(id) ?? 0) + 1;
      version.set(id, nextVersion);
      const file = `${OUT}/component-${id}-r${String(nextVersion).padStart(2, "0")}.obj`;
      writeObj(path.join(file), { positions: next.positions, normals: new Float32Array(), indices: next.indices, triangles: next.indices.length / 3 });
      publish(id, file);
      notes.push(`${box.id} ${id} lip ${(lipCells * voxel ** 3).toFixed(0)} merge ${(fragmentCells * voxel ** 3).toFixed(0)} open ${openVolume.toFixed(0)} stays ${stillOpen}/${openCells}`);
    }
    console.log(`${box.id} ${elapsed()} s`);
  }
  for (const note of notes) console.log(note);
  console.log(`DONE ${[...version.entries()].filter(([, count]) => count > 0).map(([id, count]) => `${id}-r${count}`).join(" ") || "none"} ${elapsed()} s`);
}

async function extractCut(mask: Uint8Array, wall: Float32Array, grid: { originX: number; originY: number; originZ: number; nx: number; ny: number; nz: number }, voxel: number) {
  const field = signedDistance(mask, grid.nx, grid.ny, grid.nz, voxel);
  blurField(field, grid.nx, grid.ny, grid.nz, voxel, 0.55);
  for (let index = 0; index < field.length; index += 1) if (wall[index] < 0.05) field[index] = Math.min(field[index], -0.4);
  return extractSurface({
    values: field, originX: grid.originX, originY: grid.originY, originZ: grid.originZ,
    voxel, nx: grid.nx, ny: grid.ny, nz: grid.nz,
  }, 40_000);
}

main();
