import { persistedLook, roleVisible } from "@/lib/documentation/standing";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import { cachedPreview } from "@/lib/slicing/cache";
import { resolveScope } from "@/lib/slicing/scope";
import type { MorphElement, ScopeRequest, Vec3 } from "@/lib/slicing/types";
import { CLEAN_POCHE, type SheetPath } from "./document";
import { projectToSheet, type SheetPoint } from "./sheet";

const PLANE_GAP_FT = 0.2;
const MIN_SEGMENT_FT = 0.35;

export type BeyondCutLayer = {
  status: string;
  paths: SheetPath[];
  /** Pieces kept on the stored viewing side of the cut. */
  viewSide: number;
  /** Pieces removed because a solid lies between them and the eye. */
  occluded: number;
  subject: number;
  context: number;
  /** Scope solids drawn that do not meet the evaluated cut. */
  offPlane: number;
};

type WorldSegment = { a: Vec3; b: Vec3; elementId: string; role: "subject" | "context" };

function dot(a: Vec3, b: Vec3) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

function at(element: MorphElement, index: number): Vec3 {
  const offset = index * 3;
  return { x: element.positions[offset], y: element.positions[offset + 1], z: element.positions[offset + 2] };
}

function seen(point: Vec3, origin: Vec3, look: Vec3) {
  return dot({ x: point.x - origin.x, y: point.y - origin.y, z: point.z - origin.z }, look);
}

/** Positive when the point is on the stored viewing side of the cut. */
export function viewingSide(point: Vec3, origin: Vec3, look: Vec3) {
  return seen(point, origin, look);
}

function planeDistance(point: Vec3, origin: Vec3, normal: Vec3) {
  return dot({ x: point.x - origin.x, y: point.y - origin.y, z: point.z - origin.z }, normal);
}

