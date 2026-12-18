import path from "node:path";
import { cachedPreview } from "@/lib/slicing/cache";
import { a07PreviewRevision } from "@/lib/slicing/preview-source";
import { chunkPreviewRevision, isChunkSlicingSource, loadChunkSlicingModel } from "@/lib/slicing/chunk-model-source";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import type { PreviewModel } from "@/lib/slicing/types";
import { DRAWINGS_PATH } from "./records";
import { DRAWING_ARTIFACTS_DIR } from "./artifacts";
import { DRAWING_OVERLAYS_DIR } from "./overlays";
import { buildTestModel, TEST_ASSEMBLY_ID, TEST_SOURCE_REVISION } from "./test-model/model";

export { TEST_ASSEMBLY_ID, TEST_SOURCE_REVISION };

export const TEST_SLICE_FILE = path.join("data", "drawing", "test-model", "evaluated-slices.json");
export const TEST_DRAWING_FILE = path.join("data", "drawing", "test-model", "drawings.json");
export const TEST_ARTIFACT_DIR = path.join("data", "drawing", "test-model", "artifacts");
export const TEST_OVERLAY_DIR = path.join("data", "drawing", "test-model", "overlays");
export const TEST_PRESENTATION_FILE = path.join("data", "drawing", "test-model", "presentations.json");

export type DrawingSourceId = "project" | "drawing-lab-test";

export type DrawingStorePaths = {
  sliceFile?: string;
  drawingFile?: string;
  artifactDir?: string;
  overlayDir?: string;
  presentationFile?: string;
};

/**
 * The reading interface for a drawing geometry source.
 * Project preview and the Drawing Lab Test Model both satisfy it.
 * A future Current Integrated Architectural Model can too, without changing the sheet renderer.
 */
export type DrawingGeometrySource = {
  id: DrawingSourceId;
  label: string;
  sourceRevision: string;
  model(): PreviewModel;
  paths: DrawingStorePaths;
};

export function drawingSourceId(value: string | null | undefined): DrawingSourceId {
  return value === "test" || value === "drawing-lab-test" ? "drawing-lab-test" : "project";
}

export function drawingStore(source: DrawingSourceId): DrawingStorePaths {
  if (source === "project") return {};
  const root = process.cwd();
  return {
    sliceFile: path.join(root, TEST_SLICE_FILE),
    drawingFile: path.join(root, TEST_DRAWING_FILE),
    artifactDir: path.join(root, TEST_ARTIFACT_DIR),
    overlayDir: path.join(root, TEST_OVERLAY_DIR),
    presentationFile: path.join(root, TEST_PRESENTATION_FILE),
  };
}

function chunkPreview(assemblyId: string | null): PreviewModel | null {
  if (!assemblyId || assemblyId === "A07" || assemblyId === TEST_ASSEMBLY_ID) return null;
  const model = `chunk:${assemblyId}`;
  if (!isChunkSlicingSource(model)) return null;
  try {
    return loadChunkSlicingModel(model);
  } catch {
    return null;
  }
}

export function sourceRevisionFor(slice: { assemblyId: string | null }): string {
  if (slice.assemblyId === TEST_ASSEMBLY_ID) return TEST_SOURCE_REVISION;
  if (slice.assemblyId && slice.assemblyId !== "A07") {
    const revision = chunkPreviewRevision(slice.assemblyId);
    if (revision) return revision;
  }
  const chunk = chunkPreview(slice.assemblyId);
  if (chunk) return chunk.sourceRevision;
  try {
    return a07PreviewRevision();
  } catch {
    try {
      return cachedPreview().sourceRevision;
    } catch {
      return "";
    }
  }
}

export function resolvePreview(slice: Pick<EvaluatedSlice, "label" | "sourceKind" | "sourceFinalModelRevisionId" | "assemblyId" | "sourceRevision">):
  | { status: "read"; model: PreviewModel }
  | { status: "production-blocked" | "awaiting-matching-preview" | "source-revision-differs" } {
  if (slice.sourceFinalModelRevisionId !== null || slice.label !== "preview") return { status: "production-blocked" };
  if (slice.sourceKind !== "preview") return { status: "awaiting-matching-preview" };
  if (slice.assemblyId === TEST_ASSEMBLY_ID) {
    const model = buildTestModel().preview;
    if (model.sourceRevision !== slice.sourceRevision) return { status: "source-revision-differs" };
    return { status: "read", model };
  }
  const chunk = chunkPreview(slice.assemblyId);
  if (chunk) {
    if (chunk.sourceRevision !== slice.sourceRevision) return { status: "source-revision-differs" };
    return { status: "read", model: chunk };
  }
  if (slice.assemblyId !== "A07") return { status: "awaiting-matching-preview" };
  let model: PreviewModel;
  try {
    model = cachedPreview();
  } catch {
    return { status: "awaiting-matching-preview" };
  }
  if (model.sourceRevision !== slice.sourceRevision) return { status: "source-revision-differs" };
  return { status: "read", model };
}

export function catalogueLabel(source: DrawingSourceId) {
  return source === "drawing-lab-test" ? "Drawing Lab Test Model" : "Project geometry";
}

export const PROJECT_DRAWING_PATHS = {
  drawingFile: DRAWINGS_PATH,
  artifactDir: DRAWING_ARTIFACTS_DIR,
  overlayDir: DRAWING_OVERLAYS_DIR,
};
