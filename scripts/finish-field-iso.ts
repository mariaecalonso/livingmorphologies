import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { decodeSolidifiedMesh } from "../lib/skill3/solidified-mesh";
import { diagnoseTopology } from "../lib/skill4/boolean-conditioning";
import { signedMeshVolume } from "../lib/skill4/compact-measures";
import { placeTileMesh } from "../lib/skill4/cluster-void";
import { blurDistanceLattice, buildDistanceLattice, extractDistanceLattice } from "../lib/skill4/film-wrap";
import { loadSkill3HandoffRecord } from "../lib/skill4/skill3-handoff";
import type { IsoMesh } from "../lib/scan/isomesh";
import type { TileInstance } from "../lib/skill4/tiles";

type Solid = { positions: Float32Array; indices: Uint32Array };

function unpack(packed: { positions: string; indices: string } | null): Solid | null {
  if (!packed?.positions || !packed.indices) return null;
  const positions = Buffer.from(packed.positions, "base64");
  const indices = Buffer.from(packed.indices, "base64");
  return {
    positions: new Float32Array(positions.buffer, positions.byteOffset, positions.byteLength / 4),
    indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.byteLength / 4),
  };
}

function assembly(pairId: string, id: string) {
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
  const positions: number[] = [];
  const indices: number[] = [];
  for (const mesh of [...parents, ...connectors]) {
    const base = positions.length / 3;
    for (let index = 0; index < mesh.positions.length; index += 1) positions.push(mesh.positions[index]);
    for (let index = 0; index < mesh.indices.length; index += 1) indices.push(mesh.indices[index] + base);
  }
  return { meshes: [...parents, ...connectors], source: { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) } };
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
  const step = Math.max(1, Math.floor(from.positions.length / 3 / 300));
  let sum = 0;
  let max = 0;
  let count = 0;
  for (let vertex = 0; vertex < from.positions.length / 3; vertex += step) {
    const point = corner(from.positions, vertex);
    let best = 1e9;
    const x = Math.floor(point.x / bin);
    const y = Math.floor(point.y / bin);
    const z = Math.floor(point.z / bin);
    for (let dz = -3; dz <= 3; dz += 1) for (let dy = -3; dy <= 3; dy += 1) for (let dx = -3; dx <= 3; dx += 1) {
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

function census(mesh: IsoMesh) {
  const edges = new Map<string, number>();
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = ids[edge];
      const b = ids[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  let nonManifold = 0;
  edges.forEach((uses) => {
    if (uses === 1) open += 1;
    else if (uses !== 2) nonManifold += 1;
  });
  const topology = diagnoseTopology(mesh);
  return { open, nonManifold, triangles: mesh.indices.length / 3, duplicateTriangles: topology.duplicateTriangleCount, components: topology.componentCount };
}

function pack(mesh: IsoMesh) {
  const bytes = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
  return { triangles: mesh.triangles, positions: bytes(mesh.positions), normals: bytes(mesh.normals), indices: bytes(mesh.indices) };
}

function bestIso(lattice: NonNullable<ReturnType<typeof blurDistanceLattice>>, isos: number[]) {
  let best: { iso: number; mesh: IsoMesh; volume: number } | null = null;
  for (const iso of isos) {
    const wrap = extractDistanceLattice(lattice, iso);
    if (!wrap) continue;
    const volume = signedMeshVolume(wrap.mesh);
    if (!best || Math.abs(volume - best.volume) >= 0 && volume > best.volume) best = { iso, mesh: wrap.mesh, volume };
  }
  if (!best) throw new Error("no iso");
  return best;
}

const jobs = [
  { role: "medium", id: "workspace-workspace:9", pairId: "workspace-workspace" },
  { role: "cross", id: "workspace-lobby:20", pairId: "workspace-lobby" },
] as const;
const crest = [0.04, 0.06, 0.08, 0.1, 0.12, 0.14];
const before = createHash("sha256").update(readFileSync("data/skill4/final-clusters-catalog.json")).digest("hex");
const rows = [];

for (const job of jobs) {
  const built = assembly(job.pairId, job.id);
  const lattice = buildDistanceLattice(built.meshes, 0.5, 64);
  if (!lattice) throw new Error(job.id);
  const shell = extractDistanceLattice(lattice, 0);
  if (!shell) throw new Error(job.id);
  const target = signedMeshVolume(shell.mesh);
  const one = bestIso(blurDistanceLattice(lattice, 1), crest);
  const two = bestIso(blurDistanceLattice(lattice, 2), crest);
  const describe = (item: typeof one, passes: number) => ({
    passes,
    iso: item.iso,
    volume: Number(item.volume.toFixed(1)),
    volumeRatio: Number((item.volume / target).toFixed(4)),
    ...census(item.mesh),
    deviation: {
      toStitched: deviation(item.mesh, shell.mesh),
      fromStitched: deviation(shell.mesh, item.mesh),
      toAssembly: deviation(item.mesh, built.source),
      fromAssembly: deviation(built.source, item.mesh),
    },
  });
  const row = { id: job.id, target: Number(target.toFixed(1)), one: describe(one, 1), two: describe(two, 2) };
  rows.push(row);
  console.log(JSON.stringify(row));
  writeFileSync(`data/skill4/experiments/distance-field/${job.role}-0.5.json`, JSON.stringify({
    id: job.id,
    note: `1 pass iso ${one.iso} ft · ${((one.volume / target - 1) * 100).toFixed(1)}% · 2 pass iso ${two.iso} ft · ${((two.volume / target - 1) * 100).toFixed(1)}%`,
    half: pack(shell.mesh),
    one: pack(one.mesh),
    two: pack(two.mesh),
  }));
}

const after = createHash("sha256").update(readFileSync("data/skill4/final-clusters-catalog.json")).digest("hex");
writeFileSync("data/skill4/experiments/distance-field/iso-report.json", JSON.stringify({ catalogUnchanged: before === after, crest, rows }, null, 2));
console.log("CATALOG", before === after);
