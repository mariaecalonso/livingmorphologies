import { existsSync, readFileSync } from "node:fs";
import { INTERPRETATION_STATIC_PREFIX, readTextOrStatic } from "@/lib/production-files";
import path from "node:path";
import type { Bounds, MorphElement, ZoneVolume } from "./types";

/** Matches the provisional ground-floor record: 0.45 ft thick, read only. */
const THICKNESS_FT = 0.45;
const FILE = path.join(process.cwd(), "data", "interpretation", "spaces-draft.json");

type Cell = { ix: number; iz: number; y: number };

type Draft = {
  contract?: string;
  status?: string;
  assemblyId?: string;
  elementKind?: string;
  cellFt?: number;
  selectedId?: string;
  proposals?: { id?: string; offsetFt?: number; cells?: Cell[] }[];
};

export type GroundSlabRead = { cellCount: number; elements: MorphElement[] };

function boundsOf(positions: Float32Array): Bounds {
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let index = 0; index < positions.length; index += 3) {
    bounds.minX = Math.min(bounds.minX, positions[index]);
    bounds.maxX = Math.max(bounds.maxX, positions[index]);
    bounds.minY = Math.min(bounds.minY, positions[index + 1]);
    bounds.maxY = Math.max(bounds.maxY, positions[index + 1]);
    bounds.minZ = Math.min(bounds.minZ, positions[index + 2]);
    bounds.maxZ = Math.max(bounds.maxZ, positions[index + 2]);
  }
  return bounds;
}

function inPolygon(x: number, z: number, points: { x: number; z: number }[]) {
  let inside = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const a = points[previous];
    const b = points[index];
    if ((a.z > z) === (b.z > z)) continue;
    if (x < a.x + ((b.x - a.x) * (z - a.z)) / (b.z - a.z)) inside = !inside;
  }
  return inside;
}

/** Cell count only. Does not build slab meshes. */
export function groundSlabCellCount() {
  return readDraft().cells.length;
}

function readDraft(): { cellFt: number; offsetFt: number; cells: Cell[] } {
  const parsed = JSON.parse(existsSync(FILE) ? readFileSync(FILE, "utf8") : readTextOrStatic(FILE, INTERPRETATION_STATIC_PREFIX)) as Draft;
  if (parsed.contract !== "interpretation-spaces-draft-v1" || parsed.status !== "provisional" || parsed.assemblyId !== "A07" || parsed.elementKind !== "continuous-ground-floor") {
    throw new Error("Slicing needs the provisional A07 ground slab record.");
  }
  if (parsed.cellFt !== 2) throw new Error("The provisional ground slab is not on the 2 ft cell.");
  const proposal = parsed.proposals?.find((item) => item.id === parsed.selectedId) ?? parsed.proposals?.[0];
  if (!proposal?.cells?.length || typeof proposal.offsetFt !== "number") throw new Error("The provisional ground slab has no cells.");
  return { cellFt: parsed.cellFt, offsetFt: proposal.offsetFt, cells: proposal.cells };
}

