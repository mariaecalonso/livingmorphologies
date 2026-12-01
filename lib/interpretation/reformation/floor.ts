import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { openSkyZones, pointInsideRing, zoneEnvelope } from "@/lib/interpretation/pipeline/constraint-geometry";
import type { IsoMesh } from "@/lib/scan/isomesh";
import type { FaceFrame } from "@/lib/skill4/contract";
import { sectionLoops, type SectionLoop } from "@/lib/slicing/profile";
import { signedDistance, type OccupancyGrid } from "./volume";

const INF = 1e20;

export type FloorReport = {
  footprintArea: number;
  extensionMax: number;
  extensionArea: number;
  courtyardRemoved: number;
  zoneTrimRemoved: number;
  zoneIds: string[];
  courtIds: string[];
};

export type ChunkFloor = {
  originX: number;
  originZ: number;
  voxel: number;
  nx: number;
  nz: number;
  /** Finished footprint after the courtyard cut and the zone trim. */
  mask: Uint8Array;
  /** Positive inside the finished footprint, in feet. */
  distance: Float32Array;
  report: FloorReport;
};

type Ring = { x: number; z: number }[];

function edt1d(source: Float32Array, length: number, target: Float32Array, vertices: Int32Array, crossings: Float64Array) {
  let k = 0;
  vertices[0] = 0;
  crossings[0] = -Infinity;
  crossings[1] = Infinity;
  for (let q = 1; q < length; q += 1) {
    let s = separation(source, q, vertices[k]);
    while (k > 0 && s <= crossings[k]) {
      k -= 1;
      s = separation(source, q, vertices[k]);
    }
    k += 1;
    vertices[k] = q;
    crossings[k] = s;
    crossings[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < length; q += 1) {
    while (crossings[k + 1] < q) k += 1;
    const span = q - vertices[k];
    target[q] = span * span + source[vertices[k]];
  }
}

function separation(source: Float32Array, q: number, vertex: number) {
  const left = source[q];
  const right = source[vertex];
  if (!Number.isFinite(left) && !Number.isFinite(right)) return Infinity;
  if (!Number.isFinite(left)) return Infinity;
  if (!Number.isFinite(right)) return -Infinity;
  return ((left + q * q) - (right + vertex * vertex)) / (2 * q - 2 * vertex);
}

function edt2(field: Float32Array, nx: number, nz: number) {
  const span = Math.max(nx, nz);
  const line = new Float32Array(span);
  const next = new Float32Array(span);
  const vertices = new Int32Array(span);
  const crossings = new Float64Array(span + 1);
  for (let z = 0; z < nz; z += 1) {
    const base = nx * z;
    line.set(field.subarray(base, base + nx));
    edt1d(line, nx, next, vertices, crossings);
    field.set(next.subarray(0, nx), base);
  }
  for (let x = 0; x < nx; x += 1) {
    for (let z = 0; z < nz; z += 1) line[z] = field[x + nx * z];
    edt1d(line, nz, next, vertices, crossings);
    for (let z = 0; z < nz; z += 1) field[x + nx * z] = next[z];
  }
}

function signedDistance2(mask: Uint8Array, nx: number, nz: number, voxel: number) {
  const count = mask.length;
  const toOutside = new Float32Array(count);
  const toInside = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    toOutside[index] = mask[index] ? INF : 0;
    toInside[index] = mask[index] ? 0 : INF;
  }
  edt2(toOutside, nx, nz);
  edt2(toInside, nx, nz);
  const field = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    const feet = voxel * (mask[index] ? Math.sqrt(toOutside[index]) : -Math.sqrt(toInside[index]));
    field[index] = feet - (mask[index] ? 0.5 * voxel : -0.5 * voxel);
  }
  return field;
}

function closeMask(mask: Uint8Array, nx: number, nz: number, voxel: number, radius: number) {
  let field = signedDistance2(mask, nx, nz, voxel);
  const grown = new Uint8Array(mask.length);
  for (let index = 0; index < mask.length; index += 1) if (field[index] >= -radius) grown[index] = 1;
  field = signedDistance2(grown, nx, nz, voxel);
  const closed = new Uint8Array(mask.length);
  for (let index = 0; index < mask.length; index += 1) if (field[index] >= radius) closed[index] = 1;
  return closed;
}

function insideAny(rings: Ring[], x: number, z: number) {
  return rings.some((ring) => pointInsideRing(ring, x, z));
}

/** Zone polygons for several rooms. Shared zones are kept once. */
export function floorRegionsFor(roomIds: readonly string[]) {
  const file = path.join(process.cwd(), "data", "interpretation", "room-locations.json");
  const body = JSON.parse(readFileSync(file, "utf8")) as { rooms?: { roomId?: string; zoneIds?: string[] }[] };
  const zoneIds: string[] = [];
  for (const roomId of roomIds) {
    const room = body.rooms?.find((item) => item.roomId === roomId);
    if (!room?.zoneIds?.length) throw new Error(`${roomId} has no zone list in room-locations.json.`);
    for (const zoneId of room.zoneIds) if (!zoneIds.includes(zoneId)) zoneIds.push(zoneId);
  }
  const zones = zoneIds.map((zoneId) => {
    const envelope = zoneEnvelope(zoneId);
    if (!envelope || envelope.polygon.length < 3) throw new Error(`${zoneId} has no zone polygon.`);
    return envelope.polygon;
  });
  return { zones, courts: [] as Ring[], zoneIds, courtIds: [] as string[] };
}

