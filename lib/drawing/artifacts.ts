import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Persistent drawing sheets. A2 owns what generation puts in `svg`.
 * Writing happens only from an explicit generate. Opening reads the file
 * for the revision the drawing record cites and does not replace it.
 * Earlier revisions stay on disk after a later regenerate.
 */
export const DRAWING_ARTIFACT_CONTRACT = "skill5-drawing-artifact-v1" as const;
export const DRAWING_ARTIFACTS_DIR = path.join(process.cwd(), "data", "skill5", "drawing-artifacts");

export type DrawingArtifact = {
  contract: typeof DRAWING_ARTIFACT_CONTRACT;
  drawingId: string;
  revision: number;
  sourceSliceId: string;
  sourceSliceUpdatedAt: string;
  sourceRevision: string;
  sourceFinalModelRevisionId: string | null;
  showSubject: boolean;
  showContext: boolean;
  viewLabel: string;
  keepNormalSide: boolean;
  beyondStatus: string | null;
  svg: string;
};

export function drawingArtifactPath(drawingId: string, revision: number, directory = DRAWING_ARTIFACTS_DIR) {
  return path.join(directory, `${drawingId}-r${revision}.json`);
}

function isArtifact(value: unknown): value is DrawingArtifact {
  if (!value || typeof value !== "object") return false;
  const body = value as DrawingArtifact;
  return body.contract === DRAWING_ARTIFACT_CONTRACT
    && typeof body.drawingId === "string"
    && typeof body.revision === "number"
    && typeof body.sourceSliceId === "string"
    && typeof body.sourceSliceUpdatedAt === "string"
    && typeof body.sourceRevision === "string"
    && typeof body.svg === "string";
}

export function readDrawingArtifact(drawingId: string, revision: number, directory = DRAWING_ARTIFACTS_DIR): DrawingArtifact | null {
  try {
    const parsed = JSON.parse(readFileSync(drawingArtifactPath(drawingId, revision, directory), "utf8")) as unknown;
    if (!isArtifact(parsed) || parsed.drawingId !== drawingId || parsed.revision !== revision) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeDrawingArtifact(artifact: DrawingArtifact, directory = DRAWING_ARTIFACTS_DIR): DrawingArtifact {
  mkdirSync(directory, { recursive: true });
  const file = drawingArtifactPath(artifact.drawingId, artifact.revision, directory);
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(artifact, null, 2)}\n`, "utf8");
  rmSync(file, { force: true });
  renameSync(temporary, file);
  return artifact;
}
