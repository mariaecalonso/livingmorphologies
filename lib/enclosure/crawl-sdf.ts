/**
 * Crawl surface for the enclosure organism.
 *
 * crawl = clusters ∪ (closing(clusters, BRIDGE_R) ∩ void) ∪ MST void corridors
 * Closing is SDF dilate (−R) → re-distance → erode (+R).
 * The whole void is never unioned — only the bridged cluster reach inside it.
 *
 * Outside is positive; the surface is the zero level set.
 */

import {
  bakeCorridorsIntoMask,
  proposeCorridorsFromMasks,
  selectCorridorsForBake,
} from "./crawl-corridors";

export const DEFAULT_BRIDGE_R_FT = 6;
export const CRAWL_SDF_CONTRACT = "enclosure-crawl-sdf-v1" as const;

export type Mesh3 = { positions: Float32Array; indices: Uint32Array };

export type CrawlGrid = {
  originX: number;
  originY: number;
  originZ: number;
  cell: number;
  nx: number;
  ny: number;
  nz: number;
};

export type CrawlCorridorMeta = {
  fromIsland: number;
  toIsland: number;
  lengthFt: number;
  widthFt: number;
  path: number[];
};

export type CrawlField = {
  contract: typeof CRAWL_SDF_CONTRACT;
  grid: CrawlGrid;
  /** Signed distance of cluster solids (outside +). */
  dCluster: Float32Array;
  /** Signed distance of void volume (outside +, negative inside habitable void). */
  dVoid: Float32Array;
  /** Closing(clusters, BRIDGE_R). */
  dClosed: Float32Array;
  /** Final crawl solid SDF. */
  dCrawl: Float32Array;
  /**
   * Per-voxel cluster id (1…N), 0 = none.
   * Used to attribute centerlines to placed clusters.
   */
  clusterIds: Uint16Array;
  /** Labels aligned with clusterIds (index 0 unused; id k → labels[k-1]). */
  clusterLabels: string[];
  bridgeR: number;
  /** Per-voxel baked corridor id (1…N), 0 = none. */
  corridorIds?: Uint8Array;
  /** Corridors stamped into dCrawl (short MST links). */
  corridorsBaked?: CrawlCorridorMeta[];
  /** Long corridor kept optional (default off). */
  corridorsSkipped?: CrawlCorridorMeta[];
  includeLongCorridor?: boolean;
};

export type CrawlSurfaceMesh = Mesh3 & {
  normals: Float32Array;
  bridgeR: number;
  cell: number;
  voxelCount: number;
};

type Bounds = { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };

