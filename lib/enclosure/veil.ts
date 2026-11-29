import { skinGaugeFt } from "./backing";
import { enclosureOpenness, roofWeight } from "./program-openness";
import type { ExteriorSurface } from "./substrate";

/**
 * Solid-backed skin stays a thin veil. Void-backed skin is thicker.
 * Stair corners on the void may settle inside about 1.4 ft.
 */
export const VEIL_THICKNESS_FT = 0.16;

const COARSE_PASSES = 8;
const FINE_PASSES = 10;
const LAMBDA = 0.33;
const MU = -0.34;
const FINE_LAMBDA = 0.5;
const FINE_MU = -0.53;
/** Original shell vertices stay inside this. */
const MAX_MOVE_FT = 0.85;
/** New vertices may chamfer a stair by half a cell. They cannot cross a lobe. */
const CHAMFER_FT = 1.55;
/** One step refuses a pull long enough to cross a real indentation. */
const STEP_LIMIT_FT = 1.05;
const BOUNDARY_SCALE = 0.1;
/** Laplacian lengths below this belong to the large form and are left alone. */
const HIGH_PASS_FT = 0.06;

export type VeilRelaxation = {
  /** Subdivided positions after each pass, including the unsmoothed shell at 0. */
  frames: Float32Array[];
  indices: Uint32Array;
  vertexCount: number;
  /** Thin gauge where the skin sits on a cluster solid. */
  thicknessFt: number;
  /** Reinforced gauge where the skin spans the void. */
  voidGaugeFt: number;
  originalAreaSqFt: number;
  finalAreaSqFt: number;
  /** Largest move of any veil vertex off the crawled shell. */
  maxDisplacementFt: number;
  /** Mean move of the original shell vertices. The chamfer vertices are separate. */
  meanDisplacementFt: number;
  /** Largest move of a vertex added to chamfer the stairs. */
  chamferMaxFt: number;
  /** Gaps whose close would exceed the smoothing range. They are left open. */
  declinedRepairs: number;
  declinedRepairFt: number;
  components: number;
  boundaryEdges: number;
  openLoops: number;
  openLoopLengths: number[];
  /** Opening rims, apart from the ground contact. */
  openings: number;
  /** One component and no open edges. The ground contact stays open, so this is usually false. */
  closed: boolean;
};

/**
 * Reinforced slime → one membrane. Closed programs and roofs fill in.
 * Open programs keep the gaps between reinforced branches.
 * The crawled surface is only read. Opening rims are rounded and rolled.
 */