/** Lobby-room zone polygons, and the courtyard zones the floor draft keeps open to the sky. */
export function floorRegions(roomId: string) {
  const file = path.join(process.cwd(), "data", "interpretation", "room-locations.json");
  const body = JSON.parse(readFileSync(file, "utf8")) as { rooms?: { roomId?: string; zoneIds?: string[] }[] };
  const room = body.rooms?.find((item) => item.roomId === roomId);
  if (!room?.zoneIds?.length) throw new Error(`${roomId} has no zone list in room-locations.json.`);
  const zones = room.zoneIds.map((zoneId) => {
    const envelope = zoneEnvelope(zoneId);
    if (!envelope || envelope.polygon.length < 3) throw new Error(`${zoneId} has no zone polygon.`);
    return envelope.polygon;
  });
  const courts = openSkyZones();
  return {
    zones,
    courts: courts.map((zone) => zone.polygon),
    zoneIds: [...room.zoneIds],
    courtIds: courts.map((zone) => zone.zoneId),
  };
}

function stamp(target: Uint8Array, originX: number, originZ: number, nx: number, voxel: number, grid: OccupancyGrid) {
  const { nx: gx, ny, nz, cells, originX: gx0, originZ: gz0, voxel: gv } = grid;
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < gx; x += 1) {
      let solid = false;
      for (let y = 0; y < ny; y += 1) {
        if (cells[x + gx * (y + ny * z)]) {
          solid = true;
          break;
        }
      }
      if (!solid) continue;
      const ix = Math.round((gx0 + (x + 0.5) * gv - originX) / voxel - 0.5);
      const iz = Math.round((gz0 + (z + 0.5) * gv - originZ) / voxel - 0.5);
      if (ix < 0 || iz < 0 || ix >= nx || iz >= target.length / nx) continue;
      target[ix + nx * iz] = 1;
    }
  }
}

/** One plan for every component: union of solid columns, closed, then courtyard and zone cuts. */
export function buildChunkFloor(grids: readonly OccupancyGrid[], radius: number, zones: Ring[], courts: Ring[], zoneIds: string[], courtIds: string[]): ChunkFloor {
  if (zones.length === 0) throw new Error("The floor has no lobby zone polygons to trim to.");
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const grid of grids) {
    const { nx, ny, nz, cells, originX, originZ, voxel } = grid;
    for (let z = 0; z < nz; z += 1) {
      for (let x = 0; x < nx; x += 1) {
        let solid = false;
        for (let y = 0; y < ny; y += 1) {
          if (cells[x + nx * (y + ny * z)]) {
            solid = true;
            break;
          }
        }
        if (!solid) continue;
        minX = Math.min(minX, originX + x * voxel);
        minZ = Math.min(minZ, originZ + z * voxel);
        maxX = Math.max(maxX, originX + (x + 1) * voxel);
        maxZ = Math.max(maxZ, originZ + (z + 1) * voxel);
      }
    }
  }
  if (!Number.isFinite(minX)) throw new Error("The chunk has no solid columns to floor.");
  const voxel = grids[0]?.voxel ?? 0.5;
  const margin = radius + voxel * 2;
  const originX = Math.floor((minX - margin) / voxel) * voxel;
  const originZ = Math.floor((minZ - margin) / voxel) * voxel;
  const nx = Math.max(1, Math.round((Math.ceil((maxX + margin) / voxel) * voxel - originX) / voxel));
  const nz = Math.max(1, Math.round((Math.ceil((maxZ + margin) / voxel) * voxel - originZ) / voxel));
  const original = new Uint8Array(nx * nz);
  for (const grid of grids) stamp(original, originX, originZ, nx, voxel, grid);
  const closed = closeMask(original, nx, nz, voxel, radius);
  const finished = new Uint8Array(closed.length);
  let footprintCells = 0;
  let extensionCells = 0;
  let extensionMax = 0;
  let courtyardCells = 0;
  let zoneCells = 0;
  const outside = new Float32Array(original.length);
  for (let index = 0; index < original.length; index += 1) outside[index] = original[index] ? 0 : INF;
  edt2(outside, nx, nz);
  for (let z = 0; z < nz; z += 1) {
    const worldZ = originZ + (z + 0.5) * voxel;
    for (let x = 0; x < nx; x += 1) {
      const index = x + nx * z;
      if (!closed[index]) continue;
      const worldX = originX + (x + 0.5) * voxel;
      if (insideAny(courts, worldX, worldZ)) {
        courtyardCells += 1;
        continue;
      }
      if (!insideAny(zones, worldX, worldZ)) {
        zoneCells += 1;
        continue;
      }
      finished[index] = 1;
      footprintCells += 1;
      if (!original[index]) {
        extensionCells += 1;
        extensionMax = Math.max(extensionMax, Math.sqrt(outside[index]) * voxel);
      }
    }
  }
  const cell = voxel * voxel;
  return {
    originX,
    originZ,
    voxel,
    nx,
    nz,
    mask: finished,
    distance: signedDistance2(finished, nx, nz, voxel),
    report: {
      footprintArea: footprintCells * cell,
      extensionMax,
      extensionArea: extensionCells * cell,
      courtyardRemoved: courtyardCells * cell,
      zoneTrimRemoved: zoneCells * cell,
      zoneIds,
      courtIds,
    },
  };
}

