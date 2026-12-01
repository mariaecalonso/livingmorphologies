import type { GeometryInstruction, OperationContext, OperationResult, PlanPoint, ProtectedVolumeRef, RegisteredCapability } from "@/lib/interpretation/pipeline/contracts";
import { limitDrift, solveLimit, subdivideGrid, type GridMesh } from "./catmull-clark";
import { resolveSurfaceRegion } from "./region-resolve";

export const PERIMETER_CAPABILITY_ID = "engine.perimeter" as const;

export const PERIMETER_PARAMETERS = {
  sampleStepFt: 2,
  maxReachFt: 80,
  overheadLowRatio: 0.5,
  overheadHighRatio: 1,
  holdDropFt: 2.5,
  gridDivisions: 8,
  subdivisionLevel: 3,
  continuityMaxFt: 0.5,
  minPocketSf: 40,
} as const;

export type PerimeterParameters = { [Key in keyof typeof PERIMETER_PARAMETERS]: number };

type SourceMesh = {
  occupancyId: string;
  regionId: string | null;
  positions: Float32Array;
  indices: Uint32Array;
};

type Point = { x: number; y: number; z: number; owner: number };

function fail(message: string, parameters: Record<string, number | string | boolean> = {}): OperationResult {
  return { status: "failed", mesh: null, parameters, message };
}

function insideRing(ring: readonly PlanPoint[], x: number, z: number) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[index];
    const b = ring[previous];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z + 1e-12) + a.x) inside = !inside;
  }
  return inside;
}

function segmentDistance(x: number, z: number, start: PlanPoint, end: PlanPoint) {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const length = dx * dx + dz * dz;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - start.x) * dx + (z - start.z) * dz) / length));
  return Math.hypot(x - (start.x + dx * t), z - (start.z + dz * t));
}

function heightAt(positions: Float32Array, indices: Uint32Array, x: number, z: number) {
  let best: number | null = null;
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const ia = indices[triangle] * 3;
    const ib = indices[triangle + 1] * 3;
    const ic = indices[triangle + 2] * 3;
    const ax = positions[ia];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cz = positions[ic + 2];
    const denominator = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(denominator) < 1e-8) continue;
    const wa = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / denominator;
    const wb = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / denominator;
    const wc = 1 - wa - wb;
    if (wa < -0.02 || wb < -0.02 || wc < -0.02) continue;
    const y = wa * positions[ia + 1] + wb * positions[ib + 1] + wc * positions[ic + 1];
    if (best === null || y > best) best = y;
  }
  return best;
}

function meshSpan(positions: Float32Array) {
  let minY = Infinity;
  let maxY = -Infinity;
  for (let index = 1; index < positions.length; index += 3) {
    minY = Math.min(minY, positions[index]);
    maxY = Math.max(maxY, positions[index]);
  }
  return { minY, maxY };
}

function footprint(mesh: SourceMesh) {
  const triangles: [PlanPoint, PlanPoint, PlanPoint][] = [];
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const point = (vertex: number): PlanPoint => ({
      x: mesh.positions[mesh.indices[triangle + vertex] * 3],
      z: mesh.positions[mesh.indices[triangle + vertex] * 3 + 2],
    });
    const a = point(0);
    const b = point(1);
    const c = point(2);
    const area = Math.abs((b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z));
    if (area < 0.05) continue;
    triangles.push([a, b, c]);
  }
  return triangles;
}

function insideTriangle(x: number, z: number, triangle: [PlanPoint, PlanPoint, PlanPoint]) {
  const [a, b, c] = triangle;
  const area = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z);
  if (Math.abs(area) < 1e-8) return false;
  const wa = ((b.x - x) * (c.z - z) - (c.x - x) * (b.z - z)) / area;
  const wb = ((c.x - x) * (a.z - z) - (a.x - x) * (c.z - z)) / area;
  const wc = 1 - wa - wb;
  return wa >= -0.02 && wb >= -0.02 && wc >= -0.02;
}

