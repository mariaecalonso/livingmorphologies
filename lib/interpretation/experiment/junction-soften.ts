/**
 * Experimental junction study for one A07 pair.
 *
 * This module only reads the posed meshes. It does not write A07, the smoothed
 * copies, the Atlas, or the interpretation pipeline store. The result stays in
 * memory. Opening this study does not bind the Atlas pipeline.
 *
 * Remove the experiment by deleting:
 * - lib/interpretation/experiment/junction-soften.ts
 * - app/api/interpretation/junction-study/route.ts
 * - components/interpretation/junction-study.tsx
 * - components/interpretation/junction-frames.tsx
 * - components/interpretation/junction-study.module.css
 * - the `study=junction` branch in app/lab/interpretation/page.tsx
 * - the Junction study link in components/interpretation/atlas-stage.tsx
 */
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { readPlacedMesh, type PlacedSourceMesh } from "@/lib/interpretation/engine/source-mesh";

export const JUNCTION_STUDY_CONTRACT = "interpretation-junction-study-v1" as const;
export const JUNCTION_PAIR = ["occ-z16--1u", "occ-z16--21"] as const;

const BAND_FT = 2.2;
const SEAM_FT = 0.35;
const CELL_FT = 1.6;
const SOFT_PASSES = 6;

type Hit = {
  distance: number;
  qx: number;
  qy: number;
  qz: number;
  nx: number;
  ny: number;
  nz: number;
};

type Box = { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };

export type JunctionCamera = {
  look: [number, number, number];
  oblique: { yaw: number; pitch: number; distance: number };
  section: { yaw: number; pitch: number; distance: number; normal: [number, number, number] };
};

export type JunctionStudy = {
  contract: typeof JUNCTION_STUDY_CONTRACT;
  assemblyId: "A07";
  pair: readonly [string, string];
  reason: string;
  states: {
    id: "original" | "junction" | "softened";
    label: string;
    meshes: { id: string; positions: string; indices: string }[];
  }[];
  seam: string;
  camera: JunctionCamera;
  metrics: {
    seamVertices: number;
    seamGapFt: number;
    seamGapAfterSofteningFt: number;
    featureMoveFt: { outsideContact: [number, number]; insideContact: [number, number] };
    junctionMaxMoveFt: [number, number];
    softenMaxMoveFt: [number, number];
    silhouetteDeltaFt: {
      junction: [number, number];
      softened: [number, number];
    };
    outsideBandMaxMoveFt: number;
    openingLengthFt: { before: [number, number]; after: [number, number] };
    groundShiftFt: [number, number];
  };
};

class TriangleIndex {
  private readonly cells = new Map<string, number[]>();
  constructor(
    private readonly positions: Float32Array,
    private readonly indices: Uint32Array,
  ) {
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const ia = indices[triangle] * 3;
      const ib = indices[triangle + 1] * 3;
      const ic = indices[triangle + 2] * 3;
      const minX = Math.min(positions[ia], positions[ib], positions[ic]);
      const maxX = Math.max(positions[ia], positions[ib], positions[ic]);
      const minY = Math.min(positions[ia + 1], positions[ib + 1], positions[ic + 1]);
      const maxY = Math.max(positions[ia + 1], positions[ib + 1], positions[ic + 1]);
      const minZ = Math.min(positions[ia + 2], positions[ib + 2], positions[ic + 2]);
      const maxZ = Math.max(positions[ia + 2], positions[ib + 2], positions[ic + 2]);
      const x0 = Math.floor(minX / CELL_FT);
      const x1 = Math.floor(maxX / CELL_FT);
      const y0 = Math.floor(minY / CELL_FT);
      const y1 = Math.floor(maxY / CELL_FT);
      const z0 = Math.floor(minZ / CELL_FT);
      const z1 = Math.floor(maxZ / CELL_FT);
      for (let x = x0; x <= x1; x += 1) {
        for (let y = y0; y <= y1; y += 1) {
          for (let z = z0; z <= z1; z += 1) {
            const key = `${x},${y},${z}`;
            const list = this.cells.get(key);
            if (list) list.push(triangle);
            else this.cells.set(key, [triangle]);
          }
        }
      }
    }
  }

  closest(px: number, py: number, pz: number, limit: number): Hit | null {
    const cx = Math.floor(px / CELL_FT);
    const cy = Math.floor(py / CELL_FT);
    const cz = Math.floor(pz / CELL_FT);
    const reach = Math.ceil(limit / CELL_FT);
    let best = limit;
    let found: Hit | null = null;
    const seen = new Set<number>();
    for (let ox = -reach; ox <= reach; ox += 1) {
      for (let oy = -reach; oy <= reach; oy += 1) {
        for (let oz = -reach; oz <= reach; oz += 1) {
          const list = this.cells.get(`${cx + ox},${cy + oy},${cz + oz}`);
          if (!list) continue;
          for (const triangle of list) {
            if (seen.has(triangle)) continue;
            seen.add(triangle);
            const hit = closestOnTriangle(this.positions, this.indices, triangle, px, py, pz);
            if (hit.distance < best) {
              best = hit.distance;
              found = hit;
            }
          }
        }
      }
    }
    return found;
  }
}

