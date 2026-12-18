/**
 * Chunk 1 floor v6. The slab outline is the top-view silhouette of the whole
 * fused chunk, closed with the v4 radius and smoothed. The blend is the v4
 * smooth-union fillet: the v5 cove missed the closed-manifold gate.
 */
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { writePng } from "../lib/interpretation/lab/walls-test-2/draw";
import { loadPosedCluster, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";

const CELL = 0.5;
const BAND = 4;
const R_FT = 40;
const THICK = 0.5;
const CUT = 4;
const FILLET = 2;
const lab = join(process.cwd(), "data", "interpretation", "lab");
const dir = join(lab, "chunk-1-v4");
const sourcePath = join(dir, "stage-3b-connect-v3-repaired.obj");
const chunksPath = join(lab, "chunks.json");
const backupPath = join(lab, "chunks.backup-before-floor-v6.json");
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

function componentsOf(mesh: Mesh): Mesh[] {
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

function edt2(seedZero: Uint8Array, nx: number, nz: number) {
  const dist = new Float32Array(nx * nz);
  for (let i = 0; i < dist.length; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const nMax = Math.max(nx, nz);
  const f = new Float64Array(nMax), out = new Float64Array(nMax), zpar = new Float64Array(nMax + 1);
  const v = new Int32Array(nMax);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0; v[0] = 0; zpar[0] = -Infinity; zpar[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) { k -= 1; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k += 1; v[k] = q; zpar[k] = s; zpar[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q += 1) { while (zpar[k + 1] < q) k += 1; const d = q - v[k]; out[q] = d * d + f[v[k]]; }
    for (let t = 0; t < n; t += 1) push(t, out);
  };
  for (let z = 0; z < nz; z += 1) pass(nx, (t, into) => { into[t] = dist[t + nx * z]; }, (t, from) => { dist[t + nx * z] = from[t]; });
  for (let x = 0; x < nx; x += 1) pass(nz, (t, into) => { into[t] = dist[x + nx * t]; }, (t, from) => { dist[x + nx * t] = from[t]; });
  return dist;
}

function fillBetween(mask: Uint8Array, nx: number, nz: number, radius: number) {
  const { labels, count } = labelMask(mask, nx, nz);
  const out = new Uint8Array(mask);
  if (count < 2) return out;
  const r2 = radius * radius;
  const fields: Float32Array[] = [];
  for (let label = 1; label <= count; label += 1) {
    const seed = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i += 1) if (labels[i] === label) seed[i] = 1;
    fields.push(edt2(seed, nx, nz));
  }
  let added = 0;
  let nearest = 1e12;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i]) continue;
    let first = 1e12, second = 1e12;
    for (const field of fields) {
      const value = field[i];
      if (value < first) { second = first; first = value; }
      else if (value < second) second = value;
    }
    if (second < nearest) nearest = second;
    if (second <= r2) { out[i] = 1; added += 1; }
  }
  const after = labelMask(out, nx, nz);
  console.log(`fill added ${added} cells, closest pair ${Math.sqrt(Math.max(0, nearest)).toFixed(1)} cells, pieces ${after.count}`);
  if (after.count > 1) {
    let seed = 1;
    for (let label = 2; label <= after.count; label += 1) if (after.sizes[label] < after.sizes[seed]) seed = label;
    const dist = new Int32Array(out.length).fill(-1);
    const prev = new Int32Array(out.length).fill(-1);
    const queue = [];
    for (let i = 0; i < after.labels.length; i += 1) if (after.labels[i] === seed) { dist[i] = 0; queue.push(i); }
    let hit = -1;
    for (let q = 0; q < queue.length && hit < 0; q += 1) {
      const i = queue[q];
      const x = i % nx, z = Math.floor(i / nx);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
        const j = xx + nx * zz;
        if (dist[j] >= 0) continue;
        dist[j] = dist[i] + 1; prev[j] = i; queue.push(j);
        if (after.labels[j] > 0 && after.labels[j] !== seed) { hit = j; break; }
      }
    }
    if (hit >= 0) {
      const chain = [hit];
      let cursor = hit;
      while (prev[cursor] >= 0 && after.labels[prev[cursor]] !== seed) { cursor = prev[cursor]; chain.push(cursor); }
      const mid = chain[chain.length >> 1];
      let first = 1e12, second = 1e12;
      for (const field of fields) {
        const value = field[mid];
        if (value < first) { second = first; first = value; }
        else if (value < second) second = value;
      }
      console.log(`  nearest remaining chain ${chain.length} cells, mid second ${Math.sqrt(Math.max(0, second)).toFixed(1)} out ${out[mid]}`);
    }
  }
  return out;
}

function dilate(mask: Uint8Array, nx: number, nz: number, radius: number) {
  const dist = edt2(mask, nx, nz);
  const r2 = radius * radius;
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) if (dist[i] <= r2) out[i] = 1;
  return out;
}

function erode(mask: Uint8Array, nx: number, nz: number, radius: number) {
  const off = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) if (!mask[i]) off[i] = 1;
  const dist = edt2(off, nx, nz);
  const r2 = radius * radius;
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) if (dist[i] >= r2) out[i] = 1;
  return out;
}

function closeMask(mask: Uint8Array, nx: number, nz: number, radius: number) {
  const closed = erode(dilate(mask, nx, nz, radius), nx, nz, Math.max(1, radius - 1));
  for (let i = 0; i < mask.length; i += 1) if (mask[i]) closed[i] = 1;
  return closed;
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

function dropSpecks(mask: Uint8Array, nx: number, nz: number) {
  const { labels, sizes } = labelMask(mask, nx, nz);
  for (let i = 0; i < mask.length; i += 1) if (labels[i] && sizes[labels[i]] < 24) mask[i] = 0;
}

function fillHoles(mask: Uint8Array, nx: number, nz: number) {
  const outside = new Uint8Array(mask.length);
  const queue: number[] = [];
  const push = (x: number, z: number) => {
    if (x < 0 || z < 0 || x >= nx || z >= nz) return;
    const i = x + nx * z;
    if (outside[i] || mask[i]) return;
    outside[i] = 1;
    queue.push(i);
  };
  for (let x = 0; x < nx; x += 1) { push(x, 0); push(x, nz - 1); }
  for (let z = 0; z < nz; z += 1) { push(0, z); push(nx - 1, z); }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q], x = i % nx, z = Math.floor(i / nx);
    push(x + 1, z); push(x - 1, z); push(x, z + 1); push(x, z - 1);
  }
  let holes = 0;
  for (let i = 0; i < mask.length; i += 1) if (!mask[i] && !outside[i]) { mask[i] = 1; holes += 1; }
  return holes;
}

function resampleLoop(loop: { x: number; z: number }[], spacing: number) {
  if (loop.length < 4) return loop;
  const out = [loop[0]];
  let run = 0;
  for (let i = 1; i <= loop.length; i += 1) {
    const a = loop[(i - 1) % loop.length], b = loop[i % loop.length];
    run += Math.hypot(b.x - a.x, b.z - a.z);
    if (run >= spacing) { out.push(b); run = 0; }
  }
  return out.length > 8 ? out : loop;
}

function pullToWall(x: number, z: number, footDist: Float32Array, ox: number, oz: number, nx: number, nz: number) {
  const i0 = Math.round((x - ox) / CELL), j0 = Math.round((z - oz) / CELL);
  let best = Infinity, bx = x, bz = z;
  for (let dz = -48; dz <= 48; dz += 1) for (let dx = -48; dx <= 48; dx += 1) {
    const xx = i0 + dx, zz = j0 + dz;
    if (xx < 0 || zz < 0 || xx >= nx || zz >= nz || footDist[xx + nx * zz] > 0.05) continue;
    const px = ox + xx * CELL, pz = oz + zz * CELL;
    const d = Math.hypot(px - x, pz - z);
    if (d < best) { best = d; bx = px; bz = pz; }
  }
  if (best === Infinity) return { x, z };
  const dx = x - bx, dz = z - bz;
  const len = Math.hypot(dx, dz) || 1;
  return { x: bx + (dx / len) * 0.2, z: bz + (dz / len) * 0.2 };
}

function componentFields(mask: Uint8Array, nx: number, nz: number) {
  const { labels, count } = labelMask(mask, nx, nz);
  const fields: Float32Array[] = [];
  for (let label = 1; label <= count; label += 1) {
    const seed = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i += 1) if (labels[i] === label) seed[i] = 1;
    const dist = edt2(seed, nx, nz);
    for (let i = 0; i < dist.length; i += 1) dist[i] = Math.sqrt(Math.max(0, dist[i])) * CELL;
    fields.push(dist);
  }
  return fields;
}

function nearestTwo(fields: Float32Array[], index: number) {
  let first = 1e12, second = 1e12;
  for (const field of fields) {
    const value = field[index];
    if (value < first) { second = first; first = value; }
    else if (value < second) second = value;
  }
  return { first, second };
}

