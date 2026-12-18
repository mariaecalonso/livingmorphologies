/** Read-only: distance from recorded opening centers to the original and closed complete meshes. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

function pointTriangle(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return Math.hypot(apx, apy, apz);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return Math.hypot(bpx, bpy, bpz);
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return Math.hypot(cpx, cpy, cpz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return Math.hypot(ax + abx * v - px, ay + aby * v - py, az + abz * v - pz);
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return Math.hypot(ax + acx * w - px, ay + acy * w - py, az + acz * w - pz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return Math.hypot(bx + (cx - bx) * w - px, by + (cy - by) * w - py, bz + (cz - bz) * w - pz);
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  return Math.hypot(ax + abx * v + acx * w - px, ay + aby * v + acy * w - py, az + abz * v + acz * w - pz);
}

function nearest(mesh: Mesh, x: number, y: number, z: number) {
  const cell = 8;
  const buckets = new Map<string, number[]>();
  const ip = mesh.positions, ix = mesh.indices;
  const sx = Math.floor(x / cell), sy = Math.floor(y / cell), sz = Math.floor(z / cell);
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const minX = Math.floor(Math.min(ip[a], ip[b], ip[c]) / cell);
    const maxX = Math.floor(Math.max(ip[a], ip[b], ip[c]) / cell);
    const minY = Math.floor(Math.min(ip[a + 1], ip[b + 1], ip[c + 1]) / cell);
    const maxY = Math.floor(Math.max(ip[a + 1], ip[b + 1], ip[c + 1]) / cell);
    const minZ = Math.floor(Math.min(ip[a + 2], ip[b + 2], ip[c + 2]) / cell);
    const maxZ = Math.floor(Math.max(ip[a + 2], ip[b + 2], ip[c + 2]) / cell);
    if (maxX < sx - 2 || minX > sx + 2 || maxY < sy - 2 || minY > sy + 2 || maxZ < sz - 2 || minZ > sz + 2) continue;
    for (let zz = minZ; zz <= maxZ; zz += 1) for (let yy = minY; yy <= maxY; yy += 1) for (let xx = minX; xx <= maxX; xx += 1) {
      const key = `${xx},${yy},${zz}`;
      const list = buckets.get(key);
      if (list) list.push(t); else buckets.set(key, [t]);
    }
  }
  let best = Infinity;
  for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
    const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
    if (!list) continue;
    for (const t of list) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const d = pointTriangle(x, y, z, ip[a], ip[a + 1], ip[a + 2], ip[b], ip[b + 1], ip[b + 2], ip[c], ip[c + 1], ip[c + 2]);
      if (d < best) best = d;
    }
  }
  return best;
}

const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
const original = readObj(join(dir, "stage-7-complete.obj"));
const closed = readObj(join(dir, "stage-7-complete-closed.obj"));
const rows = JSON.parse(readFileSync(join(dir, "openings.json"), "utf8")) as { klass: string; x: number; z: number; y0: number; height: number; width: number }[];
const tally: Record<string, { n: number; voidThenFilled: number; alreadyOnSurface: number; stillVoid: number }> = {};
for (const row of rows) {
  if (row.klass !== "passage" && row.klass !== "niche" && row.klass !== "window") continue;
  const y = row.y0 + row.height * 0.5;
  const fromOriginal = nearest(original, row.x, y, row.z);
  const fromClosed = nearest(closed, row.x, y, row.z);
  const bin = tally[row.klass] ?? (tally[row.klass] = { n: 0, voidThenFilled: 0, alreadyOnSurface: 0, stillVoid: 0 });
  bin.n += 1;
  if (fromOriginal > 1 && fromClosed < 0.6) bin.voidThenFilled += 1;
  else if (fromOriginal <= 1) bin.alreadyOnSurface += 1;
  else bin.stillVoid += 1;
  if (bin.n <= 3) console.log(row.klass, row.width.toFixed(1), "orig", fromOriginal.toFixed(2), "closed", fromClosed.toFixed(2));
}
console.log(JSON.stringify(tally, null, 2));
