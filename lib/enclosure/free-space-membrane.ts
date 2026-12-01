/**
 * Free-space organism growth + continuous membrane synthesis.
 *
 * Branches leave cluster exteriors, travel through empty space, and reconnect
 * to other exposed exteriors without entering solid interiors. Soft stamps
 * then widen / merge those paths with surface deposits into one porous enclosure.
 *
 * Habitable void is not a substrate or geometric constraint here.
 */

import { SOLID_SUPPORT_SPAN, type GrowthState } from "./growth";
import type { ExteriorSurface, GrowthSeed } from "./substrate";

export type FreePoint = { x: number; y: number; z: number };

export type FreeTip = {
  x: number;
  y: number;
  z: number;
  hx: number;
  hy: number;
  hz: number;
  target: number;
  generation: number;
  age: number;
  life: number;
  alive: boolean;
  path: number;
};

export type FreeSpaceGrowth = {
  tips: FreeTip[];
  paths: Array<{ points: number[]; radius: number }>;
  claimed: Uint8Array;
  step: number;
  attractors: FreePoint[];
};

export type SolidOccupancy = {
  sx: number;
  sy: number;
  sz: number;
  ox: number;
  oy: number;
  oz: number;
  cell: number;
  /** >0 = inside / on solid. */
  field: Float32Array;
};

export type OrganismMembrane = {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  cover: Float32Array;
};

const STEP = 2.0;
const STAND_OFF = 4.0;
const MAX_TIPS = 120;
const MAX_ATTRACTORS = 160;
/** Only connect nearby exposed exteriors — never distant unrelated surfaces. */
const MIN_HOP_FT = 3.0;
const MAX_HOP_FT = 36;
const MAX_BRIDGE_FT = 32;

/** Fixed voxel size — never inflate cells to fit the whole building (that caused huge faces). */
const CELL = 2.15;
const PAD = 9;
const CAP = 64;
const ISO = 0.3;
/** Discard extracted triangles longer than this — stretched faces are a grid/index bug, not detail. */
const MAX_EDGE_FT = 5.2;
const BODY_R = 6.8;
/** Drop membrane triangles whose centroid sits too far from any attachment (floating sheets). */
const MAX_DETACH_FT = 18;

/** Build a coarse solid occupancy field so free-space tips never invade interiors. */
export function buildSolidOccupancy(
  solids: readonly { positions: Float32Array; indices: Uint32Array }[],
): SolidOccupancy | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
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
  if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite)) return null;

  const cell = 3.4;
  const pad = 6;
  const sx = Math.min(72, Math.max(10, Math.ceil((maxX - minX + pad * 2) / cell)));
  const sy = Math.min(48, Math.max(8, Math.ceil((maxY - minY + pad * 2) / cell)));
  const sz = Math.min(72, Math.max(10, Math.ceil((maxZ - minZ + pad * 2) / cell)));
  const ox = minX - pad;
  const oy = minY - pad;
  const oz = minZ - pad;
  const field = new Float32Array(sx * sy * sz);

  for (const solid of solids) {
    rasterizeSolidShell(field, sx, sy, sz, ox, oy, oz, cell, solid.positions, solid.indices);
  }
  fillSolidInterior(field, sx, sy, sz);
  return { sx, sy, sz, ox, oy, oz, cell, field };
}

