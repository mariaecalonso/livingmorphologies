/**
 * Writes chunk-1-v4/stage-7-complete-closed.obj.
 * Does not modify stage-7-complete.obj or any other existing stage file.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";
import { evaluateSlice } from "../lib/slicing/evaluate";
import type { PreviewModel } from "../lib/slicing/types";

const source = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4", "stage-7-complete.obj");
const target = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4", "stage-7-complete-closed.obj");
const reportPath = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4", "close-report.json");

function signedAboutCenter(mesh: Mesh) {
  const p = mesh.positions;
  let x = 0, y = 0, z = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  if (!n) return 0;
  const cx = x / n, cy = y / n, cz = z / n;
  let v = 0;
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz;
    const bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz;
    const cxv = p[c] - cx, cyv = p[c + 1] - cy, czv = p[c + 2] - cz;
    v += ax * (by * czv - bz * cyv) - ay * (bx * czv - bz * cxv) + az * (bx * cyv - by * cxv);
  }
  return v / 6;
}

function componentsOf(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const unite = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) unite(ix[i], ix[i + 1]), unite(ix[i], ix[i + 2]);
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    const list = groups.get(root);
    if (list) list.push(ix[i], ix[i + 1], ix[i + 2]);
    else groups.set(root, [ix[i], ix[i + 1], ix[i + 2]]);
  }
  const parts: Mesh[] = [];
  for (const faces of groups.values()) {
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let id = map.get(vertex);
      if (id === undefined) {
        id = positions.length / 3;
        map.set(vertex, id);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(id);
    }
    parts.push({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
  }
  return parts;
}

function weld(mesh: Mesh, step = 0.01): Mesh {
  const map = new Map<string, number>();
  const positions: number[] = [];
  const remap = new Int32Array(mesh.positions.length / 3);
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    const key = `${Math.round(p[i] / step)},${Math.round(p[i + 1] / step)},${Math.round(p[i + 2] / step)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      map.set(key, id);
      positions.push(Math.round(p[i] / step) * step, Math.round(p[i + 1] / step) * step, Math.round(p[i + 2] / step) * step);
    }
    remap[i / 3] = id;
  }
  const indices: number[] = [];
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = remap[ix[i]], b = remap[ix[i + 1]], c = remap[ix[i + 2]];
    if (a === b || b === c || c === a) continue;
    indices.push(a, b, c);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function flip(mesh: Mesh): Mesh {
  const indices = new Uint32Array(mesh.indices);
  for (let i = 0; i < indices.length; i += 3) {
    const tmp = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = tmp;
  }
  return { positions: mesh.positions, indices };
}

function areaOf(mesh: Mesh, t: number) {
  const p = mesh.positions;
  const a = mesh.indices[t] * 3, b = mesh.indices[t + 1] * 3, c = mesh.indices[t + 2] * 3;
  const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
  const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
  return 0.5 * Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
}

function dropExtraFaces(mesh: Mesh): Mesh {
  const ix = Array.from(mesh.indices);
  const alive = new Uint8Array(ix.length / 3).fill(1);
  const edgeKey = (a: number, b: number) => a < b ? `${a},${b}` : `${b},${a}`;
  for (let pass = 0; pass < 8; pass += 1) {
    const uses = new Map<string, number[]>();
    for (let t = 0; t < alive.length; t += 1) {
      if (!alive[t]) continue;
      const tri = [ix[t * 3], ix[t * 3 + 1], ix[t * 3 + 2]];
      for (let e = 0; e < 3; e += 1) {
        const key = edgeKey(tri[e], tri[(e + 1) % 3]);
        const list = uses.get(key);
        if (list) list.push(t);
        else uses.set(key, [t]);
      }
    }
    let removed = 0;
    for (const list of uses.values()) {
      if (list.length <= 2) continue;
      let worst = list[0], worstArea = Infinity;
      for (const tri of list) {
        const area = areaOf({ positions: mesh.positions, indices: Uint32Array.from(ix) }, tri * 3);
        if (area < worstArea) { worstArea = area; worst = tri; }
      }
      if (alive[worst]) { alive[worst] = 0; removed += 1; }
    }
    if (!removed) break;
  }
  const indices: number[] = [];
  for (let t = 0; t < alive.length; t += 1) if (alive[t]) indices.push(ix[t * 3], ix[t * 3 + 1], ix[t * 3 + 2]);
  return { positions: mesh.positions, indices: Uint32Array.from(indices) };
}

function boundaryLoops(mesh: Mesh) {
  const uses = new Map<string, number>();
  const ix = mesh.indices;
  const edgeKey = (a: number, b: number) => a < b ? `${a},${b}` : `${b},${a}`;
  for (let i = 0; i < ix.length; i += 3) {
    const tri = [ix[i], ix[i + 1], ix[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const key = edgeKey(tri[e], tri[(e + 1) % 3]);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  const next = new Map<number, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const tri = [ix[i], ix[i + 1], ix[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      if ((uses.get(edgeKey(a, b)) ?? 0) !== 1) continue;
      const list = next.get(a);
      if (list) list.push(b);
      else next.set(a, [b]);
    }
  }
  const used = new Set<string>();
  const loops: number[][] = [];
  for (const start of next.keys()) {
    for (const first of next.get(start) ?? []) {
      const mark = `${start},${first}`;
      if (used.has(mark)) continue;
      const loop = [start];
      let prev = start, cur = first;
      used.add(mark);
      let guard = 0;
      while (cur !== start && guard < ix.length) {
        loop.push(cur);
        const options = (next.get(cur) ?? []).filter((to) => !used.has(`${cur},${to}`));
        if (!options.length) break;
        const to = options[0];
        used.add(`${cur},${to}`);
        prev = cur;
        cur = to;
        guard += 1;
        if (cur === prev) break;
      }
      if (loop.length >= 3) loops.push(loop);
    }
  }
  return loops;
}

function fillLoops(mesh: Mesh): Mesh {
  const loops = boundaryLoops(mesh);
  const positions = Array.from(mesh.positions);
  const indices = Array.from(mesh.indices);
  for (const loop of loops) {
    let x = 0, y = 0, z = 0;
    for (const id of loop) { x += positions[id * 3]; y += positions[id * 3 + 1]; z += positions[id * 3 + 2]; }
    const center = positions.length / 3;
    positions.push(x / loop.length, y / loop.length, z / loop.length);
    for (let i = 0; i < loop.length; i += 1) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      indices.push(center, b, a);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function edgeCensus(mesh: Mesh) {
  const uses = new Map<string, number>();
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const tri = [ix[i], ix[i + 1], ix[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  let open = 0, nonManifold = 0;
  for (const count of uses.values()) {
    if (count === 1) open += 1;
    else if (count > 2) nonManifold += 1;
  }
  return { open, nonManifold };
}

function orient(mesh: Mesh) {
  const next = weld(mesh);
  return signedAboutCenter(next) < 0 ? flip(next) : next;
}

function prepare(mesh: Mesh) {
  let next = orient(mesh);
  next = dropExtraFaces(next);
  next = fillLoops(next);
  next = dropExtraFaces(next);
  return next;
}

function rasterSolid(mesh: Mesh, cell: number) {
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
  const pad = cell * 3;
  const ox = Math.floor((minX - pad) / cell) * cell;
  const oy = Math.floor((minY - pad) / cell) * cell;
  const oz = Math.floor((minZ - pad) / cell) * cell;
  const nx = Math.ceil((maxX + pad - ox) / cell) + 1;
  const ny = Math.ceil((maxY + pad - oy) / cell) + 1;
  const nz = Math.ceil((maxZ + pad - oz) / cell) + 1;
  const solid = new Uint8Array(nx * ny * nz);
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / cell);
    const j = Math.round((y - oy) / cell);
    const k = Math.round((z - oz) / cell);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return;
    solid[at(i, j, k)] = 1;
  };
  const ix = mesh.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const abx = p[b] - ax, aby = p[b + 1] - ay, abz = p[b + 2] - az;
    const acx = p[c] - ax, acy = p[c + 1] - ay, acz = p[c + 2] - az;
    const edge = Math.max(Math.hypot(abx, aby, abz), Math.hypot(acx, acy, acz), Math.hypot(p[c] - p[b], p[c + 1] - p[b + 1], p[c + 2] - p[b + 2]));
    const steps = Math.max(1, Math.ceil(edge / (cell * 0.6)));
    for (let i = 0; i <= steps; i += 1) for (let j = 0; j <= steps - i; j += 1) {
      const u = i / steps, v = j / steps;
      mark(ax + abx * u + acx * v, ay + aby * u + acy * v, az + abz * u + acz * v);
    }
  }
  return { ox, oy, oz, nx, ny, nz, solid, cell };
}

function dilate(grid: { nx: number; ny: number; nz: number; solid: Uint8Array }) {
  const { nx, ny, nz, solid } = grid;
  const next = new Uint8Array(solid.length);
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (!solid[at(x, y, z)]) continue;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx >= 0 && yy >= 0 && zz >= 0 && xx < nx && yy < ny && zz < nz) next[at(xx, yy, zz)] = 1;
    }
  }
  return next;
}

function floodExterior(grid: { nx: number; ny: number; nz: number }, solid: Uint8Array) {
  const { nx, ny, nz } = grid;
  const outside = new Uint8Array(solid.length);
  const queue: number[] = [];
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = x + nx * (y + ny * z);
    if (outside[i] || solid[i]) return;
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
  return outside;
}

function blurField(src: Float32Array, nx: number, ny: number, nz: number) {
  const temp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const w0 = 0.92, w1 = 0.04;
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    let acc = src[at(x, y, z)] * w0;
    acc += src[at(Math.max(0, x - 1), y, z)] * w1;
    acc += src[at(Math.min(nx - 1, x + 1), y, z)] * w1;
    temp[at(x, y, z)] = acc;
  }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    let acc = temp[at(x, y, z)] * w0;
    acc += temp[at(x, Math.max(0, y - 1), z)] * w1;
    acc += temp[at(x, Math.min(ny - 1, y + 1), z)] * w1;
    out[at(x, y, z)] = acc;
  }
  for (let i = 0; i < out.length; i += 1) src[i] = out[i];
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    let acc = src[at(x, y, z)] * w0;
    acc += src[at(x, y, Math.max(0, z - 1))] * w1;
    acc += src[at(x, y, Math.min(nz - 1, z + 1))] * w1;
    temp[at(x, y, z)] = acc;
  }
  return temp;
}

function cuberille(grid: { ox: number; oy: number; oz: number; nx: number; ny: number; nz: number; cell: number }, chosen: Uint8Array) {
  const { ox, oy, oz, nx, ny, nz, cell } = grid;
  const on = (x: number, y: number, z: number) => x >= 0 && y >= 0 && z >= 0 && x < nx && y < ny && z < nz && chosen[x + nx * (y + ny * z)] === 1;
  const vert = new Map<string, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  const vid = (x: number, y: number, z: number) => {
    const key = `${x},${y},${z}`;
    const found = vert.get(key);
    if (found !== undefined) return found;
    const id = vert.size;
    vert.set(key, id);
    positions.push(ox + x * cell, oy + y * cell, oz + z * cell);
    return id;
  };
  const quad = (a: number, b: number, c: number, d: number) => { indices.push(a, b, c, a, c, d); };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (!on(x, y, z)) continue;
    if (!on(x - 1, y, z)) quad(vid(x, y, z), vid(x, y, z + 1), vid(x, y + 1, z + 1), vid(x, y + 1, z));
    if (!on(x + 1, y, z)) quad(vid(x + 1, y, z), vid(x + 1, y + 1, z), vid(x + 1, y + 1, z + 1), vid(x + 1, y, z + 1));
    if (!on(x, y - 1, z)) quad(vid(x, y, z), vid(x + 1, y, z), vid(x + 1, y, z + 1), vid(x, y, z + 1));
    if (!on(x, y + 1, z)) quad(vid(x, y + 1, z), vid(x, y + 1, z + 1), vid(x + 1, y + 1, z + 1), vid(x + 1, y + 1, z));
    if (!on(x, y, z - 1)) quad(vid(x, y, z), vid(x, y + 1, z), vid(x + 1, y + 1, z), vid(x + 1, y, z));
    if (!on(x, y, z + 1)) quad(vid(x, y, z + 1), vid(x + 1, y, z + 1), vid(x + 1, y + 1, z + 1), vid(x, y + 1, z + 1));
  }
  let mesh: Mesh = { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  if (signedAboutCenter(mesh) < 0) mesh = flip(mesh);
  return mesh;
}

function taubin(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const adj: number[][] = Array.from({ length: count }, () => []);
  const ix = mesh.indices;
  const link = (a: number, b: number) => { adj[a].push(b); adj[b].push(a); };
  for (let i = 0; i < ix.length; i += 3) { link(ix[i], ix[i + 1]); link(ix[i + 1], ix[i + 2]); link(ix[i + 2], ix[i]); }
  let cur = Float32Array.from(mesh.positions);
  const step = (src: Float32Array, lambda: number) => {
    const next = new Float32Array(src.length);
    for (let v = 0; v < count; v += 1) {
      const n = adj[v];
      if (!n.length) { next[v * 3] = src[v * 3]; next[v * 3 + 1] = src[v * 3 + 1]; next[v * 3 + 2] = src[v * 3 + 2]; continue; }
      let x = 0, y = 0, z = 0;
      for (const u of n) { x += src[u * 3]; y += src[u * 3 + 1]; z += src[u * 3 + 2]; }
      x /= n.length; y /= n.length; z /= n.length;
      next[v * 3] = src[v * 3] + lambda * (x - src[v * 3]);
      next[v * 3 + 1] = src[v * 3 + 1] + lambda * (y - src[v * 3 + 1]);
      next[v * 3 + 2] = src[v * 3 + 2] + lambda * (z - src[v * 3 + 2]);
    }
    return next;
  };
  for (let i = 0; i < 2; i += 1) {
    cur = step(cur, 0.33);
    cur = step(cur, -0.34);
  }
  return { positions: cur, indices: mesh.indices };
}

function modelOf(mesh: Mesh, anchorY: number): PreviewModel {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  const bounds = { minX, minY, minZ, maxX, maxY, maxZ };
  const anchor = { x: (minX + maxX) / 2, y: anchorY, z: (minZ + maxZ) / 2 };
  return {
    sourceKind: "preview",
    assemblyId: "closed",
    assemblyUpdatedAt: "complete",
    morphologyContract: "interpretation-lab-chunk",
    morphologyRef: target,
    sourceRevision: "preview:closed",
    finalEnclosedModelRevisionId: null,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    elements: [{ id: "complete", zoneId: "z15", programLabel: "chunk", solidKind: "cluster", positions: mesh.positions, indices: mesh.indices, bounds }],
    zones: [],
    rooms: [{ roomId: "chunk", zoneIds: ["z15"] }],
    bounds,
    anchor,
  };
}

function cuts(mesh: Mesh, anchorY: number) {
  const model = modelOf(mesh, anchorY);
  const scope = { scope: "whole-building" as const, elementIds: [], roomId: null };
  const plans = [4.01, 12.01, 24.01].map((offsetFt) => evaluateSlice(model, scope, { type: "horizontal", offsetFt, rotationY: 0 }, false).counts);
  const section = evaluateSlice(model, scope, { type: "vertical", offsetFt: 0, rotationY: 0 }, false).counts;
  return { plans, section };
}

function rayInside(mesh: Mesh, x: number, y: number, z: number) {
  const p = mesh.positions;
  const ix = mesh.indices;
  let hits = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cx = p[c], cy = p[c + 1], cz = p[c + 2];
    if ((ay > y) === (by > y) && (by > y) === (cy > y)) continue;
    const d = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    if (Math.abs(d) < 1e-8) continue;
    const t = ((y - ay) * (cz - az) - (z - az) * (cy - ay)) / d;
    if (t < 0 || t > 1) continue;
    const u = ((by - ay) * (z - az) - (bz - az) * (y - ay)) / d;
    if (u < 0 || t + u > 1) continue;
    const hx = ax + (bx - ax) * t + (cx - ax) * u;
    if (hx > x) hits += 1;
  }
  return hits % 2 === 1;
}

function pointTriangle(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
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
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return Math.hypot(ax + abx * v - px, ay + aby * v - py, az + abz * v - pz);
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return Math.hypot(cpx, cpy, cpz);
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

function surfaceGap(from: Mesh, onto: Mesh, step: number) {
  const cell = 4;
  const buckets = new Map<string, number[]>();
  const ip = onto.positions, ix = onto.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const minX = Math.floor(Math.min(ip[a], ip[b], ip[c]) / cell);
    const maxX = Math.floor(Math.max(ip[a], ip[b], ip[c]) / cell);
    const minY = Math.floor(Math.min(ip[a + 1], ip[b + 1], ip[c + 1]) / cell);
    const maxY = Math.floor(Math.max(ip[a + 1], ip[b + 1], ip[c + 1]) / cell);
    const minZ = Math.floor(Math.min(ip[a + 2], ip[b + 2], ip[c + 2]) / cell);
    const maxZ = Math.floor(Math.max(ip[a + 2], ip[b + 2], ip[c + 2]) / cell);
    for (let z = minZ; z <= maxZ; z += 1) for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
      const key = `${x},${y},${z}`;
      const list = buckets.get(key);
      if (list) list.push(t);
      else buckets.set(key, [t]);
    }
  }
  const p = from.positions;
  let sum = 0, max = 0, n = 0;
  for (let v = 0; v < p.length; v += 3 * step) {
    const x = Math.floor(p[v] / cell), y = Math.floor(p[v + 1] / cell), z = Math.floor(p[v + 2] / cell);
    let best = Infinity;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = buckets.get(`${x + dx},${y + dy},${z + dz}`);
      if (!list) continue;
      for (const t of list) {
        const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
        const d = pointTriangle(p[v], p[v + 1], p[v + 2], ip[a], ip[a + 1], ip[a + 2], ip[b], ip[b + 1], ip[b + 2], ip[c], ip[c + 1], ip[c + 2]);
        if (d < best) best = d;
      }
    }
    if (!Number.isFinite(best)) continue;
    sum += best;
    if (best > max) max = best;
    n += 1;
  }
  return { samples: n, mean: n ? sum / n : null, max: n ? max : null };
}

async function main() {
  const original = readObj(source);
  const before = edgeCensus(original);
  const sourceParts = componentsOf(original);
  const kept: Mesh[] = [];
  let removed = 0;
  let pieceVolume = 0;
  for (const part of sourceParts) {
    const volume = Math.abs(signedAboutCenter(part));
    if (volume < 10) { removed += 1; continue; }
    pieceVolume += volume;
    kept.push(prepare(part));
  }
  console.log(`kept ${kept.length} removed ${removed} pieceVolume ${pieceVolume.toFixed(0)}`);
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const solids = [];
  const failures: string[] = [];
  const routes: string[] = [];
  const cell = 0.5;
  for (let i = 0; i < kept.length; i += 1) {
    const part = kept[i];
    const census = edgeCensus(part);
    let solid: { status: () => string; delete: () => void; volume: () => number } | null = null;
    try {
      const direct = wasm.Manifold.ofMesh(new wasm.Mesh({
        numProp: 3,
        vertProperties: part.positions,
        triVerts: part.indices,
      }));
      if (direct.status() !== "NoError") throw new Error(direct.status());
      solid = direct;
      routes.push(`${i}:manifold`);
      console.log(`manifold ${i} tris ${part.indices.length / 3}`);
    } catch (error) {
      failures.push(`${i}: ${error instanceof Error ? error.message : error} open ${census.open} nonManifold ${census.nonManifold}`);
      console.log(`sdf start ${i}`);
      const oriented = orient(sourceParts.filter((item) => Math.abs(signedAboutCenter(item)) >= 10)[i]);
      const grid = rasterSolid(oriented, cell);
      const outside = floodExterior(grid, grid.solid);
      let interior = 0;
      for (let n = 0; n < outside.length; n += 1) if (!outside[n]) interior += 1;
      const floodVolume = interior * cell * cell * cell;
      const piece = Math.abs(signedAboutCenter(oriented));
      let chosen: Uint8Array;
      let mode: string;
      if (floodVolume > piece * 0.5 && floodVolume < piece * 1.5) {
        chosen = new Uint8Array(outside.length);
        for (let n = 0; n < outside.length; n += 1) if (!outside[n]) chosen[n] = 1;
        mode = "interior";
      } else {
        chosen = dilate(grid);
        mode = "crust";
      }
      const field = new Float32Array(chosen.length);
      for (let n = 0; n < chosen.length; n += 1) field[n] = chosen[n] ? 1 : -1;
      const blurred = blurField(field, grid.nx, grid.ny, grid.nz);
      const sample = (point: [number, number, number]) => {
        const x = point[0], y = point[1], z = point[2];
        const fx = (x - grid.ox) / cell, fy = (y - grid.oy) / cell, fz = (z - grid.oz) / cell;
        const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
        if (x0 < 0 || y0 < 0 || z0 < 0 || x0 >= grid.nx - 1 || y0 >= grid.ny - 1 || z0 >= grid.nz - 1) return -1;
        const tx = fx - x0, ty = fy - y0, tz = fz - z0;
        const at = (xx: number, yy: number, zz: number) => blurred[xx + grid.nx * (yy + grid.ny * zz)];
        return at(x0, y0, z0) * (1 - tx) * (1 - ty) * (1 - tz)
          + at(x0 + 1, y0, z0) * tx * (1 - ty) * (1 - tz)
          + at(x0, y0 + 1, z0) * (1 - tx) * ty * (1 - tz)
          + at(x0 + 1, y0 + 1, z0) * tx * ty * (1 - tz)
          + at(x0, y0, z0 + 1) * (1 - tx) * (1 - ty) * tz
          + at(x0 + 1, y0, z0 + 1) * tx * (1 - ty) * tz
          + at(x0, y0 + 1, z0 + 1) * (1 - tx) * ty * tz
          + at(x0 + 1, y0 + 1, z0 + 1) * tx * ty * tz;
      };
      try {
        if (grid.nx * grid.ny * grid.nz > 2_000_000) throw new Error("grid too large for level set");
        const built = wasm.Manifold.levelSet(sample, {
          min: [grid.ox, grid.oy, grid.oz],
          max: [grid.ox + (grid.nx - 1) * cell, grid.oy + (grid.ny - 1) * cell, grid.oz + (grid.nz - 1) * cell],
        }, cell, 0.82, -1);
        if (built.status() !== "NoError") throw new Error(built.status());
        solid = built;
        routes.push(`${i}:${mode} flood ${floodVolume.toFixed(0)} piece ${piece.toFixed(0)}`);
        console.log(`sdf ${i} ${mode} flood ${floodVolume.toFixed(0)} piece ${piece.toFixed(0)} vol ${built.volume().toFixed(0)}`);
      } catch (sdfError) {
        try {
          const block = cuberille(grid, chosen);
          const built = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: block.positions, triVerts: block.indices }));
          if (built.status() !== "NoError") throw new Error(built.status());
          solid = built;
          routes.push(`${i}:cuberille ${mode}`);
          console.log(`cuberille ${i} ${mode} vol ${built.volume().toFixed(0)} tris ${block.indices.length / 3}`);
        } catch (blockError) {
          failures.push(`${i} sdf: ${sdfError instanceof Error ? sdfError.message : sdfError}; block: ${blockError instanceof Error ? blockError.message : blockError}`);
          console.log(`sdf fail ${i} ${failures[failures.length - 1]}`);
        }
      }
    }
    if (solid) solids.push(solid);
  }
  if (solids.length !== kept.length) {
    for (const solid of solids) solid.delete();
    const report = { ok: false, reason: "sdf", failures, routes, removed, pieceVolume, before };
    writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
    return;
  }
  const union = wasm.Manifold.union(solids);
  if (union.status() !== "NoError") throw new Error(union.status());
  const raw = union.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = raw.vertProperties[i * stride];
    positions[i * 3 + 1] = raw.vertProperties[i * stride + 1];
    positions[i * 3 + 2] = raw.vertProperties[i * stride + 2];
  }
  const closed = taubin({ positions, indices: Uint32Array.from(raw.triVerts) });
  await writeObj(target, closed);
  const after = edgeCensus(closed);
  const trueVolume = union.volume();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const op = original.positions;
  for (let i = 0; i < op.length; i += 3) {
    if (op[i] < minX) minX = op[i];
    if (op[i] > maxX) maxX = op[i];
    if (op[i + 1] < minY) minY = op[i + 1];
    if (op[i + 1] > maxY) maxY = op[i + 1];
    if (op[i + 2] < minZ) minZ = op[i + 2];
    if (op[i + 2] > maxZ) maxZ = op[i + 2];
  }
  const anchorY = (minY + maxY) / 2;
  const sliced = cuts(closed, anchorY);
  const originalCuts = cuts(original, anchorY);
  const openings = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4", "openings.json"), "utf8")) as { klass: string; x: number; z: number; y0: number; height: number }[];
  const tally = { passage: 0, niche: 0, window: 0, closed: 0 };
  const stillOpen = { passage: 0, niche: 0, window: 0, closed: 0 };
  for (const row of openings) {
    if (row.klass !== "passage" && row.klass !== "niche" && row.klass !== "window" && row.klass !== "closed") continue;
    tally[row.klass] += 1;
    const y = row.y0 + row.height * 0.5;
    if (!rayInside(closed, row.x, y, row.z)) stillOpen[row.klass] += 1;
  }
  const report = {
    ok: true,
    before,
    after,
    components: sourceParts.length,
    removed,
    kept: kept.length,
    pieceVolume: Math.round(pieceVolume),
    trueVolume: Math.round(trueVolume),
    volumeRatio: trueVolume / pieceVolume,
    originalCuts,
    sliced,
    openingsBefore: tally,
    openingCentersStillVoid: stillOpen,
    distanceOriginalToClosed: surfaceGap(original, closed, 20),
    distanceClosedToOriginal: surfaceGap(closed, original, 20),
    routes,
    failures,
  };
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  union.delete();
  for (const solid of solids) solid.delete();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
