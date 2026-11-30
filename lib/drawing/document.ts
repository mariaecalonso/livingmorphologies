import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import { refineClosed, refineOpen, summarizeRefinement, withContactRings, type BoundarySummary, type RefinedRing } from "./refine-boundary";
import { projectToSheet, type SheetPoint } from "./sheet";
import { readVerifiedGeometry } from "./verified-geometry";

/**
 * Clean Poché. One preset for every sheet.
 * Geometry stays in feet. Screen strokes and export strokes are separate.
 * Context is drawn only when the saved slice sets showContext.
 *
 * The presentation canvas is 7407 × 2160 CSS pixels. The project does not
 * record a measured screen length or pixel density, so screen weights are
 * presentation pixels. Their ratios follow the provisional millimetre table,
 * with the lightest weight held at one pixel so it survives the canvas.
 *
 * Stored sheets keep the 1:100 reference: one paper millimetre stands for 100 model millimetres.
 * The architectural export chooses another paper scale without rewriting the file.
 *
 * Grays are the existing paper, muted line, and the darker context line.
 * `silhouette` is a blend of paper `#f2f2ee` and muted `#9a9a9a`.
 */
const LINE_WEIGHTS = [
  "subject-cut",
  "subject-hole",
  "enclosure",
  "context",
  "context-hole",
  "chain",
  "beyond-silhouette",
  "beyond",
  "secondary",
  "contour",
  "furniture",
  "entourage",
  "note",
  "scale",
  "arrow",
] as const;

export type LineWeight = (typeof LINE_WEIGHTS)[number];

/** Provisional paper weights in millimetres. Starting values, not a finished specification. */
const EXPORT_MM: Record<LineWeight, number> = {
  /** Seamless cut solid. A saved override can restore a paper stroke. */
  "subject-cut": 0,
  "subject-hole": 0,
  enclosure: 0.35,
  context: 0.09,
  "context-hole": 0.09,
  chain: 0.35,
  "beyond-silhouette": 0.35,
  beyond: 0.25,
  secondary: 0.18,
  contour: 0.1,
  furniture: 0.13,
  entourage: 0.13,
  note: 0.18,
  scale: 0.25,
  arrow: 0.25,
};

/** Presentation pixels on the 7407 × 2160 canvas. Not derived from the paper millimetres. */
const SCREEN_PX: Record<LineWeight, number> = {
  "subject-cut": 0,
  "subject-hole": 0,
  enclosure: 3.5,
  "beyond-silhouette": 2.8,
  beyond: 2,
  chain: 2.8,
  secondary: 1.5,
  furniture: 1.5,
  entourage: 1.5,
  note: 1.5,
  scale: 1.5,
  arrow: 1.5,
  contour: 1,
  context: 1,
  "context-hole": 1,
};

export const CLEAN_POCHE = {
  background: "#000000",
  cutMass: "#f2f2ee",
  /** Reserved. A hole is not drawn as occupied space until its architectural meaning is verified. */
  occupied: "#111111",
  /** Reserved for a verified enclosure curve. The cut outline is not reused as that curve. */
  enclosure: "#d0d0cc",
  /** Reserved for a verified visible surface fill. Projected lines do not use these. */
  surfaceNear: "#292929",
  surfaceFar: "#191919",
  /** Cut profile. Blend of paper `#f2f2ee` and muted `#9a9a9a`. */
  silhouette: "#d0d0cc",
  /** Beyond-cut silhouettes. The existing muted interface line. */
  secondaryLine: "#9a9a9a",
  contextLine: "#6a6a66",
  beyondLine: "#7d7d78",
  beyondContextLine: "#6a6a66",
  contourLine: "#6a6a66",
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
  /** Model millimetres represented by one paper millimetre. */
  exportScale: 100,
  exportMm: EXPORT_MM,
  /** Constant presentation-pixel strokes for the 7407 × 2160 canvas. */
  screenPx: SCREEN_PX,
  depth: {
    lowQuantile: 0.1,
    highQuantile: 0.9,
    /** Sections shallower than this, inside the robust range, stay flat. */
    minSpanFt: 6,
    minSamples: 6,
    middle: 0.72,
    far: 0.5,
  },
} as const;

const MM_PER_FOOT = 304.8;

/** Paper millimetres become sheet feet at the export scale. Geometry is not resized. */
export function exportStrokeFeet(weight: LineWeight) {
  return (CLEAN_POCHE.exportMm[weight] * CLEAN_POCHE.exportScale) / MM_PER_FOOT;
}

export type SheetPath = {
  id: string;
  rings: SheetPoint[][];
  fill: string | null;
  fillRule: "evenodd" | null;
  stroke: string | null;
  /** Named hierarchy. The exporter maps it to a paper weight. */
  lineWeight: LineWeight | null;
  /** Graphic role a saved representation may recolor without moving the ring. */
  paint?: "cut-mass" | "occupied" | "enclosure" | "surface-near" | "surface-far";
  /** Section beyond-cut only. Plans stay flat and omit this. */
  opacity?: number;
  /** Placed symbol that owns this path. The source geometry does not. */
  elementId?: string;
};

type MarkIdentity = { elementId?: string };

export type SheetMark =
  | (MarkIdentity & { kind: "text"; id: string; text: string; at: SheetPoint; sizeFt: number; color: string; anchor: "start" | "middle" })
  | (MarkIdentity & { kind: "scale"; id: string; feet: number; at: SheetPoint; label: string; color: string })
  | (MarkIdentity & { kind: "arrow"; id: string; from: SheetPoint; to: SheetPoint; label: string; color: string });

