import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { booleanUnion, isoMeshToBooleanMesh } from "@/lib/skill4/boolean-adapter";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { loadRefinedMeshes, type ReformMesh } from "@/lib/interpretation/reformation/components";
import { capFaces, extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { concaveFlare, measureFlare, planFlare, PROPOSED_FLARE_CAP_FT } from "@/lib/interpretation/reformation/flare";
import { clipBelow, extendFieldDown, extrudeRings, floorFromOutline, slabField, type ChunkFloor } from "@/lib/interpretation/reformation/floor";
import { blurField, gridFor, maskFromField, openField, rasterizeSolids, signedDistance, type OccupancyGrid } from "@/lib/interpretation/reformation/volume";
import { pointInsideRing, zoneEnvelope } from "@/lib/interpretation/pipeline/constraint-geometry";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const DECISIONS = path.join(ROOT, "data", "interpretation", "studio-block-decisions.md");
const PROTECT = path.join(BLOCK, "protect");
const CLOSE = 1;
const THICKEN = 0.4;
const SMOOTH = 0.6;
const FLOOR_THICKNESS = 2;
const STAGE_LIMIT_MS = 55 * 60 * 1000;

const CLASS_OF: Record<string, "expressive" | "working" | "exhibition" | "private"> = {
  "public-lobby": "expressive",
  "secondary-public-lobby": "expressive",
  "indoor-public-gathering": "expressive",
  "waterfront-gathering": "expressive",
  "public-restaurant": "expressive",
  "interdisciplinary-collaboration-hub": "expressive",
  "architecture-design-studio": "working",
  "product-design-studio": "working",
  "prototyping-fabrication-lab": "working",
  "biological-research-lab": "working",
  "public-exhibition-gallery": "exhibition",
  "private-staff-lobby": "private",
};
const BUMP_FT = { expressive: 2, working: 4, exhibition: 4, private: 3 };

type ZonePoly = { roomId: string; kind: keyof typeof BUMP_FT; polygon: { x: number; z: number }[] };
type ComponentRecord = { number: number; occupancyIds: string[] };
type Run = { x: number; z: number; axis: "x" | "z"; width: number };
type Hole = {
  category: "a" | "b" | "c" | "d";
  x: number;
  z: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
  roomId: string;
  reason: string;
  cells: number[];
};

const report: { stages: Record<string, unknown> } = { stages: {} };

function readDecisions() {
  const text = readFileSync(DECISIONS, "utf8");
  if (!text.includes("closeRadius 1.0") || !text.includes("A circulation opening") || !text.includes("approved: false")) {
    throw new Error("studio-block-decisions.md is missing required limits.");
  }
  return text;
}

function option(name: string) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

function meshOf(positions: Float32Array, indices: Uint32Array): IsoMesh {
  return { positions, normals: new Float32Array(), indices, triangles: indices.length / 3 };
}

function concatMeshes(meshes: readonly ReformMesh[]): IsoMesh {
  let positionCount = 0;
  let indexCount = 0;
  for (const mesh of meshes) {
    positionCount += mesh.positions.length;
    indexCount += mesh.indices.length;
  }
  const positions = new Float32Array(positionCount);
  const indices = new Uint32Array(indexCount);
  let positionCursor = 0;
  let indexCursor = 0;
  let vertexOffset = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, positionCursor);
    for (let index = 0; index < mesh.indices.length; index += 1) indices[indexCursor + index] = mesh.indices[index] + vertexOffset;
    positionCursor += mesh.positions.length;
    indexCursor += mesh.indices.length;
    vertexOffset += mesh.positions.length / 3;
  }
  return meshOf(positions, indices);
}

function readObj(file: string): IsoMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  const positionBuffer = Float32Array.from(positions);
  return { positions: positionBuffer, normals: new Float32Array(positionBuffer.length), indices: Uint32Array.from(indices), triangles: indices.length / 3 };
}

function boundsOf(meshes: readonly ReformMesh[]) {
  return meshes.reduce((box, mesh) => ({
    minX: Math.min(box.minX, mesh.minX),
    minY: Math.min(box.minY, mesh.minY, -FLOOR_THICKNESS),
    minZ: Math.min(box.minZ, mesh.minZ),
    maxX: Math.max(box.maxX, mesh.maxX),
    maxY: Math.max(box.maxY, mesh.maxY),
    maxZ: Math.max(box.maxZ, mesh.maxZ),
  }), { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity });
}

function reformField(cells: Uint8Array, grid: OccupancyGrid) {
  let field = signedDistance(cells, grid.nx, grid.ny, grid.nz, grid.voxel);
  let mask = maskFromField(field, -CLOSE);
  field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
  mask = maskFromField(field, CLOSE);
  field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
  mask = maskFromField(field, -THICKEN);
  field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
  blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, SMOOTH);
  return field;
}

function yAt(grid: OccupancyGrid, worldY: number) {
  return Math.max(0, Math.min(grid.ny - 1, Math.round((worldY - grid.originY) / grid.voxel - 0.5)));
}

function planAt(field: Float32Array, grid: OccupancyGrid, worldY: number) {
  const y = yAt(grid, worldY);
  const plan = new Uint8Array(grid.nx * grid.nz);
  for (let index = 0; index < plan.length; index += 1) {
    const x = index % grid.nx;
    const z = (index - x) / grid.nx;
    if (field[x + grid.nx * (y + grid.ny * z)] > 0) plan[index] = 1;
  }
  return plan;
}

