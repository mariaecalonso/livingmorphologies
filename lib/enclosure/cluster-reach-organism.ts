/**
 * BACKUP — superseded by `primary-exterior-organism.ts`.
 * Kept for recovery only. Do not wire this into the Enclosure page.
 *
 * Former void-free free-space reach / soft-body experiment.
 */

export type ReachPoint = { x: number; y: number; z: number };

export type ReachTip = {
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

export type ReachOrganism = {
  tips: ReachTip[];
  paths: Array<{ points: number[]; radius: number }>;
  claimed: Uint8Array;
  step: number;
};

const STEP = 2.1;
const STAND_OFF = 5.5;
const MAX_TIPS = 96;

const CELL = 2.2;
const PAD = 20;
const CAP = 96;
const ISO = 0.45;

/** Start lobby lobes that reach outward toward the nearest clusters. */
export function createReachOrganism(seeds: readonly ReachPoint[], attractors: readonly ReachPoint[]): ReachOrganism {
  const claimed = new Uint8Array(attractors.length);
  const paths: Array<{ points: number[]; radius: number }> = [];
  const tips: ReachTip[] = [];
  seeds.forEach((seed, index) => {
    const target = nearestOpen(seed, attractors, claimed);
    const heading = target >= 0
      ? direction(seed, attractors[target])
      : { x: 0, y: 1, z: index === 0 ? 1 : index === 1 ? -1 : 0 };
    const path = paths.length;
    paths.push({
      points: [seed.x, seed.y, seed.z],
      radius: 14,
    });
    tips.push({
      x: seed.x,
      y: seed.y,
      z: seed.z,
      hx: heading.x,
      hy: heading.y,
      hz: heading.z,
      target,
      generation: 0,
      age: 0,
      life: 280,
      alive: true,
      path,
    });
  });
  return { tips, paths, claimed, step: 0 };
}

export function stepReachOrganism(state: ReachOrganism, attractors: readonly ReachPoint[]) {
  if (attractors.length === 0) return;
  state.step += 1;
  const nextTips: ReachTip[] = [];
  for (const tip of state.tips) {
    if (!tip.alive || tip.age >= tip.life) continue;
    if (tip.target < 0 || tip.target >= attractors.length || state.claimed[tip.target]) {
      tip.target = nearestOpen({ x: tip.x, y: tip.y, z: tip.z }, attractors, state.claimed);
      if (tip.target < 0) {
        tip.alive = false;
        continue;
      }
    }
    const goal = attractors[tip.target];
    const toGoal = direction({ x: tip.x, y: tip.y, z: tip.z }, goal);
    /** Soft curve toward the cluster — fluid, not jagged. */
    const wander = 0.1;
    tip.hx = tip.hx * 0.82 + toGoal.x * 0.18 + (hash(state.step, tip.path, 1) - 0.5) * wander;
    tip.hy = tip.hy * 0.82 + toGoal.y * 0.18 + (hash(state.step, tip.path, 2) - 0.5) * wander * 0.45;
    tip.hz = tip.hz * 0.82 + toGoal.z * 0.18 + (hash(state.step, tip.path, 3) - 0.5) * wander;
    normalizeInPlace(tip);

    tip.x += tip.hx * STEP;
    tip.y += tip.hy * STEP;
    tip.z += tip.hz * STEP;
    tip.age += 1;

    const path = state.paths[tip.path];
    path.points.push(tip.x, tip.y, tip.z);

    const dist = Math.hypot(goal.x - tip.x, goal.y - tip.y, goal.z - tip.z);
    /** Stop short of the cluster surface — reach toward it, do not coat it. */
    if (dist <= STAND_OFF) {
      state.claimed[tip.target] = 1;
      tip.alive = false;
      nextTips.push(tip);
      if (nextTips.length < MAX_TIPS) {
        const childTarget = nearestOpen({ x: tip.x, y: tip.y, z: tip.z }, attractors, state.claimed);
        if (childTarget >= 0) {
          const childPath = state.paths.length;
          state.paths.push({
            points: [tip.x, tip.y, tip.z],
            radius: tip.generation === 0 ? 12.5 : 10.5,
          });
          const head = direction({ x: tip.x, y: tip.y, z: tip.z }, attractors[childTarget]);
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
            life: 200,
            alive: true,
            path: childPath,
          });
        }
      }
      continue;
    }

    nextTips.push(tip);
    if (
      nextTips.length < MAX_TIPS
      && tip.generation < 3
      &&       tip.age > 10
      && tip.age % 12 === 0
      && hash(state.step, tip.path, 9) > 0.5
    ) {
      const sideTarget = nearestOpen({ x: tip.x, y: tip.y, z: tip.z }, attractors, state.claimed, tip.target);
      if (sideTarget >= 0) {
        const childPath = state.paths.length;
        state.paths.push({ points: [tip.x, tip.y, tip.z], radius: 11 });
        const head = direction({ x: tip.x, y: tip.y, z: tip.z }, attractors[sideTarget]);
        const side = cross(tip, head);
        nextTips.push({
          x: tip.x,
          y: tip.y,
          z: tip.z,
          hx: head.x * 0.78 + side.x * 0.22,
          hy: head.y * 0.78 + side.y * 0.22,
          hz: head.z * 0.78 + side.z * 0.22,
          target: sideTarget,
          generation: tip.generation + 1,
          age: 0,
          life: 160,
          alive: true,
          path: childPath,
        });
      }
    }
  }
  state.tips = nextTips.filter((tip) => tip.alive).slice(0, MAX_TIPS);
}

