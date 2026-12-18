/**
 * Plan smoothing C2. Reads stage-3-smooth-fixed.obj.
 * Writes stage-3-smooth-c2.obj and smooth-c2-report.json.
 * Does not modify stage-3-smooth-fixed.obj, stage-3-smooth-c.obj, or SMOOTH-6.
 * 0.25 ft occupancy, 5 ft plan Gaussian, 1 ft vertical Gaussian, continuous surface, light Taubin.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { meshVolume, readObj, taubin } from "../lib/interpretation/lab/walls-test-3/smooth";

const CELL = 0.25;
const SIGMA_XZ = 5;
const SIGMA_Y = 1;
const ids = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];

type Field = { ox: number; oy: number; oz: number; nx: number; ny: number; nz: number; cell: number };
type Grid = Field & { solid: Uint8Array };

function idOf(nx: number, ny: number, x: number, y: number, z: number) {
  return x + nx * (y + ny * z);
}

function bounds(mesh: Mesh) {
  const p = mesh.positions;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
}

function componentsOf(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    let x = a;
    while (parent[x] !== r) { const n = parent[x]; parent[x] = r; x = n; }
    return r;
  };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const ra = find(ix[i]), rb = find(ix[i + 1]), rc = find(ix[i + 2]);
    if (ra !== rb) parent[rb] = ra;
    if (ra !== rc) parent[rc] = ra;
  }
  const groups = new Map<number, number[]>();
  const order: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    let list = groups.get(root);
    if (!list) { list = []; groups.set(root, list); order.push(root); }
    list.push(ix[i], ix[i + 1], ix[i + 2]);
  }
  return order.map((root) => {
    const faces = groups.get(root)!;
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let next = map.get(vertex);
      if (next === undefined) {
        next = positions.length / 3;
        map.set(vertex, next);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(next);
    }
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  });
}

function signedVolume(mesh: Mesh) {
  const c = center(mesh);
  const p = mesh.positions, ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c2 = ix[i + 2] * 3;
    const ax = p[a] - c.x, ay = p[a + 1] - c.y, az = p[a + 2] - c.z;
    const bx = p[b] - c.x, by = p[b + 1] - c.y, bz = p[b + 2] - c.z;
    const cx = p[c2] - c.x, cy = p[c2 + 1] - c.y, cz = p[c2 + 2] - c.z;
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

function flip(mesh: Mesh): Mesh {
  const indices = new Uint32Array(mesh.indices);
  for (let i = 0; i < indices.length; i += 3) {
    const t = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = t;
  }
  return { positions: mesh.positions, indices };
}

function occupy(mesh: Mesh): Grid {
  const box = bounds(mesh);
  const padX = SIGMA_XZ * 2.2 + 1;
  const padY = SIGMA_Y * 3 + 1;
  const ox = Math.floor((box.minX - padX) / CELL) * CELL;
  const oy = Math.floor((box.minY - padY) / CELL) * CELL;
  const oz = Math.floor((box.minZ - padX) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + padX - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY + padY - oy) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + padX - oz) / CELL) + 1;
  if (nx * ny * nz > 40_000_000) throw new Error(`Grid ${nx}x${ny}x${nz} is too large`);
  const shell = new Uint8Array(nx * ny * nz);
  const at = (x: number, y: number, z: number) => idOf(nx, ny, x, y, z);
  const p = mesh.positions, ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / CELL);
    const j = Math.round((y - oy) / CELL);
    const k = Math.round((z - oz) / CELL);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    shell[at(i, j, k)] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const edge = Math.max(Math.hypot(bx - ax, by - ay, bz - az), Math.hypot(cx - ax, cy - ay, cz - az), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (CELL * 0.7)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + (bx - ax) * su + (cx - ax) * sv, ay + (by - ay) * su + (cy - ay) * sv, az + (bz - az) * su + (cz - az) * sv);
    }
  }
  const dilated = new Uint8Array(shell.length);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    if (!shell[at(x, y, z)]) continue;
    dilated[at(x, y, z)] = 1;
    dilated[at(x + 1, y, z)] = 1; dilated[at(x - 1, y, z)] = 1;
    dilated[at(x, y + 1, z)] = 1; dilated[at(x, y - 1, z)] = 1;
    dilated[at(x, y, z + 1)] = 1; dilated[at(x, y, z - 1)] = 1;
  }
  const outside = new Uint8Array(shell.length);
  const queue: number[] = [];
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = at(x, y, z);
    if (outside[i] || dilated[i]) return;
    outside[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) push(x, y, z);
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  let interior = 0;
  for (let i = 0; i < solid.length; i += 1) {
    solid[i] = outside[i] ? 0 : 1;
    if (solid[i] && !dilated[i]) interior += 1;
  }
  if (interior < 30) solid.set(dilated);
  return { ox, oy, oz, nx, ny, nz, cell: CELL, solid };
}

function boxBlur(src: Float32Array, nx: number, ny: number, nz: number, axis: 0 | 1 | 2, radius: number) {
  const next = new Float32Array(src.length);
  const n = axis === 0 ? nx : axis === 1 ? ny : nz;
  const aN = axis === 0 ? ny : nx;
  const bN = axis === 2 ? ny : nz;
  const norm = 1 / (radius * 2 + 1);
  const prefix = new Float32Array(n + 1);
  for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
    for (let t = 0; t < n; t += 1) {
      const x = axis === 0 ? t : a;
      const y = axis === 1 ? t : axis === 0 ? a : b;
      const z = axis === 2 ? t : b;
      prefix[t + 1] = prefix[t] + src[idOf(nx, ny, x, y, z)];
    }
    for (let t = 0; t < n; t += 1) {
      const hi = Math.min(n, t + radius + 1);
      const lo = Math.max(0, t - radius);
      const x = axis === 0 ? t : a;
      const y = axis === 1 ? t : axis === 0 ? a : b;
      const z = axis === 2 ? t : b;
      next[idOf(nx, ny, x, y, z)] = (prefix[hi] - prefix[lo]) * norm;
    }
  }
  return next;
}

function blurAniso(src: Float32Array, nx: number, ny: number, nz: number) {
  const radiusOf = (sigma: number) => Math.max(1, Math.round((Math.sqrt((12 * sigma * sigma) / 3 + 1) - 1) / 2));
  const rx = radiusOf(SIGMA_XZ / CELL);
  const ry = radiusOf(SIGMA_Y / CELL);
  let cur = src;
  for (let pass = 0; pass < 3; pass += 1) cur = boxBlur(cur, nx, ny, nz, 0, rx);
  for (let pass = 0; pass < 3; pass += 1) cur = boxBlur(cur, nx, ny, nz, 2, rx);
  for (let pass = 0; pass < 3; pass += 1) cur = boxBlur(cur, nx, ny, nz, 1, ry);
  return cur;
}

function clampVertical(blurred: Float32Array, field: Field, minY: number, maxY: number) {
  const { nx, ny, nz, oy } = field;
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    const wy = oy + y * CELL;
    if (wy >= minY - 0.15 && wy <= maxY + 0.75) continue;
    for (let x = 0; x < nx; x += 1) blurred[idOf(nx, ny, x, y, z)] = 0;
  }
}

function labelSolid(blurred: Float32Array, level: number, nx: number, ny: number, nz: number) {
  const label = new Int32Array(blurred.length).fill(-1);
  const queue: number[] = [];
  let count = 0;
  const push = (x: number, y: number, z: number, id: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = idOf(nx, ny, x, y, z);
    if (label[i] >= 0 || blurred[i] <= level) return;
    label[i] = id;
    queue.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    const i = idOf(nx, ny, x, y, z);
    if (blurred[i] <= level || label[i] >= 0) continue;
    const id = count;
    count += 1;
    queue.length = 0;
    push(x, y, z, id);
    for (let q = 0; q < queue.length; q += 1) {
      const cell = queue[q];
      const xx = cell % nx, yy = Math.floor(cell / nx) % ny, zz = Math.floor(cell / (nx * ny));
      push(xx + 1, yy, zz, id); push(xx - 1, yy, zz, id);
      push(xx, yy + 1, zz, id); push(xx, yy - 1, zz, id);
      push(xx, yy, zz + 1, id); push(xx, yy, zz - 1, id);
    }
  }
  return { label, count };
}

function oneBody(blurred: Float32Array, original: Uint8Array, field: Field, level: number) {
  const { nx, ny, nz } = field;
  const { label, count } = labelSolid(blurred, level, nx, ny, nz);
  if (count <= 1) return;
  const size = new Int32Array(count);
  for (let i = 0; i < label.length; i += 1) if (label[i] >= 0) size[label[i]] += 1;
  let main = 0;
  for (let i = 1; i < count; i += 1) if (size[i] > size[main]) main = i;
  const soft = level + 0.3;
  for (let id = 0; id < count; id += 1) {
    if (id === main || size[id] < 40) continue;
    const seen = new Uint8Array(blurred.length);
    const parent = new Int32Array(blurred.length).fill(-1);
    const queue: number[] = [];
    for (let i = 0; i < label.length; i += 1) if (label[i] === id) { queue.push(i); seen[i] = 1; }
    let found = -1;
    for (let q = 0; q < queue.length && found < 0; q += 1) {
      const cell = queue[q];
      if (label[cell] === main) { found = cell; break; }
      const x = cell % nx, y = Math.floor(cell / nx) % ny, z = Math.floor(cell / (nx * ny));
      const step = (xx: number, yy: number, zz: number) => {
        if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) return;
        const j = idOf(nx, ny, xx, yy, zz);
        if (seen[j]) return;
        if (label[j] !== main && !original[j] && blurred[j] <= level) return;
        seen[j] = 1;
        parent[j] = cell;
        queue.push(j);
      };
      step(x + 1, y, z); step(x - 1, y, z); step(x, y + 1, z); step(x, y - 1, z); step(x, y, z + 1); step(x, y, z - 1);
    }
    if (found >= 0) {
      let cell = parent[found];
      while (cell >= 0 && label[cell] !== id) {
        if (original[cell] && blurred[cell] <= level) blurred[cell] = soft;
        cell = parent[cell];
      }
    }
  }
  const again = labelSolid(blurred, level, nx, ny, nz);
  const againSize = new Int32Array(again.count);
  for (let i = 0; i < again.label.length; i += 1) if (again.label[i] >= 0) againSize[again.label[i]] += 1;
  let keep = 0;
  for (let i = 1; i < again.count; i += 1) if (againSize[i] > againSize[keep]) keep = i;
  for (let i = 0; i < blurred.length; i += 1) if (again.label[i] >= 0 && again.label[i] !== keep) blurred[i] = 0;
}

function keepTendrils(blurred: Float32Array, original: Uint8Array, field: Field, level: number) {
  const { nx, ny, nz } = field;
  const before = new Uint8Array(nx * nz);
  const after = new Uint8Array(nx * nz);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    for (let y = 0; y < ny; y += 1) {
      const i = idOf(nx, ny, x, y, z);
      if (original[i]) before[x + nx * z] = 1;
      if (blurred[i] > level) after[x + nx * z] = 1;
    }
  }
  const dist = new Int16Array(before.length).fill(9999);
  const queue: number[] = [];
  for (let i = 0; i < after.length; i += 1) if (after[i]) { dist[i] = 0; queue.push(i); }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q], x = i % nx, z = Math.floor(i / nx);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      const j = xx + nx * zz;
      if (dist[j] <= dist[i] + 1) continue;
      dist[j] = dist[i] + 1;
      queue.push(j);
    }
  }
  const lost = new Int32Array(before.length).fill(-1);
  let kept = 0;
  const stamp = (x: number, z: number, id: number, bag: number[]) => {
    if (x < 0 || z < 0 || x >= nx || z >= nz) return;
    const i = x + nx * z;
    if (lost[i] !== -1 || !before[i] || dist[i] * CELL < 4) return;
    lost[i] = id;
    bag.push(i);
  };
  let nextId = 0;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!before[x + nx * z] || dist[x + nx * z] * CELL < 4 || lost[x + nx * z] !== -1) continue;
    const bag: number[] = [];
    const id = nextId;
    nextId += 1;
    stamp(x, z, id, bag);
    let minX = x, maxX = x, minZ = z, maxZ = z;
    for (let q = 0; q < bag.length; q += 1) {
      const i = bag[q], xx = i % nx, zz = Math.floor(i / nx);
      if (xx < minX) minX = xx; if (xx > maxX) maxX = xx;
      if (zz < minZ) minZ = zz; if (zz > maxZ) maxZ = zz;
      stamp(xx + 1, zz, id, bag); stamp(xx - 1, zz, id, bag); stamp(xx, zz + 1, id, bag); stamp(xx, zz - 1, id, bag);
    }
    const span = Math.max(maxX - minX, maxZ - minZ) * CELL;
    const thin = bag.length * CELL / Math.max(span, CELL);
    if (span < 10 || thin > 8) continue;
    kept += bag.length;
    const soft = level + 0.3;
    for (const i of bag) {
      const xx = i % nx, zz = Math.floor(i / nx);
      for (let y = 0; y < ny; y += 1) {
        const cell = idOf(nx, ny, xx, y, zz);
        if (original[cell] && blurred[cell] < soft) blurred[cell] = soft;
      }
    }
  }
  return kept;
}

/** Grow a pinched waist back toward the fixed solid, and drop a short floor plate. */
function guardShape(blurred: Float32Array, original: Uint8Array, field: Field, level: number) {
  const { nx, ny, nz } = field;
  const src = new Int32Array(ny);
  const cur = new Int32Array(ny);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    const i = idOf(nx, ny, x, y, z);
    if (original[i]) src[y] += 1;
    if (blurred[i] > level) cur[y] += 1;
  }
  let maxSrc = 0;
  for (let y = 0; y < ny; y += 1) if (src[y] > maxSrc) maxSrc = src[y];
  let pinched = 0;
  for (let y = 1; y < ny - 1; y += 1) {
    const neck = src[y] < maxSrc * 0.5;
    if (src[y] < 80 || !neck || cur[y] >= src[y] * 0.45) continue;
    pinched += 1;
    for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
      const i = idOf(nx, ny, x, y, z);
      if (original[i]) blurred[i] = Math.max(blurred[i], 0.95);
    }
  }
  let slivers = 0;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    const runs: { y0: number; y1: number }[] = [];
    let y = 0;
    while (y < ny) {
      while (y < ny && blurred[idOf(nx, ny, x, y, z)] <= level) y += 1;
      if (y >= ny) break;
      const y0 = y;
      while (y < ny && blurred[idOf(nx, ny, x, y, z)] > level) y += 1;
      runs.push({ y0, y1: y });
    }
    if (runs.length < 2) continue;
    for (const run of runs) {
      if (run.y1 - run.y0 >= 4) continue;
      const other = runs.find((item) => item !== run && item.y1 - item.y0 >= 4);
      if (!other) continue;
      let linked = false;
      const lo = Math.min(run.y1, other.y1), hi = Math.max(run.y0, other.y0);
      for (let yy = Math.min(run.y1, other.y1); yy < Math.max(run.y0, other.y0); yy += 1) {
        if (original[idOf(nx, ny, x, yy, z)]) linked = true;
      }
      if (linked || lo > hi) continue;
      for (let yy = run.y0; yy < run.y1; yy += 1) {
        blurred[idOf(nx, ny, x, yy, z)] = 0;
        slivers += 1;
      }
    }
  }
  return { pinched, slivers };
}

