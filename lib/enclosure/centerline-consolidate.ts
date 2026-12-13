/**
 * Centerline consolidation + adaptive Tero + sparse capsule meshing.
 * Capsule resolution = R_MIN / 2. Long-corridor island stays out (caller).
 */

import {
  assignMurrayRadii,
  capsuleSDF,
  R_MAX_FT,
  R_MIN_FT,
  type NetworkEdge,
  type NetworkGraph,
  type NetworkNode,
  type NetworkMesh,
} from "./network-sdf-mesh";
import { sampleClusterId, sampleVoid, type CrawlField } from "./crawl-sdf";
import { sampleCorridorId } from "./crawl-corridors";
import { pruneDeadEnds, type TubeLine } from "./centerline-network";
import { centerlineProximityComponents } from "./crawl-coverage-audit";

export const DEFAULT_TERO_MU = 1.5;
export const DEFAULT_TERO_ITERS = 24;
export const DEFAULT_TERO_DT = 0.35;
export const DEFAULT_D_MIN = 0.02;
export const DEFAULT_PRUNE_L_FT = 12;
/** Floor for capsule voxels so R_MIN/2 cannot explode the narrow band. */
export const MIN_CAPSULE_VOXEL_FT = 0.4;
/** Draft capsule voxel for slider exploration. */
export const DRAFT_CAPSULE_VOXEL_FT = 0.8;
/** Trail-map / skeleton grid, independent of capsule voxel size. */
export const TRAIL_CELL_FT = 1.25;
/** Snap radius when the skeleton graph still fragments. */
export const POLYLINE_SNAP_FT = 1.5;

export type ConsolidateOptions = {
  rMin?: number;
  rMax?: number;
  pruneL?: number;
  mu?: number;
  teroIters?: number;
  dt?: number;
  dMin?: number;
  densityThreshold?: number;
  draft?: boolean;
  trailCellFt?: number;
};

export type CenterlineLengthReport = {
  totalLengthFt: number;
  overlapLengthFt: number;
  overlapPercent: number;
  cellFt: number;
};

export type ConsolidateReport = {
  length: CenterlineLengthReport;
  before: { nodes: number; edges: number; lengthFt: number };
  afterSkeleton: { nodes: number; edges: number; lengthFt: number };
  afterPrune: { nodes: number; edges: number; lengthFt: number; removedEdges: number };
  afterTero: {
    nodes: number;
    edges: number;
    lengthFt: number;
    removedByD: number;
    belowThreshold: number;
    mu: number;
    iters: number;
  };
  mesh: {
    voxelSizeFt: number;
    requestedVoxelSizeFt: number;
    voxelCapped: boolean;
    warning: string | null;
    activeVoxels: number;
    triangleCount: number;
    buildMs: number;
  };
  corridorEdgeCount: number;
  graphComponents: number;
  meshComponents: number;
  centerlineComponents: number;
  trailComponents: number;
  graphSource: "skeleton" | "polyline";
  trailCellFt: number;
  draft: boolean;
  graph: NetworkGraph;
  meshGeometry: NetworkMesh;
};

const CHUNK_CELLS = 32;

/** Capsule raster AABB: min(a,b) − (max(ra,rb)+pad) … max(a,b) + (max(ra,rb)+pad). */
export function capsuleRasterBounds(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  ra: number, rb: number, pad: number,
) {
  const reach = Math.max(ra, rb) + pad;
  return {
    minX: Math.min(ax, bx) - reach,
    minY: Math.min(ay, by) - reach,
    minZ: Math.min(az, bz) - reach,
    maxX: Math.max(ax, bx) + reach,
    maxY: Math.max(ay, by) + reach,
    maxZ: Math.max(az, bz) + reach,
  };
}

export function graphComponentCount(graph: NetworkGraph) {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    const p = parent.get(x) ?? x;
    if (p !== x) {
      const r = find(p);
      parent.set(x, r);
      return r;
    }
    parent.set(x, x);
    return x;
  };
  for (const node of graph.nodes) parent.set(node.id, node.id);
  for (const edge of graph.edges) {
    const ra = find(edge.a);
    const rb = find(edge.b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const roots = new Set<number>();
  for (const node of graph.nodes) roots.add(find(node.id));
  return roots.size;
}

export function meshComponentCount(mesh: NetworkMesh) {
  const n = mesh.positions.length / 3;
  if (!n || !mesh.indices.length) return 0;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i += 1) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    return r;
  };
  const idx = mesh.indices;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = find(idx[t]);
    const b = find(idx[t + 1]);
    const c = find(idx[t + 2]);
    parent[b] = a;
    parent[c] = a;
  }
  const used = new Set<number>();
  for (let i = 0; i < idx.length; i += 1) used.add(idx[i]);
  const roots = new Set<number>();
  for (const v of used) roots.add(find(v));
  return roots.size;
}

function dist3(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  return Math.hypot(ax - bx, ay - by, az - bz);
}

function graphLength(graph: NetworkGraph) {
  const nodeOf = new Map(graph.nodes.map((node) => [node.id, node]));
  let sum = 0;
  for (const edge of graph.edges) {
    const a = nodeOf.get(edge.a);
    const b = nodeOf.get(edge.b);
    if (!a || !b) continue;
    sum += dist3(a.x, a.y, a.z, b.x, b.y, b.z);
  }
  return sum;
}

function cellKey(ix: number, iy: number, iz: number) {
  return `${ix},${iy},${iz}`;
}

function parseKey(key: string) {
  const [ix, iy, iz] = key.split(",").map(Number);
  return { ix, iy, iz };
}

