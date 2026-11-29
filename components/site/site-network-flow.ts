/**
 * Site-local adaptive conductance model for Site Network.
 * The shared Physarum engine is not used. Conductivity is not agent ink.
 * Edges exist only where the open parcel mask allows them. Flow decides which survive.
 */

import { detectPockets } from "@/lib/skill5/pockets";
import type { XZ } from "@/lib/skill5/site-model";
import { polygonAreaSqFt } from "@/lib/skill5/zoning";

export const FLOW_SPACING_FEET = 15;
/** Conductivity at or above this value stays in the network. Thin branches live here. It is not the agent trail threshold. */
export const FLOW_SURVIVE = 0.08;
const FLOW_FLOOR = 0.02;
const FLOW_CAP = 1.25;
const FLOW_MU = 1.5;
/** Edges below this no longer carry flow, so an abandoned branch can disappear. */
const FLOW_CARRY = 0.05;
/** The searching sheet. It stays faint until flow reinforces a vein. */
const FLOW_SHEET = 0.32;
/** A short filament ahead of the sheet. */
const FLOW_HAIR = 0.13;
const FLOW_STABLE_STEPS = 20;
export const FLOW_MAX_STEPS = 360;
const SOLVER_ITERATIONS = 40;
/** Edges opened in one step while the organism is still searching. */
const GROW_EDGES = 72;
/** Edges opened in one step while a reached attractor grows toward another. */
const JOIN_EDGES = 18;

export type FlowTerminal = {
  id: string;
  kind: "source" | "attractor";
  x: number;
  z: number;
};

export type FlowEdge = {
  a: number;
  b: number;
  length: number;
  conductivity: number;
  /** Random growth order. It does not point toward food. */
  priority: number;
};

type Neighbor = { to: number; edge: number };

export type FlowGraph = {
  east: Float32Array;
  north: Float32Array;
  edges: FlowEdge[];
  neighbors: Neighbor[][];
  sourceAt: Int32Array;
  attractorAt: Int32Array;
  sourceIds: string[];
  attractorIds: string[];
  /** Graph node for each terminal, or -1 when no open sample is close enough. */
  terminalNode: Int32Array;
};

export type FlowReport = {
  connected: string[];
  disconnected: string[];
  branches: number;
  surviving: number;
  maskBreaks: number;
  stable: boolean;
  step: number;
};

export function createFlowGraph(
  terminals: readonly FlowTerminal[],
  spacingFeet: number,
  cellFeet: number,
  frame: { minX: number; minZ: number; width: number; depth: number },
  inkSize: number,
  open: Uint8Array,
  rng: () => number,
): FlowGraph {
  const inside = (east: number, north: number) => cellOpen(east, north, frame, inkSize, open);
  const easts: number[] = [];
  const norths: number[] = [];
  const indexAt = new Map<string, number>();
  const step = spacingFeet;
  for (let north = frame.minZ; north <= frame.minZ + frame.depth; north += step) {
    for (let east = frame.minX; east <= frame.minX + frame.width; east += step) {
      if (!inside(east, north)) continue;
      const key = `${Math.round(east)}:${Math.round(north)}`;
      if (indexAt.has(key)) continue;
      indexAt.set(key, easts.length);
      easts.push(east);
      norths.push(north);
    }
  }
  const edges: FlowEdge[] = [];
  const neighbors: Neighbor[][] = easts.map(() => []);
  const offsets = [
    [step, 0],
    [0, step],
    [step, step],
    [step, -step],
  ];
  for (let index = 0; index < easts.length; index += 1) {
    for (const [de, dn] of offsets) {
      const other = indexAt.get(`${Math.round(easts[index] + de)}:${Math.round(norths[index] + dn)}`);
      if (other == null || other <= index) continue;
      if (!segmentOpen(easts[index], norths[index], easts[other], norths[other], inside, cellFeet)) continue;
      const length = Math.hypot(easts[other] - easts[index], norths[other] - norths[index]);
      const edge = edges.length;
      edges.push({
        a: index,
        b: other,
        length: Math.max(length, 1),
        conductivity: FLOW_FLOOR,
        priority: rng(),
      });
      neighbors[index].push({ to: other, edge });
      neighbors[other].push({ to: index, edge });
    }
  }
  // Pin every terminal into the graph at its exact site coordinates, then
  // bridge it to nearby open samples so growth can leave/enter that point.
  const linkRadius = spacingFeet * 2.4;
  for (const terminal of terminals) {
    if (!inside(terminal.x, terminal.z)) continue;
    const pinKey = `${Math.round(terminal.x * 20) / 20}:${Math.round(terminal.z * 20) / 20}`;
    let pin = indexAt.get(pinKey);
    if (pin == null) {
      pin = easts.length;
      indexAt.set(pinKey, pin);
      easts.push(terminal.x);
      norths.push(terminal.z);
      neighbors.push([]);
    }
    const nearby: { node: number; dist: number }[] = [];
    for (let node = 0; node < easts.length; node += 1) {
      if (node === pin) continue;
      const dist = Math.hypot(easts[node] - terminal.x, norths[node] - terminal.z);
      if (dist > linkRadius || dist < 0.05) continue;
      if (!segmentOpen(terminal.x, terminal.z, easts[node], norths[node], inside, cellFeet)) continue;
      nearby.push({ node, dist });
    }
    nearby.sort((left, right) => left.dist - right.dist);
    for (const item of nearby.slice(0, 6)) {
      const already = neighbors[pin].some((link) => link.to === item.node);
      if (already) continue;
      const edge = edges.length;
      edges.push({
        a: pin,
        b: item.node,
        length: Math.max(item.dist, 1),
        conductivity: FLOW_FLOOR,
        priority: rng(),
      });
      neighbors[pin].push({ to: item.node, edge });
      neighbors[item.node].push({ to: pin, edge });
    }
  }

  const sources = terminals.filter((item) => item.kind === "source");
  const attractors = terminals.filter((item) => item.kind === "attractor");
  // Prefer the pinned coordinate (distance 0) over a nearby grid sample.
  const sourceAt = snapAll(sources, easts, norths, spacingFeet * 2.5);
  const attractorAt = snapAll(attractors, easts, norths, spacingFeet * 2.5);
  return {
    east: Float32Array.from(easts),
    north: Float32Array.from(norths),
    edges,
    neighbors,
    sourceAt,
    attractorAt,
    sourceIds: sources.map((item) => item.id),
    attractorIds: attractors.map((item) => item.id),
    terminalNode: Int32Array.from([...sourceAt, ...attractorAt]),
  };
}

function snapAll(terminals: readonly FlowTerminal[], easts: number[], norths: number[], limit: number) {
  const at = new Int32Array(terminals.length);
  at.fill(-1);
  const claimed = new Set<number>();
  for (let index = 0; index < terminals.length; index += 1) {
    let best = -1;
    let bestDistance = limit;
    for (let node = 0; node < easts.length; node += 1) {
      if (claimed.has(node)) continue;
      const distance = Math.hypot(easts[node] - terminals[index].x, norths[node] - terminals[index].z);
      if (distance < bestDistance) {
        best = node;
        bestDistance = distance;
      }
    }
    // Fall back to a shared snap only when nothing unique is left in range.
    if (best < 0) {
      for (let node = 0; node < easts.length; node += 1) {
        const distance = Math.hypot(easts[node] - terminals[index].x, norths[node] - terminals[index].z);
        if (distance < bestDistance) {
          best = node;
          bestDistance = distance;
        }
      }
    }
    at[index] = best;
    if (best >= 0) claimed.add(best);
  }
  return at;
}

function cellOpen(
  east: number,
  north: number,
  frame: { minX: number; minZ: number; width: number; depth: number },
  inkSize: number,
  open: Uint8Array,
) {
  const px = Math.floor(((east - frame.minX) / frame.width) * inkSize);
  const py = Math.floor(((north - frame.minZ) / frame.depth) * inkSize);
  return px >= 0 && py >= 0 && px < inkSize && py < inkSize && open[py * inkSize + px] === 1;
}

function segmentOpen(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  inside: (east: number, north: number) => boolean,
  cellFeet: number,
) {
  const length = Math.hypot(x1 - x0, z1 - z0);
  const steps = Math.max(1, Math.ceil(length / Math.max(0.5, cellFeet * 0.45)));
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    if (!inside(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t)) return false;
  }
  return true;
}

export type FlowState = {
  graph: FlowGraph;
  step: number;
  stableFor: number;
  signature: string;
  connected: string[];
  disconnected: string[];
  branches: number;
  surviving: number;
  maskBreaks: number;
  /** True once every attractor shares one body. Pruning waits for this. */
  feeding: boolean;
};

export function createFlowState(graph: FlowGraph): FlowState {
  return {
    graph,
    step: 0,
    stableFor: 0,
    signature: "",
    connected: [],
    disconnected: graph.attractorIds.slice(),
    branches: 0,
    surviving: 0,
    maskBreaks: 0,
    feeding: false,
  };
}

/** The branch `adaptFlow` is about to take. Reading it does not step the graph. */
export function readFlowStage(state: FlowState): "exploration" | "coalescence" | "reinforcement" {
  if (!foodReached(state.graph)) return "exploration";
  if (!attractorsShareBody(state.graph)) return "coalescence";
  return "reinforcement";
}

export function adaptFlow(state: FlowState) {
  const { graph } = state;
  if (!foodReached(graph)) {
    growOrganism(graph);
  } else if (!attractorsShareBody(graph)) {
    joinAttractors(graph);
  } else {
    state.feeding = true;
    const supply = flowAmount(graph, supplyFlux(graph), state.step);
    const between = attractorFlow(graph, state.step);
    const supplyMean = meanFlow(supply);
    const betweenMean = meanFlow(between);
    for (let index = 0; index < graph.edges.length; index += 1) {
      const edge = graph.edges[index];
      const scaled = Math.max(supply[index] / supplyMean, between[index] / betweenMean);
      if (edge.conductivity < FLOW_SURVIVE && scaled <= 0) continue;
      const target = scaled >= 0.9
        ? Math.min(FLOW_CAP, scaled ** FLOW_MU)
        : scaled >= 0.22
          ? 0.16 + scaled * 0.22
          : 0;
      const next = edge.conductivity + 0.42 * (target - edge.conductivity);
      edge.conductivity = Math.min(FLOW_CAP, Math.max(FLOW_FLOOR, next));
      if (edge.conductivity < FLOW_SURVIVE) edge.conductivity = FLOW_FLOOR;
    }
    shedRedundant(graph);
  }
  const surviving: number[] = [];
  for (let index = 0; index < graph.edges.length; index += 1) {
    if (graph.edges[index].conductivity >= FLOW_SURVIVE) surviving.push(index);
  }
  const signature = surviving.join(",");
  state.stableFor = signature === state.signature ? state.stableFor + 1 : 0;
  state.signature = signature;
  state.step += 1;
  const reached = reachable(graph, surviving);
  state.connected = [];
  state.disconnected = [];
  for (let index = 0; index < graph.attractorIds.length; index += 1) {
    const node = graph.attractorAt[index];
    const id = graph.attractorIds[index];
    if (node >= 0 && reached.has(node)) state.connected.push(id);
    else state.disconnected.push(id);
  }
  state.surviving = surviving.length;
  state.branches = branchCount(graph, surviving);
}

/**
 * Smallest area, in square feet, of an enclosed court the demonstration keeps.
 * Smaller loops may still decay. About a 28 ft court. Iteration 160's rooms are
 * the reference for organization, not a size to copy.
 */
const POCKET_KEEP_SQFT = 800;

export type DemonstrationBounds = {
  parcel: readonly XZ[];
  water: readonly XZ[];
  /** Open-ground test for demonstration steering. The production lattice does not use it. */
  contains?: (x: number, z: number) => boolean;
};

function distanceToSegment(x: number, z: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax;
  const dz = bz - az;
  const span = dx * dx + dz * dz;
  if (span < 1e-6) return Math.hypot(x - ax, z - az);
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / span));
  return Math.hypot(x - (ax + dx * t), z - (az + dz * t));
}

