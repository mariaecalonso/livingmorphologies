/**
 * Chunk 1 floor v2. A 0.5 ft slab, top at y = 0, flush with the ground
 * footprint of the repaired Connect mesh, joined through the chunk zones.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";

type Mesh = { positions: Float32Array; indices: Uint32Array };

const CELL = 0.5;
const BAND = 4;
const THICK = 0.5;
const lab = join(process.cwd(), "data", "interpretation", "lab");
const dir = join(lab, "chunk-1-v4");
const sourcePath = join(dir, "stage-3b-connect-v3-repaired.obj");
const destPath = join(dir, "stage-4-floor-v2.obj");
const reportPath = join(dir, "floor-v2-report.json");
const chunksPath = join(lab, "chunks.json");
const backupPath = join(lab, "chunks.backup-before-floor-v2.json");
const ZONE_IDS = ["z15", "z13", "z14", "z46", "z16", "z17"];

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const p = line.split(" ");
      positions.push(Number(p[1]), Number(p[2]), Number(p[3]));
    } else if (line.startsWith("f ")) {
      const p = line.trim().split(/\s+/);
      indices.push(Number(p[1]) - 1, Number(p[2]) - 1, Number(p[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function components(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number) => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const ra = find(ix[i]), rb = find(ix[i + 1]), rc = find(ix[i + 2]);
    if (ra !== rb) parent[rb] = ra;
    if (ra !== rc) parent[rc] = ra;
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    let list = groups.get(root);
    if (!list) { list = []; groups.set(root, list); }
    list.push(ix[i], ix[i + 1], ix[i + 2]);
  }
  return [...groups.values()].map((faces) => {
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
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  });
}

function minYOf(mesh: Mesh) {
  let y = Infinity;
  const p = mesh.positions;
  for (let i = 1; i < p.length; i += 3) if (p[i] < y) y = p[i];
  return y;
}

function zonePolygons() {
  const catalogue = JSON.parse(readFileSync(chunksPath, "utf8")) as {
    chunks: { zones?: { id: string; points: { x: number; z: number }[] }[] }[];
  };
  const found = new Map<string, { x: number; z: number }[]>();
  for (const chunk of catalogue.chunks) for (const zone of chunk.zones ?? []) {
    if (ZONE_IDS.includes(zone.id) && zone.points?.length >= 3 && !found.has(zone.id)) found.set(zone.id, zone.points);
  }
  return ZONE_IDS.map((id) => {
    const points = found.get(id);
    if (!points) throw new Error(`zone ${id} has no polygon`);
    return { id, points };
  });
}

function fillPoly(points: { x: number; z: number }[], mask: Uint8Array, ox: number, oz: number, nx: number, nz: number) {
  for (let j = 0; j < nz; j += 1) {
    const z = oz + (j + 0.5) * CELL;
    const xs: number[] = [];
    for (let i = 0, k = points.length - 1; i < points.length; k = i, i += 1) {
      const a = points[k], b = points[i];
      if ((a.z > z) === (b.z > z)) continue;
      xs.push(a.x + ((z - a.z) * (b.x - a.x)) / (b.z - a.z || 1e-9));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - ox) / CELL - 1e-6));
      const i1 = Math.min(nx - 1, Math.floor((xs[k + 1] - ox) / CELL - 1e-6));
      for (let i = i0; i <= i1; i += 1) mask[i + nx * j] = 1;
    }
  }
}

function stamp(mask: Uint8Array, ox: number, oz: number, nx: number, nz: number, x: number, z: number, radius: number, clip: Uint8Array | null) {
  const r = Math.ceil(radius / CELL);
  const i0 = Math.max(0, Math.floor((x - ox) / CELL) - r);
  const i1 = Math.min(nx - 1, Math.ceil((x - ox) / CELL) + r);
  const j0 = Math.max(0, Math.floor((z - oz) / CELL) - r);
  const j1 = Math.min(nz - 1, Math.ceil((z - oz) / CELL) + r);
  for (let j = j0; j <= j1; j += 1) for (let i = i0; i <= i1; i += 1) {
    const cx = ox + (i + 0.5) * CELL, cz = oz + (j + 0.5) * CELL;
    if ((cx - x) ** 2 + (cz - z) ** 2 > radius * radius) continue;
    const slot = i + nx * j;
    if (clip && !clip[slot]) continue;
    mask[slot] = 1;
  }
}

function labelMask(mask: Uint8Array, nx: number, nz: number) {
  const labels = new Int32Array(mask.length);
  let count = 0;
  const sizes: number[] = [0];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || labels[start]) continue;
    count += 1;
    const queue = [start];
    labels[start] = count;
    let size = 0;
    for (let q = 0; q < queue.length; q += 1) {
      const i = queue[q];
      size += 1;
      const x = i % nx, z = Math.floor(i / nx);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
        const j = xx + nx * zz;
        if (!mask[j] || labels[j]) continue;
        labels[j] = count;
        queue.push(j);
      }
    }
    sizes.push(size);
  }
  return { labels, count, sizes };
}

function smoothLine(points: { x: number; z: number }[], passes: number) {
  let cur = points.map((p) => ({ ...p }));
  for (let pass = 0; pass < passes; pass += 1) {
    const next = cur.map((p, i) => {
      const a = cur[(i + cur.length - 1) % cur.length];
      const b = cur[(i + 1) % cur.length];
      return { x: p.x * 0.5 + (a.x + b.x) * 0.25, z: p.z * 0.5 + (a.z + b.z) * 0.25 };
    });
    cur = next;
  }
  return cur;
}

function dropSpecks(mask: Uint8Array, nx: number, nz: number) {
  const { labels, count, sizes } = labelMask(mask, nx, nz);
  for (let i = 0; i < mask.length; i += 1) if (labels[i] && sizes[labels[i]] < 12) mask[i] = 0;
  return count;
}

function linkComponents(foot: Uint8Array, zone: Uint8Array, ox: number, oz: number, nx: number, nz: number) {
  const ribbon = new Uint8Array(foot.length);
  let links = 0;
  let outside = 0;
  for (let guard = 0; guard < 24; guard += 1) {
    const { labels, count, sizes } = labelMask(foot, nx, nz);
    if (count <= 1) return { ribbon, pieces: count, links, outside };
    let seed = 1;
    for (let label = 2; label <= count; label += 1) if (sizes[label] < sizes[seed]) seed = label;
    const dist = new Int32Array(foot.length).fill(1e9);
    const prev = new Int32Array(foot.length).fill(-1);
    const buckets: number[][] = [];
    const push = (index: number, cost: number, from: number) => {
      if (cost >= dist[index]) return;
      dist[index] = cost;
      prev[index] = from;
      (buckets[cost] ??= []).push(index);
    };
    for (let i = 0; i < labels.length; i += 1) if (labels[i] === seed) push(i, 0, i);
    let hit = -1;
    for (let cost = 0; cost < buckets.length && hit < 0; cost += 1) {
      const bin = buckets[cost];
      if (!bin) continue;
      for (let q = 0; q < bin.length && hit < 0; q += 1) {
        const i = bin[q];
        if (dist[i] !== cost) continue;
        if (labels[i] > 0 && labels[i] !== seed && cost > 0) { hit = i; break; }
        const x = i % nx, z = Math.floor(i / nx);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const xx = x + dx, zz = z + dz;
          if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
          const j = xx + nx * zz;
          const step = foot[j] || zone[j] ? 1 : 30;
          push(j, cost + step, i);
        }
      }
    }
    if (hit < 0) return { ribbon, pieces: count, links, outside };
    const path: { x: number; z: number; index: number }[] = [];
    let cursor = hit;
    const seen = new Set<number>();
    while (!seen.has(cursor)) {
      seen.add(cursor);
      path.push({ x: ox + (cursor % nx + 0.5) * CELL, z: oz + (Math.floor(cursor / nx) + 0.5) * CELL, index: cursor });
      if (labels[cursor] === seed) break;
      cursor = prev[cursor];
      if (cursor < 0) break;
    }
    const line = smoothLine(path, 5);
    let length = 0;
    for (let i = 1; i < line.length; i += 1) {
      const a = line[i - 1], b = line[i];
      const dx = b.x - a.x, dz = b.z - a.z;
      const step = Math.hypot(dx, dz) || 1;
      const sideX = -dz / step, sideZ = dx / step;
      const wave = 1.4 * Math.sin(length / 24) + 0.6 * Math.sin(length / 11 + 0.7);
      const radius = 6.4 + 1.05 * Math.sin(length / 31) + 0.4 * Math.sin(length / 14);
      const cx = (a.x + b.x) / 2 + sideX * wave;
      const cz = (a.z + b.z) / 2 + sideZ * wave;
      if (!zone[path[Math.min(i, path.length - 1)].index]) outside += 1;
      stamp(ribbon, ox, oz, nx, nz, cx, cz, radius, null);
      stamp(foot, ox, oz, nx, nz, cx, cz, radius, null);
      length += step;
    }
    links += 1;
  }
  return { ribbon, pieces: labelMask(foot, nx, nz).count, links, outside };
}

function plateMesh(mask: Uint8Array, ox: number, oz: number, nx: number, nz: number): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const vid = new Int32Array(nx * nz * 2);
  vid.fill(-1);
  const cornerOf: number[] = [];
  const use = (x: number, z: number, top: number) => {
    const slot = (x + nx * z) * 2 + top;
    if (vid[slot] >= 0) return vid[slot];
    const id = positions.length / 3;
    vid[slot] = id;
    positions.push(ox + x * CELL, top ? 0 : -THICK, oz + z * CELL);
    cornerOf.push(x, z);
    return id;
  };
  const topEdges = new Map<string, { a: number; b: number; n: number }>();
  const note = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const slot = topEdges.get(key);
    if (slot) slot.n += 1;
    else topEdges.set(key, { a, b, n: 1 });
  };
  for (let z = 0; z < nz - 1; z += 1) for (let x = 0; x < nx - 1; x += 1) {
    if (!mask[x + nx * z] || !mask[x + 1 + nx * z] || !mask[x + nx * (z + 1)] || !mask[x + 1 + nx * (z + 1)]) continue;
    const a = use(x, z, 1), b = use(x + 1, z, 1), c = use(x + 1, z + 1, 1), d = use(x, z + 1, 1);
    indices.push(a, d, b, b, d, c);
    note(a, d); note(d, b); note(b, a); note(b, d); note(d, c); note(c, b);
    const e = use(x, z, 0), f = use(x + 1, z, 0), g = use(x + 1, z + 1, 0), h = use(x, z + 1, 0);
    indices.push(e, f, h, f, g, h);
  }
  for (const edge of topEdges.values()) {
    if (edge.n !== 1) continue;
    const ax = cornerOf[edge.a * 2], az = cornerOf[edge.a * 2 + 1];
    const bx = cornerOf[edge.b * 2], bz = cornerOf[edge.b * 2 + 1];
    const a0 = use(ax, az, 0), b0 = use(bx, bz, 0);
    indices.push(edge.a, b0, edge.b, edge.a, a0, b0);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function smoothBoundary(mesh: Mesh, mask: Uint8Array, ox: number, oz: number, nx: number, nz: number) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const top = new Set<number>();
  for (let i = 0; i < p.length; i += 3) if (p[i + 1] > -THICK * 0.5) top.add(i / 3);
  const edge = new Map<string, number>();
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const abx = p[b] - p[a], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acz = p[c + 2] - p[a + 2];
    if (abz * acx - abx * acz <= 0) continue;
    for (const [u, v] of [[ix[i], ix[i + 1]], [ix[i + 1], ix[i + 2]], [ix[i + 2], ix[i]]] as const) {
      const key = u < v ? `${u},${v}` : `${v},${u}`;
      edge.set(key, (edge.get(key) ?? 0) + 1);
    }
  }
  const next = new Map<number, number[]>();
  for (const [key, count] of edge) if (count === 1) {
    const [from, to] = key.split(",").map(Number);
    let list = next.get(from);
    if (!list) { list = []; next.set(from, list); }
    list.push(to);
    list = next.get(to);
    if (!list) { list = []; next.set(to, list); }
    list.push(from);
  }
  const seen = new Set<number>();
  const loops: number[][] = [];
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [start];
    seen.add(start);
    let prev = -1, cur = start;
    for (let guard = 0; guard < p.length; guard += 1) {
      const choices = (next.get(cur) ?? []).filter((item) => item !== prev);
      const nxt = choices.find((item) => !seen.has(item)) ?? choices[0];
      if (nxt === undefined || nxt === start) break;
      if (seen.has(nxt)) break;
      seen.add(nxt);
      loop.push(nxt);
      prev = cur;
      cur = nxt;
    }
    if (loop.length > 8) loops.push(loop);
  }
  const on = (x: number, z: number) => {
    const i = Math.round((x - ox) / CELL), j = Math.round((z - oz) / CELL);
    for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const xx = i + dx, zz = j + dz;
      if (xx >= 0 && zz >= 0 && xx < nx && zz < nz && mask[xx + nx * zz]) return true;
    }
    return false;
  };
  const bottom = new Map<string, number>();
  for (let v = 0; v < p.length / 3; v += 1) if (!top.has(v)) bottom.set(`${Math.round(p[v * 3] / CELL)},${Math.round(p[v * 3 + 2] / CELL)}`, v);
  for (let pass = 0; pass < 8; pass += 1) {
    const nextX = new Map<number, number>();
    const nextZ = new Map<number, number>();
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i += 1) {
        const v = loop[i];
        const a = loop[(i + loop.length - 1) % loop.length];
        const b = loop[(i + 1) % loop.length];
        const x = p[v * 3] * 0.5 + (p[a * 3] + p[b * 3]) * 0.25;
        const z = p[v * 3 + 2] * 0.5 + (p[a * 3 + 2] + p[b * 3 + 2]) * 0.25;
        const dx = x - p[v * 3], dz = z - p[v * 3 + 2];
        const move = Math.hypot(dx, dz);
        const scale = move > 0.45 ? 0.45 / move : 1;
        const xx = p[v * 3] + dx * scale, zz = p[v * 3 + 2] + dz * scale;
        if (!on(xx, zz)) continue;
        nextX.set(v, xx);
        nextZ.set(v, zz);
      }
    }
    for (const [v, x] of nextX) {
      const z = nextZ.get(v)!;
      const key = `${Math.round(p[v * 3] / CELL)},${Math.round(p[v * 3 + 2] / CELL)}`;
      const low = bottom.get(key);
      p[v * 3] = x; p[v * 3 + 2] = z;
      if (low !== undefined) { p[low * 3] = x; p[low * 3 + 2] = z; }
    }
  }
  let length = 0;
  for (const loop of loops) for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i] * 3, b = loop[(i + 1) % loop.length] * 3;
    length += Math.hypot(p[a] - p[b], p[a + 2] - p[b + 2]);
  }
  return { loops: loops.length, length };
}

function census(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const edges = new Map<string, number>();
  let open = 0, nonManifold = 0, area = 0, outline = 0;
  const add = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    const ny = abz * acx - abx * acz;
    if (ny > 0) area += 0.5 * ny;
  }
  for (const [key, count] of edges) {
    if (count === 1) {
      open += 1;
      const [a, b] = key.split(",").map(Number);
      outline += Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 2] - p[b * 3 + 2]);
    } else if (count !== 2) nonManifold += 1;
  }
  let cx = 0, cy = 0, cz = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) { cx += p[i]; cy += p[i + 1]; cz += p[i + 2]; n += 1; }
  cx /= n; cy /= n; cz /= n;
  let volume = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz;
    const bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz;
    const cxv = p[c] - cx, cyv = p[c + 1] - cy, czv = p[c + 2] - cz;
    volume += ax * (by * czv - bz * cyv) - ay * (bx * czv - bz * cxv) + az * (bx * cyv - by * cxv);
  }
  const parts = components(mesh).length;
  let minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < p.length; i += 3) { if (p[i] < minY) minY = p[i]; if (p[i] > maxY) maxY = p[i]; }
  return {
    open, nonManifold, parts, area, outline, outward: volume > 0,
    minY, maxY, thickness: maxY - minY,
  };
}

function pointFloor(meshPath: string, area: number) {
  const raw = readFileSync(chunksPath, "utf8");
  const start = raw.indexOf('"id": "chunk-1"');
  const end = raw.indexOf('"id": "chunk-2"');
  if (start < 0 || end < start) throw new Error("chunk 1 bounds missing");
  const region = raw.slice(start, end);
  const floorAt = region.indexOf('"id": "floor"');
  const after = region.indexOf('"id": "', floorAt + 16);
  if (floorAt < 0 || after < 0) throw new Error("chunk 1 Floor stage missing");
  const block = region.slice(floorAt, after);
  if (!block.includes("stage-4-floor.obj")) throw new Error("chunk 1 Floor is not the current floor mesh");
  const caption = `One slab, top at y = 0, ${THICK} ft thick, flush with the ground footprint and continuous through the zones. ${Math.round(area)} sq ft.`;
  const next = block
    .replace(/"mesh": "data\/interpretation\/lab\/chunk-1-v4\/stage-4-floor\.obj"/, `"mesh": "${meshPath}"`)
    .replace(/"caption": "[^"]+"/, `"caption": "${caption}"`)
    .replace(/"floorArea": "[^"]+"/, `"floorArea": "${Math.round(area)}"`);
  const updated = raw.slice(0, start) + region.slice(0, floorAt) + next + region.slice(after) + raw.slice(end);
  const parsed = JSON.parse(updated) as { chunks: { id: string; stages?: { id: string; mesh: string }[] }[] };
  const floor = parsed.chunks.find((item) => item.id === "chunk-1")?.stages?.find((stage) => stage.id === "floor");
  const connect = parsed.chunks.find((item) => item.id === "chunk-1")?.stages?.find((stage) => stage.id === "connect");
  if (floor?.mesh !== meshPath) throw new Error("Floor path was not updated");
  if (!connect?.mesh.endsWith("stage-3b-connect-v3-repaired.obj")) throw new Error("Connect path would be lost");
  writeFileSync(chunksPath, updated);
}

async function main() {
  const started = Date.now();
  if (!existsSync(backupPath)) copyFileSync(chunksPath, backupPath);
  console.log("reading repaired connect");
  const groups = components(readObj(sourcePath));
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  const ground: { mesh: Mesh; base: number }[] = [];
  for (const mesh of groups) {
    const base = minYOf(mesh);
    console.log(`component base y ${base.toFixed(2)} verts ${mesh.positions.length / 3}`);
    if (base > BAND) { console.log("  raised, no floor under it"); continue; }
    ground.push({ mesh, base });
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i + 1] > base + BAND) continue;
      if (p[i] < minX) minX = p[i]; if (p[i] > maxX) maxX = p[i];
      if (p[i + 2] < minZ) minZ = p[i + 2]; if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
  }
  const zones = zonePolygons();
  for (const zone of zones) for (const point of zone.points) {
    if (point.x < minX) minX = point.x; if (point.x > maxX) maxX = point.x;
    if (point.z < minZ) minZ = point.z; if (point.z > maxZ) maxZ = point.z;
  }
  const ox = Math.floor(minX) - CELL, oz = Math.floor(minZ) - CELL;
  const nx = Math.ceil((maxX - ox) / CELL) + 2, nz = Math.ceil((maxZ - oz) / CELL) + 2;
  console.log(`grid ${nx}x${nz}`);
  if (nx * nz > 4_000_000) throw new Error("floor grid is too large");
  const foot = new Uint8Array(nx * nz);
  const zone = new Uint8Array(nx * nz);
  for (const item of zones) fillPoly(item.points, zone, ox, oz, nx, nz);
  let samples = 0;
  for (const { mesh, base } of ground) {
    const p = mesh.positions, ix = mesh.indices;
    const limit = base + BAND;
    for (let t = 0; t < ix.length; t += 3) {
      const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
      const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
      const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
      const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
      if (ay > limit && by > limit && cy > limit) continue;
      const edge = Math.max(Math.hypot(bx - ax, by - ay, bz - az), Math.hypot(cx - ax, cy - ay, cz - az), Math.hypot(cx - bx, cy - by, cz - bz));
      const n = Math.max(1, Math.ceil(edge / 0.45));
      for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
        const su = i / n, sv = j / n;
        const y = ay + (by - ay) * su + (cy - ay) * sv;
        if (y > limit) continue;
        const x = ax + (bx - ax) * su + (cx - ax) * sv;
        const z = az + (bz - az) * su + (cz - az) * sv;
        const ix0 = Math.round((x - ox) / CELL), iz0 = Math.round((z - oz) / CELL);
        if (ix0 < 0 || iz0 < 0 || ix0 >= nx || iz0 >= nz) continue;
        foot[ix0 + nx * iz0] = 1;
        samples += 1;
      }
    }
  }
  console.log(`ground samples ${samples}`);
  const specks = dropSpecks(foot, nx, nz);
  const beforePieces = labelMask(foot, nx, nz).count;
  const linked = linkComponents(foot, zone, ox, oz, nx, nz);
  console.log(`specks cleared from ${specks} labels`);
  console.log(`foot pieces ${beforePieces} links ${linked.links} after ${linked.pieces}`);
  if (linked.pieces !== 1) throw new Error("floor did not become one piece inside the zones");
  const mesh = plateMesh(foot, ox, oz, nx, nz);
  const loops = smoothBoundary(mesh, foot, ox, oz, nx, nz);
  const row = census(mesh);
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const report = {
    seconds,
    groundComponents: ground.length,
    skippedRaised: groups.length - ground.length,
    footprintPieces: beforePieces,
    zoneLinks: linked.links,
    piecesAfter: linked.pieces,
    boundaryLoops: loops.loops,
    areaSqFt: Math.round(row.area),
    thicknessFt: Math.round(row.thickness * 100) / 100,
    topY: row.maxY,
    bottomY: Math.round(row.minY * 100) / 100,
    outlineFt: Math.round(loops.length),
    openEdges: row.open,
    nonManifold: row.nonManifold,
    components: row.parts,
    outward: row.outward,
  };
  console.log(JSON.stringify(report));
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  if (row.open !== 0 || row.nonManifold !== 0 || row.parts !== 1 || !row.outward || Math.abs(row.thickness - THICK) > 0.05) {
    throw new Error("floor mesh missed a gate");
  }
  await writeObj(destPath, mesh);
  pointFloor("data/interpretation/lab/chunk-1-v4/stage-4-floor-v2.obj", row.area);
  console.log(`wrote floor in ${seconds}s`);
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
