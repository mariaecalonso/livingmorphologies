/**
 * Chunk 1 smooth C3. Reads stage-3-smooth-c2.obj only.
 * Each cluster is closed by 1.5 ft (fills gaps up to 3 ft), then opened by 0.75 ft
 * (drops plates, discs, shelves, and slivers thinner than about 1.5 ft) and dilated back.
 * Clusters are never fused with each other.
 * Writes stage-3-smooth-c3.obj and smooth-c3-report.json. Does not edit chunks.json.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { meshVolume, readObj, taubin } from "../lib/interpretation/lab/walls-test-3/smooth";

const CELL = 0.5;
const CLOSE_FT = 1.5;
const OPEN_FT = 0.75;
const ARM_IDS = new Set(["occ-z15--1", "occ-z16--1u"]);
const ids = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];

type Field = { ox: number; oy: number; oz: number; nx: number; ny: number; nz: number; cell: number };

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

function occupy(mesh: Mesh): Field & { solid: Uint8Array } {
  const box = bounds(mesh);
  const pad = CLOSE_FT + CELL * 3;
  const ox = Math.floor((box.minX - pad) / CELL) * CELL;
  const oy = Math.floor((box.minY - pad) / CELL) * CELL;
  const oz = Math.floor((box.minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / CELL) + 1;
  if (nx * ny * nz > 16_000_000) throw new Error(`Grid ${nx}x${ny}x${nz} is too large`);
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
    const n = Math.max(1, Math.ceil(edge / (CELL * 0.65)));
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
  if (interior < 20) solid.set(dilated);
  return { ox, oy, oz, nx, ny, nz, cell: CELL, solid };
}

function edt(seedZero: Uint8Array, nx: number, ny: number, nz: number) {
  const vol = nx * ny * nz;
  const dist = new Float64Array(vol);
  for (let i = 0; i < vol; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const maxN = Math.max(nx, ny, nz);
  const f = new Float64Array(maxN);
  const out = new Float64Array(maxN);
  const v = new Int32Array(maxN);
  const zpar = new Float64Array(maxN + 1);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0;
    v[0] = 0;
    zpar[0] = -Infinity;
    zpar[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) {
        k -= 1;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k += 1;
      v[k] = q;
      zpar[k] = s;
      zpar[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q += 1) {
      while (zpar[k + 1] < q) k += 1;
      const d = q - v[k];
      out[q] = d * d + f[v[k]];
    }
    for (let t = 0; t < n; t += 1) push(t, out);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    const base = nx * (y + ny * z);
    pass(nx, (t, into) => { into[t] = dist[base + t]; }, (t, from) => { dist[base + t] = from[t]; });
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    pass(ny, (t, into) => { into[t] = dist[idOf(nx, ny, x, t, z)]; }, (t, from) => { dist[idOf(nx, ny, x, t, z)] = from[t]; });
  }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    pass(nz, (t, into) => { into[t] = dist[idOf(nx, ny, x, y, t)]; }, (t, from) => { dist[idOf(nx, ny, x, y, t)] = from[t]; });
  }
  return dist;
}

function invert(mask: Uint8Array) {
  const next = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) next[i] = mask[i] ? 0 : 1;
  return next;
}

function closeMask(solid: Uint8Array, field: Field, radiusFt: number) {
  const r2 = (radiusFt / CELL) ** 2;
  const distSolid = edt(solid, field.nx, field.ny, field.nz);
  const dilated = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (distSolid[i] <= r2 + 1e-6) dilated[i] = 1;
  const distVoid = edt(invert(dilated), field.nx, field.ny, field.nz);
  const closed = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (dilated[i] && distVoid[i] >= r2 - 1e-4) closed[i] = 1;
  return closed;
}

function openMask(solid: Uint8Array, field: Field, radiusFt: number) {
  const r2 = (radiusFt / CELL) ** 2;
  const distVoid = edt(invert(solid), field.nx, field.ny, field.nz);
  const eroded = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i] && distVoid[i] >= r2 - 1e-4) eroded[i] = 1;
  const distCore = edt(eroded, field.nx, field.ny, field.nz);
  const opened = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i] && distCore[i] <= r2 + 1e-6) opened[i] = 1;
  return { opened, erodedCount: eroded.reduce((sum, bit) => sum + bit, 0) };
}

function clipHeight(mask: Uint8Array, field: Field, minY: number, maxY: number) {
  const { nx, ny, nz, oy } = field;
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    const wy = oy + y * CELL;
    if (wy >= minY - 0.3 && wy <= maxY + 0.3) continue;
    for (let x = 0; x < nx; x += 1) mask[idOf(nx, ny, x, y, z)] = 0;
  }
}

function labelMask(mask: Uint8Array, field: Field) {
  const { nx, ny, nz } = field;
  const label = new Int32Array(mask.length).fill(-1);
  const sizes: number[] = [];
  const queue: number[] = [];
  for (let i = 0; i < mask.length; i += 1) {
    if (!mask[i] || label[i] >= 0) continue;
    const id = sizes.length;
    sizes.push(0);
    label[i] = id;
    queue.length = 0;
    queue.push(i);
    for (let q = 0; q < queue.length; q += 1) {
      const cell = queue[q];
      sizes[id] += 1;
      const x = cell % nx, y = Math.floor(cell / nx) % ny, z = Math.floor(cell / (nx * ny));
      const step = (xx: number, yy: number, zz: number) => {
        if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) return;
        const j = idOf(nx, ny, xx, yy, zz);
        if (!mask[j] || label[j] >= 0) return;
        label[j] = id;
        queue.push(j);
      };
      step(x + 1, y, z); step(x - 1, y, z); step(x, y + 1, z); step(x, y - 1, z); step(x, y, z + 1); step(x, y, z - 1);
    }
  }
  return { label, sizes };
}

function keepLargest(mask: Uint8Array, field: Field) {
  const { label, sizes } = labelMask(mask, field);
  if (!sizes.length) return 0;
  let main = 0;
  for (let i = 1; i < sizes.length; i += 1) if (sizes[i] > sizes[main]) main = i;
  let dropped = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (label[i] >= 0 && label[i] !== main) { mask[i] = 0; dropped += 1; }
  }
  return dropped;
}

/** Long narrow plan arms of occ-z15--1 and occ-z16--1u, put back after the opening. */
function restoreArms(finalMask: Uint8Array, original: Uint8Array, field: Field) {
  const { nx, ny, nz } = field;
  const thick = new Uint8Array(nx * nz);
  const before = new Uint8Array(nx * nz);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    for (let y = 0; y < ny; y += 1) {
      const i = idOf(nx, ny, x, y, z);
      if (original[i]) before[x + nx * z] = 1;
      if (finalMask[i]) thick[x + nx * z] = 1;
    }
  }
  const dist = new Int16Array(before.length).fill(9999);
  const queue: number[] = [];
  for (let i = 0; i < thick.length; i += 1) if (thick[i]) { dist[i] = 0; queue.push(i); }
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
  const seen = new Int32Array(before.length).fill(-1);
  let kept = 0;
  const stamp = (x: number, z: number, id: number, bag: number[]) => {
    if (x < 0 || z < 0 || x >= nx || z >= nz) return;
    const i = x + nx * z;
    if (seen[i] !== -1 || !before[i] || dist[i] * CELL < 4) return;
    seen[i] = id;
    bag.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!before[x + nx * z] || dist[x + nx * z] * CELL < 4 || seen[x + nx * z] !== -1) continue;
    const bag: number[] = [];
    stamp(x, z, 1, bag);
    let minX = x, maxX = x, minZ = z, maxZ = z, minY = Infinity, maxY = -Infinity;
    for (let q = 0; q < bag.length; q += 1) {
      const i = bag[q], xx = i % nx, zz = Math.floor(i / nx);
      if (xx < minX) minX = xx; if (xx > maxX) maxX = xx;
      if (zz < minZ) minZ = zz; if (zz > maxZ) maxZ = zz;
      stamp(xx + 1, zz, 1, bag); stamp(xx - 1, zz, 1, bag); stamp(xx, zz + 1, 1, bag); stamp(xx, zz - 1, 1, bag);
    }
    for (const i of bag) {
      const xx = i % nx, zz = Math.floor(i / nx);
      for (let y = 0; y < ny; y += 1) if (original[idOf(nx, ny, xx, y, zz)]) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const span = Math.max(maxX - minX, maxZ - minZ) * CELL;
    const meanWidth = bag.length * CELL / Math.max(span, CELL);
    const height = (maxY - minY) * CELL;
    if (span < 10 || meanWidth > 5.5 || height < 1.2) continue;
    kept += bag.length;
    for (const i of bag) {
      const xx = i % nx, zz = Math.floor(i / nx);
      for (let y = 0; y < ny; y += 1) {
        const cell = idOf(nx, ny, xx, y, zz);
        if (original[cell]) finalMask[cell] = 1;
      }
    }
  }
  return kept;
}

