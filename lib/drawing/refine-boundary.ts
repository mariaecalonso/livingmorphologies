import type { SheetPoint } from "./sheet";

/**
 * Drawing-level presentation boundary.
 * The evaluated slice rings stay authoritative. This copy only removes
 * short stair corners and collinear noise, and only when the result stays
 * inside the deviation and area limits. Lattice rings (the 2 ft ground slab)
 * and small rings (holes, fragments, narrow pieces) are not stair-smoothed.
 * The numbers are a candidate, not an approved final tolerance.
 */
export type RefinementLimits = { maxDeviationFt: number; maxAreaFraction: number };

let activeLimits: RefinementLimits | null = null;
let contactRings: SheetPoint[][] | null = null;
let activeRing = -1;

/** Neighbor rings for one sheet. A vertex on a shared edge is kept, so refinement cannot open a seam. */
export function withContactRings<T>(rings: SheetPoint[][], run: () => T): T {
  const previous = contactRings;
  contactRings = rings;
  try {
    return run();
  } finally {
    contactRings = previous;
    activeRing = -1;
  }
}

/** Geometry checks stay on. A drawing may only tighten or loosen the two numeric limits inside the caller’s clamp. */
export function withRefinementLimits<T>(limits: RefinementLimits | null, run: () => T): T {
  const previous = activeLimits;
  activeLimits = limits;
  try {
    return run();
  } finally {
    activeLimits = previous;
  }
}

function deviationLimit() {
  return activeLimits?.maxDeviationFt ?? BOUNDARY_REFINEMENT.maxDeviationFt;
}

function areaFractionLimit() {
  return activeLimits?.maxAreaFraction ?? BOUNDARY_REFINEMENT.maxAreaFraction;
}

export const BOUNDARY_REFINEMENT = {
  maxDeviationFt: 0.35,
  maxStairEdgeFt: 2.5,
  collinearDeviationFt: 0.08,
  collinearTurnDeg: 12,
  stairTurnMinDeg: 55,
  stairTurnMaxDeg: 125,
  maxAreaFraction: 0.02,
  minAreaChangeFt2: 1,
  latticeFt: 2,
  latticeEpsilonFt: 0.03,
  smallRingFt: 8,
  pinchFt: 0.5,
} as const;

export type RefinedRing = {
  points: SheetPoint[];
  accepted: boolean;
  reason: "refined" | "unchanged" | "lattice" | "small" | "deviation" | "area" | "topology";
  maxDeviationFt: number;
  meanDeviationFt: number;
  areaOriginal: number;
  areaRefined: number;
  candidateArea: number;
  perimeterOriginal: number;
  perimeterRefined: number;
};

function dist(a: SheetPoint, b: SheetPoint) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function turnDeg(a: SheetPoint, b: SheetPoint, c: SheetPoint) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const bcx = c.x - b.x;
  const bcy = c.y - b.y;
  const la = Math.hypot(abx, aby);
  const lb = Math.hypot(bcx, bcy);
  if (la < 1e-9 || lb < 1e-9) return 0;
  const cos = Math.max(-1, Math.min(1, (abx * bcx + aby * bcy) / (la * lb)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function pointSegment(point: SheetPoint, a: SheetPoint, b: SheetPoint) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const length = abx * abx + aby * aby;
  if (length < 1e-12) return dist(point, a);
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * abx + (point.y - a.y) * aby) / length));
  return Math.hypot(point.x - (a.x + abx * t), point.y - (a.y + aby * t));
}

function signedArea(points: SheetPoint[]) {
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const next = points[(index + 1) % points.length];
    sum += points[index].x * next.y - next.x * points[index].y;
  }
  return sum * 0.5;
}

function perimeter(points: SheetPoint[], closed: boolean) {
  let total = 0;
  const last = closed ? points.length : points.length - 1;
  for (let index = 0; index < last; index += 1) total += dist(points[index], points[(index + 1) % points.length]);
  return total;
}

