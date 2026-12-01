import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SheetMark, SheetPath } from "./document";
import { overlayGroupMarkup } from "./svg";

/**
 * Furniture, entourage, and architectural notes belong to the drawing,
 * not to the evaluated slice. Saving them writes this file only.
 * It does not advance a drawing revision or replace a generated sheet.
 */
export const DRAWING_OVERLAY_CONTRACT = "skill5-drawing-overlay-v1" as const;
export const DRAWING_OVERLAYS_DIR = path.join(process.cwd(), "data", "skill5", "drawing-overlays");

export type DrawingOverlay = {
  contract: typeof DRAWING_OVERLAY_CONTRACT;
  drawingId: string;
  /** Revision the notes were edited against. Informational. Saving does not change it on the drawing record. */
  basedOnRevision: number;
  furniture: SheetPath[];
  entourage: SheetPath[];
  annotations: SheetMark[];
  updatedAt: string;
};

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
      furniture: Array.isArray(parsed.furniture) ? parsed.furniture.filter(isPath) : [],
      entourage: Array.isArray(parsed.entourage) ? parsed.entourage.filter(isPath) : [],
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations.filter(isMark) : [],
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return empty(drawingId);
  }
}

/** Writes the overlay file and nothing else. The cited drawing revision stays where it is. */
export function writeDrawingOverlay(overlay: DrawingOverlay, directory = DRAWING_OVERLAYS_DIR): DrawingOverlay {
  const stored: DrawingOverlay = {
    ...overlay,
    contract: DRAWING_OVERLAY_CONTRACT,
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

function replaceGroup(svg: string, id: "furniture" | "entourage" | "architectural-annotation", markup: string) {
  const pattern = new RegExp(`<g id="${id}" data-layer="${id}"[^>]*>[\\s\\S]*?</g>`);
  if (pattern.test(svg)) return svg.replace(pattern, markup);
  return svg.replace("</svg>", `${markup}</svg>`);
}

/**
 * Paints saved overlay layers onto a stored sheet for display and export.
 * An empty overlay returns the stored SVG unchanged.
 */
export function applyDrawingOverlay(svg: string, overlay: DrawingOverlay, drawingType?: "floor-plan" | "section") {
  const furniture = drawingType === "section" ? [] : overlay.furniture;
  if (!furniture.length && !overlay.entourage.length && !overlay.annotations.length) return svg;
  let next = svg;
  if (furniture.length) next = replaceGroup(next, "furniture", overlayGroupMarkup("furniture", furniture, []));
  if (overlay.entourage.length) next = replaceGroup(next, "entourage", overlayGroupMarkup("entourage", overlay.entourage, []));
  if (overlay.annotations.length) next = replaceGroup(next, "architectural-annotation", overlayGroupMarkup("architectural-annotation", [], overlay.annotations));
  return next;
}
