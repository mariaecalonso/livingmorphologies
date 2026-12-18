/**
 * Coarse closed seal of the chunk 1 openings solid and the roof.
 * Writes stage-8-complete-v8.obj. Does not touch the v7 fallback.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { census } from "./chunk-1-floor-v8-fillet";

const lab = join(process.cwd(), "data", "interpretation", "lab");
const dir = join(lab, "chunk-1-v4");
const outFile = join(dir, "stage-8-complete-v8.obj");
const statusPath = join(lab, "overnight-STATUS.md");

function log(line: string) {
  console.log(line);
  appendFileSync(statusPath, `${line}\n`);
}

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const p = line.split(" ");
      positions.push(Number(p[1]), Number(p[2]), Number(p[3]));
    } else if (line.startsWith("f ")) {
      const p = line.trim().split(/\s+/);
      const ids = p.slice(1, 4).map((token) => Number(token.split("/")[0]) - 1);
      indices.push(ids[0], ids[1], ids[2]);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

async function main() {
  if (existsSync(outFile)) throw new Error("seal v8 already exists");
  const cell = 2;
  const meshes = ["stage-6-openings-v7.obj", "roof-v7.obj"].map((name) => readObj(join(dir, name)));
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const mesh of meshes) {
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
      minY = Math.min(minY, p[i + 1]); maxY = Math.max(maxY, p[i + 1]);
      minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
    }
  }
  const ox = Math.floor(minX) - cell * 2;
  const oy = Math.floor(minY) - cell * 2;
  const oz = Math.floor(minZ) - cell * 2;
  const nx = Math.ceil((maxX - ox) / cell) + 4;
  const ny = Math.ceil((maxY - oy) / cell) + 4;
  const nz = Math.ceil((maxZ - oz) / cell) + 4;
  log(`- Seal grid ${nx}x${ny}x${nz} at ${cell} ft.`);
  const id = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const shell = new Uint8Array(nx * ny * nz);
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / cell), j = Math.round((y - oy) / cell), k = Math.round((z - oz) / cell);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    shell[id(i, j, k)] = 1;
  };
  for (const mesh of meshes) {
    const p = mesh.positions, ix = mesh.indices;
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const edge = Math.max(
        Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]),
        Math.hypot(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]),
        Math.hypot(p[c] - p[b], p[c + 1] - p[b + 1], p[c + 2] - p[b + 2]),
      );
      const n = Math.max(1, Math.ceil(edge / (cell * 0.4)));
      for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
        const su = i / n, sv = j / n;
        mark(
          p[a] + (p[b] - p[a]) * su + (p[c] - p[a]) * sv,
          p[a + 1] + (p[b + 1] - p[a + 1]) * su + (p[c + 1] - p[a + 1]) * sv,
          p[a + 2] + (p[b + 2] - p[a + 2]) * su + (p[c + 2] - p[a + 2]) * sv,
        );
      }
    }
  }
  const outside = new Uint8Array(shell.length);
  const queue = new Int32Array(shell.length);
  let qt = 0;
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = id(x, y, z);
    if (outside[i] || shell[i]) return;
    outside[i] = 1;
    queue[qt] = i;
    qt += 1;
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) { push(x, 0, z); push(x, ny - 1, z); }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) { push(x, y, 0); push(x, y, nz - 1); }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) { push(0, y, z); push(nx - 1, y, z); }
  for (let q = 0; q < qt; q += 1) {
    const i = queue[q], x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  for (let i = 0; i < solid.length; i += 1) if (!outside[i]) solid[i] = 1;
  const fat = new Uint8Array(solid);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    if (!solid[id(x, y, z)]) continue;
    fat[id(x + 1, y, z)] = 1; fat[id(x - 1, y, z)] = 1;
    fat[id(x, y + 1, z)] = 1; fat[id(x, y - 1, z)] = 1;
    fat[id(x, y, z + 1)] = 1; fat[id(x, y, z - 1)] = 1;
  }
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const sample = (point: [number, number, number]) => {
    const x = (point[0] - ox) / cell;
    const y = (point[1] - oy) / cell;
    const z = (point[2] - oz) / cell;
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return 1;
    const fx = x - ix, fy = y - iy, fz = z - iz;
    let acc = 0;
    for (let dz = 0; dz <= 1; dz += 1) for (let dy = 0; dy <= 1; dy += 1) for (let dx = 0; dx <= 1; dx += 1) {
      const w = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
      acc += w * fat[id(ix + dx, iy + dy, iz + dz)];
    }
    return acc - 0.5;
  };
  const bounds = {
    min: [ox, oy, oz] as [number, number, number],
    max: [ox + (nx - 1) * cell, oy + (ny - 1) * cell, oz + (nz - 1) * cell] as [number, number, number],
  };
  let body = wasm.Manifold.levelSet(sample, bounds, cell, 0);
  if (body.status() !== "NoError") throw new Error(body.status());
  const parts = body.decompose();
  body.delete();
  const kept = parts.filter((part: { volume: () => number }) => part.volume() > 100);
  for (const part of parts) if (!kept.includes(part)) part.delete();
  if (!kept.length) throw new Error("seal produced no solid");
  const merged = kept.length === 1 ? kept[0] : wasm.Manifold.union(kept);
  const raw = merged.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = raw.vertProperties[i * stride];
    positions[i * 3 + 1] = raw.vertProperties[i * stride + 1];
    positions[i * 3 + 2] = raw.vertProperties[i * stride + 2];
  }
  const mesh = { positions, indices: Uint32Array.from(raw.triVerts) };
  const row = census(mesh);
  log(`- Seal v8 open ${row.open}, non-manifold ${row.nonManifold}, parts ${row.parts}, outward ${row.outward}, volume ${Math.round(row.volume)}.`);
  if (row.open || row.nonManifold || !row.outward || row.parts !== 1) throw new Error("seal v8 missed the gate");
  await writeObj(outFile, mesh);
  const chunksPath = join(lab, "chunks.json");
  const rawChunks = readFileSync(chunksPath, "utf8");
  const start = rawChunks.indexOf('"id": "chunk-1"');
  const end = rawChunks.indexOf('"id": "chunk-2"');
  const region = rawChunks.slice(start, end);
  const at = region.indexOf('"id": "complete"');
  const after = region.indexOf('"id": "', at + 12);
  const block = region.slice(at, after < 0 ? region.length : after);
  const nextBlock = block
    .replace("stage-8-complete-v7.obj", "stage-8-complete-v8.obj")
    .replace(/"caption": "[^"]+"/, '"caption": "Coarse 2 ft closed seal of the openings solid and the roof cap."');
  if (nextBlock === block) throw new Error("complete pointer was not updated");
  const again = readFileSync(chunksPath, "utf8");
  if (again !== rawChunks) throw new Error("chunks.json changed");
  writeFileSync(chunksPath, again.slice(0, start) + region.slice(0, at) + nextBlock + region.slice(after < 0 ? region.length : after) + again.slice(end));
  JSON.parse(readFileSync(chunksPath, "utf8"));
  log("- Registered chunk 1 Complete on stage-8-complete-v8.obj. v7 remains the unsealed copy.");
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
