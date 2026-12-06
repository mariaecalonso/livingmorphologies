/**
 * Presentation framing on the 7407 × 2160 canvas.
 * A frame stores position, a uniform pixels-per-foot scale, and the sheet window it clips to.
 * Studio pan and zoom never write one of these.
 */

export const PRESENTATION_WIDTH = 7407;
export const PRESENTATION_HEIGHT = 2160;

export type SheetWindow = {
  minX: number;
  minY: number;
  width: number;
  height: number;
};

export type PresentationSlot = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type CompositionFrame = {
  slot: PresentationSlot;
  view: SheetWindow;
  /** Presentation pixels for one model foot. The same value in both axes. */
  pixelsPerFoot: number;
  scaleGroupId: string | null;
};

/** Starting pixels per foot. A scale group for that scope replaces this. Not a paper scale. */
export const SCOPE_PIXELS_PER_FOOT = {
  "whole-building": 6,
  "selected-chunks": 14,
  "room-program": 28,
} as const;

export type DrawingScope = keyof typeof SCOPE_PIXELS_PER_FOOT;

export function scopePixelsPerFoot(scope: string | null | undefined) {
  if (scope === "whole-building" || scope === "selected-chunks" || scope === "room-program") return SCOPE_PIXELS_PER_FOOT[scope];
  return SCOPE_PIXELS_PER_FOOT["room-program"];
}

export function clampPixelsPerFoot(value: number) {
  if (!Number.isFinite(value)) return SCOPE_PIXELS_PER_FOOT["room-program"];
  return Math.min(400, Math.max(0.25, value));
}

export function contentSlot(kind: "single" | "narrative" | "comparative", index: number): PresentationSlot {
  if (kind === "comparative") {
    return index === 0
      ? { x: 640, y: 120, width: 3200, height: 1880 }
      : { x: 4000, y: 120, width: 3200, height: 1880 };
  }
  return { x: 640, y: 100, width: 6600, height: 1960 };
}

export function parseViewBox(svg: string): SheetWindow | null {
  const found = svg.match(/viewBox="([^"]+)"/);
  if (!found) return null;
  const [minX, minY, width, height] = found[1].trim().split(/[\s,]+/).map(Number);
  if (![minX, minY, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { minX, minY, width, height };
}

function finiteSlot(slot: PresentationSlot): PresentationSlot {
  return {
    x: Number.isFinite(slot.x) ? slot.x : 0,
    y: Number.isFinite(slot.y) ? slot.y : 0,
    width: Math.max(1, Number.isFinite(slot.width) ? slot.width : 1),
    height: Math.max(1, Number.isFinite(slot.height) ? slot.height : 1),
  };
}

/** Shows the whole sheet in the slot. This changes pixels per foot and is saved only when the user saves. */
export function fitFrame(viewBox: SheetWindow, slotMax: PresentationSlot, scaleGroupId: string | null = null): CompositionFrame {
  const slot = finiteSlot(slotMax);
  const pixelsPerFoot = clampPixelsPerFoot(Math.min(slot.width / viewBox.width, slot.height / viewBox.height));
  return {
    scaleGroupId,
    pixelsPerFoot,
    view: { ...viewBox },
    slot: {
      x: slot.x,
      y: slot.y,
      width: viewBox.width * pixelsPerFoot,
      height: viewBox.height * pixelsPerFoot,
    },
  };
}

/** Keeps the scale and the slot. The window is centered on the sheet, which clips whatever does not fit. */
export function frameAtScale(viewBox: SheetWindow, slotMax: PresentationSlot, pixelsPerFoot: number, scaleGroupId: string | null = null): CompositionFrame {
  const slot = finiteSlot(slotMax);
  const scale = clampPixelsPerFoot(pixelsPerFoot);
  const width = slot.width / scale;
  const height = slot.height / scale;
  return {
    scaleGroupId,
    pixelsPerFoot: scale,
    slot,
    view: {
      minX: viewBox.minX + (viewBox.width - width) / 2,
      minY: viewBox.minY + (viewBox.height - height) / 2,
      width,
      height,
    },
  };
}

/** Changes scale without moving the slot. The clip stays centered and both axes use the new scale. */
export function setPixelsPerFoot(frame: CompositionFrame, pixelsPerFoot: number): CompositionFrame {
  const scale = clampPixelsPerFoot(pixelsPerFoot);
  const centerX = frame.view.minX + frame.view.width / 2;
  const centerY = frame.view.minY + frame.view.height / 2;
  const width = frame.slot.width / scale;
  const height = frame.slot.height / scale;
  return {
    ...frame,
    pixelsPerFoot: scale,
    view: { minX: centerX - width / 2, minY: centerY - height / 2, width, height },
  };
}

export function moveSlot(frame: CompositionFrame, x: number, y: number): CompositionFrame {
  return { ...frame, slot: { ...frame.slot, x, y } };
}

export function setSlotSize(frame: CompositionFrame, width: number, height: number): CompositionFrame {
  const next = { ...frame, slot: { ...frame.slot, width: Math.max(1, width), height: Math.max(1, height) } };
  return setPixelsPerFoot(next, frame.pixelsPerFoot);
}

export function moveClip(frame: CompositionFrame, minX: number, minY: number): CompositionFrame {
  return { ...frame, view: { ...frame.view, minX, minY } };
}

export function sameScale(frames: readonly CompositionFrame[]) {
  if (!frames.length) return true;
  return frames.every((frame) => Math.abs(frame.pixelsPerFoot - frames[0].pixelsPerFoot) < 1e-6);
}