function boundsOf(meshes: readonly Mesh3[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const mesh of meshes) {
    const { positions } = mesh;
    for (let i = 0; i < positions.length; i += 3) {
      minX = Math.min(minX, positions[i]);
      minY = Math.min(minY, positions[i + 1]);
      minZ = Math.min(minZ, positions[i + 2]);
      maxX = Math.max(maxX, positions[i]);
      maxY = Math.max(maxY, positions[i + 1]);
      maxZ = Math.max(maxZ, positions[i + 2]);
    }
  }
  if (!Number.isFinite(minX)) throw new Error("Crawl SDF has no geometry.");
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function gridFor(bounds: Bounds, cell: number, padCells = 4): CrawlGrid {
  const pad = cell * padCells;
  const originX = bounds.minX - pad;
  const originY = bounds.minY - pad;
  const originZ = bounds.minZ - pad;
  return {
    originX,
    originY,
    originZ,
    cell,
    nx: Math.ceil((bounds.maxX + pad - originX) / cell) + 1,
    ny: Math.ceil((bounds.maxY + pad - originY) / cell) + 1,
    nz: Math.ceil((bounds.maxZ + pad - originZ) / cell) + 1,
  };
}

function indexOf(grid: CrawlGrid, x: number, y: number, z: number) {
  return (z * grid.ny + y) * grid.nx + x;
}

/** Rasterize triangle shells, then flood-fill interiors per component id. */
function fillMeshes(
  meshes: readonly Mesh3[],
  grid: CrawlGrid,
  log: (m: string) => void,
): { mask: Uint8Array; ids: Uint16Array } {
  const count = grid.nx * grid.ny * grid.nz;
  const surface = new Uint16Array(count);
  const occupied = new Uint8Array(count);
  const ids = new Uint16Array(count);
  meshes.forEach((mesh, index) => {
    rasterize(mesh, surface, index + 1, grid);
    if (index % 8 === 7 || index === meshes.length - 1) log(`crawl raster ${index + 1}/${meshes.length}`);
  });
  fillInteriors(surface, occupied, ids, grid);
  return { mask: occupied, ids };
}

function fillVoidVolume(mesh: Mesh3, grid: CrawlGrid, log: (m: string) => void): Uint8Array {
  const shell = new Uint16Array(grid.nx * grid.ny * grid.nz);
  rasterize(mesh, shell, 1, grid);
  const shellMask = new Uint8Array(shell.length);
  for (let i = 0; i < shell.length; i += 1) if (shell[i]) shellMask[i] = 1;
  for (let radius = 0; radius <= 3; radius += 1) {
    const block = radius === 0 ? shellMask : dilateMask(shellMask, grid, radius);
    const air = floodAir(block, grid);
    const volume = new Uint8Array(shell.length);
    let interior = 0;
    for (let i = 0; i < shell.length; i += 1) {
      if (air[i]) continue;
      volume[i] = 1;
      if (!block[i]) interior += 1;
    }
    log(`crawl void fill r=${radius} interior=${interior}`);
    if (interior > 2000) return radius === 0 ? volume : erodeMask(volume, grid, radius);
  }
  throw new Error("Habitable void did not enclose a volume for the crawl field.");
}

function rasterize(mesh: Mesh3, surface: Uint16Array, id: number, grid: CrawlGrid) {
  const { positions, indices } = mesh;
  const reach = grid.cell * 0.9;
  const reachSq = reach * reach;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const ax = positions[a];
    const ay = positions[a + 1];
    const az = positions[a + 2];
    const bx = positions[b];
    const by = positions[b + 1];
    const bz = positions[b + 2];
    const cx = positions[c];
    const cy = positions[c + 1];
    const cz = positions[c + 2];
    const minX = Math.max(0, Math.floor((Math.min(ax, bx, cx) - grid.originX) / grid.cell) - 1);
    const maxX = Math.min(grid.nx - 1, Math.ceil((Math.max(ax, bx, cx) - grid.originX) / grid.cell) + 1);
    const minY = Math.max(0, Math.floor((Math.min(ay, by, cy) - grid.originY) / grid.cell) - 1);
    const maxY = Math.min(grid.ny - 1, Math.ceil((Math.max(ay, by, cy) - grid.originY) / grid.cell) + 1);
    const minZ = Math.max(0, Math.floor((Math.min(az, bz, cz) - grid.originZ) / grid.cell) - 1);
    const maxZ = Math.min(grid.nz - 1, Math.ceil((Math.max(az, bz, cz) - grid.originZ) / grid.cell) + 1);
    for (let z = minZ; z <= maxZ; z += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        const row = (z * grid.ny + y) * grid.nx;
        const py = grid.originY + (y + 0.5) * grid.cell;
        for (let x = minX; x <= maxX; x += 1) {
          const px = grid.originX + (x + 0.5) * grid.cell;
          const pz = grid.originZ + (z + 0.5) * grid.cell;
          if (pointTriangleDistanceSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) > reachSq) continue;
          const index = row + x;
          if (surface[index] === 0) surface[index] = id;
        }
      }
    }
  }
}

