import { mulberry32 } from "@/lib/physarum";
import { translateArchetype } from "@/lib/skill1/translate";

const translation = translateArchetype("vertical-void");
const { params, recipe } = translation;
const sensorAngle = 0.32 + params.geometryVariation * 0.45;
const sensorDistance = 0.45 + params.influenceRadius * 0.035 + params.scaleVariation * 0.25;
const turnAngle = 0.22 + params.geometryVariation * 0.55;
const speed = 0.12 + params.permeability * 0.16;
const stepLength = speed * (0.7 + params.permeability * 0.35);
const depositBase = 0.05 + params.flowCoupling * 0.1;
const trailFollow = 0.48 + params.networkDensity * 0.85;
const pull = 0.16 + params.attractionStrength * 0.5;
const ringR = recipe.isolationRadius * (0.7 + params.scaleVariation * 0.12);
const sigma = Math.max(1.05, params.influenceRadius * 0.16);
const twoSigma = 2 * sigma * sigma;
const DECAY = 0.986;
const GRID = 80;
const SPAN = 20;

export const AGENT_STEP_DURATION = 8;
export const AGENT_STEP_CYAN = "#49d7de";
export const AGENT_STEP_COPPER = "#c77e5f";
export const AGENT_STEP_INK = "#f2f2ee";
export const AGENT_STEP_PAPER = "rgba(255,255,255,0.86)";
export const AGENT_STEP_DIM = "rgba(255,255,255,0.46)";

export type AgentTrailPoint = { x: number; y: number };
export type AgentSceneKind = "sense" | "turn" | "move" | "deposit";
export type AgentStepMode = AgentSceneKind | "decay";

export const AGENT_STEP_FRAMES = ["01  Sense", "02  Turn", "03  Move", "04  Deposit", "05  Decay"] as const;
export const AGENT_STEP_CAPTIONS = [
  "Three samples. The stronger side leads.",
  "Heading turns toward that side.",
  "The step follows permeability.",
  "The step leaves a pale trail.",
  "Each step, the field fades.",
] as const;
export const AGENT_STEP_MODES: readonly AgentStepMode[] = ["sense", "turn", "move", "deposit", "decay"];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const cellOf = (value: number) => clamp(Math.floor((value / SPAN) * GRID), 0, GRID - 1);

function sample(field: Float32Array, x: number, y: number) {
  const gx = clamp((x / SPAN) * (GRID - 1), 0, GRID - 1);
  const gy = clamp((y / SPAN) * (GRID - 1), 0, GRID - 1);
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(GRID - 1, x0 + 1);
  const y1 = Math.min(GRID - 1, y0 + 1);
  const tx = gx - x0;
  const ty = gy - y0;
  const at = (ix: number, iy: number) => field[iy * GRID + ix];
  return at(x0, y0) * (1 - tx) * (1 - ty) + at(x1, y0) * tx * (1 - ty) + at(x0, y1) * (1 - tx) * ty + at(x1, y1) * tx * ty;
}

function attraction(x: number, y: number) {
  const d = Math.hypot(x - recipe.attractor.x, y - recipe.attractor.y);
  const angle = Math.atan2(y - recipe.attractor.y, x - recipe.attractor.x);
  const wobble = 1 + 0.16 * Math.cos(angle * 2.15) + 0.09 * Math.cos(angle * 5.4 + 0.6);
  const radius = ringR * wobble;
  return params.attractionStrength * Math.exp(-((d - radius) * (d - radius)) / twoSigma);
}

