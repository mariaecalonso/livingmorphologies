import type { OccupancyGrid } from "./volume";

/**
 * Quarter-circle flare. Rise equals reach equals the local radius.
 * Positive-inside fields. The shaft above the flare is left as it is.
 * The slab is not copied into the wall, so the foot cannot become a disc.
 *
 * Proposed cap: a radius above 4 ft is limited to 4 ft. The decisions require
 * rise ≈ reach and forbid halos, and they do not state a radius.
 */
export const PROPOSED_FLARE_CAP_FT = 4;

export type FlarePlan = {
  radius: Float32Array;
  samples: number[];
  capped: number;
  joins: { gapFt: number; limited: boolean; recorded: string }[];
};

function yIndex(grid: OccupancyGrid, worldY: number) {
  return Math.round((worldY - grid.originY) / grid.voxel - 0.5);
}

function solidAt(field: Float32Array, grid: OccupancyGrid, x: number, y: number, z: number) {
  if (x < 0 || z < 0 || y < 0 || x >= grid.nx || z >= grid.nz || y >= grid.ny) return false;
  return field[x + grid.nx * (y + grid.ny * z)] > 0;
}

/** One radius per connected shaft piece, spread only as far as that radius. */
export function planFlare(wall: Float32Array, grid: OccupancyGrid): FlarePlan {
  const { nx, nz } = grid;
  const yShaft = yIndex(grid, 4);
  const shaft = new Uint8Array(nx * nz);
  const peak = new Float32Array(nx * nz);
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      let best = 0;
      let onShaft = false;
      for (let y = 0; y < grid.ny; y += 1) {
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        const value = wall[x + nx * (y + grid.ny * z)];
        if (worldY >= 3 && worldY <= 6 && value > best) best = value;
        if (Math.abs(worldY - 4) <= grid.voxel && value > 0) onShaft = true;
      }
      if (!onShaft || best < 0.2) continue;
      shaft[x + nx * z] = 1;
      peak[x + nx * z] = best;
    }
  }
  if (yShaft < 0) {
    return { radius: new Float32Array(nx * nz), samples: [], capped: 0, joins: [] };
  }
  const seen = new Uint8Array(nx * nz);
  const pieces: number[][] = [];
  for (let start = 0; start < shaft.length; start += 1) {
    if (!shaft[start] || seen[start]) continue;
    const cells: number[] = [];
    const walk = [start];
    seen[start] = 1;
    while (walk.length) {
      const index = walk.pop()!;
      cells.push(index);
      const x = index % nx;
      const z = (index - x) / nx;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ix = x + dx;
        const iz = z + dz;
        if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
        const next = ix + nx * iz;
        if (seen[next] || !shaft[next]) continue;
        seen[next] = 1;
        walk.push(next);
      }
    }
    pieces.push(cells);
  }
  const pieceRadius = pieces.map((cells) => {
    const values = cells.map((index) => peak[index]).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)] ?? 0;
  });
  let capped = 0;
  for (let index = 0; index < pieceRadius.length; index += 1) {
    if (pieceRadius[index] > PROPOSED_FLARE_CAP_FT) {
      pieceRadius[index] = PROPOSED_FLARE_CAP_FT;
      capped += 1;
    }
  }
  const owner = new Int16Array(nx * nz);
  owner.fill(-1);
  for (let piece = 0; piece < pieces.length; piece += 1) for (const index of pieces[piece]) owner[index] = piece;
  const joins: FlarePlan["joins"] = [];
  for (let piece = 0; piece < pieces.length; piece += 1) {
    let nearest = Infinity;
    const cells = pieces[piece];
    const step = Math.max(1, Math.floor(cells.length / 80));
    for (let cursor = 0; cursor < cells.length; cursor += step) {
      const index = cells[cursor];
      const x = index % nx;
      const z = (index - x) / nx;
      for (let radius = 1; radius <= 16; radius += 1) {
        let found = false;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const ix = x + dx * radius;
          const iz = z + dz * radius;
          if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
          const other = owner[ix + nx * iz];
          if (other >= 0 && other !== piece) found = true;
        }
        if (found) {
          nearest = Math.min(nearest, radius * grid.voxel);
          break;
        }
      }
    }
    if (!Number.isFinite(nearest)) continue;
    const reach = pieceRadius[piece] * 2;
    if (nearest <= 1.5) {
      joins.push({ gapFt: nearest, limited: false, recorded: "Gap is within 1.5 ft. A meeting of the flares stays inside this component and is recorded." });
    } else if (reach > nearest) {
      pieceRadius[piece] = Math.max(0.25, nearest / 2 - 0.25);
      joins.push({ gapFt: nearest, limited: true, recorded: "Separate walls more than 1.5 ft apart. Flare radius reduced so the feet do not meet." });
    }
  }
  const radius = new Float32Array(nx * nz);
  const samples: number[] = [];
  for (let piece = 0; piece < pieces.length; piece += 1) {
    const value = pieceRadius[piece];
    if (!(value > 0)) continue;
    samples.push(value);
    const spread = Math.ceil(value / grid.voxel);
    for (const index of pieces[piece]) {
      const x = index % nx;
      const z = (index - x) / nx;
      for (let dz = -spread; dz <= spread; dz += 1) {
        for (let dx = -spread; dx <= spread; dx += 1) {
          if (dx * dx + dz * dz > spread * spread) continue;
          const ix = x + dx;
          const iz = z + dz;
          if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
          const at = ix + nx * iz;
          if (radius[at] < value) radius[at] = value;
        }
      }
    }
  }
  return { radius, samples, capped, joins };
}

