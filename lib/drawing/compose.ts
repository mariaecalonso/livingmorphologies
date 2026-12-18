import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sourceRevisionFor } from "./geometry-source";
import { readEvaluatedCatalogue, readEvaluatedSlice as readStoredSlice } from "@/lib/slicing/definitions";
import { readEvaluatedSlice } from "./handoff";
import { cleanPochePreset, projectLinework } from "./linework";
import { buildDrawingSheet } from "./document";
import { DRAWING_RECORD_CONTRACT, ensureDrawingRecord, readDrawingRecords, standingDrawingRecords, DRAWINGS_PATH, type DrawingRecord } from "./records";
import { profileLayerDefaults, resolveRepresentation, type RepresentationSettings } from "./representation";
import { applyRepresentation, presentOnScreen, renderSheetSvg, repairStoredFont } from "./svg";
import { withRefinementLimits } from "./refine-boundary";
import { readDrawingArtifact, writeDrawingArtifact, DRAWING_ARTIFACTS_DIR, type DrawingArtifact } from "./artifacts";
import { applyLayerVisibility, ensureSheetGroups } from "./layers";
import { geometryChecks, type GeometryCheck, type PlacementEvidence } from "./migration";
import { projectToSheet } from "./sheet";
import { readVerifiedGeometry } from "./verified-geometry";
import { applyDrawingOverlay, overlayCoordinateStatus, readDrawingOverlay, sheetFrameOf, DRAWING_OVERLAYS_DIR, type DrawingEditing, type DrawingGroup, type DrawingOverlay, type SheetFrame } from "./overlays";
import type { FurnitureProjection } from "./furniture-geometry";
import type { DrawingElement } from "./symbols";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";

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
  sheetFrame: SheetFrame | null;
  sheetLook: { x: number; y: number; z: number } | null;
};

function cleanPreset(settings: RepresentationSettings) {
  const preset = cleanPochePreset();
  return {
    ...preset,
    contourSpacing: settings.contourSpacing,
    depth: {
      lowQuantile: settings.depthLowQuantile,
      highQuantile: settings.depthHighQuantile,
      minSpanFt: settings.depthMinSpanFt,
      minSamples: preset.depth?.minSamples ?? 6,
      middle: settings.depthMiddle,
      far: settings.depthFar,
    },
  };
}