export function relaxEnclosureVeil(
  surface: ExteriorSurface,
  field?: Float32Array,
  openness?: Float32Array,
  span?: Float32Array,
): VeilRelaxation {
  const keep = field ? membraneKeep(surface, field, openness) : null;
  const welded = weldShell(surface, keep);
  const faceSpan = span && span.length === surface.faceCount ? span : null;
  const coarseSpan = averageOntoCorners(surface, faceSpan, welded.cornerVertex, welded.vertexCount, keep);
  const coarseDeposit = averageOntoCorners(surface, field ?? null, welded.cornerVertex, welded.vertexCount, keep);
  const coarseLimits = faceSpan ? gaugeLimits(coarseSpan, false) : undefined;
  const original = new Float32Array(welded.positions);
  const coarse = new Float32Array(welded.positions);
  const declined = field ? { count: 0, maxFt: 0 } : declinedRepairs(welded);
  const coarseFrames: Float32Array[] = [new Float32Array(original)];
  const boundary = boundaryVertices(welded);
  for (let pass = 0; pass < COARSE_PASSES; pass += 1) {
    relax(coarse, welded.neighbors, boundary, LAMBDA, 0);
    relax(coarse, welded.neighbors, boundary, MU, 0);
    clampToShell(coarse, original, MAX_MOVE_FT, undefined, coarseLimits);
    coarseFrames.push(new Float32Array(coarse));
  }
  const fine = buildFine(welded.cornerVertex, surface.faceCount, welded.vertexCount);
  const fineSpan = expandScalar(coarseSpan, fine);
  const fineDeposit = expandScalar(coarseDeposit, fine);
  const fineLimits = faceSpan ? gaugeLimits(fineSpan, true) : undefined;
  const frames = coarseFrames.map((frame) => expandFine(frame, fine));
  const birth = frames[0];
  const positions = new Float32Array(frames[frames.length - 1]);
  for (let pass = 0; pass < FINE_PASSES; pass += 1) {
    relax(positions, fine.neighbors, fine.boundary, FINE_LAMBDA, HIGH_PASS_FT, fine.pinned);
    relax(positions, fine.neighbors, fine.boundary, FINE_MU, HIGH_PASS_FT, fine.pinned);
    clampToShell(positions, birth, CHAMFER_FT, fine.pinned, fineLimits);
    frames.push(new Float32Array(positions));
  }
  const rounded = roundOpenings(positions, fine.indices, fine.pinned, faceSpan ? fineSpan : null);
  for (let step = 1; step <= 4; step += 1) {
    const frame = new Float32Array(positions.length);
    const blend = step / 4;
    for (let index = 0; index < positions.length; index += 1) {
      frame[index] = positions[index] + (rounded[index] - positions[index]) * blend;
    }
    frames.push(frame);
  }
  positions.set(rounded);
  const rolled = rollRims(positions, fine.indices, fine.pinned, 1.05, faceSpan ? fineSpan : null);
  for (let step = 1; step <= 6; step += 1) {
    const frame = new Float32Array(positions.length);
    const blend = step / 6;
    for (let index = 0; index < positions.length; index += 1) {
      frame[index] = positions[index] + (rolled[index] - positions[index]) * blend;
    }
    frames.push(frame);
  }
  const gauge = new Float32Array(fine.vertexCount);
  for (let vertex = 0; vertex < gauge.length; vertex += 1) {
    gauge[vertex] = skinGaugeFt(fineSpan[vertex] ?? 0, fineDeposit[vertex] ?? 0);
  }
  const bareBirth = new Float32Array(birth);
  for (let index = 0; index < frames.length; index += 1) offsetAlongNormal(frames[index], fine.indices, gauge);
  const settled = frames[frames.length - 1];
  const displacement = displacementOf(bareBirth, settled, fine.coarseCount);
  const topology = topologyOf(fine.indices, fine.vertexCount);
  return {
    frames,
    indices: fine.indices,
    vertexCount: fine.vertexCount,
    thicknessFt: skinGaugeFt(0, 0),
    voidGaugeFt: skinGaugeFt(1, 2),
    originalAreaSqFt: triangleArea(bareBirth, fine.indices),
    finalAreaSqFt: triangleArea(settled, fine.indices),
    maxDisplacementFt: displacement.max,
    meanDisplacementFt: displacement.coarseMean,
    chamferMaxFt: displacement.chamferMax,
    declinedRepairs: declined.count,
    declinedRepairFt: declined.maxFt,
    components: topology.components,
    boundaryEdges: topology.boundaryEdges,
    openLoops: topology.openLoops,
    openLoopLengths: topology.openLoopLengths,
    openings: Math.max(0, topology.openLoops - (topology.openLoops > 0 ? 1 : 0)),
    closed: topology.components === 1 && topology.boundaryEdges === 0,
  };
}

type WeldedShell = {
  positions: Float32Array;
  indices: Uint32Array;
  cornerVertex: Int32Array;
  neighbors: Int32Array[];
  vertexCount: number;
};

type FineMesh = {
  indices: Uint32Array;
  neighbors: Int32Array[];
  boundary: Uint8Array;
  pinned: Uint8Array;
  parent: Int32Array;
  vertexCount: number;
  coarseCount: number;
};

function membraneKeep(surface: ExteriorSurface, field: Float32Array, openness?: Float32Array) {
  const keep = new Uint8Array(surface.faceCount);
  const program = openness && openness.length === surface.faceCount ? openness : null;
  for (let face = 0; face < surface.faceCount; face += 1) {
    const open = faceOpenness(surface, program, face);
    const floor = 0.16 + 1.05 * open;
    if ((field[face] ?? 0) >= floor) keep[face] = 1;
  }
  if (!hasFace(keep)) {
    for (let face = 0; face < surface.faceCount; face += 1) if ((field[face] ?? 0) > 0) keep[face] = 1;
  }
  dropStrands(surface, keep, field);
  dropStrands(surface, keep, field);
  fuseSheets(surface, keep, program);
  fuseSheets(surface, keep, program);
  fillProgramHoles(surface, keep, program);
  dropSmallComponents(surface, keep, 8);
  linkMembrane(surface, field, keep, program);
  dropSmallComponents(surface, keep, 24);
  if (!hasFace(keep)) keep[0] = 1;
  return keep;
}

function faceOpenness(surface: ExteriorSurface, program: Float32Array | null, face: number) {
  return enclosureOpenness(program?.[face] ?? 0.45, surface.normals[face * 3 + 1] ?? 0);
}