function crosses(a: SheetPoint, b: SheetPoint, c: SheetPoint, d: SheetPoint) {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return false;
  const qx = c.x - a.x;
  const qy = c.y - a.y;
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  const eps = 1e-8;
  return t > eps && t < 1 - eps && u > eps && u < 1 - eps;
}

function dedupe(points: SheetPoint[], closed: boolean) {
  const next: SheetPoint[] = [];
  for (const point of points) {
    const last = next[next.length - 1];
    if (last && dist(last, point) < 0.01) continue;
    next.push(point);
  }
  if (closed && next.length > 1 && dist(next[0], next[next.length - 1]) < 0.01) next.pop();
  return next;
}

export function isLatticeRing(points: SheetPoint[]) {
  return onLattice(points);
}

function onLattice(points: SheetPoint[]) {
  if (points.length < 3) return false;
  const origin = points[0];
  const step = BOUNDARY_REFINEMENT.latticeFt;
  const epsilon = BOUNDARY_REFINEMENT.latticeEpsilonFt;
  return points.every((point) => {
    const dx = Math.abs((point.x - origin.x) / step);
    const dy = Math.abs((point.y - origin.y) / step);
    return Math.abs(dx - Math.round(dx)) * step <= epsilon && Math.abs(dy - Math.round(dy)) * step <= epsilon;
  });
}

