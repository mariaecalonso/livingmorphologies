import type { FaceFrame } from "@/lib/skill4/contract";
import polygonClipping from "polygon-clipping";
import type { MultiPolygon, Pair, Polygon, Ring } from "polygon-clipping";
import type { Contour, MembershipReason } from "./types";

const polygonUnion = polygonClipping.union;

const CLIP_SCALE = 100;

type SourcePolygon = {
  elementId: string;
  role: Contour["role"];
  reason: MembershipReason;
  polygon: Polygon;
  interior: Pair;
};

function ringOf(points: { u: number; v: number }[], winding: "ccw" | "cw" | "open"): Ring {
  const ring: Ring = [];
  for (const point of points) {
    const last = ring[ring.length - 1];
    if (last && Math.hypot(last[0] - point.u, last[1] - point.v) < 1e-8) continue;
    ring.push([point.u, point.v]);
  }
  if (ring.length > 1) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-8) ring.pop();
  }
  if (winding !== "open" && ring.length >= 3 && (signedArea(ring) > 0) !== (winding === "ccw")) ring.reverse();
  return ring;
}

function signedArea(ring: Ring) {
  let sum = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const next = ring[(index + 1) % ring.length];
    sum += ring[index][0] * next[1] - next[0] * ring[index][1];
  }
  return sum * 0.5;
}

function contains(ring: Ring, x: number, y: number) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[previous];
    const b = ring[index];
    if ((a[1] > y) === (b[1] > y)) continue;
    if (x < a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1])) inside = !inside;
  }
  return inside;
}

function interiorPoint(ring: Ring): Pair | null {
  if (ring.length < 3) return null;
  let x = 0;
  let y = 0;
  for (const point of ring) {
    x += point[0];
    y += point[1];
  }
  x /= ring.length;
  y /= ring.length;
  if (contains(ring, x, y)) return [x, y];
  for (let index = 0; index < ring.length; index += 1) {
    const a = ring[index];
    const b = ring[(index + 1) % ring.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 1e-8) continue;
    const inward = signedArea(ring) >= 0 ? 1 : -1;
    const px = (a[0] + b[0]) / 2 + ((-(b[1] - a[1]) / length) * 1e-3 * inward);
    const py = (a[1] + b[1]) / 2 + (((b[0] - a[0]) / length) * 1e-3 * inward);
    if (contains(ring, px, py)) return [px, py];
  }
  return null;
}

function covers(polygon: Polygon, x: number, y: number) {
  if (!contains(polygon[0], x, y)) return false;
  for (let hole = 1; hole < polygon.length; hole += 1) {
    if (contains(polygon[hole], x, y)) return false;
  }
  return true;
}

function bbox(ring: Ring) {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const point of ring) {
    minU = Math.min(minU, point[0]);
    maxU = Math.max(maxU, point[0]);
    minV = Math.min(minV, point[1]);
    maxV = Math.max(maxV, point[1]);
  }
  return { minU, maxU, minV, maxV };
}

function overlaps(a: ReturnType<typeof bbox>, b: ReturnType<typeof bbox>) {
  return a.maxU >= b.minU && b.maxU >= a.minU && a.maxV >= b.minV && b.maxV >= a.minV;
}

function polygonsOf(contours: Contour[]): SourcePolygon[] {
  const byElement = new Map<string, Contour[]>();
  for (const contour of contours) {
    const list = byElement.get(contour.elementId);
    if (list) list.push(contour);
    else byElement.set(contour.elementId, [contour]);
  }
  const polygons: SourcePolygon[] = [];
  for (const [elementId, group] of byElement) {
    const outers = group.filter((contour) => !contour.hole);
    const holes = group.filter((contour) => contour.hole);
    for (const outer of outers) {
      const ring = ringOf(outer.points, "ccw");
      if (ring.length < 3) continue;
      const interior = interiorPoint(ring);
      if (!interior) continue;
      const polygon: Polygon = [ring];
      for (const hole of holes) {
        const sample = hole.points.reduce((total, point) => ({ u: total.u + point.u, v: total.v + point.v }), { u: 0, v: 0 });
        sample.u /= hole.points.length;
        sample.v /= hole.points.length;
        if (!contains(ring, sample.u, sample.v)) continue;
        const holeRing = ringOf(hole.points, "cw");
        if (holeRing.length >= 3) polygon.push(holeRing);
      }
      polygons.push({ elementId, role: outer.role, reason: outer.reason, polygon, interior });
    }
  }
  return polygons;
}

