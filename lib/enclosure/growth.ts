import { enclosureOpenness } from "./program-openness";
import type { ExteriorSurface, GrowthSeed } from "./substrate";
import { surfaceArea } from "./substrate";

const MAX_TIPS = 168;
const SLOTS = 4;

export type GrowthAgent = {
  id: number;
  seed: 0 | 1 | 2;
  face: number;
  prevFace: number;
  prefer: number;
  hx: number;
  hy: number;
  hz: number;
  alive: boolean;
  generation: number;
  age: number;
  life: number;
  /** Active void tube, or -1 while the tip is on a solid. */
  tube: number;
  /** Wider void band, kept in step with the center vein. */
  flankL: number;
  flankR: number;
};

export type VoidTube = {
  radius: number;
  points: number[];
  normals: number[];
};

type TubeSprout = {
  tube: number;
  face: number;
  dir: { x: number; y: number; z: number };
  home: { x: number; y: number; z: number };
  age: number;
  life: number;
  forked: boolean;
};

export type GrowthState = {
  surface: ExteriorSurface;
  seeds: readonly GrowthSeed[];
  covered: Uint8Array;
  lineage: Uint8Array;
  deposit: Float32Array;
  /** Program openness per face, before the roof rule. */
  openness: Float32Array;
  /** Steps from an agent tip. The sheet uses this to keep roof openings near real trails. */
  trail: Int16Array;
  coveredAt: Int32Array;
  agents: GrowthAgent[];
  step: number;
  coveredArea: number;
  totalArea: number;
  stall: number;
  cursor: number;
  pairs: [boolean, boolean, boolean];
  merged: boolean;
  reachableUncovered: number;
  finished: boolean;
  nextId: number;
  /** Display only. 0 sits on a cluster, 1 spans the void. */
  span: Float32Array;
  /** Branch centerlines while the crawl is on the void. */
  tubes: VoidTube[];
  /** Points where a tube can fuse into the same envelope. */
  joinPoints: number[];
  joinOwner: number[];
  joinCells: Map<string, number[]>;
  /** Side branches that lengthen with the crawl instead of appearing whole. */
  sprouts: TubeSprout[];
};

export type GrowthSnapshot = {
  step: number;
  coverage: number;
  coveredArea: number;
  totalArea: number;
  /** Covered share of exterior faces sitting on a cluster solid. */
  solidCoverage: number;
  /** Covered share of exterior faces spanning the habitable void. */
  voidCoverage: number;
  merged: boolean;
  pairs: { publicPrivate: boolean; publicExperimental: boolean; privateExperimental: boolean };
  alive: number;
  reachableUncovered: number;
  finished: boolean;
};

/**
 * Branching surface crawler. Tips stay on the exterior graph.
 * Open programs keep gaps between branches. Closed programs sheath those
 * branches into a sheet. The roof compresses openness on every program.
 */
export function createGrowth(
  surface: ExteriorSurface,
  seeds: readonly GrowthSeed[],
  openness?: Float32Array,
  span?: Float32Array,
): GrowthState {
  if (seeds.length !== 3) throw new Error("Enclosure growth starts from the three lobby seeds.");
  const state: GrowthState = {
    surface,
    seeds,
    covered: new Uint8Array(surface.faceCount),
    lineage: new Uint8Array(surface.faceCount),
    deposit: new Float32Array(surface.faceCount),
    openness: openness && openness.length === surface.faceCount ? openness : new Float32Array(surface.faceCount).fill(0.45),
    trail: new Int16Array(surface.faceCount).fill(9999),
    coveredAt: new Int32Array(surface.faceCount).fill(-1),
    agents: [],
    step: 0,
    coveredArea: 0,
    totalArea: surfaceArea(surface),
    stall: 0,
    cursor: 0,
    pairs: [false, false, false],
    merged: false,
    reachableUncovered: surface.faceCount,
    finished: false,
    nextId: 1,
    span: span && span.length === surface.faceCount ? span : new Float32Array(surface.faceCount),
    tubes: [],
    joinPoints: [],
    joinOwner: [],
    joinCells: new Map(),
    sprouts: [],
  };
  seeds.forEach((seed, index) => {
    const origin = index as 0 | 1 | 2;
    visit(state, seed.face, 1 << origin, 1.4, true);
    const base = seed.face * SLOTS;
    let spawned = 0;
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next < 0) continue;
      const heading = direction(surface, seed.face, next) ?? { x: 0, y: 1, z: 0 };
      state.agents.push(tip(state, origin, next, seed.face, heading, 0, 420));
      spawned += 1;
    }
    if (spawned === 0) {
      state.agents.push(tip(state, origin, seed.face, seed.face, { x: 0, y: 1, z: 0 }, 0, 420));
    }
  });
  refresh(state);
  return state;
}

