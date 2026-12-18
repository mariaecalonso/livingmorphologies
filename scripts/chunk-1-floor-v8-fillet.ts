/**
 * Chunk 1 floor v8. The base ring is a real cove, so ring vertices on the
 * exterior wall and the slab top move onto a concave circular fillet.
 * Radius is tried at 3 ft, then 4 ft, then 5 ft. v6 and v7 are not written.
 */
import { execSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";

const CELL = 0.5;
const THICK = 0.5;
const RING_Y = 3;
const RING_OUT = 4;
const CREASE_LIMIT = 17545;
const lab = join(process.cwd(), "data", "interpretation", "lab");
const dir = join(lab, "chunk-1-v4");
const v6Path = join(dir, "stage-4-floor-v6.obj");
const v8Path = join(dir, "stage-4-floor-v8.obj");
const massPath = join(dir, "stage-3b-connect-v3-repaired.obj");
const chunksPath = join(lab, "chunks.json");
const backupPath = join(lab, "chunks.backup-before-floor-v8.json");
const statusPath = join(lab, "overnight-STATUS.md");

type Plan = { ox: number; oz: number; nx: number; nz: number; field: Float32Array };

export function log(line: string) {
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

function edt2(seedZero: Uint8Array, nx: number, nz: number) {
  const dist = new Float32Array(nx * nz);
  for (let i = 0; i < dist.length; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const nMax = Math.max(nx, nz);
  const f = new Float64Array(nMax);
  const out = new Float64Array(nMax);
  const zpar = new Float64Array(nMax + 1);
  const v = new Int32Array(nMax);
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
  for (let z = 0; z < nz; z += 1) pass(nx, (t, into) => { into[t] = dist[t + nx * z]; }, (t, from) => { dist[t + nx * z] = from[t]; });
  for (let x = 0; x < nx; x += 1) pass(nz, (t, into) => { into[t] = dist[x + nx * t]; }, (t, from) => { dist[x + nx * t] = from[t]; });
  return dist;
}

/** Signed plan distance to the cluster-base footprint. Negative inside. */
export function basePlan(mass: Mesh): Plan {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const p = mass.positions;
  const ix = mass.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const ys = [p[ix[i] * 3 + 1], p[ix[i + 1] * 3 + 1], p[ix[i + 2] * 3 + 1]];
    if (Math.min(...ys) > RING_Y || Math.max(...ys) < -THICK) continue;
    for (const v of [ix[i], ix[i + 1], ix[i + 2]]) {
      minX = Math.min(minX, p[v * 3]);
      maxX = Math.max(maxX, p[v * 3]);
      minZ = Math.min(minZ, p[v * 3 + 2]);
      maxZ = Math.max(maxZ, p[v * 3 + 2]);
    }
  }
  const pad = RING_OUT + 3;
  const ox = Math.floor(minX - pad);
  const oz = Math.floor(minZ - pad);
  const nx = Math.ceil((maxX + pad - ox) / CELL) + 2;
  const nz = Math.ceil((maxZ + pad - oz) / CELL) + 2;
  const mask = new Uint8Array(nx * nz);
  const mark = (x: number, z: number) => {
    const i = Math.round((x - ox) / CELL);
    const k = Math.round((z - oz) / CELL);
    if (i >= 0 && k >= 0 && i < nx && k < nz) mask[i + nx * k] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const y0 = p[a + 1], y1 = p[b + 1], y2 = p[c + 1];
    if (y0 > RING_Y && y1 > RING_Y && y2 > RING_Y) continue;
    if (y0 < -THICK && y1 < -THICK && y2 < -THICK) continue;
    const edge = Math.max(
      Math.hypot(p[b] - p[a], p[b + 2] - p[a + 2]),
      Math.hypot(p[c] - p[a], p[c + 2] - p[a + 2]),
      Math.hypot(p[c] - p[b], p[c + 2] - p[b + 2]),
    );
    const n = Math.max(1, Math.ceil(edge / (CELL * 0.45)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(p[a] + (p[b] - p[a]) * su + (p[c] - p[a]) * sv, p[a + 2] + (p[b + 2] - p[a + 2]) * su + (p[c + 2] - p[a + 2]) * sv);
    }
  }
  const outside = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);
  let qt = 0;
  const push = (x: number, z: number) => {
    if (x < 0 || z < 0 || x >= nx || z >= nz) return;
    const i = x + nx * z;
    if (outside[i] || mask[i]) return;
    outside[i] = 1;
    queue[qt] = i;
    qt += 1;
  };
  for (let x = 0; x < nx; x += 1) { push(x, 0); push(x, nz - 1); }
  for (let z = 0; z < nz; z += 1) { push(0, z); push(nx - 1, z); }
  for (let q = 0; q < qt; q += 1) {
    const i = queue[q], x = i % nx, z = Math.floor(i / nx);
    push(x + 1, z); push(x - 1, z); push(x, z + 1); push(x, z - 1);
  }
  const solid = new Uint8Array(mask.length);
  for (let i = 0; i < solid.length; i += 1) if (!outside[i]) solid[i] = 1;
  const toOut = edt2(outside, nx, nz);
  const toSolid = edt2(solid, nx, nz);
  const field = new Float32Array(mask.length);
  for (let i = 0; i < field.length; i += 1) field[i] = solid[i] ? -Math.sqrt(Math.max(0, toOut[i])) * CELL : Math.sqrt(Math.max(0, toSolid[i])) * CELL;
  return { ox, oz, nx, nz, field };
}

function sample(plan: Plan, x: number, z: number) {
  const fx = (x - plan.ox) / CELL;
  const fz = (z - plan.oz) / CELL;
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const tx = fx - x0;
  const tz = fz - z0;
  const at = (i: number, k: number) => (i < 0 || k < 0 || i >= plan.nx || k >= plan.nz) ? RING_OUT + 8 : plan.field[i + plan.nx * k];
  return at(x0, z0) * (1 - tx) * (1 - tz) + at(x0 + 1, z0) * tx * (1 - tz) + at(x0, z0 + 1) * (1 - tx) * tz + at(x0 + 1, z0 + 1) * tx * tz;
}

function gradient(plan: Plan, x: number, z: number) {
  const gx = sample(plan, x + CELL, z) - sample(plan, x - CELL, z);
  const gz = sample(plan, x, z + CELL) - sample(plan, x, z - CELL);
  const len = Math.hypot(gx, gz) || 1;
  return { x: gx / len, z: gz / len };
}

/** Circular cove between the slab top (y = 0) and the exterior wall (s = 0). */
export function coveTarget(s: number, y: number, radius: number) {
  const wall = Math.max(0, s);
  if (y < -0.02 || y > RING_Y || wall > RING_OUT || y > radius || wall > radius) return null;
  const dx = wall - radius;
  const dy = y - radius;
  const dist = Math.hypot(dx, dy);
  if (dist <= radius + 1e-3) return null;
  const scale = radius / dist;
  return { s: radius + dx * scale, y: radius + dy * scale };
}

function vertexNormals(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const count = p.length / 3;
  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const nz = new Float32Array(count);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const x = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const y = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const z = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    nx[ix[i]] += x; ny[ix[i]] += y; nz[ix[i]] += z;
    nx[ix[i + 1]] += x; ny[ix[i + 1]] += y; nz[ix[i + 1]] += z;
    nx[ix[i + 2]] += x; ny[ix[i + 2]] += y; nz[ix[i + 2]] += z;
  }
  return { nx, ny, nz };
}

export function filletRing(mesh: Mesh, plan: Plan, radius: number) {
  const src = mesh.positions;
  const next = Float32Array.from(src);
  const ix = mesh.indices;
  const { nx, ny, nz } = vertexNormals(mesh);
  const outside = new Uint8Array(src.length / 3);
  let moved = 0;
  let travel = 0;
  for (let v = 0; v < outside.length; v += 1) {
    const x = src[v * 3], y = src[v * 3 + 1], z = src[v * 3 + 2];
    const s = sample(plan, x, z);
    if (y > RING_Y || y < -0.02 || s < -1.25 || s > RING_OUT) {
      outside[v] = 1;
      continue;
    }
    const g = gradient(plan, x, z);
    const nl = Math.hypot(nx[v], ny[v], nz[v]) || 1;
    const outward = (nx[v] / nl) * g.x + (nz[v] / nl) * g.z;
    if (outward < 0.15 && ny[v] / nl < 0.35) {
      outside[v] = 1;
      continue;
    }
    const target = coveTarget(s, y, radius);
    if (!target) continue;
    const ds = target.s - Math.max(0, s);
    const dy = target.y - y;
    const step = Math.hypot(ds, dy);
    if (step < 0.02 || step > 3) continue;
    next[v * 3] = x + g.x * ds;
    next[v * 3 + 1] = target.y;
    next[v * 3 + 2] = z + g.z * ds;
    moved += 1;
    travel += step;
  }
  let reverted = 0;
  for (let pass = 0; pass < 3; pass += 1) {
    let flips = 0;
    for (let i = 0; i < ix.length; i += 3) {
      const a = ix[i], b = ix[i + 1], c = ix[i + 2];
      const ox = src[b * 3] - src[a * 3], oy = src[b * 3 + 1] - src[a * 3 + 1], oz = src[b * 3 + 2] - src[a * 3 + 2];
      const ux = src[c * 3] - src[a * 3], uy = src[c * 3 + 1] - src[a * 3 + 1], uz = src[c * 3 + 2] - src[a * 3 + 2];
      const oldX = oy * uz - oz * uy, oldY = oz * ux - ox * uz, oldZ = ox * uy - oy * ux;
      const px = next[b * 3] - next[a * 3], py = next[b * 3 + 1] - next[a * 3 + 1], pz = next[b * 3 + 2] - next[a * 3 + 2];
      const qx = next[c * 3] - next[a * 3], qy = next[c * 3 + 1] - next[a * 3 + 1], qz = next[c * 3 + 2] - next[a * 3 + 2];
      const nx0 = py * qz - pz * qy, ny0 = pz * qx - px * qz, nz0 = px * qy - py * qx;
      if (nx0 * oldX + ny0 * oldY + nz0 * oldZ >= 0) continue;
      for (const v of [a, b, c]) {
        if (next[v * 3] === src[v * 3] && next[v * 3 + 1] === src[v * 3 + 1] && next[v * 3 + 2] === src[v * 3 + 2]) continue;
        next[v * 3] = src[v * 3];
        next[v * 3 + 1] = src[v * 3 + 1];
        next[v * 3 + 2] = src[v * 3 + 2];
        flips += 1;
      }
    }
    reverted += flips;
    if (!flips) break;
  }
  let maxOutside = 0;
  for (let v = 0; v < outside.length; v += 1) {
    if (!outside[v]) continue;
    const d = Math.hypot(next[v * 3] - src[v * 3], next[v * 3 + 1] - src[v * 3 + 1], next[v * 3 + 2] - src[v * 3 + 2]);
    if (d > maxOutside) maxOutside = d;
  }
  return {
    mesh: { positions: next, indices: ix },
    moved,
    meanFt: moved ? travel / moved : 0,
    reverted,
    maxOutside,
  };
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

export function census(mesh: Mesh) {
  const p = mesh.positions, ix = mesh.indices;
  const count = p.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number) => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const edges = new Map<number, number>();
  const keyOf = (a: number, b: number) => a < b ? a * 8000003 + b : b * 8000003 + a;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < p.length; i += 3) { cx += p[i]; cy += p[i + 1]; cz += p[i + 2]; }
  cx /= count || 1; cy /= count || 1; cz /= count || 1;
  let volume = 0, open = 0, nonManifold = 0;
  const roots = new Set<number>();
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const ra = find(a), rb = find(b), rc = find(c);
    if (ra !== rb) parent[rb] = ra;
    if (ra !== rc) parent[rc] = ra;
    const bump = (u: number, v: number) => {
      const key = keyOf(u, v);
      edges.set(key, (edges.get(key) ?? 0) + 1);
    };
    bump(a, b); bump(b, c); bump(c, a);
    const ax = p[a * 3] - cx, ay = p[a * 3 + 1] - cy, az = p[a * 3 + 2] - cz;
    const bx = p[b * 3] - cx, by = p[b * 3 + 1] - cy, bz = p[b * 3 + 2] - cz;
    const cxv = p[c * 3] - cx, cyv = p[c * 3 + 1] - cy, czv = p[c * 3 + 2] - cz;
    volume += ax * (by * czv - bz * cyv) - ay * (bx * czv - bz * cxv) + az * (bx * cyv - by * cxv);
  }
  volume /= 6;
  for (let i = 0; i < ix.length; i += 3) roots.add(find(ix[i]));
  for (const hits of edges.values()) {
    if (hits === 1) open += 1;
    else if (hits !== 2) nonManifold += 1;
  }
  return { open, nonManifold, parts: roots.size, outward: volume > 0, volume };
}