function holdFlank(points: Point[], mesh: SourceMesh, parameters: PerimeterParameters) {
  const span = meshSpan(mesh.positions);
  const band = span.minY + parameters.overheadLowRatio * (span.maxY - span.minY);
  const kept = points.map((point) => point.y >= band);
  const crest = points.filter((point) => point.y >= band);
  if (crest.length < 2) return points;
  for (let index = 0; index < points.length; index += 1) {
    if (kept[index]) continue;
    let previous = index - 1;
    while (previous > 0 && !kept[previous]) previous -= 1;
    let next = index + 1;
    while (next < points.length - 1 && !kept[next]) next += 1;
    if (!kept[previous] || !kept[next]) continue;
    const t = (index - previous) / (next - previous);
    const start = points[previous];
    const end = points[next];
    const x = start.x + (end.x - start.x) * t;
    const z = start.z + (end.z - start.z) * t;
    const chord = start.y + (end.y - start.y) * t;
    const onBody = heightAt(mesh.positions, mesh.indices, x, z);
    points[index] = {
      x,
      z,
      y: onBody !== null && onBody >= chord ? onBody : chord,
      owner: points[index].owner,
    };
  }
  return points;
}

type PerimeterInput = {
  sources: SourceMesh[];
  opening: { id: string; start: PlanPoint; end: PlanPoint };
  domainPolygon?: readonly PlanPoint[] | null;
  protectedVolumes?: readonly ProtectedVolumeRef[];
  parameters?: Partial<PerimeterParameters>;
};

export function enclosePerimeter(input: PerimeterInput): OperationResult {
  return {
    status: "failed",
    mesh: null,
    parameters: { exteriorRoof: "stopped", openingId: input.opening.id },
    message: "Exterior roof generation is stopped. EXTEND remains the category for floor integration and internal reach. Enclosure owns the exterior roof.",
  };
  return retainedPerimeterKernel(input);
}