function closestOnTriangle(positions: Float32Array, indices: Uint32Array, triangle: number, px: number, py: number, pz: number): Hit {
  const ia = indices[triangle] * 3;
  const ib = indices[triangle + 1] * 3;
  const ic = indices[triangle + 2] * 3;
  const ax = positions[ia];
  const ay = positions[ia + 1];
  const az = positions[ia + 2];
  const bx = positions[ib];
  const by = positions[ib + 1];
  const bz = positions[ib + 2];
  const cx = positions[ic];
  const cy = positions[ic + 1];
  const cz = positions[ic + 2];
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let sx = ax;
  let sy = ay;
  let sz = az;
  if (!(d1 <= 0 && d2 <= 0)) {
    const d3 = abx * (px - bx) + aby * (py - by) + abz * (pz - bz);
    const d4 = acx * (px - bx) + acy * (py - by) + acz * (pz - bz);
    if (d3 >= 0 && d4 <= d3) {
      sx = bx; sy = by; sz = bz;
    } else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        sx = ax + abx * v; sy = ay + aby * v; sz = az + abz * v;
      } else {
        const d5 = abx * (px - cx) + aby * (py - cy) + abz * (pz - cz);
        const d6 = acx * (px - cx) + acy * (py - cy) + acz * (pz - cz);
        if (d6 >= 0 && d5 <= d6) {
          sx = cx; sy = cy; sz = cz;
        } else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const w = d2 / (d2 - d6);
            sx = ax + acx * w; sy = ay + acy * w; sz = az + acz * w;
          } else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
              sx = bx + (cx - bx) * w; sy = by + (cy - by) * w; sz = bz + (cz - bz) * w;
            } else {
              const denom = 1 / (va + vb + vc);
              const v = vb * denom;
              const w = vc * denom;
              sx = ax + abx * v + acx * w;
              sz = az + abz * v + acz * w;
              sy = ay + aby * v + acy * w;
            }
          }
        }
      }
    }
  }
  const dx = px - sx;
  const dy = py - sy;
  const dz = pz - sz;
  const nnx = aby * acz - abz * acy;
  const nny = abz * acx - abx * acz;
  const nnz = abx * acy - aby * acx;
  const length = Math.hypot(nnx, nny, nnz) || 1;
  return { distance: Math.hypot(dx, dy, dz), qx: sx, qy: sy, qz: sz, nx: nnx / length, ny: nny / length, nz: nnz / length };
}