export function creaseCount(mesh: Mesh, plan: Plan) {
  const p = mesh.positions, ix = mesh.indices;
  const faceN: { x: number; y: number; z: number; ey: number; a: number; b: number; c: number }[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
    const bx = p[b * 3], by = p[b * 3 + 1], bz = p[b * 3 + 2];
    const cx = p[c * 3], cy = p[c * 3 + 1], cz = p[c * 3 + 2];
    const x = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const y = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const z = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const len = Math.hypot(x, y, z) || 1;
    faceN.push({ x: x / len, y: y / len, z: z / len, ey: (ay + by + cy) / 3, a, b, c });
  }
  const edges = new Map<number, number>();
  const keyOf = (a: number, b: number) => a < b ? a * 8000003 + b : b * 8000003 + a;
  let creases = 0;
  let groove = 0;
  for (let f = 0; f < faceN.length; f += 1) {
    const face = faceN[f];
    const verts = [face.a, face.b, face.c];
    for (let e = 0; e < 3; e += 1) {
      const u = verts[e], v = verts[(e + 1) % 3];
      const key = keyOf(u, v);
      const prev = edges.get(key);
      if (prev === undefined) { edges.set(key, f); continue; }
      if (prev < 0) continue;
      const other = faceN[prev];
      const midY = (p[u * 3 + 1] + p[v * 3 + 1]) * 0.5;
      const dot = face.x * other.x + face.y * other.y + face.z * other.z;
      if (midY <= 8 && dot < 0.5) creases += 1;
      if (midY <= 2 && dot < -0.7) {
        const mx = (p[u * 3] + p[v * 3]) * 0.5;
        const mz = (p[u * 3 + 2] + p[v * 3 + 2]) * 0.5;
        const s = sample(plan, mx, mz);
        if (s > -1.25 && s < RING_OUT) groove += 1;
      }
      edges.set(key, -1);
    }
  }
  return { creases, groove };
}

