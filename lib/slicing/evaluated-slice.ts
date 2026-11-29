/**
 * Evaluated Slice handoff, agreed with Drawing from the approved audit.
 * Drawing reads these records and does not recalculate the cut.
 * `cutter` restores Slicing sliders only. The plane is origin, normal, u, and v.
 * Sheet turn and the 3D flip are not part of this record.
 * Shared lab-contract files are unchanged until both labs adopt this revision.
 */

import { drawingCaption, sectionKind, sectionRight } from "@/lib/presentation/building-orientation";
import type { FaceFrame } from "@/lib/skill4/contract";
import type { Contour, MembershipReason, PreviewModel, ScopeRequest, SliceEvaluation, SliceScope, SliceType, SourceKind, Vec3 } from "./types";

/** Drawing's reader accepts this contract and rejects any other. */
export const EVALUATED_SLICE_CONTRACT = "skill5-drawing-evaluated-slice-v1" as const;

export type PublishedSliceType = "floor-plan" | "section";

export type SlicePoint = Vec3 & { u: number; v: number };

export type SolidRegion = {
  role: "subject" | "context";
  sources: string[];
  reason: MembershipReason;
  outer: SlicePoint[];
  holes: SlicePoint[][];
};

export type OpenChain = {
  role: "subject" | "context";
  sources: string[];
  reason: MembershipReason;
  points: SlicePoint[];
};

export type EvaluatedSheet = {
  right: Vec3;
  up: Vec3;
  look: Vec3;
  rightLabel: string;
  upLabel: string;
  caption: string;
};

export type EvaluatedSlice = {
  contract: typeof EVALUATED_SLICE_CONTRACT;
  label: "preview";
  sampleId: string;
  sliceId: string;
  name: string;
  type: PublishedSliceType;
  drawingType: PublishedSliceType;
  scope: SliceScope;
  elementIds: string[];
  roomId: string | null;
  showSubject: boolean;
  showContext: boolean;
  sourceKind: SourceKind;
  sourceRevision: string;
  sourceFinalModelRevisionId: string | null;
  assemblyId: string | null;
  units: "foot";
  axes: { x: "east"; y: "up"; z: "north" };
  plane: { origin: Vec3; normal: Vec3; u: Vec3; v: Vec3 };
  /** Slider restore for Slicing. Drawing uses `plane` and `sheet`. */
  cutter: { offsetFt: number; rotationY: number };
  /** Gaze, including Flip side. The sheet basis stays unflipped so the paper compass does not move. */
  view: { keepNormalSide: boolean; look: Vec3; label: string };
  sheet: EvaluatedSheet;
  regions: SolidRegion[];
  openChains: OpenChain[];
  note: string;
  createdAt: string;
  updatedAt: string;
};

export type EvaluatedSliceDraft = Omit<EvaluatedSlice, "sliceId" | "createdAt" | "updatedAt">;

export type EvaluatedSliceSummary = Pick<
  EvaluatedSlice,
  "sliceId" | "name" | "type" | "scope" | "elementIds" | "roomId" | "showSubject" | "showContext" | "sourceKind" | "sourceRevision" | "sourceFinalModelRevisionId" | "assemblyId" | "cutter" | "view" | "createdAt" | "updatedAt"
> & { status: "current" | "stale" };

export type PublishInput = {
  name: string;
  scope: ScopeRequest;
  showSubject?: boolean;
  showContext: boolean;
  keepNormalSide?: boolean;
  evaluation: SliceEvaluation;
  frame: FaceFrame;
  model: Pick<PreviewModel, "sourceKind" | "sourceRevision" | "finalEnclosedModelRevisionId" | "assemblyId">;
};

function round(value: number) {
  return Math.round(value * 1e4) / 1e4;
}

function roundVec(point: Vec3): Vec3 {
  return { x: round(point.x), y: round(point.y), z: round(point.z) };
}

function place(point: { x: number; y: number; z: number }, plane: EvaluatedSlice["plane"]): SlicePoint {
  const x = round(point.x);
  const y = round(point.y);
  const z = round(point.z);
  return {
    x,
    y,
    z,
    u: round((x - plane.origin.x) * plane.u.x + (y - plane.origin.y) * plane.u.y + (z - plane.origin.z) * plane.u.z),
    v: round((x - plane.origin.x) * plane.v.x + (y - plane.origin.y) * plane.v.y + (z - plane.origin.z) * plane.v.z),
  };
}

