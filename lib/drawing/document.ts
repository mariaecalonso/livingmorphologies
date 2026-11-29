import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import { projectToSheet, type SheetPoint } from "./sheet";

/**
 * First Clean Poché reading of a sheet.
 * Colors are the Living Morphologies text, muted line, and black ground.
 * Weights are a starting hierarchy, not a finished style.
 */
/**
 * Clean Poché. One preset for the sheet: fills, paper weights, silhouette
 * tolerance, contour spacing, and the context line policy.
 * Context is drawn only when the saved slice sets showContext. The preset
 * does not override that flag.
 */
export const CLEAN_POCHE = {
  background: "#000000",
  cutMass: "#f2f2ee",
  contextLine: "#9a9a9a",
  beyondLine: "#7d7d78",
  beyondContextLine: "#6a6a66",
  annotation: "#f2f2ee",
  annotationQuiet: "#9a9a9a",
  fontFamily: '"acumin-variable", Helvetica, Arial, sans-serif',
  contextVisibility: "slice",
  silhouetteTolerance: 0.55,
  minChain: 4,
  featureAngle: 0.52,
  featureMin: 5,
  contourSpacing: 4,
  contextTolerance: 1.5,
  contextMinChain: 9,
  contextContours: false,
  selfGap: 1.35,
  weights: {
    "subject-cut": 0.9,
    "subject-hole": 0.3,
    context: 0.85,
    "context-hole": 0.35,
    chain: 0.45,
    beyond: 0.3,
    furniture: 0.25,
    entourage: 0.25,
    note: 0.35,
    scale: 0.8,
    arrow: 0.8,
  },
} as const;

export type LineWeight = "subject-cut" | "subject-hole" | "context" | "context-hole" | "chain" | "beyond" | "furniture" | "entourage" | "note";

export type SheetPath = {
  id: string;
  rings: SheetPoint[][];
  fill: string | null;
  fillRule: "evenodd" | null;
  stroke: string | null;
  /** Named hierarchy. The exporter maps it to a paper weight. */
  lineWeight: LineWeight | null;
};

export type SheetMark =
  | { kind: "text"; id: string; text: string; at: SheetPoint; sizeFt: number; color: string; anchor: "start" | "middle" }
  | { kind: "scale"; id: string; feet: number; at: SheetPoint; label: string; color: string }
  | { kind: "arrow"; id: string; from: SheetPoint; to: SheetPoint; label: string; color: string };

export type SheetLayer = {
  id: "beyond-cut" | "context" | "subject-poche" | "subject-cut" | "chains" | "annotation" | "furniture" | "entourage" | "architectural-annotation";
  space: "sheet-feet";
  consumes?: "source-model" | "drawing-overlay";
  status?: string;
  paths: SheetPath[];
  marks: SheetMark[];
};

export type DrawingSheet = {
  contract: "skill5-drawing-sheet-v1";
  status: "provisional" | "stale-preview" | "production-blocked";
  label: EvaluatedSlice["sourceKind"];
  name: string;
  drawingType: EvaluatedSlice["type"];
  caption: string;
  fontFamily: string;
  background: string;
  source: {
    sliceId: string;
    drawingId: string | null;
    revision: number | null;
    sourceKind: EvaluatedSlice["sourceKind"];
    sourceRevision: string;
    sourceFinalModelRevisionId: string | null;
    assemblyId: string | null;
  };
  layers: SheetLayer[];
};

function ring(points: EvaluatedSlice["regions"][number]["outer"], slice: EvaluatedSlice) {
  return points.map((point) => projectToSheet(point, slice.plane.origin, slice.sheet));
}

function boundsOf(paths: SheetPath[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    for (const loop of path.rings) {
      for (const point of loop) {
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y);
        maxY = Math.max(maxY, point.y);
      }
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, maxX: 1, minY: 0, maxY: 1 };
  return { minX, maxX, minY, maxY };
}

function scaleFeet(span: number) {
  let best = 10;
  for (const feet of [10, 20, 50, 100, 200, 400]) if (feet <= span * 0.28) best = feet;
  return best;
}