function surfaceNets(field: Field, sdf: Float32Array): Mesh {
  const { nx, ny, nz, ox, oy, oz, cell } = field;
  const vertOf = new Int32Array(nx * ny * nz);
  vertOf.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = (x: number, y: number, z: number) => sdf[idOf(nx, ny, x, y, z)];
  const edges: [number, number, number, number, number, number][] = [
    [0, 0, 0, 1, 0, 0], [1, 0, 0, 1, 1, 0], [0, 1, 0, 1, 1, 0], [0, 0, 0, 0, 1, 0],
    [0, 0, 1, 1, 0, 1], [1, 0, 1, 1, 1, 1], [0, 1, 1, 1, 1, 1], [0, 0, 1, 0, 1, 1],
    [0, 0, 0, 0, 0, 1], [1, 0, 0, 1, 0, 1], [0, 1, 0, 0, 1, 1], [1, 1, 0, 1, 1, 1],
  ];
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    let inside = 0;
    for (let dz = 0; dz < 2; dz += 1) for (let dy = 0; dy < 2; dy += 1) for (let dx = 0; dx < 2; dx += 1) {
      if (corner(x + dx, y + dy, z + dz) < 0) inside += 1;
    }
    if (inside === 0 || inside === 8) continue;
    let ax = 0, ay = 0, az = 0, count = 0;
    for (const e of edges) {
      const va = corner(x + e[0], y + e[1], z + e[2]);
      const vb = corner(x + e[3], y + e[4], z + e[5]);
      if ((va < 0) === (vb < 0)) continue;
      const t = va / (va - vb);
      ax += (x + e[0]) + (e[3] - e[0]) * t;
      ay += (y + e[1]) + (e[4] - e[1]) * t;
      az += (z + e[2]) + (e[5] - e[2]) * t;
      count += 1;
    }
    if (!count) continue;
    vertOf[idOf(nx, ny, x, y, z)] = positions.length / 3;
    positions.push(ox + (ax / count) * cell, oy + (ay / count) * cell, oz + (az / count) * cell);
  }
  const quad = (a: number, b: number, c: number, d: number, px: number, py: number, pz: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const ia = a * 3, ib = b * 3, ic = c * 3;
    const nx0 = (positions[ib + 1] - positions[ia + 1]) * (positions[ic + 2] - positions[ia + 2]) - (positions[ib + 2] - positions[ia + 2]) * (positions[ic + 1] - positions[ia + 1]);
    const ny0 = (positions[ib + 2] - positions[ia + 2]) * (positions[ic] - positions[ia]) - (positions[ib] - positions[ia]) * (positions[ic + 2] - positions[ia + 2]);
    const nz0 = (positions[ib] - positions[ia]) * (positions[ic + 1] - positions[ia + 1]) - (positions[ib + 1] - positions[ia + 1]) * (positions[ic] - positions[ia]);
    const gx = corner(Math.min(nx - 1, px + 1), py, pz) - corner(Math.max(0, px - 1), py, pz);
    const gy = corner(px, Math.min(ny - 1, py + 1), pz) - corner(px, Math.max(0, py - 1), pz);
    const gz = corner(px, py, Math.min(nz - 1, pz + 1)) - corner(px, py, Math.max(0, pz - 1));
    if (nx0 * gx + ny0 * gy + nz0 * gz > 0) indices.push(a, b, c, a, c, d);
    else indices.push(a, c, b, a, d, c);
  };
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vertOf[idOf(nx, ny, x, y, z)];
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x + 1, y, z) < 0)) continue;
    quad(at(x, y - 1, z - 1), at(x, y, z - 1), at(x, y, z), at(x, y - 1, z), x, y, z);
  }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y + 1, z) < 0)) continue;
    quad(at(x - 1, y, z - 1), at(x, y, z - 1), at(x, y, z), at(x - 1, y, z), x, y, z);
  }
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y, z + 1) < 0)) continue;
    quad(at(x - 1, y - 1, z), at(x, y - 1, z), at(x, y, z), at(x - 1, y, z), x, y, z);
  }
  const kept: number[] = [];
  const remap = new Int32Array(positions.length / 3).fill(-1);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
    if (Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) < 1e-8) continue;
    kept.push(indices[i], indices[i + 1], indices[i + 2]);
  }
  const outP: number[] = [];
  const outI: number[] = [];
  for (const vertex of kept) {
    let next = remap[vertex];
    if (next < 0) {
      next = outP.length / 3;
      remap[vertex] = next;
      outP.push(positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
    }
    outI.push(next);
  }
  return { positions: Float32Array.from(outP), indices: Uint32Array.from(outI) };
}

