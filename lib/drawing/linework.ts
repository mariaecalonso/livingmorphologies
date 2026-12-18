import { persistedLook, roleVisible } from "@/lib/documentation/standing";
import { resolvePreview } from "./geometry-source";
import { resolveScope } from "@/lib/slicing/scope";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import type { MorphElement, ScopeRequest, Vec3 } from "@/lib/slicing/types";
import { CLEAN_POCHE, type SectionDepth, type SheetPath } from "./document";
import { projectToSheet } from "./sheet";

/**
 * Selective beyond-cut linework. The mesh and the evaluated cut stay untouched.
 * Generate reads this preset. The occlusion check in beyond-cut.ts stays a separate reading.
 */
export type LineworkDensity = "minimal" | "balanced" | "detailed";

export type LineworkPreset = {
  label: string;
  silhouetteTolerance: number;
  minChain: number;
  featureAngle: number;
  featureMin: number;
  contourSpacing: number;
  contextTolerance: number;
  contextMinChain: number;
  contextContours: boolean;
  contextFeatureAngle: number;
  selfGap: number;
  depth?: {
    lowQuantile: number;
    highQuantile: number;
    minSpanFt: number;
    minSamples: number;
    middle: number;
    far: number;
  };
};

export const LINEWORK_PRESETS: Record<LineworkDensity, LineworkPreset> = {
  minimal: {
    label: "Minimal",
    silhouetteTolerance: 1.35,
    minChain: 9,
    featureAngle: 1.2,
    featureMin: 7,
    contourSpacing: 0,
    contextTolerance: 2.8,
    contextMinChain: 16,
    contextContours: false,
    contextFeatureAngle: 2,
    selfGap: 2.2,
  },
  balanced: {
    label: "Balanced",
    silhouetteTolerance: 0.55,
    minChain: 4,
    featureAngle: 0.52,
    featureMin: 5,
    contourSpacing: 4,
    contextTolerance: 1.5,
    contextMinChain: 9,
    contextContours: false,
    contextFeatureAngle: 2,
    selfGap: 1.35,
  },
  detailed: {
    label: "Detailed",
    silhouetteTolerance: 0.22,
    minChain: 1.8,
    featureAngle: 0.42,
    featureMin: 3,
    contourSpacing: 2,
    contextTolerance: 0.7,
    contextMinChain: 4.5,
    contextContours: true,
    contextFeatureAngle: 1.05,
    selfGap: 0.9,
  },
};

const PLANE_GAP = 0.2;
const DEPTH_GAP = 0.45;

type Role = "subject" | "context";
type Kind = "silhouette" | "boundary" | "feature" | "contour";
type Seg = { a: Vec3; b: Vec3; role: Role; kind: Kind; elementId: string; angle: number };

function dot(a: Vec3, b: Vec3) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function at(element: MorphElement, index: number): Vec3 {
  const offset = index * 3;
  return { x: element.positions[offset], y: element.positions[offset + 1], z: element.positions[offset + 2] };
}

function seen(point: Vec3, origin: Vec3, look: Vec3) {
  return dot(sub(point, origin), look);
}

function dist(a: Vec3, b: Vec3) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

function clip(a: Vec3, b: Vec3, origin: Vec3, look: Vec3): [Vec3, Vec3] | null {
  const da = seen(a, origin, look);
  const db = seen(b, origin, look);
  if (da <= 1e-4 && db <= 1e-4) return null;
  if (da > 1e-4 && db > 1e-4) return [a, b];
  const span = da - db;
  if (Math.abs(span) < 1e-8) return null;
  const t = da / span;
  return da > 0 ? [a, lerp(a, b, t)] : [lerp(a, b, t), b];
}

function scopeRequest(slice: EvaluatedSlice): ScopeRequest {
  if (slice.scope === "selected-chunks") return { scope: "selected-chunks", elementIds: slice.elementIds };
  if (slice.scope === "room-program") return { scope: "room-program", roomId: slice.roomId };
  return { scope: "whole-building" };
}

