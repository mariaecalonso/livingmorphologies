import type { SheetPath } from "./document";
import { CLEAN_POCHE } from "./document";
import { projectToSheet, type SheetPoint } from "./sheet";

type Frame = { origin: Vec3; right: Vec3; up: Vec3 };
type Placed = {
  id: string;
  kind: string;
  x: number;
  y: number;
  rotation: number;
  assetId?: string;
  parameters?: Partial<FurnitureParameters>;
  space?: "sheet" | "world";
  world?: { x: number; y: number; z: number; yaw: number };
};
type AssetLoopView = { closed: boolean; rings: SheetPoint[][] };

/** The solid is the asset. Views are cuts and projections of that solid. */
export const FURNITURE_ASSET_VERSION = 1;

export type FurnitureFamily =
  | "furniture.curved-bench"
  | "furniture.communal-table"
  | "furniture.curved-counter"
  | "furniture.modular-lounge"
  | "furniture.exhibition-island"
  | "furniture.workstation";

export type FurnitureParameters = {
  lengthFt: number;
  depthFt: number;
  heightFt: number;
  curvature: number;
  modules: number;
};

export type FurnitureView = "plan" | "front" | "side" | "oblique" | "section";

type Vec3 = { x: number; y: number; z: number };
type Face = Vec3[];

const FAMILIES = new Set<string>([
  "furniture.curved-bench",
  "furniture.communal-table",
  "furniture.curved-counter",
  "furniture.modular-lounge",
  "furniture.exhibition-island",
  "furniture.workstation",
]);

export function isParametricAsset(id: string | undefined | null): id is FurnitureFamily {
  return !!id && FAMILIES.has(id);
}

export function defaultFurnitureParameters(id: FurnitureFamily): FurnitureParameters {
  const table: Record<FurnitureFamily, FurnitureParameters> = {
    "furniture.curved-bench": { lengthFt: 4.2, depthFt: 1.3, heightFt: 1.45, curvature: 0.45, modules: 3 },
    "furniture.communal-table": { lengthFt: 4.2, depthFt: 2.4, heightFt: 2.4, curvature: 0.35, modules: 2 },
    "furniture.curved-counter": { lengthFt: 4.5, depthFt: 1.6, heightFt: 3, curvature: 0.4, modules: 2 },
    "furniture.modular-lounge": { lengthFt: 4.2, depthFt: 2.2, heightFt: 2.6, curvature: 0.3, modules: 2 },
    "furniture.exhibition-island": { lengthFt: 3.2, depthFt: 2.2, heightFt: 2.8, curvature: 0.55, modules: 1 },
    "furniture.workstation": { lengthFt: 4.2, depthFt: 2.2, heightFt: 2.45, curvature: 0.4, modules: 1 },
  };
  return { ...table[id] };
}

export function clampFurnitureParameters(value: Partial<FurnitureParameters> | undefined, id: FurnitureFamily): FurnitureParameters {
  const base = defaultFurnitureParameters(id);
  const number = (input: number | undefined, fallback: number, min: number, max: number) => {
    const next = typeof input === "number" && Number.isFinite(input) ? input : fallback;
    return Math.min(max, Math.max(min, next));
  };
  return {
    lengthFt: number(value?.lengthFt, base.lengthFt, 1.5, 24),
    depthFt: number(value?.depthFt, base.depthFt, 0.8, 8),
    heightFt: number(value?.heightFt, base.heightFt, 0.8, 6),
    curvature: number(value?.curvature, base.curvature, 0, 1),
    modules: Math.round(number(value?.modules, base.modules, 1, 8)),
  };
}

function parametersOf(element: Placed): FurnitureParameters | null {
  if (!isParametricAsset(element.assetId) && !isParametricAsset(kindAsset(element.kind))) return null;
  const id = (isParametricAsset(element.assetId) ? element.assetId : kindAsset(element.kind)) as FurnitureFamily;
  return clampFurnitureParameters(element.parameters, id);
}

