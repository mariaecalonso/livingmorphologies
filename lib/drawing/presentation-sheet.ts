import path from "node:path";
import { readDrawingArtifact } from "./artifacts";
import { composeSheet, projectionOf } from "./compose";
import { readEvaluatedSlice } from "./handoff";
import { TEST_SLICE_FILE } from "./geometry-source";
import { readEvaluatedSlice as readStoredSlice } from "@/lib/slicing/definitions";
import { PRESENTATION_HEIGHT, PRESENTATION_WIDTH, type CompositionFrame } from "./framing";
import type { DrawingOverlay } from "./overlays";
import { DRAWING_OVERLAY_CONTRACT } from "./overlays";
import { physicalSvg } from "./physical-svg";
import { repairStoredFont } from "./svg";
import type { DrawingComposition } from "./presentations";

const FONT = "&quot;acumin-variable&quot;, Helvetica, Arial, sans-serif";

function nest(svg: string, frame: CompositionFrame) {
  const inner = repairStoredFont(svg).replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
  const { slot, view } = frame;
  return `<svg x="${slot.x}" y="${slot.y}" width="${slot.width}" height="${slot.height}" viewBox="${view.minX} ${view.minY} ${view.width} ${view.height}" preserveAspectRatio="none" overflow="hidden">${inner}</svg>`;
}

/**
 * The sheet Presentation Mode and the presentation export both use.
 * Nested view boxes are the saved clip. Stroke widths stay presentation pixels.
 */
export function renderPresentationSvg(composition: DrawingComposition, sheets: readonly string[]) {
  const limit = composition.kind === "comparative" ? 2 : 1;
  const items = composition.items.slice(0, limit);
  const titleX = 80;
  const drawings = items.map((item, index) => nest(sheets[index] ?? "", item.frame)).join("");
  const narrative = composition.kind === "narrative" && composition.narrative
    ? `<text x="${titleX}" y="1680" fill="#9a9a9a" font-family="${FONT}" font-size="28" font-weight="400">${escapeText(composition.narrative)}</text>`
    : "";
  const captions = items.map((item) => {
    const slot = item.frame.slot;
    return `<text x="${slot.x}" y="${slot.y + slot.height + 36}" fill="#9a9a9a" font-family="${FONT}" font-size="22" font-weight="400">${escapeText(item.caption)}</text>`;
  }).join("");
  const scaleLabel = `${trim(composition.pixelsPerFoot)} px/ft`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${PRESENTATION_WIDTH}" height="${PRESENTATION_HEIGHT}" viewBox="0 0 ${PRESENTATION_WIDTH} ${PRESENTATION_HEIGHT}">
<rect width="100%" height="100%" fill="#000000"/>
<text x="${titleX}" y="160" fill="#f2f2ee" font-family="${FONT}" font-size="42" font-weight="400">${escapeText(composition.title || composition.name)}</text>
<text x="${titleX}" y="220" fill="#9a9a9a" font-family="${FONT}" font-size="22" font-weight="400">${scaleLabel}</text>
${narrative}
${drawings}
${captions}
</svg>`;
}

function trim(value: number) {
  return String(Math.round(value * 1000) / 1000);
}

function escapeText(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Screen strokes, so a change of framing does not change line weight. Visibility is the snapshot, not the live profile. */
export function sheetForItem(item: DrawingComposition["items"][number], directory?: string) {
  const artifact = readDrawingArtifact(item.drawingId, item.revision, directory);
  if (!artifact) return null;
  const overlay: DrawingOverlay = {
    contract: DRAWING_OVERLAY_CONTRACT,
    drawingId: item.drawingId,
    basedOnRevision: item.revision,
    drawingType: item.drawingType,
    furniture: [],
    entourage: [],
    annotations: [],
    elements: item.elements,
    visibility: item.visibility,
    representation: item.representation,
    updatedAt: "",
  };
  const sliceFile = directory?.replace(/\\/g, "/").includes("test-model") ? path.join(process.cwd(), TEST_SLICE_FILE) : undefined;
  const stored = readStoredSlice(item.sliceId, sliceFile);
  return composeSheet(artifact.svg, overlay, true, null, true, stored ? projectionOf(readEvaluatedSlice(stored)) : undefined);
}

export function architecturalSvg(svg: string, research: boolean | null, scale: unknown = 100) {
  return physicalSvg(repairStoredFont(svg), scale, research);
}
