import type { Mesh } from "./mesh";

/** Horizontal cross-section of a solid, used as a plan-distance oracle. */
export type PlanSlice = {
  y: number;
  seg: Float32Array;
  count: number;
  minX: number;
  minZ: number;
  cell: number;
  cols: number;
  rows: number;
  head: Uint32Array;
  list: Uint32Array;
  seen: Uint32Array;
  seenId: number;
};

export function sliceMesh(mesh: Mesh, y: number, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, cell = 2): PlanSlice {
  const p = mesh.positions;
  const ix = mesh.indices;
  const raw: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ys = [p[a + 1], p[b + 1], p[c + 1]];
    const maxY = Math.max(ys[0], ys[1], ys[2]);
    const minY = Math.min(ys[0], ys[1], ys[2]);
    if (maxY < y || minY > y || maxY - minY < 1e-6) continue;
    const xs = [p[a], p[b], p[c]];
    const zs = [p[a + 2], p[b + 2], p[c + 2]];
    const hits: number[] = [];
    const push = (x: number, z: number) => {
      for (let k = 0; k < hits.length; k += 2) {
        if ((hits[k] - x) * (hits[k] - x) + (hits[k + 1] - z) * (hits[k + 1] - z) < 1e-8) return;
      }
      hits.push(x, z);
    };
    for (let e = 0; e < 3; e += 1) {
      const i0 = e;
      const i1 = (e + 1) % 3;
      const d0 = ys[i0] - y;
      const d1 = ys[i1] - y;
      if (d0 === 0 && d1 === 0) continue;
      if (d0 === 0) {
        push(xs[i0], zs[i0]);
        continue;
      }
      if (d1 === 0) {
        push(xs[i1], zs[i1]);
        continue;
      }
      if ((d0 > 0) === (d1 > 0)) continue;
      const t = d0 / (d0 - d1);
      push(xs[i0] + (xs[i1] - xs[i0]) * t, zs[i0] + (zs[i1] - zs[i0]) * t);
    }
    if (hits.length < 4) continue;
    raw.push(hits[0], hits[1], hits[2], hits[3]);
  }
  const count = raw.length / 4;
  const minX = bounds.minX - cell;
  const minZ = bounds.minZ - cell;
  const cols = Math.max(1, Math.ceil((bounds.maxX - bounds.minX + cell * 2) / cell));
  const rows = Math.max(1, Math.ceil((bounds.maxZ - bounds.minZ + cell * 2) / cell));
  const cells = cols * rows;
  const counts = new Uint32Array(cells);
  const colOf = (x: number) => Math.max(0, Math.min(cols - 1, Math.floor((x - minX) / cell)));
  const rowOf = (z: number) => Math.max(0, Math.min(rows - 1, Math.floor((z - minZ) / cell)));
  for (let s = 0; s < count; s += 1) {
    const o = s * 4;
    const c0 = colOf(Math.min(raw[o], raw[o + 2]));
    const c1 = colOf(Math.max(raw[o], raw[o + 2]));
    const r0 = rowOf(Math.min(raw[o + 1], raw[o + 3]));
    const r1 = rowOf(Math.max(raw[o + 1], raw[o + 3]));
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) counts[r * cols + c] += 1;
    }
  }
  const head = new Uint32Array(cells + 1);
  for (let i = 0; i < cells; i += 1) head[i + 1] = head[i] + counts[i];
  const list = new Uint32Array(head[cells]);
  const cursor = head.slice();
  for (let s = 0; s < count; s += 1) {
    const o = s * 4;
    const c0 = colOf(Math.min(raw[o], raw[o + 2]));
    const c1 = colOf(Math.max(raw[o], raw[o + 2]));
    const r0 = rowOf(Math.min(raw[o + 1], raw[o + 3]));
    const r1 = rowOf(Math.max(raw[o + 1], raw[o + 3]));
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) {
        const cellIndex = r * cols + c;
        list[cursor[cellIndex]] = s;
        cursor[cellIndex] += 1;
      }
    }
  }
  return {
    y,
    seg: Float32Array.from(raw),
    count,
    minX,
    minZ,
    cell,
    cols,
    rows,
    head,
    list,
    seen: new Uint32Array(Math.max(1, count)),
    seenId: 1,
  };
}