function stampRing(mask: Uint8Array, originX: number, originZ: number, nx: number, nz: number, voxel: number, ring: Ring) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const point of ring) {
    minX = Math.min(minX, point.x);
    minZ = Math.min(minZ, point.z);
    maxX = Math.max(maxX, point.x);
    maxZ = Math.max(maxZ, point.z);
  }
  const x0 = Math.max(0, Math.floor((minX - originX) / voxel));
  const x1 = Math.min(nx - 1, Math.ceil((maxX - originX) / voxel));
  const z0 = Math.max(0, Math.floor((minZ - originZ) / voxel));
  const z1 = Math.min(nz - 1, Math.ceil((maxZ - originZ) / voxel));
  for (let z = z0; z <= z1; z += 1) {
    const worldZ = originZ + (z + 0.5) * voxel;
    for (let x = x0; x <= x1; x += 1) {
      if (pointInsideRing(ring, originX + (x + 0.5) * voxel, worldZ)) mask[x + nx * z] = 1;
    }
  }
}

/** Union of zone polygons and cluster plans, closed so seams between zones fill in. */
export function buildUnionFloor(grids: readonly OccupancyGrid[], rings: Ring[], radius: number, zoneIds: string[]): ChunkFloor {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const ring of rings) {
    for (const point of ring) {
      minX = Math.min(minX, point.x);
      minZ = Math.min(minZ, point.z);
      maxX = Math.max(maxX, point.x);
      maxZ = Math.max(maxZ, point.z);
    }
  }
  for (const grid of grids) {
    const { nx, ny, nz, cells, originX, originZ, voxel } = grid;
    for (let z = 0; z < nz; z += 1) {
      for (let x = 0; x < nx; x += 1) {
        let solid = false;
        for (let y = 0; y < ny; y += 1) {
          if (cells[x + nx * (y + ny * z)]) {
            solid = true;
            break;
          }
        }
        if (!solid) continue;
        minX = Math.min(minX, originX + x * voxel);
        minZ = Math.min(minZ, originZ + z * voxel);
        maxX = Math.max(maxX, originX + (x + 1) * voxel);
        maxZ = Math.max(maxZ, originZ + (z + 1) * voxel);
      }
    }
  }
  if (!Number.isFinite(minX)) throw new Error("The chunk has no zones or solids to floor.");
  const voxel = grids[0]?.voxel ?? 0.5;
  const margin = radius + voxel * 2;
  const originX = Math.floor((minX - margin) / voxel) * voxel;
  const originZ = Math.floor((minZ - margin) / voxel) * voxel;
  const nx = Math.max(1, Math.round((Math.ceil((maxX + margin) / voxel) * voxel - originX) / voxel));
  const nz = Math.max(1, Math.round((Math.ceil((maxZ + margin) / voxel) * voxel - originZ) / voxel));
  const original = new Uint8Array(nx * nz);
  for (const ring of rings) stampRing(original, originX, originZ, nx, nz, voxel, ring);
  for (const grid of grids) stamp(original, originX, originZ, nx, voxel, grid);
  const finished = closeMask(original, nx, nz, voxel, radius);
  let footprintCells = 0;
  for (let index = 0; index < finished.length; index += 1) footprintCells += finished[index];
  const cell = voxel * voxel;
  return {
    originX,
    originZ,
    voxel,
    nx,
    nz,
    mask: finished,
    distance: signedDistance2(finished, nx, nz, voxel),
    report: {
      footprintArea: footprintCells * cell,
      extensionMax: 0,
      extensionArea: 0,
      courtyardRemoved: 0,
      zoneTrimRemoved: 0,
      zoneIds,
      courtIds: [],
    },
  };
}

export type WallPlan = {
  label: string;
  originX: number;
  originZ: number;
  voxel: number;
  nx: number;
  nz: number;
  cells: Uint8Array;
};

export type WideGap = { width: number; x: number; z: number; area: number };

