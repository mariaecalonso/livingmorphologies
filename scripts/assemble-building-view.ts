/**
 * Rebuild the viewer variant building/BUILDING from the current chunks.
 *   npx tsx scripts/assemble-building-view.ts
 *
 * Reads the studio block and the cluster copies. Writes only
 * data/interpretation/reformed/building/BUILDING.
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readEnclosureReferenceMesh } from "../lib/interpretation/enclosure-reference";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "data", "interpretation", "reformed", "building", "BUILDING");
const MAX = 400_000;
const FAR = 120_000;
const CLAY: [number, number, number] = [212 / 255, 207 / 255, 198 / 255];
const FLOOR: [number, number, number] = [154 / 255, 149 / 255, 140 / 255];
const TINTS: [number, number, number][] = [
  [0.86, 0.78, 0.72],
  [0.75, 0.8, 0.84],
  [0.76, 0.84, 0.78],
  [0.84, 0.76, 0.78],
  [0.78, 0.78, 0.86],
  [0.82, 0.78, 0.86],
];

type Mesh = { positions: Float32Array; indices: Uint32Array };

function unpack(value: string, floats: boolean) {
  const bytes = Buffer.from(value, "base64");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return floats ? new Float32Array(copy.buffer) : new Uint32Array(copy.buffer);
}

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function fit(mesh: Mesh, target = MAX): Mesh {
  if (mesh.indices.length / 3 <= target) return mesh;
  let positions = mesh.positions;
  let indices = mesh.indices;
  for (let guard = 0; guard < 12 && indices.length / 3 > target; guard += 1) {
    const next = collapsePass(positions, indices, target);
    if (next.indices.length >= indices.length * 0.98) break;
    positions = next.positions;
    indices = next.indices;
    console.log(`  ${Math.round(indices.length / 3).toLocaleString()} faces`);
  }
  return dropStrands({ positions, indices });
}

function collapsePass(pos: Float32Array, idx: Uint32Array, target: number): Mesh {
  const vertexCount = pos.length / 3;
  const faceCount = idx.length / 3;
  const quadrics = new Float64Array(vertexCount * 10);
  const facesOf: number[][] = Array.from({ length: vertexCount }, () => []);
  const normals = new Float32Array(faceCount * 3);
  for (let face = 0; face < faceCount; face += 1) {
    const a = idx[face * 3];
    const b = idx[face * 3 + 1];
    const c = idx[face * 3 + 2];
    const ax = pos[a * 3];
    const ay = pos[a * 3 + 1];
    const az = pos[a * 3 + 2];
    const bx = pos[b * 3];
    const by = pos[b * 3 + 1];
    const bz = pos[b * 3 + 2];
    const cx = pos[c * 3];
    const cy = pos[c * 3 + 1];
    const cz = pos[c * 3 + 2];
    const n = faceNormal(ax, ay, az, bx, by, bz, cx, cy, cz);
    normals[face * 3] = n[0];
    normals[face * 3 + 1] = n[1];
    normals[face * 3 + 2] = n[2];
    const plane = [n[0], n[1], n[2], -(n[0] * ax + n[1] * ay + n[2] * az)];
    const ids = [a, b, c];
    const points = [[ax, ay, az], [bx, by, bz], [cx, cy, cz]];
    for (let corner = 0; corner < 3; corner += 1) {
      const origin = points[corner];
      const left = points[(corner + 1) % 3];
      const right = points[(corner + 2) % 3];
      const ux = left[0] - origin[0];
      const uy = left[1] - origin[1];
      const uz = left[2] - origin[2];
      const vx = right[0] - origin[0];
      const vy = right[1] - origin[1];
      const vz = right[2] - origin[2];
      const ul = Math.hypot(ux, uy, uz) || 1;
      const vl = Math.hypot(vx, vy, vz) || 1;
      const dot = Math.min(1, Math.max(-1, (ux * vx + uy * vy + uz * vz) / (ul * vl)));
      addPlane(quadrics, ids[corner], plane, Math.max(0.05, Math.acos(dot)));
      facesOf[ids[corner]].push(face);
    }
  }
  const edgeFaces = new Map<string, number[]>();
  for (let face = 0; face < faceCount; face += 1) {
    for (let edge = 0; edge < 3; edge += 1) {
      const a = idx[face * 3 + edge];
      const b = idx[face * 3 + (edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const list = edgeFaces.get(key);
      if (list) list.push(face);
      else edgeFaces.set(key, [face]);
    }
  }
  const ranked: { a: number; b: number; error: number; x: number; y: number; z: number }[] = [];
  for (const [key, faces] of edgeFaces) {
    const [aText, bText] = key.split(":");
    const a = Number(aText);
    const b = Number(bText);
    const placed = placement(quadrics, a, b, pos);
    let error = placed.error;
    if (faces.length < 2) error *= 12;
    else {
      const dot = normals[faces[0] * 3] * normals[faces[1] * 3] + normals[faces[0] * 3 + 1] * normals[faces[1] * 3 + 1] + normals[faces[0] * 3 + 2] * normals[faces[1] * 3 + 2];
      if (dot < 0.75) error *= 1 + (0.75 - dot) * 8;
    }
    ranked.push({ a, b, error, x: placed.x, y: placed.y, z: placed.z });
  }
  ranked.sort((left, right) => left.error - right.error);
  const dead = new Uint8Array(vertexCount);
  const locked = new Uint8Array(vertexCount);
  const parent = new Int32Array(vertexCount);
  for (let index = 0; index < vertexCount; index += 1) parent[index] = index;
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    return cursor;
  };
  const moved = Float32Array.from(pos);
  let removed = 0;
  for (const edge of ranked) {
    if (faceCount - removed <= target) break;
    const a = find(edge.a);
    const b = find(edge.b);
    if (a === b || dead[a] || dead[b] || locked[a] || locked[b]) continue;
    if (flips(idx, facesOf, a, b, moved, pos, edge.x, edge.y, edge.z)) continue;
    moved[a * 3] = edge.x;
    moved[a * 3 + 1] = edge.y;
    moved[a * 3 + 2] = edge.z;
    parent[b] = a;
    dead[b] = 1;
    locked[a] = 1;
    locked[b] = 1;
    for (const face of facesOf[edge.b]) {
      const slot = face * 3;
      let uses = 0;
      for (let corner = 0; corner < 3; corner += 1) if (find(idx[slot + corner]) === a) uses += 1;
      if (uses >= 2) removed += 1;
    }
  }
  return compact(moved, idx, find);
}

function addPlane(quadrics: Float64Array, vertex: number, plane: number[], weight: number) {
  const base = vertex * 10;
  const [a, b, c, d] = plane;
  const row = [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d];
  for (let index = 0; index < 10; index += 1) quadrics[base + index] += row[index] * weight;
}

function placement(quadrics: Float64Array, a: number, b: number, pos: Float32Array) {
  const q = new Float64Array(10);
  for (let index = 0; index < 10; index += 1) q[index] = quadrics[a * 10 + index] + quadrics[b * 10 + index];
  const m00 = q[0];
  const m01 = q[1];
  const m02 = q[2];
  const m11 = q[4];
  const m12 = q[5];
  const m22 = q[7];
  const det = m00 * (m11 * m22 - m12 * m12) - m01 * (m01 * m22 - m12 * m02) + m02 * (m01 * m12 - m11 * m02);
  const mx = (pos[a * 3] + pos[b * 3]) / 2;
  const my = (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2;
  const mz = (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2;
  let x = mx;
  let y = my;
  let z = mz;
  if (Math.abs(det) > 1e-8) {
    const bx = -q[3];
    const by = -q[6];
    const bz = -q[8];
    x = (bx * (m11 * m22 - m12 * m12) - m01 * (by * m22 - m12 * bz) + m02 * (by * m12 - m11 * bz)) / det;
    y = (m00 * (by * m22 - m12 * bz) - bx * (m01 * m22 - m12 * m02) + m02 * (m01 * bz - by * m02)) / det;
    z = (m00 * (m11 * bz - by * m12) - m01 * (m01 * bz - by * m02) + bx * (m01 * m12 - m11 * m02)) / det;
    const span = Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]) || 1;
    if (Math.hypot(x - mx, y - my, z - mz) > span) {
      x = mx;
      y = my;
      z = mz;
    }
  }
  const error = q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];
  return { x, y, z, error };
}

function faceNormal(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  const length = Math.hypot(nx, ny, nz) || 1;
  return [nx / length, ny / length, nz / length];
}

function flips(idx: Uint32Array, facesOf: number[][], a: number, b: number, moved: Float32Array, pos: Float32Array, x: number, y: number, z: number) {
  const seen = new Set<number>();
  for (const vertex of [a, b]) {
    for (const face of facesOf[vertex] ?? []) {
      if (seen.has(face)) continue;
      seen.add(face);
      const ids = [idx[face * 3], idx[face * 3 + 1], idx[face * 3 + 2]];
      const next = ids.map((id) => id === b ? a : id);
      if (next[0] === next[1] || next[1] === next[2] || next[0] === next[2]) continue;
      const oldN = faceNormal(pos[ids[0] * 3], pos[ids[0] * 3 + 1], pos[ids[0] * 3 + 2], pos[ids[1] * 3], pos[ids[1] * 3 + 1], pos[ids[1] * 3 + 2], pos[ids[2] * 3], pos[ids[2] * 3 + 1], pos[ids[2] * 3 + 2]);
      const oldLongest = Math.max(
        Math.hypot(pos[ids[0] * 3] - pos[ids[1] * 3], pos[ids[0] * 3 + 1] - pos[ids[1] * 3 + 1], pos[ids[0] * 3 + 2] - pos[ids[1] * 3 + 2]),
        Math.hypot(pos[ids[1] * 3] - pos[ids[2] * 3], pos[ids[1] * 3 + 1] - pos[ids[2] * 3 + 1], pos[ids[1] * 3 + 2] - pos[ids[2] * 3 + 2]),
        Math.hypot(pos[ids[2] * 3] - pos[ids[0] * 3], pos[ids[2] * 3 + 1] - pos[ids[0] * 3 + 1], pos[ids[2] * 3 + 2] - pos[ids[0] * 3 + 2]),
      );
      const point = (id: number) => id === a ? [x, y, z] : [moved[id * 3], moved[id * 3 + 1], moved[id * 3 + 2]];
      const pa = point(next[0]);
      const pb = point(next[1]);
      const pc = point(next[2]);
      const nn = faceNormal(pa[0], pa[1], pa[2], pb[0], pb[1], pb[2], pc[0], pc[1], pc[2]);
      if (nn[0] * oldN[0] + nn[1] * oldN[1] + nn[2] * oldN[2] <= 0) return true;
      const longest = Math.max(Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]), Math.hypot(pc[0] - pb[0], pc[1] - pb[1], pc[2] - pb[2]), Math.hypot(pa[0] - pc[0], pa[1] - pc[1], pa[2] - pc[2]));
      if (longest > Math.max(4, oldLongest * 2)) return true;
    }
  }
  return false;
}

function compact(pos: Float32Array, idx: Uint32Array, find: (index: number) => number): Mesh {
  const map = new Int32Array(pos.length / 3).fill(-1);
  const packed: number[] = [];
  const faces: number[] = [];
  const resolve = (index: number) => {
    const id = find(index);
    if (map[id] < 0) {
      map[id] = packed.length / 3;
      packed.push(pos[id * 3], pos[id * 3 + 1], pos[id * 3 + 2]);
    }
    return map[id];
  };
  for (let index = 0; index < idx.length; index += 3) {
    const a = resolve(idx[index]);
    const b = resolve(idx[index + 1]);
    const c = resolve(idx[index + 2]);
    if (a !== b && b !== c && a !== c) faces.push(a, b, c);
  }
  return { positions: Float32Array.from(packed), indices: Uint32Array.from(faces) };
}

function dropStrands(mesh: Mesh): Mesh {
  const count = mesh.indices.length / 3;
  const parent = new Int32Array(count);
  for (let index = 0; index < count; index += 1) parent[index] = index;
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    return cursor;
  };
  const edgeOwner = new Map<string, number>();
  for (let face = 0; face < count; face += 1) {
    for (let edge = 0; edge < 3; edge += 1) {
      const a = mesh.indices[face * 3 + edge];
      const b = mesh.indices[face * 3 + (edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const owner = edgeOwner.get(key);
      if (owner === undefined) edgeOwner.set(key, face);
      else {
        const left = find(owner);
        const right = find(face);
        if (left !== right) parent[right] = left;
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let face = 0; face < count; face += 1) {
    const root = find(face);
    const list = groups.get(root);
    if (list) list.push(face);
    else groups.set(root, [face]);
  }
  let largest = 0;
  for (const faces of groups.values()) largest = Math.max(largest, faces.length);
  const keep = new Uint8Array(count);
  for (const faces of groups.values()) {
    if (faces.length === largest) {
      for (const face of faces) keep[face] = 1;
      continue;
    }
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const face of faces) {
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = mesh.indices[face * 3 + corner] * 3;
        minX = Math.min(minX, mesh.positions[vertex]);
        minY = Math.min(minY, mesh.positions[vertex + 1]);
        minZ = Math.min(minZ, mesh.positions[vertex + 2]);
        maxX = Math.max(maxX, mesh.positions[vertex]);
        maxY = Math.max(maxY, mesh.positions[vertex + 1]);
        maxZ = Math.max(maxZ, mesh.positions[vertex + 2]);
      }
    }
    const size = [maxX - minX, maxY - minY, maxZ - minZ].sort((left, right) => left - right);
    if (size[1] < 1) continue;
    let volume = 0;
    for (const face of faces) {
      const ia = mesh.indices[face * 3] * 3;
      const ib = mesh.indices[face * 3 + 1] * 3;
      const ic = mesh.indices[face * 3 + 2] * 3;
      const ax = mesh.positions[ia];
      const ay = mesh.positions[ia + 1];
      const az = mesh.positions[ia + 2];
      const bx = mesh.positions[ib];
      const by = mesh.positions[ib + 1];
      const bz = mesh.positions[ib + 2];
      const cx = mesh.positions[ic];
      const cy = mesh.positions[ic + 1];
      const cz = mesh.positions[ic + 2];
      volume += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
    if (Math.abs(volume) / 6 < 20 && size[2] < 12) continue;
    for (const face of faces) keep[face] = 1;
  }
  const faces: number[] = [];
  for (let face = 0; face < count; face += 1) if (keep[face]) faces.push(mesh.indices[face * 3], mesh.indices[face * 3 + 1], mesh.indices[face * 3 + 2]);
  return { positions: mesh.positions, indices: Uint32Array.from(faces) };
}

function concat(meshes: Mesh[]): Mesh {
  let positionCount = 0;
  let indexCount = 0;
  for (const mesh of meshes) {
    positionCount += mesh.positions.length;
    indexCount += mesh.indices.length;
  }
  const positions = new Float32Array(positionCount);
  const indices = new Uint32Array(indexCount);
  let positionCursor = 0;
  let indexCursor = 0;
  let vertexOffset = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, positionCursor);
    for (let index = 0; index < mesh.indices.length; index += 1) indices[indexCursor + index] = mesh.indices[index] + vertexOffset;
    positionCursor += mesh.positions.length;
    indexCursor += mesh.indices.length;
    vertexOffset += mesh.positions.length / 3;
  }
  return { positions, indices };
}

function writeTinted(file: string, mesh: Mesh, color: [number, number, number], up = false) {
  mkdirSync(path.dirname(file), { recursive: true });
  const normals = new Float32Array(mesh.positions.length);
  if (up) {
    for (let index = 1; index < normals.length; index += 3) normals[index] = 1;
  } else {
  for (let face = 0; face < mesh.indices.length; face += 3) {
    const a = mesh.indices[face];
    const b = mesh.indices[face + 1];
    const c = mesh.indices[face + 2];
    const points = [a, b, c].map((id) => [mesh.positions[id * 3], mesh.positions[id * 3 + 1], mesh.positions[id * 3 + 2]]);
    const n = faceNormal(points[0][0], points[0][1], points[0][2], points[1][0], points[1][1], points[1][2], points[2][0], points[2][1], points[2][2]);
    for (let corner = 0; corner < 3; corner += 1) {
      const origin = points[corner];
      const left = points[(corner + 1) % 3];
      const right = points[(corner + 2) % 3];
      const ux = left[0] - origin[0];
      const uy = left[1] - origin[1];
      const uz = left[2] - origin[2];
      const vx = right[0] - origin[0];
      const vy = right[1] - origin[1];
      const vz = right[2] - origin[2];
      const ul = Math.hypot(ux, uy, uz) || 1;
      const vl = Math.hypot(vx, vy, vz) || 1;
      const dot = Math.min(1, Math.max(-1, (ux * vx + uy * vy + uz * vz) / (ul * vl)));
      const weight = Math.max(0.05, Math.acos(dot));
      const id = [a, b, c][corner];
      normals[id * 3] += n[0] * weight;
      normals[id * 3 + 1] += n[1] * weight;
      normals[id * 3 + 2] += n[2] * weight;
    }
  }
  }
  const lines: string[] = [`# ${color.map((channel) => channel.toFixed(3)).join(" ")}`];
  const [r, g, b] = color;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    lines.push(`v ${mesh.positions[index]} ${mesh.positions[index + 1]} ${mesh.positions[index + 2]} ${r} ${g} ${b}`);
  }
  for (let index = 0; index < normals.length; index += 3) {
    const length = Math.hypot(normals[index], normals[index + 1], normals[index + 2]) || 1;
    lines.push(`vn ${normals[index] / length} ${normals[index + 1] / length} ${normals[index + 2] / length}`);
  }
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const a = mesh.indices[index] + 1;
    const b = mesh.indices[index + 1] + 1;
    const c = mesh.indices[index + 2] + 1;
    lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
  }
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function clusterMesh(id: string): Mesh {
  const original = path.join(ROOT, "data", "interpretation", "smoothed-parts-original", `${id}.json`);
  const file = existsSync(original) ? original : path.join(ROOT, "data", "interpretation", "smoothed-parts", `${id}.json`);
  const body = JSON.parse(readFileSync(file, "utf8")) as { positions: string; indices: string };
  return {
    positions: unpack(body.positions, true) as Float32Array,
    indices: unpack(body.indices, false) as Uint32Array,
  };
}

function published(chunkId: string): Mesh | null {
  const dir = path.join(ROOT, "data", "interpretation", "reformed", chunkId);
  if (!existsSync(dir) || chunkId === "building" || chunkId.includes("studio-block") || chunkId.includes("FROZEN")) return null;
  const files = readdirSync(dir).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  if (!files.length) return null;
  return concat(files.map((name) => readObj(path.join(dir, name))));
}

function presetB(ids: string[]): Mesh | null {
  const file = path.join(ROOT, "data", "interpretation", "reformed", "public-lobby", "B", "components.json");
  if (!existsSync(file)) return null;
  const book = JSON.parse(readFileSync(file, "utf8")) as { components: { occupancyIds: string[]; file: string }[] };
  const want = new Set(ids);
  const parts = book.components.filter((item) => item.occupancyIds.length > 0 && item.occupancyIds.every((id) => want.has(id)));
  const covered = new Set(parts.flatMap((item) => item.occupancyIds));
  if (covered.size !== want.size) return null;
  return concat(parts.map((item) => readObj(path.join(ROOT, "data", "interpretation", "reformed", "public-lobby", "B", item.file))));
}

function smoothedOriginal(ids: string[]): Mesh | null {
  const files = ids.map((id) => path.join(ROOT, "data", "interpretation", "smoothed-parts-original", `${id}.json`));
  if (files.some((file) => !existsSync(file))) return null;
  return concat(files.map((file) => {
    const body = JSON.parse(readFileSync(file, "utf8")) as { positions: string; indices: string };
    return { positions: unpack(body.positions, true) as Float32Array, indices: unpack(body.indices, false) as Uint32Array };
  }));
}

function displayMesh(ids: string[]): { mesh: Mesh; kind: string } {
  const lobby = presetB(ids);
  if (lobby) return { mesh: lobby, kind: "preset-B" };
  const original = smoothedOriginal(ids);
  if (original) return { mesh: original, kind: "smoothed-original" };
  const raw = concat(ids.map(clusterMesh));
  return { mesh: raw.indices.length / 3 > MAX ? fit(raw) : raw, kind: "decimated-raw" };
}

const FLOOR_GAP = 0.1;

function liftOffFloor(mesh: Mesh): Mesh {
  const positions = new Float32Array(mesh.positions);
  for (let index = 1; index < positions.length; index += 3) positions[index] += FLOOR_GAP;
  return { positions, indices: mesh.indices };
}

function dropSlab(mesh: Mesh): Mesh {
  const indices: number[] = [];
  for (let face = 0; face < mesh.indices.length; face += 3) {
    let top = -Infinity;
    for (let corner = 0; corner < 3; corner += 1) top = Math.max(top, mesh.positions[mesh.indices[face + corner] * 3 + 1]);
    if (top <= 0.45) continue;
    indices.push(mesh.indices[face], mesh.indices[face + 1], mesh.indices[face + 2]);
  }
  return { positions: mesh.positions, indices: Uint32Array.from(indices) };
}

const STAGE = path.join(path.dirname(OUT), "BUILDING-stage");
let dest = OUT;

function emit(file: string, mesh: Mesh, color: [number, number, number]) {
  const solid = file.startsWith("floor") ? mesh : dropSlab(mesh);
  writeTinted(path.join(dest, file), solid, color);
  if (solid.indices.length / 3 > FAR) {
    const lod = path.join(dest, "lod");
    mkdirSync(lod, { recursive: true });
    writeTinted(path.join(lod, file), fit(solid, FAR), color);
  }
}

const studioIds = new Set((JSON.parse(readFileSync(path.join(ROOT, "data/interpretation/reformed/studio-block/S2g-fuse-interior-v3-joined/components.json"), "utf8")) as { components: { occupancyIds: string[] }[] }).components.flatMap((component) => component.occupancyIds));
const partition = JSON.parse(readFileSync(path.join(ROOT, "data/interpretation/building-partition.json"), "utf8")) as { chunks: { id: string; occupancyIds: string[] }[] };
const claimed = new Set<string>(studioIds);
for (const chunk of partition.chunks) for (const id of chunk.occupancyIds) claimed.add(id);
const all = readdirSync(path.join(ROOT, "data/interpretation/smoothed-parts")).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
const missing = all.filter((id) => !claimed.has(id));
if (missing.length !== 1) throw new Error(`Expected one cluster outside the studio block and the chunks, found ${missing.join(", ") || "none"}.`);

const recipeFile = JSON.parse(readFileSync(path.join(ROOT, "data/interpretation/chunk-recipe.json"), "utf8")) as { parameters: Record<string, unknown> };
const recipeHash = createHash("sha256").update(JSON.stringify({
  ...recipeFile.parameters,
  underhang: { fillBelowFt: 7, archMinHeightFt: 7, archMinWidthFt: 4 },
  extendWithin: 12,
  joinsMaxFt: 15,
  interior: "v3",
  circulation: false,
})).digest("hex").slice(0, 16);
const buildingReport = existsSync(path.join(ROOT, "data/interpretation/final/building/building-report.json"))
  ? JSON.parse(readFileSync(path.join(ROOT, "data/interpretation/final/building/building-report.json"), "utf8")) as { chunks?: Record<string, { recipeHash?: string }> }
  : { chunks: {} };

const studioFile = "component-01.obj";

function requireChunks(pieces: { source: string }[]) {
  const present = new Set(pieces.map((piece) => piece.source));
  const missing = partition.chunks.map((chunk) => chunk.id).filter((id) => !present.has(id));
  if (missing.length) throw new Error(`BUILDING is missing ${missing.join(", ")}`);
}

function publishStage() {
  mkdirSync(OUT, { recursive: true });
  for (const name of readdirSync(OUT)) {
    if (/^(component-\d+|floor)\.obj$/.test(name)) rmSync(path.join(OUT, name));
  }
  if (existsSync(path.join(OUT, "lod"))) rmSync(path.join(OUT, "lod"), { recursive: true, force: true });
  cpSync(STAGE, OUT, { recursive: true });
  rmSync(STAGE, { recursive: true, force: true });
}

if (process.argv.includes("--floor-only")) {
  mkdirSync(OUT, { recursive: true });
  writeTinted(path.join(OUT, "floor.obj"), continuousFloor(), FLOOR, true);
  console.log("floor written");
  process.exit(0);
}

if (process.argv.includes("--recolor")) {
  const view = JSON.parse(readFileSync(path.join(OUT, "view.json"), "utf8")) as { pieces: { file: string; faces: number; source: string }[] };
  requireChunks(view.pieces);
  rmSync(STAGE, { recursive: true, force: true });
  mkdirSync(STAGE, { recursive: true });
  dest = STAGE;
  for (const piece of view.pieces) {
    const mesh = dropSlab(readObj(path.join(OUT, piece.file)));
    writeTinted(path.join(STAGE, piece.file), mesh, CLAY);
    if (mesh.indices.length / 3 > FAR) writeTinted(path.join(STAGE, "lod", piece.file), fit(mesh, FAR), CLAY);
    piece.faces = mesh.indices.length / 3;
  }
  writeFileSync(path.join(STAGE, "floor.obj"), readFileSync(path.join(OUT, "floor.obj")));
  writeFileSync(path.join(STAGE, "view.json"), `${JSON.stringify({ ...view, pieces: view.pieces.map((piece) => ({ ...piece, tint: "clay" })) }, null, 2)}\n`);
  publishStage();
  console.log("recolored");
  process.exit(0);
}

rmSync(STAGE, { recursive: true, force: true });
mkdirSync(STAGE, { recursive: true });
dest = STAGE;

const pieces: { file: string; faces: number; tint: string; source: string }[] = [];
let number = 1;
console.log("studio block");
const uniformFile = path.join(ROOT, "data/interpretation/reformed/studio-block-uniform/component-01.obj");
if (buildingReport.chunks?.["studio-block-uniform"]?.recipeHash === recipeHash && existsSync(uniformFile)) {
  const studio = fit(readObj(uniformFile));
  emit(studioFile, studio, CLAY);
  pieces.push({ file: studioFile, faces: studio.indices.length / 3, tint: "clay", source: "studio-block-uniform" });
} else {
  const standDir = path.join(ROOT, "data/interpretation/reformed/studio-block/S2g-fuse-interior-v3");
  const standFiles = readdirSync(standDir).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  const studio = fit(concat(standFiles.map((name) => readObj(path.join(standDir, name)))));
  emit(studioFile, studio, CLAY);
  pieces.push({ file: studioFile, faces: studio.indices.length / 3, tint: "clay", source: "S2g-fuse-interior-v3" });
}
number += 1;

function continuousFloor(): Mesh {
  const primary = readEnclosureReferenceMesh("primary");
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let index = 0; index < primary.positions.length; index += 3) {
    minX = Math.min(minX, primary.positions[index]);
    maxX = Math.max(maxX, primary.positions[index]);
    minZ = Math.min(minZ, primary.positions[index + 2]);
    maxZ = Math.max(maxZ, primary.positions[index + 2]);
  }
  const cell = 1;
  const originX = Math.floor(minX) - 2;
  const originZ = Math.floor(minZ) - 2;
  const nx = Math.ceil(maxX - originX) + 4;
  const nz = Math.ceil(maxZ - originZ) + 4;
  const caps = new Uint8Array(nx * nz);
  const stamp = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) => {
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / cell));
    const x1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / cell));
    const z0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / cell));
    const z1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / cell));
    const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
    if (Math.abs(area) < 1e-4) return;
    for (let z = z0; z <= z1; z += 1) {
      const worldZ = originZ + (z + 0.5) * cell;
      for (let x = x0; x <= x1; x += 1) {
        const worldX = originX + (x + 0.5) * cell;
        const w0 = ((bx - worldX) * (cz - worldZ) - (cx - worldX) * (bz - worldZ)) / area;
        const w1 = ((cx - worldX) * (az - worldZ) - (ax - worldX) * (cz - worldZ)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 >= -0.01 && w1 >= -0.01 && w2 >= -0.01) caps[x + nx * z] = 1;
      }
    }
  };
  for (let face = 0; face < primary.indices.length; face += 3) {
    const a = primary.indices[face] * 3;
    const b = primary.indices[face + 1] * 3;
    const c = primary.indices[face + 2] * 3;
    const abx = primary.positions[b] - primary.positions[a];
    const abz = primary.positions[b + 2] - primary.positions[a + 2];
    const acx = primary.positions[c] - primary.positions[a];
    const acz = primary.positions[c + 2] - primary.positions[a + 2];
    const ny = abz * acx - abx * acz;
    const ay = primary.positions[a + 1], by = primary.positions[b + 1], cy = primary.positions[c + 1];
    const crosses = (ay - 1) * (by - 1) <= 0 || (by - 1) * (cy - 1) <= 0 || (cy - 1) * (ay - 1) <= 0;
    if (Math.abs(ny) < 0.35 && !crosses) continue;
    stamp(primary.positions[a], primary.positions[a + 2], primary.positions[b], primary.positions[b + 2], primary.positions[c], primary.positions[c + 2]);
  }
  const outside = new Uint8Array(nx * nz);
  const queue: number[] = [];
  const push = (index: number) => {
    if (index < 0 || caps[index] || outside[index]) return;
    outside[index] = 1;
    queue.push(index);
  };
  for (let x = 0; x < nx; x += 1) { push(x); push(x + nx * (nz - 1)); }
  for (let z = 0; z < nz; z += 1) { push(nx * z); push(nx - 1 + nx * z); }
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    const x = current % nx;
    const z = Math.floor(current / nx);
    if (x > 0) push(current - 1);
    if (x + 1 < nx) push(current + 1);
    if (z > 0) push(current - nx);
    if (z + 1 < nz) push(current + nx);
  }
  let enclosed = 0;
  for (let index = 0; index < outside.length; index += 1) if (!outside[index]) enclosed += 1;
  if (enclosed < 1000) throw new Error("Primary Enclosure plan at y = 1 ft did not close, so the floor was not replaced.");
  const positions: number[] = [];
  const indices: number[] = [];
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (outside[x + nx * z]) continue;
    const x0 = originX + x * cell;
    const z0 = originZ + z * cell;
    const base = positions.length / 3;
    positions.push(x0, 0, z0, x0, 0, z0 + cell, x0 + cell, 0, z0 + cell, x0 + cell, 0, z0);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  console.log(`floor enclosure cells ${enclosed} faces ${indices.length / 3}`);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function present(ids: string[]) {
  const chosen = displayMesh(ids);
  return { mesh: liftOffFloor(dropStrands(chosen.mesh)), kind: chosen.kind };
}

function treatedMesh(chunkId: string): Mesh | null {
  if (buildingReport.chunks?.[chunkId]?.recipeHash !== recipeHash) return null;
  return published(chunkId);
}

partition.chunks.forEach((chunk, index) => {
  console.log(chunk.id);
  const treated = treatedMesh(chunk.id);
  const chosen = treated
    ? { mesh: liftOffFloor(dropStrands(fit(treated))), kind: "treated" }
    : present(chunk.occupancyIds);
  const file = `component-${String(number).padStart(2, "0")}.obj`;
  console.log(`  ${chosen.kind}`);
  emit(file, chosen.mesh, CLAY);
  pieces.push({ file, faces: chosen.mesh.indices.length / 3, tint: chosen.kind, source: chunk.id });
  number += 1;
});

const orphanId = missing[0];
console.log(orphanId);
const orphan = present([orphanId]);
const orphanFile = `component-${String(number).padStart(2, "0")}.obj`;
console.log(`  ${orphan.kind}`);
emit(orphanFile, orphan.mesh, CLAY);
pieces.push({ file: orphanFile, faces: orphan.mesh.indices.length / 3, tint: orphan.kind, source: orphanId });

const floor = continuousFloor();
writeTinted(path.join(STAGE, "floor.obj"), floor, FLOOR, true);
requireChunks(pieces);
writeFileSync(path.join(STAGE, "view.json"), `${JSON.stringify({ orphan: orphanId, pieces }, null, 2)}\n`);
publishStage();
console.log(JSON.stringify({ variant: "building/BUILDING", orphan: orphanId, pieces }, null, 2));