function onViewSide(element: MorphElement, origin: Vec3, look: Vec3) {
  const { bounds } = element;
  const xs = [bounds.minX, bounds.maxX];
  const ys = [bounds.minY, bounds.maxY];
  const zs = [bounds.minZ, bounds.maxZ];
  for (const x of xs) for (const y of ys) for (const z of zs) {
    if (seen({ x, y, z }, origin, look) > PLANE_GAP) return true;
  }
  return false;
}

function collect(element: MorphElement, origin: Vec3, normal: Vec3, look: Vec3, role: Role, spacing: number) {
  const segments: Seg[] = [];
  const edges = new Map<string, { a: Vec3; b: Vec3; front: number; back: number; frontN: Vec3 | null; frontN2: Vec3 | null; backN: Vec3 | null }>();
  const { indices } = element;
  const push = (kind: Kind, a: Vec3, b: Vec3) => {
    const piece = clip(a, b, origin, look);
    if (!piece || dist(piece[0], piece[1]) < 0.04) return;
    const gap = Math.max(Math.abs(dot(sub(piece[0], origin), normal)), Math.abs(dot(sub(piece[1], origin), normal)));
    if (gap < PLANE_GAP) return;
    segments.push({ a: piece[0], b: piece[1], role, kind, elementId: element.id, angle: 0 });
  };
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const a = at(element, indices[triangle]);
    const b = at(element, indices[triangle + 1]);
    const c = at(element, indices[triangle + 2]);
    const face = cross(sub(b, a), sub(c, a));
    const length = Math.hypot(face.x, face.y, face.z);
    if (length < 1e-8) continue;
    const n = { x: face.x / length, y: face.y / length, z: face.z / length };
    const front = dot(n, look) < 0;
    const corners: [Vec3, Vec3, number, number][] = [[a, b, indices[triangle], indices[triangle + 1]], [b, c, indices[triangle + 1], indices[triangle + 2]], [c, a, indices[triangle + 2], indices[triangle]]];
    for (const [left, right, ia, ib] of corners) {
      const key = ia < ib ? `${ia}:${ib}` : `${ib}:${ia}`;
      const edge = edges.get(key) ?? { a: left, b: right, front: 0, back: 0, frontN: null, frontN2: null, backN: null };
      if (front) {
        edge.front += 1;
        if (!edge.frontN) edge.frontN = n;
        else edge.frontN2 ??= n;
      } else {
        edge.back += 1;
        edge.backN ??= n;
      }
      edges.set(key, edge);
    }
    if (spacing > 0 && front) {
      const depths = [seen(a, origin, look), seen(b, origin, look), seen(c, origin, look)];
      const low = Math.min(...depths);
      const high = Math.max(...depths);
      if (high > spacing && low < high) {
        const points = [a, b, c];
        for (let level = Math.ceil((low + 1e-3) / spacing) * spacing; level < high - 1e-3; level += spacing) {
          const hits: Vec3[] = [];
          for (let i = 0; i < 3; i += 1) {
            const j = (i + 1) % 3;
            const d0 = depths[i];
            const d1 = depths[j];
            if ((d0 < level && d1 > level) || (d1 < level && d0 > level)) {
              const t = (level - d0) / (d1 - d0);
              hits.push(lerp(points[i], points[j], t));
            }
          }
          if (hits.length >= 2) push("contour", hits[0], hits[1]);
        }
      }
    }
  }
  for (const edge of edges.values()) {
    const boundary = edge.front === 1 && edge.back === 0;
    const facing = edge.front === 1 && edge.back === 1;
    let angle = 0;
    if (edge.frontN && edge.backN) angle = Math.acos(Math.max(-1, Math.min(1, dot(edge.frontN, edge.backN))));
    const crease = edge.frontN && edge.frontN2 ? Math.acos(Math.max(-1, Math.min(1, dot(edge.frontN, edge.frontN2)))) : 0;
    if (facing) push("silhouette", edge.a, edge.b);
    if (boundary) push("boundary", edge.a, edge.b);
    if (edge.front >= 2 && edge.back === 0 && crease > 0.6) {
      const piece = clip(edge.a, edge.b, origin, look);
      if (!piece || dist(piece[0], piece[1]) < 0.04) continue;
      const creaseGap = Math.max(Math.abs(dot(sub(piece[0], origin), normal)), Math.abs(dot(sub(piece[1], origin), normal)));
      if (creaseGap < PLANE_GAP) continue;
      segments.push({ a: piece[0], b: piece[1], role, kind: "feature", elementId: element.id, angle: crease });
    }
  }
  return segments;
}

