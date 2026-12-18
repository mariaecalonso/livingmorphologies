/**
 * Builds chunk-1-v4 beside chunk-1-v3. Does not write into chunk-1-v3 or chunks.json.
 * Reuses the 17 smoothed components already in chunk-1-v3/stage-3-smooth.obj.
 * Smooths only occ-z17--29, occ-z17--2e, and occ-z17--2c with the same SMOOTH-6 path.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPosedCluster, mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { CELL, addSkirt, cloneGrid, extract, findFeatures, openChains, voxelize, writeObj, type Grid } from "../lib/interpretation/lab/walls-test-2/field";
import { buildSdf, calibrate, smoothField } from "../lib/interpretation/lab/walls-test-3/field-smooth";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";
import {
  buildFloor,
  rebuildFromBoundary,
  roomPolygons,
  setDesignerZones,
  useRebuildOutput,
} from "../lib/interpretation/lab/chunk-1-v3/from-boundary";

const kept = [
  "occ-z15--3", "occ-z15--1h", "occ-z15--5", "occ-z15--1",
  "occ-z16--1r", "occ-z16--1q", "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23",
  "occ-z17--2b", "occ-z17--27", "occ-z17--26", "occ-z17--2g", "occ-z17--2f", "occ-z17--2i", "occ-z17--2h",
];
const added = ["occ-z17--29", "occ-z17--2e", "occ-z17--2c"];
const v3 = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3");
const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
const reusedDir = join(outDir, "reused-smooth");

function sha(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function componentsOf(mesh: Mesh) {
  const parent = new Int32Array(mesh.positions.length / 3);
  for (let i = 0; i < parent.length; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const unite = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) { unite(ix[i], ix[i + 1]); unite(ix[i], ix[i + 2]); }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    const list = groups.get(root);
    if (list) list.push(ix[i], ix[i + 1], ix[i + 2]);
    else groups.set(root, [ix[i], ix[i + 1], ix[i + 2]]);
  }
  const parts: Mesh[] = [];
  for (const faces of groups.values()) {
    if (faces.length < 30) continue;
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let id = map.get(vertex);
      if (id === undefined) {
        id = positions.length / 3;
        map.set(vertex, id);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(id);
    }
    parts.push({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
  }
  return parts;
}

function centroid(mesh: Mesh) {
  let x = 0, z = 0, n = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) { x += mesh.positions[i]; z += mesh.positions[i + 2]; n += 1; }
  return { x: x / n, z: z / n };
}

function boundsOf(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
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

/** Same raised-cap voxelize as chunk-1-v3/build.ts, without writing that folder's log. */
function voxelizeWide(mesh: Mesh, pad = 5): Grid {
  const box = boundsOf(mesh);
  const ox = Math.floor((box.minX - pad) / CELL) * CELL;
  const oy = Math.floor((Math.min(0, box.minY) - 2) / CELL) * CELL;
  const oz = Math.floor((box.minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / CELL) + 1;
  if (nx * ny * nz > 40_000_000) throw new Error(`Grid ${nx}x${ny}x${nz} is too large even at the raised cap`);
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
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    const z = Math.floor(i / (nx * ny));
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

function voxelizeSame(mesh: Mesh) {
  try {
    return voxelize(mesh);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("too large")) throw error;
    console.log(`  same 0.25 ft voxelize, cell cap raised (${error.message})`);
    return voxelizeWide(mesh);
  }
}

function l1Of(mesh: Mesh) {
  const grid = voxelizeSame(mesh);
  const skirt = cloneGrid(grid);
  addSkirt(skirt);
  return extract(skirt, 8, 2);
}

function smooth6(mesh: Mesh) {
  const l1 = l1Of(mesh);
  const features = findFeatures(voxelizeSame(l1));
  const volume = meshVolume(l1);
  const field = buildSdf(l1);
  calibrate(field, volume);
  return smoothField(field, 6, volume, features, 1.5).mesh;
}

function minGap(a: Mesh, b: Mesh) {
  const take = (mesh: Mesh) => {
    const count = mesh.positions.length / 3;
    const step = Math.max(1, Math.floor(count / 2000));
    const pts: number[] = [];
    for (let i = 0; i < mesh.positions.length; i += 3 * step) pts.push(mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]);
    return pts;
  };
  const pa = take(a);
  const pb = take(b);
  let best = Infinity;
  for (let i = 0; i < pa.length; i += 3) {
    for (let j = 0; j < pb.length; j += 3) {
      const dx = pa[i] - pb[j], dy = pa[i + 1] - pb[j + 1], dz = pa[i + 2] - pb[j + 2];
      const d = dx * dx + dy * dy + dz * dz;
      if (d < best) best = d;
    }
  }
  return Math.sqrt(best);
}