type PocketClasses = {
  /** Edges on a court at or above {@link POCKET_KEEP_SQFT}. These stay. */
  walls: Uint8Array;
  /** Per small court, the live edges that are not already a large-court wall. */
  small: number[][];
};

/**
 * Splits live edges into large-court walls and the edges that only close a smaller loop.
 * A court may close against the parcel. A chord inside a court is not a wall.
 */
function classifyPockets(graph: FlowGraph, bounds: DemonstrationBounds): PocketClasses {
  const walls = new Uint8Array(graph.edges.length);
  const small: number[][] = [];
  const branches: { x0: number; z0: number; x1: number; z1: number; conductivity: number }[] = [];
  const live: number[] = [];
  for (let index = 0; index < graph.edges.length; index += 1) {
    const edge = graph.edges[index];
    if (edge.conductivity < FLOW_SURVIVE) continue;
    live.push(index);
    branches.push({
      x0: graph.east[edge.a],
      z0: graph.north[edge.a],
      x1: graph.east[edge.b],
      z1: graph.north[edge.b],
      conductivity: edge.conductivity,
    });
  }
  if (branches.length === 0 || bounds.parcel.length < 3) return { walls, small };
  const report = detectPockets(branches, bounds.parcel, bounds.water);
  const largeSegments: { ax: number; az: number; bx: number; bz: number }[] = [];
  const smallPockets: { ax: number; az: number; bx: number; bz: number }[][] = [];
  for (const pocket of report.pockets) {
    const segments: { ax: number; az: number; bx: number; bz: number }[] = [];
    for (let index = 0; index < pocket.points.length; index += 1) {
      const from = pocket.points[index];
      const to = pocket.points[(index + 1) % pocket.points.length];
      segments.push({ ax: from.x, az: from.z, bx: to.x, bz: to.z });
    }
    if (polygonAreaSqFt(pocket.points) >= POCKET_KEEP_SQFT) largeSegments.push(...segments);
    else smallPockets.push(segments);
  }
  const midpoint = (index: number) => {
    const edge = graph.edges[index];
    return {
      x: (graph.east[edge.a] + graph.east[edge.b]) / 2,
      z: (graph.north[edge.a] + graph.north[edge.b]) / 2,
    };
  };
  const liesOn = (index: number, segments: readonly { ax: number; az: number; bx: number; bz: number }[]) => {
    const mid = midpoint(index);
    for (const segment of segments) {
      if (distanceToSegment(mid.x, mid.z, segment.ax, segment.az, segment.bx, segment.bz) <= 1.5) return true;
    }
    return false;
  };
  for (const index of live) {
    if (liesOn(index, largeSegments)) walls[index] = 1;
  }
  for (const segments of smallPockets) {
    const edges: number[] = [];
    for (const index of live) {
      if (liesOn(index, segments)) edges.push(index);
    }
    if (edges.length > 0) small.push(edges);
  }
  return { walls, small };
}

/**
 * Opens each court below {@link POCKET_KEEP_SQFT}.
 * Prefers an edge that is not a large-court wall. When the small court is only
 * a bubble on a large wall, the lightest shared edge is dropped so the bubble
 * joins that court instead of staying as its own loop.
 */
function shedSmallPockets(graph: FlowGraph, small: readonly number[][], walls: Uint8Array) {
  for (const edges of small) {
    const live = edges.filter((index) => graph.edges[index].conductivity >= FLOW_SURVIVE);
    const openers = live.filter((index) => walls[index] === 0);
    const pool = openers.length > 0 ? openers : live;
    let best = -1;
    let bestConductivity = Infinity;
    for (const index of pool) {
      const conductivity = graph.edges[index].conductivity;
      if (conductivity < bestConductivity) {
        best = index;
        bestConductivity = conductivity;
      }
    }
    if (best < 0) continue;
    if (!terminalsConnectedAfterDrop(graph, best)) continue;
    graph.edges[best].conductivity = FLOW_FLOOR;
  }
}

/**
 * Same conductivity update as feeding, except a wall of a court at or above
 * {@link POCKET_KEEP_SQFT} stays visible even when it carries less flow.
 */
function protectDecay(graph: FlowGraph, step: number, rate: number, walls: Uint8Array | null) {
  const supply = flowAmount(graph, supplyFlux(graph), step);
  const between = attractorFlow(graph, step);
  const supplyMean = meanFlow(supply);
  const betweenMean = meanFlow(between);
  for (let index = 0; index < graph.edges.length; index += 1) {
    const edge = graph.edges[index];
    const scaled = Math.max(supply[index] / supplyMean, between[index] / betweenMean);
    if (edge.conductivity < FLOW_SURVIVE && scaled <= 0) continue;
    const target = scaled >= 0.9
      ? Math.min(FLOW_CAP, scaled ** FLOW_MU)
      : scaled >= 0.22
        ? 0.16 + scaled * 0.22
        : 0;
    let value = edge.conductivity + rate * (target - edge.conductivity);
    value = Math.min(FLOW_CAP, Math.max(FLOW_FLOOR, value));
    if (value < FLOW_SURVIVE) value = FLOW_FLOOR;
    if (walls?.[index] && value < FLOW_SURVIVE) value = FLOW_SURVIVE;
    edge.conductivity = value;
  }
}

/** Demonstration reinforcement. Trunks thicken. Large courts stay. Tiny loops can still shed. */
function reinforceDemonstration(state: FlowState, bounds: DemonstrationBounds | null) {
  state.feeding = true;
  const pockets = bounds ? classifyPockets(state.graph, bounds) : null;
  protectDecay(state.graph, state.step, 0.42, pockets?.walls ?? null);
  shedRedundantKeepingTerminals(state.graph, pockets?.walls);
}

function finishDemonstrationStep(state: FlowState) {
  const surviving: number[] = [];
  for (let index = 0; index < state.graph.edges.length; index += 1) {
    if (state.graph.edges[index].conductivity >= FLOW_SURVIVE) surviving.push(index);
  }
  const signature = surviving.join(",");
  state.stableFor = signature === state.signature ? state.stableFor + 1 : 0;
  state.signature = signature;
  state.step += 1;
  const reached = reachable(state.graph, surviving);
  state.connected = [];
  state.disconnected = [];
  for (let index = 0; index < state.graph.attractorIds.length; index += 1) {
    const node = state.graph.attractorAt[index];
    const id = state.graph.attractorIds[index];
    if (node >= 0 && reached.has(node)) state.connected.push(id);
    else state.disconnected.push(id);
  }
  state.surviving = surviving.length;
  state.branches = branchCount(state.graph, surviving);
}

/** Demonstration step. Exploration arcs off the lattice. Reinforcement keeps large courts. */
export function stepDemonstrationFlow(
  state: FlowState,
  bounds: DemonstrationBounds | null = null,
): "exploration" | "coalescence" | "reinforcement" {
  const stage = readFlowStage(state);
  if (stage === "exploration") {
    growDemonstrationVeins(state.graph, bounds?.contains);
    finishDemonstrationStep(state);
    return stage;
  }
  if (stage === "reinforcement") {
    reinforceDemonstration(state, bounds);
    finishDemonstrationStep(state);
    return stage;
  }
  adaptFlow(state);
  return stage;
}

/** A few curved steps from the nearest free tip toward a terminal that is still apart. */
function approachUnreached(graph: FlowGraph, contains: (x: number, z: number) => boolean) {
  const open = (x0: number, z0: number, x1: number, z1: number, terminalEnd: boolean) => {
    const length = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.ceil(length / 6));
    for (let step = 0; step <= steps; step += 1) {
      if (terminalEnd && step === steps) break;
      const t = step / steps;
      if (!contains(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t)) return false;
    }
    return true;
  };
  const link = (from: number, into: number) => {
    const edge = graph.edges.length;
    const length = Math.hypot(graph.east[into] - graph.east[from], graph.north[into] - graph.north[from]);
    graph.edges.push({ a: from, b: into, length: Math.max(length, 1), conductivity: FLOW_SHEET, priority: 0.5 });
    graph.neighbors[from].push({ to: into, edge });
    graph.neighbors[into].push({ to: from, edge });
  };
  const add = (x: number, z: number) => {
    const index = graph.east.length;
    const east = new Float32Array(index + 1);
    const north = new Float32Array(index + 1);
    east.set(graph.east);
    north.set(graph.north);
    east[index] = x;
    north[index] = z;
    graph.east = east;
    graph.north = north;
    graph.neighbors.push([]);
    return index;
  };
  const wrap = (angle: number) => {
    let value = angle;
    while (value > Math.PI) value -= Math.PI * 2;
    while (value < -Math.PI) value += Math.PI * 2;
    return value;
  };
  for (let pass = 0; pass < 8; pass += 1) {
    const label = livingLabels(graph);
    const pending: number[] = [];
    for (const node of graph.attractorAt) if (node >= 0 && label[node] < 0) pending.push(node);
    for (const node of graph.sourceAt) if (node >= 0 && label[node] < 0) pending.push(node);
    if (pending.length === 0) return;
    const live = (edge: number) => graph.edges[edge].conductivity >= FLOW_SURVIVE;
    if (pending.length === 1) {
      const food = pending[0];
      let best = -1;
      let bestDist = 48;
      for (let node = 0; node < graph.east.length; node += 1) {
        if (label[node] < 0 || node === food) continue;
        const dist = Math.hypot(graph.east[node] - graph.east[food], graph.north[node] - graph.north[food]);
        if (dist >= bestDist) continue;
        if (!open(graph.east[node], graph.north[node], graph.east[food], graph.north[food], true)) continue;
        best = node;
        bestDist = dist;
      }
      if (best >= 0) {
        link(best, food);
        continue;
      }
    }
    const candidates: { tip: number; food: number; dist: number; degree: number }[] = [];
    for (let node = 0; node < graph.east.length; node += 1) {
      if (label[node] < 0) continue;
      let degree = 0;
      for (const item of graph.neighbors[node]) if (live(item.edge)) degree += 1;
      if (degree > 2) continue;
      for (const target of pending) {
        candidates.push({
          tip: node,
          food: target,
          degree,
          dist: Math.hypot(graph.east[node] - graph.east[target], graph.north[node] - graph.north[target]),
        });
      }
    }
    candidates.sort((left, right) => left.degree - right.degree || left.dist - right.dist);
    let placed = false;
    for (const candidate of candidates.slice(0, 8)) {
      const tip = candidate.tip;
      const food = candidate.food;
      let heading = Math.atan2(graph.north[food] - graph.north[tip], graph.east[food] - graph.east[tip]);
      for (const item of graph.neighbors[tip]) {
        if (!live(item.edge)) continue;
        const current = Math.atan2(graph.north[tip] - graph.north[item.to], graph.east[tip] - graph.east[item.to]);
        heading = current + Math.min(0.12, Math.max(-0.12, wrap(heading - current)));
        break;
      }
      if (candidate.dist < 40 && open(graph.east[tip], graph.north[tip], graph.east[food], graph.north[food], true)) {
        link(tip, food);
        placed = true;
        break;
      }
      const tryStep = (aim: number, step: number) => {
        const x = graph.east[tip] + Math.cos(aim) * step;
        const z = graph.north[tip] + Math.sin(aim) * step;
        if (!open(graph.east[tip], graph.north[tip], x, z, false)) return false;
        link(tip, add(x, z));
        return true;
      };
      for (const step of [20, 14]) {
        if (!tryStep(heading, step)) continue;
        placed = true;
        break;
      }
      if (placed) break;
      for (const turn of [0.35, -0.35]) {
        if (!tryStep(heading + turn, 12)) continue;
        placed = true;
        break;
      }
      if (placed) break;
    }
    if (!placed) return;
  }
}

/**
 * Samples every surviving edge along its length. A chord that cuts a closed
 * cell is split once, at the smallest sideways step that puts both pieces
 * back on open ground. Endpoints stay where they are.
 */
