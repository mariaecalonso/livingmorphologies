import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { diagnoseTopology } from "../lib/skill4/boolean-conditioning";
import { signedMeshVolume } from "../lib/skill4/compact-measures";
import { placeTileMesh } from "../lib/skill4/cluster-void";
import { blurDistanceLattice, buildDistanceLattice, dropDetachedSpecks, extractDistanceLattice, extractVolumeMatched } from "../lib/skill4/film-wrap";
import { loadSkill3HandoffRecord } from "../lib/skill4/skill3-handoff";
import { decodeSolidifiedMesh } from "../lib/skill3/solidified-mesh";
import type { IsoMesh } from "../lib/scan/isomesh";
import type { TileInstance } from "../lib/skill4/tiles";

type Solid = { positions: Float32Array; indices: Uint32Array };
type Vec = [number, number, number];

function unpack(packed: { positions: string; indices: string } | null): Solid | null {
  if (!packed?.positions || !packed.indices) return null;
  const positions = Buffer.from(packed.positions, "base64");
  const indices = Buffer.from(packed.indices, "base64");
  return {
    positions: new Float32Array(positions.buffer, positions.byteOffset, positions.byteLength / 4),
    indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.byteLength / 4),
  };
}

export function assembly(pairId: string, id: string) {
  const pair = JSON.parse(readFileSync(`data/skill4/final-clusters-pairs/${pairId}.json`, "utf8")) as {
    clusters: { id: string; tiles: TileInstance[] }[];
  };
  const cluster = pair.clusters.find((item) => item.id === id);
  if (!cluster) throw new Error(id);
  const stored = JSON.parse(readFileSync(`data/skill4/final-clusters/${pairId}/${id.replaceAll(":", "__")}.json`, "utf8")) as {
    connections: { validatedHybrid: { positions: string; indices: string } | null }[];
  };
  const parents = cluster.tiles.map((tile) => {
    const record = loadSkill3HandoffRecord(tile.archetypeId);
    if (!record) throw new Error(tile.archetypeId);
    return placeTileMesh(tile, decodeSolidifiedMesh(record.geometry));
  });
  const connectors = stored.connections.flatMap((connection) => {
    const mesh = unpack(connection.validatedHybrid);
    return mesh ? [mesh] : [];
  });
  return [...parents, ...connectors];
}

function corner(positions: Float32Array, index: number) {
  return { x: positions[index * 3], y: positions[index * 3 + 1], z: positions[index * 3 + 2] };
}

function pointTriangle(point: { x: number; y: number; z: number }, a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, c: { x: number; y: number; z: number }) {
  const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const ac = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z };
  const ap = { x: point.x - a.x, y: point.y - a.y, z: point.z - a.z };
  const d1 = ab.x * ap.x + ab.y * ap.y + ab.z * ap.z;
  const d2 = ac.x * ap.x + ac.y * ap.y + ac.z * ap.z;
  if (d1 <= 0 && d2 <= 0) return Math.hypot(ap.x, ap.y, ap.z);
  const bp = { x: point.x - b.x, y: point.y - b.y, z: point.z - b.z };
  const d3 = ab.x * bp.x + ab.y * bp.y + ab.z * bp.z;
  const d4 = ac.x * bp.x + ac.y * bp.y + ac.z * bp.z;
  if (d3 >= 0 && d4 <= d3) return Math.hypot(bp.x, bp.y, bp.z);
  const cp = { x: point.x - c.x, y: point.y - c.y, z: point.z - c.z };
  const d5 = ab.x * cp.x + ab.y * cp.y + ab.z * cp.z;
  const d6 = ac.x * cp.x + ac.y * cp.y + ac.z * cp.z;
  if (d6 >= 0 && d5 <= d6) return Math.hypot(cp.x, cp.y, cp.z);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return Math.hypot(ap.x - ab.x * v, ap.y - ab.y * v, ap.z - ab.z * v);
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const v = d2 / (d2 - d6);
    return Math.hypot(ap.x - ac.x * v, ap.y - ac.y * v, ap.z - ac.z * v);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const v = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const bc = { x: c.x - b.x, y: c.y - b.y, z: c.z - b.z };
    return Math.hypot(bp.x - bc.x * v, bp.y - bc.y * v, bp.z - bc.z * v);
  }
  const normal = { x: ab.y * ac.z - ab.z * ac.y, y: ab.z * ac.x - ab.x * ac.z, z: ab.x * ac.y - ab.y * ac.x };
  const length = Math.hypot(normal.x, normal.y, normal.z) || 1;
  return Math.abs(ap.x * normal.x + ap.y * normal.y + ap.z * normal.z) / length;
}

