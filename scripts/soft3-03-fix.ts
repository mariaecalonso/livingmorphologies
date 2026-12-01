/**
 * One attempt on component 03: thinner strands removed, stricter creases, 30 Taubin steps.
 * Usage: npx tsx scripts/soft3-03-fix.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gridFor, maskFromField, rasterizeSolids, signedDistance } from "../lib/interpretation/reformation/volume";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "S2g-fuse", "component-03.obj");
const OUT = path.join(BLOCK, "S2g-fuse-soft3", "component-03.obj");
const VOXEL = 0.5;
const COS55 = Math.cos(55 * Math.PI / 180);

type Mesh = { positions: Float32Array; indices: Uint32Array };

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function writeObj(file: string, mesh: Mesh) {
  const lines: string[] = [];
  for (let i = 0; i < mesh.positions.length; i += 3) lines.push(`v ${mesh.positions[i]} ${mesh.positions[i + 1]} ${mesh.positions[i + 2]}`);
  for (let i = 0; i < mesh.indices.length; i += 3) lines.push(`f ${mesh.indices[i] + 1} ${mesh.indices[i + 1] + 1} ${mesh.indices[i + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function boundsOf(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]); minY = Math.min(minY, p[i + 1]); minZ = Math.min(minZ, p[i + 2]);
    maxX = Math.max(maxX, p[i]); maxY = Math.max(maxY, p[i + 1]); maxZ = Math.max(maxZ, p[i + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function sampleField(field: Float32Array, grid: ReturnType<typeof gridFor>, x: number, y: number, z: number) {
  const fx = (x - grid.originX) / grid.voxel - 0.5;
  const fy = (y - grid.originY) / grid.voxel - 0.5;
  const fz = (z - grid.originZ) / grid.voxel - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
  const tx = fx - x0, ty = fy - y0, tz = fz - z0;
  const at = (ix: number, iy: number, iz: number) => field[Math.min(grid.nx - 1, Math.max(0, ix)) + grid.nx * (Math.min(grid.ny - 1, Math.max(0, iy)) + grid.ny * Math.min(grid.nz - 1, Math.max(0, iz)))];
  const c00 = at(x0, y0, z0) * (1 - tx) + at(x0 + 1, y0, z0) * tx;
  const c10 = at(x0, y0 + 1, z0) * (1 - tx) + at(x0 + 1, y0 + 1, z0) * tx;
  const c01 = at(x0, y0, z0 + 1) * (1 - tx) + at(x0 + 1, y0, z0 + 1) * tx;
  const c11 = at(x0, y0 + 1, z0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1, z0 + 1) * tx;
  return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
}

function neighborsOf(indices: Uint32Array, count: number) {
  const ring: number[][] = Array.from({ length: count }, () => []);
  const seen = new Set<string>();
  for (let face = 0; face < indices.length; face += 3) {
    const corners = [indices[face], indices[face + 1], indices[face + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge], b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ring[a].push(b); ring[b].push(a);
    }
  }
  return ring;
}

function heldCreases(mesh: Mesh) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const faces = idx.length / 3;
  const normals = new Float32Array(faces * 3);
  const edges = new Map<string, { a: number; b: number; faces: number[]; length: number }>();
  for (let face = 0; face < faces; face += 1) {
    const a = idx[face * 3], b = idx[face * 3 + 1], c = idx[face * 3 + 2];
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[face * 3] = nx / length; normals[face * 3 + 1] = ny / length; normals[face * 3 + 2] = nz / length;
    const corners = [a, b, c];
    for (let edge = 0; edge < 3; edge += 1) {
      const u = corners[edge], v = corners[(edge + 1) % 3];
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      const found = edges.get(key);
      const elen = Math.hypot(p[u * 3] - p[v * 3], p[u * 3 + 1] - p[v * 3 + 1], p[u * 3 + 2] - p[v * 3 + 2]);
      if (found) found.faces.push(face);
      else edges.set(key, { a: u, b: v, faces: [face], length: elen });
    }
  }
  const sharp: { a: number; b: number; length: number }[] = [];
  for (const edge of edges.values()) {
    if (edge.faces.length !== 2) continue;
    const n0 = edge.faces[0] * 3, n1 = edge.faces[1] * 3;
    const dot = normals[n0] * normals[n1] + normals[n0 + 1] * normals[n1 + 1] + normals[n0 + 2] * normals[n1 + 2];
    if (dot < COS55) sharp.push(edge);
  }
  const used = new Uint8Array(sharp.length);
  const touch = new Map<number, number[]>();
  sharp.forEach((edge, index) => {
    for (const vertex of [edge.a, edge.b]) {
      const list = touch.get(vertex);
      if (list) list.push(index);
      else touch.set(vertex, [index]);
    }
  });
  const held = new Uint8Array(p.length / 3);
  let length = 0;
  for (let start = 0; start < sharp.length; start += 1) {
    if (used[start]) continue;
    const run = [start];
    used[start] = 1;
    for (let head = 0; head < run.length; head += 1) {
      for (const vertex of [sharp[run[head]].a, sharp[run[head]].b]) {
        for (const other of touch.get(vertex) ?? []) if (!used[other]) { used[other] = 1; run.push(other); }
      }
    }
    const runLength = run.reduce((sum, index) => sum + sharp[index].length, 0);
    if (runLength < 10) continue;
    length += runLength;
    for (const index of run) { held[sharp[index].a] = 1; held[sharp[index].b] = 1; }
  }
  return { held, length };
}

function taubin(mesh: Mesh, held: Uint8Array) {
  const count = mesh.positions.length / 3;
  const ring = neighborsOf(mesh.indices, count);
  const bins = new Map<string, number[]>();
  const p = mesh.positions;
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (!held[vertex]) continue;
    const key = `${Math.floor(p[vertex * 3])}:${Math.floor(p[vertex * 3 + 1])}:${Math.floor(p[vertex * 3 + 2])}`;
    const list = bins.get(key);
    if (list) list.push(vertex);
    else bins.set(key, [vertex]);
  }
  const weight = new Float32Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (held[vertex]) continue;
    const x = p[vertex * 3], y = p[vertex * 3 + 1], z = p[vertex * 3 + 2];
    let best = 99;
    for (let dz = -2; dz <= 2 && best > 1.5; dz += 1) for (let dy = -2; dy <= 2 && best > 1.5; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      for (const other of bins.get(`${Math.floor(x) + dx}:${Math.floor(y) + dy}:${Math.floor(z) + dz}`) ?? []) {
        best = Math.min(best, Math.hypot(x - p[other * 3], y - p[other * 3 + 1], z - p[other * 3 + 2]));
      }
    }
    if (best > 1.5) weight[vertex] = 1;
  }
  let applied = 0;
  for (let step = 0; step < 30; step += 1) {
    for (const factor of [0.5, -0.53]) {
      const next = new Float32Array(p.length);
      for (let vertex = 0; vertex < count; vertex += 1) {
        const base = vertex * 3;
        if (weight[vertex] <= 0 || !ring[vertex].length) {
          next[base] = p[base]; next[base + 1] = p[base + 1]; next[base + 2] = p[base + 2];
          continue;
        }
        let sx = 0, sy = 0, sz = 0;
        for (const other of ring[vertex]) { sx += p[other * 3]; sy += p[other * 3 + 1]; sz += p[other * 3 + 2]; }
        const n = ring[vertex].length;
        next[base] = p[base] + factor * (sx / n - p[base]);
        next[base + 1] = p[base + 1] + factor * (sy / n - p[base + 1]);
        next[base + 2] = p[base + 2] + factor * (sz / n - p[base + 2]);
      }
      p.set(next);
    }
    applied += 1;
  }
  return applied;
}

async function main() {
  const started = Date.now();
  const mesh = readObj(SOURCE);
  const box = boundsOf(mesh);
  const grid = gridFor(box, VOXEL, 4);
  console.log(`grid ${grid.nx}x${grid.ny}x${grid.nz}`);
  rasterizeSolids(grid, [{ ...mesh, id: "03", faces: mesh.indices.length / 3, ...box } as never]);
  const sdf = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
  const opened = maskFromField(signedDistance(maskFromField(sdf, 0.5), grid.nx, grid.ny, grid.nz, grid.voxel), -0.5);
  const field = signedDistance(opened, grid.nx, grid.ny, grid.nz, grid.voxel);
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const bounds = {
    min: [grid.originX, grid.originY, grid.originZ] as [number, number, number],
    max: [grid.originX + grid.nx * grid.voxel, grid.originY + grid.ny * grid.voxel, grid.originZ + grid.nz * grid.voxel] as [number, number, number],
  };
  const solid = wasm.Manifold.levelSet((point: [number, number, number]) => sampleField(field, grid, point[0], point[1], point[2]), bounds, VOXEL, 0);
  if (solid.status() !== "NoError" || solid.isEmpty()) throw new Error(solid.status());
  const parts = solid.decompose().map((part: { volume: () => number; getMesh: () => { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array }; delete: () => void }) => ({ part, volume: part.volume() })).sort((a: { volume: number }, b: { volume: number }) => b.volume - a.volume);
  const dropped = parts.filter((part: { volume: number }) => part.volume < 20);
  const big = parts.filter((part: { volume: number }) => part.volume >= 20);
  let kept = (big[0] ?? parts[0]).part;
  for (const part of big.slice(1)) {
    const next = kept.add(part.part);
    kept.delete();
    kept = next;
  }
  const raw = kept.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let vertex = 0; vertex < count; vertex += 1) {
    positions[vertex * 3] = raw.vertProperties[vertex * stride];
    positions[vertex * 3 + 1] = raw.vertProperties[vertex * stride + 1];
    positions[vertex * 3 + 2] = raw.vertProperties[vertex * stride + 2];
  }
  for (const part of parts) if (part.part !== kept) part.part.delete();
  kept.delete();
  solid.delete();
  const extracted: Mesh = { positions, indices: raw.triVerts };
  const creases = heldCreases(extracted);
  const steps = taubin(extracted, creases.held);
  writeObj(OUT, extracted);
  console.log(JSON.stringify({
    faces: extracted.indices.length / 3,
    droppedPieces: dropped.length,
    droppedVolume: Number(dropped.reduce((sum: number, part: { volume: number }) => sum + part.volume, 0).toFixed(1)),
    creaseLengthFt: Number(creases.length.toFixed(1)),
    taubinSteps: steps,
    sec: Number(((Date.now() - started) / 1000).toFixed(1)),
  }));
}

main().catch((error) => { console.error(error); process.exit(1); });