function fillInteriors(surface: Uint16Array, occupied: Uint8Array, ids: Uint16Array, grid: CrawlGrid) {
  const { nx, ny, nz } = grid;
  const boxes = new Map<number, { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }>();
  for (let index = 0; index < surface.length; index += 1) {
    const id = surface[index];
    if (!id) continue;
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / (nx * ny));
    const box = boxes.get(id) ?? { minX: x, minY: y, minZ: z, maxX: x, maxY: y, maxZ: z };
    box.minX = Math.min(box.minX, x);
    box.minY = Math.min(box.minY, y);
    box.minZ = Math.min(box.minZ, z);
    box.maxX = Math.max(box.maxX, x);
    box.maxY = Math.max(box.maxY, y);
    box.maxZ = Math.max(box.maxZ, z);
    boxes.set(id, box);
  }
  boxes.forEach((box, id) => {
    const seen = new Uint8Array(surface.length);
    const queue: number[] = [];
    const push = (x: number, y: number, z: number) => {
      if (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY || z < box.minZ || z > box.maxZ) return;
      const index = (z * ny + y) * nx + x;
      if (seen[index] || surface[index] === id) return;
      seen[index] = 1;
      queue.push(index);
    };
    for (let z = box.minZ; z <= box.maxZ; z += 1) {
      for (let y = box.minY; y <= box.maxY; y += 1) {
        push(box.minX, y, z);
        push(box.maxX, y, z);
      }
      for (let x = box.minX; x <= box.maxX; x += 1) {
        push(x, box.minY, z);
        push(x, box.maxY, z);
      }
    }
    for (let y = box.minY; y <= box.maxY; y += 1) {
      for (let x = box.minX; x <= box.maxX; x += 1) {
        push(x, y, box.minZ);
        push(x, y, box.maxZ);
      }
    }
    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      const x = index % nx;
      const y = Math.floor(index / nx) % ny;
      const z = Math.floor(index / (nx * ny));
      push(x - 1, y, z);
      push(x + 1, y, z);
      push(x, y - 1, z);
      push(x, y + 1, z);
      push(x, y, z - 1);
      push(x, y, z + 1);
    }
    for (let z = box.minZ; z <= box.maxZ; z += 1) {
      for (let y = box.minY; y <= box.maxY; y += 1) {
        const row = (z * ny + y) * nx;
        for (let x = box.minX; x <= box.maxX; x += 1) {
          const index = row + x;
          if (surface[index] === id || !seen[index]) {
            occupied[index] = 1;
            ids[index] = id;
          }
        }
      }
    }
  });
}

function dilateMask(mask: Uint8Array, grid: CrawlGrid, radius: number) {
  let current = mask;
  for (let pass = 0; pass < radius; pass += 1) {
    const next = new Uint8Array(current);
    const { nx, ny, nz } = grid;
    for (let z = 0; z < nz; z += 1) {
      for (let y = 0; y < ny; y += 1) {
        const row = (z * ny + y) * nx;
        for (let x = 0; x < nx; x += 1) {
          const index = row + x;
          if (!current[index]) continue;
          if (x > 0) next[index - 1] = 1;
          if (x + 1 < nx) next[index + 1] = 1;
          if (y > 0) next[index - nx] = 1;
          if (y + 1 < ny) next[index + nx] = 1;
          if (z > 0) next[index - nx * ny] = 1;
          if (z + 1 < nz) next[index + nx * ny] = 1;
        }
      }
    }
    current = next;
  }
  return current;
}

function erodeMask(mask: Uint8Array, grid: CrawlGrid, radius: number) {
  let current = mask;
  const { nx, ny, nz } = grid;
  for (let pass = 0; pass < radius; pass += 1) {
    const next = new Uint8Array(current.length);
    for (let z = 1; z < nz - 1; z += 1) {
      for (let y = 1; y < ny - 1; y += 1) {
        const row = (z * ny + y) * nx;
        for (let x = 1; x < nx - 1; x += 1) {
          const index = row + x;
          if (!current[index]) continue;
          if (!current[index - 1] || !current[index + 1]) continue;
          if (!current[index - nx] || !current[index + nx]) continue;
          if (!current[index - nx * ny] || !current[index + nx * ny]) continue;
          next[index] = 1;
        }
      }
    }
    current = next;
  }
  return current;
}

function floodAir(block: Uint8Array, grid: CrawlGrid) {
  const { nx, ny, nz } = grid;
  const air = new Uint8Array(block.length);
  const queue = new Int32Array(block.length);
  let tail = 0;
  const push = (index: number) => {
    if (block[index] || air[index]) return;
    air[index] = 1;
    queue[tail++] = index;
  };
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        if (x !== 0 && x !== nx - 1 && y !== 0 && y !== ny - 1 && z !== 0 && z !== nz - 1) continue;
        push(indexOf(grid, x, y, z));
      }
    }
  }
  for (let head = 0; head < tail; head += 1) {
    const index = queue[head];
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / (nx * ny));
    if (x > 0) push(index - 1);
    if (x + 1 < nx) push(index + 1);
    if (y > 0) push(index - nx);
    if (y + 1 < ny) push(index + nx);
    if (z > 0) push(index - nx * ny);
    if (z + 1 < nz) push(index + nx * ny);
  }
  return air;
}

/**
 * Fast 6-neighbor BFS distance in feet → signed (outside +).
 * Enough for projection and iso extraction; capsule meshing uses its own local SDF.
 */