/** Exterior attractors sampled from solid-span faces — targets for free-space branches. */
export function attractorsFromExterior(
  surface: ExteriorSurface,
  span: Float32Array,
  limit = MAX_ATTRACTORS,
): FreePoint[] {
  const faces: number[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if ((span[face] ?? 1) >= SOLID_SUPPORT_SPAN) continue;
    faces.push(face);
  }
  if (faces.length === 0) return [];

  /** Dense local buckets — attractors stay on nearby exposed exterior patches. */
  const cell = 14;
  const buckets = new Map<string, number[]>();
  for (const face of faces) {
    const key = `${Math.floor(surface.centers[face * 3] / cell)}:${Math.floor(surface.centers[face * 3 + 1] / cell)}:${Math.floor(surface.centers[face * 3 + 2] / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(face);
  }
  const out: FreePoint[] = [];
  for (const list of buckets.values()) {
    if (out.length >= limit) break;
    const face = list[Math.floor(list.length * 0.4)] ?? list[0];
    const nx = surface.normals[face * 3];
    const ny = surface.normals[face * 3 + 1];
    const nz = surface.normals[face * 3 + 2];
    /** Attachment sits just outside the exterior surface. */
    out.push({
      x: surface.centers[face * 3] + nx * 1.6,
      y: surface.centers[face * 3 + 1] + ny * 1.6,
      z: surface.centers[face * 3 + 2] + nz * 1.6,
    });
  }
  return out;
}

export function createFreeSpaceGrowth(
  seeds: readonly GrowthSeed[],
  attractors: readonly FreePoint[],
): FreeSpaceGrowth {
  const claimed = new Uint8Array(attractors.length);
  const paths: Array<{ points: number[]; radius: number }> = [];
  const tips: FreeTip[] = [];
  const lobby = seeds.slice(0, 3);
  lobby.forEach((seed, index) => {
    const point = seed.point;
    let target = nearestOpen(point, attractors, claimed);
    if (target < 0) target = nearestAny(point, attractors, claimed, 40);
    const heading = target >= 0
      ? direction(point, attractors[target])
      : { x: Math.sin(index * 2.1), y: 0.35, z: Math.cos(index * 2.1) };
    normalizeInPlace(heading);
    const path = paths.length;
    paths.push({
      points: [point.x, point.y, point.z],
      radius: 8,
    });
    tips.push({
      x: point.x,
      y: point.y,
      z: point.z,
      hx: heading.x,
      hy: heading.y,
      hz: heading.z,
      target,
      generation: 0,
      age: 0,
      life: 240,
      alive: true,
      path,
    });
  });
  return {
    tips,
    paths,
    claimed,
    step: 0,
    attractors: attractors.map((a) => ({ ...a })),
  };
}

export function stepFreeSpaceGrowth(state: FreeSpaceGrowth, occ: SolidOccupancy | null) {
  if (state.attractors.length === 0) return;
  state.step += 1;
  /** Reseed when tips die with unclaimed nearby attractors — prevents free-space stall. */
  if (state.tips.length === 0) {
    reseedFreeTips(state);
  }
  const nextTips: FreeTip[] = [];

  for (const tip of state.tips) {
    if (!tip.alive || tip.age >= tip.life) continue;
    if (tip.target < 0 || tip.target >= state.attractors.length || state.claimed[tip.target]) {
      tip.target = nearestOpen({ x: tip.x, y: tip.y, z: tip.z }, state.attractors, state.claimed);
      if (tip.target < 0) {
        tip.alive = false;
        continue;
      }
    }

    const goal = state.attractors[tip.target];
    const toGoal = direction({ x: tip.x, y: tip.y, z: tip.z }, goal);
    const wander = 0.12;
    tip.hx = tip.hx * 0.78 + toGoal.x * 0.22 + (hash(state.step, tip.path, 1) - 0.5) * wander;
    tip.hy = tip.hy * 0.78 + toGoal.y * 0.22 + (hash(state.step, tip.path, 2) - 0.5) * wander * 0.4;
    tip.hz = tip.hz * 0.78 + toGoal.z * 0.22 + (hash(state.step, tip.path, 3) - 0.5) * wander;
    normalizeInPlace(tip);

    let nx = tip.x + tip.hx * STEP;
    let ny = tip.y + tip.hy * STEP;
    let nz = tip.z + tip.hz * STEP;

    /** Never penetrate solid interiors — push back into free space. */
    if (occ && sampleOcc(occ, nx, ny, nz) > 0.35) {
      const g = occGradient(occ, tip.x, tip.y, tip.z);
      tip.hx = tip.hx * 0.35 + g.x * 0.65;
      tip.hy = tip.hy * 0.35 + g.y * 0.65;
      tip.hz = tip.hz * 0.35 + g.z * 0.65;
      normalizeInPlace(tip);
      nx = tip.x + tip.hx * STEP;
      ny = tip.y + tip.hy * STEP;
      nz = tip.z + tip.hz * STEP;
      if (sampleOcc(occ, nx, ny, nz) > 0.35) {
        tip.age += 1;
        nextTips.push(tip);
        continue;
      }
    }

    tip.x = nx;
    tip.y = ny;
    tip.z = nz;
    tip.age += 1;
    state.paths[tip.path].points.push(tip.x, tip.y, tip.z);

    const dist = Math.hypot(goal.x - tip.x, goal.y - tip.y, goal.z - tip.z);
    if (dist <= STAND_OFF) {
      state.claimed[tip.target] = 1;
      tip.alive = false;
      nextTips.push(tip);
      spawnChild(state, tip, nextTips);
      continue;
    }

    nextTips.push(tip);
    if (
      nextTips.length < MAX_TIPS
      && tip.generation < 4
      && tip.age > 8
      && tip.age % 11 === 0
      && hash(state.step, tip.path, 9) > 0.42
    ) {
      spawnSideBranch(state, tip, nextTips);
    }
  }

  state.tips = nextTips.filter((tip) => tip.alive).slice(0, MAX_TIPS);
}

export function freeSpaceFinished(state: FreeSpaceGrowth) {
  if (state.attractors.length === 0) return true;
  let claimed = 0;
  for (let i = 0; i < state.claimed.length; i += 1) if (state.claimed[i]) claimed += 1;
  const need = Math.min(state.attractors.length, Math.max(12, Math.floor(state.attractors.length * 0.62)));
  return (claimed >= need && state.tips.length === 0) || state.step >= 480;
}

function reseedFreeTips(state: FreeSpaceGrowth) {
  let open = 0;
  for (let i = 0; i < state.claimed.length; i += 1) if (!state.claimed[i]) open += 1;
  if (open === 0) return;
  /** Start new tips from ends of existing paths, or from unclaimed attractors. */
  const starts: FreePoint[] = [];
  for (const path of state.paths) {
    if (path.points.length < 6) continue;
    const last = path.points.length - 3;
    starts.push({ x: path.points[last], y: path.points[last + 1], z: path.points[last + 2] });
  }
  for (let i = 0; i < state.attractors.length && starts.length < 24; i += 1) {
    if (state.claimed[i]) continue;
    starts.push(state.attractors[i]);
  }
  for (const start of starts) {
    if (state.tips.length >= MAX_TIPS) break;
    const target = nearestOpen(start, state.attractors, state.claimed);
    if (target < 0) continue;
    const head = direction(start, state.attractors[target]);
    const path = state.paths.length;
    state.paths.push({ points: [start.x, start.y, start.z], radius: 7 });
    state.tips.push({
      x: start.x,
      y: start.y,
      z: start.z,
      hx: head.x,
      hy: head.y,
      hz: head.z,
      target,
      generation: 1,
      age: 0,
      life: 200,
      alive: true,
      path,
    });
  }
}

/**
 * Local free-space membrane between nearby exposed exteriors.
 * Built in fixed-cell tiles so the grid never inflates into huge faces.
 * Solid interiors are carved; growth stays attached to cluster exterior deposits.
 */
export function buildOrganismMembrane(
  growth: GrowthState,
  free: FreeSpaceGrowth,
  occ: SolidOccupancy | null,
): OrganismMembrane | null {
  const { surface, covered, coveredAt, deposit, span, step } = growth;
  const solids: number[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if ((span[face] ?? 1) >= SOLID_SUPPORT_SPAN) continue;
    if (!covered[face] && (deposit[face] ?? 0) < 0.08) continue;
    solids.push(face);
  }
  const paths = free.paths
    .map((path) => ({
      points: clipPathToNeighborhood(path.points, surface, solids, occ),
      radius: Math.min(BODY_R, path.radius),
    }))
    .filter((path) => path.points.length >= 6);
  const bridges = localExteriorBridges(surface, solids, occ);
  if (solids.length < 2 && paths.length === 0 && bridges.length === 0) return null;

  /** Anchor samples only — domain hugs the organism, not the empty site AABB. */
  const anchors: FreePoint[] = [];
  const solidStride = Math.max(1, Math.floor(solids.length / 1800));
  for (let index = 0; index < solids.length; index += solidStride) {
    const face = solids[index];
    anchors.push({
      x: surface.centers[face * 3],
      y: surface.centers[face * 3 + 1],
      z: surface.centers[face * 3 + 2],
    });
  }
  for (const path of paths) {
    for (let i = 0; i < path.points.length; i += 9) {
      anchors.push({ x: path.points[i], y: path.points[i + 1], z: path.points[i + 2] });
    }
  }
  for (const bridge of bridges) {
    anchors.push(bridge.a, bridge.b, bridge.mid);
  }
  if (anchors.length < 2) return null;

  const tiles = tileAnchors(anchors, 56);
  const parts: Array<{ positions: Float32Array; indices: Uint32Array }> = [];
  for (const tile of tiles) {
    const built = buildMembraneTile(tile, surface, solids, covered, coveredAt, deposit, step, paths, bridges, free, occ);
    if (built) parts.push(built);
  }
  if (parts.length === 0) return null;

  const merged = mergeMeshes(parts);
  if (merged.positions.length < 9) return null;
  /** Gentle fair only — heavy fairing was stretching short bridges into sheets. */
  fair(merged.positions, merged.indices, 3, 0.22);
  cullLongEdges(merged, MAX_EDGE_FT);
  pruneDetached(merged, surface, solids, paths, MAX_DETACH_FT);
  if (merged.positions.length < 9 || merged.indices.length < 3) return null;
  const normals = computeNormals(merged.positions, merged.indices);
  const cover = paintCover(merged.positions, surface, solids, covered, deposit, coveredAt, step, free);
  return { positions: merged.positions, normals, indices: merged.indices, cover };
}

function buildMembraneTile(
  tile: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number; points: FreePoint[] },
  surface: ExteriorSurface,
  solids: number[],
  covered: Uint8Array,
  coveredAt: Int32Array,
  deposit: Float32Array,
  step: number,
  paths: Array<{ points: number[]; radius: number }>,
  bridges: Array<{ a: FreePoint; b: FreePoint; mid: FreePoint }>,
  free: FreeSpaceGrowth,
  occ: SolidOccupancy | null,
) {
  const minX = tile.minX - PAD;
  const minY = tile.minY - PAD;
  const minZ = tile.minZ - PAD;
  const maxX = tile.maxX + PAD;
  const maxY = tile.maxY + PAD;
  const maxZ = tile.maxZ + PAD;
  /** Fixed cell — never stretch to fill the tile with fewer voxels. */
  const cell = CELL;
  let sx = Math.ceil((maxX - minX) / cell);
  let sy = Math.ceil((maxY - minY) / cell);
  let sz = Math.ceil((maxZ - minZ) / cell);
  if (sx > CAP || sy > CAP || sz > CAP) {
    /** Skip oversized tiles rather than inflate cells into huge faces. */
    return null;
  }
  sx = Math.max(8, sx);
  sy = Math.max(8, sy);
  sz = Math.max(8, sz);
  const ox = minX;
  const oy = minY;
  const oz = minZ;
  const cellX = cell;
  const cellY = cell;
  const cellZ = cell;

  const field = new Float32Array(sx * sy * sz);
  field.fill(-1.4);
  const permission = new Float32Array(sx * sy * sz);
  const bodyR = BODY_R;

  /** 1. Flush surface deposits inside this tile — membrane integrates with cluster exterior. */
  for (const face of solids) {
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) continue;
    const strength = faceStrength(covered[face], deposit[face] ?? 0, coveredAt[face], step);
    if (strength < 0.05) continue;
    const nx = surface.normals[face * 3];
    const ny = surface.normals[face * 3 + 1];
    const nz = surface.normals[face * 3 + 2];
    const radius = 2.2 + 1.8 * strength;
    stampSoft(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x + nx * 0.35, y + ny * 0.35, z + nz * 0.35, radius);
    stampScalar(permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x + nx * 0.7, y + ny * 0.7, z + nz * 0.7, 8.5, 1);
  }

  /** 2. Local free-space paths — denser stamps so the membrane reads continuous, not dotted. */
  for (const path of paths) {
    const r = Math.min(bodyR, Math.max(5.2, path.radius * 0.85));
    const pts = path.points;
    const stride = Math.max(3, Math.floor(pts.length / 3 / 64)) * 3;
    for (let i = 0; i < pts.length; i += stride) {
      const x = pts[i];
      const y = pts[i + 1];
      const z = pts[i + 2];
      if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) continue;
      if (occ && sampleOcc(occ, x, y, z) > 0.4) continue;
      if (!nearAttachment(x, y, z, surface, solids, paths, 16)) continue;
      const age = Math.min(1, free.step / 140);
      const rr = r * (0.7 + 0.3 * age) * (0.94 + 0.1 * Math.sin(i * 0.08));
      stampSoft(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x, y, z, rr);
      const ang = i * 0.11;
      stampSoft(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x + Math.cos(ang) * rr * 0.35, y + rr * 0.16, z + Math.sin(ang) * rr * 0.35, rr * 0.78);
      stampScalar(permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x, y, z, rr * 2.4, 1);
    }
  }

  /** 3. Nearby exterior bridges — curved local membranes with irregular pocket gaps. */
  for (const bridge of bridges) {
    const { a, b, mid } = bridge;
    if (mid.x < minX || mid.x > maxX || mid.y < minY || mid.y > maxY || mid.z < minZ || mid.z > maxZ) continue;
    if (occ && sampleOcc(occ, mid.x, mid.y, mid.z) > 0.35) continue;
    const age = Math.min(1, free.step / 160);
    const rr = bodyR * (0.42 + 0.48 * age);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    /** Perpendicular bow so the span curves instead of forming a flat sheet. */
    let px = -dz / len;
    let py = 0.35;
    let pz = dx / len;
    const plen = Math.hypot(px, py, pz) || 1;
    px /= plen;
    py /= plen;
    pz /= plen;
    const bow = Math.min(4.5, len * 0.22);
    for (let s = 0; s <= 5; s += 1) {
      const t = s / 5;
      const arch = Math.sin(t * Math.PI);
      const x = a.x * (1 - t) + b.x * t + px * bow * arch;
      const y = a.y * (1 - t) + b.y * t + py * bow * arch;
      const z = a.z * (1 - t) + b.z * t + pz * bow * arch;
      if (occ && sampleOcc(occ, x, y, z) > 0.4) continue;
      const local = rr * (0.7 + 0.4 * arch);
      stampSoft(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x, y, z, local);
      stampScalar(permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x, y, z, local * 1.9, 1);
    }
  }

  fuseLocalPaths(paths, field, permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, bodyR, occ, minX, minY, minZ, maxX, maxY, maxZ);

  if (occ) {
    for (let iz = 0; iz < sz; iz += 1) {
      for (let iy = 0; iy < sy; iy += 1) {
        for (let ix = 0; ix < sx; ix += 1) {
          const at = ix + sx * (iy + sy * iz);
          const x = ox + (ix + 0.5) * cellX;
          const y = oy + (iy + 0.5) * cellY;
          const z = oz + (iz + 0.5) * cellZ;
          const inside = sampleOcc(occ, x, y, z);
          if (inside > 0.4) {
            permission[at] = 0;
            field[at] = -1.5;
          } else if (inside > 0.18) {
            permission[at] *= 0.25;
          }
        }
      }
    }
  }

  blur(permission, sx, sy, sz, 1);
  const spread = Math.min(5, 2 + Math.floor(free.step / 80));
  dilateInDomain(field, permission, sx, sy, sz, spread);
  blur(field, sx, sy, sz, 2);

  if (occ) {
    for (let iz = 0; iz < sz; iz += 1) {
      for (let iy = 0; iy < sy; iy += 1) {
        for (let ix = 0; ix < sx; ix += 1) {
          const at = ix + sx * (iy + sy * iz);
          const x = ox + (ix + 0.5) * cellX;
          const y = oy + (iy + 0.5) * cellY;
          const z = oz + (iz + 0.5) * cellZ;
          if (sampleOcc(occ, x, y, z) > 0.45) field[at] = -1.5;
        }
      }
    }
  }

  const mesh = march(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, ISO);
  if (mesh.positions.length < 9) return null;
  cullLongEdges(mesh, MAX_EDGE_FT);
  if (mesh.indices.length < 3) return null;
  return mesh;
}

function spawnChild(state: FreeSpaceGrowth, tip: FreeTip, nextTips: FreeTip[]) {
  if (nextTips.length >= MAX_TIPS) return;
  const childTarget = nearestOpen({ x: tip.x, y: tip.y, z: tip.z }, state.attractors, state.claimed);
  if (childTarget < 0) return;
  const childPath = state.paths.length;
  state.paths.push({
    points: [tip.x, tip.y, tip.z],
    radius: tip.generation === 0 ? 8 : 6.5,
  });
  const head = direction({ x: tip.x, y: tip.y, z: tip.z }, state.attractors[childTarget]);
  nextTips.push({
    x: tip.x,
    y: tip.y,
    z: tip.z,
    hx: head.x,
    hy: head.y,
    hz: head.z,
    target: childTarget,
    generation: tip.generation + 1,
    age: 0,
    life: 160,
    alive: true,
    path: childPath,
  });
}

function spawnSideBranch(state: FreeSpaceGrowth, tip: FreeTip, nextTips: FreeTip[]) {
  const sideTarget = nearestOpen({ x: tip.x, y: tip.y, z: tip.z }, state.attractors, state.claimed, tip.target);
  if (sideTarget < 0) return;
  const childPath = state.paths.length;
  state.paths.push({ points: [tip.x, tip.y, tip.z], radius: 6.5 });
  const head = direction({ x: tip.x, y: tip.y, z: tip.z }, state.attractors[sideTarget]);
  nextTips.push({
    x: tip.x,
    y: tip.y,
    z: tip.z,
    hx: head.x,
    hy: head.y,
    hz: head.z,
    target: sideTarget,
    generation: tip.generation + 1,
    age: 0,
    life: 140,
    alive: true,
    path: childPath,
  });
}

function faceStrength(covered: number, deposit: number, born: number, step: number) {
  const age = born >= 0 ? step - born : 0;
  const body = Math.min(1, Math.max(covered ? 0.55 : 0, deposit / 2.2));
  const tip = age <= 12 ? (1 - age / 13) * 0.3 : 0;
  return Math.min(1, body + tip);
}

function clipPathToNeighborhood(
  points: number[],
  surface: ExteriorSurface,
  solids: number[],
  occ: SolidOccupancy | null,
) {
  const cell = 10;
  const buckets = new Map<string, number[]>();
  for (const face of solids) {
    const key = `${Math.floor(surface.centers[face * 3] / cell)}:${Math.floor(surface.centers[face * 3 + 1] / cell)}:${Math.floor(surface.centers[face * 3 + 2] / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    if (list.length < 20) list.push(face);
  }
  const out: number[] = [];
  const maxD2 = 16 * 16;
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i];
    const y = points[i + 1];
    const z = points[i + 2];
    if (occ && sampleOcc(occ, x, y, z) > 0.45) continue;
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    let near = false;
    for (let oz = -1; oz <= 1 && !near; oz += 1) {
      for (let oy = -1; oy <= 1 && !near; oy += 1) {
        for (let ox = -1; ox <= 1 && !near; ox += 1) {
          const list = buckets.get(`${ix + ox}:${iy + oy}:${iz + oz}`);
          if (!list) continue;
          for (const face of list) {
            const dx = surface.centers[face * 3] - x;
            const dy = surface.centers[face * 3 + 1] - y;
            const dz = surface.centers[face * 3 + 2] - z;
            if (dx * dx + dy * dy + dz * dz <= maxD2) {
              near = true;
              break;
            }
          }
        }
      }
    }
    if (!near) continue;
    out.push(x, y, z);
  }
  return out;
}

