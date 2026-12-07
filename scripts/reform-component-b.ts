/**
 * Public-lobby Geometry B on one existing component mesh.
 * Writes a new obj. The source is not changed.
 *
 *   npx tsx scripts/reform-component-b.ts <source.obj> <output.obj>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { assertDistanceTransform, blurField, gridFor, maskFromField, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";

const sourceFile = process.argv[2];
const outputFile = process.argv[3];
if (!sourceFile || !outputFile) throw new Error("Pass a source obj and a new output obj.");

const voxel = 0.5;
const closeRadius = 1.5;
const thickenRadius = 0.75;
const smoothSigma = 1.25;

function readObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      const x = Number(part[1]);
      const y = Number(part[2]);
      const z = Number(part[3]);
      positions.push(x, y, z);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
    }
  }
  return {
    id: path.basename(file),
    positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices),
    faces: indices.length / 3,
    minX, minY, minZ, maxX, maxY, maxZ,
  };
}

async function main() {
  const started = performance.now();
  assertDistanceTransform();
  const mesh = readObj(path.resolve(sourceFile));
  const grid = gridFor(mesh, voxel, closeRadius + thickenRadius + 3 * smoothSigma);
  const cells = grid.nx * grid.ny * grid.nz;
  if (cells > 40_000_000) throw new Error(`${mesh.id} needs ${cells.toLocaleString()} cells.`);
  rasterizeSolids(grid, [mesh]);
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
  if (extracted.faces === 0 || extracted.status !== "manifold") throw new Error(`${mesh.id} extract ${extracted.status}`);
  const destination = path.resolve(outputFile);
  mkdirSync(path.dirname(destination), { recursive: true });
  await writeObj(destination, extracted.mesh);
  const seconds = (performance.now() - started) / 1000;
  const report = {
    reused: "public-lobby Geometry B",
    parameters: { voxel, closeRadius, thickenRadius, smoothSigma },
    source: sourceFile.replaceAll("\\", "/"),
    output: path.relative(process.cwd(), destination).replaceAll("\\", "/"),
    grid: [grid.nx, grid.ny, grid.nz],
    sourceFaces: mesh.faces,
    faces: extracted.faces,
    seconds: Number(seconds.toFixed(1)),
  };
  writeFileSync(destination.replace(/\.obj$/, ".json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