/** Keep the portion of an edge on the viewing side of the stored plane. */
function clip(a: Vec3, b: Vec3, origin: Vec3, look: Vec3): [Vec3, Vec3] | null {
  const da = seen(a, origin, look);
  const db = seen(b, origin, look);
  if (da <= 1e-4 && db <= 1e-4) return null;
  if (da > 1e-4 && db > 1e-4) return [a, b];
  const span = da - db;
  if (Math.abs(span) < 1e-8) return null;
  const t = da / span;
  const hit = {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
  return da > 0 ? [a, hit] : [hit, b];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function rayAabb(origin: Vec3, direction: Vec3, bounds: MorphElement["bounds"], maxT: number) {
  let near = 0;
  let far = maxT;
  const axes: [number, number, number, number][] = [
    [origin.x, direction.x, bounds.minX, bounds.maxX],
    [origin.y, direction.y, bounds.minY, bounds.maxY],
    [origin.z, direction.z, bounds.minZ, bounds.maxZ],
  ];
  for (const [start, delta, min, max] of axes) {
    if (Math.abs(delta) < 1e-12) {
      if (start < min || start > max) return false;
      continue;
    }
    let t1 = (min - start) / delta;
    let t2 = (max - start) / delta;
    if (t1 > t2) [t1, t2] = [t2, t1];
    near = Math.max(near, t1);
    far = Math.min(far, t2);
    if (near > far) return false;
  }
  return far >= 0;
}

function rayTriangle(origin: Vec3, direction: Vec3, v0: Vec3, v1: Vec3, v2: Vec3) {
  const edge1 = sub(v1, v0);
  const edge2 = sub(v2, v0);
  const pvec = cross(direction, edge2);
  const det = dot(edge1, pvec);
  if (Math.abs(det) < 1e-8) return null;
  const inv = 1 / det;
  const tvec = sub(origin, v0);
  const u = dot(tvec, pvec) * inv;
  if (u < 0 || u > 1) return null;
  const qvec = cross(tvec, edge1);
  const v = dot(direction, qvec) * inv;
  if (v < 0 || u + v > 1) return null;
  const t = dot(edge2, qvec) * inv;
  return t > 1e-4 ? t : null;
}

/** True when a solid between the point and the eye blocks it. The eye sits against `look`. */
export function isOccluded(point: Vec3, look: Vec3, selfId: string, elements: readonly MorphElement[]) {
  const towardEye = { x: -look.x, y: -look.y, z: -look.z };
  const minT = 0.35;
  for (const element of elements) {
    if (element.id === selfId) continue;
    if (!rayAabb(point, towardEye, element.bounds, 800)) continue;
    const { indices } = element;
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const hit = rayTriangle(point, towardEye, at(element, indices[triangle]), at(element, indices[triangle + 1]), at(element, indices[triangle + 2]));
      if (hit != null && hit > minT) return true;
    }
  }
  return false;
}

function silhouettes(element: MorphElement, origin: Vec3, planeNormal: Vec3, look: Vec3, role: "subject" | "context"): WorldSegment[] {
  const { indices } = element;
  const edges = new Map<string, { i: number; j: number; front: number; back: number; frontN: Vec3 | null; backN: Vec3 | null }>();
  const triangles = indices.length / 3;
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    const base = triangle * 3;
    const ia = indices[base];
    const ib = indices[base + 1];
    const ic = indices[base + 2];
    const a = at(element, ia);
    const b = at(element, ib);
    const c = at(element, ic);
    const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const ac = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z };
    const face = cross(ab, ac);
    const length = Math.hypot(face.x, face.y, face.z);
    if (length < 1e-8) continue;
    const normal = { x: face.x / length, y: face.y / length, z: face.z / length };
    const front = dot(normal, look) < 0;
    const corners: [number, number][] = [[ia, ib], [ib, ic], [ic, ia]];
    for (const [left, right] of corners) {
      const key = left < right ? `${left}:${right}` : `${right}:${left}`;
      const edge = edges.get(key) ?? { i: Math.min(left, right), j: Math.max(left, right), front: 0, back: 0, frontN: null, backN: null };
      if (front) {
        edge.front += 1;
        edge.frontN ??= normal;
      } else {
        edge.back += 1;
        edge.backN ??= normal;
      }
      edges.set(key, edge);
    }
  }
  const segments: WorldSegment[] = [];
  for (const edge of edges.values()) {
    const facingChange = edge.front > 0 && edge.back > 0;
    const boundary = edge.front === 1 && edge.back === 0;
    let sharp = false;
    if (facingChange && edge.frontN && edge.backN) {
      const aligned = Math.max(-1, Math.min(1, dot(edge.frontN, edge.backN)));
      sharp = Math.acos(aligned) > 0.35;
    }
    if (!boundary && !sharp) continue;
    const segment = clip(at(element, edge.i), at(element, edge.j), origin, look);
    if (!segment) continue;
    const offPlane = Math.max(Math.abs(planeDistance(segment[0], origin, planeNormal)), Math.abs(planeDistance(segment[1], origin, planeNormal)));
    if (offPlane < PLANE_GAP_FT) continue;
    const length = Math.hypot(segment[1].x - segment[0].x, segment[1].y - segment[0].y, segment[1].z - segment[0].z);
    if (length < MIN_SEGMENT_FT) continue;
    if (seen(segment[0], origin, look) < -1e-3 || seen(segment[1], origin, look) < -1e-3) continue;
    segments.push({ a: segment[0], b: segment[1], elementId: element.id, role });
  }
  return segments;
}

const DEPTH_GAP_FT = 0.45;
const CELL_FT = 16;

type Tri = {
  id: string;
  ax: number; ay: number; bx: number; by: number; cx: number; cy: number;
  da: number; db: number; dc: number;
  minX: number; minY: number; maxX: number; maxY: number;
};

type OcclusionIndex = { tris: Tri[]; grid: Map<string, number[]>; stamp: Uint32Array; mark: number };

function unit(value: Vec3): Vec3 {
  const length = Math.hypot(value.x, value.y, value.z) || 1;
  return { x: value.x / length, y: value.y / length, z: value.z / length };
}

function dotAxis(axis: Vec3, x: number, y: number, z: number) {
  return axis.x * x + axis.y * y + axis.z * z;
}

function project2(point: Vec3, origin: Vec3, axisX: Vec3, axisY: Vec3) {
  const x = point.x - origin.x;
  const y = point.y - origin.y;
  const z = point.z - origin.z;
  return { x: dotAxis(axisX, x, y, z), y: dotAxis(axisY, x, y, z) };
}

function bary(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  const v0x = bx - ax;
  const v0y = by - ay;
  const v1x = cx - ax;
  const v1y = cy - ay;
  const den = v0x * v1y - v1x * v0y;
  if (Math.abs(den) < 1e-8) return null;
  const inv = 1 / den;
  const v2x = px - ax;
  const v2y = py - ay;
  const w1 = (v2x * v1y - v1x * v2y) * inv;
  const w2 = (v0x * v2y - v2x * v0y) * inv;
  const w0 = 1 - w1 - w2;
  if (w0 < -1e-3 || w1 < -1e-3 || w2 < -1e-3) return null;
  return [w0, w1, w2] as const;
}