/** Open floor farther than half the width from every wall plan. */
export function wideGaps(floor: ChunkFloor, plans: readonly WallPlan[], minWidth: number): WideGap[] {
  const wall = new Uint8Array(floor.mask.length);
  for (const plan of plans) {
    for (let z = 0; z < plan.nz; z += 1) {
      for (let x = 0; x < plan.nx; x += 1) {
        if (!plan.cells[x + plan.nx * z]) continue;
        const ix = Math.round((plan.originX + (x + 0.5) * plan.voxel - floor.originX) / floor.voxel - 0.5);
        const iz = Math.round((plan.originZ + (z + 0.5) * plan.voxel - floor.originZ) / floor.voxel - 0.5);
        if (ix < 0 || iz < 0 || ix >= floor.nx || iz >= floor.nz) continue;
        wall[ix + floor.nx * iz] = 1;
      }
    }
  }
  const field = new Float32Array(wall.length);
  for (let index = 0; index < wall.length; index += 1) field[index] = wall[index] ? 0 : INF;
  edt2(field, floor.nx, floor.nz);
  const limit = (minWidth / 2 / floor.voxel) ** 2;
  const open = new Uint8Array(wall.length);
  for (let index = 0; index < wall.length; index += 1) {
    if (floor.mask[index] && !wall[index] && field[index] > limit && field[index] < INF) open[index] = 1;
  }
  const seen = new Uint8Array(open.length);
  const gaps: WideGap[] = [];
  const { nx, nz, originX, originZ, voxel } = floor;
  for (let start = 0; start < open.length; start += 1) {
    if (!open[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let count = 0;
    let best = start;
    let bestD = field[start];
    while (stack.length > 0) {
      const index = stack.pop()!;
      count += 1;
      if (field[index] > bestD) {
        bestD = field[index];
        best = index;
      }
      const x = index % nx;
      const z = Math.floor(index / nx);
      const neighbors = [x > 0 ? index - 1 : -1, x + 1 < nx ? index + 1 : -1, z > 0 ? index - nx : -1, z + 1 < nz ? index + nx : -1];
      for (const next of neighbors) {
        if (next < 0 || !open[next] || seen[next]) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    const bx = best % nx;
    const bz = Math.floor(best / nx);
    gaps.push({
      width: 2 * Math.sqrt(bestD) * voxel,
      x: originX + (bx + 0.5) * voxel,
      z: originZ + (bz + 0.5) * voxel,
      area: count * voxel * voxel,
    });
  }
  return gaps.sort((a, b) => b.width - a.width);
}

function verticalDistance(y: number, thickness: number) {
  if (y > 0) return -y;
  if (y < -thickness) return y + thickness;
  return Math.min(y + thickness, -y);
}

function planDistance(floor: ChunkFloor, x: number, z: number) {
  const ix = Math.round((x - floor.originX) / floor.voxel - 0.5);
  const iz = Math.round((z - floor.originZ) / floor.voxel - 0.5);
  if (ix < 0 || iz < 0 || ix >= floor.nx || iz >= floor.nz) return -floor.voxel * 4;
  return floor.distance[ix + floor.nx * iz];
}

/** The part of the shared slab that falls inside this component grid. */
export function slabField(grid: OccupancyGrid, floor: ChunkFloor, thickness: number) {
  const { nx, ny, nz, originX, originY, originZ, voxel } = grid;
  const field = new Float32Array(grid.cells.length);
  for (let z = 0; z < nz; z += 1) {
    const worldZ = originZ + (z + 0.5) * voxel;
    for (let y = 0; y < ny; y += 1) {
      const vertical = verticalDistance(originY + (y + 0.5) * voxel, thickness);
      const base = nx * (y + ny * z);
      for (let x = 0; x < nx; x += 1) {
        field[base + x] = Math.min(planDistance(floor, originX + (x + 0.5) * voxel, worldZ), vertical);
      }
    }
  }
  return field;
}

type Outline = [number, number];

function outlineRings(floor: ChunkFloor): Outline[][] {
  const { mask, originX, originZ, voxel, nx, nz } = floor;
  const on = (x: number, z: number) => x >= 0 && z >= 0 && x < nx && z < nz && mask[x + nx * z] === 1;
  const corner = (x: number, z: number): Outline => [originX + x * voxel, originZ + z * voxel];
  const segments: [Outline, Outline][] = [];
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      if (!on(x, z)) continue;
      if (!on(x, z - 1)) segments.push([corner(x, z), corner(x + 1, z)]);
      if (!on(x + 1, z)) segments.push([corner(x + 1, z), corner(x + 1, z + 1)]);
      if (!on(x, z + 1)) segments.push([corner(x + 1, z + 1), corner(x, z + 1)]);
      if (!on(x - 1, z)) segments.push([corner(x, z + 1), corner(x, z)]);
    }
  }
  const key = (point: Outline) => `${point[0].toFixed(3)}:${point[1].toFixed(3)}`;
  const links = new Map<string, Outline[]>();
  for (const [from, to] of segments) {
    const list = links.get(key(from));
    if (list) list.push(to);
    else links.set(key(from), [to]);
  }
  const used = new Set<string>();
  const edgeKey = (from: Outline, to: Outline) => `${key(from)}>${key(to)}`;
  const turn = (incoming: Outline, at: Outline, candidate: Outline) => {
    const ix = at[0] - incoming[0];
    const iz = at[1] - incoming[1];
    const ox = candidate[0] - at[0];
    const oz = candidate[1] - at[1];
    return Math.atan2(ix * oz - iz * ox, ix * ox + iz * oz);
  };
  const rings: Outline[][] = [];
  for (const [from, to] of segments) {
    if (used.has(edgeKey(from, to))) continue;
    const ring: Outline[] = [from];
    let previous = from;
    let current = to;
    used.add(edgeKey(from, to));
    let closed = false;
    for (let guard = 0; guard < segments.length + 2; guard += 1) {
      ring.push(current);
      if (key(current) === key(from)) {
        closed = true;
        break;
      }
      const options = (links.get(key(current)) ?? []).filter((point) => !used.has(edgeKey(current, point)));
      if (options.length === 0) break;
      const step = options.reduce((best, point) => turn(previous, current, point) < turn(previous, current, best) ? point : best);
      used.add(edgeKey(current, step));
      previous = current;
      current = step;
    }
    if (closed && ring.length > 3) {
      ring.pop();
      rings.push(ring);
    }
  }
  return rings.filter((ring) => Math.abs(signedArea(ring)) > voxel * voxel);
}

function signedArea(ring: Outline[]) {
  let area = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const next = ring[(index + 1) % ring.length];
    area += ring[index][0] * next[1] - next[0] * ring[index][1];
  }
  return area / 2;
}

export type FloorPlate = {
  mesh: IsoMesh;
  faces: number;
  tolerance: number;
  rings: Outline[][];
  pieces: number;
  area: number;
};

/** Smooth plan outline, extruded from −thickness to y = 0. */
export async function extrudeFloor(floor: ChunkFloor, thickness: number, tolerance = 0.25, outline?: { cornerRadius?: number; minPieceArea?: number }): Promise<FloorPlate> {
  const traced = outlineRings(floor);
  if (traced.length === 0) throw new Error("The floor outline has no rings.");
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const { CrossSection } = wasm;
  const source = new CrossSection(traced, "Positive");
  let shape = source.simplify(tolerance);
  let used = tolerance;
  const cornerRadius = outline?.cornerRadius ?? 0;
  if (cornerRadius > 0) {
    const grown = shape.offset(cornerRadius, "Round", 2, 36);
    const rounded = grown.offset(-cornerRadius, "Round", 2, 36);
    grown.delete();
    const cleaned = rounded.simplify(tolerance);
    rounded.delete();
    shape.delete();
    shape = cleaned;
  }
  let pieces = 1;
  const minPieceArea = outline?.minPieceArea ?? 0;
  if (minPieceArea > 0) {
    const parts = shape.decompose();
    const kept = parts.filter((part) => part.area() >= minPieceArea);
    for (const part of parts) if (!kept.includes(part)) part.delete();
    if (kept.length === 0) throw new Error("Every floor piece is under the area minimum.");
    pieces = kept.length;
    let acc = kept[0];
    for (let index = 1; index < kept.length; index += 1) {
      const next = acc.add(kept[index]);
      if (next !== acc) acc.delete();
      if (next !== kept[index]) kept[index].delete();
      acc = next;
    }
    if (acc !== shape) shape.delete();
    shape = acc;
  }
  const area = shape.area();
  const lift = [
    1, 0, 0, 0,
    0, 0, 1, 0,
    0, 1, 0, 0,
    0, -thickness, 0, 1,
  ];
  const meshOf = (section: { extrude: (height: number) => { transform: (matrix: number[]) => { getMesh: () => { numProp?: number; vertProperties: Float32Array; triVerts: Uint32Array }; delete: () => void } }; toPolygons: () => Outline[][] }) => {
    const band = section.extrude(thickness).transform(lift);
    const raw = band.getMesh();
    const stride = raw.numProp || 3;
    const count = raw.vertProperties.length / stride;
    const positions = new Float32Array(count * 3);
    for (let index = 0; index < count; index += 1) {
      positions[index * 3] = raw.vertProperties[index * stride];
      positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
      positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
    }
    const indices = Uint32Array.from(raw.triVerts);
    const rings = section.toPolygons();
    band.delete();
    return { positions, indices, rings, faces: indices.length / 3 };
  };
  let built = meshOf(shape);
  while (built.faces > 20_000 && used < 4 && cornerRadius <= 0 && minPieceArea <= 0) {
    used = Math.round((used + 0.25) * 100) / 100;
    shape.delete();
    shape = source.simplify(used);
    built = meshOf(shape);
  }
  shape.delete();
  source.delete();
  return {
    mesh: { positions: built.positions, normals: new Float32Array(built.positions.length), indices: built.indices, triangles: built.faces },
    faces: built.faces,
    tolerance: used,
    rings: built.rings,
    pieces,
    area,
  };
}

function evenOdd(rings: readonly { x: number; z: number }[][], x: number, z: number) {
  let inside = false;
  for (const ring of rings) {
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
      const current = ring[index];
      const prior = ring[previous];
      if ((current.z > z) !== (prior.z > z) && x < ((prior.x - current.x) * (z - current.z)) / (prior.z - current.z + 1e-12) + current.x) inside = !inside;
    }
  }
  return inside;
}