function boxOf(positions: Float32Array): Box {
  const box: Box = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  for (let index = 0; index < positions.length; index += 3) {
    box.minX = Math.min(box.minX, positions[index]);
    box.minY = Math.min(box.minY, positions[index + 1]);
    box.minZ = Math.min(box.minZ, positions[index + 2]);
    box.maxX = Math.max(box.maxX, positions[index]);
    box.maxY = Math.max(box.maxY, positions[index + 1]);
    box.maxZ = Math.max(box.maxZ, positions[index + 2]);
  }
  return box;
}

function collectHits(source: Float32Array, target: TriangleIndex) {
  const hits: (Hit | null)[] = new Array(source.length / 3);
  for (let vertex = 0; vertex < hits.length; vertex += 1) {
    const index = vertex * 3;
    hits[vertex] = target.closest(source[index], source[index + 1], source[index + 2], BAND_FT);
  }
  return hits;
}

function vertexNormals(positions: Float32Array, indices: Uint32Array) {
  const normals = new Float32Array(positions.length);
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const ia = indices[triangle] * 3;
    const ib = indices[triangle + 1] * 3;
    const ic = indices[triangle + 2] * 3;
    const ux = positions[ib] - positions[ia];
    const uy = positions[ib + 1] - positions[ia + 1];
    const uz = positions[ib + 2] - positions[ia + 2];
    const vx = positions[ic] - positions[ia];
    const vy = positions[ic + 1] - positions[ia + 1];
    const vz = positions[ic + 2] - positions[ia + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const at of [ia, ib, ic]) {
      normals[at] += nx;
      normals[at + 1] += ny;
      normals[at + 2] += nz;
    }
  }
  return normals;
}

