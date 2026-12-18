/** Match each fixed component to its cluster and compare column undersides with the old smooth. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPosedCluster, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const ids = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];
const oldFile: Record<string, string> = {
  "occ-z16--1u": "reused-smooth/occ-z16--1u+occ-z16--21.obj",
  "occ-z16--21": "reused-smooth/occ-z16--1u+occ-z16--21.obj",
  "occ-z16--22": "reused-smooth/occ-z16--22+occ-z16--23.obj",
  "occ-z16--23": "reused-smooth/occ-z16--22+occ-z16--23.obj",
  "occ-z17--29": "occ-z17--29-smooth.obj",
  "occ-z17--2e": "occ-z17--2e-smooth.obj",
  "occ-z17--2c": "occ-z17--2c-smooth.obj",
};
const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");

function partsOf(mesh: Mesh) {
  const parent = new Int32Array(mesh.positions.length / 3);
  for (let i = 0; i < parent.length; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const unite = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
    unite(ix[i], ix[i + 1]); unite(ix[i], ix[i + 2]);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    const list = groups.get(root);
    if (list) list.push(i);
    else groups.set(root, [i]);
  }
  return [...groups.values()].map((faces) => {
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const face of faces) for (let k = 0; k < 3; k += 1) {
      const v = ix[face + k];
      let id = map.get(v);
      if (id === undefined) {
        id = positions.length / 3;
        map.set(v, id);
        positions.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
      }
      indices.push(id);
    }
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) } as Mesh;
  });
}

function columns(mesh: Mesh) {
  const map = new Map<string, number>();
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    const key = `${Math.round(p[i] / 2)},${Math.round(p[i + 2] / 2)}`;
    const y = p[i + 1];
    const prev = map.get(key);
    if (prev === undefined || y < prev) map.set(key, y);
  }
  return map;
}

function centroid(mesh: Mesh) {
  let x = 0, z = 0, n = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) { x += mesh.positions[i]; z += mesh.positions[i + 2]; n += 1; }
  return { x: x / n, z: z / n };
}

function tally(original: Map<string, number>, other: Map<string, number>) {
  let n = 0, drop1 = 0, drop3 = 0, worst = 0;
  for (const [key, y] of original) {
    const oy = other.get(key);
    if (oy === undefined) continue;
    n += 1;
    const drop = y - oy;
    if (drop > worst) worst = drop;
    if (drop > 1) drop1 += 1;
    if (drop > 3) drop3 += 1;
  }
  return { columns: n, lowerBy1Ft: drop1, lowerBy3Ft: drop3, worstFt: Math.round(worst * 10) / 10 };
}

const fixedParts = partsOf(readObj(join(dir, "stage-3-smooth-fixed.obj")));
const posed = ids.map((id) => ({ id, c: centroid(loadPosedCluster(id)), columns: columns(loadPosedCluster(id)) }));
const rows = posed.map((item) => {
  let best = fixedParts[0], dist = Infinity;
  for (const part of fixedParts) {
    const c = centroid(part);
    const d = Math.hypot(c.x - item.c.x, c.z - item.c.z);
    if (d < dist) { dist = d; best = part; }
  }
  const old = readObj(join(dir, oldFile[item.id] ?? `reused-smooth/${item.id}.obj`));
  return { id: item.id, matchFt: Math.round(dist * 10) / 10, old: tally(item.columns, columns(old)), fixed: tally(item.columns, columns(best)) };
});
writeFileSync(join(dir, "smooth-columns.json"), JSON.stringify(rows, null, 2));
console.log(rows.map((row) => `${row.id} old3 ${row.old.lowerBy3Ft}/${row.old.columns} worst ${row.old.worstFt} fixed3 ${row.fixed.lowerBy3Ft}/${row.fixed.columns} worst ${row.fixed.worstFt}`).join("\n"));
