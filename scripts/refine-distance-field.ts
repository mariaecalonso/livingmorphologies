/**
 * Normals, 0.25 ft simplification, and two passes of scalar-field smoothing.
 * Writes only under data/skill4/experiments/distance-field.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { decodeSolidifiedMesh } from "../lib/skill3/solidified-mesh";
import { signedMeshVolume } from "../lib/skill4/compact-measures";
import { placeTileMesh } from "../lib/skill4/cluster-void";
import { auditSurfaceNormals, filmWrapDistanceChunked, simplifyManifold } from "../lib/skill4/film-wrap";
import { diagnoseTopology } from "../lib/skill4/boolean-conditioning";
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
    mesh: { positions: string; indices: string };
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
  return { meshes: [...parents, ...connectors] };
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
  return { open, nonManifold, triangles: mesh.indices.length / 3, volume: signedMeshVolume(mesh) };
}

function pack(mesh: IsoMesh) {
  const bytes = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
  return { triangles: mesh.triangles, positions: bytes(mesh.positions), normals: bytes(mesh.normals), indices: bytes(mesh.indices) };
}

function piercingCount(mesh: IsoMesh) {
  const bins = new Map<string, number[]>();
  const bin = 3;
  const key = (x: number, y: number, z: number) => `${x}:${y}:${z}`;
  const corner = (index: number) => ({ x: mesh.positions[index * 3], y: mesh.positions[index * 3 + 1], z: mesh.positions[index * 3 + 2] });
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    const corners = ids.map(corner);
    const minX = Math.floor(Math.min(corners[0].x, corners[1].x, corners[2].x) / bin);
    const maxX = Math.floor(Math.max(corners[0].x, corners[1].x, corners[2].x) / bin);
    const minY = Math.floor(Math.min(corners[0].y, corners[1].y, corners[2].y) / bin);
    const maxY = Math.floor(Math.max(corners[0].y, corners[1].y, corners[2].y) / bin);
    const minZ = Math.floor(Math.min(corners[0].z, corners[1].z, corners[2].z) / bin);
    const maxZ = Math.floor(Math.max(corners[0].z, corners[1].z, corners[2].z) / bin);
    for (let z = minZ; z <= maxZ; z += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
          const bucket = key(x, y, z);
          const list = bins.get(bucket);
          if (list) list.push(triangle);
          else bins.set(bucket, [triangle]);
        }
      }
    }
  }
  let hits = 0;
  const step = Math.max(1, Math.floor(mesh.indices.length / 3 / 2500));
  for (let triangle = 0; triangle < mesh.indices.length && hits < 30; triangle += step * 3) {
    const a = corner(mesh.indices[triangle]);
    const b = corner(mesh.indices[triangle + 1]);
    const origin = a;
    const direction = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const x = Math.floor(((a.x + b.x) / 2) / bin);
    const y = Math.floor(((a.y + b.y) / 2) / bin);
    const z = Math.floor(((a.z + b.z) / 2) / bin);
    const self = new Set([mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]]);
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const list = bins.get(key(x + dx, y + dy, z + dz));
          if (!list) continue;
          for (const other of list) {
            const ids = [mesh.indices[other], mesh.indices[other + 1], mesh.indices[other + 2]];
            if (ids.some((id) => self.has(id))) continue;
            if (segmentHitsTriangle(origin, direction, corner(ids[0]), corner(ids[1]), corner(ids[2]))) hits += 1;
          }
        }
      }
    }
  }
  return { testedTriangles: Math.min(2500, mesh.indices.length / 3), piercingEdges: hits };
}

function segmentHitsTriangle(
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
  c: { x: number; y: number; z: number },
) {
  const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const ac = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z };
  const p = { x: direction.y * ac.z - direction.z * ac.y, y: direction.z * ac.x - direction.x * ac.z, z: direction.x * ac.y - direction.y * ac.x };
  const det = ab.x * p.x + ab.y * p.y + ab.z * p.z;
  if (Math.abs(det) < 1e-8) return false;
  const tvec = { x: origin.x - a.x, y: origin.y - a.y, z: origin.z - a.z };
  const u = (tvec.x * p.x + tvec.y * p.y + tvec.z * p.z) / det;
  if (u < 0.02 || u > 0.98) return false;
  const q = { x: tvec.y * ab.z - tvec.z * ab.y, y: tvec.z * ab.x - tvec.x * ab.z, z: tvec.x * ab.y - tvec.y * ab.x };
  const v = (direction.x * q.x + direction.y * q.y + direction.z * q.z) / det;
  if (v < 0.02 || u + v > 0.98) return false;
  const t = (ac.x * q.x + ac.y * q.y + ac.z * q.z) / det;
  return t > 0.02 && t < 0.98;
}

function measure(mesh: IsoMesh) {
  const topology = diagnoseTopology(mesh);
  const skin = census(mesh);
  return {
    ...skin,
    duplicateTriangles: topology.duplicateTriangleCount,
    components: topology.componentCount,
    normals: auditSurfaceNormals(mesh),
    piercings: piercingCount(mesh),
  };
}

function main() {
  const before = createHash("sha256").update(readFileSync("data/skill4/final-clusters-catalog.json")).digest("hex");
  const jobs = [
    { role: "medium", id: "workspace-workspace:9", pairId: "workspace-workspace", fine: true },
    { role: "cross", id: "workspace-lobby:20", pairId: "workspace-lobby", fine: false },
  ] as const;
  const rows = [];
  for (const job of jobs) {
    const built = assembly(job.pairId, job.id);
    const started = Date.now();
    const halfWrap = filmWrapDistanceChunked(built.meshes, 0.5, 64, 0);
    const halfMs = Date.now() - started;
    const fieldStarted = Date.now();
    const fieldWrap = filmWrapDistanceChunked(built.meshes, 0.5, 64, 2);
    const fieldMs = Date.now() - fieldStarted;
    if (!halfWrap || !fieldWrap) throw new Error(job.id);
    const half = measure(halfWrap.mesh);
    const field = measure(fieldWrap.mesh);
    const row: Record<string, unknown> = { id: job.id, role: job.role, halfMs, fieldMs, chunks: halfWrap.chunks, half, field };
    const payload: Record<string, unknown> = { id: job.id, half: pack(halfWrap.mesh), field: pack(fieldWrap.mesh) };
    if (job.fine) {
      const fineStarted = Date.now();
      const fineWrap = filmWrapDistanceChunked(built.meshes, 0.25, 64, 0);
      const fineMs = Date.now() - fineStarted;
      if (!fineWrap) throw new Error("0.25 ft field was not produced");
      const simplifyStarted = Date.now();
      const reducedMesh = simplifyManifold(fineWrap.mesh, 0.4);
      const simplifyMs = Date.now() - simplifyStarted;
      const fine = measure(fineWrap.mesh);
      const reduced = measure(reducedMesh);
      row.fineMs = fineMs;
      row.simplifyMs = simplifyMs;
      row.fine = fine;
      row.reduced = reduced;
      payload.fine = pack(fineWrap.mesh);
      if (reduced.open === 0 && reduced.nonManifold === 0) payload.reduced = pack(reducedMesh);
    }
    rows.push(row);
    console.log(JSON.stringify(row));
    writeFileSync(`data/skill4/experiments/distance-field/${job.role}-0.5.json`, JSON.stringify(payload));
  }
  const after = createHash("sha256").update(readFileSync("data/skill4/final-clusters-catalog.json")).digest("hex");
  writeFileSync("data/skill4/experiments/distance-field/refine-report.json", JSON.stringify({ catalogUnchanged: before === after, fieldPasses: 2, simplifyShorterThanFeet: 0.4, rows }, null, 2));
  console.log("CATALOG", before === after);
}

main();
