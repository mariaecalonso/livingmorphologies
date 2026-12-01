/**
 * Flush exterior deposition on cluster solids.
 * Transforms the cluster exterior in place: smooth / unify where the organism
 * crawled. No offset veil, no nearest-point shell, no floating membrane.
 * Void-facing / interior vertices stay untouched.
 */

import { SOLID_SUPPORT_SPAN } from "./growth";
import type { ExteriorSurface } from "./substrate";

/** Max outward coat thicken (ft) — flush feel, not a detached shell. */
const MAX_THICKEN_FT = 0.35;
const SMOOTH_PASSES = 5;
const BIND_CELL = 10;
const BIND_MAX_FT = 12;

export type ClusterMesh = {
  positions: Float32Array;
  indices: Uint32Array;
  occupancyId?: string;
};

export type DepositedCluster = {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** 0 = original cluster body, 1 = deposited exterior material. */
  deposit: Float32Array;
  occupancyId: string;
};

/**
 * Rebuild one cluster by smoothing / lightly thickening its exterior where the
 * organism deposited. Interior void-facing surfaces stay put.
 */
export function depositClusterExterior(
  source: ClusterMesh,
  surface: ExteriorSurface,
  span: Float32Array,
  covered: Uint8Array,
  deposit: Float32Array,
  voidMesh: { positions: Float32Array; indices: Uint32Array } | null,
): DepositedCluster | null {
  const sourcePos = source.positions;
  const indices = source.indices;
  if (sourcePos.length < 9 || indices.length < 3) return null;

  const positions = Float32Array.from(sourcePos);
  const count = positions.length / 3;
  const normals = computeNormals(positions, indices);
  const faceOf = bindExteriorFaces(positions, normals, surface, span, voidMesh);
  const strength = new Float32Array(count);
  let active = 0;
  for (let vertex = 0; vertex < count; vertex += 1) {
    const face = faceOf[vertex];
    if (face < 0) {
      strength[vertex] = 0;
      continue;
    }
    const local = Math.min(
      1,
      Math.max(covered[face] ? 0.55 : 0, (deposit[face] ?? 0) / 2.4),
    );
    strength[vertex] = local;
    if (local > 0.05) active += 1;
  }
  if (active === 0) {
    /** Still return the solid so the page can show continuity after a finished crawl. */
    return {
      positions,
      normals,
      indices: Uint32Array.from(indices),
      deposit: strength,
      occupancyId: source.occupancyId ?? "",
    };
  }

  const { offset, neighbors } = vertexNeighbors(indices, count);
  const scratch = new Float32Array(positions.length);
  for (let pass = 0; pass < SMOOTH_PASSES; pass += 1) {
    scratch.set(positions);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const weight = strength[vertex];
      if (weight < 0.05) continue;
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end <= start) continue;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let n = 0;
      for (let slot = start; slot < end; slot += 1) {
        const other = neighbors[slot];
        sx += scratch[other * 3];
        sy += scratch[other * 3 + 1];
        sz += scratch[other * 3 + 2];
        n += 1;
      }
      if (n === 0) continue;
      const inv = 1 / n;
      const ax = sx * inv;
      const ay = sy * inv;
      const az = sz * inv;
      const px = scratch[vertex * 3];
      const py = scratch[vertex * 3 + 1];
      const pz = scratch[vertex * 3 + 2];
      /** Stronger crawl → stronger blend into the neighborhood (unify bumps). */
      const blend = 0.28 + 0.42 * weight;
      positions[vertex * 3] = px + (ax - px) * blend;
      positions[vertex * 3 + 1] = py + (ay - py) * blend;
      positions[vertex * 3 + 2] = pz + (az - pz) * blend;
    }
  }

  /** Tiny surface-attached thicken — stays on the exterior, never a parallel shell. */
  const after = computeNormals(positions, indices);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const weight = strength[vertex];
    if (weight < 0.08) continue;
    const lift = MAX_THICKEN_FT * weight;
    positions[vertex * 3] += after[vertex * 3] * lift;
    positions[vertex * 3 + 1] += after[vertex * 3 + 1] * lift;
    positions[vertex * 3 + 2] += after[vertex * 3 + 2] * lift;
  }

  const finalNormals = computeNormals(positions, indices);
  return {
    positions,
    normals: finalNormals,
    indices: Uint32Array.from(indices),
    deposit: strength,
    occupancyId: source.occupancyId ?? "",
  };
}

/**
 * Map each solid vertex to a solid-span exterior growth face, or -1 when the
 * vertex faces the void / interior and must stay protected.
 */