/** Total polyline length and length that shares a capsule-res voxel with another tube. */
export function centerlineLengthOverlap(
  tubes: readonly TubeLine[],
  cellFt: number,
): CenterlineLengthReport {
  const occupancy = new Map<string, number>();
  let totalLengthFt = 0;
  let overlapLengthFt = 0;

  const stampPoint = (x: number, y: number, z: number, tubeIndex: number) => {
    const ix = Math.floor(x / cellFt);
    const iy = Math.floor(y / cellFt);
    const iz = Math.floor(z / cellFt);
    const key = cellKey(ix, iy, iz);
    const prev = occupancy.get(key);
    if (prev == null) occupancy.set(key, tubeIndex);
    else if (prev >= 0 && prev !== tubeIndex) occupancy.set(key, -1); /** conflict marker */
  };

  /** First pass: stamp tube indices. */
  tubes.forEach((tube, tubeIndex) => {
    const pts = tube.points;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      stampPoint(pts[i], pts[i + 1], pts[i + 2], tubeIndex);
    }
  });

  const isOverlap = (x: number, y: number, z: number, tubeIndex: number) => {
    const ix = Math.floor(x / cellFt);
    const iy = Math.floor(y / cellFt);
    const iz = Math.floor(z / cellFt);
    /** Within 1 voxel: check 3³ neighborhood for another tube. */
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const hit = occupancy.get(cellKey(ix + dx, iy + dy, iz + dz));
          if (hit == null) continue;
          if (hit === -1 || hit !== tubeIndex) return true;
        }
      }
    }
    return false;
  };

  tubes.forEach((tube, tubeIndex) => {
    const pts = tube.points;
    for (let i = 0; i + 5 < pts.length; i += 3) {
      const len = dist3(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], pts[i + 4], pts[i + 5]);
      totalLengthFt += len;
      const mx = (pts[i] + pts[i + 3]) * 0.5;
      const my = (pts[i + 1] + pts[i + 4]) * 0.5;
      const mz = (pts[i + 2] + pts[i + 5]) * 0.5;
      if (isOverlap(mx, my, mz, tubeIndex)) overlapLengthFt += len;
    }
  });

  return {
    totalLengthFt,
    overlapLengthFt,
    overlapPercent: totalLengthFt > 0 ? (100 * overlapLengthFt) / totalLengthFt : 0,
    cellFt,
  };
}

/** 3D DDA: occupy every voxel the segment crosses, including both endpoints. */
export function rasterizeSegment(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cellFt: number,
  occupy: (ix: number, iy: number, iz: number) => void,
) {
  let ix = Math.floor(ax / cellFt);
  let iy = Math.floor(ay / cellFt);
  let iz = Math.floor(az / cellFt);
  const ix1 = Math.floor(bx / cellFt);
  const iy1 = Math.floor(by / cellFt);
  const iz1 = Math.floor(bz / cellFt);
  occupy(ix, iy, iz);
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  const tDeltaX = stepX !== 0 ? Math.abs(cellFt / dx) : Infinity;
  const tDeltaY = stepY !== 0 ? Math.abs(cellFt / dy) : Infinity;
  const tDeltaZ = stepZ !== 0 ? Math.abs(cellFt / dz) : Infinity;
  let tMaxX = stepX !== 0 ? ((stepX > 0 ? (ix + 1) * cellFt : ix * cellFt) - ax) / dx : Infinity;
  let tMaxY = stepY !== 0 ? ((stepY > 0 ? (iy + 1) * cellFt : iy * cellFt) - ay) / dy : Infinity;
  let tMaxZ = stepZ !== 0 ? ((stepZ > 0 ? (iz + 1) * cellFt : iz * cellFt) - az) / dz : Infinity;
  const maxSteps = Math.abs(ix1 - ix) + Math.abs(iy1 - iy) + Math.abs(iz1 - iz) + 3;
  for (let step = 0; step < maxSteps; step += 1) {
    if (ix === ix1 && iy === iy1 && iz === iz1) break;
    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        ix += stepX;
        tMaxX += tDeltaX;
      } else {
        iz += stepZ;
        tMaxZ += tDeltaZ;
      }
    } else if (tMaxY < tMaxZ) {
      iy += stepY;
      tMaxY += tDeltaY;
    } else {
      iz += stepZ;
      tMaxZ += tDeltaZ;
    }
    occupy(ix, iy, iz);
  }
  occupy(ix1, iy1, iz1);
}

/** Trail map from centerline segments, not sample splats. */
export function rasterizeTrailMap(tubes: readonly TubeLine[], cellFt: number) {
  const occupied = new Set<string>();
  const occupy = (ix: number, iy: number, iz: number) => {
    occupied.add(cellKey(ix, iy, iz));
  };
  for (const tube of tubes) {
    const pts = tube.points;
    if (pts.length >= 3 && pts.length < 6) {
      occupy(Math.floor(pts[0] / cellFt), Math.floor(pts[1] / cellFt), Math.floor(pts[2] / cellFt));
      continue;
    }
    for (let i = 0; i + 5 < pts.length; i += 3) {
      rasterizeSegment(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], pts[i + 4], pts[i + 5], cellFt, occupy);
    }
  }
  return occupied;
}

export function voxelComponentCount(occupied: Set<string>) {
  if (!occupied.size) return 0;
  const seen = new Set<string>();
  let count = 0;
  for (const start of occupied) {
    if (seen.has(start)) continue;
    count += 1;
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const cur = stack.pop()!;
      const { ix, iy, iz } = parseKey(cur);
      for (const [dx, dy, dz] of D26) {
        const next = cellKey(ix + dx, iy + dy, iz + dz);
        if (!occupied.has(next) || seen.has(next)) continue;
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return count;
}

/** Convert skeleton voxels to a graph via MST over 26-neighbors, then collapse degree-2 chains. */
export function graphFromSkeleton(occupied: Set<string>, cellFt: number): NetworkGraph {
  const nodeId = new Map<string, number>();
  const nodes: NetworkNode[] = [];
  let next = 0;
  for (const key of occupied) {
    const { ix, iy, iz } = parseKey(key);
    const id = next++;
    nodeId.set(key, id);
    nodes.push({
      id,
      x: (ix + 0.5) * cellFt,
      y: (iy + 0.5) * cellFt,
      z: (iz + 0.5) * cellFt,
    });
  }
  type Cand = { a: number; b: number; w: number };
  const cands: Cand[] = [];
  for (const key of occupied) {
    const a = nodeId.get(key)!;
    const { ix, iy, iz } = parseKey(key);
    for (const [dx, dy, dz] of D26) {
      const other = cellKey(ix + dx, iy + dy, iz + dz);
      const b = nodeId.get(other);
      if (b == null || b <= a) continue;
      cands.push({ a, b, w: Math.hypot(dx, dy, dz) });
    }
  }
  cands.sort((u, v) => u.w - v.w);
  const parent = new Int32Array(nodes.length);
  for (let i = 0; i < parent.length; i += 1) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (c !== r) {
      const n = parent[c];
      parent[c] = r;
      c = n;
    }
    return r;
  };
  const edges: NetworkEdge[] = [];
  let edgeId = 0;
  for (const cand of cands) {
    const ra = find(cand.a);
    const rb = find(cand.b);
    if (ra === rb) continue;
    parent[ra] = rb;
    edges.push({ id: edgeId++, a: cand.a, b: cand.b, flux: 0 });
  }
  return collapseDegree2Chains({ nodes, edges });
}

/** Snap polyline vertices within snapFt, keep tube edges, collapse degree-2 chains. */
export function graphFromSnappedCenterlines(tubes: readonly TubeLine[], snapFt = POLYLINE_SNAP_FT): NetworkGraph {
  type Sample = { x: number; y: number; z: number; tube: number; index: number };
  const samples: Sample[] = [];
  tubes.forEach((tube, tubeIndex) => {
    const pts = tube.points;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      samples.push({ x: pts[i], y: pts[i + 1], z: pts[i + 2], tube: tubeIndex, index: i / 3 });
    }
  });
  const parent = samples.map((_, i) => i);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (c !== r) {
      const n = parent[c];
      parent[c] = r;
      c = n;
    }
    return r;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const cell = Math.max(snapFt, 1e-3);
  const buckets = new Map<string, number[]>();
  samples.forEach((sample, i) => {
    const key = cellKey(Math.floor(sample.x / cell), Math.floor(sample.y / cell), Math.floor(sample.z / cell));
    const list = buckets.get(key) ?? [];
    list.push(i);
    buckets.set(key, list);
  });
  samples.forEach((sample, i) => {
    const ix = Math.floor(sample.x / cell);
    const iy = Math.floor(sample.y / cell);
    const iz = Math.floor(sample.z / cell);
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          for (const j of buckets.get(cellKey(ix + dx, iy + dy, iz + dz)) ?? []) {
            if (j <= i) continue;
            const other = samples[j];
            if (dist3(sample.x, sample.y, sample.z, other.x, other.y, other.z) <= snapFt) unite(i, j);
          }
        }
      }
    }
  });
  const rootToNode = new Map<number, number>();
  const nodes: NetworkNode[] = [];
  const sum = new Map<number, { x: number; y: number; z: number; n: number }>();
  samples.forEach((sample, i) => {
    const root = find(i);
    const acc = sum.get(root) ?? { x: 0, y: 0, z: 0, n: 0 };
    acc.x += sample.x;
    acc.y += sample.y;
    acc.z += sample.z;
    acc.n += 1;
    sum.set(root, acc);
  });
  for (const [root, acc] of sum) {
    const id = nodes.length;
    rootToNode.set(root, id);
    nodes.push({ id, x: acc.x / acc.n, y: acc.y / acc.n, z: acc.z / acc.n });
  }
  const edges: NetworkEdge[] = [];
  const seen = new Set<string>();
  let edgeId = 0;
  const addEdge = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ id: edgeId++, a, b, flux: 0 });
  };
  const sampleNode = samples.map((_, i) => rootToNode.get(find(i))!);
  let cursor = 0;
  tubes.forEach((tube) => {
    const count = Math.floor(tube.points.length / 3);
    for (let i = 0; i + 1 < count; i += 1) {
      addEdge(sampleNode[cursor + i], sampleNode[cursor + i + 1]);
    }
    cursor += count;
  });
  return collapseDegree2Chains({ nodes, edges });
}

