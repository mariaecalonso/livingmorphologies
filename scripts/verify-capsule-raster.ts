/**
 * One capsule from (0,0,0) to (20,0,0) ft, r = 1 ft.
 * Mesh must be a single continuous tube. Chunk bounds must not clip it.
 */
import {
  capsuleRasterBounds,
  meshComponentCount,
  meshSparseCapsules,
} from "@/lib/enclosure/centerline-consolidate";
import { capsuleSDF } from "@/lib/enclosure/network-sdf-mesh";
import type { NetworkGraph } from "@/lib/enclosure/network-sdf-mesh";

function assert(ok: unknown, message: string) {
  if (!ok) throw new Error(message);
}

const a = { x: 0, y: 0, z: 0 };
const b = { x: 20, y: 0, z: 0 };
const ra = 1;
const rb = 1;
const pad = 1.85 + 2 * 0.4;

function expectedSdf(px: number, py: number, pz: number) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const apx = px - a.x;
  const apy = py - a.y;
  const apz = pz - a.z;
  const ab2 = abx * abx + aby * aby + abz * abz;
  const h = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / ab2));
  return Math.hypot(px - a.x - h * abx, py - a.y - h * aby, pz - a.z - h * abz) - (ra + (rb - ra) * h);
}

const samples: Array<[number, number, number]> = [
  [0, 0, 0],
  [10, 0, 0],
  [20, 0, 0],
  [10, 1.5, 0],
  [-2, 0, 0],
  [22, 0.2, 0.1],
  [5, 0, 3],
];
for (const [x, y, z] of samples) {
  const got = capsuleSDF(x, y, z, a.x, a.y, a.z, b.x, b.y, b.z, ra, rb);
  const want = expectedSdf(x, y, z);
  assert(Math.abs(got - want) < 1e-9, `SDF mismatch at (${x},${y},${z}): ${got} vs ${want}`);
}

const box = capsuleRasterBounds(a.x, a.y, a.z, b.x, b.y, b.z, ra, rb, pad);
assert(box.minX <= a.x - (Math.max(ra, rb) + pad) + 1e-9, "AABB min X does not cover endpoint A");
assert(box.maxX >= b.x + (Math.max(ra, rb) + pad) - 1e-9, "AABB max X does not cover endpoint B");
assert(box.minX <= Math.min(a.x, b.x) - (Math.max(ra, rb) + pad) + 1e-9, "AABB min is not min(a,b)-(r+pad)");
assert(box.maxX >= Math.max(a.x, b.x) + (Math.max(ra, rb) + pad) - 1e-9, "AABB max is not max(a,b)+(r+pad)");

const graph: NetworkGraph = {
  nodes: [
    { id: 0, x: a.x, y: a.y, z: a.z },
    { id: 1, x: b.x, y: b.y, z: b.z },
  ],
  edges: [{ id: 0, a: 0, b: 1, flux: 1, radius: 1 }],
};

const meshed = meshSparseCapsules(graph, 0.55, 1.85, 0.4);
assert(meshed.mesh.indices.length > 0, "capsule mesh is empty");
const comps = meshComponentCount(meshed.mesh);
assert(comps === 1, `capsule mesh has ${comps} components, expected 1 continuous tube`);

let minX = Infinity;
let maxX = -Infinity;
for (let i = 0; i < meshed.mesh.positions.length; i += 3) {
  minX = Math.min(minX, meshed.mesh.positions[i]);
  maxX = Math.max(maxX, meshed.mesh.positions[i]);
}
assert(minX < a.x, `mesh min X ${minX} does not cover endpoint A`);
assert(maxX > b.x, `mesh max X ${maxX} does not cover endpoint B`);
assert(maxX - minX > 18, `mesh span ${maxX - minX} is too short for a 20 ft capsule`);

/** Capsule sits across chunk planes (CHUNK_CELLS * 0.4 ft). */
assert(minX < 12.8 && maxX > 12.8, "chunk boundary at 12.8 ft clipped the capsule");

console.log(JSON.stringify({
  ok: true,
  tris: meshed.mesh.indices.length / 3,
  components: comps,
  minX,
  maxX,
  voxelSizeFt: meshed.voxelSizeFt,
}, null, 2));