/**
 * One soft organic body: soft metaballs merge along the reach, then heavy
 * blur / dilate / fair so the isosurface reads fluid — not a lattice or tube tree.
 */
export function buildReachMesh(state: ReachOrganism) {
  const paths = state.paths.filter((path) => path.points.length >= 3);
  if (paths.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const path of paths) {
    for (let i = 0; i < path.points.length; i += 3) {
      const x = path.points[i];
      const y = path.points[i + 1];
      const z = path.points[i + 2];
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);
    }
  }
  if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite)) return null;

  const sx = Math.min(CAP, Math.max(12, Math.ceil((maxX - minX + PAD * 2) / CELL)));
  const sy = Math.min(Math.ceil(CAP * 0.75), Math.max(10, Math.ceil((maxY - minY + PAD * 2) / CELL)));
  const sz = Math.min(CAP, Math.max(12, Math.ceil((maxZ - minZ + PAD * 2) / CELL)));
  const ox = minX - PAD;
  const oy = minY - PAD;
  const oz = minZ - PAD;
  const cellX = Math.max(CELL * 0.55, (maxX - minX + PAD * 2) / sx);
  const cellY = Math.max(CELL * 0.55, (maxY - minY + PAD * 2) / sy);
  const cellZ = Math.max(CELL * 0.55, (maxZ - minZ + PAD * 2) / sz);

  const field = new Float32Array(sx * sy * sz);
  field.fill(-1.8);
  const permission = new Float32Array(sx * sy * sz);
  const cell = Math.max(cellX, cellY, cellZ);
  const siteSpan = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 80;
  /** Large soft lobes that melt together into one fluid body. */
  const bodyR = Math.max(24, cell * 3.2, Math.min(40, siteSpan * 0.08));

  for (const path of paths) {
    const r = Math.max(bodyR, path.radius * 1.5);
    const pts = path.points;
    for (let i = 0; i < pts.length; i += 3) {
      const x = pts[i];
      const y = pts[i + 1];
      const z = pts[i + 2];
      const swell = 0.9 + 0.18 * Math.sin(i * 0.06 + state.step * 0.015);
      const rr = r * swell;
      stampSoftBall(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x, y, z, rr);
      /** Lateral / vertical soft lobes — plump membrane body, not a sausage. */
      const side = rr * 0.55;
      const lift = rr * 0.4;
      const ang = i * 0.09 + path.radius;
      const sxo = Math.cos(ang) * side;
      const szo = Math.sin(ang) * side;
      stampSoftBall(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x + sxo, y + lift * 0.35, z + szo, rr * 0.78);
      stampSoftBall(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x - sxo * 0.85, y - lift * 0.2, z - szo * 0.85, rr * 0.72);
      stampSoftBall(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x, y + lift, z, rr * 0.7);
      stampScalar(permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, x, y, z, rr * 3.2, 1);
    }
  }

  /** Fill the interior between branches so the organism is one soft mass. */
  fillOrganismBelly(paths, field, permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, bodyR);
  fuseNearby(paths, field, permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, bodyR);

  blur(permission, sx, sy, sz, 2);
  const spread = Math.min(14, 7 + Math.floor(state.step / 28) + Math.min(5, Math.floor(paths.length / 6)));
  dilateInDomain(field, permission, sx, sy, sz, spread);
  blur(field, sx, sy, sz, 6);

  const mesh = march(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, ISO);
  if (mesh.positions.length < 9) return null;
  /** Extra fairing passes — erase the voxel stair-steps into a fluid skin. */
  fair(mesh.positions, mesh.indices, 22, 0.72);
  const normals = computeNormals(mesh.positions, mesh.indices);
  return { positions: mesh.positions, normals, indices: mesh.indices };
}

