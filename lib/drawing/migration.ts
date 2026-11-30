import { readDrawingRecords } from "./records";
import { sameSheetFrame, type DrawingOverlay, type SheetFrame } from "./overlays";

/**
 * Geometry changes keep every addition where it was stored.
 * A failed or unavailable comparison is unverified. Nothing here rewrites an element.
 */
export type GeometryCheck = {
  id: "coordinate-frame" | "drawing-revision" | "solid-intersection" | "occupied-space" | "annotation-reference";
  status: "current" | "conflict" | "unverified";
  note: string;
};

export function geometryChecks(
  overlay: DrawingOverlay | null,
  frame: SheetFrame | null,
  currentRevision: number | null,
  drawingIds: readonly string[] = readDrawingRecords().map((record) => record.drawingId),
): GeometryCheck[] {
  const elements = overlay?.elements ?? [];
  const placed = elements.length > 0;
  let frameStatus: GeometryCheck["status"] = "current";
  let frameNote = "The sheet frame matches the additions.";
  if (!placed) {
    frameNote = "No additions are stored on this drawing.";
  } else if (!overlay?.sheetFrame || !frame) {
    frameStatus = "unverified";
    frameNote = "The sheet frame cannot be compared. Additions stay where they were stored.";
  } else if (!sameSheetFrame(overlay.sheetFrame, frame)) {
    frameStatus = "conflict";
    frameNote = "The source frame changed after these additions. They were not moved.";
  }
  const revisionStatus: GeometryCheck["status"] = placed && overlay && currentRevision != null && overlay.basedOnRevision !== currentRevision
    ? "conflict"
    : "current";
  const cited = new Set<string>();
  for (const element of elements) {
    const text = element.text ?? "";
    for (const match of text.matchAll(/\bD\d+\b/g)) cited.add(match[0]);
  }
  const known = new Set(drawingIds);
  const missing = [...cited].filter((id) => !known.has(id));
  const annotation: GeometryCheck = missing.length
    ? { id: "annotation-reference", status: "conflict", note: `These drawings are not in the catalogue: ${missing.join(", ")}. The notes were kept.` }
    : { id: "annotation-reference", status: "current", note: cited.size ? "Cited drawings are in the catalogue." : "No drawing id is cited." };
  return [
    { id: "coordinate-frame", status: frameStatus, note: frameNote },
    {
      id: "drawing-revision",
      status: revisionStatus,
      note: revisionStatus === "conflict"
        ? `Additions were edited against revision ${overlay?.basedOnRevision}. The drawing is revision ${currentRevision}. They were not moved.`
        : "Additions cite the current drawing revision.",
    },
    { id: "solid-intersection", status: "unverified", note: "Additions are not tested against source solids." },
    { id: "occupied-space", status: "unverified", note: "Occupied space has no verified geometry, so placement against it is not tested." },
    annotation,
  ];
}