export function stepGrowth(state: GrowthState): GrowthSnapshot {
  if (state.finished) return snapshot(state);
  state.step += 1;
  const nextAgents: GrowthAgent[] = [];
  let fresh = 0;
  for (const agent of state.agents) {
    if (!agent.alive) continue;
    if (agent.age >= agent.life) continue;
    const choice = chooseStep(state, agent);
    if (!choice) continue;
    if (!state.covered[choice.face]) fresh += 1;
    const open = faceOpen(state, choice.face);
    const closed = 1 - open;
    const rate = (agent.generation === 0 ? 1 : agent.generation === 1 ? 0.72 : 0.42) * (0.62 + 1.25 * closed);
    const reinforce = state.deposit[choice.face] > 0.2 ? 0.35 + 0.7 * closed : 0;
    visit(state, choice.face, 1 << agent.seed, rate + reinforce, true);
    sheath(state, choice.face, agent, rate);
    agent.prevFace = agent.face;
    agent.face = choice.face;
    agent.hx = choice.heading.x;
    agent.hy = choice.heading.y;
    agent.hz = choice.heading.z;
    agent.age += 1;
    recordTube(state, agent);
    nextAgents.push(agent);
    if (nextAgents.length >= MAX_TIPS) continue;
    const child = maybeBranch(state, agent);
    if (child) nextAgents.push(child);
  }
  state.agents = nextAgents.slice(0, MAX_TIPS);
  growSprouts(state);
  const closed = closeSheet(state);
  state.stall = fresh + closed < 8 ? state.stall + 1 : 0;
  /** Refresh / region scans are O(faces) — only every few steps so Play stays smooth. */
  const check = state.step % 6 === 0 || state.step >= 300;
  if (check) refresh(state);
  const regions = check ? regionSpread(state) : null;
  const linked = Boolean(
    regions
    && state.merged
    && state.step > 64
    && regions.closed > 0.9
    && regions.open > 0.5
    && regions.open + 0.08 < regions.closed
    && state.stall >= 6,
  );
  const exhausted = state.agents.length === 0 && state.step > 20 && state.stall >= 4;
  /** Hard cap — finish crawl before polish/tubes can pile memory high enough to crash. */
  if (linked || exhausted || state.step >= 220) state.finished = true;
  return snapshot(state);
}

export function readGrowth(state: GrowthState) {
  return snapshot(state);
}

export function runGrowthToCover(
  surface: ExteriorSurface,
  seeds: readonly GrowthSeed[],
  openness?: Float32Array,
  span?: Float32Array,
) {
  const state = createGrowth(surface, seeds, openness, span);
  const maxSteps = 560;
  let snap = snapshot(state);
  for (let step = 0; step < maxSteps && !state.finished; step += 1) snap = stepGrowth(state);
  return { state, snapshot: snap };
}

/**
 * Jump to a finished crawl so display edits can land on a complete enclosure
 * without replaying generation. Marks every face covered.
 */
export function finishGrowthImmediate(state: GrowthState): GrowthSnapshot {
  if (state.finished) return snapshot(state);
  for (let face = 0; face < state.surface.faceCount; face += 1) {
    if (state.covered[face]) continue;
    const origin = face % 3;
    visit(state, face, 1 << origin, 1, true);
  }
  state.agents = [];
  state.finished = true;
  state.step = Math.max(state.step, 1);
  refresh(state);
  return snapshot(state);
}

function chooseStep(state: GrowthState, agent: GrowthAgent) {
  const { surface } = state;
  const base = agent.face * SLOTS;
  let forward = 0;
  const options: { face: number; align: number; heading: { x: number; y: number; z: number } }[] = [];
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = surface.neighbors[base + slot];
    if (next < 0 || next === agent.prevFace) continue;
    const heading = direction(surface, agent.face, next);
    if (!heading) continue;
    const align = heading.x * agent.hx + heading.y * agent.hy + heading.z * agent.hz;
    if (align > 0.12) forward += 1;
    options.push({ face: next, align, heading });
  }
  let best: { face: number; heading: { x: number; y: number; z: number } } | null = null;
  let bestScore = -Infinity;
  const turning = forward === 0;
  for (const option of options) {
    if (!turning && option.align < 0.05) continue;
    const open = faceOpen(state, option.face);
    let score = option.align * (turning ? 1.35 : 1.7);
    if (!state.covered[option.face] && option.align > -0.05) {
      score += open < 0.3 ? 3.2 : open < 0.62 ? 1.55 : 0.7;
    }
    if ((state.surface.normals[option.face * 3 + 1] ?? 0) > 0.62 && !state.covered[option.face]) score += 0.45;
    const other = state.lineage[option.face] & ~(1 << agent.seed);
    if (other) score += 1.15;
    if (state.deposit[option.face] > 0.15 && state.deposit[option.face] < 2.6 && open > 0.45) score += 0.3;
    if (state.deposit[option.face] > 3.8 && open > 0.55) score -= 0.85;
    score += (hashUnit(state.step, agent.id, option.face) - 0.5) * 0.28;
    if (score > bestScore) {
      bestScore = score;
      best = { face: option.face, heading: option.heading };
    }
  }
  return best;
}