function kindAsset(kind: string): string | null {
  const match: Record<string, FurnitureFamily> = {
    "curved-bench": "furniture.curved-bench",
    "communal-table": "furniture.communal-table",
    "curved-counter": "furniture.curved-counter",
    "modular-lounge": "furniture.modular-lounge",
    "exhibition-island": "furniture.exhibition-island",
    workstation: "furniture.workstation",
  };
  return match[kind] ?? null;
}

export function familyOf(element: { kind: string; assetId?: string }): FurnitureFamily | null {
  if (isParametricAsset(element.assetId)) return element.assetId;
  const id = kindAsset(element.kind);
  return isParametricAsset(id) ? id : null;
}

function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function scale(a: Vec3, factor: number): Vec3 {
  return { x: a.x * factor, y: a.y * factor, z: a.z * factor };
}

function dot(a: Vec3, b: Vec3) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

function lengthOf(a: Vec3) {
  return Math.hypot(a.x, a.y, a.z);
}

function norm(a: Vec3): Vec3 {
  const length = lengthOf(a) || 1;
  return scale(a, 1 / length);
}

function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

type Station = { x: number; z: number; nx: number; nz: number };

/** Length is the distance along the curve. Curvature 0 is straight. Curvature 1 is a half turn. */
function stations(length: number, curvature: number, count: number): Station[] {
  const steps = Math.max(count, 1);
  const turn = Math.min(1, Math.max(0, curvature)) * Math.PI;
  const points: Station[] = [];
  if (turn < 0.04) {
    for (let index = 0; index <= steps; index += 1) {
      const t = index / steps;
      points.push({ x: -length / 2 + length * t, z: 0, nx: 0, nz: 1 });
    }
    return points;
  }
  const radius = length / turn;
  for (let index = 0; index <= steps; index += 1) {
    const angle = -turn / 2 + turn * (index / steps);
    points.push({
      x: Math.sin(angle) * radius,
      z: radius * (1 - Math.cos(angle)),
      nx: Math.sin(angle),
      nz: Math.cos(angle),
    });
  }
  const mid = points[Math.floor(points.length / 2)].z;
  return points.map((point) => ({ ...point, z: point.z - mid }));
}

function quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): Face {
  return [a, b, c, d];
}

function offset(point: Station, side: number, y: number): Vec3 {
  return { x: point.x + point.nx * side, y, z: point.z + point.nz * side };
}

function ribbon(samples: Station[], depth: number, y: number): Face[] {
  const faces: Face[] = [];
  const half = depth / 2;
  for (let index = 0; index < samples.length - 1; index += 1) {
    const a = offset(samples[index], -half, y);
    const b = offset(samples[index + 1], -half, y);
    const c = offset(samples[index + 1], half, y);
    const d = offset(samples[index], half, y);
    faces.push(quad(a, b, c, d));
  }
  return faces;
}

function legs(samples: Station[], depth: number, top: number, count: number): Face[] {
  const faces: Face[] = [];
  const half = Math.max(0.08, depth * 0.28);
  const modules = Math.max(1, count);
  for (let index = 0; index <= modules; index += 1) {
    const at = Math.round((index / modules) * (samples.length - 1));
    const point = samples[Math.min(samples.length - 1, at)];
    const a = offset(point, -half, 0);
    const b = offset(point, half, 0);
    const c = offset(point, half, top);
    const d = offset(point, -half, top);
    faces.push(quad(a, b, c, d));
  }
  return faces;
}

function fitPlan(points: Vec3[], length: number, depth: number): Vec3[] {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minZ = Math.min(minZ, point.z);
    maxZ = Math.max(maxZ, point.z);
  }
  const spanX = Math.max(maxX - minX, 1e-4);
  const spanZ = Math.max(maxZ - minZ, 1e-4);
  return points.map((point) => ({
    x: ((point.x - (minX + maxX) / 2) / spanX) * length,
    y: point.y,
    z: ((point.z - (minZ + maxZ) / 2) / spanZ) * depth,
  }));
}