function constrainOutline(loop: { x: number; z: number }[], fields: Float32Array[], footDist: Float32Array, ox: number, oz: number, nx: number, nz: number) {
  let area = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const j = (i + 1) % loop.length;
    area += loop[i].x * loop[j].z - loop[j].x * loop[i].z;
  }
  let cur = resampleLoop(loop.map((p) => ({ x: p.x, z: p.z })), 2.4);
  if (area < 0) cur.reverse();
  const at = (x: number, z: number) => {
    const i = Math.max(0, Math.min(nx - 1, Math.round((x - ox) / CELL)));
    const j = Math.max(0, Math.min(nz - 1, Math.round((z - oz) / CELL)));
    return nearestTwo(fields, i + nx * j);
  };
  let wall = cur.map((p) => {
    const near = at(p.x, p.z);
    return near.first <= 1.2 || near.second > near.first + 8;
  });
  const firstWall = wall.indexOf(true);
  if (firstWall < 0) throw new Error("outline never meets a cluster wall");
  if (firstWall > 0) {
    cur = cur.slice(firstWall).concat(cur.slice(0, firstWall));
    wall = wall.slice(firstWall).concat(wall.slice(0, firstWall));
  }
  for (let pass = 0; pass < 4; pass += 1) {
    const next = cur.map((p, i) => {
      if (!wall[i]) return p;
      const ia = (i + cur.length - 1) % cur.length;
      const ib = (i + 1) % cur.length;
      if (!wall[ia] || !wall[ib]) return p;
      const a = cur[ia], b = cur[ib];
      return { x: p.x * 0.5 + (a.x + b.x) * 0.25, z: p.z * 0.5 + (a.z + b.z) * 0.25 };
    });
    for (let i = 0; i < cur.length; i += 1) if (wall[i]) cur[i] = pullToWall(next[i].x, next[i].z, footDist, ox, oz, nx, nz);
  }
  let maxBulge = 0;
  let i = 0;
  while (i < cur.length) {
    if (wall[i]) { i += 1; continue; }
    const start = i;
    while (i < cur.length && !wall[i]) i += 1;
    const end = i;
    const prev = cur[(start - 1 + cur.length) % cur.length];
    const next = cur[end % cur.length];
    const dx = next.x - prev.x, dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    const outX = dz / len, outZ = -dx / len;
    const count = end - start;
    for (let k = 0; k < count; k += 1) {
      const t = (k + 1) / (count + 1);
      const wave = Math.sin(Math.PI * t) * (0.7 + 0.3 * Math.sin(Math.PI * t * 0.85 + 0.6));
      const bulge = Math.min(2.8, 0.6 + 1.8 * wave);
      if (bulge > maxBulge) maxBulge = bulge;
      cur[start + k] = { x: prev.x + dx * t + outX * bulge, z: prev.z + dz * t + outZ * bulge };
    }
  }
  return { loop: cur, maxBulge };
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

function zoneMask(ox: number, oz: number, nx: number, nz: number) {
  const catalogue = JSON.parse(readFileSync(chunksPath, "utf8")) as {
    chunks: { id: string; zones?: { id: string; points: { x: number; z: number }[] }[] }[];
  };
  const mask = new Uint8Array(nx * nz);
  const chunk = catalogue.chunks.find((item) => item.id === "chunk-1");
  for (const id of ZONE_IDS) {
    const zone = chunk?.zones?.find((item) => item.id === id);
    if (!zone || zone.points.length < 3) throw new Error(`zone ${id} missing`);
    fillPoly(zone.points, mask, ox, oz, nx, nz);
  }
  return mask;
}

function stamp(mask: Uint8Array, ox: number, oz: number, nx: number, nz: number, x: number, z: number, radius: number) {
  const r = Math.ceil(radius / CELL);
  const i0 = Math.max(0, Math.floor((x - ox) / CELL) - r);
  const i1 = Math.min(nx - 1, Math.ceil((x - ox) / CELL) + r);
  const j0 = Math.max(0, Math.floor((z - oz) / CELL) - r);
  const j1 = Math.min(nz - 1, Math.ceil((z - oz) / CELL) + r);
  for (let j = j0; j <= j1; j += 1) for (let i = i0; i <= i1; i += 1) {
    const cx = ox + (i + 0.5) * CELL, cz = oz + (j + 0.5) * CELL;
    if ((cx - x) ** 2 + (cz - z) ** 2 <= radius * radius) mask[i + nx * j] = 1;
  }
}

function joinFarPieces(mask: Uint8Array, zone: Uint8Array, ox: number, oz: number, nx: number, nz: number) {
  let links = 0;
  let narrow = 0;
  for (let guard = 0; guard < 24; guard += 1) {
    const { labels, count, sizes } = labelMask(mask, nx, nz);
    if (count <= 1) return { links, narrow, pieces: count };
    let seed = 1;
    for (let label = 2; label <= count; label += 1) if (sizes[label] < sizes[seed]) seed = label;
    const prev = new Int32Array(mask.length).fill(-1);
    const dist = new Int32Array(mask.length).fill(1e9);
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
          const step = mask[j] || zone[j] ? 1 : 8;
          push(j, cost + step, i);
        }
      }
    }
    if (hit < 0) return { links, narrow, pieces: count };
    const path: { x: number; z: number }[] = [];
    let steps = 0;
    let cursor = hit;
    const seen = new Set<number>();
    while (!seen.has(cursor)) {
      seen.add(cursor);
      if (!mask[cursor]) steps += 1;
      path.push({ x: ox + (cursor % nx + 0.5) * CELL, z: oz + (Math.floor(cursor / nx) + 0.5) * CELL });
      if (labels[cursor] === seed) break;
      cursor = prev[cursor];
      if (cursor < 0) break;
    }
    const gap = steps * CELL;
    const span = Math.hypot(path[0].x - path[path.length - 1].x, path[0].z - path[path.length - 1].z);
    const narrowLink = gap > 30;
    if (narrowLink) narrow += 1;
    let length = 0;
    for (let i = 1; i < path.length; i += 1) {
      const a = path[i - 1], b = path[i];
      const dx = b.x - a.x, dz = b.z - a.z;
      const step = Math.hypot(dx, dz) || 1;
      const side = 1.1 * Math.sin(length / 21);
      const radius = narrowLink ? 4.5 + 0.4 * Math.sin(length / 17) : 12 + 0.5 * Math.sin(length / 19);
      stamp(mask, ox, oz, nx, nz, (a.x + b.x) / 2 + (-dz / step) * side, (a.z + b.z) / 2 + (dx / step) * side, radius);
      length += step;
    }
    links += 1;
    console.log(`  link gap ${gap.toFixed(1)} ft span ${span.toFixed(1)} ${narrowLink ? "narrow" : "close"}`);
  }
  return { links, narrow, pieces: labelMask(mask, nx, nz).count };
}

function traceLoops(mask: Uint8Array, ox: number, oz: number, nx: number, nz: number) {
  const next = new Map<string, string>();
  const point = (x: number, z: number) => `${x},${z}`;
  const add = (x0: number, z0: number, x1: number, z1: number) => next.set(point(x0, z0), point(x1, z1));
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!mask[x + nx * z]) continue;
    if (x + 1 >= nx || !mask[x + 1 + nx * z]) add(x + 1, z, x + 1, z + 1);
    if (x - 1 < 0 || !mask[x - 1 + nx * z]) add(x, z + 1, x, z);
    if (z + 1 >= nz || !mask[x + nx * (z + 1)]) add(x + 1, z + 1, x, z + 1);
    if (z - 1 < 0 || !mask[x + nx * (z - 1)]) add(x, z, x + 1, z);
  }
  const used = new Set<string>();
  const loops: { x: number; z: number }[][] = [];
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop: { x: number; z: number }[] = [];
    let cursor: string | undefined = start;
    while (cursor && !used.has(cursor)) {
      used.add(cursor);
      const [x, z] = cursor.split(",").map(Number);
      loop.push({ x: ox + x * CELL, z: oz + z * CELL });
      cursor = next.get(cursor);
      if (cursor === start) break;
    }
    if (loop.length > 6) loops.push(loop);
  }
  return loops;
}

function footprintDistance(mask: Uint8Array, nx: number, nz: number) {
  const dist = edt2(mask, nx, nz);
  for (let i = 0; i < dist.length; i += 1) dist[i] = Math.sqrt(Math.max(0, dist[i])) * CELL;
  return dist;
}

