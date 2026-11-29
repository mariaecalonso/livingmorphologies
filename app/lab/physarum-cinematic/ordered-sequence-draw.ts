import { OPENING_BRANCHES, type OpeningBranch } from "@/lib/cinematic-opening-branches";
import {
  DISH_LAYOUT,
  FOOTAGE_WINDOWS,
  GENERATIVE_CONTENT,
  GENERATIVE_MASTER,
  GENERATIVE_STEPS,
  ORGANISM_CORE,
  ORDERED_RENDER_H,
  ORDERED_RENDER_W,
  PHASE,
  type OrderedPoint,
  type OrderedRect,
} from "@/lib/cinematic-ordered-sequence";

const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const smooth = (amount: number) => {
  const t = clamp(amount);
  return t * t * (3 - 2 * t);
};
const lerp = (from: number, to: number, amount: number) => from + (to - from) * amount;

const TONE = {
  white: "#f4f4f0",
  teal: "#49d7de",
  coral: "#c77e5f",
} as const;

/**
 * Continuous growth beats — each next plate grows out of the previous one.
 * No stacked morphs: one base, one growing front.
 */
const GROWTH_BEATS = [
  { frame: 0, at: 0.0 },
  { frame: 1, at: 0.45 },
  { frame: 2, at: 2.15 },
  { frame: 3, at: 4.0 },
  { frame: 4, at: 7.0 },
  { frame: 5, at: 9.35 },
  { frame: 6, at: 12.1 },
  { frame: 7, at: 15.0 },
  { frame: 8, at: 16.6 },
  { frame: 9, at: 18.3 },
  { frame: 10, at: 20.0 },
  { frame: 11, at: 21.8 },
  { frame: 12, at: 25.0 },
] as const;

/** Longer spans on research / chapter jumps so dissimilar plates grow into each other. */
function growSpanFor(frame: number) {
  if (frame >= 4 && frame <= 6) return 2.05;
  if (frame === 7 || frame === 12) return 1.9;
  return 1.55;
}

type FlowParticle = {
  branch: number;
  offset: number;
  speed: number;
  size: number;
  tone: keyof typeof TONE;
};

export type OrderedPlates = {
  frames: Array<HTMLImageElement | null>;
  habitat: HTMLVideoElement | null;
  dish: HTMLVideoElement | null;
  maze: HTMLVideoElement | null;
};

export type OrderedRuntime = {
  scratch: HTMLCanvasElement | null;
  mask: HTMLCanvasElement | null;
  dishScratch: HTMLCanvasElement | null;
  flowScratch: HTMLCanvasElement | null;
  videoHold: {
    habitat: HTMLCanvasElement | null;
    dish: HTMLCanvasElement | null;
    maze: HTMLCanvasElement | null;
  };
  particles: FlowParticle[] | null;
};

export function createOrderedRuntime(): OrderedRuntime {
  return {
    scratch: null,
    mask: null,
    dishScratch: null,
    flowScratch: null,
    videoHold: { habitat: null, dish: null, maze: null },
    particles: null,
  };
}

function ensureScratch(canvas: HTMLCanvasElement | null, width: number, height: number) {
  const node = canvas ?? document.createElement("canvas");
  if (node.width !== width || node.height !== height) {
    node.width = width;
    node.height = height;
  }
  return node;
}

function branchProgress(time: number, branch: OpeningBranch) {
  /** Branches keep extending through research so the organism never freezes. */
  const life = branch.draw * 1.15;
  return smooth(clamp((time - branch.delay) / Math.max(0.05, life)));
}

function pointAlong(branch: OpeningBranch, t: number) {
  const points = branch.points;
  if (points.length < 2) return points[0] ?? { x: 0, y: 0 };
  const target = clamp(t) * Math.max(1, points.length - 1);
  const index = Math.min(points.length - 2, Math.floor(target));
  const mix = target - index;
  const a = points[index]!;
  const b = points[index + 1]!;
  return {
    x: a.x + (b.x - a.x) * mix,
    y: a.y + (b.y - a.y) * mix,
  };
}