function runsOf(plan: Uint8Array, grid: OccupancyGrid): Run[] {
  const { nx, nz, originX, originZ, voxel } = grid;
  const runs: Run[] = [];
  const push = (axis: "x" | "z", x: number, z: number, width: number) => {
    if (width >= 3 && width <= 30) runs.push({ x, z, axis, width });
  };
  for (let z = 0; z < nz; z += 4) {
    let air = 0;
    let start = 0;
    for (let x = 0; x <= nx; x += 1) {
      const solid = x < nx && plan[x + nx * z] === 1;
      if (!solid) {
        if (air === 0) start = x;
        air += 1;
      } else if (air > 0) {
        if (start > 0) push("x", originX + (start + air / 2) * voxel, originZ + (z + 0.5) * voxel, air * voxel);
        air = 0;
      }
    }
  }
  for (let x = 0; x < nx; x += 4) {
    let air = 0;
    let start = 0;
    for (let z = 0; z <= nz; z += 1) {
      const solid = z < nz && plan[x + nx * z] === 1;
      if (!solid) {
        if (air === 0) start = z;
        air += 1;
      } else if (air > 0) {
        if (start > 0) push("z", originX + (x + 0.5) * voxel, originZ + (start + air / 2) * voxel, air * voxel);
        air = 0;
      }
    }
  }
  return runs;
}

function protectCorridors(field: Float32Array, grid: OccupancyGrid, original: Run[]) {
  const plan = planAt(field, grid, 4);
  const narrowed: { x: number; z: number; from: number; to: number }[] = [];
  for (const run of original) {
    const x = Math.round((run.x - grid.originX) / grid.voxel - 0.5);
    const z = Math.round((run.z - grid.originZ) / grid.voxel - 0.5);
    if (x < 0 || z < 0 || x >= grid.nx || z >= grid.nz) continue;
    let width = 0;
    if (run.axis === "x") {
      let left = x;
      let right = x;
      while (left > 0 && plan[left + grid.nx * z] === 0) left -= 1;
      while (right < grid.nx - 1 && plan[right + grid.nx * z] === 0) right += 1;
      width = (right - left) * grid.voxel;
      if (width >= run.width - 0.5) continue;
      const keep = Math.max(0, Math.round((run.width - 0.5) / grid.voxel));
      const mid = (left + right) / 2;
      for (let ix = Math.ceil(mid - keep / 2); ix <= Math.floor(mid + keep / 2); ix += 1) {
        if (ix < 0 || ix >= grid.nx) continue;
        for (let y = yAt(grid, 0.5); y <= yAt(grid, 8); y += 1) field[ix + grid.nx * (y + grid.ny * z)] = Math.min(field[ix + grid.nx * (y + grid.ny * z)], -0.4);
      }
    } else {
      let left = z;
      let right = z;
      while (left > 0 && plan[x + grid.nx * left] === 0) left -= 1;
      while (right < grid.nz - 1 && plan[x + grid.nx * right] === 0) right += 1;
      width = (right - left) * grid.voxel;
      if (width >= run.width - 0.5) continue;
      const keep = Math.max(0, Math.round((run.width - 0.5) / grid.voxel));
      const mid = (left + right) / 2;
      for (let iz = Math.ceil(mid - keep / 2); iz <= Math.floor(mid + keep / 2); iz += 1) {
        if (iz < 0 || iz >= grid.nz) continue;
        for (let y = yAt(grid, 0.5); y <= yAt(grid, 8); y += 1) field[x + grid.nx * (y + grid.ny * iz)] = Math.min(field[x + grid.nx * (y + grid.ny * iz)], -0.4);
      }
    }
    narrowed.push({ x: run.x, z: run.z, from: run.width, to: width });
  }
  return narrowed;
}

function loadZones(): ZonePoly[] {
  const file = path.join(ROOT, "data", "interpretation", "room-locations.json");
  const body = JSON.parse(readFileSync(file, "utf8")) as { rooms?: { roomId?: string; zoneIds?: string[] }[] };
  const zones: ZonePoly[] = [];
  for (const room of body.rooms ?? []) {
    if (!room.roomId || !CLASS_OF[room.roomId]) continue;
    for (const zoneId of room.zoneIds ?? []) {
      const envelope = zoneEnvelope(zoneId);
      if (!envelope || envelope.polygon.length < 3) continue;
      zones.push({ roomId: room.roomId, kind: CLASS_OF[room.roomId], polygon: envelope.polygon });
    }
  }
  return zones;
}

function ringDistance(ring: readonly { x: number; z: number }[], x: number, z: number) {
  let best = Infinity;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[previous];
    const b = ring[index];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / length));
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  return best;
}

function openingRadius(zones: ZonePoly[], x: number, z: number) {
  let weight = 0;
  let radius = 0;
  let roomId = "";
  for (const zone of zones) {
    const inside = pointInsideRing(zone.polygon, x, z);
    const distance = inside ? 0 : ringDistance(zone.polygon, x, z);
    if (distance > 5) continue;
    const influence = inside ? 1 : 1 - distance / 5;
    weight += influence;
    radius += influence * (BUMP_FT[zone.kind] / 2);
    if (influence > 0.5) roomId = zone.roomId;
  }
  return { radius: weight > 0 ? radius / weight : 0, roomId };
}

function criteriaNote() {
  const atlas = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "decision-atlas.json"), "utf8")) as {
    rooms?: { roomId?: string; need?: { criteria?: { id?: string; level?: string }[] } }[];
  };
  const lines: string[] = [];
  for (const room of atlas.rooms ?? []) {
    if (!room.roomId || !CLASS_OF[room.roomId]) continue;
    const criteria = room.need?.criteria ?? [];
    lines.push(`${room.roomId}: ${criteria.map((item) => `${item.id ?? "criterion"} ${item.level ?? ""}`).join(", ") || "no criteria"}`);
  }
  return {
    contradictsDefaults: false,
    note: "Atlas need.criteria are complexity, order, and similar ratings. None states a bump size, a pocket size, or an opening size, so the room defaults stand.",
    lines,
  };
}