/** Put back a tall lower stalk when the opening lifts the bottom. Flat plates stay off. */
function restoreBase(mask: Uint8Array, original: Uint8Array, field: Field, minY: number) {
  const { nx, ny, nz, oy } = field;
  const { label, sizes } = labelMask(mask, field);
  let main = 0;
  for (let i = 1; i < sizes.length; i += 1) if (sizes[i] > sizes[main]) main = i;
  let openedMin = Infinity;
  if (sizes.length) {
    for (let i = 0; i < mask.length; i += 1) {
      if (label[i] !== main) continue;
      const y = Math.floor(i / nx) % ny;
      const wy = oy + y * CELL;
      if (wy < openedMin) openedMin = wy;
    }
  }
  if (openedMin <= minY + 0.4) return 0;
  let filled = 0;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    let lo = Infinity, hi = -Infinity, maskLo = Infinity;
    for (let y = 0; y < ny; y += 1) {
      const i = idOf(nx, ny, x, y, z);
      const wy = oy + y * CELL;
      if (original[i]) { if (wy < lo) lo = wy; if (wy > hi) hi = wy; }
      if (label[i] === main && wy < maskLo) maskLo = wy;
    }
    if (!Number.isFinite(lo) || hi - lo < 4 || lo > minY + 1) continue;
    if (maskLo <= lo + 0.6) continue;
    for (let y = 0; y < ny; y += 1) {
      const wy = oy + y * CELL;
      const i = idOf(nx, ny, x, y, z);
      if (!original[i] || mask[i]) continue;
      if (wy >= lo - 0.01 && wy <= maskLo + CELL) { mask[i] = 1; filled += 1; }
    }
  }
  return filled;
}

