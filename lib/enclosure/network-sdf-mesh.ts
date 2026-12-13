/**
 * Watertight enclosure network from a physarum graph.
 * Edges become tapered capsules; radii follow flux + Murray's law;
 * smooth-min unions fuse branches and seat them onto cluster SDF.
 *
 * The old dual-wall cut-out / ribbon path is not used here.
 */

import type { CrawlField, CrawlGrid, Mesh3 } from "./crawl-sdf";

export const R_MIN_FT = 0.55;
export const R_MAX_FT = 1.85;
export const K_FUSE_FT = 0.85;
export const WALL_T_FT = 0.35;
export const HOLE_MIN_FT = 0.22;
export const HOLE_MAX_FT = 1.15;

export type NetworkNode = { id: number; x: number; y: number; z: number };
export type NetworkEdge = {
  id: number;
  a: number;
  b: number;
  flux: number;
  radius?: number;
};

export type NetworkGraph = {
  nodes: NetworkNode[];
  edges: NetworkEdge[];
};

function clamp01(value: number) {
  return Math.max(0, Math.min(1, value));
}

function smin(a: number, b: number, k: number) {
  if (k <= 1e-8) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** Assign edge radii from normalized flux, then enforce Murray r³ at junctions. */
export function assignMurrayRadii(graph: NetworkGraph, rMin = R_MIN_FT, rMax = R_MAX_FT): NetworkGraph {
  let lo = 0;
  let hi = 1e-6;
  for (const edge of graph.edges) {
    if (edge.flux < lo) lo = edge.flux;
    if (edge.flux > hi) hi = edge.flux;
  }
  const edges = graph.edges.map((edge) => {
    const t = hi === lo ? 0.5 : (edge.flux - lo) / (hi - lo);
    return { ...edge, radius: rMin + (rMax - rMin) * clamp01(t) };
  });
  const byNode = new Map<number, NetworkEdge[]>();
  for (const edge of edges) {
    const listA = byNode.get(edge.a) ?? [];
    listA.push(edge);
    byNode.set(edge.a, listA);
    const listB = byNode.get(edge.b) ?? [];
    listB.push(edge);
    byNode.set(edge.b, listB);
  }
  /** One relaxation pass: largest edge at a node is parent; children satisfy Σ r³ ≈ r_p³. */
  byNode.forEach((incident) => {
    if (incident.length < 2) return;
    const ordered = [...incident].sort((a, b) => (b.radius ?? 0) - (a.radius ?? 0));
    const parent = ordered[0];
    const children = ordered.slice(1);
    const childCube = children.reduce((sum, edge) => sum + (edge.radius ?? rMin) ** 3, 0);
    const parentR = Math.max(rMin, Math.min(rMax, Math.cbrt(Math.max(childCube, (parent.radius ?? rMin) ** 3))));
    parent.radius = parentR;
    if (childCube < 1e-8) return;
    const scale = Math.cbrt((parentR ** 3) / childCube);
    for (const child of children) {
      child.radius = Math.max(rMin, Math.min(rMax, (child.radius ?? rMin) * scale));
    }
  });
  return { nodes: graph.nodes, edges };
}

function nodeOf(graph: NetworkGraph, id: number) {
  const node = graph.nodes.find((item) => item.id === id);
  if (!node) throw new Error(`Network node ${id} is missing.`);
  return node;
}

/** Tapered capsule SDF between two points with end radii ra, rb. */
export function capsuleSDF(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  ra: number, rb: number,
) {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const ab2 = abx * abx + aby * aby + abz * abz || 1e-12;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / ab2));
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const cz = az + abz * t;
  const radius = ra + (rb - ra) * t;
  return Math.hypot(px - cx, py - cy, pz - cz) - radius;
}

function indexOf(grid: CrawlGrid, x: number, y: number, z: number) {
  return (z * grid.ny + y) * grid.nx + x;
}

/**
 * Rasterize each capsule into its padded AABB only, smooth-min into the field.
 * Voxel size should be ≤ R_MIN / 2.
 */
