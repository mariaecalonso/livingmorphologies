import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import type { SheetMark, SheetPath } from "./document";
import { representationOverrideOf, type RepresentationOverride } from "./representation";
import type { FurnitureProjection } from "./furniture-geometry";
import { DRAWING_ELEMENT_KINDS, materializeElements, type DrawingElement } from "./symbols";
import { appendLayerMarks, overlayGroupMarkup } from "./svg";

export type { DrawingElement, DrawingElementKind } from "./symbols";

/**
 * Furniture, entourage, and architectural notes belong to the drawing,
 * not to the evaluated slice. Saving them writes this file only.
 * It does not advance a drawing revision or replace a generated sheet.
 */
export const DRAWING_OVERLAY_CONTRACT = "skill5-drawing-overlay-v1" as const;
export const DRAWING_OVERLAYS_DIR = path.join(process.cwd(), "data", "skill5", "drawing-overlays");
/** Hand corrections written by scripts/chunk-drawing-fixes.ts. Other overlay elements never use this prefix. */
export const DRAWING_FIX_PREFIX = "fix-";

/** A stored path. `dash` is a sheet-foot pattern. Paths that omit it stay solid. */
export type DrawingOverlayPath = SheetPath & {
  dash?: number[];
};

export type DrawingOverlay = {
  contract: typeof DRAWING_OVERLAY_CONTRACT;
  drawingId: string;
  /** Revision the notes were edited against. Informational. Saving does not change it on the drawing record. */
  basedOnRevision: number;
  drawingType?: "floor-plan" | "section";
  furniture: DrawingOverlayPath[];
  entourage: DrawingOverlayPath[];
  annotations: SheetMark[];
  /** Placed symbols. When this array is present it is the source for the overlay groups. */
  elements?: DrawingElement[];
  /** Layer id to visible. Absent keys stay visible. */
  visibility?: Partial<Record<string, boolean>>;
  /** Graphic overrides. Absent means the Clean Poché preset. Geometry checks stay on. */
  representation?: RepresentationOverride;
  /** Sheet frame the additions were drawn against. A later source change does not move them. */
  sheetFrame?: SheetFrame;
  /** Placement options. Independent of layer visibility. */
  editing?: DrawingEditing;
  groups?: DrawingGroup[];
  updatedAt: string;
};

export type DrawingEditing = {
  snap: boolean;
  snapFt: number;
  align: boolean;
};

export type DrawingGroup = {
  id: string;
  name: string;
  locked: boolean;
};

export type SheetFrame = {
  sourceRevision: string;
  sourceSliceUpdatedAt: string;
  origin: { x: number; y: number; z: number };
  right: { x: number; y: number; z: number };
  up: { x: number; y: number; z: number };
};

function closePoint(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4 && Math.abs(a.z - b.z) < 1e-4;
}

export function sheetFrameOf(slice: EvaluatedSlice): SheetFrame {
  return {
    sourceRevision: slice.sourceRevision,
    sourceSliceUpdatedAt: slice.updatedAt,
    origin: slice.plane.origin,
    right: slice.sheet.right,
    up: slice.sheet.up,
  };
}

export function sameSheetFrame(a: SheetFrame, b: SheetFrame) {
  return a.sourceRevision === b.sourceRevision
    && a.sourceSliceUpdatedAt === b.sourceSliceUpdatedAt
    && closePoint(a.origin, b.origin)
    && closePoint(a.right, b.right)
    && closePoint(a.up, b.up);
}

/** Additions stay in place. A missing or moved source is reported, not repaired. */
export function overlayCoordinateStatus(overlay: DrawingOverlay | null, frame: SheetFrame | null): "current" | "check" {
  const placed = (overlay?.elements?.length ?? 0) > 0;
  if (!placed) return "current";
  if (!overlay?.sheetFrame || !frame) return overlay?.sheetFrame && !frame ? "check" : "current";
  return sameSheetFrame(overlay.sheetFrame, frame) ? "current" : "check";
}