function organicRing(length: number, depth: number, curvature: number, harmonics: number): Vec3[] {
  const steps = 28;
  const raw: Vec3[] = [];
  for (let index = 0; index < steps; index += 1) {
    const angle = (index / steps) * Math.PI * 2;
    const wave = 1 + curvature * (0.16 * Math.sin(harmonics * angle) + 0.07 * Math.sin((harmonics + 2) * angle + 0.4));
    raw.push({ x: Math.cos(angle) * wave, y: 0, z: Math.sin(angle) * wave });
  }
  return fitPlan(raw, length, depth);
}

function prism(ring: Vec3[], height: number): Face[] {
  const faces: Face[] = [];
  const top = ring.map((point) => ({ ...point, y: height }));
  const bottom = ring.map((point) => ({ ...point, y: 0 }));
  for (let index = 0; index < ring.length; index += 1) {
    const next = (index + 1) % ring.length;
    faces.push(quad(bottom[index], bottom[next], top[next], top[index]));
  }
  faces.push(top);
  faces.push([...bottom].reverse());
  return faces;
}

function slab(ring: Vec3[], y0: number, y1: number): Face[] {
  return prism(ring.map((point) => ({ ...point, y: 0 })), y1 - y0).map((face) => face.map((point) => ({ ...point, y: point.y + y0 })));
}

export function furnitureSolid(id: FurnitureFamily, parameters: FurnitureParameters): Face[] {
  const values = clampFurnitureParameters(parameters, id);
  if (id === "furniture.curved-bench") {
    const samples = stations(values.lengthFt, values.curvature, values.modules * 4);
    const seat = values.heightFt;
    return [...ribbon(samples, values.depthFt, seat), ...ribbon(samples, values.depthFt, Math.max(0.12, seat - 0.12)), ...legs(samples, values.depthFt, seat - 0.12, values.modules)];
  }
  if (id === "furniture.communal-table") {
    const ring = organicRing(values.lengthFt, values.depthFt, values.curvature, 3);
    const top = values.heightFt;
    return [...slab(ring, top - 0.16, top), ...legs(stations(values.lengthFt * 0.72, 0, values.modules), values.depthFt * 0.45, top - 0.16, values.modules)];
  }
  if (id === "furniture.curved-counter") {
    const samples = stations(values.lengthFt, values.curvature, Math.max(8, values.modules * 4));
    const top = values.heightFt;
    const half = values.depthFt / 2;
    const faces = [...ribbon(samples, values.depthFt, top), ...ribbon(samples, values.depthFt, top - 0.14)];
    for (let index = 0; index < samples.length - 1; index += 1) {
      if (index % Math.max(1, Math.floor((samples.length - 1) / values.modules)) !== 0 && index !== samples.length - 2) continue;
      const a = offset(samples[index], half, 0.35);
      const b = offset(samples[Math.min(samples.length - 1, index + 1)], half, 0.35);
      const c = offset(samples[Math.min(samples.length - 1, index + 1)], half, top);
      const d = offset(samples[index], half, top);
      faces.push(quad(a, b, c, d));
    }
    return faces;
  }
  if (id === "furniture.modular-lounge") {
    const samples = stations(values.lengthFt, values.curvature, values.modules * 4);
    const seat = Math.min(values.heightFt - 0.4, Math.max(1.1, values.heightFt * 0.5));
    const half = values.depthFt / 2;
    const faces = [...ribbon(samples, values.depthFt, seat)];
    for (let index = 0; index < samples.length - 1; index += 1) {
      const a = offset(samples[index], -half, seat);
      const b = offset(samples[index + 1], -half, seat);
      const c = offset(samples[index + 1], -half, values.heightFt);
      const d = offset(samples[index], -half, values.heightFt);
      faces.push(quad(a, b, c, d));
    }
    return [...faces, ...legs(samples, values.depthFt, seat, values.modules)];
  }
  if (id === "furniture.exhibition-island") {
    return prism(organicRing(values.lengthFt, values.depthFt, values.curvature, 5), values.heightFt);
  }
  const front = stations(values.lengthFt, values.curvature, 8).map((point) => ({ ...point, z: point.z + values.depthFt * 0.15 }));
  const ring: Vec3[] = [
    { x: -values.lengthFt / 2, y: 0, z: -values.depthFt / 2 },
    ...front.map((point) => ({ x: point.x, y: 0, z: values.depthFt / 2 + point.z * 0.35 })),
    { x: values.lengthFt / 2, y: 0, z: -values.depthFt / 2 },
  ];
  const fitted = fitPlan(ring, values.lengthFt, values.depthFt);
  return [...slab(fitted, values.heightFt - 0.14, values.heightFt), ...legs(stations(values.lengthFt * 0.7, 0, 1), values.depthFt * 0.55, values.heightFt - 0.14, 1)];
}