function countThinPieces(closed: Uint8Array, kept: Uint8Array, field: Field) {
  const gone = new Uint8Array(closed.length);
  for (let i = 0; i < closed.length; i += 1) if (closed[i] && !kept[i]) gone[i] = 1;
  const { sizes } = labelMask(gone, field);
  const cellVol = CELL ** 3;
  return sizes.filter((count) => count * cellVol >= 0.75).length;
}

function bridgeGaps(mask: Uint8Array, field: Field) {
  const { nx, ny, nz } = field;
  const limit = Math.ceil(3.05 / CELL);
  for (let pass = 0; pass < 4; pass += 1) {
    const { label, sizes } = labelMask(mask, field);
    if (sizes.length <= 1) return;
    let main = 0;
    for (let i = 1; i < sizes.length; i += 1) if (sizes[i] > sizes[main]) main = i;
    let piece = -1;
    for (let i = 0; i < sizes.length; i += 1) {
      if (i === main || sizes[i] * CELL ** 3 < 30) continue;
      if (piece < 0 || sizes[i] > sizes[piece]) piece = i;
    }
    if (piece < 0) {
      keepLargest(mask, field);
      return;
    }
    const depth = new Int16Array(mask.length).fill(-1);
    const parent = new Int32Array(mask.length).fill(-1);
    const queue: number[] = [];
    for (let i = 0; i < label.length; i += 1) if (label[i] === piece) { depth[i] = 0; queue.push(i); }
    let found = -1;
    for (let q = 0; q < queue.length && found < 0; q += 1) {
      const cell = queue[q];
      if (label[cell] === main) { found = cell; break; }
      if (depth[cell] >= limit) continue;
      const x = cell % nx, y = Math.floor(cell / nx) % ny, z = Math.floor(cell / (nx * ny));
      const step = (xx: number, yy: number, zz: number) => {
        if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) return;
        const j = idOf(nx, ny, xx, yy, zz);
        if (depth[j] >= 0) return;
        depth[j] = depth[cell] + 1;
        parent[j] = cell;
        queue.push(j);
      };
      step(x + 1, y, z); step(x - 1, y, z); step(x, y + 1, z); step(x, y - 1, z); step(x, y, z + 1); step(x, y, z - 1);
    }
    if (found < 0) {
      for (let i = 0; i < label.length; i += 1) if (label[i] === piece) mask[i] = 0;
      continue;
    }
    let cell = found;
    let guard = 0;
    while (cell >= 0 && label[cell] !== piece && guard < limit + 2) {
      const x = cell % nx, y = Math.floor(cell / nx) % ny, z = Math.floor(cell / (nx * ny));
      for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const xx = x + dx, yy = y + dy, zz = z + dz;
        if (xx < 1 || yy < 1 || zz < 1 || xx >= nx - 1 || yy >= ny - 1 || zz >= nz - 1) continue;
        mask[idOf(nx, ny, xx, yy, zz)] = 1;
      }
      cell = parent[cell];
      guard += 1;
    }
  }
  keepLargest(mask, field);
}