function maskToSdf(mask: Uint8Array, grid: CrawlGrid): Float32Array {
  const { nx, ny, nz, cell } = grid;
  const count = mask.length;
  const dist = new Float32Array(count);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  dist.fill(1e9);
  const step = cell;
  for (let index = 0; index < count; index += 1) {
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / (nx * ny));
    const inside = mask[index] !== 0;
    let boundary = false;
    if (inside) {
      if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) boundary = true;
      else if (
        !mask[index - 1] || !mask[index + 1]
        || !mask[index - nx] || !mask[index + nx]
        || !mask[index - nx * ny] || !mask[index + nx * ny]
      ) boundary = true;
    } else if (
      (x > 0 && mask[index - 1])
      || (x + 1 < nx && mask[index + 1])
      || (y > 0 && mask[index - nx])
      || (y + 1 < ny && mask[index + nx])
      || (z > 0 && mask[index - nx * ny])
      || (z + 1 < nz && mask[index + nx * ny])
    ) boundary = true;
    if (!boundary) continue;
    dist[index] = 0;
    queue[tail++] = index;
  }
  while (head < tail) {
    const index = queue[head++];
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / (nx * ny));
    const base = dist[index] + step;
    const tryPush = (next: number) => {
      if (base + 1e-6 >= dist[next]) return;
      dist[next] = base;
      queue[tail++] = next;
    };
    if (x > 0) tryPush(index - 1);
    if (x + 1 < nx) tryPush(index + 1);
    if (y > 0) tryPush(index - nx);
    if (y + 1 < ny) tryPush(index + nx);
    if (z > 0) tryPush(index - nx * ny);
    if (z + 1 < nz) tryPush(index + nx * ny);
  }
  const sdf = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const d = dist[i] === 1e9 ? cell * 32 : dist[i];
    sdf[i] = mask[i] ? -d : d;
  }
  return sdf;
}

/**
 * Discrete SDF closing: dilate mask by R/cell, erode by R/cell.
 * Equivalent to dilate(d−R) → erode(d+R) on this voxel grid.
 */
export function closeMaskByRadius(mask: Uint8Array, grid: CrawlGrid, radiusFt: number): Uint8Array {
  const radius = Math.max(1, Math.round(radiusFt / grid.cell));
  return erodeMask(dilateMask(mask, grid, radius), grid, radius);
}

/**
 * Build the crawl field on one grid.
 * crawl = clusters ∪ (closing(clusters, BRIDGE_R) ∩ void) ∪ optional MST void corridors.
 */
