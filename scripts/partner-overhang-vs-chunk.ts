import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const site = JSON.parse(readFileSync(join(process.cwd(), "data", "skill5", "herald-site.json"), "utf8")) as {
  site: { ring: [number, number][] };
};
const ring = site.site.ring;
function inside(x: number, z: number) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / ((zj - zi) || 1e-12) + xi) hit = !hit;
  }
  return hit;
}
const clusters = readObj(join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3", "stage-2-clusters.obj"));
let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
const p = clusters.positions;
for (let i = 0; i < p.length; i += 3) {
  if (p[i] < minX) minX = p[i];
  if (p[i] > maxX) maxX = p[i];
  if (p[i + 2] < minZ) minZ = p[i + 2];
  if (p[i + 2] > maxZ) maxZ = p[i + 2];
}
const skin = readObj(join(process.cwd(), "data", "envelope", "handoff", "envelope-inner-skin-v1.obj"));
const s = skin.positions;
let near = 0, farMax = 0;
let nearAt = { x: 0, z: 0, d: 0 };
for (let i = 0; i < s.length; i += 12) {
  const x = s[i], z = s[i + 2];
  if (inside(x, z)) continue;
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dz = z < minZ ? minZ - z : z > maxZ ? z - maxZ : 0;
  const d = Math.hypot(dx, dz);
  if (d < 40) near += 1;
  if (d > farMax) { farMax = d; nearAt = { x, z, d }; }
}
console.log(JSON.stringify({ clusterBox: { minX, maxX, minZ, maxZ }, outsideSamplesNear40ft: near, farthestOutsideSample: nearAt }, null, 2));