function segmentDistance(slice: PlanSlice, id: number, x: number, z: number) {
  const o = id * 4;
  const x0 = slice.seg[o], z0 = slice.seg[o + 1], x1 = slice.seg[o + 2], z1 = slice.seg[o + 3];
  const dx = x1 - x0, dz = z1 - z0;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 1e-12 ? ((x - x0) * dx + (z - z0) * dz) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(x - (x0 + dx * t), z - (z0 + dz * t));
}

function nearestBoundary(slice: PlanSlice, x: number, z: number) {
  if (slice.count === 0) return Infinity;
  const col = Math.max(0, Math.min(slice.cols - 1, Math.floor((x - slice.minX) / slice.cell)));
  const row = Math.max(0, Math.min(slice.rows - 1, Math.floor((z - slice.minZ) / slice.cell)));
  let best = Infinity;
  const maxRing = Math.max(slice.cols, slice.rows);
  for (let ring = 0; ring < maxRing; ring += 1) {
    if (ring > 1 && (ring - 1) * slice.cell > best) break;
    const r0 = Math.max(0, row - ring);
    const r1 = Math.min(slice.rows - 1, row + ring);
    const c0 = Math.max(0, col - ring);
    const c1 = Math.min(slice.cols - 1, col + ring);
    for (let r = r0; r <= r1; r += 1) {
      const edgeRow = r === r0 || r === r1 || ring === 0;
      for (let c = c0; c <= c1; c += 1) {
        if (!edgeRow && c !== c0 && c !== c1) continue;
        const cellIndex = r * slice.cols + c;
        const stop = slice.head[cellIndex + 1];
        for (let k = slice.head[cellIndex]; k < stop; k += 1) {
          const d = segmentDistance(slice, slice.list[k], x, z);
          if (d < best) best = d;
        }
      }
    }
    if (best === 0) break;
  }
  return best;
}

function inside(slice: PlanSlice, x: number, z: number) {
  if (slice.count === 0) return false;
  slice.seenId += 1;
  if (slice.seenId === 0xffffffff) {
    slice.seen.fill(0);
    slice.seenId = 1;
  }
  const token = slice.seenId;
  const row = Math.max(0, Math.min(slice.rows - 1, Math.floor((z - slice.minZ) / slice.cell)));
  const col = Math.max(0, Math.min(slice.cols - 1, Math.floor((x - slice.minX) / slice.cell)));
  let hits = 0;
  for (let c = col; c < slice.cols; c += 1) {
    const cellIndex = row * slice.cols + c;
    const stop = slice.head[cellIndex + 1];
    for (let k = slice.head[cellIndex]; k < stop; k += 1) {
      const id = slice.list[k];
      if (slice.seen[id] === token) continue;
      slice.seen[id] = token;
      const o = id * 4;
      const x0 = slice.seg[o], z0 = slice.seg[o + 1], x1 = slice.seg[o + 2], z1 = slice.seg[o + 3];
      const above0 = z0 > z;
      const above1 = z1 > z;
      if (above0 === above1) continue;
      const t = (z - z0) / (z1 - z0);
      const xh = x0 + t * (x1 - x0);
      if (xh > x) hits += 1;
    }
  }
  return (hits & 1) === 1;
}

/** One pass over the mesh, one cross-section per height. Heights must be ascending. */
export function sliceMeshMany(mesh: Mesh, heights: number[], bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, cell = 2) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const raw = heights.map(() => [] as number[]);
  for (let face = 0; face < ix.length; face += 3) {
    const a = ix[face] * 3, b = ix[face + 1] * 3, c = ix[face + 2] * 3;
    const ys = [p[a + 1], p[b + 1], p[c + 1]];
    const maxY = Math.max(ys[0], ys[1], ys[2]);
    const minY = Math.min(ys[0], ys[1], ys[2]);
    if (maxY - minY < 1e-6) continue;
    const xs = [p[a], p[b], p[c]];
    const zs = [p[a + 2], p[b + 2], p[c + 2]];
    for (let h = 0; h < heights.length; h += 1) {
      const y = heights[h];
      if (y < minY || y > maxY) continue;
      const hits: number[] = [];
      const push = (x: number, z: number) => {
        for (let k = 0; k < hits.length; k += 2) {
          if ((hits[k] - x) * (hits[k] - x) + (hits[k + 1] - z) * (hits[k + 1] - z) < 1e-8) return;
        }
        hits.push(x, z);
      };
      for (let e = 0; e < 3; e += 1) {
        const i0 = e;
        const i1 = (e + 1) % 3;
        const d0 = ys[i0] - y;
        const d1 = ys[i1] - y;
        if (d0 === 0 && d1 === 0) continue;
        if (d0 === 0) {
          push(xs[i0], zs[i0]);
          continue;
        }
        if (d1 === 0) {
          push(xs[i1], zs[i1]);
          continue;
        }
        if ((d0 > 0) === (d1 > 0)) continue;
        const t = d0 / (d0 - d1);
        push(xs[i0] + (xs[i1] - xs[i0]) * t, zs[i0] + (zs[i1] - zs[i0]) * t);
      }
      if (hits.length >= 4) raw[h].push(hits[0], hits[1], hits[2], hits[3]);
    }
  }
  return raw.map((segs, index) => binSegments(segs, heights[index], bounds, cell));
}

