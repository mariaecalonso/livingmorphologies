/**
 * Void corridors between crawl islands (MST).
 * Short links bake into the crawl field; the long 1↔2-class link stays optional.
 */

import type { CrawlField, CrawlGrid } from "./crawl-sdf";

export const LONG_CORRIDOR_LENGTH_FT = 40;

export type CorridorLink = {
  fromIsland: number;
  toIsland: number;
  lengthFt: number;
  widthFt: number;
  path: number[];
  /** Voxel indices along the centerline (grid order). */
  pathIndices: number[];
};

function worldOf(grid: CrawlGrid, index: number) {
  const x = index % grid.nx;
  const y = Math.floor(index / grid.nx) % grid.ny;
  const z = Math.floor(index / (grid.nx * grid.ny));
  return {
    x: grid.originX + (x + 0.5) * grid.cell,
    y: grid.originY + (y + 0.5) * grid.cell,
    z: grid.originZ + (z + 0.5) * grid.cell,
  };
}

function indexOf(grid: CrawlGrid, x: number, y: number, z: number) {
  return (z * grid.ny + y) * grid.nx + x;
}

/** 6-connected components of a binary crawl mask. */
export function labelMaskComponents(mask: Uint8Array, grid: CrawlGrid) {
  const { nx, ny, nz } = grid;
  const labels = new Int32Array(mask.length);
  let componentCount = 0;
  const queue = new Int32Array(mask.length);
  for (let seed = 0; seed < mask.length; seed += 1) {
    if (!mask[seed] || labels[seed]) continue;
    componentCount += 1;
    let head = 0;
    let tail = 0;
    labels[seed] = componentCount;
    queue[tail++] = seed;
    while (head < tail) {
      const index = queue[head++];
      const x = index % nx;
      const y = Math.floor(index / nx) % ny;
      const z = Math.floor(index / (nx * ny));
      const tryPush = (next: number) => {
        if (!mask[next] || labels[next]) return;
        labels[next] = componentCount;
        queue[tail++] = next;
      };
      if (x > 0) tryPush(index - 1);
      if (x + 1 < nx) tryPush(index + 1);
      if (y > 0) tryPush(index - nx);
      if (y + 1 < ny) tryPush(index + nx);
      if (z > 0) tryPush(index - nx * ny);
      if (z + 1 < nz) tryPush(index + nx * ny);
    }
  }
  return { labels, componentCount };
}

/** MST corridors through the void between mask islands. */
export function proposeCorridorsFromMasks(
  crawlMask: Uint8Array,
  voidMask: Uint8Array,
  grid: CrawlGrid,
  widthFt: number,
): CorridorLink[] {
  const { labels, componentCount } = labelMaskComponents(crawlMask, grid);
  if (componentCount <= 1) return [];
  const { nx, ny, nz, cell } = grid;
  type Edge = { a: number; b: number; lengthFt: number; pathIndices: number[] };
  const edges: Edge[] = [];

  for (let islandA = 1; islandA <= componentCount; islandA += 1) {
    const dist = new Float32Array(crawlMask.length);
    const prev = new Int32Array(crawlMask.length);
    dist.fill(1e9);
    prev.fill(-1);
    const queue = new Int32Array(crawlMask.length);
    let head = 0;
    let tail = 0;
    for (let index = 0; index < labels.length; index += 1) {
      if (labels[index] !== islandA) continue;
      dist[index] = 0;
      queue[tail++] = index;
    }
    const reached = new Map<number, number>();
    while (head < tail) {
      const index = queue[head++];
      const d = dist[index];
      const label = labels[index];
      if (label && label !== islandA && !reached.has(label)) reached.set(label, index);
      const x = index % nx;
      const y = Math.floor(index / nx) % ny;
      const z = Math.floor(index / (nx * ny));
      const tryPush = (next: number) => {
        const onCrawl = labels[next] !== 0;
        const inVoid = voidMask[next] !== 0;
        if (!onCrawl && !inVoid) return;
        const nextD = d + cell;
        if (nextD + 1e-6 >= dist[next]) return;
        dist[next] = nextD;
        prev[next] = index;
        queue[tail++] = next;
      };
      if (x > 0) tryPush(index - 1);
      if (x + 1 < nx) tryPush(index + 1);
      if (y > 0) tryPush(index - nx);
      if (y + 1 < ny) tryPush(index + nx);
      if (z > 0) tryPush(index - nx * ny);
      if (z + 1 < nz) tryPush(index + nx * ny);
    }
    for (const [islandB, endIndex] of reached) {
      if (islandB <= islandA) continue;
      const pathIndices: number[] = [];
      let cur = endIndex;
      while (cur >= 0) {
        pathIndices.push(cur);
        if (dist[cur] === 0) break;
        cur = prev[cur];
      }
      pathIndices.reverse();
      edges.push({ a: islandA, b: islandB, lengthFt: dist[endIndex], pathIndices });
    }
  }

  edges.sort((left, right) => left.lengthFt - right.lengthFt);
  const parent = new Map<number, number>();
  for (let id = 1; id <= componentCount; id += 1) parent.set(id, id);
  const find = (id: number): number => {
    const p = parent.get(id) ?? id;
    if (p === id) return id;
    const root = find(p);
    parent.set(id, root);
    return root;
  };
  const corridors: CorridorLink[] = [];
  for (const edge of edges) {
    const ra = find(edge.a);
    const rb = find(edge.b);
    if (ra === rb) continue;
    parent.set(rb, ra);
    const path: number[] = [];
    for (const index of edge.pathIndices) {
      const w = worldOf(grid, index);
      path.push(w.x, w.y, w.z);
    }
    corridors.push({
      fromIsland: edge.a,
      toIsland: edge.b,
      lengthFt: edge.lengthFt,
      widthFt,
      path,
      pathIndices: edge.pathIndices,
    });
    if (corridors.length >= componentCount - 1) break;
  }
  return corridors;
}