function shell(cells: Cell[], cellFt: number, offsetFt: number): { positions: Float32Array; indices: Uint32Array } {
  const positions: number[] = [];
  const indices: number[] = [];
  const edges = new Map<string, { ax: number; az: number; bx: number; bz: number; count: number }>();
  const addEdge = (ax: number, az: number, bx: number, bz: number) => {
    const forward = ax < bx || (ax === bx && az < bz);
    const key = forward ? `${ax}:${az}:${bx}:${bz}` : `${bx}:${bz}:${ax}:${az}`;
    const found = edges.get(key);
    if (found) found.count += 1;
    else edges.set(key, { ax: forward ? ax : bx, az: forward ? az : bz, bx: forward ? bx : ax, bz: forward ? bz : az, count: 1 });
  };
  const addQuad = (a: number[], b: number[], c: number[], d: number[]) => {
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (const cell of cells) {
    const x0 = cell.ix * cellFt;
    const x1 = x0 + cellFt;
    const z0 = cell.iz * cellFt;
    const z1 = z0 + cellFt;
    const y0 = cell.y + offsetFt;
    const y1 = y0 + THICKNESS_FT;
    addQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    addQuad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]);
    addEdge(x0, z0, x1, z0);
    addEdge(x1, z0, x1, z1);
    addEdge(x1, z1, x0, z1);
    addEdge(x0, z1, x0, z0);
  }
  for (const edge of edges.values()) {
    if (edge.count !== 1) continue;
    const y0 = cells[0].y + offsetFt;
    const y1 = y0 + THICKNESS_FT;
    addQuad([edge.ax, y0, edge.az], [edge.bx, y0, edge.bz], [edge.bx, y1, edge.bz], [edge.ax, y1, edge.az]);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/**
 * The stored provisional slab, split by zone so a room or chunk can select its own piece.
 * Cells outside every zone stay one unassigned piece. The draft file is not written.
 */
export function readGroundSlab(zones: ZoneVolume[]): GroundSlabRead {
  const draft = readDraft();
  const groups = new Map<string, Cell[]>();
  for (const cell of draft.cells) {
    const x = (cell.ix + 0.5) * draft.cellFt;
    const z = (cell.iz + 0.5) * draft.cellFt;
    const y0 = cell.y + draft.offsetFt;
    const y1 = y0 + THICKNESS_FT;
    const owners = zones.filter((zone) => y1 >= zone.baseFt && y0 <= zone.baseFt + zone.heightFt && zone.points.length >= 3 && inPolygon(x, z, zone.points));
    const keys = owners.length ? owners.map((zone) => zone.id) : ["unassigned"];
    for (const key of keys) {
      const list = groups.get(key);
      if (list) list.push(cell);
      else groups.set(key, [cell]);
    }
  }
  const elements = [...groups.entries()].map(([zoneId, cells]) => {
    const mesh = shell(cells, draft.cellFt, draft.offsetFt);
    return {
      id: `ground-slab:${zoneId}`,
      zoneId,
      programLabel: `ground slab ${zoneId}`,
      solidKind: "ground-slab" as const,
      positions: mesh.positions,
      indices: mesh.indices,
      bounds: boundsOf(mesh.positions),
      plan: { cellFt: draft.cellFt, y0: cells[0].y + draft.offsetFt, y1: cells[0].y + draft.offsetFt + THICKNESS_FT, cells: cells.map((cell) => ({ ix: cell.ix, iz: cell.iz })) },
    };
  });
  return { cellCount: draft.cells.length, elements };
}

const STEPS = [
  { dx: 1, dz: 0 },
  { dx: 0, dz: 1 },
  { dx: -1, dz: 0 },
  { dx: 0, dz: -1 },
];

/**
 * Boundary rings of a cell set. Outer rings run counter-clockwise and holes clockwise,
 * in site feet. Shared edges between occupied cells cancel.
 */
export function tracePlanRings(cells: readonly { ix: number; iz: number }[], cellFt: number): { x: number; z: number }[][] {
  const occupied = new Set(cells.map((cell) => `${cell.ix}:${cell.iz}`));
  const edges: { x: number; z: number; dir: number }[] = [];
  for (const cell of cells) {
    if (!occupied.has(`${cell.ix}:${cell.iz - 1}`)) edges.push({ x: cell.ix, z: cell.iz, dir: 0 });
    if (!occupied.has(`${cell.ix + 1}:${cell.iz}`)) edges.push({ x: cell.ix + 1, z: cell.iz, dir: 1 });
    if (!occupied.has(`${cell.ix}:${cell.iz + 1}`)) edges.push({ x: cell.ix + 1, z: cell.iz + 1, dir: 2 });
    if (!occupied.has(`${cell.ix - 1}:${cell.iz}`)) edges.push({ x: cell.ix, z: cell.iz + 1, dir: 3 });
  }
  const from = new Map<string, number[]>();
  edges.forEach((edge, index) => {
    const key = `${edge.x}:${edge.z}`;
    const list = from.get(key);
    if (list) list.push(index);
    else from.set(key, [index]);
  });
  const used = new Set<number>();
  const rings: { x: number; z: number }[][] = [];
  for (let start = 0; start < edges.length; start += 1) {
    if (used.has(start)) continue;
    const ring: { x: number; z: number }[] = [];
    let current = start;
    let guard = 0;
    while (!used.has(current) && guard <= edges.length) {
      guard += 1;
      used.add(current);
      const edge = edges[current];
      ring.push({ x: edge.x * cellFt, z: edge.z * cellFt });
      const step = STEPS[edge.dir];
      const nextX = edge.x + step.dx;
      const nextZ = edge.z + step.dz;
      const choices = (from.get(`${nextX}:${nextZ}`) ?? []).filter((index) => !used.has(index));
      if (choices.length === 0) break;
      choices.sort((left, right) => ((edges[right].dir - edge.dir + 4) % 4) - ((edges[left].dir - edge.dir + 4) % 4));
      current = choices[0];
    }
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}