function pointRings(rings: Outline[][]) {
  return rings.map((ring) => ring.map(([x, z]) => ({ x, z })));
}

/** Distance field of an outline that was already simplified and rounded. */
export function floorFromOutline(rings: Outline[][], voxel = 0.5): ChunkFloor {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const ring of rings) for (const [x, z] of ring) {
    minX = Math.min(minX, x);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxZ = Math.max(maxZ, z);
  }
  const originX = Math.floor((minX - 2) / voxel) * voxel;
  const originZ = Math.floor((minZ - 2) / voxel) * voxel;
  const nx = Math.max(1, Math.ceil((maxX + 2 - originX) / voxel));
  const nz = Math.max(1, Math.ceil((maxZ + 2 - originZ) / voxel));
  const mask = new Uint8Array(nx * nz);
  const polygon = rings.map((ring) => ring.map(([x, z]) => ({ x, z })));
  for (let z = 0; z < nz; z += 1) {
    const worldZ = originZ + (z + 0.5) * voxel;
    for (let x = 0; x < nx; x += 1) {
      if (evenOdd(polygon, originX + (x + 0.5) * voxel, worldZ)) mask[x + nx * z] = 1;
    }
  }
  let area = 0;
  for (let index = 0; index < mask.length; index += 1) area += mask[index];
  return {
    originX,
    originZ,
    voxel,
    nx,
    nz,
    mask,
    distance: signedDistance2(mask, nx, nz, voxel),
    report: { footprintArea: area * voxel * voxel, extensionMax: 0, extensionArea: 0, courtyardRemoved: 0, zoneTrimRemoved: 0, zoneIds: [], courtIds: [] },
  };
}