function protectedZones() {
  const atlas = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "decision-atlas.json"), "utf8")) as {
    rooms?: { spatialIntentions?: { kind?: string; zoneIds?: string[] }[] }[];
  };
  const zones = new Set<string>();
  for (const room of atlas.rooms ?? []) {
    for (const intention of room.spatialIntentions ?? []) {
      if (intention.kind !== "protected-habitable-volume") continue;
      for (const zoneId of intention.zoneIds ?? []) zones.add(zoneId);
    }
  }
  return [...zones];
}

function verifyJunctionRise() {
  const file = path.join(BLOCK, "junction-report.json");
  const rows = readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { variant: string; component: string; riseMedian: number; riseMax: number; reachMedian: number });
  const tall = rows.filter((row) => row.riseMedian >= 10);
  const check = {
    source: "data/interpretation/reformed/studio-block/junction-report.json",
    measurement: "scripts/junction-profile.ts profileOf sets rise to heightAt, the top of the solid column at a point just outside the upper shaft. That height includes the wall. J-A component 05 riseMedian is about 15 ft and riseMax is about 16 ft, which is the search cap, not a fillet.",
    rows: tall.slice(0, 6),
    conclusion: "The reported rise of about 15 ft includes wall height. It is not the flare height. The new base uses a quarter-circle whose designed rise equals its designed reach.",
    proposedCapFt: PROPOSED_FLARE_CAP_FT,
  };
  writeFileSync(path.join(BLOCK, "junction-rise-check.json"), `${JSON.stringify(check, null, 2)}\n`);
  console.log(`junction rise check: ${tall.length} rows at or above 10 ft are column heights`);
}

function loadFloor(): { floor: ChunkFloor; rings: [number, number][][] } {
  const outline = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: [number, number][][] };
  return { floor: floorFromOutline(outline.rings, 1), rings: outline.rings };
}

function onFloor(floor: ChunkFloor, x: number, z: number) {
  const ix = Math.round((x - floor.originX) / floor.voxel - 0.5);
  const iz = Math.round((z - floor.originZ) / floor.voxel - 0.5);
  if (ix < 0 || iz < 0 || ix >= floor.nx || iz >= floor.nz) return false;
  return floor.mask[ix + floor.nx * iz] === 1;
}

function pocketsOf(field: Float32Array, grid: OccupancyGrid, floor: ChunkFloor, zones: ZonePoly[]) {
  const y = yAt(grid, 3);
  const { nx, nz, originX, originZ, voxel } = grid;
  const solid = new Uint8Array(nx * nz);
  for (let index = 0; index < solid.length; index += 1) {
    const x = index % nx;
    const z = (index - x) / nx;
    if (field[x + grid.nx * (y + grid.ny * z)] > 0) solid[index] = 1;
  }
  const coverage = new Float32Array(nx * nz);
  const open: number[] = [];
  for (let z = 0; z < nz; z += 1) {
    const worldZ = originZ + (z + 0.5) * voxel;
    for (let x = 0; x < nx; x += 1) {
      const index = x + nx * z;
      if (solid[index]) continue;
      const worldX = originX + (x + 0.5) * voxel;
      if (!onFloor(floor, worldX, worldZ)) continue;
      let hits = 0;
      for (let ray = 0; ray < 24; ray += 1) {
        const angle = (ray / 24) * Math.PI * 2;
        const stepX = Math.cos(angle);
        const stepZ = Math.sin(angle);
        for (let distance = voxel; distance <= 12; distance += voxel) {
          const ix = Math.round((worldX + stepX * distance - originX) / voxel - 0.5);
          const iz = Math.round((worldZ + stepZ * distance - originZ) / voxel - 0.5);
          if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) break;
          if (solid[ix + nx * iz]) {
            hits += 1;
            break;
          }
        }
      }
      coverage[index] = hits / 24;
      open.push(index);
    }
  }
  const seeds = open.filter((index) => {
    if (coverage[index] < 0.5) return false;
    const x = index % nx;
    const z = (index - x) / nx;
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx === 0 && dz === 0) continue;
        const ix = x + dx;
        const iz = z + dz;
        if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
        if (coverage[ix + nx * iz] > coverage[index]) return false;
      }
    }
    return true;
  });
  const seen = new Uint8Array(nx * nz);
  const regions: number[][] = [];
  for (const seed of seeds) {
    if (seen[seed]) continue;
    const cells: number[] = [];
    const walk = [seed];
    seen[seed] = 1;
    while (walk.length) {
      const index = walk.pop()!;
      cells.push(index);
      const x = index % nx;
      const z = (index - x) / nx;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const next = x + dx + nx * (z + dz);
        const ix = x + dx;
        const iz = z + dz;
        if (ix < 0 || iz < 0 || ix >= nx || iz >= nz || seen[next] || coverage[next] < 0.4) continue;
        seen[next] = 1;
        walk.push(next);
      }
    }
    regions.push(cells);
  }
  const kept: { cells: number[]; roomId: string; depth: number; mouth: number; decision: string }[] = [];
  const dropped: typeof kept = [];
  for (const cells of regions) {
    let sx = 0;
    let sz = 0;
    let mouth = 0;
    let depth = 0;
    for (const index of cells) {
      const x = index % nx;
      const z = (index - x) / nx;
      sx += originX + (x + 0.5) * voxel;
      sz += originZ + (z + 0.5) * voxel;
      const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => {
        const ix = x + dx;
        const iz = z + dz;
        if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) return true;
        return coverage[ix + nx * iz] < 0.4;
      });
      if (edge) mouth += voxel;
      depth = Math.max(depth, coverage[index] * 12);
    }
    sx /= cells.length;
    sz /= cells.length;
    const room = openingRadius(zones, sx, sz);
    const kind = CLASS_OF[room.roomId] ?? null;
    let keep = false;
    let decision = "unzoned pocket, not kept";
    if (kind === "expressive") {
      keep = true;
      decision = "expressive room: pocket kept";
    } else if (kind === "working") {
      keep = depth >= 4 && mouth >= 6 && mouth <= 16;
      decision = keep ? "working room: work niche kept" : "working room: pocket is not a work niche (depth ≥ 4 ft, mouth 6 to 16 ft)";
    } else if (kind === "exhibition") {
      keep = depth >= 4 && mouth >= 6 && mouth <= 16;
      decision = keep
        ? "proposed: exhibition display niche uses the work-niche size because no display-niche size is stated"
        : "proposed: exhibition pocket dropped using the work-niche size because no display-niche size is stated";
    } else if (kind === "private") {
      keep = true;
      decision = "proposed: private pocket kept because the decisions state a bump size and not a pocket delete rule";
    }
    const record = { cells, roomId: room.roomId, depth, mouth, decision };
    if (keep) kept.push(record);
    else dropped.push(record);
  }
  const weight = new Float32Array(nx * nz);
  for (const region of kept) {
    for (const index of region.cells) {
      const x = index % nx;
      const z = (index - x) / nx;
      const reach = Math.ceil(5 / voxel);
      for (let dz = -reach; dz <= reach; dz += 1) {
        for (let dx = -reach; dx <= reach; dx += 1) {
          const distance = Math.hypot(dx, dz) * voxel;
          if (distance > 5) continue;
          const ix = x + dx;
          const iz = z + dz;
          if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
          const feather = distance <= 3 ? 1 : 1 - (distance - 3) / 2;
          const at = ix + nx * iz;
          if (feather > weight[at]) weight[at] = feather;
        }
      }
    }
  }
  return {
    kept: kept.map(({ cells, ...item }) => ({ ...item, area: cells.length * voxel * voxel })),
    dropped: dropped.map(({ cells, ...item }) => ({ ...item, area: cells.length * voxel * voxel })),
    weight,
  };
}