type Tri = { id: string; ax: number; ay: number; bx: number; by: number; cx: number; cy: number; da: number; db: number; dc: number; minX: number; minY: number; maxX: number; maxY: number };
type Index = { tris: Tri[]; grid: Map<string, number[]> };

function project2(point: Vec3, origin: Vec3, axisX: Vec3, axisY: Vec3) {
  const d = sub(point, origin);
  return { x: dot(d, axisX), y: dot(d, axisY) };
}

function buildIndex(elements: readonly MorphElement[], origin: Vec3, look: Vec3, axisX: Vec3, axisY: Vec3): Index {
  const tris: Tri[] = [];
  const grid = new Map<string, number[]>();
  const cell = 16;
  for (const element of elements) {
    const { indices } = element;
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const a = at(element, indices[triangle]);
      const b = at(element, indices[triangle + 1]);
      const c = at(element, indices[triangle + 2]);
      const face = cross(sub(b, a), sub(c, a));
      if (dot(face, face) < 1e-8 || dot(face, look) >= 0) continue;
      const da = seen(a, origin, look);
      const db = seen(b, origin, look);
      const dc = seen(c, origin, look);
      if (da <= PLANE_GAP && db <= PLANE_GAP && dc <= PLANE_GAP) continue;
      const pa = project2(a, origin, axisX, axisY);
      const pb = project2(b, origin, axisX, axisY);
      const pc = project2(c, origin, axisX, axisY);
      const tri: Tri = {
        id: element.id, ax: pa.x, ay: pa.y, bx: pb.x, by: pb.y, cx: pc.x, cy: pc.y, da, db, dc,
        minX: Math.min(pa.x, pb.x, pc.x), minY: Math.min(pa.y, pb.y, pc.y), maxX: Math.max(pa.x, pb.x, pc.x), maxY: Math.max(pa.y, pb.y, pc.y),
      };
      const index = tris.length;
      tris.push(tri);
      for (let x = Math.floor(tri.minX / cell); x <= Math.floor(tri.maxX / cell); x += 1) {
        for (let y = Math.floor(tri.minY / cell); y <= Math.floor(tri.maxY / cell); y += 1) {
          const key = `${x}:${y}`;
          const bucket = grid.get(key);
          if (bucket) bucket.push(index);
          else grid.set(key, [index]);
        }
      }
    }
  }
  return { tris, grid };
}

function bary(px: number, py: number, tri: Tri) {
  const den = (tri.bx - tri.ax) * (tri.cy - tri.ay) - (tri.cx - tri.ax) * (tri.by - tri.ay);
  if (Math.abs(den) < 1e-8) return null;
  const w1 = ((px - tri.ax) * (tri.cy - tri.ay) - (tri.cx - tri.ax) * (py - tri.ay)) / den;
  const w2 = ((tri.bx - tri.ax) * (py - tri.ay) - (px - tri.ax) * (tri.by - tri.ay)) / den;
  const w0 = 1 - w1 - w2;
  if (w0 < -1e-3 || w1 < -1e-3 || w2 < -1e-3) return null;
  return [w0, w1, w2] as const;
}