function clearFieldClip(graph: FlowGraph, contains: (x: number, z: number) => boolean) {
  const samplesOf = (x0: number, z0: number, x1: number, z1: number) => (
    Math.max(2, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.5))
  );
  const pointAt = (x0: number, z0: number, x1: number, z1: number, t: number) => ({
    x: x0 + (x1 - x0) * t,
    z: z0 + (z1 - z0) * t,
  });
  const clipAt = (x0: number, z0: number, x1: number, z1: number) => {
    const samples = samplesOf(x0, z0, x1, z1);
    let first = -1;
    let last = -1;
    for (let index = 1; index < samples; index += 1) {
      const t = index / samples;
      const point = pointAt(x0, z0, x1, z1, t);
      if (contains(point.x, point.z)) continue;
      if (first < 0) first = t;
      last = t;
    }
    return first < 0 ? null : (first + last) * 0.5;
  };
  const openSpan = (x0: number, z0: number, x1: number, z1: number) => {
    const samples = samplesOf(x0, z0, x1, z1);
    for (let index = 0; index <= samples; index += 1) {
      const point = pointAt(x0, z0, x1, z1, index / samples);
      if (!contains(point.x, point.z)) return false;
    }
    return true;
  };
  const crosses = (x0: number, z0: number, x1: number, z1: number, skip: number) => {
    const abx = x1 - x0;
    const abz = z1 - z0;
    for (let index = 0; index < graph.edges.length; index += 1) {
      if (index === skip || graph.edges[index].conductivity < FLOW_SURVIVE) continue;
      const other = graph.edges[index];
      const cdx = graph.east[other.b] - graph.east[other.a];
      const cdz = graph.north[other.b] - graph.north[other.a];
      const denom = abx * cdz - abz * cdx;
      if (Math.abs(denom) < 1e-6) continue;
      const t = ((graph.east[other.a] - x0) * cdz - (graph.north[other.a] - z0) * cdx) / denom;
      const u = ((graph.east[other.a] - x0) * abz - (graph.north[other.a] - z0) * abx) / denom;
      if (t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98) return true;
    }
    return false;
  };
  const addNode = (x: number, z: number) => {
    const index = graph.east.length;
    const east = new Float32Array(index + 1);
    const north = new Float32Array(index + 1);
    east.set(graph.east);
    north.set(graph.north);
    east[index] = x;
    north[index] = z;
    graph.east = east;
    graph.north = north;
    graph.neighbors.push([]);
    return index;
  };
  const split = (edgeIndex: number, x: number, z: number) => {
    const edge = graph.edges[edgeIndex];
    const far = edge.b;
    const mid = addNode(x, z);
    const stale = graph.neighbors[far].findIndex((item) => item.edge === edgeIndex);
    if (stale >= 0) graph.neighbors[far].splice(stale, 1);
    const kept = graph.neighbors[edge.a].find((item) => item.edge === edgeIndex);
    if (kept) kept.to = mid;
    edge.b = mid;
    edge.length = Math.max(1, Math.hypot(graph.east[mid] - graph.east[edge.a], graph.north[mid] - graph.north[edge.a]));
    const created = graph.edges.length;
    graph.edges.push({
      a: mid,
      b: far,
      length: Math.max(1, Math.hypot(graph.east[far] - graph.east[mid], graph.north[far] - graph.north[mid])),
      conductivity: edge.conductivity,
      priority: edge.priority,
    });
    graph.neighbors[mid].push({ to: edge.a, edge: edgeIndex }, { to: far, edge: created });
    graph.neighbors[far].push({ to: mid, edge: created });
  };

  for (let guard = 0; guard < 4; guard += 1) {
    let repaired = false;
    for (let index = 0; index < graph.edges.length; index += 1) {
      const edge = graph.edges[index];
      if (edge.conductivity < FLOW_SURVIVE) continue;
      const x0 = graph.east[edge.a];
      const z0 = graph.north[edge.a];
      const x1 = graph.east[edge.b];
      const z1 = graph.north[edge.b];
      const span = clipAt(x0, z0, x1, z1);
      if (span == null) continue;
      const dx = x1 - x0;
      const dz = z1 - z0;
      const length = Math.hypot(dx, dz) || 1;
      const px = -dz / length;
      const pz = dx / length;
      let lift: { x: number; z: number } | null = null;
      for (let offset = 0.25; offset <= 8 && !lift; offset += 0.25) {
        for (const side of [1, -1]) {
          const x = x0 + dx * span + px * offset * side;
          const z = z0 + dz * span + pz * offset * side;
          if (!openSpan(x0, z0, x, z) || !openSpan(x, z, x1, z1)) continue;
          if (crosses(x0, z0, x, z, index) || crosses(x, z, x1, z1, index)) continue;
          lift = { x, z };
          break;
        }
      }
      if (!lift) continue;
      split(index, lift.x, lift.z);
      repaired = true;
      break;
    }
    if (!repaired) break;
  }
}

/**
 * Demonstration pruning. Dead ends and tiny loops drop. Courts at or above
 * {@link POCKET_KEEP_SQFT} stay. A split body is closed along a curve.
 */
export function refineDemonstrationSettle(
  state: FlowState,
  observe?: () => void,
  bounds: DemonstrationBounds | null = null,
): PhysarumNetworkMetrics {
  for (let step = 0; step < 16; step += 1) {
    if (!terminalsShareBody(state.graph)) {
      if (bounds?.contains) approachUnreached(state.graph, bounds.contains);
      else joinTerminalComponents(state.graph);
    }
    else {
      state.feeding = true;
      const pockets = bounds ? classifyPockets(state.graph, bounds) : null;
      protectDecay(state.graph, state.step, 0.48, pockets?.walls ?? null);
      shedRedundantKeepingTerminals(state.graph, pockets?.walls);
      if (pockets) shedSmallPockets(state.graph, pockets.small, pockets.walls);
      pruneDeadEndsKeepingTerminals(state.graph, pockets?.walls);
    }
    finishDemonstrationStep(state);
    observe?.();
  }
  if (!terminalsShareBody(state.graph)) {
    if (bounds?.contains) approachUnreached(state.graph, bounds.contains);
    else joinTerminalComponents(state.graph);
  }
  finishDemonstrationStep(state);
  if (bounds?.contains) clearFieldClip(state.graph, bounds.contains);
  return measurePhysarumMetrics(state);
}

export function flowSettled(state: FlowState) {
  if (!state.feeding) return state.step >= FLOW_MAX_STEPS;
  return state.step >= FLOW_MAX_STEPS || state.stableFor >= FLOW_STABLE_STEPS;
}

/** Surviving edges for display / length, in site feet. */
export function survivingFlowEdges(state: FlowState) {
  const graph = state.graph;
  const edges: { x0: number; z0: number; x1: number; z1: number; conductivity: number; length: number }[] = [];
  for (const edge of graph.edges) {
    if (edge.conductivity < FLOW_SURVIVE) continue;
    edges.push({
      x0: graph.east[edge.a],
      z0: graph.north[edge.a],
      x1: graph.east[edge.b],
      z1: graph.north[edge.b],
      conductivity: edge.conductivity,
      length: edge.length,
    });
  }
  return edges;
}

export type PhysarumNetworkMetrics = {
  terminalsTotal: number;
  terminalsConnected: number;
  components: number;
  totalNetworkLength: number;
  avgDetourRatio: number | null;
  /** True only when every terminal is on the graph and they share one component. */
  ok: boolean;
};

/** Metrics over sources + attractors on the surviving conductivity graph. */
export function measurePhysarumMetrics(state: FlowState): PhysarumNetworkMetrics {
  const graph = state.graph;
  const labels = livingLabels(graph);
  const terminals: { id: string; node: number }[] = [];
  for (let index = 0; index < graph.sourceIds.length; index += 1) {
    terminals.push({ id: graph.sourceIds[index], node: graph.sourceAt[index] });
  }
  for (let index = 0; index < graph.attractorIds.length; index += 1) {
    terminals.push({ id: graph.attractorIds[index], node: graph.attractorAt[index] });
  }
  const placed = terminals.filter((item) => item.node >= 0);
  const componentIds = new Set<number>();
  let connected = 0;
  for (const item of placed) {
    const label = labels[item.node];
    if (label < 0) continue;
    connected += 1;
    componentIds.add(label);
  }
  let totalNetworkLength = 0;
  for (const edge of graph.edges) {
    if (edge.conductivity < FLOW_SURVIVE) continue;
    totalNetworkLength += edge.length;
  }
  const avgDetourRatio = averageTerminalDetour(graph, placed.filter((item) => labels[item.node] >= 0));
  return {
    terminalsTotal: placed.length,
    terminalsConnected: connected,
    components: componentIds.size,
    totalNetworkLength,
    avgDetourRatio,
    ok: connected === placed.length && placed.length > 0 && componentIds.size === 1,
  };
}

function averageTerminalDetour(graph: FlowGraph, terminals: readonly { id: string; node: number }[]) {
  if (terminals.length < 2) return null;
  const count = graph.east.length;
  const neighbors: { to: number; length: number }[][] = Array.from({ length: count }, () => []);
  for (const edge of graph.edges) {
    if (edge.conductivity < FLOW_SURVIVE) continue;
    neighbors[edge.a].push({ to: edge.b, length: edge.length });
    neighbors[edge.b].push({ to: edge.a, length: edge.length });
  }
  const pathDistance = (start: number, goal: number) => {
    const distance = new Float64Array(count);
    distance.fill(Number.POSITIVE_INFINITY);
    distance[start] = 0;
    const settled = new Uint8Array(count);
    for (let step = 0; step < count; step += 1) {
      let best = -1;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let index = 0; index < count; index += 1) {
        if (settled[index] === 1 || distance[index] >= bestDistance) continue;
        best = index;
        bestDistance = distance[index];
      }
      if (best < 0 || best === goal) break;
      settled[best] = 1;
      for (const link of neighbors[best]) {
        const next = distance[best] + link.length;
        if (next < distance[link.to]) distance[link.to] = next;
      }
    }
    return distance[goal];
  };
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < terminals.length; i += 1) {
    for (let j = i + 1; j < terminals.length; j += 1) {
      const a = terminals[i];
      const b = terminals[j];
      const direct = Math.hypot(graph.east[a.node] - graph.east[b.node], graph.north[a.node] - graph.north[b.node]);
      if (direct < 1e-3) continue;
      const travel = pathDistance(a.node, b.node);
      if (!Number.isFinite(travel)) continue;
      sum += travel / direct;
      pairs += 1;
    }
  }
  return pairs > 0 ? sum / pairs : null;
}

/** Dijkstra from many starts; reinforce the recovered path to `goal`. */
function reinforcePathToGoal(graph: FlowGraph, starts: readonly number[], goal: number) {
  if (goal < 0 || starts.length === 0) return;
  const count = graph.east.length;
  const dist = new Float64Array(count);
  const parent = new Int32Array(count);
  const parentEdge = new Int32Array(count);
  dist.fill(Number.POSITIVE_INFINITY);
  parent.fill(-1);
  parentEdge.fill(-1);
  for (const source of starts) {
    if (source >= 0) dist[source] = 0;
  }
  const used = new Uint8Array(count);
  for (;;) {
    let best = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let node = 0; node < count; node += 1) {
      if (used[node] !== 0 || dist[node] >= bestDist) continue;
      best = node;
      bestDist = dist[node];
    }
    if (best < 0 || best === goal) break;
    used[best] = 1;
    for (const link of graph.neighbors[best]) {
      const edge = graph.edges[link.edge];
      const live = edge.conductivity >= FLOW_SURVIVE;
      const cost = dist[best] + edge.length * (live ? 1 : 2.2);
      if (cost >= dist[link.to]) continue;
      dist[link.to] = cost;
      parent[link.to] = best;
      parentEdge[link.to] = link.edge;
    }
  }
  if (!Number.isFinite(dist[goal])) return;
  let cursor = goal;
  while (cursor >= 0 && parentEdge[cursor] >= 0) {
    const edge = graph.edges[parentEdge[cursor]];
    edge.conductivity = Math.max(edge.conductivity, FLOW_SHEET);
    cursor = parent[cursor];
  }
}