export function buildCrawlField(
  clusters: readonly Mesh3[],
  voidMesh: Mesh3,
  bridgeR: number,
  options?: {
    cell?: number;
    log?: (message: string) => void;
    clusterLabels?: string[];
    /** Bake the long MST corridor (~56 ft). Default false. */
    includeLongCorridor?: boolean;
  },
): CrawlField {
  const log = options?.log ?? (() => undefined);
  const includeLongCorridor = options?.includeLongCorridor === true;
  const bounds = boundsOf([...clusters, voidMesh]);
  let cell = options?.cell ?? Math.max(2, Math.min(3.5, bridgeR / 2.5));
  let grid = gridFor(bounds, cell);
  /** Cap memory — bump cell until the field fits (same idea as exterior-surface). */
  while (grid.nx * grid.ny * grid.nz > 900_000 && cell < 7) {
    cell += 0.35;
    grid = gridFor(bounds, cell);
  }
  log(`crawl grid ${grid.nx}×${grid.ny}×${grid.nz} @ ${cell.toFixed(2)} ft · BRIDGE_R=${bridgeR}`);
  if (grid.nx * grid.ny * grid.nz > 1_600_000) {
    throw new Error(`Crawl grid too large (${grid.nx * grid.ny * grid.nz} voxels). Increase cell or lower BRIDGE_R.`);
  }
  const filled = fillMeshes(clusters, grid, log);
  const clusterMask = filled.mask;
  const clusterIds = filled.ids;
  const voidMask = fillVoidVolume(voidMesh, grid, log);
  const closed = closeMaskByRadius(clusterMask, grid, bridgeR);
  const crawlMask = new Uint8Array(clusterMask.length);
  for (let i = 0; i < crawlMask.length; i += 1) {
    crawlMask[i] = clusterMask[i] || (closed[i] && voidMask[i]) ? 1 : 0;
  }

  const proposed = proposeCorridorsFromMasks(crawlMask, voidMask, grid, bridgeR);
  const selected = selectCorridorsForBake(proposed, includeLongCorridor);
  const stamped = bakeCorridorsIntoMask(crawlMask, voidMask, grid, selected.baked, bridgeR);
  log(
    `corridors baked ${stamped.baked.length}`
    + stamped.baked.map((c) => ` ${c.fromIsland}↔${c.toIsland} ${c.lengthFt.toFixed(0)}ft`).join("")
    + (selected.skipped.length
      ? ` · skipped long ${selected.skipped.map((c) => `${c.fromIsland}↔${c.toIsland} ${c.lengthFt.toFixed(0)}ft`).join(" ")}`
      : ""),
  );

  log("crawl mask closed; building signed distance…");
  const dCrawl = maskToSdf(crawlMask, grid);
  const dCluster = maskToSdf(clusterMask, grid);
  const dVoid = maskToSdf(voidMask, grid);
  const dClosed = maskToSdf(closed, grid);
  const clusterLabels = options?.clusterLabels?.length === clusters.length
    ? options.clusterLabels
    : clusters.map((_, index) => `cluster-${index + 1}`);
  const slim = (list: typeof stamped.baked) => list.map((c) => ({
    fromIsland: c.fromIsland,
    toIsland: c.toIsland,
    lengthFt: c.lengthFt,
    widthFt: c.widthFt,
    path: c.path,
  }));
  return {
    contract: CRAWL_SDF_CONTRACT,
    grid,
    dCluster,
    dVoid,
    dClosed,
    dCrawl,
    clusterIds,
    clusterLabels,
    bridgeR,
    corridorIds: stamped.corridorIds,
    corridorsBaked: slim(stamped.baked),
    corridorsSkipped: slim(selected.skipped),
    includeLongCorridor,
  };
}