function binSegments(raw: number[], y: number, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, cell: number): PlanSlice {
  const count = raw.length / 4;
  const minX = bounds.minX - cell;
  const minZ = bounds.minZ - cell;
  const cols = Math.max(1, Math.ceil((bounds.maxX - bounds.minX + cell * 2) / cell));
  const rows = Math.max(1, Math.ceil((bounds.maxZ - bounds.minZ + cell * 2) / cell));
  const cells = cols * rows;
  const counts = new Uint32Array(cells);
  const colOf = (x: number) => Math.max(0, Math.min(cols - 1, Math.floor((x - minX) / cell)));
  const rowOf = (z: number) => Math.max(0, Math.min(rows - 1, Math.floor((z - minZ) / cell)));
  const touch = (s: number, visit: (cellIndex: number) => void) => {
    const o = s * 4;
    const c0 = colOf(Math.min(raw[o], raw[o + 2]));
    const c1 = colOf(Math.max(raw[o], raw[o + 2]));
    const r0 = rowOf(Math.min(raw[o + 1], raw[o + 3]));
    const r1 = rowOf(Math.max(raw[o + 1], raw[o + 3]));
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) visit(r * cols + c);
    }
  };
  for (let s = 0; s < count; s += 1) touch(s, (cellIndex) => { counts[cellIndex] += 1; });
  const head = new Uint32Array(cells + 1);
  for (let i = 0; i < cells; i += 1) head[i + 1] = head[i] + counts[i];
  const list = new Uint32Array(head[cells]);
  const cursor = head.slice();
  for (let s = 0; s < count; s += 1) {
    touch(s, (cellIndex) => {
      list[cursor[cellIndex]] = s;
      cursor[cellIndex] += 1;
    });
  }
  return { y, seg: Float32Array.from(raw), count, minX, minZ, cell, cols, rows, head, list, seen: new Uint32Array(Math.max(1, count)), seenId: 1 };
}

/** Plan distance to the occupied cross-section. Inside is 0. */
export function planDistance(slice: PlanSlice, x: number, z: number) {
  const boundary = nearestBoundary(slice, x, z);
  if (boundary <= 1) return boundary;
  const maxX = slice.minX + slice.cols * slice.cell;
  const maxZ = slice.minZ + slice.rows * slice.cell;
  if (x >= slice.minX && x <= maxX && z >= slice.minZ && z <= maxZ && inside(slice, x, z)) return 0;
  return boundary;
}

/**
 * A sample is solid when the mass occupies it at the mid-height of the nearby wall.
 * Nearby heights are the contiguous band of slices within 2 ft of the closest approach.
 * The sample is solid when the plan distance at that mid-height is 1 ft or less.
 */
export function occupiedAtMidHeight(slices: PlanSlice[], x: number, z: number) {
  if (slices.length === 0) return false;
  let best = 0;
  const dists = new Array<number>(slices.length);
  for (let i = 0; i < slices.length; i += 1) {
    dists[i] = planDistance(slices[i], x, z);
    if (dists[i] < dists[best]) best = i;
  }
  if (!Number.isFinite(dists[best])) return false;
  const limit = dists[best] + 2;
  let lo = best;
  let hi = best;
  while (lo > 0 && dists[lo - 1] <= limit) lo -= 1;
  while (hi < slices.length - 1 && dists[hi + 1] <= limit) hi += 1;
  const mid = (slices[lo].y + slices[hi].y) / 2;
  let distance = dists[lo];
  for (let i = lo; i < hi; i += 1) {
    const y0 = slices[i].y;
    const y1 = slices[i + 1].y;
    if (mid < y0 || mid > y1) continue;
    const span = y1 - y0 || 1;
    const t = (mid - y0) / span;
    distance = dists[i] * (1 - t) + dists[i + 1] * t;
    break;
  }
  return distance <= 1;
}