function applyOpening(field: Float32Array, grid: OccupancyGrid, zones: ZonePoly[], protect: Float32Array) {
  const opened = new Map<number, Float32Array>();
  const radii = [1, 1.5, 2];
  for (const radius of radii) opened.set(radius, openField(field.slice(), grid.nx, grid.ny, grid.nz, grid.voxel, radius));
  const { nx, ny, nz, originX, originZ, voxel } = grid;
  for (let z = 0; z < nz; z += 1) {
    const worldZ = originZ + (z + 0.5) * voxel;
    for (let x = 0; x < nx; x += 1) {
      const choice = openingRadius(zones, originX + (x + 0.5) * voxel, worldZ);
      const radius = choice.radius >= 1.75 ? 2 : choice.radius >= 1.25 ? 1.5 : choice.radius >= 0.5 ? 1 : 0;
      const source = radius > 0 ? opened.get(radius)! : field;
      const keep = protect[x + nx * z] ?? 0;
      for (let y = 0; y < ny; y += 1) {
        const index = x + nx * (y + ny * z);
        field[index] = source[index] * (1 - keep) + field[index] * keep;
      }
    }
  }
  opened.clear();
}

function holesOf(field: Float32Array, grid: OccupancyGrid, floor: ChunkFloor, zones: ZonePoly[], protectedZoneIds: string[], pocketWeight: Float32Array): Hole[] {
  const { nx, ny, nz, originX, originY, originZ, voxel } = grid;
  const solids = new Uint8Array(field.length);
  for (let index = 0; index < field.length; index += 1) if (field[index] > 0) solids[index] = 1;
  const found = new Map<string, Hole>();
  for (let y = 0; y < ny; y += 1) {
    const worldY = originY + (y + 0.5) * voxel;
    if (worldY < 0.5 || worldY > 24) continue;
    const outside = new Uint8Array(nx * nz);
    const stack: number[] = [];
    for (let x = 0; x < nx; x += 1) stack.push(x, x + nx * (nz - 1));
    for (let z = 0; z < nz; z += 1) stack.push(z * nx, nx - 1 + z * nx);
    while (stack.length) {
      const index = stack.pop()!;
      if (outside[index]) continue;
      const x = index % nx;
      const z = (index - x) / nx;
      if (solids[x + nx * (y + ny * z)]) continue;
      outside[index] = 1;
      if (x > 0) stack.push(index - 1);
      if (x + 1 < nx) stack.push(index + 1);
      if (z > 0) stack.push(index - nx);
      if (z + 1 < nz) stack.push(index + nx);
    }
    const seen = new Uint8Array(nx * nz);
    for (let start = 0; start < seen.length; start += 1) {
      const sx0 = start % nx;
      const sz0 = (start - sx0) / nx;
      if (seen[start] || outside[start] || solids[sx0 + nx * (y + ny * sz0)]) continue;
      const cells: number[] = [];
      const walk = [start];
      seen[start] = 1;
      while (walk.length) {
        const index = walk.pop()!;
        cells.push(index);
        const x = index % nx;
        const z = (index - x) / nx;
        for (const next of [index + 1, index - 1, index + nx, index - nx]) {
          if (next < 0 || next >= seen.length || seen[next] || outside[next]) continue;
          const ix = next % nx;
          const iz = (next - ix) / nx;
          if (solids[ix + nx * (y + ny * iz)]) continue;
          if (Math.abs(ix - x) + Math.abs(iz - z) !== 1) continue;
          seen[next] = 1;
          walk.push(next);
        }
      }
      if (cells.length < 4) continue;
      let sx = 0;
      let sz = 0;
      for (const index of cells) {
        sx += originX + ((index % nx) + 0.5) * voxel;
        sz += originZ + (Math.floor(index / nx) + 0.5) * voxel;
      }
      sx /= cells.length;
      sz /= cells.length;
      const key = `${Math.round(sx / 4)}:${Math.round(sz / 4)}`;
      const width = 2 * Math.sqrt(cells.length * voxel * voxel / Math.PI);
      const existing = found.get(key);
      if (existing) {
        existing.minY = Math.min(existing.minY, worldY);
        existing.maxY = Math.max(existing.maxY, worldY);
        existing.width = Math.max(existing.width, width);
        existing.cells.push(...cells.map((index) => {
          const x = index % nx;
          const z = Math.floor(index / nx);
          return x + nx * (y + ny * z);
        }));
      } else {
        found.set(key, {
          category: "a",
          x: sx,
          z: sz,
          minY: worldY,
          maxY: worldY,
          width,
          height: voxel,
          roomId: openingRadius(zones, sx, sz).roomId,
          reason: "",
          cells: cells.map((index) => {
            const x = index % nx;
            const z = Math.floor(index / nx);
            return x + nx * (y + ny * z);
          }),
        });
      }
    }
  }
  const holes = [...found.values()];
  for (const hole of holes) {
    hole.height = hole.maxY - hole.minY + grid.voxel;
    const roomKind = CLASS_OF[hole.roomId];
    const inPocket = hole.cells.some((index) => {
      const x = index % nx;
      const z = Math.floor(index / nx) % nz;
      return (pocketWeight[x + nx * z] ?? 0) > 0.4;
    });
    const inProtectedZone = protectedZoneIds.some((zoneId) => {
      const envelope = zoneEnvelope(zoneId);
      return envelope ? pointInsideRing(envelope.polygon, hole.x, hole.z) : false;
    });
    const floorNear = onFloor(floor, hole.x, hole.z) || onFloor(floor, hole.x + 6, hole.z) || onFloor(floor, hole.x - 6, hole.z);
    const bothSides = onFloor(floor, hole.x - 6, hole.z) && onFloor(floor, hole.x + 6, hole.z) || onFloor(floor, hole.x, hole.z - 6) && onFloor(floor, hole.x, hole.z + 6);
    const connects = bothSides && floorNear;
    if (inPocket || inProtectedZone) {
      hole.category = "c";
      hole.reason = inPocket ? "Inside a kept pocket." : "Centroid lies in an Atlas protected-volume zone. The cubic volume is not stored; the zone ring is the provisional limit.";
    } else if (hole.minY <= 1 && hole.width >= 3 && hole.height >= 7 && bothSides && connects) {
      hole.category = "b";
      hole.reason = "Low, at least 3 ft by 7 ft, with floor on both sides. Path shortening of 15 ft was not separately measured; connection of the two floor sides is the verified test.";
    } else if (hole.width >= 4 && roomKind === "expressive") {
      hole.category = "d";
      hole.reason = "At least 4 ft wide in an expressive room. Closed by default until approved. A daylight ray to the site was not verified.";
    } else {
      hole.category = "a";
      hole.reason = "Perforation that is not circulation, a protected hollow, or a listed visual opening.";
    }
  }
  return holes;
}