function nearAttachment(
  x: number,
  y: number,
  z: number,
  surface: ExteriorSurface,
  solids: number[],
  paths: Array<{ points: number[] }>,
  maxDist: number,
) {
  const maxD2 = maxDist * maxDist;
  const stride = Math.max(1, Math.floor(solids.length / 800));
  for (let index = 0; index < solids.length; index += stride) {
    const face = solids[index];
    const dx = surface.centers[face * 3] - x;
    const dy = surface.centers[face * 3 + 1] - y;
    const dz = surface.centers[face * 3 + 2] - z;
    if (dx * dx + dy * dy + dz * dz <= maxD2) return true;
  }
  for (const path of paths) {
    for (let i = 0; i < path.points.length; i += 9) {
      const dx = path.points[i] - x;
      const dy = path.points[i + 1] - y;
      const dz = path.points[i + 2] - z;
      if (dx * dx + dy * dy + dz * dz <= maxD2) return true;
    }
  }
  return false;
}

function localExteriorBridges(
  surface: ExteriorSurface,
  solids: number[],
  occ: SolidOccupancy | null,
) {
  const bridges: Array<{ a: FreePoint; b: FreePoint; mid: FreePoint }> = [];
  const cell = 12;
  const buckets = new Map<string, number[]>();
  for (const face of solids) {
    const key = `${Math.floor(surface.centers[face * 3] / cell)}:${Math.floor(surface.centers[face * 3 + 1] / cell)}:${Math.floor(surface.centers[face * 3 + 2] / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    if (list.length < 24) list.push(face);
  }
  const seen = new Set<string>();
  const used = new Uint8Array(surface.faceCount);
  /** Subsample so bridges stay sparse enough for organic pockets. */
  const faceStride = Math.max(1, Math.floor(solids.length / 420));
  for (let index = 0; index < solids.length; index += faceStride) {
    const face = solids[index];
    if (used[face]) continue;
    const ax = surface.centers[face * 3];
    const ay = surface.centers[face * 3 + 1];
    const az = surface.centers[face * 3 + 2];
    const anx = surface.normals[face * 3];
    const any = surface.normals[face * 3 + 1];
    const anz = surface.normals[face * 3 + 2];
    const ix = Math.floor(ax / cell);
    const iy = Math.floor(ay / cell);
    const iz = Math.floor(az / cell);
    let best = -1;
    let bestD = MAX_BRIDGE_FT;
    for (let oz = -1; oz <= 1; oz += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const list = buckets.get(`${ix + ox}:${iy + oy}:${iz + oz}`);
          if (!list) continue;
          for (const other of list) {
            if (other === face || used[other]) continue;
            const bx = surface.centers[other * 3];
            const by = surface.centers[other * 3 + 1];
            const bz = surface.centers[other * 3 + 2];
            const d = Math.hypot(bx - ax, by - ay, bz - az);
            if (d < 5 || d >= bestD) continue;
            const bnx = surface.normals[other * 3];
            const bny = surface.normals[other * 3 + 1];
            const bnz = surface.normals[other * 3 + 2];
            /** Must face across a gap — reject coplanar / same-wall pairs that make flat sheets. */
            const toward = ((bx - ax) * anx + (by - ay) * any + (bz - az) * anz) / d;
            const towardB = ((ax - bx) * bnx + (ay - by) * bny + (az - bz) * bnz) / d;
            if (toward < 0.2 || towardB < 0.2) continue;
            if (anx * bnx + any * bny + anz * bnz > 0.55) continue;
            bestD = d;
            best = other;
          }
        }
      }
    }
    if (best < 0) continue;
    /** Irregular keep/skip — leaves large organic pockets between spans. */
    if (hash(face, best, 3) < 0.38) continue;
    const key = face < best ? `${face}:${best}` : `${best}:${face}`;
    if (seen.has(key)) continue;
    seen.add(key);
    used[face] = 1;
    used[best] = 1;
    const bx = surface.centers[best * 3];
    const by = surface.centers[best * 3 + 1];
    const bz = surface.centers[best * 3 + 2];
    const mid = { x: (ax + bx) * 0.5, y: (ay + by) * 0.5, z: (az + bz) * 0.5 };
    if (occ && sampleOcc(occ, mid.x, mid.y, mid.z) > 0.35) continue;
    const a = {
      x: ax + surface.normals[face * 3] * 1.1,
      y: ay + surface.normals[face * 3 + 1] * 1.1,
      z: az + surface.normals[face * 3 + 2] * 1.1,
    };
    const b = {
      x: bx + surface.normals[best * 3] * 1.1,
      y: by + surface.normals[best * 3 + 1] * 1.1,
      z: bz + surface.normals[best * 3 + 2] * 1.1,
    };
    bridges.push({ a, b, mid: { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, z: (a.z + b.z) * 0.5 } });
    if (bridges.length >= 280) break;
  }
  return bridges;
}

function tileAnchors(anchors: FreePoint[], size: number) {
  const buckets = new Map<string, FreePoint[]>();
  for (const point of anchors) {
    const key = `${Math.floor(point.x / size)}:${Math.floor(point.y / size)}:${Math.floor(point.z / size)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(point);
  }
  const tiles: Array<{ minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number; points: FreePoint[] }> = [];
  for (const points of buckets.values()) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const p of points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      minZ = Math.min(minZ, p.z);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
      maxZ = Math.max(maxZ, p.z);
    }
    tiles.push({ minX, minY, minZ, maxX, maxY, maxZ, points });
  }
  return tiles;
}

