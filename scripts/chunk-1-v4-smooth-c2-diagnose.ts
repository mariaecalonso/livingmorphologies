/**
 * Diagnose floor slivers, thin legs, and terracing on stage-3-smooth-c.obj
 * against stage-3-smooth-fixed.obj. Writes smooth-c2-diagnosis.json. Read only.
 */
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

function labelParts(parts: Mesh[]) {
  const posed = ids.map((id) => center(loadPosedCluster(id)));
  return parts.map((part, index) => {
    const c = center(part);
    let best = 0, dist = Infinity;
    posed.forEach((point, i) => {
      const d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z);
      if (d < dist) { dist = d; best = i; }
    });
    return { id: ids[best], index, center: c, dist };
  });
}

function normalsAndRough(mesh: Mesh) {
  const p = mesh.positions, ix = mesh.indices;
  const faceN = ix.length / 3;
  const ny = new Float32Array(faceN);
  const nx = new Float32Array(faceN);
  const nz = new Float32Array(faceN);
  const cy = new Float32Array(faceN);
  let flatFloorArea = 0;
  let floorFaceArea = 0;
  let sideArea = 0;
  const yBins = new Map<number, number>();
  for (let f = 0; f < faceN; f += 1) {
    const a = ix[f * 3] * 3, b = ix[f * 3 + 1] * 3, c = ix[f * 3 + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    let x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    const len = Math.hypot(x, y, z) || 1;
    x /= len; y /= len; z /= len;
    nx[f] = x; ny[f] = y; nz[f] = z;
    const fy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
    cy[f] = fy;
    const area = len * 0.5;
    if (Math.abs(y) < 0.45) {
      sideArea += area;
      const bin = Math.round(fy * 2) / 2;
      yBins.set(bin, (yBins.get(bin) ?? 0) + area);
    }
    if (Math.abs(y) > 0.85 && fy > -0.6 && fy < 0.7) {
      floorFaceArea += area;
      const ys = [p[a + 1], p[b + 1], p[c + 1]];
      if (Math.max(...ys) - Math.min(...ys) < 0.2) flatFloorArea += area;
    }
  }
  const map = new Map<string, number[]>();
  const add = (a: number, b: number, f: number) => {
    if (a === b) return;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const list = map.get(key);
    if (list) list.push(f); else map.set(key, [f]);
  };
  for (let f = 0; f < faceN; f += 1) {
    add(ix[f * 3], ix[f * 3 + 1], f);
    add(ix[f * 3 + 1], ix[f * 3 + 2], f);
    add(ix[f * 3 + 2], ix[f * 3], f);
  }
  let ang = 0, n = 0, lips = 0, horizEdges = 0;
  for (const [key, faces] of map) {
    if (faces.length !== 2) continue;
    const dot = Math.min(1, Math.max(-1, nx[faces[0]] * nx[faces[1]] + ny[faces[0]] * ny[faces[1]] + nz[faces[0]] * nz[faces[1]]));
    ang += Math.acos(dot);
    n += 1;
    const [ia, ib] = key.split(",").map(Number);
    const dy = Math.abs(p[ia * 3 + 1] - p[ib * 3 + 1]);
    const dx = p[ia * 3] - p[ib * 3];
    const dz = p[ia * 3 + 2] - p[ib * 3 + 2];
    if (dy < 0.12 && Math.hypot(dx, dz) > 0.15) {
      horizEdges += 1;
      const a = Math.abs(ny[faces[0]]), b = Math.abs(ny[faces[1]]);
      if ((a > 0.72 && b < 0.4) || (b > 0.72 && a < 0.4)) lips += 1;
    }
  }
  let peak = 0, sum = 0, bins = 0;
  for (const value of yBins.values()) { sum += value; bins += 1; if (value > peak) peak = value; }
  return {
    meanNormalDeg: n ? (ang / n) * 180 / Math.PI : 0,
    terraceLips: lips,
    horizEdges,
    lipRate: horizEdges ? lips / horizEdges : 0,
    sidePeak: sum ? peak / (sum / Math.max(bins, 1)) : 0,
    flatFloorArea,
    floorFaceArea,
  };
}

function planFeatures(mesh: Mesh) {
  const box = bounds(mesh);
  const cell = 1;
  const p = mesh.positions;
  const key = (x: number, z: number) => `${Math.round(x / cell)},${Math.round(z / cell)}`;
  const body = new Set<string>();
  const low = new Set<string>();
  const all = new Set<string>();
  const slices = new Map<number, Set<string>>();
  for (let i = 0; i < p.length; i += 3) {
    const k = key(p[i], p[i + 2]);
    all.add(k);
    const y = p[i + 1];
    if (y > box.minY + 4) body.add(k);
    if (y < box.minY + 1.25) low.add(k);
    const band = Math.round((y - box.minY) / 2);
    let set = slices.get(band);
    if (!set) { set = new Set(); slices.set(band, set); }
    set.add(k);
  }
  let flange = 0;
  let flangeMinX = Infinity, flangeMaxX = -Infinity, flangeMinZ = Infinity, flangeMaxZ = -Infinity;
  const nearBody = (k: string) => {
    const [xs, zs] = k.split(",").map(Number);
    for (let dz = -2; dz <= 2; dz += 1) for (let dx = -2; dx <= 2; dx += 1) {
      if (body.has(`${xs + dx},${zs + dz}`)) return true;
    }
    return false;
  };
  for (const k of low) {
    if (nearBody(k)) continue;
    flange += 1;
    const [x, z] = k.split(",").map(Number);
    flangeMinX = Math.min(flangeMinX, x); flangeMaxX = Math.max(flangeMaxX, x);
    flangeMinZ = Math.min(flangeMinZ, z); flangeMaxZ = Math.max(flangeMaxZ, z);
  }
  const sliceRows = [...slices.entries()].sort((a, b) => a[0] - b[0]).map(([band, set]) => ({
    y: Math.round((box.minY + band * 2) * 10) / 10,
    cells: set.size,
  }));
  const thin = thinParts(all, cell);
  const lowSpan = spanOf(low);
  return {
    minY: Math.round(box.minY * 100) / 100,
    maxY: Math.round(box.maxY * 100) / 100,
    lowCells: low.size,
    bodyCells: body.size,
    flangeCells: flange,
    flangeSpan: flange ? { minX: flangeMinX, maxX: flangeMaxX, minZ: flangeMinZ, maxZ: flangeMaxZ } : null,
    lowSpan,
    slices: sliceRows,
    thin,
    center: center(mesh),
  };
}

function spanOf(cells: Set<string>) {
  if (!cells.size) return null;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const k of cells) {
    const [x, z] = k.split(",").map(Number);
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ, dx: maxX - minX, dz: maxZ - minZ };
}

