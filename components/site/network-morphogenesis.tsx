"use client";

import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, Color, DoubleSide, ShaderMaterial } from "three";
import type { XZ } from "@/lib/skill5/site-model";
import type { NetworkFootprint } from "./site-network-domain";
import { createSiteNetworkStudy, type NetworkNode } from "./site-network";
import { FLOW_SURVIVE } from "./site-network-flow";

export const MORPH_STAGES = {
  discretization: {
    title: "Discretization",
    text: "Open ground becomes the field the veins can cross.",
  },
  exploration: {
    title: "Exploration",
    text: "Veins extend toward unreached terminals, branching and merging as the network develops.",
  },
  coalescence: {
    title: "Coalescence",
    text: "Separate growths join into one body.",
  },
  reinforcement: {
    title: "Reinforcement",
    text: "Flow thickens the trunks. Larger courts remain.",
  },
  pruning: {
    title: "Pruning",
    text: "Thin branches fade. The larger courts stay.",
  },
  resolution: {
    title: "Resolution",
    text: "The veins that remain after refinement.",
  },
} as const;

export type MorphStage = keyof typeof MORPH_STAGES;

export const MORPH_STAGE_ORDER: readonly MorphStage[] = [
  "discretization",
  "exploration",
  "coalescence",
  "reinforcement",
  "pruning",
  "resolution",
];

/** How long a stage stays on screen at 1×. Visible change inside the stage shares it. */
const STAGE_HOLD_MS: Record<MorphStage, number> = {
  discretization: 3400,
  exploration: 48000,
  coalescence: 8000,
  reinforcement: 18000,
  pruning: 18000,
  resolution: 5200,
};

export function morphStageCounts(frames: readonly { stage: MorphStage }[]) {
  const counts: Record<MorphStage, number> = {
    discretization: 0,
    exploration: 0,
    coalescence: 0,
    reinforcement: 0,
    pruning: 0,
    resolution: 0,
  };
  for (const frame of frames) counts[frame.stage] += 1;
  return counts;
}

export type MorphRelation = {
  /** Its own recorded pass, work that happened inside another pass, or work that did not run. */
  role: "pass" | "within" | "absent";
  host: MorphStage | null;
};

const PASS: MorphRelation = { role: "pass", host: null };

function endpointKey(x: number, z: number) {
  return `${Math.round(x * 10) / 10}:${Math.round(z * 10) / 10}`;
}

function lastStageFrame(frames: readonly MorphFrame[], stage: MorphStage) {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    if (frames[index].stage === stage) return frames[index];
  }
  return null;
}