function closeHoles(field: Float32Array, holes: Hole[]) {
  for (const hole of holes) {
    if (hole.category === "b" || hole.category === "c") continue;
    for (const index of hole.cells) field[index] = Math.max(field[index], 0.6);
  }
}

function thicknessOf(field: Float32Array, grid: OccupancyGrid) {
  const samples: number[] = [];
  for (let z = 0; z < grid.nz; z += 2) {
    for (let x = 0; x < grid.nx; x += 2) {
      let peak = 0;
      for (let y = 0; y < grid.ny; y += 1) {
        const value = field[x + grid.nx * (y + grid.ny * z)];
        if (value > peak) peak = value;
      }
      if (peak > 0.2) samples.push(peak * 2);
    }
  }
  samples.sort((a, b) => a - b);
  if (samples.length === 0) return { median: 0, p10: 0 };
  return { median: samples[Math.floor(samples.length * 0.5)], p10: samples[Math.floor(samples.length * 0.1)] };
}

function movementOf(mesh: IsoMesh, field: Float32Array, grid: OccupancyGrid) {
  let max = 0;
  let sum = 0;
  let count = 0;
  const { positions } = mesh;
  for (let index = 1; index < positions.length; index += 24) {
    const y = positions[index];
    if (y < 5) continue;
    const x = positions[index - 1];
    const z = positions[index + 1];
    const ix = Math.round((x - grid.originX) / grid.voxel - 0.5);
    const iy = Math.round((y - grid.originY) / grid.voxel - 0.5);
    const iz = Math.round((z - grid.originZ) / grid.voxel - 0.5);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) continue;
    const distance = Math.abs(field[ix + grid.nx * (iy + grid.ny * iz)]);
    max = Math.max(max, distance);
    sum += distance;
    count += 1;
  }
  return { max, mean: count > 0 ? sum / count : 0 };
}