function thinnestFt(mask: Uint8Array, field: Field) {
  const dist = edt(invert(mask), field.nx, field.ny, field.nz);
  const { nx, ny, nz } = field;
  const samples: number[] = [];
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    const i = idOf(nx, ny, x, y, z);
    if (!mask[i] || dist[i] <= 0 || dist[i] >= 1e11) continue;
    let maxed = true;
    const around = [idOf(nx, ny, x + 1, y, z), idOf(nx, ny, x - 1, y, z), idOf(nx, ny, x, y + 1, z), idOf(nx, ny, x, y - 1, z), idOf(nx, ny, x, y, z + 1), idOf(nx, ny, x, y, z - 1)];
    for (const j of around) if (dist[j] > dist[i] + 1e-6) { maxed = false; break; }
    if (!maxed) continue;
    samples.push(2 * Math.sqrt(dist[i]) * CELL);
  }
  if (!samples.length) return 0;
  samples.sort((a, b) => a - b);
  return samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.05))];
}

function sdfOf(mask: Uint8Array, field: Field) {
  const inside = edt(invert(mask), field.nx, field.ny, field.nz);
  const outside = edt(mask, field.nx, field.ny, field.nz);
  const sdf = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) {
    sdf[i] = mask[i] ? -Math.sqrt(Math.max(0, inside[i])) * CELL : Math.sqrt(Math.max(0, outside[i])) * CELL;
  }
  return boxBlur(sdf, field, 1);
}

