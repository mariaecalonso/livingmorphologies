/**
 * Derived continuous-field membrane.
 * Leaves the locked Primary Enclosure recoverable; this rebuilds a smooth
 * architectural shell from a scalar field on the existing 3D substrate
 * (growth / span / pore / cluster support), then extracts an isosurface.
 * Not unrestricted mesh Laplacian, nearest-point projection, or normal push.
 */

import {
  ENVELOPE_STRIDE,
  PORE_OPEN,
  type ClusterVeilAudit,
  type PorousEnvelope,
} from "./primary-enclosure";
import type { ExteriorSurface } from "./substrate";

const CELL_FT = 2.35;
const ISO = 0;
const PAD_FT = 9;
/** Primary members stay fuller than secondary tubes. */
const CLUSTER_HALF = 2.55;
const NETWORK_MIN = 2.05;
const NETWORK_MAX = 4.85;
const BLEND_SPAN = 0.5;

export type FieldMembraneResult = {
  /** Locked primary kept intact for recovery / comparison. */
  source: PorousEnvelope;
  /** Field-extracted continuous membrane used for display. */
  refined: PorousEnvelope;
};

/**
 * Build a unified membrane isosurface from substrate constraints.
 * Pocket locations, entrances, and span membership follow the locked primary.
 */