function dropStrands(surface: ExteriorSurface, keep: Uint8Array, field: Float32Array) {
  const drop: number[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!keep[face]) continue;
    let kept = 0;
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next >= 0 && keep[next]) kept += 1;
    }
    if (kept <= 1 && (field[face] ?? 0) < 1.8) drop.push(face);
  }
  for (let index = 0; index < drop.length; index += 1) keep[drop[index]] = 0;
}

function fuseSheets(surface: ExteriorSurface, keep: Uint8Array, program: Float32Array | null) {
  const add: number[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (keep[face]) continue;
    let kept = 0;
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next >= 0 && keep[next]) kept += 1;
    }
    if (kept === 0) continue;
    const open = faceOpenness(surface, program, face);
    const roof = roofWeight(surface.normals[face * 3 + 1] ?? 0);
    const need = roof > 0.55 ? (open > 0.5 ? 3 : 2) : open > 0.72 ? 4 : open > 0.4 ? 3 : 2;
    if (kept >= need) add.push(face);
  }
  for (let index = 0; index < add.length; index += 1) keep[add[index]] = 1;
}

function fillProgramHoles(surface: ExteriorSurface, keep: Uint8Array, program: Float32Array | null) {
  const seen = new Uint8Array(surface.faceCount);
  for (let start = 0; start < surface.faceCount; start += 1) {
    if (keep[start] || seen[start]) continue;
    const queue = [start];
    seen[start] = 1;
    let touchesRim = false;
    let size = 0;
    let openSum = 0;
    let roofSum = 0;
    for (let head = 0; head < queue.length; head += 1) {
      const face = queue[head];
      size += 1;
      openSum += faceOpenness(surface, program, face);
      roofSum += roofWeight(surface.normals[face * 3 + 1] ?? 0);
      const base = face * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const next = surface.neighbors[base + slot];
        if (next < 0) {
          touchesRim = true;
          continue;
        }
        if (keep[next] || seen[next]) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    if (touchesRim || size === 0) continue;
    const open = openSum / size;
    const roof = roofSum / size;
    let limit = open > 0.72 ? 8 : open > 0.4 ? 26 : 80;
    if (roof > 0.55) limit = open > 0.5 ? 16 : 130;
    if (size > limit) continue;
    for (let index = 0; index < queue.length; index += 1) keep[queue[index]] = 1;
  }
}

function hasFace(keep: Uint8Array) {
  for (let face = 0; face < keep.length; face += 1) if (keep[face]) return true;
  return false;
}

function dropSmallComponents(surface: ExteriorSurface, keep: Uint8Array, minimum: number) {
  const labels = new Int32Array(surface.faceCount).fill(-1);
  const sizes: number[] = [];
  for (let start = 0; start < surface.faceCount; start += 1) {
    if (!keep[start] || labels[start] >= 0) continue;
    const id = sizes.length;
    const queue = [start];
    labels[start] = id;
    let size = 0;
    for (let head = 0; head < queue.length; head += 1) {
      size += 1;
      const base = queue[head] * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const next = surface.neighbors[base + slot];
        if (next < 0 || !keep[next] || labels[next] >= 0) continue;
        labels[next] = id;
        queue.push(next);
      }
    }
    sizes.push(size);
  }
  if (sizes.length <= 1) return;
  let largest = 0;
  for (let index = 1; index < sizes.length; index += 1) if (sizes[index] > sizes[largest]) largest = index;
  for (let face = 0; face < keep.length; face += 1) {
    if (!keep[face]) continue;
    const id = labels[face];
    if (id !== largest && sizes[id] < minimum) keep[face] = 0;
  }
}