function repairDiagonals(mesh: Mesh): Mesh {
  const positions = mesh.positions;
  const indices = Array.from(mesh.indices);
  for (let pass = 0; pass < 200; pass += 1) {
    const edges = new Map<string, number[]>();
    for (let t = 0; t < indices.length; t += 3) {
      const add = (a: number, b: number) => {
        if (a === b) return;
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        const list = edges.get(key);
        if (list) list.push(t); else edges.set(key, [t]);
      };
      add(indices[t], indices[t + 1]); add(indices[t + 1], indices[t + 2]); add(indices[t + 2], indices[t]);
    }
    let changed = false;
    for (const [key, tris] of edges) {
      if (tris.length !== 4) continue;
      const [a, b] = key.split(",").map(Number);
      const abx = positions[b * 3] - positions[a * 3];
      const aby = positions[b * 3 + 1] - positions[a * 3 + 1];
      const abz = positions[b * 3 + 2] - positions[a * 3 + 2];
      let px = 0, py = 0, pz = 0;
      if (Math.abs(abx) <= Math.abs(aby) && Math.abs(abx) <= Math.abs(abz)) px = 1;
      else if (Math.abs(aby) <= Math.abs(abz)) py = 1;
      else pz = 1;
      const ux = aby * pz - abz * py, uy = abz * px - abx * pz, uz = abx * py - aby * px;
      const vx = aby * uz - abz * uy, vy = abz * ux - abx * uz, vz = abx * uy - aby * ux;
      const apex = tris.map((t) => {
        const vs = [indices[t], indices[t + 1], indices[t + 2]];
        return { t, v: vs.find((vertex) => vertex !== a && vertex !== b) ?? vs[0] };
      });
      apex.sort((p, q) => {
        const angle = (v: number) => Math.atan2(
          (positions[v * 3] - positions[a * 3]) * ux + (positions[v * 3 + 1] - positions[a * 3 + 1]) * uy + (positions[v * 3 + 2] - positions[a * 3 + 2]) * uz,
          (positions[v * 3] - positions[a * 3]) * vx + (positions[v * 3 + 1] - positions[a * 3 + 1]) * vy + (positions[v * 3 + 2] - positions[a * 3 + 2]) * vz,
        );
        return angle(p.v) - angle(q.v);
      });
      const p = apex[0].v, q = apex[1].v;
      indices[apex[0].t] = a; indices[apex[0].t + 1] = p; indices[apex[0].t + 2] = q;
      indices[apex[1].t] = b; indices[apex[1].t + 1] = q; indices[apex[1].t + 2] = p;
      changed = true;
      break;
    }
    if (!changed) break;
  }
  return { positions, indices: Uint32Array.from(indices) };
}