function edgesOf(faces: Face[]): [Vec3, Vec3][] {
  const seen = new Set<string>();
  const edges: [Vec3, Vec3][] = [];
  for (const face of faces) {
    for (let index = 0; index < face.length; index += 1) {
      const a = face[index];
      const b = face[(index + 1) % face.length];
      const key = [a, b].map((point) => `${point.x.toFixed(4)},${point.y.toFixed(4)},${point.z.toFixed(4)}`).sort().join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      if (lengthOf(sub(a, b)) > 0.02) edges.push([a, b]);
    }
  }
  return edges;
}

function rayHit(origin: Vec3, direction: Vec3, a: Vec3, b: Vec3, c: Vec3) {
  const epsilon = 1e-6;
  const edge1 = sub(b, a);
  const edge2 = sub(c, a);
  const p = cross(direction, edge2);
  const determinant = dot(edge1, p);
  if (Math.abs(determinant) < epsilon) return null;
  const inverse = 1 / determinant;
  const tvec = sub(origin, a);
  const u = dot(tvec, p) * inverse;
  if (u < 0 || u > 1) return null;
  const q = cross(tvec, edge1);
  const v = dot(direction, q) * inverse;
  if (v < 0 || u + v > 1) return null;
  const t = dot(edge2, q) * inverse;
  return t > epsilon ? t : null;
}

function faceTriangles(face: Face): [Vec3, Vec3, Vec3][] {
  const triangles: [Vec3, Vec3, Vec3][] = [];
  for (let index = 1; index < face.length - 1; index += 1) triangles.push([face[0], face[index], face[index + 1]]);
  return triangles;
}

function visibleEdges(faces: Face[], towardCamera: Vec3): [Vec3, Vec3][] {
  const direction = norm(towardCamera);
  return edgesOf(faces).filter(([a, b]) => {
    const origin = sub(lerp(a, b, 0.5), scale(direction, 0.02));
    for (const face of faces) {
      for (const [p, q, r] of faceTriangles(face)) {
        const hit = rayHit(origin, direction, p, q, r);
        if (hit != null && hit > 0.03) return false;
      }
    }
    return true;
  });
}

function projectEdge(edge: [Vec3, Vec3], view: FurnitureView): SheetPoint[] {
  const map = (point: Vec3): SheetPoint => {
    if (view === "plan") return { x: point.x, y: point.z };
    if (view === "front") return { x: point.x, y: point.y };
    if (view === "side") return { x: -point.z, y: point.y };
    const angle = Math.PI / 6;
    return { x: point.x + point.z * Math.cos(angle) * 0.7, y: point.y + point.z * Math.sin(angle) * 0.7 };
  };
  return [map(edge[0]), map(edge[1])];
}