/**
 * Force surviving paths from sources to every attractor, then stitch every
 * source into the same body so edge-of-site lobbies stay on the drawn veins.
 */
function reinforceSourceToAttractorPaths(graph: FlowGraph) {
  const sources = [...graph.sourceAt].filter((node) => node >= 0);
  if (sources.length === 0) return;
  for (let index = 0; index < graph.attractorAt.length; index += 1) {
    reinforcePathToGoal(graph, sources, graph.attractorAt[index]);
  }
  // Anchor every source to the densest source component so northern / eastern
  // lobbies cannot remain as isolated pins with only a display stub.
  const labels = livingLabels(graph);
  const counts = new Map<number, number>();
  for (const node of sources) {
    const mark = labels[node];
    if (mark < 0) continue;
    counts.set(mark, (counts.get(mark) ?? 0) + 1);
  }
  let hub = -1;
  let hubCount = -1;
  for (const [mark, count] of counts) {
    if (count > hubCount) {
      hub = mark;
      hubCount = count;
    }
  }
  const hubSources = hub >= 0 ? sources.filter((node) => labels[node] === hub) : sources.slice(0, 1);
  for (const node of sources) {
    if (hub >= 0 && labels[node] === hub) continue;
    reinforcePathToGoal(graph, hubSources, node);
  }
}

/**
 * After the adaptive-flow settle, keep adapting for a short Physarum refinement:
 * reinforce shared trunks, decay unused branches, prune dead ends that are not
 * terminals, and join any remaining terminal components. Never disconnect a terminal.
 */
export function refinePhysarumSettle(state: FlowState, refineSteps = 80, observe?: () => void): PhysarumNetworkMetrics {
  for (let step = 0; step < refineSteps; step += 1) {
    if (!terminalsShareBody(state.graph)) {
      joinTerminalComponents(state.graph);
    } else {
      state.feeding = true;
      const supply = flowAmount(state.graph, supplyFlux(state.graph), state.step);
      const between = attractorFlow(state.graph, state.step);
      const supplyMean = meanFlow(supply);
      const betweenMean = meanFlow(between);
      for (let index = 0; index < state.graph.edges.length; index += 1) {
        const edge = state.graph.edges[index];
        const scaled = Math.max(supply[index] / supplyMean, between[index] / betweenMean);
        if (edge.conductivity < FLOW_SURVIVE && scaled <= 0) continue;
        const target = scaled >= 0.9
          ? Math.min(FLOW_CAP, scaled ** FLOW_MU)
          : scaled >= 0.22
            ? 0.16 + scaled * 0.22
            : 0;
        const next = edge.conductivity + 0.48 * (target - edge.conductivity);
        edge.conductivity = Math.min(FLOW_CAP, Math.max(FLOW_FLOOR, next));
        if (edge.conductivity < FLOW_SURVIVE) edge.conductivity = FLOW_FLOOR;
      }
      pruneDeadEndsKeepingTerminals(state.graph);
      shedRedundantKeepingTerminals(state.graph);
    }
    state.step += 1;
    observe?.();
  }
  // Open / reinforce an explicit source→attractor path through every pin.
  reinforceSourceToAttractorPaths(state.graph);
  joinTerminalComponents(state.graph);
  // Final safe cleanup once terminals share a body.
  if (terminalsShareBody(state.graph)) {
    for (let pass = 0; pass < 6; pass += 1) {
      const before = survivingCount(state.graph);
      pruneDeadEndsKeepingTerminals(state.graph);
      shedRedundantKeepingTerminals(state.graph);
      if (survivingCount(state.graph) === before) break;
    }
  }
  // Re-assert the source→attractor routes after pruning so veins keep the pins.
  reinforceSourceToAttractorPaths(state.graph);
  const surviving: number[] = [];
  for (let index = 0; index < state.graph.edges.length; index += 1) {
    if (state.graph.edges[index].conductivity >= FLOW_SURVIVE) surviving.push(index);
  }
  state.surviving = surviving.length;
  state.branches = branchCount(state.graph, surviving);
  const reached = reachable(state.graph, surviving);
  state.connected = [];
  state.disconnected = [];
  for (let index = 0; index < state.graph.attractorIds.length; index += 1) {
    const node = state.graph.attractorAt[index];
    const id = state.graph.attractorIds[index];
    if (node >= 0 && reached.has(node)) state.connected.push(id);
    else state.disconnected.push(id);
  }
  return measurePhysarumMetrics(state);
}

function survivingCount(graph: FlowGraph) {
  let count = 0;
  for (const edge of graph.edges) if (edge.conductivity >= FLOW_SURVIVE) count += 1;
  return count;
}

/** Every placed source and attractor sits in the same surviving body. */
export function terminalsShareBody(graph: FlowGraph) {
  const label = livingLabels(graph);
  let shared = -1;
  const visit = (nodes: Int32Array) => {
    for (const node of nodes) {
      if (node < 0) continue;
      if (label[node] < 0) return false;
      if (shared < 0) shared = label[node];
      else if (label[node] !== shared) return false;
    }
    return true;
  };
  if (!visit(graph.sourceAt)) return false;
  if (!visit(graph.attractorAt)) return false;
  return shared >= 0;
}

function terminalNodes(graph: FlowGraph) {
  const nodes = new Set<number>();
  for (const node of graph.sourceAt) if (node >= 0) nodes.add(node);
  for (const node of graph.attractorAt) if (node >= 0) nodes.add(node);
  return nodes;
}

function terminalsConnectedAfterDrop(graph: FlowGraph, dropEdge: number) {
  const terminals = terminalNodes(graph);
  if (terminals.size === 0) return true;
  const start = terminals.values().next().value;
  if (start == null) return true;
  const seen = new Set<number>([start]);
  const stack = [start];
  while (stack.length) {
    const node = stack.pop() ?? 0;
    for (const link of graph.neighbors[node]) {
      if (link.edge === dropEdge) continue;
      if (graph.edges[link.edge].conductivity < FLOW_SURVIVE) continue;
      if (seen.has(link.to)) continue;
      seen.add(link.to);
      stack.push(link.to);
    }
  }
  for (const node of terminals) if (!seen.has(node)) return false;
  return true;
}

/** Grow between surviving bodies that hold any terminal until they share one sheet. */
function joinTerminalComponents(graph: FlowGraph) {
  const count = graph.east.length;
  const label = livingLabels(graph);
  const terminalComponent = new Map<number, number>();
  for (const node of terminalNodes(graph)) {
    if (label[node] < 0) continue;
    if (!terminalComponent.has(label[node])) terminalComponent.set(label[node], node);
  }
  if (terminalComponent.size < 2) {
    // An orphan terminal with no living edges: open a hair toward the nearest body.
    for (const node of terminalNodes(graph)) {
      if (label[node] >= 0) continue;
      let bestEdge = -1;
      let bestPriority = -1;
      for (const link of graph.neighbors[node]) {
        const edge = graph.edges[link.edge];
        if (edge.conductivity >= FLOW_SURVIVE) continue;
        if (edge.priority <= bestPriority) continue;
        bestPriority = edge.priority;
        bestEdge = link.edge;
      }
      if (bestEdge >= 0) graph.edges[bestEdge].conductivity = FLOW_HAIR;
    }
    return;
  }
  const origin = terminalComponent.keys().next().value;
  if (origin == null) return;
  const dist = new Float64Array(count);
  dist.fill(Number.POSITIVE_INFINITY);
  const parent = new Int32Array(count);
  parent.fill(-1);
  const used = new Uint8Array(count);
  for (let node = 0; node < count; node += 1) {
    if (label[node] === origin) dist[node] = 0;
  }
  let found = -1;
  for (;;) {
    let best = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let node = 0; node < count; node += 1) {
      if (used[node] !== 0 || dist[node] >= bestDist) continue;
      best = node;
      bestDist = dist[node];
    }
    if (best < 0) break;
    used[best] = 1;
    const mark = label[best];
    if (bestDist > 0 && mark >= 0 && mark !== origin && terminalComponent.has(mark)) {
      found = best;
      break;
    }
    for (const link of graph.neighbors[best]) {
      if (used[link.to] !== 0) continue;
      const edge = graph.edges[link.edge];
      const cost = dist[best] + (1.2 - edge.priority);
      if (cost < dist[link.to]) {
        dist[link.to] = cost;
        parent[link.to] = best;
      }
    }
  }
  if (found < 0) return;
  const chain: number[] = [];
  let cursor = found;
  while (cursor >= 0) {
    chain.push(cursor);
    if (parent[cursor] < 0) break;
    cursor = parent[cursor];
  }
  chain.reverse();
  let opened = 0;
  for (let index = 0; index < chain.length - 1 && opened < JOIN_EDGES; index += 1) {
    let edge: FlowEdge | null = null;
    for (const link of graph.neighbors[chain[index]]) {
      if (link.to === chain[index + 1]) {
        edge = graph.edges[link.edge];
        break;
      }
    }
    if (!edge || edge.conductivity >= FLOW_SURVIVE) continue;
    edge.conductivity = FLOW_SHEET * (0.75 + edge.priority * 0.45);
    opened += 1;
  }
}

function pruneDeadEndsKeepingTerminals(graph: FlowGraph, keep?: Uint8Array | null) {
  const terminals = terminalNodes(graph);
  for (let pass = 0; pass < 12; pass += 1) {
    const degree = new Uint16Array(graph.east.length);
    const incident: number[][] = Array.from({ length: graph.east.length }, () => []);
    for (let index = 0; index < graph.edges.length; index += 1) {
      const edge = graph.edges[index];
      if (edge.conductivity < FLOW_SURVIVE) continue;
      degree[edge.a] += 1;
      degree[edge.b] += 1;
      incident[edge.a].push(index);
      incident[edge.b].push(index);
    }
    let removed = 0;
    for (let node = 0; node < degree.length; node += 1) {
      if (degree[node] !== 1) continue;
      if (terminals.has(node)) continue;
      const edgeIndex = incident[node][0];
      if (edgeIndex == null) continue;
      if (keep?.[edgeIndex]) continue;
      if (!terminalsConnectedAfterDrop(graph, edgeIndex)) continue;
      graph.edges[edgeIndex].conductivity = FLOW_FLOOR;
      removed += 1;
    }
    if (removed === 0) break;
  }
}

function shedRedundantKeepingTerminals(graph: FlowGraph, keep?: Uint8Array | null) {
  for (let pass = 0; pass < 4; pass += 1) {
    const degree = new Uint16Array(graph.east.length);
    for (const edge of graph.edges) {
      if (edge.conductivity < FLOW_SURVIVE) continue;
      degree[edge.a] += 1;
      degree[edge.b] += 1;
    }
    const candidates: number[] = [];
    for (let index = 0; index < graph.edges.length; index += 1) {
      const edge = graph.edges[index];
      if (edge.conductivity < FLOW_SURVIVE) continue;
      if (degree[edge.a] < 2 || degree[edge.b] < 2) continue;
      candidates.push(index);
    }
    candidates.sort((left, right) => graph.edges[left].conductivity - graph.edges[right].conductivity || left - right);
    let removed = 0;
    for (const index of candidates) {
      const edge = graph.edges[index];
      if (edge.conductivity < FLOW_SURVIVE) continue;
      if (keep?.[index]) continue;
      if (degree[edge.a] < 2 || degree[edge.b] < 2) continue;
      if (!closesShortLoop(graph, edge.a, edge.b, index)) continue;
      if (!terminalsConnectedAfterDrop(graph, index)) continue;
      edge.conductivity = FLOW_FLOOR;
      degree[edge.a] -= 1;
      degree[edge.b] -= 1;
      removed += 1;
    }
    if (removed === 0) break;
  }
}

function countLinked(nodes: Int32Array) {
  let count = 0;
  for (const node of nodes) if (node >= 0) count += 1;
  return count;
}