function boxBlur(src: Float32Array, field: Field, radius: number) {
  const { nx, ny, nz } = field;
  const blurAxis = (input: Float32Array, axis: 0 | 1 | 2) => {
    const next = new Float32Array(input.length);
    const n = axis === 0 ? nx : axis === 1 ? ny : nz;
    const aN = axis === 0 ? ny : nx;
    const bN = axis === 2 ? ny : nz;
    const prefix = new Float32Array(n + 1);
    for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
      for (let t = 0; t < n; t += 1) {
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        prefix[t + 1] = prefix[t] + input[idOf(nx, ny, x, y, z)];
      }
      for (let t = 0; t < n; t += 1) {
        const lo = Math.max(0, t - radius);
        const hi = Math.min(n - 1, t + radius);
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        next[idOf(nx, ny, x, y, z)] = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
      }
    }
    return next;
  };
  return blurAxis(blurAxis(blurAxis(src, 0), 1), 2);
}

function surfaceNets(field: Field, sdf: Float32Array, iso: number): Mesh {
  const { nx, ny, nz, ox, oy, oz, cell } = field;
  const vertOf = new Int32Array(nx * ny * nz);
  vertOf.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = (x: number, y: number, z: number) => sdf[idOf(nx, ny, x, y, z)] - iso;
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
  const remap = new Int32Array(Math.max(1, positions.length / 3)).fill(-1);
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

function repairDiagonals(mesh: Mesh): Mesh {
  const positions = mesh.positions;
  const indices = Array.from(mesh.indices);
  for (let pass = 0; pass < 80; pass += 1) {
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
      const others = tris.map((t) => {
        const vs = [indices[t], indices[t + 1], indices[t + 2]];
        return vs.find((vertex) => vertex !== a && vertex !== b) ?? vs[0];
      });
      indices[tris[0]] = a; indices[tris[0] + 1] = others[0]; indices[tris[0] + 2] = others[1];
      indices[tris[1]] = b; indices[tris[1] + 1] = others[1]; indices[tris[1] + 2] = others[0];
      if (tris[2] !== undefined) { indices[tris[2]] = a; indices[tris[2] + 1] = others[2]; indices[tris[2] + 2] = others[3] ?? others[0]; }
      if (tris[3] !== undefined && others[3] !== undefined) { indices[tris[3]] = b; indices[tris[3] + 1] = others[3]; indices[tris[3] + 2] = others[2]; }
      changed = true;
      break;
    }
    if (!changed) break;
  }
  return { positions, indices: Uint32Array.from(indices) };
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
  let ang = 0, n = 0;
  for (const faces of map.values()) {
    if (faces.length !== 2) continue;
    const dot = Math.min(1, Math.max(-1, nx[faces[0]] * nx[faces[1]] + ny[faces[0]] * ny[faces[1]] + nz[faces[0]] * nz[faces[1]]));
    ang += Math.acos(dot);
    n += 1;
  }
  return n ? (ang / n) * 180 / Math.PI : 0;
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
  return tries.some((item) => item.outward);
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
  const buckets = new Map<string, number[]>();
  const sp = source.positions, ix = source.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const key = `${Math.floor((sp[a] + sp[b] + sp[c]) / 12)},${Math.floor((sp[a + 1] + sp[b + 1] + sp[c + 1]) / 12)},${Math.floor((sp[a + 2] + sp[b + 2] + sp[c + 2]) / 12)}`;
    const list = buckets.get(key);
    if (list) list.push(t); else buckets.set(key, [t]);
  }
  const p = result.positions;
  const step = Math.max(1, Math.floor(p.length / 3 / 500));
  let sum = 0, max = 0, n = 0;
  for (let i = 0; i < p.length; i += step * 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    const sx = Math.floor(x / 4), sy = Math.floor(y / 4), sz = Math.floor(z / 4);
    let best = 30;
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
  return { mean: n ? sum / n : 0, max };
}