function extractAt(field: Field, blurred: Float32Array, level: number) {
  const sdf = new Float32Array(blurred.length);
  for (let i = 0; i < blurred.length; i += 1) sdf[i] = level - blurred[i];
  let mesh = surfaceNets(field, sdf);
  if (signedVolume(mesh) < 0) mesh = flip(mesh);
  return mesh;
}

function edgeCensus(mesh: Mesh) {
  const ix = mesh.indices;
  const map = new Map<string, number>();
  const add = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
  }
  let open = 0, nonManifold = 0;
  for (const count of map.values()) {
    if (count === 1) open += 1;
    else if (count !== 2) nonManifold += 1;
  }
  return { open, nonManifold };
}

function columnShift(before: Mesh, after: Mesh) {
  const cols = new Map<string, { a0: number; a1: number; b0: number; b1: number }>();
  const touch = (mesh: Mesh, which: "a" | "b") => {
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      const key = `${Math.round(p[i] / 2)},${Math.round(p[i + 2] / 2)}`;
      const row = cols.get(key) ?? { a0: Infinity, a1: -Infinity, b0: Infinity, b1: -Infinity };
      const y = p[i + 1];
      if (which === "a") { if (y < row.a0) row.a0 = y; if (y > row.a1) row.a1 = y; }
      else { if (y < row.b0) row.b0 = y; if (y > row.b1) row.b1 = y; }
      cols.set(key, row);
    }
  };
  touch(before, "a");
  touch(after, "b");
  let under = 0, top = 0, n = 0;
  for (const row of cols.values()) {
    if (!Number.isFinite(row.a0) || !Number.isFinite(row.b0)) continue;
    under += row.b0 - row.a0;
    top += row.b1 - row.a1;
    n += 1;
  }
  return { underside: n ? under / n : 0, top: n ? top / n : 0 };
}

