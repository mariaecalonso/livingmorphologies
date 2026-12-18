/**
 * Rebuilds chunk-1-v4 Smooth without the ground skirt.
 * Writes stage-3-smooth-fixed.obj and smooth-fix-report.json.
 * Does not modify existing stage files. SMOOTH-6 stays cell 0.5 ft, sigma 1.5 ft, surface nets, Taubin lambda 0.33 / mu -0.34.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPosedCluster, mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { CELL, extract, findFeatures, type Grid } from "../lib/interpretation/lab/walls-test-2/field";
import { buildSdf, calibrate, smoothField } from "../lib/interpretation/lab/walls-test-3/field-smooth";
import { meshVolume } from "../lib/interpretation/lab/walls-test-3/smooth";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";

const ids = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];
const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");

function bounds(mesh: Mesh) {
  const p = mesh.positions;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function shiftY(mesh: Mesh, dy: number): Mesh {
  const positions = Float32Array.from(mesh.positions);
  for (let i = 1; i < positions.length; i += 3) positions[i] += dy;
  return { positions, indices: mesh.indices };
}

/** Same 0.25 ft voxel fill as voxelize, padded around the cluster on every side. The ground clamp is not applied. */
function voxelizePadded(mesh: Mesh, pad = 5): Grid {
  const box = bounds(mesh);
  const ox = Math.floor((box.minX - pad) / CELL) * CELL;
  const oy = Math.floor((box.minY - pad) / CELL) * CELL;
  const oz = Math.floor((box.minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / CELL) + 1;
  if (nx * ny * nz > 40_000_000) throw new Error(`Grid ${nx}x${ny}x${nz} is too large`);
  const g: Grid = { ox, oy, oz, nx, ny, nz, solid: new Uint8Array(nx * ny * nz) };
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const p = mesh.positions;
  const ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / CELL);
    const j = Math.round((y - oy) / CELL);
    const k = Math.round((z - oz) / CELL);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return;
    g.solid[at(i, j, k)] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const edge = Math.max(Math.hypot(abx, aby, abz), Math.hypot(acx, acy, acz), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (CELL * 0.75)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + abx * su + acx * sv, ay + aby * su + acy * sv, az + abz * su + acz * sv);
    }
  }
  const shell = g.solid;
  const dilated = new Uint8Array(shell.length);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (!shell[at(x, y, z)]) continue;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx >= 0 && yy >= 0 && zz >= 0 && xx < nx && yy < ny && zz < nz) dilated[at(xx, yy, zz)] = 1;
    }
  }
  const outside = new Uint8Array(shell.length);
  const queue: number[] = [];
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = at(x, y, z);
    if (outside[i] || dilated[i]) return;
    outside[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) push(x, y, z);
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  let interior = 0;
  for (let i = 0; i < outside.length; i += 1) {
    g.solid[i] = outside[i] ? 0 : 1;
    if (g.solid[i] && !dilated[i]) interior += 1;
  }
  if (interior < 30) g.solid.set(dilated);
  return g;
}

function signedVolume(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  let cx = 0, cy = 0, cz = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) { cx += p[i]; cy += p[i + 1]; cz += p[i + 2]; n += 1; }
  cx /= n; cy /= n; cz /= n;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz;
    const bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz;
    const cx2 = p[c] - cx, cy2 = p[c + 1] - cy, cz2 = p[c + 2] - cz;
    v += ax * (by * cz2 - bz * cy2) - ay * (bx * cz2 - bz * cx2) + az * (bx * cy2 - by * cx2);
  }
  return v / 6;
}

function flip(mesh: Mesh): Mesh {
  const indices = Uint32Array.from(mesh.indices);
  for (let i = 0; i < indices.length; i += 3) {
    const swap = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = swap;
  }
  return { positions: mesh.positions, indices };
}

function smoothIsolated(mesh: Mesh) {
  const source = signedVolume(mesh) < 0 ? flip(mesh) : mesh;
  const box = bounds(source);
  const grid = voxelizePadded(source);
  const l1 = extract(grid, 8, 2);
  const lift = Math.max(0, 14 - bounds(l1).minY);
  const raised = shiftY(l1, lift);
  const features = findFeatures(voxelizePadded(raised));
  const volume = meshVolume(l1);
  const field = buildSdf(raised);
  calibrate(field, volume);
  let smoothed = smoothField(field, 6, volume, features, 1.5).mesh;
  smoothed = shiftY(smoothed, -lift);
  const limit = box.minY - 0.5;
  let clamped = 0;
  const positions = Float32Array.from(smoothed.positions);
  for (let i = 1; i < positions.length; i += 3) if (positions[i] < limit) { positions[i] = limit; clamped += 1; }
  let result: Mesh = { positions, indices: smoothed.indices };
  if (signedVolume(result) < 0) result = flip(result);
  return { mesh: result, clamped, originalMinY: box.minY, originalMaxY: box.maxY, gridBottom: grid.oy };
}

async function main() {
const parts: Mesh[] = [];
const notes: { id: string; originalMinY: number; smoothMinY: number; dropFt: number; clamped: number; volume: number }[] = [];
for (const id of ids) {
  console.log(`smooth ${id}`);
  const posed = loadPosedCluster(id);
  const done = smoothIsolated(posed);
  const box = bounds(done.mesh);
  notes.push({
    id,
    originalMinY: Math.round(done.originalMinY * 100) / 100,
    smoothMinY: Math.round(box.minY * 100) / 100,
    dropFt: Math.round((done.originalMinY - box.minY) * 100) / 100,
    clamped: done.clamped,
    volume: Math.round(meshVolume(done.mesh)),
  });
  console.log(`  y ${notes[notes.length - 1].originalMinY} -> ${notes[notes.length - 1].smoothMinY} clamped ${done.clamped}`);
  parts.push(done.mesh);
}
const merged = mergeMeshes(parts);
await writeObj(join(dir, "stage-3-smooth-fixed.obj"), merged);
writeFileSync(join(dir, "smooth-fix-notes.json"), JSON.stringify(notes, null, 2));
console.log(JSON.stringify(notes, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
