/**
 * Headless check: exterior fabric shrinkwrap around cluster solids.
 * Outside-only thin veil — no interior invasion.
 */
import { loadEnclosureDisplayBodies } from "@/lib/enclosure/test-substrate";
import { buildClusterShrinkwrap } from "@/lib/enclosure/cluster-shrinkwrap";

const bodies = loadEnclosureDisplayBodies();
const solids = bodies.solids.map((solid) => ({
  positions: solid.positions,
  indices: solid.indices,
}));
console.log(`solids ${solids.length}`);

let minY = Infinity;
let maxY = -Infinity;
let minX = Infinity;
let maxX = -Infinity;
let minZ = Infinity;
let maxZ = -Infinity;
for (const solid of solids) {
  const p = solid.positions;
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]);
    minY = Math.min(minY, p[i + 1]);
    minZ = Math.min(minZ, p[i + 2]);
    maxX = Math.max(maxX, p[i]);
    maxY = Math.max(maxY, p[i + 1]);
    maxZ = Math.max(maxZ, p[i + 2]);
  }
}
const solidSpan = Math.max(maxX - minX, maxY - minY, maxZ - minZ);

const started = Date.now();
const veil = buildClusterShrinkwrap(solids);
if (!veil) {
  console.error("FAIL: shrinkwrap returned null");
  process.exit(1);
}

const verts = veil.positions.length / 3;
const tris = veil.indices.length / 3;
console.log(`veil verts ${verts} · tris ${tris} · ${(Date.now() - started) / 1000}s`);

let vMinX = Infinity;
let vMinY = Infinity;
let vMinZ = Infinity;
let vMaxX = -Infinity;
let vMaxY = -Infinity;
let vMaxZ = -Infinity;
for (let i = 0; i < veil.positions.length; i += 3) {
  vMinX = Math.min(vMinX, veil.positions[i]);
  vMinY = Math.min(vMinY, veil.positions[i + 1]);
  vMinZ = Math.min(vMinZ, veil.positions[i + 2]);
  vMaxX = Math.max(vMaxX, veil.positions[i]);
  vMaxY = Math.max(vMaxY, veil.positions[i + 1]);
  vMaxZ = Math.max(vMaxZ, veil.positions[i + 2]);
}
const veilSpan = Math.max(vMaxX - vMinX, vMaxY - vMinY, vMaxZ - vMinZ);
const padX = Math.max(minX - vMinX, vMaxX - maxX);
const padY = Math.max(minY - vMinY, vMaxY - maxY);
const padZ = Math.max(minZ - vMinZ, vMaxZ - maxZ);
const maxPad = Math.max(padX, padY, padZ);
console.log(`solid span ${solidSpan.toFixed(1)} · veil span ${veilSpan.toFixed(1)} · max pad ${maxPad.toFixed(2)}`);

const cx = (minX + maxX) * 0.5;
const cy = (minY + maxY) * 0.5;
const cz = (minZ + maxZ) * 0.5;
let spanHits = 0;
const probeAxes = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
] as const;
for (const [ax, ay, az] of probeAxes) {
  let best = -Infinity;
  for (let i = 0; i < veil.positions.length; i += 3) {
    const dx = veil.positions[i] - cx;
    const dy = veil.positions[i + 1] - cy;
    const dz = veil.positions[i + 2] - cz;
    best = Math.max(best, dx * ax + dy * ay + dz * az);
  }
  if (best > 1) spanHits += 1;
}
console.log(`axis span hits ${spanHits}/6`);

if (verts < 200 || tris < 200) {
  console.error("FAIL: veil too sparse");
  process.exit(1);
}
if (spanHits < 4) {
  console.error("FAIL: veil does not wrap the assembly exterior");
  process.exit(1);
}
if (veilSpan > solidSpan * 1.35 || maxPad > 4) {
  console.error("FAIL: veil expanded far beyond the clusters");
  process.exit(1);
}

console.log("OK: exterior fabric shrinkwrap built");