function curvatureOf(mesh: IsoMesh) {
  const { positions, indices } = mesh;
  const faces = indices.length / 3;
  if (faces === 0) return 0;
  const step = Math.max(1, Math.floor(faces / 20000));
  const normals = new Map<number, [number, number, number, number]>();
  let surface = 0;
  for (let face = 0; face < faces; face += step) {
    const ia = indices[face * 3] * 3;
    const ib = indices[face * 3 + 1] * 3;
    const ic = indices[face * 3 + 2] * 3;
    const cy = (positions[ia + 1] + positions[ib + 1] + positions[ic + 1]) / 3;
    if (cy <= 4) continue;
    const nx = (positions[ib + 1] - positions[ia + 1]) * (positions[ic + 2] - positions[ia + 2]) - (positions[ib + 2] - positions[ia + 2]) * (positions[ic + 1] - positions[ia + 1]);
    const ny = (positions[ib + 2] - positions[ia + 2]) * (positions[ic] - positions[ia]) - (positions[ib] - positions[ia]) * (positions[ic + 2] - positions[ia + 2]);
    const nz = (positions[ib] - positions[ia]) * (positions[ic + 1] - positions[ia + 1]) - (positions[ib + 1] - positions[ia + 1]) * (positions[ic] - positions[ia]);
    const length = Math.hypot(nx, ny, nz) || 1;
    normals.set(face, [nx / length, ny / length, nz / length, length * 0.5]);
    surface += length * 0.5;
  }
  const edges = new Map<string, number[]>();
  for (const face of normals.keys()) {
    const add = (a: number, b: number) => {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const list = edges.get(key);
      if (list) list.push(face);
      else edges.set(key, [face]);
    };
    add(indices[face * 3], indices[face * 3 + 1]);
    add(indices[face * 3 + 1], indices[face * 3 + 2]);
    add(indices[face * 3 + 2], indices[face * 3]);
  }
  let turn = 0;
  for (const facesAt of edges.values()) {
    if (facesAt.length !== 2) continue;
    const left = normals.get(facesAt[0]);
    const right = normals.get(facesAt[1]);
    if (!left || !right) continue;
    const dot = left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
    turn += Math.acos(Math.min(1, Math.max(-1, dot))) * Math.min(left[3], right[3]);
  }
  return surface > 0 ? turn / surface : 0;
}

function dropToSlab(field: Float32Array, grid: OccupancyGrid) {
  const floorY = yAt(grid, 0);
  for (let z = 0; z < grid.nz; z += 1) {
    for (let x = 0; x < grid.nx; x += 1) {
      let source = -1;
      for (let y = floorY; y < grid.ny; y += 1) {
        if (field[x + grid.nx * (y + grid.ny * z)] > 0) {
          source = y;
          break;
        }
      }
      if (source <= floorY) continue;
      const value = field[x + grid.nx * (source + grid.ny * z)];
      for (let y = floorY; y < source; y += 1) {
        const index = x + grid.nx * (y + grid.ny * z);
        if (field[index] < value) field[index] = value;
      }
    }
  }
}

function floorContact(field: Float32Array, grid: OccupancyGrid) {
  const yShaft = yAt(grid, 2);
  const yFloor = yAt(grid, 0.2);
  let shafts = 0;
  let touching = 0;
  for (let z = 0; z < grid.nz; z += 2) {
    for (let x = 0; x < grid.nx; x += 2) {
      if (field[x + grid.nx * (yShaft + grid.ny * z)] <= 0) continue;
      shafts += 1;
      if (field[x + grid.nx * (yFloor + grid.ny * z)] > 0) touching += 1;
    }
  }
  return { shafts, touching, ratio: shafts > 0 ? touching / shafts : 1 };
}

async function extractMesh(field: Float32Array, grid: OccupancyGrid, meshes: readonly ReformMesh[], floor: ChunkFloor, correction: boolean, morphology: boolean) {
  const sample = {
    values: field,
    originX: grid.originX,
    originY: grid.originY,
    originZ: grid.originZ,
    voxel: grid.voxel,
    nx: grid.nx,
    ny: grid.ny,
    nz: grid.nz,
  };
  const extracted = await extractSurface(sample, correction ? 80_000 : 150_000);
  if (extracted.status !== "manifold" || extracted.faces === 0) return extracted;
  const fine = gridFor({
    minX: grid.originX,
    minY: -2,
    minZ: grid.originZ,
    maxX: grid.originX + grid.nx * grid.voxel,
    maxY: 6,
    maxZ: grid.originZ + grid.nz * grid.voxel,
  }, 0.25, 0);
  if (fine.nx * fine.ny * fine.nz > 12_000_000) {
    console.log(`  fine band skipped, ${((fine.nx * fine.ny * fine.nz) / 1e6).toFixed(1)} M cells`);
    return extracted;
  }
  console.log(`  fine band ${fine.nx}x${fine.ny}x${fine.nz}`);
  let fineField: Float32Array;
  if (morphology) {
    rasterizeSolids(fine, meshes);
    fineField = reformField(fine.cells, fine);
    extendFieldDown(fineField, fine, 0.5);
    const slab = slabField(fine, floor, FLOOR_THICKNESS);
    const flare = planFlare(fineField, fine);
    concaveFlare(fineField, slab, fine, flare.radius);
    clipBelow(fineField, fine, -FLOOR_THICKNESS);
    slab.fill(0);
  } else {
    fineField = new Float32Array(fine.nx * fine.ny * fine.nz);
    for (let z = 0; z < fine.nz; z += 1) {
      for (let y = 0; y < fine.ny; y += 1) {
        for (let x = 0; x < fine.nx; x += 1) {
          const worldX = fine.originX + (x + 0.5) * fine.voxel;
          const worldY = fine.originY + (y + 0.5) * fine.voxel;
          const worldZ = fine.originZ + (z + 0.5) * fine.voxel;
          const ix = Math.max(0, Math.min(grid.nx - 1, Math.round((worldX - grid.originX) / grid.voxel - 0.5)));
          const iy = Math.max(0, Math.min(grid.ny - 1, Math.round((worldY - grid.originY) / grid.voxel - 0.5)));
          const iz = Math.max(0, Math.min(grid.nz - 1, Math.round((worldZ - grid.originZ) / grid.voxel - 0.5)));
          fineField[x + fine.nx * (y + fine.ny * z)] = field[ix + grid.nx * (iy + grid.ny * iz)];
        }
      }
    }
  }
  const fineMesh = await extractSurface({
    values: fineField,
    originX: fine.originX,
    originY: fine.originY,
    originZ: fine.originZ,
    voxel: fine.voxel,
    nx: fine.nx,
    ny: fine.ny,
    nz: fine.nz,
  }, 120_000);
  fineField = new Float32Array(0);
  fine.cells = new Uint8Array(0);
  if (fineMesh.status !== "manifold" || fineMesh.faces === 0) return extracted;
  const upper = await extractSurface(sample, 120_000, { minY: 5 });
  const joined = await booleanUnion(fineMesh.mesh, upper.mesh);
  if (!joined.mesh) return extracted;
  const capped = capFaces(joined.mesh, 160_000, grid.voxel);
  const checked = await isoMeshToBooleanMesh(capped.mesh);
  checked.mesh?.release();
  return {
    mesh: capped.mesh,
    status: checked.status === "ready" ? "manifold" : checked.status,
    faces: capped.mesh.triangles,
    rawFaces: fineMesh.rawFaces + upper.rawFaces,
    simplified: true,
  };
}