function sampleTrilinear(field: Float32Array, grid: CrawlGrid, x: number, y: number, z: number): number {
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
    if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return grid.cell * 16;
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

export function sampleCrawl(field: CrawlField, x: number, y: number, z: number) {
  return sampleTrilinear(field.dCrawl, field.grid, x, y, z);
}

export function sampleCluster(field: CrawlField, x: number, y: number, z: number) {
  return sampleTrilinear(field.dCluster, field.grid, x, y, z);
}

export function sampleVoid(field: CrawlField, x: number, y: number, z: number) {
  return sampleTrilinear(field.dVoid, field.grid, x, y, z);
}

/** Nearest stored cluster id at a world point (0 = none). */
export function sampleClusterId(field: CrawlField, x: number, y: number, z: number) {
  const { grid, clusterIds } = field;
  const ix = Math.round((x - grid.originX) / grid.cell - 0.5);
  const iy = Math.round((y - grid.originY) / grid.cell - 0.5);
  const iz = Math.round((z - grid.originZ) / grid.cell - 0.5);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return 0;
  return clusterIds[indexOf(grid, ix, iy, iz)] ?? 0;
}

/**
 * Bridge by origin: crawl comes from closing∩void, not the cluster term.
 * dC > 0 (outside / off the cluster solid) AND inside the void volume (dV ≤ 0).
 */
export function isBridgeSample(field: CrawlField, x: number, y: number, z: number) {
  return sampleCluster(field, x, y, z) > 0 && sampleVoid(field, x, y, z) <= 0;
}

function percentile(sorted: number[], p: number) {
  if (sorted.length === 0) return 0;
  const t = (sorted.length - 1) * p;
  const i = Math.floor(t);
  const f = t - i;
  const a = sorted[i];
  const b = sorted[Math.min(sorted.length - 1, i + 1)];
  return a + (b - a) * f;
}

/** Distinct hues for Centerlines debug — one color per connected component. */
export const CENTERLINE_COMPONENT_COLORS = [
  "#c77e5f",
  "#49d7de",
  "#e8c547",
  "#7ec8a3",
  "#d46b9a",
  "#8aa0c8",
  "#e09a5a",
  "#6bcf7f",
  "#c9a0dc",
  "#5eb3c4",
  "#d4a574",
  "#9acd9a",
] as const;

export type CenterlineComponentReport = {
  id: number;
  color: string;
  tubeCount: number;
  tubeIndices: number[];
  clusterIds: number[];
  clusterLabels: string[];
};

export type CenterlineAudit = {
  /** Non-bridge samples. */
  count: number;
  bridgeCount: number;
  max: number;
  mean: number;
  p95: number;
  p99: number;
  componentCount: number;
  components: CenterlineComponentReport[];
  /** Per tube → component id (0-based), or -1 if the tube has no usable points. */
  tubeComponent: number[];
  emptyClusters: { id: number; label: string }[];
};

function tubeEndpoint(points: number[], which: "start" | "end") {
  if (points.length < 3) return null;
  if (which === "start") return { x: points[0], y: points[1], z: points[2] };
  const i = points.length - 3;
  return { x: points[i], y: points[i + 1], z: points[i + 2] };
}

function voxelKey(x: number, y: number, z: number, cell: number, originX: number, originY: number, originZ: number) {
  const ix = Math.floor((x - originX) / cell);
  const iy = Math.floor((y - originY) / cell);
  const iz = Math.floor((z - originZ) / cell);
  return `${ix},${iy},${iz}`;
}

/**
 * Centerline check:
 * 1. Bridge by origin (dC > 0 ∧ inside void), not by distance cut.
 * 2. |dC| max / p95 / p99 on non-bridge samples.
 * 3. Connectivity: merge tube endpoints within one voxel → components + clusters touched.
 * 4. Clusters with zero centerline samples.
 */
export function centerlineAudit(
  field: CrawlField,
  tubes: readonly { points: number[] }[],
): CenterlineAudit {
  const absValues: number[] = [];
  let bridgeCount = 0;
  let sum = 0;
  let max = 0;
  const clusterHit = new Uint8Array(Math.max(1, field.clusterLabels.length + 1));
  const tubeClusterSets: number[][] = tubes.map(() => []);

  tubes.forEach((tube, tubeIndex) => {
    const pts = tube.points;
    const seen = new Set<number>();
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const x = pts[i];
      const y = pts[i + 1];
      const z = pts[i + 2];
      if (isBridgeSample(field, x, y, z)) {
        bridgeCount += 1;
        continue;
      }
      const abs = Math.abs(sampleCluster(field, x, y, z));
      absValues.push(abs);
      sum += abs;
      if (abs > max) max = abs;
      const id = sampleClusterId(field, x, y, z);
      if (id > 0) {
        clusterHit[id] = 1;
        if (!seen.has(id)) {
          seen.add(id);
          tubeClusterSets[tubeIndex].push(id);
        }
      }
    }
  });

  absValues.sort((a, b) => a - b);
  const count = absValues.length;
  const mean = count ? sum / count : 0;
  const p95 = percentile(absValues, 0.95);
  const p99 = percentile(absValues, 0.99);

  const { cell, originX, originY, originZ } = field.grid;
  const parent = tubes.map((_, index) => index);
  const find = (a: number): number => {
    let cur = a;
    while (parent[cur] !== cur) cur = parent[cur];
    let walk = a;
    while (walk !== cur) {
      const next = parent[walk];
      parent[walk] = cur;
      walk = next;
    }
    return cur;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  type Endpoint = { tubeIndex: number; x: number; y: number; z: number };
  const endpoints: Endpoint[] = [];
  tubes.forEach((tube, tubeIndex) => {
    if (tube.points.length < 3) return;
    const start = tubeEndpoint(tube.points, "start");
    const end = tubeEndpoint(tube.points, "end");
    if (start) endpoints.push({ tubeIndex, ...start });
    if (end) endpoints.push({ tubeIndex, ...end });
  });

  /** Merge endpoints that share a voxel (or land within one cell of each other). */
  const buckets = new Map<string, Endpoint[]>();
  for (const endpoint of endpoints) {
    const key = voxelKey(endpoint.x, endpoint.y, endpoint.z, cell, originX, originY, originZ);
    const list = buckets.get(key) ?? [];
    list.push(endpoint);
    buckets.set(key, list);
  }
  const mergeCutoff = cell * 1.01;
  for (const endpoint of endpoints) {
    const ix = Math.floor((endpoint.x - originX) / cell);
    const iy = Math.floor((endpoint.y - originY) / cell);
    const iz = Math.floor((endpoint.z - originZ) / cell);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const neighbor = buckets.get(`${ix + dx},${iy + dy},${iz + dz}`);
          if (!neighbor) continue;
          for (const other of neighbor) {
            if (other.tubeIndex === endpoint.tubeIndex) continue;
            const dist = Math.hypot(endpoint.x - other.x, endpoint.y - other.y, endpoint.z - other.z);
            if (dist <= mergeCutoff) unite(endpoint.tubeIndex, other.tubeIndex);
          }
        }
      }
    }
  }

  const groups = new Map<number, number[]>();
  tubes.forEach((tube, tubeIndex) => {
    if (tube.points.length < 3) return;
    const root = find(tubeIndex);
    const list = groups.get(root) ?? [];
    list.push(tubeIndex);
    groups.set(root, list);
  });

  const components: CenterlineComponentReport[] = [];
  const tubeComponent = tubes.map(() => -1);
  let componentId = 0;
  for (const tubeIndices of groups.values()) {
    const clusterIds = new Set<number>();
    for (const tubeIndex of tubeIndices) {
      for (const id of tubeClusterSets[tubeIndex]) clusterIds.add(id);
      tubeComponent[tubeIndex] = componentId;
    }
    const ids = [...clusterIds].sort((a, b) => a - b);
    components.push({
      id: componentId,
      color: CENTERLINE_COMPONENT_COLORS[componentId % CENTERLINE_COMPONENT_COLORS.length],
      tubeCount: tubeIndices.length,
      tubeIndices,
      clusterIds: ids,
      clusterLabels: ids.map((id) => field.clusterLabels[id - 1] ?? `cluster-${id}`),
    });
    componentId += 1;
  }

  const emptyClusters: { id: number; label: string }[] = [];
  for (let id = 1; id <= field.clusterLabels.length; id += 1) {
    if (clusterHit[id]) continue;
    emptyClusters.push({ id, label: field.clusterLabels[id - 1] ?? `cluster-${id}` });
  }

  return {
    count,
    bridgeCount,
    max,
    mean,
    p95,
    p99,
    componentCount: components.length,
    components,
    tubeComponent,
    emptyClusters,
  };
}