function smoothLoops(loops: { x: number; z: number }[][], footDist: Float32Array, ox: number, oz: number, nx: number, nz: number) {
  const at = (x: number, z: number) => {
    const i = Math.max(0, Math.min(nx - 1, Math.round((x - ox) / CELL)));
    const j = Math.max(0, Math.min(nz - 1, Math.round((z - oz) / CELL)));
    return footDist[i + nx * j];
  };
  return loops.map((loop) => {
    let cur = loop.map((p) => ({ ...p }));
    for (let pass = 0; pass < 6; pass += 1) {
      cur = cur.map((p, i) => {
        const a = cur[(i + cur.length - 1) % cur.length];
        const b = cur[(i + 1) % cur.length];
        let x = p.x * 0.5 + (a.x + b.x) * 0.25;
        let z = p.z * 0.5 + (a.z + b.z) * 0.25;
        const moved = Math.hypot(x - p.x, z - p.z);
        if (moved > 0.4) { const s = 0.4 / moved; x = p.x + (x - p.x) * s; z = p.z + (z - p.z) * s; }
        const dist = at(x, z);
        if (dist > 0.5 && dist < 2.2) {
          const i0 = Math.round((x - ox) / CELL), j0 = Math.round((z - oz) / CELL);
          let best = dist, bx = x, bz = z;
          for (let dz = -3; dz <= 3; dz += 1) for (let dx = -3; dx <= 3; dx += 1) {
            const xx = i0 + dx, zz = j0 + dz;
            if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
            if (footDist[xx + nx * zz] > 0.2) continue;
            const px = ox + xx * CELL, pz = oz + zz * CELL;
            const d = Math.hypot(px - x, pz - z);
            if (d < best) { best = d; bx = px; bz = pz; }
          }
          if (best < dist) {
            const keep = 0.35 / Math.max(dist, 0.35);
            x = bx + (x - bx) * keep;
            z = bz + (z - bz) * keep;
          }
        }
        if (at(x, z) > 0.5 && at(x, z) <= 1.05) {
          const i0 = Math.round((x - ox) / CELL), j0 = Math.round((z - oz) / CELL);
          let best = Infinity, bx = x, bz = z;
          for (let dz = -4; dz <= 4; dz += 1) for (let dx = -4; dx <= 4; dx += 1) {
            const xx = i0 + dx, zz = j0 + dz;
            if (xx < 0 || zz < 0 || xx >= nx || zz >= nz || footDist[xx + nx * zz] > 0.05) continue;
            const d = Math.hypot(ox + xx * CELL - x, oz + zz * CELL - z);
            if (d < best) { best = d; bx = ox + xx * CELL; bz = oz + zz * CELL; }
          }
          if (best < Infinity) { x = bx; z = bz; }
        }
        return { x, z };
      });
    }
    const spaced: { x: number; z: number }[] = [cur[0]];
    let run = 0;
    for (let i = 1; i < cur.length; i += 1) {
      run += Math.hypot(cur[i].x - cur[i - 1].x, cur[i].z - cur[i - 1].z);
      if (run >= 1.4) { spaced.push(cur[i]); run = 0; }
    }
    if (spaced.length > 5) return spaced;
    return cur;
  });
}

function tagLoops(loops: { x: number; z: number }[][], footDist: Float32Array, ox: number, oz: number, nx: number, nz: number) {
  const at = (x: number, z: number) => {
    const i = Math.max(0, Math.min(nx - 1, Math.round((x - ox) / CELL)));
    const j = Math.max(0, Math.min(nz - 1, Math.round((z - oz) / CELL)));
    return footDist[i + nx * j];
  };
  let wall = 0, glass = 0, outline = 0, maxWall = 0;
  const tagged = loops.map((loop) => loop.map((p, i) => {
    const n = loop[(i + 1) % loop.length];
    const length = Math.hypot(n.x - p.x, n.z - p.z);
    const dist = Math.max(at(p.x, p.z), at(n.x, n.z));
    const tag = dist > 0.55 ? "glass" : "wall";
    outline += length;
    if (tag === "glass") glass += length;
    else { wall += length; if (dist > maxWall) maxWall = dist; }
    return { x: Math.round(p.x * 100) / 100, z: Math.round(p.z * 100) / 100, tag };
  }));
  return { tagged, wall, glass, outline, maxWall };
}

function sealDiagonals(mask: Uint8Array, nx: number, nz: number) {
  for (let pass = 0; pass < 4; pass += 1) {
    const add: number[] = [];
    for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
      const i = x + nx * z;
      if (mask[i]) continue;
      let neighbors = 0;
      if (mask[i - 1]) neighbors += 1;
      if (mask[i + 1]) neighbors += 1;
      if (mask[i - nx]) neighbors += 1;
      if (mask[i + nx]) neighbors += 1;
      if (neighbors >= 2) add.push(i);
    }
    for (const i of add) mask[i] = 1;
  }
}