function selfCheckCove() {
  const r = 3;
  const mid = coveTarget(0, 0, r);
  const wall = coveTarget(0, r, r);
  const slab = coveTarget(r, 0, r);
  if (!mid || Math.abs(mid.s - r * (1 - Math.SQRT1_2)) > 1e-3 || Math.abs(mid.y - mid.s) > 1e-3) throw new Error("cove midpoint failed");
  if (wall || slab) throw new Error("cove tangents should stay put");
}

function pointFloor(radius: number) {
  if (!existsSync(backupPath)) copyFileSync(chunksPath, backupPath);
  const raw = readFileSync(chunksPath, "utf8");
  const start = raw.indexOf('"id": "chunk-1"');
  const end = raw.indexOf('"id": "chunk-2"');
  if (start < 0 || end < start) throw new Error("chunk 1 block was not found");
  const region = raw.slice(start, end);
  if (!region.includes("stage-3b-connect-v3-repaired.obj")) throw new Error("connect mesh is not the repaired file");
  const floorAt = region.indexOf('"id": "floor"');
  const after = region.indexOf('"id": "', floorAt + 16);
  const block = region.slice(floorAt, after);
  const caption = `One continuous slab, top at y = 0, 0.5 ft thick, on the full-height silhouette. Concave ${radius} ft cove in the 4 ft base ring. 34895 sq ft.`;
  const nextBlock = block
    .replace(/"mesh": "data\/interpretation\/lab\/chunk-1-v4\/stage-4-floor-v6\.obj"/, '"mesh": "data/interpretation/lab/chunk-1-v4/stage-4-floor-v8.obj"')
    .replace(/"caption": "[^"]+"/, `"caption": "${caption}"`);
  if (nextBlock === block || !nextBlock.includes("stage-4-floor-v8.obj")) throw new Error("floor block did not take v8");
  const next = raw.slice(0, start) + region.slice(0, floorAt) + nextBlock + region.slice(after) + raw.slice(end);
  const again = readFileSync(chunksPath, "utf8");
  if (again !== raw) throw new Error("chunks.json changed while the floor pointer was written");
  writeFileSync(chunksPath, next);
}