function ensureParticles(runtime: OrderedRuntime) {
  if (runtime.particles) return runtime.particles;
  const particles: FlowParticle[] = [];
  OPENING_BRANCHES.forEach((branch, branchIndex) => {
    const count = 4 + (branchIndex % 3);
    for (let i = 0; i < count; i += 1) {
      particles.push({
        branch: branchIndex,
        offset: (i / count + branchIndex * 0.07) % 1,
        speed: 0.08 + (i % 4) * 0.02 + (branchIndex % 5) * 0.004,
        size: 1.1 + (i % 3) * 0.45,
        tone: branch.tone,
      });
    }
  });
  runtime.particles = particles;
  return particles;
}

/** Soft L→R + tip-radial growth mask. Progress 0 = hidden, 1 = full. */
function paintGrowthMask(
  maskCtx: CanvasRenderingContext2D,
  progress: number,
  width: number,
  height: number,
  tip: OrderedPoint | null,
  time: number,
) {
  const amount = smooth(progress);
  maskCtx.setTransform(1, 0, 0, 1, 0, 0);
  maskCtx.globalCompositeOperation = "source-over";
  maskCtx.globalAlpha = 1;
  maskCtx.clearRect(0, 0, width, height);
  if (amount <= 0.001) return;

  /** Primary: left→right front with feathered edge. */
  const front = amount * 1.12;
  const grad = maskCtx.createLinearGradient(0, 0, width, 0);
  const edge = clamp(front);
  const feather = 0.14;
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(clamp(edge - feather), "rgba(255,255,255,1)");
  grad.addColorStop(clamp(edge), "rgba(255,255,255,0)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  maskCtx.fillStyle = grad;
  maskCtx.fillRect(0, 0, width, height);

  /** Secondary: branch corridors advancing with the same progress. */
  maskCtx.globalCompositeOperation = "lighter";
  maskCtx.strokeStyle = "#ffffff";
  maskCtx.lineJoin = "round";
  maskCtx.lineCap = "round";
  OPENING_BRANCHES.forEach((branch) => {
    const local = clamp(amount * 1.25 - branch.delay * 0.04);
    if (local <= 0.001 || branch.points.length < 2) return;
    const end = Math.max(2, Math.floor(1 + local * (branch.points.length - 1)));
    maskCtx.globalAlpha = 0.85;
    maskCtx.lineWidth = Math.max(22, branch.width * 14);
    maskCtx.beginPath();
    maskCtx.moveTo(branch.points[0]!.x, branch.points[0]!.y);
    for (let index = 1; index < end; index += 1) {
      const point = branch.points[index]!;
      maskCtx.lineTo(point.x, point.y);
    }
    maskCtx.stroke();
  });

  /** Tip bloom when a research / app region opens from a branch end. */
  if (tip) {
    const radius = Math.hypot(width, height) * 0.55 * amount;
    const bloom = maskCtx.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, Math.max(1, radius));
    bloom.addColorStop(0, "rgba(255,255,255,1)");
    bloom.addColorStop(0.45, "rgba(255,255,255,0.85)");
    bloom.addColorStop(1, "rgba(255,255,255,0)");
    maskCtx.globalAlpha = 1;
    maskCtx.fillStyle = bloom;
    maskCtx.fillRect(0, 0, width, height);
  }

  /** Slight breath so the front never looks locked. */
  void time;
  maskCtx.globalCompositeOperation = "source-over";
  maskCtx.globalAlpha = 1;
}