export type SheetLayer = {
  id: "beyond-cut" | "contours" | "context" | "occupied-interior" | "subject-poche" | "subject-cut" | "enclosure" | "chains" | "annotation" | "furniture" | "entourage" | "program-labels" | "dimensions" | "section-references" | "architectural-annotation";
  space: "sheet-feet";
  consumes?: "source-model" | "drawing-overlay";
  status?: string;
  paths: SheetPath[];
  marks: SheetMark[];
};

export type SectionDepth = {
  samples: number;
  lowFt: number;
  highFt: number;
  spanFt: number;
  nearFt: number | null;
  farFt: number | null;
  flat: boolean;
  near: number;
  middle: number;
  far: number;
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
  depth: SectionDepth | null;
  refinement: BoundarySummary;
  authoritative: SheetPath[];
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
  depth?: SectionDepth | null;
  lineage?: "provisional" | "stale-preview" | "production-blocked";
  record?: { drawingId: string; revision: number };
}): DrawingSheet {
  const context: SheetPath[] = [];
  const poche: SheetPath[] = [];
  const cut: SheetPath[] = [];
  const chains: SheetPath[] = [];
  const authoritative: SheetPath[] = [];
  const refinedRings: RefinedRing[] = [];
  const contact: SheetPoint[][] = [];
  for (const region of slice.regions) {
    if (region.role === "subject" && slice.showSubject === false) continue;
    if (region.role === "context" && slice.showContext !== true) continue;
    contact.push(ring(region.outer, slice), ...region.holes.map((hole) => ring(hole, slice)));
  }
  for (const open of slice.openChains) {
    if (open.role === "subject" && slice.showSubject === false) continue;
    if (open.role === "context" && slice.showContext !== true) continue;
    contact.push(ring(open.points, slice));
  }
  let contactIndex = 0;
  const present = (points: { x: number; y: number }[], kind: "outer" | "hole" | "open") => {
    const index = contactIndex;
    contactIndex += 1;
    const result = kind === "open" ? refineOpen(points, index) : refineClosed(points, kind, index);
    refinedRings.push(result);
    return result.points;
  };

  withContactRings(contact, () => slice.regions.forEach((region, index) => {
    if (region.role === "subject" && slice.showSubject === false) return;
    if (region.role === "context" && slice.showContext !== true) return;
    const sourceRings = [ring(region.outer, slice), ...region.holes.map((hole) => ring(hole, slice))];
    const rings = sourceRings.map((loop, loopIndex) => present(loop, loopIndex === 0 ? "outer" : "hole"));
    authoritative.push({
      id: `source-${index}`,
      rings: sourceRings,
      fill: null,
      fillRule: null,
      stroke: CLEAN_POCHE.silhouette,
      lineWeight: region.role === "subject" ? "subject-cut" : "context",
    });
    if (region.role === "subject") {
      poche.push({
        id: `poche-${index}`,
        rings,
        fill: CLEAN_POCHE.cutMass,
        fillRule: "evenodd",
        stroke: null,
        lineWeight: null,
        paint: "cut-mass",
      });
      cut.push({
        id: `cut-${index}`,
        rings: [rings[0]],
        fill: null,
        fillRule: null,
        stroke: CLEAN_POCHE.silhouette,
        lineWeight: "subject-cut",
      });
      region.holes.forEach((_, holeIndex) => {
        const hole = rings[holeIndex + 1];
        cut.push({
          id: `hole-${index}-${holeIndex}`,
          rings: [hole],
          fill: null,
          fillRule: null,
          stroke: CLEAN_POCHE.silhouette,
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
  }));

  withContactRings(contact, () => slice.openChains.forEach((chain, index) => {
    if (chain.role === "subject" && slice.showSubject === false) return;
    if (chain.role === "context" && slice.showContext !== true) return;
    const source = ring(chain.points, slice);
    const result = present(source, "open");
    authoritative.push({
      id: `source-chain-${index}`,
      rings: [source],
      fill: null,
      fillRule: null,
      stroke: chain.role === "subject" ? CLEAN_POCHE.silhouette : CLEAN_POCHE.contextLine,
      lineWeight: "chain",
    });
    chains.push({
      id: `chain-${index}`,
      rings: [result],
      fill: null,
      fillRule: null,
      stroke: chain.role === "subject" ? CLEAN_POCHE.silhouette : CLEAN_POCHE.contextLine,
      lineWeight: "chain",
    });
  }));

  const received = options?.beyond?.paths ?? [];
  const contourPaths = received.filter((path) => path.id.startsWith("contour-") || path.lineWeight === "contour");
  const beyondPaths = received.filter((path) => !contourPaths.includes(path));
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
    depth: options?.depth ?? null,
    refinement: summarizeRefinement(refinedRings),
    authoritative,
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
      { id: "contours", space: "sheet-feet", consumes: "source-model", status: options?.beyond?.status ?? "awaiting-source-model", paths: contourPaths, marks: [] },
      { id: "context", space: "sheet-feet", paths: context, marks: [] },
      { id: "occupied-interior", space: "sheet-feet", status: readVerifiedGeometry().occupied.status, paths: [], marks: [] },
      { id: "subject-poche", space: "sheet-feet", paths: poche, marks: [] },
      { id: "subject-cut", space: "sheet-feet", paths: cut, marks: [] },
      { id: "enclosure", space: "sheet-feet", status: readVerifiedGeometry().enclosure.status, paths: [], marks: [] },
      { id: "chains", space: "sheet-feet", paths: chains, marks: [] },
      { id: "annotation", space: "sheet-feet", paths: [], marks },
      { id: "furniture", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "entourage", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "program-labels", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "dimensions", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "section-references", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "architectural-annotation", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
    ],
  };
}