function segmentU(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-10) return null;
  const qpx = cx - ax;
  const qpy = cy - ay;
  const u = (qpx * sy - qpy * sx) / den;
  const t = (qpx * ry - qpy * rx) / den;
  if (u < -1e-4 || u > 1 + 1e-4 || t < -1e-4 || t > 1 + 1e-4) return null;
  return Math.min(1, Math.max(0, u));
}

function overlap(ax: number, ay: number, bx: number, by: number, tri: Tri): [number, number] | null {
  const us: number[] = [];
  if (bary(ax, ay, tri.ax, tri.ay, tri.bx, tri.by, tri.cx, tri.cy)) us.push(0);
  if (bary(bx, by, tri.ax, tri.ay, tri.bx, tri.by, tri.cx, tri.cy)) us.push(1);
  const edges: [number, number, number, number][] = [
    [tri.ax, tri.ay, tri.bx, tri.by],
    [tri.bx, tri.by, tri.cx, tri.cy],
    [tri.cx, tri.cy, tri.ax, tri.ay],
  ];
  for (const edge of edges) {
    const u = segmentU(ax, ay, bx, by, edge[0], edge[1], edge[2], edge[3]);
    if (u != null) us.push(u);
  }
  if (us.length < 2) return null;
  const u0 = Math.min(...us);
  const u1 = Math.max(...us);
  return u1 - u0 < 1e-3 ? null : [u0, u1];
}

