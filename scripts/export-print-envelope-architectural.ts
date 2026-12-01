/**
 * Architectural massing shell. Fills the Primary Enclosure, keeps its large
 * openings, then smooths that solid and hollows it. Does not modify Enclosure
 * or the earlier exports.
 *
 * npx tsx scripts/export-print-envelope-architectural.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import sharp from "sharp";
import { buildPorousEnvelope } from "@/lib/enclosure/primary-enclosure";
import { prepareDisplayedEnclosureQuick, polishDisplayedEnclosure, writeShellNormals } from "@/lib/enclosure/display-shell";
import { NETWORK_THICKNESS_FT, seatNetworkMembraneThickness, solidifyDualMembrane } from "@/lib/enclosure/solidify-membrane";
import { loadTestSubstrate } from "@/lib/enclosure/test-substrate";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "exports", "envelope-site-massing");
const MM_PER_FT = 25.4 / 96;
const VOXEL = 3;
const CLOSE_FT = 12;
const SIGMA_FT = 6;
const SHELL_MM = 1.2;
const SHELL_FT = SHELL_MM / MM_PER_FT;

type Mesh = { positions: Float32Array; indices: Uint32Array };

const log = (message: string) => console.log(`[architectural] ${message}`);

function outerSkin(envelope: { positions: Float32Array; indices: Uint32Array }): Mesh {
  return { positions: envelope.positions, indices: envelope.indices };
}

function usedBounds(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const seen = new Uint8Array(mesh.positions.length / 3);
  for (const id of mesh.indices) seen[id] = 1;
  for (let i = 0; i < seen.length; i += 1) {
    if (!seen[i]) continue;
    const x = mesh.positions[i * 3], y = mesh.positions[i * 3 + 1], z = mesh.positions[i * 3 + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

type Grid = { nx: number; ny: number; nz: number; originX: number; originY: number; originZ: number; cells: Float32Array };

function makeGrid(bounds: ReturnType<typeof usedBounds>, pad: number): Grid {
  const originX = Math.floor((bounds.minX - pad) / VOXEL) * VOXEL;
  const originY = Math.floor((Math.min(0, bounds.minY) - pad) / VOXEL) * VOXEL;
  const originZ = Math.floor((bounds.minZ - pad) / VOXEL) * VOXEL;
  const nx = Math.ceil((bounds.maxX + pad - originX) / VOXEL) + 1;
  const ny = Math.ceil((bounds.maxY + pad - originY) / VOXEL) + 1;
  const nz = Math.ceil((bounds.maxZ + pad - originZ) / VOXEL) + 1;
  return { nx, ny, nz, originX, originY, originZ, cells: new Float32Array(nx * ny * nz) };
}

const at = (grid: Grid, x: number, y: number, z: number) => x + grid.nx * (y + grid.ny * z);

function raster(mesh: Mesh, grid: Grid) {
  const { positions, indices } = mesh;
  const { nx, ny, nz, originX, originY, originZ } = grid;
  const mark = (x: number, y: number, z: number) => {
    const ix = Math.round((x - originX) / VOXEL);
    const iy = Math.round((y - originY) / VOXEL);
    const iz = Math.round((z - originZ) / VOXEL);
    if (ix < 1 || iy < 1 || iz < 1 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return;
    grid.cells[at(grid, ix, iy, iz)] = 1;
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const ux = positions[b] - ax, uy = positions[b + 1] - ay, uz = positions[b + 2] - az;
    const vx = positions[c] - ax, vy = positions[c + 1] - ay, vz = positions[c + 2] - az;
    const steps = Math.max(1, Math.ceil(Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz)) / (VOXEL * 0.7)));
    for (let i = 0; i <= steps; i += 1) for (let j = 0; j <= steps - i; j += 1) {
      const u = i / steps, v = j / steps;
      mark(ax + ux * u + vx * v, ay + uy * u + vy * v, az + uz * u + vz * v);
    }
  }
}

function chamfer(source: Float32Array, grid: Grid) {
  const { nx, ny, nz } = grid;
  const dist = new Float32Array(source.length);
  dist.fill(1e6);
  for (let i = 0; i < source.length; i += 1) if (source[i] > 0.5) dist[i] = 0;
  const relax = (x: number, y: number, z: number, dir: 1 | -1) => {
    const i = at(grid, x, y, z);
    let best = dist[i];
    const consider = (dx: number, dy: number, dz: number, weight: number) => {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) return;
      const next = dist[at(grid, xx, yy, zz)] + weight;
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
  const radius = Math.max(1, Math.round(radiusFt / VOXEL));
  const dilatedDist = chamfer(grid.cells, grid);
  const dilated = new Float32Array(grid.cells.length);
  for (let i = 0; i < dilated.length; i += 1) if (dilatedDist[i] <= radius) dilated[i] = 1;
  const empty = new Float32Array(dilated.length);
  for (let i = 0; i < dilated.length; i += 1) empty[i] = dilated[i] ? 0 : 1;
  const fromEmpty = chamfer(empty, grid);
  const next = new Float32Array(dilated.length);
  for (let i = 0; i < dilated.length; i += 1) if (grid.cells[i] > 0.5 || (dilated[i] && fromEmpty[i] > radius)) next[i] = 1;
  grid.cells = next;
}

function solidMask(grid: Grid) {
  const { nx, ny, nz, originY } = grid;
  const groundIy = Math.max(0, Math.min(ny - 1, Math.round((0 - originY) / VOXEL)));
  const solid = new Float32Array(grid.cells.length);
  for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
    let top = -1;
    for (let y = ny - 2; y >= groundIy; y -= 1) {
      if (grid.cells[at(grid, x, y, z)] > 0.5) { top = y; break; }
    }
    if (top < 0) continue;
    for (let y = groundIy; y <= top; y += 1) {
      if (originY + y * VOXEL < 0) continue;
      solid[at(grid, x, y, z)] = 1;
    }
  }
  grid.cells = solid;
}

function insidePoly(poly: number[][], u: number, v: number) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > v) !== (b[1] > v) && u < ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

function carveOpenings(grid: Grid, mesh: Mesh) {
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
    (next.get(a) ?? next.set(a, []).get(a)!).push(b);
    (next.get(b) ?? next.set(b, []).get(b)!).push(a);
  }
  const used = new Set<string>();
  const loops: { verts: number[]; span: number }[] = [];
  for (const [start, neighbors] of next) {
    for (const first of neighbors) {
      const mark = keyOf(start, first);
      if (used.has(mark)) continue;
      const verts = [start];
      let prev = start;
      let current = first;
      used.add(mark);
      let guard = 0;
      while (current !== start && guard < 20000) {
        verts.push(current);
        const options = next.get(current) ?? [];
        const follow = options.find((item) => item !== prev && !used.has(keyOf(current, item))) ?? options.find((item) => item !== prev);
        if (follow == null) break;
        used.add(keyOf(current, follow));
        prev = current;
        current = follow;
        guard += 1;
      }
      if (verts.length < 12) continue;
      let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity, low = 0;
      for (const id of verts) {
        const x = positions[id * 3], y = positions[id * 3 + 1], z = positions[id * 3 + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        if (y < 8) low += 1;
      }
      const span = Math.max(maxX - minX, maxZ - minZ, maxY - minY);
      if (span < 48 || span > 150 || low / verts.length > 0.45) continue;
      loops.push({ verts, span });
    }
  }
  loops.sort((a, b) => b.span - a.span);
  const chosen = loops.slice(0, 10);
  let cleared = 0;
  for (const loop of chosen) {
    const step = Math.max(1, Math.floor(loop.verts.length / 72));
    const pts: number[][] = [];
    for (let i = 0; i < loop.verts.length; i += step) {
      const id = loop.verts[i];
      pts.push([positions[id * 3], positions[id * 3 + 1], positions[id * 3 + 2]]);
    }
    let cx = 0, cy = 0, cz = 0, nx = 0, ny = 0, nz = 0;
    for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; }
    cx /= pts.length; cy /= pts.length; cz /= pts.length;
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const nlen = Math.hypot(nx, ny, nz) || 1;
    nx /= nlen; ny /= nlen; nz /= nlen;
    const vertical = Math.abs(ny) > 0.65;
    const hint: [number, number, number] = Math.abs(nx) < 0.8 ? [1, 0, 0] : [0, 0, 1];
    let tx = hint[1] * nz - hint[2] * ny;
    let ty = hint[2] * nx - hint[0] * nz;
    let tz = hint[0] * ny - hint[1] * nx;
    const tlen = Math.hypot(tx, ty, tz) || 1;
    tx /= tlen; ty /= tlen; tz /= tlen;
    const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
    const poly = pts.map((p) => [ (p[0] - cx) * tx + (p[1] - cy) * ty + (p[2] - cz) * tz, (p[0] - cx) * bx + (p[1] - cy) * by + (p[2] - cz) * bz ]);
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const p of pts) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    }
    const ix0 = Math.max(1, Math.floor((minX - grid.originX) / VOXEL));
    const ix1 = Math.min(grid.nx - 2, Math.ceil((maxX - grid.originX) / VOXEL));
    const iy0 = Math.max(1, Math.floor(((vertical ? 0 : minY - 14) - grid.originY) / VOXEL));
    const iy1 = Math.min(grid.ny - 2, Math.ceil(((maxY + VOXEL) - grid.originY) / VOXEL));
    const iz0 = Math.max(1, Math.floor((minZ - grid.originZ) / VOXEL));
    const iz1 = Math.min(grid.nz - 2, Math.ceil((maxZ - grid.originZ) / VOXEL));
    for (let iz = iz0; iz <= iz1; iz += 1) for (let iy = iy0; iy <= iy1; iy += 1) for (let ix = ix0; ix <= ix1; ix += 1) {
      const x = grid.originX + ix * VOXEL;
      const y = grid.originY + iy * VOXEL;
      const z = grid.originZ + iz * VOXEL;
      const dx = x - cx, dy = y - cy, dz = z - cz;
      if (!vertical && Math.abs(dx * nx + dy * ny + dz * nz) > 36) continue;
      if (!insidePoly(poly, (dx * tx + dy * ty + dz * tz) / 1.35, (dx * bx + dy * by + dz * bz) / 1.35)) continue;
      const cell = at(grid, ix, iy, iz);
      if (grid.cells[cell] > 0.5) { grid.cells[cell] = 0; cleared += 1; }
    }
  }
  log(`openings carved ${chosen.length} of ${loops.length} candidates, ${cleared.toLocaleString()} voxels`);
}

function openSolid(grid: Grid, radiusFt: number) {
  const radius = Math.max(1, Math.round(radiusFt / VOXEL));
  const empty = new Float32Array(grid.cells.length);
  for (let i = 0; i < empty.length; i += 1) empty[i] = grid.cells[i] > 0.5 ? 0 : 1;
  const fromEmpty = chamfer(empty, grid);
  const eroded = new Float32Array(grid.cells.length);
  for (let i = 0; i < eroded.length; i += 1) if (grid.cells[i] > 0.5 && fromEmpty[i] > radius) eroded[i] = 1;
  const dist = chamfer(eroded, grid);
  const next = new Float32Array(grid.cells.length);
  for (let i = 0; i < next.length; i += 1) if (dist[i] <= radius) next[i] = 1;
  grid.cells = next;
}

function blur(grid: Grid, sigmaFt: number) {
  const sigma = sigmaFt / VOXEL;
  const radius = Math.ceil(sigma * 3);
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-0.5 * (i / sigma) ** 2);
    kernel[i + radius] = w;
    sum += w;
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
  const { nx, ny, nz } = grid;
  const pass = (axis: 0 | 1 | 2, src: Float32Array) => {
    const dst = new Float32Array(src.length);
    const size = [nx, ny, nz][axis];
    const stride = [1, nx, nx * ny][axis];
    for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
      const base = x + nx * (y + ny * z);
      const coord = [x, y, z][axis];
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const c = coord + k;
        if (c < 0 || c >= size) continue;
        acc += kernel[k + radius] * src[base + k * stride];
      }
      dst[base] = acc;
    }
    return dst;
  };
  grid.cells = pass(2, pass(1, pass(0, grid.cells)));
}

function roughness(indices: Uint32Array, positions: Float32Array) {
  let sum = 0;
  let count = 0;
  const step = Math.max(1, Math.floor(indices.length / 3 / 40000));
  for (let t = 0; t < indices.length; t += 3 * step) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) continue;
    const t2 = Math.min(indices.length - 3, t + 3 * step);
    const a2 = indices[t2] * 3, b2 = indices[t2 + 1] * 3, c2 = indices[t2 + 2] * 3;
    const ux2 = positions[b2] - positions[a2], uy2 = positions[b2 + 1] - positions[a2 + 1], uz2 = positions[b2 + 2] - positions[a2 + 2];
    const vx2 = positions[c2] - positions[a2], vy2 = positions[c2 + 1] - positions[a2 + 1], vz2 = positions[c2 + 2] - positions[a2 + 2];
    const mx = uy2 * vz2 - uz2 * vy2, my = uz2 * vx2 - ux2 * vz2, mz = ux2 * vy2 - uy2 * vx2;
    const len2 = Math.hypot(mx, my, mz);
    if (len2 < 1e-8) continue;
    const dot = Math.max(-1, Math.min(1, (nx * mx + ny * my + nz * mz) / (len * len2)));
    sum += Math.acos(dot) * 180 / Math.PI;
    count += 1;
  }
  return count ? sum / count : 0;
}

function writeStl(file: string, mesh: Mesh) {
  const n = mesh.indices.length / 3;
  const buffer = Buffer.alloc(84 + n * 50);
  buffer.write("LM smooth envelope", 0, "ascii");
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
  <resources><object id="1" type="model"><mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object></resources>
  <build><item objectid="1" /></build>
</model>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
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
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(item.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    parts.push(local, raw);
    const cen = Buffer.alloc(46 + name.length);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(raw.length, 20);
    cen.writeUInt32LE(item.data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    name.copy(cen, 46);
    central.push(cen);
    offset += local.length + raw.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(file, Buffer.concat([...parts, centralBuf, end]));
}

function meshFromSolid(solid: { getMesh: () => { vertProperties: Float32Array; triVerts: Uint32Array; numProp: number } }): Mesh {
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

async function render(mesh: Mesh) {
  const width = 1200, height = 700;
  const p = mesh.positions;
  const project = (x: number, y: number, z: number) => [x - z * 0.45, y * 3.2 - z * 0.12];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < p.length; i += 30) {
    const [x, y] = project(p[i], p[i + 1], p[i + 2]);
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const scale = Math.min((width - 100) / (maxX - minX), (height - 100) / (maxY - minY));
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const px = (v: number) => Math.round(width / 2 + (v - cx) * scale);
  const py = (v: number) => Math.round(height / 2 - (v - cy) * scale);
  const pixels = Buffer.alloc(width * height * 4);
  const depth = new Float32Array(width * height).fill(-1e9);
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const ax = p[mesh.indices[t] * 3], ay = p[mesh.indices[t] * 3 + 1], az = p[mesh.indices[t] * 3 + 2];
    const bx = p[mesh.indices[t + 1] * 3], by = p[mesh.indices[t + 1] * 3 + 1], bz = p[mesh.indices[t + 1] * 3 + 2];
    const cx = p[mesh.indices[t + 2] * 3], cy = p[mesh.indices[t + 2] * 3 + 1], cz = p[mesh.indices[t + 2] * 3 + 2];
    const unx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const uny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const unz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const ulen = Math.hypot(unx, uny, unz) || 1;
    const faceUp = Math.abs(uny / ulen);
    const q = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]].map((id) => {
      const x = p[id * 3], y = p[id * 3 + 1], z = p[id * 3 + 2];
      const [sx, sy] = project(x, y, z);
      return [px(sx), py(sy), y + x * 0.15 - z * 0.05];
    });
    const area = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1]);
    if (Math.abs(area) < 0.5) continue;
    const minx = Math.max(0, Math.min(q[0][0], q[1][0], q[2][0]));
    const maxx = Math.min(width - 1, Math.max(q[0][0], q[1][0], q[2][0]));
    const miny = Math.max(0, Math.min(q[0][1], q[1][1], q[2][1]));
    const maxy = Math.min(height - 1, Math.max(q[0][1], q[1][1], q[2][1]));
    for (let y = miny; y <= maxy; y += 1) for (let x = minx; x <= maxx; x += 1) {
      const w0 = ((q[1][0] - x) * (q[2][1] - y) - (q[2][0] - x) * (q[1][1] - y)) / area;
      const w1 = ((q[2][0] - x) * (q[0][1] - y) - (q[0][0] - x) * (q[2][1] - y)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const z = w0 * q[0][2] + w1 * q[1][2] + w2 * q[2][2];
      const slot = x + width * y;
      if (z < depth[slot]) continue;
      depth[slot] = z;
      const shade = Math.max(36, Math.min(220, 50 + faceUp * 170));
      const o = slot * 4;
      pixels[o] = shade * 0.25; pixels[o + 1] = shade; pixels[o + 2] = shade; pixels[o + 3] = 255;
    }
  }
  await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toFile(path.join(OUT, "architectural-perspective.png"));
}
async function main() {
  mkdirSync(OUT, { recursive: true });
  const substrate = loadTestSubstrate(log);
  log(`assembly ${substrate.assemblyId}`);
  const envelope = buildPorousEnvelope(substrate.surface, substrate.openness, substrate.span, substrate.seeds.map((seed) => seed.point));
  if (!envelope) throw new Error("The primary enclosure did not build.");
  const quick = prepareDisplayedEnclosureQuick(envelope);
  const thick = solidifyDualMembrane({ ...envelope, positions: quick.positions, normals: quick.normals });
  log("polishing the connected enclosure");
  polishDisplayedEnclosure(thick.positions, thick.indices, thick.span, thick.normals);
  seatNetworkMembraneThickness(thick.positions, thick.normals, thick.span, thick.basis, NETWORK_THICKNESS_FT, thick.rim);
  writeShellNormals(thick.positions, thick.indices, thick.normals);
  const skin = outerSkin(thick);
  log(`outer triangles ${(skin.indices.length / 3).toLocaleString()}`);
  const grid = makeGrid(usedBounds(skin), SIGMA_FT * 3);
  log(`grid ${grid.nx}×${grid.ny}×${grid.nz}`);
  raster(skin, grid);
  closeSurface(grid, CLOSE_FT);
  solidMask(grid);
  blur(grid, SIGMA_FT);
  carveOpenings(grid, skin);
  const occupied = grid.cells.reduce((sum, value) => sum + (value > 0.5 ? 1 : 0), 0);
  log(`solid voxels ${occupied.toLocaleString()}`);
  blur(grid, 3);

  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const { nx, ny, nz, originX, originY, originZ, cells } = grid;
  const sample = (x: number, y: number, z: number) => {
    const fx = (x - originX) / VOXEL;
    const fy = (y - originY) / VOXEL;
    const fz = (z - originZ) / VOXEL;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return 0;
    const dx = fx - ix, dy = fy - iy, dz = fz - iz;
    let acc = 0;
    for (let oz = 0; oz <= 1; oz += 1) for (let oy = 0; oy <= 1; oy += 1) for (let ox = 0; ox <= 1; ox += 1) {
      const w = (ox ? dx : 1 - dx) * (oy ? dy : 1 - dy) * (oz ? dz : 1 - dz);
      acc += w * cells[at(grid, ix + ox, iy + oy, iz + oz)];
    }
    return acc;
  };
  const sdf = (point: [number, number, number]) => sample(point[0], point[1], point[2]) - 0.5;
  const bounds = {
    min: [originX, Math.max(0, originY), originZ] as [number, number, number],
    max: [originX + (nx - 1) * VOXEL, originY + (ny - 1) * VOXEL, originZ + (nz - 1) * VOXEL] as [number, number, number],
  };
  log("level set of smoothed solid");
  let solid = wasm.Manifold.levelSet(sdf, bounds, 2.2, 0, 0.35);
  if (solid.status() !== "NoError") throw new Error(`level set ${solid.status()}`);
  const curved = solid.smoothOut(180, 1).refine(2);
  solid.delete();
  solid = curved;
  log(`smoothed solid triangles ${solid.numTri().toLocaleString()} status ${solid.status()}`);

  const raw = solid.getMesh();
  const stride = raw.numProp || 3;
  const nv = raw.vertProperties.length / stride;
  const inset = new Float32Array(nv * 3);
  const normal = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i += 1) {
    inset[i * 3] = raw.vertProperties[i * stride];
    inset[i * 3 + 1] = raw.vertProperties[i * stride + 1];
    inset[i * 3 + 2] = raw.vertProperties[i * stride + 2];
  }
  for (let t = 0; t < raw.triVerts.length; t += 3) {
    const a = raw.triVerts[t], b = raw.triVerts[t + 1], c = raw.triVerts[t + 2];
    const ax = inset[a * 3], ay = inset[a * 3 + 1], az = inset[a * 3 + 2];
    const ux = inset[b * 3] - ax, uy = inset[b * 3 + 1] - ay, uz = inset[b * 3 + 2] - az;
    const vx = inset[c * 3] - ax, vy = inset[c * 3 + 1] - ay, vz = inset[c * 3 + 2] - az;
    const nxv = uy * vz - uz * vy, nyv = uz * vx - ux * vz, nzv = ux * vy - uy * vx;
    normal[a * 3] += nxv; normal[a * 3 + 1] += nyv; normal[a * 3 + 2] += nzv;
    normal[b * 3] += nxv; normal[b * 3 + 1] += nyv; normal[b * 3 + 2] += nzv;
    normal[c * 3] += nxv; normal[c * 3 + 1] += nyv; normal[c * 3 + 2] += nzv;
  }
  for (let i = 0; i < nv; i += 1) {
    const nxv = normal[i * 3], nyv = normal[i * 3 + 1], nzv = normal[i * 3 + 2];
    const len = Math.hypot(nxv, nyv, nzv) || 1;
    const y0 = inset[i * 3 + 1];
    inset[i * 3] -= (nxv / len) * SHELL_FT;
    inset[i * 3 + 2] -= (nzv / len) * SHELL_FT;
    inset[i * 3 + 1] = y0 < 8 ? -10 : y0 - (nyv / len) * SHELL_FT;
  }
  let inner = wasm.Manifold.ofMesh({ numProp: 3, vertProperties: inset, triVerts: raw.triVerts });
  log(`inner status ${inner.status()}`);
  let shell = wasm.Manifold.difference(solid, inner);
  solid.delete();
  inner.delete();
  const box = solidBox(wasm, shell);
  const clip = wasm.Manifold.cube([box.max[0] - box.min[0] + 40, box.max[1] + 20, box.max[2] - box.min[2] + 40], false)
    .translate([box.min[0] - 20, 0, box.min[2] - 20]);
  const clipped = wasm.Manifold.intersection(shell, clip);
  shell.delete();
  clip.delete();
  shell = clipped;
  if (shell.status() !== "NoError") throw new Error(`shell ${shell.status()}`);
  const parts = shell.decompose();
  shell.delete();
  const kept = parts.filter((part) => part.volume() > 20000);
  for (const part of parts) if (!kept.includes(part)) part.delete();
  const volumes = kept.map((part) => Math.round(part.volume()));
  let merged = kept.length === 1 ? kept[0] : wasm.Manifold.union(kept);
  if (kept.length > 1) for (const part of kept) part.delete();
  log(`kept ${kept.length}: ${volumes.join(", ")} status ${merged.status()} genus ${merged.genus()} triangles ${merged.numTri().toLocaleString()}`);

  const feet = meshFromSolid(merged);
  const seat = extents(feet.positions).minY;
  if (seat > 0) for (let i = 1; i < feet.positions.length; i += 3) feet.positions[i] -= seat;
  log(`seated by ${seat.toFixed(2)} ft`);
  const site = scaleMm(feet);
  const siteBox = extents(site.positions);
  const print = transformPrint(feet, [5 - siteBox.minX, 5 + siteBox.maxZ, -siteBox.minY]);
  const printBox = extents(print.positions);
  writeStl(path.join(OUT, "envelope-hollow-architectural-1-96.stl"), print);
  writeStl(path.join(OUT, "envelope-hollow-architectural-1-96-site.stl"), site);
  write3mf(path.join(OUT, "envelope-hollow-architectural-1-96.3mf"), print);
  await render(feet);
  const old = readFileSync(path.join(OUT, "envelope-hollow-1-96.stl"));
  const oldRough = roughnessOfStl(old);
  const nextRough = roughness(print.indices, print.positions);
  log(`mean adjacent angle ${oldRough.toFixed(1)}° previous, ${nextRough.toFixed(1)}° smooth`);
  log(`print span ${(printBox.maxX - printBox.minX).toFixed(2)} × ${(printBox.maxY - printBox.minY).toFixed(2)} × ${(printBox.maxZ - printBox.minZ).toFixed(2)} mm`);
  const foot = extents(feet.positions);
  log(`feet ${(foot.maxX - foot.minX).toFixed(1)} × ${(foot.maxZ - foot.minZ).toFixed(1)} × ${(foot.maxY - foot.minY).toFixed(1)} y ${foot.minY.toFixed(2)}…${foot.maxY.toFixed(2)}`);
  merged.delete();
}

function solidBox(wasm: { Manifold: { boundingBox?: never } }, shell: { boundingBox: () => { min: number[]; max: number[] } }) {
  void wasm;
  return shell.boundingBox();
}

function extents(positions: Float32Array) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function scaleMm(mesh: Mesh): Mesh {
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < positions.length; i += 1) positions[i] = mesh.positions[i] * MM_PER_FT;
  return { positions, indices: mesh.indices };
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

function roughnessOfStl(buf: Buffer) {
  const count = buf.readUInt32LE(80);
  const positions: number[] = [];
  const indices: number[] = [];
  const step = Math.max(1, Math.floor(count / 30000));
  for (let i = 0; i < count; i += step) {
    const o = 84 + i * 50;
    const base = positions.length / 3;
    for (let k = 0; k < 3; k += 1) {
      positions.push(buf.readFloatLE(o + 12 + k * 12), buf.readFloatLE(o + 16 + k * 12), buf.readFloatLE(o + 20 + k * 12));
    }
    indices.push(base, base + 1, base + 2);
  }
  return roughness(Uint32Array.from(indices), Float32Array.from(positions));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