/** Limit-surface kernel retained while exterior roof generation is stopped. Not called. */
function retainedPerimeterKernel(input: PerimeterInput): OperationResult {
  const parameters: PerimeterParameters = { ...PERIMETER_PARAMETERS, ...input.parameters };
  const recorded: Record<string, number | string | boolean> = { ...parameters, openingId: input.opening.id };
  if (input.sources.length < 2) return fail("Perimeter enclosure needs at least two source solids.", recorded);
  if (Math.hypot(input.opening.end.x - input.opening.start.x, input.opening.end.z - input.opening.start.z) < 1) {
    return fail("The opening segment is too short to remain a free edge.", recorded);
  }
  for (const volume of input.protectedVolumes ?? []) {
    if (!volume.polygon || volume.polygon.length < 3 || volume.minY == null || volume.maxY == null) {
      return fail(`Protected volume ${volume.id} has no measurable boundary. A statement cannot exclude geometry.`, recorded);
    }
  }
  const resolved: SourceMesh[] = [];
  for (const source of input.sources) {
    const region = resolveSurfaceRegion(source.occupancyId, source.regionId, source.positions, source.indices);
    if (!region.ok) return fail(region.message, recorded);
    resolved.push({ ...source, positions: region.region.positions, indices: region.region.indices });
  }
  const prints = resolved.map(footprint);
  if (prints.some((print) => print.length === 0)) return fail("A source solid has no plan footprint.", recorded);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const print of prints) {
    for (const triangle of print) {
      for (const point of triangle) {
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minZ = Math.min(minZ, point.z);
        maxZ = Math.max(maxZ, point.z);
      }
    }
  }
  for (const point of [input.opening.start, input.opening.end]) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minZ = Math.min(minZ, point.z);
    maxZ = Math.max(maxZ, point.z);
  }
  const step = parameters.sampleStepFt;
  const originX = minX - step;
  const originZ = minZ - step;
  const columns = Math.ceil((maxX - minX) / step) + 3;
  const rows = Math.ceil((maxZ - minZ) / step) + 3;
  if (columns * rows > 250000) return fail("The enclosure domain is too large for the sample step.", recorded);
  const owner = new Int16Array(columns * rows).fill(-1);
  const solid = new Uint8Array(columns * rows);
  const atCell = (ix: number, iz: number) => iz * columns + ix;
  for (let index = 0; index < prints.length; index += 1) {
    for (const triangle of prints[index]) {
      const minTX = Math.min(triangle[0].x, triangle[1].x, triangle[2].x);
      const maxTX = Math.max(triangle[0].x, triangle[1].x, triangle[2].x);
      const minTZ = Math.min(triangle[0].z, triangle[1].z, triangle[2].z);
      const maxTZ = Math.max(triangle[0].z, triangle[1].z, triangle[2].z);
      const ix0 = Math.max(0, Math.floor((minTX - originX) / step));
      const ix1 = Math.min(columns - 1, Math.floor((maxTX - originX) / step));
      const iz0 = Math.max(0, Math.floor((minTZ - originZ) / step));
      const iz1 = Math.min(rows - 1, Math.floor((maxTZ - originZ) / step));
      for (let iz = iz0; iz <= iz1; iz += 1) {
        for (let ix = ix0; ix <= ix1; ix += 1) {
          const x = originX + (ix + 0.5) * step;
          const z = originZ + (iz + 0.5) * step;
          if (input.domainPolygon && input.domainPolygon.length >= 3 && !insideRing(input.domainPolygon, x, z)) continue;
          if (!insideTriangle(x, z, triangle)) continue;
          solid[atCell(ix, iz)] = 1;
          owner[atCell(ix, iz)] = index;
        }
      }
    }
  }
  const distSolid = new Float32Array(columns * rows).fill(Infinity);
  const queue: number[] = [];
  for (let index = 0; index < solid.length; index += 1) {
    if (!solid[index]) continue;
    distSolid[index] = 0;
    queue.push(index);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const ix = index % columns;
    const iz = Math.floor(index / columns);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = ix + dx;
      const nz = iz + dz;
      if (nx < 0 || nz < 0 || nx >= columns || nz >= rows) continue;
      const next = atCell(nx, nz);
      const distance = distSolid[index] + step;
      if (distance < distSolid[next]) {
        distSolid[next] = distance;
        queue.push(next);
      }
    }
  }
  const pocket = new Uint8Array(columns * rows);
  let seed = -1;
  let seedScore = Infinity;
  for (let iz = 0; iz < rows; iz += 1) {
    for (let ix = 0; ix < columns; ix += 1) {
      const index = atCell(ix, iz);
      if (solid[index] || distSolid[index] === Infinity) continue;
      const x = originX + (ix + 0.5) * step;
      const z = originZ + (iz + 0.5) * step;
      const opening = segmentDistance(x, z, input.opening.start, input.opening.end);
      if (distSolid[index] + step >= opening || distSolid[index] > parameters.maxReachFt) continue;
      pocket[index] = 1;
      const score = distSolid[index] + opening;
      if (score < seedScore) {
        seedScore = score;
        seed = index;
      }
    }
  }
  if (seed < 0) return fail("The sources and the opening do not enclose a court.", recorded);
  const seen = new Uint8Array(pocket.length);
  const component = [seed];
  seen[seed] = 1;
  for (let head = 0; head < component.length; head += 1) {
    const index = component[head];
    const ix = index % columns;
    const iz = Math.floor(index / columns);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = ix + dx;
      const nz = iz + dz;
      if (nx < 0 || nz < 0 || nx >= columns || nz >= rows) continue;
      const next = atCell(nx, nz);
      if (!pocket[next] || seen[next]) continue;
      seen[next] = 1;
      component.push(next);
    }
  }
  pocket.fill(0);
  for (const index of component) pocket[index] = 1;
  const pocketSf = component.length * step * step;
  recorded.pocketSf = Number(pocketSf.toFixed(1));
  if (pocketSf < parameters.minPocketSf) return fail("The enclosed court is below the minimum area.", recorded);

  type Edge = { x0: number; z0: number; x1: number; z1: number; owner: number };
  const edges: Edge[] = [];
  const corner = (ix: number, iz: number) => ({ x: originX + ix * step, z: originZ + iz * step });
  for (const index of component) {
    const ix = index % columns;
    const iz = Math.floor(index / columns);
    const outside = (nx: number, nz: number) => {
      if (nx < 0 || nz < 0 || nx >= columns || nz >= rows || !pocket[atCell(nx, nz)]) {
        if (nx < 0 || nz < 0 || nx >= columns || nz >= rows) return -1;
        return solid[atCell(nx, nz)] ? owner[atCell(nx, nz)] : -1;
      }
      return null;
    };
    const east = outside(ix + 1, iz);
    const west = outside(ix - 1, iz);
    const north = outside(ix, iz + 1);
    const south = outside(ix, iz - 1);
    if (east !== null) {
      const a = corner(ix + 1, iz);
      const b = corner(ix + 1, iz + 1);
      edges.push({ x0: a.x, z0: a.z, x1: b.x, z1: b.z, owner: east });
    }
    if (west !== null) {
      const a = corner(ix, iz + 1);
      const b = corner(ix, iz);
      edges.push({ x0: a.x, z0: a.z, x1: b.x, z1: b.z, owner: west });
    }
    if (north !== null) {
      const a = corner(ix + 1, iz + 1);
      const b = corner(ix, iz + 1);
      edges.push({ x0: a.x, z0: a.z, x1: b.x, z1: b.z, owner: north });
    }
    if (south !== null) {
      const a = corner(ix, iz);
      const b = corner(ix + 1, iz);
      edges.push({ x0: a.x, z0: a.z, x1: b.x, z1: b.z, owner: south });
    }
  }
  const key = (x: number, z: number) => `${Math.round(x * 100)}:${Math.round(z * 100)}`;
  const unused = new Map<string, Edge[]>();
  for (const edge of edges) {
    const start = key(edge.x0, edge.z0);
    const list = unused.get(start);
    if (list) list.push(edge);
    else unused.set(start, [edge]);
  }
  const loops: Edge[][] = [];
  for (const list of unused.values()) {
    while (list.length) {
      const edge = list.pop();
      if (!edge) break;
      const loop = [edge];
      for (;;) {
        const end = key(loop[loop.length - 1].x1, loop[loop.length - 1].z1);
        const choices = unused.get(end);
        if (!choices?.length) break;
        const choice = choices.pop();
        if (!choice) break;
        loop.push(choice);
        if (key(loop[0].x0, loop[0].z0) === end) break;
      }
      if (loop.length > 3) loops.push(loop);
    }
  }
  const loop = loops.sort((left, right) => right.length - left.length)[0];
  if (!loop) return fail("The court boundary did not close.", recorded);
  const runs: { owner: number; points: PlanPoint[] }[] = [];
  for (const edge of loop) {
    const point = { x: edge.x0, z: edge.z0 };
    const current = runs[runs.length - 1];
    if (!current || current.owner !== edge.owner) runs.push({ owner: edge.owner, points: [point] });
    else current.points.push(point);
  }
  if (runs.length > 1 && runs[0].owner === runs[runs.length - 1].owner) {
    runs[0].points = [...runs[runs.length - 1].points, ...runs[0].points];
    runs.pop();
  }
  const sourceRuns = runs.filter((run) => run.owner >= 0 && run.points.length > 1);
  const openingRuns = runs.filter((run) => run.owner < 0 && run.points.length > 1);
  if (!sourceRuns.length || !openingRuns.length) return fail("The court boundary has no paired source flank and opening.", recorded);

  let courtX = 0;
  let courtZ = 0;
  for (const index of component) {
    courtX += originX + ((index % columns) + 0.5) * step;
    courtZ += originZ + (Math.floor(index / columns) + 0.5) * step;
  }
  courtX /= component.length;
  courtZ /= component.length;
  const project = (run: { owner: number; points: PlanPoint[] }, count: number): Point[] | null => {
    const mesh = resolved[run.owner];
    const span = meshSpan(mesh.positions);
    const low = span.minY + parameters.overheadLowRatio * (span.maxY - span.minY);
    const high = span.minY + parameters.overheadHighRatio * (span.maxY - span.minY);
    const length = run.points.reduce((total, point, index) => index === 0 ? 0 : total + Math.hypot(point.x - run.points[index - 1].x, point.z - run.points[index - 1].z), 0);
    const sampled: Point[] = [];
    for (let index = 0; index < count; index += 1) {
      const distance = length * (count === 1 ? 0 : index / (count - 1));
      let walked = 0;
      let point = run.points[0];
      for (let cursor = 1; cursor < run.points.length; cursor += 1) {
        const gap = Math.hypot(run.points[cursor].x - run.points[cursor - 1].x, run.points[cursor].z - run.points[cursor - 1].z);
        if (walked + gap >= distance || cursor === run.points.length - 1) {
          const t = gap === 0 ? 0 : Math.max(0, Math.min(1, (distance - walked) / gap));
          point = {
            x: run.points[cursor - 1].x + (run.points[cursor].x - run.points[cursor - 1].x) * t,
            z: run.points[cursor - 1].z + (run.points[cursor].z - run.points[cursor - 1].z) * t,
          };
          break;
        }
        walked += gap;
      }
      const dx = point.x - courtX;
      const dz = point.z - courtZ;
      const norm = Math.hypot(dx, dz) || 1;
      let best: { x: number; z: number; y: number } | null = null;
      for (const reach of [0, step, step * 2, step * 3]) {
        for (const direction of reach === 0 ? [0] : [-1, 1]) {
          const x = point.x + (dx / norm) * reach * direction;
          const z = point.z + (dz / norm) * reach * direction;
          const hit = heightAt(mesh.positions, mesh.indices, x, z);
          if (hit === null || hit > high + 0.05) continue;
          if (best === null || hit > best.y) best = { x, z, y: hit };
        }
      }
      if (best === null || best.y < low) {
        sampled.push({ x: point.x, y: Number.NaN, z: point.z, owner: run.owner });
        continue;
      }
      sampled.push({ x: best.x, y: best.y, z: best.z, owner: run.owner });
    }
    const found = sampled.filter((point) => Number.isFinite(point.y));
    if (found.length < 2) return null;
    for (let index = 0; index < sampled.length; index += 1) {
      if (Number.isFinite(sampled[index].y)) continue;
      const previous = [...sampled].slice(0, index).reverse().find((point) => Number.isFinite(point.y));
      const next = sampled.slice(index + 1).find((point) => Number.isFinite(point.y));
      const anchor = previous ?? next;
      if (!anchor) return null;
      sampled[index] = { ...anchor, owner: run.owner };
    }
    return holdFlank(sampled, mesh, parameters);
  };

  const divisions = parameters.gridDivisions;
  const south = project(sourceRuns[0], divisions + 1);
  const north = project(sourceRuns[Math.min(1, sourceRuns.length - 1)], divisions + 1);
  const west = sourceRuns.length > 2 ? project(sourceRuns[2], divisions + 1) : null;
  if (!south || !north) return fail("A source flank has no overhead samples.", recorded);
  const mouth = openingRuns[0];
  const mouthPoints: Point[] = [];
  for (let index = 0; index <= divisions; index += 1) {
    const t = index / divisions;
    const x = mouth.points[0].x + (mouth.points[mouth.points.length - 1].x - mouth.points[0].x) * t;
    const z = mouth.points[0].z + (mouth.points[mouth.points.length - 1].z - mouth.points[0].z) * t;
    const y = south[south.length - 1].y * (1 - t) + north[north.length - 1].y * t;
    mouthPoints.push({ x, y, z, owner: -1 });
  }
  const westPoints = west ?? south.map((point, index) => ({
    x: point.x * (1 - index / divisions) + north[index]?.x * (index / divisions),
    y: point.y * (1 - index / divisions) + (north[index]?.y ?? point.y) * (index / divisions),
    z: point.z * (1 - index / divisions) + (north[index]?.z ?? point.z) * (index / divisions),
    owner: point.owner,
  }));
  const sample = (list: Point[], t: number) => {
    const scaled = t * (list.length - 1);
    const left = Math.floor(scaled);
    const right = Math.min(list.length - 1, left + 1);
    const mix = scaled - left;
    return {
      x: list[left].x * (1 - mix) + list[right].x * mix,
      y: list[left].y * (1 - mix) + list[right].y * mix,
      z: list[left].z * (1 - mix) + list[right].z * mix,
    };
  };
  const positions = new Float32Array((divisions + 1) * (divisions + 1) * 3);
  const targets = new Float32Array(positions.length);
  const source = new Uint8Array((divisions + 1) * (divisions + 1));
  for (let v = 0; v <= divisions; v += 1) {
    for (let u = 0; u <= divisions; u += 1) {
      const uu = u / divisions;
      const vv = v / divisions;
      const southP = sample(south, uu);
      const northP = sample(north, uu);
      const westP = sample(westPoints, vv);
      const eastP = sample(mouthPoints, vv);
      const sw = south[0];
      const se = mouthPoints[0];
      const nw = north[0];
      const ne = mouthPoints[mouthPoints.length - 1];
      let point = {
        x: (1 - uu) * westP.x + uu * eastP.x + (1 - vv) * southP.x + vv * northP.x
          - ((1 - uu) * (1 - vv) * sw.x + uu * (1 - vv) * se.x + (1 - uu) * vv * nw.x + uu * vv * ne.x),
        y: (1 - uu) * westP.y + uu * eastP.y + (1 - vv) * southP.y + vv * northP.y
          - ((1 - uu) * (1 - vv) * sw.y + uu * (1 - vv) * se.y + (1 - uu) * vv * nw.y + uu * vv * ne.y),
        z: (1 - uu) * westP.z + uu * eastP.z + (1 - vv) * southP.z + vv * northP.z
          - ((1 - uu) * (1 - vv) * sw.z + uu * (1 - vv) * se.z + (1 - uu) * vv * nw.z + uu * vv * ne.z),
      };
      if (u === 0) point = sample(westPoints, vv);
      else if (v === 0) point = sample(south, uu);
      else if (v === divisions) point = sample(north, uu);
      else if (u === divisions) point = sample(mouthPoints, vv);
      const index = (v * (divisions + 1) + u) * 3;
      positions[index] = point.x;
      positions[index + 1] = point.y;
      positions[index + 2] = point.z;
      targets[index] = point.x;
      targets[index + 1] = point.y;
      targets[index + 2] = point.z;
      source[v * (divisions + 1) + u] = u === divisions ? 0 : 1;
    }
  }
  const solved = solveLimit({ nu: divisions, nv: divisions, positions }, targets);
  const grid: GridMesh = { nu: divisions, nv: divisions, positions: solved.positions };
  const drift = limitDrift(grid, targets, source);
  recorded.continuityMaxFt = parameters.continuityMaxFt;
  recorded.limitVertexMaxFt = Number(drift.max.toFixed(3));
  recorded.limitVertexP95Ft = Number(drift.p95.toFixed(3));
  recorded.solverReverted = solved.reverted;
  if (drift.count < 3) return fail("The enclosure did not keep a source boundary to measure.", recorded);
  if (drift.max > parameters.continuityMaxFt) {
    return fail(`Limit surface leaves the source by ${drift.max.toFixed(2)} ft, above ${parameters.continuityMaxFt} ft. No mesh was stored.`, recorded);
  }
  const surface = subdivideGrid(grid, parameters.subdivisionLevel);
  for (const value of surface.positions) {
    if (!Number.isFinite(value)) return fail("The subdivided enclosure has a non-finite vertex. No mesh was stored.", recorded);
  }
  for (const volume of input.protectedVolumes ?? []) {
    const ring = volume.polygon ?? [];
    for (let index = 0; index < surface.positions.length; index += 3) {
      const x = surface.positions[index];
      const y = surface.positions[index + 1];
      const z = surface.positions[index + 2];
      if (y >= (volume.minY ?? 0) && y <= (volume.maxY ?? 0) && insideRing(ring, x, z)) {
        return fail(`The enclosure enters protected volume ${volume.id}. No mesh was stored.`, recorded);
      }
    }
  }
  recorded.sourceCount = input.sources.length;
  recorded.openingRuns = openingRuns.length;
  return {
    status: "produced",
    mesh: surface,
    parameters: recorded,
    message: "Provisional perimeter enclosure. The limit surface meets the continuity limit. This is not an accepted architectural model.",
  };
}