function buildIndex(elements: readonly MorphElement[], origin: Vec3, look: Vec3, axisX: Vec3, axisY: Vec3): OcclusionIndex {
  const tris: Tri[] = [];
  const grid = new Map<string, number[]>();
  for (const element of elements) {
    const { indices } = element;
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const a = at(element, indices[triangle]);
      const b = at(element, indices[triangle + 1]);
      const c = at(element, indices[triangle + 2]);
      const ab = sub(b, a);
      const ac = sub(c, a);
      const face = cross(ab, ac);
      if (dot(face, face) < 1e-8 || dot(face, look) >= 0) continue;
      const da = seen(a, origin, look);
      const db = seen(b, origin, look);
      const dc = seen(c, origin, look);
      if (da <= PLANE_GAP_FT && db <= PLANE_GAP_FT && dc <= PLANE_GAP_FT) continue;
      const pa = project2(a, origin, axisX, axisY);
      const pb = project2(b, origin, axisX, axisY);
      const pc = project2(c, origin, axisX, axisY);
      const tri: Tri = {
        id: element.id,
        ax: pa.x, ay: pa.y, bx: pb.x, by: pb.y, cx: pc.x, cy: pc.y,
        da, db, dc,
        minX: Math.min(pa.x, pb.x, pc.x),
        minY: Math.min(pa.y, pb.y, pc.y),
        maxX: Math.max(pa.x, pb.x, pc.x),
        maxY: Math.max(pa.y, pb.y, pc.y),
      };
      const index = tris.length;
      tris.push(tri);
      const x0 = Math.floor(tri.minX / CELL_FT);
      const x1 = Math.floor(tri.maxX / CELL_FT);
      const y0 = Math.floor(tri.minY / CELL_FT);
      const y1 = Math.floor(tri.maxY / CELL_FT);
      for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) {
        const key = `${x}:${y}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(index);
        else grid.set(key, [index]);
      }
    }
  }
  return { tris, grid, stamp: new Uint32Array(Math.max(1, tris.length)), mark: 1 };
}

function query(index: OcclusionIndex, minX: number, minY: number, maxX: number, maxY: number) {
  index.mark += 1;
  if (index.mark > 0xfffffff0) {
    index.stamp.fill(0);
    index.mark = 1;
  }
  const found: number[] = [];
  const x0 = Math.floor(minX / CELL_FT);
  const x1 = Math.floor(maxX / CELL_FT);
  const y0 = Math.floor(minY / CELL_FT);
  const y1 = Math.floor(maxY / CELL_FT);
  for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) {
    const bucket = index.grid.get(`${x}:${y}`);
    if (!bucket) continue;
    for (const tri of bucket) {
      if (index.stamp[tri] === index.mark) continue;
      index.stamp[tri] = index.mark;
      found.push(tri);
    }
  }
  return found;
}

function occludedIntervals(a: Vec3, b: Vec3, selfId: string, index: OcclusionIndex, origin: Vec3, look: Vec3, axisX: Vec3, axisY: Vec3) {
  const pa = project2(a, origin, axisX, axisY);
  const pb = project2(b, origin, axisX, axisY);
  const cuts: [number, number][] = [];
  const candidates = query(index, Math.min(pa.x, pb.x), Math.min(pa.y, pb.y), Math.max(pa.x, pb.x), Math.max(pa.y, pb.y));
  const da = seen(a, origin, look);
  const db = seen(b, origin, look);
  const closer = (u: number, tri: Tri) => {
    const px = pa.x + (pb.x - pa.x) * u;
    const py = pa.y + (pb.y - pa.y) * u;
    const weights = bary(px, py, tri.ax, tri.ay, tri.bx, tri.by, tri.cx, tri.cy);
    if (!weights) return false;
    const cover = weights[0] * tri.da + weights[1] * tri.db + weights[2] * tri.dc;
    const depth = da + (db - da) * u;
    return cover > PLANE_GAP_FT && cover < depth - DEPTH_GAP_FT;
  };
  const coverRange = (u0: number, u1: number, tri: Tri, depth: number, out: [number, number][]) => {
    if (u1 - u0 < 1e-3) return;
    const c0 = closer(u0, tri);
    const c1 = closer(u1, tri);
    const mid = (u0 + u1) / 2;
    if (c0 && c1) {
      if (depth < 6 && !closer(mid, tri)) {
        coverRange(u0, mid, tri, depth + 1, out);
        coverRange(mid, u1, tri, depth + 1, out);
      } else out.push([u0, u1]);
      return;
    }
    if (depth >= 6) {
      if (closer(mid, tri)) out.push([u0, u1]);
      return;
    }
    coverRange(u0, mid, tri, depth + 1, out);
    coverRange(mid, u1, tri, depth + 1, out);
  };
  for (const id of candidates) {
    const tri = index.tris[id];
    if (tri.id === selfId) continue;
    if (tri.maxX < Math.min(pa.x, pb.x) || tri.minX > Math.max(pa.x, pb.x) || tri.maxY < Math.min(pa.y, pb.y) || tri.minY > Math.max(pa.y, pb.y)) continue;
    const span = overlap(pa.x, pa.y, pb.x, pb.y, tri);
    if (!span) continue;
    coverRange(span[0], span[1], tri, 0, cuts);
  }
  cuts.sort((left, right) => left[0] - right[0]);
  const merged: [number, number][] = [];
  for (const cut of cuts) {
    const last = merged[merged.length - 1];
    if (!last || cut[0] > last[1] + 1e-3) merged.push([cut[0], cut[1]]);
    else last[1] = Math.max(last[1], cut[1]);
  }
  return merged;
}

function subtractSpans(cuts: [number, number][]) {
  const open: [number, number][] = [];
  let cursor = 0;
  for (const [start, end] of cuts) {
    const from = Math.max(0, start);
    const to = Math.min(1, end);
    if (from > cursor + 1e-3) open.push([cursor, from]);
    cursor = Math.max(cursor, to);
  }
  if (cursor < 1 - 1e-3) open.push([cursor, 1]);
  return open;
}

function lerp(a: Vec3, b: Vec3, u: number): Vec3 {
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u };
}

/** Visible pieces of one edge. Hidden stretches are removed; the ends stay when they are in view. */
export function visibleSpans(a: Vec3, b: Vec3, selfId: string, elements: readonly MorphElement[], origin: Vec3, look: Vec3): [Vec3, Vec3][] {
  const helper = Math.abs(look.y) < 0.85 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const axisX = unit(cross(helper, look));
  const axisY = cross(look, axisX);
  const index = buildIndex(elements, origin, look, axisX, axisY);
  return subtractSpans(occludedIntervals(a, b, selfId, index, origin, look, axisX, axisY))
    .map(([start, end]) => [lerp(a, b, start), lerp(a, b, end)] as [Vec3, Vec3])
    .filter(([start, end]) => Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z) >= MIN_SEGMENT_FT);
}

function scopeRequest(slice: EvaluatedSlice): ScopeRequest {
  if (slice.scope === "selected-chunks") return { scope: "selected-chunks", elementIds: slice.elementIds };
  if (slice.scope === "room-program") return { scope: "room-program", roomId: slice.roomId };
  return { scope: "whole-building" };
}

function onViewSide(element: MorphElement, origin: Vec3, look: Vec3) {
  const { bounds } = element;
  const corners = [
    bounds.minX, bounds.minY, bounds.minZ, bounds.maxX, bounds.minY, bounds.minZ,
    bounds.minX, bounds.maxY, bounds.minZ, bounds.maxX, bounds.maxY, bounds.minZ,
    bounds.minX, bounds.minY, bounds.maxZ, bounds.maxX, bounds.minY, bounds.maxZ,
    bounds.minX, bounds.maxY, bounds.maxZ, bounds.maxX, bounds.maxY, bounds.maxZ,
  ];
  for (let index = 0; index < corners.length; index += 3) {
    if (dotAxis(look, corners[index] - origin.x, corners[index + 1] - origin.y, corners[index + 2] - origin.z) > PLANE_GAP_FT) return true;
  }
  return false;
}

/**
 * Projects visible edges of every in-scope solid on the stored viewing side.
 * Solids that miss the cut are included. The evaluated regions are not rewritten.
 */
function emptyBeyond(status: string): BeyondCutLayer {
  return { status, paths: [], viewSide: 0, occluded: 0, subject: 0, context: 0, offPlane: 0 };
}

export function projectBeyondCut(slice: EvaluatedSlice): BeyondCutLayer {
  if (slice.sourceFinalModelRevisionId !== null || slice.label !== "preview") return emptyBeyond("production-blocked");
  if (slice.sourceKind !== "preview" || slice.assemblyId !== "A07") return emptyBeyond("awaiting-matching-preview");
  let preview;
  try {
    preview = cachedPreview();
  } catch {
    return emptyBeyond("awaiting-matching-preview");
  }
  if (preview.sourceRevision !== slice.sourceRevision) return emptyBeyond("source-revision-differs");
  let membership;
  try {
    membership = resolveScope(preview, scopeRequest(slice));
  } catch {
    return emptyBeyond("scope-unavailable");
  }
  const byId = new Map(preview.elements.map((element) => [element.id, element]));
  const look = persistedLook(slice).look;
  const cutSources = new Set<string>();
  for (const region of slice.regions) for (const id of region.sources) cutSources.add(id);
  for (const chain of slice.openChains) for (const id of chain.sources) cutSources.add(id);
  const elements: MorphElement[] = [];
  const roles = new Map<string, "subject" | "context">();
  let offPlane = 0;
  for (const item of membership) {
    if (!roleVisible(slice, item.role)) continue;
    const element = byId.get(item.id);
    if (!element || !onViewSide(element, slice.plane.origin, look)) continue;
    elements.push(element);
    roles.set(element.id, item.role);
    if (!cutSources.has(element.id)) offPlane += 1;
  }
  const index = buildIndex(elements, slice.plane.origin, look, slice.sheet.right, slice.sheet.up);
  const pieces: { ring: SheetPoint[]; role: "subject" | "context" }[] = [];
  let occluded = 0;
  for (const element of elements) {
    const role = roles.get(element.id) ?? "subject";
    for (const segment of silhouettes(element, slice.plane.origin, slice.plane.normal, look, role)) {
      const spans = subtractSpans(occludedIntervals(segment.a, segment.b, segment.elementId, index, slice.plane.origin, look, slice.sheet.right, slice.sheet.up));
      if (spans.length === 0) {
        occluded += 1;
        continue;
      }
      if (spans.length !== 1 || spans[0][0] > 1e-3 || spans[0][1] < 1 - 1e-3) occluded += 1;
      for (const [start, end] of spans) {
        const from = lerp(segment.a, segment.b, start);
        const to = lerp(segment.a, segment.b, end);
        if (Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) < MIN_SEGMENT_FT) continue;
        const gap = Math.max(Math.abs(planeDistance(from, slice.plane.origin, slice.plane.normal)), Math.abs(planeDistance(to, slice.plane.origin, slice.plane.normal)));
        if (gap < PLANE_GAP_FT) continue;
        pieces.push({
          role,
          ring: [projectToSheet(from, slice.plane.origin, slice.sheet), projectToSheet(to, slice.plane.origin, slice.sheet)],
        });
      }
    }
  }
  let subject = 0;
  let context = 0;
  const paths: SheetPath[] = pieces.map((piece, index) => {
    if (piece.role === "context") context += 1;
    else subject += 1;
    return {
      id: `beyond-${piece.role}-${index}`,
      rings: [piece.ring],
      fill: null,
      fillRule: null,
      stroke: piece.role === "context" ? CLEAN_POCHE.beyondContextLine : CLEAN_POCHE.beyondLine,
      lineWeight: "beyond",
    };
  });
  return { status: paths.length ? "projected" : "no-visible-side", paths, viewSide: paths.length, occluded, subject, context, offPlane };
}