export function rasterizeNetworkSdf(
  graph: NetworkGraph,
  grid: CrawlGrid,
  field: Float32Array,
): Float32Array {
  field.fill(1e6);
  for (const edge of graph.edges) {
    const a = nodeOf(graph, edge.a);
    const b = nodeOf(graph, edge.b);
    const ra = edge.radius ?? R_MIN_FT;
    const rb = edge.radius ?? R_MIN_FT;
    const pad = Math.max(ra, rb) + grid.cell * 2;
    const minX = Math.max(0, Math.floor((Math.min(a.x, b.x) - pad - grid.originX) / grid.cell));
    const maxX = Math.min(grid.nx - 1, Math.ceil((Math.max(a.x, b.x) + pad - grid.originX) / grid.cell));
    const minY = Math.max(0, Math.floor((Math.min(a.y, b.y) - pad - grid.originY) / grid.cell));
    const maxY = Math.min(grid.ny - 1, Math.ceil((Math.max(a.y, b.y) + pad - grid.originY) / grid.cell));
    const minZ = Math.max(0, Math.floor((Math.min(a.z, b.z) - pad - grid.originZ) / grid.cell));
    const maxZ = Math.min(grid.nz - 1, Math.ceil((Math.max(a.z, b.z) + pad - grid.originZ) / grid.cell));
    const k = 0.5 * Math.max(ra, rb);
    for (let z = minZ; z <= maxZ; z += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        const row = (z * grid.ny + y) * grid.nx;
        const py = grid.originY + (y + 0.5) * grid.cell;
        for (let x = minX; x <= maxX; x += 1) {
          const px = grid.originX + (x + 0.5) * grid.cell;
          const pz = grid.originZ + (z + 0.5) * grid.cell;
          const d = capsuleSDF(px, py, pz, a.x, a.y, a.z, b.x, b.y, b.z, ra, rb);
          const index = row + x;
          field[index] = smin(field[index], d, k);
        }
      }
    }
  }
  return field;
}

/** Fuse network into cluster solids with a fillet. */
export function fuseNetworkToClusters(
  networkSdf: Float32Array,
  clusterSdf: Float32Array,
  kFuse = K_FUSE_FT,
) {
  const out = new Float32Array(networkSdf.length);
  for (let i = 0; i < out.length; i += 1) out[i] = smin(networkSdf[i], clusterSdf[i], kFuse);
  return out;
}

/**
 * Build a graph from growth void tubes (centerlines).
 * Legacy path used tube.radius as flux. Prefer `buildCapsuleNetwork` (Tero flux).
 */
export function graphFromTubes(
  tubes: readonly { radius: number; points: number[] }[],
): NetworkGraph {
  const nodes: NetworkNode[] = [];
  const edges: NetworkEdge[] = [];
  let nextNode = 0;
  let nextEdge = 0;
  const key = (x: number, y: number, z: number) =>
    `${Math.round(x * 4) / 4}:${Math.round(y * 4) / 4}:${Math.round(z * 4) / 4}`;
  const map = new Map<string, number>();
  const ensure = (x: number, y: number, z: number) => {
    const idKey = key(x, y, z);
    const hit = map.get(idKey);
    if (hit != null) return hit;
    const id = nextNode++;
    map.set(idKey, id);
    nodes.push({ id, x, y, z });
    return id;
  };
  for (const tube of tubes) {
    const pts = tube.points;
    if (pts.length < 6) continue;
    for (let i = 0; i + 5 < pts.length; i += 3) {
      const a = ensure(pts[i], pts[i + 1], pts[i + 2]);
      const b = ensure(pts[i + 3], pts[i + 4], pts[i + 5]);
      if (a === b) continue;
      /** Placeholder flux — Murray radii expect Tero solve via buildCapsuleNetwork. */
      edges.push({ id: nextEdge++, a, b, flux: tube.radius });
    }
  }
  return assignMurrayRadii({ nodes, edges });
}

export type EnclosureDegreeOptions = {
  /** Per-voxel enclosure degree e ∈ [0,1]. */
  degree?: Float32Array | null;
  wallT?: number;
  holeMin?: number;
  holeMax?: number;
};