function boundaryVertices(indices: Uint32Array, count: number) {
  const edges = new Map<string, number>();
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const corners = [indices[triangle], indices[triangle + 1], indices[triangle + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  const pin = new Uint8Array(count);
  let length = 0;
  for (const [key, uses] of edges) {
    if (uses !== 1) continue;
    const [a, b] = key.split(":").map(Number);
    pin[a] = 1;
    pin[b] = 1;
    length += 1;
  }
  return { pin, edges: length };
}

function openingLength(positions: Float32Array, indices: Uint32Array) {
  const edges = new Map<string, number>();
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const corners = [indices[triangle], indices[triangle + 1], indices[triangle + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  let length = 0;
  for (const [key, uses] of edges) {
    if (uses !== 1) continue;
    const [a, b] = key.split(":").map(Number);
    length += Math.hypot(
      positions[a * 3] - positions[b * 3],
      positions[a * 3 + 1] - positions[b * 3 + 1],
      positions[a * 3 + 2] - positions[b * 3 + 2],
    );
  }
  return length;
}

function falloff(distance: number) {
  if (distance >= BAND_FT) return 0;
  const t = 1 - distance / BAND_FT;
  return t * t * (3 - 2 * t);
}

function blendPair(source: Float32Array, hits: readonly (Hit | null)[], normals: Float32Array) {
  const next = source.slice();
  const seam: number[] = [];
  let maxMove = 0;
  let outside = 0;
  for (let vertex = 0; vertex < hits.length; vertex += 1) {
    const hit = hits[vertex];
    const index = vertex * 3;
    if (!hit) continue;
    const weight = falloff(hit.distance);
    if (weight <= 0) continue;
    const px = source[index];
    const py = source[index + 1];
    const pz = source[index + 2];
    const side = (px - hit.qx) * hit.nx + (py - hit.qy) * hit.ny + (pz - hit.qz) * hit.nz;
    const mx = (px + hit.qx) * 0.5;
    const my = (py + hit.qy) * 0.5;
    const mz = (pz + hit.qz) * 0.5;
    let nx = normals[index];
    let ny = normals[index + 1];
    let nz = normals[index + 2];
    const own = Math.hypot(nx, ny, nz) || 1;
    nx /= own; ny /= own; nz /= own;
    let ox = hit.nx;
    let oy = hit.ny;
    let oz = hit.nz;
    if (nx * ox + ny * oy + nz * oz > 0) {
      ox = -ox; oy = -oy; oz = -oz;
    }
    let bx = nx + ox;
    let by = ny + oy;
    let bz = nz + oz;
    const bl = Math.hypot(bx, by, bz);
    if (bl < 1e-4) {
      bx = nx; by = ny; bz = nz;
    } else {
      bx /= bl; by /= bl; bz /= bl;
    }
    if (hit.distance <= SEAM_FT) {
      next[index] = mx;
      next[index + 1] = my;
      next[index + 2] = mz;
      seam.push(vertex);
      maxMove = Math.max(maxMove, Math.hypot(mx - px, my - py, mz - pz));
      continue;
    }
    const shoulder = Math.sin(Math.PI * weight) * 0.12;
    const pull = side < 0 ? Math.min(hit.distance, 0.85) : hit.distance * 0.5;
    next[index] = px + (mx - px) * weight + (side < 0 ? hit.nx * pull * weight : 0) + bx * shoulder * (1 - weight);
    next[index + 1] = py + (my - py) * weight + (side < 0 ? hit.ny * pull * weight : 0) + by * shoulder * (1 - weight);
    next[index + 2] = pz + (mz - pz) * weight + (side < 0 ? hit.nz * pull * weight : 0) + bz * shoulder * (1 - weight);
    const move = Math.hypot(next[index] - px, next[index + 1] - py, next[index + 2] - pz);
    maxMove = Math.max(maxMove, move);
    if (hit.distance > BAND_FT - 1e-4) outside = Math.max(outside, move);
  }
  return { positions: next, seam, maxMove, outside };
}

function shareSeam(left: Float32Array, leftSeam: readonly number[], right: Float32Array, rightSeam: readonly number[]) {
  const cell = 0.8;
  const grid = new Map<string, number[]>();
  for (const vertex of rightSeam) {
    const index = vertex * 3;
    const key = `${Math.floor(right[index] / cell)},${Math.floor(right[index + 1] / cell)},${Math.floor(right[index + 2] / cell)}`;
    const list = grid.get(key);
    if (list) list.push(vertex);
    else grid.set(key, [vertex]);
  }
  let gap = 0;
  let paired = 0;
  for (const vertex of leftSeam) {
    const index = vertex * 3;
    const cx = Math.floor(left[index] / cell);
    const cy = Math.floor(left[index + 1] / cell);
    const cz = Math.floor(left[index + 2] / cell);
    let best = 0.7;
    let match = -1;
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let oz = -1; oz <= 1; oz += 1) {
          const list = grid.get(`${cx + ox},${cy + oy},${cz + oz}`);
          if (!list) continue;
          for (const other of list) {
            const at = other * 3;
            const distance = Math.hypot(left[index] - right[at], left[index + 1] - right[at + 1], left[index + 2] - right[at + 2]);
            if (distance < best) {
              best = distance;
              match = other;
            }
          }
        }
      }
    }
    if (match < 0) {
      gap = Math.max(gap, best);
      continue;
    }
    const at = match * 3;
    const mx = (left[index] + right[at]) * 0.5;
    const my = (left[index + 1] + right[at + 1]) * 0.5;
    const mz = (left[index + 2] + right[at + 2]) * 0.5;
    left[index] = mx;
    left[index + 1] = my;
    left[index + 2] = mz;
    right[at] = mx;
    right[at + 1] = my;
    right[at + 2] = mz;
    paired += 1;
    gap = Math.max(gap, 0);
  }
  return { gap, paired };
}

function neighborsOf(indices: Uint32Array, count: number) {
  const tally = new Uint32Array(count);
  for (let index = 0; index < indices.length; index += 1) tally[indices[index]] += 1;
  const offsets = new Uint32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offsets[vertex + 1] = offsets[vertex] + tally[vertex];
  const neighbors = new Uint32Array(offsets[count]);
  const cursor = offsets.slice();
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const corners = [indices[triangle], indices[triangle + 1], indices[triangle + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const from = corners[edge];
      const to = corners[(edge + 1) % 3];
      neighbors[cursor[from]] = to;
      cursor[from] += 1;
    }
  }
  return { offsets, neighbors };
}

function featureMoves(original: Float32Array, indices: Uint32Array, next: Float32Array, hits: readonly (Hit | null)[]) {
  const count = original.length / 3;
  const { offsets, neighbors } = neighborsOf(indices, count);
  let outside = 0;
  let contact = 0;
  let outsideCount = 0;
  let contactCount = 0;
  for (let vertex = 0; vertex < count; vertex += 1) {
    const start = offsets[vertex];
    const end = offsets[vertex + 1];
    if (start === end) continue;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let edge = start; edge < end; edge += 1) {
      const neighbor = neighbors[edge] * 3;
      x += original[neighbor];
      y += original[neighbor + 1];
      z += original[neighbor + 2];
    }
    const scale = 1 / (end - start);
    const index = vertex * 3;
    const residual = Math.hypot(original[index] - x * scale, original[index + 1] - y * scale, original[index + 2] - z * scale);
    if (residual < 0.85) continue;
    const move = Math.hypot(next[index] - original[index], next[index + 1] - original[index + 1], next[index + 2] - original[index + 2]);
    const near = (hits[vertex]?.distance ?? Infinity) <= BAND_FT;
    if (near) {
      contact = Math.max(contact, move);
      contactCount += 1;
    } else {
      outside = Math.max(outside, move);
      outsideCount += 1;
    }
  }
  return { outside, contact, outsideCount, contactCount };
}