function revealThroughMask(
  ctx: CanvasRenderingContext2D,
  plate: HTMLImageElement,
  progress: number,
  tip: OrderedPoint | null,
  time: number,
  scratch: HTMLCanvasElement,
  mask: HTMLCanvasElement,
) {
  if (progress <= 0.001) return;
  if (progress >= 0.995) {
    ctx.drawImage(plate, 0, 0, ORDERED_RENDER_W, ORDERED_RENDER_H);
    return;
  }
  const width = ORDERED_RENDER_W;
  const height = ORDERED_RENDER_H;
  const layer = ensureScratch(scratch, width, height);
  const layerCtx = layer.getContext("2d");
  const maskCtx = mask.getContext("2d");
  if (!layerCtx || !maskCtx) return;

  paintGrowthMask(maskCtx, progress, width, height, tip, time);

  layerCtx.setTransform(1, 0, 0, 1, 0, 0);
  layerCtx.globalCompositeOperation = "source-over";
  layerCtx.globalAlpha = 1;
  layerCtx.clearRect(0, 0, width, height);
  layerCtx.drawImage(plate, 0, 0, width, height);
  layerCtx.globalCompositeOperation = "destination-in";
  layerCtx.drawImage(mask, 0, 0);
  layerCtx.globalCompositeOperation = "source-over";
  ctx.drawImage(layer, 0, 0);
}