function ring(points: { x: number; y: number; z: number }[], plane: EvaluatedSlice["plane"]) {
  const rounded = points.map((point) => place(point, plane));
  const first = rounded[0];
  const last = rounded[rounded.length - 1];
  if (first && last && first.x === last.x && first.y === last.y && first.z === last.z) rounded.pop();
  return rounded;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

function project(point: Vec3, origin: Vec3, u: Vec3, v: Vec3) {
  return {
    u: (point.x - origin.x) * u.x + (point.y - origin.y) * u.y + (point.z - origin.z) * u.z,
    v: (point.x - origin.x) * v.x + (point.y - origin.y) * v.y + (point.z - origin.z) * v.z,
  };
}

function contains(loop: Vec3[], point: Vec3, origin: Vec3, u: Vec3, v: Vec3) {
  const sample = project(point, origin, u, v);
  let inside = false;
  for (let index = 0, previous = loop.length - 1; index < loop.length; previous = index, index += 1) {
    const a = project(loop[previous], origin, u, v);
    const b = project(loop[index], origin, u, v);
    if ((a.v > sample.v) === (b.v > sample.v)) continue;
    if (sample.u < a.u + ((b.u - a.u) * (sample.v - a.v)) / (b.v - a.v)) inside = !inside;
  }
  return inside;
}

function area(loop: Vec3[], origin: Vec3, u: Vec3, v: Vec3) {
  let sum = 0;
  for (let index = 0; index < loop.length; index += 1) {
    const current = project(loop[index], origin, u, v);
    const next = project(loop[(index + 1) % loop.length], origin, u, v);
    sum += current.u * next.v - next.u * current.v;
  }
  return Math.abs(sum) * 0.5;
}

function centroid(points: Vec3[]): Vec3 {
  const total = points.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y, z: sum.z + point.z }), { x: 0, y: 0, z: 0 });
  return { x: total.x / points.length, y: total.y / points.length, z: total.z / points.length };
}

function sourceKey(sources: string[]) {
  return [...sources].sort().join("\0");
}

