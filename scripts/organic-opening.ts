/**
 * One organic opening at the private-lobby door D01 / path P03.
 * The throat contains the existing 10 ft by 12 ft clearance. The profile
 * is a parabola, wider at the mouth, blended into the wall by the same
 * polynomial smooth intersection used for the floor fillet.
 *
 *   npx tsx scripts/organic-opening.ts <source.obj> <output.obj>
 *
 * The source file is only read. The output is a new file.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";

const sourceFile = process.argv[2];
const outputFile = process.argv[3];
if (!sourceFile || !outputFile) throw new Error("Pass a source obj and a new output obj.");

const door = process.argv[4] ? JSON.parse(readFileSync(process.argv[4], "utf8")) : {
  id: "D01",
  x: 10.01,
  z: -541.84,
  dx: 0.690940081083193,
  dz: -0.7229120308535132,
  halfThickness: 7.6,
  clearanceWidth: 10,
  clearanceHeight: 12,
  throatHalfWidth: 8.2,
  crown: 14.5,
};
door.throatHalfWidth = door.throatHalfWidth ?? 8.2 * (door.clearanceWidth / 10);
door.crown = door.crown ?? 14.5 * (door.clearanceHeight / 12);
const voxel = 0.25;
const blend = 2.75;
const smoothSigma = 1.25;
const span = door.dx * door.dx + door.dz * door.dz;
door.dx /= Math.sqrt(span);
door.dz /= Math.sqrt(span);

function profile(u: number, y: number, a: number, h: number) {
  const samples = 28;
  let distance = Infinity;
  let previousU = -a;
  let previousY = 0;
  for (let step = 1; step <= samples; step += 1) {
    const nextU = -a + (2 * a * step) / samples;
    const nextY = h * (1 - (nextU / a) ** 2);
    const abx = nextU - previousU;
    const aby = nextY - previousY;
    const length = abx * abx + aby * aby || 1;
    const t = Math.max(0, Math.min(1, ((u - previousU) * abx + (y - previousY) * aby) / length));
    distance = Math.min(distance, Math.hypot(u - (previousU + abx * t), y - (previousY + aby * t)));
    previousU = nextU;
    previousY = nextY;
  }
  const curve = h * (1 - (u / a) ** 2);
  const inside = y >= -0.15 && y <= curve && Math.abs(u) <= a;
  return inside ? distance : -distance;
}

function openingField(s: number, u: number, y: number) {
  const reach = Math.min(1, Math.abs(s) / door.halfThickness);
  const flare = 1 + 0.48 * reach * reach;
  const a = door.throatHalfWidth * flare;
  const h = door.crown * flare;
  const section = profile(u, y, a, h);
  const depth = door.halfThickness + 5 - Math.abs(s);
  return Math.min(section, depth);
}

function smoothSubtract(wall: number, voidInside: number, radius: number) {
  const outside = -voidInside;
  const blendSpan = Math.max(radius - Math.abs(wall - outside), 0) / radius;
  return Math.min(wall, outside) - blendSpan * blendSpan * radius * 0.25;
}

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

function frame(x: number, y: number, z: number) {
  const s = (x - door.x) * door.dx + (z - door.z) * door.dz;
  const u = (x - door.x) * -door.dz + (z - door.z) * door.dx;
  return { s, u, y };
}

async function main() {
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  const mesh = readObj(path.resolve(sourceFile));
  console.log(`source ${mesh.indices.length / 3} faces, ${elapsed()} s`);
  const corners: [number, number, number][] = [];
  for (const s of [-18, 18]) {
    for (const u of [-16, 16]) {
      for (const y of [-3, 22]) {
        corners.push([door.x + door.dx * s + -door.dz * u, y, door.z + door.dz * s + door.dx * u]);
      }
    }
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const [x, y, z] of corners) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  const wasm = await loadBooleanKernel();
  const body = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
  if (body.status() !== "NoError") throw new Error(`source ${body.status()}`);
  const section = new wasm.CrossSection([[
    [minX, minZ],
    [maxX, minZ],
    [maxX, maxZ],
    [minX, maxZ],
  ]], "Positive");
  const prism = section.extrude(maxY - minY);
  section.delete();
  // CrossSection is XY and extrude travels +Z. Stand that prism up so Z becomes world Y.
  const box = prism.transform([
    1, 0, 0, 0,
    0, 0, 1, 0,
    0, 1, 0, 0,
    0, minY, 0, 1,
  ]);
  prism.delete();
  const local = body.intersect(box);
  if (local.status() !== "NoError") throw new Error(`local clip ${local.status()}`);
  const raw = local.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = raw.vertProperties[index * stride];
    positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
    positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
  }
  const localMesh = { id: door.id, positions, indices: raw.triVerts, faces: raw.triVerts.length / 3, minX, minY, minZ, maxX, maxY, maxZ };
  console.log(`clip ${localMesh.faces} faces, ${elapsed()} s`);
  const grid = gridFor(localMesh, voxel, voxel);
  rasterizeSolids(grid, [localMesh]);
  const wall = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
  const carved = wall.slice();
  const weight = new Float32Array(wall.length);
  for (let z = 0; z < grid.nz; z += 1) {
    for (let y = 0; y < grid.ny; y += 1) {
      for (let x = 0; x < grid.nx; x += 1) {
        const index = x + grid.nx * (y + grid.ny * z);
        const worldX = grid.originX + (x + 0.5) * grid.voxel;
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        const worldZ = grid.originZ + (z + 0.5) * grid.voxel;
        const point = frame(worldX, worldY, worldZ);
        const opening = openingField(point.s, point.u, point.y);
        const influence = opening > -0.5 ? 1 : Math.max(0, 1 - (-opening - 0.5) / 4);
        weight[index] = influence;
        if (influence <= 0) continue;
        const opened = smoothSubtract(wall[index], opening, blend);
        carved[index] = wall[index] * (1 - influence) + opened * influence;
      }
    }
  }
  const smoothed = carved.slice();
  blurField(smoothed, grid.nx, grid.ny, grid.nz, grid.voxel, smoothSigma);
  for (let index = 0; index < carved.length; index += 1) {
    const influence = weight[index];
    carved[index] = influence > 0.2 ? wall[index] * (1 - influence) + smoothed[index] * influence : wall[index];
  }
  const removal = new Uint8Array(wall.length);
  for (let index = 0; index < wall.length; index += 1) {
    if (weight[index] > 0.55 && wall[index] > 0.15 && carved[index] < -0.05) removal[index] = 1;
  }
  let removedCells = 0;
  for (let index = 0; index < removal.length; index += 1) removedCells += removal[index];
  if (removedCells < 20) throw new Error("The opening cutter did not meet the wall.");
  const cutterField = signedDistance(removal, grid.nx, grid.ny, grid.nz, grid.voxel);
  blurField(cutterField, grid.nx, grid.ny, grid.nz, grid.voxel, 0.55);
  const extracted = await extractSurface({
    values: cutterField,
    originX: grid.originX,
    originY: grid.originY,
    originZ: grid.originZ,
    voxel: grid.voxel,
    nx: grid.nx,
    ny: grid.ny,
    nz: grid.nz,
  }, 80_000);
  if (extracted.status !== "manifold" || extracted.faces === 0) throw new Error(`opening extract ${extracted.status}, ${extracted.faces} faces`);
  console.log(`cutter ${extracted.faces} faces, removed ${removedCells} cells, ${elapsed()} s`);
  box.delete();
  local.delete();
  const cutter = wasm.Manifold.ofMesh(new wasm.Mesh({
    numProp: 3,
    vertProperties: extracted.mesh.positions,
    triVerts: extracted.mesh.indices,
  }));
  if (cutter.status() !== "NoError") throw new Error(`cutter ${cutter.status()}`);
  const joined = body.subtract(cutter);
  cutter.delete();
  body.delete();
  if (joined.status() !== "NoError") throw new Error(`stitch ${joined.status()}`);
  const stitched = joined.getMesh();
  const outStride = stitched.numProp || 3;
  const outCount = stitched.vertProperties.length / outStride;
  const outPositions = new Float32Array(outCount * 3);
  for (let index = 0; index < outCount; index += 1) {
    outPositions[index * 3] = stitched.vertProperties[index * outStride];
    outPositions[index * 3 + 1] = stitched.vertProperties[index * outStride + 1];
    outPositions[index * 3 + 2] = stitched.vertProperties[index * outStride + 2];
  }
  joined.delete();
  const destination = path.resolve(outputFile);
  mkdirSync(path.dirname(destination), { recursive: true });
  await writeObj(destination, { positions: outPositions, indices: stitched.triVerts });
  const openAt = (u: number, y: number) => openingField(0, u, y) > 0;
  const report = {
    door: door.id,
    place: "Lobby 6, private staff lobby, where P03 crosses the wall",
    source: sourceFile.replaceAll("\\", "/"),
    output: path.relative(process.cwd(), destination).replaceAll("\\", "/"),
    method: "smooth cutter subtracted from the original mesh; surrounding surface is not remeshed",
    blendFt: blend,
    voxelFt: voxel,
    smoothSigma,
    clearance: {
      width: door.clearanceWidth,
      height: door.clearanceHeight,
      holdsAtThroat: openAt(door.clearanceWidth / 2 - 0.2, 7) && openAt(0, door.clearanceHeight - 0.2),
      crownClosed: !openAt(0, 16),
    },
    faces: stitched.triVerts.length / 3,
    seconds: Number(elapsed()),
  };
  writeFileSync(destination.replace(/\.obj$/, ".json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
