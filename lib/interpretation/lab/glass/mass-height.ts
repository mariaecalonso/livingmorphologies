import { readFileSync } from "node:fs";

/**
 * Highest mass vertex in plan cells. The triangle mesh is not kept.
 * A skin miss uses the tallest neighbour inside the search radius.
 */
export type MassHeights = {
  cell: number;
  maxY: number;
  nearby(x: number, z: number, radiusFt: number): number | null;
};

export function readMassHeights(file: string, cell = 2): MassHeights {
  const text = readFileSync(file, "utf8");
  const grid = new Map<number, number>();
  let originX = 0;
  let originZ = 0;
  let seen = false;
  let maxY = -Infinity;
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i !== text.length && text.charCodeAt(i) !== 10) continue;
    const head = text.charCodeAt(start);
    if (head === 118 && text.charCodeAt(start + 1) === 32) {
      let end = i;
      if (end > start && text.charCodeAt(end - 1) === 13) end -= 1;
      const parts = text.slice(start, end).split(" ");
      const x = Number(parts[1]);
      const y = Number(parts[2]);
      const z = Number(parts[3]);
      if (!seen) {
        originX = x;
        originZ = z;
        seen = true;
      }
      if (y > maxY) maxY = y;
      const key = cellKey(x, z, originX, originZ, cell);
      const found = grid.get(key);
      if (found === undefined || y > found) grid.set(key, y);
    }
    start = i + 1;
  }
  if (!seen) throw new Error("The mass mesh has no vertices.");
  return {
    cell,
    maxY,
    nearby(x, z, radiusFt) {
      const reach = Math.max(0, Math.ceil(radiusFt / cell));
      const col = Math.floor((x - originX) / cell);
      const row = Math.floor((z - originZ) / cell);
      let best = -Infinity;
      for (let dz = -reach; dz <= reach; dz += 1) {
        for (let dx = -reach; dx <= reach; dx += 1) {
          if (dx * dx + dz * dz > (reach + 0.01) * (reach + 0.01)) continue;
          const height = grid.get(cellKey(col + dx, row + dz));
          if (height !== undefined && height > best) best = height;
        }
      }
      return Number.isFinite(best) ? best : null;
    },
  };
}

function cellKey(xOrCol: number, zOrRow: number, originX?: number, originZ?: number, cell?: number) {
  const col = originX === undefined ? xOrCol : Math.floor((xOrCol - originX) / (cell ?? 1));
  const row = originZ === undefined ? zOrRow : Math.floor((zOrRow - originZ) / (cell ?? 1));
  return row * 1_000_003 + col;
}