function linkMembrane(
  surface: ExteriorSurface,
  field: Float32Array,
  keep: Uint8Array,
  program: Float32Array | null = null,
) {
  for (let guard = 0; guard < 14; guard += 1) {
    const labels = new Int32Array(surface.faceCount).fill(-1);
    const sizes: number[] = [];
    for (let start = 0; start < surface.faceCount; start += 1) {
      if (!keep[start] || labels[start] >= 0) continue;
      const id = sizes.length;
      const queue = [start];
      labels[start] = id;
      let size = 0;
      for (let head = 0; head < queue.length; head += 1) {
        size += 1;
        const base = queue[head] * 4;
        for (let slot = 0; slot < 4; slot += 1) {
          const next = surface.neighbors[base + slot];
          if (next < 0 || !keep[next] || labels[next] >= 0) continue;
          labels[next] = id;
          queue.push(next);
        }
      }
      sizes.push(size);
    }
    if (sizes.length <= 1) return;
    let main = 0;
    for (let index = 1; index < sizes.length; index += 1) if (sizes[index] > sizes[main]) main = index;
    const prev = new Int32Array(surface.faceCount).fill(-1);
    const seen = new Uint8Array(surface.faceCount);
    const queue = new Int32Array(surface.faceCount);
    let head = 0;
    let tail = 0;
    for (let face = 0; face < surface.faceCount; face += 1) {
      if (labels[face] !== main) continue;
      seen[face] = 1;
      queue[tail] = face;
      tail += 1;
    }
    let found = -1;
    while (head < tail) {
      const face = queue[head];
      head += 1;
      if (labels[face] >= 0 && labels[face] !== main && sizes[labels[face]] >= 12) {
        found = face;
        break;
      }
      const base = face * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const next = surface.neighbors[base + slot];
        if (next < 0 || seen[next]) continue;
        seen[next] = 1;
        prev[next] = face;
        queue[tail] = next;
        tail += 1;
      }
    }
    if (found < 0) return;
    let cursor = found;
    while (cursor >= 0 && labels[cursor] !== main) {
      keep[cursor] = 1;
      const base = cursor * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const next = surface.neighbors[base + slot];
        if (next < 0 || keep[next]) continue;
        if (faceOpenness(surface, program, next) > 0.72 && (field[next] ?? 0) < 0.45) continue;
        keep[next] = 1;
      }
      cursor = prev[cursor];
    }
  }
}

function weldShell(surface: ExteriorSurface, keep: Uint8Array | null = null): WeldedShell {
  const map = new Map<string, number>();
  const coords: number[] = [];
  const cornerVertex = new Int32Array(surface.faceCount * 4);
  const indexOf = (x: number, y: number, z: number) => {
    const key = `${Math.round(x * 100) / 100}:${Math.round(y * 100) / 100}:${Math.round(z * 100) / 100}`;
    const found = map.get(key);
    if (found != null) return found;
    const id = coords.length / 3;
    coords.push(x, y, z);
    map.set(key, id);
    return id;
  };
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (keep && !keep[face]) {
      cornerVertex[face * 4] = -1;
      cornerVertex[face * 4 + 1] = -1;
      cornerVertex[face * 4 + 2] = -1;
      cornerVertex[face * 4 + 3] = -1;
      continue;
    }
    const base = face * 12;
    for (let corner = 0; corner < 4; corner += 1) {
      const at = base + corner * 3;
      cornerVertex[face * 4 + corner] = indexOf(surface.corners[at], surface.corners[at + 1], surface.corners[at + 2]);
    }
  }
  const indices: number[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (keep && !keep[face]) continue;
    const corner = face * 4;
    const a = cornerVertex[corner];
    const b = cornerVertex[corner + 1];
    const c = cornerVertex[corner + 2];
    const d = cornerVertex[corner + 3];
    if (a !== b && b !== c && c !== a) indices.push(a, b, c);
    if (a !== c && c !== d && d !== a) indices.push(a, c, d);
  }
  const vertexCount = coords.length / 3;
  const rings: number[][] = Array.from({ length: vertexCount }, () => []);
  const seen: Set<number>[] = Array.from({ length: vertexCount }, () => new Set<number>());
  const link = (a: number, b: number) => {
    if (a === b || seen[a].has(b)) return;
    seen[a].add(b);
    rings[a].push(b);
  };
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const a = indices[triangle];
    const b = indices[triangle + 1];
    const c = indices[triangle + 2];
    link(a, b); link(b, a);
    link(b, c); link(c, b);
    link(c, a); link(a, c);
  }
  return {
    positions: Float32Array.from(coords),
    indices: Uint32Array.from(indices),
    cornerVertex,
    neighbors: rings.map((ring) => Int32Array.from(ring)),
    vertexCount,
  };
}