export type ComponentGap = {
  distFt: number;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
};

export function largestComponentGaps(graph: NetworkGraph, limit = 8): ComponentGap[] {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    const p = parent.get(x) ?? x;
    if (p !== x) {
      const r = find(p);
      parent.set(x, r);
      return r;
    }
    parent.set(x, x);
    return x;
  };
  for (const node of graph.nodes) parent.set(node.id, node.id);
  for (const edge of graph.edges) {
    const ra = find(edge.a);
    const rb = find(edge.b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const groups = new Map<number, NetworkNode[]>();
  for (const node of graph.nodes) {
    const root = find(node.id);
    const list = groups.get(root) ?? [];
    list.push(node);
    groups.set(root, list);
  }
  const comps = [...groups.values()];
  if (comps.length <= 1) return [];
  const cell = 4;
  const buckets = new Map<string, NetworkNode[]>();
  const nodeRoot = new Map<number, number>();
  for (const node of graph.nodes) {
    nodeRoot.set(node.id, find(node.id));
    const key = cellKey(Math.floor(node.x / cell), Math.floor(node.y / cell), Math.floor(node.z / cell));
    const list = buckets.get(key) ?? [];
    list.push(node);
    buckets.set(key, list);
  }
  const nearest = new Map<number, ComponentGap>();
  for (const node of graph.nodes) {
    const root = nodeRoot.get(node.id)!;
    const ix = Math.floor(node.x / cell);
    const iy = Math.floor(node.y / cell);
    const iz = Math.floor(node.z / cell);
    let best = nearest.get(root) ?? null;
    for (let radius = 1; radius <= 24; radius += 1) {
      let found = false;
      for (let dz = -radius; dz <= radius; dz += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== radius && radius > 1) continue;
            for (const other of buckets.get(cellKey(ix + dx, iy + dy, iz + dz)) ?? []) {
              if (nodeRoot.get(other.id) === root) continue;
              const distFt = dist3(node.x, node.y, node.z, other.x, other.y, other.z);
              if (!best || distFt < best.distFt) {
                best = { distFt, ax: node.x, ay: node.y, az: node.z, bx: other.x, by: other.y, bz: other.z };
                found = true;
              }
            }
          }
        }
      }
      if (best && found && best.distFt <= radius * cell) break;
    }
    if (best) nearest.set(root, best);
  }
  return [...nearest.values()].sort((u, v) => v.distFt - u.distFt).slice(0, limit);
}

function connectivityError(
  graph: NetworkGraph,
  graphCC: number,
  centerlineCC: number,
  trailCC: number,
  source: string,
) {
  const gaps = largestComponentGaps(graph, 6)
    .map((gap) => `${gap.distFt.toFixed(2)} ft`)
    .join(", ");
  return `Graph connectivity check failed before Tero (${source}): graph ${graphCC} components, centerlines ${centerlineCC}, trail map ${trailCC}. Largest gaps: ${gaps || "none"}.`;
}

const D26: Array<[number, number, number]> = [];
for (let dz = -1; dz <= 1; dz += 1) {
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0 && dz === 0) continue;
      D26.push([dx, dy, dz]);
    }
  }
}
const D6: Array<[number, number, number]> = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];

/** Count 26-connected components among occupied voxels in the 3³ neighborhood (excluding center). */
function neighborhoodComponents(occupied: Set<string>, ix: number, iy: number, iz: number) {
  const present: string[] = [];
  for (const [dx, dy, dz] of D26) {
    const key = cellKey(ix + dx, iy + dy, iz + dz);
    if (occupied.has(key)) present.push(key);
  }
  if (present.length <= 1) return present.length;
  const local = new Set(present);
  let comps = 0;
  const stack: string[] = [];
  for (const start of present) {
    if (!local.has(start)) continue;
    comps += 1;
    stack.length = 0;
    stack.push(start);
    local.delete(start);
    while (stack.length) {
      const cur = stack.pop()!;
      const p = parseKey(cur);
      for (const [dx, dy, dz] of D26) {
        const next = cellKey(p.ix + dx, p.iy + dy, p.iz + dz);
        if (!local.has(next)) continue;
        local.delete(next);
        stack.push(next);
      }
    }
  }
  return comps;
}