async function writeVariant(stage: number, label: string, mesh: IsoMesh) {
  const directory = path.join(BLOCK, `V${stage}`);
  mkdirSync(directory, { recursive: true });
  if (mesh.triangles > 0) await writeObj(path.join(directory, `component-${label}.obj`), mesh);
}

async function unionStage(stage: number, labels: string[], rings: [number, number][][]) {
  const directory = path.join(BLOCK, `V${stage}`);
  const plate = await extrudeRings(rings, FLOOR_THICKNESS);
  await writeObj(path.join(directory, "floor.obj"), plate.mesh);
  let combined = plate.mesh;
  for (const label of labels) {
    const file = path.join(directory, `component-${label}.obj`);
    if (!existsSync(file)) continue;
    const wall = readObj(file);
    const joined = await booleanUnion(combined, wall);
    if (!joined.mesh) {
      console.log(`V${stage} union skipped ${label}: ${joined.reason}`);
      continue;
    }
    combined = joined.mesh;
  }
  const checked = await isoMeshToBooleanMesh(combined);
  const status = checked.status === "ready" ? "manifold" : checked.status;
  checked.mesh?.release();
  if (status === "manifold") await writeObj(path.join(directory, "chunk.obj"), combined);
  console.log(`V${stage} chunk ${status}, ${combined.triangles.toLocaleString()} faces`);
  return { status, faces: combined.triangles, floorFaces: plate.faces };
}