export function reachFinished(state: ReachOrganism, attractorCount: number) {
  if (attractorCount === 0) return true;
  let claimed = 0;
  for (let i = 0; i < state.claimed.length; i += 1) if (state.claimed[i]) claimed += 1;
  return (claimed >= Math.min(attractorCount, Math.max(3, Math.floor(attractorCount * 0.85))) && state.tips.length === 0)
    || state.step >= 420;
}

/** One attractor per solid body — the organism reaches the clusters, not every face. */
export function attractorsFromSolids(
  solids: Array<{ positions: Float32Array }>,
): ReachPoint[] {
  const out: ReachPoint[] = [];
  for (const solid of solids) {
    const positions = solid.positions;
    if (positions.length < 9) continue;
    let x = 0;
    let y = 0;
    let z = 0;
    const count = positions.length / 3;
    for (let i = 0; i < positions.length; i += 3) {
      x += positions[i];
      y += positions[i + 1];
      z += positions[i + 2];
    }
    out.push({ x: x / count, y: y / count, z: z / count });
  }
  return out;
}

/** Soft mass between path samples — the body of the organism, not just the veins. */
function fillOrganismBelly(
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
) {
  const samples: Array<{ x: number; y: number; z: number }> = [];
  for (const path of paths) {
    const stride = Math.max(3, Math.floor(path.points.length / 3 / 10)) * 3;
    for (let i = 0; i < path.points.length; i += stride) {
      samples.push({ x: path.points[i], y: path.points[i + 1], z: path.points[i + 2] });
    }
  }
  if (samples.length < 2) return;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const s of samples) {
    cx += s.x;
    cy += s.y;
    cz += s.z;
  }
  cx /= samples.length;
  cy /= samples.length;
  cz /= samples.length;
  /** Soft core at the organism center. */
  stampSoftBall(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, cx, cy, cz, bodyR * 1.35);
  stampScalar(permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, cx, cy, cz, bodyR * 3.5, 1);
  for (const s of samples) {
    const mx = (s.x + cx) * 0.5;
    const my = (s.y + cy) * 0.5;
    const mz = (s.z + cz) * 0.5;
    stampSoftBall(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, mx, my, mz, bodyR * 1.05);
    stampSoftBall(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, s.x * 0.25 + cx * 0.75, s.y * 0.25 + cy * 0.75, s.z * 0.25 + cz * 0.75, bodyR * 0.95);
    stampScalar(permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, mx, my, mz, bodyR * 2.8, 1);
  }
}