/**
 * Distance-transform ridge + light simple-point peel.
 * Keeps medial voxels (local DT maxima) then thins residual blobs.
 */
export function skeletonizeSparse(occupied: Set<string>) {
  if (!occupied.size) return occupied;
  /** Bounded DT via multi-source BFS from the exterior of the occupied AABB. */
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const key of occupied) {
    const { ix, iy, iz } = parseKey(key);
    minX = Math.min(minX, ix);
    minY = Math.min(minY, iy);
    minZ = Math.min(minZ, iz);
    maxX = Math.max(maxX, ix);
    maxY = Math.max(maxY, iy);
    maxZ = Math.max(maxZ, iz);
  }
  const dist = new Map<string, number>();
  const queue: string[] = [];
  for (const key of occupied) {
    const { ix, iy, iz } = parseKey(key);
    let border = false;
    for (const [dx, dy, dz] of D6) {
      if (!occupied.has(cellKey(ix + dx, iy + dy, iz + dz))) {
        border = true;
        break;
      }
    }
    if (border || ix === minX || iy === minY || iz === minZ || ix === maxX || iy === maxY || iz === maxZ) {
      dist.set(key, 1);
      queue.push(key);
    }
  }
  for (let qi = 0; qi < queue.length; qi += 1) {
    const cur = queue[qi];
    const d = dist.get(cur)!;
    const { ix, iy, iz } = parseKey(cur);
    for (const [dx, dy, dz] of D6) {
      const next = cellKey(ix + dx, iy + dy, iz + dz);
      if (!occupied.has(next) || dist.has(next)) continue;
      dist.set(next, d + 1);
      queue.push(next);
    }
  }
  const ridge = new Set<string>();
  for (const key of occupied) {
    const d0 = dist.get(key) ?? 1;
    const { ix, iy, iz } = parseKey(key);
    let n6 = 0;
    let maxN = 0;
    for (const [dx, dy, dz] of D6) {
      const nkey = cellKey(ix + dx, iy + dy, iz + dz);
      if (!occupied.has(nkey)) continue;
      n6 += 1;
      maxN = Math.max(maxN, dist.get(nkey) ?? 0);
    }
    /** Strict local DT max, or endpoint — avoids keeping whole equidistant shells. */
    if (n6 <= 1 || d0 > maxN) ridge.add(key);
    else if (d0 >= 2 && d0 === maxN) {
      /** Keep one voxel from DT plateaus when it sits between lower neighbors. */
      let lower = 0;
      for (const [dx, dy, dz] of D6) {
        const nkey = cellKey(ix + dx, iy + dy, iz + dz);
        if (!occupied.has(nkey)) continue;
        if ((dist.get(nkey) ?? 0) < d0) lower += 1;
      }
      if (lower >= 2) ridge.add(key);
    }
  }

  /** Light topology peel on the ridge. */
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 48) {
    changed = false;
    for (const [bx, by, bz] of D6) {
      const doomed: string[] = [];
      for (const key of ridge) {
        const { ix, iy, iz } = parseKey(key);
        if (ridge.has(cellKey(ix + bx, iy + by, iz + bz))) continue;
        let n26 = 0;
        for (const [dx, dy, dz] of D26) {
          if (ridge.has(cellKey(ix + dx, iy + dy, iz + dz))) n26 += 1;
        }
        if (n26 <= 1) continue;
        if (neighborhoodComponents(ridge, ix, iy, iz) !== 1) continue;
        doomed.push(key);
      }
      for (let i = 0; i < doomed.length; i += 2) {
        ridge.delete(doomed[i]);
        changed = true;
      }
    }
  }
  occupied.clear();
  for (const key of ridge) occupied.add(key);
  return occupied;
}

function collapseDegree2Chains(graph: NetworkGraph): NetworkGraph {
  const nodeOf = new Map(graph.nodes.map((node) => [node.id, node]));
  const adj = new Map<number, { other: number; edgeId: number }[]>();
  for (const edge of graph.edges) {
    const la = adj.get(edge.a) ?? [];
    la.push({ other: edge.b, edgeId: edge.id });
    adj.set(edge.a, la);
    const lb = adj.get(edge.b) ?? [];
    lb.push({ other: edge.a, edgeId: edge.id });
    adj.set(edge.b, lb);
  }
  const edgeById = new Map(graph.edges.map((edge) => [edge.id, edge]));
  const usedEdge = new Set<number>();
  const newEdges: NetworkEdge[] = [];
  let nextEdge = 0;
  const keepNodes = new Set<number>();

  const isJunction = (id: number) => ((adj.get(id) ?? []).length !== 2);

  for (const edge of graph.edges) {
    if (usedEdge.has(edge.id)) continue;
    /** Start walk only from a junction/endpoint endpoint. */
    const startIsJ = isJunction(edge.a);
    const endIsJ = isJunction(edge.b);
    if (!startIsJ && !endIsJ) continue;
    const start = startIsJ ? edge.a : edge.b;
    let prev = start;
    let cur = start === edge.a ? edge.b : edge.a;
    usedEdge.add(edge.id);
    while (!isJunction(cur)) {
      const links = adj.get(cur) ?? [];
      const next = links.find((link) => link.other !== prev && !usedEdge.has(link.edgeId));
      if (!next) break;
      usedEdge.add(next.edgeId);
      prev = cur;
      cur = next.other;
    }
    keepNodes.add(start);
    keepNodes.add(cur);
    if (start !== cur) newEdges.push({ id: nextEdge++, a: start, b: cur, flux: 0 });
  }
  /** Leftover edges between junctions. */
  for (const edge of graph.edges) {
    if (usedEdge.has(edge.id)) continue;
    if (isJunction(edge.a) && isJunction(edge.b)) {
      keepNodes.add(edge.a);
      keepNodes.add(edge.b);
      newEdges.push({ id: nextEdge++, a: edge.a, b: edge.b, flux: 0 });
      usedEdge.add(edge.id);
    }
  }

  const nodes = graph.nodes.filter((node) => keepNodes.has(node.id));
  /** Remap if needed — keep original ids. */
  void nodeOf;
  void edgeById;
  return { nodes, edges: newEdges };
}