function conducts(conductivity: number) {
  return conductivity >= FLOW_CARRY;
}

function growOrganism(graph: FlowGraph) {
  const count = graph.east.length;
  const body = new Uint8Array(count);
  for (const edge of graph.edges) {
    if (edge.conductivity < FLOW_SURVIVE) continue;
    body[edge.a] = 1;
    body[edge.b] = 1;
  }
  for (const node of graph.sourceAt) if (node >= 0) body[node] = 1;
  const label = new Int32Array(count);
  label.fill(-1);
  let components = 0;
  for (let start = 0; start < count; start += 1) {
    if (body[start] !== 1 || label[start] >= 0) continue;
    const stack = [start];
    label[start] = components;
    while (stack.length) {
      const node = stack.pop();
      if (node == null) break;
      for (const link of graph.neighbors[node]) {
        if (body[link.to] !== 1 || label[link.to] >= 0) continue;
        if (graph.edges[link.edge].conductivity < FLOW_SURVIVE && body[link.to] === 1 && body[node] === 1) {
          label[link.to] = components;
          stack.push(link.to);
          continue;
        }
        if (graph.edges[link.edge].conductivity < FLOW_SURVIVE) continue;
        label[link.to] = components;
        stack.push(link.to);
      }
    }
    components += 1;
  }
  const fresh = new Uint8Array(count);
  // Unreached attractors — and source pins that are not yet in this body —
  // pull the searching sheet so paths grow across the whole site.
  const food: { x: number; z: number }[] = [];
  for (let index = 0; index < graph.attractorAt.length; index += 1) {
    const node = graph.attractorAt[index];
    if (node < 0) continue;
    if (label[node] >= 0 && body[node] === 1) continue;
    food.push({ x: graph.east[node], z: graph.north[node] });
  }
  for (let index = 0; index < graph.sourceAt.length; index += 1) {
    const node = graph.sourceAt[index];
    if (node < 0) continue;
    if (label[node] >= 0 && body[node] === 1) continue;
    food.push({ x: graph.east[node], z: graph.north[node] });
  }
  const pullTowardFood = (node: number) => {
    if (food.length === 0) return 0;
    let best = Infinity;
    for (const target of food) {
      best = Math.min(best, Math.hypot(graph.east[node] - target.x, graph.north[node] - target.z));
    }
    return 1 / (1 + best / 45);
  };

  for (let component = 0; component < components; component += 1) {
    const frontier: { edge: number; into: number; from: number; priority: number }[] = [];
    for (let index = 0; index < graph.edges.length; index += 1) {
      const edge = graph.edges[index];
      if (edge.conductivity >= FLOW_SURVIVE) continue;
      const a = body[edge.a] === 1 && label[edge.a] === component;
      const b = body[edge.b] === 1 && label[edge.b] === component;
      if (a === b) continue;
      const into = a ? edge.b : edge.a;
      frontier.push({
        edge: index,
        into,
        from: a ? edge.a : edge.b,
        priority: edge.priority + pullTowardFood(into) * 1.55,
      });
    }
    frontier.sort((left, right) => right.priority - left.priority || left.edge - right.edge);
    const near = new Set<number>();
    if (frontier[0]) near.add(frontier[0].from);
    let added = 0;
    for (let pass = 0; pass < 8 && added < GROW_EDGES; pass += 1) {
      for (const item of frontier) {
        if (added >= GROW_EDGES) break;
        const edge = graph.edges[item.edge];
        if (edge.conductivity >= FLOW_SURVIVE) continue;
        if (!near.has(item.from) && !near.has(item.into)) continue;
        edge.conductivity = FLOW_SHEET * (0.75 + edge.priority * 0.45);
        near.add(item.into);
        body[item.into] = 1;
        fresh[item.into] = 1;
        added += 1;
      }
    }
  }
  for (let node = 0; node < count; node += 1) {
    if (fresh[node] !== 1) continue;
    let current = node;
    let previous = -1;
    for (let hop = 0; hop < 2; hop += 1) {
      let best = -1;
      let bestPriority = 0.72;
      for (const link of graph.neighbors[current]) {
        if (link.to === previous || body[link.to] === 1) continue;
        const edge = graph.edges[link.edge];
        if (edge.conductivity >= FLOW_SURVIVE || edge.priority <= bestPriority) continue;
        best = link.edge;
        bestPriority = edge.priority;
      }
      if (best < 0) break;
      const edge = graph.edges[best];
      edge.conductivity = FLOW_HAIR;
      previous = current;
      current = edge.a === current ? edge.b : edge.a;
      body[current] = 1;
    }
  }
}

/**
 * Demonstration exploration only. `growOrganism` is unchanged.
 * Each tip holds a broad curve, bends toward quieter ground, and meets its attractor.
 * A second edge opens only as a split toward an attractor the veins have not reached.
 */