/** Soft bridges so separate lobes melt into one organism. */
function fuseNearby(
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
) {
  const samples: Array<{ x: number; y: number; z: number; path: number }> = [];
  for (let pathIndex = 0; pathIndex < paths.length; pathIndex += 1) {
    const path = paths[pathIndex];
    const stride = Math.max(3, Math.floor(path.points.length / 3 / 6)) * 3;
    for (let i = 0; i < path.points.length; i += stride) {
      samples.push({
        x: path.points[i],
        y: path.points[i + 1],
        z: path.points[i + 2],
        path: pathIndex,
      });
    }
  }
  const limit = Math.min(samples.length, 220);
  for (let i = 0; i < limit; i += 1) {
    const a = samples[i];
    let best = -1;
    let bestD = bodyR * 3.6;
    for (let j = i + 1; j < limit; j += 1) {
      const b = samples[j];
      if (a.path === b.path) continue;
      const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      if (d < bodyR * 0.7 || d > bestD) continue;
      bestD = d;
      best = j;
    }
    if (best < 0) continue;
    const b = samples[best];
    const midR = bodyR * 1.15;
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    stampSoftBall(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, mx, my, mz, midR * 1.25);
    stampSoftBall(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, a.x * 0.67 + b.x * 0.33, a.y * 0.67 + b.y * 0.33, a.z * 0.67 + b.z * 0.33, midR);
    stampSoftBall(field, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, a.x * 0.33 + b.x * 0.67, a.y * 0.33 + b.y * 0.67, a.z * 0.33 + b.z * 0.67, midR);
    stampScalar(permission, sx, sy, sz, ox, oy, oz, cellX, cellY, cellZ, mx, my, mz, midR * 2.6, 1);
  }
}

/** Soft max-blend lobe — neighboring stamps melt into one continuous body. */
function stampSoftBall(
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
  const reach = radius * 1.45 + Math.max(cellX, cellY, cellZ);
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
        if (d > radius * 1.45) continue;
        const t = 1 - d / (radius * 1.45);
        const value = radius * t * t * (3 - 2 * t);
        const at = ix + sx * (iy + sy * iz);
        if (value > field[at]) field[at] = value;
      }
    }
  }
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
        const value = (radius - Math.hypot(x - px, y - py, z - pz)) * amount;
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
  const len = Math.hypot(dx, dy, dz) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const uz = dz / len;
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
        const px = x - ax;
        const py = y - ay;
        const pz = z - az;
        const t = Math.min(len, Math.max(0, px * ux + py * uy + pz * uz));
        const cx = ax + ux * t;
        const cy = ay + uy * t;
        const cz = az + uz * t;
        const value = radius - Math.hypot(x - cx, y - cy, z - cz);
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
          if ((domain[at] ?? 0) < 0.12) {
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

function nearestOpen(
  from: ReachPoint,
  attractors: readonly ReachPoint[],
  claimed: Uint8Array,
  avoid = -1,
) {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < attractors.length; i += 1) {
    if (claimed[i] || i === avoid) continue;
    const a = attractors[i];
    const d = Math.hypot(a.x - from.x, a.y - from.y, a.z - from.z);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function direction(from: ReachPoint, to: ReachPoint) {
  const x = to.x - from.x;
  const y = to.y - from.y;
  const z = to.z - from.z;
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

function normalizeInPlace(tip: ReachTip) {
  const len = Math.hypot(tip.hx, tip.hy, tip.hz) || 1;
  tip.hx /= len;
  tip.hy /= len;
  tip.hz /= len;
}

function cross(a: ReachTip, b: { x: number; y: number; z: number }) {
  const x = a.hy * b.z - a.hz * b.y;
  const y = a.hz * b.x - a.hx * b.z;
  const z = a.hx * b.y - a.hy * b.x;
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

function hash(step: number, path: number, salt: number) {
  const n = Math.sin(step * 12.9898 + path * 78.233 + salt * 37.719) * 43758.5453;
  return n - Math.floor(n);
}