function buildFine(cornerVertex: Int32Array, faceCount: number, coarseCount: number): FineMesh {
  const edges = new Map<string, number>();
  const parentRows: number[][] = [];
  const add = (ids: number[]) => {
    const id = coarseCount + parentRows.length;
    const row = [-1, -1, -1, -1];
    for (let index = 0; index < ids.length; index += 1) row[index] = ids[index];
    parentRows.push(row);
    return id;
  };
  const edgeId = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const found = edges.get(key);
    if (found != null) return found;
    const id = add([a, b]);
    edges.set(key, id);
    return id;
  };
  const indices: number[] = [];
  const push = (a: number, b: number, c: number) => {
    if (a === b || b === c || c === a) return;
    indices.push(a, b, c);
  };
  for (let face = 0; face < faceCount; face += 1) {
    const corner = face * 4;
    const a = cornerVertex[corner];
    const b = cornerVertex[corner + 1];
    const c = cornerVertex[corner + 2];
    const d = cornerVertex[corner + 3];
    if (a < 0 || b < 0 || c < 0 || d < 0) continue;
    if (a === b || b === c || c === d || d === a) continue;
    const m01 = edgeId(a, b);
    const m12 = edgeId(b, c);
    const m23 = edgeId(c, d);
    const m30 = edgeId(d, a);
    const center = add([a, b, c, d]);
    push(a, m01, center);
    push(m01, b, center);
    push(b, m12, center);
    push(m12, c, center);
    push(c, m23, center);
    push(m23, d, center);
    push(d, m30, center);
    push(m30, a, center);
  }
  const vertexCount = coarseCount + parentRows.length;
  const parent = new Int32Array(parentRows.length * 4);
  parentRows.forEach((row, index) => {
    parent.set(row, index * 4);
  });
  const indexArray = Uint32Array.from(indices);
  const neighbors = linkNeighbors(indexArray, vertexCount);
  const boundary = boundaryMask(indexArray, vertexCount);
  const pinned = groundLoop(indexArray, vertexCount);
  return { indices: indexArray, neighbors, boundary, pinned, parent, vertexCount, coarseCount };
}

function expandFine(coarse: Float32Array, fine: FineMesh) {
  const positions = new Float32Array(fine.vertexCount * 3);
  positions.set(coarse.subarray(0, fine.coarseCount * 3));
  const born = fine.vertexCount - fine.coarseCount;
  for (let index = 0; index < born; index += 1) {
    const row = index * 4;
    let x = 0;
    let y = 0;
    let z = 0;
    let count = 0;
    for (let slot = 0; slot < 4; slot += 1) {
      const parent = fine.parent[row + slot];
      if (parent < 0) continue;
      const at = parent * 3;
      x += coarse[at];
      y += coarse[at + 1];
      z += coarse[at + 2];
      count += 1;
    }
    if (count === 0) continue;
    const at = (fine.coarseCount + index) * 3;
    positions[at] = x / count;
    positions[at + 1] = y / count;
    positions[at + 2] = z / count;
  }
  return positions;
}

function relax(
  positions: Float32Array,
  neighbors: Int32Array[],
  boundary: Uint8Array,
  scale: number,
  highPass: number,
  pinned?: Uint8Array,
) {
  const next = new Float32Array(positions);
  for (let vertex = 0; vertex < neighbors.length; vertex += 1) {
    if (pinned?.[vertex]) continue;
    const ring = neighbors[vertex];
    const at = vertex * 3;
    if (ring.length === 0) continue;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let index = 0; index < ring.length; index += 1) {
      const other = ring[index] * 3;
      x += positions[other];
      y += positions[other + 1];
      z += positions[other + 2];
    }
    const inverse = 1 / ring.length;
    let dx = x * inverse - positions[at];
    let dy = y * inverse - positions[at + 1];
    let dz = z * inverse - positions[at + 2];
    const length = Math.hypot(dx, dy, dz);
    if (length <= highPass) continue;
    const response = highPass > 0 ? Math.min(1, (length - highPass) / highPass) : 1;
    if (length > STEP_LIMIT_FT) {
      const limited = STEP_LIMIT_FT / length;
      dx *= limited;
      dy *= limited;
      dz *= limited;
    }
    const gain = (boundary[vertex] ? BOUNDARY_SCALE : 1) * scale * response;
    next[at] = positions[at] + dx * gain;
    next[at + 1] = positions[at + 1] + dy * gain;
    next[at + 2] = positions[at + 2] + dz * gain;
  }
  positions.set(next);
}

function averageOntoCorners(
  surface: ExteriorSurface,
  values: Float32Array | null,
  cornerVertex: Int32Array,
  vertexCount: number,
  keep: Uint8Array | null,
) {
  const sum = new Float32Array(vertexCount);
  const weight = new Float32Array(vertexCount);
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (keep && !keep[face]) continue;
    const value = values?.[face] ?? 0;
    for (let corner = 0; corner < 4; corner += 1) {
      const vertex = cornerVertex[face * 4 + corner];
      if (vertex < 0) continue;
      sum[vertex] += value;
      weight[vertex] += 1;
    }
  }
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    if (weight[vertex] > 0) sum[vertex] /= weight[vertex];
  }
  return sum;
}

