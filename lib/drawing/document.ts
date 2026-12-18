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
 * presentation pixels. They are not a scale of the paper millimetres.
 * Projected lines are heavier than one pixel so a far depth band still reads.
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
  enclosure: 0.5,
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
  "beyond-silhouette": 3.4,
  beyond: 2.6,
  chain: 3.2,
  secondary: 2.2,
  furniture: 1.5,
  entourage: 1.5,
  note: 1.5,
  scale: 1.5,
  arrow: 1.5,
  contour: 1.8,
  context: 1.8,
  "context-hole": 1.8,
};

export const CLEAN_POCHE = {
  background: "#000000",
  cutMass: "#f2f2ee",
  /** Verified occupied interior. Darker than a far surface so the two stay distinct. */
  occupied: "#191919",
  /** Reserved for a verified enclosure curve. The cut outline is not reused as that curve. */
  enclosure: "#d0d0cc",
  /** Fills for verified visible surfaces. Projected strokes keep their own line colors. */
  surfaceNear: "#333333",
  surfaceFar: "#242424",
  /** Cut profile. Blend of paper `#f2f2ee` and muted `#9a9a9a`. */
  silhouette: "#d0d0cc",
  /** Beyond-cut silhouettes. Lighter than the cut so depth fade still reads. */
  secondaryLine: "#c6c6c2",
  /** Figure fills stay here. Projected context strokes use projectedContext. */
  contextLine: "#6a6a66",
  beyondLine: "#b4b4b0",
  beyondContextLine: "#b0b0ac",
  contourLine: "#a8a8a4",
  projectedContext: "#b0b0ac",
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
  /** An open symbol stroke. A filled region and a cut ring stay closed. */
  open?: boolean;
};

type MarkIdentity = { elementId?: string };

export type SheetMark =
  | (MarkIdentity & { kind: "text"; id: string; text: string; at: SheetPoint; sizeFt: number; color: string; anchor: "start" | "middle" })
  | (MarkIdentity & { kind: "scale"; id: string; feet: number; at: SheetPoint; label: string; color: string; labelScale?: number })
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

function ringArea(points: readonly { x: number; y: number }[]) {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const next = points[(index + 1) % points.length];
    area += points[index].x * next.y - next.x * points[index].y;
  }
  return Math.abs(area) / 2;
}

/** A surface fill needs a closed ring with area. An open graze stays a projected stroke, not a fill. */
function closedSurface(points: readonly { x: number; y: number }[], closed: boolean | undefined) {
  return closed !== false && points.length >= 3 && ringArea(points) > 0.05;
}

function scaleFeet(span: number) {
  let best = 10;
  for (const feet of [10, 20, 50, 100, 200, 400]) if (feet <= span * 0.28) best = feet;
  return best;
}

function materialKind(sources: readonly string[]): "mass" | "glass" | "skin" | null {
  if (sources.length === 0) return null;
  const kind = sources[0]?.split(":")[0];
  if (kind !== "mass" && kind !== "glass" && kind !== "skin") return null;
  if (sources.some((source) => source.split(":")[0] !== kind)) return null;
  return kind;
}