async function main() {
  const branch = execSync("git branch --show-current", { encoding: "utf8" }).trim();
  if (branch !== "interp-on-authoritative-2026-12-17") throw new Error(`wrong branch ${branch}`);
  if (existsSync(v8Path)) throw new Error("v8 already exists");
  selfCheckCove();
  log("\n## Part 0 continued — concave fillet");
  log("- The v7 face flip moved 0 vertices and was not a fillet. Chunk 1 Floor was pointed back at stage-4-floor-v6.obj. v7 stays on disk as that unchanged copy.");
  log("- Case (a): the ring is a sharp cove. Ring vertices on the exterior wall and the slab top, within 4 ft of the cluster base and below y = 3, move onto a circular fillet. Interior surfaces and everything outside that ring stay put. Tried radii: 3, then 4, then 5.");
  console.log("reading v6 and the repaired mass");
  const v6 = readObj(v6Path);
  const mass = readObj(massPath);
  console.log("base plan");
  const plan = basePlan(mass);
  const before = creaseCount(v6, plan);
  const base = census(v6);
  log(`- v6 baseline under this count: creases ${before.creases}, opposed base edges ${before.groove}, volume ${Math.round(base.volume)}, open ${base.open}, non-manifold ${base.nonManifold}, parts ${base.parts}.`);
  const limit = Math.min(CREASE_LIMIT, before.creases);
  for (const radius of [3, 4, 5]) {
    console.log(`fillet ${radius}`);
    const built = filletRing(v6, plan, radius);
    const welded = weld(built.mesh);
    const row = census(welded);
    const creases = creaseCount(welded, plan);
    const volumeRatio = Math.abs(row.volume - base.volume) / Math.max(1, Math.abs(base.volume));
    const closed = row.open === 0 && row.nonManifold === 0 && row.parts === 1 && row.outward;
    const pass = closed && creases.creases <= limit && volumeRatio < 0.01 && built.maxOutside <= 0.5 && built.moved > 1000 && creases.groove < before.groove * 0.6;
    log(`- Radius ${radius} ft: moved ${built.moved} (mean ${built.meanFt.toFixed(2)} ft), reverted ${built.reverted}. Creases ${creases.creases} (limit ${limit}). Opposed base edges ${before.groove} -> ${creases.groove}. Volume ${Math.round(base.volume)} -> ${Math.round(row.volume)} (${(volumeRatio * 100).toFixed(2)}%). Outside-ring move ${built.maxOutside.toFixed(3)} ft. Open ${row.open}, non-manifold ${row.nonManifold}, parts ${row.parts}, outward ${row.outward}. ${pass ? "Gate pass." : "Gate fail."}`);
    if (!pass) continue;
    await writeObj(v8Path, welded);
    pointFloor(radius);
    log(`- Registered chunk 1 Floor on stage-4-floor-v8.obj with the ${radius} ft cove.`);
    return;
  }
  log("- All three radii failed the gate. Kept Floor v6. v8 was not written.");
}

const entry = process.argv[1]?.replaceAll("\\", "/") ?? "";
if (entry.endsWith("chunk-1-floor-v8-fillet.ts")) {
  void main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