function footprint(mesh: Mesh) {
  const cells = new Set<string>();
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) cells.add(`${Math.round(p[i] / 0.5)},${Math.round(p[i + 2] / 0.5)}`);
  const boundary: { x: number; z: number }[] = [];
  for (const key of cells) {
    const [x, z] = key.split(",").map(Number);
    if (!cells.has(`${x + 1},${z}`) || !cells.has(`${x - 1},${z}`) || !cells.has(`${x},${z + 1}`) || !cells.has(`${x},${z - 1}`)) boundary.push({ x, z });
  }
  return { area: cells.size * 0.25, boundary };
}

function boundaryMove(before: { x: number; z: number }[], after: { x: number; z: number }[]) {
  if (!after.length || !before.length) return 0;
  let sum = 0;
  for (const point of after) {
    let best = 1e9;
    for (const other of before) {
      const d = Math.hypot(point.x - other.x, point.z - other.z) * 0.5;
      if (d < best) best = d;
      if (best === 0) break;
    }
    sum += best;
  }
  return sum / after.length;
}

function roughness(mesh: Mesh) {
  const p = mesh.positions, ix = mesh.indices;
  const faceN = ix.length / 3;
  const ny = new Float32Array(faceN);
  const nx = new Float32Array(faceN);
  const nz = new Float32Array(faceN);
  for (let f = 0; f < faceN; f += 1) {
    const a = ix[f * 3] * 3, b = ix[f * 3 + 1] * 3, c = ix[f * 3 + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    let x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    const len = Math.hypot(x, y, z) || 1;
    nx[f] = x / len; ny[f] = y / len; nz[f] = z / len;
  }
  const map = new Map<string, number[]>();
  const add = (a: number, b: number, f: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const list = map.get(key);
    if (list) list.push(f); else map.set(key, [f]);
  };
  for (let f = 0; f < faceN; f += 1) {
    add(ix[f * 3], ix[f * 3 + 1], f);
    add(ix[f * 3 + 1], ix[f * 3 + 2], f);
    add(ix[f * 3 + 2], ix[f * 3], f);
  }
  let ang = 0, n = 0, lips = 0, horiz = 0;
  for (const [key, faces] of map) {
    if (faces.length !== 2) continue;
    const dot = Math.min(1, Math.max(-1, nx[faces[0]] * nx[faces[1]] + ny[faces[0]] * ny[faces[1]] + nz[faces[0]] * nz[faces[1]]));
    ang += Math.acos(dot);
    n += 1;
    const [ia, ib] = key.split(",").map(Number);
    const dy = Math.abs(p[ia * 3 + 1] - p[ib * 3 + 1]);
    if (dy < 0.12 && Math.hypot(p[ia * 3] - p[ib * 3], p[ia * 3 + 2] - p[ib * 3 + 2]) > 0.15) {
      horiz += 1;
      const a = Math.abs(ny[faces[0]]), b = Math.abs(ny[faces[1]]);
      if ((a > 0.72 && b < 0.4) || (b > 0.72 && a < 0.4)) lips += 1;
    }
  }
  return { meanDeg: n ? (ang / n) * 180 / Math.PI : 0, lipRate: horiz ? lips / horiz : 0 };
}

function castRay(mesh: Mesh, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) {
  const p = mesh.positions, ix = mesh.indices;
  let best = Infinity, dot = 0, hits = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c2 = ix[i + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cx = p[c2], cy = p[c2 + 1], cz = p[c2 + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-8) continue;
    const inv = 1 / det;
    const tx = ox - ax, ty = oy - ay, tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t <= 1e-4) continue;
    hits += 1;
    if (t < best) {
      best = t;
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      dot = nx * dx + ny * dy + nz * dz;
    }
  }
  return { hits, outward: hits > 0 && hits % 2 === 0 && dot < 0 };
}