function isEditing(value: unknown): value is DrawingEditing {
  if (!value || typeof value !== "object") return false;
  const editing = value as DrawingEditing;
  return typeof editing.snap === "boolean" && typeof editing.align === "boolean" && typeof editing.snapFt === "number" && editing.snapFt > 0 && editing.snapFt <= 20;
}

function isGroup(value: unknown): value is DrawingGroup {
  if (!value || typeof value !== "object") return false;
  const group = value as DrawingGroup;
  return typeof group.id === "string" && typeof group.name === "string" && typeof group.locked === "boolean";
}

function isPoint3(value: unknown): value is { x: number; y: number; z: number } {
  if (!value || typeof value !== "object") return false;
  const point = value as { x: unknown; y: unknown; z: unknown };
  return typeof point.x === "number" && typeof point.y === "number" && typeof point.z === "number";
}

function isFrame(value: unknown): value is SheetFrame {
  if (!value || typeof value !== "object") return false;
  const frame = value as SheetFrame;
  return typeof frame.sourceRevision === "string"
    && typeof frame.sourceSliceUpdatedAt === "string"
    && isPoint3(frame.origin)
    && isPoint3(frame.right)
    && isPoint3(frame.up);
}

function empty(drawingId: string, basedOnRevision = 0): DrawingOverlay {
  return {
    contract: DRAWING_OVERLAY_CONTRACT,
    drawingId,
    basedOnRevision,
    furniture: [],
    entourage: [],
    annotations: [],
    updatedAt: "",
  };
}

function isPath(value: unknown): value is SheetPath {
  if (!value || typeof value !== "object") return false;
  const path = value as SheetPath;
  return typeof path.id === "string" && Array.isArray(path.rings);
}

function isElement(value: unknown): value is DrawingElement {
  if (!value || typeof value !== "object") return false;
  const element = value as DrawingElement;
  return typeof element.id === "string"
    && (DRAWING_ELEMENT_KINDS as readonly string[]).includes(element.kind)
    && Number.isFinite(element.x)
    && Number.isFinite(element.y)
    && Number.isFinite(element.rotation);
}

function isVisibility(value: unknown): value is Partial<Record<string, boolean>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((item) => typeof item === "boolean");
}

function isMark(value: unknown): value is SheetMark {
  if (!value || typeof value !== "object") return false;
  const mark = value as SheetMark;
  return (mark.kind === "text" || mark.kind === "scale" || mark.kind === "arrow") && typeof mark.id === "string";
}

export function drawingOverlayPath(drawingId: string, directory = DRAWING_OVERLAYS_DIR) {
  return path.join(directory, `${drawingId}.json`);
}