export function refineEnclosureFromField(
  source: PorousEnvelope,
  surface: ExteriorSurface,
  span: Float32Array,
  entrances: readonly { x: number; y: number; z: number }[] = [],
): FieldMembraneResult {
  const include = sheetMask(surface, span, entrances);
  const facePore = poreOnFaces(source, surface.faceCount);
  const faceRadius = regularizedRadii(surface, span, facePore, include);
  const bounds = surfaceBounds(surface, include);
  if (!bounds) return { source, refined: source };

  const originX = bounds.minX - PAD_FT;
  const originY = bounds.minY - PAD_FT;
  const originZ = bounds.minZ - PAD_FT;
  const sizeX = Math.max(4, Math.ceil((bounds.maxX - bounds.minX + PAD_FT * 2) / CELL_FT));
  const sizeY = Math.max(4, Math.ceil((bounds.maxY - bounds.minY + PAD_FT * 2) / CELL_FT));
  const sizeZ = Math.max(4, Math.ceil((bounds.maxZ - bounds.minZ + PAD_FT * 2) / CELL_FT));
  /** Cap worst-case grid so the page stays interactive on large assemblies. */
  const cap = 96;
  const sx = Math.min(sizeX, cap);
  const sy = Math.min(sizeY, Math.ceil(cap * 0.7));
  const sz = Math.min(sizeZ, cap);
  const cellX = (bounds.maxX - bounds.minX + PAD_FT * 2) / sx;
  const cellY = (bounds.maxY - bounds.minY + PAD_FT * 2) / sy;
  const cellZ = (bounds.maxZ - bounds.minZ + PAD_FT * 2) / sz;

  const field = new Float32Array(sx * sy * sz);
  field.fill(-CELL_FT * 2);

  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face]) continue;
    const open = facePore[face] ?? 0;
    if (open >= PORE_OPEN * 1.05) continue;
    const cx = surface.centers[face * 3];
    const cy = surface.centers[face * 3 + 1];
    const cz = surface.centers[face * 3 + 2];
    const nx = surface.normals[face * 3];
    const ny = surface.normals[face * 3 + 1];
    const nz = surface.normals[face * 3 + 2];
    const across = span[face] ?? 1;
    const radius = faceRadius[face];
    const solid = 1 - smoothstep(PORE_OPEN * 0.55, PORE_OPEN * 1.05, open);
    if (solid < 0.08) continue;
    const r = radius * solid;
    if (across < BLEND_SPAN) {
      stampPlate(field, sx, sy, sz, originX, originY, originZ, cellX, cellY, cellZ, cx, cy, cz, nx, ny, nz, r, Math.sqrt(surface.areas[face] ?? 9) * 0.55);
    } else {
      stampBall(field, sx, sy, sz, originX, originY, originZ, cellX, cellY, cellZ, cx, cy, cz, r);
    }
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const neighbor = surface.neighbors[base + slot];
      if (neighbor < 0 || !include[neighbor]) continue;
      if (neighbor < face) continue;
      const nOpen = facePore[neighbor] ?? 0;
      if (nOpen >= PORE_OPEN * 1.05) continue;
      const nSolid = 1 - smoothstep(PORE_OPEN * 0.55, PORE_OPEN * 1.05, nOpen);
      if (nSolid < 0.08) continue;
      const ax = cx;
      const ay = cy;
      const az = cz;
      const bx = surface.centers[neighbor * 3];
      const by = surface.centers[neighbor * 3 + 1];
      const bz = surface.centers[neighbor * 3 + 2];
      const midR = Math.min(NETWORK_MAX, Math.max(NETWORK_MIN, (r + faceRadius[neighbor] * nSolid) * 0.5));
      stampCapsule(field, sx, sy, sz, originX, originY, originZ, cellX, cellY, cellZ, ax, ay, az, bx, by, bz, midR);
    }
  }

  blurField(field, sx, sy, sz, 2);

  const mesh = march(field, sx, sy, sz, originX, originY, originZ, cellX, cellY, cellZ, ISO);
  if (mesh.positions.length < 9) return { source, refined: source };
  /** Light fairing on the extracted isosurface only — not a deformation of the locked primary. */
  fairExtracted(mesh.positions, mesh.indices, 5, 0.42);

  const vertexCount = mesh.positions.length / 3;
  const pore = new Float32Array(vertexCount);
  const spanAt = new Float32Array(vertexCount);
  const nearestFace = new Int32Array(vertexCount);
  sampleAttributes(mesh.positions, surface, span, facePore, include, pore, spanAt, nearestFace);

  const faceVerts = new Int32Array(surface.faceCount * ENVELOPE_STRIDE);
  faceVerts.fill(-1);
  bindFaceVerts(surface, include, mesh.positions, nearestFace, faceVerts);

  const normals = meshNormals(mesh.positions, mesh.indices);
  const basis = new Int32Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) basis[vertex] = vertex;
  const rim = new Float32Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    if ((pore[vertex] ?? 0) >= PORE_OPEN * 0.9) rim[vertex] = 1;
  }

  const refined: PorousEnvelope = {
    positions: mesh.positions,
    normals,
    indices: mesh.indices,
    pore,
    span: spanAt,
    rim,
    faceVerts,
    vertexCount,
    baseCount: vertexCount,
    basis,
    basePore: Float32Array.from(pore),
    shown: Float32Array.from(source.shown),
    shownAt: Int32Array.from(source.shownAt),
    scratchCover: new Float32Array(vertexCount),
    scratchWeight: new Float32Array(vertexCount),
    scratchShown: new Float32Array(surface.faceCount),
    scratchAge: new Float32Array(vertexCount),
    veilAudit: {
      ...source.veilAudit,
      clusterVoidSeams: 0,
      clusterOpenings: Math.max(0, source.veilAudit.clusterOpenings),
    } satisfies ClusterVeilAudit,
  };

  return { source, refined };
}

function sheetMask(
  surface: ExteriorSurface,
  span: Float32Array,
  entrances: readonly { x: number; y: number; z: number }[],
) {
  const include = new Uint8Array(surface.faceCount);
  for (let face = 0; face < surface.faceCount; face += 1) {
    const across = span[face] ?? 0;
    if (across >= 0.5) {
      include[face] = 1;
      continue;
    }
    if (across < 0.4) continue;
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next >= 0 && (span[next] ?? 0) >= 0.62) {
        include[face] = 1;
        break;
      }
    }
  }
  for (const seed of entrances) {
    for (let face = 0; face < surface.faceCount; face += 1) {
      if ((span[face] ?? 1) >= 0.5) continue;
      const dx = surface.centers[face * 3] - seed.x;
      const dy = surface.centers[face * 3 + 1] - seed.y;
      const dz = surface.centers[face * 3 + 2] - seed.z;
      if (Math.hypot(dx, dz) > 14 || dy < -4 || dy > 18) continue;
      include[face] = 0;
    }
  }
  return include;
}