function rayOutward(mesh: Mesh) {
  const box = bounds(mesh);
  const midY = (box.minY + box.maxY) / 2;
  const midZ = (box.minZ + box.maxZ) / 2;
  const midX = (box.minX + box.maxX) / 2;
  const tries = [
    castRay(mesh, box.minX - 8, midY, midZ, 1, 0, 0),
    castRay(mesh, box.minX - 8, box.minY + (box.maxY - box.minY) * 0.35, box.minZ + (box.maxZ - box.minZ) * 0.35, 1, 0, 0),
    castRay(mesh, midX, box.minY - 8, midZ, 0, 1, 0),
  ];
  const hit = tries.find((item) => item.hits > 0) ?? tries[0];
  return { hits: hit.hits, outward: tries.some((item) => item.outward) };
}

function hashFaces(mesh: Mesh) {
  const buckets = new Map<string, number[]>();
  const p = mesh.positions, ix = mesh.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const key = `${Math.floor((p[a] + p[b] + p[c]) / 12)},${Math.floor((p[a + 1] + p[b + 1] + p[c + 1]) / 12)},${Math.floor((p[a + 2] + p[b + 2] + p[c + 2]) / 12)}`;
    const list = buckets.get(key);
    if (list) list.push(t); else buckets.set(key, [t]);
  }
  return buckets;
}