function thinParts(cells: Set<string>, cell: number) {
  const list = [...cells];
  const set = cells;
  const dist = new Map<string, number>();
  const queue: string[] = [];
  for (const k of list) {
    const [x, z] = k.split(",").map(Number);
    let edge = false;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      if (!set.has(`${x + dx},${z + dz}`)) { edge = true; break; }
    }
    if (edge) { dist.set(k, 0); queue.push(k); }
  }
  for (let q = 0; q < queue.length; q += 1) {
    const k = queue[q];
    const [x, z] = k.split(",").map(Number);
    const d = dist.get(k)!;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const n = `${x + dx},${z + dz}`;
      if (!set.has(n) || dist.has(n)) continue;
      dist.set(n, d + 1);
      queue.push(n);
    }
  }
  const narrow = new Set<string>();
  for (const k of list) if ((dist.get(k) ?? 0) * 2 * cell < 4) narrow.add(k);
  const seen = new Set<string>();
  const parts: { cells: number; dx: number; dz: number; widthFt: number; cx: number; cz: number; junctions: number }[] = [];
  for (const start of narrow) {
    if (seen.has(start)) continue;
    const bag: string[] = [start];
    seen.add(start);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, sx = 0, sz = 0, junctions = 0;
    for (let q = 0; q < bag.length; q += 1) {
      const k = bag[q];
      const [x, z] = k.split(",").map(Number);
      sx += x; sz += z;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      let nbr = 0;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const n = `${x + dx},${z + dz}`;
        if (!narrow.has(n)) continue;
        nbr += 1;
        if (!seen.has(n)) { seen.add(n); bag.push(n); }
      }
      if (nbr >= 3) junctions += 1;
    }
    const dx = (maxX - minX) * cell, dz = (maxZ - minZ) * cell;
    if (Math.max(dx, dz) < 8 || bag.length < 8) continue;
    const width = Math.min(...bag.map((k) => (dist.get(k) ?? 0) * 2 * cell));
    parts.push({
      cells: bag.length,
      dx: Math.round(dx),
      dz: Math.round(dz),
      widthFt: Math.round(width * 10) / 10,
      cx: Math.round(sx / bag.length),
      cz: Math.round(sz / bag.length),
      junctions,
    });
  }
  return parts;
}