function hidden(a: Vec3, b: Vec3, selfId: string, index: Index, origin: Vec3, look: Vec3, axisX: Vec3, axisY: Vec3, selfGap: number) {
  const pa = project2(a, origin, axisX, axisY);
  const pb = project2(b, origin, axisX, axisY);
  const da = seen(a, origin, look);
  const db = seen(b, origin, look);
  const samples = [0.2, 0.5, 0.8];
  let blocked = 0;
  const cell = 16;
  const seenTri = new Set<number>();
  for (let x = Math.floor(Math.min(pa.x, pb.x) / cell); x <= Math.floor(Math.max(pa.x, pb.x) / cell); x += 1) {
    for (let y = Math.floor(Math.min(pa.y, pb.y) / cell); y <= Math.floor(Math.max(pa.y, pb.y) / cell); y += 1) {
      for (const id of index.grid.get(`${x}:${y}`) ?? []) seenTri.add(id);
    }
  }
  for (const id of seenTri) {
    const tri = index.tris[id];
    const gap = tri.id === selfId ? selfGap : DEPTH_GAP;
    for (const u of samples) {
      const weights = bary(pa.x + (pb.x - pa.x) * u, pa.y + (pb.y - pa.y) * u, tri);
      if (!weights) continue;
      const cover = weights[0] * tri.da + weights[1] * tri.db + weights[2] * tri.dc;
      const depth = da + (db - da) * u;
      if (cover > PLANE_GAP && cover < depth - gap) blocked += 1;
    }
    if (blocked >= 2) return true;
  }
  return false;
}

function splitHidden(segment: Seg, index: Index, origin: Vec3, look: Vec3, axisX: Vec3, axisY: Vec3, selfGap: number): Seg[] {
  const stack: [number, number][] = [[0, 1]];
  const open: [number, number][] = [];
  while (stack.length) {
    const [u0, u1] = stack.pop()!;
    const a = lerp(segment.a, segment.b, u0);
    const b = lerp(segment.a, segment.b, u1);
    if (dist(a, b) < 0.8) {
      if (!hidden(a, b, segment.elementId, index, origin, look, axisX, axisY, selfGap)) open.push([u0, u1]);
      continue;
    }
    const mid = (u0 + u1) / 2;
    const left = hidden(a, lerp(segment.a, segment.b, mid), segment.elementId, index, origin, look, axisX, axisY, selfGap);
    const right = hidden(lerp(segment.a, segment.b, mid), b, segment.elementId, index, origin, look, axisX, axisY, selfGap);
    if (left && right) continue;
    if (!left && !right) open.push([u0, u1]);
    else {
      stack.push([mid, u1]);
      stack.push([u0, mid]);
    }
  }
  return open.map(([u0, u1]) => ({ ...segment, a: lerp(segment.a, segment.b, u0), b: lerp(segment.a, segment.b, u1) }));
}

function chain(segments: Seg[], tolerance: number, minLength: number) {
  const quant = 0.08;
  const key = (point: Vec3) => `${Math.round(point.x / quant)}:${Math.round(point.y / quant)}:${Math.round(point.z / quant)}`;
  const points = new Map<string, Vec3>();
  const next = new Map<string, string[]>();
  const link = (a: Vec3, b: Vec3) => {
    const ka = key(a);
    const kb = key(b);
    if (ka === kb) return;
    points.set(ka, a);
    points.set(kb, b);
    const left = next.get(ka) ?? [];
    const right = next.get(kb) ?? [];
    left.push(kb);
    right.push(ka);
    next.set(ka, left);
    next.set(kb, right);
  };
  for (const segment of segments) link(segment.a, segment.b);
  const used = new Set<string>();
  const mark = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const chains: Vec3[][] = [];
  const starts = [...next.keys()].sort((a, b) => (next.get(a)?.length ?? 0) - (next.get(b)?.length ?? 0));
  for (const start of starts) {
    for (const neighbor of next.get(start) ?? []) {
      const first = mark(start, neighbor);
      if (used.has(first)) continue;
      used.add(first);
      const line = [points.get(start)!, points.get(neighbor)!];
      let previous = start;
      let current = neighbor;
      while (true) {
        const options = (next.get(current) ?? []).filter((item) => item !== previous && !used.has(mark(current, item)));
        if (options.length !== 1) break;
        used.add(mark(current, options[0]));
        line.push(points.get(options[0])!);
        previous = current;
        current = options[0];
      }
      chains.push(line);
    }
  }
  return chains.map((line) => simplify(line, tolerance)).filter((line) => chainLength(line) >= minLength);
}