function weld(mesh: Mesh, tol = 0.05): Mesh {
  const p = mesh.positions;
  const map = new Map<string, number>();
  const remap = new Int32Array(p.length / 3);
  const positions: number[] = [];
  const q = (value: number) => Math.round(value / tol);
  for (let i = 0; i < p.length; i += 3) {
    const key = `${q(p[i])},${q(p[i + 1])},${q(p[i + 2])}`;
    let id = map.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      map.set(key, id);
      positions.push(p[i], p[i + 1], p[i + 2]);
    }
    remap[i / 3] = id;
  }
  const indices: number[] = [];
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = remap[ix[i]], b = remap[ix[i + 1]], c = remap[ix[i + 2]];
    if (a !== b && b !== c && c !== a) indices.push(a, b, c);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function capHoles(mesh: Mesh): Mesh {
  const ix = Array.from(mesh.indices);
  const open = new Map<number, number[]>();
  const count = new Map<string, number>();
  const add = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
  }
  for (const [key, n] of count) {
    if (n !== 1) continue;
    const [a, b] = key.split(",").map(Number);
    const listA = open.get(a) ?? [];
    listA.push(b);
    open.set(a, listA);
  }
  const seen = new Set<string>();
  for (const start of open.keys()) {
    let prev = -1;
    let cur = start;
    const loop: number[] = [];
    let guard = 0;
    while (guard < 24) {
      const nexts = open.get(cur) ?? [];
      const next = nexts.find((item) => item !== prev && !seen.has(cur < item ? `${cur},${item}` : `${item},${cur}`));
      if (next === undefined) break;
      seen.add(cur < next ? `${cur},${next}` : `${next},${cur}`);
      loop.push(cur);
      if (next === start) break;
      prev = cur;
      cur = next;
      guard += 1;
    }
    if (loop.length < 3 || loop.length > 8 || cur !== start && (open.get(cur) ?? []).indexOf(start) < 0) continue;
    for (let i = 1; i < loop.length - 1; i += 1) ix.push(loop[0], loop[i], loop[i + 1]);
  }
  return { positions: mesh.positions, indices: Uint32Array.from(ix) };
}

function subdivide(mesh: Mesh): Mesh {
  const p = mesh.positions;
  const ix = mesh.indices;
  const mid = new Map<string, number>();
  const positions = Array.from(p);
  const at = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const found = mid.get(key);
    if (found !== undefined) return found;
    const id = positions.length / 3;
    mid.set(key, id);
    positions.push((p[a * 3] + p[b * 3]) / 2, (p[a * 3 + 1] + p[b * 3 + 1]) / 2, (p[a * 3 + 2] + p[b * 3 + 2]) / 2);
    return id;
  };
  const indices: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const ab = at(a, b), bc = at(b, c), ca = at(c, a);
    indices.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function largestMesh(mesh: Mesh) {
  const parts = componentsOf(mesh);
  if (parts.length <= 1) return mesh;
  parts.sort((a, b) => meshVolume(b) - meshVolume(a));
  return parts[0];
}

function scaleTo(mesh: Mesh, target: number, minY: number) {
  const volume = meshVolume(mesh);
  if (!volume || Math.abs(volume - target) / target <= 0.05) return mesh;
  const scale = Math.cbrt(target / volume);
  if (scale < 0.84 || scale > 1.16) return mesh;
  const c = center(mesh);
  const positions = mesh.positions;
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = c.x + (positions[i] - c.x) * scale;
    positions[i + 1] = minY + (positions[i + 1] - minY) * scale;
    positions[i + 2] = c.z + (positions[i + 2] - c.z) * scale;
  }
  return mesh;
}

function pinBottom(mesh: Mesh, minY: number) {
  const pin = new Float32Array(mesh.positions.length / 3);
  const p = mesh.positions;
  for (let i = 0; i < pin.length; i += 1) {
    const y = p[i * 3 + 1];
    if (y <= minY + 1.5) pin[i] = 1;
    else if (y < minY + 3.5) pin[i] = (minY + 3.5 - y) / 2;
  }
  return pin;
}