function spanOf(points: SheetPoint[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  return Math.max(maxX - minX, maxY - minY);
}

function ringPoint(ring: SheetPoint[], index: number) {
  return ring[index % ring.length];
}

function contactsForeign(point: SheetPoint) {
  if (!contactRings) return false;
  for (let ring = 0; ring < contactRings.length; ring += 1) {
    if (ring === activeRing) continue;
    const loop = contactRings[ring];
    for (let edge = 0; edge < loop.length; edge += 1) {
      const next = loop[(edge + 1) % loop.length];
      if (pointSegment(point, loop[edge], next) <= BOUNDARY_REFINEMENT.collinearDeviationFt) return true;
    }
  }
  return false;
}

function significant(points: SheetPoint[], index: number, closed: boolean, stairs: boolean) {
  if (contactsForeign(points[index])) return true;
  const count = points.length;
  const previous = closed ? (index - 1 + count) % count : index - 1;
  const next = closed ? (index + 1) % count : index + 1;
  if (previous < 0 || next >= count) return true;
  const turn = turnDeg(points[previous], points[index], points[next]);
  const deviation = pointSegment(points[index], points[previous], points[next]);
  if (deviation <= BOUNDARY_REFINEMENT.collinearDeviationFt && turn <= BOUNDARY_REFINEMENT.collinearTurnDeg) return false;
  if (!stairs) return true;
  const left = dist(points[previous], points[index]);
  const right = dist(points[index], points[next]);
  if (left > BOUNDARY_REFINEMENT.maxStairEdgeFt || right > BOUNDARY_REFINEMENT.maxStairEdgeFt) return true;
  if (turn < BOUNDARY_REFINEMENT.stairTurnMinDeg || turn > BOUNDARY_REFINEMENT.stairTurnMaxDeg) return true;
  return false;
}

function chordClear(ring: SheetPoint[], start: number, end: number, closed: boolean) {
  const count = ring.length;
  const edgeCount = closed ? count : count - 1;
  const a = ringPoint(ring, start);
  const b = closed ? ringPoint(ring, end) : ring[end];
  const wraps = closed && end >= count;
  const span = (edge: number) => (wraps ? edge >= start : edge >= start && edge < end);
  for (let edge = 0; edge < edgeCount; edge += 1) {
    const edgeNext = closed ? (edge + 1) % count : edge + 1;
    if (span(edge)) continue;
    if (edge === start || edgeNext === start || edge === end % count || edgeNext === end % count) continue;
    if (crosses(a, b, ring[edge], ring[edgeNext])) return false;
  }
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const length = abx * abx + aby * aby;
  for (let other = 0; other < count; other += 1) {
    if (wraps ? other >= start || other === 0 : other >= start && other <= end) continue;
    if (length < 1e-12) continue;
    const t = ((ring[other].x - a.x) * abx + (ring[other].y - a.y) * aby) / length;
    if (t <= 0.02 || t >= 0.98) continue;
    const distance = Math.hypot(ring[other].x - (a.x + abx * t), ring[other].y - (a.y + aby * t));
    if (distance < BOUNDARY_REFINEMENT.pinchFt) return false;
  }
  return true;
}

function simplifySpan(ring: SheetPoint[], flags: boolean[], start: number, end: number, closed: boolean): number[] {
  let farthest = 0;
  let index = -1;
  let must = -1;
  let mustDistance = -1;
  for (let cursor = start + 1; cursor < end; cursor += 1) {
    const distance = pointSegment(ringPoint(ring, cursor), ringPoint(ring, start), closed ? ringPoint(ring, end) : ring[end]);
    if (flags[cursor] && distance >= mustDistance) {
      must = cursor;
      mustDistance = distance;
    }
    if (distance > farthest) {
      farthest = distance;
      index = cursor;
    }
  }
  if (must >= 0) return [...simplifySpan(ring, flags, start, must, closed), ...simplifySpan(ring, flags, must, end, closed).slice(1)];
  if (index < 0 || farthest <= deviationLimit()) {
    if (end > start + 1 && !chordClear(ring, start, end, closed)) {
      if (index < 0) {
        const kept: number[] = [];
        for (let cursor = start; cursor <= end; cursor += 1) kept.push(cursor);
        return kept;
      }
      return [...simplifySpan(ring, flags, start, index, closed), ...simplifySpan(ring, flags, index, end, closed).slice(1)];
    }
    return [start, end];
  }
  return [...simplifySpan(ring, flags, start, index, closed), ...simplifySpan(ring, flags, index, end, closed).slice(1)];
}

function removeStairs(points: SheetPoint[], closed: boolean, stairs: boolean) {
  const flags = points.map((_, index) => significant(points, index, closed, stairs));
  if (!closed) {
    flags[0] = true;
    flags[flags.length - 1] = true;
    return simplifySpan(points, flags, 0, points.length - 1, false).map((index) => points[index]);
  }
  let start = flags.findIndex(Boolean);
  if (start < 0) start = 0;
  const rotated = points.slice(start).concat(points.slice(0, start));
  const rotatedFlags = flags.slice(start).concat(flags.slice(0, start));
  rotatedFlags[0] = true;
  rotatedFlags.push(true);
  const indexes = simplifySpan(rotated, rotatedFlags, 0, rotated.length, true);
  const unique = indexes.filter((index, position) => position === 0 || index !== indexes[position - 1]);
  const next = unique.filter((index) => index < rotated.length).map((index) => rotated[index]);
  return next.length >= 4 ? next : points;
}

function deviationOf(original: SheetPoint[], refined: SheetPoint[], closed: boolean) {
  if (refined.length < 2) return { max: Infinity, mean: Infinity };
  const samples: number[] = [];
  for (const point of original) {
    let best = Infinity;
    const last = closed ? refined.length : refined.length - 1;
    for (let index = 0; index < last; index += 1) {
      best = Math.min(best, pointSegment(point, refined[index], refined[(index + 1) % refined.length]));
    }
    samples.push(best);
  }
  const max = samples.reduce((best, value) => Math.max(best, value), 0);
  const mean = samples.reduce((sum, value) => sum + value, 0) / Math.max(1, samples.length);
  return { max, mean };
}

function report(original: SheetPoint[], refined: SheetPoint[], closed: boolean, accepted: boolean, reason: RefinedRing["reason"]): RefinedRing {
  const deviation = deviationOf(original, refined, closed);
  return {
    points: accepted ? refined : original,
    accepted,
    reason,
    maxDeviationFt: accepted ? deviation.max : 0,
    meanDeviationFt: accepted ? deviation.mean : 0,
    areaOriginal: closed ? Math.abs(signedArea(original)) : 0,
    areaRefined: closed ? Math.abs(signedArea(accepted ? refined : original)) : 0,
    candidateArea: closed ? Math.abs(signedArea(refined)) : 0,
    perimeterOriginal: perimeter(original, closed),
    perimeterRefined: perimeter(accepted ? refined : original, closed),
  };
}

function same(a: SheetPoint[], b: SheetPoint[]) {
  if (a.length !== b.length) return false;
  return a.every((point, index) => point.x === b[index].x && point.y === b[index].y);
}

export function refineClosed(points: SheetPoint[], kind: "outer" | "hole", ringIndex = -1): RefinedRing {
  activeRing = ringIndex;
  const original = dedupe(points, true);
  if (original.length < 4) return report(points, points, true, true, "unchanged");
  const lattice = onLattice(original);
  const small = spanOf(original) < BOUNDARY_REFINEMENT.smallRingFt;
  const stairs = !lattice && !small;
  const refined = removeStairs(original, true, stairs);
  if (same(original, refined)) return report(original, original, true, true, lattice ? "lattice" : small ? "small" : "unchanged");
  const deviation = deviationOf(original, refined, true);
  if (deviation.max > deviationLimit() + 1e-6) return report(original, original, true, true, "deviation");
  const areaOriginal = Math.abs(signedArea(original));
  const areaRefined = Math.abs(signedArea(refined));
  const areaLimit = Math.max(BOUNDARY_REFINEMENT.minAreaChangeFt2, areaOriginal * areaFractionLimit());
  if (Math.abs(areaRefined - areaOriginal) > areaLimit) return report(original, refined, true, false, "area");
  if (Math.sign(signedArea(original)) !== 0 && Math.sign(signedArea(refined)) !== Math.sign(signedArea(original))) return report(original, original, true, true, "topology");
  if (kind === "hole" && refined.length < 3) return report(original, original, true, true, "topology");
  return report(original, refined, true, true, "refined");
}

export function refineOpen(points: SheetPoint[], ringIndex = -1): RefinedRing {
  activeRing = ringIndex;
  const original = dedupe(points, false);
  if (original.length < 3) return report(points, points, false, true, "unchanged");
  const stairs = spanOf(original) >= BOUNDARY_REFINEMENT.smallRingFt && !onLattice(original);
  const refined = removeStairs(original, false, stairs);
  if (same(original, refined)) return report(original, original, false, true, "unchanged");
  const deviation = deviationOf(original, refined, false);
  if (deviation.max > deviationLimit() + 1e-6) return report(original, original, false, true, "deviation");
  return report(original, refined, false, true, "refined");
}

export function summarizeRefinement(rings: RefinedRing[]) {
  const accepted = rings.filter((ring) => ring.reason === "refined");
  const areaOriginal = rings.reduce((sum, ring) => sum + ring.areaOriginal, 0);
  const areaRefined = rings.reduce((sum, ring) => sum + ring.areaRefined, 0);
  const perimeterOriginal = rings.reduce((sum, ring) => sum + ring.perimeterOriginal, 0);
  const perimeterRefined = rings.reduce((sum, ring) => sum + ring.perimeterRefined, 0);
  const maxDeviationFt = accepted.reduce((best, ring) => Math.max(best, ring.maxDeviationFt), 0);
  const meanDeviationFt = accepted.length ? accepted.reduce((sum, ring) => sum + ring.meanDeviationFt, 0) / accepted.length : 0;
  const reasons: Record<string, number> = {};
  for (const ring of rings) reasons[ring.reason] = (reasons[ring.reason] ?? 0) + 1;
  return {
    rings: rings.length,
    refined: accepted.length,
    kept: rings.length - accepted.length,
    maxDeviationFt,
    meanDeviationFt,
    areaOriginal,
    areaRefined,
    areaDeltaFt2: areaRefined - areaOriginal,
    areaDeltaRatio: areaOriginal > 0 ? (areaRefined - areaOriginal) / areaOriginal : 0,
    perimeterOriginal,
    perimeterRefined,
    perimeterDeltaFt: perimeterRefined - perimeterOriginal,
    reasons,
  };
}

export type BoundarySummary = ReturnType<typeof summarizeRefinement>;
