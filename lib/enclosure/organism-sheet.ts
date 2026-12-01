/**
 * Freeform organism membrane grown from the live crawl.
 *
 * Starts on covered cluster outer faces, then spreads through space toward
 * other clusters. Habitable void is a soft domain limit / interior guidance —
 * never a surface to copy, never a predetermined wrap.
 */

import { SOLID_SUPPORT_SPAN, type GrowthState } from "./growth";
import type { ExteriorSurface } from "./substrate";

export type OrganismSheet = {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  cover: Float32Array;
};

export type VoidMeshInput = {
  positions: Float32Array;
  indices: Uint32Array;
};

const CELL = 3.1;
const PAD = 10;
const CAP = 56;
const ISO = 0.12;

/**
 * Build one freeform organism iteration from current growth coverage.
 * Solid outer seats are anchors; void covered faces only open soft interior
 * waypoints inside the void volume (not on the void shell).
 */
export function buildOrganismSheet(
  growth: GrowthState,
  voidMesh?: VoidMeshInput | null,
): OrganismSheet | null {
  const { surface, covered, coveredAt, deposit, span, step } = growth;
  const solids: number[] = [];
  const voids: number[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!covered[face] && (deposit[face] ?? 0) < 0.08) continue;
    if ((span[face] ?? 0) < SOLID_SUPPORT_SPAN) solids.push(face);
    else voids.push(face);
  }
  if (solids.length < 2 && voids.length < 2) return null;

  const centroid = voidInteriorAim(surface, span);
  const bounds = collectBounds(surface, solids, voids, centroid, voidMesh);
  if (!bounds) return null;
  if (![bounds.minX, bounds.minY, bounds.minZ, bounds.maxX, bounds.maxY, bounds.maxZ].every(Number.isFinite)) {
    return null;
  }

  const sx = Math.min(CAP, Math.max(10, Math.ceil((bounds.maxX - bounds.minX + PAD * 2) / CELL)));
  const sy = Math.min(Math.ceil(CAP * 0.72), Math.max(8, Math.ceil((bounds.maxY - bounds.minY + PAD * 2) / CELL)));
  const sz = Math.min(CAP, Math.max(10, Math.ceil((bounds.maxZ - bounds.minZ + PAD * 2) / CELL)));
  const ox = bounds.minX - PAD;
  const oy = bounds.minY - PAD;
  const oz = bounds.minZ - PAD;
  const cellX = Math.max(CELL * 0.5, (bounds.maxX - bounds.minX + PAD * 2) / sx);
  const cellY = Math.max(CELL * 0.5, (bounds.maxY - bounds.minY + PAD * 2) / sy);
  const cellZ = Math.max(CELL * 0.5, (bounds.maxZ - bounds.minZ + PAD * 2) / sz);

  /** Soft domain: prefer space inside / near the habitable void. */
  const domain = new Float32Array(sx * sy * sz);
  domain.fill(0.12);
  if (voidMesh && voidMesh.positions.length >= 9 && voidMesh.indices.length >= 3) {
    rasterizeVoidSoft(domain, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, voidMesh);
  } else {
    softDomainFromVoidFaces(domain, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, surface, span, centroid);
  }
  blur(domain, sx, sy, sz, 1);

  /** Keep empty space near zero so blur / dilate cannot drown the body. */
  const field = new Float32Array(sx * sy * sz);
  field.fill(-0.35);
  /** Permission grows with the crawl: solid seats + void-interior reach only. */
  const permission = new Float32Array(sx * sy * sz);

  /** 1. Flush anchors on the outer cluster table only. */
  const solidStride = Math.max(1, Math.floor(solids.length / 1600));
  for (let index = 0; index < solids.length; index += solidStride) {
    const face = solids[index];
    const strength = faceStrength(covered[face], deposit[face] ?? 0, coveredAt[face], step);
    if (strength < 0.05) continue;
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const nx = surface.normals[face * 3];
    const ny = surface.normals[face * 3 + 1];
    const nz = surface.normals[face * 3 + 2];
    const radius = 1.45 + 0.7 * strength;
    stampBall(field, domain, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x + nx * 0.35, y + ny * 0.35, z + nz * 0.35, radius, 1.35);
    stampScalar(permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x + nx * 0.35, y + ny * 0.35, z + nz * 0.35, 8.5, 1);
  }

  /** 2. Void coverage opens soft interior volume — inside the void, not on the shell. */
  const voidStride = Math.max(1, Math.floor(voids.length / 2200));
  for (let index = 0; index < voids.length; index += voidStride) {
    const face = voids[index];
    const strength = faceStrength(covered[face], deposit[face] ?? 0, coveredAt[face], step);
    if (strength < 0.05) continue;
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const inward = toward(x, y, z, centroid.x, centroid.y, centroid.z, 6.2);
    stampScalar(permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, inward.x, inward.y, inward.z, 10.5, 1);
    /** Soft body mass in the void interior — guidance volume, not a shell stamp. */
    stampBall(field, domain, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, inward.x, inward.y, inward.z, 2.4 + strength, 1.1);
  }

  /** Combine void soft domain with crawl permission. */
  for (let i = 0; i < permission.length; i += 1) {
    permission[i] = (permission[i] ?? 0) * (0.2 + 0.8 * (domain[i] ?? 0));
  }
  blur(permission, sx, sy, sz, 1);

  /**
   * 3. Spread as one body through permitted free space — dilation, not branch capsules.
   * More passes as the crawl advances so the membrane fills continuously.
   */
  const spread = Math.min(6, 3 + Math.floor(voids.length / 2000) + Math.floor(step / 45));
  dilateInDomain(field, permission, sx, sy, sz, spread);
  blur(field, sx, sy, sz, 1);

  let hot = 0;
  let peak = -Infinity;
  for (let i = 0; i < field.length; i += 1) {
    const value = field[i];
    if (value > peak) peak = value;
    if (value >= ISO) hot += 1;
  }
  if (hot < 8) {
    /** Domain gate was too harsh — seed a freeform body with no gate so Play still grows. */
    field.fill(-0.35);
    for (let index = 0; index < solids.length; index += Math.max(1, Math.floor(solids.length / 900))) {
      const face = solids[index];
      const x = surface.centers[face * 3];
      const y = surface.centers[face * 3 + 1];
      const z = surface.centers[face * 3 + 2];
      const nx = surface.normals[face * 3];
      const ny = surface.normals[face * 3 + 1];
      const nz = surface.normals[face * 3 + 2];
      stampBallUngated(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x + nx * 0.4, y + ny * 0.4, z + nz * 0.4, 2.2, 1.4);
    }
    for (let index = 0; index < voids.length; index += Math.max(1, Math.floor(voids.length / 900))) {
      const face = voids[index];
      const x = surface.centers[face * 3];
      const y = surface.centers[face * 3 + 1];
      const z = surface.centers[face * 3 + 2];
      const inward = toward(x, y, z, centroid.x, centroid.y, centroid.z, 6.2);
      stampBallUngated(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, inward.x, inward.y, inward.z, 3.2, 1.2);
    }
    for (let i = 0; i < permission.length; i += 1) {
      if (field[i] > -0.05) permission[i] = Math.max(permission[i], 1);
      else permission[i] = Math.max(permission[i], 0.25);
    }
    dilateInDomain(field, permission, sx, sy, sz, 4);
    blur(field, sx, sy, sz, 1);
  }

  const mesh = march(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, ISO);
  if (mesh.positions.length < 9) return null;
  fair(mesh.positions, mesh.indices, 6, 0.46);
  const normals = computeNormals(mesh.positions, mesh.indices);
  const cover = paintCover(mesh.positions, surface, solids, voids, covered, deposit, coveredAt, step, centroid);
  return { positions: mesh.positions, normals, indices: mesh.indices, cover };
}