/** Extrudes finished outline rings. The top of the slab is y = 0. */
export async function extrudeRings(rings: Outline[][], thickness: number): Promise<FloorPlate> {
  if (rings.length === 0) throw new Error("The floor outline has no rings.");
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const shape = new wasm.CrossSection(rings, "Positive");
  const area = shape.area();
  const parts = shape.decompose();
  const pieces = parts.length;
  for (const part of parts) part.delete();
  const lift = [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, -thickness, 0, 1];
  const band = shape.extrude(thickness).transform(lift);
  const raw = band.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = raw.vertProperties[index * stride];
    positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
    positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
  }
  const indices = Uint32Array.from(raw.triVerts);
  const polygons = shape.toPolygons();
  band.delete();
  shape.delete();
  const faces = indices.length / 3;
  return {
    mesh: { positions, normals: new Float32Array(positions.length), indices, triangles: faces },
    faces,
    tolerance: 0,
    rings: polygons,
    pieces,
    area,
  };
}

export function clustersUnderFloor(meshes: readonly { id: string; positions: Float32Array }[], rings: Outline[][]) {
  const loops = pointRings(rings);
  const on: string[] = [];
  const off: string[] = [];
  for (const mesh of meshes) {
    let covered = false;
    for (let index = 0; index < mesh.positions.length; index += 3) {
      if (evenOdd(loops, mesh.positions[index], mesh.positions[index + 2])) {
        covered = true;
        break;
      }
    }
    (covered ? on : off).push(mesh.id);
  }
  return { on, off };
}

function voidCacheFile() {
  const named = path.join(process.cwd(), "data", "skill5", ".void-cache", "098f48dc5827c19f42f836eccc256976d0cd0564.json");
  if (existsSync(named)) return named;
  const directory = path.join(process.cwd(), "data", "skill5", ".void-cache");
  const found = readdirSync(directory).find((name) => name.endsWith(".json"));
  if (!found) throw new Error("No stored void mesh is available.");
  return path.join(directory, found);
}

function segmentDistance(x: number, z: number, loops: SectionLoop[]) {
  let best = Infinity;
  for (const loop of loops) {
    const points = loop.points;
    for (let index = 0; index < points.length; index += 1) {
      const next = points[loop.closed ? (index + 1) % points.length : Math.min(points.length - 1, index + 1)];
      if (!loop.closed && index === points.length - 1) break;
      const dx = next.x - points[index].x;
      const dz = next.z - points[index].z;
      const length = dx * dx + dz * dz || 1;
      const t = Math.min(1, Math.max(0, ((x - points[index].x) * dx + (z - points[index].z) * dz) / length));
      best = Math.min(best, Math.hypot(x - points[index].x - dx * t, z - points[index].z - dz * t));
    }
  }
  return best;
}

/** Horizontal void section at y = 1. The floor is not clipped. */
export function floorOutsideVoid(rings: Outline[][], sample: number) {
  const file = voidCacheFile();
  const body = JSON.parse(readFileSync(file, "utf8")) as { voidMesh?: { positions?: string; indices?: string } };
  if (!body.voidMesh?.positions || !body.voidMesh.indices) throw new Error("The stored void mesh has no triangles.");
  const unpack = (value: string, bytes: number) => {
    const binary = Buffer.from(value, "base64");
    const copy = new Uint8Array(binary.byteLength);
    copy.set(binary);
    return bytes === 4 ? new Float32Array(copy.buffer) : new Uint32Array(copy.buffer);
  };
  const positions = unpack(body.voidMesh.positions, 4) as Float32Array;
  const indices = unpack(body.voidMesh.indices, 2) as Uint32Array;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  const frame: FaceFrame = {
    id: "T",
    origin: { x: 0, y: 1, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    u: { x: 1, y: 0, z: 0 },
    v: { x: 0, y: 0, z: 1 },
    extent: { u: 1, v: 1 },
  };
  const loops = sectionLoops({
    id: "placement-void",
    zoneId: "site",
    programLabel: "void",
    solidKind: "cluster",
    positions,
    indices,
    bounds: { minX, minY, minZ, maxX, maxY, maxZ },
  }, frame);
  const closed = loops.filter((loop) => loop.closed && loop.points.length > 2);
  const chains = closed.map((loop) => loop.points.map((point) => ({ x: point.x, z: point.z })));
  const plate = pointRings(rings);
  let minPlateX = Infinity;
  let minPlateZ = Infinity;
  let maxPlateX = -Infinity;
  let maxPlateZ = -Infinity;
  for (const ring of rings) {
    for (const [x, z] of ring) {
      minPlateX = Math.min(minPlateX, x);
      minPlateZ = Math.min(minPlateZ, z);
      maxPlateX = Math.max(maxPlateX, x);
      maxPlateZ = Math.max(maxPlateZ, z);
    }
  }
  let outside = 0;
  let outsideMax = 0;
  const cell = sample * sample;
  for (let z = minPlateZ; z <= maxPlateZ; z += sample) {
    for (let x = minPlateX; x <= maxPlateX; x += sample) {
      if (!evenOdd(plate, x, z)) continue;
      if (evenOdd(chains, x, z)) continue;
      outside += 1;
      outsideMax = Math.max(outsideMax, segmentDistance(x, z, closed));
    }
  }
  return {
    file: path.relative(process.cwd(), file),
    chains: closed.length,
    outsideArea: outside * cell,
    outsideMax,
  };
}

/** Copies solid downward so each wall base continues into the slab. */
export function extendFieldDown(field: Float32Array, grid: OccupancyGrid, feet: number) {
  const steps = Math.max(1, Math.round(feet / grid.voxel));
  const { nx, ny, nz } = grid;
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny - steps; y += 1) {
      const from = nx * (y + steps + ny * z);
      const to = nx * (y + ny * z);
      for (let x = 0; x < nx; x += 1) if (field[from + x] > field[to + x]) field[to + x] = field[from + x];
    }
  }
}