function plateMesh(mask: Uint8Array, ox: number, oz: number, nx: number, nz: number): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const vid = new Int32Array((nx + 1) * (nz + 1) * 2);
  vid.fill(-1);
  const cornerOf: number[] = [];
  const use = (x: number, z: number, top: number) => {
    const slot = (x + (nx + 1) * z) * 2 + top;
    if (vid[slot] >= 0) return vid[slot];
    const id = positions.length / 3;
    vid[slot] = id;
    positions.push(ox + x * CELL, top ? 0 : -THICK, oz + z * CELL);
    cornerOf.push(x, z);
    return id;
  };
  const edges = new Map<string, { a: number; b: number; n: number }>();
  const note = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const slot = edges.get(key);
    if (slot) slot.n += 1;
    else edges.set(key, { a, b, n: 1 });
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!mask[x + nx * z]) continue;
    const a = use(x, z, 1), b = use(x + 1, z, 1), c = use(x + 1, z + 1, 1), d = use(x, z + 1, 1);
    indices.push(a, d, b, b, d, c);
    note(a, d); note(d, b); note(b, a); note(b, d); note(d, c); note(c, b);
    const e = use(x, z, 0), f = use(x + 1, z, 0), g = use(x + 1, z + 1, 0), h = use(x, z + 1, 0);
    indices.push(e, f, h, f, g, h);
  }
  for (const edge of edges.values()) {
    if (edge.n !== 1) continue;
    const ax = cornerOf[edge.a * 2], az = cornerOf[edge.a * 2 + 1];
    const bx = cornerOf[edge.b * 2], bz = cornerOf[edge.b * 2 + 1];
    indices.push(edge.a, use(bx, bz, 0), edge.b, edge.a, use(ax, az, 0), use(bx, bz, 0));
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function splitPinches(mesh: Mesh): Mesh {
  const ix = mesh.indices;
  const groups = new Map<string, number[]>();
  const add = (a: number, b: number, face: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const list = groups.get(key);
    if (list) list.push(face); else groups.set(key, [face]);
  };
  for (let face = 0; face < ix.length; face += 3) add(ix[face], ix[face + 1], face), add(ix[face + 1], ix[face + 2], face), add(ix[face + 2], ix[face], face);
  const positions = [...mesh.positions];
  const indices = [...ix];
  const clone = (vertex: number) => {
    const id = positions.length / 3;
    positions.push(positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
    return id;
  };
  for (const [key, faces] of groups) {
    if (faces.length <= 2) continue;
    const [a, b] = key.split(",").map(Number);
    for (let extra = 2; extra < faces.length; extra += 2) {
      const ca = clone(a), cb = clone(b);
      for (let k = extra; k < Math.min(faces.length, extra + 2); k += 1) {
        const face = faces[k];
        for (let t = 0; t < 3; t += 1) {
          if (indices[face + t] === a) indices[face + t] = ca;
          else if (indices[face + t] === b) indices[face + t] = cb;
        }
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function line(rgb: Buffer, width: number, height: number, x0: number, y0: number, x1: number, y1: number, color: [number, number, number], thick: number) {
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx - dy, x = x0, y = y0;
  const plot = (px: number, py: number) => {
    for (let oy = -thick; oy <= thick; oy += 1) for (let ox = -thick; ox <= thick; ox += 1) {
      const xx = px + ox, yy = py + oy;
      if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
      const i = (yy * width + xx) * 3;
      rgb[i] = color[0]; rgb[i + 1] = color[1]; rgb[i + 2] = color[2];
    }
  };
  for (let guard = 0; guard < width + height + 4; guard += 1) {
    plot(x, y);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
  }
}

function drawPlan(file: string, slab: Uint8Array, foot: Uint8Array, loops: { x: number; z: number; tag: string }[][], ox: number, oz: number, nx: number, nz: number) {
  const width = 1600;
  const height = Math.max(240, Math.round(width * (nz / nx)));
  const rgb = Buffer.alloc(width * height * 3);
  const sx = (width - 24) / (nx * CELL);
  const sy = (height - 24) / (nz * CELL);
  const scale = Math.min(sx, sy);
  const X = (x: number) => Math.round(12 + (x - ox) * scale);
  const Y = (z: number) => Math.round(height - 12 - (z - oz) * scale);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!slab[x + nx * z] && !foot[x + nx * z]) continue;
    const px = X(ox + x * CELL), py = Y(oz + (z + 1) * CELL);
    const shade = foot[x + nx * z] ? 88 : 236;
    const x1 = Math.min(width, X(ox + (x + 1) * CELL));
    const y1 = Math.min(height, Y(oz + z * CELL));
    for (let yy = Math.max(0, py); yy <= y1; yy += 1) for (let xx = Math.max(0, px); xx <= x1; xx += 1) {
      const i = (yy * width + xx) * 3;
      rgb[i] = shade; rgb[i + 1] = shade; rgb[i + 2] = shade;
    }
  }
  for (const loop of loops) for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    line(rgb, width, height, X(a.x), Y(a.z), X(b.x), Y(b.z), [236, 236, 236], 0);
  }
  for (const loop of loops) for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    if (a.tag !== "glass" && b.tag !== "glass") continue;
    line(rgb, width, height, X(a.x), Y(a.z), X(b.x), Y(b.z), [199, 126, 95], 1);
  }
  writePng(file, width, height, rgb);
}

function clipMesh(mesh: Mesh, yCut: number, keepAbove: boolean): Mesh {
  const p = mesh.positions, ix = mesh.indices;
  const positions: number[] = [];
  const indices: number[] = [];
  const inside = (y: number) => keepAbove ? y >= yCut - 1e-5 : y <= yCut + 1e-5;
  for (let t = 0; t < ix.length; t += 3) {
    const verts = [0, 1, 2].map((k) => {
      const v = ix[t + k] * 3;
      return [p[v], p[v + 1], p[v + 2]];
    });
    const out: number[][] = [];
    for (let i = 0; i < verts.length; i += 1) {
      const s = verts[i], e = verts[(i + 1) % verts.length];
      const sIn = inside(s[1]), eIn = inside(e[1]);
      if (sIn && eIn) out.push(e);
      else if (sIn && !eIn) {
        const u = (yCut - s[1]) / (e[1] - s[1] || 1e-9);
        out.push([s[0] + (e[0] - s[0]) * u, yCut, s[2] + (e[2] - s[2]) * u]);
      } else if (!sIn && eIn) {
        const u = (yCut - s[1]) / (e[1] - s[1] || 1e-9);
        out.push([s[0] + (e[0] - s[0]) * u, yCut, s[2] + (e[2] - s[2]) * u]);
        out.push(e);
      }
    }
    if (out.length < 3) continue;
    const base = positions.length / 3;
    for (const v of out) positions.push(v[0], v[1], v[2]);
    for (let k = 1; k < out.length - 1; k += 1) indices.push(base, base + k, base + k + 1);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function boundaryLoops(mesh: Mesh) {
  const ix = mesh.indices;
  const count = new Map<string, number>();
  const keyOf = (a: number, b: number) => a < b ? `${a},${b}` : `${b},${a}`;
  const bump = (a: number, b: number) => count.set(keyOf(a, b), (count.get(keyOf(a, b)) ?? 0) + 1);
  for (let i = 0; i < ix.length; i += 3) bump(ix[i], ix[i + 1]), bump(ix[i + 1], ix[i + 2]), bump(ix[i + 2], ix[i]);
  const next = new Map<number, number>();
  const add = (a: number, b: number) => { if (count.get(keyOf(a, b)) === 1) next.set(a, b); };
  for (let i = 0; i < ix.length; i += 3) add(ix[i], ix[i + 1]), add(ix[i + 1], ix[i + 2]), add(ix[i + 2], ix[i]);
  const used = new Set<number>();
  const loops: number[][] = [];
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop: number[] = [];
    let cur = start;
    for (let guard = 0; guard < ix.length && !used.has(cur); guard += 1) {
      used.add(cur);
      loop.push(cur);
      const nxt = next.get(cur);
      if (nxt === undefined || nxt === start) break;
      cur = nxt;
    }
    if (loop.length > 3) loops.push(loop);
  }
  return loops;
}

function loopCenter(mesh: Mesh, loop: number[]) {
  let x = 0, z = 0;
  for (const v of loop) { x += mesh.positions[v * 3]; z += mesh.positions[v * 3 + 2]; }
  return { x: x / loop.length, z: z / loop.length };
}

function stitchLoops(upper: Mesh, lower: Mesh) {
  const up = boundaryLoops(upper);
  const lo = boundaryLoops(lower);
  console.log(`stitch loops upper ${up.length} lower ${lo.length}`);
  const base = upper.positions.length / 3;
  const positions = new Float32Array(upper.positions.length + lower.positions.length);
  positions.set(upper.positions, 0);
  positions.set(lower.positions, upper.positions.length);
  const indices: number[] = [...upper.indices];
  for (const index of lower.indices) indices.push(index + base);
  const extra: number[] = [];
  const used = new Set<number>();
  for (const lowerLoop of lo) {
    const c = loopCenter(lower, lowerLoop);
    let best = -1, bestD = Infinity;
    up.forEach((loop, index) => {
      if (used.has(index)) return;
      const o = loopCenter(upper, loop);
      const d = Math.hypot(o.x - c.x, o.z - c.z);
      if (d < bestD) { bestD = d; best = index; }
    });
    if (best < 0 || bestD > 40) continue;
    used.add(best);
    const A = up[best];
    let B = lowerLoop.map((index) => index + base);
    const area = (loop: number[]) => {
      let sum = 0;
      for (let i = 0; i < loop.length; i += 1) {
        const j = (i + 1) % loop.length;
        sum += positions[loop[i] * 3] * positions[loop[j] * 3 + 2] - positions[loop[j] * 3] * positions[loop[i] * 3 + 2];
      }
      return sum;
    };
    if (area(A) * area(B) > 0) B = [...B].reverse();
    let j0 = 0, jBest = Infinity;
    for (let j = 0; j < A.length; j += 1) {
      const d = Math.hypot(positions[A[j] * 3] - positions[B[0] * 3], positions[A[j] * 3 + 2] - positions[B[0] * 3 + 2]);
      if (d < jBest) { jBest = d; j0 = j; }
    }
    const n = B.length, m = A.length;
    const dist = (bi: number, aj: number) => Math.hypot(positions[B[bi] * 3] - positions[A[aj] * 3], positions[B[bi] * 3 + 2] - positions[A[aj] * 3 + 2]);
    const local: number[] = [];
    let i = 0, j = j0, iMoves = 0, jMoves = 0, guard = 0;
    while ((iMoves < n || jMoves < m) && guard < n + m + 4) {
      guard += 1;
      const ni = (i + 1) % n, nj = (j + 1) % m;
      if (iMoves < n && (jMoves >= m || dist(ni, j) <= dist(i, nj))) {
        local.push(B[i], B[ni], A[j]); i = ni; iMoves += 1;
      } else {
        local.push(B[i], A[nj], A[j]); j = nj; jMoves += 1;
      }
    }
    const cc = loopCenter(upper, A);
    let agree = 0, disagree = 0;
    for (let t = 0; t + 2 < local.length; t += 12) {
      const a = local[t] * 3, b = local[t + 1] * 3, c = local[t + 2] * 3;
      const nx0 = (positions[b + 1] - positions[a + 1]) * (positions[c + 2] - positions[a + 2]) - (positions[b + 2] - positions[a + 2]) * (positions[c + 1] - positions[a + 1]);
      const nz0 = (positions[b] - positions[a]) * (positions[c + 1] - positions[a + 1]) - (positions[b + 1] - positions[a + 1]) * (positions[c] - positions[a]);
      const mx = (positions[a] + positions[b] + positions[c]) / 3;
      const mz = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
      if (nx0 * (mx - cc.x) + nz0 * (mz - cc.z) >= 0) agree += 1; else disagree += 1;
    }
    if (disagree > agree) {
      for (let t = 0; t + 2 < local.length; t += 3) { const swap = local[t + 1]; local[t + 1] = local[t + 2]; local[t + 2] = swap; }
    }
    extra.push(...local);
  }
  const all = new Uint32Array(indices.length + extra.length);
  all.set(indices);
  extra.forEach((value, index) => { all[indices.length + index] = value; });
  return { positions, indices: all };
}

function idOf(nx: number, ny: number, x: number, y: number, z: number) {
  return x + nx * (y + ny * z);
}

function edt3(seedZero: Uint8Array, nx: number, ny: number, nz: number) {
  const vol = nx * ny * nz;
  const dist = new Float32Array(vol);
  for (let i = 0; i < vol; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const maxN = Math.max(nx, ny, nz);
  const f = new Float64Array(maxN), out = new Float64Array(maxN), zpar = new Float64Array(maxN + 1);
  const v = new Int32Array(maxN);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0; v[0] = 0; zpar[0] = -Infinity; zpar[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) { k -= 1; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k += 1; v[k] = q; zpar[k] = s; zpar[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q += 1) { while (zpar[k + 1] < q) k += 1; const d = q - v[k]; out[q] = d * d + f[v[k]]; }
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

function occupy(mesh: Mesh, ox: number, oy: number, oz: number, nx: number, ny: number, nz: number, seedTop: boolean) {
  const shell = new Uint8Array(nx * ny * nz);
  const p = mesh.positions, ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / CELL), j = Math.round((y - oy) / CELL), k = Math.round((z - oz) / CELL);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    shell[idOf(nx, ny, i, j, k)] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const y0 = p[a + 1], y1 = p[b + 1], y2 = p[c + 1];
    if (y0 > oy + ny * CELL + 1 && y1 > oy + ny * CELL + 1 && y2 > oy + ny * CELL + 1) continue;
    if (y0 < oy - 1 && y1 < oy - 1 && y2 < oy - 1) continue;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cx = p[c], cy = p[c + 1], cz = p[c + 2];
    const edge = Math.max(Math.hypot(bx - ax, by - ay, bz - az), Math.hypot(cx - ax, cy - ay, cz - az), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (CELL * 0.28)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + (bx - ax) * su + (cx - ax) * sv, ay + (by - ay) * su + (cy - ay) * sv, az + (bz - az) * su + (cz - az) * sv);
    }
  }
  const barrier = new Uint8Array(shell.length);
  for (let i = 0; i < shell.length; i += 1) if (shell[i]) {
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) continue;
      barrier[idOf(nx, ny, xx, yy, zz)] = 1;
    }
  }
  const outside = new Uint8Array(shell.length);
  const queue = new Int32Array(shell.length);
  let qt = 0;
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = idOf(nx, ny, x, y, z);
    if (outside[i] || barrier[i]) return;
    outside[i] = 1;
    queue[qt] = i;
    qt += 1;
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    push(x, 0, z);
    if (seedTop) push(x, ny - 1, z);
  }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) { push(x, y, 0); push(x, y, nz - 1); }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) { push(0, y, z); push(nx - 1, y, z); }
  for (let q = 0; q < qt; q += 1) {
    const i = queue[q], x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  for (let i = 0; i < solid.length; i += 1) solid[i] = outside[i] ? 0 : 1;
  const peeled = new Uint8Array(solid.length);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    const i = idOf(nx, ny, x, y, z);
    if (!solid[i]) continue;
    let exposed = false;
    for (let dz = -1; dz <= 1 && !exposed; dz += 1) for (let dy = -1; dy <= 1 && !exposed; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      if (!solid[idOf(nx, ny, x + dx, y + dy, z + dz)]) exposed = true;
    }
    if (!exposed) peeled[i] = 1;
  }
  return peeled;
}