function poreOnFaces(source: PorousEnvelope, faceCount: number) {
  const pores = new Float32Array(faceCount);
  const weight = new Float32Array(faceCount);
  for (let face = 0; face < faceCount; face += 1) {
    const slot = face * ENVELOPE_STRIDE;
    for (let corner = 0; corner < ENVELOPE_STRIDE; corner += 1) {
      const vertex = source.faceVerts[slot + corner];
      if (vertex < 0) continue;
      const base = source.basis[vertex] ?? vertex;
      const value = base >= 0 && base < source.basePore.length ? source.basePore[base] : source.pore[vertex] ?? 0;
      pores[face] += value;
      weight[face] += 1;
    }
  }
  for (let face = 0; face < faceCount; face += 1) {
    pores[face] = weight[face] > 0 ? pores[face] / weight[face] : 0;
  }
  return pores;
}

/** Blur radii on the face graph so branch widths regularize without moving pocket seeds. */
function regularizedRadii(
  surface: ExteriorSurface,
  span: Float32Array,
  facePore: Float32Array,
  include: Uint8Array,
) {
  const radii = new Float32Array(surface.faceCount);
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face]) continue;
    const across = span[face] ?? 1;
    const open = facePore[face] ?? 0;
    const solid = 1 - smoothstep(PORE_OPEN * 0.45, PORE_OPEN, open);
    if (across < BLEND_SPAN) {
      radii[face] = CLUSTER_HALF * (0.85 + 0.25 * solid);
      continue;
    }
    let links = 0;
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const neighbor = surface.neighbors[base + slot];
      if (neighbor >= 0 && include[neighbor] && (facePore[neighbor] ?? 0) < PORE_OPEN) links += 1;
    }
    const gauge = links <= 1 ? 0.82 : links === 2 ? 1 : links === 3 ? 1.18 : 1.32;
    const raw = NETWORK_MIN + (NETWORK_MAX - NETWORK_MIN) * smoothstep(0.5, 0.95, across) * gauge;
    radii[face] = raw * (0.7 + 0.3 * solid);
  }
  const next = new Float32Array(radii);
  for (let pass = 0; pass < 4; pass += 1) {
    for (let face = 0; face < surface.faceCount; face += 1) {
      if (!include[face] || radii[face] <= 0) {
        next[face] = radii[face];
        continue;
      }
      let sum = radii[face];
      let count = 1;
      const base = face * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const neighbor = surface.neighbors[base + slot];
        if (neighbor < 0 || !include[neighbor] || radii[neighbor] <= 0) continue;
        sum += radii[neighbor];
        count += 1;
      }
      next[face] = sum / count;
    }
    radii.set(next);
  }
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face] || radii[face] <= 0) continue;
    const across = span[face] ?? 1;
    if (across < BLEND_SPAN) {
      radii[face] = clamp(radii[face], CLUSTER_HALF * 0.75, CLUSTER_HALF * 1.35);
    } else {
      radii[face] = clamp(radii[face], NETWORK_MIN, NETWORK_MAX);
    }
  }
  return radii;
}

function surfaceBounds(surface: ExteriorSurface, include: Uint8Array) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let any = false;
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face]) continue;
    any = true;
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  if (!any) return null;
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function stampBall(
  field: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cellX: number,
  cellY: number,
  cellZ: number,
  px: number,
  py: number,
  pz: number,
  radius: number,
) {
  const reach = radius + Math.max(cellX, cellY, cellZ);
  const i0 = Math.max(0, Math.floor((px - reach - ox) / cellX));
  const i1 = Math.min(sx - 1, Math.ceil((px + reach - ox) / cellX));
  const j0 = Math.max(0, Math.floor((py - reach - oy) / cellY));
  const j1 = Math.min(sy - 1, Math.ceil((py + reach - oy) / cellY));
  const k0 = Math.max(0, Math.floor((pz - reach - oz) / cellZ));
  const k1 = Math.min(sz - 1, Math.ceil((pz + reach - oz) / cellZ));
  for (let iz = k0; iz <= k1; iz += 1) {
    const z = oz + (iz + 0.5) * cellZ;
    for (let iy = j0; iy <= j1; iy += 1) {
      const y = oy + (iy + 0.5) * cellY;
      for (let ix = i0; ix <= i1; ix += 1) {
        const x = ox + (ix + 0.5) * cellX;
        const d = Math.hypot(x - px, y - py, z - pz);
        const value = radius - d;
        const at = ix + sx * (iy + sy * iz);
        if (value > field[at]) field[at] = value;
      }
    }
  }
}

