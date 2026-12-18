import { join } from "node:path";
import { loadPosedCluster, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

function groupsOf(mesh: Mesh) {
  const parent = new Int32Array(mesh.positions.length / 3);
  const find = (a: number): number => { let r = a; while (parent[r] !== r) r = parent[r]; return r; };
  for (let i = 0; i < parent.length; i += 1) parent[i] = i;
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const u = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
    u(ix[i], ix[i + 1]); u(ix[i], ix[i + 2]);
  }
  const groups = new Map<number, number[]>();
  for (let v = 0; v < parent.length; v += 1) {
    const root = find(v);
    const list = groups.get(root);
    if (list) list.push(v);
    else groups.set(root, [v]);
  }
  return [...groups.values()];
}

const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
const fixed = readObj(join(dir, "stage-3-smooth-fixed.obj"));
const groups = groupsOf(fixed);
for (const id of ["occ-z16--21", "occ-z16--22", "occ-z16--1q", "occ-z15--3"]) {
  const posed = loadPosedCluster(id);
  let px = 0, pz = 0, n = posed.positions.length / 3;
  for (let i = 0; i < posed.positions.length; i += 3) { px += posed.positions[i]; pz += posed.positions[i + 2]; }
  px /= n; pz /= n;
  let best = groups[0], dist = Infinity, cy = 0;
  for (const verts of groups) {
    let x = 0, y = 0, z = 0;
    for (const v of verts) { x += fixed.positions[v * 3]; y += fixed.positions[v * 3 + 1]; z += fixed.positions[v * 3 + 2]; }
    const d = Math.hypot(x / verts.length - px, z / verts.length - pz);
    if (d < dist) { dist = d; best = verts; cy = y / verts.length; }
  }
  const cols = new Map<string, { o: number; s: number }>();
  const touch = (key: string, which: "o" | "s", y: number) => {
    const row = cols.get(key) ?? { o: Infinity, s: Infinity };
    if (y < row[which]) row[which] = y;
    cols.set(key, row);
  };
  const pp = posed.positions;
  for (let i = 0; i < pp.length; i += 3) touch(`${Math.round(pp[i] / 2)},${Math.round(pp[i + 2] / 2)}`, "o", pp[i + 1]);
  for (const v of best) touch(`${Math.round(fixed.positions[v * 3] / 2)},${Math.round(fixed.positions[v * 3 + 2] / 2)}`, "s", fixed.positions[v * 3 + 1]);
  const drops: number[] = [];
  for (const row of cols.values()) if (Number.isFinite(row.o) && Number.isFinite(row.s)) drops.push(row.o - row.s);
  drops.sort((a, b) => a - b);
  const q = (t: number) => drops[Math.min(drops.length - 1, Math.floor(t * (drops.length - 1)))];
  console.log(id, "match", dist.toFixed(2), "smoothY", cy.toFixed(1), "drops n", drops.length, "p50", q(0.5).toFixed(1), "p90", q(0.9).toFixed(1), "max", q(1).toFixed(1));
}