/**
 * Blend radius from the wall thickness at the base.
 * Thickness is twice the peak interior distance in the band just above the slab.
 */
export function baseBlendRadii(field: Float32Array, grid: OccupancyGrid, scale: number, minRadius: number, maxRadius: number) {
  const { nx, ny, nz, originY, voxel } = grid;
  const column = new Float32Array(nx * nz);
  const used: number[] = [];
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      let peak = 0;
      for (let y = 0; y < ny; y += 1) {
        const worldY = originY + (y + 0.5) * voxel;
        if (worldY < 0.4 || worldY > 4) continue;
        const value = field[x + nx * (y + ny * z)];
        if (value > peak) peak = value;
      }
      if (peak < 0.2) continue;
      const radius = Math.min(maxRadius, Math.max(minRadius, scale * peak * 2));
      column[x + nx * z] = radius;
      used.push(radius);
    }
  }
  const nearest = new Float32Array(column.length);
  const distance = new Float32Array(column.length);
  distance.fill(1e6);
  const queue: number[] = [];
  for (let index = 0; index < column.length; index += 1) if (column[index] > 0) {
    nearest[index] = column[index];
    distance[index] = 0;
    queue.push(index);
  }
  let head = 0;
  while (head < queue.length) {
    const index = queue[head];
    head += 1;
    if (distance[index] >= maxRadius) continue;
    const x = index % nx;
    const z = (index - x) / nx;
    const nextDistance = distance[index] + voxel;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ix = x + dx;
      const iz = z + dz;
      if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
      const next = ix + nx * iz;
      if (distance[next] <= nextDistance) continue;
      distance[next] = nextDistance;
      nearest[next] = nearest[index];
      queue.push(next);
    }
  }
  const radii = new Float32Array(field.length);
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const radius = nearest[x + nx * z];
      if (!(radius > 0)) continue;
      for (let y = 0; y < ny; y += 1) {
        const worldY = originY + (y + 0.5) * voxel;
        if (worldY < -2 || worldY > 6 + radius) continue;
        radii[x + nx * (y + ny * z)] = radius;
      }
    }
  }
  return { radii, used };
}

/**
 * Local fillet radius from the wall thickness at the base.
 * A column hits a cap when the scaled thickness falls outside the min and max.
 * The radius spreads only to r + 1 ft, so neighboring walls are not joined.
 */
export function junctionRadii(wall: Float32Array, grid: OccupancyGrid, scale: number, minRadius: number, maxRadius: number) {
  const { nx, ny, nz, originY, voxel } = grid;
  const columns = nx * nz;
  const radius = new Float32Array(columns);
  const thick = new Float32Array(columns);
  const isBase = new Uint8Array(columns);
  let capMin = 0;
  let capMax = 0;
  let baseColumns = 0;
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      let peak = 0;
      let base = false;
      for (let y = 0; y < ny; y += 1) {
        const worldY = originY + (y + 0.5) * voxel;
        const value = wall[x + nx * (y + ny * z)];
        if (worldY >= 0.4 && worldY <= 4 && value > peak) peak = value;
        if (worldY >= -0.25 && worldY <= 1.5 && value > 0) base = true;
      }
      if (peak < 0.2 || !base) continue;
      const index = x + nx * z;
      baseColumns += 1;
      isBase[index] = 1;
      thick[index] = peak;
      const raw = scale * peak * 2;
      if (raw < minRadius - 1e-6) capMin += 1;
      if (raw > maxRadius + 1e-6) capMax += 1;
    }
  }
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const index = x + nx * z;
      if (!isBase[index]) continue;
      let medial = true;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ix = x + dx;
        const iz = z + dz;
        if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
        const next = ix + nx * iz;
        if (isBase[next] && thick[next] > thick[index]) medial = false;
      }
      if (medial) radius[index] = Math.min(maxRadius, Math.max(minRadius, scale * thick[index] * 2));
    }
  }
  const nearest = new Float32Array(columns);
  const distance = new Float32Array(columns);
  distance.fill(1e9);
  const queue: number[] = [];
  for (let index = 0; index < columns; index += 1) if (radius[index] > 0) {
    nearest[index] = radius[index];
    distance[index] = 0;
    queue.push(index);
  }
  let head = 0;
  while (head < queue.length) {
    const index = queue[head];
    head += 1;
    const x = index % nx;
    const z = (index - x) / nx;
    const nextDistance = distance[index] + voxel;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ix = x + dx;
      const iz = z + dz;
      if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
      const next = ix + nx * iz;
      if (!isBase[next] || distance[next] <= nextDistance) continue;
      distance[next] = nextDistance;
      nearest[next] = nearest[index];
      queue.push(next);
    }
  }
  for (let index = 0; index < columns; index += 1) if (isBase[index] && nearest[index] > 0) distance[index] = 0;
  head = 0;
  queue.length = 0;
  for (let index = 0; index < columns; index += 1) if (nearest[index] > 0) queue.push(index);
  while (head < queue.length) {
    const index = queue[head];
    head += 1;
    const reach = nearest[index] + 1;
    if (distance[index] >= reach) continue;
    const x = index % nx;
    const z = (index - x) / nx;
    const nextDistance = distance[index] + voxel;
    if (nextDistance > reach) continue;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ix = x + dx;
      const iz = z + dz;
      if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
      const next = ix + nx * iz;
      if (distance[next] <= nextDistance) continue;
      distance[next] = nextDistance;
      nearest[next] = nearest[index];
      queue.push(next);
    }
  }
  return { nearest, capMin, capMax, baseColumns };
}

