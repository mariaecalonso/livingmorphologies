import { cachedPreview } from "@/lib/slicing/cache";
import { readEvaluatedCatalogue, readEvaluatedSlice as readStoredSlice } from "@/lib/slicing/definitions";
import { readEvaluatedSlice } from "./handoff";
import { cleanPochePreset, projectLinework } from "./linework";
import { buildDrawingSheet } from "./document";
import { advanceDrawingRevision, ensureDrawingRecord, syncDrawingLineage, DRAWINGS_PATH, type DrawingRecord } from "./records";
import { profileLayerDefaults, resolveRepresentation, type RepresentationSettings } from "./representation";
import { applyRepresentation, presentOnScreen, renderSheetSvg } from "./svg";
import { withRefinementLimits } from "./refine-boundary";
import { readDrawingArtifact, writeDrawingArtifact, DRAWING_ARTIFACTS_DIR, type DrawingArtifact } from "./artifacts";
import { applyLayerVisibility, ensureSheetGroups } from "./layers";
import { geometryChecks, type GeometryCheck } from "./migration";
import { applyDrawingOverlay, overlayCoordinateStatus, readDrawingOverlay, sheetFrameOf, DRAWING_OVERLAYS_DIR, type DrawingEditing, type DrawingGroup, type DrawingOverlay } from "./overlays";
import type { DrawingElement } from "./symbols";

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

export type PresentedDrawing = {
  sliceId: string;
  svg: string | null;
  drawingId: string | null;
  revision: number | null;
  drawingType: DrawingRecord["drawingType"] | null;
  status: DrawingRecord["status"] | null;
  elements: DrawingElement[];
  visibility: Partial<Record<string, boolean>>;
  coordinateStatus: "current" | "check";
  representation: RepresentationSettings;
  geometry: GeometryCheck[];
  editing: DrawingEditing;
  groups: DrawingGroup[];
};

function cleanPreset(settings: RepresentationSettings) {
  const preset = cleanPochePreset();
  return {
    ...preset,
    contourSpacing: settings.contourSpacing,
    depth: {
      lowQuantile: settings.depthLowQuantile,
      highQuantile: settings.depthHighQuantile,
      minSpanFt: preset.depth?.minSpanFt ?? 6,
      minSamples: preset.depth?.minSamples ?? 6,
      middle: settings.depthMiddle,
      far: settings.depthFar,
    },
  };
}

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
  const overlay = record ? readDrawingOverlay(record.drawingId, paths.overlayDir) : null;
  const svg = artifact && overlay ? composeSheet(artifact.svg, overlay, false, stored?.scope ?? null) : null;
  return { sliceId, record, artifact, svg };
}

export function composeSheet(svg: string, overlay: DrawingOverlay, screen: boolean, scope: string | null, exactVisibility = false) {
  const visibility = exactVisibility ? overlay.visibility : { ...profileLayerDefaults(scope), ...overlay.visibility };
  const painted = applyLayerVisibility(applyDrawingOverlay(ensureSheetGroups(svg), overlay), visibility);
  const settings = overlay.representation ? resolveRepresentation(overlay.representation, scope) : null;
  const graphic = settings ? applyRepresentation(painted, settings) : painted;
  return screen ? presentOnScreen(graphic, settings?.screenPx) : graphic;
}

/** The sheet the studio and the SVG export show. Opening does not recut. */
export function presentDrawing(sliceId: string, store: DrawingStore = {}): PresentedDrawing | null {
  const opened = openDrawing(sliceId, store);
  if (!opened) return null;
  const overlay = opened.record ? readDrawingOverlay(opened.record.drawingId, store.overlayDir ?? DRAWING_OVERLAYS_DIR) : null;
  const stored = readStoredSlice(sliceId, store.sliceFile);
  const frame = stored ? sheetFrameOf(readEvaluatedSlice(stored)) : null;
  const scope = stored?.scope ?? null;
  return {
    sliceId,
    svg: opened.artifact && overlay ? composeSheet(opened.artifact.svg, overlay, true, scope) : null,
    drawingId: opened.record?.drawingId ?? null,
    revision: opened.record?.revision ?? null,
    drawingType: opened.record?.drawingType ?? overlay?.drawingType ?? null,
    status: opened.record?.status ?? null,
    elements: overlay?.elements ?? [],
    visibility: { ...profileLayerDefaults(scope), ...(overlay?.visibility ?? {}) },
    coordinateStatus: overlayCoordinateStatus(overlay, frame),
    representation: resolveRepresentation(overlay?.representation, scope),
    geometry: geometryChecks(overlay, frame, opened.record?.revision ?? null),
    editing: overlay?.editing ?? { snap: false, snapFt: 1, align: false },
    groups: overlay?.groups ?? [],
  };
}

/**
 * Explicit generate. A changed source or a changed representation writes the next
 * revision and leaves the previous artifact on disk. The same sheet is not written twice.
 * Final Enclosed Model acceptance is still decided by slice standing.
 */
export function generateDrawing(sliceId: string, store: DrawingStore = {}): OpenedDrawing | null {
  const paths = storeOf(store);
  const stored = readStoredSlice(sliceId, paths.sliceFile);
  if (!stored) return null;
  const slice = readEvaluatedSlice(stored);
  const live = livePreviewRevision();
  const overlay = readDrawingOverlay(ensureDrawingRecord(slice, live, paths.drawingFile).drawingId, paths.overlayDir);
  const settings = resolveRepresentation(overlay.representation, slice.scope);
  const preset = cleanPreset(settings);
  const beyond = withRefinementLimits(
    { maxDeviationFt: settings.maxDeviationFt, maxAreaFraction: settings.maxAreaFraction },
    () => projectLinework(slice, preset),
  );
  let record = ensureDrawingRecord(slice, live, paths.drawingFile);
  const sheet = withRefinementLimits(
    { maxDeviationFt: settings.maxDeviationFt, maxAreaFraction: settings.maxAreaFraction },
    () => buildDrawingSheet(slice, {
    beyond,
    depth: beyond.depth,
    lineage: record.status === "missing-slice" ? "stale-preview" : record.status,
    record: { drawingId: record.drawingId, revision: record.revision },
  }));
  const svg = renderSheetSvg(sheet);
  const current = readDrawingArtifact(record.drawingId, record.revision, paths.artifactDir);
  if (current?.svg === svg) return { sliceId, record, artifact: current, svg };
  if (current) {
    const advanced = advanceDrawingRevision(record.drawingId, paths.drawingFile);
    if (!advanced) return null;
    record = advanced;
  }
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
    svg: withRefinementLimits(
      { maxDeviationFt: settings.maxDeviationFt, maxAreaFraction: settings.maxAreaFraction },
      () => renderSheetSvg(buildDrawingSheet(slice, {
        beyond,
        depth: beyond.depth,
        lineage: record.status === "missing-slice" ? "stale-preview" : record.status,
        record: { drawingId: record.drawingId, revision: record.revision },
      })),
    ),
  }, paths.artifactDir);
  return { sliceId, record, artifact, svg: artifact.svg };
}