export function buildDrawingSheet(slice: EvaluatedSlice, options?: {
  beyond?: { status: string; paths: SheetPath[] };
  depth?: SectionDepth | null;
  lineage?: "provisional" | "stale-preview" | "production-blocked";
  record?: { drawingId: string; revision: number };
  /** Stored cut rings only. Beyond-cut and contours are not drawn. */
  cutsOnly?: boolean;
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
    if (options?.cutsOnly) {
      refinedRings.push({
        points,
        accepted: true,
        reason: "unchanged",
        maxDeviationFt: 0,
        meanDeviationFt: 0,
        areaOriginal: 0,
        areaRefined: 0,
        candidateArea: 0,
        perimeterOriginal: 0,
        perimeterRefined: 0,
      });
      return points;
    }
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
      const kind = materialKind(region.sources);
      if (kind === "glass" || kind === "skin") {
        const glass = kind === "glass";
        rings.forEach((loop, loopIndex) => {
          cut.push({
            id: `${kind}-${index}-${loopIndex}`,
            rings: [loop],
            fill: null,
            fillRule: null,
            stroke: glass ? CLEAN_POCHE.annotationQuiet : CLEAN_POCHE.enclosure,
            lineWeight: glass ? "note" : "enclosure",
            paint: glass ? undefined : "enclosure",
          });
        });
        return;
      }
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
      stroke: CLEAN_POCHE.projectedContext,
      lineWeight: "context",
    });
    region.holes.forEach((_, holeIndex) => {
      context.push({
        id: `context-hole-${index}-${holeIndex}`,
        rings: [rings[holeIndex + 1]],
        fill: null,
        fillRule: null,
        stroke: CLEAN_POCHE.projectedContext,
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
      stroke: chain.role === "subject" ? CLEAN_POCHE.silhouette : CLEAN_POCHE.projectedContext,
      lineWeight: "chain",
    });
    chains.push({
      id: `chain-${index}`,
      rings: [result],
      fill: null,
      fillRule: null,
      stroke: chain.role === "subject" ? CLEAN_POCHE.silhouette : CLEAN_POCHE.projectedContext,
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
  const arrow = Math.min(48, feet * 0.45) * 0.55;
  const compass = { x: measured.maxX + pad * 0.28, y: measured.maxY };

  const marks: SheetMark[] = [
    {
      kind: "text",
      id: "title",
      text: slice.name,
      at: { x: measured.minX, y: measured.maxY + pad * 0.7 },
      sizeFt: pad * 0.09,
      color: CLEAN_POCHE.annotation,
      anchor: "start",
    },
    {
      kind: "text",
      id: "kind",
      text: slice.drawingType === "floor-plan" ? "FLOOR PLAN" : "SECTION",
      at: { x: measured.minX, y: measured.maxY + pad * 0.54 },
      sizeFt: pad * 0.062,
      color: CLEAN_POCHE.annotationQuiet,
      anchor: "start",
    },
    {
      kind: "text",
      id: "caption",
      text: slice.sheet.caption,
      at: { x: measured.minX, y: measured.maxY + pad * 0.42 },
      sizeFt: pad * 0.055,
      color: CLEAN_POCHE.annotationQuiet,
      anchor: "start",
    },
    {
      kind: "scale",
      id: "scale",
      feet,
      at: { x: measured.minX, y: measured.minY - pad * 0.58 },
      label: `${feet} ft`,
      labelScale: 0.68,
      color: CLEAN_POCHE.annotation,
    },
    {
      kind: "arrow",
      id: "sheet-right",
      from: compass,
      to: { x: compass.x + arrow, y: compass.y },
      label: slice.sheet.rightLabel,
      color: CLEAN_POCHE.annotation,
    },
    {
      kind: "arrow",
      id: "sheet-up",
      from: compass,
      to: { x: compass.x, y: compass.y + arrow },
      label: slice.sheet.upLabel,
      color: CLEAN_POCHE.annotation,
    },
  ];
  const legend: SheetPath[] = [];
  if (options?.cutsOnly) {
    const originX = measured.minX + Math.min(span * 0.46, feet * 1.6);
    const originY = measured.maxY + pad * 0.7;
    const swatch = Math.max(8, pad * 0.16);
    const row = pad * 0.11;
    const rows: { id: "mass" | "skin" | "glass"; label: string }[] = [
      { id: "mass", label: "MASS" },
      { id: "skin", label: "SKIN" },
      { id: "glass", label: "GLASS" },
    ];
    rows.forEach((item, index) => {
      const y = originY - index * row;
      marks.push({
        kind: "text",
        id: `legend-${item.id}`,
        text: item.label,
        at: { x: originX + swatch + pad * 0.06, y },
        sizeFt: pad * 0.05,
        color: CLEAN_POCHE.annotationQuiet,
        anchor: "start",
      });
      if (item.id === "mass") {
        legend.push({
          id: "legend-mass",
          rings: [[{ x: originX, y: y - row * 0.22 }, { x: originX + swatch, y: y - row * 0.22 }, { x: originX + swatch, y: y + row * 0.22 }, { x: originX, y: y + row * 0.22 }]],
          fill: CLEAN_POCHE.cutMass,
          fillRule: null,
          stroke: null,
          lineWeight: null,
          paint: "cut-mass",
        });
      } else if (item.id === "skin") {
        legend.push({
          id: "legend-skin",
          rings: [[{ x: originX, y }, { x: originX + swatch, y }]],
          fill: null,
          fillRule: null,
          stroke: CLEAN_POCHE.enclosure,
          lineWeight: "enclosure",
          paint: "enclosure",
          open: true,
        });
      } else {
        legend.push({
          id: "legend-glass",
          rings: [
            [{ x: originX, y: y + row * 0.12 }, { x: originX + swatch, y: y + row * 0.12 }],
            [{ x: originX, y: y - row * 0.12 }, { x: originX + swatch, y: y - row * 0.12 }],
          ],
          fill: null,
          fillRule: null,
          stroke: CLEAN_POCHE.annotationQuiet,
          lineWeight: "note",
          open: true,
        });
      }
    });
  }

  const verified = readVerifiedGeometry(slice);
  const occupiedPaths: SheetPath[] = verified.occupied.regions.map((region) => ({
    id: region.id,
    rings: region.rings.map((ring) => ring.points),
    fill: CLEAN_POCHE.occupied,
    fillRule: "evenodd" as const,
    stroke: null,
    lineWeight: null,
    paint: "occupied" as const,
  }));
  const enclosurePaths: SheetPath[] = [];
  const openingPaths: SheetPath[] = [];
  for (const curve of verified.enclosure.curves) {
    for (const [index, ring] of curve.rings.entries()) {
      const closed = ring.closed !== false && ring.points.length >= 3;
      const path: SheetPath = {
        id: `${curve.id}-${index}`,
        rings: [ring.points],
        fill: null,
        fillRule: null,
        stroke: CLEAN_POCHE.enclosure,
        lineWeight: "enclosure",
        paint: "enclosure",
      };
      if (closed) enclosurePaths.push(path);
      else openingPaths.push(path);
    }
  }
  const surfacePaths: SheetPath[] = verified.surfaces.faces.flatMap((face) => face.rings.flatMap((ring, index) => {
    if (!closedSurface(ring.points, ring.closed)) return [];
    const fill = face.depth === "near" ? CLEAN_POCHE.surfaceNear : CLEAN_POCHE.surfaceFar;
    return [{
      id: `${face.id}-${index}`,
      rings: [ring.points],
      fill,
      fillRule: "evenodd" as const,
      stroke: null,
      lineWeight: null,
      paint: face.depth === "near" ? "surface-near" as const : "surface-far" as const,
    }];
  }));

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
      { id: "contours", space: "sheet-feet", consumes: "source-model", status: options?.beyond?.status ?? "awaiting-source-model", paths: [...surfacePaths, ...contourPaths], marks: [] },
      { id: "context", space: "sheet-feet", paths: context, marks: [] },
      { id: "occupied-interior", space: "sheet-feet", status: verified.occupied.status, paths: occupiedPaths, marks: [] },
      { id: "subject-poche", space: "sheet-feet", paths: poche, marks: [] },
      { id: "subject-cut", space: "sheet-feet", paths: cut, marks: [] },
      { id: "enclosure", space: "sheet-feet", status: verified.enclosure.status, paths: enclosurePaths, marks: [] },
      { id: "chains", space: "sheet-feet", paths: [...openingPaths, ...chains], marks: [] },
      { id: "annotation", space: "sheet-feet", paths: legend, marks },
      { id: "furniture", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "entourage", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "program-labels", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "dimensions", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "section-references", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
      { id: "architectural-annotation", space: "sheet-feet", consumes: "drawing-overlay", status: "editable", paths: [], marks: [] },
    ],
  };
}
