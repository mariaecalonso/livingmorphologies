import type { Mesh } from "./mesh";

export type RayIndex = {
  positions: Float32Array;
  indices: Uint32Array;
  minX: number;
  minZ: number;
  cell: number;
  cols: number;
  rows: number;
  head: Uint32Array;
  list: Uint32Array;
  large: Uint32Array;
};

export function buildRayIndex(mesh: Mesh, cell = 4): RayIndex {
  const p = mesh.positions;
  const ix = mesh.indices;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  minX -= cell;
  minZ -= cell;
  const cols = Math.max(1, Math.ceil((maxX - minX + cell * 2) / cell));
  const rows = Math.max(1, Math.ceil((maxZ - minZ + cell * 2) / cell));
  const tris = ix.length / 3;
  const counts = new Uint32Array(cols * rows);
  const large: number[] = [];
  const spanLimit = cell * 8;
  const boxOf = (tri: number) => {
    const a = ix[tri * 3] * 3, b = ix[tri * 3 + 1] * 3, c = ix[tri * 3 + 2] * 3;
    const x0 = Math.min(p[a], p[b], p[c]);
    const x1 = Math.max(p[a], p[b], p[c]);
    const z0 = Math.min(p[a + 2], p[b + 2], p[c + 2]);
    const z1 = Math.max(p[a + 2], p[b + 2], p[c + 2]);
    return { x0, x1, z0, z1 };
  };
  for (let tri = 0; tri < tris; tri += 1) {
    const box = boxOf(tri);
    if (box.x1 - box.x0 > spanLimit || box.z1 - box.z0 > spanLimit) {
      large.push(tri);
      continue;
    }
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor((box.x0 - minX) / cell)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor((box.x1 - minX) / cell)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor((box.z0 - minZ) / cell)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor((box.z1 - minZ) / cell)));
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) counts[r * cols + c] += 1;
    }
  }
  const head = new Uint32Array(cols * rows + 1);
  for (let i = 0; i < cols * rows; i += 1) head[i + 1] = head[i] + counts[i];
  const list = new Uint32Array(head[cols * rows]);
  const cursor = head.slice();
  for (let tri = 0; tri < tris; tri += 1) {
    const box = boxOf(tri);
    if (box.x1 - box.x0 > spanLimit || box.z1 - box.z0 > spanLimit) continue;
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor((box.x0 - minX) / cell)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor((box.x1 - minX) / cell)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor((box.z0 - minZ) / cell)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor((box.z1 - minZ) / cell)));
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) {
        const cellIndex = r * cols + c;
        list[cursor[cellIndex]] = tri;
        cursor[cellIndex] += 1;
      }
    }
  }
  return { positions: p, indices: ix, minX, minZ, cell, cols, rows, head, list, large: Uint32Array.from(large) };
}

/**
 * Lowest upward hit on a downward-facing face: the skin underside.
 * A grazing side wall is not the underside. Null when that face is missing.
 */
export function rayUp(index: RayIndex, x: number, z: number, y0: number): number | null {
  const p = index.positions;
  const ix = index.indices;
  let low = Infinity;
  let high = Infinity;
  const test = (tri: number) => {
    const a = ix[tri * 3] * 3, b = ix[tri * 3 + 1] * 3, c = ix[tri * 3 + 2] * 3;
    const hit = verticalHit(p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2], x, y0, z);
    if (hit === null || hit.ny >= -0.2) return;
    if (hit.y < low) low = hit.y;
    if (hit.y >= y0 + 6 && hit.y < high) high = hit.y;
  };
  const col = Math.floor((x - index.minX) / index.cell);
  const row = Math.floor((z - index.minZ) / index.cell);
  if (col >= 0 && row >= 0 && col < index.cols && row < index.rows) {
    const cellIndex = row * index.cols + col;
    for (let k = index.head[cellIndex]; k < index.head[cellIndex + 1]; k += 1) test(index.list[k]);
  }
  for (let i = 0; i < index.large.length; i += 1) test(index.large[i]);
  if (Number.isFinite(high)) return high;
  return Number.isFinite(low) ? low : null;
}

function verticalHit(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, ox: number, oy: number, oz: number) {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const px = e2z;
  const pz = -e2x;
  const det = e1x * px + e1z * pz;
  if (det > -1e-8 && det < 1e-8) return null;
  const inv = 1 / det;
  const tx = ox - ax, ty = oy - ay, tz = oz - az;
  const u = (tx * px + tz * pz) * inv;
  if (u < 0 || u > 1) return null;
  const qy = tz * e1x - tx * e1z;
  const v = qy * inv;
  if (v < 0 || u + v > 1) return null;
  const qx = ty * e1z - tz * e1y;
  const qz = tx * e1y - ty * e1x;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  if (t <= 0.2) return null;
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  return { y: oy + t, ny: len > 1e-8 ? ny / len : 0 };
}

export function assertRayHitsPlane() {
  const positions = Float32Array.from([0, 10, 0, 4, 10, 0, 0, 10, 4]);
  const indices = Uint32Array.from([0, 1, 2]);
  const index = buildRayIndex({ positions, indices }, 2);
  const hit = rayUp(index, 1, 1, 0);
  if (hit === null || Math.abs(hit - 10) > 1e-3) throw new Error(`Skin ray self-check failed (${hit}).`);
}
