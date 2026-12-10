/**
 * Display solidification of the locked Primary Enclosure dual wall.
 * Network branches: seat the inner skin a couple feet toward the interior so
 * members read as one thick extrusion, then fill the prism walls. No pore wipe.
 */

export type DualMembrane = {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  pore: Float32Array;
  span: Float32Array;
  rim: Float32Array;
  basis: Int32Array;
  vertexCount: number;
};

/** Inward extrusion for void-span branches (feet) — keep members readable, not filled. */
export const NETWORK_THICKNESS_FT = 1.35;

/**
 * Pair dual-skin verts and push the inner mate inward from the outer sheet.
 * Skips rim/wall verts. Aligns flipped inner normals before ranking so the
 * gap does not collapse to paper-thin.
 */
export function seatNetworkMembraneThickness(
  positions: Float32Array,
  normals: Float32Array,
  span: Float32Array,
  basis: Int32Array,
  depthFt = NETWORK_THICKNESS_FT,
  rim: Float32Array | null = null,
) {
  const vertexCount = positions.length / 3;
  const skins = new Map<number, number[]>();
  const all = new Map<number, number[]>();
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const base = basis[vertex];
    if (base < 0) continue;
    const full = all.get(base);
    if (full) full.push(vertex);
    else all.set(base, [vertex]);
    if (rim && (rim[vertex] ?? 0) > 0.5) continue;
    const list = skins.get(base);
    if (list) list.push(vertex);
    else skins.set(base, [vertex]);
  }

  for (const [base, members] of skins) {
    if (members.length < 2) continue;
    let across = 0;
    for (const vertex of members) across = Math.max(across, span[vertex] ?? 0);
    /** Only true void-span network — transitional spans stay open, not filled. */
    if (across < 0.55) continue;

    /** Agree normals first — inner skin is wound flipped, so raw averages cancel. */
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (const vertex of members) {
      let vx = normals[vertex * 3];
      let vy = normals[vertex * 3 + 1];
      let vz = normals[vertex * 3 + 2];
      if (nx * vx + ny * vy + nz * vz < 0) {
        vx = -vx;
        vy = -vy;
        vz = -vz;
      }
      nx += vx;
      ny += vy;
      nz += vz;
    }
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;

    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const vertex of members) {
      cx += positions[vertex * 3];
      cy += positions[vertex * 3 + 1];
      cz += positions[vertex * 3 + 2];
    }
    cx /= members.length;
    cy /= members.length;
    cz /= members.length;

    let outer = members[0];
    let inner = members[0];
    let max = -Infinity;
    let min = Infinity;
    for (const vertex of members) {
      const along =
        (positions[vertex * 3] - cx) * nx +
        (positions[vertex * 3 + 1] - cy) * ny +
        (positions[vertex * 3 + 2] - cz) * nz;
      if (along > max) {
        max = along;
        outer = vertex;
      }
      if (along < min) {
        min = along;
        inner = vertex;
      }
    }
    if (outer === inner) continue;

    const depth = depthFt * smoothUnit(0.55, 0.82, across);
    if (depth < 0.15) continue;

    const ox = positions[outer * 3];
    const oy = positions[outer * 3 + 1];
    const oz = positions[outer * 3 + 2];
    const ix = ox - nx * depth;
    const iy = oy - ny * depth;
    const iz = oz - nz * depth;
    /** Outer stays put; inner is extruded a couple feet toward the interior. */
    positions[inner * 3] = ix;
    positions[inner * 3 + 1] = iy;
    positions[inner * 3 + 2] = iz;

    /** Keep rim/wall beads on the outer→inner segment so thickness stays solid. */
    const family = all.get(base) ?? members;
    for (const vertex of family) {
      if (vertex === outer || vertex === inner) continue;
      const along =
        (positions[vertex * 3] - ox) * -nx +
        (positions[vertex * 3 + 1] - oy) * -ny +
        (positions[vertex * 3 + 2] - oz) * -nz;
      const t = Math.min(1, Math.max(0.2, along / Math.max(depth, 1e-3)));
      positions[vertex * 3] = ox + (ix - ox) * t;
      positions[vertex * 3 + 1] = oy + (iy - oy) * t;
      positions[vertex * 3 + 2] = oz + (iz - oz) * t;
    }
  }
}