export function perimeterCapability(): RegisteredCapability {
  return {
    id: PERIMETER_CAPABILITY_ID,
    categories: ["EXTEND"],
    scopes: ["room", "group", "building"],
    requires: ["verified-void-shell"],
    produces: "new-solid",
    defaultForCategory: [],
    available: true,
    execute: () => ({
      status: "failed",
      mesh: null,
      parameters: { exteriorRoof: "stopped" },
      message: "Exterior roof generation is stopped. EXTEND remains the category for floor integration and internal reach. Enclosure owns the exterior roof.",
    }),
  };
}

function inheritedSource(occupancyId: string, context?: Pick<OperationContext, "bases" | "workingGeometry">) {
  const fromBase = context?.bases.find((base) => base.mesh && base.elementKey === `occupancy:${occupancyId}`);
  if (fromBase?.mesh) return fromBase.mesh;
  const fromWorking = context?.workingGeometry.find((item) => item.mesh && item.occupancyIds.includes(occupancyId) && item.elementKey === `occupancy:${occupancyId}`);
  if (fromWorking?.mesh) return fromWorking.mesh;
  return null;
}

export function perimeterFromInstruction(
  instruction: GeometryInstruction,
  parameters?: Partial<PerimeterParameters>,
  context?: Pick<OperationContext, "bases" | "workingGeometry">,
): OperationResult {
  const opening = instruction.subjects.openings.find((item) => item.segment);
  if (instruction.subjects.openings.length === 0) {
    return fail("Perimeter enclosure requires an opening.");
  }
  if (!opening?.segment) {
    return fail("An opening needs a plan segment before its edge can stay free. Zone ids do not locate it.");
  }
  const domain = instruction.subjects.enclosureDomains[0];
  if (!domain) return fail("Perimeter enclosure requires an enclosure domain.");
  for (const volume of instruction.subjects.protectedVolumes) {
    if (!volume.polygon || volume.minY == null || volume.maxY == null) {
      return fail(`Protected volume ${volume.id} has no measurable boundary. A statement cannot exclude geometry.`);
    }
  }
  const sources: SourceMesh[] = [];
  for (const region of instruction.subjects.sourceRegions) {
    const mesh = inheritedSource(region.occupancyId, context);
    if (!mesh) return fail(`${region.occupancyId} has no refined copy. Raw A07 is not used.`);
    sources.push({ occupancyId: region.occupancyId, regionId: region.regionId, positions: mesh.positions, indices: mesh.indices });
  }
  if (sources.length < 2) return fail("Perimeter enclosure needs at least two source solids.");
  return enclosePerimeter({
    sources,
    opening: { id: opening.id, start: opening.segment.start, end: opening.segment.end },
    domainPolygon: domain.polygon,
    protectedVolumes: instruction.subjects.protectedVolumes,
    parameters,
  });
}