/** Multiply edge radii by mix(0.7, 1.3, e) using degree at the edge midpoint. */
export function scaleRadiiByDegree(
  graph: NetworkGraph,
  sampleE: (x: number, y: number, z: number) => number,
): NetworkGraph {
  const edges = graph.edges.map((edge) => {
    const a = nodeOf(graph, edge.a);
    const b = nodeOf(graph, edge.b);
    const e = clamp01(sampleE((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, (a.z + b.z) * 0.5));
    const scale = 0.7 + 0.6 * e;
    return { ...edge, radius: (edge.radius ?? R_MIN_FT) * scale };
  });
  return { nodes: graph.nodes, edges };
}

/**
 * Membrane between branches: shell = |dCrawl| − WALL_T, perforated by a
 * cheap 3D Voronoi hole field scaled by enclosure degree e.
 */
export function membraneSdf(
  dCrawl: Float32Array,
  grid: CrawlGrid,
  degree: Float32Array | null,
  options?: EnclosureDegreeOptions,
) {
  const wallT = options?.wallT ?? WALL_T_FT;
  const holeMin = options?.holeMin ?? HOLE_MIN_FT;
  const holeMax = options?.holeMax ?? HOLE_MAX_FT;
  const out = new Float32Array(dCrawl.length);
  for (let z = 0; z < grid.nz; z += 1) {
    for (let y = 0; y < grid.ny; y += 1) {
      const row = (z * grid.ny + y) * grid.nx;
      const py = grid.originY + (y + 0.5) * grid.cell;
      for (let x = 0; x < grid.nx; x += 1) {
        const index = row + x;
        const px = grid.originX + (x + 0.5) * grid.cell;
        const pz = grid.originZ + (z + 0.5) * grid.cell;
        const shell = Math.abs(dCrawl[index]) - wallT;
        const e = degree ? clamp01(degree[index]) : 0.5;
        const holeR = holeMax + (holeMin - holeMax) * e;
        const cell = 4.2;
        const gx = Math.floor(px / cell);
        const gy = Math.floor(py / cell);
        const gz = Math.floor(pz / cell);
        let best = 1e9;
        for (let oz = -1; oz <= 1; oz += 1) {
          for (let oy = -1; oy <= 1; oy += 1) {
            for (let ox = -1; ox <= 1; ox += 1) {
              const sx = gx + ox;
              const sy = gy + oy;
              const sz = gz + oz;
              const hx = (sx + hash3(sx, sy, sz, 1)) * cell;
              const hy = (sy + hash3(sx, sy, sz, 2)) * cell;
              const hz = (sz + hash3(sx, sy, sz, 3)) * cell;
              best = Math.min(best, Math.hypot(px - hx, py - hy, pz - hz));
            }
          }
        }
        const pores = holeR - best;
        /** Keep membrane where shell is solid and pores are outside. */
        out[index] = Math.max(shell, pores);
      }
    }
  }
  return out;
}

function hash3(x: number, y: number, z: number, salt: number) {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + salt * 19.19) * 43758.5453;
  return n - Math.floor(n);
}

/**
 * Final solid: smin(network, membrane, k) when degree path is on;
 * otherwise network fused to clusters only.
 */
export function composeEnclosureSdf(
  crawl: CrawlField,
  graph: NetworkGraph,
  options?: EnclosureDegreeOptions & { includeMembrane?: boolean },
): { sdf: Float32Array; grid: CrawlGrid } {
  const grid = crawl.grid;
  const network = rasterizeNetworkSdf(graph, grid, new Float32Array(crawl.dCrawl.length));
  let solid = fuseNetworkToClusters(network, crawl.dCluster);
  if (options?.includeMembrane) {
    const membrane = membraneSdf(crawl.dCrawl, grid, options.degree ?? null, options);
    const fused = new Float32Array(solid.length);
    for (let i = 0; i < fused.length; i += 1) fused[i] = smin(solid[i], membrane[i], K_FUSE_FT);
    solid = fused;
  }
  return { sdf: solid, grid };
}

export type NetworkMesh = Mesh3 & { normals: Float32Array };

/** Marching-cubes style dual contour from outside-positive SDF (density = −d). */
export function meshFromSdf(sdf: Float32Array, grid: CrawlGrid): NetworkMesh {
  const density = new Float32Array(sdf.length);
  for (let i = 0; i < sdf.length; i += 1) density[i] = -sdf[i];
  const mesh = extractIso(density, grid, 0);
  const normals = new Float32Array(mesh.positions.length);
  const e = grid.cell * 0.55;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i];
    const y = mesh.positions[i + 1];
    const z = mesh.positions[i + 2];
    const dx = sample(sdf, grid, x + e, y, z) - sample(sdf, grid, x - e, y, z);
    const dy = sample(sdf, grid, x, y + e, z) - sample(sdf, grid, x, y - e, z);
    const dz = sample(sdf, grid, x, y, z + e) - sample(sdf, grid, x, y, z - e);
    const len = Math.hypot(dx, dy, dz) || 1;
    normals[i] = dx / len;
    normals[i + 1] = dy / len;
    normals[i + 2] = dz / len;
  }
  return { ...mesh, normals };
}

