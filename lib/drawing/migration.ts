import { readDrawingRecords } from "./records";
import { sameSheetFrame, type DrawingOverlay, type SheetFrame } from "./overlays";
import type { FurnitureProjection } from "./furniture-geometry";
import { materializeElements, type DrawingElement } from "./symbols";
import type { VerifiedOccupiedRegion } from "./verified-geometry";

/**
 * Geometry changes keep every addition where it was stored.
 * A failed or unavailable comparison is unverified. Nothing here rewrites an element.
 */
export type GeometryCheck = {
  id: "coordinate-frame" | "drawing-revision" | "solid-intersection" | "occupied-space" | "annotation-reference";
  status: "current" | "conflict" | "unverified";
  note: string;
};

export type PlacementSolid = {
  outer: readonly { x: number; y: number }[];
  holes: readonly (readonly { x: number; y: number }[])[];
};

/** Sheet-space evidence. Absent evidence stays unverified and does not move additions. */
export type PlacementEvidence = {
  drawingType: "floor-plan" | "section";
  solids: readonly PlacementSolid[];
  occupied: { status: "verified" | "no-verified-occupation"; regions: readonly VerifiedOccupiedRegion[] } | null;
  projection?: FurnitureProjection;
};

const OCCUPIED_KINDS = new Set<DrawingElement["kind"]>([
  "desk", "chair", "meeting-table", "lounge", "bench", "storage", "equipment",
  "curved-bench", "communal-table", "curved-counter", "modular-lounge", "exhibition-island", "workstation",
  "person", "person-seated", "person-walking", "room-label",
]);

function ringContains(point: { x: number; y: number }, ring: readonly { x: number; y: number }[]) {
  if (ring.length < 3) return false;
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const start = ring[previous];
    const end = ring[index];
    if ((start.y > point.y) === (end.y > point.y)) continue;
    const x = start.x + ((end.x - start.x) * (point.y - start.y)) / (end.y - start.y);
    if (point.x < x) inside = !inside;
  }
  return inside;
}

function insideSolid(point: { x: number; y: number }, solid: PlacementSolid) {
  if (!ringContains(point, solid.outer)) return false;
  return !solid.holes.some((hole) => ringContains(point, hole));
}

function insideOccupied(point: { x: number; y: number }, regions: readonly VerifiedOccupiedRegion[]) {
  return regions.some((region) => region.rings.some((ring) => ring.closed !== false && ringContains(point, ring.points)));
}

function samplesOf(element: DrawingElement, drawingType: PlacementEvidence["drawingType"], projection?: FurnitureProjection) {
  const drawn = materializeElements([element], drawingType, projection);
  const points = [
    ...drawn.furniture,
    ...drawn.entourage,
    ...drawn.dimensions.paths,
    ...drawn.sectionReferencePaths,
  ].flatMap((path) => path.rings.flat());
  points.push(
    ...drawn.programLabels.filter((mark) => mark.kind === "text").map((mark) => mark.at),
    ...drawn.notes.filter((mark) => mark.kind === "text").map((mark) => mark.at),
    ...drawn.research.filter((mark) => mark.kind === "text").map((mark) => mark.at),
    ...drawn.sectionReferences.filter((mark) => mark.kind === "text").map((mark) => mark.at),
    ...drawn.dimensions.marks.filter((mark) => mark.kind === "text").map((mark) => mark.at),
  );
  if (!points.length) points.push({ x: element.x, y: element.y });
  return points;
}

function placementChecks(elements: readonly DrawingElement[], placement: PlacementEvidence | undefined): GeometryCheck[] {
  if (!placement) {
    return [
      { id: "solid-intersection", status: "unverified", note: "Additions are not tested against source solids." },
      { id: "occupied-space", status: "unverified", note: "Occupied space has no verified geometry, so placement against it is not tested." },
    ];
  }
  if (!elements.length) {
    return [
      { id: "solid-intersection", status: "current", note: "No additions are stored on this drawing." },
      placement.occupied?.status === "verified"
        ? { id: "occupied-space", status: "current", note: "No additions are stored on this drawing." }
        : { id: "occupied-space", status: "unverified", note: "Occupied space has no verified geometry, so placement against it is not tested." },
    ];
  }
  const solidHits = placement.solids.length
    ? elements.filter((element) => samplesOf(element, placement.drawingType, placement.projection).some((point) => placement.solids.some((solid) => insideSolid(point, solid)))).map((element) => element.id)
    : null;
  const occupiedTargets = elements.filter((element) => OCCUPIED_KINDS.has(element.kind));
  const occupiedHits = placement.occupied?.status === "verified"
    ? occupiedTargets.filter((element) => samplesOf(element, placement.drawingType, placement.projection).some((point) => !insideOccupied(point, placement.occupied?.regions ?? []))).map((element) => element.id)
    : null;
  return [
    solidHits === null
      ? { id: "solid-intersection", status: "unverified", note: "This sheet has no cut solids to test against. Additions were kept." }
      : solidHits.length
        ? { id: "solid-intersection", status: "conflict", note: `These additions intersect cut solids: ${solidHits.join(", ")}. They were not moved.` }
        : { id: "solid-intersection", status: "current", note: "Additions do not intersect the cut solids." },
    occupiedHits === null
      ? { id: "occupied-space", status: "unverified", note: "Occupied space has no verified geometry, so placement against it is not tested." }
      : occupiedHits.length
        ? { id: "occupied-space", status: "conflict", note: `These additions leave occupied space: ${occupiedHits.join(", ")}. They were not moved.` }
        : { id: "occupied-space", status: "current", note: occupiedTargets.length ? "Furniture, entourage, and room labels sit in occupied space." : "No furniture, entourage, or room label is stored." },
  ];
}

export function geometryChecks(
  overlay: DrawingOverlay | null,
  frame: SheetFrame | null,
  currentRevision: number | null,
  drawingIds: readonly string[] = readDrawingRecords().map((record) => record.drawingId),
  placement?: PlacementEvidence,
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
    for (const match of text.matchAll(/\bDT\d+\b|\bD\d+\b/g)) cited.add(match[0]);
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
    ...placementChecks(elements, placement),
    annotation,
  ];
}
