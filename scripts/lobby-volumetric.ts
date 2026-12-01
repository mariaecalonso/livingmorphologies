import { mkdirSync, readFileSync, writeFileSync, openSync, writeSync, closeSync, copyFileSync, existsSync } from "node:fs";
import { readPlacedMesh } from "@/lib/interpretation/engine/source-mesh";
import {
  buildDistanceLattice,
  blurDistanceLattice,
  dropDetachedSpecks,
  extractDistanceLattice,
  filmWrapAssembly,
  smoothStitchedSurface,
  type DistanceLattice,
} from "@/lib/skill4/film-wrap";
import type { IsoMesh } from "@/lib/scan/isomesh";

const LOBBY = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"];
const CELL = 2.2;
const GROWTH_FT = 5.2;
const CLEARANCE_FT = 8;
const pockets = JSON.parse(readFileSync("C:/Users/renat/AppData/Local/Temp/lobby-resolution/pockets.json", "utf8")).pockets as Array<{
  areaSf: number;
  centroid: [number, number];
  ring: Array<[number, number]>;
}>;
const spaces = [...pockets].sort((left, right) => right.areaSf - left.areaSf).slice(0, 3)
  .map((pocket, index) => ({ id: `P${index + 1}`, ring: pocket.ring, centroid: pocket.centroid, areaSf: pocket.areaSf }));

function inside(ring: Array<[number, number]>, x: number, z: number) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi) hit = !hit;
  }
  return hit;
}

function nearPocket(x: number, z: number) {
  if (spaces.some((pocket) => inside(pocket.ring, x, z))) return true;
  for (const pocket of spaces) {
    for (const [rx, rz] of pocket.ring) if (Math.hypot(x - rx, z - rz) < 14) return true;
  }
  return false;
}

const meshes = LOBBY.map((id) => {
  const mesh = readPlacedMesh(id);
  if (!mesh) throw new Error(`Missing ${id}`);
  return { id, positions: mesh.positions, indices: mesh.indices, triangles: mesh.indices.length / 3 };
});
console.log("triangles", meshes.map((mesh) => `${mesh.id}:${mesh.triangles}`).join(" "));

const lattice = buildDistanceLattice(meshes, CELL);
if (!lattice) throw new Error("The parent distance lattice was not built.");
const source = Float32Array.from(lattice.distance);
const grown = grow(lattice, source);
const extracted = extractDistanceLattice(grown);
if (!extracted) throw new Error("The grown field did not produce a surface.");
const growthOnly = keepOutside(extracted.mesh, lattice, source, 0.8);
const specks = dropDetachedSpecks(growthOnly);
const wrapped = filmWrapAssembly([{ positions: specks.mesh.positions, indices: specks.mesh.indices }], CELL, 1, 1);
const refined = smoothStitchedSurface(wrapped?.mesh ?? specks.mesh, CELL, 6);
const pocketsAfter = spaces.map((pocket) => clearance(pocket.ring, lattice, source, grown));

const record = {
  contract: "lobby-volumetric-provisional-v1",
  status: "provisional",
  approved: false,
  acceptedModel: false,
  experiment: true,
  method: "Directional offset of the existing film-wrap distance lattice. Growth is applied only on upward exterior samples near the three pockets. Pocket air below 8 ft is restored before extraction. Film wrap and seam smoothing run on the grown skin only.",
  kernels: {
    parentVolume: "buildDistanceLattice",
    blend: "one signed field, so overlapping growth is a union; smooth-min of two meshes was not used because the bodies already share this lattice",
    carve: "pocket columns below 8 ft forced back to the source distance",
    filmWrap: wrapped ? "filmWrapAssembly close 1 erode 1 on the grown skin" : "film wrap returned nothing; the smoothed grown skin is the refinement input",
    seam: "smoothStitchedSurface",
  },
  parameters: { cellFt: CELL, growthFt: GROWTH_FT, bandFt: Number((CELL * 3).toFixed(2)), clearanceFt: CLEARANCE_FT, upwardNormal: 0.35 },
  lattice: { gx: lattice.gx, gy: lattice.gy, gz: lattice.gz },
  result: {
    sourceTriangles: meshes.reduce((sum, mesh) => sum + mesh.triangles, 0),
    grownTriangles: specks.mesh.indices.length / 3,
    droppedSpecks: specks.droppedComponents,
    wrapTriangles: wrapped?.mesh.triangles ?? 0,
    refinedTriangles: refined.indices.length / 3,
    wrapAdopted: wrapped?.check.adopted ?? false,
    pockets: pocketsAfter,
  },
  missing: pocketsAfter.some((pocket) => pocket.remainingGapFt > 8)
    ? "The distance lattice stores a band of three cells. A fine cell cannot carry a 15–30 ft growth, and a cell large enough to bridge a pocket erases the morphology. A sparse long-range level set, which OpenVDB supplies, is the missing operation."
    : "",
  unresolved: [
    "Void outer shell is unverified. This experiment is not accepted.",
    "A07 is read only and is not replaced by the extracted skin.",
  ],
};
console.log(JSON.stringify(record.result));
console.log(record.missing);