function sdfFrom(solid: Uint8Array, nx: number, ny: number, nz: number) {
  const outside = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) outside[i] = solid[i] ? 0 : 1;
  const insideDist = edt3(outside, nx, ny, nz);
  const sdf = new Float32Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i]) sdf[i] = -Math.sqrt(Math.max(0, insideDist[i])) * CELL;
  const outsideDist = edt3(solid, nx, ny, nz);
  for (let i = 0; i < solid.length; i += 1) if (!solid[i]) sdf[i] = Math.sqrt(Math.max(0, outsideDist[i])) * CELL;
  return sdf;
}

function signedPlan(mask: Uint8Array, nx: number, nz: number) {
  const outside = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) outside[i] = mask[i] ? 0 : 1;
  const toOut = edt2(outside, nx, nz);
  const toMask = edt2(mask, nx, nz);
  const signed = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) signed[i] = mask[i] ? -Math.sqrt(Math.max(0, toOut[i])) * CELL : Math.sqrt(Math.max(0, toMask[i])) * CELL;
  return signed;
}

function samplePlan(field: Float32Array, ox: number, oz: number, nx: number, nz: number, x: number, z: number) {
  const fx = (x - ox) / CELL, fz = (z - oz) / CELL;
  const x0 = Math.floor(fx), z0 = Math.floor(fz);
  const tx = fx - x0, tz = fz - z0;
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= nx || j >= nz) ? 40 : field[i + nx * j];
  return at(x0, z0) * (1 - tx) * (1 - tz) + at(x0 + 1, z0) * tx * (1 - tz) + at(x0, z0 + 1) * (1 - tx) * tz + at(x0 + 1, z0 + 1) * tx * tz;
}

function slabDistance(plan: number, y: number) {
  const dy = y > 0 ? y : y < -THICK ? -THICK - y : -Math.min(y + THICK, -y);
  if (plan > 0 && dy > 0) return Math.hypot(plan, dy);
  return Math.max(plan, dy);
}

function smoothMin(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function surfaceNets(ox: number, oy: number, oz: number, nx: number, ny: number, nz: number, sdf: Float32Array, yMax: number): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const vert = new Int32Array(sdf.length);
  vert.fill(-1);
  const corner = (x: number, y: number, z: number) => sdf[idOf(nx, ny, x, y, z)];
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    if (oy + (y + 1) * CELL < -THICK - 1 || oy + y * CELL > yMax) continue;
    let neg = false, pos = false, ax = 0, ay = 0, az = 0, count = 0;
    const vals = [0, 1].flatMap((dz) => [0, 1].flatMap((dy) => [0, 1].map((dx) => corner(x + dx, y + dy, z + dz))));
    for (const value of vals) if (value < 0) neg = true; else pos = true;
    if (!neg || !pos) continue;
    const edges: [number, number, number, number, number, number][] = [
      [0, 0, 0, 1, 0, 0], [1, 0, 0, 1, 1, 0], [0, 1, 0, 1, 1, 0], [0, 0, 0, 0, 1, 0],
      [0, 0, 1, 1, 0, 1], [1, 0, 1, 1, 1, 1], [0, 1, 1, 1, 1, 1], [0, 0, 1, 0, 1, 1],
      [0, 0, 0, 0, 0, 1], [1, 0, 0, 1, 0, 1], [0, 1, 0, 0, 1, 1], [1, 1, 0, 1, 1, 1],
    ];
    for (const e of edges) {
      const va = corner(x + e[0], y + e[1], z + e[2]), vb = corner(x + e[3], y + e[4], z + e[5]);
      if ((va < 0) === (vb < 0) || va === vb) continue;
      const t = va / (va - vb);
      ax += (x + e[0]) + (e[3] - e[0]) * t;
      ay += (y + e[1]) + (e[4] - e[1]) * t;
      az += (z + e[2]) + (e[5] - e[2]) * t;
      count += 1;
    }
    if (!count) continue;
    vert[idOf(nx, ny, x, y, z)] = positions.length / 3;
    positions.push(ox + (ax / count) * CELL, oy + (ay / count) * CELL, oz + (az / count) * CELL);
  }
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vert[idOf(nx, ny, x, y, z)];
  const quad = (a: number, b: number, c: number, d: number, px: number, py: number, pz: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const ia = a * 3, ib = b * 3;
    const nx0 = (positions[ib + 1] - positions[ia + 1]) * (positions[c * 3 + 2] - positions[ia + 2]) - (positions[ib + 2] - positions[ia + 2]) * (positions[c * 3 + 1] - positions[ia + 1]);
    const ny0 = (positions[ib + 2] - positions[ia + 2]) * (positions[c * 3] - positions[ia]) - (positions[ib] - positions[ia]) * (positions[c * 3 + 2] - positions[ia + 2]);
    const nz0 = (positions[ib] - positions[ia]) * (positions[c * 3 + 1] - positions[ia + 1]) - (positions[ib + 1] - positions[ia + 1]) * (positions[c * 3] - positions[ia]);
    const gx = corner(Math.min(nx - 1, px + 1), py, pz) - corner(Math.max(0, px - 1), py, pz);
    const gy = corner(px, Math.min(ny - 1, py + 1), pz) - corner(px, Math.max(0, py - 1), pz);
    const gz = corner(px, py, Math.min(nz - 1, pz + 1)) - corner(px, py, Math.max(0, pz - 1));
    if (nx0 * gx + ny0 * gy + nz0 * gz > 0) indices.push(a, b, c, a, c, d);
    else indices.push(a, c, b, a, d, c);
  };
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    if (vert[idOf(nx, ny, x, y, z)] < 0 && corner(x, y, z) * corner(Math.min(nx - 1, x + 1), y, z) >= 0
      && corner(x, y, z) * corner(x, Math.min(ny - 1, y + 1), z) >= 0
      && corner(x, y, z) * corner(x, y, Math.min(nz - 1, z + 1)) >= 0) continue;
    if (x < nx - 1 && (corner(x, y, z) < 0) !== (corner(x + 1, y, z) < 0)) quad(at(x, y - 1, z - 1), at(x, y, z - 1), at(x, y, z), at(x, y - 1, z), x, y, z);
    if (y < ny - 1 && (corner(x, y, z) < 0) !== (corner(x, y + 1, z) < 0)) quad(at(x - 1, y, z - 1), at(x, y, z - 1), at(x, y, z), at(x - 1, y, z), x, y, z);
    if (z < nz - 1 && (corner(x, y, z) < 0) !== (corner(x, y, z + 1) < 0)) quad(at(x - 1, y - 1, z), at(x, y - 1, z), at(x, y, z), at(x - 1, y, z), x, y, z);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function weld(mesh: Mesh, tol = 1e-4): Mesh {
  const p = mesh.positions;
  const map = new Map<string, number>();
  const q = (v: number) => Math.round(v / tol);
  const remap = new Int32Array(p.length / 3);
  const positions: number[] = [];
  for (let i = 0; i < p.length; i += 3) {
    const key = `${q(p[i])},${q(p[i + 1])},${q(p[i + 2])}`;
    let id = map.get(key);
    if (id === undefined) { id = positions.length / 3; map.set(key, id); positions.push(p[i], p[i + 1], p[i + 2]); }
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

function census(mesh: Mesh) {
  const p = mesh.positions, ix = mesh.indices;
  const edges = new Map<string, number>();
  const add = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  let cx = 0, cy = 0, cz = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) { cx += p[i]; cy += p[i + 1]; cz += p[i + 2]; n += 1; }
  cx /= n || 1; cy /= n || 1; cz /= n || 1;
  let volume = 0, open = 0, nonManifold = 0;
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz;
    const bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz;
    const cxv = p[c] - cx, cyv = p[c + 1] - cy, czv = p[c + 2] - cz;
    volume += ax * (by * czv - bz * cyv) - ay * (bx * czv - bz * cxv) + az * (bx * cyv - by * cxv);
  }
  volume /= 6;
  for (const count of edges.values()) {
    if (count === 1) open += 1;
    else if (count !== 2) nonManifold += 1;
  }
  return { open, nonManifold, parts: componentsOf(mesh).length, outward: volume > 0, volume };
}