function pointTri(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return Math.hypot(apx, apy, apz);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return Math.hypot(bpx, bpy, bpz);
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return Math.hypot(cpx, cpy, cpz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return Math.hypot(ax + abx * v - px, ay + aby * v - py, az + abz * v - pz);
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return Math.hypot(ax + acx * w - px, ay + acy * w - py, az + acz * w - pz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return Math.hypot(bx + (cx - bx) * w - px, by + (cy - by) * w - py, bz + (cz - bz) * w - pz);
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  return Math.hypot(ax + abx * v + acx * w - px, ay + aby * v + acy * w - py, az + abz * v + acz * w - pz);
}

function distances(source: Mesh, result: Mesh) {
  const buckets = hashFaces(source);
  const p = result.positions, ix = source.indices, sp = source.positions;
  const step = Math.max(1, Math.floor(p.length / 3 / 700));
  let sum = 0, max = 0, n = 0;
  for (let i = 0; i < p.length; i += step * 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    const sx = Math.floor(x / 4), sy = Math.floor(y / 4), sz = Math.floor(z / 4);
    let best = 40;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
      if (!list) continue;
      for (const t of list) {
        const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
        const d = pointTri(x, y, z, sp[a], sp[a + 1], sp[a + 2], sp[b], sp[b + 1], sp[b + 2], sp[c], sp[c + 1], sp[c + 2]);
        if (d < best) best = d;
      }
    }
    sum += best; n += 1; if (best > max) max = best;
  }
  return { mean: sum / n, max };
}

function smoothPiece(mesh: Mesh) {
  const box = bounds(mesh);
  const grid = occupy(mesh);
  const field: Field = grid;
  const src = new Float32Array(grid.solid.length);
  for (let i = 0; i < src.length; i += 1) src[i] = grid.solid[i];
  const blurred = blurAniso(src, grid.nx, grid.ny, grid.nz);
  clampVertical(blurred, field, box.minY, box.maxY);
  const target = meshVolume(mesh);
  let low = 0.12, high = 0.82;
  let best: Mesh | null = null;
  let bestGap = Infinity;
  let bestNm = Infinity;
  let tendrilCells = 0;
  let bestLevel = 0.5;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const level = (low + high) / 2;
    const copy = Float32Array.from(blurred);
    oneBody(copy, grid.solid, field, level);
    const kept = keepTendrils(copy, grid.solid, field, level);
    if (kept) oneBody(copy, grid.solid, field, level);
    guardShape(copy, grid.solid, field, level);
    oneBody(copy, grid.solid, field, level);
    let feather = boxBlur(copy, grid.nx, grid.ny, grid.nz, 1, 1);
    feather = boxBlur(feather, grid.nx, grid.ny, grid.nz, 1, 1);
    oneBody(feather, grid.solid, field, level);
    const trial = extractAt(field, feather, level);
    const volume = meshVolume(trial);
    const gap = Math.abs(volume - target) / target;
    const shift = columnShift(mesh, trial);
    const census = edgeCensus(trial);
    const parts = componentsOf(trial).length;
    const minY = bounds(trial).minY;
    const ok = parts === 1 && census.open === 0 && Math.abs(shift.top) <= 1.5 && Math.abs(shift.underside) <= 1.5 && Math.abs(minY - box.minY) <= 0.5 && gap <= 0.03;
    if (process.env.PROBE) console.log(`  L ${level.toFixed(3)} gap ${gap.toFixed(3)} y ${minY.toFixed(2)} top ${shift.top.toFixed(2)} under ${shift.underside.toFixed(2)} open ${census.open} nm ${census.nonManifold} parts ${parts} ok ${ok}`);
    const better = !best || census.nonManifold < bestNm || (census.nonManifold === bestNm && gap < bestGap);
    if (ok && better) { best = trial; bestGap = gap; bestNm = census.nonManifold; tendrilCells = kept; bestLevel = level; }
    if (volume > target) low = level; else high = level;
  }
  if (!best) throw new Error("no surface");
  let meshOut = taubin(best, 16, null);
  if (signedVolume(meshOut) < 0) meshOut = flip(meshOut);
  const beforeNm = edgeCensus(meshOut).nonManifold;
  if (beforeNm > 0) {
    const repaired = repairDiagonals(meshOut);
    const after = edgeCensus(repaired);
    const repairedGap = Math.abs(meshVolume(repaired) - target) / target;
    if (after.open === 0 && after.nonManifold === 0 && componentsOf(repaired).length === 1 && repairedGap <= 0.05) meshOut = repaired;
    else {
      const left = new Map<number, number>();
      const ix = repaired.indices;
      const map = new Map<string, number>();
      const add = (a: number, b: number) => {
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        map.set(key, (map.get(key) ?? 0) + 1);
      };
      for (let i = 0; i < ix.length; i += 3) { add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]); }
      for (const count of map.values()) if (count !== 2) left.set(count, (left.get(count) ?? 0) + 1);
      console.log(`  repair skip open ${after.open} nm ${after.nonManifold} gap ${repairedGap.toFixed(3)} degrees ${[...left.entries()].map(([k, v]) => `${k}:${v}`).join(",")}`);
    }
  }
  if (signedVolume(meshOut) < 0) meshOut = flip(meshOut);
  const sourceRough = roughness(mesh).meanDeg;
  for (let extra = 0; extra < 3 && roughness(meshOut).meanDeg > sourceRough; extra += 1) meshOut = taubin(meshOut, 8, null);
  let volume = meshVolume(meshOut);
  let gapNow = Math.abs(volume - target) / target;
  const censusNow = edgeCensus(meshOut);
  if (gapNow > 0.03 && gapNow <= 0.06 && censusNow.nonManifold === 0 && censusNow.open === 0) {
    const keptMin = bounds(meshOut).minY;
    const c = center(meshOut);
    const scale = Math.cbrt(target / volume);
    const positions = meshOut.positions;
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] = c.x + (positions[i] - c.x) * scale;
      positions[i + 1] = c.y + (positions[i + 1] - c.y) * scale;
      positions[i + 2] = c.z + (positions[i + 2] - c.z) * scale;
    }
    const dy = keptMin - bounds(meshOut).minY;
    for (let i = 1; i < positions.length; i += 3) positions[i] += dy;
    volume = meshVolume(meshOut);
    gapNow = Math.abs(volume - target) / target;
  }
  return { mesh: meshOut, tendrilCells, volumeGap: gapNow, cells: grid.nx * grid.ny * grid.nz, level: bestLevel };
}

