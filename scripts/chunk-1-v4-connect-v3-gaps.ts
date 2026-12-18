/**
 * Measure C5 surface gaps for the connect-sheet pairs.
 * A pair touches when the gap is at most 0.5 ft. Does not write meshes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const IDS = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];

function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
}

function componentsOf(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    let x = a;
    while (parent[x] !== r) { const n = parent[x]; parent[x] = r; x = n; }
    return r;
  };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const ra = find(ix[i]), rb = find(ix[i + 1]), rc = find(ix[i + 2]);
    if (ra !== rb) parent[rb] = ra;
    if (ra !== rc) parent[rc] = ra;
  }
  const groups = new Map<number, number[]>();
  const order: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    let list = groups.get(root);
    if (!list) { list = []; groups.set(root, list); order.push(root); }
    list.push(ix[i], ix[i + 1], ix[i + 2]);
  }
  return order.map((root) => {
    const faces = groups.get(root)!;
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let next = map.get(vertex);
      if (next === undefined) {
        next = positions.length / 3;
        map.set(vertex, next);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(next);
    }
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  });
}

function gapBetween(a: Mesh, b: Mesh) {
  const pack = (mesh: Mesh) => {
    const p = mesh.positions;
    const ix = mesh.indices;
    const size = 3;
    const buckets = new Map<string, number[]>();
    for (let t = 0; t < ix.length; t += 3) {
      const ia = ix[t] * 3;
      const key = `${Math.floor(p[ia] / size)},${Math.floor(p[ia + 1] / size)},${Math.floor(p[ia + 2] / size)}`;
      const list = buckets.get(key);
      if (list) { if (list.length < 48) list.push(t); }
      else buckets.set(key, [t]);
    }
    return { p, ix, buckets, size };
  };
  const B = pack(b);
  const p = a.positions;
  let best = 1e9, ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
  const step = Math.max(1, Math.floor(p.length / 3 / 4000));
  for (let i = 0; i < p.length; i += step * 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    const sx = Math.floor(x / B.size), sy = Math.floor(y / B.size), sz = Math.floor(z / B.size);
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = B.buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
      if (!list) continue;
      for (const t of list) {
        const ia = B.ix[t] * 3, ib = B.ix[t + 1] * 3, ic = B.ix[t + 2] * 3;
        const qx = (B.p[ia] + B.p[ib] + B.p[ic]) / 3;
        const qy = (B.p[ia + 1] + B.p[ib + 1] + B.p[ic + 1]) / 3;
        const qz = (B.p[ia + 2] + B.p[ib + 2] + B.p[ic + 2]) / 3;
        const d = Math.hypot(qx - x, qy - y, qz - z);
        if (d < best) { best = d; ax = x; ay = y; az = z; bx = qx; by = qy; bz = qz; }
      }
    }
  }
  return { gap: best, ax, ay, az, bx, by, bz };
}

async function main() {
  const dir = join(process.cwd(), "data", "interpretation", "lab");
  const source = readObj(join(dir, "chunk-1-v4", "stage-3-smooth-c5.obj"));
  const parts = componentsOf(source);
  const { loadPosedCluster } = await import("../lib/interpretation/lab/walls-test-2/load-clusters");
  const posed = IDS.map((id) => center(loadPosedCluster(id)));
  const byId = new Map<string, Mesh>();
  for (const part of parts) {
    const c = center(part);
    let best = 0, dist = Infinity;
    posed.forEach((point, index) => {
      const d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z);
      if (d < dist) { dist = d; best = index; }
    });
    byId.set(IDS[best], part);
  }
  const lines = readFileSync(join(dir, "connect-sheet", "pairs.csv"), "utf8").trim().split(/\r?\n/).slice(1);
  const rows = lines.map((line) => {
    const cell = line.split(",");
    return { pair: cell[0], a: cell[1], b: cell[2], sheet: Number(cell[3]) };
  }).filter((row) => row.sheet <= 6 || Number(row.pair.slice(1)) <= 16);
  for (const row of rows) {
    const A = byId.get(row.a), B = byId.get(row.b);
    if (!A || !B) { console.log(`${row.pair} missing`); continue; }
    const forward = gapBetween(A, B);
    const back = gapBetween(B, A);
    const gap = Math.min(forward.gap, back.gap);
    const hit = forward.gap <= back.gap ? forward : back;
    console.log(`${row.pair} ${row.a.split("--")[1]}-${row.b.split("--")[1]} sheet ${row.sheet.toFixed(2)} c5 ${gap.toFixed(2)} touch ${gap <= 0.5} mid ${(hit.ax + hit.bx) / 2} ${(hit.ay + hit.by) / 2} ${(hit.az + hit.bz) / 2}`);
  }
}

void main();