function expandScalar(coarse: Float32Array, fine: FineMesh) {
  const out = new Float32Array(fine.vertexCount);
  out.set(coarse.subarray(0, Math.min(coarse.length, fine.coarseCount)));
  const born = fine.vertexCount - fine.coarseCount;
  for (let index = 0; index < born; index += 1) {
    const row = index * 4;
    let sum = 0;
    let count = 0;
    for (let slot = 0; slot < 4; slot += 1) {
      const parent = fine.parent[row + slot];
      if (parent < 0) continue;
      sum += out[parent];
      count += 1;
    }
    if (count > 0) out[fine.coarseCount + index] = sum / count;
  }
  return out;
}

function gaugeLimits(span: Float32Array, fine: boolean) {
  const limits = new Float32Array(span.length);
  const solid = fine ? 0.28 : 0.22;
  const across = fine ? 1.4 : 0.85;
  for (let vertex = 0; vertex < span.length; vertex += 1) {
    const weight = span[vertex] < 0 ? 0 : span[vertex] > 1 ? 1 : span[vertex];
    limits[vertex] = solid + (across - solid) * weight;
  }
  return limits;
}

function offsetAlongNormal(positions: Float32Array, indices: Uint32Array, gauge: Float32Array) {
  const count = positions.length / 3;
  const normals = new Float32Array(positions.length);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
    normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
    normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
  }
  for (let vertex = 0; vertex < count; vertex += 1) {
    const at = vertex * 3;
    const length = Math.hypot(normals[at], normals[at + 1], normals[at + 2]);
    if (length < 1e-6) continue;
    const distance = gauge[vertex] ?? 0;
    positions[at] += (normals[at] / length) * distance;
    positions[at + 1] += (normals[at + 1] / length) * distance;
    positions[at + 2] += (normals[at + 2] / length) * distance;
  }
}

function clampToShell(
  positions: Float32Array,
  anchor: Float32Array,
  maxMove: number,
  pinned?: Uint8Array,
  limits?: Float32Array,
) {
  for (let index = 0; index < positions.length; index += 3) {
    const vertex = index / 3;
    if (pinned?.[vertex]) continue;
    const cap = limits ? limits[vertex] ?? maxMove : maxMove;
    const capSq = cap * cap;
    const x = positions[index] - anchor[index];
    const y = positions[index + 1] - anchor[index + 1];
    const z = positions[index + 2] - anchor[index + 2];
    const lengthSq = x * x + y * y + z * z;
    if (lengthSq <= capSq || lengthSq === 0) continue;
    const scale = cap / Math.sqrt(lengthSq);
    positions[index] = anchor[index] + x * scale;
    positions[index + 1] = anchor[index + 1] + y * scale;
    positions[index + 2] = anchor[index + 2] + z * scale;
  }
}

function declinedRepairs(shell: WeldedShell) {
  const neighbors = boundaryAdjacency(shell.indices, shell.vertexCount);
  const walked = new Uint8Array(shell.vertexCount);
  const loops: number[][] = [];
  for (let start = 0; start < shell.vertexCount; start += 1) {
    if (walked[start] || neighbors[start].length === 0) continue;
    const loop: number[] = [];
    const queue = [start];
    walked[start] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      const vertex = queue[head];
      loop.push(vertex);
      for (const next of neighbors[vertex]) {
        if (walked[next]) continue;
        walked[next] = 1;
        queue.push(next);
      }
    }
    loops.push(loop);
  }
  const longest = loops.reduce((best, loop) => Math.max(best, loop.length), 0);
  let count = 0;
  let maxFt = 0;
  for (const loop of loops) {
    if (loop.length === longest || loop.length < 3) continue;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const vertex of loop) {
      cx += shell.positions[vertex * 3];
      cy += shell.positions[vertex * 3 + 1];
      cz += shell.positions[vertex * 3 + 2];
    }
    const inverse = 1 / loop.length;
    cx *= inverse;
    cy *= inverse;
    cz *= inverse;
    let span = 0;
    for (const vertex of loop) {
      span = Math.max(span, Math.hypot(
        shell.positions[vertex * 3] - cx,
        shell.positions[vertex * 3 + 1] - cy,
        shell.positions[vertex * 3 + 2] - cz,
      ));
    }
    if (span <= MAX_MOVE_FT) continue;
    count += 1;
    if (span > maxFt) maxFt = span;
  }
  return { count, maxFt };
}

function linkNeighbors(indices: Uint32Array, vertexCount: number) {
  const rings: number[][] = Array.from({ length: vertexCount }, () => []);
  const seen: Set<number>[] = Array.from({ length: vertexCount }, () => new Set<number>());
  const link = (a: number, b: number) => {
    if (a === b || seen[a].has(b)) return;
    seen[a].add(b);
    rings[a].push(b);
  };
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const a = indices[triangle];
    const b = indices[triangle + 1];
    const c = indices[triangle + 2];
    link(a, b); link(b, a);
    link(b, c); link(c, b);
    link(c, a); link(a, c);
  }
  return rings.map((ring) => Int32Array.from(ring));
}

