/**
 * Weld stage-3b-connect.obj at 1e-4 ft and compare components to C5.
 * Measures the six gap connectors. Does not write meshes or chunks.json.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const BRIDGES = [
  { name: "3-1u", a: "occ-z15--3", b: "occ-z16--1u" },
  { name: "3-21", a: "occ-z15--3", b: "occ-z16--21" },
  { name: "1h-1u", a: "occ-z15--1h", b: "occ-z16--1u" },
  { name: "1h-21", a: "occ-z15--1h", b: "occ-z16--21" },
  { name: "2b-26", a: "occ-z17--2b", b: "occ-z17--26" },
  { name: "1q-2g", a: "occ-z16--1q", b: "occ-z17--2g" },
];

function weld(mesh: Mesh, tol: number): Mesh {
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

function openEdges(mesh: Mesh) {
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
  let open = 0;
  for (const count of map.values()) if (count !== 2) open += 1;
  return open;
}

function sectionAt(mesh: Mesh, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) {
  const p = mesh.positions, ix = mesh.indices;
  const hits: { w: number; h: number }[] = [];
  let ux = -dx * dy, uy = 1 - dy * dy, uz = -dz * dy;
  if (Math.hypot(ux, uy, uz) < 0.25) { ux = 1 - dx * dx; uy = -dy * dx; uz = -dz * dx; }
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const sx = dy * uz - dz * uy, sy = dz * ux - dx * uz, sz = dx * uy - dy * ux;
  for (let t = 0; t < ix.length; t += 3) {
    const verts = [ix[t], ix[t + 1], ix[t + 2]];
    const pts: { w: number; h: number; along: number }[] = [];
    for (let e = 0; e < 3; e += 1) {
      const a = verts[e] * 3, b = verts[(e + 1) % 3] * 3;
      const ax = p[a] - ox, ay = p[a + 1] - oy, az = p[a + 2] - oz;
      const bx = p[b] - ox, by = p[b + 1] - oy, bz = p[b + 2] - oz;
      const da = ax * dx + ay * dy + az * dz;
      const db = bx * dx + by * dy + bz * dz;
      if (da * db > 0) continue;
      if (Math.abs(da - db) < 1e-8) continue;
      const u = da / (da - db);
      if (u < -1e-4 || u > 1 + 1e-4) continue;
      const x = ax + (bx - ax) * u, y = ay + (by - ay) * u, z = az + (bz - az) * u;
      const along = x * dx + y * dy + z * dz;
      if (Math.abs(along) > 0.35) continue;
      pts.push({ w: x * sx + y * sy + z * sz, h: x * ux + y * uy + z * uz, along });
    }
    if (pts.length >= 2) hits.push(pts[0], pts[1]);
  }
  if (hits.length < 8) return null;
  let mx = 0, my = 0;
  for (const hit of hits) { mx += hit.w; my += hit.h; }
  mx /= hits.length; my /= hits.length;
  const radii = hits.map((hit) => Math.hypot(hit.w - mx, hit.h - my));
  const mean = radii.reduce((s, r) => s + r, 0) / radii.length;
  let variance = 0;
  for (const r of radii) variance += (r - mean) ** 2;
  const std = Math.sqrt(variance / radii.length);
  const bins = 16;
  const binR = new Array(bins).fill(0);
  const binN = new Array(bins).fill(0);
  for (const hit of hits) {
    const ang = Math.atan2(hit.h - my, hit.w - mx);
    const bin = Math.min(bins - 1, Math.floor(((ang + Math.PI) / (Math.PI * 2)) * bins));
    binR[bin] += Math.hypot(hit.w - mx, hit.h - my);
    binN[bin] += 1;
  }
  const ring = binR.map((sum, i) => binN[i] ? sum / binN[i] : 0).filter((r) => r > 0);
  const ringMean = ring.reduce((s, r) => s + r, 0) / Math.max(1, ring.length);
  let ringVar = 0;
  for (const r of ring) ringVar += (r - ringMean) ** 2;
  const ringStd = Math.sqrt(ringVar / Math.max(1, ring.length));
  const minR = Math.min(...ring);
  const maxR = Math.max(...ring);
  return {
    samples: hits.length,
    mean: Math.round(mean * 100) / 100,
    std: Math.round(std * 100) / 100,
    min: Math.round(minR * 100) / 100,
    max: Math.round(maxR * 100) / 100,
    ringStd: Math.round(ringStd * 100) / 100,
    ellipse: ring.length >= 8 && ringStd / ringMean < 0.06,
  };
}

async function main() {
  const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
  const t0 = Date.now();
  console.log("reading connect");
  const connect = weld(readObj(join(dir, "stage-3b-connect.obj")), 1e-4);
  const parts = componentsOf(connect).sort((a, b) => meshVolume(b) - meshVolume(a));
  console.log(`welded components ${parts.length} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log("reading c5");
  const c5 = readObj(join(dir, "stage-3-smooth-c5.obj"));
  const c5parts = componentsOf(c5);
  const { loadPosedCluster } = await import("../lib/interpretation/lab/walls-test-2/load-clusters");
  const ids = [
    "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
    "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
    "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
    "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
  ];
  const posed = ids.map((id) => ({ id, c: center(loadPosedCluster(id)) }));
  const labeled = c5parts.map((part) => {
    const c = center(part);
    const box = bounds(part);
    let best = posed[0], dist = Infinity;
    for (const item of posed) {
      const d = Math.hypot(item.c.x - c.x, item.c.y - c.y, item.c.z - c.z);
      if (d < dist) { dist = d; best = item; }
    }
    return { id: best.id, c, box, vol: meshVolume(part) };
  });
  const owned = new Map<number, string[]>();
  for (const item of labeled) {
    let host = -1;
    parts.forEach((part, index) => {
      const box = bounds(part);
      if (item.c.x >= box.minX - 3 && item.c.x <= box.maxX + 3 && item.c.z >= box.minZ - 3 && item.c.z <= box.maxZ + 3 && item.c.y >= box.minY - 6 && item.c.y <= box.maxY + 6) host = index;
    });
    const list = owned.get(host) ?? [];
    list.push(item.id);
    owned.set(host, list);
  }
  parts.forEach((part, index) => {
    const box = bounds(part);
    const names = (owned.get(index) ?? []).map((id) => id.split("--")[1]).join(" ");
    const open = openEdges(part);
    console.log(`CONNECT #${index} vol ${Math.round(meshVolume(part))} open ${open} verts ${part.positions.length / 3} box x ${box.minX.toFixed(1)}..${box.maxX.toFixed(1)} y ${box.minY.toFixed(1)}..${box.maxY.toFixed(1)} z ${box.minZ.toFixed(1)}..${box.maxZ.toFixed(1)} clusters ${names || "NONE"}`);
    const dx = box.maxX - box.minX, dy = box.maxY - box.minY, dz = box.maxZ - box.minZ;
    const cell = 0.5;
    const pad = 2.75 * 3 + cell * 2;
    const nx = Math.ceil((dx + pad * 2) / cell) + 1;
    const ny = Math.ceil((dy + pad * 2) / cell) + 1;
    const nz = Math.ceil((dz + pad * 2) / cell) + 1;
    console.log(`  grid0.5 ${nx}x${ny}x${nz} = ${(nx * ny * nz / 1e6).toFixed(2)}M`);
  });
  const missing = owned.get(-1) ?? [];
  console.log(`missing from connect: ${missing.map((id) => id.split("--")[1]).join(" ") || "none"}`);
  console.log(`c5 components ${c5parts.length}`);
  const byId = new Map(labeled.map((item) => [item.id, item]));
  const joints = JSON.parse(readFileSync(join(dir, "connect-joints.json"), "utf8")) as { pairs: { pair: string; clusterA: string; clusterB: string; x: number; y: number; z: number; widthFt: number; heightFt: number; gapFt: number; bridge: boolean }[] };
  for (const bridge of BRIDGES) {
    const meta = joints.pairs.find((pair) => pair.clusterA === bridge.a && pair.clusterB === bridge.b && pair.bridge);
    const A = byId.get(bridge.a), B = byId.get(bridge.b);
    if (!meta || !A || !B) { console.log(`${bridge.name} missing meta`); continue; }
    let dx = B.c.x - A.c.x, dy = B.c.y - A.c.y, dz = B.c.z - A.c.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    const mid = sectionAt(connect, meta.x, meta.y, meta.z, dx, dy, dz);
    const stations = [-0.35, -0.15, 0.15, 0.35].map((u) => {
      const gap = meta.gapFt;
      return sectionAt(connect, meta.x + dx * gap * u, meta.y + dy * gap * u, meta.z + dz * gap * u, dx, dy, dz);
    });
    console.log(`${bridge.name} gap ${meta.gapFt} spec ${meta.widthFt}x${meta.heightFt} mid ${JSON.stringify(mid)} stations ${JSON.stringify(stations)}`);
  }
  console.log(`done ${(Date.now() - t0) / 1000}s`);
}

void main();
