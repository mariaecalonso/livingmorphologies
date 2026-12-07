/**
 * Geometry B finish on one box of an existing mesh.
 * Reads the current studio and writes a new file. The source is not changed.
 *
 *   npx tsx scripts/local-geometry-b.ts <source.obj> <output.obj>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, maskFromField, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";

const sourceFile = process.argv[2];
const outputFile = process.argv[3];
if (!sourceFile || !outputFile) throw new Error("Pass a source obj and a new output obj.");

const boxes = [
  { name: "private lobby, south of D01", minX: -46, maxX: 38, minY: -6, maxY: 56, minZ: -582, maxZ: -562 },
  { name: "private lobby, west of D01", minX: -46, maxX: 2, minY: -6, maxY: 56, minZ: -558, maxZ: -490 },
  { name: "east workspace", minX: 144, maxX: 250, minY: -6, maxY: 56, minZ: -582, maxZ: -490 },
  { name: "workspace north of the southwest finish", minX: 46, maxX: 136, minY: -6, maxY: 56, minZ: -504, maxZ: -420 },
  { name: "north workspace", minX: 50, maxX: 200, minY: -6, maxY: 56, minZ: -400, maxZ: -270 },
];
const voxel = 0.5;
const closeRadius = 1.5;
const thickenRadius = 0.75;
const smoothSigma = 1.25;
const feather = 4;

function readObj(file: string) {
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

async function main() {
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  const mesh = readObj(path.resolve(sourceFile));
  const wasm = await loadBooleanKernel();
  let body = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
  if (body.status() !== "NoError") throw new Error(`source ${body.status()}`);
  const done: { name: string; clipFaces: number; regionFaces: number }[] = [];
  for (const box of boxes) {
    const section = new wasm.CrossSection([[
      [box.minX, box.minZ],
      [box.maxX, box.minZ],
      [box.maxX, box.maxZ],
      [box.minX, box.maxZ],
    ]], "Positive");
    const prism = section.extrude(box.maxY - box.minY);
    section.delete();
    const clipBox = prism.transform([
      1, 0, 0, 0,
      0, 0, 1, 0,
      0, 1, 0, 0,
      0, box.minY, 0, 1,
    ]);
    prism.delete();
    const local = body.intersect(clipBox);
    if (local.status() !== "NoError" || local.isEmpty()) {
      console.log(`${box.name} skipped`);
      clipBox.delete();
      local.delete();
      continue;
    }
    const raw = local.getMesh();
    const stride = raw.numProp || 3;
    const count = raw.vertProperties.length / stride;
    if (raw.triVerts.length < 1500) {
      console.log(`${box.name} skipped, ${raw.triVerts.length / 3} faces`);
      clipBox.delete();
      local.delete();
      continue;
    }
    const positions = new Float32Array(count * 3);
    for (let index = 0; index < count; index += 1) {
      positions[index * 3] = raw.vertProperties[index * stride];
      positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
      positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
    }
    console.log(`${box.name} clip ${raw.triVerts.length / 3} faces, ${elapsed()} s`);
    const grid = gridFor(box, voxel, closeRadius + thickenRadius + 3 * smoothSigma);
    rasterizeSolids(grid, [{ id: box.name, positions, indices: raw.triVerts, faces: raw.triVerts.length / 3, ...box }]);
    const original = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
    let mask = maskFromField(original, -closeRadius);
    let field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
    mask = maskFromField(field, closeRadius);
    field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
    mask = maskFromField(field, -thickenRadius);
    field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
    blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, smoothSigma);
    for (let z = 0; z < grid.nz; z += 1) {
      for (let y = 0; y < grid.ny; y += 1) {
        for (let x = 0; x < grid.nx; x += 1) {
          const worldX = grid.originX + (x + 0.5) * grid.voxel;
          const worldZ = grid.originZ + (z + 0.5) * grid.voxel;
          const edge = Math.min(worldX - box.minX, box.maxX - worldX, worldZ - box.minZ, box.maxZ - worldZ);
          if (edge >= feather) continue;
          const index = x + grid.nx * (y + grid.ny * z);
          const weight = Math.max(0, edge / feather);
          field[index] = original[index] * (1 - weight) + field[index] * weight;
        }
      }
    }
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
    if (extracted.status !== "manifold" || extracted.faces === 0) throw new Error(`${box.name} extract ${extracted.status}`);
    const kept = body.subtract(clipBox);
    clipBox.delete();
    local.delete();
    const patch = wasm.Manifold.ofMesh(new wasm.Mesh({
      numProp: 3,
      vertProperties: extracted.mesh.positions,
      triVerts: extracted.mesh.indices,
    }));
    const joined = kept.add(patch);
    kept.delete();
    patch.delete();
    body.delete();
    if (joined.status() !== "NoError") throw new Error(`${box.name} stitch ${joined.status()}`);
    body = joined;
    done.push({ name: box.name, clipFaces: raw.triVerts.length / 3, regionFaces: extracted.faces });
    console.log(`${box.name} finished ${extracted.faces} faces, ${elapsed()} s`);
  }
  const stitched = body.getMesh();
  body.delete();
  const outStride = stitched.numProp || 3;
  const outCount = stitched.vertProperties.length / outStride;
  const outPositions = new Float32Array(outCount * 3);
  let volume = 0;
  for (let index = 0; index < outCount; index += 1) {
    outPositions[index * 3] = stitched.vertProperties[index * outStride];
    outPositions[index * 3 + 1] = stitched.vertProperties[index * outStride + 1];
    outPositions[index * 3 + 2] = stitched.vertProperties[index * outStride + 2];
  }
  const indices = stitched.triVerts;
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    volume += outPositions[a] * (outPositions[b + 1] * outPositions[c + 2] - outPositions[b + 2] * outPositions[c + 1])
      + outPositions[a + 1] * (outPositions[b + 2] * outPositions[c] - outPositions[b] * outPositions[c + 2])
      + outPositions[a + 2] * (outPositions[b] * outPositions[c + 1] - outPositions[b + 1] * outPositions[c]);
  }
  const destination = path.resolve(outputFile);
  mkdirSync(path.dirname(destination), { recursive: true });
  await writeObj(destination, { positions: outPositions, indices });
  const report = {
    reused: "Geometry B close 1.5, thicken 0.75, gaussian 1.25, voxel 0.5, feather 4, on S2g-sw-b2",
    kept: "southwest box x 42–140, z -582–-508, and the D01 opening",
    source: sourceFile.replaceAll("\\", "/"),
    output: path.relative(process.cwd(), destination).replaceAll("\\", "/"),
    regions: done,
    faces: indices.length / 3,
    volume: Number((volume / 6).toFixed(0)),
    seconds: Number(elapsed()),
  };
  writeFileSync(destination.replace(/\.obj$/, ".json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
