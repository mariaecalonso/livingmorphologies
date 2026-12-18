/**
 * Find thin floor slabs, legs, and pins on the C mesh versus the fixed mesh.
 * Read only. Writes smooth-c2-thin.json.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPosedCluster, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const CELL = 0.5;
const ids = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];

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

function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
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

function occupy(mesh: Mesh) {
  const box = bounds(mesh);
  const pad = 2;
  const ox = Math.floor((box.minX - pad) / CELL) * CELL;
  const oy = Math.floor((box.minY - pad) / CELL) * CELL;
  const oz = Math.floor((box.minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / CELL) + 1;
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const shell = new Uint8Array(nx * ny * nz);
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
  const outside = new Uint8Array(shell.length);
  const queue: number[] = [];
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = at(x, y, z);
    if (outside[i] || shell[i]) return;
    outside[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) push(x, y, z);
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    const z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  for (let i = 0; i < solid.length; i += 1) solid[i] = outside[i] ? 0 : 1;
  return { ox, oy, oz, nx, ny, nz, solid, at };
}

function thinParts(mesh: Mesh) {
  const grid = occupy(mesh);
  const { nx, ny, nz, ox, oy, oz, solid, at } = grid;
  const radius = 2;
  const core = new Uint8Array(solid.length);
  for (let z = radius; z < nz - radius; z += 1) for (let y = radius; y < ny - radius; y += 1) for (let x = radius; x < nx - radius; x += 1) {
    const i = at(x, y, z);
    if (!solid[i]) continue;
    let ok = true;
    for (let dz = -radius; dz <= radius && ok; dz += 1) for (let dy = -radius; dy <= radius && ok; dy += 1) for (let dx = -radius; dx <= radius; dx += 1) {
      if (!solid[at(x + dx, y + dy, z + dz)]) { ok = false; break; }
    }
    if (ok) core[i] = 1;
  }
  const seen = new Uint8Array(solid.length);
  const parts: { cells: number; minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; junctions: number }[] = [];
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    const start = at(x, y, z);
    if (!solid[start] || core[start] || seen[start]) continue;
    const queue = [start];
    seen[start] = 1;
    let cells = 0, minX = x, maxX = x, minY = y, maxY = y, minZ = z, maxZ = z, junctions = 0;
    for (let q = 0; q < queue.length; q += 1) {
      const i = queue[q];
      const xx = i % nx;
      const yy = Math.floor(i / nx) % ny;
      const zz = Math.floor(i / (nx * ny));
      cells += 1;
      if (xx < minX) minX = xx; if (xx > maxX) maxX = xx;
      if (yy < minY) minY = yy; if (yy > maxY) maxY = yy;
      if (zz < minZ) minZ = zz; if (zz > maxZ) maxZ = zz;
      let nbr = 0;
      const step = (x2: number, y2: number, z2: number) => {
        if (x2 < 0 || y2 < 0 || z2 < 0 || x2 >= nx || y2 >= ny || z2 >= nz) return;
        const j = at(x2, y2, z2);
        if (!solid[j] || core[j]) return;
        nbr += 1;
        if (seen[j]) return;
        seen[j] = 1;
        queue.push(j);
      };
      step(xx + 1, yy, zz); step(xx - 1, yy, zz); step(xx, yy + 1, zz); step(xx, yy - 1, zz); step(xx, yy, zz + 1); step(xx, yy, zz - 1);
      if (nbr >= 3) junctions += 1;
    }
    const dx = (maxX - minX) * CELL, dy = (maxY - minY) * CELL, dz = (maxZ - minZ) * CELL;
    if (cells < 8) continue;
    if (Math.max(dx, dy, dz) < 4 && cells < 40) continue;
    parts.push({
      cells,
      minX: Math.round((ox + minX * CELL) * 10) / 10,
      maxX: Math.round((ox + maxX * CELL) * 10) / 10,
      minY: Math.round((oy + minY * CELL) * 10) / 10,
      maxY: Math.round((oy + maxY * CELL) * 10) / 10,
      minZ: Math.round((oz + minZ * CELL) * 10) / 10,
      maxZ: Math.round((oz + maxZ * CELL) * 10) / 10,
      junctions,
    });
  }
  parts.sort((a, b) => b.cells - a.cells);
  return parts.slice(0, 8).map((part) => ({
    ...part,
    dx: Math.round((part.maxX - part.minX) * 10) / 10,
    dy: Math.round((part.maxY - part.minY) * 10) / 10,
    dz: Math.round((part.maxZ - part.minZ) * 10) / 10,
    cuY: Math.round(((part.minY + part.maxY) / 2) * 10) / 10,
  }));
}

function label(parts: Mesh[]) {
  const posed = ids.map((id) => center(loadPosedCluster(id)));
  return parts.map((part) => {
    const c = center(part);
    let best = 0, dist = Infinity;
    posed.forEach((point, i) => {
      const d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z);
      if (d < dist) { dist = d; best = i; }
    });
    return ids[best];
  });
}

const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
console.log("c");
const cMesh = readObj(join(dir, "stage-3-smooth-c.obj"));
const cParts = componentsOf(cMesh);
const cIds = label(cParts);
console.log("fixed");
const fMesh = readObj(join(dir, "stage-3-smooth-fixed.obj"));
const fParts = componentsOf(fMesh);
const fIds = label(fParts);
const rows = cParts.map((part, index) => {
  const id = cIds[index];
  const fixed = fParts[fIds.indexOf(id)];
  const started = Date.now();
  const thin = thinParts(part);
  const fixedThin = thinParts(fixed);
  console.log(`${id} ${((Date.now() - started) / 1000).toFixed(1)}s c ${thin.length} f ${fixedThin.length}`);
  for (const item of thin) console.log(`  C y ${item.minY}..${item.maxY} ${item.dx}x${item.dy}x${item.dz} cells ${item.cells} j ${item.junctions} @ ${item.minX},${item.minZ}`);
  for (const item of fixedThin) console.log(`  F y ${item.minY}..${item.maxY} ${item.dx}x${item.dy}x${item.dz} cells ${item.cells} j ${item.junctions}`);
  return { id, thin, fixedThin };
});
writeFileSync(join(dir, "smooth-c2-thin.json"), JSON.stringify(rows, null, 2));