function chainLength(line: Vec3[]) {
  let total = 0;
  for (let index = 1; index < line.length; index += 1) total += dist(line[index - 1], line[index]);
  return total;
}

function pointLine(point: Vec3, a: Vec3, b: Vec3) {
  const ab = sub(b, a);
  const length = dot(ab, ab);
  if (length < 1e-8) return dist(point, a);
  const t = Math.max(0, Math.min(1, dot(sub(point, a), ab) / length));
  return dist(point, lerp(a, b, t));
}

function simplify(line: Vec3[], epsilon: number): Vec3[] {
  if (line.length < 3) return line;
  let farthest = 0;
  let index = 0;
  for (let point = 1; point < line.length - 1; point += 1) {
    const distance = pointLine(line[point], line[0], line[line.length - 1]);
    if (distance > farthest) {
      farthest = distance;
      index = point;
    }
  }
  if (farthest <= epsilon) return [line[0], line[line.length - 1]];
  const left = simplify(line.slice(0, index + 1), epsilon);
  const right = simplify(line.slice(index), epsilon);
  return [...left.slice(0, -1), ...right];
}

export type LineworkAlternative = {
  density: LineworkDensity;
  paths: SheetPath[];
  polylines: number;
  subject: number;
  context: number;
  milliseconds: number;
};

/** The live sheet uses Clean Poché, not a density comparison. */
export function cleanPochePreset(): LineworkPreset {
  return {
    label: "Clean Poché",
    silhouetteTolerance: CLEAN_POCHE.silhouetteTolerance,
    minChain: CLEAN_POCHE.minChain,
    featureAngle: CLEAN_POCHE.featureAngle,
    featureMin: CLEAN_POCHE.featureMin,
    contourSpacing: CLEAN_POCHE.contourSpacing,
    contextTolerance: CLEAN_POCHE.contextTolerance,
    contextMinChain: CLEAN_POCHE.contextMinChain,
    contextContours: CLEAN_POCHE.contextContours,
    contextFeatureAngle: CLEAN_POCHE.featureAngle,
    selfGap: CLEAN_POCHE.selfGap,
    depth: { ...CLEAN_POCHE.depth },
  };
}

function meshOf(slice: EvaluatedSlice): { status: string; raw: Seg[]; index: Index; look: Vec3 } | { status: string; raw: null } {
  const resolved = resolvePreview(slice);
  if (resolved.status !== "read") return { status: resolved.status, raw: null };
  const preview = resolved.model;
  let membership;
  try {
    membership = resolveScope(preview, scopeRequest(slice));
  } catch {
    return { status: "scope-unavailable", raw: null };
  }
  const look = persistedLook(slice).look;
  const byId = new Map(preview.elements.map((element) => [element.id, element]));
  const elements: { element: MorphElement; role: Role }[] = [];
  for (const item of membership) {
    if (!roleVisible(slice, item.role)) continue;
    const element = byId.get(item.id);
    if (!element || !onViewSide(element, slice.plane.origin, look)) continue;
    elements.push({ element, role: item.role });
  }
  const raw: Seg[] = [];
  for (const { element, role } of elements) {
    const segments = collect(element, slice.plane.origin, slice.plane.normal, look, role, 2);
    for (let index = 0; index < segments.length; index += 1) raw.push(segments[index]!);
  }
  return { status: "read", raw, index: buildIndex(elements.map((item) => item.element), slice.plane.origin, look, slice.sheet.right, slice.sheet.up), look };
}