function flipMesh(mesh: Mesh): Mesh {
  const indices = new Uint32Array(mesh.indices);
  for (let i = 0; i < indices.length; i += 3) { const t = indices[i + 1]; indices[i + 1] = indices[i + 2]; indices[i + 2] = t; }
  return { positions: mesh.positions, indices };
}

function rippleOf(mesh: Mesh) {
  const p = mesh.positions, count = p.length / 3, ix = mesh.indices;
  const nx = new Float32Array(count), ny = new Float32Array(count), nz = new Float32Array(count);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
    const acx = p[c * 3] - p[a * 3], acy = p[c * 3 + 1] - p[a * 3 + 1], acz = p[c * 3 + 2] - p[a * 3 + 2];
    const x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    nx[a] += x; ny[a] += y; nz[a] += z; nx[b] += x; ny[b] += y; nz[b] += z; nx[c] += x; ny[c] += y; nz[c] += z;
  }
  const keep = Math.max(1, Math.floor(count / 20000));
  const step = Math.max(1, Math.floor(count / 2500));
  const buckets = new Map<string, number[]>();
  for (let v = 0; v < count; v += keep) {
    const key = `${Math.floor(p[v * 3])},${Math.floor(p[v * 3 + 1])},${Math.floor(p[v * 3 + 2])}`;
    const list = buckets.get(key);
    if (list) list.push(v); else buckets.set(key, [v]);
  }
  const samples: { x: number; y: number; z: number; h: number }[] = [];
  for (let v = 0; v < count; v += step) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const nl = Math.hypot(nx[v], ny[v], nz[v]) || 1;
    let sx = 0, sy = 0, sz = 0, wsum = 0;
    for (let dz = -4; dz <= 4; dz += 1) for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) {
      const list = buckets.get(`${Math.floor(x) + dx},${Math.floor(y) + dy},${Math.floor(z) + dz}`);
      if (!list) continue;
      for (const u of list) {
        const ddx = p[u * 3] - x, ddy = p[u * 3 + 1] - y, ddz = p[u * 3 + 2] - z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 > 36 || d2 === 0) continue;
        const w = Math.exp(-0.5 * d2 / 7.5625);
        sx += p[u * 3] * w; sy += p[u * 3 + 1] * w; sz += p[u * 3 + 2] * w; wsum += w;
      }
    }
    if (wsum < 1e-4) continue;
    const h = ((x - sx / wsum) * nx[v] + (y - sy / wsum) * ny[v] + (z - sz / wsum) * nz[v]) / nl;
    samples.push({ x, y, z, h });
  }
  if (samples.length < 20) return 0;
  let sum = 0;
  let mean = 0;
  let sumLow = 0, nLow = 0, sumHigh = 0, nHigh = 0;
  for (const s of samples) {
    let hs = 0, hn = 0;
    for (const other of samples) {
      const dx = other.x - s.x, dy = other.y - s.y, dz = other.z - s.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > 4) continue;
      const w = Math.exp(-0.5 * d2 / 0.5625);
      hs += other.h * w; hn += w;
    }
    const residual = s.h - (hn > 1e-6 ? hs / hn : 0);
    sum += residual * residual;
    mean += Math.abs(s.h);
    if (s.y < 4) { sumLow += residual * residual; nLow += 1; }
    else { sumHigh += residual * residual; nHigh += 1; }
  }
  const rms = Math.sqrt(sum / samples.length);
  console.log(`ripple |h| ${(mean / samples.length).toFixed(3)} residual ${rms.toFixed(3)} low ${nLow ? Math.sqrt(sumLow / nLow).toFixed(3) : "-"} high ${nHigh ? Math.sqrt(sumHigh / nHigh).toFixed(3) : "-"}`);
  return rms;
}

function calmLow(mesh: Mesh): Mesh {
  const src = mesh.positions;
  const count = src.length / 3;
  const ix = mesh.indices;
  const degree = new Int32Array(count);
  for (let i = 0; i < ix.length; i += 3) { degree[ix[i]] += 2; degree[ix[i + 1]] += 2; degree[ix[i + 2]] += 2; }
  const off = new Int32Array(count + 1);
  for (let i = 0; i < count; i += 1) off[i + 1] = off[i] + degree[i];
  const nbr = new Int32Array(off[count]);
  const fill = new Int32Array(count);
  const add = (a: number, b: number) => {
    if (a === b) return;
    nbr[off[a] + fill[a]] = b; fill[a] += 1;
    nbr[off[b] + fill[b]] = a; fill[b] += 1;
  };
  for (let i = 0; i < ix.length; i += 3) { add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]); }
  let cur = Float32Array.from(src);
  for (let pass = 0; pass < 24; pass += 1) {
    const next = new Float32Array(cur.length);
    for (let v = 0; v < count; v += 1) {
      const y = src[v * 3 + 1];
      const pin = y >= 4.8 ? 1 : y <= 4.0 ? 0 : (y - 4.0) / 0.8;
      const start = off[v], end = off[v + 1];
      if (end === start || pin >= 1) { next[v * 3] = cur[v * 3]; next[v * 3 + 1] = cur[v * 3 + 1]; next[v * 3 + 2] = cur[v * 3 + 2]; continue; }
      let x = 0, yy = 0, z = 0;
      for (let k = start; k < end; k += 1) { const u = nbr[k] * 3; x += cur[u]; yy += cur[u + 1]; z += cur[u + 2]; }
      const inv = 1 / (end - start), w = 0.55 * (1 - pin);
      next[v * 3] = cur[v * 3] * (1 - w) + x * inv * w;
      next[v * 3 + 1] = cur[v * 3 + 1] * (1 - w) + yy * inv * w;
      next[v * 3 + 2] = cur[v * 3 + 2] * (1 - w) + z * inv * w;
    }
    cur = next;
  }
  return { positions: cur, indices: mesh.indices };
}

function pointFloor(area: number) {
  const raw = readFileSync(chunksPath, "utf8");
  const start = raw.indexOf('"id": "chunk-1"');
  const end = raw.indexOf('"id": "chunk-2"');
  const region = raw.slice(start, end);
  const floorAt = region.indexOf('"id": "floor"');
  const after = region.indexOf('"id": "', floorAt + 16);
  const block = region.slice(floorAt, after);
  const caption = `One continuous slab, top at y = 0, 0.5 ft thick, on the full-height silhouette of the chunk. ${Math.round(area)} sq ft.`;
  const next = block
    .replace(/"mesh": "data\/interpretation\/lab\/chunk-1-v4\/[^"]+"/, '"mesh": "data/interpretation/lab/chunk-1-v4/stage-4-floor-v6.obj"')
    .replace(/"caption": "[^"]+"/, `"caption": "${caption}"`)
    .replace(/"floorArea": "[^"]+"/, `"floorArea": "${Math.round(area)}"`);
  const updated = raw.slice(0, start) + region.slice(0, floorAt) + next + region.slice(after) + raw.slice(end);
  const parsed = JSON.parse(updated) as { chunks: { id: string; stages?: { id: string; mesh: string }[] }[] };
  const chunk = parsed.chunks.find((item) => item.id === "chunk-1");
  const floor = chunk?.stages?.find((stage) => stage.id === "floor");
  const connect = chunk?.stages?.find((stage) => stage.id === "connect");
  if (floor?.mesh !== "data/interpretation/lab/chunk-1-v4/stage-4-floor-v6.obj") throw new Error("floor path was not updated");
  if (!connect?.mesh.endsWith("stage-3b-connect-v3-repaired.obj")) throw new Error("connect path changed");
  writeFileSync(chunksPath, updated);
}