export function crawlGradient(field: CrawlField, x: number, y: number, z: number) {
  const e = field.grid.cell * 0.6;
  const dx = sampleCrawl(field, x + e, y, z) - sampleCrawl(field, x - e, y, z);
  const dy = sampleCrawl(field, x, y + e, z) - sampleCrawl(field, x, y - e, z);
  const dz = sampleCrawl(field, x, y, z + e) - sampleCrawl(field, x, y, z - e);
  const len = Math.hypot(dx, dy, dz) || 1;
  return { x: dx / len, y: dy / len, z: dz / len };
}

/** Project a point onto the crawl surface: p ← p − d(p) · ∇d/|∇d|. */
export function projectOntoCrawl(
  field: CrawlField,
  point: { x: number; y: number; z: number },
  iterations = 4,
) {
  let x = point.x;
  let y = point.y;
  let z = point.z;
  for (let i = 0; i < iterations; i += 1) {
    const d = sampleCrawl(field, x, y, z);
    const g = crawlGradient(field, x, y, z);
    x -= d * g.x;
    y -= d * g.y;
    z -= d * g.z;
  }
  return { x, y, z };
}

/** Extract the zero isosurface of the crawl solid (density = −d so inside is positive). */
export function meshCrawlSurface(field: CrawlField): CrawlSurfaceMesh {
  const { grid, dCrawl, bridgeR } = field;
  const density = new Float32Array(dCrawl.length);
  for (let i = 0; i < dCrawl.length; i += 1) density[i] = -dCrawl[i];
  const mesh = extractIso(density, grid, 0);
  const normals = normalsFromSdf(mesh.positions, field);
  return {
    positions: mesh.positions,
    indices: mesh.indices,
    normals,
    bridgeR,
    cell: grid.cell,
    voxelCount: dCrawl.length,
  };
}

