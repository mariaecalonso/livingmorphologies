import { cachedPreview } from "@/lib/slicing/cache";
import { readEvaluatedCatalogue, readEvaluatedSlice as readStoredSlice } from "@/lib/slicing/definitions";
import { readEvaluatedSlice } from "./handoff";
import { projectLinework } from "./linework";
import { buildDrawingSheet } from "./document";
import { ensureDrawingRecord, syncDrawingLineage, DRAWINGS_PATH, type DrawingRecord } from "./records";
import { renderSheetSvg } from "./svg";
import { readDrawingArtifact, writeDrawingArtifact, DRAWING_ARTIFACTS_DIR, type DrawingArtifact } from "./artifacts";
import { applyDrawingOverlay, readDrawingOverlay, DRAWING_OVERLAYS_DIR } from "./overlays";

export type DrawingStore = {
  sliceFile?: string;
  drawingFile?: string;
  artifactDir?: string;
  overlayDir?: string;
};

export type OpenedDrawing = {
  sliceId: string;
  record: DrawingRecord | null;
  artifact: DrawingArtifact | null;
  svg: string | null;
};

function livePreviewRevision() {
  try {
    return cachedPreview().sourceRevision;
  } catch {
    return "";
  }
}

function storeOf(store: DrawingStore = {}) {
  return {
    sliceFile: store.sliceFile,
    drawingFile: store.drawingFile ?? DRAWINGS_PATH,
    artifactDir: store.artifactDir ?? DRAWING_ARTIFACTS_DIR,
    overlayDir: store.overlayDir ?? DRAWING_OVERLAYS_DIR,
  };
}

/**
 * Read the drawing that was last generated for this slice.
 * Syncs standing only. Does not recut, project, or replace the sheet.
 */
export function openDrawing(sliceId: string, store: DrawingStore = {}): OpenedDrawing | null {
  const paths = storeOf(store);
  const stored = readStoredSlice(sliceId, paths.sliceFile);
  const live = livePreviewRevision();
  const slices = readEvaluatedCatalogue(paths.sliceFile).slices;
  const records = syncDrawingLineage(slices, live, paths.drawingFile);
  const record = records.find((item) => item.sourceSliceId === sliceId) ?? null;
  if (!stored && !record) return null;
  const artifact = record ? readDrawingArtifact(record.drawingId, record.revision, paths.artifactDir) : null;
  const svg = artifact && record ? applyDrawingOverlay(artifact.svg, readDrawingOverlay(record.drawingId, paths.overlayDir), record.drawingType) : null;
  return { sliceId, record, artifact, svg };
}

/**
 * Explicit generate. Advances the drawing revision only when the cited slice changed,
 * writes a new artifact, and leaves earlier revisions on disk.
 * Final Enclosed Model acceptance is still decided by slice standing.
 */
export function generateDrawing(sliceId: string, store: DrawingStore = {}): OpenedDrawing | null {
  const paths = storeOf(store);
  const stored = readStoredSlice(sliceId, paths.sliceFile);
  if (!stored) return null;
  const slice = readEvaluatedSlice(stored);
  const live = livePreviewRevision();
  const beyond = projectLinework(slice);
  const record = ensureDrawingRecord(slice, live, paths.drawingFile);
  const sheet = buildDrawingSheet(slice, {
    beyond,
    lineage: record.status === "missing-slice" ? "stale-preview" : record.status,
    record: { drawingId: record.drawingId, revision: record.revision },
  });
  const artifact = writeDrawingArtifact({
    contract: "skill5-drawing-artifact-v1",
    drawingId: record.drawingId,
    revision: record.revision,
    sourceSliceId: slice.sliceId,
    sourceSliceUpdatedAt: record.sourceSliceUpdatedAt,
    sourceRevision: record.sourceRevision,
    sourceFinalModelRevisionId: record.sourceFinalModelRevisionId,
    showSubject: slice.showSubject !== false,
    showContext: slice.showContext === true,
    viewLabel: slice.view.label,
    keepNormalSide: slice.view.keepNormalSide === true,
    beyondStatus: beyond.status,
    svg: renderSheetSvg(sheet),
  }, paths.artifactDir);
  return { sliceId, record, artifact, svg: artifact.svg };
}