function faceStrength(covered: number, deposit: number, born: number, step: number) {
  const age = born >= 0 ? step - born : 0;
  const body = Math.min(1, Math.max(covered ? 0.55 : 0, deposit / 2.2));
  const tip = age <= 12 ? (1 - age / 13) * 0.3 : 0;
  return Math.min(1, body + tip);
}

function voidInteriorAim(surface: ExteriorSurface, span: Float32Array) {
  let x = 0;
  let y = 0;
  let z = 0;
  let count = 0;
  for (let face = 0; face < surface.faceCount; face += 1) {
    if ((span[face] ?? 0) < SOLID_SUPPORT_SPAN) continue;
    x += surface.centers[face * 3];
    y += surface.centers[face * 3 + 1];
    z += surface.centers[face * 3 + 2];
    count += 1;
  }
  if (count === 0) {
    for (let face = 0; face < surface.faceCount; face += 1) {
      x += surface.centers[face * 3];
      y += surface.centers[face * 3 + 1];
      z += surface.centers[face * 3 + 2];
      count += 1;
    }
  }
  return { x: x / Math.max(1, count), y: y / Math.max(1, count), z: z / Math.max(1, count) };
}

function toward(x: number, y: number, z: number, tx: number, ty: number, tz: number, dist: number) {
  const dx = tx - x;
  const dy = ty - y;
  const dz = tz - z;
  const len = Math.hypot(dx, dy, dz) || 1;
  const t = Math.min(dist, len * 0.55) / len;
  return { x: x + dx * t, y: y + dy * t, z: z + dz * t };
}