function rasterTriangles(mesh: Mesh, foot: Uint8Array, slice: Uint8Array, ox: number, oz: number, nx: number, nz: number) {
  const p = mesh.positions, ix = mesh.indices;
  const mark = (mask: Uint8Array, x: number, z: number) => {
    const ix0 = Math.round((x - ox) / CELL), iz0 = Math.round((z - oz) / CELL);
    if (ix0 >= 0 && iz0 >= 0 && ix0 < nx && iz0 < nz) mask[ix0 + nx * iz0] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const edge = Math.max(
      Math.hypot(p[b] - p[a], p[b + 2] - p[a + 2]),
      Math.hypot(p[c] - p[a], p[c + 2] - p[a + 2]),
      Math.hypot(p[c] - p[b], p[c + 2] - p[b + 2]),
    );
    const n = Math.max(1, Math.ceil(edge / 0.45));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      const y = p[a + 1] + (p[b + 1] - p[a + 1]) * su + (p[c + 1] - p[a + 1]) * sv;
      const x = p[a] + (p[b] - p[a]) * su + (p[c] - p[a]) * sv;
      const z = p[a + 2] + (p[b + 2] - p[a + 2]) * su + (p[c + 2] - p[a + 2]) * sv;
      mark(foot, x, z);
      if (Math.abs(y - 4.01) <= 0.35) mark(slice, x, z);
    }
    const ys = [p[a + 1], p[b + 1], p[c + 1]];
    const xs = [p[a], p[b], p[c]];
    const zs = [p[a + 2], p[b + 2], p[c + 2]];
    for (let e = 0; e < 3; e += 1) {
      const e2 = (e + 1) % 3;
      if ((ys[e] - 4.01) * (ys[e2] - 4.01) > 0) continue;
      const u = (4.01 - ys[e]) / (ys[e2] - ys[e] || 1e-9);
      if (u < 0 || u > 1) continue;
      mark(slice, xs[e] + (xs[e2] - xs[e]) * u, zs[e] + (zs[e2] - zs[e]) * u);
    }
  }
}

function maskProtrusion(samples: Uint8Array, poly: Uint8Array, nx: number, nz: number) {
  const dist = edt2(poly, nx, nz);
  let max = 0;
  for (let i = 0; i < samples.length; i += 1) {
    if (!samples[i] || dist[i] <= 0) continue;
    const d = Math.sqrt(dist[i]) * CELL;
    if (d > max) max = d;
  }
  return max;
}

function offsetLoop(loop: { x: number; z: number; tag?: string }[], dist: number) {
  const n = loop.length;
  return loop.map((p, i) => {
    const a = loop[(i + n - 1) % n], b = loop[(i + 1) % n];
    const ax = p.x - a.x, az = p.z - a.z, bx = b.x - p.x, bz = b.z - p.z;
    const al = Math.hypot(ax, az) || 1, bl = Math.hypot(bx, bz) || 1;
    const nx0 = az / al + bz / bl, nz0 = -ax / al - bz / bl;
    const len = Math.hypot(nx0, nz0) || 1;
    return { x: p.x + (nx0 / len) * dist, z: p.z + (nz0 / len) * dist, tag: p.tag };
  });
}

