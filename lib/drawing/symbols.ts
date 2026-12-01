import { assetForElement, type AssetView, type DrawingAsset } from "./assets";
import { familyOf, parametricPaths, type FurnitureProjection } from "./furniture-geometry";
import { CLEAN_POCHE, type SheetMark, type SheetPath } from "./document";
import type { SheetPoint } from "./sheet";

export const DRAWING_ELEMENT_KINDS = [
  "desk",
  "chair",
  "meeting-table",
  "lounge",
  "bench",
  "curved-bench",
  "communal-table",
  "curved-counter",
  "modular-lounge",
  "exhibition-island",
  "workstation",
  "storage",
  "equipment",
  "person",
  "person-seated",
  "person-walking",
  "room-label",
  "note",
  "dimension",
  "section-reference",
  "scale-bar",
  "research",
] as const;

export type DrawingElementKind = (typeof DRAWING_ELEMENT_KINDS)[number];

export type DrawingElement = {
  id: string;
  kind: DrawingElementKind;
  x: number;
  y: number;
  rotation: number;
  x2?: number;
  y2?: number;
  text?: string;
  /** Library id. Absent means the kind's default asset. */
  assetId?: string;
  /** Parametric solid. Absent on a conventional symbol. */
  parameters?: {
    lengthFt: number;
    depthFt: number;
    heightFt: number;
    curvature: number;
    modules: number;
  };
  /** Asset definition version. Absent means the original conventional symbol. */
  assetVersion?: number;
  /** Sheet placement is this drawing only. World placement is shared across drawings. */
  space?: "sheet" | "world";
  world?: { x: number; y: number; z: number; yaw: number };
  groupId?: string;
  locked?: boolean;
};

/**
 * Provisional architectural symbols.
 * Sizes are conventional feet in the sheet coordinate system.
 * The graphic is a reversible stand-in until the symbol library is approved.
 * Nothing here is placed unless a drawing stores an element.
 */
export const SYMBOL_GRAPHIC_STATUS = "provisional-pending-approval" as const;

type DrawingType = "floor-plan" | "section";

function ring(points: SheetPoint[]): SheetPoint[] {
  if (points.length < 2) return points;
  const first = points[0];
  const last = points[points.length - 1];
  if (first.x === last.x && first.y === last.y) return points;
  return [...points, first];
}

