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
const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");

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
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    const list = groups.get(root);
    if (list) list.push(ix[i], ix[i + 1], ix[i + 2]);
    else groups.set(root, [ix[i], ix[i + 1], ix[i + 2]]);
  }
  return [...groups.values()].map((faces) => {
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
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) } as Mesh;
  });
}

function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) { x += mesh.positions[i]; y += mesh.positions[i + 1]; z += mesh.positions[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
}

function signed(mesh: Mesh) {
  const c = center(mesh);
  const p = mesh.positions, ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c2 = ix[i + 2] * 3;
    const ax = p[a] - c.x, ay = p[a + 1] - c.y, az = p[a + 2] - c.z;
    const bx = p[b] - c.x, by = p[b + 1] - c.y, bz = p[b + 2] - c.z;
    const cx = p[c2] - c.x, cy = p[c2 + 1] - c.y, cz = p[c2 + 2] - c.z;
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

function minY(mesh: Mesh) {
  let y = Infinity;
  for (let i = 1; i < mesh.positions.length; i += 3) if (mesh.positions[i] < y) y = mesh.positions[i];
  return y;
}

function hash(mesh: Mesh) {
  const buckets = new Map<string, number[]>();
  const p = mesh.positions, ix = mesh.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const key = `${Math.floor((p[a] + p[b] + p[c]) / 12)},${Math.floor((p[a + 1] + p[b + 1] + p[c + 1]) / 12)},${Math.floor((p[a + 2] + p[b + 2] + p[c + 2]) / 12)}`;
    const list = buckets.get(key);
    if (list) list.push(t); else buckets.set(key, [t]);
  }
  return buckets;
}

function distPoint(mesh: Mesh, buckets: Map<string, number[]>, x: number, y: number, z: number) {
  const p = mesh.positions, ix = mesh.indices;
  const sx = Math.floor(x / 4), sy = Math.floor(y / 4), sz = Math.floor(z / 4);
  let best = 80;
  for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
    const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
    if (!list) continue;
    for (const t of list) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const d = Math.hypot(x - (p[a] + p[b] + p[c]) / 3, y - (p[a + 1] + p[b + 1] + p[c + 1]) / 3, z - (p[a + 2] + p[b + 2] + p[c + 2]) / 3);
      if (d < best) best = d;
    }
  }
  return best;
}

const fixed = groupsOf(readObj(join(dir, "stage-3-smooth-fixed.obj")));
const rows = ids.map((id) => {
  const original = loadPosedCluster(id);
  const oc = center(original);
  let best = fixed[0], dist = Infinity;
  for (const part of fixed) {
    const c = center(part);
    const d = Math.hypot(c.x - oc.x, c.y - oc.y, c.z - oc.z);
    if (d < dist) { dist = d; best = part; }
  }
  const buckets = hash(original);
  const p = best.positions;
  let sum = 0, max = 0, n = 0;
  const step = Math.max(1, Math.floor(p.length / 3 / 800));
  for (let i = 0; i < p.length; i += step * 3) {
    const d = distPoint(original, buckets, p[i], p[i + 1], p[i + 2]);
    sum += d; n += 1; if (d > max) max = d;
  }
  const oMin = minY(original);
  return {
    id,
    matchFt: Math.round(dist * 10) / 10,
    originalMinY: Math.round(oMin * 100) / 100,
    smoothMinY: Math.round(minY(best) * 100) / 100,
    meanFt: Math.round((sum / n) * 100) / 100,
    maxFt: Math.round(max * 100) / 100,
    outward: signed(best) > 0,
  };
});
writeFileSync(join(dir, "smooth-fix-report.json"), JSON.stringify(rows, null, 2));
console.log(rows.map((row) => `${row.id} y ${row.originalMinY}->${row.smoothMinY} mean ${row.meanFt} max ${row.maxFt} out ${row.outward}`).join("\n"));
console.log("inverted", rows.filter((row) => !row.outward).length);