function stampCapsule(
  field: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cellX: number,
  cellY: number,
  cellZ: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
) {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len2 = dx * dx + dy * dy + dz * dz || 1;
  const reach = radius + Math.max(cellX, cellY, cellZ);
  const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach - ox) / cellX));
  const i1 = Math.min(sx - 1, Math.ceil((Math.max(ax, bx) + reach - ox) / cellX));
  const j0 = Math.max(0, Math.floor((Math.min(ay, by) - reach - oy) / cellY));
  const j1 = Math.min(sy - 1, Math.ceil((Math.max(ay, by) + reach - oy) / cellY));
  const k0 = Math.max(0, Math.floor((Math.min(az, bz) - reach - oz) / cellZ));
  const k1 = Math.min(sz - 1, Math.ceil((Math.max(az, bz) + reach - oz) / cellZ));
  for (let iz = k0; iz <= k1; iz += 1) {
    const z = oz + (iz + 0.5) * cellZ;
    for (let iy = j0; iy <= j1; iy += 1) {
      const y = oy + (iy + 0.5) * cellY;
      for (let ix = i0; ix <= i1; ix += 1) {
        const x = ox + (ix + 0.5) * cellX;
        let t = ((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / len2;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const qx = ax + dx * t;
        const qy = ay + dy * t;
        const qz = az + dz * t;
        const value = radius - Math.hypot(x - qx, y - qy, z - qz);
        const at = ix + sx * (iy + sy * iz);
        if (value > field[at]) field[at] = value;
      }
    }
  }
}

function stampPlate(
  field: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cellX: number,
  cellY: number,
  cellZ: number,
  cx: number,
  cy: number,
  cz: number,
  nx: number,
  ny: number,
  nz: number,
  halfThick: number,
  halfExtent: number,
) {
  const nLen = Math.hypot(nx, ny, nz) || 1;
  const ux = nx / nLen;
  const uy = ny / nLen;
  const uz = nz / nLen;
  const reach = Math.max(halfThick, halfExtent) + Math.max(cellX, cellY, cellZ);
  const i0 = Math.max(0, Math.floor((cx - reach - ox) / cellX));
  const i1 = Math.min(sx - 1, Math.ceil((cx + reach - ox) / cellX));
  const j0 = Math.max(0, Math.floor((cy - reach - oy) / cellY));
  const j1 = Math.min(sy - 1, Math.ceil((cy + reach - oy) / cellY));
  const k0 = Math.max(0, Math.floor((cz - reach - oz) / cellZ));
  const k1 = Math.min(sz - 1, Math.ceil((cz + reach - oz) / cellZ));
  const extent = Math.max(1.2, halfExtent);
  for (let iz = k0; iz <= k1; iz += 1) {
    const z = oz + (iz + 0.5) * cellZ;
    for (let iy = j0; iy <= j1; iy += 1) {
      const y = oy + (iy + 0.5) * cellY;
      for (let ix = i0; ix <= i1; ix += 1) {
        const x = ox + (ix + 0.5) * cellX;
        const px = x - cx;
        const py = y - cy;
        const pz = z - cz;
        const along = px * ux + py * uy + pz * uz;
        const qx = px - ux * along;
        const qy = py - uy * along;
        const qz = pz - uz * along;
        const radial = Math.hypot(qx, qy, qz);
        const plate = halfThick - Math.abs(along);
        const rim = extent - radial;
        const value = Math.min(plate, rim);
        const at = ix + sx * (iy + sy * iz);
        if (value > field[at]) field[at] = value;
      }
    }
  }
}

function fairExtracted(positions: Float32Array, indices: Uint32Array, passes: number, blend: number) {
  const count = positions.length / 3;
  const degree = new Int32Array(count);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offset = new Int32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[count]);
  const cursor = Int32Array.from(offset);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    neighbors[cursor[a]++] = b;
    neighbors[cursor[a]++] = c;
    neighbors[cursor[b]++] = c;
    neighbors[cursor[b]++] = a;
    neighbors[cursor[c]++] = a;
    neighbors[cursor[c]++] = b;
  }
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const start = offset[vertex];
      const end = offset[vertex + 1];
      const at = vertex * 3;
      if (end === start) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      for (let link = start; link < end; link += 1) {
        const other = neighbors[link] * 3;
        x += positions[other];
        y += positions[other + 1];
        z += positions[other + 2];
      }
      const w = end - start;
      next[at] = positions[at] + (x / w - positions[at]) * blend;
      next[at + 1] = positions[at + 1] + (y / w - positions[at + 1]) * blend;
      next[at + 2] = positions[at + 2] + (z / w - positions[at + 2]) * blend;
    }
    positions.set(next);
  }
}

