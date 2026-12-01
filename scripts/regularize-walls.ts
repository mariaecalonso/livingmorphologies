import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { booleanUnion, booleanVolume, isoMeshToBooleanMesh } from "@/lib/skill4/boolean-adapter";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { groupComponents, loadRefinedMeshes } from "@/lib/interpretation/reformation/components";
import { capFaces, extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { baseBlendRadii, clipBelow, extendFieldDown, floorFromOutline, polynomialSmoothUnionVarying, slabField, type ChunkFloor } from "@/lib/interpretation/reformation/floor";
import { readChunk, type ReformParameters } from "@/lib/interpretation/reformation/parameters";
import { blurField, gridFor, maskFromField, openField, rasterizeSolids, signedDistance, type OccupancyGrid } from "@/lib/interpretation/reformation/volume";

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Plan = { originX: number; originZ: number; voxel: number; nx: number; nz: number; cells: Uint8Array };
type Pocket = {
  id: string;
  x: number;
  z: number;
  area: number;
  depth: number;
  mouth: number;
  azimuth: number;
  height: number | null;
  heightLabel: string;
  zoneId: string;
  zoneName: string;
  roomId: string;
  roomName: string;
  openEdge: string;
  component: string;
  proposal: "keep" | "regularize";
  reason: string;
  borderline: boolean;
  roundness: number;
  cup: boolean;
  ring: [number, number][];
};

const ROOT = process.cwd();
const S2 = path.join(ROOT, "data", "interpretation", "reformed", "studio-block", "S2");
const OUT = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const ROOM_ORDER = ["private-staff-lobby", "architecture-design-studio", "product-design-studio", "prototyping-fabrication-lab", "interdisciplinary-collaboration-hub", "biological-research-lab"];

function option(name: string) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value.`);
  return value;
}

function feet(name: string, fallback: number, allowZero = false) {
  const value = option(name);
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || (!allowZero && number === 0)) throw new Error(`${name} must be a number of feet.`);
  return number;
}

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const [, x, y, z] = line.split(/\s+/);
      positions.push(Number(x), Number(y), Number(z));
    } else if (line.startsWith("f ")) {
      const parts = line.trim().split(/\s+/);
      indices.push(Number(parts[1]) - 1, Number(parts[2]) - 1, Number(parts[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function sectionAt(meshes: Mesh[], y: number, voxel: number): Plan {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const mesh of meshes) {
    for (let index = 0; index < mesh.positions.length; index += 3) {
      minX = Math.min(minX, mesh.positions[index]);
      minZ = Math.min(minZ, mesh.positions[index + 2]);
      maxX = Math.max(maxX, mesh.positions[index]);
      maxZ = Math.max(maxZ, mesh.positions[index + 2]);
    }
  }
  const originX = Math.floor((minX - 1) / voxel) * voxel;
  const originZ = Math.floor((minZ - 1) / voxel) * voxel;
  const nx = Math.max(1, Math.ceil((maxX + 1 - originX) / voxel));
  const nz = Math.max(1, Math.ceil((maxZ + 1 - originZ) / voxel));
  const grid: OccupancyGrid = { originX, originY: y - voxel / 2, originZ, voxel, nx, ny: 1, nz, cells: new Uint8Array(nx * nz), oddColumns: 0 };
  rasterizeSolids(grid, meshes.map((mesh, index) => ({ id: String(index), faces: mesh.indices.length / 3, minX, minY: y, minZ, maxX, maxY: y, maxZ, ...mesh })));
  return { originX, originZ, voxel, nx, nz, cells: grid.cells };
}

function closeMask(mask: Uint8Array, nx: number, nz: number, voxel: number, radius: number) {
  let field = signedDistance(mask, nx, 1, nz, voxel);
  let grown = maskFromField(field, -radius);
  field = signedDistance(grown, nx, 1, nz, voxel);
  return maskFromField(field, radius);
}

function openMask(mask: Uint8Array, nx: number, nz: number, voxel: number, radius: number) {
  let field = signedDistance(mask, nx, 1, nz, voxel);
  let shrunk = maskFromField(field, radius);
  field = signedDistance(shrunk, nx, 1, nz, voxel);
  return maskFromField(field, -radius);
}

function partsOf(nx: number, nz: number, accept: (index: number) => boolean) {
  const seen = new Uint8Array(nx * nz);
  const parts: number[][] = [];
  for (let start = 0; start < seen.length; start += 1) {
    if (seen[start] || !accept(start)) continue;
    const cells: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const current = stack.pop()!;
      cells.push(current);
      const x = current % nx;
      const z = (current - x) / nx;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ix = x + dx;
        const iz = z + dz;
        if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
        const next = ix + nx * iz;
        if (seen[next] || !accept(next)) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    parts.push(cells);
  }
  return parts;
}

function insideRing(points: readonly { x: number; z: number }[], x: number, z: number) {
  let inside = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const a = points[index];
    const b = points[previous];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z + 0) + a.x) inside = !inside;
  }
  return inside;
}

function ringOf(cells: number[], plan: Plan) {
  const member = new Set(cells);
  const next = new Map<string, string>();
  const point = (x: number, z: number) => `${x},${z}`;
  const sides = [[1, 0, 1, 0, 1, 1], [0, 1, 1, 1, 0, 1], [-1, 0, 0, 1, 0, 0], [0, -1, 0, 0, 1, 0]];
  for (const index of cells) {
    const x = index % plan.nx;
    const z = (index - x) / plan.nx;
    for (const [dx, dz, ax, az, bx, bz] of sides) {
      const ix = x + dx;
      const iz = z + dz;
      if (ix >= 0 && iz >= 0 && ix < plan.nx && iz < plan.nz && member.has(ix + plan.nx * iz)) continue;
      next.set(point(x + ax, z + az), point(x + bx, z + bz));
    }
  }
  let longest: string[] = [];
  const used = new Set<string>();
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop = [start];
    used.add(start);
    let cursor = next.get(start);
    while (cursor && cursor !== start && !used.has(cursor)) {
      loop.push(cursor);
      used.add(cursor);
      cursor = next.get(cursor);
    }
    if (loop.length > longest.length) longest = loop;
  }
  return longest.map((token) => {
    const [x, z] = token.split(",").map(Number);
    return [plan.originX + x * plan.voxel, plan.originZ + z * plan.voxel] as [number, number];
  });
}

function segmentDistance(x: number, z: number, points: [number, number][]) {
  let best = Infinity;
  for (let index = 1; index < points.length; index += 1) {
    const ax = points[index - 1][0];
    const az = points[index - 1][1];
    const bx = points[index][0];
    const bz = points[index][1];
    const dx = bx - ax;
    const dz = bz - az;
    const length = dx * dx + dz * dz || 1;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / length));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

function buildHits(meshes: Mesh[]) {
  const cell = 8;
  const buckets = new Map<string, number[]>();
  for (let meshIndex = 0; meshIndex < meshes.length; meshIndex += 1) {
    const mesh = meshes[meshIndex];
    for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
      let minX = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxZ = -Infinity;
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = mesh.indices[triangle + corner] * 3;
        minX = Math.min(minX, mesh.positions[vertex]);
        maxX = Math.max(maxX, mesh.positions[vertex]);
        minZ = Math.min(minZ, mesh.positions[vertex + 2]);
        maxZ = Math.max(maxZ, mesh.positions[vertex + 2]);
      }
      for (let x = Math.floor(minX / cell); x <= Math.floor(maxX / cell); x += 1) {
        for (let z = Math.floor(minZ / cell); z <= Math.floor(maxZ / cell); z += 1) {
          const key = `${meshIndex}:${x}:${z}`;
          const list = buckets.get(key);
          if (list) list.push(triangle);
          else buckets.set(key, [triangle]);
        }
      }
    }
  }
  return { cell, buckets };
}

function clearHeight(hits: ReturnType<typeof buildHits>, meshes: Mesh[], x: number, z: number) {
  const ix = Math.floor(x / hits.cell);
  const iz = Math.floor(z / hits.cell);
  let best = Infinity;
  for (let meshIndex = 0; meshIndex < meshes.length; meshIndex += 1) {
    const list = hits.buckets.get(`${meshIndex}:${ix}:${iz}`);
    if (!list) continue;
    const mesh = meshes[meshIndex];
    for (const triangle of list) {
      const ia = mesh.indices[triangle] * 3;
      const ib = mesh.indices[triangle + 1] * 3;
      const ic = mesh.indices[triangle + 2] * 3;
      const ax = mesh.positions[ia];
      const az = mesh.positions[ia + 2];
      const bx = mesh.positions[ib];
      const bz = mesh.positions[ib + 2];
      const cx = mesh.positions[ic];
      const cz = mesh.positions[ic + 2];
      const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(den) < 1e-6) continue;
      const a = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / den;
      const b = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / den;
      const c = 1 - a - b;
      if (a < -1e-3 || b < -1e-3 || c < -1e-3) continue;
      const y = a * mesh.positions[ia + 1] + b * mesh.positions[ib + 1] + c * mesh.positions[ic + 1];
      if (y > 3.2 && y < best) best = y;
    }
  }
  if (!Number.isFinite(best) || best - 3 >= 20) return { height: null, heightLabel: "20+" };
  return { height: best - 3, heightLabel: (best - 3).toFixed(1) };
}

function detect(parameters: ReformParameters) {
  const files = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"].map((label) => ({ label, mesh: readObj(path.join(S2, `component-${label}.obj`)) }));
  const plan = sectionAt(files.map((item) => item.mesh), 3, 0.5);
  const closed = closeMask(plan.cells, plan.nx, plan.nz, plan.voxel, 8);
  const bay = (index: number) => closed[index] === 1 && plan.cells[index] === 0;
  const zones = (JSON.parse(readFileSync(path.join(ROOT, "data", "skill5", "designer-zoning.json"), "utf8")) as { regions: { id: string; name: string; points: { x: number; z: number }[] }[] }).regions;
  const rooms = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "room-locations.json"), "utf8")) as { rooms: { roomId: string; zoneIds: string[] }[] };
  const edges = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-open-edges.json"), "utf8")) as { id: string; points: [number, number][] }[];
  const componentPlans = files.map((item) => ({ label: item.label, plan: sectionAt([item.mesh], 3, 0.5) }));
  const bumps = componentPlans.map((item) => {
    const opened = openMask(item.plan.cells, item.plan.nx, item.plan.nz, item.plan.voxel, 1);
    const pieces = partsOf(item.plan.nx, item.plan.nz, (index) => item.plan.cells[index] === 1 && opened[index] === 0);
    const small = pieces.filter((cells) => cells.length * item.plan.voxel * item.plan.voxel >= 1);
    return { label: item.label, count: small.length, area: small.reduce((sum, cells) => sum + cells.length, 0) * item.plan.voxel * item.plan.voxel };
  }).sort((a, b) => b.count - a.count || b.area - a.area);
  const hits = buildHits(files.map((item) => item.mesh));
  const found: Pocket[] = [];
  for (const cells of partsOf(plan.nx, plan.nz, bay)) {
    const area = cells.length * plan.voxel * plan.voxel;
    if (area < 1) continue;
    const member = new Set(cells);
    const mouthCells: number[] = [];
    let edgeCount = new Map<number, number>();
    for (const index of cells) {
      const x = index % plan.nx;
      const z = (index - x) / plan.nx;
      let mouth = false;
      let edgesHere = 0;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ix = x + dx;
        const iz = z + dz;
        const outside = ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz || (!member.has(ix + plan.nx * iz) && closed[ix + plan.nx * iz] === 0);
        if (!outside) continue;
        mouth = true;
        edgesHere += 1;
      }
      if (mouth) {
        mouthCells.push(index);
        edgeCount.set(index, edgesHere);
      }
    }
    if (mouthCells.length === 0) continue;
    const mouthSet = new Set(mouthCells);
    const mouthParts = partsOf(plan.nx, plan.nz, (index) => mouthSet.has(index));
    let mouth = 0;
    let mouthAt = mouthParts[0];
    for (const part of mouthParts) {
      const width = part.reduce((sum, index) => sum + (edgeCount.get(index) ?? 0), 0) * plan.voxel;
      if (width > mouth) {
        mouth = width;
        mouthAt = part;
      }
    }
    const seen = new Uint8Array(plan.nx * plan.nz);
    const queue = mouthCells.slice();
    for (const index of mouthCells) seen[index] = 1;
    let head = 0;
    let depth = 0;
    while (head < queue.length) {
      const index = queue[head];
      head += 1;
      const x = index % plan.nx;
      const z = (index - x) / plan.nx;
      const next = seen[index] + 1;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const neighbor = x + dx + plan.nx * (z + dz);
        if (!member.has(neighbor) || seen[neighbor]) continue;
        seen[neighbor] = next;
        if ((next - 1) * plan.voxel > depth) depth = (next - 1) * plan.voxel;
        queue.push(neighbor);
      }
    }
    depth += plan.voxel * 0.5;
    const edge = new Uint8Array(plan.nx * plan.nz);
    const distance = new Int16Array(plan.nx * plan.nz);
    const grow: number[] = [];
    for (const index of cells) {
      const x = index % plan.nx;
      const z = (index - x) / plan.nx;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ix = x + dx;
        const iz = z + dz;
        if (ix >= 0 && iz >= 0 && ix < plan.nx && iz < plan.nz && member.has(ix + plan.nx * iz)) continue;
        edge[index] = 1;
        break;
      }
    }
    for (let index = 0; index < edge.length; index += 1) if (edge[index]) {
      distance[index] = 1;
      grow.push(index);
    }
    let radiusSteps = 1;
    let cursor = 0;
    while (cursor < grow.length) {
      const index = grow[cursor];
      cursor += 1;
      const x = index % plan.nx;
      const z = (index - x) / plan.nx;
      const next = distance[index] + 1;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const neighbor = x + dx + plan.nx * (z + dz);
        if (!member.has(neighbor) || distance[neighbor]) continue;
        distance[neighbor] = next;
        if (next > radiusSteps) radiusSteps = next;
        grow.push(neighbor);
      }
    }
    const inscribed = Math.max(0, (radiusSteps - 0.5) * 2 * plan.voxel);
    const roundness = mouth > 0 ? Math.min(1.5, inscribed / mouth) : 0;
    let sx = 0;
    let sz = 0;
    for (const index of cells) {
      sx += plan.originX + (index % plan.nx + 0.5) * plan.voxel;
      sz += plan.originZ + ((index - (index % plan.nx)) / plan.nx + 0.5) * plan.voxel;
    }
    const x = sx / cells.length;
    const z = sz / cells.length;
    let mx = 0;
    let mz = 0;
    for (const index of mouthAt) {
      mx += plan.originX + (index % plan.nx + 0.5) * plan.voxel;
      mz += plan.originZ + ((index - (index % plan.nx)) / plan.nx + 0.5) * plan.voxel;
    }
    mx /= mouthAt.length;
    mz /= mouthAt.length;
    const azimuth = (Math.atan2(mz - z, mx - x) * 180) / Math.PI;
    const tall = clearHeight(hits, files.map((item) => item.mesh), x, z);
    const zone = zones.find((item) => insideRing(item.points, x, z));
    const owners = zone ? rooms.rooms.filter((room) => room.zoneIds.includes(zone.id)) : [];
    const room = ROOM_ORDER.map((id) => owners.find((item) => item.roomId === id)).find(Boolean) ?? owners[0];
    let openEdge = "";
    let openDistance = Infinity;
    for (const edge of edges) {
      const distance = segmentDistance(mx, mz, edge.points);
      if (distance < openDistance) {
        openDistance = distance;
        openEdge = edge.id;
      }
    }
    if (openDistance > 8) openEdge = "";
    const votes = new Map<string, number>();
    for (const index of cells) {
      const wx = plan.originX + (index % plan.nx + 0.5) * plan.voxel;
      const wz = plan.originZ + ((index - (index % plan.nx)) / plan.nx + 0.5) * plan.voxel;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const px = wx + dx * plan.voxel;
        const pz = wz + dz * plan.voxel;
        for (const item of componentPlans) {
          const ix = Math.floor((px - item.plan.originX) / item.plan.voxel);
          const iz = Math.floor((pz - item.plan.originZ) / item.plan.voxel);
          if (ix < 0 || iz < 0 || ix >= item.plan.nx || iz >= item.plan.nz) continue;
          if (item.plan.cells[ix + item.plan.nx * iz] === 1) votes.set(item.label, (votes.get(item.label) ?? 0) + 1);
        }
      }
    }
    const component = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
    const reasons: string[] = [];
    if (depth < parameters.pocketMinDepth) reasons.push(`depth ${depth.toFixed(1)} < ${parameters.pocketMinDepth}`);
    if (mouth < parameters.pocketMinMouth) reasons.push(`mouth ${mouth.toFixed(1)} < ${parameters.pocketMinMouth}`);
    if (mouth > parameters.pocketMaxMouth) reasons.push(`mouth ${mouth.toFixed(1)} > ${parameters.pocketMaxMouth}`);
    if (!(tall.heightLabel === "20+" || (tall.height ?? 0) >= parameters.pocketMinHeight)) reasons.push(`height ${tall.heightLabel} < ${parameters.pocketMinHeight}`);
    found.push({
      id: "",
      x, z, area, depth, mouth, azimuth,
      height: tall.height,
      heightLabel: tall.heightLabel,
      zoneId: zone?.id ?? "",
      zoneName: zone?.name ?? "outside a zone",
      roomId: room?.roomId ?? "",
      roomName: room?.roomId ?? "outside a room",
      openEdge,
      component,
      proposal: reasons.length ? "regularize" : "keep",
      reason: reasons.join("; "),
      borderline: depth >= 2.5 && depth <= 5,
      roundness,
      cup: roundness >= 0.8 && depth >= 2,
      ring: ringOf(cells, plan),
    });
  }
  const latent = found.filter((pocket) => pocket.area < 2);
  const pockets = found.filter((pocket) => pocket.area >= 2);
  const used = new Map<string, number>();
  for (const pocket of pockets.concat(latent).sort((a, b) => a.x - b.x || a.z - b.z)) {
    const base = `p${Math.round(pocket.x)}-${Math.round(pocket.z)}`;
    const count = used.get(base) ?? 0;
    used.set(base, count + 1);
    pocket.id = count === 0 ? base : `${base}-${count + 1}`;
  }
  return { pockets, latent, bumps };
}

function bandGrid(bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, voxel: number, pad: number, minY: number, maxY: number): OccupancyGrid {
  const originX = Math.floor((bounds.minX - pad) / voxel) * voxel;
  const originZ = Math.floor((bounds.minZ - pad) / voxel) * voxel;
  const originY = Math.floor(minY / voxel) * voxel;
  const nx = Math.max(1, Math.ceil((bounds.maxX + pad - originX) / voxel));
  const nz = Math.max(1, Math.ceil((bounds.maxZ + pad - originZ) / voxel));
  const ny = Math.max(1, Math.ceil((maxY - originY) / voxel));
  return { originX, originY, originZ, voxel, nx, ny, nz, cells: new Uint8Array(nx * ny * nz), oddColumns: 0 };
}

function thicken(cells: Uint8Array, nx: number, ny: number, nz: number, voxel: number, parameters: ReformParameters) {
  let field = signedDistance(cells, nx, ny, nz, voxel);
  let mask = maskFromField(field, -parameters.closeRadius);
  field = signedDistance(mask, nx, ny, nz, voxel);
  mask = maskFromField(field, parameters.closeRadius);
  field = signedDistance(mask, nx, ny, nz, voxel);
  mask = maskFromField(field, -parameters.thickenRadius);
  return signedDistance(mask, nx, ny, nz, voxel);
}

function finish(thick: Float32Array, grid: OccupancyGrid, floor: ChunkFloor, openRadius: number, sigma: number, parameters: ReformParameters) {
  let field = openField(thick.slice(), grid.nx, grid.ny, grid.nz, grid.voxel, openRadius);
  extendFieldDown(field, grid, 0.5);
  const blend = baseBlendRadii(field, grid, parameters.junctionScale, parameters.junctionMin, parameters.junctionMax);
  const slab = slabField(grid, floor, parameters.floorThickness);
  polynomialSmoothUnionVarying(field, slab, blend.radii);
  clipBelow(field, grid, -parameters.floorThickness);
  blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, sigma);
  return field;
}

function mix(field: Float32Array, original: Float32Array, grid: OccupancyGrid, weights: Float32Array) {
  const { nx, ny, nz } = grid;
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const weight = weights[x + nx * z];
      if (weight <= 0) continue;
      for (let y = 0; y < ny; y += 1) {
        const index = x + nx * (y + ny * z);
        field[index] = field[index] * (1 - weight) + original[index] * weight;
      }
    }
  }
}

function protectWeights(grid: OccupancyGrid, pockets: Pocket[], protect: number) {
  const weights = new Float32Array(grid.nx * grid.nz);
  const inside = new Uint8Array(weights.length);
  for (let z = 0; z < grid.nz; z += 1) {
    const worldZ = grid.originZ + (z + 0.5) * grid.voxel;
    for (let x = 0; x < grid.nx; x += 1) {
      const worldX = grid.originX + (x + 0.5) * grid.voxel;
      if (pockets.some((pocket) => pocket.ring.length > 2 && insideRing(pocket.ring.map(([px, pz]) => ({ x: px, z: pz })), worldX, worldZ))) inside[x + grid.nx * z] = 1;
    }
  }
  const distance = new Float32Array(inside.length);
  distance.fill(1e6);
  const queue: number[] = [];
  for (let index = 0; index < inside.length; index += 1) if (inside[index]) {
    distance[index] = 0;
    queue.push(index);
  }
  let head = 0;
  while (head < queue.length) {
    const index = queue[head];
    head += 1;
    if (distance[index] >= protect + 2) continue;
    const x = index % grid.nx;
    const z = (index - x) / grid.nx;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ix = x + dx;
      const iz = z + dz;
      if (ix < 0 || iz < 0 || ix >= grid.nx || iz >= grid.nz) continue;
      const next = ix + grid.nx * iz;
      const step = distance[index] + grid.voxel;
      if (distance[next] <= step) continue;
      distance[next] = step;
      queue.push(next);
    }
  }
  for (let index = 0; index < weights.length; index += 1) {
    if (distance[index] <= protect) weights[index] = 1;
    else if (distance[index] < protect + 2) weights[index] = 1 - (distance[index] - protect) / 2;
  }
  return weights;
}

function sampleCoarse(field: Float32Array, grid: OccupancyGrid, x: number, y: number, z: number) {
  const ix = Math.min(grid.nx - 1, Math.max(0, Math.round((x - grid.originX) / grid.voxel - 0.5)));
  const iy = Math.min(grid.ny - 1, Math.max(0, Math.round((y - grid.originY) / grid.voxel - 0.5)));
  const iz = Math.min(grid.nz - 1, Math.max(0, Math.round((z - grid.originZ) / grid.voxel - 0.5)));
  return field[ix + grid.nx * (iy + grid.ny * iz)];
}

function featherTop(field: Float32Array, grid: OccupancyGrid, coarse: Float32Array, coarseGrid: OccupancyGrid) {
  for (let z = 0; z < grid.nz; z += 1) {
    for (let y = 0; y < grid.ny; y += 1) {
      const worldY = grid.originY + (y + 0.5) * grid.voxel;
      if (worldY < 5) continue;
      const weight = Math.min(1, worldY - 5);
      for (let x = 0; x < grid.nx; x += 1) {
        const index = x + grid.nx * (y + grid.ny * z);
        field[index] = field[index] * (1 - weight) + sampleCoarse(coarse, coarseGrid, grid.originX + (x + 0.5) * grid.voxel, worldY, grid.originZ + (z + 0.5) * grid.voxel) * weight;
      }
    }
  }
}

function thicknessOf(field: Float32Array, grid: OccupancyGrid) {
  const samples: number[] = [];
  for (let z = 0; z < grid.nz; z += 1) {
    for (let x = 0; x < grid.nx; x += 1) {
      let peak = 0;
      for (let y = 0; y < grid.ny; y += 1) {
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        if (worldY < 1 || worldY > 12) continue;
        peak = Math.max(peak, field[x + grid.nx * (y + grid.ny * z)]);
      }
      if (peak > 0.2) samples.push(peak * 2);
    }
  }
  samples.sort((a, b) => a - b);
  if (samples.length === 0) return { median: 0, p10: 0 };
  return { median: samples[Math.floor(samples.length / 2)], p10: samples[Math.floor(samples.length * 0.1)] };
}

async function extractBoth(fine: Float32Array, fineGrid: OccupancyGrid, coarse: Float32Array, coarseGrid: OccupancyGrid) {
  const fineMesh = await extractSurface({ values: fine, originX: fineGrid.originX, originY: fineGrid.originY, originZ: fineGrid.originZ, voxel: fineGrid.voxel, nx: fineGrid.nx, ny: fineGrid.ny, nz: fineGrid.nz });
  const upper = await extractSurface({ values: coarse, originX: coarseGrid.originX, originY: coarseGrid.originY, originZ: coarseGrid.originZ, voxel: coarseGrid.voxel, nx: coarseGrid.nx, ny: coarseGrid.ny, nz: coarseGrid.nz }, 150_000, { minY: 5.5 });
  if (fineMesh.status !== "manifold" || fineMesh.faces === 0) return extractSurface({ values: coarse, originX: coarseGrid.originX, originY: coarseGrid.originY, originZ: coarseGrid.originZ, voxel: coarseGrid.voxel, nx: coarseGrid.nx, ny: coarseGrid.ny, nz: coarseGrid.nz });
  const joined = await booleanUnion(fineMesh.mesh, upper.mesh);
  if (joined.status !== "ready" || !joined.mesh) return extractSurface({ values: coarse, originX: coarseGrid.originX, originY: coarseGrid.originY, originZ: coarseGrid.originZ, voxel: coarseGrid.voxel, nx: coarseGrid.nx, ny: coarseGrid.ny, nz: coarseGrid.nz });
  const capped = capFaces(joined.mesh, 150_000, coarseGrid.voxel);
  const checked = await isoMeshToBooleanMesh(capped.mesh);
  checked.mesh?.release();
  return { mesh: capped.mesh, status: checked.status === "ready" ? "manifold" : checked.status, faces: capped.mesh.triangles, rawFaces: fineMesh.rawFaces + upper.rawFaces, simplified: true };
}

function pointTriangle(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  const d3 = abx * abx + aby * aby + abz * abz;
  const d4 = abx * acx + aby * acy + abz * acz;
  const d5 = acx * acx + acy * acy + acz * acz;
  const den = d3 * d5 - d4 * d4 || 1e-8;
  let v = (d5 * d1 - d4 * d2) / den;
  let w = (d3 * d2 - d4 * d1) / den;
  let u = 1 - v - w;
  if (u < 0 || v < 0 || w < 0) {
    u = Math.min(1, Math.max(0, u));
    v = Math.min(1, Math.max(0, v));
    w = Math.min(1, Math.max(0, w));
    const sum = u + v + w || 1;
    u /= sum;
    v /= sum;
    w /= sum;
  }
  return Math.hypot(px - (ax * u + bx * v + cx * w), py - (ay * u + by * v + cy * w), pz - (az * u + bz * v + cz * w));
}

function maxMovement(moving: IsoMesh, reference: IsoMesh) {
  if (moving.positions.length === 0 || reference.indices.length === 0) return 0;
  const cell = 8;
  const buckets = new Map<string, number[]>();
  const pos = reference.positions;
  const idx = reference.indices;
  for (let triangle = 0; triangle < idx.length; triangle += 3) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = idx[triangle + corner] * 3;
      minX = Math.min(minX, pos[vertex]);
      maxX = Math.max(maxX, pos[vertex]);
      minY = Math.min(minY, pos[vertex + 1]);
      maxY = Math.max(maxY, pos[vertex + 1]);
      minZ = Math.min(minZ, pos[vertex + 2]);
      maxZ = Math.max(maxZ, pos[vertex + 2]);
    }
    for (let x = Math.floor(minX / cell); x <= Math.floor(maxX / cell); x += 1) {
      for (let y = Math.floor(minY / cell); y <= Math.floor(maxY / cell); y += 1) {
        for (let z = Math.floor(minZ / cell); z <= Math.floor(maxZ / cell); z += 1) {
          const key = `${x}:${y}:${z}`;
          const list = buckets.get(key);
          if (list) list.push(triangle);
          else buckets.set(key, [triangle]);
        }
      }
    }
  }
  let max = 0;
  const stride = Math.max(3, Math.floor(moving.positions.length / 24000) * 3);
  for (let index = 0; index < moving.positions.length; index += stride) {
    const x = moving.positions[index];
    const y = moving.positions[index + 1];
    const z = moving.positions[index + 2];
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const list = buckets.get(`${Math.floor(x / cell) + dx}:${Math.floor(y / cell) + dy}:${Math.floor(z / cell) + dz}`);
          if (!list) continue;
          for (const triangle of list) {
            const ia = idx[triangle] * 3;
            const ib = idx[triangle + 1] * 3;
            const ic = idx[triangle + 2] * 3;
            best = Math.min(best, pointTriangle(x, y, z, pos[ia], pos[ia + 1], pos[ia + 2], pos[ib], pos[ib + 1], pos[ib + 2], pos[ic], pos[ic + 1], pos[ic + 2]));
          }
        }
      }
    }
    if (best > max) max = best;
  }
  return Number.isFinite(max) ? max : 0;
}

function lostContact(mesh: IsoMesh) {
  if (mesh.positions.length === 0) return 0;
  const keyOf = (x: number, y: number, z: number) => `${Math.round(x * 20)}:${Math.round(y * 20)}:${Math.round(z * 20)}`;
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    let cursor = key;
    while (parent.get(cursor) !== cursor) cursor = parent.get(cursor)!;
    return cursor;
  };
  const unite = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  const minY = new Map<string, number>();
  const maxY = new Map<string, number>();
  const pos = mesh.positions;
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const keys = [0, 1, 2].map((corner) => {
      const vertex = mesh.indices[triangle + corner] * 3;
      const key = keyOf(pos[vertex], pos[vertex + 1], pos[vertex + 2]);
      if (!parent.has(key)) parent.set(key, key);
      minY.set(key, Math.min(minY.get(key) ?? Infinity, pos[vertex + 1]));
      maxY.set(key, Math.max(maxY.get(key) ?? -Infinity, pos[vertex + 1]));
      return key;
    });
    unite(keys[0], keys[1]);
    unite(keys[0], keys[2]);
  }
  const groups = new Map<string, { min: number; max: number }>();
  for (const key of parent.keys()) {
    const root = find(key);
    const group = groups.get(root) ?? { min: Infinity, max: -Infinity };
    group.min = Math.min(group.min, minY.get(key) ?? Infinity);
    group.max = Math.max(group.max, maxY.get(key) ?? -Infinity);
    groups.set(root, group);
  }
  return [...groups.values()].filter((group) => group.max > 2 && group.min > 0.25).length;
}

function holeClasses(mesh: IsoMesh) {
  const classes = { under2: 0, twoTo4: 0, fourTo6: 0, over6: 0 };
  if (mesh.positions.length === 0) return classes;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  let maxY = 0;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    maxX = Math.max(maxX, mesh.positions[index]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
    maxY = Math.max(maxY, mesh.positions[index + 1]);
  }
  const holes: { x: number; z: number; y: number; width: number }[] = [];
  for (let y = 1; y < maxY; y += 1) {
    const plan = sectionAt([mesh], y, 0.5);
    const outside = new Uint8Array(plan.cells.length);
    const stack: number[] = [];
    for (let x = 0; x < plan.nx; x += 1) {
      stack.push(x, x + plan.nx * (plan.nz - 1));
    }
    for (let z = 0; z < plan.nz; z += 1) stack.push(z * plan.nx, plan.nx - 1 + z * plan.nx);
    while (stack.length) {
      const index = stack.pop()!;
      if (outside[index] || plan.cells[index]) continue;
      outside[index] = 1;
      const x = index % plan.nx;
      const z = (index - x) / plan.nx;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ix = x + dx;
        const iz = z + dz;
        if (ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz) continue;
        stack.push(ix + plan.nx * iz);
      }
    }
    for (const cells of partsOf(plan.nx, plan.nz, (index) => plan.cells[index] === 0 && outside[index] === 0)) {
      if (cells.length < 4) continue;
      const mask = new Uint8Array(plan.cells.length);
      for (const index of cells) mask[index] = 1;
      const field = signedDistance(mask, plan.nx, 1, plan.nz, plan.voxel);
      let peak = 0;
      let sx = 0;
      let sz = 0;
      for (const index of cells) {
        peak = Math.max(peak, field[index]);
        sx += plan.originX + (index % plan.nx + 0.5) * plan.voxel;
        sz += plan.originZ + ((index - (index % plan.nx)) / plan.nx + 0.5) * plan.voxel;
      }
      const width = peak * 2;
      if (width < 1) continue;
      holes.push({ x: sx / cells.length, z: sz / cells.length, y, width });
    }
  }
  const used = new Uint8Array(holes.length);
  for (let index = 0; index < holes.length; index += 1) {
    if (used[index]) continue;
    const cluster = [index];
    used[index] = 1;
    let width = holes[index].width;
    for (let cursor = 0; cursor < cluster.length; cursor += 1) {
      const seed = holes[cluster[cursor]];
      for (let other = 0; other < holes.length; other += 1) {
        if (used[other]) continue;
        if (Math.hypot(seed.x - holes[other].x, seed.z - holes[other].z) > 4) continue;
        if (Math.abs(seed.y - holes[other].y) > 2.5) continue;
        used[other] = 1;
        cluster.push(other);
        width = Math.min(width, holes[other].width);
      }
    }
    if (width < 2) classes.under2 += 1;
    else if (width < 4) classes.twoTo4 += 1;
    else if (width < 6) classes.fourTo6 += 1;
    else classes.over6 += 1;
  }
  return classes;
}

function nearestBay(mesh: Mesh, x: number, z: number) {
  const plan = sectionAt([mesh], 3, 0.5);
  const closed = closeMask(plan.cells, plan.nx, plan.nz, plan.voxel, 8);
  let best: { depth: number; mouth: number; distance: number } | null = null;
  for (const cells of partsOf(plan.nx, plan.nz, (index) => closed[index] === 1 && plan.cells[index] === 0)) {
    if (cells.length * plan.voxel * plan.voxel < 2) continue;
    const member = new Set(cells);
    const edgeCount = new Map<number, number>();
    const mouthCells: number[] = [];
    for (const index of cells) {
      const cx = index % plan.nx;
      const cz = (index - cx) / plan.nx;
      let edges = 0;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ix = cx + dx;
        const iz = cz + dz;
        const outside = ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz || (!member.has(ix + plan.nx * iz) && closed[ix + plan.nx * iz] === 0);
        if (outside) edges += 1;
      }
      if (edges > 0) {
        edgeCount.set(index, edges);
        mouthCells.push(index);
      }
    }
    if (mouthCells.length === 0) continue;
    const mouthSet = new Set(mouthCells);
    let mouth = 0;
    for (const part of partsOf(plan.nx, plan.nz, (index) => mouthSet.has(index))) {
      mouth = Math.max(mouth, part.reduce((sum, index) => sum + (edgeCount.get(index) ?? 0), 0) * plan.voxel);
    }
    const seen = new Uint8Array(plan.cells.length);
    const queue = mouthCells.slice();
    for (const index of queue) seen[index] = 1;
    let head = 0;
    let depth = 0;
    while (head < queue.length) {
      const index = queue[head];
      head += 1;
      const cx = index % plan.nx;
      const cz = (index - cx) / plan.nx;
      const next = seen[index] + 1;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const neighbor = cx + dx + plan.nx * (cz + dz);
        if (!member.has(neighbor) || seen[neighbor]) continue;
        seen[neighbor] = next;
        depth = Math.max(depth, (next - 1) * plan.voxel);
        queue.push(neighbor);
      }
    }
    let sx = 0;
    let sz = 0;
    for (const index of cells) {
      sx += plan.originX + (index % plan.nx + 0.5) * plan.voxel;
      sz += plan.originZ + ((index - (index % plan.nx)) / plan.nx + 0.5) * plan.voxel;
    }
    const distance = Math.hypot(sx / cells.length - x, sz / cells.length - z);
    const measured = { depth: depth + plan.voxel * 0.5, mouth, distance };
    if (!best || measured.distance < best.distance) best = measured;
  }
  return best;
}

function remasure(mesh: Mesh, pocket: Pocket) {
  if (mesh.positions.length === 0 || pocket.ring.length < 3) return null;
  const plan = sectionAt([mesh], 3, 0.5);
  const closed = closeMask(plan.cells, plan.nx, plan.nz, plan.voxel, 8);
  let best: { depth: number; mouth: number; share: number } | null = null;
  for (const cells of partsOf(plan.nx, plan.nz, (index) => closed[index] === 1 && plan.cells[index] === 0)) {
    let inside = 0;
    for (const index of cells) {
      const x = plan.originX + (index % plan.nx + 0.5) * plan.voxel;
      const z = plan.originZ + ((index - (index % plan.nx)) / plan.nx + 0.5) * plan.voxel;
      if (insideRing(pocket.ring.map(([px, pz]) => ({ x: px, z: pz })), x, z)) inside += 1;
    }
    const share = inside / cells.length;
    if (share < 0.3) continue;
    const member = new Set(cells);
    const mouthCells: number[] = [];
    let edges = 0;
    for (const index of cells) {
      const x = index % plan.nx;
      const z = (index - x) / plan.nx;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ix = x + dx;
        const iz = z + dz;
        const outside = ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz || (!member.has(ix + plan.nx * iz) && closed[ix + plan.nx * iz] === 0);
        if (!outside) continue;
        edges += 1;
        mouthCells.push(index);
      }
    }
    if (mouthCells.length === 0) continue;
    const seen = new Uint8Array(plan.cells.length);
    const queue = [...new Set(mouthCells)];
    for (const index of queue) seen[index] = 1;
    let head = 0;
    let depth = 0;
    while (head < queue.length) {
      const index = queue[head];
      head += 1;
      const x = index % plan.nx;
      const z = (index - x) / plan.nx;
      const next = seen[index] + 1;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const neighbor = x + dx + plan.nx * (z + dz);
        if (!member.has(neighbor) || seen[neighbor]) continue;
        seen[neighbor] = next;
        depth = Math.max(depth, (next - 1) * plan.voxel);
        queue.push(neighbor);
      }
    }
    const measured = { depth: depth + plan.voxel * 0.5, mouth: edges * plan.voxel, share };
    if (!best || measured.share > best.share) best = measured;
  }
  return best;
}

async function main() {
  const chunk = readChunk("studio-block");
  const parameters: ReformParameters = {
    ...chunk.parameters,
    openRadius: feet("--openRadius", chunk.parameters.openRadius, true),
    regularSigma: feet("--regularSigma", chunk.parameters.regularSigma),
    pocketMinDepth: feet("--pocketMinDepth", chunk.parameters.pocketMinDepth),
    pocketMinMouth: feet("--pocketMinMouth", chunk.parameters.pocketMinMouth),
    pocketMaxMouth: feet("--pocketMaxMouth", chunk.parameters.pocketMaxMouth),
    pocketMinHeight: feet("--pocketMinHeight", chunk.parameters.pocketMinHeight),
    pocketProtect: feet("--pocketProtect", chunk.parameters.pocketProtect),
  };
  console.log(`pockets depth ${parameters.pocketMinDepth}, mouth ${parameters.pocketMinMouth}–${parameters.pocketMaxMouth}, height ${parameters.pocketMinHeight}, protect ${parameters.pocketProtect}`);
  const detected = detect(parameters);
  console.log("small bumps, opening 1 ft, pieces of at least 1 sf:");
  for (const bump of detected.bumps) console.log(`  component ${bump.label}: ${bump.count} pieces, ${bump.area.toFixed(0)} sf`);
  const chosen = detected.bumps.slice(0, 2).map((item) => item.label);
  console.log(`rebuilding ${chosen.join(" and ")}`);
  const keep = detected.pockets.filter((pocket) => pocket.proposal === "keep").length;
  const regularize = detected.pockets.length - keep;
  console.log(`candidates ${detected.pockets.length}, keep ${keep}, regularize ${regularize}, latent ${detected.latent.length}, cups ${detected.pockets.filter((pocket) => pocket.cup).length}`);
  writeFileSync(path.join(OUT, "pockets.json"), `${JSON.stringify({ clay: chosen, pockets: detected.pockets, latent: detected.latent, bumps: detected.bumps }, null, 2)}\n`);
  if (process.argv.includes("--pockets-only")) return;
  writeFileSync(path.join(OUT, "regularize.json"), `${JSON.stringify({ clay: chosen, floor: "studio-block/S2/floor.obj" }, null, 2)}\n`);
  if (process.argv.includes("--remeasure")) {
    for (const spec of ["R0", "R1", "R2", "R3"]) {
      for (const label of chosen) {
        const mesh = readObj(path.join(OUT, spec, `component-${label}.obj`));
        for (const pocket of detected.pockets.filter((item) => item.proposal === "keep" && item.component === label)) {
          console.log(spec, label, pocket.id, JSON.stringify(nearestBay(mesh, pocket.x, pocket.z)));
        }
      }
    }
    return;
  }
  const outline = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: [number, number][][] };
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const shape = new wasm.CrossSection(outline.rings, "Positive");
  const kept: [number, number][][] = [];
  for (const part of shape.decompose()) {
    if (part.area() < 1000) {
      console.log(`floor piece dropped ${part.area().toFixed(1)} sf`);
      part.delete();
      continue;
    }
    kept.push(...(part.toPolygons() as [number, number][][]));
    part.delete();
  }
  shape.delete();
  const floor = floorFromOutline(kept, parameters.voxelSize);
  const meshes = loadRefinedMeshes(chunk.occupancyIds);
  const components = groupComponents(meshes, parameters.mergeGap, true);
  const specs = [
    { name: "R0", openRadius: 0, sigma: parameters.smoothSigma },
    { name: "R1", openRadius: 1, sigma: 2 },
    { name: "R2", openRadius: 1.5, sigma: 3 },
    { name: "R3", openRadius: 2, sigma: 4 },
  ];
  const report: Record<string, unknown>[] = [];
  const pad = Math.max(parameters.closeRadius + parameters.thickenRadius + 3 * parameters.smoothSigma, parameters.floorThickness + parameters.junctionMax + 3 * parameters.smoothSigma);
  for (const [index, component] of components.entries()) {
    const label = String(index + 1).padStart(2, "0");
    if (!chosen.includes(label)) continue;
    console.log(`component ${label}`);
    const source = { ...component, minY: Math.min(component.minY, -parameters.floorThickness) };
    const grid = gridFor(source, parameters.voxelSize, pad);
    rasterizeSolids(grid, component.meshes);
    const thick = thicken(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel, parameters);
    const fineGrid = bandGrid(component, 0.25, parameters.junctionMax, -2, 6);
    console.log(`  fine ${fineGrid.nx}x${fineGrid.ny}x${fineGrid.nz}`);
    rasterizeSolids(fineGrid, component.meshes);
    const fineThick = thicken(fineGrid.cells, fineGrid.nx, fineGrid.ny, fineGrid.nz, fineGrid.voxel, parameters);
    const keptPockets = detected.pockets.filter((pocket) => pocket.proposal === "keep" && pocket.component === label);
    const weights = protectWeights(grid, keptPockets, parameters.pocketProtect);
    const fineWeights = protectWeights(fineGrid, keptPockets, parameters.pocketProtect);
    let reference: Float32Array | null = null;
    let fineReference: Float32Array | null = null;
    const meshesByName = new Map<string, IsoMesh>();
    for (const spec of specs) {
      const started = performance.now();
      let field = finish(thick, grid, floor, spec.openRadius, spec.sigma, parameters);
      if (reference && spec.name !== "R0") mix(field, reference, grid, weights);
      const thickness = thicknessOf(field, grid);
      let fine = finish(fineThick, fineGrid, floor, spec.openRadius, spec.sigma, parameters);
      featherTop(fine, fineGrid, field, grid);
      if (fineReference && spec.name !== "R0") mix(fine, fineReference, fineGrid, fineWeights);
      if (spec.name === "R0") {
        reference = field;
        fineReference = fine.slice();
      }
      const extracted = await extractBoth(fine, fineGrid, field, grid);
      if (spec.name !== "R0") field = new Float32Array(0);
      fine = new Float32Array(0);
      const volume = await booleanVolume(extracted.mesh);
      const file = path.join(OUT, spec.name, `component-${label}.obj`);
      mkdirSync(path.dirname(file), { recursive: true });
      if (extracted.faces > 0 && extracted.status === "manifold") await writeObj(file, extracted.mesh);
      meshesByName.set(spec.name, extracted.mesh);
      const referenceMesh = meshesByName.get("R0");
      const row = {
        variant: spec.name,
        component: label,
        faces: extracted.faces,
        manifold: extracted.status,
        thickness,
        volume,
        seconds: (performance.now() - started) / 1000,
        holes: holeClasses(extracted.mesh),
        lostContact: lostContact(extracted.mesh),
        movement: referenceMesh && spec.name !== "R0" ? maxMovement(extracted.mesh, referenceMesh) : 0,
        volumeChange: referenceMesh && spec.name !== "R0" && volume !== null ? volume - (report.find((item) => item.variant === "R0" && item.component === label)?.volume as number ?? volume) : 0,
        pockets: keptPockets.map((pocket) => {
          const after = remasure(extracted.mesh, pocket);
          return { id: pocket.id, before: { depth: pocket.depth, mouth: pocket.mouth }, after: after ? { depth: after.depth, mouth: after.mouth } : null };
        }),
      };
      report.push(row);
      writeFileSync(path.join(OUT, "regularize-report.json"), `${JSON.stringify({ chosen, keep, regularize, bumps: detected.bumps, rows: report }, null, 2)}\n`);
      console.log(`${spec.name} ${label} ${extracted.status} ${extracted.faces} faces, ${row.seconds.toFixed(0)} s, peak ${(process.memoryUsage().rss / (1024 * 1024)).toFixed(0)} MB`);
    }
    reference = null;
    fineReference = null;
  }
  console.log(JSON.stringify({ chosen, keep, regularize, rows: report }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