export function growDemonstrationVeins(graph: FlowGraph, contains?: (x: number, z: number) => boolean) {
  const count = graph.east.length;
  let live = new Uint8Array(graph.edges.length);
  for (let index = 0; index < graph.edges.length; index += 1) {
    if (graph.edges[index].conductivity >= FLOW_SURVIVE) live[index] = 1;
  }
  let body = new Uint8Array(count);
  for (let index = 0; index < graph.edges.length; index += 1) {
    if (live[index] !== 1) continue;
    body[graph.edges[index].a] = 1;
    body[graph.edges[index].b] = 1;
  }
  for (const node of graph.sourceAt) if (node >= 0) body[node] = 1;

  let label = new Int32Array(count);
  label.fill(-1);
  let components = 0;
  for (let start = 0; start < count; start += 1) {
    if (body[start] !== 1 || label[start] >= 0) continue;
    const stack = [start];
    label[start] = components;
    while (stack.length) {
      const node = stack.pop();
      if (node == null) break;
      for (const link of graph.neighbors[node]) {
        if (live[link.edge] !== 1 || label[link.to] >= 0) continue;
        label[link.to] = components;
        stack.push(link.to);
      }
    }
    components += 1;
  }

  const food: number[] = [];
  const seenFood = new Set<number>();
  for (const node of graph.attractorAt) {
    if (node < 0 || seenFood.has(node) || label[node] >= 0) continue;
    seenFood.add(node);
    food.push(node);
  }
  if (food.length === 0) return;

  const tips: number[] = [];
  for (let node = 0; node < count; node += 1) {
    if (body[node] !== 1 || label[node] < 0) continue;
    let degree = 0;
    for (const link of graph.neighbors[node]) if (live[link.edge] === 1) degree += 1;
    if (degree <= 1) tips.push(node);
  }

  const headingOf = (node: number) => {
    let from = -1;
    let degree = 0;
    for (const link of graph.neighbors[node]) {
      if (live[link.edge] !== 1) continue;
      degree += 1;
      from = link.to;
    }
    if (degree !== 1 || from < 0) return null;
    const dx = graph.east[node] - graph.east[from];
    const dz = graph.north[node] - graph.north[from];
    const length = Math.hypot(dx, dz) || 1;
    return { from, x: dx / length, z: dz / length };
  };

  const runLength = (tip: number) => {
    let previous = -1;
    let current = tip;
    let length = 0;
    for (let guard = 0; guard < 24; guard += 1) {
      let next = -1;
      let degree = 0;
      for (const link of graph.neighbors[current]) {
        if (live[link.edge] !== 1) continue;
        degree += 1;
        if (link.to !== previous) next = link.to;
      }
      if (length > 0 && degree !== 2) break;
      if (next < 0) break;
      previous = current;
      current = next;
      length += 1;
    }
    return length;
  };

  const livingDistance = (from: number, to: number, cap = 12) => {
    if (from < 0 || to < 0 || label[from] < 0 || label[from] !== label[to]) return Number.POSITIVE_INFINITY;
    const size = graph.east.length;
    const depth = new Int16Array(size);
    depth.fill(-1);
    const queue = [from];
    depth[from] = 0;
    let head = 0;
    while (head < queue.length) {
      const node = queue[head];
      head += 1;
      if (node === to) return depth[node];
      if (depth[node] >= cap) continue;
      for (const link of graph.neighbors[node]) {
        if (live[link.edge] !== 1 || depth[link.to] >= 0) continue;
        depth[link.to] = depth[node] + 1;
        queue.push(link.to);
      }
    }
    return Number.POSITIVE_INFINITY;
  };

  const chordIsLive = (from: number, to: number) => {
    for (const link of graph.neighbors[from]) {
      if (link.to === to && live[link.edge] === 1) return true;
    }
    return false;
  };

  const ownChain = (tip: number) => {
    const own = new Set<number>([tip]);
    let previous = -1;
    let current = tip;
    for (let guard = 0; guard < 10; guard += 1) {
      let next = -1;
      let degree = 0;
      for (const link of graph.neighbors[current]) {
        if (live[link.edge] !== 1) continue;
        degree += 1;
        if (link.to !== previous) next = link.to;
      }
      if (guard > 0 && degree !== 2) break;
      if (next < 0) break;
      own.add(next);
      previous = current;
      current = next;
    }
    return own;
  };

  const trunkPull = (tip: number, heading: { x: number; z: number }) => {
    const own = ownChain(tip);
    let bestX = 0;
    let bestZ = 0;
    let best = 58;
    for (let index = 0; index < graph.edges.length; index += 1) {
      if (live[index] !== 1) continue;
      const edge = graph.edges[index];
      if (own.has(edge.a) || own.has(edge.b)) continue;
      const mx = (graph.east[edge.a] + graph.east[edge.b]) * 0.5;
      const mz = (graph.north[edge.a] + graph.north[edge.b]) * 0.5;
      const dx = mx - graph.east[tip];
      const dz = mz - graph.north[tip];
      const dist = Math.hypot(dx, dz);
      if (dist < 18 || dist > best) continue;
      const along = (dx * heading.x + dz * heading.z) / dist;
      if (along < 0.25) continue;
      const ex = graph.east[edge.b] - graph.east[edge.a];
      const ez = graph.north[edge.b] - graph.north[edge.a];
      const el = Math.hypot(ex, ez) || 1;
      if (Math.abs((ex / el) * heading.x + (ez / el) * heading.z) < 0.72) continue;
      best = dist;
      bestX = dx / dist;
      bestZ = dz / dist;
    }
    return best < 58 ? { x: bestX, z: bestZ } : null;
  };

  type Choice = { edge: number; into: number; score: number; align: number; foodAlign: number; diagonal: boolean; foodNode: number; x: number; z: number };
  const choicesFor = (tip: number, foodNode: number, cone: number): Choice[] => {
    const heading = headingOf(tip);
    const targetX = graph.east[foodNode] - graph.east[tip];
    const targetZ = graph.north[foodNode] - graph.north[tip];
    const targetLength = Math.hypot(targetX, targetZ) || 1;
    const trunk = heading ? trunkPull(tip, heading) : null;
    const aimX = trunk ? (targetX / targetLength) * 0.62 + trunk.x * 0.38 : targetX / targetLength;
    const aimZ = trunk ? (targetZ / targetLength) * 0.62 + trunk.z * 0.38 : targetZ / targetLength;
    const aimLength = Math.hypot(aimX, aimZ) || 1;
    const out: Choice[] = [];
    for (const link of graph.neighbors[tip]) {
      if (live[link.edge] === 1) continue;
      const into = link.to;
      if (heading && chordIsLive(heading.from, into)) continue;
      const dx = graph.east[into] - graph.east[tip];
      const dz = graph.north[into] - graph.north[tip];
      const length = Math.hypot(dx, dz) || 1;
      const dirX = dx / length;
      const dirZ = dz / length;
      const persist = heading ? dirX * heading.x + dirZ * heading.z : 1;
      if (heading && persist < cone) continue;
      const sameBody = body[into] === 1 && label[into] >= 0;
      const far = sameBody && livingDistance(tip, into) >= 12;
      let rejoin = 0;
      if (sameBody) {
        if (!far || persist < 0.55) continue;
        rejoin = label[into] === label[tip] ? 0.85 : 1.15;
      }
      let intoDegree = 0;
      for (const beside of graph.neighbors[into]) if (live[beside.edge] === 1) intoDegree += 1;
      if (into !== foodNode && intoDegree >= 3) continue;
      if (into !== foodNode && intoDegree === 2 && !(far && persist > 0.7)) continue;
      const foodAlign = (dirX * targetX + dirZ * targetZ) / targetLength;
      const score = (dirX * aimX + dirZ * aimZ) / aimLength + rejoin;
      out.push({ edge: link.edge, into, score, align: persist, foodAlign, diagonal: length > 18, foodNode, x: dirX, z: dirZ });
    }
    out.sort((left, right) => right.score - left.score || left.edge - right.edge);
    return out;
  };

  const pick = (list: Choice[]) => {
    const best = list[0];
    if (!best) return null;
    const held = list.find((item) => item.align > 0.92);
    if (held && best.score - held.score < 0.05) return held;
    return best;
  };

  const claim = (edgeIndex: number, tip: number) => {
    const edge = graph.edges[edgeIndex];
    edge.conductivity = FLOW_SHEET;
    if (edgeIndex >= live.length) {
      const next = new Uint8Array(edgeIndex + 1);
      next.set(live);
      live = next;
    }
    live[edgeIndex] = 1;
    const into = edge.a === tip ? edge.b : edge.a;
    body[into] = 1;
    if (label[into] < 0) label[into] = label[tip];
    else if (label[into] !== label[tip]) {
      const previous = label[into];
      for (let node = 0; node < label.length; node += 1) if (label[node] === previous) label[node] = label[tip];
    }
    return into;
  };

  const wrap = (angle: number) => {
    let value = angle;
    while (value > Math.PI) value -= Math.PI * 2;
    while (value < -Math.PI) value += Math.PI * 2;
    return value;
  };
  const unit = (value: number) => {
    const raw = Math.sin(value * 12.9898) * 43758.5453;
    return raw - Math.floor(raw);
  };
  const clampAngle = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));
  const terminalNode = (node: number) => {
    for (let index = 0; index < graph.sourceAt.length; index += 1) if (graph.sourceAt[index] === node) return true;
    for (let index = 0; index < graph.attractorAt.length; index += 1) if (graph.attractorAt[index] === node) return true;
    return false;
  };
  const segmentOk = (x0: number, z0: number, x1: number, z1: number, terminalEnd: boolean) => {
    if (!contains) return false;
    const length = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.ceil(length / 6));
    for (let step = 0; step <= steps; step += 1) {
      if (terminalEnd && step === steps) break;
      const t = step / steps;
      if (!contains(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t)) return false;
    }
    return true;
  };
  const appendNode = (x: number, z: number) => {
    const index = graph.east.length;
    const east = new Float32Array(index + 1);
    const north = new Float32Array(index + 1);
    east.set(graph.east);
    north.set(graph.north);
    east[index] = x;
    north[index] = z;
    graph.east = east;
    graph.north = north;
    graph.neighbors.push([]);
    const nextBody = new Uint8Array(index + 1);
    nextBody.set(body);
    body = nextBody;
    const nextLabel = new Int32Array(index + 1);
    nextLabel.set(label);
    nextLabel[index] = -1;
    label = nextLabel;
    return index;
  };
  const joinNodes = (tip: number, into: number) => {
    const existing = graph.neighbors[tip].find((link) => link.to === into);
    if (existing) {
      claim(existing.edge, tip);
      return;
    }
    const edge = graph.edges.length;
    const length = Math.hypot(graph.east[into] - graph.east[tip], graph.north[into] - graph.north[tip]);
    graph.edges.push({ a: tip, b: into, length: Math.max(length, 1), conductivity: FLOW_SHEET, priority: 0.5 });
    graph.neighbors[tip].push({ to: into, edge });
    graph.neighbors[into].push({ to: tip, edge });
    const next = new Uint8Array(edge + 1);
    next.set(live);
    next[edge] = 1;
    live = next;
    body[into] = 1;
    if (label[into] < 0) label[into] = label[tip];
    else if (label[into] !== label[tip]) {
      const previous = label[into];
      for (let node = 0; node < label.length; node += 1) if (label[node] === previous) label[node] = label[tip];
    }
  };
  const veinRoot = (tip: number) => {
    const heading = headingOf(tip);
    if (!heading) return tip;
    let previous = tip;
    let current = heading.from;
    for (let guard = 0; guard < 18; guard += 1) {
      let next = -1;
      let degree = 0;
      for (const link of graph.neighbors[current]) {
        if (live[link.edge] !== 1) continue;
        degree += 1;
        if (link.to !== previous) next = link.to;
      }
      if (degree !== 2 || next < 0) return current;
      previous = current;
      current = next;
    }
    return current;
  };
  const carriedTurn = (tip: number) => {
    const heading = headingOf(tip);
    if (!heading) return 0;
    let parentFrom = -1;
    let degree = 0;
    for (const link of graph.neighbors[heading.from]) {
      if (live[link.edge] !== 1) continue;
      degree += 1;
      if (link.to !== tip) parentFrom = link.to;
    }
    if (degree !== 2 || parentFrom < 0) return 0;
    const previousX = graph.east[heading.from] - graph.east[parentFrom];
    const previousZ = graph.north[heading.from] - graph.north[parentFrom];
    return wrap(Math.atan2(heading.z, heading.x) - Math.atan2(previousZ, previousX));
  };
  const densityNear = (x: number, z: number) => {
    let near = 0;
    for (let index = 0; index < graph.edges.length; index += 1) {
      if (live[index] !== 1) continue;
      const edge = graph.edges[index];
      const midX = (graph.east[edge.a] + graph.east[edge.b]) * 0.5;
      const midZ = (graph.north[edge.a] + graph.north[edge.b]) * 0.5;
      if (Math.hypot(midX - x, midZ - z) < 80) near += 1;
    }
    return near;
  };
  /** A few degrees toward a sector that is clearly emptier than the path ahead. */
  const sparseTurn = (tip: number, head: number) => {
    const sample = (offset: number) => densityNear(
      graph.east[tip] + Math.cos(head + offset) * 130,
      graph.north[tip] + Math.sin(head + offset) * 130,
    );
    const ahead = sample(0);
    let best = 0;
    let bestDensity = ahead;
    for (const offset of [-0.8, -0.4, 0.4, 0.8]) {
      const density = sample(offset);
      if (density < bestDensity) {
        bestDensity = density;
        best = offset;
      }
    }
    if (best === 0 || ahead - bestDensity < 2) return 0;
    return clampAngle(best * 0.08, 0.05);
  };
  const aimAngle = (tip: number, foodNode: number) => {
    const heading = headingOf(tip);
    const foodAngle = Math.atan2(graph.north[foodNode] - graph.north[tip], graph.east[foodNode] - graph.east[tip]);
    const foodDist = Math.hypot(graph.east[foodNode] - graph.east[tip], graph.north[foodNode] - graph.north[tip]);
    const preferred = (unit(veinRoot(tip) + 5) - 0.5) * 0.07;
    if (!heading) return foodAngle + preferred;
    const head = Math.atan2(heading.z, heading.x);
    const carried = carriedTurn(tip);
    const curve = Math.abs(carried) > 0.18 ? preferred : (Math.abs(carried) > 0.012 ? carried * 0.96 : preferred);
    const error = wrap(foodAngle - head);
    const near = foodDist < 110;
    const pull = clampAngle(error, near ? 0.1 : 0.04) * (near ? 0.9 : 0.45);
    const open = near ? 0 : sparseTurn(tip, head) * (Math.abs(error) > 0.9 ? 0.45 : 1);
    return head + clampAngle(curve * 0.4 + pull + open, near ? 0.1 : 0.08);
  };
  const roomPartner = (tip: number) => {
    const heading = headingOf(tip);
    let best = -1;
    let bestGap = 22;
    for (let node = 0; node < graph.east.length; node += 1) {
      if (node === tip || body[node] !== 1) continue;
      if (heading && (node === heading.from || chordIsLive(heading.from, node))) continue;
      let degree = 0;
      for (const link of graph.neighbors[node]) if (live[link.edge] === 1) degree += 1;
      if (degree >= 3) continue;
      const gap = Math.hypot(graph.east[node] - graph.east[tip], graph.north[node] - graph.north[tip]);
      if (gap < 16 || gap >= bestGap) continue;
      const hops = livingDistance(tip, node, 24);
      if (hops < 8 || !Number.isFinite(hops)) continue;
      const aspect = (hops * 24) / gap;
      if (aspect < 1.3 || aspect > 2.8) continue;
      best = node;
      bestGap = gap;
    }
    return best;
  };
  const pointTaken = (x: number, z: number) => {
    for (let node = 0; node < graph.east.length; node += 1) {
      if (body[node] !== 1) continue;
      if (Math.hypot(graph.east[node] - x, graph.north[node] - z) < 10) return true;
    }
    return false;
  };
  const crossesVein = (x0: number, z0: number, x1: number, z1: number) => {
    const abx = x1 - x0;
    const abz = z1 - z0;
    for (let index = 0; index < graph.edges.length; index += 1) {
      if (live[index] !== 1) continue;
      const edge = graph.edges[index];
      const cx = graph.east[edge.a];
      const cz = graph.north[edge.a];
      const dx = graph.east[edge.b];
      const dz = graph.north[edge.b];
      const cdx = dx - cx;
      const cdz = dz - cz;
      const denom = abx * cdz - abz * cdx;
      if (Math.abs(denom) < 1e-6) continue;
      const t = ((cx - x0) * cdz - (cz - z0) * cdx) / denom;
      const u = ((cx - x0) * abz - (cz - z0) * abx) / denom;
      if (t > 0.08 && t < 0.92 && u > 0.08 && u < 0.92) return true;
    }
    return false;
  };
  const advanceAlong = (tip: number, angle: number, foodNode: number) => {
    if (foodNode >= 0) {
      const gap = Math.hypot(graph.east[foodNode] - graph.east[tip], graph.north[foodNode] - graph.north[tip]);
      if (
        gap > 8 && gap < 26
        && segmentOk(graph.east[tip], graph.north[tip], graph.east[foodNode], graph.north[foodNode], true)
        && !crossesVein(graph.east[tip], graph.north[tip], graph.east[foodNode], graph.north[foodNode])
      ) {
        joinNodes(tip, foodNode);
        return true;
      }
    }
    let unmet = 0;
    for (const node of food) if (label[node] < 0) unmet += 1;
    const partner = unmet > 3 ? -1 : roomPartner(tip);
    if (
      partner >= 0
      && segmentOk(graph.east[tip], graph.north[tip], graph.east[partner], graph.north[partner], terminalNode(partner))
      && !crossesVein(graph.east[tip], graph.north[tip], graph.east[partner], graph.north[partner])
    ) {
      joinNodes(tip, partner);
      return true;
    }
    const place = (aim: number, step: number) => {
      const x = graph.east[tip] + Math.cos(aim) * step;
      const z = graph.north[tip] + Math.sin(aim) * step;
      if (!segmentOk(graph.east[tip], graph.north[tip], x, z, false) || pointTaken(x, z)) return false;
      if (crossesVein(graph.east[tip], graph.north[tip], x, z)) return false;
      joinNodes(tip, appendNode(x, z));
      return true;
    };
    for (const turn of [0, 0.14, -0.14, 0.28, -0.28]) {
      for (const step of [28, 22, 16]) {
        if (place(angle + turn, step)) return true;
      }
    }
    let centerX = 0;
    let centerZ = 0;
    for (const node of food) {
      centerX += graph.east[node];
      centerZ += graph.north[node];
    }
    const inward = Math.atan2(
      centerZ / Math.max(1, food.length) - graph.north[tip],
      centerX / Math.max(1, food.length) - graph.east[tip],
    );
    for (const step of [22, 16]) {
      if (place(inward, step)) return true;
    }
    if (foodNode >= 0) {
      const gap = Math.hypot(graph.east[foodNode] - graph.east[tip], graph.north[foodNode] - graph.north[tip]);
      if (gap < 55) {
        const bearing = Math.atan2(graph.north[foodNode] - graph.north[tip], graph.east[foodNode] - graph.east[tip]);
        for (const turn of [0, 0.3, -0.3]) {
          for (const step of [12, 8]) {
            if (place(bearing + turn, step)) return true;
          }
        }
      }
    }
    return false;
  };

  tips.sort((left, right) => runLength(right) - runLength(left) || left - right);
  const assignedFood = new Set<number>();
  const assignedTip = new Set<number>();
  const pairs: { tip: number; foodNode: number; distance: number }[] = [];
  for (const tip of tips) {
    for (const foodNode of food) {
      pairs.push({
        tip,
        foodNode,
        distance: Math.hypot(graph.east[tip] - graph.east[foodNode], graph.north[tip] - graph.north[foodNode]),
      });
    }
  }
  const quiet = new Map<number, number>();
  for (const foodNode of food) {
    let nearest = 200;
    for (let index = 0; index < graph.edges.length; index += 1) {
      if (live[index] !== 1) continue;
      const edge = graph.edges[index];
      const midX = (graph.east[edge.a] + graph.east[edge.b]) * 0.5;
      const midZ = (graph.north[edge.a] + graph.north[edge.b]) * 0.5;
      const dist = Math.hypot(midX - graph.east[foodNode], midZ - graph.north[foodNode]);
      if (dist < nearest) nearest = dist;
    }
    quiet.set(foodNode, nearest);
  }
  pairs.sort((left, right) => (
    left.distance - (quiet.get(left.foodNode) ?? 0) * 0.8
  ) - (
    right.distance - (quiet.get(right.foodNode) ?? 0) * 0.8
  ) || left.tip - right.tip);
  const targetOf = new Map<number, number>();
  for (const pair of pairs) {
    if (assignedTip.has(pair.tip) || assignedFood.has(pair.foodNode)) continue;
    assignedTip.add(pair.tip);
    assignedFood.add(pair.foodNode);
    targetOf.set(pair.tip, pair.foodNode);
  }

  const forked = new Set<number>();
  const served = new Set<number>();
  for (const tip of tips) {
    const foodNode = targetOf.get(tip);
    if (foodNode == null) continue;
    const before = runLength(tip);
    const mark = label[tip];
    if (!contains) {
      const forward = pick(choicesFor(tip, foodNode, 0.64));
      const turned = !forward || forward.foodAlign <= 0 ? pick(choicesFor(tip, foodNode, 0.2)) : null;
      const primary = turned && turned.foodAlign > (forward?.foodAlign ?? -1) ? turned : forward;
      if (!primary) continue;
      if (primary.foodAlign > 0) served.add(foodNode);
      const orphan = food.find((node) => !assignedFood.has(node));
      const branch = before >= 4 && orphan != null && !forked.has(mark)
        ? choicesFor(tip, orphan, 0.2).find((item) => {
          if (item.edge === primary.edge || item.into === primary.into) return false;
          const spread = item.x * primary.x + item.z * primary.z;
          return spread < 0.84 && spread > 0.2 && item.score > 0.4;
        }) ?? null
        : null;
      claim(primary.edge, tip);
      if (!branch || orphan == null || chordIsLive(primary.into, branch.into)) continue;
      claim(branch.edge, tip);
      assignedFood.add(orphan);
      served.add(orphan);
      forked.add(mark);
      continue;
    }
    const root = veinRoot(tip);
    const angle = aimAngle(tip, foodNode);
    if (!advanceAlong(tip, angle, foodNode)) continue;
    served.add(foodNode);
    const orphan = food.find((node) => !assignedFood.has(node));
    if (before < 8 || orphan == null || forked.has(root) || (quiet.get(orphan) ?? 0) < 36) continue;
    const side = unit(root + 9) < 0.5 ? 1 : -1;
    if (!advanceAlong(tip, angle + side * 0.55, orphan)) continue;
    forked.add(root);
    assignedFood.add(orphan);
    served.add(orphan);
  }

  if (contains) {
    const usedTip = new Set<number>();
    const usedFood = new Set<number>();
    for (let pass = 0; pass < 2; pass += 1) {
      let rescueTip = -1;
      let rescueFood = -1;
      let rescueScore = -1;
      for (const foodNode of food) {
        if (served.has(foodNode) || usedFood.has(foodNode) || label[foodNode] >= 0) continue;
        const lonely = quiet.get(foodNode) ?? 0;
        for (let tip = 0; tip < graph.east.length; tip += 1) {
          if (usedTip.has(tip) || body[tip] !== 1 || label[tip] < 0) continue;
          let degree = 0;
          for (const link of graph.neighbors[tip]) if (live[link.edge] === 1) degree += 1;
          if (degree > 1) continue;
          const dist = Math.hypot(graph.east[tip] - graph.east[foodNode], graph.north[tip] - graph.north[foodNode]);
          const score = lonely * 1.4 - dist;
          if (score <= rescueScore) continue;
          rescueTip = tip;
          rescueFood = foodNode;
          rescueScore = score;
        }
      }
      if (rescueTip < 0 || rescueFood < 0) break;
      usedTip.add(rescueTip);
      usedFood.add(rescueFood);
      advanceAlong(rescueTip, aimAngle(rescueTip, rescueFood), rescueFood);
    }
  }
}