function maybeBranch(state: GrowthState, agent: GrowthAgent) {
  const open = faceOpen(state, agent.face);
  if (agent.generation >= 2) return null;
  if (agent.generation === 1 && open < 0.34) return null;
  const period = open > 0.55 ? 4 : 9;
  if (agent.age < 8 || agent.age % period !== 0) return null;
  const chance = agent.generation === 0 ? 0.1 + 0.78 * open : 0.04 + 0.36 * open;
  if (hashUnit(state.step, agent.id, 17) > chance) return null;
  const { surface } = state;
  const base = agent.face * SLOTS;
  let best = -1;
  let bestAlign = 1;
  let heading = { x: agent.hx, y: agent.hy, z: agent.hz };
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = surface.neighbors[base + slot];
    if (next < 0 || next === agent.prevFace || state.covered[next]) continue;
    const dir = direction(surface, agent.face, next);
    if (!dir) continue;
    const align = dir.x * agent.hx + dir.y * agent.hy + dir.z * agent.hz;
    if (align > 0.55 || align < -0.35) continue;
    if (align < bestAlign) {
      bestAlign = align;
      best = next;
      heading = dir;
    }
  }
  if (best < 0) return null;
  const life = Math.max(16, Math.round((agent.generation === 0 ? 72 : 30) * (0.22 + 0.78 * open)));
  return tip(state, agent.seed, best, agent.face, heading, agent.generation + 1, life);
}

function sheath(state: GrowthState, face: number, agent: GrowthAgent, rate: number) {
  const open = faceOpen(state, face);
  const closed = 1 - open;
  const amount = rate * (0.5 + 1.05 * closed) * (agent.generation === 0 ? 1 : 0.7);
  paintSheath(state, face, agent, amount, true);
  if (closed < 0.32) {
    widen(state, face, agent, amount * 0.4);
    return;
  }
  const second = amount * (0.48 + 0.28 * closed);
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next < 0 || next === agent.prevFace) continue;
    const dir = direction(state.surface, face, next);
    if (!dir) continue;
    const align = dir.x * agent.hx + dir.y * agent.hy + dir.z * agent.hz;
    if (align < -0.2 || align >= 0.55) continue;
    paintSheath(state, next, agent, second, false);
    if (closed < 0.42) continue;
    const outer = next * SLOTS;
    for (let side = 0; side < SLOTS; side += 1) {
      const beyond = state.surface.neighbors[outer + side];
      if (beyond < 0 || beyond === face || beyond === agent.face) continue;
      const forward = direction(state.surface, agent.face, beyond);
      if (forward && forward.x * agent.hx + forward.y * agent.hy + forward.z * agent.hz >= 0.5) continue;
      visit(state, beyond, 1 << agent.seed, second * 0.55, false);
    }
  }
}

function widen(state: GrowthState, face: number, agent: GrowthAgent, amount: number) {
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next < 0 || next === agent.prevFace) continue;
    const dir = direction(state.surface, face, next);
    if (!dir) continue;
    const align = dir.x * agent.hx + dir.y * agent.hy + dir.z * agent.hz;
    if (align < -0.2 || align >= 0.55) continue;
    paintSheath(state, next, agent, amount, true);
  }
}

function paintSheath(state: GrowthState, face: number, agent: GrowthAgent, amount: number, skipForward: boolean) {
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next < 0 || next === agent.prevFace) continue;
    const dir = direction(state.surface, face, next);
    if (!dir) continue;
    const align = dir.x * agent.hx + dir.y * agent.hy + dir.z * agent.hz;
    if (align < -0.15) continue;
    if (skipForward && align >= 0.55) continue;
    visit(state, next, 1 << agent.seed, amount, false);
  }
}

function faceOpen(state: GrowthState, face: number) {
  return enclosureOpenness(state.openness[face] ?? 0.45, state.surface.normals[face * 3 + 1] ?? 0);
}