function blurField(field: Float32Array, sx: number, sy: number, sz: number, passes: number) {
  const next = new Float32Array(field.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let iz = 0; iz < sz; iz += 1) {
      for (let iy = 0; iy < sy; iy += 1) {
        for (let ix = 0; ix < sx; ix += 1) {
          let sum = 0;
          let count = 0;
          for (let dz = -1; dz <= 1; dz += 1) {
            const zz = iz + dz;
            if (zz < 0 || zz >= sz) continue;
            for (let dy = -1; dy <= 1; dy += 1) {
              const yy = iy + dy;
              if (yy < 0 || yy >= sy) continue;
              for (let dx = -1; dx <= 1; dx += 1) {
                const xx = ix + dx;
                if (xx < 0 || xx >= sx) continue;
                sum += field[xx + sx * (yy + sy * zz)];
                count += 1;
              }
            }
          }
          next[ix + sx * (iy + sy * iz)] = sum / count;
        }
      }
    }
    field.set(next);
  }
}

function sampleAttributes(
  positions: Float32Array,
  surface: ExteriorSurface,
  span: Float32Array,
  facePore: Float32Array,
  include: Uint8Array,
  pore: Float32Array,
  spanAt: Float32Array,
  nearestFace: Int32Array,
) {
  const cell = 12;
  const buckets = new Map<string, number[]>();
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face]) continue;
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}:${Math.floor(z / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(face);
  }
  const count = positions.length / 3;
  for (let vertex = 0; vertex < count; vertex += 1) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    let best = -1;
    let bestD = Infinity;
    for (let oz = -1; oz <= 1; oz += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const list = buckets.get(`${ix + ox}:${iy + oy}:${iz + oz}`);
          if (!list) continue;
          for (const face of list) {
            const dx = surface.centers[face * 3] - x;
            const dy = surface.centers[face * 3 + 1] - y;
            const dz = surface.centers[face * 3 + 2] - z;
            const d = dx * dx + dy * dy + dz * dz;
            if (d < bestD) {
              bestD = d;
              best = face;
            }
          }
        }
      }
    }
    nearestFace[vertex] = best;
    if (best < 0) {
      pore[vertex] = 0;
      spanAt[vertex] = 1;
      continue;
    }
    pore[vertex] = facePore[best] ?? 0;
    spanAt[vertex] = span[best] ?? 1;
  }
}