function solidify(mesh: Mesh, name: string) {
  const box = bounds(mesh);
  const target = meshVolume(mesh);
  const grid = occupy(mesh);
  const field: Field = grid;
  let closed = closeMask(grid.solid, field, CLOSE_FT);
  clipHeight(closed, field, box.minY, box.maxY);
  let openRadius = OPEN_FT;
  let opened = openMask(closed, field, openRadius).opened;
  let openedCount = opened.reduce((sum, bit) => sum + bit, 0);
  const solidCount = grid.solid.reduce((sum, bit) => sum + bit, 0);
  while (openedCount < solidCount * 0.45 && openRadius > 0.3) {
    openRadius = Math.round((openRadius - 0.25) * 100) / 100;
    opened = openMask(closed, field, openRadius).opened;
    openedCount = opened.reduce((sum, bit) => sum + bit, 0);
  }
  if (openedCount < 30) opened = closed;
  clipHeight(opened, field, box.minY, box.maxY);
  const thinRemoved = countThinPieces(closed, opened, field);
  const voxelClosed = closed.reduce((sum, bit) => sum + bit, 0);
  const voxelOpened = opened.reduce((sum, bit) => sum + bit, 0);
  if (ARM_IDS.has(name)) restoreArms(opened, grid.solid, field);
  const baseFilled = restoreBase(opened, grid.solid, field, box.minY);
  if (baseFilled) console.log(`  ${name} base voxels ${baseFilled}`);
  keepLargest(opened, field);
  bridgeGaps(opened, field);
  clipHeight(opened, field, box.minY, box.maxY);
  const thinFt = thinnestFt(opened, field);
  const sdf = sdfOf(opened, field);
  let best: Mesh | null = null;
  let fallback: Mesh | null = null;
  let fallbackY = Infinity;
  let bestScore = Infinity;
  let low = -1.6, high = 0.8;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const iso = (low + high) / 2;
    let trial = surfaceNets(field, sdf, iso);
    if (!trial.indices.length) { low = iso; continue; }
    if (signedVolume(trial) < 0) trial = flip(trial);
    trial = largestMesh(weld(trial));
    const volume = meshVolume(trial);
    const gap = Math.abs(volume - target) / target;
    const y = bounds(trial).minY;
    const yGap = Math.abs(y - box.minY);
    const score = gap + Math.max(0, yGap - 0.25) * 3;
    if (process.env.PROBE) console.log(`  iso ${iso.toFixed(2)} vol ${Math.round(volume)} y ${y.toFixed(2)}`);
    const yOk = y >= box.minY - 0.5 && y <= box.minY + 0.5;
    if (yGap < fallbackY) { fallback = trial; fallbackY = yGap; }
    if (yOk && (best === null || score < bestScore)) { best = trial; bestScore = score; }
    if (volume > target) high = iso; else low = iso;
    if (gap <= 0.05 && yOk) { best = trial; break; }
  }
  if (!best) best = fallback;
  if (!best) throw new Error(`${name} produced no surface`);
  let meshOut = capHoles(subdivide(weld(best)));
  const bottom = bounds(meshOut).minY;
  if (process.env.PROBE) console.log(`  chosen y ${bounds(best).minY.toFixed(2)} after sub ${bottom.toFixed(2)}`);
  const pin = pinBottom(meshOut, bottom);
  meshOut = taubin(meshOut, 12, pin);
  if (process.env.PROBE) console.log(`  after taubin y ${bounds(meshOut).minY.toFixed(2)}`);
  if (signedVolume(meshOut) < 0) meshOut = flip(meshOut);
  const census0 = edgeCensus(meshOut);
  if (census0.nonManifold > 0 || census0.open > 0) {
    const repaired = repairDiagonals(meshOut);
    const after = edgeCensus(repaired);
    if (after.open <= census0.open && after.nonManifold <= census0.nonManifold) meshOut = repaired;
  }
  if (signedVolume(meshOut) < 0) meshOut = flip(meshOut);
  meshOut = largestMesh(meshOut);
  const sourceRough = roughness(mesh);
  let bestRough = roughness(meshOut);
  for (let extra = 0; extra < 4 && bestRough > sourceRough; extra += 1) {
    const next = taubin(meshOut, 8, pinBottom(meshOut, bottom));
    const value = roughness(next);
    if (value > bestRough - 0.01) break;
    meshOut = next;
    bestRough = value;
  }
  const yBeforeScale = bounds(meshOut).minY;
  meshOut = scaleTo(meshOut, target, Math.abs(yBeforeScale - box.minY) <= 0.5 ? yBeforeScale : box.minY);
  return { mesh: meshOut, thinRemoved, thinFt, openRadius, cells: grid.nx * grid.ny * grid.nz, voxelClosed, voxelOpened, voxelSolid: solidCount };
}