function circle(radius: number, steps = 16): SheetPoint[] {
  const points: SheetPoint[] = [];
  for (let index = 0; index < steps; index += 1) {
    const angle = (index / steps) * Math.PI * 2;
    points.push({ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
  }
  return ring(points);
}

function place(local: SheetPoint[], element: DrawingElement): SheetPoint[] {
  const radians = (element.rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return local.map((point) => ({
    x: element.x + point.x * cos - point.y * sin,
    y: element.y + point.x * sin + point.y * cos,
  }));
}

function path(element: DrawingElement, index: number, rings: SheetPoint[][], weight: SheetPath["lineWeight"], stroke: string | null, fill: string | null = null, open = false): SheetPath {
  return {
    id: `${element.id}-${index}`,
    elementId: element.id,
    rings,
    fill,
    fillRule: fill ? "evenodd" : null,
    stroke,
    lineWeight: weight,
    ...(open ? { open: true } : {}),
  };
}

function drawAsset(element: DrawingElement, views: AssetView[], asset: DrawingAsset): SheetPath[] {
  const silhouette = asset.graphic === "silhouette";
  const weight = silhouette ? "entourage" : "furniture";
  return views.map((view, index) => {
    const filled = silhouette && view.closed;
    return path(
      element,
      index,
      view.rings.map((loop) => place(loop, element)),
      weight,
      filled ? null : CLEAN_POCHE.secondaryLine,
      filled ? CLEAN_POCHE.contextLine : null,
      !filled && !view.closed,
    );
  });
}

function dimension(element: DrawingElement): { paths: SheetPath[]; marks: SheetMark[] } {
  const end = { x: element.x2 ?? element.x + 10, y: element.y2 ?? element.y };
  const dx = end.x - element.x;
  const dy = end.y - element.y;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length;
  const ny = dx / length;
  const tick = 0.55;
  const start = { x: element.x, y: element.y };
  const paths: SheetPath[] = [path(element, 0, [
    [start, end],
    [{ x: start.x + nx * tick, y: start.y + ny * tick }, { x: start.x - nx * tick, y: start.y - ny * tick }],
    [{ x: end.x + nx * tick, y: end.y + ny * tick }, { x: end.x - nx * tick, y: end.y - ny * tick }],
  ], "note", CLEAN_POCHE.secondaryLine)];
  const feet = Math.round(length * 10) / 10;
  const label = Number.isInteger(feet) ? `${feet} ft` : `${feet.toFixed(1)} ft`;
  const marks: SheetMark[] = [{
    kind: "text",
    id: `${element.id}-label`,
    elementId: element.id,
    text: label,
    at: { x: (start.x + end.x) / 2 + nx * 1.3, y: (start.y + end.y) / 2 + ny * 1.3 },
    sizeFt: 1.8,
    color: CLEAN_POCHE.annotation,
    anchor: "middle",
  }];
  return { paths, marks };
}

export type MaterializedElements = {
  furniture: SheetPath[];
  entourage: SheetPath[];
  programLabels: SheetMark[];
  dimensions: { paths: SheetPath[]; marks: SheetMark[] };
  notes: SheetMark[];
  sectionReferences: SheetMark[];
  sectionReferencePaths: SheetPath[];
  research: SheetMark[];
};

export function materializeElements(elements: readonly DrawingElement[], drawingType: DrawingType, projection?: FurnitureProjection): MaterializedElements {
  const furniture: SheetPath[] = [];
  const entourage: SheetPath[] = [];
  const programLabels: SheetMark[] = [];
  const dimensionPaths: SheetPath[] = [];
  const dimensionMarks: SheetMark[] = [];
  const notes: SheetMark[] = [];
  const sectionReferences: SheetMark[] = [];
  const sectionReferencePaths: SheetPath[] = [];
  const research: SheetMark[] = [];
  for (const element of elements) {
    if (familyOf(element)) {
      const drawn = parametricPaths(element, { ...projection, drawingType }) ?? [];
      furniture.push(...drawn);
      continue;
    }
    const asset = assetForElement(element);
    if (asset) {
      const drawn = drawAsset(element, drawingType === "section" ? asset.section : asset.plan, asset);
      if (asset.category === "figure") entourage.push(...drawn);
      else furniture.push(...drawn);
      continue;
    }
    if (element.kind === "room-label" && element.text?.trim()) {
      programLabels.push({
        kind: "text",
        id: element.id,
        elementId: element.id,
        text: element.text.trim(),
        at: { x: element.x, y: element.y },
        sizeFt: 2.4,
        color: CLEAN_POCHE.annotation,
        anchor: "middle",
      });
      continue;
    }
    if (element.kind === "note" && element.text?.trim()) {
      notes.push({
        kind: "text",
        id: element.id,
        elementId: element.id,
        text: element.text.trim(),
        at: { x: element.x, y: element.y },
        sizeFt: 1.6,
        color: CLEAN_POCHE.annotationQuiet,
        anchor: "start",
      });
      continue;
    }
    if (element.kind === "dimension") {
      const drawn = dimension(element);
      dimensionPaths.push(...drawn.paths);
      dimensionMarks.push(...drawn.marks);
      continue;
    }
    if (element.kind === "section-reference") {
      const end = { x: element.x2 ?? element.x + 8, y: element.y2 ?? element.y };
      const dx = end.x - element.x;
      const dy = end.y - element.y;
      const length = Math.hypot(dx, dy) || 1;
      const radius = 1.35;
      sectionReferencePaths.push(path(element, 0, [place(circle(radius), element)], "note", CLEAN_POCHE.annotation));
      sectionReferencePaths.push(path(element, 1, [[
        { x: element.x, y: element.y },
        { x: element.x + (dx / length) * radius, y: element.y + (dy / length) * radius },
      ]], "note", CLEAN_POCHE.annotation));
      sectionReferences.push({
        kind: "text",
        id: `${element.id}-label`,
        elementId: element.id,
        text: element.text?.trim() || "Section",
        at: { x: element.x, y: element.y },
        sizeFt: 1.1,
        color: CLEAN_POCHE.annotation,
        anchor: "middle",
      });
      continue;
    }
    if (element.kind === "scale-bar") {
      const end = { x: element.x2 ?? element.x + 10, y: element.y2 ?? element.y };
      const drawn = dimension({ ...element, x2: end.x, y2: end.y });
      dimensionPaths.push(...drawn.paths);
      const label = drawn.marks[0];
      if (label?.kind === "text") dimensionMarks.push({ ...label, text: element.text?.trim() || label.text });
      continue;
    }
    if (element.kind === "research" && element.text?.trim()) {
      research.push({
        kind: "text",
        id: element.id,
        elementId: element.id,
        text: element.text.trim(),
        at: { x: element.x, y: element.y },
        sizeFt: 1.5,
        color: CLEAN_POCHE.annotationQuiet,
        anchor: "start",
      });
    }
  }
  return {
    furniture,
    entourage,
    programLabels,
    dimensions: { paths: dimensionPaths, marks: dimensionMarks },
    notes,
    sectionReferences,
    sectionReferencePaths,
    research,
  };
}