function fuseLocalPaths(
  paths: Array<{ points: number[]; radius: number }>,
  field: Float32Array,
  permission: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cellX: number,
  cellY: number,
  cellZ: number,
  bodyR: number,
  occ: SolidOccupancy | null,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
) {
  const samples: Array<FreePoint & { path: number }> = [];
  for (let pathIndex = 0; pathIndex < paths.length; pathIndex += 1) {
    const path = paths[pathIndex];
    const stride = Math.max(3, Math.floor(path.points.length / 3 / 8)) * 3;
    for (let i = 0; i < path.points.length; i += stride) {
      const x = path.points[i];
      const y = path.points[i + 1];
      const z = path.points[i + 2];
      if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) continue;
      samples.push({ x, y, z, path: pathIndex });
    }
  }
  const limit = Math.min(samples.length, 180);
  for (let i = 0; i < limit; i += 1) {
    const a = samples[i];
    let best = -1;
    let bestD = Math.min(MAX_BRIDGE_FT, bodyR * 2.8);
    for (let j = i + 1; j < limit; j += 1) {
      const b = samples[j];
      if (a.path === b.path) continue;
      const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      if (d < 3.5 || d > bestD) continue;
      bestD = d;
      best = j;
    }
    if (best < 0) continue;
    const b = samples[best];
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    if (occ && sampleOcc(occ, mx, my, mz) > 0.4) continue;
    const midR = bodyR * 0.85;
    stampSoft(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, mx, my, mz, midR);
    stampSoft(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, a.x * 0.67 + b.x * 0.33, a.y * 0.67 + b.y * 0.33, a.z * 0.67 + b.z * 0.33, midR * 0.9);
    stampSoft(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, a.x * 0.33 + b.x * 0.67, a.y * 0.33 + b.y * 0.67, a.z * 0.33 + b.z * 0.67, midR * 0.9);
    stampScalar(permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, mx, my, mz, midR * 2.0, 1);
  }
}