function deviation(from: Solid, to: Solid) {
  const bins = new Map<string, number[]>();
  const bin = 3;
  for (let triangle = 0; triangle < to.indices.length; triangle += 3) {
    const corners = [0, 1, 2].map((offset) => corner(to.positions, to.indices[triangle + offset]));
    const minX = Math.floor(Math.min(...corners.map((item) => item.x)) / bin);
    const maxX = Math.floor(Math.max(...corners.map((item) => item.x)) / bin);
    const minY = Math.floor(Math.min(...corners.map((item) => item.y)) / bin);
    const maxY = Math.floor(Math.max(...corners.map((item) => item.y)) / bin);
    const minZ = Math.floor(Math.min(...corners.map((item) => item.z)) / bin);
    const maxZ = Math.floor(Math.max(...corners.map((item) => item.z)) / bin);
    for (let z = minZ; z <= maxZ; z += 1) for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
      const key = `${x}:${y}:${z}`;
      const list = bins.get(key);
      if (list) list.push(triangle);
      else bins.set(key, [triangle]);
    }
  }
  const step = Math.max(1, Math.floor(from.positions.length / 3 / 400));
  let sum = 0;
  let max = 0;
  let count = 0;
  for (let vertex = 0; vertex < from.positions.length / 3; vertex += step) {
    const point = corner(from.positions, vertex);
    let best = 1e9;
    const x = Math.floor(point.x / bin);
    const y = Math.floor(point.y / bin);
    const z = Math.floor(point.z / bin);
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = bins.get(`${x + dx}:${y + dy}:${z + dz}`);
      if (!list) continue;
      for (const triangle of list) {
        const distance = pointTriangle(point, corner(to.positions, to.indices[triangle]), corner(to.positions, to.indices[triangle + 1]), corner(to.positions, to.indices[triangle + 2]));
        if (distance < best) best = distance;
      }
    }
    if (best === 1e9) continue;
    sum += best;
    max = Math.max(max, best);
    count += 1;
  }
  return { mean: count ? Number((sum / count).toFixed(3)) : null, max: Number(max.toFixed(3)), count };
}