function foodReached(graph: FlowGraph) {
  const label = livingLabels(graph);
  let pending = 0;
  for (const node of graph.attractorAt) {
    if (node < 0) continue;
    if (label[node] < 0) pending += 1;
  }
  return pending === 0 && countLinked(graph.attractorAt) > 0;
}

/** True when every reached attractor sits in the same surviving body. */
function attractorsShareBody(graph: FlowGraph) {
  const label = livingLabels(graph);
  let shared = -1;
  for (const node of graph.attractorAt) {
    if (node < 0) continue;
    if (label[node] < 0) return false;
    if (shared < 0) shared = label[node];
    else if (label[node] !== shared) return false;
  }
  return shared >= 0;
}

function livingLabels(graph: FlowGraph) {
  const count = graph.east.length;
  const label = new Int32Array(count);
  label.fill(-1);
  let components = 0;
  const seed = (start: number) => {
    if (start < 0 || label[start] >= 0) return;
    const stack = [start];
    label[start] = components;
    while (stack.length) {
      const node = stack.pop();
      if (node == null) break;
      for (const link of graph.neighbors[node]) {
        if (label[link.to] >= 0) continue;
        if (graph.edges[link.edge].conductivity < FLOW_SURVIVE) continue;
        label[link.to] = components;
        stack.push(link.to);
      }
    }
    components += 1;
  };
  for (const node of graph.sourceAt) seed(node);
  for (let start = 0; start < count; start += 1) {
    let alive = false;
    for (const link of graph.neighbors[start]) {
      if (graph.edges[link.edge].conductivity >= FLOW_SURVIVE) {
        alive = true;
        break;
      }
    }
    if (alive) seed(start);
  }
  return label;
}

/**
 * After food is reached, grow from one attractor body toward the next
 * along open edges. The join is a real path in the parcel, not a drawn link.
 */
function joinAttractors(graph: FlowGraph) {
  const count = graph.east.length;
  const label = livingLabels(graph);
  const attractorComponent = new Map<number, number>();
  for (const node of graph.attractorAt) {
    if (node < 0 || label[node] < 0) continue;
    if (!attractorComponent.has(label[node])) attractorComponent.set(label[node], node);
  }
  if (attractorComponent.size < 2) return;
  const origin = attractorComponent.keys().next().value;
  if (origin == null) return;
  const dist = new Float64Array(count);
  dist.fill(Number.POSITIVE_INFINITY);
  const parent = new Int32Array(count);
  parent.fill(-1);
  const used = new Uint8Array(count);
  for (let node = 0; node < count; node += 1) {
    if (label[node] === origin) dist[node] = 0;
  }
  let found = -1;
  for (;;) {
    let best = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let node = 0; node < count; node += 1) {
      if (used[node] !== 0 || dist[node] >= bestDist) continue;
      best = node;
      bestDist = dist[node];
    }
    if (best < 0) break;
    used[best] = 1;
    const mark = label[best];
    if (bestDist > 0 && mark >= 0 && mark !== origin && attractorComponent.has(mark)) {
      found = best;
      break;
    }
    for (const link of graph.neighbors[best]) {
      if (used[link.to] !== 0) continue;
      const edge = graph.edges[link.edge];
      const cost = dist[best] + (1.2 - edge.priority);
      if (cost < dist[link.to]) {
        dist[link.to] = cost;
        parent[link.to] = best;
      }
    }
  }
  if (found < 0) return;
  const chain: number[] = [];
  let cursor = found;
  while (cursor >= 0) {
    chain.push(cursor);
    if (parent[cursor] < 0) break;
    cursor = parent[cursor];
  }
  chain.reverse();
  let opened = 0;
  for (let index = 0; index < chain.length - 1 && opened < JOIN_EDGES; index += 1) {
    let edge: FlowEdge | null = null;
    for (const link of graph.neighbors[chain[index]]) {
      if (link.to === chain[index + 1]) {
        edge = graph.edges[link.edge];
        break;
      }
    }
    if (!edge || edge.conductivity >= FLOW_SURVIVE) continue;
    edge.conductivity = FLOW_SHEET * (0.75 + edge.priority * 0.45);
    opened += 1;
  }
}

function supplyFlux(graph: FlowGraph) {
  const flux = new Float64Array(graph.east.length);
  const sourceCount = countLinked(graph.sourceAt);
  const attractorCount = countLinked(graph.attractorAt);
  if (sourceCount > 0) {
    for (const node of graph.sourceAt) if (node >= 0) flux[node] += 1 / sourceCount;
  }
  if (attractorCount > 0) {
    for (const node of graph.attractorAt) if (node >= 0) flux[node] -= 1 / attractorCount;
  }
  return flux;
}

function flowAmount(graph: FlowGraph, flux: Float64Array, step: number) {
  const pressure = solvePressure(graph, flux, step);
  const amount = new Float64Array(graph.edges.length);
  for (let index = 0; index < graph.edges.length; index += 1) {
    const edge = graph.edges[index];
    if (!conducts(edge.conductivity)) continue;
    const drop = pressure[edge.a] - pressure[edge.b];
    amount[index] = Math.abs((edge.conductivity / edge.length) * drop);
  }
  return amount;
}

function meanFlow(amount: Float64Array) {
  let mean = 0;
  let living = 0;
  for (const value of amount) {
    if (value <= 0) continue;
    mean += value;
    living += 1;
  }
  return living > 0 ? mean / living : 1;
}

/**
 * Drops the lighter edge of a short loop.
 * Tips and the paths that join attractors stay, so the sheet does not remain a lattice.
 */
function shedRedundant(graph: FlowGraph) {
  for (let pass = 0; pass < 4; pass += 1) {
    const degree = new Uint16Array(graph.east.length);
    for (const edge of graph.edges) {
      if (edge.conductivity < FLOW_SURVIVE) continue;
      degree[edge.a] += 1;
      degree[edge.b] += 1;
    }
    const candidates: number[] = [];
    for (let index = 0; index < graph.edges.length; index += 1) {
      const edge = graph.edges[index];
      if (edge.conductivity < FLOW_SURVIVE) continue;
      if (degree[edge.a] < 2 || degree[edge.b] < 2) continue;
      candidates.push(index);
    }
    candidates.sort((left, right) => graph.edges[left].conductivity - graph.edges[right].conductivity || left - right);
    let removed = 0;
    for (const index of candidates) {
      const edge = graph.edges[index];
      if (edge.conductivity < FLOW_SURVIVE) continue;
      if (degree[edge.a] < 2 || degree[edge.b] < 2) continue;
      if (!closesShortLoop(graph, edge.a, edge.b, index)) continue;
      edge.conductivity = FLOW_FLOOR;
      degree[edge.a] -= 1;
      degree[edge.b] -= 1;
      removed += 1;
    }
    if (removed === 0) break;
  }
}