export function buildDrawingSheet(slice: EvaluatedSlice, options?: {
  beyond?: { status: string; paths: SheetPath[] };
  lineage?: "provisional" | "stale-preview" | "production-blocked";
  record?: { drawingId: string; revision: number };
}): DrawingSheet {
  const context: SheetPath[] = [];
  const poche: SheetPath[] = [];
  const cut: SheetPath[] = [];
  const chains: SheetPath[] = [];

  slice.regions.forEach((region, index) => {
    if (region.role === "subject" && slice.showSubject === false) return;
    if (region.role === "context" && slice.showContext !== true) return;
    const rings = [ring(region.outer, slice), ...region.holes.map((hole) => ring(hole, slice))];
    if (region.role === "subject") {
      poche.push({
        id: `poche-${index}`,
        rings,
        fill: CLEAN_POCHE.cutMass,
        fillRule: "evenodd",
        stroke: null,
        lineWeight: null,
      });
      cut.push({
        id: `cut-${index}`,
        rings: [rings[0]],
        fill: null,
        fillRule: null,
        stroke: CLEAN_POCHE.cutMass,
        lineWeight: "subject-cut",
      });
      region.holes.forEach((hole, holeIndex) => {
        cut.push({
          id: `hole-${index}-${holeIndex}`,
          rings: [ring(hole, slice)],
          fill: null,
          fillRule: null,
          stroke: CLEAN_POCHE.cutMass,
          lineWeight: "subject-hole",
        });
      });
      return;
    }
    context.push({
      id: `context-${index}`,
      rings: [rings[0]],
      fill: null,
      fillRule: null,
      stroke: CLEAN_POCHE.contextLine,
      lineWeight: "context",
    });
    region.holes.forEach((_, holeIndex) => {
      context.push({
        id: `context-hole-${index}-${holeIndex}`,
        rings: [rings[holeIndex + 1]],
        fill: null,
        fillRule: null,
        stroke: CLEAN_POCHE.contextLine,
        lineWeight: "context-hole",
      });
    });
  });

  slice.openChains.forEach((chain, index) => {
    if (chain.role === "subject" && slice.showSubject === false) return;
    if (chain.role === "context" && slice.showContext !== true) return;
    chains.push({
      id: `chain-${index}`,
      rings: [ring(chain.points, slice)],
      fill: null,
      fillRule: null,
      stroke: chain.role === "subject" ? CLEAN_POCHE.cutMass : CLEAN_POCHE.contextLine,
      lineWeight: "chain",
    });
  });

  const beyondPaths = options?.beyond?.paths ?? [];
  const subjectBounds = boundsOf([...poche, ...cut]);
  const measured = subjectBounds.maxX > subjectBounds.minX ? subjectBounds : boundsOf([...beyondPaths, ...context, ...poche, ...cut, ...chains]);
  const span = Math.max(measured.maxX - measured.minX, measured.maxY - measured.minY, 1);
  const pad = Math.max(18, Math.min(42, span * 0.45));
  const feet = scaleFeet(span);
  const arrow = Math.min(48, feet * 0.45);

  const marks: SheetMark[] = [
    {
      kind: "text",
      id: "stamp",
      text: "PREVIEW",
      at: { x: measured.minX, y: measured.maxY + pad * 0.72 },
      sizeFt: pad * 0.16,
      color: CLEAN_POCHE.annotation,
      anchor: "start",
    },
    {
      kind: "text",
      id: "title",
      text: slice.drawingType === "floor-plan" ? "FLOOR PLAN" : "SECTION",
      at: { x: measured.minX, y: measured.maxY + pad * 0.5 },
      sizeFt: pad * 0.11,
      color: CLEAN_POCHE.annotationQuiet,
      anchor: "start",
    },
    {
      kind: "text",
      id: "caption",
      text: slice.sheet.caption,
      at: { x: measured.minX, y: measured.maxY + pad * 0.28 },
      sizeFt: pad * 0.09,
      color: CLEAN_POCHE.annotationQuiet,
      anchor: "start",
    },
    ...(slice.view ? [{
      kind: "text" as const,
      id: "gaze",
      text: slice.view.label.toUpperCase(),
      at: { x: measured.minX, y: measured.maxY + pad * 0.1 },
      sizeFt: pad * 0.09,
      color: CLEAN_POCHE.annotationQuiet,
      anchor: "start" as const,
    }] : []),
    {
      kind: "scale",
      id: "scale",
      feet,
      at: { x: measured.minX, y: measured.minY - pad * 0.42 },
      label: `${feet} ft`,
      color: CLEAN_POCHE.annotation,
    },
    {
      kind: "arrow",
      id: "sheet-right",
      from: { x: measured.maxX + pad * 0.08, y: measured.maxY },
      to: { x: measured.maxX + pad * 0.08 + arrow, y: measured.maxY },
      label: slice.sheet.rightLabel,
      color: CLEAN_POCHE.annotation,
    },
    {
      kind: "arrow",
      id: "sheet-up",
      from: { x: measured.maxX + pad * 0.08, y: measured.maxY },
      to: { x: measured.maxX + pad * 0.08, y: measured.maxY + arrow },
      label: slice.sheet.upLabel,
      color: CLEAN_POCHE.annotation,
    },
  ];

  return {
    contract: "skill5-drawing-sheet-v1",
    status: options?.lineage ?? "provisional",
    label: slice.sourceKind === "preview" ? "preview" : slice.sourceKind,
    name: slice.name,
    drawingType: slice.drawingType,
    caption: slice.sheet.caption,
    fontFamily: CLEAN_POCHE.fontFamily,
    background: CLEAN_POCHE.background,
    source: {
      sliceId: slice.sliceId,
      drawingId: options?.record?.drawingId ?? null,
      revision: options?.record?.revision ?? null,
      sourceKind: slice.sourceKind,
      sourceRevision: slice.sourceRevision,
      sourceFinalModelRevisionId: slice.sourceFinalModelRevisionId,
      assemblyId: slice.assemblyId,
    },
    layers: [
      { id: "beyond-cut", space: "sheet-feet", consumes: "source-model", status: options?.beyond?.status ?? "awaiting-source-model", paths: beyondPaths, marks: [] },
      { id: "context", space: "sheet-feet", paths: context, marks: [] },
      { id: "subject-poche", space: "sheet-feet", paths: poche, marks: [] },
      { id: "subject-cut", space: "sheet-feet", paths: cut, marks: [] },
      { id: "chains", space: "sheet-feet", paths: chains, marks: [] },
      { id: "annotation", space: "sheet-feet", paths: [], marks },
      { id: "furniture", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "entourage", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "architectural-annotation", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
    ],
  };
}