function mergeMeshes(parts: Array<{ positions: Float32Array; indices: Uint32Array }>) {
  let vertCount = 0;
  let indexCount = 0;
  for (const part of parts) {
    vertCount += part.positions.length / 3;
    indexCount += part.indices.length;
  }
  const positions = new Float32Array(vertCount * 3);
  const indices = new Uint32Array(indexCount);
  let vAt = 0;
  let iAt = 0;
  let base = 0;
  for (const part of parts) {
    positions.set(part.positions, vAt);
    for (let i = 0; i < part.indices.length; i += 1) indices[iAt + i] = part.indices[i] + base;
    base += part.positions.length / 3;
    vAt += part.positions.length;
    iAt += part.indices.length;
  }
  return { positions, indices };
}

function cullLongEdges(mesh: { positions: Float32Array; indices: Uint32Array }, maxEdge: number) {
  const pos = mesh.positions;
  const src = mesh.indices;
  const kept: number[] = [];
  const max2 = maxEdge * maxEdge;
  for (let i = 0; i < src.length; i += 3) {
    const a = src[i];
    const b = src[i + 1];
    const c = src[i + 2];
    const ab = dist2(pos, a, b);
    const bc = dist2(pos, b, c);
    const ca = dist2(pos, c, a);
    if (ab > max2 || bc > max2 || ca > max2) continue;
    kept.push(a, b, c);
  }
  mesh.indices = Uint32Array.from(kept);
}