/** Writes the concave flare into the wall field. Returns median rise and reach of the designed radius. */
export function concaveFlare(wall: Float32Array, slab: Float32Array, grid: OccupancyGrid, radiusAt: Float32Array) {
  const { nx, ny, nz, originY, voxel } = grid;
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      const worldY = originY + (y + 0.5) * voxel;
      for (let x = 0; x < nx; x += 1) {
        const column = x + nx * z;
        const radius = radiusAt[column];
        const index = x + nx * (y + ny * z);
        if (!(radius > 0) || worldY > radius + voxel) continue;
        const outsideWall = -wall[index];
        const outsideSlab = -slab[index];
        if (outsideWall <= 0) continue;
        if (outsideWall < radius && outsideSlab < radius && outsideSlab > -voxel) {
          const flare = Math.hypot(radius - outsideWall, radius - Math.max(0, outsideSlab)) - radius;
          if (flare > wall[index]) wall[index] = flare;
        }
      }
    }
  }
}

export function measureFlare(wall: Float32Array, grid: OccupancyGrid, radiusAt: Float32Array) {
  const { nx, nz, voxel } = grid;
  const rises: number[] = [];
  const reaches: number[] = [];
  const columnHeights: number[] = [];
  const yShaft = yIndex(grid, 4);
  if (yShaft < 1) return { riseMedian: 0, reachMedian: 0, columnHeightMedian: 0, samples: 0 };
  for (let z = 1; z < nz - 1; z += 2) {
    for (let x = 1; x < nx - 1; x += 2) {
      const radius = radiusAt[x + nx * z];
      if (!(radius > 0) || !solidAt(wall, grid, x, yShaft, z)) continue;
      const outside = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => !solidAt(wall, grid, x + dx, yShaft, z + dz));
      if (outside.length === 0) continue;
      const [dx, dz] = outside[0];
      let reach = 0;
      for (let step = 1; step <= Math.ceil((radius + 1) / voxel); step += 1) {
        if (!solidAt(wall, grid, x + dx * step, yIndex(grid, 0.25), z + dz * step)) break;
        reach = step * voxel;
      }
      let rise = 0;
      for (let step = 1; step <= Math.ceil((radius + 1) / voxel); step += 1) {
        const y = step * voxel;
        const outward = solidAt(wall, grid, x + dx, yIndex(grid, y), z + dz);
        const shaft = solidAt(wall, grid, x, yIndex(grid, y), z);
        if (!outward || !shaft) break;
        rise = y;
      }
      let column = 0;
      for (let y = 0; y < grid.ny; y += 1) {
        const worldY = grid.originY + (y + 0.5) * voxel;
        if (worldY < 0) continue;
        if (!solidAt(wall, grid, x + dx, y, z + dz)) break;
        column = worldY;
      }
      if (reach < 0.2 && rise < 0.2) continue;
      rises.push(rise);
      reaches.push(reach);
      columnHeights.push(column);
    }
  }
  const median = (values: number[]) => {
    if (values.length === 0) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  return {
    riseMedian: median(rises),
    reachMedian: median(reaches),
    columnHeightMedian: median(columnHeights),
    samples: rises.length,
  };
}
