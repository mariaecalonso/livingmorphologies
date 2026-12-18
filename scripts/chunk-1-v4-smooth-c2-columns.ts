/**
 * Column segments of the C mesh: detached floor slabs, narrow feet, pins.
 * Read only.
 */
import { join } from "node:path";
import { loadPosedCluster, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const CELL = 1;
const ids = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];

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

function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
}

function columns(mesh: Mesh) {
  const p = mesh.positions, ix = mesh.indices;
  const bins = new Map<string, number[]>();
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let t = 0; t < ix.length; t += 3) {
    const ax = p[ix[t] * 3], az = p[ix[t] * 3 + 2];
    const bx = p[ix[t + 1] * 3], bz = p[ix[t + 1] * 3 + 2];
    const cx = p[ix[t + 2] * 3], cz = p[ix[t + 2] * 3 + 2];
    const x0 = Math.floor(Math.min(ax, bx, cx) / CELL), x1 = Math.floor(Math.max(ax, bx, cx) / CELL);
    const z0 = Math.floor(Math.min(az, bz, cz) / CELL), z1 = Math.floor(Math.max(az, bz, cz) / CELL);
    if (x0 < minX) minX = x0; if (x1 > maxX) maxX = x1;
    if (z0 < minZ) minZ = z0; if (z1 > maxZ) maxZ = z1;
    for (let z = z0; z <= z1; z += 1) for (let x = x0; x <= x1; x += 1) {
      const key = `${x},${z}`;
      const list = bins.get(key);
      if (list) list.push(t); else bins.set(key, [t]);
    }
  }
  const hitsOf = (x: number, z: number) => {
    const list = bins.get(`${x},${z}`);
    if (!list) return [];
    const ox = (x + 0.5) * CELL, oz = (z + 0.5) * CELL;
    const ys: number[] = [];
    for (const t of list) {
      const ax = p[ix[t] * 3], ay = p[ix[t] * 3 + 1], az = p[ix[t] * 3 + 2];
      const bx = p[ix[t + 1] * 3], by = p[ix[t + 1] * 3 + 1], bz = p[ix[t + 1] * 3 + 2];
      const cx = p[ix[t + 2] * 3], cy = p[ix[t + 2] * 3 + 1], cz = p[ix[t + 2] * 3 + 2];
      const e1x = bx - ax, e1z = bz - az, e2x = cx - ax, e2z = cz - az;
      const det = e1x * e2z - e1z * e2x;
      if (Math.abs(det) < 1e-8) continue;
      const tx = ox - ax, tz = oz - az;
      const u = (tx * e2z - tz * e2x) / det;
      const v = (e1x * tz - e1z * tx) / det;
      if (u < -1e-4 || v < -1e-4 || u + v > 1 + 1e-4) continue;
      ys.push(ay + (by - ay) * u + (cy - ay) * v);
    }
    ys.sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const y of ys) if (!uniq.length || y - uniq[uniq.length - 1] > 0.15) uniq.push(y);
    return uniq;
  };
  let gapCols = 0, thinLow = 0, lowOnly = 0;
  let gapMinX = Infinity, gapMaxX = -Infinity, gapMinZ = Infinity, gapMaxZ = -Infinity;
  let gapMinY = Infinity, gapMaxY = -Infinity, gapThick = 0;
  const feet: { x: number; z: number; y0: number; y1: number; thick: number }[] = [];
  for (let z = minZ; z <= maxZ; z += 1) for (let x = minX; x <= maxX; x += 1) {
    const ys = hitsOf(x, z);
    if (ys.length < 2) continue;
    const spans: { y0: number; y1: number }[] = [];
    for (let i = 0; i + 1 < ys.length; i += 2) spans.push({ y0: ys[i], y1: ys[i + 1] });
    const low = spans[0];
    const thick = low.y1 - low.y0;
    if (spans.length > 1 && spans[1].y0 - low.y1 > 0.8 && thick < 2) {
      gapCols += 1;
      gapMinX = Math.min(gapMinX, x); gapMaxX = Math.max(gapMaxX, x);
      gapMinZ = Math.min(gapMinZ, z); gapMaxZ = Math.max(gapMaxZ, z);
      gapMinY = Math.min(gapMinY, low.y0); gapMaxY = Math.max(gapMaxY, low.y1);
      gapThick += thick;
    } else if (thick < 1.2 && low.y1 < 1.2) {
      thinLow += 1;
      if (spans.length === 1) lowOnly += 1;
      feet.push({ x, z, y0: low.y0, y1: low.y1, thick });
    }
  }
  const bands = new Map<number, number>();
  const bandCells = new Map<number, string[]>();
  for (let z = minZ; z <= maxZ; z += 1) for (let x = minX; x <= maxX; x += 1) {
    const ys = hitsOf(x, z);
    for (let i = 0; i + 1 < ys.length; i += 2) {
      const y0 = Math.ceil(ys[i]);
      const y1 = Math.floor(ys[i + 1]);
      for (let y = y0; y <= y1; y += 2) {
        bands.set(y, (bands.get(y) ?? 0) + 1);
        const list = bandCells.get(y) ?? [];
        list.push(`${x},${z}`);
        bandCells.set(y, list);
      }
    }
  }
  const waist = [...bands.entries()].sort((a, b) => a[0] - b[0]);
  const smallest = waist.slice().sort((a, b) => a[1] - b[1])[0];
  let islands: { cells: number; dx: number; dz: number; y: number }[] = [];
  if (smallest) {
    const cells = new Set(bandCells.get(smallest[0]));
    const seen = new Set<string>();
    for (const start of cells) {
      if (seen.has(start)) continue;
      const bag = [start];
      seen.add(start);
      let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
      for (let q = 0; q < bag.length; q += 1) {
        const [xs, zs] = bag[q].split(",").map(Number);
        minA = Math.min(minA, xs); maxA = Math.max(maxA, xs);
        minB = Math.min(minB, zs); maxB = Math.max(maxB, zs);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const n = `${xs + dx},${zs + dz}`;
          if (!cells.has(n) || seen.has(n)) continue;
          seen.add(n);
          bag.push(n);
        }
      }
      islands.push({ cells: bag.length, dx: maxA - minA, dz: maxB - minB, y: smallest[0] });
    }
    islands = islands.filter((item) => item.cells < cells.size * 0.4).sort((a, b) => a.cells - b.cells);
  }
  return {
    gapCols,
    gapBox: gapCols ? { dx: gapMaxX - gapMinX, dz: gapMaxZ - gapMinZ, y0: Math.round(gapMinY * 10) / 10, y1: Math.round(gapMaxY * 10) / 10, meanThick: Math.round((gapThick / gapCols) * 10) / 10 } : null,
    thinLow,
    lowOnly,
    waist: waist.map(([y, n]) => `${y}:${n}`).join(" "),
    islands: islands.slice(0, 4),
  };
}

const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
const mesh = readObj(join(dir, process.argv[2] ?? "stage-3-smooth-fixed.obj"));
const parts = componentsOf(mesh);
const posed = ids.map((id) => center(loadPosedCluster(id)));
for (const part of parts) {
  const c = center(part);
  let best = 0, dist = Infinity;
  posed.forEach((point, i) => {
    const d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z);
    if (d < dist) { dist = d; best = i; }
  });
  const row = columns(part);
  console.log(`${ids[best]} gap ${row.gapCols} ${JSON.stringify(row.gapBox)} thinLow ${row.thinLow} lowOnly ${row.lowOnly}`);
  console.log(`  waist ${row.waist}`);
  if (row.islands.length) console.log(`  islands ${JSON.stringify(row.islands)}`);
}