async function main() {
  const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
  const source = readObj(join(dir, "stage-3-smooth-fixed.obj"));
  const parts = componentsOf(source);
  if (parts.length !== ids.length) throw new Error(`Expected ${ids.length} components, found ${parts.length}`);
  const { loadPosedCluster } = await import("../lib/interpretation/lab/walls-test-2/load-clusters");
  const posed = ids.map((id) => center(loadPosedCluster(id)));
  const labels = parts.map((part) => {
    const c = center(part);
    let best = 0, dist = Infinity;
    posed.forEach((point, index) => {
      const d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z);
      if (d < dist) { dist = d; best = index; }
    });
    return ids[best];
  });
  if (new Set(labels).size !== ids.length) throw new Error(`labels collided: ${labels.join(",")}`);
  const probe = process.env.PROBE ?? "";
  const out: Mesh[] = [];
  const rows = [];
  let moveSum = 0, moveN = 0;
  for (let index = 0; index < parts.length; index += 1) {
    if (probe && labels[index] !== probe) continue;
    const part = parts[index];
    const started = Date.now();
    const fixedRough = roughness(part);
    const run = smoothPiece(part);
    const shift = columnShift(part, run.mesh);
    const beforeBox = bounds(part);
    const afterBox = bounds(run.mesh);
    const census = edgeCensus(run.mesh);
    const pieces = componentsOf(run.mesh).length;
    const ray = rayOutward(run.mesh);
    const beforePlan = footprint(part);
    const afterPlan = footprint(run.mesh);
    const moved = boundaryMove(beforePlan.boundary, afterPlan.boundary);
    moveSum += moved * afterPlan.boundary.length;
    moveN += afterPlan.boundary.length;
    const dist = distances(part, run.mesh);
    const rough = roughness(run.mesh);
    const row = {
      id: labels[index],
      order: index,
      volumeBefore: Math.round(meshVolume(part)),
      volumeAfter: Math.round(meshVolume(run.mesh)),
      volumeGap: Math.round(run.volumeGap * 1000) / 1000,
      minYBefore: Math.round(beforeBox.minY * 100) / 100,
      minYAfter: Math.round(afterBox.minY * 100) / 100,
      undersideFt: Math.round(shift.underside * 100) / 100,
      topFt: Math.round(shift.top * 100) / 100,
      meanFt: Math.round(dist.mean * 100) / 100,
      maxFt: Math.round(dist.max * 100) / 100,
      openEdges: census.open,
      nonManifold: census.nonManifold,
      components: pieces,
      windingOk: signedVolume(run.mesh) > 0 && ray.outward,
      roughBefore: Math.round(fixedRough.meanDeg * 100) / 100,
      roughAfter: Math.round(rough.meanDeg * 100) / 100,
      lipBefore: Math.round(fixedRough.lipRate * 1000) / 1000,
      lipAfter: Math.round(rough.lipRate * 1000) / 1000,
      areaBefore: Math.round(beforePlan.area),
      areaAfter: Math.round(afterPlan.area),
      boundaryMoveFt: Math.round(moved * 100) / 100,
      tendrilCells: run.tendrilCells,
      level: Math.round(run.level * 1000) / 1000,
      seconds: Math.round((Date.now() - started) / 100) / 10,
    };
    rows.push(row);
    out.push(run.mesh);
    console.log(`${row.id} vol ${row.volumeBefore}->${row.volumeAfter} y ${row.minYBefore}->${row.minYAfter} rough ${row.roughBefore}->${row.roughAfter} lip ${row.lipBefore}->${row.lipAfter} open ${row.openEdges} nm ${row.nonManifold} parts ${row.components} wind ${row.windingOk} ${row.seconds}s`);
  }
  if (probe) return;
  const report = {
    diagnosis: "Pass C used a binary 0.5 ft field with no vertical blur and a pinned bottom foot. That made flat shelves and thin detached floor plates, and it pinched occ-z16--21 and occ-z16--22 down to a narrow neck. C2 keeps the 5 ft plan blur, rounds it vertically, and thickens those necks back toward the fixed solid.",
    meanBoundaryMoveFt: moveN ? Math.round((moveSum / moveN) * 100) / 100 : 0,
    rows,
  };
  writeFileSync(join(dir, "smooth-c2-report.json"), JSON.stringify(report, null, 2));
  const failed = rows.filter((row) => row.openEdges || row.nonManifold || row.components !== 1 || !row.windingOk || row.volumeGap > 0.03 || Math.abs(row.minYAfter - row.minYBefore) > 0.5 || Math.abs(row.undersideFt) > 1.5 || Math.abs(row.topFt) > 1.5 || row.roughAfter > row.roughBefore + 0.15);
  if (failed.length) {
    console.log("GATES", failed.map((row) => `${row.id} gap ${row.volumeGap} y ${row.minYAfter} rough ${row.roughAfter}/${row.roughBefore} open ${row.openEdges} nm ${row.nonManifold} parts ${row.components}`).join(" | "));
    throw new Error(`gates failed for ${failed.length} clusters`);
  }
  await writeObj(join(dir, "stage-3-smooth-c2.obj"), mergeMeshes(out));
  console.log("wrote", report.meanBoundaryMoveFt);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