function relaxSeam(
  left: Float32Array,
  leftSeam: readonly number[],
  leftIndices: Uint32Array,
  right: Float32Array,
  rightSeam: readonly number[],
  rightIndices: Uint32Array,
) {
  for (let pass = 0; pass < 4; pass += 1) {
    const ontoRight = new TriangleIndex(right, rightIndices);
    const ontoLeft = new TriangleIndex(left, leftIndices);
    const leftHits = leftSeam.map((vertex) => {
      const index = vertex * 3;
      return ontoRight.closest(left[index], left[index + 1], left[index + 2], 1.4);
    });
    const rightHits = rightSeam.map((vertex) => {
      const index = vertex * 3;
      return ontoLeft.closest(right[index], right[index + 1], right[index + 2], 1.4);
    });
    leftSeam.forEach((vertex, ordinal) => {
      const hit = leftHits[ordinal];
      if (!hit) return;
      const index = vertex * 3;
      left[index] = (left[index] + hit.qx) * 0.5;
      left[index + 1] = (left[index + 1] + hit.qy) * 0.5;
      left[index + 2] = (left[index + 2] + hit.qz) * 0.5;
    });
    rightSeam.forEach((vertex, ordinal) => {
      const hit = rightHits[ordinal];
      if (!hit) return;
      const index = vertex * 3;
      right[index] = (right[index] + hit.qx) * 0.5;
      right[index + 1] = (right[index + 1] + hit.qy) * 0.5;
      right[index + 2] = (right[index + 2] + hit.qz) * 0.5;
    });
  }
}

function pinAroundSeam(indices: Uint32Array, count: number, seam: readonly number[]) {
  const pin = new Uint8Array(count);
  for (const vertex of seam) pin[vertex] = 1;
  const grown = pin.slice();
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const corners = [indices[triangle], indices[triangle + 1], indices[triangle + 2]];
    if (!corners.some((corner) => pin[corner])) continue;
    for (const corner of corners) grown[corner] = 1;
  }
  return grown;
}

function seamSurfaceGap(points: Float32Array, seam: readonly number[], other: Float32Array, otherIndices: Uint32Array) {
  const index = new TriangleIndex(other, otherIndices);
  let max = 0;
  let sum = 0;
  for (const vertex of seam) {
    const at = vertex * 3;
    const hit = index.closest(points[at], points[at + 1], points[at + 2], 1.5);
    const distance = hit?.distance ?? 1.5;
    max = Math.max(max, distance);
    sum += distance;
  }
  return { max, mean: seam.length ? sum / seam.length : 0 };
}

