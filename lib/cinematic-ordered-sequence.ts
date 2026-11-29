/** Locked 13-frame Physarum introduction. Graphics are not redesigned. */

export const ORDERED_SEQUENCE_SECONDS = 30;
export const ORDERED_SEQUENCE_FPS = 60;
export const ORDERED_RENDER_W = 3840;
export const ORDERED_RENDER_H = 1120;
export const ORDERED_CANVAS_W = 7404;
export const ORDERED_CANVAS_H = 2160;

/** Cache-bust when normalize fit / compositor changes. */
export const ORDERED_FRAME_SRC = Array.from({ length: 13 }, (_, index) => {
  const id = String(index + 1).padStart(2, "0");
  return `/physarum-ordered-sequence/${id}.jpg?v=motion1`;
});

/** Authentic experimental footage used in place of illustrated play-button placeholders. */
export const ORDERED_FOOTAGE = {
  habitat: "/lab/physarum-video/media?clip=recorda",
  dish: "/lab/physarum-video/media?clip=recordb",
  maze: "/lab/physarum-video/media?clip=project",
  forage: "/physarum-forage.mp4",
  detail: "/physarum-detail.mp4",
} as const;

/**
 * Narrative beats (seconds).
 * 00–07 biological growth · 07–15 research footage · 15–25 generative translation · 25–30 applications
 */
export const PHASE = {
  bioEnd: 7,
  researchEnd: 15,
  generativeEnd: 25,
  end: ORDERED_SEQUENCE_SECONDS,
} as const;

/**
 * Opening (0–7s): 01 locked base; 02 → 03 → 04 revealed along branch corridors.
 */
export const BIO_GROWTH = [
  { at: 0.0, frame: 0 },
  { at: 0.55, frame: 1 },
  { at: 2.4, frame: 2 },
  { at: 4.25, frame: 3 },
  { at: 7.0, frame: 3 },
] as const;

export const GENERATIVE_STEPS = ["EXPLORE", "SENSE", "MOVE", "REINFORCE", "ADAPT", "REPEAT"] as const;

/** Generative master chrome is frame 08; dish interiors advance through 08→12. */
export const GENERATIVE_MASTER = 7;
export const GENERATIVE_CONTENT = [7, 8, 9, 10, 11] as const;

export type OrderedRect = { x: number; y: number; w: number; h: number };
export type OrderedPoint = { x: number; y: number };

/** Six Petri dishes + magnifiers on the cover-normalized generative board. */
export const DISH_LAYOUT = (() => {
  const count = 6;
  const span = 2480;
  const start = (ORDERED_RENDER_W - span) / 2;
  const cy = 390;
  const r = 108;
  const magY = 640;
  const magH = 168;
  const magW = 236;
  return Array.from({ length: count }, (_, index) => {
    const cx = start + (span / count) * (index + 0.5);
    return {
      dish: { cx, cy, r },
      mag: { x: cx - magW / 2, y: magY, w: magW, h: magH } satisfies OrderedRect,
    };
  });
})();

/**
 * Research footage windows + the branch tips they grow from.
 * Tips sit on the rightward organism tendrils of frames 04–07.
 */
export const FOOTAGE_WINDOWS = {
  habitat: {
    tip: { x: 2280, y: 470 } satisfies OrderedPoint,
    rest: { x: 2480, y: 220, w: 980, h: 640 } satisfies OrderedRect,
    focus: { x: 1680, y: 120, w: 1480, h: 880 } satisfies OrderedRect,
    video: "habitat" as const,
    revealAt: 7.05,
    settleAt: 8.55,
  },
  lab: {
    tip: { x: 2360, y: 620 } satisfies OrderedPoint,
    rest: { x: 2520, y: 180, w: 920, h: 820 } satisfies OrderedRect,
    focus: { x: 1760, y: 80, w: 1400, h: 960 } satisfies OrderedRect,
    video: "maze" as const,
    revealAt: 9.15,
    settleAt: 10.7,
  },
  stack: [
    {
      tip: { x: 2420, y: 260 } satisfies OrderedPoint,
      rest: { x: 2780, y: 90, w: 820, h: 250 } satisfies OrderedRect,
      focus: { x: 1960, y: 80, w: 1280, h: 520 } satisfies OrderedRect,
      video: "habitat" as const,
      revealAt: 12.05,
      settleAt: 13.15,
    },
    {
      tip: { x: 2460, y: 500 } satisfies OrderedPoint,
      rest: { x: 2780, y: 380, w: 820, h: 250 } satisfies OrderedRect,
      focus: { x: 1960, y: 300, w: 1280, h: 520 } satisfies OrderedRect,
      video: "dish" as const,
      revealAt: 12.75,
      settleAt: 13.75,
    },
    {
      tip: { x: 2500, y: 740 } satisfies OrderedPoint,
      rest: { x: 2780, y: 670, w: 820, h: 250 } satisfies OrderedRect,
      focus: { x: 1960, y: 520, w: 1280, h: 520 } satisfies OrderedRect,
      video: "maze" as const,
      revealAt: 13.45,
      settleAt: 14.45,
    },
  ],
  apps: [
    { x: 2480, y: 40, w: 1180, h: 250 } satisfies OrderedRect,
    { x: 2480, y: 360, w: 1180, h: 280 } satisfies OrderedRect,
    { x: 2360, y: 720, w: 1300, h: 300 } satisfies OrderedRect,
  ],
};

/** Organism core stays anchored through the opening. */
export const ORGANISM_CORE = { cx: 1180, cy: 560, rx: 720, ry: 420 };

export const PREVIOUS_INTRO_BACKUP = "/physarum-organism-intro-candidate.backup.mp4";
export const PREVIOUS_INTRO_ACTIVE = "/physarum-organism-intro-candidate.mp4";