function boundaryMask(indices: Uint32Array, vertexCount: number) {
  const edges = new Map<string, number>();
  const mark = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  for (let index = 0; index < indices.length; index += 3) {
    mark(indices[index], indices[index + 1]);
    mark(indices[index + 1], indices[index + 2]);
    mark(indices[index + 2], indices[index]);
  }
  const boundary = new Uint8Array(vertexCount);
  edges.forEach((count, key) => {
    if (count !== 1) return;
    const split = key.indexOf(":");
    boundary[Number(key.slice(0, split))] = 1;
    boundary[Number(key.slice(split + 1))] = 1;
  });
  return boundary;
}

function boundaryAdjacency(indices: Uint32Array, vertexCount: number) {
  const edges = new Map<string, number>();
  const mark = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  for (let index = 0; index < indices.length; index += 3) {
    mark(indices[index], indices[index + 1]);
    mark(indices[index + 1], indices[index + 2]);
    mark(indices[index + 2], indices[index]);
  }
  const neighbors: number[][] = Array.from({ length: vertexCount }, () => []);
  edges.forEach((count, key) => {
    if (count !== 1) return;
    const split = key.indexOf(":");
    const a = Number(key.slice(0, split));
    const b = Number(key.slice(split + 1));
    neighbors[a].push(b);
    neighbors[b].push(a);
  });
  return neighbors;
}

function boundaryVertices(shell: WeldedShell) {
  return boundaryMask(shell.indices, shell.vertexCount);
}

function groundLoop(indices: Uint32Array, vertexCount: number) {
  const neighbors = boundaryAdjacency(indices, vertexCount);
  const walked = new Uint8Array(vertexCount);
  const pinned = new Uint8Array(vertexCount);
  let longest: number[] = [];
  for (let start = 0; start < vertexCount; start += 1) {
    if (walked[start] || neighbors[start].length === 0) continue;
    const loop: number[] = [];
    const queue = [start];
    walked[start] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      const vertex = queue[head];
      loop.push(vertex);
      for (const next of neighbors[vertex]) {
        if (walked[next]) continue;
        walked[next] = 1;
        queue.push(next);
      }
    }
    if (loop.length > longest.length) longest = loop;
  }
  for (const vertex of longest) pinned[vertex] = 1;
  return pinned;
}

function roundOpenings(positions: Float32Array, indices: Uint32Array, ground: Uint8Array, span: Float32Array | null = null) {
  const count = positions.length / 3;
  const boundary = boundaryMask(indices, count);
  const neighbors = boundaryAdjacency(indices, count);
  const current = new Float32Array(positions);
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < 6; pass += 1) {
    next.set(current);
    for (let vertex = 0; vertex < count; vertex += 1) {
      if (!boundary[vertex] || ground[vertex]) continue;
      const ring = neighbors[vertex];
      if (ring.length === 0) continue;
      let x = 0;
      let y = 0;
      let z = 0;
      for (let index = 0; index < ring.length; index += 1) {
        const other = ring[index] * 3;
        x += current[other];
        y += current[other + 1];
        z += current[other + 2];
      }
      const at = vertex * 3;
      const dx = x / ring.length - current[at];
      const dy = y / ring.length - current[at + 1];
      const dz = z / ring.length - current[at + 2];
      const length = Math.hypot(dx, dy, dz);
      const freedom = span ? 0.18 + 0.82 * Math.min(1, Math.max(0, span[vertex] ?? 0)) : 1;
      const gain = (length > 1.6 ? 1.6 / length : 0.72) * freedom;
      next[at] = current[at] + dx * gain;
      next[at + 1] = current[at + 1] + dy * gain;
      next[at + 2] = current[at + 2] + dz * gain;
      const cap = 0.35 + 2.05 * freedom;
      const drift = Math.hypot(next[at] - positions[at], next[at + 1] - positions[at + 1], next[at + 2] - positions[at + 2]);
      if (drift > cap) {
        const scale = cap / drift;
        next[at] = positions[at] + (next[at] - positions[at]) * scale;
        next[at + 1] = positions[at + 1] + (next[at + 1] - positions[at + 1]) * scale;
        next[at + 2] = positions[at + 2] + (next[at + 2] - positions[at + 2]) * scale;
      }
    }
    current.set(next);
  }
  return current;
}