function sample(field: Float32Array, grid: CrawlGrid, x: number, y: number, z: number) {
  const fx = (x - grid.originX) / grid.cell - 0.5;
  const fy = (y - grid.originY) / grid.cell - 0.5;
  const fz = (z - grid.originZ) / grid.cell - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const z0 = Math.floor(fz);
  const tx = fx - x0;
  const ty = fy - y0;
  const tz = fz - z0;
  const at = (ix: number, iy: number, iz: number) => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return 1e6;
    return field[indexOf(grid, ix, iy, iz)];
  };
  const c000 = at(x0, y0, z0);
  const c100 = at(x0 + 1, y0, z0);
  const c010 = at(x0, y0 + 1, z0);
  const c110 = at(x0 + 1, y0 + 1, z0);
  const c001 = at(x0, y0, z0 + 1);
  const c101 = at(x0 + 1, y0, z0 + 1);
  const c011 = at(x0, y0 + 1, z0 + 1);
  const c111 = at(x0 + 1, y0 + 1, z0 + 1);
  const c00 = c000 + (c100 - c000) * tx;
  const c10 = c010 + (c110 - c010) * tx;
  const c01 = c001 + (c101 - c001) * tx;
  const c11 = c011 + (c111 - c011) * tx;
  const c0 = c00 + (c10 - c00) * ty;
  const c1 = c01 + (c11 - c01) * ty;
  return c0 + (c1 - c0) * tz;
}

function extractIso(field: Float32Array, grid: CrawlGrid, iso: number): Mesh3 {
  const { nx: sx, ny: sy, nz: sz, originX: ox, originY: oy, originZ: oz, cell } = grid;
  const at = (ix: number, iy: number, iz: number) => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= sx || iy >= sy || iz >= sz) return -1;
    return field[indexOf(grid, ix, iy, iz)];
  };
  const positions: number[] = [];
  const indices: number[] = [];
  const weld = new Map<string, number>();
  const vert = (x: number, y: number, z: number) => {
    const key = `${Math.round(x * 20) / 20}:${Math.round(y * 20) / 20}:${Math.round(z * 20) / 20}`;
    const hit = weld.get(key);
    if (hit != null) return hit;
    const id = positions.length / 3;
    positions.push(x, y, z);
    weld.set(key, id);
    return id;
  };
  const emit = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    x3: number, y3: number, z3: number,
    flip: boolean,
  ) => {
    const a = vert(x0, y0, z0);
    const b = vert(x1, y1, z1);
    const c = vert(x2, y2, z2);
    const d = vert(x3, y3, z3);
    if (flip) indices.push(a, c, b, a, d, c);
    else indices.push(a, b, c, a, c, d);
  };
  const dirs: Array<[number, number, number]> = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  ];
  const h = cell * 0.5;
  for (let iz = 0; iz < sz; iz += 1) {
    for (let iy = 0; iy < sy; iy += 1) {
      for (let ix = 0; ix < sx; ix += 1) {
        const v0 = at(ix, iy, iz);
        if (v0 < iso) continue;
        for (const [dx, dy, dz] of dirs) {
          const v1 = at(ix + dx, iy + dy, iz + dz);
          if (v1 >= iso) continue;
          const denom = v1 - v0;
          const t = Math.abs(denom) < 1e-8 ? 0.5 : Math.min(1, Math.max(0, (iso - v0) / denom));
          const px = ox + (ix + dx * t + 0.5) * cell;
          const py = oy + (iy + dy * t + 0.5) * cell;
          const pz = oz + (iz + dz * t + 0.5) * cell;
          if (dx !== 0) emit(px, py - h, pz - h, px, py + h, pz - h, px, py + h, pz + h, px, py - h, pz + h, dx < 0);
          else if (dy !== 0) emit(px - h, py, pz - h, px + h, py, pz - h, px + h, py, pz + h, px - h, py, pz + h, dy < 0);
          else emit(px - h, py - h, pz, px + h, py - h, pz, px + h, py + h, pz, px - h, py + h, pz, dz < 0);
        }
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}