function collectBounds(
  surface: ExteriorSurface,
  solids: number[],
  voids: number[],
  centroid: { x: number; y: number; z: number },
  voidMesh?: VoidMeshInput | null,
) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let any = false;
  const add = (x: number, y: number, z: number) => {
    any = true;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  };
  for (const face of solids) {
    add(surface.centers[face * 3], surface.centers[face * 3 + 1], surface.centers[face * 3 + 2]);
  }
  for (const face of voids) {
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const p = toward(x, y, z, centroid.x, centroid.y, centroid.z, 6);
    add(p.x, p.y, p.z);
  }
  if (voidMesh) {
    for (let i = 0; i < voidMesh.positions.length; i += 3) {
      add(voidMesh.positions[i], voidMesh.positions[i + 1], voidMesh.positions[i + 2]);
    }
  }
  if (!any) return null;
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function softDomainFromVoidFaces(
  domain: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cellX: number,
  cellY: number,
  cellZ: number,
  surface: ExteriorSurface,
  span: Float32Array,
  centroid: { x: number; y: number; z: number },
) {
  const faces: number[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if ((span[face] ?? 0) >= SOLID_SUPPORT_SPAN) faces.push(face);
  }
  const stride = Math.max(1, Math.floor(faces.length / 1800));
  for (let index = 0; index < faces.length; index += stride) {
    const face = faces[index];
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const p = toward(x, y, z, centroid.x, centroid.y, centroid.z, 7);
    stampScalar(domain, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, p.x, p.y, p.z, 8.5, 1);
  }
}

/** Cheap soft occupancy: stamp around void mesh vertices / triangle centroids. */
function rasterizeVoidSoft(
  domain: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cellX: number,
  cellY: number,
  cellZ: number,
  voidMesh: VoidMeshInput,
) {
  const { positions, indices } = voidMesh;
  const stride = Math.max(1, Math.floor(indices.length / 3 / 14000));
  for (let tri = 0; tri < indices.length; tri += 3 * stride) {
    const a = indices[tri] * 3;
    const b = indices[tri + 1] * 3;
    const c = indices[tri + 2] * 3;
    const x = (positions[a] + positions[b] + positions[c]) / 3;
    const y = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
    const z = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
    stampScalar(domain, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x, y, z, 6.5, 1);
  }
}

function stampBall(
  field: Float32Array,
  domain: Float32Array,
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
  amount: number,
) {
  stampBallCore(field, domain, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, px, py, pz, radius, amount, true);
}

function stampBallUngated(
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
  amount: number,
) {
  stampBallCore(field, null, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, px, py, pz, radius, amount, false);
}

function stampBallCore(
  field: Float32Array,
  domain: Float32Array | null,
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
  amount: number,
  useDomain: boolean,
) {
  const reach = radius + Math.max(cellX, cellY, cellZ);
  const i0 = Math.max(0, Math.floor((px - reach - ox) / cellX));
  const i1 = Math.min(sx - 1, Math.ceil((px + reach - ox) / cellX));
  const j0 = Math.max(0, Math.floor((py - reach - oy) / cellY));
  const j1 = Math.min(sy - 1, Math.ceil((py + reach - oy) / cellY));
  const k0 = Math.max(0, Math.floor((pz - reach - oz) / cellZ));
  const k1 = Math.min(sz - 1, Math.ceil((pz + reach - oz) / cellZ));
  if (i1 < i0 || j1 < j0 || k1 < k0) return;
  for (let iz = k0; iz <= k1; iz += 1) {
    const z = oz + (iz + 0.5) * cellZ;
    for (let iy = j0; iy <= j1; iy += 1) {
      const y = oy + (iy + 0.5) * cellY;
      for (let ix = i0; ix <= i1; ix += 1) {
        const x = ox + (ix + 0.5) * cellX;
        const at = ix + sx * (iy + sy * iz);
        const gate = useDomain ? Math.max(0.35, 0.25 + 0.75 * (domain?.[at] ?? 0)) : 1;
        const value = (radius - Math.hypot(x - px, y - py, z - pz)) * amount * gate;
        if (value > field[at]) field[at] = value;
      }
    }
  }
}

function stampScalar(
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
  amount: number,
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
        const fall = 1 - Math.hypot(x - px, y - py, z - pz) / radius;
        if (fall <= 0) continue;
        const at = ix + sx * (iy + sy * iz);
        field[at] = Math.max(field[at], amount * fall * fall);
      }
    }
  }
}