function solveKirchhoffFlux(
  graph: NetworkGraph,
  conductance: Map<number, number>,
  source: number,
  sinks: readonly number[],
): Map<number, number> {
  const ids = graph.nodes.map((node) => node.id);
  const indexOf = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const supply = new Float64Array(n);
  const share = sinks.length ? 1 / sinks.length : 0;
  const srcIdx = indexOf.get(source);
  if (srcIdx != null) supply[srcIdx] = 1;
  for (const sink of sinks) {
    const idx = indexOf.get(sink);
    if (idx != null) supply[idx] -= share;
  }
  const adj = new Map<number, { other: number; edgeId: number }[]>();
  for (const edge of graph.edges) {
    const la = adj.get(edge.a) ?? [];
    la.push({ other: edge.b, edgeId: edge.id });
    adj.set(edge.a, la);
    const lb = adj.get(edge.b) ?? [];
    lb.push({ other: edge.a, edgeId: edge.id });
    adj.set(edge.b, lb);
  }
  const pressure = new Float64Array(n);
  const pin = srcIdx ?? 0;
  for (let iter = 0; iter < 48; iter += 1) {
    const next = new Float64Array(pressure);
    for (let i = 0; i < n; i += 1) {
      if (i === pin) {
        next[i] = 0;
        continue;
      }
      const id = ids[i];
      const links = adj.get(id) ?? [];
      let diag = 0;
      let off = 0;
      for (const link of links) {
        const g = conductance.get(link.edgeId) ?? 0;
        diag += g;
        off += g * pressure[indexOf.get(link.other)!];
      }
      if (diag < 1e-12) {
        next[i] = pressure[i];
        continue;
      }
      next[i] = (supply[i] + off) / diag;
    }
    pressure.set(next);
  }
  const flux = new Map<number, number>();
  for (const edge of graph.edges) {
    const ia = indexOf.get(edge.a)!;
    const ib = indexOf.get(edge.b)!;
    const g = conductance.get(edge.id) ?? 0;
    flux.set(edge.id, g * (pressure[ia] - pressure[ib]));
  }
  return flux;
}

/** Dijkstra shortest path on conductance-weighted edges; returns edge ids + path length. */
function shortestPathEdges(
  graph: NetworkGraph,
  conductance: Map<number, number>,
  source: number,
  sink: number,
): number[] {
  const adj = new Map<number, { other: number; edgeId: number; cost: number }[]>();
  const nodeOf = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const edge of graph.edges) {
    const a = nodeOf.get(edge.a);
    const b = nodeOf.get(edge.b);
    if (!a || !b) continue;
    const length = Math.max(1e-3, dist3(a.x, a.y, a.z, b.x, b.y, b.z));
    const d = Math.max(1e-6, conductance.get(edge.id) ?? 1e-6);
    const cost = length / d;
    const la = adj.get(edge.a) ?? [];
    la.push({ other: edge.b, edgeId: edge.id, cost });
    adj.set(edge.a, la);
    const lb = adj.get(edge.b) ?? [];
    lb.push({ other: edge.a, edgeId: edge.id, cost });
    adj.set(edge.b, lb);
  }
  const dist = new Map<number, number>();
  const prev = new Map<number, { node: number; edgeId: number }>();
  const heap: { id: number; d: number }[] = [{ id: source, d: 0 }];
  dist.set(source, 0);
  while (heap.length) {
    heap.sort((a, b) => a.d - b.d);
    const cur = heap.shift()!;
    if (cur.id === sink) break;
    if ((dist.get(cur.id) ?? Infinity) < cur.d) continue;
    for (const link of adj.get(cur.id) ?? []) {
      const nd = cur.d + link.cost;
      if (nd >= (dist.get(link.other) ?? Infinity)) continue;
      dist.set(link.other, nd);
      prev.set(link.other, { node: cur.id, edgeId: link.edgeId });
      heap.push({ id: link.other, d: nd });
    }
  }
  if (!prev.has(sink) && source !== sink) return [];
  const edges: number[] = [];
  let walk = sink;
  while (walk !== source) {
    const step = prev.get(walk);
    if (!step) break;
    edges.push(step.edgeId);
    walk = step.node;
  }
  return edges;
}

/**
 * Adaptive Tero: D ← D + dt*(|Q|^μ − D); rotate source among cluster terminals;
 * Q from Kirchhoff when the graph is small, else reinforced shortest-path flow.
 * Weak edges stay in the graph and shrink to rMin; Murray radii clamped to [rMin, rMax].
 * Only PRUNE_L removes dead-end stubs.
 */
