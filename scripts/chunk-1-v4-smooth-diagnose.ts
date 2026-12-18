/**
 * Read-only diagnosis of chunk-1-v4 smooth legs and side streaks.
 * Writes data/interpretation/lab/chunk-1-v4/smooth-diagnosis.json only.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPosedCluster, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { CELL as FINE } from "../lib/interpretation/lab/walls-test-2/field";
import { CELL as COARSE } from "../lib/interpretation/lab/walls-test-3/field-smooth";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const singles = [
  "occ-z15--3", "occ-z15--1h", "occ-z15--5", "occ-z15--1",
  "occ-z16--1r", "occ-z16--1q",
  "occ-z17--2b", "occ-z17--27", "occ-z17--26", "occ-z17--2g", "occ-z17--2f", "occ-z17--2i", "occ-z17--2h",
  "occ-z17--29", "occ-z17--2e", "occ-z17--2c",
];
const pairs: { ids: string[]; file: string }[] = [
  { ids: ["occ-z16--1u", "occ-z16--21"], file: "reused-smooth/occ-z16--1u+occ-z16--21.obj" },
  { ids: ["occ-z16--22", "occ-z16--23"], file: "reused-smooth/occ-z16--22+occ-z16--23.obj" },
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

function gridOf(box: ReturnType<typeof bounds>, cell: number, pad: number) {
  const oy = Math.floor((Math.min(0, box.minY) - 2) / cell) * cell;
  const ox = Math.floor((box.minX - pad) / cell) * cell;
  const oz = Math.floor((box.minZ - pad) / cell) * cell;
  const maxY = box.maxY + (cell === FINE ? pad : pad);
  const ny = Math.ceil((box.maxY + pad - oy) / cell) + 1;
  return {
    cell,
    ox: Math.round(ox * 100) / 100,
    oy: Math.round(oy * 100) / 100,
    oz: Math.round(oz * 100) / 100,
    top: Math.round((oy + (ny - 1) * cell) * 100) / 100,
    endsAtGround: oy <= 0 && oy >= -2 - cell,
    clusterBottom: Math.round(box.minY * 100) / 100,
    gapBelowClusterFt: Math.round((box.minY - oy) * 100) / 100,
  };
}

function signedVolume(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]);
    v -= p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]);
    v += p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

function volumeBelow(mesh: Mesh, yCut: number) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const polys: number[][] = [];
  const edgeCount = new Map<string, { a: number[]; b: number[] }>();
  const addEdge = (a: number[], b: number[]) => {
    const key = [a.map((n) => n.toFixed(3)).join(","), b.map((n) => n.toFixed(3)).join(",")].sort().join("|");
    const hit = edgeCount.get(key);
    if (hit) edgeCount.delete(key);
    else edgeCount.set(key, { a, b });
  };
  const clip = (poly: number[][]) => {
    const out: number[][] = [];
    for (let i = 0; i < poly.length; i += 1) {
      const s = poly[i], e = poly[(i + 1) % poly.length];
      const sIn = s[1] <= yCut + 1e-6, eIn = e[1] <= yCut + 1e-6;
      if (sIn && eIn) out.push(e);
      else if (sIn && !eIn) {
        const t = (yCut - s[1]) / (e[1] - s[1]);
        out.push([s[0] + (e[0] - s[0]) * t, yCut, s[2] + (e[2] - s[2]) * t]);
      } else if (!sIn && eIn) {
        const t = (yCut - s[1]) / (e[1] - s[1]);
        out.push([s[0] + (e[0] - s[0]) * t, yCut, s[2] + (e[2] - s[2]) * t]);
        out.push(e);
      }
    }
    return out;
  };
  for (let i = 0; i < ix.length; i += 3) {
    const poly = clip([0, 1, 2].map((k) => {
      const v = ix[i + k] * 3;
      return [p[v], p[v + 1], p[v + 2]];
    }));
    if (poly.length < 3) continue;
    for (let k = 1; k < poly.length - 1; k += 1) polys.push([...poly[0], ...poly[k], ...poly[k + 1]]);
    for (let k = 0; k < poly.length; k += 1) {
      const a = poly[k], b = poly[(k + 1) % poly.length];
      if (Math.abs(a[1] - yCut) < 1e-3 && Math.abs(b[1] - yCut) < 1e-3) addEdge(a, b);
    }
  }
  const cap: number[][] = [];
  for (const edge of edgeCount.values()) cap.push([...edge.a, ...edge.b]);
  if (cap.length) {
    let cx = 0, cz = 0;
    for (const edge of cap) { cx += edge[0] + edge[3]; cz += edge[2] + edge[5]; }
    cx /= cap.length * 2; cz /= cap.length * 2;
    for (const edge of cap) polys.push([edge[0], yCut, edge[2], cx, yCut, cz, edge[3], yCut, edge[5]]);
  }
  let v = 0;
  for (const tri of polys) {
    if (tri.length < 9) continue;
    v += tri[0] * (tri[4] * tri[8] - tri[5] * tri[7]);
    v -= tri[1] * (tri[3] * tri[8] - tri[5] * tri[6]);
    v += tri[2] * (tri[3] * tri[7] - tri[4] * tri[6]);
  }
  return Math.abs(v) / 6;
}

function hashTris(mesh: Mesh, cell: number) {
  const buckets = new Map<string, number[]>();
  const p = mesh.positions;
  const ix = mesh.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const minX = Math.floor(Math.min(p[a], p[b], p[c]) / cell);
    const maxX = Math.floor(Math.max(p[a], p[b], p[c]) / cell);
    const minY = Math.floor(Math.min(p[a + 1], p[b + 1], p[c + 1]) / cell);
    const maxY = Math.floor(Math.max(p[a + 1], p[b + 1], p[c + 1]) / cell);
    const minZ = Math.floor(Math.min(p[a + 2], p[b + 2], p[c + 2]) / cell);
    const maxZ = Math.floor(Math.max(p[a + 2], p[b + 2], p[c + 2]) / cell);
    for (let z = minZ; z <= maxZ; z += 1) for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
      const key = `${x},${y},${z}`;
      const list = buckets.get(key);
      if (list) list.push(t);
      else buckets.set(key, [t]);
    }
  }
  return buckets;
}

function pointTri(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return Math.hypot(apx, apy, apz);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return Math.hypot(bpx, bpy, bpz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return Math.hypot(ax + abx * v - px, ay + aby * v - py, az + abz * v - pz);
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return Math.hypot(cpx, cpy, cpz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return Math.hypot(ax + acx * w - px, ay + acy * w - py, az + acz * w - pz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return Math.hypot(bx + (cx - bx) * w - px, by + (cy - by) * w - py, bz + (cz - bz) * w - pz);
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  return Math.hypot(ax + abx * v + acx * w - px, ay + aby * v + acy * w - py, az + abz * v + acz * w - pz);
}

function nearest(mesh: Mesh, buckets: Map<string, number[]>, x: number, y: number, z: number, cell: number) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const sx = Math.floor(x / cell), sy = Math.floor(y / cell), sz = Math.floor(z / cell);
  let best = Infinity;
  for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
    const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
    if (!list) continue;
    for (const t of list) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const d = pointTri(x, y, z, p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]);
      if (d < best) best = d;
    }
  }
  return best;
}

function farVolume(smooth: Mesh, original: Mesh) {
  const buckets = hashTris(original, 4);
  const p = smooth.positions;
  const ix = smooth.indices;
  const cells = new Set<string>();
  const step = Math.max(1, Math.floor(ix.length / 3 / 20000));
  for (let t = 0; t < ix.length; t += 3 * step) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const x = (p[a] + p[b] + p[c]) / 3, y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    const d = nearest(original, buckets, x, y, z, 4);
    if (d > 3) cells.add(`${Math.round(x)},${Math.round(y)},${Math.round(z)}`);
  }
  return cells.size;
}

function streaks(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const vertical: number[] = [];
  const horizontal: number[] = [];
  const samples: { x: number; y: number; z: number; nx: number; nz: number }[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    let nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6) continue;
    nx /= len; ny /= len; nz /= len;
    if (Math.abs(ny) > 0.45) continue;
    samples.push({ x: (p[a] + p[b] + p[c]) / 3, y: (p[a + 1] + p[b + 1] + p[c + 1]) / 3, z: (p[a + 2] + p[b + 2] + p[c + 2]) / 3, nx, nz });
  }
  const stride = Math.max(1, Math.floor(samples.length / 2500));
  for (let i = 0; i < samples.length; i += stride) {
    const s = samples[i];
    let vBest = Infinity, vAng = 0, hBest = Infinity, hAng = 0;
    for (let j = 0; j < samples.length; j += stride) {
      if (i === j) continue;
      const o = samples[j];
      const dx = o.x - s.x, dy = o.y - s.y, dz = o.z - s.z;
      const horiz = Math.hypot(dx, dz);
      const ang = Math.acos(Math.min(1, Math.abs(s.nx * o.nx + s.nz * o.nz))) * 180 / Math.PI;
      if (horiz < 1.2 && Math.abs(dy) > 0.6 && Math.abs(dy) < 2.2 && Math.abs(dy) < vBest) { vBest = Math.abs(dy); vAng = ang / Math.abs(dy); }
      if (Math.abs(dy) < 0.4 && horiz > 0.6 && horiz < 2.2 && horiz < hBest) { hBest = horiz; hAng = ang / horiz; }
    }
    if (vBest < Infinity) vertical.push(vAng);
    if (hBest < Infinity) horizontal.push(hAng);
  }
  const mean = (xs: number[]) => xs.length ? xs.reduce((s, n) => s + n, 0) / xs.length : null;
  return {
    sideSamples: samples.length,
    verticalDegPerFt: mean(vertical) === null ? null : Math.round(mean(vertical)! * 10) / 10,
    horizontalDegPerFt: mean(horizontal) === null ? null : Math.round(mean(horizontal)! * 10) / 10,
  };
}

function smoothFile(id: string) {
  if (id.startsWith("occ-z17--2") || id === "occ-z17--29") {
    const fresh = join(dir, `${id}-smooth.obj`);
    if (id === "occ-z17--29" || id === "occ-z17--2e" || id === "occ-z17--2c") return fresh;
  }
  return join(dir, "reused-smooth", `${id}.obj`);
}

const rows = [];
for (const id of singles) {
  const file = smoothFile(id);
  console.log(id);
  const original = loadPosedCluster(id);
  const smooth = readObj(file);
  const ob = bounds(original);
  const sb = bounds(smooth);
  rows.push({
    id,
    file: file.slice(dir.length + 1),
    originalMinY: Math.round(ob.minY * 100) / 100,
    originalMaxY: Math.round(ob.maxY * 100) / 100,
    smoothMinY: Math.round(sb.minY * 100) / 100,
    smoothMaxY: Math.round(sb.maxY * 100) / 100,
    dropFt: Math.round((ob.minY - sb.minY) * 100) / 100,
    volumeBelowOriginalFt3: Math.round(volumeBelow(smooth, ob.minY)),
    volumeFartherThan3Ft: farVolume(smooth, original),
    l1Grid: gridOf(ob, FINE, 5),
    sdfGrid: gridOf(ob, COARSE, 10),
    signedSmooth: Math.round(signedVolume(smooth)),
  });
}
for (const pair of pairs) {
  console.log(pair.ids.join("+"));
  const original = {
    positions: Float32Array.from(pair.ids.flatMap((id) => [...loadPosedCluster(id).positions])),
    indices: Uint32Array.from((() => {
      const parts = pair.ids.map((id) => loadPosedCluster(id));
      const out: number[] = [];
      let base = 0;
      for (const part of parts) {
        for (const index of part.indices) out.push(base + index);
        base += part.positions.length / 3;
      }
      return out;
    })()),
  } as Mesh;
  const smooth = readObj(join(dir, pair.file));
  const ob = bounds(original);
  const sb = bounds(smooth);
  rows.push({
    id: pair.ids.join("+"),
    file: pair.file,
    originalMinY: Math.round(ob.minY * 100) / 100,
    originalMaxY: Math.round(ob.maxY * 100) / 100,
    smoothMinY: Math.round(sb.minY * 100) / 100,
    smoothMaxY: Math.round(sb.maxY * 100) / 100,
    dropFt: Math.round((ob.minY - sb.minY) * 100) / 100,
    volumeBelowOriginalFt3: Math.round(volumeBelow(smooth, ob.minY)),
    volumeFartherThan3Ft: farVolume(smooth, original),
    l1Grid: gridOf(ob, FINE, 5),
    sdfGrid: gridOf(ob, COARSE, 10),
    signedSmooth: Math.round(signedVolume(smooth)),
  });
}
const streakIds = [...rows].sort((a, b) => b.dropFt - a.dropFt).slice(0, 3);
const streakRows = streakIds.map((row) => {
  console.log(`streaks ${row.id}`);
  return { id: row.id, ...streaks(readObj(join(dir, row.file))) };
});
const report = {
  cause: "l1Of in lib/interpretation/lab/chunk-1-v3/build.ts calls addSkirt from lib/interpretation/lab/walls-test-2/field.ts. voxelize and buildSdf both set the grid floor to min(0, cluster minY) - 2 ft, and addSkirt fills solid cells from the underside down to y = 0. SMOOTH-6 then blurs that skirted shape.",
  cells: { l1Ft: FINE, sdfFt: COARSE },
  rows,
  streaks: streakRows,
};
writeFileSync(join(dir, "smooth-diagnosis.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(rows.map((row) => ({ id: row.id, drop: row.dropFt, below: row.volumeBelowOriginalFt3, far: row.volumeFartherThan3Ft, oy: row.sdfGrid.oy, bottom: row.originalMinY })), null, 2));
console.log(JSON.stringify(streakRows, null, 2));