/** Closed programs and roofs grow outward into a sheet. Open walls keep a narrower gap. */
function closeSheet(state: GrowthState) {
  const { surface } = state;
  let workspace = 420;
  let gathering = 300;
  let lobby = 240;
  let roof = 400;
  let added = 0;
  const start = state.cursor % Math.max(1, surface.faceCount);
  /** Cap the scan so a dense mesh cannot stall a Play frame. */
  const scanLimit = Math.min(surface.faceCount, 1400);
  for (let index = 0; index < scanLimit; index += 1) {
    if (workspace <= 0 && gathering <= 0 && roof <= 0 && lobby <= 0) break;
    const face = (start + index) % surface.faceCount;
    if (!state.covered[face]) continue;
    const base = face * SLOTS;
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next < 0 || state.covered[next]) continue;
      const open = faceOpen(state, next);
      const up = surface.normals[next * 3 + 1] ?? 0;
      const onRoof = up > 0.62;
      if (onRoof) {
        if (roof <= 0) continue;
        const program = state.openness[next] ?? 0.45;
        const nearest = nearestTrail(state, next);
        if (program > 0.8 && nearest > 14) continue;
        visit(state, next, state.lineage[face], program > 0.8 ? 0.8 : 0.95, false);
        if (program > 0.8) state.trail[next] = Math.min(state.trail[next], nearest + 1);
        roof -= 1;
        added += 1;
        continue;
      }
      if (open < 0.42) {
        if (workspace <= 0) continue;
        visit(state, next, state.lineage[face], 0.7, false);
        workspace -= 1;
        added += 1;
        continue;
      }
      if (open < 0.76 && coveredNeighbors(state, next) >= 1) {
        if (gathering <= 0) continue;
        visit(state, next, state.lineage[face], 0.95, false);
        gathering -= 1;
        added += 1;
        continue;
      }
      if (coveredNeighbors(state, next) >= 2 && open < 0.9) {
        if (gathering <= 0) continue;
        visit(state, next, state.lineage[face], 0.85, false);
        gathering -= 1;
        added += 1;
        continue;
      }
      if (lobby > 0) {
        const nearest = nearestTrail(state, next);
        if (nearest <= 22 || coveredNeighbors(state, next) >= 3) {
          visit(state, next, state.lineage[face], 1.45, false);
          state.trail[next] = Math.min(state.trail[next], nearest + 1);
          lobby -= 1;
          added += 1;
        }
      }
    }
  }
  state.cursor = start + 409;
  return added;
}

function nearestTrail(state: GrowthState, face: number) {
  let best = state.trail[face] ?? 9999;
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next < 0 || !state.covered[next]) continue;
    if (state.trail[next] < best) best = state.trail[next];
  }
  return best;
}

function coveredNeighbors(state: GrowthState, face: number) {
  let count = 0;
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next >= 0 && state.covered[next]) count += 1;
  }
  return count;
}

function regionSpread(state: GrowthState) {
  let closedArea = 0;
  let closedCovered = 0;
  let openArea = 0;
  let openCovered = 0;
  for (let face = 0; face < state.surface.faceCount; face += 1) {
    const area = state.surface.areas[face];
    const open = faceOpen(state, face);
    if (open < 0.34) {
      closedArea += area;
      if (state.covered[face]) closedCovered += area;
    } else {
      openArea += area;
      if (state.covered[face]) openCovered += area;
    }
  }
  return {
    closed: closedArea > 0 ? closedCovered / closedArea : 1,
    open: openArea > 0 ? openCovered / openArea : 0,
  };
}

function visit(state: GrowthState, face: number, bits: number, amount: number, leading: boolean) {
  const next = state.lineage[face] | bits;
  state.lineage[face] = next;
  noteBits(state, next);
  if (!state.covered[face]) {
    state.covered[face] = 1;
    state.coveredArea += state.surface.areas[face];
  }
  if (leading) {
    state.coveredAt[face] = state.step;
    state.trail[face] = 0;
  } else if (state.coveredAt[face] < 0) state.coveredAt[face] = Math.max(0, state.step - 5);
  state.deposit[face] = Math.min(5, state.deposit[face] + amount);
}

function noteBits(state: GrowthState, bits: number) {
  if ((bits & 3) === 3) state.pairs[0] = true;
  if ((bits & 5) === 5) state.pairs[1] = true;
  if ((bits & 6) === 6) state.pairs[2] = true;
}

function tip(
  state: GrowthState,
  seed: 0 | 1 | 2,
  face: number,
  prevFace: number,
  heading: { x: number; y: number; z: number },
  generation: number,
  life: number,
): GrowthAgent {
  const id = state.nextId;
  state.nextId += 1;
  return {
    id,
    seed,
    face,
    prevFace,
    prefer: -1,
    hx: heading.x,
    hy: heading.y,
    hz: heading.z,
    alive: true,
    generation,
    age: 0,
    life,
    tube: -1,
    flankL: -1,
    flankR: -1,
  };
}

const MAX_TUBES = 980;
const VEIN_RADIUS = 0.92;
const FORK_RADIUS = 0.58;
const TWIG_RADIUS = 0.36;