/** How the attractors sit on one recorded frame. Reading the stored edges does not step the solver. */
function attractorBodies(edges: Float32Array, attractors: readonly { x: number; z: number }[]) {
  const parent = new Map<string, string>();
  const place = new Map<string, { x: number; z: number }>();
  const find = (id: string): string => {
    const next = parent.get(id);
    if (!next || next === id) return id;
    const root = find(next);
    parent.set(id, root);
    return root;
  };
  const ensure = (id: string, x: number, z: number) => {
    if (!parent.has(id)) parent.set(id, id);
    if (!place.has(id)) place.set(id, { x, z });
  };
  for (let index = 0; index < edges.length; index += 5) {
    const a = endpointKey(edges[index], edges[index + 1]);
    const b = endpointKey(edges[index + 2], edges[index + 3]);
    ensure(a, edges[index], edges[index + 1]);
    ensure(b, edges[index + 2], edges[index + 3]);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const roots = new Set<string>();
  let touched = 0;
  for (const point of attractors) {
    let best: string | null = null;
    let bestDist = 8;
    for (const [id, coord] of place) {
      const dist = Math.hypot(coord.x - point.x, coord.z - point.z);
      if (dist <= bestDist) {
        bestDist = dist;
        best = id;
      }
    }
    if (!best) continue;
    touched += 1;
    roots.add(find(best));
  }
  return { touched, roots: roots.size, total: attractors.length };
}

function conductivitySpan(edges: Float32Array) {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (let index = 4; index < edges.length; index += 5) {
    const value = edges[index];
    if (value < min) min = value;
    if (value > max) max = value;
    count += 1;
  }
  return count > 0 ? { min, max } : null;
}

/**
 * Names passes that were recorded, work that ran inside another recorded pass,
 * and work that did not run. It does not invent a pass.
 */
export function morphStageRelations(
  frames: readonly MorphFrame[],
  terminals: readonly { x: number; z: number; kind: string }[],
): Record<MorphStage, MorphRelation> {
  const counts = morphStageCounts(frames);
  const relations = {
    discretization: counts.discretization > 0 ? PASS : { role: "absent", host: null },
    exploration: counts.exploration > 0 ? PASS : { role: "absent", host: null },
    coalescence: counts.coalescence > 0 ? PASS : { role: "absent", host: null },
    reinforcement: counts.reinforcement > 0 ? PASS : { role: "absent", host: null },
    pruning: counts.pruning > 0 ? PASS : { role: "absent", host: null },
    resolution: counts.resolution > 0 ? PASS : { role: "absent", host: null },
  } satisfies Record<MorphStage, MorphRelation>;
  const attractors = terminals.filter((point) => point.kind === "attractor");
  const explored = lastStageFrame(frames, "exploration");
  const refined = lastStageFrame(frames, "resolution") ?? lastStageFrame(frames, "pruning");
  if (counts.coalescence === 0) {
    const early = explored ? attractorBodies(explored.edges, attractors) : null;
    const late = refined ? attractorBodies(refined.edges, attractors) : null;
    if (early && early.total > 0 && early.touched === early.total && early.roots === 1) {
      relations.coalescence = { role: "within", host: "exploration" };
    } else if (
      counts.pruning > 0
      && early
      && late
      && (late.touched > early.touched || (late.roots > 0 && late.roots < early.roots))
    ) {
      relations.coalescence = { role: "within", host: "pruning" };
    }
  }
  if (counts.reinforcement === 0 && counts.pruning > 0) {
    const before = explored ? conductivitySpan(explored.edges) : null;
    const after = refined ? conductivitySpan(refined.edges) : null;
    const spread = !!after && after.max - after.min > 0.05;
    const shifted = !!before && !!after && Math.abs(after.max - before.max) > 0.05;
    if (spread || shifted) relations.reinforcement = { role: "within", host: "pruning" };
  }
  return relations;
}

/** x0, z0, x1, z1, conductivity, repeating. */
export type MorphFrame = {
  stage: MorphStage;
  edges: Float32Array;
};

export type MorphPace = {
  paused: () => boolean;
  aborted: () => boolean;
};

/**
 * Runs the existing stepper on a temporary study.
 * Nothing here writes iteration 160 or the saved archive.
 */
export async function recordMorphogenesis(
  input: {
    parcel: readonly XZ[];
    water: readonly XZ[];
    buildings: readonly NetworkFootprint[];
    nodes: readonly NetworkNode[];
    seed: number;
  },
  pace: MorphPace,
  onFrame: (frame: MorphFrame) => void,
): Promise<MorphFrame[] | null> {
  const study = createSiteNetworkStudy(input.parcel, input.water, {
    seed: input.seed,
    nodes: input.nodes,
    persist: false,
    buildings: input.buildings,
  });
  study.openDemonstration();
  const frames: MorphFrame[] = [];
  const push = (frame: MorphFrame) => {
    frames.push(frame);
    onFrame(frame);
  };
  push({ stage: "discretization", edges: study.copyDemonstrationEdges(0) });
  if (pace.aborted()) return null;
  let guard = 0;
  let settled = false;
  while (!settled && guard < 400) {
    if (pace.aborted()) return null;
    while (pace.paused()) {
      if (pace.aborted()) return null;
      await sleep(40);
    }
    const step = study.stepDemonstration();
    push({ stage: step.stage, edges: study.copyDemonstrationEdges(FLOW_SURVIVE) });
    settled = step.settled;
    guard += 1;
    if (guard % 8 === 0) await sleep(0);
  }
  if (pace.aborted()) return null;
  const pruning: MorphFrame[] = [];
  let pruneSamples = 0;
  study.refineDemonstration(() => {
    pruneSamples += 1;
    if (pruneSamples % 4 !== 0) return;
    pruning.push({ stage: "pruning", edges: study.copyDemonstrationEdges(FLOW_SURVIVE) });
  });
  for (const frame of pruning) {
    if (pace.aborted()) return null;
    push(frame);
  }
  push({ stage: "resolution", edges: study.copyDemonstrationEdges(FLOW_SURVIVE) });
  return frames;
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

const WHITE = "#f2f2ee";
const TEAL = "#49d7de";
const Y = 2.5;

type DrawnEdge = {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  key: string;
  a: string;
  b: string;
  conductivity: number;
};

type SettledEdge = DrawnEdge & { from: number; to: number };

type FreshEdge = DrawnEdge & { anchorX: number; anchorZ: number; tipX: number; tipZ: number };

type Presentation = {
  faint: boolean;
  leavingFaint: boolean;
  settled: SettledEdge[];
  fresh: FreshEdge[];
  leaving: DrawnEdge[];
};

function ease(value: number) {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

function nodeKey(x: number, z: number) {
  return `${Math.round(x * 10) / 10}:${Math.round(z * 10) / 10}`;
}

function readEdges(edges: Float32Array) {
  const out: DrawnEdge[] = [];
  for (let index = 0; index < edges.length; index += 5) {
    const x0 = edges[index];
    const z0 = edges[index + 1];
    const x1 = edges[index + 2];
    const z1 = edges[index + 3];
    const a = nodeKey(x0, z0);
    const b = nodeKey(x1, z1);
    if (a === b) continue;
    out.push({
      x0,
      z0,
      x1,
      z1,
      a,
      b,
      key: a < b ? `${a}|${b}` : `${b}|${a}`,
      conductivity: edges[index + 4],
    });
  }
  return out;
}

function edgeLength(edge: DrawnEdge) {
  return Math.hypot(edge.x1 - edge.x0, edge.z1 - edge.z0);
}

/** Feet of vein that appear, leave, or change thickness. The solver record stays intact. */
function frameMotion(previous: MorphFrame | null, frame: MorphFrame) {
  const living = (edges: Float32Array) => readEdges(edges).filter((edge) => edge.conductivity >= FLOW_SURVIVE);
  const current = living(frame.edges);
  if (!previous) {
    let length = 0;
    for (const edge of current) length += edgeLength(edge);
    return length;
  }
  const prior = living(previous.edges);
  const priorByKey = new Map(prior.map((edge) => [edge.key, edge]));
  const seen = new Set<string>();
  let motion = 0;
  for (const edge of current) {
    seen.add(edge.key);
    const before = priorByKey.get(edge.key);
    const length = edgeLength(edge);
    if (!before) {
      motion += length;
      continue;
    }
    motion += Math.abs(edge.conductivity - before.conductivity) * length;
  }
  for (const edge of prior) {
    if (seen.has(edge.key)) continue;
    motion += edgeLength(edge);
  }
  return motion;
}

/**
 * Hold for each stored frame, in milliseconds.
 * A stage's presentation time is shared by the frames that actually change the picture.
 * Unchanged frames get none, so playback leaves the stage when its operation stops.
 */
export function morphPlaybackHolds(frames: readonly MorphFrame[], speed: 1 | 2 | 4) {
  const holds = frames.map(() => 0);
  let start = 0;
  while (start < frames.length) {
    const stage = frames[start].stage;
    let end = start + 1;
    while (end < frames.length && frames[end].stage === stage) end += 1;
    let total = 0;
    const weights: number[] = [];
    for (let index = start; index < end; index += 1) {
      const motion = frameMotion(index > 0 ? frames[index - 1] : null, frames[index]);
      weights.push(motion);
      total += motion;
    }
    const budget = STAGE_HOLD_MS[stage] / speed;
    const span = end - start;
    if (total <= 0.5) {
      if (span === 1) holds[start] = budget;
    } else {
      for (let index = start; index < end; index += 1) {
        const motion = weights[index - start];
        if (motion > 0.5) holds[index] = budget * (motion / total);
      }
    }
    start = end;
  }
  return holds;
}

function veinWidth(conductivity: number, faint: boolean) {
  if (faint) return 1.15;
  const t = Math.min(1, Math.max(0, conductivity));
  // Readable at the survival floor, and the zoning stroke once a trunk is fully reinforced.
  return 1.85 + t * 3.8;
}

function presentFrames(frame: MorphFrame, previous: MorphFrame | null): Presentation {
  const current = readEdges(frame.edges);
  if (frame.stage === "discretization" || !previous) {
    return {
      faint: frame.stage === "discretization",
      leavingFaint: false,
      settled: current.map((edge) => ({ ...edge, from: edge.conductivity, to: edge.conductivity })),
      fresh: [],
      leaving: [],
    };
  }
  const before = readEdges(previous.edges);
  const previousByKey = new Map(before.map((edge) => [edge.key, edge]));
  const currentKeys = new Set(current.map((edge) => edge.key));
  const nodes = new Set<string>();
  for (const edge of before) {
    nodes.add(edge.a);
    nodes.add(edge.b);
  }
  const settled: SettledEdge[] = [];
  const fresh: FreshEdge[] = [];
  for (const edge of current) {
    const prior = previousByKey.get(edge.key);
    if (prior) {
      settled.push({ ...edge, from: prior.conductivity, to: edge.conductivity });
      continue;
    }
    const keepStart = nodes.has(edge.a) || !nodes.has(edge.b);
    fresh.push({
      ...edge,
      anchorX: keepStart ? edge.x0 : edge.x1,
      anchorZ: keepStart ? edge.z0 : edge.z1,
      tipX: keepStart ? edge.x1 : edge.x0,
      tipZ: keepStart ? edge.z1 : edge.z0,
    });
  }
  return {
    faint: false,
    leavingFaint: previous.stage === "discretization",
    settled,
    fresh,
    leaving: before.filter((edge) => !currentKeys.has(edge.key)),
  };
}

function pushRibbon(
  positions: number[],
  uvs: number[],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  width0: number,
  width1: number,
  cap: boolean,
) {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const length = Math.hypot(dx, dz);
  if (length < 0.05 || width0 < 0.02 || width1 < 0.02) return;
  const ux = dx / length;
  const uz = dz / length;
  const overlap = Math.min(Math.max(width0, width1) * 0.38, length * 0.3);
  const startX = x0 - ux * overlap;
  const startZ = z0 - uz * overlap;
  const endX = x1 + ux * (cap ? 0 : overlap);
  const endZ = z1 + uz * (cap ? 0 : overlap);
  const half0 = width0 * 0.5;
  const half1 = width1 * 0.5;
  const left0X = startX - uz * half0;
  const left0Z = startZ + ux * half0;
  const right0X = startX + uz * half0;
  const right0Z = startZ - ux * half0;
  const left1X = endX - uz * half1;
  const left1Z = endZ + ux * half1;
  const right1X = endX + uz * half1;
  const right1Z = endZ - ux * half1;
  const center0X = startX;
  const center0Z = startZ;
  const center1X = endX;
  const center1Z = endZ;
  const tri = (ax: number, az: number, au: number, bx: number, bz: number, bu: number, cx: number, cz: number, cu: number) => {
    positions.push(ax, Y, az, bx, Y, bz, cx, Y, cz);
    uvs.push(au, 0, bu, 0, cu, 0);
  };
  tri(left0X, left0Z, 1, center0X, center0Z, 0, left1X, left1Z, 1);
  tri(center0X, center0Z, 0, center1X, center1Z, 0, left1X, left1Z, 1);
  tri(right0X, right0Z, 1, center1X, center1Z, 0, right1X, right1Z, 1);
  tri(right0X, right0Z, 1, center0X, center0Z, 0, center1X, center1Z, 0);
  if (!cap) return;
  const steps = 5;
  let prevX = left1X;
  let prevZ = left1Z;
  for (let step = 1; step <= steps; step += 1) {
    const angle = Math.PI * (step / steps);
    const across = Math.cos(angle);
    const forward = Math.sin(angle);
    const nextX = x1 + (-uz * across + ux * forward) * half1;
    const nextZ = z1 + (ux * across + uz * forward) * half1;
    tri(x1, z1, 0, prevX, prevZ, 1, nextX, nextZ, 1);
    prevX = nextX;
    prevZ = nextZ;
  }
}

function writeRibbon(geometry: BufferGeometry, positions: number[], uvs: number[]) {
  const positionArray = new Float32Array(Math.max(positions.length, 3));
  const uvArray = new Float32Array(Math.max(uvs.length, 2));
  if (positions.length > 0) positionArray.set(positions);
  if (uvs.length > 0) uvArray.set(uvs);
  const position = geometry.getAttribute("position") as BufferAttribute | undefined;
  const uv = geometry.getAttribute("uv") as BufferAttribute | undefined;
  if (position && position.array.length === positionArray.length) {
    (position.array as Float32Array).set(positionArray);
    position.needsUpdate = true;
  } else {
    geometry.setAttribute("position", new BufferAttribute(positionArray, 3));
  }
  if (uv && uv.array.length === uvArray.length) {
    (uv.array as Float32Array).set(uvArray);
    uv.needsUpdate = true;
  } else {
    geometry.setAttribute("uv", new BufferAttribute(uvArray, 2));
  }
  geometry.setDrawRange(0, Math.floor(positions.length / 3));
}

const RIBBON_VERTEX = `
  varying float vRim;
  void main() {
    vRim = uv.x;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RIBBON_FRAGMENT = `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vRim;
  void main() {
    float alpha = (1.0 - smoothstep(0.55, 1.0, vRim)) * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(uColor, alpha);
  }
`;

function emptyRibbon() {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(3), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(2), 2));
  geometry.setDrawRange(0, 0);
  return geometry;
}

function ribbonMaterial(color: string) {
  return new ShaderMaterial({
    uniforms: {
      uColor: { value: new Color(color) },
      uOpacity: { value: 0 },
    },
    vertexShader: RIBBON_VERTEX,
    fragmentShader: RIBBON_FRAGMENT,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    side: DoubleSide,
  });
}

function setOpacity(material: ShaderMaterial, opacity: number) {
  material.uniforms.uOpacity.value = opacity;
}

function Ribbon({ geometry, material, order }: { geometry: BufferGeometry; material: ShaderMaterial; order: number }) {
  return <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={order} raycast={() => undefined} />;
}

/** The live demonstration drawing. It is not the saved zoning network. */
export function MorphogenesisLayer({
  frame,
  previous = null,
  smooth = false,
  speed = 1,
  pace = 0,
}: {
  frame: MorphFrame | null;
  previous?: MorphFrame | null;
  smooth?: boolean;
  speed?: 1 | 2 | 4;
  /** Seconds this frame should take to draw. Matches the playback hold. */
  pace?: number;
  contains?: ((x: number, z: number) => boolean) | null;
  pins?: readonly { x: number; z: number }[];
}) {
  const presentation = useMemo(() => (frame ? presentFrames(frame, previous) : null), [frame, previous]);
  const presentationRef = useRef(presentation);
  presentationRef.current = presentation;
  const paceRef = useRef(pace);
  paceRef.current = pace;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const progress = useRef(smooth ? 0 : 1);
  const seen = useRef<MorphFrame | null>(null);
  const reduce = useRef(false);
  const bodyGeometry = useMemo(() => emptyRibbon(), []);
  const freshGeometry = useMemo(() => emptyRibbon(), []);
  const leavingGeometry = useMemo(() => emptyRibbon(), []);
  const bodyMaterial = useMemo(() => ribbonMaterial(WHITE), []);
  const freshMaterial = useMemo(() => ribbonMaterial(TEAL), []);
  const leavingMaterial = useMemo(() => ribbonMaterial(WHITE), []);

  useEffect(() => {
    reduce.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    return () => {
      bodyGeometry.dispose();
      freshGeometry.dispose();
      leavingGeometry.dispose();
      bodyMaterial.dispose();
      freshMaterial.dispose();
      leavingMaterial.dispose();
    };
  }, [bodyGeometry, freshGeometry, leavingGeometry, bodyMaterial, freshMaterial, leavingMaterial]);

  if (seen.current !== frame) {
    seen.current = frame;
    progress.current = smooth && !reduce.current ? 0 : 1;
  }

  useFrame((_, delta) => {
    const drawn = presentationRef.current;
    if (!drawn) return;
    const duration = smooth ? (paceRef.current > 0 ? paceRef.current : 1 / (8 * speedRef.current)) : 0;
    if (smooth && !reduce.current && duration > 0 && progress.current < 1) {
      progress.current = Math.min(1, progress.current + delta / duration);
    }
    const t = ease(progress.current);
    const body: number[] = [];
    const bodyUv: number[] = [];
    const fresh: number[] = [];
    const freshUv: number[] = [];
    const leaving: number[] = [];
    const leavingUv: number[] = [];
    for (const edge of drawn.settled) {
      const conductivity = edge.from + (edge.to - edge.from) * t;
      const width = veinWidth(conductivity, drawn.faint);
      pushRibbon(body, bodyUv, edge.x0, edge.z0, edge.x1, edge.z1, width, width, false);
    }
    for (const edge of drawn.fresh) {
      const width = veinWidth(edge.conductivity, false);
      const x = edge.anchorX + (edge.tipX - edge.anchorX) * t;
      const z = edge.anchorZ + (edge.tipZ - edge.anchorZ) * t;
      const tip = width * (0.42 + 0.58 * t);
      pushRibbon(body, bodyUv, edge.anchorX, edge.anchorZ, x, z, width, tip, true);
      pushRibbon(fresh, freshUv, edge.anchorX, edge.anchorZ, x, z, width * 1.45, tip * 1.45, true);
    }
    const fade = 1 - t;
    for (const edge of drawn.leaving) {
      const full = veinWidth(edge.conductivity, drawn.leavingFaint);
      const width = drawn.leavingFaint ? full : full * (0.22 + 0.78 * fade);
      pushRibbon(leaving, leavingUv, edge.x0, edge.z0, edge.x1, edge.z1, width, width, false);
    }
    writeRibbon(bodyGeometry, body, bodyUv);
    writeRibbon(freshGeometry, fresh, freshUv);
    writeRibbon(leavingGeometry, leaving, leavingUv);
    setOpacity(bodyMaterial, drawn.faint ? 0.1 + 0.16 * t : 0.94);
    setOpacity(freshMaterial, 0.36 * (1 - t));
    setOpacity(leavingMaterial, (drawn.leavingFaint ? 0.2 : 0.9) * fade);
  });

  if (!presentation) return null;
  return (
    <group name="network-morphogenesis">
      <Ribbon geometry={leavingGeometry} material={leavingMaterial} order={6} />
      <Ribbon geometry={freshGeometry} material={freshMaterial} order={7} />
      <Ribbon geometry={bodyGeometry} material={bodyMaterial} order={8} />
    </group>
  );
}