/**
 * Rolling-ball fillet: the closing of the wall and the slab by the local radius.
 * The close is written only inside that wall's r + 1 ft band, and only up to r + 1 ft,
 * so the shaft above the fillet and the floor beyond it stay as they are.
 */
export function filletJunction(wall: Float32Array, slab: Float32Array, grid: OccupancyGrid, scale: number, minRadius: number, maxRadius: number) {
  const { nx, ny, nz, originY, voxel } = grid;
  const radii = junctionRadii(wall, grid, scale, minRadius, maxRadius);
  const union = new Uint8Array(wall.length);
  for (let index = 0; index < wall.length; index += 1) if (wall[index] >= 0 || slab[index] >= 0) union[index] = 1;
  const unionField = signedDistance(union, nx, ny, nz, voxel);
  const dilated = new Uint8Array(wall.length);
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        const index = x + nx * (y + ny * z);
        const radius = radii.nearest[x + nx * z];
        dilated[index] = radius > 0 ? (unionField[index] + radius >= 0 ? 1 : 0) : union[index];
      }
    }
  }
  const dilatedField = signedDistance(dilated, nx, ny, nz, voxel);
  const closed = new Uint8Array(wall.length);
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        const index = x + nx * (y + ny * z);
        const radius = radii.nearest[x + nx * z];
        closed[index] = union[index] || (radius > 0 && dilatedField[index] >= radius) ? 1 : 0;
      }
    }
  }
  const closedField = signedDistance(closed, nx, ny, nz, voxel);
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      const worldY = originY + (y + 0.5) * voxel;
      for (let x = 0; x < nx; x += 1) {
        const index = x + nx * (y + ny * z);
        const radius = radii.nearest[x + nx * z];
        if (radius > 0 && worldY <= radius + 1) wall[index] = closedField[index];
        else wall[index] = Math.max(wall[index], slab[index]);
      }
    }
  }
  return { capMin: radii.capMin, capMax: radii.capMax, baseColumns: radii.baseColumns };
}

/** Polynomial smooth maximum. Positive-inside union, blend radius in feet. */
export function polynomialSmoothUnion(wall: Float32Array, slab: Float32Array, radius: number) {
  if (radius <= 0) {
    for (let index = 0; index < wall.length; index += 1) wall[index] = Math.max(wall[index], slab[index]);
    return;
  }
  for (let index = 0; index < wall.length; index += 1) {
    const left = wall[index];
    const right = slab[index];
    const blend = Math.max(radius - Math.abs(left - right), 0) / radius;
    wall[index] = Math.max(left, right) + blend * blend * radius * 0.25;
  }
}

/** Same polynomial union with a radius at each cell. A zero radius is a hard union. */
export function polynomialSmoothUnionVarying(wall: Float32Array, slab: Float32Array, radiusAt: Float32Array) {
  for (let index = 0; index < wall.length; index += 1) {
    const radius = radiusAt[index];
    const left = wall[index];
    const right = slab[index];
    if (!(radius > 0)) {
      wall[index] = Math.max(left, right);
      continue;
    }
    const blend = Math.max(radius - Math.abs(left - right), 0) / radius;
    const shaped = blend * blend * blend;
    wall[index] = Math.max(left, right) + shaped * radius * 0.25;
  }
}

/** Hard half-space. Drops the solid below yMin. */
export function clipBelow(field: Float32Array, grid: OccupancyGrid, yMin: number) {
  const { nx, ny, nz, originY, voxel } = grid;
  for (let y = 0; y < ny; y += 1) {
    const limit = originY + (y + 0.5) * voxel - yMin;
    for (let z = 0; z < nz; z += 1) {
      const base = nx * (y + ny * z);
      for (let x = 0; x < nx; x += 1) if (field[base + x] > limit) field[base + x] = limit;
    }
  }
}