function recordTube(state: GrowthState, agent: GrowthAgent) {
  const across = (state.span[agent.face] ?? 0) > 0.55;
  if (!across) {
    if (agent.tube < 0) return;
    const landing = facePoint(state, agent.face);
    const landingNormal = unitNormal(state, agent.face);
    pushOnto(state, agent.tube, landing, landingNormal);
    if (agent.flankL >= 0) pushOnto(state, agent.flankL, landing, landingNormal);
    if (agent.flankR >= 0) pushOnto(state, agent.flankR, landing, landingNormal);
    agent.tube = -1;
    agent.flankL = -1;
    agent.flankR = -1;
    return;
  }
  if (agent.tube < 0 || !state.tubes[agent.tube]) {
    const radius = agent.generation === 0 ? VEIN_RADIUS : agent.generation === 1 ? 0.7 : TWIG_RADIUS;
    const opened = facePoint(state, agent.prevFace);
    const openedNormal = unitNormal(state, agent.prevFace);
    agent.tube = openTube(state, radius, opened, openedNormal);
    agent.flankL = openTube(state, radius * 0.82, opened, openedNormal);
    agent.flankR = openTube(state, radius * 0.82, opened, openedNormal);
  }
  const frame = stepAlong(state, agent.face, state.tubes[agent.tube].points, veinDrift(agent), agent.age);
  if (frame) {
    const normal = unitNormal(state, agent.face);
    const lane = radiusOf(state, agent.tube) * 1.15;
    pushOnto(state, agent.tube, frame.point, normal);
    pushOnto(state, agent.flankL, shift(frame.point, frame.side, lane), normal);
    pushOnto(state, agent.flankR, shift(frame.point, frame.side, -lane), normal);
  }
  if (agent.age > 2 && agent.age % 3 === 0 && hashUnit(state.step, agent.id, 41) > 0.08) {
    const origin = frame?.point ?? facePoint(state, agent.face);
    fork(state, agent.face, { x: agent.hx, y: agent.hy, z: agent.hz }, branchAngle(state, agent, state.step), origin, FORK_RADIUS, 15);
  }
}

function openTube(
  state: GrowthState,
  radius: number,
  origin: number[],
  normal: { x: number; y: number; z: number },
) {
  const index = state.tubes.length;
  state.tubes.push({ radius, points: [...origin], normals: [normal.x, normal.y, normal.z] });
  rememberTube(state, index, state.tubes[index].points);
  return index;
}

function radiusOf(state: GrowthState, index: number) {
  return state.tubes[index]?.radius ?? VEIN_RADIUS;
}

function shift(point: number[], side: { x: number; y: number; z: number }, amount: number) {
  return [point[0] + side.x * amount, point[1] + side.y * amount, point[2] + side.z * amount];
}

function branchAngle(state: GrowthState, agent: GrowthAgent, salt: number) {
  const unit = hashUnit(state.step + salt, agent.id, salt + 5);
  const span = unit < 0.5 ? [0.42, 1.15] : [1.95, 2.72];
  const along = hashUnit(state.step, agent.id, salt + 17);
  const magnitude = span[0] + along * (span[1] - span[0]);
  const sign = hashUnit(state.step, agent.id, salt + 91) > 0.5 ? 1 : -1;
  return magnitude * sign;
}

function veinDrift(agent: GrowthAgent) {
  const unit = hashUnit(0, agent.id, 4);
  const span = unit < 0.5 ? [0.48, 1.12] : [2.02, 2.66];
  const along = hashUnit(0, agent.id, 9);
  const sign = hashUnit(0, agent.id, 12) > 0.5 ? 1 : -1;
  return sign * (span[0] + along * (span[1] - span[0]));
}

function stepAlong(state: GrowthState, face: number, points: number[], angle: number, age: number) {
  const home = unitNormal(state, face);
  const center = facePoint(state, face);
  const last = points.length >= 3
    ? [points[points.length - 3], points[points.length - 2], points[points.length - 1]]
    : center;
  const heading = { x: center[0] - last[0], y: center[1] - last[1], z: center[2] - last[2] };
  const travel = lengthOf(heading) > 0.35 ? normalize(heading) : { x: 1, y: 0, z: 0 };
  const side = normalize(cross(home, travel));
  const wave = Math.sin(age * 0.58 + angle * 2.4) * 3.6 + Math.sin(age * 0.19 + angle) * 1.5;
  return {
    point: [
      center[0] + side.x * wave,
      center[1] + side.y * wave,
      center[2] + side.z * wave,
    ],
    side,
  };
}