export function adaptiveTero(
  graph: NetworkGraph,
  field: CrawlField | null,
  visitedClusterIds: readonly number[],
  options?: { mu?: number; iters?: number; dt?: number; dMin?: number; rMin?: number; rMax?: number },
) {
  const mu = options?.mu ?? DEFAULT_TERO_MU;
  const iters = options?.iters ?? DEFAULT_TERO_ITERS;
  const dt = options?.dt ?? DEFAULT_TERO_DT;
  const dMin = options?.dMin ?? DEFAULT_D_MIN;
  const rMin = options?.rMin ?? R_MIN_FT;
  const rMax = options?.rMax ?? R_MAX_FT;

  const nodeOf = new Map(graph.nodes.map((node) => [node.id, node]));
  const terminals: number[] = [];
  if (field && visitedClusterIds.length) {
    for (const clusterId of visitedClusterIds) {
      let best: number | null = null;
      let bestD = Infinity;
      for (const node of graph.nodes) {
        if (sampleClusterId(field, node.x, node.y, node.z) !== clusterId) continue;
        /** Prefer any on-cluster node; first hit is enough (nodes already sparse). */
        best = node.id;
        bestD = 0;
        break;
      }
      if (best == null) continue;
      if (!terminals.includes(best)) terminals.push(best);
      void bestD;
    }
  }
  if (terminals.length < 2) {
    /** Degree-1 endpoints as soft terminals. */
    const deg = new Map<number, number>();
    for (const edge of graph.edges) {
      deg.set(edge.a, (deg.get(edge.a) ?? 0) + 1);
      deg.set(edge.b, (deg.get(edge.b) ?? 0) + 1);
    }
    for (const node of graph.nodes) {
      if ((deg.get(node.id) ?? 0) === 1) terminals.push(node.id);
      if (terminals.length >= 12) break;
    }
  }
  if (terminals.length < 2) {
    for (const node of graph.nodes.slice(0, Math.min(4, graph.nodes.length))) {
      if (!terminals.includes(node.id)) terminals.push(node.id);
    }
  }

  const conductance = new Map<number, number>();
  for (const edge of graph.edges) {
    const a = nodeOf.get(edge.a)!;
    const b = nodeOf.get(edge.b)!;
    const length = Math.max(1e-3, dist3(a.x, a.y, a.z, b.x, b.y, b.z));
    conductance.set(edge.id, 1 / length);
  }

  const lastFlux = new Map<number, number>();
  for (const edge of graph.edges) lastFlux.set(edge.id, 0);
  const useKirchhoff = graph.nodes.length <= 2500 && graph.edges.length <= 4000;

  for (let iter = 0; iter < iters; iter += 1) {
    const source = terminals[iter % terminals.length];
    const sinks = terminals.filter((id) => id !== source);
    if (!sinks.length) break;

    const flux = new Map<number, number>();
    for (const edge of graph.edges) flux.set(edge.id, 0);

    if (useKirchhoff) {
      const solved = solveKirchhoffFlux(graph, conductance, source, sinks);
      for (const edge of graph.edges) {
        flux.set(edge.id, Math.abs(solved.get(edge.id) ?? 0));
      }
    } else {
      /** Rotate one sink per iter (pairs among terminals) for large graphs. */
      const sink = sinks[iter % sinks.length];
      const path = shortestPathEdges(graph, conductance, source, sink);
      for (const edgeId of path) flux.set(edgeId, 1);
    }

    for (const edge of graph.edges) {
      const q = flux.get(edge.id) ?? 0;
      lastFlux.set(edge.id, Math.max(lastFlux.get(edge.id) ?? 0, q));
      const d = conductance.get(edge.id) ?? 0;
      const next = d + dt * (q ** mu - d);
      conductance.set(edge.id, Math.max(0, next));
    }
  }

  /** Count weak edges; never delete a connecting edge. Dead-end stubs are PRUNE_L only. */
  let belowThreshold = 0;
  const keptEdges: NetworkEdge[] = [];
  for (const edge of graph.edges) {
    const d = conductance.get(edge.id) ?? 0;
    if (d < dMin) belowThreshold += 1;
    keptEdges.push({ ...edge, flux: lastFlux.get(edge.id) ?? 0 });
  }
  const removedByD = 0;
  const used = new Set<number>();
  for (const edge of keptEdges) {
    used.add(edge.a);
    used.add(edge.b);
  }
  const nodes = graph.nodes.filter((node) => used.has(node.id));
  const collapsed = collapseDegree2Chains({ nodes, edges: keptEdges });
  /** Collapsed edges inherit max flux of any original edge touching either endpoint. */
  const fluxAtNode = new Map<number, number>();
  for (const edge of keptEdges) {
    const q = lastFlux.get(edge.id) ?? 0;
    fluxAtNode.set(edge.a, Math.max(fluxAtNode.get(edge.a) ?? 0, q));
    fluxAtNode.set(edge.b, Math.max(fluxAtNode.get(edge.b) ?? 0, q));
  }
  const withFlux: NetworkGraph = {
    nodes: collapsed.nodes,
    edges: collapsed.edges.map((edge) => ({
      ...edge,
      flux: Math.max(fluxAtNode.get(edge.a) ?? 0, fluxAtNode.get(edge.b) ?? 0, 1e-3),
    })),
  };
  void rMin;
  void rMax;
  return {
    graph: withFlux,
    removedByD,
    belowThreshold,
    mu,
    iters,
  };
}

export function applyMurrayRadii(graph: NetworkGraph, rMin: number, rMax: number): NetworkGraph {
  const sized = assignMurrayRadii(graph, rMin, rMax);
  sized.edges = sized.edges.map((edge) => ({
    ...edge,
    radius: Math.max(rMin, Math.min(rMax, edge.radius ?? rMin)),
  }));
  return sized;
}

type CapsuleSeg = {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  ra: number; rb: number;
};

function unionCapsuleSdf(px: number, py: number, pz: number, segs: readonly CapsuleSeg[]) {
  let best = Infinity;
  for (const seg of segs) {
    const d = capsuleSDF(px, py, pz, seg.ax, seg.ay, seg.az, seg.bx, seg.by, seg.bz, seg.ra, seg.rb);
    if (d < best) best = d;
  }
  return best;
}

function chunkKey(cx: number, cy: number, cz: number) {
  return `${cx},${cy},${cz}`;
}

/**
 * Sparse narrow-band capsule mesh from the segment SDF.
 * Raster AABB spans both endpoints. Chunks overlap by the band so capsules
 * that cross a boundary are not clipped. Voxel size floor is MIN_CAPSULE_VOXEL_FT.
 */
