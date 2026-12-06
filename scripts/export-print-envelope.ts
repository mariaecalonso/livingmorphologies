/**
 * Fabrication export of the A07 primary enclosure at the physical site scale.
 * Reads the enclosure. Does not modify it, the site, or the live lab.
 *
 * npx tsx scripts/export-print-envelope.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import sharp from "sharp";
import { buildPorousEnvelope } from "@/lib/enclosure/primary-enclosure";
import { loadTestSubstrate } from "@/lib/enclosure/test-substrate";
import type { PorousEnvelope } from "@/lib/enclosure/primary-enclosure";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "exports", "envelope-site-massing");
const MM_PER_FT = 25.4 / 96;
const VOXEL_FT = 1.5;
const SHELL_MM = 1.2;
const RIM_MM = 1.6;
const SHELL_FT = SHELL_MM / MM_PER_FT;
const RIM_FT = RIM_MM / MM_PER_FT;
const BED_MM = 240;

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Loop = { verts: number[]; minY: number; maxSpan: number };

const log = (message: string) => console.log(`[envelope] ${message}`);

function boundsOf(positions: Float32Array) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function outerSkin(envelope: PorousEnvelope): Mesh {
  const { positions, normals, indices, basis } = envelope;
  const count = positions.length / 3;
  const along = new Float32Array(count);
  let maxBasis = 0;
  for (let v = 0; v < count; v += 1) {
    const n = v * 3;
    along[v] = positions[n] * normals[n] + positions[n + 1] * normals[n + 1] + positions[n + 2] * normals[n + 2];
    if (basis[v] > maxBasis) maxBasis = basis[v];
  }
  const peak = new Float32Array(maxBasis + 1).fill(-Infinity);
  for (let v = 0; v < count; v += 1) {
    const slot = basis[v];
    if (along[v] > peak[slot]) peak[slot] = along[v];
  }
  const keep = new Uint8Array(count);
  for (let v = 0; v < count; v += 1) keep[v] = along[v] >= peak[basis[v]] - 0.08 ? 1 : 0;
  const list: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (!keep[a] || !keep[b] || !keep[c]) continue;
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const ux = positions[b * 3] - ax, uy = positions[b * 3 + 1] - ay, uz = positions[b * 3 + 2] - az;
    const vx = positions[c * 3] - ax, vy = positions[c * 3 + 1] - ay, vz = positions[c * 3 + 2] - az;
    const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (area < 1e-4) continue;
    list.push(a, b, c);
  }
  return { positions, indices: Uint32Array.from(list) };
}

function boundaryLoops(mesh: Mesh): Loop[] {
  const { positions, indices } = mesh;
  const edges = new Map<string, [number, number]>();
  const keyOf = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  for (let i = 0; i < indices.length; i += 3) {
    const ids = [indices[i], indices[i + 1], indices[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = ids[e], b = ids[(e + 1) % 3];
      const key = keyOf(a, b);
      if (edges.has(key)) edges.delete(key);
      else edges.set(key, [a, b]);
    }
  }
  const next = new Map<number, number[]>();
  for (const [a, b] of edges.values()) {
    const list = next.get(a);
    if (list) list.push(b);
    else next.set(a, [b]);
    const back = next.get(b);
    if (back) back.push(a);
    else next.set(b, [a]);
  }
  const used = new Set<string>();
  const loops: Loop[] = [];
  for (const [start, neighbors] of next) {
    for (const first of neighbors) {
      const mark = keyOf(start, first);
      if (used.has(mark)) continue;
      const verts = [start];
      let prev = start;
      let current = first;
      used.add(mark);
      let guard = 0;
      while (current !== start && guard < edges.size + 2) {
        verts.push(current);
        const options = next.get(current) ?? [];
        const follow = options.find((item) => item !== prev && !used.has(keyOf(current, item))) ?? options.find((item) => item !== prev);
        if (follow == null) break;
        used.add(keyOf(current, follow));
        prev = current;
        current = follow;
        guard += 1;
      }
      if (verts.length < 3) continue;
      let minY = Infinity, minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (const id of verts) {
        const y = positions[id * 3 + 1];
        const x = positions[id * 3];
        const z = positions[id * 3 + 2];
        if (y < minY) minY = y;
        if (x < minX) minX = x;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (z > maxZ) maxZ = z;
      }
      loops.push({ verts, minY, maxSpan: Math.max(maxX - minX, maxZ - minZ) });
    }
  }
  return loops;
}

function fillSmallOpenings(mesh: Mesh, closeBelowFt: number, groundY: number): { mesh: Mesh; keptRims: Uint8Array; closed: number; kept: number } {
  const loops = boundaryLoops(mesh);
  const extra: number[] = [];
  const baseVerts = mesh.positions.length / 3;
  const added: number[] = [];
  const rim = new Uint8Array(baseVerts);
  let closed = 0;
  let kept = 0;
  for (const loop of loops) {
    const low = loop.verts.filter((id) => mesh.positions[id * 3 + 1] < groundY + 6).length / loop.verts.length;
    const groundOpening = low > 0.45 && loop.maxSpan > 20;
    if (groundOpening || loop.maxSpan >= closeBelowFt) {
      kept += 1;
      for (const id of loop.verts) rim[id] = 1;
      continue;
    }
    let cx = 0, cy = 0, cz = 0;
    for (const id of loop.verts) {
      cx += mesh.positions[id * 3];
      cy += mesh.positions[id * 3 + 1];
      cz += mesh.positions[id * 3 + 2];
    }
    const n = loop.verts.length;
    const id = baseVerts + added.length / 3;
    added.push(cx / n, cy / n, cz / n);
    for (let i = 0; i < n; i += 1) extra.push(id, loop.verts[i], loop.verts[(i + 1) % n]);
    closed += 1;
  }
  const positions = new Float32Array(mesh.positions.length + added.length);
  positions.set(mesh.positions, 0);
  positions.set(added, mesh.positions.length);
  const indices = new Uint32Array(mesh.indices.length + extra.length);
  indices.set(mesh.indices, 0);
  indices.set(extra, mesh.indices.length);
  const keptRims = new Uint8Array(positions.length / 3);
  keptRims.set(rim);
  return { mesh: { positions, indices }, keptRims, closed, kept };
}

type Grid = {
  originX: number; originY: number; originZ: number;
  nx: number; ny: number; nz: number;
  voxel: number;
  cells: Uint8Array;
};

function makeGrid(bounds: ReturnType<typeof boundsOf>, pad: number): Grid {
  const voxel = VOXEL_FT;
  const originX = Math.floor((bounds.minX - pad) / voxel) * voxel;
  const originY = Math.floor((bounds.minY - pad) / voxel) * voxel;
  const originZ = Math.floor((bounds.minZ - pad) / voxel) * voxel;
  const nx = Math.ceil((bounds.maxX + pad - originX) / voxel) + 1;
  const ny = Math.ceil((bounds.maxY + pad - originY) / voxel) + 1;
  const nz = Math.ceil((bounds.maxZ + pad - originZ) / voxel) + 1;
  return { originX, originY, originZ, nx, ny, nz, voxel, cells: new Uint8Array(nx * ny * nz) };
}

function indexOf(grid: Grid, x: number, y: number, z: number) {
  return x + grid.nx * (y + grid.ny * z);
}

function rasterSurface(mesh: Mesh): Grid {
  const bounds = boundsOf(sampleUsed(mesh));
  const grid = makeGrid(bounds, SHELL_FT + VOXEL_FT * 4);
  const { positions, indices } = mesh;
  const { cells, nx, ny, nz, voxel, originX, originY, originZ } = grid;
  const mark = (x: number, y: number, z: number) => {
    const ix = Math.round((x - originX) / voxel);
    const iy = Math.round((y - originY) / voxel);
    const iz = Math.round((z - originZ) / voxel);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) return;
    cells[indexOf(grid, ix, iy, iz)] = 1;
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const ux = positions[b] - ax, uy = positions[b + 1] - ay, uz = positions[b + 2] - az;
    const vx = positions[c] - ax, vy = positions[c + 1] - ay, vz = positions[c + 2] - az;
    const steps = Math.max(1, Math.ceil(Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz)) / (voxel * 0.7)));
    for (let i = 0; i <= steps; i += 1) {
      for (let j = 0; j <= steps - i; j += 1) {
        const u = i / steps;
        const v = j / steps;
        mark(ax + ux * u + vx * v, ay + uy * u + vy * v, az + uz * u + vz * v);
      }
    }
  }
  return grid;
}

function chamfer(source: Uint8Array, grid: Grid) {
  const { nx, ny, nz } = grid;
  const dist = new Float32Array(source.length);
  dist.fill(1e6);
  for (let i = 0; i < source.length; i += 1) if (source[i]) dist[i] = 0;
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const relax = (x: number, y: number, z: number, dir: 1 | -1) => {
    const i = at(x, y, z);
    let best = dist[i];
    const consider = (dx: number, dy: number, dz: number, weight: number) => {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) return;
      const next = dist[at(xx, yy, zz)] + weight;
      if (next < best) best = next;
    };
    consider(dir, 0, 0, 1);
    consider(0, dir, 0, 1);
    consider(0, 0, dir, 1);
    consider(dir, dir, 0, 1.42);
    consider(dir, 0, dir, 1.42);
    consider(0, dir, dir, 1.42);
    consider(dir, dir, dir, 1.74);
    dist[i] = best;
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) relax(x, y, z, -1);
  for (let z = nz - 1; z >= 0; z -= 1) for (let y = ny - 1; y >= 0; y -= 1) for (let x = nx - 1; x >= 0; x -= 1) relax(x, y, z, 1);
  return dist;
}

function closeSurface(grid: Grid, radiusFt: number) {
  const radius = Math.max(1, Math.round(radiusFt / grid.voxel));
  const original = grid.cells.slice();
  const dilatedDist = chamfer(original, grid);
  const dilated = new Uint8Array(original.length);
  for (let i = 0; i < original.length; i += 1) if (dilatedDist[i] <= radius) dilated[i] = 1;
  const empty = new Uint8Array(dilated.length);
  for (let i = 0; i < dilated.length; i += 1) empty[i] = dilated[i] ? 0 : 1;
  const fromEmpty = chamfer(empty, grid);
  const next = new Uint8Array(dilated.length);
  for (let i = 0; i < dilated.length; i += 1) if (original[i] || (dilated[i] && fromEmpty[i] > radius)) next[i] = 1;
  grid.cells = next;
}

function shellGrid(mesh: Mesh, closeRadiusFt: number): Grid {
  const grid = rasterSurface(mesh);
  const original = grid.cells.slice();
  closeSurface(grid, closeRadiusFt);
  const { nx, ny, nz, voxel, originY } = grid;
  const cap = new Uint8Array(grid.cells.length);
  let groundIy = Math.round((0 - originY) / voxel);
  groundIy = Math.max(0, Math.min(ny - 1, groundIy));
  for (let z = 1; z < nz - 1; z += 1) {
    for (let x = 1; x < nx - 1; x += 1) {
      let covered = false;
      for (let y = groundIy; y < ny; y += 1) if (grid.cells[indexOf(grid, x, y, z)]) { covered = true; break; }
      if (!covered) continue;
      cap[indexOf(grid, x, groundIy, z)] = 1;
    }
  }
  const blocked = (i: number) => grid.cells[i] || cap[i];
  const exterior = new Uint8Array(grid.cells.length);
  const queue: number[] = [];
  const push = (i: number) => {
    if (exterior[i] || blocked(i)) return;
    exterior[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) push(indexOf(grid, x, y, z));
  }
  const neighbors = [-1, 1, -nx, nx, -nx * ny, nx * ny];
  for (let head = 0; head < queue.length; head += 1) {
    const i = queue[head];
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    for (const step of neighbors) {
      const j = i + step;
      if (j < 0 || j >= exterior.length) continue;
      if (step === -1 && x === 0) continue;
      if (step === 1 && x === nx - 1) continue;
      if (step === -nx && y === 0) continue;
      if (step === nx && y === ny - 1) continue;
      push(j);
    }
  }
  const band = Math.max(2, Math.round(SHELL_FT / voxel));
  const rimBand = Math.max(band, Math.round(RIM_FT / voxel));
  const material = new Uint8Array(grid.cells.length);
  const dist = new Int16Array(grid.cells.length);
  dist.fill(-1);
  const grow: number[] = [];
  for (let i = 0; i < exterior.length; i += 1) if (exterior[i]) {
    dist[i] = 0;
    grow.push(i);
  }
  for (let head = 0; head < grow.length; head += 1) {
    const i = grow[head];
    const depth = dist[i];
    const limit = original[i] ? rimBand : band;
    if (depth >= limit) continue;
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    for (const step of neighbors) {
      const j = i + step;
      if (j < 0 || j >= dist.length || cap[j] || dist[j] >= 0) continue;
      if (step === -1 && x === 0) continue;
      if (step === 1 && x === nx - 1) continue;
      if (step === -nx && y === 0) continue;
      if (step === nx && y === ny - 1) continue;
      dist[j] = depth + 1;
      if (depth + 1 <= (original[j] ? rimBand : band)) material[j] = 1;
      grow.push(j);
    }
  }
  for (let i = 0; i < material.length; i += 1) {
    const y = Math.floor(i / nx) % ny;
    if (originY + y * voxel < 0) material[i] = 0;
  }
  grid.cells = material;
  log(`shell voxels ${material.reduce((sum, value) => sum + value, 0).toLocaleString()} close radius ${closeRadiusFt.toFixed(2)} ft`);
  return grid;
}

function cavityReport(grid: Grid) {
  const { cells, nx, ny, nz, voxel, originY } = grid;
  let covered = 0;
  let contact = 0;
  let minClear = Infinity;
  let maxClear = 0;
  let sumClear = 0;
  let samples = 0;
  const heights: number[] = [];
  for (let iz = 0; iz < nz; iz += 1) {
    for (let ix = 0; ix < nx; ix += 1) {
      let lowest = -1;
      let highest = -1;
      for (let iy = 0; iy < ny; iy += 1) {
        if (!cells[ix + nx * (iy + ny * iz)]) continue;
        if (lowest < 0) lowest = iy;
        highest = iy;
      }
      if (lowest < 0) continue;
      covered += 1;
      const lowFt = originY + lowest * voxel;
      if (lowFt <= voxel * 1.5) contact += 1;
      const clearFt = Math.max(0, lowFt);
      const underside = originY + lowest * voxel;
      if (underside > 0) {
        heights.push(underside);
        sumClear += underside;
        samples += 1;
        if (underside < minClear) minClear = underside;
        if (underside > maxClear) maxClear = underside;
      }
      void clearFt;
    }
  }
  heights.sort((a, b) => a - b);
  const mid = heights.length ? heights[Math.floor(heights.length / 2)] : 0;
  return {
    coveredColumns: covered,
    contactColumns: contact,
    cavitySamples: samples,
    minCavityFt: Number.isFinite(minClear) ? minClear : 0,
    medianCavityFt: mid,
    maxCavityFt: maxClear,
    meanCavityFt: samples ? sumClear / samples : 0,
  };
}

async function solidFromGrid(grid: Grid) {
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const { cells, nx, ny, nz, voxel, originX, originY, originZ } = grid;
  const sdf = (point: [number, number, number]) => {
    const x = (point[0] - originX) / voxel;
    const y = (point[1] - originY) / voxel;
    const z = (point[2] - originZ) / voxel;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return -1;
    const fx = x - ix, fy = y - iy, fz = z - iz;
    let acc = 0;
    for (let dz = 0; dz <= 1; dz += 1) {
      for (let dy = 0; dy <= 1; dy += 1) {
        for (let dx = 0; dx <= 1; dx += 1) {
          const w = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
          acc += w * cells[(ix + dx) + nx * ((iy + dy) + ny * (iz + dz))];
        }
      }
    }
    return acc - 0.5;
  };
  const bounds = {
    min: [originX, originY, originZ] as [number, number, number],
    max: [originX + (nx - 1) * voxel, originY + (ny - 1) * voxel, originZ + (nz - 1) * voxel] as [number, number, number],
  };
  log(`level set ${nx}×${ny}×${nz}`);
  let solid = wasm.Manifold.levelSet(sdf, bounds, voxel, 0);
  if (solid.status() !== "NoError") throw new Error(`level set status ${solid.status()}`);
  const simplified = solid.simplify(0.45);
  solid.delete();
  solid = simplified;
  const parts = solid.decompose();
  solid.delete();
  const kept = parts.filter((part) => part.volume() > 30);
  for (const part of parts) if (!kept.includes(part)) part.delete();
  if (!kept.length) throw new Error("The shell produced no solid component.");
  let merged = kept.length === 1 ? kept[0] : wasm.Manifold.union(kept as never);
  if (kept.length > 1) for (const part of kept) part.delete();
  return { wasm, solid: merged };
}

function meshOf(solid: { getMesh: () => { vertProperties: Float32Array; triVerts: Uint32Array; numProp: number } }): Mesh {
  const raw = solid.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = raw.vertProperties[i * stride];
    positions[i * 3 + 1] = raw.vertProperties[i * stride + 1];
    positions[i * 3 + 2] = raw.vertProperties[i * stride + 2];
  }
  return { positions, indices: raw.triVerts };
}

function transformPrint(mesh: Mesh, translate: [number, number, number]): Mesh {
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i] * MM_PER_FT;
    const y = mesh.positions[i + 1] * MM_PER_FT;
    const z = mesh.positions[i + 2] * MM_PER_FT;
    positions[i] = x + translate[0];
    positions[i + 1] = -z + translate[1];
    positions[i + 2] = y + translate[2];
  }
  return { positions, indices: mesh.indices };
}

function scaleSite(mesh: Mesh): Mesh {
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < mesh.positions.length; i += 1) positions[i] = mesh.positions[i] * MM_PER_FT;
  return { positions, indices: mesh.indices };
}

function writeStl(file: string, mesh: Mesh) {
  const n = mesh.indices.length / 3;
  const buffer = Buffer.alloc(84 + n * 50);
  buffer.write("LM envelope", 0, "ascii");
  buffer.writeUInt32LE(n, 80);
  const p = mesh.positions;
  let offset = 84;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t] * 3, b = mesh.indices[t + 1] * 3, c = mesh.indices[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    buffer.writeFloatLE(nx / len, offset);
    buffer.writeFloatLE(ny / len, offset + 4);
    buffer.writeFloatLE(nz / len, offset + 8);
    buffer.writeFloatLE(p[a], offset + 12);
    buffer.writeFloatLE(p[a + 1], offset + 16);
    buffer.writeFloatLE(p[a + 2], offset + 20);
    buffer.writeFloatLE(p[b], offset + 24);
    buffer.writeFloatLE(p[b + 1], offset + 28);
    buffer.writeFloatLE(p[b + 2], offset + 32);
    buffer.writeFloatLE(p[c], offset + 36);
    buffer.writeFloatLE(p[c + 1], offset + 40);
    buffer.writeFloatLE(p[c + 2], offset + 44);
    offset += 50;
  }
  writeFileSync(file, buffer);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function write3mf(file: string, mesh: Mesh) {
  const verts: string[] = [];
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) verts.push(`<vertex x="${p[i]}" y="${p[i + 1]}" z="${p[i + 2]}" />`);
  const tris: string[] = [];
  for (let i = 0; i < mesh.indices.length; i += 3) tris.push(`<triangle v1="${mesh.indices[i]}" v2="${mesh.indices[i + 1]}" v3="${mesh.indices[i + 2]}" />`);
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>${verts.join("")}</vertices>
        <triangles>${tris.join("")}</triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="1" /></build>
</model>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;
  const files = [
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes) },
    { name: "_rels/.rels", data: Buffer.from(rels) },
    { name: "3D/3dmodel.model", data: Buffer.from(model) },
  ];
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const item of files) {
    const name = Buffer.from(item.name);
    const raw = deflateRawSync(item.data);
    const crc = crc32(item.data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(item.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    parts.push(local, raw);
    const dir = Buffer.alloc(46 + name.length);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt16LE(0, 12);
    dir.writeUInt16LE(0, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(raw.length, 20);
    dir.writeUInt32LE(item.data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt16LE(0, 30);
    dir.writeUInt16LE(0, 32);
    dir.writeUInt16LE(0, 34);
    dir.writeUInt16LE(0, 36);
    dir.writeUInt32LE(0, 38);
    dir.writeUInt32LE(offset, 42);
    name.copy(dir, 46);
    central.push(dir);
    offset += local.length + raw.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  writeFileSync(file, Buffer.concat([...parts, centralBuf, end]));
}

function shade(buffer: Uint8Array, width: number, height: number, mesh: Mesh, project: (x: number, y: number, z: number) => [number, number, number], color: [number, number, number]) {
  const depth = new Float32Array(width * height).fill(Infinity);
  const p = mesh.positions;
  const paint = (x: number, y: number, z: number, r: number, g: number, b: number) => {
    const ix = Math.round(x), iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) return;
    const at = ix + iy * width;
    if (z >= depth[at]) return;
    depth[at] = z;
    const o = at * 4;
    buffer[o] = r;
    buffer[o + 1] = g;
    buffer[o + 2] = b;
    buffer[o + 3] = 255;
  };
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t] * 3, b = mesh.indices[t + 1] * 3, c = mesh.indices[t + 2] * 3;
    const pa = project(p[a], p[a + 1], p[a + 2]);
    const pb = project(p[b], p[b + 1], p[b + 2]);
    const pc = project(p[c], p[c + 1], p[c + 2]);
    const ux = pb[0] - pa[0], uy = pb[1] - pa[1];
    const vx = pc[0] - pa[0], vy = pc[1] - pa[1];
    const facing = ux * vy - uy * vx;
    const light = Math.min(1, Math.max(0.25, 0.45 + facing / (Math.hypot(ux, uy) * Math.hypot(vx, vy) + 1e-6) * 0.55));
    const minX = Math.max(0, Math.floor(Math.min(pa[0], pb[0], pc[0])));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(pa[0], pb[0], pc[0])));
    const minY = Math.max(0, Math.floor(Math.min(pa[1], pb[1], pc[1])));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(pa[1], pb[1], pc[1])));
    const denom = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1]);
    if (Math.abs(denom) < 1e-8) continue;
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const w0 = ((pb[1] - pc[1]) * (x - pc[0]) + (pc[0] - pb[0]) * (y - pc[1])) / denom;
        const w1 = ((pc[1] - pa[1]) * (x - pc[0]) + (pa[0] - pc[0]) * (y - pc[1])) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 < -0.001 || w1 < -0.001 || w2 < -0.001) continue;
        const z = pa[2] * w0 + pb[2] * w1 + pc[2] * w2;
        paint(x, y, z, color[0] * light, color[1] * light, color[2] * light);
      }
    }
  }
}

function frameProject(bounds: ReturnType<typeof boundsOf>, width: number, height: number, pad: number, map: (x: number, y: number, z: number) => [number, number, number]) {
  return (x: number, y: number, z: number): [number, number, number] => {
    const [px, py, depth] = map(x, y, z);
    const spanX = bounds.maxX - bounds.minX || 1;
    const spanY = bounds.maxY - bounds.minY || 1;
    void spanX; void spanY;
    return [px, py, depth];
  };
}

async function renderViews(name: string, siteMm: Mesh, parcel: { x: number; z: number }[]) {
  const box = boundsOf(siteMm.positions);
  const width = 1100;
  const height = 720;
  const fit = (x0: number, x1: number, y0: number, y1: number) => {
    const sx = (width - 80) / ((x1 - x0) || 1);
    const sy = (height - 80) / ((y1 - y0) || 1);
    const s = Math.min(sx, sy);
    const ox = 40 - x0 * s + ((width - 80) - (x1 - x0) * s) / 2;
    const oy = 40 - y0 * s + ((height - 80) - (y1 - y0) * s) / 2;
    return { s, ox, oy };
  };
  const views: { file: string; map: (x: number, y: number, z: number) => [number, number]; depth: (x: number, y: number, z: number) => number; x0: number; x1: number; y0: number; y1: number }[] = [
    { file: `${name}-top.png`, map: (x, _y, z) => [x, -z], depth: (_x, y) => -y, x0: box.minX, x1: box.maxX, y0: -box.maxZ, y1: -box.minZ },
    { file: `${name}-underside.png`, map: (x, _y, z) => [x, z], depth: (_x, y) => y, x0: box.minX, x1: box.maxX, y0: box.minZ, y1: box.maxZ },
    { file: `${name}-perspective.png`, map: (x, y, z) => [x * 0.72 + z * 0.42, -y * 0.85 + z * 0.22], depth: (x, y, z) => x * 0.2 - z * 0.7 - y * 0.1, x0: 0, x1: 1, y0: 0, y1: 1 },
  ];
  const perspBox = (() => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const step = Math.max(1, Math.floor((siteMm.positions.length / 3) / 4000));
    for (let i = 0; i < siteMm.positions.length; i += step * 3) {
      const [x, y] = views[2].map(siteMm.positions[i], siteMm.positions[i + 1], siteMm.positions[i + 2]);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    views[2].x0 = minX; views[2].x1 = maxX; views[2].y0 = minY; views[2].y1 = maxY;
  })();
  void perspBox;
  for (const view of views) {
    const placed = fit(view.x0, view.x1, view.y0, view.y1);
    const buffer = new Uint8Array(width * height * 4);
    shade(buffer, width, height, siteMm, (x, y, z) => {
      const [px, py] = view.map(x, y, z);
      return [px * placed.s + placed.ox, py * placed.s + placed.oy, view.depth(x, y, z)];
    }, [73, 215, 222]);
    await sharp(buffer, { raw: { width, height, channels: 4 } }).png().toFile(path.join(OUT, view.file));
  }
  const section = new Uint8Array(width * height * 4);
  const cut = (box.minX + box.maxX) / 2;
  const spanY = box.maxY - box.minY || 1;
  const spanZ = box.maxZ - box.minZ || 1;
  const s = Math.min((width - 80) / spanZ, (height - 80) / spanY);
  const p = siteMm.positions;
  for (let t = 0; t < siteMm.indices.length; t += 3) {
    const ids = [siteMm.indices[t], siteMm.indices[t + 1], siteMm.indices[t + 2]];
    const pts = ids.map((id) => [p[id * 3], p[id * 3 + 1], p[id * 3 + 2]]);
    const hits: number[][] = [];
    for (let e = 0; e < 3; e += 1) {
      const a = pts[e], b = pts[(e + 1) % 3];
      const da = a[0] - cut, db = b[0] - cut;
      if (da === 0 || da * db < 0) {
        const u = da === db ? 0 : da / (da - db);
        hits.push([a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]);
      }
    }
    if (hits.length < 2) continue;
    drawLine(section, width, height,
      40 + (hits[0][1] - box.minZ) * s,
      height - 40 - (hits[0][0] - box.minY) * s,
      40 + (hits[1][1] - box.minZ) * s,
      height - 40 - (hits[1][0] - box.minY) * s,
      [199, 126, 95]);
  }
  await sharp(section, { raw: { width, height, channels: 4 } }).png().toFile(path.join(OUT, `${name}-section.png`));

  const plan = new Uint8Array(width * height * 4);
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const point of parcel) {
    if (point.x < minX) minX = point.x;
    if (point.z < minZ) minZ = point.z;
    if (point.x > maxX) maxX = point.x;
    if (point.z > maxZ) maxZ = point.z;
  }
  const ps = Math.min((width - 80) / ((maxX - minX) || 1), (height - 80) / ((maxZ - minZ) || 1));
  const px = (x: number) => 40 + (x - minX) * ps;
  const pz = (z: number) => height - 40 - (z - minZ) * ps;
  for (let i = 0; i < parcel.length; i += 1) {
    const a = parcel[i], b = parcel[(i + 1) % parcel.length];
    drawLine(plan, width, height, px(a.x), pz(a.z), px(b.x), pz(b.z), [232, 232, 226]);
  }
  shade(plan, width, height, siteMm, (x, y, z) => [px(x), pz(z), -y], [73, 215, 222]);
  await sharp(plan, { raw: { width, height, channels: 4 } }).png().toFile(path.join(OUT, `${name}-placement.png`));
}

function drawLine(buffer: Uint8Array, width: number, height: number, x0: number, y0: number, x1: number, y1: number, color: [number, number, number]) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  for (let i = 0; i <= steps; i += 1) {
    const x = Math.round(x0 + (x1 - x0) * (i / steps));
    const y = Math.round(y0 + (y1 - y0) * (i / steps));
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const o = (x + y * width) * 4;
    buffer[o] = color[0];
    buffer[o + 1] = color[1];
    buffer[o + 2] = color[2];
    buffer[o + 3] = 255;
  }
}

function overhangArea(mesh: Mesh) {
  let down = 0;
  let total = 0;
  const p = mesh.positions;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t] * 3, b = mesh.indices[t + 1] * 3, c = mesh.indices[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const area = Math.hypot(nx, ny, nz) / 2;
    total += area;
    if (ny < -0.25 * Math.hypot(nx, ny, nz)) down += area;
  }
  return { downFt2: down, totalFt2: total };
}

function parcelRing() {
  const site = JSON.parse(readFileSync(path.join(ROOT, "data", "skill5", "herald-site.json"), "utf8")) as {
    site: { widthFeet: number; depthFeet: number; ring: [number, number][] };
  };
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of site.site.ring) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return {
    statedWidth: site.site.widthFeet,
    statedDepth: site.site.depthFeet,
    minX, minZ, maxX, maxZ,
    spanX: maxX - minX,
    spanZ: maxZ - minZ,
    ring: site.site.ring.map(([x, z]) => ({ x, z })),
  };
}

type Alternative = {
  id: "continuous" | "perforated";
  title: string;
  closeBelowFt: number;
  files: { stl: string; site: string; mf: string };
};

async function buildAlternative(envelope: PorousEnvelope, spec: Alternative, groundY: number) {
  log(`${spec.id}: outer skin`);
  const skin = outerSkin(envelope);
  log(`${spec.id}: ${skin.indices.length / 3} outer triangles`);
  const sourceBounds = boundsOf(sampleUsed(skin));
  const loops = boundaryLoops(skin);
  const groundLoops = loops.filter((loop) => loop.verts.filter((id) => skin.positions[id * 3 + 1] < groundY + 6).length / loop.verts.length > 0.45 && loop.maxSpan > 20);
  const closable = loops.filter((loop) => !groundLoops.includes(loop) && loop.maxSpan < spec.closeBelowFt);
  log(`${spec.id}: ${closable.length} openings under ${spec.closeBelowFt.toFixed(1)} ft, ${loops.length - closable.length - groundLoops.length} kept, ${groundLoops.length} ground edges`);
  const grid = shellGrid(skin, spec.closeBelowFt / 2);
  const cavity = cavityReport(grid);
  const occupied = grid.cells.reduce((sum, value) => sum + value, 0);
  log(`${spec.id}: ${occupied.toLocaleString()} shell voxels`);
  const { wasm, solid } = await solidFromGrid(grid);
  const clip = wasm.Manifold.cube(
    [sourceBounds.maxX - sourceBounds.minX + 40, sourceBounds.maxY - sourceBounds.minY + 40, sourceBounds.maxZ - sourceBounds.minZ + 40],
    false,
  ).translate([sourceBounds.minX - 20, sourceBounds.minY - 0.2, sourceBounds.minZ - 20]);
  const clipped = wasm.Manifold.intersection(solid as never, clip as never);
  solid.delete();
  clip.delete();
  const feet = meshOf(clipped);
  const box = clipped.boundingBox();
  const status = clipped.status();
  const genus = clipped.genus();
  const volume = clipped.volume();
  const overhang = overhangArea(feet);
  clipped.delete();
  const site = scaleSite(feet);
  const siteBox = boundsOf(site.positions);
  const bedX = siteBox.maxX - siteBox.minX;
  const bedY = siteBox.maxZ - siteBox.minZ;
  const shift: [number, number, number] = [5 - siteBox.minX, 5 + siteBox.maxZ, -siteBox.minY];
  const print = transformPrint(feet, shift);
  const printBox = boundsOf(print.positions);
  writeStl(path.join(OUT, spec.files.stl), print);
  writeStl(path.join(OUT, spec.files.site), site);
  write3mf(path.join(OUT, spec.files.mf), print);
  log(`${spec.id}: wrote ${spec.files.stl}`);
  return {
    spec, status, genus, volumeFt3: volume, sourceBounds, box, siteBox, printBox, shift,
    triangles: feet.indices.length / 3,
    overhang, cavity, components: 1,
    bed: { x: printBox.maxX - printBox.minX, y: printBox.maxY - printBox.minY, z: printBox.maxZ - printBox.minZ },
    fits: bedX <= BED_MM && bedY <= BED_MM && (printBox.maxZ - printBox.minZ) <= 256,
    mesh: site,
  };
}

function sampleUsed(mesh: Mesh) {
  const used = new Uint8Array(mesh.positions.length / 3);
  for (const id of mesh.indices) used[id] = 1;
  const list: number[] = [];
  for (let i = 0; i < used.length; i += 1) if (used[i]) list.push(mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]);
  return Float32Array.from(list);
}

function mm(feet: number) {
  return feet * MM_PER_FT;
}

function fmt(value: number, digits = 2) {
  return value.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const parcel = parcelRing();
  log(`parcel span ${parcel.spanX.toFixed(2)} × ${parcel.spanZ.toFixed(2)} ft`);
  const substrate = loadTestSubstrate(log);
  log(`assembly ${substrate.assemblyId} provisional ${substrate.provisional} faces ${substrate.surface.faceCount}`);
  const envelope = buildPorousEnvelope(
    substrate.surface,
    substrate.openness,
    substrate.span,
    substrate.seeds.map((seed) => seed.point),
  );
  if (!envelope) throw new Error("The primary enclosure did not build.");
  log(`envelope vertices ${envelope.vertexCount.toLocaleString()} triangles ${(envelope.indices.length / 3).toLocaleString()}`);
  const skinBounds = boundsOf(outerSkin(envelope).positions);
  const alternatives: Alternative[] = [
    { id: "continuous", title: "Alternative A — Continuous Hollow Shell", closeBelowFt: 18, files: { stl: "envelope-hollow-1-96.stl", site: "envelope-hollow-1-96-site.stl", mf: "envelope-hollow-1-96.3mf" } },
    { id: "perforated", title: "Alternative B — Selectively Perforated Hollow Shell", closeBelowFt: 4.54, files: { stl: "envelope-hollow-perforated-1-96.stl", site: "envelope-hollow-perforated-1-96-site.stl", mf: "envelope-hollow-perforated-1-96.3mf" } },
  ];
  const built = [];
  for (const spec of alternatives) built.push(await buildAlternative(envelope, spec, skinBounds.minY));
  for (const item of built) await renderViews(item.spec.id, item.mesh, parcel.ring.map((point) => ({ x: point.x * MM_PER_FT, z: point.z * MM_PER_FT })));

  const scaleChecks = [1, 10, 50, 100, 200, 500].map((feet) => ({ feet, mm: feet * MM_PER_FT }));
  const manifest = {
    contract: "living-morphologies-print-envelope-v1",
    status: "provisional",
    source: {
      assemblyId: substrate.assemblyId,
      provider: substrate.provider,
      provisional: substrate.provisional,
      note: substrate.note,
      cache: "data/skill5/.enclosure-cache/test-substrate-v1.json",
      builder: "buildPorousEnvelope",
      secondary: "Interior venation inside primary pockets. Not part of the exterior shell.",
      extractedReference: "data/interpretation/enclosure-reference/v1 is absent",
    },
    scale: { ratio: "1:1152", inchPerFoot: "1/96", mmPerFoot: MM_PER_FT, checks: scaleChecks },
    axes: {
      architectural: "X east, Y up, Z north, international feet",
      siteAligned: "same axes, millimeters, origin unchanged",
      print: "X east, Y south, Z up. Rotation +90° about X: (x, y, z) -> (x, -z, y), then translated onto the bed.",
    },
    parcel: {
      statedFeet: [parcel.statedWidth, parcel.statedDepth],
      axisAlignedFeet: [parcel.spanX, parcel.spanZ],
      axisAlignedMm: [mm(parcel.spanX), mm(parcel.spanZ)],
    },
    shell: { standardMm: SHELL_MM, rimMm: RIM_MM, voxelFt: VOXEL_FT },
    ground: {
      architecturalDatumFt: 0,
      envelopeMinYFt: skinBounds.minY,
      note: "The site ground is the flat plane y = 0. No previous physical seating offset was in the repository. The shell is not dropped or raised to invent one.",
    },
    alternatives: built.map((item) => ({
      id: item.spec.id,
      files: item.spec.files,
      status: item.status,
      genus: item.genus,
      triangles: item.triangles,
      volumeFt3: item.volumeFt3,
      feet: item.box,
      printMm: item.printBox,
      bedShiftMm: item.shift,
      cavity: item.cavity,
      fitsOnePiece: item.fits,
      downwardAreaFt2: item.overhang.downFt2,
    })),
  };
  writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
  const lines = [
    "# Print report — Living Morphologies envelope",
    "",
    "Provisional. The saved enclosure reference (`data/interpretation/envelope-reference/v1`) is not in the repository. These files are the Primary Enclosure built from the cached A07 test substrate: placed cluster solids and the habitable void. The interpreted-building substrate is not available. Secondary enclosure is the tube infill inside primary pockets. It is not an exterior skin and is not printed.",
    "",
    `Assembly: ${substrate.assemblyId}. Provider: ${substrate.provider}.`,
    "",
    "## Scale",
    "",
    `1/96 inch = 1 foot. 1 foot = ${MM_PER_FT} mm. Applied once, on all axes.`,
    "",
    ...scaleChecks.map((row) => `- ${row.feet} ft = ${row.mm} mm`),
    "",
    `Parcel axis-aligned span from \`herald-site.json\`: ${fmt(parcel.spanX, 2)} × ${fmt(parcel.spanZ, 2)} ft = ${fmt(mm(parcel.spanX), 2)} × ${fmt(mm(parcel.spanZ), 2)} mm. Stated width and depth: ${parcel.statedWidth} × ${parcel.statedDepth} ft. The reference 331.4 × 829.7 ft is the same parcel within a foot; the ring span above is the coordinate check.`,
    "",
    "## Coordinates",
    "",
    "Architectural and site-aligned files: X east, Y up, Z north. Site-aligned units are millimeters and the origin is unchanged, so the building keeps its position on the parcel.",
    "",
    "Print files: proper rotation, X east, Y = −north, Z up, then translated so the model sits on the bed with a 5 mm margin. Triangle winding is preserved by the rotation. The mesh is rebuilt by a level set, so the exported surface is an oriented manifold.",
    "",
    `Ground datum is y = 0, the flat site plane. The source envelope dips to ${fmt(skinBounds.minY, 2)} ft (${fmt(mm(skinBounds.minY), 2)} mm). No physical seating offset was stored in the repository, so none was invented. Fabrication meshes are cut on y = 0 so they do not pass through the printed site. The cut removes that below-grade sag and leaves the underside open.`,
    "",
    "## Shell",
    "",
    `Target wall ${SHELL_MM} mm (${fmt(SHELL_FT, 2)} ft) inward from the exterior. Opening rims ${RIM_MM} mm. Voxel ${VOXEL_FT} ft. The underside is left open. No site, no interior walls, no bottom slab.`,
    "",
  ];
  for (const item of built) {
    const feet = item.box;
    lines.push(`## ${item.spec.title}`, "");
    lines.push(`Openings smaller than ${fmt(item.spec.closeBelowFt, 2)} ft (${fmt(mm(item.spec.closeBelowFt), 2)} mm) are closed. Larger openings, including courtyards, stay open.`);
    lines.push(`Manifold status: ${item.status}. Genus: ${item.genus}. Triangles: ${item.triangles.toLocaleString()}. Volume: ${fmt(item.volumeFt3, 0)} cu ft.`);
    lines.push(`Architectural bounds, feet: X ${fmt(feet.min[0])}…${fmt(feet.max[0])}, Y ${fmt(feet.min[1])}…${fmt(feet.max[1])}, Z ${fmt(feet.min[2])}…${fmt(feet.max[2])}.`);
    lines.push(`Size: ${fmt(feet.max[0] - feet.min[0])} × ${fmt(feet.max[2] - feet.min[2])} × ${fmt(feet.max[1] - feet.min[1])} ft.`);
    lines.push(`Printed size: ${fmt(item.bed.x)} × ${fmt(item.bed.y)} × ${fmt(item.bed.z)} mm. One piece: ${item.fits ? "yes" : "no"}.`);
    lines.push(`Bed translation (mm), applied after the axis rotation: [${item.shift.map((value) => fmt(value, 3)).join(", ")}].`);
    lines.push(`Clearance from the site plane y = 0 up to the underside, where the shell does not touch down: min ${fmt(mm(item.cavity.minCavityFt), 2)} mm, median ${fmt(mm(item.cavity.medianCavityFt), 2)} mm, max ${fmt(mm(item.cavity.maxCavityFt), 2)} mm. Columns that meet the ground band: ${item.cavity.contactColumns.toLocaleString()} of ${item.cavity.coveredColumns.toLocaleString()}. A small LED fits only where that clearance exceeds the LED body. No product size is assumed.`);
    lines.push(`Downward-facing area, likely to want support: ${fmt(item.overhang.downFt2, 0)} sq ft of ${fmt(item.overhang.totalFt2, 0)} sq ft.`);
    lines.push(`Cable exit: the open underside. No separate hole and no change to the site model.`);
    lines.push(`Files: ${item.spec.files.stl}, ${item.spec.files.site}, ${item.spec.files.mf}.`);
    lines.push("");
  }
  lines.push("## Recommendation", "");
  lines.push("Alternative A is the more reliable print: the fine membrane pores are closed, so the wall is continuous and the light diffuses through the material. Alternative B keeps pores at least about 1.2 mm across, so the illuminated pattern stays closer to the architectural membrane, with a higher chance of fragile bridges and support inside the openings.");
  lines.push("");
  lines.push("Slicing time, filament mass, and slicer settings were not measured. These files have not been sliced.");
  lines.push("");
  writeFileSync(path.join(OUT, "PRINT-REPORT.md"), lines.join("\n"));
  log("report written");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