function quantile(sorted: number[], fraction: number) {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * fraction)));
  return sorted[index] ?? 0;
}

/**
 * Near, middle, and far from the robust depth range of one section.
 * The outer quantiles keep one distant fragment from setting the scale.
 * A shallow range stays flat. Floor plans do not call this.
 */
export function sectionDepthBands(depths: number[], depth: {
  lowQuantile: number;
  highQuantile: number;
  minSpanFt: number;
  minSamples: number;
} = CLEAN_POCHE.depth): SectionDepth | null {
  const samples = depths.filter((value) => Number.isFinite(value));
  if (samples.length < depth.minSamples) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const lowFt = quantile(sorted, depth.lowQuantile);
  const highFt = quantile(sorted, depth.highQuantile);
  const spanFt = highFt - lowFt;
  const flat = spanFt < depth.minSpanFt;
  const nearFt = flat ? null : lowFt + spanFt / 3;
  const farFt = flat ? null : lowFt + (spanFt * 2) / 3;
  let near = 0;
  let middle = 0;
  let far = 0;
  for (const depth of samples) {
    if (flat || nearFt == null || farFt == null || depth <= nearFt) near += 1;
    else if (depth <= farFt) middle += 1;
    else far += 1;
  }
  return { samples: samples.length, lowFt, highFt, spanFt, nearFt, farFt, flat, near, middle, far };
}

function depthOpacity(depth: number, bands: SectionDepth | null, middle: number = CLEAN_POCHE.depth.middle, far: number = CLEAN_POCHE.depth.far) {
  if (!bands || bands.flat || bands.nearFt == null || bands.farFt == null) return undefined;
  if (depth <= bands.nearFt) return undefined;
  if (depth <= bands.farFt) return middle;
  return far;
}

function pathsFor(slice: EvaluatedSlice, raw: Seg[], index: Index, look: Vec3, preset: LineworkPreset) {
  const selected = raw.filter((segment) => {
      if (segment.role === "context") {
        if (segment.kind === "feature") return false;
        if (segment.kind === "contour") {
          if (!preset.contextContours) return false;
          const depth = (seen(segment.a, slice.plane.origin, look) + seen(segment.b, slice.plane.origin, look)) / 2;
          return Math.abs(Math.round(depth / 8) * 8 - depth) < 0.35;
        }
        return segment.kind === "silhouette" || segment.kind === "boundary";
      }
      if (segment.kind === "contour") {
        if (preset.contourSpacing <= 0) return false;
        const depth = (seen(segment.a, slice.plane.origin, look) + seen(segment.b, slice.plane.origin, look)) / 2;
        return Math.abs(Math.round(depth / preset.contourSpacing) * preset.contourSpacing - depth) < 0.35;
      }
      if (segment.kind === "feature") return segment.angle >= preset.featureAngle;
      return true;
    });
    const groups = new Map<string, Seg[]>();
    for (const segment of selected) {
      const key = `${segment.role}\n${segment.kind}\n${segment.elementId}`;
      const list = groups.get(key) ?? [];
      list.push(segment);
      groups.set(key, list);
    }
    const drafts: { path: SheetPath; depth: number; role: Role }[] = [];
    let subject = 0;
    let context = 0;
    for (const [key, segments] of groups) {
      const [role, kind] = key.split("\n") as [Role, Kind, string];
      const tolerance = role === "context" ? preset.contextTolerance : preset.silhouetteTolerance;
      const minLength = role === "context" ? preset.contextMinChain : kind === "feature" ? preset.featureMin : kind === "boundary" ? Math.max(2.5, preset.minChain * 0.7) : preset.minChain;
      const visible = segments.flatMap((segment) => splitHidden(segment, index, slice.plane.origin, look, slice.sheet.right, slice.sheet.up, preset.selfGap));
      const lines = chain(visible, kind === "contour" ? Math.min(tolerance, 0.35) : tolerance, minLength * 0.65);
      for (const line of lines) {
        if (role === "context") context += 1;
        else subject += 1;
        const depth = line.reduce((sum, point) => sum + seen(point, slice.plane.origin, look), 0) / Math.max(line.length, 1);
        const contour = kind === "contour";
        drafts.push({
          role,
          depth,
          path: {
            id: contour ? `contour-${role}-${drafts.length}` : `beyond-${role}-${kind}-${drafts.length}`,
            rings: [line.map((point) => projectToSheet(point, slice.plane.origin, slice.sheet))],
            fill: null,
            fillRule: null,
            stroke: contour ? CLEAN_POCHE.contourLine : role === "context" ? CLEAN_POCHE.projectedContext : kind === "silhouette" ? CLEAN_POCHE.secondaryLine : CLEAN_POCHE.beyondLine,
            lineWeight: contour ? "contour" : role === "context" ? "context" : kind === "silhouette" ? "beyond-silhouette" : kind === "feature" ? "secondary" : "beyond",
          },
        });
      }
    }
  const depth = preset.depth ?? CLEAN_POCHE.depth;
  const bands = slice.drawingType === "section" ? sectionDepthBands(drafts.filter((item) => item.role === "subject").map((item) => item.depth), depth) : null;
  const paths = drafts.map((item) => ({ ...item.path, opacity: depthOpacity(item.depth, bands, depth.middle, depth.far) }));
  return { paths, subject, context, depth: bands };
}