function rollRims(
  positions: Float32Array,
  indices: Uint32Array,
  ground: Uint8Array,
  lift: number,
  span: Float32Array | null = null,
) {
  const count = positions.length / 3;
  const boundary = boundaryMask(indices, count);
  const neighbors = linkNeighbors(indices, count);
  const near = new Float32Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) if (boundary[vertex]) near[vertex] = 1;
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (!boundary[vertex]) continue;
    const ring = neighbors[vertex];
    for (let index = 0; index < ring.length; index += 1) {
      if (near[ring[index]] < 0.42) near[ring[index]] = 0.42;
    }
  }
  const normals = new Float32Array(positions.length);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
    normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
    normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
  }
  const out = new Float32Array(positions);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const weight = ground[vertex] ? near[vertex] * 0.18 : near[vertex];
    if (weight <= 0) continue;
    const at = vertex * 3;
    const length = Math.hypot(normals[at], normals[at + 1], normals[at + 2]);
    if (length < 1e-6) continue;
    const local = span ? lift * (0.12 + 0.88 * Math.min(1, Math.max(0, span[vertex] ?? 0))) : lift;
    out[at] += (normals[at] / length) * local * weight;
    out[at + 1] += (normals[at + 1] / length) * local * weight;
    out[at + 2] += (normals[at + 2] / length) * local * weight;
  }
  return out;
}

function displacementOf(birth: Float32Array, positions: Float32Array, coarseCount: number) {
  let max = 0;
  let coarseSum = 0;
  let coarseUsed = 0;
  let chamferSum = 0;
  let chamferCount = 0;
  let chamferMax = 0;
  for (let index = 0; index < birth.length; index += 3) {
    const distance = Math.hypot(
      positions[index] - birth[index],
      positions[index + 1] - birth[index + 1],
      positions[index + 2] - birth[index + 2],
    );
    if (distance > max) max = distance;
    if (index / 3 < coarseCount) {
      coarseSum += distance;
      coarseUsed += 1;
    } else {
      chamferSum += distance;
      chamferCount += 1;
      if (distance > chamferMax) chamferMax = distance;
    }
  }
  return {
    max,
    coarseMean: coarseUsed > 0 ? coarseSum / coarseUsed : 0,
    chamferMean: chamferCount > 0 ? chamferSum / chamferCount : 0,
    chamferMax,
  };
}

function triangleArea(positions: Float32Array, indices: Uint32Array) {
  let area = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    area += Math.hypot(cx, cy, cz) * 0.5;
  }
  return area;
}

function topologyOf(indices: Uint32Array, vertexCount: number) {
  const edges = new Map<string, number>();
  const neighbors: number[][] = Array.from({ length: vertexCount }, () => []);
  const mark = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const count = (edges.get(key) ?? 0) + 1;
    edges.set(key, count);
    if (count === 1) {
      neighbors[a].push(b);
      neighbors[b].push(a);
    }
  };
  for (let index = 0; index < indices.length; index += 3) {
    mark(indices[index], indices[index + 1]);
    mark(indices[index + 1], indices[index + 2]);
    mark(indices[index + 2], indices[index]);
  }
  let boundaryEdges = 0;
  const boundaryNeighbors: number[][] = Array.from({ length: vertexCount }, () => []);
  edges.forEach((count, key) => {
    if (count !== 1) return;
    boundaryEdges += 1;
    const split = key.indexOf(":");
    const a = Number(key.slice(0, split));
    const b = Number(key.slice(split + 1));
    boundaryNeighbors[a].push(b);
    boundaryNeighbors[b].push(a);
  });
  const walked = new Uint8Array(vertexCount);
  const openLoopLengths: number[] = [];
  for (let start = 0; start < vertexCount; start += 1) {
    if (walked[start] || boundaryNeighbors[start].length === 0) continue;
    const queue = [start];
    walked[start] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      for (const next of boundaryNeighbors[queue[head]]) {
        if (walked[next]) continue;
        walked[next] = 1;
        queue.push(next);
      }
    }
    openLoopLengths.push(queue.length);
  }
  openLoopLengths.sort((a, b) => b - a);
  const seen = new Uint8Array(vertexCount);
  let components = 0;
  const queue: number[] = [];
  for (let start = 0; start < vertexCount; start += 1) {
    if (seen[start] || neighbors[start].length === 0) continue;
    components += 1;
    queue.push(start);
    seen[start] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      for (const next of neighbors[queue[head]]) {
        if (seen[next]) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    queue.length = 0;
  }
  return { components, boundaryEdges, openLoops: openLoopLengths.length, openLoopLengths };
}