function bindExteriorFaces(
  positions: Float32Array,
  normals: Float32Array,
  surface: ExteriorSurface,
  span: Float32Array,
  voidMesh: { positions: Float32Array; indices: Uint32Array } | null,
) {
  const count = positions.length / 3;
  const faces = new Int32Array(count).fill(-1);
  const cell = BIND_CELL;
  const buckets = new Map<string, number[]>();
  for (let face = 0; face < surface.faceCount; face += 1) {
    if ((span[face] ?? 1) >= SOLID_SUPPORT_SPAN) continue;
    const key = `${Math.floor(surface.centers[face * 3] / cell)}:${Math.floor(surface.centers[face * 3 + 1] / cell)}:${Math.floor(surface.centers[face * 3 + 2] / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    if (list.length < 48) list.push(face);
  }

  const voidIndex = voidMesh ? indexPoints(voidMesh.positions, 6) : null;
  const maxDist = BIND_MAX_FT * BIND_MAX_FT;

  for (let vertex = 0; vertex < count; vertex += 1) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    const nx = normals[vertex * 3];
    const ny = normals[vertex * 3 + 1];
    const nz = normals[vertex * 3 + 2];

    if (voidIndex && voidMesh && facesVoid(x, y, z, nx, ny, nz, voidIndex, voidMesh.positions)) {
      faces[vertex] = -1;
      continue;
    }

    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    let best = maxDist;
    let chosen = -1;
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const list = buckets.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
          if (!list) continue;
          for (let index = 0; index < list.length; index += 1) {
            const face = list[index];
            const fx = surface.centers[face * 3] - x;
            const fy = surface.centers[face * 3 + 1] - y;
            const fz = surface.centers[face * 3 + 2] - z;
            const distance = fx * fx + fy * fy + fz * fz;
            if (distance >= best) continue;
            /** Prefer faces whose normal agrees with the solid vertex normal. */
            const snx = surface.normals[face * 3];
            const sny = surface.normals[face * 3 + 1];
            const snz = surface.normals[face * 3 + 2];
            if (nx * snx + ny * sny + nz * snz < -0.15) continue;
            best = distance;
            chosen = face;
          }
        }
      }
    }
    faces[vertex] = chosen;
  }
  return faces;
}

function facesVoid(
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  grid: Map<string, number[]>,
  voidPositions: Float32Array,
) {
  const cell = 6;
  const ix = Math.floor(x / cell);
  const iy = Math.floor(y / cell);
  const iz = Math.floor(z / cell);
  let best = Infinity;
  let bx = 0;
  let by = 0;
  let bz = 0;
  for (let oz = -1; oz <= 1; oz += 1) {
    for (let oy = -1; oy <= 1; oy += 1) {
      for (let ox = -1; ox <= 1; ox += 1) {
        const list = grid.get(`${ix + ox}:${iy + oy}:${iz + oz}`);
        if (!list) continue;
        for (const vertex of list) {
          const vx = voidPositions[vertex * 3];
          const vy = voidPositions[vertex * 3 + 1];
          const vz = voidPositions[vertex * 3 + 2];
          const d = Math.hypot(vx - x, vy - y, vz - z);
          if (d < best) {
            best = d;
            bx = vx - x;
            by = vy - y;
            bz = vz - z;
          }
        }
      }
    }
  }
  if (best > 10) return false;
  const toward = bx * nx + by * ny + bz * nz;
  return toward > 0.15 * best;
}

function vertexNeighbors(indices: Uint32Array, count: number) {
  const degree = new Int32Array(count);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    degree[a] += 2;
    degree[b] += 2;
    degree[c] += 2;
  }
  const offset = new Int32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[count]);
  const cursor = Int32Array.from(offset);
  const push = (from: number, to: number) => {
    neighbors[cursor[from]] = to;
    cursor[from] += 1;
  };
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    push(a, b);
    push(a, c);
    push(b, a);
    push(b, c);
    push(c, a);
    push(c, b);
  }
  return { offset, neighbors };
}

function computeNormals(positions: Float32Array, indices: Uint32Array) {
  const count = positions.length / 3;
  const normals = new Float32Array(count * 3);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    const ax = positions[a * 3];
    const ay = positions[a * 3 + 1];
    const az = positions[a * 3 + 2];
    const bx = positions[b * 3] - ax;
    const by = positions[b * 3 + 1] - ay;
    const bz = positions[b * 3 + 2] - az;
    const cx = positions[c * 3] - ax;
    const cy = positions[c * 3 + 1] - ay;
    const cz = positions[c * 3 + 2] - az;
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;
    normals[a * 3] += nx;
    normals[a * 3 + 1] += ny;
    normals[a * 3 + 2] += nz;
    normals[b * 3] += nx;
    normals[b * 3 + 1] += ny;
    normals[b * 3 + 2] += nz;
    normals[c * 3] += nx;
    normals[c * 3 + 1] += ny;
    normals[c * 3 + 2] += nz;
  }
  for (let vertex = 0; vertex < count; vertex += 1) {
    const nx = normals[vertex * 3];
    const ny = normals[vertex * 3 + 1];
    const nz = normals[vertex * 3 + 2];
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-8) {
      normals[vertex * 3 + 1] = 1;
      continue;
    }
    normals[vertex * 3] = nx / length;
    normals[vertex * 3 + 1] = ny / length;
    normals[vertex * 3 + 2] = nz / length;
  }
  return normals;
}

function indexPoints(positions: Float32Array, cell: number) {
  const map = new Map<string, number[]>();
  const count = positions.length / 3;
  for (let vertex = 0; vertex < count; vertex += 1) {
    const key = `${Math.floor(positions[vertex * 3] / cell)}:${Math.floor(positions[vertex * 3 + 1] / cell)}:${Math.floor(positions[vertex * 3 + 2] / cell)}`;
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(vertex);
  }
  return map;
}