/**
 * Stamp corridor tubes into the crawl mask where they intersect the void.
 * Returns corridor voxel ids (1…N for baked corridors).
 */
export function bakeCorridorsIntoMask(
  crawlMask: Uint8Array,
  voidMask: Uint8Array,
  grid: CrawlGrid,
  corridors: readonly CorridorLink[],
  bridgeR: number,
): { corridorIds: Uint8Array; baked: CorridorLink[]; skipped: CorridorLink[] } {
  const { nx, ny, nz, cell } = grid;
  const radius = Math.max(1, Math.round(bridgeR / cell));
  const corridorIds = new Uint8Array(crawlMask.length);
  const baked: CorridorLink[] = [];
  const skipped: CorridorLink[] = [];
  let corridorSerial = 0;

  for (const corridor of corridors) {
    corridorSerial += 1;
    const id = corridorSerial;
    for (const index of corridor.pathIndices) {
      const cx = index % nx;
      const cy = Math.floor(index / nx) % ny;
      const cz = Math.floor(index / (nx * ny));
      for (let dz = -radius; dz <= radius; dz += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            if (dx * dx + dy * dy + dz * dz > radius * radius + 1e-6) continue;
            const x = cx + dx;
            const y = cy + dy;
            const z = cz + dz;
            if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
            const next = indexOf(grid, x, y, z);
            /** Tube only where void allows (or already crawl). Never invent solid outside void. */
            if (!voidMask[next]) continue;
            crawlMask[next] = 1;
            if (!corridorIds[next]) corridorIds[next] = id;
          }
        }
      }
    }
    baked.push({ ...corridor, widthFt: bridgeR });
  }

  return { corridorIds, baked, skipped };
}

export function selectCorridorsForBake(
  corridors: readonly CorridorLink[],
  includeLongCorridor: boolean,
  longLengthFt = LONG_CORRIDOR_LENGTH_FT,
) {
  const baked: CorridorLink[] = [];
  const skipped: CorridorLink[] = [];
  for (const corridor of corridors) {
    if (!includeLongCorridor && corridor.lengthFt >= longLengthFt) skipped.push(corridor);
    else baked.push(corridor);
  }
  return { baked, skipped };
}

/** Sample corridor id at a world point (0 = none). */
export function sampleCorridorId(
  corridorIds: Uint8Array | undefined,
  grid: CrawlGrid,
  x: number,
  y: number,
  z: number,
) {
  if (!corridorIds) return 0;
  const ix = Math.round((x - grid.originX) / grid.cell - 0.5);
  const iy = Math.round((y - grid.originY) / grid.cell - 0.5);
  const iz = Math.round((z - grid.originZ) / grid.cell - 0.5);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return 0;
  return corridorIds[indexOf(grid, ix, iy, iz)] ?? 0;
}

export type CrawlFieldCorridors = {
  includeLongCorridor: boolean;
  baked: { fromIsland: number; toIsland: number; lengthFt: number; widthFt: number; path: number[] }[];
  skipped: { fromIsland: number; toIsland: number; lengthFt: number; widthFt: number; path: number[] }[];
};

/** Attach lightweight corridor metadata (no voxel array) for UI / audit. */
export function corridorMeta(
  baked: readonly CorridorLink[],
  skipped: readonly CorridorLink[],
  includeLongCorridor: boolean,
): CrawlFieldCorridors {
  const slim = (list: readonly CorridorLink[]) => list.map((c) => ({
    fromIsland: c.fromIsland,
    toIsland: c.toIsland,
    lengthFt: c.lengthFt,
    widthFt: c.widthFt,
    path: c.path,
  }));
  return {
    includeLongCorridor,
    baked: slim(baked),
    skipped: slim(skipped),
  };
}

/** World-space field helper when only dCrawl is available. */
export function labelCrawlFromField(field: CrawlField) {
  const mask = new Uint8Array(field.dCrawl.length);
  for (let i = 0; i < mask.length; i += 1) mask[i] = field.dCrawl[i] <= 0 ? 1 : 0;
  return labelMaskComponents(mask, field.grid);
}
