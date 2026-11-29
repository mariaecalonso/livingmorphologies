import type { FaceFrame } from "@/lib/skill4/contract";
import type { MorphElement } from "./types";

/**
 * Plane section of a full-resolution mesh.
 * Tolerances match skill4 face-profile so a hit stays a hit.
 * Triangles are bucketed by elevation once. Welding uses a spatial hash
 * instead of comparing every point with every other point.
 */

const PLANE_TOLERANCE = 1e-6;
const WELD_TOLERANCE = 1e-5;
const BIN_FT = 1;

type XYZ = [number, number, number];

export type SectionPoint = { u: number; v: number; x: number; y: number; z: number };

export type SectionLoop = { closed: boolean; points: SectionPoint[] };

type ElevationIndex = { bins: Map<number, number[]> };

const indexes = new WeakMap<MorphElement, ElevationIndex>();

export const sectionStats = { triangles: 0, hits: 0, reset() { sectionStats.triangles = 0; sectionStats.hits = 0; } };

function elevationIndex(element: MorphElement): ElevationIndex {
  const cached = indexes.get(element);
  if (cached) return cached;
  const { positions, indices } = element;
  const bins = new Map<number, number[]>();
  const triangles = indices.length / 3;
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    const base = triangle * 3;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let corner = 0; corner < 3; corner += 1) {
      const y = positions[indices[base + corner] * 3 + 1];
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const start = Math.floor(minY / BIN_FT);
    const end = Math.floor(maxY / BIN_FT);
    for (let bin = start; bin <= end; bin += 1) {
      const list = bins.get(bin);
      if (list) list.push(triangle);
      else bins.set(bin, [triangle]);
    }
  }
  const index = { bins };
  indexes.set(element, index);
  return index;
}

function misses(element: MorphElement, frame: FaceFrame) {
  const { normal, origin } = frame;
  let min = Infinity;
  let max = -Infinity;
  for (const x of [element.bounds.minX, element.bounds.maxX]) {
    for (const y of [element.bounds.minY, element.bounds.maxY]) {
      for (const z of [element.bounds.minZ, element.bounds.maxZ]) {
        const distance = (x - origin.x) * normal.x + (y - origin.y) * normal.y + (z - origin.z) * normal.z;
        min = Math.min(min, distance);
        max = Math.max(max, distance);
      }
    }
  }
  return max < -1e-4 || min > 1e-4;
}

/** Closed loops and open chains on the plane. The mesh is not reduced. */
export function sectionLoops(element: MorphElement, frame: FaceFrame): SectionLoop[] {
  if (misses(element, frame)) return [];
  const horizontal = Math.abs(frame.normal.y) > 0.9;
  const triangles = horizontal ? elevationIndex(element).bins.get(Math.floor(frame.origin.y / BIN_FT)) ?? [] : null;
  const raw = cutTriangles(element, frame, triangles);
  return chainLoops(weldSegments(raw));
}

function cutTriangles(element: MorphElement, frame: FaceFrame, triangles: number[] | null) {
  const { positions, indices } = element;
  const raw: Array<[SectionPoint, SectionPoint]> = [];
  const count = triangles ? triangles.length : indices.length / 3;
  const horizontal = Math.abs(frame.normal.y) > 0.9;
  const planeY = frame.origin.y;
  const verts: XYZ[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let cursor = 0; cursor < count; cursor += 1) {
    const triangle = triangles ? triangles[cursor] : cursor;
    const base = triangle * 3;
    const starts = [indices[base] * 3, indices[base + 1] * 3, indices[base + 2] * 3];
    sectionStats.triangles += 1;
    if (horizontal) {
      const y0 = positions[starts[0] + 1];
      const y1 = positions[starts[1] + 1];
      const y2 = positions[starts[2] + 1];
      if (Math.max(y0, y1, y2) < planeY - PLANE_TOLERANCE || Math.min(y0, y1, y2) > planeY + PLANE_TOLERANCE) continue;
    }
    let min = Infinity;
    let max = -Infinity;
    for (let corner = 0; corner < 3; corner += 1) {
      const start = starts[corner];
      const vert = verts[corner];
      vert[0] = positions[start];
      vert[1] = positions[start + 1];
      vert[2] = positions[start + 2];
      const distance = signed(vert, frame);
      min = Math.min(min, distance);
      max = Math.max(max, distance);
    }
    if (max < -PLANE_TOLERANCE || min > PLANE_TOLERANCE) continue;
    const cut = triangleCut(verts, frame);
    if (cut) {
      sectionStats.hits += 1;
      raw.push(cut);
    }
  }
  return raw;
}

const EDGES: ReadonlyArray<readonly [number, number]> = [[0, 1], [1, 2], [2, 0]];

function triangleCut(verts: XYZ[], frame: FaceFrame): [SectionPoint, SectionPoint] | null {
  const distances = verts.map((vert) => signed(vert, frame));
  const sides = distances.map(sideOf);
  const zeros = sides.reduce<number>((count, side) => count + (side === 0 ? 1 : 0), 0);
  if (zeros === 3) return null;
  if (zeros === 2) {
    const onPlane = [0, 1, 2].filter((index) => sides[index] === 0);
    return [pointAt(verts[onPlane[0]], frame), pointAt(verts[onPlane[1]], frame)];
  }
  if (zeros === 1) {
    const onPlane = sides.indexOf(0);
    const others = [0, 1, 2].filter((index) => index !== onPlane);
    if (sides[others[0]] === sides[others[1]]) return null;
    const hit = edgePoint(verts[others[0]], verts[others[1]], distances[others[0]], distances[others[1]], frame);
    if (!hit) return null;
    return [pointAt(verts[onPlane], frame), hit];
  }
  const hits: SectionPoint[] = [];
  for (const [from, to] of EDGES) {
    if (sides[from] === sides[to]) continue;
    const hit = edgePoint(verts[from], verts[to], distances[from], distances[to], frame);
    if (hit) hits.push(hit);
  }
  if (hits.length !== 2) return null;
  return [hits[0], hits[1]];
}

