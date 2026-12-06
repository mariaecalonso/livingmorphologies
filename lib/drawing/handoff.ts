import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";

/**
 * Accepts one saved evaluated slice. Coordinates are not moved.
 */

function isVec3(value: unknown): value is { x: number; y: number; z: number } {
  if (!value || typeof value !== "object") return false;
  const point = value as { x: number; y: number; z: number };
  return Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

function isPoint(value: unknown): value is { x: number; y: number; z: number; u: number; v: number } {
  if (!isVec3(value)) return false;
  const point: { x: number; y: number; z: number; u?: unknown; v?: unknown } = value;
  return typeof point.u === "number" && Number.isFinite(point.u) && typeof point.v === "number" && Number.isFinite(point.v);
}

function isRing(value: unknown, minimum: number) {
  return Array.isArray(value) && value.length >= minimum && value.every(isPoint);
}

export function readEvaluatedSlice(value: unknown): EvaluatedSlice {
  if (!value || typeof value !== "object") throw new Error("The evaluated slice is missing.");
  const slice = value as EvaluatedSlice;
  if (slice.contract !== "skill5-drawing-evaluated-slice-v1") throw new Error("The evaluated slice contract is not the drawing handoff.");
  if (slice.label !== "preview") throw new Error("This slice has to stay labeled preview.");
  if (slice.drawingType !== "floor-plan" && slice.drawingType !== "section") throw new Error("The slice needs a floor plan or a section.");
  if (slice.units !== "foot") throw new Error("Drawing expects the slice in feet.");
  if (slice.axes?.x !== "east" || slice.axes?.y !== "up" || slice.axes?.z !== "north") throw new Error("The slice axes are not site east, up, and north.");
  if (!isVec3(slice.plane?.origin) || !isVec3(slice.plane?.normal) || !isVec3(slice.plane?.u) || !isVec3(slice.plane?.v)) {
    throw new Error("The slice plane needs an origin, a normal, and u and v.");
  }
  if (!isVec3(slice.sheet?.right) || !isVec3(slice.sheet?.up) || !isVec3(slice.sheet?.look)) throw new Error("The slice needs a sheet basis.");
  if (!isVec3(slice.view?.look) || typeof slice.view?.label !== "string" || typeof slice.view?.keepNormalSide !== "boolean") {
    throw new Error("The slice needs a persisted viewing direction.");
  }
  if (typeof slice.sheet.caption !== "string" || typeof slice.sheet.rightLabel !== "string" || typeof slice.sheet.upLabel !== "string") {
    throw new Error("The sheet basis needs its caption and axis labels.");
  }
  if (!Array.isArray(slice.regions) || !Array.isArray(slice.openChains)) throw new Error("The slice needs regions and open chains.");
  for (const region of slice.regions) {
    if (region.role !== "subject" && region.role !== "context") throw new Error("A region role must be subject or context.");
    if (!isRing(region.outer, 3) || !region.holes.every((hole) => isRing(hole, 3))) throw new Error("A region ring is incomplete.");
  }
  for (const chain of slice.openChains) {
    if (!isRing(chain.points, 2)) throw new Error("An open chain needs at least two points.");
  }
  return slice;
}