function centerCut(faces: Face[]): [Vec3, Vec3][] {
  const origin = { x: 0, y: 0, z: 0 };
  const normal = { x: 1, y: 0, z: 0 };
  const cuts: [Vec3, Vec3][] = [];
  for (const face of faces) {
    const hit = faceCut(face, origin, normal);
    if (hit) cuts.push(hit);
  }
  return cuts;
}

function faceCut(face: Face, origin: Vec3, normal: Vec3): [Vec3, Vec3] | null {
  const points: Vec3[] = [];
  for (let index = 0; index < face.length; index += 1) {
    const a = face[index];
    const b = face[(index + 1) % face.length];
    const da = dot(sub(a, origin), normal);
    const db = dot(sub(b, origin), normal);
    if (Math.abs(da) <= 1e-5) points.push(a);
    else if (da * db < 0) points.push(lerp(a, b, da / (da - db)));
  }
  if (points.length < 2) return null;
  return [points[0], points[points.length - 1]];
}

export function furnitureViewEdges(id: FurnitureFamily, parameters: FurnitureParameters, view: FurnitureView): SheetPoint[][] {
  const faces = furnitureSolid(id, parameters);
  if (view === "section") return centerCut(faces).map(([a, b]) => [{ x: a.z, y: a.y }, { x: b.z, y: b.y }]);
  const toward: Record<Exclude<FurnitureView, "section">, Vec3> = {
    plan: { x: 0, y: 1, z: 0 },
    front: { x: 0, y: 0, z: 1 },
    side: { x: 1, y: 0, z: 0 },
    oblique: norm({ x: 0.7, y: 0.55, z: 0.7 }),
  };
  return visibleEdges(faces, toward[view]).map((edge) => projectEdge(edge, view));
}

const LINEAR_FAMILIES = new Set<FurnitureFamily>([
  "furniture.curved-bench",
  "furniture.curved-counter",
  "furniture.modular-lounge",
  "furniture.workstation",
]);

export type PlanRing = { closed: boolean; points: SheetPoint[] };

export type FurnitureMeasure = {
  centerlineFt: number;
  depthFt: number;
  footprintLengthFt: number;
  footprintDepthFt: number;
};

function stationLength(samples: Station[]) {
  let total = 0;
  for (let index = 1; index < samples.length; index += 1) {
    total += Math.hypot(samples[index].x - samples[index - 1].x, samples[index].z - samples[index - 1].z);
  }
  return total;
}

function ribbonOutline(samples: Station[], depth: number): SheetPoint[] {
  const half = depth / 2;
  const side = (point: Station, sign: number): SheetPoint => ({
    x: point.x + point.nx * half * sign,
    y: point.z + point.nz * half * sign,
  });
  return [...samples.map((point) => side(point, -1)), ...[...samples].reverse().map((point) => side(point, 1))];
}

function moduleSeams(samples: Station[], depth: number, modules: number): SheetPoint[][] {
  const count = Math.max(1, Math.round(modules));
  const half = depth / 2;
  const lines: SheetPoint[][] = [];
  for (let index = 1; index < count; index += 1) {
    const point = samples[Math.round((index / count) * (samples.length - 1))];
    lines.push([
      { x: point.x - point.nx * half, y: point.z - point.nz * half },
      { x: point.x + point.nx * half, y: point.z + point.nz * half },
    ]);
  }
  return lines;
}

/** Plan outline only. Length of a linear piece is the spine. A closed piece's length and depth are its footprint. */
export function planRings(id: FurnitureFamily, parameters: FurnitureParameters): PlanRing[] {
  const values = clampFurnitureParameters(parameters, id);
  if (LINEAR_FAMILIES.has(id)) {
    const samples = stations(values.lengthFt, values.curvature, Math.max(16, values.modules * 8));
    return [
      { closed: true, points: ribbonOutline(samples, values.depthFt) },
      ...moduleSeams(samples, values.depthFt, values.modules).map((points) => ({ closed: false, points })),
    ];
  }
  const harmonics = id === "furniture.exhibition-island" ? 5 : 3;
  return [{ closed: true, points: organicRing(values.lengthFt, values.depthFt, values.curvature, harmonics).map((point) => ({ x: point.x, y: point.z })) }];
}