export function solidifyDualMembrane<T extends DualMembrane>(envelope: T): T {
  const { positions, normals, indices, span, rim, basis, vertexCount } = envelope;
  seatNetworkMembraneThickness(positions, normals, span, basis, NETWORK_THICKNESS_FT, rim);

  const mate = new Int32Array(vertexCount).fill(-1);
  const isOuter = new Uint8Array(vertexCount);
  const groups = new Map<number, number[]>();
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const base = basis[vertex];
    if (base < 0) continue;
    if ((rim[vertex] ?? 0) > 0.5) continue;
    const list = groups.get(base);
    if (list) list.push(vertex);
    else groups.set(base, [vertex]);
  }
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (const vertex of members) {
      let vx = normals[vertex * 3];
      let vy = normals[vertex * 3 + 1];
      let vz = normals[vertex * 3 + 2];
      if (nx * vx + ny * vy + nz * vz < 0) {
        vx = -vx;
        vy = -vy;
        vz = -vz;
      }
      nx += vx;
      ny += vy;
      nz += vz;
    }
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const vertex of members) {
      cx += positions[vertex * 3];
      cy += positions[vertex * 3 + 1];
      cz += positions[vertex * 3 + 2];
    }
    cx /= members.length;
    cy /= members.length;
    cz /= members.length;
    let outer = members[0];
    let inner = members[0];
    let max = -Infinity;
    let min = Infinity;
    for (const vertex of members) {
      const along =
        (positions[vertex * 3] - cx) * nx +
        (positions[vertex * 3 + 1] - cy) * ny +
        (positions[vertex * 3 + 2] - cz) * nz;
      if (along > max) {
        max = along;
        outer = vertex;
      }
      if (along < min) {
        min = along;
        inner = vertex;
      }
    }
    if (outer === inner || max - min < 0.04) continue;
    mate[outer] = inner;
    mate[inner] = outer;
    isOuter[outer] = 1;
  }

  const fill: number[] = [];
  const seen = new Set<string>();
  const wall = (a: number, b: number, c: number, d: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (a === b || c === d) return;
    const key = edgeKey(a, b, d, c);
    if (seen.has(key)) return;
    seen.add(key);
    fill.push(a, b, c, a, c, d);
  };

  for (let index = 0; index + 2 < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    if (!isOuter[a] || !isOuter[b] || !isOuter[c]) continue;
    const a2 = mate[a];
    const b2 = mate[b];
    const c2 = mate[c];
    if (a2 < 0 || b2 < 0 || c2 < 0) continue;
    wall(a, b, b2, a2);
    wall(b, c, c2, b2);
    wall(c, a, a2, c2);
  }

  if (fill.length === 0) return envelope;
  const nextIndices = new Uint32Array(indices.length + fill.length);
  nextIndices.set(indices, 0);
  for (let index = 0; index < fill.length; index += 1) nextIndices[indices.length + index] = fill[index];
  const nextNormals = new Float32Array(normals.length);
  accumulateNormals(positions, nextIndices, nextNormals);
  return {
    ...envelope,
    normals: nextNormals,
    indices: nextIndices,
  };
}

function smoothUnit(edge0: number, edge1: number, x: number) {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function edgeKey(a: number, b: number, c: number, d: number) {
  const outer = a < b ? `${a}:${b}` : `${b}:${a}`;
  const inner = c < d ? `${c}:${d}` : `${d}:${c}`;
  return outer < inner ? `${outer}|${inner}` : `${inner}|${outer}`;
}

function accumulateNormals(positions: Float32Array, indices: Uint32Array, normals: Float32Array) {
  normals.fill(0);
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    normals[a] += nx;
    normals[a + 1] += ny;
    normals[a + 2] += nz;
    normals[b] += nx;
    normals[b + 1] += ny;
    normals[b + 2] += nz;
    normals[c] += nx;
    normals[c + 1] += ny;
    normals[c + 2] += nz;
  }
  for (let index = 0; index < normals.length; index += 3) {
    const length = Math.hypot(normals[index], normals[index + 1], normals[index + 2]) || 1;
    normals[index] /= length;
    normals[index + 1] /= length;
    normals[index + 2] /= length;
  }
}