function livePreviewRevision(slice?: { assemblyId: string | null }) {
  if (slice) return sourceRevisionFor(slice);
  return sourceRevisionFor({ assemblyId: "A07" });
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
 * Computes standing for display. Does not write records, recut, or replace the sheet.
 */
export function openDrawing(sliceId: string, store: DrawingStore = {}): OpenedDrawing | null {
  const paths = storeOf(store);
  const stored = readStoredSlice(sliceId, paths.sliceFile);
  const live = livePreviewRevision(stored ?? undefined);
  const slices = readEvaluatedCatalogue(paths.sliceFile).slices;
  const records = standingDrawingRecords(slices, live, paths.drawingFile);
  const record = records.find((item) => item.sourceSliceId === sliceId) ?? null;
  if (!stored && !record) return null;
  const artifact = record ? readDrawingArtifact(record.drawingId, record.revision, paths.artifactDir) : null;
  const overlay = record ? readDrawingOverlay(record.drawingId, paths.overlayDir) : null;
  const svg = artifact && overlay ? composeSheet(artifact.svg, overlay, false, stored?.scope ?? null, false, stored ? projectionOf(readEvaluatedSlice(stored)) : undefined) : null;
  return { sliceId, record, artifact, svg };
}

export function projectionOf(slice: EvaluatedSlice): FurnitureProjection {
  return {
    drawingType: slice.drawingType === "section" ? "section" : "floor-plan",
    frame: sheetFrameOf(slice),
    look: slice.sheet.look,
    solids: slice.regions.filter((region) => region.role === "subject").map((region) => ({
      outer: region.outer.map((point) => projectToSheet(point, slice.plane.origin, slice.sheet)),
      holes: region.holes.map((hole) => hole.map((point) => projectToSheet(point, slice.plane.origin, slice.sheet))),
    })),
  };
}

export function composeSheet(svg: string, overlay: DrawingOverlay, screen: boolean, scope: string | null, exactVisibility = false, projection?: FurnitureProjection) {
  const visibility = exactVisibility ? overlay.visibility : { ...profileLayerDefaults(scope), ...overlay.visibility };
  const painted = applyLayerVisibility(applyDrawingOverlay(ensureSheetGroups(repairStoredFont(svg)), overlay, projection), visibility);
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
  const paths = storeOf(store);
  const placement: PlacementEvidence | undefined = stored
    ? {
      drawingType: stored.drawingType === "section" ? "section" : "floor-plan",
      solids: stored.regions.filter((region) => region.role === "subject").map((region) => ({
        outer: region.outer.map((point) => projectToSheet(point, stored.plane.origin, stored.sheet)),
        holes: region.holes.map((hole) => hole.map((point) => projectToSheet(point, stored.plane.origin, stored.sheet))),
      })),
      occupied: readVerifiedGeometry(stored).occupied,
      projection: projectionOf(readEvaluatedSlice(stored)),
    }
    : undefined;
  return {
    sliceId,
    svg: opened.artifact && overlay ? composeSheet(opened.artifact.svg, overlay, true, scope, false, stored ? projectionOf(readEvaluatedSlice(stored)) : undefined) : null,
    sheetFrame: frame,
    sheetLook: stored ? readEvaluatedSlice(stored).sheet.look : null,
    drawingId: opened.record?.drawingId ?? null,
    revision: opened.record?.revision ?? null,
    drawingType: opened.record?.drawingType ?? overlay?.drawingType ?? null,
    status: opened.record?.status ?? null,
    elements: overlay?.elements ?? [],
    visibility: { ...profileLayerDefaults(scope), ...(overlay?.visibility ?? {}) },
    coordinateStatus: overlayCoordinateStatus(overlay, frame),
    representation: resolveRepresentation(overlay?.representation, scope),
    geometry: geometryChecks(overlay, frame, opened.record?.revision ?? null, readDrawingRecords(paths.drawingFile).map((record) => record.drawingId), placement),
    editing: overlay?.editing ?? { snap: false, snapFt: 1, align: false },
    groups: overlay?.groups ?? [],
  };
}

const DRAWING_RECORD_NOTE = "Drawing records. Each one cites a saved evaluated slice. This file is not a slice catalogue.";

/** A new generated sheet when the representation changed and the source did not. The previous artifact stays at the old revision. */
function advanceDrawingRevision(drawingId: string, file = DRAWINGS_PATH): DrawingRecord | null {
  const drawings = readDrawingRecords(file);
  const existing = drawings.find((item) => item.drawingId === drawingId);
  if (!existing) return null;
  const next = { ...existing, revision: existing.revision + 1, updatedAt: new Date().toISOString() };
  const document = {
    contract: DRAWING_RECORD_CONTRACT,
    note: DRAWING_RECORD_NOTE,
    drawings: drawings.map((item) => item.drawingId === drawingId ? next : item),
  };
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  rmSync(file, { force: true });
  renameSync(temporary, file);
  return next;
}

/**
 * Explicit generate. A changed source or a changed representation writes the next
 * revision and leaves the previous artifact on disk. The same sheet is not written twice.
 * Final Enclosed Model acceptance is still decided by slice standing.
 */
/** Chunk plan and section sheets. A07 ids never match. */
export function cutsOnlySlice(sliceId: string) {
  return /^chunk-\d+-0[12]$/.test(sliceId);
}

export function generateDrawing(sliceId: string, store: DrawingStore = {}, options?: { fast?: boolean }): OpenedDrawing | null {
  const paths = storeOf(store);
  const stored = readStoredSlice(sliceId, paths.sliceFile);
  if (!stored) return null;
  const slice = readEvaluatedSlice(stored);
  const live = livePreviewRevision(slice);
  const overlay = readDrawingOverlay(ensureDrawingRecord(slice, live, paths.drawingFile).drawingId, paths.overlayDir);
  const settings = resolveRepresentation(overlay.representation, slice.scope);
  const preset = cleanPreset(settings);
  const cutsOnly = cutsOnlySlice(sliceId) && options?.fast !== false;
  const beyond = cutsOnly
    ? { status: "cuts-only", paths: [], depth: null }
    : withRefinementLimits(
      { maxDeviationFt: settings.maxDeviationFt, maxAreaFraction: settings.maxAreaFraction },
      () => projectLinework(slice, preset),
    );
  let record = ensureDrawingRecord(slice, live, paths.drawingFile);
  const sheetOptions = {
    beyond,
    depth: beyond.depth,
    lineage: (record.status === "missing-slice" ? "stale-preview" : record.status) as "provisional" | "stale-preview" | "production-blocked",
    record: { drawingId: record.drawingId, revision: record.revision },
    cutsOnly,
  };
  const sheet = withRefinementLimits(
    { maxDeviationFt: settings.maxDeviationFt, maxAreaFraction: settings.maxAreaFraction },
    () => buildDrawingSheet(slice, sheetOptions),
  );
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
        ...sheetOptions,
        record: { drawingId: record.drawingId, revision: record.revision },
      })),
    ),
  }, paths.artifactDir);
  return { sliceId, record, artifact, svg: artifact.svg };
}