/** Fast debug mesh: build masks + iso without waiting on multiple distance fields. */
export function buildCrawlSurfaceFast(
  clusters: readonly Mesh3[],
  voidMesh: Mesh3,
  bridgeR = DEFAULT_BRIDGE_R_FT,
  log: (message: string) => void = () => undefined,
): CrawlSurfaceMesh {
  const bounds = boundsOf([...clusters, voidMesh]);
  let cell = Math.max(3.25, Math.min(5, bridgeR / 1.6));
  let grid = gridFor(bounds, cell);
  while (grid.nx * grid.ny * grid.nz > 450_000 && cell < 8) {
    cell += 0.4;
    grid = gridFor(bounds, cell);
  }
  log(`crawl fast grid ${grid.nx}×${grid.ny}×${grid.nz} @ ${cell.toFixed(2)} ft · BRIDGE_R=${bridgeR}`);
  const filled = fillMeshes(clusters, grid, log);
  const clusterMask = filled.mask;
  const voidMask = fillVoidVolume(voidMesh, grid, log);
  const closed = closeMaskByRadius(clusterMask, grid, bridgeR);
  const density = new Float32Array(clusterMask.length);
  for (let i = 0; i < density.length; i += 1) {
    density[i] = clusterMask[i] || (closed[i] && voidMask[i]) ? 1 : -1;
  }
  const mesh = extractIso(density, grid, 0);
  const normals = new Float32Array(mesh.positions.length);
  /** Facet normals — good enough for the crawl-surface debug pass. */
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t] * 3;
    const b = mesh.indices[t + 1] * 3;
    const c = mesh.indices[t + 2] * 3;
    const ax = mesh.positions[a];
    const ay = mesh.positions[a + 1];
    const az = mesh.positions[a + 2];
    const bx = mesh.positions[b] - ax;
    const by = mesh.positions[b + 1] - ay;
    const bz = mesh.positions[b + 2] - az;
    const cx = mesh.positions[c] - ax;
    const cy = mesh.positions[c + 1] - ay;
    const cz = mesh.positions[c + 2] - az;
    let nx = by * cz - bz * cy;
    let ny = bz * cx - bx * cz;
    let nz = bx * cy - by * cx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    for (const base of [a, b, c]) {
      normals[base] += nx;
      normals[base + 1] += ny;
      normals[base + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= len;
    normals[i + 1] /= len;
    normals[i + 2] /= len;
  }
  return {
    positions: mesh.positions,
    indices: mesh.indices,
    normals,
    bridgeR,
    cell,
    voxelCount: density.length,
  };
}

function normalsFromSdf(positions: Float32Array, field: CrawlField) {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const g = crawlGradient(field, positions[i], positions[i + 1], positions[i + 2]);
    normals[i] = g.x;
    normals[i + 1] = g.y;
    normals[i + 2] = g.z;
  }
  return normals;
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
          if (dx !== 0) {
            emit(px, py - h, pz - h, px, py + h, pz - h, px, py + h, pz + h, px, py - h, pz + h, dx < 0);
          } else if (dy !== 0) {
            emit(px - h, py, pz - h, px + h, py, pz - h, px + h, py, pz + h, px - h, py, pz + h, dy < 0);
          } else {
            emit(px - h, py - h, pz, px + h, py - h, pz, px + h, py + h, pz, px - h, py + h, pz, dz < 0);
          }
        }
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function pointTriangleDistanceSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
) {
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
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3 || 1e-12);
    const qx = ax + abx * v - px;
    const qy = ay + aby * v - py;
    const qz = az + abz * v - pz;
    return qx * qx + qy * qy + qz * qz;
  }
  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6 || 1e-12);
    const qx = ax + acx * w - px;
    const qy = ay + acy * w - py;
    const qz = az + acz * w - pz;
    return qx * qx + qy * qy + qz * qz;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6) || 1e-12);
    const qx = bx + (cx - bx) * w - px;
    const qy = by + (cy - by) * w - py;
    const qz = bz + (cz - bz) * w - pz;
    return qx * qx + qy * qy + qz * qz;
  }
  const denom = 1 / (va + vb + vc || 1e-12);
  const v = vb * denom;
  const w = vc * denom;
  const qx = ax + abx * v + acx * w - px;
  const qy = ay + aby * v + acy * w - py;
  const qz = az + abz * v + acz * w - pz;
  return qx * qx + qy * qy + qz * qz;
}

/** Build crawl surface mesh from display bodies. */
export function buildCrawlSurfaceFromBodies(
  solids: readonly Mesh3[],
  voidMesh: Mesh3,
  bridgeR = DEFAULT_BRIDGE_R_FT,
  log: (message: string) => void = () => undefined,
): CrawlSurfaceMesh {
  return buildCrawlSurfaceFast(solids, voidMesh, bridgeR, log);
}