function analyze(file: string) {
  const mesh = readObj(file);
  const parts = componentsOf(mesh);
  const labels = labelParts(parts);
  return parts.map((part, index) => {
    const rough = normalsAndRough(part);
    const plan = planFeatures(part);
    return { id: labels[index].id, order: index, ...plan, ...rough };
  });
}

const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
console.log("reading c");
const c = analyze(join(dir, "stage-3-smooth-c.obj"));
console.log("reading fixed");
const fixed = analyze(join(dir, "stage-3-smooth-fixed.obj"));
const rows = c.map((row) => {
  const base = fixed.find((item) => item.id === row.id);
  return {
    id: row.id,
    minY: row.minY,
    fixedMinY: base?.minY,
    center: row.center,
    flatFloorArea: Math.round(row.flatFloorArea),
    fixedFlatFloor: Math.round(base?.flatFloorArea ?? 0),
    floorFaceArea: Math.round(row.floorFaceArea),
    flangeCells: row.flangeCells,
    fixedFlange: base?.flangeCells,
    lowCells: row.lowCells,
    lowSpan: row.lowSpan,
    fixedLowSpan: base?.lowSpan,
    slices: row.slices,
    fixedSlices: base?.slices,
    thin: row.thin,
    fixedThin: base?.thin,
    meanNormalDeg: Math.round(row.meanNormalDeg * 100) / 100,
    fixedNormalDeg: Math.round((base?.meanNormalDeg ?? 0) * 100) / 100,
    lipRate: Math.round(row.lipRate * 1000) / 1000,
    fixedLipRate: Math.round((base?.lipRate ?? 0) * 1000) / 1000,
    terraceLips: row.terraceLips,
    fixedLips: base?.terraceLips,
    sidePeak: Math.round(row.sidePeak * 100) / 100,
    fixedSidePeak: Math.round((base?.sidePeak ?? 0) * 100) / 100,
  };
});
writeFileSync(join(dir, "smooth-c2-diagnosis.json"), JSON.stringify(rows, null, 2));
for (const row of rows) {
  console.log(`${row.id} floor ${row.flatFloorArea}/${row.fixedFlatFloor} flange ${row.flangeCells}/${row.fixedFlange} low ${row.lowCells} span ${row.lowSpan?.dx}x${row.lowSpan?.dz} normal ${row.meanNormalDeg}/${row.fixedNormalDeg} lip ${row.lipRate}/${row.fixedLipRate} peak ${row.sidePeak}/${row.fixedSidePeak} thin ${row.thin.length}/${row.fixedThin?.length}`);
  for (const part of row.thin) console.log(`  thin c ${part.dx}x${part.dz} w ${part.widthFt} @ ${part.cx},${part.cz} j ${part.junctions}`);
  for (const part of row.fixedThin ?? []) console.log(`  thin f ${part.dx}x${part.dz} w ${part.widthFt} @ ${part.cx},${part.cz} j ${part.junctions}`);
  const neck = row.slices.filter((s) => s.cells < 40);
  if (neck.length) console.log(`  neck slices ${neck.map((s) => `${s.y}:${s.cells}`).join(" ")}`);
}