function edgePoint(a: XYZ, b: XYZ, da: number, db: number, frame: FaceFrame): SectionPoint | null {
  const denom = da - db;
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-12) return null;
  const t = da / denom;
  if (!Number.isFinite(t)) return null;
  return pointAt([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], frame);
}

function pointAt(vert: XYZ, frame: FaceFrame): SectionPoint {
  const dx = vert[0] - frame.origin.x;
  const dy = vert[1] - frame.origin.y;
  const dz = vert[2] - frame.origin.z;
  return {
    u: dx * frame.u.x + dy * frame.u.y + dz * frame.u.z,
    v: dx * frame.v.x + dy * frame.v.y + dz * frame.v.z,
    x: vert[0],
    y: vert[1],
    z: vert[2],
  };
}

function sideOf(distance: number) {
  if (distance > PLANE_TOLERANCE) return 1;
  if (distance < -PLANE_TOLERANCE) return -1;
  return 0;
}

function signed(vert: XYZ, frame: FaceFrame) {
  return (vert[0] - frame.origin.x) * frame.normal.x + (vert[1] - frame.origin.y) * frame.normal.y + (vert[2] - frame.origin.z) * frame.normal.z;
}

function weldSegments(raw: Array<[SectionPoint, SectionPoint]>): Array<[SectionPoint, SectionPoint]> {
  const nodes: SectionPoint[] = [];
  const parent: number[] = [];
  const buckets = new Map<string, number[]>();
  const keyOf = (x: number, y: number, z: number) => `${Math.round(x / WELD_TOLERANCE)}:${Math.round(y / WELD_TOLERANCE)}:${Math.round(z / WELD_TOLERANCE)}`;
  const find = (index: number) => {
    let current = index;
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]];
      current = parent[current];
    }
    return current;
  };
  const unite = (left: number, right: number) => {
    const a = find(left);
    const b = find(right);
    if (a === b) return;
    if (a < b) parent[b] = a;
    else parent[a] = b;
  };
  const intern = (point: SectionPoint) => {
    const index = nodes.length;
    nodes.push(point);
    parent.push(index);
    const qx = Math.round(point.x / WELD_TOLERANCE);
    const qy = Math.round(point.y / WELD_TOLERANCE);
    const qz = Math.round(point.z / WELD_TOLERANCE);
    for (let dx = -2; dx <= 2; dx += 1) {
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dz = -2; dz <= 2; dz += 1) {
          const bucket = buckets.get(`${qx + dx}:${qy + dy}:${qz + dz}`);
          if (!bucket) continue;
          for (const earlier of bucket) {
            const other = nodes[earlier];
            if (Math.hypot(other.x - point.x, other.y - point.y, other.z - point.z) <= WELD_TOLERANCE) unite(index, earlier);
          }
        }
      }
    }
    const key = keyOf(point.x, point.y, point.z);
    const list = buckets.get(key);
    if (list) list.push(index);
    else buckets.set(key, [index]);
    return index;
  };
  const ends: Array<[number, number]> = [];
  for (const [a, b] of raw) ends.push([intern(a), intern(b)]);
  const seen = new Set<string>();
  const segments: Array<[SectionPoint, SectionPoint]> = [];
  for (const [a, b] of ends) {
    const left = find(a);
    const right = find(b);
    if (left === right) continue;
    const key = left < right ? `${left}:${right}` : `${right}:${left}`;
    if (seen.has(key)) continue;
    seen.add(key);
    segments.push([nodes[left], nodes[right]]);
  }
  return segments;
}

function chainLoops(segments: Array<[SectionPoint, SectionPoint]>): SectionLoop[] {
  const adjacency = new Map<SectionPoint, number[]>();
  const link = (point: SectionPoint, index: number) => {
    const list = adjacency.get(point);
    if (list) list.push(index);
    else adjacency.set(point, [index]);
  };
  segments.forEach((segment, index) => {
    link(segment[0], index);
    link(segment[1], index);
  });
  const used = new Set<number>();
  const loops: SectionLoop[] = [];
  const other = (index: number, point: SectionPoint) => (segments[index][0] === point ? segments[index][1] : segments[index][0]);
  for (let start = 0; start < segments.length; start += 1) {
    if (used.has(start)) continue;
    const local = new Set<number>([start]);
    const points = [segments[start][0], segments[start][1]];
    let closed = false;
    const extend = (forward: boolean) => {
      while (points.length <= segments.length + 1) {
        const end = forward ? points[points.length - 1] : points[0];
        const next = (adjacency.get(end) ?? []).find((index) => !local.has(index));
        if (next === undefined) return;
        const nextPoint = other(next, end);
        local.add(next);
        const returns = forward ? nextPoint === points[0] : nextPoint === points[points.length - 1];
        if (returns && points.length > 2) {
          closed = true;
          return;
        }
        if (forward) points.push(nextPoint);
        else points.unshift(nextPoint);
      }
    };
    extend(true);
    if (!closed) extend(false);
    for (const index of local) used.add(index);
    loops.push({ closed, points: closed ? points : points });
  }
  return loops;
}