function soften(source: Float32Array, original: Float32Array, indices: Uint32Array, seam: readonly number[], ground: number) {
  const count = source.length / 3;
  const pin = boundaryVertices(indices, count).pin;
  const held = pinAroundSeam(indices, count, seam);
  for (let vertex = 0; vertex < count; vertex += 1) if (held[vertex]) pin[vertex] = 1;
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (original[vertex * 3 + 1] <= ground) pin[vertex] = 1;
  }
  const { offsets, neighbors } = neighborsOf(indices, count);
  let read = source.slice();
  let write = new Float32Array(source.length);
  for (let pass = 0; pass < SOFT_PASSES; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const index = vertex * 3;
      if (pin[vertex] || offsets[vertex] === offsets[vertex + 1]) {
        write[index] = source[index];
        write[index + 1] = source[index + 1];
        write[index + 2] = source[index + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      const start = offsets[vertex];
      const end = offsets[vertex + 1];
      for (let edge = start; edge < end; edge += 1) {
        const neighbor = neighbors[edge] * 3;
        x += read[neighbor];
        y += read[neighbor + 1];
        z += read[neighbor + 2];
      }
      const scale = 1 / (end - start);
      const cx = x * scale;
      const cy = y * scale;
      const cz = z * scale;
      const residual = Math.hypot(read[index] - cx, read[index + 1] - cy, read[index + 2] - cz);
      const gain = residual < 0.18 ? 0.42 : residual < 0.45 ? 0.16 : residual < 0.85 ? 0.04 : 0;
      const proposedX = read[index] + (cx - read[index]) * gain;
      const proposedY = read[index + 1] + (cy - read[index + 1]) * gain;
      const proposedZ = read[index + 2] + (cz - read[index + 2]) * gain;
      const reach = Math.hypot(proposedX - source[index], proposedY - source[index + 1], proposedZ - source[index + 2]);
      const clamp = reach > 0.4 ? 0.4 / reach : 1;
      write[index] = source[index] + (proposedX - source[index]) * clamp;
      write[index + 1] = source[index + 1] + (proposedY - source[index + 1]) * clamp;
      write[index + 2] = source[index + 2] + (proposedZ - source[index + 2]) * clamp;
    }
    const swap = read;
    read = write;
    write = swap;
  }
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (!pin[vertex]) continue;
    const index = vertex * 3;
    read[index] = source[index];
    read[index + 1] = source[index + 1];
    read[index + 2] = source[index + 2];
  }
  let maxMove = 0;
  for (let index = 0; index < source.length; index += 3) {
    maxMove = Math.max(maxMove, Math.hypot(read[index] - source[index], read[index + 1] - source[index + 1], read[index + 2] - source[index + 2]));
  }
  return { positions: read, maxMove };
}

function spanDelta(before: Box, after: Box) {
  return Math.max(
    Math.abs(after.maxX - before.maxX),
    Math.abs(after.minX - before.minX),
    Math.abs(after.maxY - before.maxY),
    Math.abs(after.minY - before.minY),
    Math.abs(after.maxZ - before.maxZ),
    Math.abs(after.minZ - before.minZ),
  );
}

function encode(view: ArrayBufferView) {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
}

function seamLine(left: Float32Array, seam: readonly number[]) {
  const points = seam.map((vertex) => [left[vertex * 3], left[vertex * 3 + 1], left[vertex * 3 + 2]] as [number, number, number]);
  points.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  return encode(new Float32Array(points.flat()));
}