async function main() {
  const branch = execSync("git branch --show-current", { encoding: "utf8" }).trim();
  if (branch !== "interp-on-authoritative-2026-12-17") throw new Error(`wrong branch ${branch}`);
  const started = Date.now();
  if (!existsSync(backupPath)) copyFileSync(chunksPath, backupPath);
  console.log("reading repaired connect");
  const mass = readObj(sourcePath);
  const groups = componentsOf(mass);
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  let massMinX = Infinity, massMinZ = Infinity, massMaxX = -Infinity, massMaxZ = -Infinity;
  for (const group of groups) {
    const p = group.positions;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < massMinX) massMinX = p[i]; if (p[i] > massMaxX) massMaxX = p[i];
      if (p[i + 2] < massMinZ) massMinZ = p[i + 2]; if (p[i + 2] > massMaxZ) massMaxZ = p[i + 2];
      if (p[i] < minX) minX = p[i]; if (p[i] > maxX) maxX = p[i];
      if (p[i + 2] < minZ) minZ = p[i + 2]; if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
  }
  const PAD = 90;
  const ox = Math.floor(minX) - PAD, oz = Math.floor(minZ) - PAD;
  const nx = Math.ceil((maxX - ox) / CELL) + Math.ceil(PAD / CELL) + 4;
  const nz = Math.ceil((maxZ - oz) / CELL) + Math.ceil(PAD / CELL) + 4;
  console.log(`plan ${nx}x${nz}`);
  const foot = new Uint8Array(nx * nz);
  const slice = new Uint8Array(nx * nz);
  for (const group of groups) rasterTriangles(group, foot, slice, ox, oz, nx, nz);
  rasterTriangles(loadPosedCluster("occ-z16--22"), foot, slice, ox, oz, nx, nz);
  const piecesBefore = labelMask(foot, nx, nz).count;
  let radiusFt = R_FT;
  let floor = foot;
  let pieces = piecesBefore;
  for (let radius = 40; radius <= 90; radius += 10) {
    const mask = closeMask(foot, nx, nz, Math.round(radius / CELL));
    const holes = fillHoles(mask, nx, nz);
    const count = labelMask(mask, nx, nz).count;
    let cells = 0;
    for (let i = 0; i < mask.length; i += 1) cells += mask[i];
    console.log(`close R ${radius} ft pieces ${count} hole cells ${holes} area ${Math.round(cells * CELL * CELL)}`);
    if (count === 1) { radiusFt = radius; floor = mask; pieces = count; }
  }
  radiusFt = 90;
  floor = closeMask(foot, nx, nz, Math.round(radiusFt / CELL));
  fillHoles(floor, nx, nz);
  pieces = labelMask(floor, nx, nz).count;
  if (pieces !== 1) throw new Error("silhouette did not close into one piece");
  let closeCells = 0;
  for (let i = 0; i < floor.length; i += 1) closeCells += floor[i];
  console.log(`closing area ${Math.round(closeCells * CELL * CELL)}`);
  const footDist = footprintDistance(foot, nx, nz);
  const fields = componentFields(foot, nx, nz);
  const loops = traceLoops(floor, ox, oz, nx, nz);
  let outer = loops[0];
  let outerArea = 0;
  for (const loop of loops) {
    let a = 0;
    for (let i = 0; i < loop.length; i += 1) {
      const j = (i + 1) % loop.length;
      a += loop[i].x * loop[j].z - loop[j].x * loop[i].z;
    }
    if (Math.abs(a) > Math.abs(outerArea)) { outer = loop; outerArea = a; }
  }
  if (!outer) throw new Error("closing has no outline");
  let nearWall = 0;
  for (const p of outer) {
    const i = Math.max(0, Math.min(nx - 1, Math.round((p.x - ox) / CELL)));
    const j = Math.max(0, Math.min(nz - 1, Math.round((p.z - oz) / CELL)));
    if (footDist[i + nx * j] <= 1) nearWall += 1;
  }
  console.log(`outer points ${outer.length} on the wall ${nearWall}`);
  const shaped = constrainOutline(outer, fields, footDist, ox, oz, nx, nz);
  console.log(`glass bulge ${shaped.maxBulge.toFixed(2)} ft`);
  let outline = shaped;
  floor = new Uint8Array(nx * nz);
  fillPoly(outline.loop, floor, ox, oz, nx, nz);
  for (let i = 0; i < foot.length; i += 1) if (foot[i]) floor[i] = 1;
  fillHoles(floor, nx, nz);
  const covered = traceLoops(floor, ox, oz, nx, nz);
  let coveredOuter = covered[0];
  let coveredArea = 0;
  for (const loop of covered) {
    let a = 0;
    for (let i = 0; i < loop.length; i += 1) {
      const j = (i + 1) % loop.length;
      a += loop[i].x * loop[j].z - loop[j].x * loop[i].z;
    }
    if (Math.abs(a) > Math.abs(coveredArea)) { coveredOuter = loop; coveredArea = a; }
  }
  if (coveredOuter) outline = constrainOutline(coveredOuter, fields, footDist, ox, oz, nx, nz);
  floor = new Uint8Array(nx * nz);
  fillPoly(outline.loop, floor, ox, oz, nx, nz);
  let outside = 0;
  for (let i = 0; i < foot.length; i += 1) if (foot[i] && !floor[i]) outside += 1;
  console.log(`footprint cells outside the outline ${outside}`);
  for (let i = 0; i < foot.length; i += 1) if (foot[i]) floor[i] = 1;
  const left = fillHoles(floor, nx, nz);
  const shapedPieces = labelMask(floor, nx, nz).count;
  console.log(`refill hole cells ${left}, pieces ${shapedPieces}, bulge ${outline.maxBulge.toFixed(2)}`);
  sealDiagonals(floor, nx, nz);
  let loop = outline.loop.map((p) => ({ x: p.x, z: p.z }));
  let wound = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const j = (i + 1) % loop.length;
    wound += loop[i].x * loop[j].z - loop[j].x * loop[i].z;
  }
  if (wound < 0) loop.reverse();
  const smoothed = smoothLoops([loop], footDist, ox, oz, nx, nz)[0];
  loop = smoothed;
  wound = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const j = (i + 1) % loop.length;
    wound += loop[i].x * loop[j].z - loop[j].x * loop[i].z;
  }
  if (wound < 0) loop.reverse();
  const taggedBefore = tagLoops([loop], footDist, ox, oz, nx, nz);
  loop = taggedBefore.tagged[0].map((p) => ({ x: p.x, z: p.z, tag: p.tag }));
  let anyH = 0, at4 = 0;
  for (let pass = 0; pass < 6; pass += 1) {
    const poly = new Uint8Array(nx * nz);
    fillPoly(loop, poly, ox, oz, nx, nz);
    anyH = maskProtrusion(foot, poly, nx, nz);
    at4 = maskProtrusion(slice, poly, nx, nz);
    console.log(`protrusion any ${anyH.toFixed(3)} section ${at4.toFixed(3)}`);
    const need = Math.max(anyH, at4);
    if (need <= 0.001) break;
    loop = offsetLoop(loop, need + CELL);
  }
  floor = new Uint8Array(nx * nz);
  fillPoly(loop, floor, ox, oz, nx, nz);
  for (let i = 0; i < foot.length; i += 1) if (foot[i] || slice[i]) floor[i] = 1;
  fillHoles(floor, nx, nz);
  sealDiagonals(floor, nx, nz);
  const tagged = {
    tagged: [loop.map((p) => ({
      x: Math.round(p.x * 100) / 100,
      z: Math.round(p.z * 100) / 100,
      tag: p.tag === "wall" ? "wall" as const : "glass" as const,
    }))],
    wall: 0,
    glass: 0,
    outline: 0,
    maxWall: taggedBefore.maxWall,
  };
  for (let i = 0; i < tagged.tagged[0].length; i += 1) {
    const p = tagged.tagged[0][i], n = tagged.tagged[0][(i + 1) % tagged.tagged[0].length];
    const length = Math.hypot(n.x - p.x, n.z - p.z);
    tagged.outline += length;
    if (p.tag === "glass") tagged.glass += length;
    else tagged.wall += length;
  }
  const area = [...floor].reduce((sum, bit) => sum + bit, 0) * CELL * CELL;
  console.log(`area ${Math.round(area)} outline ${tagged.outline.toFixed(0)} wall ${tagged.wall.toFixed(0)} glass ${tagged.glass.toFixed(0)} maxWall ${tagged.maxWall.toFixed(2)}`);
  const outlineBackup = join(dir, "floor-outline.backup-before-v6.json");
  if (existsSync(join(dir, "floor-outline.json")) && !existsSync(outlineBackup)) copyFileSync(join(dir, "floor-outline.json"), outlineBackup);
  const slab = plateMesh(floor, ox, oz, nx, nz);
  const slabRow = census(slab);
  console.log(`slab open ${slabRow.open} nonManifold ${slabRow.nonManifold} parts ${slabRow.parts} outward ${slabRow.outward}`);
  if (slabRow.nonManifold) {
    const p = slab.positions, ix = slab.indices;
    const groups = new Map<string, number>();
    const add = (a: number, b: number) => { const key = a < b ? `${a},${b}` : `${b},${a}`; groups.set(key, (groups.get(key) ?? 0) + 1); };
    for (let i = 0; i < ix.length; i += 3) add(ix[i], ix[i + 1]), add(ix[i + 1], ix[i + 2]), add(ix[i + 2], ix[i]);
    for (const [key, count] of groups) if (count > 2) {
      const [a, b] = key.split(",").map(Number);
      console.log(`pinch ${count} at ${p[a * 3].toFixed(1)},${p[a * 3 + 1].toFixed(1)},${p[a * 3 + 2].toFixed(1)} and ${p[b * 3].toFixed(1)},${p[b * 3 + 1].toFixed(1)},${p[b * 3 + 2].toFixed(1)}`);
    }
  }
  if (slabRow.open || slabRow.nonManifold || slabRow.parts !== 1 || !slabRow.outward) throw new Error("slab is not one closed outward solid");
  const outlineJson = {
    cellFt: CELL, closeFt: radiusFt, topY: 0, thicknessFt: THICK,
    areaSqFt: Math.round(area),
    outlineFt: Math.round(tagged.outline),
    wallFt: Math.round(tagged.wall),
    glassFt: Math.round(tagged.glass),
    protrusionAnyFt: Math.round(anyH * 1000) / 1000,
    protrusionSectionFt: Math.round(at4 * 1000) / 1000,
    maxOutwardFt: Math.round(tagged.maxWall * 100) / 100,
    loops: tagged.tagged,
  };
  writeFileSync(join(dir, "floor-outline-v6.json"), JSON.stringify(outlineJson, null, 2));
  if (shapedPieces !== 1 || anyH > 0.02 || at4 > 0.02) {
    throw new Error(`outline missed a gate: pieces ${shapedPieces} protrusion ${anyH.toFixed(3)} section ${at4.toFixed(3)}`);
  }
  console.log("fusing slab into the masses");
  let minY = Infinity, maxY = -Infinity;
  const mp = mass.positions;
  for (let i = 1; i < mp.length; i += 3) { if (mp[i] < minY) minY = mp[i]; if (mp[i] > maxY) maxY = mp[i]; }
  const oy = Math.floor(Math.min(minY, -THICK) - 1) - CELL * 0.5;
  const yTop = CUT + 1.5;
  const ny = Math.ceil((yTop - oy) / CELL) + 2;
  const gx = Math.floor(massMinX) - 8, gz = Math.floor(massMinZ) - 8;
  const gnx = Math.ceil((massMaxX - gx) / CELL) + 16, gnz = Math.ceil((massMaxZ - gz) / CELL) + 16;
  console.log(`band ${gnx}x${ny}x${gnz}`);
  if (gnx * ny * gnz > 8_000_000) throw new Error("fusion grid is too large");
  const massSolid = occupy(mass, gx, oy, gz, gnx, ny, gnz, false);
  let massCells = 0;
  for (let i = 0; i < massSolid.length; i += 1) massCells += massSolid[i];
  console.log(`mass solid cells ${massCells}`);
  if (massCells < 20000 || massCells > massSolid.length * 0.65) throw new Error(`mass voxel count ${massCells} is not plausible`);
  const massSdf = sdfFrom(massSolid, gnx, ny, gnz);
  const plan = signedPlan(floor, nx, nz);
  for (let z = 0; z < gnz; z += 1) for (let y = 0; y < ny; y += 1) {
    const wy = oy + y * CELL;
    const wz = gz + z * CELL;
    for (let x = 0; x < gnx; x += 1) {
      const i = idOf(gnx, ny, x, y, z);
      if (wy > CUT) continue;
      const slabDist = slabDistance(samplePlan(plan, ox, oz, nx, nz, gx + x * CELL, wz), wy);
      massSdf[i] = smoothMin(massSdf[i], slabDist, FILLET);
    }
  }
  const lowerRaw = surfaceNets(gx, oy, gz, gnx, ny, gnz, massSdf, CUT + 2);
  const upper = weld(clipMesh(mass, CUT, true), 1e-4);
  const lower = weld(clipMesh(lowerRaw, CUT, false), 1e-4);
  let fused = weld(stitchLoops(upper, lower), 1e-4);
  let row = census(fused);
  console.log(`fused open ${row.open} nonManifold ${row.nonManifold} parts ${row.parts} outward ${row.outward} vol ${Math.round(row.volume)}`);
  if (!row.outward) fused = flipMesh(fused);
  const parts = componentsOf(fused).map((part) => (census(part).outward ? part : flipMesh(part)));
  fused = weld({
    positions: Float32Array.from(parts.flatMap((part) => [...part.positions])),
    indices: Uint32Array.from(parts.flatMap((part, index) => {
      const base = parts.slice(0, index).reduce((sum, item) => sum + item.positions.length / 3, 0);
      return [...part.indices].map((vertex) => vertex + base);
    })),
  }, 1e-4);
  row = census(fused);
  console.log(`final open ${row.open} nonManifold ${row.nonManifold} parts ${row.parts} outward ${row.outward}`);
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const report = {
    seconds,
    areaSqFt: Math.round(area),
    outlineFt: Math.round(tagged.outline),
    wallFt: Math.round(tagged.wall),
    glassFt: Math.round(tagged.glass),
    maxOutwardFt: Math.round(tagged.maxWall * 100) / 100,
    closeFt: radiusFt,
    glassBulgeFt: Math.round(outline.maxBulge * 100) / 100,
    slab: slabRow,
    fused: { open: row.open, nonManifold: row.nonManifold, components: row.parts, outward: row.outward },
  };
  writeFileSync(join(dir, "floor-v6-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  if (row.open || row.nonManifold || !row.outward || row.parts !== 1) throw new Error("fused floor missed a gate");
  copyFileSync(join(dir, "floor-outline-v6.json"), join(dir, "floor-outline.json"));
  await writeObj(join(dir, "stage-4-floor-v6.obj"), fused);
  pointFloor(area);
  console.log(`wrote floor v6 in ${seconds}s protrusion ${anyH.toFixed(3)} section ${at4.toFixed(3)} area ${Math.round(area)}`);
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