function sub(a: Vec, b: Vec): Vec {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross(a: Vec, b: Vec): Vec {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a: Vec, b: Vec) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sourceInterval(verts: Vec[], signs: number[], axis: number) {
  const values: number[] = [];
  for (let index = 0; index < 3; index += 1) {
    const next = (index + 1) % 3;
    const left = signs[index];
    const right = signs[next];
    if (Math.abs(left) <= 1e-7 && Math.abs(right) <= 1e-7) {
      values.push(verts[index][axis], verts[next][axis]);
      continue;
    }
    if (left * right < 0 || Math.abs(left) <= 1e-7 || Math.abs(right) <= 1e-7) {
      const t = Math.abs(left - right) < 1e-12 ? 0 : left / (left - right);
      values.push(verts[index][axis] + (verts[next][axis] - verts[index][axis]) * t);
    }
  }
  if (values.length < 2) return null;
  return [Math.min(...values), Math.max(...values)] as [number, number];
}

function project(value: Vec, drop: number): [number, number] {
  if (drop === 0) return [value[1], value[2]];
  if (drop === 1) return [value[0], value[2]];
  return [value[0], value[1]];
}

function segments(a: [number, number], b: [number, number], c: [number, number], d: [number, number]) {
  const cross2 = (p: [number, number], q: [number, number], r: [number, number]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const ab = cross2(a, b, c) * cross2(a, b, d);
  const cd = cross2(c, d, a) * cross2(c, d, b);
  return ab < -1e-12 && cd < -1e-12;
}

function inside(point: [number, number], triangle: [number, number][]) {
  const [a, b, c] = triangle;
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const ab = (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
  const bc = (c[0] - b[0]) * (point[1] - b[1]) - (c[1] - b[1]) * (point[0] - b[0]);
  const ca = (a[0] - c[0]) * (point[1] - c[1]) - (a[1] - c[1]) * (point[0] - c[0]);
  if (Math.abs(area) < 1e-12) return false;
  return area > 0 ? ab >= -1e-8 && bc >= -1e-8 && ca >= -1e-8 : ab <= 1e-8 && bc <= 1e-8 && ca <= 1e-8;
}

function coplanar(a: Vec, b: Vec, c: Vec, d: Vec, e: Vec, f: Vec) {
  const normal = cross(sub(b, a), sub(c, a));
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  const drop = ax > ay && ax > az ? 0 : ay > az ? 1 : 2;
  const first = [project(a, drop), project(b, drop), project(c, drop)];
  const second = [project(d, drop), project(e, drop), project(f, drop)];
  for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) {
    if (segments(first[i], first[(i + 1) % 3], second[j], second[(j + 1) % 3])) return true;
  }
  return inside(first[0], second) || inside(second[0], first);
}

function strictStraddle(p: number, q: number, r: number) {
  return Math.min(p, q, r) < -1e-5 && Math.max(p, q, r) > 1e-5;
}

function trianglesIntersect(a: Vec, b: Vec, c: Vec, d: Vec, e: Vec, f: Vec) {
  const n1 = cross(sub(b, a), sub(c, a));
  const dp = dot(n1, sub(d, a));
  const dq = dot(n1, sub(e, a));
  const dr = dot(n1, sub(f, a));
  if (dp > 1e-7 && dq > 1e-7 && dr > 1e-7) return 0;
  if (dp < -1e-7 && dq < -1e-7 && dr < -1e-7) return 0;
  const n2 = cross(sub(e, d), sub(f, d));
  const ap = dot(n2, sub(a, d));
  const bp = dot(n2, sub(b, d));
  const cp = dot(n2, sub(c, d));
  if (ap > 1e-7 && bp > 1e-7 && cp > 1e-7) return 0;
  if (ap < -1e-7 && bp < -1e-7 && cp < -1e-7) return 0;
  const direction = cross(n1, n2);
  const axisLength = Math.max(Math.abs(direction[0]), Math.abs(direction[1]), Math.abs(direction[2]));
  if (axisLength < 1e-8) {
    const scale = Math.hypot(n1[0], n1[1], n1[2]) || 1;
    if (Math.max(Math.abs(dp), Math.abs(dq), Math.abs(dr)) / scale > 1e-4) return 0;
    const areaOf = (p: Vec, q: Vec, r: Vec) => {
      const n = cross(sub(q, p), sub(r, p));
      return Math.hypot(n[0], n[1], n[2]) / 2;
    };
    if (areaOf(a, b, c) < 1e-4 || areaOf(d, e, f) < 1e-4) return 0;
    return coplanar(a, b, c, d, e, f) ? 1 : 0;
  }
  const axis = Math.abs(direction[0]) > Math.abs(direction[1]) && Math.abs(direction[0]) > Math.abs(direction[2]) ? 0 : Math.abs(direction[1]) > Math.abs(direction[2]) ? 1 : 2;
  const first = sourceInterval([a, b, c], [ap, bp, cp], axis);
  const second = sourceInterval([d, e, f], [dp, dq, dr], axis);
  if (!first || !second) return 0;
  const overlap = Math.min(first[1], second[1]) - Math.max(first[0], second[0]);
  if (overlap <= 0.01) return 0;
  return strictStraddle(dp, dq, dr) && strictStraddle(ap, bp, cp) ? overlap : 0;
}

export function selfIntersections(mesh: IsoMesh) {
  const cell = 1;
  const bins = new Map<string, number[]>();
  const count = mesh.indices.length / 3;
  const keyOf = (x: number, y: number, z: number) => `${x}:${y}:${z}`;
  for (let triangle = 0; triangle < count; triangle += 1) {
    const ids = [mesh.indices[triangle * 3], mesh.indices[triangle * 3 + 1], mesh.indices[triangle * 3 + 2]];
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    ids.forEach((id) => {
      minX = Math.min(minX, mesh.positions[id * 3]);
      maxX = Math.max(maxX, mesh.positions[id * 3]);
      minY = Math.min(minY, mesh.positions[id * 3 + 1]);
      maxY = Math.max(maxY, mesh.positions[id * 3 + 1]);
      minZ = Math.min(minZ, mesh.positions[id * 3 + 2]);
      maxZ = Math.max(maxZ, mesh.positions[id * 3 + 2]);
    });
    for (let z = Math.floor(minZ / cell); z <= Math.floor(maxZ / cell); z += 1) {
      for (let y = Math.floor(minY / cell); y <= Math.floor(maxY / cell); y += 1) {
        for (let x = Math.floor(minX / cell); x <= Math.floor(maxX / cell); x += 1) {
          const key = keyOf(x, y, z);
          const list = bins.get(key);
          if (list) list.push(triangle);
          else bins.set(key, [triangle]);
        }
      }
    }
  }
  const hits = new Map<string, number>();
  const read = (id: number): Vec => [mesh.positions[id * 3], mesh.positions[id * 3 + 1], mesh.positions[id * 3 + 2]];
  bins.forEach((list) => {
    for (let left = 0; left < list.length; left += 1) {
      const a = list[left];
      const aIds = [mesh.indices[a * 3], mesh.indices[a * 3 + 1], mesh.indices[a * 3 + 2]];
      for (let right = left + 1; right < list.length; right += 1) {
        const b = list[right];
        if (a === b) continue;
        const bIds = [mesh.indices[b * 3], mesh.indices[b * 3 + 1], mesh.indices[b * 3 + 2]];
        if (aIds.some((id) => bIds.includes(id))) continue;
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        if (hits.has(key)) continue;
        const overlap = trianglesIntersect(read(aIds[0]), read(aIds[1]), read(aIds[2]), read(bIds[0]), read(bIds[1]), read(bIds[2]));
        if (overlap > 0) hits.set(key, overlap);
      }
    }
  });
  const buckets = { underInch: 0, underCell: 0, longer: 0 };
  let max = 0;
  const samples: { overlap: number; areaA: number; areaB: number; nearestVertex: number }[] = [];
  hits.forEach((overlap, key) => {
    max = Math.max(max, overlap);
    if (overlap < 0.01) buckets.underInch += 1;
    else if (overlap < 0.5) buckets.underCell += 1;
    else buckets.longer += 1;
    if (samples.length >= 5) return;
    const [left, right] = key.split(":").map(Number);
    const ids = (triangle: number) => [0, 1, 2].map((offset) => read(mesh.indices[triangle * 3 + offset]));
    const area = (verts: Vec[]) => {
      const n = cross(sub(verts[1], verts[0]), sub(verts[2], verts[0]));
      return Math.hypot(n[0], n[1], n[2]) / 2;
    };
    const first = ids(left);
    const second = ids(right);
    let nearest = Infinity;
    for (const point of first) for (const other of second) nearest = Math.min(nearest, Math.hypot(point[0] - other[0], point[1] - other[1], point[2] - other[2]));
    samples.push({ overlap, areaA: Number(area(first).toFixed(5)), areaB: Number(area(second).toFixed(5)), nearestVertex: Number(nearest.toFixed(5)) });
  });
  return { count: hits.size, max: Number(max.toFixed(4)), buckets, samples };
}

function assertIntersector() {
  const hit = trianglesIntersect([0, 0, 0], [1, 0, 0], [0, 1, 0.2], [0.2, 0.2, -1], [0.2, 0.2, 1], [0.8, 0.8, 0]);
  const miss = trianglesIntersect([0, 0, 0], [1, 0, 0], [0, 1, 0], [2, 0, 0], [3, 0, 0], [2, 1, 0]);
  if (hit <= 0 || miss !== 0) throw new Error(`intersector hit=${hit} miss=${miss}`);
}

function pack(mesh: IsoMesh) {
  const bytes = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
  return { triangles: mesh.triangles, positions: bytes(mesh.positions), normals: bytes(mesh.normals), indices: bytes(mesh.indices) };
}

function orientedConflicts(mesh: IsoMesh) {
  const directed = new Map<string, number>();
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    for (let edge = 0; edge < 3; edge += 1) directed.set(`${ids[edge]}:${ids[(edge + 1) % 3]}`, (directed.get(`${ids[edge]}:${ids[(edge + 1) % 3]}`) ?? 0) + 1);
  }
  let conflicts = 0;
  const seen = new Set<string>();
  directed.forEach((_uses, key) => {
    const [left, right] = key.split(":");
    const pair = Number(left) < Number(right) ? `${left}:${right}` : `${right}:${left}`;
    if (seen.has(pair)) return;
    seen.add(pair);
    const forward = directed.get(`${left}:${right}`) ?? 0;
    const back = directed.get(`${right}:${left}`) ?? 0;
    if (forward !== 1 || back !== 1) conflicts += 1;
  });
  return conflicts;
}

assertIntersector();

const entry = (process.argv[1] ?? "").replaceAll("\\", "/");
if (entry.endsWith("verify-shrink-wrap.ts")) {

const jobs = [
  { role: "small", id: "workspace-workspace:0", pairId: "workspace-workspace" },
  { role: "medium", id: "workspace-workspace:9", pairId: "workspace-workspace" },
  { role: "large", id: "workspace-workspace:17", pairId: "workspace-workspace" },
  { role: "cross", id: "workspace-lobby:20", pairId: "workspace-lobby" },
] as const;

mkdirSync("data/skill4/experiments/distance-field", { recursive: true });
const rows = [];

for (const job of jobs) {
  const started = Date.now();
  const meshes = assembly(job.pairId, job.id);
  const lattice = buildDistanceLattice(meshes, 0.5, 64);
  if (!lattice) throw new Error(job.id);
  const shell = extractDistanceLattice(lattice, 0);
  if (!shell) throw new Error(job.id);
  const target = signedMeshVolume(shell.mesh);
  const blurred = blurDistanceLattice(lattice, 1);
  const plain = extractDistanceLattice(blurred, 0);
  if (!plain) throw new Error(job.id);
  const matched = extractVolumeMatched(blurred, target);
  if (!matched) throw new Error(job.id);
  const cleaned = dropDetachedSpecks(matched.mesh);
  const topology = diagnoseTopology(cleaned.mesh);
  const shellSolid = { positions: shell.mesh.positions, indices: shell.mesh.indices };
  const finalSolid = { positions: cleaned.mesh.positions, indices: cleaned.mesh.indices };
  const row = {
    id: job.id,
    role: job.role,
    seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    shellVolume: target,
    blurIso0Volume: signedMeshVolume(plain.mesh),
    iso: matched.iso,
    volume: signedMeshVolume(cleaned.mesh),
    volumeRatio: Number((signedMeshVolume(cleaned.mesh) / target).toFixed(4)),
    within3Percent: Math.abs(signedMeshVolume(cleaned.mesh) - target) / target <= 0.03,
    openEdges: topology.boundaryEdgeCount,
    nonManifoldEdges: topology.nonManifoldEdgeCount,
    duplicateTriangles: topology.duplicateTriangleCount,
    components: topology.componentCount,
    orientedConflicts: orientedConflicts(cleaned.mesh),
    droppedTriangles: cleaned.droppedTriangles,
    droppedComponents: cleaned.droppedComponents,
    triangles: cleaned.mesh.triangles,
    selfIntersections: selfIntersections(cleaned.mesh).count,
    toShell: deviation(finalSolid, shellSolid),
    fromShell: deviation(shellSolid, finalSolid),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
  writeFileSync(`data/skill4/experiments/distance-field/${job.role}-0.5.json`, JSON.stringify({
    id: job.id,
    note: `0.50 ft · 1 blur · iso ${matched.iso.toFixed(3)} · volume ${row.volumeRatio}`,
    half: pack(shell.mesh),
    one: pack(plain.mesh),
    two: pack(cleaned.mesh),
  }));
}

writeFileSync("data/skill4/experiments/distance-field/production-report.json", JSON.stringify(rows, null, 2));
}