function cameraFor(points: Float32Array, bounds: Box[]): JunctionCamera {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  const count = Math.max(1, points.length / 3);
  for (let index = 0; index < points.length; index += 3) {
    sx += points[index];
    sy += points[index + 1];
    sz += points[index + 2];
  }
  const look: [number, number, number] = [sx / count, sy / count, sz / count];
  let xx = 0;
  let xz = 0;
  let zz = 0;
  for (let index = 0; index < points.length; index += 3) {
    const x = points[index] - look[0];
    const z = points[index + 2] - look[2];
    xx += x * x;
    xz += x * z;
    zz += z * z;
  }
  const angle = 0.5 * Math.atan2(2 * xz, xx - zz);
  let radius = 12;
  for (const box of bounds) {
    const corners = [
      [box.minX, box.minY, box.minZ],
      [box.maxX, box.maxY, box.maxZ],
      [box.minX, box.maxY, box.maxZ],
      [box.maxX, box.minY, box.minZ],
    ];
    for (const corner of corners) {
      radius = Math.max(radius, Math.hypot(corner[0] - look[0], corner[1] - look[1], corner[2] - look[2]));
    }
  }
  return {
    look,
    oblique: { yaw: angle + 0.7, pitch: 0.48, distance: radius * 0.72 },
    section: {
      yaw: Math.PI / 2 - angle,
      pitch: 0.02,
      distance: Math.max(16, radius * 0.42),
      normal: [Math.cos(angle), 0, Math.sin(angle)],
    },
  };
}

function loadPair(): [PlacedSourceMesh, PlacedSourceMesh] {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") {
    throw new Error("The junction study reads the selected assembly A07.");
  }
  const left = readPlacedMesh(JUNCTION_PAIR[0]);
  const right = readPlacedMesh(JUNCTION_PAIR[1]);
  if (!left || !right) throw new Error("The junction pair is not on A07.");
  return [left, right];
}