/** Selective linework for Generate. The evaluated cut is not rewritten. */
export function projectLinework(slice: EvaluatedSlice, preset: LineworkPreset = cleanPochePreset()): { status: string; paths: SheetPath[]; depth: SectionDepth | null } {
  const mesh = meshOf(slice);
  if (!mesh.raw) return { status: mesh.status, paths: [], depth: null };
  const drawn = pathsFor(slice, mesh.raw, mesh.index, mesh.look, preset);
  return { status: drawn.paths.length ? "projected" : "no-visible-side", paths: drawn.paths, depth: drawn.depth };
}

/** Visible and hidden silhouette spans for one element. Does not write a drawing. */
export function elementOcclusion(slice: EvaluatedSlice, elementId: string): { segments: number; hidden: number; visible: number } | null {
  const mesh = meshOf(slice);
  if (!mesh.raw) return null;
  const preset = cleanPochePreset();
  const segments = mesh.raw.filter((segment) => segment.elementId === elementId && segment.kind === "silhouette");
  let hidden = 0;
  let visible = 0;
  for (const segment of segments) {
    const open = splitHidden(segment, mesh.index, slice.plane.origin, mesh.look, slice.sheet.right, slice.sheet.up, preset.selfGap);
    const shown = open.reduce((sum, piece) => sum + dist(piece.a, piece.b), 0);
    if (shown < dist(segment.a, segment.b) * 0.85) hidden += 1;
    if (shown > 0.2) visible += 1;
  }
  return { segments: segments.length, hidden, visible };
}

/** One mesh reading, then three densities. Does not write a drawing or a slice. */
export function architecturalAlternatives(slice: EvaluatedSlice): LineworkAlternative[] {
  const mesh = meshOf(slice);
  if (!mesh.raw) return [];
  return (["minimal", "balanced", "detailed"] as const).map((density) => {
    const started = Date.now();
    const drawn = pathsFor(slice, mesh.raw as Seg[], mesh.index, mesh.look, LINEWORK_PRESETS[density]);
    return { density, paths: drawn.paths, polylines: drawn.paths.length, subject: drawn.subject, context: drawn.context, milliseconds: Date.now() - started };
  });
}