async function main() {
  readDecisions();
  const unionOnly = option("--union");
  if (unionOnly) {
    const stage = Number(unionOnly);
    const outline = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: [number, number][][] };
    const labels = Array.from({ length: 10 }, (_, index) => String(index + 1).padStart(2, "0"));
    const chunk = await unionStage(stage, labels, outline.rings);
    console.log(JSON.stringify(chunk));
    return;
  }
  verifyJunctionRise();
  const from = Number(option("--from") ?? 1);
  const to = Number(option("--to") ?? 3);
  const only = option("--only");
  const catalog = JSON.parse(readFileSync(path.join(BLOCK, "S2", "components.json"), "utf8")) as { components: ComponentRecord[] };
  const zones = loadZones();
  const criteria = criteriaNote();
  const protectedZoneIds = protectedZones();
  const { floor, rings } = loadFloor();
  mkdirSync(PROTECT, { recursive: true });
  writeFileSync(path.join(BLOCK, "room-treatment.json"), `${JSON.stringify({ criteria, classOf: CLASS_OF, bumpFt: BUMP_FT, proposed: ["Exhibition display niches use the work-niche size.", "Private detected pockets are kept.", `Flare radius is the shaft half-thickness, capped at ${PROPOSED_FLARE_CAP_FT} ft.`] }, null, 2)}\n`);
  for (let stage = from; stage <= to; stage += 1) {
    readDecisions();
    const started = Date.now();
    console.log(`stage ${stage}`);
    const rows: unknown[] = [];
    const labels: string[] = [];
    for (const component of catalog.components) {
      const label = String(component.number).padStart(2, "0");
      if (only && only !== label) continue;
      if (Date.now() - started > STAGE_LIMIT_MS) {
        rows.push({ component: label, status: "not started", reason: "Stage reached 55 minutes. Remaining components keep the previous variant." });
        const previous = path.join(BLOCK, `V${stage - 1}`, `component-${label}.obj`);
        if (stage > 1 && existsSync(previous)) {
          mkdirSync(path.join(BLOCK, `V${stage}`), { recursive: true });
          copyFileSync(previous, path.join(BLOCK, `V${stage}`, `component-${label}.obj`));
          labels.push(label);
        }
        continue;
      }
      console.log(`component ${label}`);
      try {
        const meshes = loadRefinedMeshes(component.occupancyIds);
        const box = boundsOf(meshes);
        const grid = gridFor(box, 0.5, CLOSE + THICKEN + PROPOSED_FLARE_CAP_FT + 2);
        const cells = grid.nx * grid.ny * grid.nz;
        console.log(`  grid ${grid.nx}x${grid.ny}x${grid.nz} (${cells.toLocaleString()})`);
        if (cells > 40_000_000) throw new Error(`grid ${cells} cells`);
        rasterizeSolids(grid, meshes);
        const originalField = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
        const originalRuns = runsOf(planAt(originalField, grid, 4), grid);
        const originalCurvature = curvatureOf(concatMeshes(meshes));
        const circulation = holesOf(originalField, grid, floor, zones, protectedZoneIds, new Float32Array(grid.nx * grid.nz)).filter((hole) => hole.category === "b");
        let field = reformField(grid.cells, grid);
        for (const hole of circulation) for (const index of hole.cells) field[index] = Math.min(field[index], -0.4);
        const narrowed = protectCorridors(field, grid, originalRuns);
        if (narrowed.length > 0) console.log(`  corridors held: ${narrowed.length}`);
        let pocketKept: unknown[] = [];
        let pocketDropped: unknown[] = [];
        let pocketWeight = new Float32Array(grid.nx * grid.nz);
        if (stage >= 2) {
          const pockets = pocketsOf(field, grid, floor, zones);
          pocketKept = pockets.kept;
          pocketDropped = pockets.dropped;
          pocketWeight = pockets.weight;
          applyOpening(field, grid, zones, pocketWeight);
          const narrowedAgain = protectCorridors(field, grid, originalRuns);
          narrowed.push(...narrowedAgain);
        }
        let holes: Hole[] = [];
        if (stage >= 3) {
          holes = holesOf(field, grid, floor, zones, protectedZoneIds, pocketWeight);
          closeHoles(field, holes);
          const narrowedAgain = protectCorridors(field, grid, originalRuns);
          narrowed.push(...narrowedAgain);
        }
        extendFieldDown(field, grid, 0.5);
        dropToSlab(field, grid);
        const slab = slabField(grid, floor, FLOOR_THICKNESS);
        const flare = planFlare(field, grid);
        concaveFlare(field, slab, grid, flare.radius);
        clipBelow(field, grid, -FLOOR_THICKNESS);
        const flareMeasure = measureFlare(field, grid, flare.radius);
        const contact = floorContact(field, grid);
        if (contact.ratio < 0.9) console.log(`  floor contact ${contact.ratio.toFixed(2)} after the drop to the slab`);
        const thickness = thicknessOf(field, grid);
        let extracted = await extractMesh(field, grid, meshes, floor, false, false);
        let correction = false;
        if (extracted.status !== "manifold" || extracted.faces === 0) {
          correction = true;
          console.log(`  extract ${extracted.status}, one correction`);
          blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, 0.35);
          extracted = await extractMesh(field, grid, meshes, floor, true, false);
        }
        const moved = movementOf(extracted.mesh, originalField, grid);
        const curvature = curvatureOf(extracted.mesh);
        if ((extracted.status !== "manifold" || extracted.faces === 0) && stage > 1) {
          const previous = path.join(BLOCK, `V${stage - 1}`, `component-${label}.obj`);
          if (existsSync(previous)) copyFileSync(previous, path.join(BLOCK, `V${stage}`, `component-${label}.obj`));
          rows.push({ component: label, status: "kept previous", correction, error: extracted.status });
        } else if (extracted.faces > 0) {
          await writeVariant(stage, label, extracted.mesh);
          labels.push(label);
          const counts = { a: 0, b: 0, c: 0, d: 0 };
          for (const hole of holes) counts[hole.category] += 1;
          rows.push({
            component: label,
            faces: extracted.faces,
            manifold: extracted.status,
            curvature,
            originalCurvature,
            curvatureRatio: originalCurvature > 0 ? curvature / originalCurvature : null,
            thickness,
            movement: stage === 1 ? moved : { excluded: "Bump removal and the flare are outside the 2.5 ft reformation guard.", ...moved },
            floorContact: contact,
            flare: { ...flareMeasure, designed: flare.samples, cappedPieces: flare.capped, joins: flare.joins },
            circulationKept: circulation.map(({ cells, ...hole }) => hole),
            corridorsHeld: narrowed,
            pocketsKept: pocketKept,
            pocketsDropped: pocketDropped,
            holes: counts,
            holeRecords: holes.map(({ cells, ...hole }) => hole),
            correction,
          });
          console.log(`  ${extracted.status} ${extracted.faces.toLocaleString()} faces, thickness ${thickness.median.toFixed(2)} / ${thickness.p10.toFixed(2)}, flare rise ${flareMeasure.riseMedian.toFixed(2)} reach ${flareMeasure.reachMedian.toFixed(2)}`);
        }
        field = new Float32Array(0);
        grid.cells = new Uint8Array(0);
        slab.fill(0);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.log(`  failed: ${message}`);
        const previous = stage > 1 ? path.join(BLOCK, `V${stage - 1}`, `component-${label}.obj`) : "";
        if (previous && existsSync(previous)) {
          mkdirSync(path.join(BLOCK, `V${stage}`), { recursive: true });
          copyFileSync(previous, path.join(BLOCK, `V${stage}`, `component-${label}.obj`));
          labels.push(label);
        }
        rows.push({ component: label, status: "exception", error: message });
      }
    }
    const chunk = labels.length > 0 ? await unionStage(stage, labels, rings) : { status: "empty", faces: 0, floorFaces: 0 };
    const directory = path.join(BLOCK, `V${stage}`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "report.json"), `${JSON.stringify({ stage, chunk, rows, criteria }, null, 2)}\n`);
    report.stages[String(stage)] = { chunk, components: rows.length };
    console.log(`stage ${stage} done in ${((Date.now() - started) / 60000).toFixed(1)} min`);
  }
  writeFileSync(path.join(BLOCK, "stage-report.json"), `${JSON.stringify(report, null, 2)}\n`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
