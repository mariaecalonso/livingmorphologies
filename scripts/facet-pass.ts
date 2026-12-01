/**
 * Planar facet pass on an interior-pass variant.
 * Usage: npx tsx scripts/facet-pass.ts
 *
 * Interior faces only. Exterior faces, the slab band, and boundary vertices
 * stay put. Three outputs: fine 0.6 ft / 20°, medium 1.0 ft / 30°, bold 1.6 ft / 40°.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "../lib/skill4/boolean-adapter";

const SOURCE = path.join(process.cwd(), "data", "interpretation", "reformed", "studio-block", process.argv[2] || "S2g-fuse-interior-v3");
const SLAB = 0.3;
const SPECS = [
  { name: "fine", dev: 0.6, angle: 20 },
  { name: "medium", dev: 1.0, angle: 30 },
  { name: "bold", dev: 1.6, angle: 40 },
];

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Plane = { nx: number; ny: number; nz: number; d: number };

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
  const p = mesh.positions;
  for (let index = 0; index < p.length; index += 3) lines.push(`v ${p[index]} ${p[index + 1]} ${p[index + 2]}`);
  const idx = mesh.indices;
  for (let face = 0; face < idx.length; face += 3) lines.push(`f ${idx[face] + 1} ${idx[face + 1] + 1} ${idx[face + 2] + 1}`);
  writeFileSync(file, lines.join("\n"));
}

function cross(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

function dot(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  return ax * bx + ay * by + az * bz;
}

function lineFromPlanes(a: Plane, b: Plane) {
  const dir = cross(a.nx, a.ny, a.nz, b.nx, b.ny, b.nz);
  const denom = dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2];
  if (denom < 1e-8) return null;
  const c1 = cross(b.nx, b.ny, b.nz, dir[0], dir[1], dir[2]);
  const c2 = cross(dir[0], dir[1], dir[2], a.nx, a.ny, a.nz);
  return {
    px: (c1[0] * a.d + c2[0] * b.d) / denom,
    py: (c1[1] * a.d + c2[1] * b.d) / denom,
    pz: (c1[2] * a.d + c2[2] * b.d) / denom,
    dx: dir[0],
    dy: dir[1],
    dz: dir[2],
  };
}

function solvePlanes(planes: Plane[]) {
  const A = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const b = [0, 0, 0];
  for (const plane of planes) {
    const n = [plane.nx, plane.ny, plane.nz];
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) A[row * 3 + col] += n[row] * n[col];
      b[row] += plane.d * n[row];
    }
  }
  const det =
    A[0] * (A[4] * A[8] - A[5] * A[7]) -
    A[1] * (A[3] * A[8] - A[5] * A[6]) +
    A[2] * (A[3] * A[7] - A[4] * A[6]);
  if (Math.abs(det) < 1e-8) return null;
  const inv = 1 / det;
  const x =
    inv *
    ((A[4] * A[8] - A[5] * A[7]) * b[0] +
      (A[2] * A[7] - A[1] * A[8]) * b[1] +
      (A[1] * A[5] - A[2] * A[4]) * b[2]);
  const y =
    inv *
    ((A[5] * A[6] - A[3] * A[8]) * b[0] +
      (A[0] * A[8] - A[2] * A[6]) * b[1] +
      (A[2] * A[3] - A[0] * A[5]) * b[2]);
  const z =
    inv *
    ((A[3] * A[7] - A[4] * A[6]) * b[0] +
      (A[1] * A[6] - A[0] * A[7]) * b[1] +
      (A[0] * A[4] - A[1] * A[3]) * b[2]);
  return [x, y, z];
}

function clampTo(ox: number, oy: number, oz: number, tx: number, ty: number, tz: number, limit: number) {
  const dx = tx - ox;
  const dy = ty - oy;
  const dz = tz - oz;
  const length = Math.hypot(dx, dy, dz);
  if (length <= limit || length < 1e-8) return [tx, ty, tz];
  const scale = limit / length;
  return [ox + dx * scale, oy + dy * scale, oz + dz * scale];
}

function pointSegmentDistance(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const length = abx * abx + aby * aby + abz * abz;
  if (length < 1e-12) return Math.hypot(px - ax, py - ay, pz - az);
  let t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / length;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t), pz - (az + abz * t));
}

function faceAdjacency(indices: Uint32Array) {
  const faces = indices.length / 3;
  const edges = new Map<string, number[]>();
  const add = (a: number, b: number, face: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const list = edges.get(key);
    if (list) list.push(face);
    else edges.set(key, [face]);
  };
  for (let face = 0; face < faces; face += 1) {
    add(indices[face * 3], indices[face * 3 + 1], face);
    add(indices[face * 3 + 1], indices[face * 3 + 2], face);
    add(indices[face * 3 + 2], indices[face * 3], face);
  }
  const adj: number[][] = Array.from({ length: faces }, () => []);
  for (const list of edges.values()) {
    if (list.length !== 2) continue;
    adj[list[0]].push(list[1]);
    adj[list[1]].push(list[0]);
  }
  return { edges, adj };
}

function grow(mesh: Mesh, interior: Uint8Array, fixed: Uint8Array, dev: number, angle: number) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const faces = idx.length / 3;
  const normals = new Float32Array(faces * 3);
  const area = new Float32Array(faces);
  const cx = new Float32Array(faces);
  const cy = new Float32Array(faces);
  const cz = new Float32Array(faces);
  for (let face = 0; face < faces; face += 1) {
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const n = cross(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2], p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]);
    const length = Math.hypot(n[0], n[1], n[2]);
    area[face] = length * 0.5;
    if (length > 1e-8) {
      normals[face * 3] = n[0] / length;
      normals[face * 3 + 1] = n[1] / length;
      normals[face * 3 + 2] = n[2] / length;
    }
    cx[face] = (p[a] + p[b] + p[c]) / 3;
    cy[face] = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
    cz[face] = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
  }
  const { adj } = faceAdjacency(idx);
  const region = new Int32Array(faces);
  region.fill(-1);
  const planes: Plane[] = [];
  const cos = Math.cos(angle * Math.PI / 180);
  const eligible = (face: number) => interior[face] && area[face] > 1e-6;
  const within = (face: number, plane: Plane) => {
    if (normals[face * 3] * plane.nx + normals[face * 3 + 1] * plane.ny + normals[face * 3 + 2] * plane.nz < cos) return false;
    for (let corner = 0; corner < 3; corner += 1) {
      const v = idx[face * 3 + corner] * 3;
      const distance = Math.abs(plane.nx * p[v] + plane.ny * p[v + 1] + plane.nz * p[v + 2] - plane.d);
      if (distance > dev) return false;
    }
    return true;
  };
  for (let seed = 0; seed < faces; seed += 1) {
    if (region[seed] !== -1 || !eligible(seed)) continue;
    const id = planes.length;
    let sumNx = normals[seed * 3] * area[seed];
    let sumNy = normals[seed * 3 + 1] * area[seed];
    let sumNz = normals[seed * 3 + 2] * area[seed];
    let scx = cx[seed] * area[seed];
    let scy = cy[seed] * area[seed];
    let scz = cz[seed] * area[seed];
    let weight = area[seed];
    const seedNx = normals[seed * 3];
    const seedNy = normals[seed * 3 + 1];
    const seedNz = normals[seed * 3 + 2];
    const currentPlane = (): Plane => {
      const nlen = Math.hypot(sumNx, sumNy, sumNz) || 1;
      const nx = sumNx / nlen;
      const ny = sumNy / nlen;
      const nz = sumNz / nlen;
      return { nx, ny, nz, d: (nx * scx + ny * scy + nz * scz) / (weight || 1) };
    };
    region[seed] = id;
    const queue = [seed];
    for (let head = 0; head < queue.length; head += 1) {
      const face = queue[head];
      for (const next of adj[face]) {
        if (region[next] !== -1 || !eligible(next)) continue;
        const seedDot = normals[next * 3] * seedNx + normals[next * 3 + 1] * seedNy + normals[next * 3 + 2] * seedNz;
        if (seedDot < cos || !within(next, currentPlane())) continue;
        region[next] = id;
        queue.push(next);
        sumNx += normals[next * 3] * area[next];
        sumNy += normals[next * 3 + 1] * area[next];
        sumNz += normals[next * 3 + 2] * area[next];
        scx += cx[next] * area[next];
        scy += cy[next] * area[next];
        scz += cz[next] * area[next];
        weight += area[next];
      }
    }
    planes.push(currentPlane());
  }
  return { region, planes, area };
}

function mergeRegions(mesh: Mesh, region: Int32Array, planes: Plane[], dev: number, angle: number) {
  const idx = mesh.indices;
  const p = mesh.positions;
  const faces = region.length;
  const { adj } = faceAdjacency(idx);
  const cos = Math.cos((angle * Math.PI) / 180);
  const nx = new Float32Array(faces);
  const ny = new Float32Array(faces);
  const nz = new Float32Array(faces);
  const area = new Float32Array(faces);
  for (let face = 0; face < faces; face += 1) {
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const n = cross(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2], p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]);
    const length = Math.hypot(n[0], n[1], n[2]);
    area[face] = length * 0.5;
    if (length > 1e-8) {
      nx[face] = n[0] / length;
      ny[face] = n[1] / length;
      nz[face] = n[2] / length;
    }
  }
  const lists: number[][] = Array.from({ length: planes.length }, () => []);
  for (let face = 0; face < faces; face += 1) if (region[face] >= 0) lists[region[face]].push(face);
  const fit = (a: number, b: number): Plane | null => {
    let sumNx = 0;
    let sumNy = 0;
    let sumNz = 0;
    let scx = 0;
    let scy = 0;
    let scz = 0;
    let weight = 0;
    const take = (face: number) => {
      const w = area[face];
      sumNx += nx[face] * w;
      sumNy += ny[face] * w;
      sumNz += nz[face] * w;
      const ia = idx[face * 3] * 3;
      const ib = idx[face * 3 + 1] * 3;
      const ic = idx[face * 3 + 2] * 3;
      scx += ((p[ia] + p[ib] + p[ic]) / 3) * w;
      scy += ((p[ia + 1] + p[ib + 1] + p[ic + 1]) / 3) * w;
      scz += ((p[ia + 2] + p[ib + 2] + p[ic + 2]) / 3) * w;
      weight += w;
    };
    for (const face of lists[a]) take(face);
    for (const face of lists[b]) take(face);
    const nlen = Math.hypot(sumNx, sumNy, sumNz);
    if (!(nlen > 1e-8) || !(weight > 0)) return null;
    const px = sumNx / nlen;
    const py = sumNy / nlen;
    const pz = sumNz / nlen;
    const d = (px * scx + py * scy + pz * scz) / weight;
    const ok = (face: number) => {
      if (nx[face] * px + ny[face] * py + nz[face] * pz < cos) return false;
      for (let corner = 0; corner < 3; corner += 1) {
        const v = idx[face * 3 + corner] * 3;
        if (Math.abs(px * p[v] + py * p[v + 1] + pz * p[v + 2] - d) > dev + 1e-3) return false;
      }
      return true;
    };
    for (const face of lists[a]) if (!ok(face)) return null;
    for (const face of lists[b]) if (!ok(face)) return null;
    return { nx: px, ny: py, nz: pz, d };
  };
  for (let pass = 0; pass < 24; pass += 1) {
    const seen = new Set<string>();
    const pairs: [number, number][] = [];
    for (let face = 0; face < faces; face += 1) {
      const a = region[face];
      if (a < 0) continue;
      for (const next of adj[face]) {
        const b = region[next];
        if (b < 0 || b === a) continue;
        const lo = a < b ? a : b;
        const hi = a < b ? b : a;
        const key = `${lo}:${hi}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push([lo, hi]);
      }
    }
    pairs.sort((u, v) => lists[u[0]].length + lists[u[1]].length - (lists[v[0]].length + lists[v[1]].length));
    const used = new Uint8Array(lists.length);
    let folded = 0;
    for (const [a, b] of pairs) {
      if (used[a] || used[b] || !lists[a].length || !lists[b].length) continue;
      const plane = fit(a, b);
      if (!plane) continue;
      for (const face of lists[b]) {
        region[face] = a;
        lists[a].push(face);
      }
      lists[b] = [];
      planes[a] = plane;
      used[a] = 1;
      used[b] = 1;
      folded += 1;
    }
    if (!folded) break;
  }
  const remap = new Int32Array(lists.length).fill(-1);
  const nextPlanes: Plane[] = [];
  for (let id = 0; id < lists.length; id += 1) {
    if (!lists[id].length) continue;
    remap[id] = nextPlanes.length;
    nextPlanes.push(planes[id]);
  }
  for (let face = 0; face < faces; face += 1) if (region[face] >= 0) region[face] = remap[region[face]];
  planes.length = 0;
  planes.push(...nextPlanes);
}

function snap(mesh: Mesh, region: Int32Array, planes: Plane[], fixed: Uint8Array, dev: number) {
  const src = mesh.positions;
  const out = Float32Array.from(src);
  const idx = mesh.indices;
  const count = src.length / 3;
  const membership: number[][] = Array.from({ length: count }, () => []);
  for (let face = 0; face < region.length; face += 1) {
    const id = region[face];
    if (id < 0) continue;
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = idx[face * 3 + corner];
      const list = membership[vertex];
      if (!list.includes(id)) list.push(id);
    }
  }
  let maxMove = 0;
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (fixed[vertex]) continue;
    const ids = membership[vertex];
    if (!ids.length) continue;
    const base = vertex * 3;
    const ox = src[base];
    const oy = src[base + 1];
    const oz = src[base + 2];
    let tx = ox;
    let ty = oy;
    let tz = oz;
    if (ids.length === 1) {
      const plane = planes[ids[0]];
      const shift = plane.nx * ox + plane.ny * oy + plane.nz * oz - plane.d;
      tx = ox - plane.nx * shift;
      ty = oy - plane.ny * shift;
      tz = oz - plane.nz * shift;
    } else if (ids.length === 2) {
      const line = lineFromPlanes(planes[ids[0]], planes[ids[1]]);
      if (line) {
        const denom = line.dx * line.dx + line.dy * line.dy + line.dz * line.dz;
        const t = ((ox - line.px) * line.dx + (oy - line.py) * line.dy + (oz - line.pz) * line.dz) / denom;
        tx = line.px + line.dx * t;
        ty = line.py + line.dy * t;
        tz = line.pz + line.dz * t;
      }
    } else {
      const hit = solvePlanes(ids.map((id) => planes[id]));
      if (hit) {
        tx = hit[0];
        ty = hit[1];
        tz = hit[2];
      }
    }
    const moved = clampTo(ox, oy, oz, tx, ty, tz, dev);
    out[base] = moved[0];
    out[base + 1] = moved[1];
    out[base + 2] = moved[2];
    maxMove = Math.max(maxMove, Math.hypot(moved[0] - ox, moved[1] - oy, moved[2] - oz));
  }
  return { positions: out, maxMove };
}

function boundaryLoops(indices: Uint32Array, region: Int32Array, id: number) {
  const next = new Map<number, number[]>();
  const add = (a: number, b: number) => {
    const list = next.get(a);
    if (list) list.push(b);
    else next.set(a, [b]);
  };
  for (let face = 0; face < region.length; face += 1) {
    if (region[face] !== id) continue;
    const a = indices[face * 3];
    const b = indices[face * 3 + 1];
    const c = indices[face * 3 + 2];
    const emit = (u: number, v: number, twin: number) => {
      if (region[twin] === id) return;
      add(u, v);
    };
    emit(a, b, -1);
    emit(b, c, -1);
    emit(c, a, -1);
  }
  return { next, empty: next.size === 0 };
}

function orientedBoundary(indices: Uint32Array, region: Int32Array) {
  const faces = region.length;
  const twin = new Map<string, number>();
  const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  for (let face = 0; face < faces; face += 1) {
    if (region[face] < 0) continue;
    const corners = [indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const name = key(corners[edge], corners[(edge + 1) % 3]);
      const prior = twin.get(name);
      if (prior === undefined) twin.set(name, face);
      else twin.set(name, -2);
    }
  }
  const outgoing = new Map<number, number[]>();
  for (let face = 0; face < faces; face += 1) {
    if (region[face] < 0) continue;
    const corners = [indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const other = twin.get(key(a, b));
      if (other !== undefined && other >= 0 && region[other] === region[face]) continue;
      if (other === -2) {
        const partner = partnerFace(indices, region, face, a, b);
        if (partner >= 0 && region[partner] === region[face]) continue;
      }
      const list = outgoing.get(a);
      if (list) list.push(b);
      else outgoing.set(a, [b]);
    }
  }
  return outgoing;
}

function partnerFace(indices: Uint32Array, region: Int32Array, face: number, a: number, b: number) {
  for (let other = 0; other < region.length; other += 1) {
    if (other === face || region[other] !== region[face]) continue;
    const corners = [indices[other * 3], indices[other * 3 + 1], indices[other * 3 + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      if (corners[edge] === b && corners[(edge + 1) % 3] === a) return other;
    }
  }
  return -1;
}

function loopsOf(indices: Uint32Array, region: Int32Array, id: number) {
  const record = new Map<string, { a: number; b: number; n: number }>();
  for (let face = 0; face < region.length; face += 1) {
    if (region[face] !== id) continue;
    const corners = [indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const item = record.get(key);
      if (item) item.n += 1;
      else record.set(key, { a, b, n: 1 });
    }
  }
  const next = new Map<number, number[]>();
  let boundary = 0;
  for (const item of record.values()) {
    if (item.n !== 1) continue;
    boundary += 1;
    const list = next.get(item.a);
    if (list) list.push(item.b);
    else next.set(item.a, [item.b]);
  }
  if (!boundary) return [];
  const loops: number[][] = [];
  const used = new Set<string>();
  for (const [start, tails] of next) {
    for (const tail of tails) {
      const stamp = `${start}:${tail}`;
      if (used.has(stamp)) continue;
      const loop = [start];
      used.add(stamp);
      let cursor = tail;
      let closed = false;
      for (let guard = 0; guard < boundary + 2; guard += 1) {
        if (cursor === start) {
          closed = true;
          break;
        }
        loop.push(cursor);
        const options = (next.get(cursor) ?? []).filter((vertex) => !used.has(`${cursor}:${vertex}`));
        if (options.length !== 1) break;
        used.add(`${cursor}:${options[0]}`);
        cursor = options[0];
      }
      if (!closed || loop.length < 3) return null;
      loops.push(loop);
    }
  }
  let walked = 0;
  for (const loop of loops) walked += loop.length;
  if (walked !== boundary) return null;
  return loops;
}

function collapseLoops(loops: Map<number, number[][]>, positions: Float32Array, original: Float32Array, fixed: Uint8Array, dev: number) {
  const count = new Map<number, number>();
  for (const group of loops.values()) {
    for (const loop of group) for (const vertex of loop) count.set(vertex, (count.get(vertex) ?? 0) + 1);
  }
  const retired = new Map<string, number[]>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of loops.values()) {
      for (const loop of group) {
        if (loop.length <= 4) continue;
        for (let index = 0; index < loop.length; index += 1) {
          const vertex = loop[index];
          if (fixed[vertex] || (count.get(vertex) ?? 0) !== 2) continue;
          const prev = loop[(index - 1 + loop.length) % loop.length];
          const next = loop[(index + 1) % loop.length];
          const carried = [...(retired.get(edgeKey(prev, vertex)) ?? []), ...(retired.get(edgeKey(vertex, next)) ?? []), vertex];
          const ax = positions[prev * 3];
          const ay = positions[prev * 3 + 1];
          const az = positions[prev * 3 + 2];
          const bx = positions[next * 3];
          const by = positions[next * 3 + 1];
          const bz = positions[next * 3 + 2];
          let legal = true;
          for (const point of carried) {
            const distance = pointSegmentDistance(original[point * 3], original[point * 3 + 1], original[point * 3 + 2], ax, ay, az, bx, by, bz);
            if (distance > dev) {
              legal = false;
              break;
            }
          }
          if (!legal) continue;
          let partner: number[] | null = null;
          let partnerAt = -1;
          for (const otherGroup of loops.values()) {
            for (const other of otherGroup) {
              if (other === loop) continue;
              const at = other.indexOf(vertex);
              if (at < 0) continue;
              const before = other[(at - 1 + other.length) % other.length];
              const after = other[(at + 1) % other.length];
              if ((before === prev && after === next) || (before === next && after === prev)) {
                partner = other;
                partnerAt = at;
              }
            }
          }
          if (!partner || partner.length <= 4) continue;
          loop.splice(index, 1);
          partner.splice(partnerAt, 1);
          retired.delete(edgeKey(prev, vertex));
          retired.delete(edgeKey(vertex, next));
          retired.set(edgeKey(prev, next), carried);
          count.set(vertex, 0);
          changed = true;
          break;
        }
        if (changed) break;
      }
      if (changed) break;
    }
  }
}

function earClip(loop: number[], positions: Float32Array, plane: Plane) {
  const helper = Math.abs(plane.nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = cross(plane.nx, plane.ny, plane.nz, helper[0], helper[1], helper[2]);
  const ul = Math.hypot(u[0], u[1], u[2]) || 1;
  u[0] /= ul;
  u[1] /= ul;
  u[2] /= ul;
  const v = cross(plane.nx, plane.ny, plane.nz, u[0], u[1], u[2]);
  const coords = loop.map((vertex) => {
    const base = vertex * 3;
    return [
      positions[base] * u[0] + positions[base + 1] * u[1] + positions[base + 2] * u[2],
      positions[base] * v[0] + positions[base + 1] * v[1] + positions[base + 2] * v[2],
    ];
  });
  let area = 0;
  for (let index = 0; index < coords.length; index += 1) {
    const next = coords[(index + 1) % coords.length];
    area += coords[index][0] * next[1] - next[0] * coords[index][1];
  }
  const ring = loop.map((vertex, index) => ({ vertex, x: coords[index][0], y: coords[index][1] }));
  if (area < 0) ring.reverse();
  const tris: number[] = [];
  let guard = 0;
  while (ring.length > 3 && guard < ring.length * ring.length) {
    guard += 1;
    let clipped = false;
    for (let index = 0; index < ring.length; index += 1) {
      const prev = ring[(index - 1 + ring.length) % ring.length];
      const curr = ring[index];
      const next = ring[(index + 1) % ring.length];
      const crossZ = (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
      if (crossZ <= 1e-8) continue;
      let contains = false;
      for (const point of ring) {
        if (point === prev || point === curr || point === next) continue;
        const c1 = (curr.x - prev.x) * (point.y - prev.y) - (curr.y - prev.y) * (point.x - prev.x);
        const c2 = (next.x - curr.x) * (point.y - curr.y) - (next.y - curr.y) * (point.x - curr.x);
        const c3 = (prev.x - next.x) * (point.y - next.y) - (prev.y - next.y) * (point.x - next.x);
        if (c1 > 1e-8 && c2 > 1e-8 && c3 > 1e-8) {
          contains = true;
          break;
        }
      }
      if (contains) continue;
      tris.push(prev.vertex, curr.vertex, next.vertex);
      ring.splice(index, 1);
      clipped = true;
      break;
    }
    if (!clipped) return null;
  }
  if (ring.length === 3) tris.push(ring[0].vertex, ring[1].vertex, ring[2].vertex);
  return tris;
}

function rebuild(mesh: Mesh, region: Int32Array, planes: Plane[], positions: Float32Array, fixed: Uint8Array, dev: number, doCollapse: boolean) {
  const idx = mesh.indices;
  const loops = new Map<number, number[][]>();
  let canCollapse = true;
  for (let id = 0; id < planes.length; id += 1) {
    const found = loopsOf(idx, region, id);
    if (!found) {
      canCollapse = false;
      continue;
    }
    loops.set(id, found);
  }
  if (canCollapse && doCollapse) collapseLoops(loops, positions, mesh.positions, fixed, dev);
  const out: number[] = [];
  const facetArea: number[] = [];
  for (let face = 0; face < region.length; face += 1) {
    if (region[face] >= 0) continue;
    out.push(idx[face * 3], idx[face * 3 + 1], idx[face * 3 + 2]);
  }
  for (let id = 0; id < planes.length; id += 1) {
    const group = loops.get(id) ?? null;
    let emitted = false;
    let areaSum = 0;
    if (group) {
      const tris: number[] = [];
      let ok = true;
      for (const loop of group) {
        const unique = loop.filter((vertex, index) => vertex !== loop[(index + 1) % loop.length]);
        const clipped = unique.length >= 3 ? earClip(unique, positions, planes[id]) : null;
        if (!clipped) {
          ok = false;
          break;
        }
        tris.push(...clipped);
      }
      if (ok) {
        for (let triangle = 0; triangle < tris.length; triangle += 3) {
          const a = tris[triangle] * 3;
          const b = tris[triangle + 1] * 3;
          const c = tris[triangle + 2] * 3;
          const n = cross(positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2], positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]);
          areaSum += Math.hypot(n[0], n[1], n[2]) * 0.5;
        }
        out.push(...tris);
        emitted = true;
      }
    }
    if (!emitted) {
      areaSum = 0;
      for (let face = 0; face < region.length; face += 1) {
        if (region[face] !== id) continue;
        const a = idx[face * 3];
        const b = idx[face * 3 + 1];
        const c = idx[face * 3 + 2];
        out.push(a, b, c);
        const n = cross(
          positions[b * 3] - positions[a * 3],
          positions[b * 3 + 1] - positions[a * 3 + 1],
          positions[b * 3 + 2] - positions[a * 3 + 2],
          positions[c * 3] - positions[a * 3],
          positions[c * 3 + 1] - positions[a * 3 + 1],
          positions[c * 3 + 2] - positions[a * 3 + 2],
        );
        areaSum += Math.hypot(n[0], n[1], n[2]) * 0.5;
      }
    }
    facetArea.push(areaSum);
  }
  return { indices: Uint32Array.from(out), facetArea, simple: canCollapse };
}

function edgeHistogram(indices: Uint32Array) {
  const edges = new Map<string, number>();
  for (let face = 0; face < indices.length; face += 3) {
    const corners = [indices[face], indices[face + 1], indices[face + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  const hist = new Map<number, number>();
  for (const count of edges.values()) hist.set(count, (hist.get(count) ?? 0) + 1);
  return [...hist.entries()];
}

function manifold(indices: Uint32Array) {
  const edges = new Map<string, number>();
  for (let face = 0; face < indices.length; face += 3) {
    const corners = [indices[face], indices[face + 1], indices[face + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  for (const count of edges.values()) if (count !== 2) return false;
  return true;
}

function edgeHits(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-7) return false;
  const inv = 1 / det;
  const tx = ox - ax;
  const ty = oy - ay;
  const tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < 0.05 || u > 0.95) return false;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0.05 || u + v > 0.95) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  if (t <= 0.05 || t >= 0.95) return false;
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const nlen = Math.hypot(nx, ny, nz) || 1;
  const da = Math.abs((nx * (ox - ax) + ny * (oy - ay) + nz * (oz - az)) / nlen);
  const db = Math.abs((nx * (ox + dx - ax) + ny * (oy + dy - ay) + nz * (oz + dz - az)) / nlen);
  return Math.min(da, db) >= 0.05;
}

function selfIntersects(mesh: Mesh, budget: number) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const faces = idx.length / 3;
  const CELL = 3;
  const buckets = new Map<number, number[]>();
  const box = new Float32Array(faces * 6);
  const live = new Uint8Array(faces);
  for (let face = 0; face < faces; face += 1) {
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const n = cross(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2], p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]);
    if (Math.hypot(n[0], n[1], n[2]) < 1e-4) continue;
    live[face] = 1;
    const minX = Math.min(p[a], p[b], p[c]);
    const minY = Math.min(p[a + 1], p[b + 1], p[c + 1]);
    const minZ = Math.min(p[a + 2], p[b + 2], p[c + 2]);
    const maxX = Math.max(p[a], p[b], p[c]);
    const maxY = Math.max(p[a + 1], p[b + 1], p[c + 1]);
    const maxZ = Math.max(p[a + 2], p[b + 2], p[c + 2]);
    const at = face * 6;
    box[at] = minX;
    box[at + 1] = minY;
    box[at + 2] = minZ;
    box[at + 3] = maxX;
    box[at + 4] = maxY;
    box[at + 5] = maxZ;
    const x0 = Math.floor(minX / CELL);
    const x1 = Math.floor(maxX / CELL);
    const y0 = Math.floor(minY / CELL);
    const y1 = Math.floor(maxY / CELL);
    const z0 = Math.floor(minZ / CELL);
    const z1 = Math.floor(maxZ / CELL);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        for (let z = z0; z <= z1; z += 1) {
          const key = ((x + 5000) * 20001 + (y + 500)) * 20001 + (z + 5000);
          const list = buckets.get(key);
          if (list) list.push(face);
          else buckets.set(key, [face]);
        }
      }
    }
  }
  let hits = 0;
  const seen = new Uint32Array(faces);
  let stamp = 1;
  for (let face = 0; face < faces; face += 1) {
    if (!live[face]) continue;
    stamp += 1;
    const x0 = Math.floor(box[face * 6] / CELL);
    const x1 = Math.floor(box[face * 6 + 3] / CELL);
    const y0 = Math.floor(box[face * 6 + 1] / CELL);
    const y1 = Math.floor(box[face * 6 + 4] / CELL);
    const z0 = Math.floor(box[face * 6 + 2] / CELL);
    const z1 = Math.floor(box[face * 6 + 5] / CELL);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        for (let z = z0; z <= z1; z += 1) {
          const list = buckets.get(((x + 5000) * 20001 + (y + 500)) * 20001 + (z + 5000));
          if (!list) continue;
          for (const other of list) {
            if (other <= face || !live[other] || seen[other] === stamp) continue;
            seen[other] = stamp;
            const ia = idx[face * 3];
            const ib = idx[face * 3 + 1];
            const ic = idx[face * 3 + 2];
            const ja = idx[other * 3];
            const jb = idx[other * 3 + 1];
            const jc = idx[other * 3 + 2];
            if (ia === ja || ia === jb || ia === jc || ib === ja || ib === jb || ib === jc || ic === ja || ic === jb || ic === jc) continue;
            const ax = p[ia * 3];
            const ay = p[ia * 3 + 1];
            const az = p[ia * 3 + 2];
            const bx = p[ib * 3];
            const by = p[ib * 3 + 1];
            const bz = p[ib * 3 + 2];
            const cx = p[ic * 3];
            const cy = p[ic * 3 + 1];
            const cz = p[ic * 3 + 2];
            const dx = p[ja * 3];
            const dy = p[ja * 3 + 1];
            const dz = p[ja * 3 + 2];
            const ex = p[jb * 3];
            const ey = p[jb * 3 + 1];
            const ez = p[jb * 3 + 2];
            const fx = p[jc * 3];
            const fy = p[jc * 3 + 1];
            const fz = p[jc * 3 + 2];
            const hit =
              edgeHits(ax, ay, az, bx - ax, by - ay, bz - az, dx, dy, dz, ex, ey, ez, fx, fy, fz) ||
              edgeHits(bx, by, bz, cx - bx, cy - by, cz - bz, dx, dy, dz, ex, ey, ez, fx, fy, fz) ||
              edgeHits(cx, cy, cz, ax - cx, ay - cy, az - cz, dx, dy, dz, ex, ey, ez, fx, fy, fz) ||
              edgeHits(dx, dy, dz, ex - dx, ey - dy, ez - dz, ax, ay, az, bx, by, bz, cx, cy, cz) ||
              edgeHits(ex, ey, ez, fx - ex, fy - ey, fz - ez, ax, ay, az, bx, by, bz, cx, cy, cz) ||
              edgeHits(fx, fy, fz, dx - fx, dy - fy, dz - fz, ax, ay, az, bx, by, bz, cx, cy, cz);
            if (!hit) continue;
            hits += 1;
            if (hits > budget) return hits;
          }
        }
      }
    }
  }
  return hits;
}

function sharpShare(mesh: Mesh) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const faces = idx.length / 3;
  const normals = new Float32Array(faces * 3);
  for (let face = 0; face < faces; face += 1) {
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const n = cross(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2], p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]);
    const length = Math.hypot(n[0], n[1], n[2]) || 1;
    normals[face * 3] = n[0] / length;
    normals[face * 3 + 1] = n[1] / length;
    normals[face * 3 + 2] = n[2] / length;
  }
  const edges = new Map<string, number[]>();
  for (let face = 0; face < faces; face += 1) {
    const corners = [idx[face * 3], idx[face * 3 + 1], idx[face * 3 + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const list = edges.get(key);
      if (list) list.push(face);
      else edges.set(key, [face]);
    }
  }
  const limit = Math.cos(10 * Math.PI / 180);
  let total = 0;
  let sharp = 0;
  for (const [key, list] of edges) {
    if (list.length !== 2) continue;
    const [a, b] = key.split(":").map(Number);
    const length = Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
    total += length;
    const dotN =
      normals[list[0] * 3] * normals[list[1] * 3] +
      normals[list[0] * 3 + 1] * normals[list[1] * 3 + 1] +
      normals[list[0] * 3 + 2] * normals[list[1] * 3 + 2];
    if (dotN < limit) sharp += length;
  }
  return total > 0 ? sharp / total : 0;
}

function fixedVertices(mesh: Mesh, interior: Uint8Array) {
  const count = mesh.positions.length / 3;
  const fixed = new Uint8Array(count);
  const onExterior = new Uint8Array(count);
  const idx = mesh.indices;
  const p = mesh.positions;
  for (let face = 0; face < interior.length; face += 1) {
    if (interior[face]) continue;
    onExterior[idx[face * 3]] = 1;
    onExterior[idx[face * 3 + 1]] = 1;
    onExterior[idx[face * 3 + 2]] = 1;
  }
  const { edges } = faceAdjacency(idx);
  for (const [key, list] of edges) {
    if (list.length === 2) continue;
    const [a, b] = key.split(":").map(Number);
    fixed[a] = 1;
    fixed[b] = 1;
  }
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (onExterior[vertex] || p[vertex * 3 + 1] <= SLAB) fixed[vertex] = 1;
  }
  return fixed;
}

function decimate(indices: Uint32Array, positions: Float32Array, original: Float32Array, region: Int32Array, fixed: Uint8Array, dev: number, interiorOnly: boolean) {
  const faceCount = indices.length / 3;
  const vcount = positions.length / 3;
  const faces: number[][] = [];
  const alive = new Uint8Array(faceCount);
  const incident: number[][] = Array.from({ length: vcount }, () => []);
  for (let face = 0; face < faceCount; face += 1) {
    alive[face] = 1;
    const tri = [indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]];
    faces.push(tri);
    incident[tri[0]].push(face);
    incident[tri[1]].push(face);
    incident[tri[2]].push(face);
  }
  const carried: number[][] = Array.from({ length: vcount }, (_, vertex) => [vertex]);
  const near = (vertex: number, x: number, y: number, z: number) => {
    for (const id of carried[vertex]) {
      if (Math.hypot(original[id * 3] - x, original[id * 3 + 1] - y, original[id * 3 + 2] - z) > dev + 1e-3) return false;
    }
    return true;
  };
  const neighborSet = (vertex: number) => {
    const set = new Set<number>();
    for (const face of incident[vertex]) {
      if (!alive[face]) continue;
      for (const other of faces[face]) if (other !== vertex) set.add(other);
    }
    return set;
  };
  const collapse = (remove: number, keep: number) => {
    if (fixed[remove] || remove === keep || !near(remove, positions[keep * 3], positions[keep * 3 + 1], positions[keep * 3 + 2])) return false;
    const edgeFaces: number[] = [];
    for (const face of incident[remove]) {
      if (!alive[face]) continue;
      if (region[face] < 0) return false;
      const tri = faces[face];
      if (tri[0] === keep || tri[1] === keep || tri[2] === keep) edgeFaces.push(face);
    }
    if (edgeFaces.length < 1 || edgeFaces.length > 2) return false;
    if (interiorOnly) {
      const id = region[edgeFaces[0]];
      if (edgeFaces.some((face) => region[face] !== id)) return false;
    }
    const around = neighborSet(remove);
    const keepNeighbors = neighborSet(keep);
    const apex: number[] = [];
    for (const vertex of around) if (vertex !== keep && keepNeighbors.has(vertex)) apex.push(vertex);
    if (apex.length !== edgeFaces.length) return false;
    for (const face of incident[remove]) {
      if (!alive[face] || edgeFaces.includes(face)) continue;
      const next = faces[face].map((vertex) => (vertex === remove ? keep : vertex));
      if (new Set(next).size < 3) continue;
      for (const other of incident[keep]) {
        if (!alive[other]) continue;
        const tri = faces[other];
        if (tri.includes(next[0]) && tri.includes(next[1]) && tri.includes(next[2])) return false;
      }
    }
    for (const face of edgeFaces) alive[face] = 0;
    for (const face of incident[remove]) {
      if (!alive[face]) continue;
      const tri = faces[face];
      for (let corner = 0; corner < 3; corner += 1) if (tri[corner] === remove) tri[corner] = keep;
      if (new Set(tri).size < 3) {
        alive[face] = 0;
        continue;
      }
      incident[keep].push(face);
    }
    carried[keep].push(...carried[remove]);
    carried[remove] = [];
    incident[remove] = [];
    return true;
  };
  for (let pass = 0; pass < 32; pass += 1) {
    const locked = new Uint8Array(vcount);
    let removed = 0;
    for (let face = 0; face < faceCount; face += 1) {
      if (!alive[face] || region[face] < 0) continue;
      const tri = faces[face];
      for (let edge = 0; edge < 3; edge += 1) {
        const a = tri[edge];
        const b = tri[(edge + 1) % 3];
        if (locked[a] || locked[b]) continue;
        const remove = !fixed[b] ? b : !fixed[a] ? a : -1;
        const keep = remove === b ? a : remove === a ? b : -1;
        if (remove < 0 || !collapse(remove, keep)) {
          if (remove < 0 || fixed[keep] || !collapse(keep, remove)) continue;
          locked[keep] = 1;
          locked[remove] = 1;
          removed += 1;
          break;
        }
        locked[remove] = 1;
        locked[keep] = 1;
        removed += 1;
        break;
      }
    }
    if (!removed) break;
  }
  const out: number[] = [];
  const area = new Map<number, number>();
  for (let face = 0; face < faceCount; face += 1) {
    if (!alive[face]) continue;
    const tri = faces[face];
    out.push(tri[0], tri[1], tri[2]);
    if (region[face] < 0) continue;
    const a = tri[0] * 3;
    const b = tri[1] * 3;
    const c = tri[2] * 3;
    const n = cross(positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2], positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]);
    area.set(region[face], (area.get(region[face]) ?? 0) + Math.hypot(n[0], n[1], n[2]) * 0.5);
  }
  const areas = [...area.values()];
  return {
    indices: Uint32Array.from(out),
    meanFacetArea: areas.length ? areas.reduce((sum, value) => sum + value, 0) / areas.length : 0,
  };
}

type Kernel = Awaited<ReturnType<typeof loadBooleanKernel>>;

function archRing(width: number, height: number): [number, number][] {
  const half = width / 2;
  const rise = Math.min(half, height * 0.45);
  const spring = Math.max(0.4, height - rise);
  const ring: [number, number][] = [[-half, 0.05], [half, 0.05], [half, spring]];
  for (let step = 1; step <= 14; step += 1) {
    const t = (Math.PI * step) / 14;
    ring.push([Math.cos(t) * half, spring + Math.sin(t) * rise]);
  }
  return ring;
}

function cutterSite(mesh: Mesh) {
  const p = mesh.positions;
  const idx = mesh.indices;
  let best = 0;
  let score = -1;
  let nx = 0;
  let ny = 1;
  let nz = 0;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let face = 0; face < idx.length / 3; face += 1) {
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const n = cross(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2], p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]);
    const length = Math.hypot(n[0], n[1], n[2]);
    if (length < 1e-4) continue;
    const upright = 1 - Math.abs(n[1] / length);
    const value = upright * upright * length;
    if (value <= score) continue;
    score = value;
    best = face;
    nx = n[0] / length;
    ny = n[1] / length;
    nz = n[2] / length;
    x = (p[a] + p[b] + p[c]) / 3;
    y = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
    z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
  }
  if (score < 0) {
    x = p[idx[best] * 3];
    y = p[idx[best] * 3 + 1];
    z = p[idx[best] * 3 + 2];
  }
  return { x, y, z, nx, ny, nz };
}

function booleanProof(wasm: Kernel, mesh: Mesh) {
  const site = cutterSite(mesh);
  let solid: InstanceType<Kernel["Manifold"]> | null = null;
  try {
    solid = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    if (solid.status() !== "NoError") return { union: false, cut: false, status: solid.status() };
    const cube = wasm.Manifold.cube([10, 10, 10], true).translate([site.x, site.y, site.z]);
    const united = solid.add(cube);
    const union = united.status() === "NoError";
    cube.delete();
    united.delete();
    const hx = site.nz;
    const hy = 0;
    const hz = -site.nx;
    const span = Math.hypot(hx, hy, hz) || 1;
    const xx = hx / span;
    const xy = hy / span;
    const xz = hz / span;
    const yx = site.ny * xz - site.nz * xy;
    const yy = site.nz * xx - site.nx * xz;
    const yz = site.nx * xy - site.ny * xx;
    const section = new wasm.CrossSection([archRing(6, 9)], "Positive");
    const prism = section.extrude(12, 0, 0, 1, true);
    section.delete();
    const tool = prism.transform([
      xx, xy, xz, 0,
      yx, yy, yz, 0,
      site.nx, site.ny, site.nz, 0,
      site.x, site.y, site.z, 1,
    ]);
    prism.delete();
    const cutMesh = solid.subtract(tool);
    const cut = cutMesh.status() === "NoError";
    const status = cut ? "NoError" : cutMesh.status();
    tool.delete();
    cutMesh.delete();
    return { union, cut, status };
  } catch (error) {
    return { union: false, cut: false, status: error instanceof Error ? error.message : "boolean-failed" };
  } finally {
    solid?.delete();
  }
}

async function facetComponent(wasm: Kernel, mesh: Mesh, interior: Uint8Array, dev: number, angle: number) {
  const fixed = fixedVertices(mesh, interior);
  const grown = grow(mesh, interior, fixed, dev, angle);
  mergeRegions(mesh, grown.region, grown.planes, dev, angle);
  const snapped = snap(mesh, grown.region, grown.planes, fixed, dev);
  let chosen: { mesh: Mesh; meanFacetArea: number; mode: string; proof: ReturnType<typeof booleanProof> } | null = null;
  const attempts = [
    { positions: snapped.positions, scale: 1, mode: "collapsed" },
    { positions: snapped.positions, scale: 0.7, mode: "collapsed" },
    { positions: mesh.positions, scale: 1, mode: "collapsed" },
  ];
  for (const attempt of attempts) {
    const built = decimate(mesh.indices, attempt.positions, mesh.positions, grown.region, fixed, dev * attempt.scale, false);
    const candidate: Mesh = { positions: attempt.positions, indices: built.indices };
    if (!manifold(candidate.indices)) continue;
    const proof = booleanProof(wasm, candidate);
    if (!proof.union || !proof.cut) continue;
    chosen = { mesh: candidate, meanFacetArea: built.meanFacetArea, mode: attempt.mode, proof };
    break;
  }
  if (!chosen) {
    const proof = booleanProof(wasm, mesh);
    const areas = new Map<number, number>();
    for (let face = 0; face < grown.region.length; face += 1) {
      if (grown.region[face] < 0) continue;
      const a = mesh.indices[face * 3] * 3;
      const b = mesh.indices[face * 3 + 1] * 3;
      const c = mesh.indices[face * 3 + 2] * 3;
      const n = cross(mesh.positions[b] - mesh.positions[a], mesh.positions[b + 1] - mesh.positions[a + 1], mesh.positions[b + 2] - mesh.positions[a + 2], mesh.positions[c] - mesh.positions[a], mesh.positions[c + 1] - mesh.positions[a + 1], mesh.positions[c + 2] - mesh.positions[a + 2]);
      areas.set(grown.region[face], (areas.get(grown.region[face]) ?? 0) + Math.hypot(n[0], n[1], n[2]) * 0.5);
    }
    const meanFacetArea = areas.size ? [...areas.values()].reduce((sum, value) => sum + value, 0) / areas.size : 0;
    chosen = { mesh, meanFacetArea, mode: "rejected", proof };
  }
  let maxDeviation = 0;
  const count = Math.min(mesh.positions.length, chosen.mesh.positions.length);
  for (let index = 0; index < count; index += 3) {
    maxDeviation = Math.max(maxDeviation, Math.hypot(chosen.mesh.positions[index] - mesh.positions[index], chosen.mesh.positions[index + 1] - mesh.positions[index + 1], chosen.mesh.positions[index + 2] - mesh.positions[index + 2]));
  }
  return {
    mesh: chosen.mesh,
    regions: grown.planes.length,
    meanFacetArea: chosen.meanFacetArea,
    maxDeviation,
    faces: chosen.mesh.indices.length / 3,
    manifold: manifold(chosen.mesh.indices),
    kept: chosen.mode !== "rejected",
    mode: chosen.mode,
    over10: sharpShare(chosen.mesh),
    proof: chosen.proof,
  };
}
async function main() {
  const probe = lineFromPlanes({ nx: 0, ny: 0, nz: 1, d: 2 }, { nx: 1, ny: 0, nz: 0, d: 3 });
  if (!probe || Math.hypot(probe.px - 3, probe.py, probe.pz - 2) > 1e-4) throw new Error("plane intersection self-test failed");
  const tags = JSON.parse(readFileSync(path.join(SOURCE, "face-tags.json"), "utf8")) as {
    components: Record<string, { tags: string }>;
  };
  const walls = readdirSync(SOURCE).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  const summary: Record<string, unknown>[] = [];
  const wanted = process.env.SPEC?.split(",").map((name) => name.trim()).filter(Boolean);
  const specs = wanted?.length ? SPECS.filter((spec) => wanted.includes(spec.name)) : SPECS;
  const wasm = await loadBooleanKernel();
  for (const spec of specs) {
    const stem = path.basename(SOURCE).replace(/-interior-v3$/, "-iv3");
    const outDir = path.join(path.dirname(SOURCE), `${stem}-facet-${spec.name}`);
    mkdirSync(outDir, { recursive: true });
    if (existsSync(path.join(SOURCE, "floor.obj"))) copyFileSync(path.join(SOURCE, "floor.obj"), path.join(outDir, "floor.obj"));
    if (existsSync(path.join(SOURCE, "components.json"))) copyFileSync(path.join(SOURCE, "components.json"), path.join(outDir, "components.json"));
    const only = process.env.ONLY;
    const rows = [];
    for (const file of walls) {
      const label = file.match(/(\d+)/)?.[1] ?? file;
      if (only && label !== only) continue;
      const mesh = readObj(path.join(SOURCE, file));
      const tag = tags.components[label]?.tags ?? "";
      if (tag.length !== mesh.indices.length / 3) throw new Error(`${label} tag count ${tag.length} != faces ${mesh.indices.length / 3}`);
      const interior = Uint8Array.from(tag, (char) => (char === "i" ? 1 : 0));
      const faced = await facetComponent(wasm, mesh, interior, spec.dev, spec.angle);
      if (faced.kept) writeObj(path.join(outDir, file), faced.mesh);
      else copyFileSync(path.join(SOURCE, file), path.join(outDir, file));
      const row = {
        component: label,
        regions: faced.regions,
        meanFacetArea: Number(faced.meanFacetArea.toFixed(2)),
        maxDeviation: Number(faced.maxDeviation.toFixed(3)),
        edgesOver10: Number(faced.over10.toFixed(4)),
        facesBefore: mesh.indices.length / 3,
        facesAfter: faced.faces,
        manifold: faced.manifold,
        mode: faced.mode,
        booleanUnion: faced.proof.union,
        booleanCut: faced.proof.cut,
        booleanStatus: faced.proof.status,
      };
      rows.push(row);
      console.log(spec.name, JSON.stringify(row));
    }
    const report = { variant: `${stem}-facet-${spec.name}`, source: path.basename(SOURCE), deviationFeet: spec.dev, angleDegrees: spec.angle, components: rows };
    writeFileSync(path.join(outDir, "facet-report.json"), `${JSON.stringify(report, null, 2)}\n`);
    summary.push(report);
  }
  const stem = path.basename(SOURCE).replace(/-interior-v3$/, "-iv3");
  writeFileSync(path.join(path.dirname(SOURCE), `${stem}-facet-report.json`), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify({ variants: SPECS.map((spec) => spec.name) }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