async function main() {
  const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
  const source = readObj(join(dir, "stage-3-smooth-c2.obj"));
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
  const out: Mesh[] = new Array(ids.length);
  const rows = [];
  for (let index = 0; index < parts.length; index += 1) {
    if (probe && labels[index] !== probe) continue;
    const part = parts[index];
    const started = Date.now();
    const run = solidify(part, labels[index]);
    const beforeBox = bounds(part);
    const afterBox = bounds(run.mesh);
    const census = edgeCensus(run.mesh);
    const pieces = componentsOf(run.mesh).length;
    const dist = distances(part, run.mesh);
    const roughBefore = roughness(part);
    const roughAfter = roughness(run.mesh);
    const volumeBefore = meshVolume(part);
    const volumeAfter = meshVolume(run.mesh);
    const row = {
      id: labels[index],
      volumeBefore: Math.round(volumeBefore),
      volumeAfter: Math.round(volumeAfter),
      volumeGap: Math.round(Math.abs(volumeAfter - volumeBefore) / volumeBefore * 1000) / 1000,
      minYBefore: Math.round(beforeBox.minY * 100) / 100,
      minYAfter: Math.round(afterBox.minY * 100) / 100,
      meanFt: Math.round(dist.mean * 100) / 100,
      maxFt: Math.round(dist.max * 100) / 100,
      thinnestFt: Math.round(run.thinFt * 100) / 100,
      components: pieces,
      openEdges: census.open,
      nonManifold: census.nonManifold,
      windingOk: signedVolume(run.mesh) > 0 && rayOutward(run.mesh),
      roughBefore: Math.round(roughBefore * 100) / 100,
      roughAfter: Math.round(roughAfter * 100) / 100,
      thinRemoved: run.thinRemoved,
      openRadius: run.openRadius,
      cells: run.cells,
      seconds: Math.round((Date.now() - started) / 100) / 10,
    };
    rows.push(row);
    out[ids.indexOf(labels[index])] = run.mesh;
    console.log(`${row.id} vol ${row.volumeBefore}->${row.volumeAfter} y ${row.minYBefore}->${row.minYAfter} mean ${row.meanFt} max ${row.maxFt} thin ${row.thinnestFt} removed ${row.thinRemoved} vox ${run.voxelSolid}/${run.voxelClosed}/${run.voxelOpened} open ${row.openEdges} nm ${row.nonManifold} parts ${row.components} wind ${row.windingOk} rough ${row.roughBefore}->${row.roughAfter} r ${row.openRadius} ${row.seconds}s`);
  }
  if (probe) return;
  const failed = rows.filter((row) => row.openEdges || row.components !== 1 || !row.windingOk || row.volumeGap > 0.05 || Math.abs(row.minYAfter - row.minYBefore) > 0.5 || row.meanFt > 1.2 || row.roughAfter > row.roughBefore + 0.05);
  writeFileSync(join(dir, "smooth-c3-report.json"), JSON.stringify({ rows, failed: failed.map((row) => row.id) }, null, 2));
  if (failed.length) {
    console.log("GATES", failed.map((row) => row.id).join(", "));
    process.exitCode = 1;
    return;
  }
  await writeObj(join(dir, "stage-3-smooth-c3.obj"), mergeMeshes(out));
  console.log("wrote stage-3-smooth-c3.obj");
}

void main();