export function buildJunctionStudy(): JunctionStudy {
  const [left, right] = loadPair();
  const leftIndex = new TriangleIndex(left.positions, left.indices);
  const rightIndex = new TriangleIndex(right.positions, right.indices);
  const leftHits = collectHits(left.positions, rightIndex);
  const rightHits = collectHits(right.positions, leftIndex);
  const leftBlend = blendPair(left.positions, leftHits, vertexNormals(left.positions, left.indices));
  const rightBlend = blendPair(right.positions, rightHits, vertexNormals(right.positions, right.indices));
  const shared = shareSeam(leftBlend.positions, leftBlend.seam, rightBlend.positions, rightBlend.seam);
  relaxSeam(leftBlend.positions, leftBlend.seam, left.indices, rightBlend.positions, rightBlend.seam, right.indices);
  const leftGround = boxOf(left.positions).minY + 1.2;
  const rightGround = boxOf(right.positions).minY + 1.2;
  const leftSoft = soften(leftBlend.positions, left.positions, left.indices, leftBlend.seam, leftGround);
  const rightSoft = soften(rightBlend.positions, right.positions, right.indices, rightBlend.seam, rightGround);
  let originalGap = Infinity;
  for (const hit of [...leftHits, ...rightHits]) if (hit) originalGap = Math.min(originalGap, hit.distance);
  const junctionGap = seamSurfaceGap(leftBlend.positions, leftBlend.seam, rightBlend.positions, right.indices);
  const softenedGap = seamSurfaceGap(leftSoft.positions, leftBlend.seam, rightSoft.positions, right.indices);
  const leftFeatures = featureMoves(left.positions, left.indices, leftSoft.positions, leftHits);
  const rightFeatures = featureMoves(right.positions, right.indices, rightSoft.positions, rightHits);
  const originalBoxes = [boxOf(left.positions), boxOf(right.positions)];
  const junctionBoxes = [boxOf(leftBlend.positions), boxOf(rightBlend.positions)];
  const softBoxes = [boxOf(leftSoft.positions), boxOf(rightSoft.positions)];
  const seamPositions = new Float32Array(leftBlend.seam.length * 3);
  leftBlend.seam.forEach((vertex, ordinal) => {
    seamPositions[ordinal * 3] = leftBlend.positions[vertex * 3];
    seamPositions[ordinal * 3 + 1] = leftBlend.positions[vertex * 3 + 1];
    seamPositions[ordinal * 3 + 2] = leftBlend.positions[vertex * 3 + 2];
  });
  const state = (id: JunctionStudy["states"][number]["id"], label: string, first: Float32Array, second: Float32Array) => ({
    id,
    label,
    meshes: [
      { id: left.occupancyId, positions: encode(first), indices: encode(left.indices) },
      { id: right.occupancyId, positions: encode(second), indices: encode(right.indices) },
    ],
  });
  return {
    contract: JUNCTION_STUDY_CONTRACT,
    assemblyId: "A07",
    pair: JUNCTION_PAIR,
    reason: `occ-z16--1u and occ-z16--21 are the same workspace cluster, workspace-workspace:3, placed on one plan point in z16. The upper copy sits 10 ft higher and is turned to meet the lower one. The closest skins are ${Number.isFinite(originalGap) ? originalGap.toFixed(3) : "unmeasured"} ft apart. That is a stacked continuation, not a court or a passage between rooms. The junction moves only vertices within ${BAND_FT} ft of the other skin, and the seam itself is the band inside ${SEAM_FT} ft.`,
    states: [
      state("original", "Original", left.positions, right.positions),
      state("junction", "Junction only", leftBlend.positions, rightBlend.positions),
      state("softened", "Junction + softened masses", leftSoft.positions, rightSoft.positions),
    ],
    seam: seamLine(leftBlend.positions, leftBlend.seam),
    camera: cameraFor(seamPositions.length > 9 ? seamPositions : left.positions, originalBoxes),
    metrics: {
      seamVertices: shared.paired,
      seamGapFt: Number(junctionGap.max.toFixed(3)),
      seamGapAfterSofteningFt: Number(softenedGap.max.toFixed(3)),
      featureMoveFt: {
        outsideContact: [Number(leftFeatures.outside.toFixed(3)), Number(rightFeatures.outside.toFixed(3))],
        insideContact: [Number(leftFeatures.contact.toFixed(3)), Number(rightFeatures.contact.toFixed(3))],
      },
      junctionMaxMoveFt: [Number(leftBlend.maxMove.toFixed(3)), Number(rightBlend.maxMove.toFixed(3))],
      softenMaxMoveFt: [Number(leftSoft.maxMove.toFixed(3)), Number(rightSoft.maxMove.toFixed(3))],
      silhouetteDeltaFt: {
        junction: [Number(spanDelta(originalBoxes[0], junctionBoxes[0]).toFixed(3)), Number(spanDelta(originalBoxes[1], junctionBoxes[1]).toFixed(3))],
        softened: [Number(spanDelta(originalBoxes[0], softBoxes[0]).toFixed(3)), Number(spanDelta(originalBoxes[1], softBoxes[1]).toFixed(3))],
      },
      outsideBandMaxMoveFt: Number(Math.max(leftBlend.outside, rightBlend.outside).toFixed(3)),
      openingLengthFt: {
        before: [Number(openingLength(left.positions, left.indices).toFixed(2)), Number(openingLength(right.positions, right.indices).toFixed(2))],
        after: [Number(openingLength(leftSoft.positions, left.indices).toFixed(2)), Number(openingLength(rightSoft.positions, right.indices).toFixed(2))],
      },
      groundShiftFt: [
        Number(Math.abs(softBoxes[0].minY - originalBoxes[0].minY).toFixed(3)),
        Number(Math.abs(softBoxes[1].minY - originalBoxes[1].minY).toFixed(3)),
      ],
    },
  };
}

let cached: JunctionStudy | null = null;

export function readJunctionStudy() {
  if (!cached) cached = buildJunctionStudy();
  return cached;
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("lib/interpretation/experiment/junction-soften.ts")) {
  const study = buildJunctionStudy();
  console.log(JSON.stringify({ reason: study.reason, camera: study.camera, metrics: study.metrics, seamSamples: study.seam.length }, null, 2));
}
