import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import type { FloorCell } from "@/lib/interpretation/spaces-floor";

const THICK_FT = 0.45;

export type RefinedFloorPlate = {
  positions: string;
  indices: string;
  areaSf: number;
  outerRings: number;
  holes: number;
};

type ManifoldModule = typeof import("manifold-3d").default;
type Wasm = Awaited<ReturnType<ManifoldModule>>;
type Ring = [number, number][];

let wasm: Wasm | null = null;
let cache: { key: string; plate: RefinedFloorPlate } | null = null;
let cropCache: { key: string; plate: RefinedFloorPlate } | null = null;

function pack(values: ArrayBufferView) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

function evenOdd(loops: readonly (readonly [number, number][])[], x: number, z: number) {
  let hit = false;
  for (const points of loops) {
    for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
      const yCurrent = points[index][1];
      const yPrevious = points[previous][1];
      const xCurrent = points[index][0];
      const xPrevious = points[previous][0];
      if ((yCurrent > z) !== (yPrevious > z) && x < ((xPrevious - xCurrent) * (z - yCurrent)) / (yPrevious - yCurrent) + xCurrent) hit = !hit;
    }
  }
  return hit;
}

function orient(points: readonly { x: number; z: number }[]): Ring | null {
  const out: Ring = [];
  for (const point of points) {
    const next: [number, number] = [point.x, point.z];
    const last = out[out.length - 1];
    if (!last || Math.hypot(last[0] - next[0], last[1] - next[1]) > 1e-4) out.push(next);
  }
  if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 1e-4) out.pop();
  if (out.length < 3) return null;
  let area = 0;
  for (let index = 0; index < out.length; index += 1) {
    const next = out[(index + 1) % out.length];
    area += out[index][0] * next[1] - next[0] * out[index][1];
  }
  if (Math.abs(area) < 0.02) return null;
  if (area < 0) out.reverse();
  return out;
}

async function ready() {
  if (!wasm) {
    const factory = (await import("manifold-3d")).default;
    wasm = await factory();
    wasm.setup();
  }
  return wasm;
}

function zonePolygons(zoneIds: readonly string[]) {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") return null;
  const zones = zoneIds.flatMap((id) => {
    const zone = assembly.zones.find((item) => item.id === id);
    return zone ? [zone] : [];
  });
  if (zones.length !== zoneIds.length) return null;
  const polygons = zones.flatMap((zone) => {
    const loop = orient(zone.points);
    return loop ? [loop] : [];
  });
  if (polygons.length !== zones.length) return null;
  return polygons;
}

function extrude(rings: Ring[]): RefinedFloorPlate {
  const { triangulate } = wasm!;
  const signed = (loop: Ring) => {
    let area = 0;
    for (let index = 0; index < loop.length; index += 1) {
      const next = loop[(index + 1) % loop.length];
      area += loop[index][0] * next[1] - next[0] * loop[index][1];
    }
    return area / 2;
  };
  const outerRings = rings.filter((loop) => signed(loop) > 0).length;
  const holes = rings.filter((loop) => signed(loop) < 0).length;
  const areaSf = rings.reduce((sum, loop) => sum + signed(loop), 0);
  const corners = rings.flat();
  const faces = triangulate(rings, 0.15, false) as [number, number, number][];
  const positions = new Float32Array(corners.length * 6);
  corners.forEach(([x, z], index) => {
    positions[index * 3] = x;
    positions[index * 3 + 1] = THICK_FT;
    positions[index * 3 + 2] = z;
    const bottom = (corners.length + index) * 3;
    positions[bottom] = x;
    positions[bottom + 1] = 0;
    positions[bottom + 2] = z;
  });
  const sideCount = rings.reduce((sum, loop) => sum + loop.length, 0);
  const indices = new Uint32Array(faces.length * 6 + sideCount * 6);
  let cursor = 0;
  const count = corners.length;
  for (const [a, b, c] of faces) {
    indices[cursor++] = a;
    indices[cursor++] = b;
    indices[cursor++] = c;
    indices[cursor++] = count + a;
    indices[cursor++] = count + c;
    indices[cursor++] = count + b;
  }
  let base = 0;
  for (const loop of rings) {
    for (let index = 0; index < loop.length; index += 1) {
      const next = (index + 1) % loop.length;
      const topA = base + index;
      const topB = base + next;
      const bottomA = count + topA;
      const bottomB = count + topB;
      indices[cursor++] = topA;
      indices[cursor++] = bottomB;
      indices[cursor++] = bottomA;
      indices[cursor++] = topA;
      indices[cursor++] = topB;
      indices[cursor++] = bottomB;
    }
    base += loop.length;
  }
  return { positions: pack(positions), indices: pack(indices), areaSf: Math.round(areaSf), outerRings, holes };
}