function dilateInDomain(
  field: Float32Array,
  domain: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  passes: number,
) {
  const next = new Float32Array(field.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let iz = 0; iz < sz; iz += 1) {
      for (let iy = 0; iy < sy; iy += 1) {
        for (let ix = 0; ix < sx; ix += 1) {
          const at = ix + sx * (iy + sy * iz);
          if ((domain[at] ?? 0) < 0.18) {
            next[at] = field[at];
            continue;
          }
          let best = field[at];
          for (let dz = -1; dz <= 1; dz += 1) {
            const zz = iz + dz;
            if (zz < 0 || zz >= sz) continue;
            for (let dy = -1; dy <= 1; dy += 1) {
              const yy = iy + dy;
              if (yy < 0 || yy >= sy) continue;
              for (let dx = -1; dx <= 1; dx += 1) {
                const xx = ix + dx;
                if (xx < 0 || xx >= sx) continue;
                best = Math.max(best, field[xx + sx * (yy + sy * zz)] - 0.15 * Math.hypot(dx, dy, dz));
              }
            }
          }
          next[at] = best;
        }
      }
    }
    field.set(next);
  }
}

function blur(field: Float32Array, sx: number, sy: number, sz: number, passes: number) {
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
    if (ix < 0 || iy < 0 || iz < 0 || ix >= sx || iy >= sy || iz >= sz) return -1;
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
          const t = Math.abs(denom) < 1e-8 ? 0.5 : Math.min(1, Math.max(0, (iso - v0) / denom));
          const px = ox + (ix + dx * t + 0.5) * cellX;
          const py = oy + (iy + dy * t + 0.5) * cellY;
          const pz = oz + (iz + dz * t + 0.5) * cellZ;
          const hx = (Math.abs(dx) ? 0 : 0.5) * cellX;
          const hy = (Math.abs(dy) ? 0 : 0.5) * cellY;
          const hz = (Math.abs(dz) ? 0 : 0.5) * cellZ;
          if (dx !== 0) {
            emit(px, py - hy, pz - hz, px, py + hy, pz - hz, px, py + hy, pz + hz, px, py - hy, pz + hz, dx < 0);
          } else if (dy !== 0) {
            emit(px - hx, py, pz - hz, px + hx, py, pz - hz, px + hx, py, pz + hz, px - hx, py, pz + hz, dy < 0);
          } else {
            emit(px - hx, py - hy, pz, px + hx, py - hy, pz, px + hx, py + hy, pz, px - hx, py + hy, pz, dz < 0);
          }
        }
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function fair(positions: Float32Array, indices: Uint32Array, passes: number, blend: number) {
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

function computeNormals(positions: Float32Array, indices: Uint32Array) {
  const normals = new Float32Array(positions.length);
  for (let index = 0; index < indices.length; index += 3) {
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
  for (let vertex = 0; vertex < normals.length; vertex += 3) {
    const len = Math.hypot(normals[vertex], normals[vertex + 1], normals[vertex + 2]) || 1;
    normals[vertex] /= len;
    normals[vertex + 1] /= len;
    normals[vertex + 2] /= len;
  }
  return normals;
}

function paintCover(
  positions: Float32Array,
  surface: ExteriorSurface,
  solids: number[],
  voids: number[],
  covered: Uint8Array,
  deposit: Float32Array,
  coveredAt: Int32Array,
  step: number,
  centroid: { x: number; y: number; z: number },
) {
  const count = positions.length / 3;
  const cover = new Float32Array(count);
  const samples: Array<{ x: number; y: number; z: number; s: number }> = [];
  for (const face of solids) {
    samples.push({
      x: surface.centers[face * 3],
      y: surface.centers[face * 3 + 1],
      z: surface.centers[face * 3 + 2],
      s: faceStrength(covered[face], deposit[face] ?? 0, coveredAt[face], step),
    });
  }
  for (const face of voids) {
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const p = toward(x, y, z, centroid.x, centroid.y, centroid.z, 5.5);
    samples.push({
      x: p.x,
      y: p.y,
      z: p.z,
      s: faceStrength(covered[face], deposit[face] ?? 0, coveredAt[face], step),
    });
  }
  const cell = 12;
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const key = `${Math.floor(s.x / cell)}:${Math.floor(s.y / cell)}:${Math.floor(s.z / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(i);
  }
  for (let vertex = 0; vertex < count; vertex += 1) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    let best = 0;
    for (let oz = -1; oz <= 1; oz += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const list = buckets.get(`${ix + ox}:${iy + oy}:${iz + oz}`);
          if (!list) continue;
          for (const index of list) {
            const s = samples[index];
            const d = Math.hypot(s.x - x, s.y - y, s.z - z);
            if (d > 14) continue;
            best = Math.max(best, s.s * (1 - d / 14));
          }
        }
      }
    }
    cover[vertex] = Math.max(0.35, best);
  }
  return cover;
}