/** mass, glass, and skin stay separate rings. Other ids still union by role, as A07 does. */
function materialKind(elementId: string) {
  const kind = elementId.split(":")[0];
  return kind === "mass" || kind === "glass" || kind === "skin" ? kind : null;
}

function components(polygons: SourcePolygon[]) {
  const boxes = polygons.map((item) => bbox(item.polygon[0]));
  const parent = polygons.map((_, index) => index);
  const find = (index: number) => {
    let current = index;
    while (parent[current] !== current) current = parent[current];
    return current;
  };
  for (let left = 0; left < polygons.length; left += 1) {
    for (let right = left + 1; right < polygons.length; right += 1) {
      if (materialKind(polygons[left].elementId) !== materialKind(polygons[right].elementId)) continue;
      if (!overlaps(boxes[left], boxes[right])) continue;
      const a = find(left);
      const b = find(right);
      if (a !== b) parent[b] = a;
    }
  }
  const groups = new Map<number, SourcePolygon[]>();
  polygons.forEach((polygon, index) => {
    const root = find(index);
    const list = groups.get(root);
    if (list) list.push(polygon);
    else groups.set(root, [polygon]);
  });
  return [...groups.values()];
}

function world(frame: FaceFrame, u: number, v: number) {
  return {
    x: frame.origin.x + frame.u.x * u + frame.v.x * v,
    y: frame.origin.y + frame.u.y * u + frame.v.y * v,
    z: frame.origin.z + frame.u.z * u + frame.v.z * v,
    u,
    v,
  };
}

function contoursFrom(result: MultiPolygon, group: SourcePolygon[], frame: FaceFrame): Contour[] {
  const role = group[0].role;
  const reasons = new Set(group.map((item) => item.reason));
  const reason = reasons.size === 1 ? group[0].reason : "geometry";
  const contours: Contour[] = [];
  for (const polygon of result) {
    const sources = [...new Set(group.filter((item) => covers(polygon, item.interior[0], item.interior[1])).map((item) => item.elementId))];
    const used = sources.length ? sources : [...new Set(group.map((item) => item.elementId))];
    polygon.forEach((ring, index) => {
      const cleaned = ringOf(ring.map(([u, v]) => ({ u, v })), "open");
      if (cleaned.length < 3) return;
      contours.push({
        elementId: used[0],
        sources: used,
        role,
        reason,
        closed: true,
        hole: index > 0,
        points: cleaned.map(([u, v]) => world(frame, u, v)),
      });
    });
  }
  return contours;
}

function unite(group: SourcePolygon[], frame: FaceFrame): Contour[] {
  if (group.length === 1) {
    const only = group[0];
    return only.polygon.map((ring, index) => ({
      elementId: only.elementId,
      sources: [only.elementId],
      role: only.role,
      reason: only.reason,
      closed: true,
      hole: index > 0,
      points: ring.map(([u, v]) => world(frame, u, v)),
    }));
  }
  try {
    const scale = (polygon: Polygon): Polygon => polygon.map((ring) => ring.map(([u, v]) => [u * CLIP_SCALE, v * CLIP_SCALE]));
    const scaled = polygonUnion(scale(group[0].polygon), ...group.slice(1).map((item) => scale(item.polygon)));
    const result: MultiPolygon = scaled.map((polygon) => polygon.map((ring) => ring.map(([u, v]) => [u / CLIP_SCALE, v / CLIP_SCALE])));
    return contoursFrom(result, group, frame);
  } catch {
    return group.flatMap((item) => item.polygon.map((ring, index) => ({
      elementId: item.elementId,
      sources: [item.elementId],
      role: item.role,
      reason: item.reason,
      closed: true,
      hole: index > 0,
      points: ring.map(([u, v]) => world(frame, u, v)),
    })));
  }
}

/** Union overlapping solid regions of one role. Open chains are not passed here. Genuine holes stay holes. */
export function unionClosedContours(contours: Contour[], frame: FaceFrame): Contour[] {
  const output: Contour[] = [];
  for (const role of ["subject", "context"] as const) {
    const polygons = polygonsOf(contours.filter((contour) => contour.role === role));
    for (const group of components(polygons)) output.push(...unite(group, frame));
  }
  return output;
}