function closesShortLoop(graph: FlowGraph, from: number, to: number, skip: number) {
  const depth = new Int16Array(graph.east.length);
  depth.fill(-1);
  const queue = [from];
  depth[from] = 0;
  let head = 0;
  while (head < queue.length) {
    const node = queue[head];
    head += 1;
    if (depth[node] >= 5) continue;
    for (const link of graph.neighbors[node]) {
      if (link.edge === skip) continue;
      if (graph.edges[link.edge].conductivity < FLOW_SURVIVE) continue;
      if (link.to === to) return true;
      if (depth[link.to] >= 0) continue;
      depth[link.to] = depth[node] + 1;
      queue.push(link.to);
    }
  }
  return false;
}

/** Flow from each attractor toward the others, so the tubes between them stay. */
function attractorFlow(graph: FlowGraph, step: number) {
  const amount = new Float64Array(graph.edges.length);
  const nodes: number[] = [];
  const seen = new Set<number>();
  for (const node of graph.attractorAt) {
    if (node < 0 || seen.has(node)) continue;
    seen.add(node);
    nodes.push(node);
  }
  if (nodes.length < 2) return amount;
  const share = 1 / (nodes.length - 1);
  for (const origin of nodes) {
    const flux = new Float64Array(graph.east.length);
    flux[origin] += 1;
    for (const other of nodes) if (other !== origin) flux[other] -= share;
    const part = flowAmount(graph, flux, step);
    for (let index = 0; index < amount.length; index += 1) {
      if (part[index] > amount[index]) amount[index] = part[index];
    }
  }
  return amount;
}


function solvePressure(graph: FlowGraph, flux: Float64Array, step: number) {
  const count = graph.east.length;
  const pressure = new Float64Array(count);
  if (count === 0 || graph.edges.length === 0) return pressure;
  const component = components(graph, step);
  const groups = new Map<number, number[]>();
  for (let index = 0; index < count; index += 1) {
    const id = component[index];
    const list = groups.get(id);
    if (list) list.push(index);
    else groups.set(id, [index]);
  }
  for (const nodes of groups.values()) {
    let pin = -1;
    let hasSource = false;
    let hasAttractor = false;
    for (const node of graph.sourceAt) {
      if (node >= 0 && component[node] === component[nodes[0]]) {
        hasSource = true;
        if (pin < 0) pin = node;
      }
    }
    for (const node of graph.attractorAt) {
      if (node >= 0 && component[node] === component[nodes[0]]) hasAttractor = true;
    }
    if (!hasSource || !hasAttractor || pin < 0) continue;
    conjugate(graph, flux, pressure, pin, nodes, step);
  }
  return pressure;
}

function components(graph: FlowGraph, step: number) {
  const label = new Int32Array(graph.east.length);
  label.fill(-1);
  let next = 0;
  for (let start = 0; start < label.length; start += 1) {
    if (label[start] >= 0) continue;
    const stack = [start];
    label[start] = next;
    while (stack.length) {
      const node = stack.pop();
      if (node == null) break;
      for (const link of graph.neighbors[node]) {
        if (!conducts(graph.edges[link.edge].conductivity)) continue;
        if (label[link.to] >= 0) continue;
        label[link.to] = next;
        stack.push(link.to);
      }
    }
    next += 1;
  }
  return label;
}

function conjugate(graph: FlowGraph, flux: Float64Array, pressure: Float64Array, pin: number, nodes: readonly number[], step: number) {
  const count = graph.east.length;
  const use = new Uint8Array(count);
  for (const node of nodes) use[node] = 1;
  const residual = new Float64Array(count);
  const direction = new Float64Array(count);
  const product = new Float64Array(count);
  for (const node of nodes) {
    if (node === pin) continue;
    residual[node] = flux[node];
    direction[node] = flux[node];
  }
  let previous = dot(residual, residual, use);
  if (previous < 1e-18) return;
  for (let iteration = 0; iteration < SOLVER_ITERATIONS; iteration += 1) {
    apply(graph, direction, product, pin, use, step);
    const slope = dot(direction, product, use);
    if (Math.abs(slope) < 1e-18) break;
    const alpha = previous / slope;
    let next = 0;
    for (const node of nodes) {
      if (node === pin) continue;
      pressure[node] += alpha * direction[node];
      residual[node] -= alpha * product[node];
      next += residual[node] * residual[node];
    }
    if (next < 1e-16) break;
    const beta = next / previous;
    for (const node of nodes) {
      if (node === pin) continue;
      direction[node] = residual[node] + beta * direction[node];
    }
    previous = next;
  }
}

function apply(graph: FlowGraph, input: Float64Array, output: Float64Array, pin: number, use: Uint8Array, step: number) {
  output.fill(0);
  for (let node = 0; node < graph.east.length; node += 1) {
    if (use[node] === 0) continue;
    if (node === pin) {
      output[node] = input[node];
      continue;
    }
    let diagonal = 0;
    let off = 0;
    for (const link of graph.neighbors[node]) {
      if (!conducts(graph.edges[link.edge].conductivity)) continue;
      const weight = graph.edges[link.edge].conductivity / graph.edges[link.edge].length;
      diagonal += weight;
      if (link.to !== pin && use[link.to] === 1) off += weight * input[link.to];
    }
    output[node] = diagonal * input[node] - off;
  }
}

function dot(left: Float64Array, right: Float64Array, use: Uint8Array) {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1) {
    if (use[index] === 0) continue;
    sum += left[index] * right[index];
  }
  return sum;
}

function reachable(graph: FlowGraph, surviving: readonly number[]) {
  const neighbors: number[][] = graph.east.length ? Array.from({ length: graph.east.length }, () => []) : [];
  for (const index of surviving) {
    const edge = graph.edges[index];
    neighbors[edge.a].push(edge.b);
    neighbors[edge.b].push(edge.a);
  }
  const seen = new Set<number>();
  const stack: number[] = [];
  for (const node of graph.sourceAt) {
    if (node >= 0 && !seen.has(node)) {
      seen.add(node);
      stack.push(node);
    }
  }
  while (stack.length) {
    const node = stack.pop() ?? 0;
    for (const next of neighbors[node] ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(next);
    }
  }
  return seen;
}

function branchCount(graph: FlowGraph, surviving: readonly number[]) {
  const degree = new Uint16Array(graph.east.length);
  for (const index of surviving) {
    const edge = graph.edges[index];
    degree[edge.a] += 1;
    degree[edge.b] += 1;
  }
  let branches = 0;
  for (const value of degree) if (value >= 3) branches += 1;
  return branches;
}

/** Writes surviving conductivity into a trail-sized raster. Closed cells stay empty. Values are conductivity, capped for display. */
export function rasterFlow(
  state: FlowState,
  target: Float32Array | number[],
  frame: { minX: number; minZ: number; width: number; depth: number },
  inkSize: number,
  open: Uint8Array,
  displayFloor = FLOW_SURVIVE,
) {
  target.fill(0);
  const { graph } = state;
  let maskBreaks = 0;
  for (const edge of graph.edges) {
    if (edge.conductivity < displayFloor) continue;
    const value = Math.min(FLOW_CAP, edge.conductivity);
    const radius = 0.7 + 1.15 * Math.sqrt(value / FLOW_CAP);
    maskBreaks += stampTube(
      target,
      graph.east[edge.a],
      graph.north[edge.a],
      graph.east[edge.b],
      graph.north[edge.b],
      value,
      radius,
      frame,
      inkSize,
      open,
    );
  }
  state.maskBreaks = maskBreaks;
}

function stampTube(
  target: Float32Array | number[],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  value: number,
  radius: number,
  frame: { minX: number; minZ: number; width: number; depth: number },
  inkSize: number,
  open: Uint8Array,
) {
  const ax = ((x0 - frame.minX) / frame.width) * inkSize;
  const ay = ((z0 - frame.minZ) / frame.depth) * inkSize;
  const bx = ((x1 - frame.minX) / frame.width) * inkSize;
  const by = ((z1 - frame.minZ) / frame.depth) * inkSize;
  const length = Math.hypot(bx - ax, by - ay);
  const steps = Math.max(1, Math.ceil(length));
  const reach = Math.ceil(radius);
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    const x0i = Math.max(0, Math.floor(x - reach));
    const x1i = Math.min(inkSize - 1, Math.ceil(x + reach));
    const y0i = Math.max(0, Math.floor(y - reach));
    const y1i = Math.min(inkSize - 1, Math.ceil(y + reach));
    for (let py = y0i; py <= y1i; py += 1) {
      for (let px = x0i; px <= x1i; px += 1) {
        if (Math.hypot(px + 0.5 - x, py + 0.5 - y) > radius) continue;
        const index = py * inkSize + px;
        if (open[index] !== 1) continue;
        if (value > target[index]) target[index] = value;
      }
    }
  }
  return 0;
}

/** Counts surviving edges whose centerline leaves the open mask. */
export function auditFlowMask(
  state: FlowState,
  frame: { minX: number; minZ: number; width: number; depth: number },
  inkSize: number,
  open: Uint8Array,
  cellFeet: number,
) {
  const inside = (east: number, north: number) => cellOpen(east, north, frame, inkSize, open);
  let breaks = 0;
  for (const edge of state.graph.edges) {
    if (edge.conductivity < FLOW_SURVIVE) continue;
    if (!segmentOpen(state.graph.east[edge.a], state.graph.north[edge.a], state.graph.east[edge.b], state.graph.north[edge.b], inside, cellFeet)) breaks += 1;
  }
  state.maskBreaks = breaks;
  return breaks;
}

export function survivingPoints(state: FlowState) {
  const graph = state.graph;
  const points: { x: number; z: number }[] = [];
  for (const edge of graph.edges) {
    if (edge.conductivity < FLOW_SURVIVE) continue;
    points.push({
      x: (graph.east[edge.a] + graph.east[edge.b]) / 2,
      z: (graph.north[edge.a] + graph.north[edge.b]) / 2,
    });
  }
  return points;
}

export type FlowRoute = {
  id: string;
  length: number;
  points: { x: number; z: number }[];
};

/** Shortest surviving route from any source to each attractor. Length is site feet along the tubes. */
export function attractorRoutes(state: FlowState): FlowRoute[] {
  const graph = state.graph;
  const count = graph.east.length;
  const neighbors: { to: number; length: number }[][] = Array.from({ length: count }, () => []);
  for (const edge of graph.edges) {
    if (edge.conductivity < FLOW_SURVIVE) continue;
    neighbors[edge.a].push({ to: edge.b, length: edge.length });
    neighbors[edge.b].push({ to: edge.a, length: edge.length });
  }
  const distance = new Float64Array(count);
  distance.fill(Number.POSITIVE_INFINITY);
  const previous = new Int32Array(count);
  previous.fill(-1);
  const settled = new Uint8Array(count);
  for (const node of graph.sourceAt) if (node >= 0) distance[node] = 0;
  for (let step = 0; step < count; step += 1) {
    let best = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < count; index += 1) {
      if (settled[index] === 1 || distance[index] >= bestDistance) continue;
      best = index;
      bestDistance = distance[index];
    }
    if (best < 0) break;
    settled[best] = 1;
    for (const link of neighbors[best]) {
      const next = distance[best] + link.length;
      if (next >= distance[link.to]) continue;
      distance[link.to] = next;
      previous[link.to] = best;
    }
  }
  return graph.attractorIds.map((id, index) => {
    const node = graph.attractorAt[index];
    if (node < 0 || !Number.isFinite(distance[node])) return { id, length: Infinity, points: [] };
    const chain: number[] = [];
    for (let cursor = node; cursor >= 0; cursor = previous[cursor]) {
      chain.push(cursor);
      if (distance[cursor] === 0) break;
    }
    chain.reverse();
    return {
      id,
      length: distance[node],
      points: chain.map((item) => ({ x: graph.east[item], z: graph.north[item] })),
    };
  });
}