export function meshSparseCapsules(
  graph: NetworkGraph,
  rMin = R_MIN_FT,
  rMax = R_MAX_FT,
  cellFt?: number,
): {
  mesh: NetworkMesh;
  voxelSizeFt: number;
  requestedVoxelSizeFt: number;
  voxelCapped: boolean;
  warning: string | null;
  activeVoxels: number;
  buildMs: number;
} {
  const started = Date.now();
  const requested = rMin / 2;
  const cell = cellFt ?? Math.max(MIN_CAPSULE_VOXEL_FT, requested);
  const pad = rMax + 2 * cell;
  const nodeOf = new Map(graph.nodes.map((node) => [node.id, node]));
  const segs: CapsuleSeg[] = [];
  for (const edge of graph.edges) {
    const a = nodeOf.get(edge.a);
    const b = nodeOf.get(edge.b);
    if (!a || !b) continue;
    const radius = Math.max(rMin, Math.min(rMax, edge.radius ?? rMin));
    segs.push({
      ax: a.x, ay: a.y, az: a.z,
      bx: b.x, by: b.y, bz: b.z,
      ra: radius, rb: radius,
    });
  }

  const chunks = new Map<string, CapsuleSeg[]>();
  for (const seg of segs) {
    const box = capsuleRasterBounds(seg.ax, seg.ay, seg.az, seg.bx, seg.by, seg.bz, seg.ra, seg.rb, pad);
    const minCX = Math.floor(box.minX / (CHUNK_CELLS * cell));
    const minCY = Math.floor(box.minY / (CHUNK_CELLS * cell));
    const minCZ = Math.floor(box.minZ / (CHUNK_CELLS * cell));
    const maxCX = Math.floor(box.maxX / (CHUNK_CELLS * cell));
    const maxCY = Math.floor(box.maxY / (CHUNK_CELLS * cell));
    const maxCZ = Math.floor(box.maxZ / (CHUNK_CELLS * cell));
    for (let cz = minCZ; cz <= maxCZ; cz += 1) {
      for (let cy = minCY; cy <= maxCY; cy += 1) {
        for (let cx = minCX; cx <= maxCX; cx += 1) {
          const key = chunkKey(cx, cy, cz);
          const list = chunks.get(key) ?? [];
          list.push(seg);
          chunks.set(key, list);
        }
      }
    }
  }

  const sdf = new Map<string, number>();
  const inside = new Set<string>();
  for (const [ck, local] of chunks) {
    const [cx, cy, cz] = ck.split(",").map(Number);
    const x0 = cx * CHUNK_CELLS;
    const y0 = cy * CHUNK_CELLS;
    const z0 = cz * CHUNK_CELLS;
    for (let iz = z0; iz < z0 + CHUNK_CELLS; iz += 1) {
      for (let iy = y0; iy < y0 + CHUNK_CELLS; iy += 1) {
        for (let ix = x0; ix < x0 + CHUNK_CELLS; ix += 1) {
          const px = (ix + 0.5) * cell;
          const py = (iy + 0.5) * cell;
          const pz = (iz + 0.5) * cell;
          let near = false;
          for (const seg of local) {
            const box = capsuleRasterBounds(seg.ax, seg.ay, seg.az, seg.bx, seg.by, seg.bz, seg.ra, seg.rb, pad);
            if (px < box.minX || px > box.maxX || py < box.minY || py > box.maxY || pz < box.minZ || pz > box.maxZ) continue;
            near = true;
            break;
          }
          if (!near) continue;
          const d = unionCapsuleSdf(px, py, pz, local);
          if (d > pad) continue;
          const key = cellKey(ix, iy, iz);
          const prev = sdf.get(key);
          if (prev == null || d < prev) sdf.set(key, d);
          if (d <= 0) inside.add(key);
        }
      }
    }
  }

  const segsNear = (px: number, py: number, pz: number) => {
    const cx = Math.floor(px / (CHUNK_CELLS * cell));
    const cy = Math.floor(py / (CHUNK_CELLS * cell));
    const cz = Math.floor(pz / (CHUNK_CELLS * cell));
    const local: CapsuleSeg[] = [];
    const seen = new Set<CapsuleSeg>();
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          for (const seg of chunks.get(chunkKey(cx + dx, cy + dy, cz + dz)) ?? []) {
            if (seen.has(seg)) continue;
            seen.add(seg);
            local.push(seg);
          }
        }
      }
    }
    return local.length ? local : segs;
  };

  /** Neighbor samples so surface nets has an outside SDF. */
  for (const key of [...inside]) {
    const { ix, iy, iz } = parseKey(key);
    for (const [dx, dy, dz] of D6) {
      const nkey = cellKey(ix + dx, iy + dy, iz + dz);
      if (sdf.has(nkey)) continue;
      const px = (ix + dx + 0.5) * cell;
      const py = (iy + dy + 0.5) * cell;
      const pz = (iz + dz + 0.5) * cell;
      sdf.set(nkey, unionCapsuleSdf(px, py, pz, segsNear(px, py, pz)));
    }
  }

  const sdfAt = (ix: number, iy: number, iz: number) => sdf.get(cellKey(ix, iy, iz)) ?? pad;
  const positions: number[] = [];
  const indices: number[] = [];
  /** Surface nets: one vertex per mixed cell of 8 SDF samples. */
  const cellVert = new Map<string, number>();
  const corners: Array<[number, number, number]> = [
    [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
    [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
  ];
  const edges: Array<[number, number]> = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  const ensureCellVert = (ix: number, iy: number, iz: number) => {
    const key = cellKey(ix, iy, iz);
    const hit = cellVert.get(key);
    if (hit != null) return hit;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let n = 0;
    for (const [ea, eb] of edges) {
      const ca = corners[ea];
      const cb = corners[eb];
      const da = sdfAt(ix + ca[0], iy + ca[1], iz + ca[2]);
      const db = sdfAt(ix + cb[0], iy + cb[1], iz + cb[2]);
      if ((da <= 0) === (db <= 0)) continue;
      const denom = db - da;
      const t = Math.abs(denom) < 1e-8 ? 0.5 : Math.min(1, Math.max(0, (0 - da) / denom));
      sx += (ix + ca[0] + (cb[0] - ca[0]) * t + 0.5) * cell;
      sy += (iy + ca[1] + (cb[1] - ca[1]) * t + 0.5) * cell;
      sz += (iz + ca[2] + (cb[2] - ca[2]) * t + 0.5) * cell;
      n += 1;
    }
    if (!n) return -1;
    const id = positions.length / 3;
    positions.push(sx / n, sy / n, sz / n);
    cellVert.set(key, id);
    return id;
  };

  const seenEdge = new Set<string>();
  const considerEdge = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cells: Array<[number, number, number]>,
  ) => {
    const da = sdfAt(ax, ay, az);
    const db = sdfAt(bx, by, bz);
    if ((da <= 0) === (db <= 0)) return;
    const ek = `${ax},${ay},${az}|${bx},${by},${bz}`;
    if (seenEdge.has(ek)) return;
    seenEdge.add(ek);
    const ids = cells.map(([cx, cy, cz]) => ensureCellVert(cx, cy, cz)).filter((id) => id >= 0);
    if (ids.length < 3) return;
    const flip = da > 0;
    if (ids.length === 4) {
      if (flip) indices.push(ids[0], ids[2], ids[1], ids[0], ids[3], ids[2]);
      else indices.push(ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]);
    } else if (flip) {
      indices.push(ids[0], ids[2], ids[1]);
    } else {
      indices.push(ids[0], ids[1], ids[2]);
    }
  };

  for (const key of sdf.keys()) {
    const { ix, iy, iz } = parseKey(key);
    considerEdge(ix, iy, iz, ix + 1, iy, iz, [
      [ix, iy - 1, iz - 1], [ix, iy, iz - 1], [ix, iy, iz], [ix, iy - 1, iz],
    ]);
    considerEdge(ix, iy, iz, ix, iy + 1, iz, [
      [ix - 1, iy, iz - 1], [ix, iy, iz - 1], [ix, iy, iz], [ix - 1, iy, iz],
    ]);
    considerEdge(ix, iy, iz, ix, iy, iz + 1, [
      [ix - 1, iy - 1, iz], [ix, iy - 1, iz], [ix, iy, iz], [ix - 1, iy, iz],
    ]);
  }

  const pos = Float32Array.from(positions);
  const idx = Uint32Array.from(indices);
  const normals = new Float32Array(pos.length);
  const eps = cell * 0.35;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    const z = pos[i + 2];
    const near = segsNear(x, y, z);
    const nx = unionCapsuleSdf(x + eps, y, z, near) - unionCapsuleSdf(x - eps, y, z, near);
    const ny = unionCapsuleSdf(x, y + eps, z, near) - unionCapsuleSdf(x, y - eps, z, near);
    const nz = unionCapsuleSdf(x, y, z + eps, near) - unionCapsuleSdf(x, y, z - eps, near);
    const nlen = Math.hypot(nx, ny, nz) || 1;
    normals[i] = nx / nlen;
    normals[i + 1] = ny / nlen;
    normals[i + 2] = nz / nlen;
  }

  return {
    mesh: { positions: pos, indices: idx, normals },
    voxelSizeFt: cell,
    activeVoxels: sdf.size,
    buildMs: Date.now() - started,
    requestedVoxelSizeFt: requested,
    voxelCapped: cell > requested + 1e-9,
    warning: cell > requested + 1e-9
      ? `Voxel size capped at ${cell.toFixed(2)} ft (R_MIN/2 was ${requested.toFixed(2)} ft).`
      : null,
  };
}