function cross(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function fork(
  state: GrowthState,
  face: number,
  heading: { x: number; y: number; z: number },
  angle: number,
  origin: number[],
  radius: number,
  life: number,
) {
  if (state.tubes.length >= MAX_TUBES || state.sprouts.length >= 220) return;
  const home = unitNormal(state, face);
  let tangent = reject(heading, home);
  if (lengthOf(tangent) < 1e-4) tangent = reject({ x: 1, y: 0, z: 0 }, home);
  if (lengthOf(tangent) < 1e-4) tangent = { x: home.y, y: home.z, z: home.x };
  const dir = normalize(reject(rotateAround(home, normalize(tangent), angle), home));
  if (lengthOf(dir) < 0.2) return;
  const tube = state.tubes.length;
  state.tubes.push({ radius, points: [...origin], normals: [home.x, home.y, home.z] });
  rememberTube(state, tube, state.tubes[tube].points);
  state.sprouts.push({ tube, face, dir, home, age: 0, life, forked: false });
}

function growSprouts(state: GrowthState) {
  const alive: TubeSprout[] = [];
  for (const sprout of state.sprouts) {
    sprout.age += 1;
    const points = state.tubes[sprout.tube]?.points;
    if (!points || points.length < 3) continue;
    const last = [points[points.length - 3], points[points.length - 2], points[points.length - 1]];
    sprout.dir = bendTowardWeb(state, sprout, last);
    if (lengthOf(sprout.dir) < 0.2 || sprout.age > sprout.life) {
      const hit = nearestJoin(state, last, 6.5, sprout.tube);
      if (hit) pushOnto(state, sprout.tube, hit, sprout.home);
      continue;
    }
    const aim = [last[0] + sprout.dir.x * 2.8, last[1] + sprout.dir.y * 2.8, last[2] + sprout.dir.z * 2.8];
    const next = walkToward(state, sprout.face, aim[0], aim[1], aim[2], sprout.home);
    if (next < 0 || faceDistance(state, next, aim[0], aim[1], aim[2]) > 9) {
      const hit = nearestJoin(state, last, 6.5, sprout.tube);
      if (hit) pushOnto(state, sprout.tube, hit, sprout.home);
      continue;
    }
    const center = facePoint(state, next);
    const placed = cling(sprout.home, aim, center);
    const hit = sprout.age > 4 ? nearestJoin(state, placed, 4.2, sprout.tube) : null;
    if (hit) {
      pushOnto(state, sprout.tube, hit, sprout.home);
      continue;
    }
    if ((state.span[next] ?? 0) < 0.42 && sprout.age > 3) {
      pushOnto(state, sprout.tube, center, unitNormal(state, next));
      continue;
    }
    pushOnto(state, sprout.tube, placed, sprout.home);
    sprout.face = next;
    if (!sprout.forked && sprout.age === 6 && hashUnit(state.step, next, 13) > 0.22) {
      sprout.forked = true;
      const child = (hashUnit(state.step, next, 19) > 0.5 ? 1 : -1) * (1.05 + hashUnit(state.step, next, 23) * 0.55);
      fork(state, next, sprout.dir, child, placed, TWIG_RADIUS, 12);
    }
    alive.push(sprout);
  }
  state.sprouts = alive;
}

function bendTowardWeb(state: GrowthState, sprout: TubeSprout, last: number[]) {
  let dir = steerTowardSolid(state, sprout.face, sprout.dir);
  const hit = nearestJoin(state, last, 14, sprout.tube);
  if (hit) {
    const pull = normalize({ x: hit[0] - last[0], y: hit[1] - last[1], z: hit[2] - last[2] });
    if (pull.x * dir.x + pull.y * dir.y + pull.z * dir.z > 0.05) {
      dir = normalize({ x: dir.x * 0.84 + pull.x * 0.28, y: dir.y * 0.84 + pull.y * 0.28, z: dir.z * 0.84 + pull.z * 0.28 });
    }
  }
  const turn = (hashUnit(sprout.age, sprout.face, sprout.tube) - 0.5) * 0.62;
  return normalize(reject(rotateAround(sprout.home, dir, turn), sprout.home));
}

function cling(
  home: { x: number; y: number; z: number },
  aim: number[],
  center: number[],
) {
  const signed = (aim[0] - center[0]) * home.x + (aim[1] - center[1]) * home.y + (aim[2] - center[2]) * home.z;
  return [
    aim[0] - home.x * (signed - 0.5),
    aim[1] - home.y * (signed - 0.5),
    aim[2] - home.z * (signed - 0.5),
  ];
}

function pushOnto(
  state: GrowthState,
  index: number,
  point: number[],
  normal: { x: number; y: number; z: number },
) {
  const tube = state.tubes[index];
  if (!tube) return;
  const points = tube.points;
  if (points.length >= 3) {
    const dx = point[0] - points[points.length - 3];
    const dy = point[1] - points[points.length - 2];
    const dz = point[2] - points[points.length - 1];
    if (dx * dx + dy * dy + dz * dz < 1.2) return;
  }
  points.push(point[0], point[1], point[2]);
  tube.normals.push(normal.x, normal.y, normal.z);
  rememberPoint(state, index, point[0], point[1], point[2]);
}

function steerTowardSolid(
  state: GrowthState,
  face: number,
  dir: { x: number; y: number; z: number },
) {
  const span = state.span[face] ?? 1;
  let pullX = 0;
  let pullY = 0;
  let pullZ = 0;
  let found = false;
  const base = face * SLOTS;
  for (let slot = 0; slot < SLOTS; slot += 1) {
    const next = state.surface.neighbors[base + slot];
    if (next < 0) continue;
    if ((state.span[next] ?? 1) > span - 0.06) continue;
    const step = direction(state.surface, face, next);
    if (!step) continue;
    if (step.x * dir.x + step.y * dir.y + step.z * dir.z < 0.25) continue;
    pullX += step.x;
    pullY += step.y;
    pullZ += step.z;
    found = true;
  }
  if (!found) return dir;
  return normalize({ x: dir.x * 0.84 + pullX, y: dir.y * 0.84 + pullY, z: dir.z * 0.84 + pullZ });
}

function walkToward(
  state: GrowthState,
  face: number,
  x: number,
  y: number,
  z: number,
  home: { x: number; y: number; z: number },
) {
  let current = face;
  let best = faceDistance(state, face, x, y, z);
  for (let hop = 0; hop < 6; hop += 1) {
    const base = current * SLOTS;
    let step = -1;
    let stepDistance = best;
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const next = state.surface.neighbors[base + slot];
      if (next < 0) continue;
      const normal = unitNormal(state, next);
      if (normal.x * home.x + normal.y * home.y + normal.z * home.z < 0.55) continue;
      const distance = faceDistance(state, next, x, y, z);
      if (distance + 0.04 < stepDistance) {
        stepDistance = distance;
        step = next;
      }
    }
    if (step < 0) break;
    current = step;
    best = stepDistance;
  }
  return current;
}