function pruneDetached(
  mesh: { positions: Float32Array; indices: Uint32Array },
  surface: ExteriorSurface,
  solids: number[],
  paths: Array<{ points: number[] }>,
  maxDist: number,
) {
  const cell = 12;
  const buckets = new Map<string, FreePoint[]>();
  const push = (x: number, y: number, z: number) => {
    const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}:${Math.floor(z / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    if (list.length < 30) list.push({ x, y, z });
  };
  const stride = Math.max(1, Math.floor(solids.length / 1200));
  for (let index = 0; index < solids.length; index += stride) {
    const face = solids[index];
    push(surface.centers[face * 3], surface.centers[face * 3 + 1], surface.centers[face * 3 + 2]);
  }
  for (const path of paths) {
    for (let i = 0; i < path.points.length; i += 6) {
      push(path.points[i], path.points[i + 1], path.points[i + 2]);
    }
  }
  const pos = mesh.positions;
  const src = mesh.indices;
  const kept: number[] = [];
  const max2 = maxDist * maxDist;
  const near = (x: number, y: number, z: number) => {
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    for (let oz = -1; oz <= 1; oz += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const list = buckets.get(`${ix + ox}:${iy + oy}:${iz + oz}`);
          if (!list) continue;
          for (const p of list) {
            const dx = p.x - x;
            const dy = p.y - y;
            const dz = p.z - z;
            if (dx * dx + dy * dy + dz * dz <= max2) return true;
          }
        }
      }
    }
    return false;
  };
  for (let i = 0; i < src.length; i += 3) {
    const a = src[i];
    const b = src[i + 1];
    const c = src[i + 2];
    const x = (pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3;
    const y = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1]) / 3;
    const z = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3;
    if (!near(x, y, z)) continue;
    kept.push(a, b, c);
  }
  mesh.indices = Uint32Array.from(kept);
}