function senseField(field: Float32Array, x: number, y: number, heading: number) {
  const lookX = x + Math.cos(heading) * sensorDistance;
  const lookY = y + Math.sin(heading) * sensorDistance;
  const trail = sample(field, lookX, lookY);
  const core = Math.hypot(lookX - recipe.attractor.x, lookY - recipe.attractor.y);
  const angle = Math.atan2(lookY - recipe.attractor.y, lookX - recipe.attractor.x);
  const opening = 0.5 + 0.5 * Math.cos(angle * 2.05 + 0.4);
  const keep = recipe.isolationRadius * (0.28 + 0.24 * opening);
  if (core < keep) return trail * 0.08 - 0.95 - (keep - core) * 0.18;
  const toX = recipe.attractor.x - lookX;
  const toY = recipe.attractor.y - lookY;
  const mag = Math.hypot(toX, toY) || 1;
  const alignment = Math.max(0, (Math.cos(heading) * toX + Math.sin(heading) * toY) / mag);
  return trail * trailFollow + attraction(lookX, lookY) * pull + alignment * params.directionalBias;
}

function stamp(field: Float32Array, x0: number, y0: number, x1: number, y1: number, amount: number) {
  const span = Math.hypot(x1 - x0, y1 - y0);
  const marks = Math.max(1, Math.ceil(span / 0.12));
  for (let mark = 0; mark <= marks; mark += 1) {
    const t = mark / marks;
    const ix = cellOf(x0 + (x1 - x0) * t);
    const iy = cellOf(y0 + (y1 - y0) * t);
    field[iy * GRID + ix] = Math.min(1.8, field[iy * GRID + ix] + amount);
  }
}

const WANDER = 0.14 + params.geometryVariation * 1.2;

function bounce(x: number, y: number, heading: number) {
  let next = heading;
  if (x < 0.8 || x > SPAN - 0.8) next = Math.PI - next;
  if (y < 0.8 || y > SPAN - 0.8) next = -next;
  return next;
}

function population(kind: AgentSceneKind) {
  const field = new Float32Array(GRID * GRID);
  const rng = mulberry32(kind === "sense" ? 351 : kind === "turn" ? 907 : kind === "move" ? 1204 : 441);
  const seed = recipe.attractor.x - recipe.isolationRadius * 0.95;
  const seedY = recipe.attractor.y + 1.4;
  if (kind === "sense" || kind === "deposit") {
    for (let arm = 0; arm < 16; arm += 1) {
      const angle = -0.9 + arm * 0.11;
      stamp(field, seed - 1.4, seedY, seed - 1.4 + Math.cos(angle) * 3.2, seedY + Math.sin(angle) * 1.4, 0.7);
    }
  }
  const count = kind === "move" ? 18 : 24;
  const steps = kind === "sense" ? 22 : kind === "turn" ? 56 : kind === "move" ? 42 : 64;
  const agents = Array.from({ length: count }, (_, index) => {
    const spread = kind === "sense" ? 1.6 : 6;
    const x = clamp(seed + (rng() - 0.5) * spread, 0.8, SPAN - 0.8);
    const y = clamp(seedY + (rng() - 0.5) * spread, 0.8, SPAN - 0.8);
    const heading = kind === "move" ? (index / count) * 1.4 - 0.4 : rng() * Math.PI * 2;
    return { x, y, heading, trail: [{ x, y }] as AgentTrailPoint[] };
  });
  for (let step = 0; step < steps; step += 1) {
    for (let cell = 0; cell < field.length; cell += 1) field[cell] *= DECAY;
    agents.forEach((agent) => {
      const left = senseField(field, agent.x, agent.y, agent.heading + sensorAngle);
      const forward = senseField(field, agent.x, agent.y, agent.heading);
      const right = senseField(field, agent.x, agent.y, agent.heading - sensorAngle);
      let turn = 0;
      if (kind === "turn") turn = (rng() - 0.5) * 2 * turnAngle;
      else if (kind === "move") turn = (rng() - 0.5) * 0.1;
      else if (left > forward && left > right) turn = turnAngle;
      else if (right > forward && right > left) turn = -turnAngle;
      else turn = (rng() - 0.5) * WANDER;
      agent.heading = bounce(agent.x, agent.y, agent.heading + turn);
      const fromX = agent.x;
      const fromY = agent.y;
      agent.x = clamp(agent.x + Math.cos(agent.heading) * stepLength, 0.5, SPAN - 0.5);
      agent.y = clamp(agent.y + Math.sin(agent.heading) * stepLength, 0.5, SPAN - 0.5);
      if (kind !== "turn") stamp(field, fromX, fromY, agent.x, agent.y, depositBase);
      agent.trail.push({ x: agent.x, y: agent.y });
    });
  }
  return agents.map((agent) => agent.trail);
}