function strokeLivingBranches(ctx: CanvasRenderingContext2D, time: number, presence: number) {
  if (presence <= 0.01) return;
  OPENING_BRANCHES.forEach((branch) => {
    const progress = branchProgress(time, branch);
    if (progress <= 0.001 || branch.points.length < 2) return;
    const end = Math.max(2, Math.floor(1 + progress * (branch.points.length - 1)));
    const pulse = 0.96 + 0.04 * Math.sin(time * 1.6 + branch.id);

    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = TONE[branch.tone];
    ctx.globalAlpha = presence * (0.16 + progress * 0.2);
    ctx.lineWidth = Math.max(0.7, branch.width * 0.75 * pulse);
    ctx.beginPath();
    ctx.moveTo(branch.points[0]!.x, branch.points[0]!.y);
    for (let index = 1; index < end; index += 1) {
      const point = branch.points[index]!;
      ctx.lineTo(point.x, point.y);
    }
    if (progress < 1) {
      const tip = pointAlong(branch, progress);
      ctx.lineTo(tip.x, tip.y);
    }
    ctx.stroke();

    /** Traveling pulse head. */
    const headT = (progress * (0.55 + 0.45 * ((time * branch.pulse * 0.35 + branch.id * 0.1) % 1)));
    const head = pointAlong(branch, clamp(headT));
    ctx.globalAlpha = presence * 0.45 * progress;
    ctx.fillStyle = branch.tone === "coral" ? TONE.coral : branch.tone === "teal" ? TONE.teal : "#ffffff";
    ctx.beginPath();
    ctx.arc(head.x, head.y, Math.max(1.2, branch.width * 0.5), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });
}

function paintFlowParticles(
  ctx: CanvasRenderingContext2D,
  runtime: OrderedRuntime,
  time: number,
  presence: number,
) {
  if (presence <= 0.01) return;
  const particles = ensureParticles(runtime);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  particles.forEach((particle) => {
    const branch = OPENING_BRANCHES[particle.branch];
    if (!branch) return;
    const grown = branchProgress(time, branch);
    if (grown < 0.08) return;
    const t = (particle.offset + time * particle.speed) % 1;
    if (t > grown) return;
    const pos = pointAlong(branch, t);
    const fade = Math.sin(t * Math.PI) * presence;
    ctx.globalAlpha = 0.35 * fade;
    ctx.fillStyle = TONE[particle.tone];
    ctx.fillRect(pos.x, pos.y, particle.size, particle.size);
  });
  ctx.restore();
}

function paintCorePulse(ctx: CanvasRenderingContext2D, source: CanvasImageSource, time: number, presence: number) {
  if (presence <= 0.01) return;
  const breathe = 1 + Math.sin(time * 1.85) * 0.004 * presence;
  ctx.save();
  ctx.globalAlpha = 0.1 * presence;
  ctx.globalCompositeOperation = "screen";
  ctx.translate(ORGANISM_CORE.cx, ORGANISM_CORE.cy);
  ctx.scale(breathe, breathe);
  ctx.translate(-ORGANISM_CORE.cx, -ORGANISM_CORE.cy);
  ctx.beginPath();
  ctx.ellipse(
    ORGANISM_CORE.cx,
    ORGANISM_CORE.cy,
    ORGANISM_CORE.rx * 1.02,
    ORGANISM_CORE.ry * 1.02,
    0,
    0,
    Math.PI * 2,
  );
  ctx.clip();
  ctx.drawImage(source, 0, 0, ORDERED_RENDER_W, ORDERED_RENDER_H);
  ctx.restore();
}

function growthState(time: number) {
  let beatIndex = 0;
  for (let index = 0; index < GROWTH_BEATS.length; index += 1) {
    if (time >= GROWTH_BEATS[index]!.at) beatIndex = index;
    else break;
  }
  const current = GROWTH_BEATS[beatIndex]!;
  if (beatIndex === 0) {
    return { base: current.frame, next: current.frame, amount: 0 };
  }
  const previous = GROWTH_BEATS[beatIndex - 1]!;
  const amount = smooth(clamp((time - current.at) / growSpanFor(current.frame)));
  if (amount >= 0.995) {
    return { base: current.frame, next: current.frame, amount: 1 };
  }
  return { base: previous.frame, next: current.frame, amount };
}

function tipForTransition(fromFrame: number, toFrame: number): OrderedPoint | null {
  if (toFrame === 4) return FOOTAGE_WINDOWS.habitat.tip;
  if (toFrame === 5) return FOOTAGE_WINDOWS.lab.tip;
  if (toFrame === 6) return FOOTAGE_WINDOWS.stack[1]!.tip;
  if (toFrame >= 7 && toFrame <= 11) {
    return { x: ORDERED_RENDER_W * 0.5, y: ORDERED_RENDER_H * 0.35 };
  }
  if (toFrame === 12) return { x: 2100, y: 520 };
  if (fromFrame < 4 && toFrame <= 3) {
    return { x: ORGANISM_CORE.cx + 520, y: ORGANISM_CORE.cy };
  }
  return { x: ORGANISM_CORE.cx + 400, y: ORGANISM_CORE.cy };
}

function videoOf(plates: OrderedPlates, id: "habitat" | "dish" | "maze") {
  return id === "habitat" ? plates.habitat : id === "dish" ? plates.dish : plates.maze;
}

function videoReady(video: HTMLVideoElement | null) {
  return Boolean(video && video.readyState >= 2 && video.videoWidth > 2 && video.videoHeight > 2);
}

function captureVideoHold(
  runtime: OrderedRuntime,
  id: "habitat" | "dish" | "maze",
  video: HTMLVideoElement,
) {
  if (!videoReady(video)) return;
  const hold = ensureScratch(runtime.videoHold[id], video.videoWidth, video.videoHeight);
  const holdCtx = hold.getContext("2d");
  if (!holdCtx) return;
  try {
    holdCtx.drawImage(video, 0, 0);
    runtime.videoHold[id] = hold;
  } catch {
    /* keep previous */
  }
}

function drawCoverSource(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sw: number,
  sh: number,
  rect: OrderedRect,
) {
  if (sw < 2 || sh < 2) return;
  const scale = Math.max(rect.w / sw, rect.h / sh);
  const cw = rect.w / scale;
  const ch = rect.h / scale;
  const sx = (sw - cw) / 2;
  const sy = (sh - ch) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  ctx.drawImage(source, sx, sy, cw, ch, rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
}

function drawCoverVideo(
  ctx: CanvasRenderingContext2D,
  plates: OrderedPlates,
  runtime: OrderedRuntime,
  id: "habitat" | "dish" | "maze",
  rect: OrderedRect,
) {
  const video = videoOf(plates, id);
  if (videoReady(video)) {
    captureVideoHold(runtime, id, video!);
    drawCoverSource(ctx, video!, video!.videoWidth, video!.videoHeight, rect);
    return true;
  }
  const hold = runtime.videoHold[id];
  if (hold && hold.width > 2) {
    drawCoverSource(ctx, hold, hold.width, hold.height, rect);
    return true;
  }
  return false;
}

function paintBranchTether(
  ctx: CanvasRenderingContext2D,
  tip: OrderedPoint,
  rect: OrderedRect,
  presence: number,
  time: number,
) {
  if (presence < 0.02) return;
  const endX = rect.x;
  const endY = rect.y + rect.h * 0.5;
  const midX = lerp(tip.x, endX, 0.55);
  const midY = lerp(tip.y, endY, 0.35) + Math.sin(time * 1.4) * 4 * presence;
  ctx.save();
  ctx.globalAlpha = presence * 0.8;
  ctx.strokeStyle = "#f2f2ee";
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.quadraticCurveTo(midX, midY, endX, endY);
  ctx.stroke();
  ctx.fillStyle = TONE.coral;
  ctx.beginPath();
  ctx.arc(tip.x, tip.y, 2.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Windows grow from tip scale 0→1 into fixed rest rect — no focus/settle jitter. */
function paintFootageWindow(
  ctx: CanvasRenderingContext2D,
  plates: OrderedPlates,
  runtime: OrderedRuntime,
  item: {
    tip: OrderedPoint;
    rest: OrderedRect;
    video: "habitat" | "dish" | "maze";
    revealAt: number;
    hideAt: number;
  },
  time: number,
) {
  const open = smooth(clamp((time - item.revealAt) / 0.7));
  const hide = smooth(clamp((time - item.hideAt) / 0.45));
  const presence = open * (1 - hide);
  if (presence <= 0.01) return;

  const scale = 0.12 + 0.88 * open;
  const rect: OrderedRect = {
    x: item.tip.x + (item.rest.x - item.tip.x) * open + (item.rest.w * (1 - scale)) / 2,
    y: item.tip.y + (item.rest.y - item.tip.y) * open + (item.rest.h * (1 - scale)) / 2,
    w: item.rest.w * scale,
    h: item.rest.h * scale,
  };

  paintBranchTether(ctx, item.tip, rect, presence, time);

  ctx.save();
  ctx.globalAlpha = presence;
  ctx.fillStyle = "#050505";
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  try {
    drawCoverVideo(ctx, plates, runtime, item.video, rect);
  } catch {
    /* keep fill */
  }
  ctx.strokeStyle = "rgba(255,255,255,0.5)";
  ctx.lineWidth = 1.3;
  ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
  ctx.restore();
}

function paintDishGrowth(
  ctx: CanvasRenderingContext2D,
  plates: OrderedPlates,
  time: number,
  scratch: HTMLCanvasElement,
  mask: HTMLCanvasElement,
) {
  const master = plates.frames[GENERATIVE_MASTER];
  if (!master) return;
  ctx.drawImage(master, 0, 0, ORDERED_RENDER_W, ORDERED_RENDER_H);

  const span = PHASE.generativeEnd - PHASE.researchEnd;
  const local = clamp((time - PHASE.researchEnd) / span);
  const stepFloat = local * GENERATIVE_STEPS.length;
  const step = Math.min(GENERATIVE_STEPS.length - 1, Math.floor(stepFloat));
  const stepLocal = stepFloat - step;

  const fromIdx = GENERATIVE_CONTENT[Math.min(GENERATIVE_CONTENT.length - 1, step)]!;
  const toIdx = GENERATIVE_CONTENT[Math.min(GENERATIVE_CONTENT.length - 1, Math.min(step + 1, GENERATIVE_CONTENT.length - 1))]!;
  const from = plates.frames[fromIdx];
  const to = plates.frames[toIdx];
  if (!from || !to) return;

  const width = ORDERED_RENDER_W;
  const height = ORDERED_RENDER_H;
  const layer = ensureScratch(scratch, width, height);
  const layerCtx = layer.getContext("2d");
  const maskCanvas = ensureScratch(mask, width, height);
  const maskCtx = maskCanvas.getContext("2d");
  if (!layerCtx || !maskCtx) return;

  DISH_LAYOUT.forEach((slot, index) => {
    if (index > step) return;
    const grow = index < step ? 1 : smooth(stepLocal);
    if (grow <= 0.001) return;

    /** Radial growth inside each dish / magnifier — content appears as living fill. */
    maskCtx.clearRect(0, 0, width, height);
    const radius = slot.dish.r * (0.2 + 0.95 * grow);
    const radial = maskCtx.createRadialGradient(
      slot.dish.cx,
      slot.dish.cy,
      0,
      slot.dish.cx,
      slot.dish.cy,
      Math.max(1, radius),
    );
    radial.addColorStop(0, "rgba(255,255,255,1)");
    radial.addColorStop(0.7, "rgba(255,255,255,1)");
    radial.addColorStop(1, "rgba(255,255,255,0)");
    maskCtx.fillStyle = radial;
    maskCtx.fillRect(0, 0, width, height);

    layerCtx.clearRect(0, 0, width, height);
    layerCtx.globalAlpha = 1;
    layerCtx.drawImage(index < step ? to : from, 0, 0, width, height);
    if (index === step && from !== to) {
      layerCtx.globalAlpha = grow;
      layerCtx.drawImage(to, 0, 0, width, height);
      layerCtx.globalAlpha = 1;
    }
    layerCtx.globalCompositeOperation = "destination-in";
    layerCtx.drawImage(maskCanvas, 0, 0);
    layerCtx.globalCompositeOperation = "source-over";

    ctx.save();
    ctx.beginPath();
    ctx.arc(slot.dish.cx, slot.dish.cy, slot.dish.r, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(layer, 0, 0);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(slot.mag.x, slot.mag.y, slot.mag.w, slot.mag.h);
    ctx.clip();
    ctx.globalAlpha = 0.25 + 0.75 * grow;
    ctx.drawImage(index < step || grow > 0.5 ? to : from, 0, 0, width, height);
    ctx.restore();
  });
}

function syncVideos(plates: OrderedPlates, time: number, playing: boolean) {
  const research = time >= 11.8 && time < PHASE.researchEnd + 0.1;
  const items = [plates.habitat, plates.dish, plates.maze];
  items.forEach((video) => {
    if (!video) return;
    if (research && playing && videoReady(video)) {
      if (video.paused) void video.play().catch(() => undefined);
    } else if (!video.paused && (time < 11.5 || time >= PHASE.researchEnd + 0.15)) {
      video.pause();
    }
  });
}

/**
 * One continuous living film:
 * base plate stays, next plate grows through an organic front,
 * filaments + flow particles never stop between chapters.
 */
export function paintOrderedSequence(
  ctx: CanvasRenderingContext2D,
  plates: OrderedPlates,
  time: number,
  playing: boolean,
  runtime: OrderedRuntime,
) {
  const width = ORDERED_RENDER_W;
  const height = ORDERED_RENDER_H;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);

  const opening = plates.frames[0];
  if (!opening) return;

  runtime.scratch = ensureScratch(runtime.scratch, width, height);
  runtime.mask = ensureScratch(runtime.mask, width, height);
  runtime.dishScratch = ensureScratch(runtime.dishScratch, width, height);
  runtime.flowScratch = ensureScratch(runtime.flowScratch, width, height);

  syncVideos(plates, time, playing);

  const state = growthState(time);
  const base = plates.frames[state.base] ?? opening;
  const next = plates.frames[state.next] ?? base;

  /** Generative chapter paints its own chrome, but still grows in from prior plate. */
  const inGenerative = time >= PHASE.researchEnd && time < PHASE.generativeEnd;
  const generativeEnter = smooth(clamp((time - PHASE.researchEnd) / 0.9));

  if (inGenerative) {
    const prior = plates.frames[6] ?? base;
    if (generativeEnter < 0.72) {
      ctx.drawImage(prior, 0, 0, width, height);
      revealThroughMask(
        ctx,
        plates.frames[GENERATIVE_MASTER] ?? next,
        generativeEnter / 0.72,
        { x: width * 0.55, y: height * 0.4 },
        time,
        runtime.scratch,
        runtime.mask,
      );
    } else {
      paintDishGrowth(ctx, plates, time, runtime.dishScratch!, runtime.mask!);
    }

    const leave = smooth(clamp((time - (PHASE.generativeEnd - 0.95)) / 0.95));
    if (leave > 0.001 && plates.frames[12]) {
      revealThroughMask(
        ctx,
        plates.frames[12],
        leave,
        { x: 2100, y: 500 },
        time,
        runtime.scratch,
        runtime.mask,
      );
    }
  } else if (time >= PHASE.generativeEnd) {
    const from = plates.frames[11] ?? base;
    const to = plates.frames[12] ?? from;
    const local = clamp((time - PHASE.generativeEnd) / (PHASE.end - PHASE.generativeEnd));
    ctx.drawImage(from, 0, 0, width, height);
    revealThroughMask(
      ctx,
      to,
      smooth(clamp(local / 0.45)),
      { x: 2100, y: 500 },
      time,
      runtime.scratch,
      runtime.mask,
    );

    /** App panels bloom from tips on the closing plate. */
    FOOTAGE_WINDOWS.apps.forEach((rect, index) => {
      const start = 0.35 + index * 0.14;
      const open = smooth(clamp((local - start) / 0.2));
      if (open <= 0.01 || open >= 0.995) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.x, rect.y, rect.w, rect.h);
      ctx.clip();
      ctx.globalAlpha = 1 - open;
      ctx.fillStyle = "#000000";
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
      paintBranchTether(
        ctx,
        { x: ORGANISM_CORE.cx + 480, y: ORGANISM_CORE.cy - 60 + index * 70 },
        rect,
        open,
        time,
      );
    });
  } else {
    /** Bio + research: continuous growth from plate to plate. */
    ctx.drawImage(base, 0, 0, width, height);
    if (state.next !== state.base && state.amount > 0.001) {
      revealThroughMask(
        ctx,
        next,
        state.amount,
        tipForTransition(state.base, state.next),
        time,
        runtime.scratch,
        runtime.mask,
      );
    }

    /** Stack footage grows from branch tips once plate 07 is the living front. */
    const stackLive =
      (state.base >= 6 || (state.next === 6 && state.amount > 0.4)) && time < PHASE.researchEnd;
    if (stackLive) {
      FOOTAGE_WINDOWS.stack.forEach((item, index) => {
        paintFootageWindow(ctx, plates, runtime, {
          tip: item.tip,
          rest: item.rest,
          video: item.video,
          revealAt: 12.35 + index * 0.32,
          hideAt: 14.75,
        }, time);
      });
    }
  }

  /** Living motion layer — carries cohesion across every chapter join. */
  const filamentPresence =
    time < PHASE.researchEnd
      ? 0.9
      : time < PHASE.researchEnd + 1.2
        ? 0.9 * (1 - smooth((time - PHASE.researchEnd) / 1.2))
        : time > PHASE.generativeEnd
          ? 0.35 * smooth(clamp((time - PHASE.generativeEnd) / 0.8))
          : 0.08;
  const pulseSource = plates.frames[Math.min(state.base, 3)] ?? opening;
  paintCorePulse(ctx, pulseSource, time, filamentPresence * 0.85);
  strokeLivingBranches(ctx, Math.min(time, 14.5), filamentPresence);
  paintFlowParticles(ctx, runtime, time, filamentPresence);
}