function dist2(pos: Float32Array, a: number, b: number) {
  const dx = pos[a * 3] - pos[b * 3];
  const dy = pos[a * 3 + 1] - pos[b * 3 + 1];
  const dz = pos[a * 3 + 2] - pos[b * 3 + 2];
  return dx * dx + dy * dy + dz * dz;
}

function paintCover(
  positions: Float32Array,
  surface: ExteriorSurface,
  solids: number[],
  covered: Uint8Array,
  deposit: Float32Array,
  coveredAt: Int32Array,
  step: number,
  free: FreeSpaceGrowth,
) {
  const count = positions.length / 3;
  const cover = new Float32Array(count);
  const cell = 14;
  const buckets = new Map<string, number[]>();
  for (const face of solids) {
    const key = `${Math.floor(surface.centers[face * 3] / cell)}:${Math.floor(surface.centers[face * 3 + 1] / cell)}:${Math.floor(surface.centers[face * 3 + 2] / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(face);
  }
  const pathProgress = Math.min(1, free.step / 220);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    let best = 0;
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    for (let oz = -1; oz <= 1; oz += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const list = buckets.get(`${ix + ox}:${iy + oy}:${iz + oz}`);
          if (!list) continue;
          for (const face of list) {
            const d = Math.hypot(
              surface.centers[face * 3] - x,
              surface.centers[face * 3 + 1] - y,
              surface.centers[face * 3 + 2] - z,
            );
            if (d > 16) continue;
            const local = faceStrength(covered[face], deposit[face] ?? 0, coveredAt[face], step);
            best = Math.max(best, local * (1 - d / 16));
          }
        }
      }
    }
    cover[vertex] = Math.min(1, Math.max(best, pathProgress * 0.55));
  }
  return cover;
}

function rasterizeSolidShell(
  field: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
  positions: Float32Array,
  indices: Uint32Array,
) {
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const ax = positions[a];
    const ay = positions[a + 1];
    const az = positions[a + 2];
    const bx = positions[b];
    const by = positions[b + 1];
    const bz = positions[b + 2];
    const cx = positions[c];
    const cy = positions[c + 1];
    const cz = positions[c + 2];
    const minX = Math.min(ax, bx, cx);
    const minY = Math.min(ay, by, cy);
    const minZ = Math.min(az, bz, cz);
    const maxX = Math.max(ax, bx, cx);
    const maxY = Math.max(ay, by, cy);
    const maxZ = Math.max(az, bz, cz);
    const i0 = Math.max(0, Math.floor((minX - ox) / cell) - 1);
    const i1 = Math.min(sx - 1, Math.ceil((maxX - ox) / cell) + 1);
    const j0 = Math.max(0, Math.floor((minY - oy) / cell) - 1);
    const j1 = Math.min(sy - 1, Math.ceil((maxY - oy) / cell) + 1);
    const k0 = Math.max(0, Math.floor((minZ - oz) / cell) - 1);
    const k1 = Math.min(sz - 1, Math.ceil((maxZ - oz) / cell) + 1);
    for (let iz = k0; iz <= k1; iz += 1) {
      const z = oz + (iz + 0.5) * cell;
      for (let iy = j0; iy <= j1; iy += 1) {
        const y = oy + (iy + 0.5) * cell;
        for (let ix = i0; ix <= i1; ix += 1) {
          const x = ox + (ix + 0.5) * cell;
          const d = pointTriangleDistance(x, y, z, ax, ay, az, bx, by, bz, cx, cy, cz);
          if (d <= cell * 0.95) field[ix + sx * (iy + sy * iz)] = Math.max(field[ix + sx * (iy + sy * iz)], 1);
        }
      }
    }
  }
}

function fillSolidInterior(field: Float32Array, sx: number, sy: number, sz: number) {
  const exterior = new Uint8Array(field.length);
  const queue: number[] = [];
  const push = (ix: number, iy: number, iz: number) => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= sx || iy >= sy || iz >= sz) return;
    const at = ix + sx * (iy + sy * iz);
    if (exterior[at] || field[at] > 0.5) return;
    exterior[at] = 1;
    queue.push(at);
  };
  for (let iy = 0; iy < sy; iy += 1) {
    for (let ix = 0; ix < sx; ix += 1) {
      push(ix, iy, 0);
      push(ix, iy, sz - 1);
    }
  }
  for (let iz = 0; iz < sz; iz += 1) {
    for (let ix = 0; ix < sx; ix += 1) {
      push(ix, 0, iz);
      push(ix, sy - 1, iz);
    }
    for (let iy = 0; iy < sy; iy += 1) {
      push(0, iy, iz);
      push(sx - 1, iy, iz);
    }
  }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head];
    const ix = at % sx;
    const iy = Math.floor(at / sx) % sy;
    const iz = Math.floor(at / (sx * sy));
    push(ix + 1, iy, iz);
    push(ix - 1, iy, iz);
    push(ix, iy + 1, iz);
    push(ix, iy - 1, iz);
    push(ix, iy, iz + 1);
    push(ix, iy, iz - 1);
  }
  for (let i = 0; i < field.length; i += 1) {
    if (!exterior[i]) field[i] = Math.max(field[i], 1);
  }
}

function sampleOcc(occ: SolidOccupancy, x: number, y: number, z: number) {
  const ix = Math.floor((x - occ.ox) / occ.cell);
  const iy = Math.floor((y - occ.oy) / occ.cell);
  const iz = Math.floor((z - occ.oz) / occ.cell);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= occ.sx || iy >= occ.sy || iz >= occ.sz) return 0;
  return occ.field[ix + occ.sx * (iy + occ.sy * iz)];
}

function occGradient(occ: SolidOccupancy, x: number, y: number, z: number) {
  const e = occ.cell;
  const gx = sampleOcc(occ, x - e, y, z) - sampleOcc(occ, x + e, y, z);
  const gy = sampleOcc(occ, x, y - e, z) - sampleOcc(occ, x, y + e, z);
  const gz = sampleOcc(occ, x, y, z - e) - sampleOcc(occ, x, y, z + e);
  const len = Math.hypot(gx, gy, gz) || 1;
  return { x: gx / len, y: gy / len, z: gz / len };
}

function nearestOpen(
  from: FreePoint,
  attractors: readonly FreePoint[],
  claimed: Uint8Array,
  skip = -1,
) {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < attractors.length; i += 1) {
    if (claimed[i] || i === skip) continue;
    const d = Math.hypot(attractors[i].x - from.x, attractors[i].y - from.y, attractors[i].z - from.z);
    if (d < MIN_HOP_FT || d > MAX_HOP_FT) continue;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function nearestAny(
  from: FreePoint,
  attractors: readonly FreePoint[],
  claimed: Uint8Array,
  maxDist: number,
) {
  let best = -1;
  let bestD = maxDist;
  for (let i = 0; i < attractors.length; i += 1) {
    if (claimed[i]) continue;
    const d = Math.hypot(attractors[i].x - from.x, attractors[i].y - from.y, attractors[i].z - from.z);
    if (d < 1.5 || d > bestD) continue;
    bestD = d;
    best = i;
  }
  return best;
}

function direction(from: FreePoint, to: FreePoint) {
  const x = to.x - from.x;
  const y = to.y - from.y;
  const z = to.z - from.z;
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

function normalizeInPlace(v: { hx?: number; hy?: number; hz?: number; x?: number; y?: number; z?: number }) {
  if ("hx" in v && v.hx != null && v.hy != null && v.hz != null) {
    const len = Math.hypot(v.hx, v.hy, v.hz) || 1;
    v.hx /= len;
    v.hy /= len;
    v.hz /= len;
    return;
  }
  if (v.x != null && v.y != null && v.z != null) {
    const len = Math.hypot(v.x, v.y, v.z) || 1;
    v.x /= len;
    v.y /= len;
    v.z /= len;
  }
}

function hash(a: number, b: number, c: number) {
  const n = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return n - Math.floor(n);
}

function stampSoft(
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
  const reach = radius * 1.4 + Math.max(cellX, cellY, cellZ);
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
        if (d > radius * 1.4) continue;
        const t = 1 - d / (radius * 1.4);
        const value = radius * t * t * (3 - 2 * t);
        const at = ix + sx * (iy + sy * iz);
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
          if ((domain[at] ?? 0) < 0.16) {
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
                best = Math.max(best, field[xx + sx * (yy + sy * zz)] - 0.12 * Math.hypot(dx, dy, dz));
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
    const key = `${Math.round(x * 30) / 30}:${Math.round(y * 30) / 30}:${Math.round(z * 30) / 30}`;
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
      if (end <= start) {
        next[vertex * 3] = positions[vertex * 3];
        next[vertex * 3 + 1] = positions[vertex * 3 + 1];
        next[vertex * 3 + 2] = positions[vertex * 3 + 2];
        continue;
      }
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let slot = start; slot < end; slot += 1) {
        const other = neighbors[slot];
        sx += positions[other * 3];
        sy += positions[other * 3 + 1];
        sz += positions[other * 3 + 2];
      }
      const inv = 1 / ((end - start) || 1);
      next[vertex * 3] = positions[vertex * 3] * (1 - blend) + sx * inv * blend;
      next[vertex * 3 + 1] = positions[vertex * 3 + 1] * (1 - blend) + sy * inv * blend;
      next[vertex * 3 + 2] = positions[vertex * 3 + 2] * (1 - blend) + sz * inv * blend;
    }
    positions.set(next);
  }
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

function pointTriangleDistance(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
) {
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
  if (d1 <= 0 && d2 <= 0) return Math.hypot(apx, apy, apz);
  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return Math.hypot(bpx, bpy, bpz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3 || 1);
    return Math.hypot(apx - abx * v, apy - aby * v, apz - abz * v);
  }
  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return Math.hypot(cpx, cpy, cpz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6 || 1);
    return Math.hypot(apx - acx * w, apy - acy * w, apz - acz * w);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6) || 1);
    return Math.hypot(bpx + (cx - bx) * w, bpy + (cy - by) * w, bpz + (cz - bz) * w);
  }
  const denom = 1 / (va + vb + vc || 1);
  const v = vb * denom;
  const w = vc * denom;
  return Math.hypot(apx - abx * v - acx * w, apy - aby * v - acy * w, apz - abz * v - acz * w);
}