function faceDistance(state: GrowthState, face: number, x: number, y: number, z: number) {
  const center = facePoint(state, face);
  return Math.hypot(center[0] - x, center[1] - y, center[2] - z);
}

function rememberTube(state: GrowthState, index: number, points: number[]) {
  for (let at = 0; at < points.length; at += 3) rememberPoint(state, index, points[at], points[at + 1], points[at + 2]);
}

function rememberPoint(state: GrowthState, index: number, x: number, y: number, z: number) {
  const id = state.joinOwner.length;
  state.joinPoints.push(x, y, z);
  state.joinOwner.push(index);
  const key = `${Math.floor(x / 8)}|${Math.floor(y / 8)}|${Math.floor(z / 8)}`;
  const list = state.joinCells.get(key);
  if (list) list.push(id);
  else state.joinCells.set(key, [id]);
}

function nearestJoin(state: GrowthState, point: number[], reach: number, ignore = -1) {
  const [x, y, z] = point;
  const cx = Math.floor(x / 8);
  const cy = Math.floor(y / 8);
  const cz = Math.floor(z / 8);
  let best = reach * reach;
  let found: number[] | null = null;
  for (let ix = -1; ix <= 1; ix += 1) {
    for (let iy = -1; iy <= 1; iy += 1) {
      for (let iz = -1; iz <= 1; iz += 1) {
        const list = state.joinCells.get(`${cx + ix}|${cy + iy}|${cz + iz}`);
        if (!list) continue;
        for (const id of list) {
          if (state.joinOwner[id] === ignore) continue;
          const px = state.joinPoints[id * 3];
          const py = state.joinPoints[id * 3 + 1];
          const pz = state.joinPoints[id * 3 + 2];
          const distance = (px - x) * (px - x) + (py - y) * (py - y) + (pz - z) * (pz - z);
          if (distance < best && distance > 0.16) {
            best = distance;
            found = [px, py, pz];
          }
        }
      }
    }
  }
  return found;
}

function unitNormal(state: GrowthState, face: number) {
  return normalize({
    x: state.surface.normals[face * 3] ?? 0,
    y: state.surface.normals[face * 3 + 1] ?? 0,
    z: state.surface.normals[face * 3 + 2] ?? 0,
  });
}

function reject(
  vector: { x: number; y: number; z: number },
  axis: { x: number; y: number; z: number },
) {
  const along = vector.x * axis.x + vector.y * axis.y + vector.z * axis.z;
  return { x: vector.x - axis.x * along, y: vector.y - axis.y * along, z: vector.z - axis.z * along };
}

