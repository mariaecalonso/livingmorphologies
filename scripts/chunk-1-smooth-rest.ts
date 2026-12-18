/**
 * Independent SMOOTH-6 on the chunk-1 clusters that were not in the three-mesh check.
 * Compares each result with the matching component of stage-3-smooth.obj.
 * Does not write stage meshes.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPosedCluster, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";
import { compareMeshes, smooth6OfCluster } from "../lib/interpretation/lab/chunk-1-v3/build";

const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3");
const checked = new Set(["occ-z15--3", "occ-z17--26", "occ-z16--1u", "occ-z16--21"]);
const ids = [
  "occ-z15--3", "occ-z17--2b", "occ-z15--1h", "occ-z17--27", "occ-z17--26", "occ-z15--5",
  "occ-z15--1", "occ-z17--2g", "occ-z17--2f", "occ-z16--1r", "occ-z16--1q", "occ-z17--2i",
  "occ-z17--2h", "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23",
];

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

function componentsOf(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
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
  const box = boundsOf(mesh);
  return { x: (box.minX + box.maxX) / 2, z: (box.minZ + box.maxZ) / 2 };
}

const stage3 = readObj(join(outDir, "stage-3-smooth.obj"));
const parts = componentsOf(stage3).map((mesh) => ({ mesh, box: boundsOf(mesh), c: centroid(mesh) }));
console.log(`stage 3 components ${parts.length}`);
const rows: { name: string; hausdorff: number; mean: number; component: number }[] = [];
for (const id of ids) {
  if (checked.has(id)) continue;
  console.log(`smooth ${id}`);
  const started = Date.now();
  const posed = loadPosedCluster(id);
  const ours = smooth6OfCluster(posed);
  const c = centroid(posed);
  let best = 0;
  let bestDist = Infinity;
  parts.forEach((part, index) => {
    const dist = Math.hypot(part.c.x - c.x, part.c.z - c.z);
    if (dist < bestDist) { bestDist = dist; best = index; }
  });
  const score = compareMeshes(ours, parts[best].mesh);
  const row = { name: id, hausdorff: score.hausdorff, mean: score.mean, component: best };
  rows.push(row);
  console.log(`  hausdorff ${score.hausdorff.toFixed(4)} mean ${score.mean.toFixed(4)} component ${best} (${((Date.now() - started) / 1000).toFixed(0)}s)`);
  writeFileSync(join(outDir, "smooth-rest-verify.json"), JSON.stringify(rows, null, 2));
}
console.log("rest check done");