export const AGENT_STEP_SCENES = {
  sense: population("sense"),
  turn: population("turn"),
  move: population("move"),
  deposit: population("deposit"),
};

function viewOf(trails: AgentTrailPoint[][], pad: number, extra: AgentTrailPoint[] = []) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const include = (point: AgentTrailPoint) => {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  };
  trails.forEach((trail) => trail.forEach(include));
  extra.forEach(include);
  const span = Math.max(maxX - minX, maxY - minY, 0.4) * pad;
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, span };
}

export function paintAgentStepLabel(
  ctx: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  color: string,
  size: number,
) {
  ctx.fillStyle = color;
  ctx.font = `500 ${size}px "Arial Narrow", Helvetica, Arial, sans-serif`;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(value.toUpperCase(), x, y);
}

/**
 * Draw one Sense / Turn / Move / Deposit / Decay diagram into a plot rect.
 * The trails are the November 22 step populations. The board around them stays separate.
 */
export function paintAgentStepPlot(
  ctx: CanvasRenderingContext2D,
  mode: AgentStepMode,
  phase: number,
  plot: { x: number; y: number; w: number; h: number },
  options?: {
    fade?: number;
    active?: boolean;
    view?: { cx: number; cy: number; span: number };
    grain?: boolean;
  },
) {
  const fade = options?.fade ?? 1;
  const index = Math.max(0, AGENT_STEP_MODES.indexOf(mode));
  const trails = mode === "sense"
    ? AGENT_STEP_SCENES.sense
    : mode === "turn"
      ? AGENT_STEP_SCENES.turn
      : mode === "move"
        ? AGENT_STEP_SCENES.move
        : AGENT_STEP_SCENES.deposit;
  const rays: AgentTrailPoint[] = [];
  if (mode === "sense") {
    trails.forEach((trail) => {
      const head = trail[trail.length - 1];
      const prev = trail[Math.max(0, trail.length - 2)];
      const heading = Math.atan2(head.y - prev.y, head.x - prev.x);
      [sensorAngle, 0, -sensorAngle].forEach((offset) => {
        rays.push({
          x: head.x + Math.cos(heading + offset) * sensorDistance,
          y: head.y + Math.sin(heading + offset) * sensorDistance,
        });
      });
    });
  }
  const view = options?.view ?? viewOf(trails, mode === "move" ? 1.2 : 1.32, rays);
  const fit = Math.min(plot.w, plot.h) * 0.92;
  const project = (point: AgentTrailPoint) => ({
    x: plot.x + plot.w / 2 + ((point.x - view.cx) / view.span) * fit,
    y: plot.y + plot.h / 2 - ((point.y - view.cy) / view.span) * fit,
  });

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  if (options?.grain !== false) {
    for (let grain = 0; grain < 220; grain += 1) {
      const unit = Math.sin((index + 1) * 19.7 + grain * 12.7) * 43758.5453;
      const unitA = unit - Math.floor(unit);
      const unitB = Math.sin(grain * 9.1 + 3.4) * 43758.5453;
      ctx.globalAlpha = 0.04 + unitA * 0.07;
      ctx.fillStyle = AGENT_STEP_INK;
      ctx.fillRect(plot.x + 8 + unitA * (plot.w - 16), plot.y + 8 + (unitB - Math.floor(unitB)) * (plot.h - 16), 1.2, 1.2);
    }
  }
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = AGENT_STEP_INK;
  trails.forEach((trail, trailIndex) => {
    const along = clamp(phase, 0, 1) * (trail.length - 1);
    const last = Math.min(trail.length - 2, Math.floor(along));
    const mix = along - last;
    const head = {
      x: trail[last].x + (trail[last + 1].x - trail[last].x) * mix,
      y: trail[last].y + (trail[last + 1].y - trail[last].y) * mix,
    };
    if (mode === "decay") {
      for (let pointIndex = 0; pointIndex < last; pointIndex += 1) {
        const age = last - pointIndex;
        const remain = DECAY ** (age * 2 + phase * 36);
        const from = project(trail[pointIndex]);
        const to = project(trail[pointIndex + 1]);
        ctx.globalAlpha = fade * remain * 0.85;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
      }
    } else {
      const ink = mode === "deposit" ? 0.28 + phase * 0.5 : 0.62;
      ctx.globalAlpha = fade * ink;
      ctx.lineWidth = mode === "deposit" ? 1.15 + phase * 0.7 : 1.5;
      ctx.beginPath();
      for (let pointIndex = 0; pointIndex <= last; pointIndex += 1) {
        const placed = project(trail[pointIndex]);
        if (pointIndex === 0) ctx.moveTo(placed.x, placed.y);
        else ctx.lineTo(placed.x, placed.y);
      }
      const placedHead = project(head);
      ctx.lineTo(placedHead.x, placedHead.y);
      ctx.stroke();
      if (mode === "deposit") {
        for (let pointIndex = 0; pointIndex <= last; pointIndex += 3) {
          if ((trailIndex + pointIndex) % 2 === 0) continue;
          const placed = project(trail[pointIndex]);
          ctx.globalAlpha = fade * (0.25 + depositBase * 3);
          ctx.fillStyle = AGENT_STEP_INK;
          ctx.beginPath();
          ctx.arc(placed.x, placed.y, 1.15, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    if (mode === "sense" && trailIndex % 3 === 0) {
      const placedHead = project(head);
      const heading = Math.atan2(head.y - trail[last].y, head.x - trail[last].x);
      [sensorAngle, 0, -sensorAngle].forEach((offset) => {
        const end = project({
          x: head.x + Math.cos(heading + offset) * sensorDistance,
          y: head.y + Math.sin(heading + offset) * sensorDistance,
        });
        ctx.globalAlpha = fade * (offset === 0 ? 0.9 : 0.42);
        ctx.lineWidth = offset === 0 ? 1.2 : 1;
        ctx.beginPath();
        ctx.moveTo(placedHead.x, placedHead.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
      });
    }
    if (mode !== "decay" && phase > 0.02) {
      const placedHead = project(head);
      ctx.globalAlpha = fade;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(placedHead.x, placedHead.y, 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  ctx.restore();
  void options?.active;
}

function lobe(value: number, center: number, width = 1.15) {
  return clamp(1 - Math.abs(value - center) / width, 0, 1);
}

const CONTINUUM_VIEW = viewOf(
  [
    ...AGENT_STEP_SCENES.sense,
    ...AGENT_STEP_SCENES.turn,
    ...AGENT_STEP_SCENES.move,
    ...AGENT_STEP_SCENES.deposit,
  ],
  1.02,
);

/**
 * One continuous field: shared trails stay put; fine action overlays morph
 * Sense → Turn → Move → Deposit → Decay so the steps read as one motion.
 */
export function paintAgentStepContinuum(
  ctx: CanvasRenderingContext2D,
  stageFloat: number,
  phase: number,
  plot: { x: number; y: number; w: number; h: number },
  fade = 1,
) {
  if (fade < 0.02) return;
  const sense = lobe(stageFloat, 0, 1.05);
  const turn = lobe(stageFloat, 1, 1.05);
  const move = lobe(stageFloat, 2, 1.05);
  const deposit = lobe(stageFloat, 3, 1.05);
  const decay = lobe(stageFloat, 4, 1.2);
  const trails = AGENT_STEP_SCENES.deposit;
  const view = CONTINUUM_VIEW;
  /** Push the field to the edges of the plot so the video reads large. */
  const fit = Math.min(plot.w, plot.h) * 1.12;
  const u = Math.max(0.85, Math.min(plot.w, plot.h) / 560);
  const project = (point: AgentTrailPoint) => ({
    x: plot.x + plot.w / 2 + ((point.x - view.cx) / view.span) * fit,
    y: plot.y + plot.h / 2 - ((point.y - view.cy) / view.span) * fit,
  });
  const progress = clamp(phase, 0, 1);

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  for (let grain = 0; grain < 160; grain += 1) {
    const seed = Math.sin(19.7 + grain * 12.7 + stageFloat * 2.4) * 43758.5453;
    const unitA = seed - Math.floor(seed);
    const unitB = Math.sin(grain * 9.1 + 3.4) * 43758.5453;
    ctx.globalAlpha = fade * (0.025 + unitA * 0.04);
    ctx.fillStyle = AGENT_STEP_INK;
    ctx.fillRect(
      plot.x + 8 + unitA * (plot.w - 16),
      plot.y + 8 + (unitB - Math.floor(unitB)) * (plot.h - 16),
      u * 0.7,
      u * 0.7,
    );
  }

  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  trails.forEach((trail, trailIndex) => {
    if (trail.length < 3) return;
    const along = progress * (trail.length - 1);
    const last = Math.min(trail.length - 2, Math.floor(along));
    const mix = along - last;
    const head = {
      x: trail[last]!.x + (trail[last + 1]!.x - trail[last]!.x) * mix,
      y: trail[last]!.y + (trail[last + 1]!.y - trail[last]!.y) * mix,
    };
    const placedHead = project(head);
    const heading = Math.atan2(head.y - trail[last]!.y, head.x - trail[last]!.x);
    const bodyStart = Math.max(0, Math.floor(last * (0.05 + turn * 0.12)));

    /** Persistent thread — always present; decay only softens it. */
    for (let pointIndex = bodyStart; pointIndex < last; pointIndex += 1) {
      const age = last - pointIndex;
      const remain = decay > 0.02 ? DECAY ** (age * (0.9 + decay * 2.2) + progress * decay * 22) : 1;
      const from = project(trail[pointIndex]!);
      const to = project(trail[pointIndex + 1]!);
      const ink =
        0.22 +
        sense * 0.08 +
        move * 0.18 +
        deposit * (0.2 + progress * 0.25);
      ctx.globalAlpha = fade * ink * remain * (0.5 + (1 - decay) * 0.5);
      ctx.strokeStyle = remain < 0.35 ? AGENT_STEP_COPPER : AGENT_STEP_INK;
      ctx.lineWidth = u * (0.7 + deposit * 0.55 + move * 0.25);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    const tip = project(trail[last]!);
    ctx.globalAlpha = fade * (0.35 + move * 0.25) * (1 - decay * 0.85);
    ctx.strokeStyle = AGENT_STEP_INK;
    ctx.lineWidth = u * (0.85 + move * 0.35);
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(placedHead.x, placedHead.y);
    ctx.stroke();

    /** Sense — fine three-sample probes. */
    if (sense > 0.04 && trailIndex % 3 === 0) {
      const pulse = 0.7 + 0.3 * Math.sin(progress * Math.PI * 2 + trailIndex);
      [sensorAngle, 0, -sensorAngle].forEach((offset) => {
        const reach = sensorDistance * (offset === 0 ? 1.4 : 1.15);
        const end = project({
          x: head.x + Math.cos(heading + offset) * reach,
          y: head.y + Math.sin(heading + offset) * reach,
        });
        const strong = offset === 0;
        ctx.globalAlpha = fade * sense * (strong ? 0.75 : 0.38) * pulse;
        ctx.strokeStyle = strong ? AGENT_STEP_CYAN : AGENT_STEP_INK;
        ctx.lineWidth = u * (strong ? 1.05 : 0.7);
        ctx.beginPath();
        ctx.moveTo(placedHead.x, placedHead.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
        ctx.fillStyle = strong ? AGENT_STEP_CYAN : AGENT_STEP_INK;
        ctx.beginPath();
        ctx.arc(end.x, end.y, u * (strong ? 1.35 : 0.95), 0, Math.PI * 2);
        ctx.fill();
      });
    }

    /** Turn — soft sweep from prior heading into the new face. */
    if (turn > 0.04 && trailIndex % 2 === 0) {
      const sweep = heading + Math.sin(progress * Math.PI * 2 + trailIndex * 0.5) * turnAngle;
      const a0 = -heading - turnAngle * 0.85;
      const a1 = -sweep;
      const arcR = Math.max(0.5, u * 11);
      ctx.globalAlpha = fade * turn * 0.28;
      ctx.strokeStyle = AGENT_STEP_INK;
      ctx.lineWidth = u * 0.65;
      ctx.setLineDash([u * 2.5, u * 3.5]);
      ctx.beginPath();
      ctx.moveTo(placedHead.x, placedHead.y);
      ctx.lineTo(
        placedHead.x + Math.cos(-heading) * u * 18,
        placedHead.y + Math.sin(-heading) * u * 18,
      );
      ctx.stroke();
      ctx.setLineDash([]);
      if (Number.isFinite(a0) && Number.isFinite(a1)) {
        ctx.globalAlpha = fade * turn * 0.7;
        ctx.strokeStyle = AGENT_STEP_COPPER;
        ctx.lineWidth = u * 1.05;
        ctx.beginPath();
        ctx.arc(placedHead.x, placedHead.y, arcR, a0, a1, a1 < a0);
        ctx.stroke();
      }
      ctx.globalAlpha = fade * turn * 0.8;
      ctx.strokeStyle = AGENT_STEP_CYAN;
      ctx.lineWidth = u * 1.05;
      const face = u * 20;
      const tipX = placedHead.x + Math.cos(-sweep) * face;
      const tipY = placedHead.y + Math.sin(-sweep) * face;
      ctx.beginPath();
      ctx.moveTo(placedHead.x, placedHead.y);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(tipX - Math.cos(-sweep - 0.45) * u * 5, tipY - Math.sin(-sweep - 0.45) * u * 5);
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(tipX - Math.cos(-sweep + 0.45) * u * 5, tipY - Math.sin(-sweep + 0.45) * u * 5);
      ctx.stroke();
    }

    /** Move — forward tick on the same thread. */
    if (move > 0.04 && trailIndex % 2 === 0 && last > 2) {
      const back = trail[Math.max(0, last - 3)]!;
      const stepFrom = project(back);
      const ang = Math.atan2(placedHead.y - stepFrom.y, placedHead.x - stepFrom.x);
      ctx.globalAlpha = fade * move * 0.72;
      ctx.strokeStyle = AGENT_STEP_CYAN;
      ctx.lineWidth = u * 1.15;
      ctx.beginPath();
      ctx.moveTo(stepFrom.x, stepFrom.y);
      ctx.lineTo(placedHead.x, placedHead.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(placedHead.x, placedHead.y);
      ctx.lineTo(
        placedHead.x - Math.cos(ang - 0.42) * u * 6.5,
        placedHead.y - Math.sin(ang - 0.42) * u * 6.5,
      );
      ctx.moveTo(placedHead.x, placedHead.y);
      ctx.lineTo(
        placedHead.x - Math.cos(ang + 0.42) * u * 6.5,
        placedHead.y - Math.sin(ang + 0.42) * u * 6.5,
      );
      ctx.stroke();
    }

    /** Deposit — pale stamps along the thread. */
    if (deposit > 0.04) {
      for (let pointIndex = bodyStart; pointIndex <= last; pointIndex += 3) {
        if ((trailIndex + pointIndex) % 2 === 0) continue;
        const placed = project(trail[pointIndex]!);
        const age = 1 - pointIndex / Math.max(1, last);
        ctx.globalAlpha = fade * deposit * (0.18 + depositBase * 2.2) * (0.4 + age * 0.5);
        ctx.fillStyle = pointIndex % 6 === 0 ? AGENT_STEP_COPPER : AGENT_STEP_INK;
        ctx.beginPath();
        ctx.arc(placed.x, placed.y, u * (0.85 + age * 0.7), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    /** Agent head — fades only in deep decay. */
    if (decay < 0.88 && progress > 0.02) {
      ctx.globalAlpha = fade * (0.75 - decay * 0.55);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(placedHead.x, placedHead.y, u * (1.15 + move * 0.25), 0, Math.PI * 2);
      ctx.fill();
    }
  });
  ctx.restore();
}

/** Five frameless diagrams across a board — Generative Development layout without panel boxes. */
export function paintAgentStepBoard(
  ctx: CanvasRenderingContext2D,
  time: number,
  width: number,
  height: number,
  options?: {
    showChrome?: boolean;
    framed?: boolean;
    boardW?: number;
    boardH?: number;
    activeIndex?: number;
  },
) {
  const boardW = options?.boardW ?? 1760;
  const boardH = options?.boardH ?? 496;
  const showChrome = options?.showChrome ?? true;
  const framed = options?.framed ?? true;
  const scale = Math.min(width / boardW, height / boardH);
  const ox = (width - boardW * scale) / 2;
  const oy = (height - boardH * scale) / 2;
  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, boardW, boardH);
  if (showChrome) {
    paintAgentStepLabel(ctx, "Vertical Void · parameters set the agent", 24, 28, AGENT_STEP_CYAN, 13);
    ctx.textAlign = "right";
    paintAgentStepLabel(ctx, "Descriptors stay names. The spatial recipe is authored apart.", boardW - 24, 28, AGENT_STEP_DIM, 12);
    ctx.textAlign = "left";
  }

  const phase = (((time % AGENT_STEP_DURATION) + AGENT_STEP_DURATION) % AGENT_STEP_DURATION) / AGENT_STEP_DURATION;
  const fade = clamp(phase / 0.05, 0, 1) * clamp((1 - phase) / 0.05, 0, 1);
  const fromPhase = phase < 0.22 ? 0 : phase < 0.4 ? 1 : phase < 0.62 ? 2 : phase < 0.8 ? 3 : 4;
  const active = options?.activeIndex != null ? clamp(options.activeIndex, 0, 4) : fromPhase;
  const margin = framed ? 20 : 8;
  const gap = framed ? 16 : 36;
  const top = showChrome ? 48 : 28;
  const labelH = framed ? 28 : 36;
  const captionH = framed ? 22 : 28;
  const panelW = (boardW - margin * 2 - gap * 4) / 5;
  const panelH = boardH - top - 12;

  AGENT_STEP_MODES.forEach((mode, index) => {
    const x = margin + index * (panelW + gap);
    if (framed) {
      ctx.beginPath();
      ctx.roundRect(x + 0.5, top + 0.5, panelW - 1, panelH - 1, 10);
      ctx.fillStyle = "#000000";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    paintAgentStepLabel(ctx, AGENT_STEP_FRAMES[index]!, x + 12, top + 22, index === active ? AGENT_STEP_CYAN : AGENT_STEP_PAPER, framed ? 13 : 18);
    paintAgentStepLabel(ctx, AGENT_STEP_CAPTIONS[index]!, x + 12, top + panelH - 12, AGENT_STEP_DIM, framed ? 11 : 13);
    const plot = {
      x: x + (framed ? 14 : 8),
      y: top + labelH + 8,
      w: panelW - (framed ? 28 : 16),
      h: panelH - labelH - captionH - 16,
    };
    paintAgentStepPlot(ctx, mode, phase, plot, { fade, active: index === active });
  });
  ctx.restore();
}