/** Full pipeline: length report → consolidate → prune → adaptive Tero → sparse mesh. */
export function consolidateAndMeshCapsules(
  tubes: readonly TubeLine[],
  field: CrawlField | null,
  visitedClusterIds: readonly number[],
  options?: ConsolidateOptions,
): ConsolidateReport {
  const rMin = options?.rMin ?? R_MIN_FT;
  const rMax = options?.rMax ?? R_MAX_FT;
  const pruneL = options?.pruneL ?? DEFAULT_PRUNE_L_FT;
  const draft = options?.draft === true;
  const trailCellFt = options?.trailCellFt ?? TRAIL_CELL_FT;
  const requestedVoxel = draft ? DRAFT_CAPSULE_VOXEL_FT : rMin / 2;
  const cellFt = draft ? DRAFT_CAPSULE_VOXEL_FT : Math.max(MIN_CAPSULE_VOXEL_FT, requestedVoxel);
  const length = centerlineLengthOverlap(tubes, trailCellFt);
  if (typeof process !== "undefined" && process.stderr) {
    process.stderr.write(`length ${length.totalLengthFt.toFixed(1)} ft · overlap ${length.overlapPercent.toFixed(1)}%\n`);
  }

  const occupied = rasterizeTrailMap(tubes, trailCellFt);
  const trailComponents = voxelComponentCount(occupied);
  const centerlineComponents = field
    ? centerlineProximityComponents(field, tubes).componentCount
    : trailComponents;
  if (typeof process !== "undefined" && process.stderr) {
    process.stderr.write(`trail voxels ${occupied.size} · trail CC ${trailComponents} · centerline CC ${centerlineComponents} · skeletonizing…\n`);
  }
  const skeleton = skeletonizeSparse(occupied);
  if (typeof process !== "undefined" && process.stderr) {
    process.stderr.write(`skeleton voxels ${skeleton.size} · graph…\n`);
  }
  let graphSource: "skeleton" | "polyline" = "skeleton";
  let rawGraph = graphFromSkeleton(skeleton, trailCellFt);
  let rawCC = graphComponentCount(rawGraph);
  if (rawCC !== centerlineComponents) {
    if (typeof process !== "undefined" && process.stderr) {
      process.stderr.write(`skeleton graph CC ${rawCC} != centerline CC ${centerlineComponents} · polyline fallback…\n`);
    }
    rawGraph = graphFromSnappedCenterlines(tubes, POLYLINE_SNAP_FT);
    graphSource = "polyline";
    rawCC = graphComponentCount(rawGraph);
  }
  const afterSkeleton = {
    nodes: rawGraph.nodes.length,
    edges: rawGraph.edges.length,
    lengthFt: graphLength(rawGraph),
  };
  if (typeof process !== "undefined" && process.stderr) {
    process.stderr.write(`after ${graphSource} ${afterSkeleton.nodes}n/${afterSkeleton.edges}e · ${afterSkeleton.lengthFt.toFixed(1)} ft · CC ${rawCC} · prune…\n`);
  }

  const pruned = pruneDeadEnds(rawGraph, field, pruneL);
  const afterPrune = {
    nodes: pruned.graph.nodes.length,
    edges: pruned.graph.edges.length,
    lengthFt: graphLength(pruned.graph),
    removedEdges: pruned.removedEdges,
  };
  const prunedCC = graphComponentCount(pruned.graph);
  if (prunedCC !== centerlineComponents) {
    throw new Error(connectivityError(pruned.graph, prunedCC, centerlineComponents, trailComponents, graphSource));
  }

  const tero = adaptiveTero(pruned.graph, field, visitedClusterIds, {
    mu: options?.mu,
    iters: options?.teroIters,
    dt: options?.dt,
    dMin: options?.dMin,
    rMin,
    rMax,
  });
  const sized = applyMurrayRadii(tero.graph, rMin, rMax);
  const afterTero = {
    nodes: sized.nodes.length,
    edges: sized.edges.length,
    lengthFt: graphLength(sized),
    removedByD: tero.removedByD,
    belowThreshold: tero.belowThreshold,
    mu: tero.mu,
    iters: tero.iters,
  };
  if (typeof process !== "undefined" && process.stderr) {
    process.stderr.write(`after tero ${afterTero.nodes}n/${afterTero.edges}e · ${afterTero.lengthFt.toFixed(1)} ft · mesh…\n`);
  }

  const meshed = meshSparseCapsules(sized, rMin, rMax, cellFt);
  const corridorEdgeCount = countCorridorEdges(sized, field);

  /** Rough "before" from raw tubes as polyline graph length. */
  let beforeLength = 0;
  for (const tube of tubes) {
    const pts = tube.points;
    for (let i = 0; i + 5 < pts.length; i += 3) {
      beforeLength += dist3(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], pts[i + 4], pts[i + 5]);
    }
  }

  return {
    length,
    before: { nodes: 0, edges: 0, lengthFt: beforeLength },
    afterSkeleton,
    afterPrune,
    afterTero,
    mesh: {
      voxelSizeFt: meshed.voxelSizeFt,
      requestedVoxelSizeFt: meshed.requestedVoxelSizeFt,
      voxelCapped: meshed.voxelCapped,
      warning: meshed.warning,
      activeVoxels: meshed.activeVoxels,
      triangleCount: meshed.mesh.indices.length / 3,
      buildMs: meshed.buildMs,
    },
    corridorEdgeCount,
    graphComponents: graphComponentCount(sized),
    meshComponents: meshComponentCount(meshed.mesh),
    centerlineComponents,
    trailComponents,
    graphSource,
    trailCellFt,
    draft,
    graph: sized,
    meshGeometry: meshed.mesh,
  };
}

function countCorridorEdges(graph: NetworkGraph, field: CrawlField | null) {
  if (!field) return 0;
  const nodeOf = new Map(graph.nodes.map((node) => [node.id, node]));
  let count = 0;
  for (const edge of graph.edges) {
    const a = nodeOf.get(edge.a);
    const b = nodeOf.get(edge.b);
    if (!a || !b) continue;
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    if (sampleCorridorId(field.corridorIds, field.grid, mx, my, mz) > 0) {
      count += 1;
      continue;
    }
    const midCluster = sampleClusterId(field, mx, my, mz);
    const inVoid = sampleVoid(field, mx, my, mz) <= 0;
    if (midCluster === 0 && inVoid) count += 1;
  }
  return count;
}