function bindFaceVerts(
  surface: ExteriorSurface,
  include: Uint8Array,
  positions: Float32Array,
  nearestFace: Int32Array,
  faceVerts: Int32Array,
) {
  const counts = new Int32Array(surface.faceCount);
  const vertexCount = positions.length / 3;
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const face = nearestFace[vertex];
    if (face < 0 || !include[face]) continue;
    const used = counts[face];
    if (used >= ENVELOPE_STRIDE) continue;
    faceVerts[face * ENVELOPE_STRIDE + used] = vertex;
    counts[face] = used + 1;
  }
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face] || counts[face] > 0) continue;
    const cx = surface.centers[face * 3];
    const cy = surface.centers[face * 3 + 1];
    const cz = surface.centers[face * 3 + 2];
    let best = -1;
    let bestD = Infinity;
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const dx = positions[vertex * 3] - cx;
      const dy = positions[vertex * 3 + 1] - cy;
      const dz = positions[vertex * 3 + 2] - cz;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = vertex;
      }
    }
    if (best >= 0) faceVerts[face * ENVELOPE_STRIDE] = best;
  }
}

function meshNormals(positions: Float32Array, indices: Uint32Array) {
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

function smoothstep(edge0: number, edge1: number, x: number) {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Watertight isosurface: for every solid/empty sample pair, emit a quad on the
 * shared face at the zero crossing. Field blur already softens the silhouette.
 */
function march(
  field: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cellX: number,
  cellY: number,
  cellZ: number,
  iso: number,
) {
  const at = (ix: number, iy: number, iz: number) => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= sx || iy >= sy || iz >= sz) return -CELL_FT * 2;
    return field[ix + sx * (iy + sy * iz)];
  };
  const positions: number[] = [];
  const indices: number[] = [];
  const weld = new Map<string, number>();
  const vert = (x: number, y: number, z: number) => {
    const key = `${Math.round(x * 40) / 40}:${Math.round(y * 40) / 40}:${Math.round(z * 40) / 40}`;
    const hit = weld.get(key);
    if (hit != null) return hit;
    const id = positions.length / 3;
    positions.push(x, y, z);
    weld.set(key, id);
    return id;
  };
  const emit = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    x3: number, y3: number, z3: number,
    flip: boolean,
  ) => {
    const a = vert(x0, y0, z0);
    const b = vert(x1, y1, z1);
    const c = vert(x2, y2, z2);
    const d = vert(x3, y3, z3);
    if (flip) indices.push(a, c, b, a, d, c);
    else indices.push(a, b, c, a, c, d);
  };

  const dirs: Array<[number, number, number]> = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  ];

  for (let iz = 0; iz < sz; iz += 1) {
    for (let iy = 0; iy < sy; iy += 1) {
      for (let ix = 0; ix < sx; ix += 1) {
        const v0 = at(ix, iy, iz);
        if (v0 < iso) continue;
        for (const [dx, dy, dz] of dirs) {
          const v1 = at(ix + dx, iy + dy, iz + dz);
          if (v1 >= iso) continue;
          const denom = v1 - v0;
          const t = Math.abs(denom) < 1e-8 ? 0.5 : clamp((iso - v0) / denom, 0, 1);
          const px = ox + (ix + dx * t + 0.5) * cellX;
          const py = oy + (iy + dy * t + 0.5) * cellY;
          const pz = oz + (iz + dz * t + 0.5) * cellZ;
          const hx = (Math.abs(dx) ? 0 : 0.5) * cellX;
          const hy = (Math.abs(dy) ? 0 : 0.5) * cellY;
          const hz = (Math.abs(dz) ? 0 : 0.5) * cellZ;
          if (dx !== 0) {
            emit(
              px, py - hy, pz - hz,
              px, py + hy, pz - hz,
              px, py + hy, pz + hz,
              px, py - hy, pz + hz,
              dx < 0,
            );
          } else if (dy !== 0) {
            emit(
              px - hx, py, pz - hz,
              px + hx, py, pz - hz,
              px + hx, py, pz + hz,
              px - hx, py, pz + hz,
              dy < 0,
            );
          } else {
            emit(
              px - hx, py - hy, pz,
              px + hx, py - hy, pz,
              px + hx, py + hy, pz,
              px - hx, py + hy, pz,
              dz < 0,
            );
          }
        }
      }
    }
  }

  return {
    positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices),
  };
}