/** The ground plate Proposed Only displays. The stored cells stay the coverage record. */
export async function displayedGroundPlate(draft: {
  cellFt: number;
  zoneIds: readonly string[];
  proposals: readonly { id?: string; status?: string; cells?: readonly FloorCell[] }[];
}): Promise<RefinedFloorPlate | null> {
  const proposal = draft.proposals.find((item) => item.id === "ground" && item.status !== "rejected");
  if (!proposal?.cells?.length) return null;
  return refinedFloorPlate(proposal.cells, draft.cellFt, draft.zoneIds);
}

/**
 * One plate for the zoning union. The 2 ft cells stay the coverage record.
 * The visible outline is the combined polygon, including concavities.
 * Cluster headroom does not cut this slab.
 */
export async function refinedFloorPlate(cells: readonly FloorCell[], cellFt: number, zoneIds: readonly string[]): Promise<RefinedFloorPlate | null> {
  if (cells.length === 0 || zoneIds.length === 0) return null;
  const key = `v5|${cellFt}|${zoneIds.join(",")}|${cells.length}|${cells[0].ix},${cells[0].iz}|${cells[cells.length - 1].ix},${cells[cells.length - 1].iz}`;
  if (cache?.key === key) return cache.plate;
  const polygons = zonePolygons(zoneIds);
  if (!polygons) return null;
  const { CrossSection } = await ready();
  const zoning = new CrossSection(polygons, "Positive");
  const unionArea = zoning.area();
  const plate = zoning.simplify(0.15);
  const areaSf = plate.area();
  const rings = plate.toPolygons() as Ring[];
  let covered = 0;
  for (const cell of cells) {
    if (evenOdd(rings, cell.ix * cellFt + cellFt / 2, cell.iz * cellFt + cellFt / 2)) covered += 1;
  }
  const areaOk = unionArea > 0 && Math.abs(areaSf - unionArea) / unionArea <= 0.01;
  const cellsOk = covered >= cells.length * 0.98;
  plate.delete();
  zoning.delete();
  if (!areaOk || !cellsOk || rings.length === 0) return null;
  const result = extrude(rings);
  cache = { key, plate: result };
  return result;
}

/** The shared slab cut to zoning polygons. Cells are not the outline. */
export async function croppedFloorPlate(fullZoneIds: readonly string[], cropZoneIds: readonly string[]): Promise<RefinedFloorPlate | null> {
  if (cropZoneIds.length === 0 || fullZoneIds.length === 0) return null;
  const key = `crop|${fullZoneIds.join(",")}|${[...cropZoneIds].sort().join(",")}`;
  if (cropCache?.key === key) return cropCache.plate;
  const fullPolygons = zonePolygons(fullZoneIds);
  const cropPolygons = zonePolygons(cropZoneIds);
  if (!fullPolygons || !cropPolygons) return null;
  if (!cropZoneIds.every((id) => fullZoneIds.includes(id))) return null;
  const { CrossSection } = await ready();
  const zoning = new CrossSection(fullPolygons, "Positive");
  const full = zoning.simplify(0.15);
  const crop = new CrossSection(cropPolygons, "Positive");
  const cut = full.intersect(crop);
  const rings = cut.toPolygons() as Ring[];
  const areaSf = cut.area();
  cut.delete();
  crop.delete();
  full.delete();
  zoning.delete();
  if (rings.length === 0 || areaSf <= 0) return null;
  const result = extrude(rings);
  cropCache = { key, plate: result };
  return result;
}