export function readDrawingOverlay(drawingId: string, directory = DRAWING_OVERLAYS_DIR): DrawingOverlay {
  try {
    const parsed = JSON.parse(readFileSync(drawingOverlayPath(drawingId, directory), "utf8")) as Partial<DrawingOverlay>;
    if (parsed.contract !== DRAWING_OVERLAY_CONTRACT || parsed.drawingId !== drawingId) return empty(drawingId);
    return {
      contract: DRAWING_OVERLAY_CONTRACT,
      drawingId,
      basedOnRevision: typeof parsed.basedOnRevision === "number" ? parsed.basedOnRevision : 0,
      drawingType: parsed.drawingType === "section" || parsed.drawingType === "floor-plan" ? parsed.drawingType : undefined,
      furniture: Array.isArray(parsed.furniture) ? parsed.furniture.filter(isPath) : [],
      entourage: Array.isArray(parsed.entourage) ? parsed.entourage.filter(isPath) : [],
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations.filter(isMark) : [],
      elements: Array.isArray(parsed.elements) ? parsed.elements.filter(isElement) : undefined,
      visibility: isVisibility(parsed.visibility) ? parsed.visibility : undefined,
      representation: representationOverrideOf(parsed.representation),
      sheetFrame: isFrame(parsed.sheetFrame) ? parsed.sheetFrame : undefined,
      editing: isEditing(parsed.editing) ? parsed.editing : undefined,
      groups: Array.isArray(parsed.groups) ? parsed.groups.filter(isGroup) : undefined,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return empty(drawingId);
  }
}

/** Writes the overlay file and nothing else. The cited drawing revision stays where it is. */
export function writeDrawingOverlay(overlay: DrawingOverlay, directory = DRAWING_OVERLAYS_DIR): DrawingOverlay {
  const drawn = Array.isArray(overlay.elements)
    ? materializeElements(overlay.elements, overlay.drawingType ?? "floor-plan")
    : null;
  const fixPaths = overlay.furniture.filter((item) => item.id.startsWith(DRAWING_FIX_PREFIX));
  const fixMarks = overlay.annotations.filter((item) => item.id.startsWith(DRAWING_FIX_PREFIX));
  const stored: DrawingOverlay = {
    ...overlay,
    contract: DRAWING_OVERLAY_CONTRACT,
    furniture: drawn ? [...drawn.furniture.filter((item) => !item.id.startsWith(DRAWING_FIX_PREFIX)), ...fixPaths] : overlay.furniture,
    entourage: drawn ? drawn.entourage : overlay.entourage,
    annotations: drawn ? fixMarks : overlay.annotations,
    updatedAt: new Date().toISOString(),
  };
  mkdirSync(directory, { recursive: true });
  const file = drawingOverlayPath(stored.drawingId, directory);
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  rmSync(file, { force: true });
  renameSync(temporary, file);
  return stored;
}

function replaceGroup(svg: string, id: string, markup: string) {
  const pattern = new RegExp(`<g id="${id}"[^>]*>[\\s\\S]*?</g>`);
  if (pattern.test(svg)) return svg.replace(pattern, markup);
  return svg.replace("</svg>", `${markup}</svg>`);
}

/**
 * Paints saved overlay layers onto a stored sheet for display and export.
 * An empty overlay returns the stored SVG unchanged.
 * Placed elements replace the furniture, figure, label, dimension, and reference groups.
 * Notes are appended to the sheet annotation group.
 */
export function applyDrawingOverlay(svg: string, overlay: DrawingOverlay, projection?: FurnitureProjection) {
  if (Array.isArray(overlay.elements)) {
    const drawn = materializeElements(overlay.elements, projection?.drawingType ?? overlay.drawingType ?? "floor-plan", projection);
    const fixPaths = overlay.furniture.filter((item) => item.id.startsWith(DRAWING_FIX_PREFIX));
    const fixMarks = overlay.annotations.filter((item) => item.id.startsWith(DRAWING_FIX_PREFIX));
    let next = svg;
    next = replaceGroup(next, "furniture", overlayGroupMarkup("furniture", [...drawn.furniture, ...fixPaths], []));
    next = replaceGroup(next, "entourage", overlayGroupMarkup("entourage", drawn.entourage, []));
    next = replaceGroup(next, "program-labels", overlayGroupMarkup("program-labels", [], drawn.programLabels));
    next = replaceGroup(next, "dimensions", overlayGroupMarkup("dimensions", drawn.dimensions.paths, drawn.dimensions.marks));
    next = replaceGroup(next, "section-references", overlayGroupMarkup("section-references", drawn.sectionReferencePaths, drawn.sectionReferences));
    next = appendLayerMarks(next, "annotation", drawn.notes);
    next = appendLayerMarks(next, "architectural-annotation", [...drawn.research, ...fixMarks]);
    return next;
  }
  if (!overlay.furniture.length && !overlay.entourage.length && !overlay.annotations.length) return svg;
  let next = svg;
  if (overlay.furniture.length) next = replaceGroup(next, "furniture", overlayGroupMarkup("furniture", overlay.furniture, []));
  if (overlay.entourage.length) next = replaceGroup(next, "entourage", overlayGroupMarkup("entourage", overlay.entourage, []));
  if (overlay.annotations.length) next = replaceGroup(next, "architectural-annotation", overlayGroupMarkup("architectural-annotation", [], overlay.annotations));
  return next;
}