function finitePoint(point: Vec3) {
  return Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

function lookLabel(look: Vec3) {
  const named = [
    { name: "east", value: look.x },
    { name: "west", value: -look.x },
    { name: "up", value: look.y },
    { name: "down", value: -look.y },
    { name: "north", value: look.z },
    { name: "south", value: -look.z },
  ];
  const best = named.reduce((current, candidate) => candidate.value > current.value ? candidate : current);
  return `look ${best.name}`;
}

export function viewingDirection(sheetLook: Vec3, keepNormalSide: boolean): EvaluatedSlice["view"] {
  const look = keepNormalSide
    ? { x: -sheetLook.x, y: -sheetLook.y, z: -sheetLook.z }
    : sheetLook;
  return { keepNormalSide, look, label: lookLabel(look) };
}

/** Sheet right and up stay put. The gaze word follows the persisted viewing direction. */
export function gazeCaption(type: SliceType, normal: Vec3, keepNormalSide: boolean): string {
  if (type === "horizontal") return drawingCaption("horizontal", normal);
  const sheet = sheetFrame(type, normal);
  const right = sheet.rightLabel === "N" ? "N →" : sheet.rightLabel === "E" ? "E →" : `${sheet.rightLabel} →`;
  return `${right} · ${viewingDirection(sheet.look, keepNormalSide).label}`;
}

export function sliceStatus(sourceRevision: string, liveRevision: string): "current" | "stale" {
  return sourceRevision.length > 0 && sourceRevision === liveRevision ? "current" : "stale";
}

function sheetLabels(type: SliceType, normal: Vec3) {
  if (type === "horizontal") return { rightLabel: "N", upLabel: "W" };
  const kind = sectionKind(normal);
  if (kind === "longitudinal") return { rightLabel: "N", upLabel: "UP" };
  if (kind === "transverse") return { rightLabel: "E", upLabel: "UP" };
  return { rightLabel: "X", upLabel: "UP" };
}

/** Sheet axes match the Slicing preview compass. Look is right × up, so north-to-the-right looks west and east-to-the-right looks north. */
export function sheetFrame(type: SliceType, normal: Vec3): EvaluatedSheet {
  const right = type === "horizontal" ? { x: 0, y: 0, z: 1 } : sectionRight(normal);
  const up = type === "horizontal" ? { x: -1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  return { right, up, look: cross(right, up), ...sheetLabels(type, normal), caption: drawingCaption(type, normal) };
}

export function geometryFromContours(contours: Contour[], plane: EvaluatedSlice["plane"]): { regions: SolidRegion[]; openChains: OpenChain[]; errors: string[] } {
  const errors: string[] = [];
  const inside = (loop: Vec3[], point: Vec3) => contains(loop, point, plane.origin, plane.u, plane.v);
  const span = (loop: Vec3[]) => area(loop, plane.origin, plane.u, plane.v);
  const prepared = contours.filter((contour) => contour.closed && !contour.hole).flatMap((outer) => {
    const outerRing = ring(outer.points, plane);
    if (outerRing.length < 3) {
      errors.push("A solid region needs a closed outer contour.");
      return [];
    }
    return [{ role: outer.role, sources: [...outer.sources], reason: outer.reason, outer: outerRing, holes: [] as SlicePoint[][], key: sourceKey(outer.sources) }];
  });
  for (const hole of contours.filter((contour) => contour.closed && contour.hole)) {
    const sample = centroid(hole.points);
    const containers = prepared.filter((region) => region.role === hole.role && inside(region.outer, sample));
    const same = containers.filter((region) => region.key === sourceKey(hole.sources));
    const pool = same.length ? same : containers;
    if (!pool.length) {
      errors.push("A hole has no containing solid region.");
      continue;
    }
    const host = pool.reduce((best, region) => span(region.outer) < span(best.outer) ? region : best);
    const holeRing = ring(hole.points, plane);
    if (holeRing.length < 3 || !holeRing.every(finitePoint)) errors.push("A hole needs a closed contour.");
    else host.holes.push(holeRing);
  }
  const regions: SolidRegion[] = prepared.map((region) => ({ role: region.role, sources: region.sources, reason: region.reason, outer: region.outer, holes: region.holes }));
  for (const region of regions) {
    if (region.sources.length === 0) errors.push("A solid region needs element provenance.");
    if (![...region.outer, ...region.holes.flat()].every(finitePoint)) errors.push("A solid region has a non-finite coordinate.");
  }
  const openChains: OpenChain[] = contours.filter((contour) => !contour.closed).flatMap((contour) => {
    const points = ring(contour.points, plane);
    if (points.length < 2) return [];
    if (!points.every(finitePoint)) {
      errors.push("An open chain has a non-finite coordinate.");
      return [];
    }
    return [{ role: contour.role, sources: [...contour.sources], reason: contour.reason, points }];
  });
  return { regions, openChains, errors };
}

export function assembleEvaluatedSlice(input: PublishInput): { draft: EvaluatedSliceDraft; errors: string[] } {
  const sliceType: SliceType = Math.abs(input.frame.normal.y) > 0.9 ? "horizontal" : "vertical";
  const plane = {
    origin: roundVec(input.frame.origin),
    normal: input.frame.normal,
    u: input.frame.u,
    v: input.frame.v,
  };
  const geometry = geometryFromContours(input.evaluation.contours, plane);
  const scope = input.scope.scope;
  const draft: EvaluatedSliceDraft = {
    contract: EVALUATED_SLICE_CONTRACT,
    label: "preview",
    sampleId: "",
    name: input.name.trim().slice(0, 80) || (sliceType === "horizontal" ? "Floor plan" : "Section"),
    type: sliceType === "horizontal" ? "floor-plan" : "section",
    drawingType: sliceType === "horizontal" ? "floor-plan" : "section",
    scope,
    elementIds: scope === "selected-chunks" ? [...(input.scope.elementIds ?? [])] : [],
    roomId: scope === "room-program" ? input.scope.roomId ?? null : null,
    showSubject: input.showSubject !== false,
    showContext: input.showContext && scope !== "whole-building",
    sourceKind: input.model.sourceKind,
    sourceRevision: input.model.sourceRevision,
    sourceFinalModelRevisionId: input.model.finalEnclosedModelRevisionId,
    assemblyId: input.model.assemblyId,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    plane,
    cutter: { offsetFt: input.evaluation.plane.offsetFt, rotationY: input.evaluation.plane.rotationY },
    view: viewingDirection(sheetFrame(sliceType, input.frame.normal).look, input.keepNormalSide === true && sliceType === "vertical"),
    sheet: sheetFrame(sliceType, input.frame.normal),
    regions: geometry.regions,
    openChains: geometry.openChains,
    note: "Provisional preview cut. sourceFinalModelRevisionId stays null until a Final Enclosed Model exists.",
  };
  const lineage = [
    ...(draft.sourceKind === "preview" ? [] : ["This catalogue revision stores provisional preview cuts only."]),
    ...(draft.sourceFinalModelRevisionId === null ? [] : ["A preview cut cannot carry a Final Enclosed Model revision."]),
  ];
  return { draft, errors: [...geometry.errors, ...lineage, ...validateDraft(draft)] };
}

function nearly(a: Vec3, b: Vec3) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-6;
}

export function validateDraft(draft: EvaluatedSliceDraft): string[] {
  const errors: string[] = [];
  const { normal, u, v } = draft.plane;
  const normalLength = Math.hypot(normal.x, normal.y, normal.z);
  const uLength = Math.hypot(u.x, u.y, u.z);
  const vLength = Math.hypot(v.x, v.y, v.z);
  if (Math.abs(normalLength - 1) > 1e-4 || Math.abs(uLength - 1) > 1e-4 || Math.abs(vLength - 1) > 1e-4) errors.push("Plane axes must be unit vectors.");
  const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
  if (Math.abs(dot(normal, u)) > 1e-4 || Math.abs(dot(normal, v)) > 1e-4 || Math.abs(dot(u, v)) > 1e-4) errors.push("Plane u and v must be perpendicular to the normal and to each other.");
  const expected = sheetFrame(draft.type === "floor-plan" ? "horizontal" : "vertical", normal);
  if (!nearly(draft.sheet.right, expected.right) || !nearly(draft.sheet.up, expected.up) || !nearly(draft.sheet.look, expected.look) || draft.sheet.rightLabel !== expected.rightLabel || draft.sheet.upLabel !== expected.upLabel) errors.push("Sheet orientation does not match the cutting plane.");
  if (!draft.sourceRevision) errors.push("The source revision is missing.");
  if (draft.sourceKind === "preview" && !draft.sourceRevision.startsWith("preview:")) errors.push("A preview cut needs a preview source revision.");
  if (draft.units !== "foot" || draft.axes.x !== "east" || draft.axes.y !== "up" || draft.axes.z !== "north") errors.push("Coordinates must be site feet, X east, Y up, Z north.");
  if (draft.regions.length + draft.openChains.length === 0) errors.push("An evaluated slice needs stored cut geometry.");
  return errors;
}

export function summarizeSlice(slice: EvaluatedSlice, liveRevision: string): EvaluatedSliceSummary {
  return {
    sliceId: slice.sliceId,
    name: slice.name,
    type: slice.type,
    scope: slice.scope,
    elementIds: slice.elementIds,
    roomId: slice.roomId,
    showSubject: slice.showSubject,
    showContext: slice.showContext,
    sourceKind: slice.sourceKind,
    sourceRevision: slice.sourceRevision,
    sourceFinalModelRevisionId: slice.sourceFinalModelRevisionId,
    assemblyId: slice.assemblyId,
    cutter: slice.cutter,
    view: slice.view,
    createdAt: slice.createdAt,
    updatedAt: slice.updatedAt,
    status: sliceStatus(slice.sourceRevision, liveRevision),
  };
}

/** Stored rings, in the order they were published. This is the restored cut, not a new intersection. */
export function contoursFromSlice(slice: EvaluatedSlice): Contour[] {
  const regions = slice.regions.flatMap((region) => [
    { elementId: region.sources[0] ?? "", sources: region.sources, role: region.role, reason: region.reason, closed: true, hole: false, points: region.outer },
    ...region.holes.map((hole) => ({ elementId: region.sources[0] ?? "", sources: region.sources, role: region.role, reason: region.reason, closed: true, hole: true, points: hole })),
  ]);
  const chains = slice.openChains.map((chain) => ({
    elementId: chain.sources[0] ?? "",
    sources: chain.sources,
    role: chain.role,
    reason: chain.reason,
    closed: false,
    hole: false,
    points: chain.points,
  }));
  return [...regions, ...chains];
}