function rotateAround(
  axis: { x: number; y: number; z: number },
  vector: { x: number; y: number; z: number },
  angle: number,
) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const along = axis.x * vector.x + axis.y * vector.y + axis.z * vector.z;
  const crossX = axis.y * vector.z - axis.z * vector.y;
  const crossY = axis.z * vector.x - axis.x * vector.z;
  const crossZ = axis.x * vector.y - axis.y * vector.x;
  return {
    x: vector.x * cosine + crossX * sine + axis.x * along * (1 - cosine),
    y: vector.y * cosine + crossY * sine + axis.y * along * (1 - cosine),
    z: vector.z * cosine + crossZ * sine + axis.z * along * (1 - cosine),
  };
}

function lengthOf(vector: { x: number; y: number; z: number }) {
  return Math.hypot(vector.x, vector.y, vector.z);
}

function normalize(vector: { x: number; y: number; z: number }) {
  const length = lengthOf(vector) || 1;
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

function facePoint(state: GrowthState, face: number) {
  return [
    state.surface.centers[face * 3] ?? 0,
    state.surface.centers[face * 3 + 1] ?? 0,
    state.surface.centers[face * 3 + 2] ?? 0,
  ];
}

function direction(surface: ExteriorSurface, from: number, to: number) {
  const x = surface.centers[to * 3] - surface.centers[from * 3];
  const y = surface.centers[to * 3 + 1] - surface.centers[from * 3 + 1];
  const z = surface.centers[to * 3 + 2] - surface.centers[from * 3 + 2];
  const length = Math.hypot(x, y, z);
  if (length < 1e-5) return null;
  return { x: x / length, y: y / length, z: z / length };
}

function hashUnit(step: number, id: number, salt: number) {
  let x = Math.imul(step + 1, 374761393) ^ Math.imul(id + 1, 668265263) ^ Math.imul(salt + 3, 1440671771);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function refresh(state: GrowthState) {
  const { surface, covered, lineage } = state;
  const seen = new Uint8Array(surface.faceCount);
  const queue = new Int32Array(surface.faceCount);
  let merged = false;
  for (let start = 0; start < surface.faceCount; start += 1) {
    if (!covered[start] || seen[start]) continue;
    let bits = 0;
    let head = 0;
    let tail = 0;
    seen[start] = 1;
    queue[tail] = start;
    tail += 1;
    while (head < tail) {
      const face = queue[head];
      head += 1;
      bits |= lineage[face];
      const base = face * SLOTS;
      for (let slot = 0; slot < SLOTS; slot += 1) {
        const next = surface.neighbors[base + slot];
        if (next < 0 || seen[next] || !covered[next]) continue;
        seen[next] = 1;
        queue[tail] = next;
        tail += 1;
      }
    }
    if ((bits & 7) === 7) merged = true;
  }
  let reachable = 0;
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (covered[face]) continue;
    const base = face * SLOTS;
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next >= 0 && covered[next]) {
        reachable += 1;
        break;
      }
    }
  }
  state.merged = merged;
  state.reachableUncovered = reachable;
}

/** Span below this is solid-supported. Span at or above it is void-supported. */
export const SOLID_SUPPORT_SPAN = 0.5;

function supportCoverage(state: GrowthState) {
  let solidArea = 0;
  let solidCovered = 0;
  let voidArea = 0;
  let voidCovered = 0;
  for (let face = 0; face < state.surface.faceCount; face += 1) {
    const area = state.surface.areas[face];
    const onSolid = (state.span[face] ?? 0) < SOLID_SUPPORT_SPAN;
    if (onSolid) {
      solidArea += area;
      if (state.covered[face]) solidCovered += area;
    } else {
      voidArea += area;
      if (state.covered[face]) voidCovered += area;
    }
  }
  return {
    solidCoverage: solidArea > 0 ? (solidCovered / solidArea) * 100 : 0,
    voidCoverage: voidArea > 0 ? (voidCovered / voidArea) * 100 : 0,
  };
}

function snapshot(state: GrowthState): GrowthSnapshot {
  const coverage = state.totalArea > 0 ? (state.coveredArea / state.totalArea) * 100 : 0;
  const support = supportCoverage(state);
  let alive = 0;
  for (const agent of state.agents) if (agent.alive && agent.age < agent.life) alive += 1;
  return {
    step: state.step,
    coverage,
    coveredArea: state.coveredArea,
    totalArea: state.totalArea,
    solidCoverage: support.solidCoverage,
    voidCoverage: support.voidCoverage,
    merged: state.merged,
    pairs: {
      publicPrivate: state.pairs[0],
      publicExperimental: state.pairs[1],
      privateExperimental: state.pairs[2],
    },
    alive,
    reachableUncovered: state.reachableUncovered,
    finished: state.finished,
  };
}
