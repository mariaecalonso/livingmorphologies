/**
 * Geometry B for one cluster. Writes a new folder and does not touch the
 * refined parts, the public-lobby meshes, or the saved assembly.
 *
 *   npx tsx scripts/reform-one-b.ts occ-z33--d
 *
 * Same field as the public-lobby B record: voxel 0.5, close 1.5,
 * thicken 0.75, one gaussian of 1.25. No floor fillet, no regularize,
 * no roof, no flares.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadRefinedMeshes } from "@/lib/interpretation/reformation/components";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { assertDistanceTransform, blurField, gridFor, maskFromField, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";

const id = process.argv[2];
if (!id || !/^occ-z\d+--[A-Za-z0-9]+$/.test(id)) throw new Error("Pass one occupancy id, for example occ-z33--d.");

const voxel = 0.5;
const closeRadius = 1.5;
const thickenRadius = 0.75;
const smoothSigma = 1.25;
const pad = closeRadius + thickenRadius + 3 * smoothSigma;

async function main() {
  const started = performance.now();
  assertDistanceTransform();
  const meshes = loadRefinedMeshes([id]);
  const mesh = meshes[0];
  if (!mesh) throw new Error(`${id} has no refined mesh.`);
  const grid = gridFor(mesh, voxel, pad);
  const cells = grid.nx * grid.ny * grid.nz;
  console.log(`${id} grid ${grid.nx} x ${grid.ny} x ${grid.nz} (${cells.toLocaleString()} cells)`);
  if (cells > 20_000_000) throw new Error(`${id} needs ${cells.toLocaleString()} cells.`);
  rasterizeSolids(grid, meshes);
  let occupied = 0;
  for (let cell = 0; cell < grid.cells.length; cell += 1) occupied += grid.cells[cell];
  if (occupied === 0) throw new Error(`${id} rasterized empty.`);
  console.log(`raster ${((performance.now() - started) / 1000).toFixed(1)} s, occupied ${occupied.toLocaleString()}`);
  let field = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
  let mask = maskFromField(field, -closeRadius);
  field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
  mask = maskFromField(field, closeRadius);
  field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
  mask = maskFromField(field, -thickenRadius);
  field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
  blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, smoothSigma);
  const extracted = await extractSurface({
    values: field,
    originX: grid.originX,
    originY: grid.originY,
    originZ: grid.originZ,
    voxel: grid.voxel,
    nx: grid.nx,
    ny: grid.ny,
    nz: grid.nz,
  });
  const outDir = path.join(process.cwd(), "data", "interpretation", "reformed", "occ-z33--d", "B");
  mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, "component-01.obj");
  if (extracted.faces === 0 || extracted.status !== "manifold") throw new Error(`${id} extract ${extracted.status}, ${extracted.faces} faces`);
  await writeObj(file, extracted.mesh);
  const positions = extracted.mesh.positions;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  const seconds = (performance.now() - started) / 1000;
  const report = {
    id,
    method: "public-lobby/B",
    parameters: { voxelSize: voxel, mergeGap: 1.5, closeRadius, thickenRadius, smoothSigma },
    omitted: ["floor fillet", "regularSigma", "roof extensions", "flares"],
    status: extracted.status,
    faces: extracted.faces,
    rawFaces: extracted.rawFaces,
    bounds: { minX, minY, minZ, maxX, maxY, maxZ },
    seconds: Number(seconds.toFixed(1)),
    file: path.relative(process.cwd(), file).replaceAll("\\", "/"),
  };
  writeFileSync(path.join(outDir, "components.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