const dir = "C:\\Users\\renat\\AppData\\Local\\Temp\\lobby-volume";
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}\\record.json`, JSON.stringify(record, null, 2));
writeFileSync("c:/Users/renat/livingmorphologies-main/data/interpretation/lobby-volumetric-provisional.json", JSON.stringify(record));
const sourceScene = "C:\\Users\\renat\\AppData\\Local\\Temp\\lobby-architecture\\scene.bin";
if (existsSync(sourceScene)) copyFileSync(sourceScene, `${dir}\\scene.bin`);
for (const file of ["three.module.js", "three.core.js"]) {
  const from = `C:\\Users\\renat\\AppData\\Local\\Temp\\lobby-architecture\\${file}`;
  if (existsSync(from)) copyFileSync(from, `${dir}\\${file}`);
}
const fd = openSync(`${dir}\\arch.bin`, "w");
writeSync(fd, Buffer.alloc(4));
pack("grown", specks.mesh, fd);
pack("wrap", wrapped?.mesh ?? specks.mesh, fd);
pack("refined", refined, fd);
const count = Buffer.alloc(4);
count.writeUInt32LE(3, 0);
writeSync(fd, count, 0, 4, 0);
closeSync(fd);

function grow(lattice: DistanceLattice, original: Float32Array): DistanceLattice {
  const distance = Float32Array.from(original);
  const { gx, gy, gz, originX, originY, originZ, cell } = lattice;
  const at = (x: number, y: number, z: number) => original[x + gx * (y + gy * z)];
  for (let z = 1; z < gz - 1; z += 1) {
    for (let y = 1; y < gy - 1; y += 1) {
      for (let x = 1; x < gx - 1; x += 1) {
        const index = x + gx * (y + gy * z);
        const value = original[index];
        const wy = originY + y * cell;
        const wx = originX + x * cell;
        const wz = originZ + z * cell;
        if (spaces.some((pocket) => inside(pocket.ring, wx, wz)) && wy < CLEARANCE_FT + 0.4) continue;
        if (value <= 0.4 || value > cell * 2.8) continue;
        if (wy < CLEARANCE_FT || !nearPocket(wx, wz)) continue;
        const gx0 = at(x + 1, y, z) - at(x - 1, y, z);
        const gy0 = at(x, y + 1, z) - at(x, y - 1, z);
        const gz0 = at(x, y, z + 1) - at(x, y, z - 1);
        const length = Math.hypot(gx0, gy0, gz0);
        if (length < 1e-4) continue;
        const upward = gy0 / length;
        if (upward < 0.35) continue;
        const amount = GROWTH_FT * Math.min(1, (upward - 0.35) / 0.4);
        distance[index] = value - amount;
      }
    }
  }
  const blurred = blurDistanceLattice({ ...lattice, distance }, 1);
  const carved = blurred.distance;
  for (let z = 0; z < gz; z += 1) {
    for (let y = 0; y < gy; y += 1) {
      const wy = originY + y * cell;
      if (wy >= CLEARANCE_FT + 0.4) continue;
      for (let x = 0; x < gx; x += 1) {
        const wx = originX + x * cell;
        const wz = originZ + z * cell;
        if (!spaces.some((pocket) => inside(pocket.ring, wx, wz))) continue;
        const index = x + gx * (y + gy * z);
        if (original[index] > 0) carved[index] = Math.max(carved[index], original[index]);
      }
    }
  }
  return { ...blurred, distance: carved };
}

function keepOutside(mesh: IsoMesh, lattice: DistanceLattice, original: Float32Array, minimum: number): IsoMesh {
  const { gx, gy, originX, originY, originZ, cell } = lattice;
  const sample = (x: number, y: number, z: number) => {
    const ix = Math.round((x - originX) / cell);
    const iy = Math.round((y - originY) / cell);
    const iz = Math.round((z - originZ) / cell);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= gx || iy >= gy || iz >= lattice.gz) return 1e6;
    return original[ix + gx * (iy + gy * iz)];
  };
  const positions: number[] = [];
  const indices: number[] = [];
  const map = new Map<number, number>();
  const use = (index: number) => {
    const found = map.get(index);
    if (found != null) return found;
    const next = positions.length / 3;
    map.set(index, next);
    positions.push(mesh.positions[index * 3], mesh.positions[index * 3 + 1], mesh.positions[index * 3 + 2]);
    return next;
  };
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const corners = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    const x = (mesh.positions[corners[0] * 3] + mesh.positions[corners[1] * 3] + mesh.positions[corners[2] * 3]) / 3;
    const y = (mesh.positions[corners[0] * 3 + 1] + mesh.positions[corners[1] * 3 + 1] + mesh.positions[corners[2] * 3 + 1]) / 3;
    const z = (mesh.positions[corners[0] * 3 + 2] + mesh.positions[corners[1] * 3 + 2] + mesh.positions[corners[2] * 3 + 2]) / 3;
    if (sample(x, y, z) < minimum) continue;
    indices.push(use(corners[0]), use(corners[1]), use(corners[2]));
  }
  return {
    positions: Float32Array.from(positions),
    normals: new Float32Array(positions.length),
    indices: Uint32Array.from(indices),
    triangles: indices.length / 3,
  };
}

function clearance(ring: Array<[number, number]>, lattice: DistanceLattice, original: Float32Array, grownField: DistanceLattice) {
  const { gx, gy, originX, originY, originZ, cell } = lattice;
  const sample = (field: Float32Array, x: number, y: number, z: number) => {
    const ix = Math.round((x - originX) / cell);
    const iy = Math.round((y - originY) / cell);
    const iz = Math.round((z - originZ) / cell);
    if (ix < 1 || iy < 1 || iz < 1 || ix >= gx - 1 || iy >= gy - 1 || iz >= lattice.gz - 1) return null;
    return field[ix + gx * (iy + gy * iz)];
  };
  let probed = 0;
  let filled = 0;
  let minGap = Infinity;
  for (let z = originZ; z < originZ + lattice.gz * cell; z += 4) {
    for (let x = originX; x < originX + gx * cell; x += 4) {
      if (!inside(ring, x, z)) continue;
      const before = sample(original, x, 12, z);
      const after = sample(grownField.distance, x, 12, z);
      if (before == null || after == null || before > cell * 3) continue;
      probed += 1;
      if (after < 0) filled += 1;
      minGap = Math.min(minGap, Math.max(0, after));
    }
  }
  return {
    probed,
    filled,
    remainingGapFt: Number.isFinite(minGap) ? Number(minGap.toFixed(2)) : null,
  };
}

function pack(name: string, mesh: IsoMesh, fd: number) {
  const nameBytes = Buffer.from(name);
  const header = Buffer.alloc(16);
  header.writeUInt32LE(nameBytes.length, 0);
  header.writeUInt32LE(mesh.positions.length / 3, 4);
  header.writeUInt32LE(mesh.indices.length, 8);
  writeSync(fd, header);
  writeSync(fd, nameBytes);
  writeSync(fd, Buffer.alloc((4 - (nameBytes.length % 4)) % 4));
  writeSync(fd, Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength));
  writeSync(fd, Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength));
}