export function furnitureMeasure(id: FurnitureFamily, parameters: FurnitureParameters): FurnitureMeasure {
  const values = clampFurnitureParameters(parameters, id);
  const rings = planRings(id, values);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings) for (const point of ring.points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  const centerline = LINEAR_FAMILIES.has(id)
    ? stationLength(stations(values.lengthFt, values.curvature, 64))
    : rings[0].points.reduce((total, point, index, points) => {
      const next = points[(index + 1) % points.length];
      return total + Math.hypot(next.x - point.x, next.y - point.y);
    }, 0);
  return {
    centerlineFt: centerline,
    depthFt: values.depthFt,
    footprintLengthFt: maxX - minX,
    footprintDepthFt: maxY - minY,
  };
}

export function furnitureAssetViews(id: FurnitureFamily, parameters: FurnitureParameters): AssetLoopView[] {
  return planRings(id, parameters).map((ring) => ({ closed: ring.closed, rings: [ring.points] }));
}

function sheetPath(element: Placed, index: number, ring: SheetPoint[], closed: boolean): SheetPath {
  return {
    id: `${element.id}-${index}`,
    rings: [ring],
    fill: closed ? "none" : null,
    fillRule: null,
    stroke: CLEAN_POCHE.annotationQuiet,
    lineWeight: "furniture",
  };
}

function placeRing(ring: SheetPoint[], element: Placed): SheetPoint[] {
  const radians = (element.rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return ring.map((point) => ({
    x: element.x + point.x * cos - point.y * sin,
    y: element.y + point.x * sin + point.y * cos,
  }));
}

function transform(point: Vec3, yaw: number, origin: Vec3): Vec3 {
  const radians = (yaw * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return {
    x: origin.x + point.x * cos - point.z * sin,
    y: origin.y + point.y,
    z: origin.z + point.x * sin + point.z * cos,
  };
}

function seen(point: Vec3, origin: Vec3, look: Vec3) {
  return dot(sub(point, origin), look);
}

function clipFront(a: Vec3, b: Vec3, origin: Vec3, look: Vec3): [Vec3, Vec3] | null {
  const da = seen(a, origin, look);
  const db = seen(b, origin, look);
  if (da <= 0.04 && db <= 0.04) return null;
  if (da > 0.04 && db > 0.04) return [a, b];
  const t = da / (da - db);
  const mid = lerp(a, b, t);
  return da > 0 ? [a, mid] : [mid, b];
}

function ringContains(point: SheetPoint, ring: readonly SheetPoint[]) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const start = ring[previous];
    const end = ring[index];
    if ((start.y > point.y) === (end.y > point.y)) continue;
    const x = start.x + ((end.x - start.x) * (point.y - start.y)) / (end.y - start.y);
    if (point.x < x) inside = !inside;
  }
  return inside;
}

export type FurnitureProjection = {
  drawingType: "floor-plan" | "section";
  frame?: Frame | null;
  look?: Vec3 | null;
  solids?: readonly { outer: readonly SheetPoint[]; holes: readonly (readonly SheetPoint[])[] }[];
};

function occluded(point: SheetPoint, solids: FurnitureProjection["solids"]) {
  if (!solids?.length) return false;
  return solids.some((solid) => ringContains(point, solid.outer) && !solid.holes.some((hole) => ringContains(point, hole)));
}