function countOpenings(file: string) {
  const rows = JSON.parse(readFileSync(file, "utf8")) as { klass: string; rooms: string[] }[];
  const tally = { passage: 0, niche: 0, window: 0, closed: 0, unassigned: 0, total: rows.length };
  for (const row of rows) {
    if (row.klass === "passage" || row.klass === "niche" || row.klass === "window" || row.klass === "closed") tally[row.klass] += 1;
    if (row.rooms.includes("unassigned")) tally.unassigned += 1;
  }
  return tally;
}

async function main() {
  mkdirSync(reusedDir, { recursive: true });
  for (const name of readdirSync(reusedDir)) if (name.endsWith(".obj")) unlinkSync(join(reusedDir, name));
  const sourceSmooth = join(v3, "stage-3-smooth.obj");
  const sourceClusters = join(v3, "stage-2-clusters.obj");
  const sourceHash = sha(sourceSmooth);
  console.log(`v3 stage-3 sha256 ${sourceHash}`);
  const parts = componentsOf(readObj(sourceSmooth));
  const boxes = kept.map((id) => ({ id, c: centroid(loadPosedCluster(id)) }));
  const claimed = new Set<number>();
  const assignment: { id: string; file: string; component: number }[] = [];
  for (const item of boxes) {
    let best = 0, dist = Infinity;
    parts.forEach((mesh, index) => {
      const c = centroid(mesh);
      const d = Math.hypot(c.x - item.c.x, c.z - item.c.z);
      if (d < dist) { dist = d; best = index; }
    });
    claimed.add(best);
    const file = join(reusedDir, `${item.id}.obj`);
    assignment.push({ id: item.id, file, component: best });
    console.log(`assign ${item.id} component ${best} centroid distance ${dist.toFixed(2)} ft`);
  }
  const filesByComponent = new Map<number, string>();
  for (let index = 0; index < parts.length; index += 1) {
    const owners = assignment.filter((row) => row.component === index).map((row) => row.id);
    const file = join(reusedDir, `${(owners.length ? owners.join("+") : `component-${index}`)}.obj`);
    filesByComponent.set(index, file);
    for (const row of assignment) if (row.component === index) row.file = file;
    await writeObj(file, parts[index]);
  }
  const written = [...filesByComponent.values()];
  const before = Object.fromEntries(written.map((file) => [file.slice(reusedDir.length + 1), sha(file)]));
  writeFileSync(join(outDir, "reused-hashes-before.json"), JSON.stringify({ sourceStage3: sourceHash, files: before, assignment }, null, 2));
  console.log(`wrote ${written.length} reused smooth files from ${parts.length} components`);

  const fresh: Mesh[] = [];
  for (const id of added) {
    console.log(`smooth ${id}`);
    const mesh = smooth6(loadPosedCluster(id));
    fresh.push(mesh);
    await writeObj(join(outDir, `${id}-smooth.obj`), mesh);
    console.log(`  ${id} volume ${meshVolume(mesh).toFixed(0)}`);
  }
  const twoC = fresh[2];
  const twoI = parts[assignment.find((row) => row.id === "occ-z17--2i")!.component];
  const gap = minGap(twoC, twoI);
  console.log(`gap occ-z17--2c to occ-z17--2i smooth ${gap.toFixed(2)} ft`);

  const reusedMeshes = parts;
  await writeObj(join(outDir, "stage-3-smooth.obj"), mergeMeshes([...reusedMeshes, ...fresh]));
  await writeObj(join(outDir, "stage-2-clusters.obj"), mergeMeshes([
    readObj(sourceClusters),
    ...added.map((id) => loadPosedCluster(id)),
  ]));
  const after = Object.fromEntries(written.map((file) => [file.slice(reusedDir.length + 1), sha(file)]));
  const same = written.every((file) => before[file.slice(reusedDir.length + 1)] === after[file.slice(reusedDir.length + 1)]);
  const sourceUntouched = sha(sourceSmooth) === sourceHash;
  writeFileSync(join(outDir, "reused-hashes-after.json"), JSON.stringify({ same, sourceUntouched, sourceStage3: sha(sourceSmooth), files: after }, null, 2));
  if (!same || !sourceUntouched) throw new Error("reused smooth meshes changed");
  console.log("reused hashes identical");

  useRebuildOutput(outDir);
  setDesignerZones(true);
  const roomsHere = roomPolygons();
  const floor = await buildFloor(readObj(join(outDir, "stage-3-smooth.obj")), roomsHere.polys);
  console.log(`untrimmed floor ${floor.area}`);
  const built = await rebuildFromBoundary({ outDir, writeCatalogue: false });
  const complete = readObj(join(outDir, "stage-7-complete.obj"));
  const chains = [openChains(complete, 4.01), openChains(complete, 12.01), openChains(complete, 24.01)];
  const openings = countOpenings(join(outDir, "openings.json"));
  const report = {
    clusters: 20,
    reusedFiles: written.length,
    componentsInV3Smooth: parts.length,
    gapFt: gap,
    floorUntrimmed: floor.area,
    floorTrimmed: built.floorArea,
    volume: meshVolume(complete),
    chains,
    openings,
    hashesIdentical: same && sourceUntouched,
  };
  writeFileSync(join(outDir, "v4-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
