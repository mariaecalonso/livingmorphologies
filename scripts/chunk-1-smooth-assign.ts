/** Which stage-3 component sits on each cluster. No smoothing. */
import { join } from "node:path";
import { loadPosedCluster, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3");
const ids = [
  "occ-z15--3", "occ-z17--2b", "occ-z15--1h", "occ-z17--27", "occ-z17--26", "occ-z15--5",
  "occ-z15--1", "occ-z17--2g", "occ-z17--2f", "occ-z16--1r", "occ-z16--1q", "occ-z17--2i",
  "occ-z17--2h", "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23",
];

function boundsOf(mesh: Mesh) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1];
    if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2];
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
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const ra = find(ix[i]); const rb = find(ix[i + 1]); const rc = find(ix[i + 2]);
    if (ra !== rb) parent[rb] = ra;
    if (ra !== rc) parent[find(ix[i + 2])] = find(ix[i]);
  }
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

const parts = componentsOf(readObj(join(outDir, "stage-3-smooth.obj")));
const rows = parts.map((mesh, index) => {
  const box = boundsOf(mesh);
  return {
    index,
    verts: mesh.positions.length / 3,
    volume: Math.round(meshVolume(mesh)),
    cx: (box.minX + box.maxX) / 2,
    cz: (box.minZ + box.maxZ) / 2,
    span: Math.hypot(box.maxX - box.minX, box.maxZ - box.minZ),
  };
});
console.log(JSON.stringify(rows, null, 2));
for (const id of ids) {
  const box = boundsOf(loadPosedCluster(id));
  const cx = (box.minX + box.maxX) / 2;
  const cz = (box.minZ + box.maxZ) / 2;
  const ranked = rows.map((row) => ({ index: row.index, d: Math.hypot(row.cx - cx, row.cz - cz), volume: row.volume }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 2);
  console.log(`${id} nearest ${ranked.map((row) => `#${row.index} ${row.d.toFixed(1)}ft vol ${row.volume}`).join(" | ")}`);
}