export function parametricPaths(element: Placed, projection: FurnitureProjection | undefined): SheetPath[] | null {
  const family = familyOf(element);
  if (!family) return null;
  if ((projection?.drawingType ?? "floor-plan") !== "floor-plan") return [];
  const parameters = parametersOf(element) ?? defaultFurnitureParameters(family);
  const rings = planRings(family, parameters);
  if (element.space === "world" && element.world && projection?.frame) {
    const frame = projection.frame;
    return rings.flatMap((ring, index) => {
      const placed = ring.points.map((point) => projectToSheet(transform({ x: point.x, y: 0, z: point.y }, element.world!.yaw, element.world!), frame.origin, frame));
      const mid = placed.reduce((sum, point) => ({ x: sum.x + point.x / placed.length, y: sum.y + point.y / placed.length }), { x: 0, y: 0 });
      return occluded(mid, projection.solids) ? [] : [sheetPath(element, index, placed, ring.closed)];
    });
  }
  return rings.map((ring, index) => sheetPath(element, index, placeRing(ring.points, element), ring.closed));
}

function frameLook(frame: Frame, look?: Vec3 | null): Vec3 {
  if (look && lengthOf(look) > 0) return norm(look);
  return norm(cross(frame.right, frame.up));
}

export function sheetPose(frame: Frame, sheet: SheetPoint, elevation: number, depth: number, yaw: number, look?: Vec3 | null) {
  const vertical = Math.abs(frame.up.y) > 0.5;
  const axis = frameLook(frame, look);
  if (!vertical) {
    return {
      x: frame.origin.x + frame.right.x * sheet.x + frame.up.x * sheet.y,
      y: elevation,
      z: frame.origin.z + frame.right.z * sheet.x + frame.up.z * sheet.y,
      yaw,
    };
  }
  return {
    x: frame.origin.x + frame.right.x * sheet.x + frame.up.x * sheet.y + axis.x * depth,
    y: frame.origin.y + frame.right.y * sheet.x + frame.up.y * sheet.y + axis.y * depth,
    z: frame.origin.z + frame.right.z * sheet.x + frame.up.z * sheet.y + axis.z * depth,
    yaw,
  };
}

export function yawFromSheet(frame: Frame, rotation: number) {
  const radians = (rotation * Math.PI) / 180;
  const x = frame.right.x * Math.cos(radians) + frame.up.x * Math.sin(radians);
  const z = frame.right.z * Math.cos(radians) + frame.up.z * Math.sin(radians);
  return Math.atan2(z, x) * 180 / Math.PI;
}

export function shiftWorldElement<T extends Placed>(element: T, frame: Frame, look?: Vec3 | null): T {
  if (element.space !== "world" || !element.world) return element;
  const axis = frameLook(frame, look);
  const depth = (element.world.x - frame.origin.x) * axis.x + (element.world.y - frame.origin.y) * axis.y + (element.world.z - frame.origin.z) * axis.z;
  const vertical = Math.abs(frame.up.y) > 0.5;
  const moved = sheetPose(frame, { x: element.x, y: element.y }, element.world.y, vertical ? depth : 0, element.world.yaw, look);
  return { ...element, world: { x: moved.x, y: vertical ? moved.y : element.world.y, z: moved.z, yaw: element.world.yaw } };
}

export function furniturePreviewSvg(id: FurnitureFamily, parameters: FurnitureParameters) {
  const edges = planRings(id, parameters).map((ring) => ring.points);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of edges) for (const point of ring) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  if (!Number.isFinite(minX)) return "";
  const span = Math.max(maxX - minX, maxY - minY, 0.1);
  const scale = 64 / span;
  const ox = 40 - ((minX + maxX) / 2) * scale;
  const oy = 40 + ((minY + maxY) / 2) * scale;
  const paths = edges.map((ring) => {
    const d = ring.map((point, index) => `${index === 0 ? "M" : "L"}${(ox + point.x * scale).toFixed(2)} ${(oy - point.y * scale).toFixed(2)}`).join(" ") + (ring.length > 2 ? " Z" : "");
    return `<path d="${d}" fill="none" stroke="#c6c6c2" stroke-width="1.2"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" width="80" height="80">${paths}</svg>`;
}
