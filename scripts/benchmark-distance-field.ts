/**
 * Experimental distance-field benchmark.
 * Reads the production catalog. Writes only under data/skill4/experiments/distance-field.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";
import { decodeSolidifiedMesh } from "../lib/skill3/solidified-mesh";
import { signedMeshVolume } from "../lib/skill4/compact-measures";
import { placeTileMesh } from "../lib/skill4/cluster-void";
import { filmWrapDistanceChunked } from "../lib/skill4/film-wrap";
import { loadSkill3HandoffRecord } from "../lib/skill4/skill3-handoff";
import type { IsoMesh } from "../lib/scan/isomesh";
import type { TileInstance } from "../lib/skill4/tiles";

const outDir = "data/skill4/experiments/distance-field";
mkdirSync(outDir, { recursive: true });

type Solid = { positions: Float32Array; indices: Uint32Array };

function unpack(packed: { triangles: number; positions: string; indices: string } | null): Solid | null {
  if (!packed || packed.triangles < 1 || !packed.positions || !packed.indices) return null;
  const positions = Buffer.from(packed.positions, "base64");
  const indices = Buffer.from(packed.indices, "base64");
  return {
    positions: new Float32Array(positions.buffer, positions.byteOffset, positions.byteLength / 4),
    indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.byteLength / 4),
  };
}

function assembly(pairId: string, id: string) {
  const pair = JSON.parse(readFileSync(`data/skill4/final-clusters-pairs/${pairId}.json`, "utf8")) as {
    clusters: { id: string; tileCount: number; tiles: TileInstance[] }[];
  };
  const cluster = pair.clusters.find((item) => item.id === id);
  if (!cluster) throw new Error(id);
  const stored = JSON.parse(readFileSync(`data/skill4/final-clusters/${pairId}/${id.replaceAll(":", "__")}.json`, "utf8")) as {
    mesh: { triangles: number; positions: string; indices: string };
    connections: { validatedHybrid: { triangles: number; positions: string; indices: string } | null }[];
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
  const film = unpack(stored.mesh);
  if (!film) throw new Error(`${id} has no shrink wrap`);
  return {
    id,
    pairId,
    tileCount: cluster.tileCount,
    meshes: [...parents, ...connectors],
    film,
  };
}

function choose() {
  const catalog = JSON.parse(readFileSync("data/skill4/final-clusters-catalog.json", "utf8")) as {
    clusters: { id: string; pairId: string; tileCount: number; assignedBias?: string }[];
  };
  const original = catalog.clusters.filter((item) => Number(item.id.split(":").pop()) < 20);
  const small = original.find((item) => item.tileCount === 2);
  const medium = original.find((item) => item.tileCount === 5);
  const large = original.find((item) => item.tileCount === 8);
  const compact = catalog.clusters.find((item) => item.assignedBias === "compact" && item.tileCount === 5);
  if (!small || !medium || !large || !compact) throw new Error("missing representative clusters");
  return [small, medium, large, compact];
}

function boundsOf(meshes: readonly { positions: Float32Array }[]) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const mesh of meshes) {
    for (let index = 0; index < mesh.positions.length; index += 3) {
      minX = Math.min(minX, mesh.positions[index]);
      minY = Math.min(minY, mesh.positions[index + 1]);
      minZ = Math.min(minZ, mesh.positions[index + 2]);
      maxX = Math.max(maxX, mesh.positions[index]);
      maxY = Math.max(maxY, mesh.positions[index + 1]);
      maxZ = Math.max(maxZ, mesh.positions[index + 2]);
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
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
  const n = {
    x: ab.y * ac.z - ab.z * ac.y,
    y: ab.z * ac.x - ab.x * ac.z,
    z: ab.x * ac.y - ab.y * ac.x,
  };
  const length = Math.hypot(n.x, n.y, n.z) || 1;
  return Math.abs(ap.x * n.x + ap.y * n.y + ap.z * n.z) / length;
}

function deviation(from: IsoMesh | Solid, to: IsoMesh | Solid) {
  const bins = new Map<string, number[]>();
  const bin = 2;
  const key = (x: number, y: number, z: number) => `${x}:${y}:${z}`;
  for (let triangle = 0; triangle < to.indices.length; triangle += 3) {
    const ids = [to.indices[triangle], to.indices[triangle + 1], to.indices[triangle + 2]];
    const corners = ids.map((id) => corner(to.positions, id));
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
  const step = Math.max(1, Math.floor(from.positions.length / 3 / 500));
  let sum = 0;
  let max = 0;
  let count = 0;
  for (let vertex = 0; vertex < from.positions.length / 3; vertex += step) {
    const point = corner(from.positions, vertex);
    let best = 1e9;
    const x = Math.floor(point.x / bin);
    const y = Math.floor(point.y / bin);
    const z = Math.floor(point.z / bin);
    for (let dz = -6; dz <= 6; dz += 1) {
      for (let dy = -6; dy <= 6; dy += 1) {
        for (let dx = -6; dx <= 6; dx += 1) {
          const list = bins.get(key(x + dx, y + dy, z + dz));
          if (!list) continue;
          for (const triangle of list) {
            const distance = pointTriangle(
              point,
              corner(to.positions, to.indices[triangle]),
              corner(to.positions, to.indices[triangle + 1]),
              corner(to.positions, to.indices[triangle + 2]),
            );
            if (distance < best) best = distance;
          }
        }
      }
    }
    if (best === 1e9) continue;
    sum += best;
    max = Math.max(max, best);
    count += 1;
  }
  return { mean: count ? sum / count : 0, max, count };
}

function mergeSolids(meshes: readonly Solid[]): Solid {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const mesh of meshes) {
    const base = positions.length / 3;
    for (let index = 0; index < mesh.positions.length; index += 1) positions.push(mesh.positions[index]);
    for (let index = 0; index < mesh.indices.length; index += 1) indices.push(mesh.indices[index] + base);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function census(mesh: IsoMesh | Solid) {
  const edges = new Map<string, number>();
  let degenerate = 0;
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = ids[edge];
      const b = ids[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
      const length = Math.hypot(
        mesh.positions[a * 3] - mesh.positions[b * 3],
        mesh.positions[a * 3 + 1] - mesh.positions[b * 3 + 1],
        mesh.positions[a * 3 + 2] - mesh.positions[b * 3 + 2],
      );
      if (length < 1e-5) degenerate += 1;
    }
  }
  let open = 0;
  let nonManifold = 0;
  edges.forEach((uses) => {
    if (uses === 1) open += 1;
    else if (uses !== 2) nonManifold += 1;
  });
  return { open, nonManifold, degenerate };
}

function pack(mesh: IsoMesh) {
  const bytes = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
  return { triangles: mesh.triangles, positions: bytes(mesh.positions), normals: bytes(mesh.normals), indices: bytes(mesh.indices) };
}

async function render(mesh: { positions: Float32Array; indices: Uint32Array; normals?: Float32Array }, frame: ReturnType<typeof boundsOf>, file: string) {
  const size = 420;
  const color = Buffer.alloc(size * size * 3);
  const cx = (frame.minX + frame.maxX) / 2;
  const cy = (frame.minY + frame.maxY) / 2;
  const cz = (frame.minZ + frame.maxZ) / 2;
  const span = Math.max(frame.maxX - frame.minX, frame.maxY - frame.minY, frame.maxZ - frame.minZ);
  const depth = new Float32Array(size * size).fill(-1e9);
  const project = (x: number, y: number, z: number) => {
    const rx = x - cx;
    const ry = y - cy;
    const rz = z - cz;
    const x1 = rx * 0.82 + rz * 0.57;
    const z1 = -rx * 0.57 + rz * 0.82;
    const y2 = ry * 0.9 - z1 * 0.42;
    return { x: size / 2 + (x1 / span) * size * 0.72, y: size / 2 - (y2 / span) * size * 0.72, z: y2 };
  };
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    const projected = ids.map((id) => project(mesh.positions[id * 3], mesh.positions[id * 3 + 1], mesh.positions[id * 3 + 2]));
    const minX = Math.max(0, Math.floor(Math.min(projected[0].x, projected[1].x, projected[2].x)));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(projected[0].x, projected[1].x, projected[2].x)));
    const minY = Math.max(0, Math.floor(Math.min(projected[0].y, projected[1].y, projected[2].y)));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(projected[0].y, projected[1].y, projected[2].y)));
    const area = (projected[1].x - projected[0].x) * (projected[2].y - projected[0].y) - (projected[2].x - projected[0].x) * (projected[1].y - projected[0].y);
    if (Math.abs(area) < 0.5) continue;
    const normals = mesh.normals;
    const shade = normals
      ? 70 + Math.max(0, ((normals[ids[0] * 3 + 1] + normals[ids[1] * 3 + 1] + normals[ids[2] * 3 + 1]) / 3) * 0.75) * 150
      : 150;
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const w0 = ((projected[1].x - x) * (projected[2].y - y) - (projected[2].x - x) * (projected[1].y - y)) / area;
        const w1 = ((projected[2].x - x) * (projected[0].y - y) - (projected[0].x - x) * (projected[2].y - y)) / area;
        if (w0 < 0 || w1 < 0 || 1 - w0 - w1 < 0) continue;
        const z = projected[0].z * w0 + projected[1].z * w1 + projected[2].z * (1 - w0 - w1);
        const pixel = y * size + x;
        if (z < depth[pixel]) continue;
        depth[pixel] = z;
        color[pixel * 3] = shade;
        color[pixel * 3 + 1] = shade;
        color[pixel * 3 + 2] = Math.min(255, shade + 12);
      }
    }
  }
  await sharp(color, { raw: { width: size, height: size, channels: 3 } }).png().toFile(file);
}

async function main() {
  const before = createHash("sha256").update(readFileSync("data/skill4/final-clusters-catalog.json")).digest("hex");
  const selected = choose();
  const rows = [];
  for (const item of selected) {
    const built = assembly(item.pairId, item.id);
    const role = item.assignedBias === "compact" ? "compact" : built.tileCount <= 2 ? "small" : built.tileCount >= 8 ? "large" : "medium";
    const frame = boundsOf(built.meshes);
    const source = mergeSolids(built.meshes);
    const currentCensus = census(built.film);
    const currentToSource = deviation(built.film, source);
    const sourceToCurrent = deviation(source, built.film);
    await render(source, frame, `${outDir}/${role}-assembly.png`);
    await render(built.film, frame, `${outDir}/${role}-current.png`);
    for (const cell of [0.75, 0.5, 0.25]) {
      const heapBefore = process.memoryUsage().heapUsed;
      const started = Date.now();
      const wrap = filmWrapDistanceChunked(built.meshes, cell, 64);
      const ms = Date.now() - started;
      const heapMb = Math.round((process.memoryUsage().heapUsed - heapBefore) / 1048576);
      if (!wrap) {
        rows.push({ id: built.id, role, tiles: built.tileCount, cell, skipped: true, ms, heapMb });
        console.log(`skip ${built.id} ${cell}`);
        continue;
      }
      const toSource = deviation(wrap.mesh, source);
      const sourceTo = deviation(source, wrap.mesh);
      const toCurrent = deviation(wrap.mesh, built.film);
      const row = {
        id: built.id,
        role,
        tiles: built.tileCount,
        cell,
        chunks: wrap.chunks,
        ms,
        rssMb: Math.round(process.memoryUsage().rss / 1048576),
        triangles: wrap.mesh.triangles,
        openEdges: wrap.openEdges,
        nonManifoldEdges: wrap.nonManifoldEdges,
        degenerateEdges: wrap.degenerateEdges,
        volume: signedMeshVolume(wrap.mesh),
        current: {
          triangles: built.film.indices.length / 3,
          openEdges: currentCensus.open,
          nonManifoldEdges: currentCensus.nonManifold,
          degenerateEdges: currentCensus.degenerate,
          volume: signedMeshVolume(built.film),
          toAssembly: { mean: Number(currentToSource.mean.toFixed(3)), max: Number(currentToSource.max.toFixed(3)) },
          assemblyToFilm: { mean: Number(sourceToCurrent.mean.toFixed(3)), max: Number(sourceToCurrent.max.toFixed(3)) },
        },
        deviation: {
          reconstructionToAssembly: { mean: Number(toSource.mean.toFixed(3)), max: Number(toSource.max.toFixed(3)) },
          assemblyToReconstruction: { mean: Number(sourceTo.mean.toFixed(3)), max: Number(sourceTo.max.toFixed(3)) },
          reconstructionToCurrentFilm: { mean: Number(toCurrent.mean.toFixed(3)), max: Number(toCurrent.max.toFixed(3)) },
        },
      };
      rows.push(row);
      console.log(JSON.stringify(row));
      if (cell === 0.5) {
        await render(wrap.mesh, frame, `${outDir}/${role}-distance.png`);
        const strip = await sharp({
          create: { width: 1260, height: 420, channels: 3, background: "#000" },
        }).composite([
          { input: `${outDir}/${role}-assembly.png`, left: 0, top: 0 },
          { input: `${outDir}/${role}-current.png`, left: 420, top: 0 },
          { input: `${outDir}/${role}-distance.png`, left: 840, top: 0 },
        ]).png().toBuffer();
        writeFileSync(`${outDir}/${role}-compare.png`, strip);
        writeFileSync(`${outDir}/${role}-0.5.json`, JSON.stringify({
          id: built.id,
          assembly: pack({ ...source, normals: new Float32Array(source.positions.length), triangles: source.indices.length / 3 }),
          current: pack({ ...built.film, normals: new Float32Array(built.film.positions.length), triangles: built.film.indices.length / 3 }),
          distance: pack(wrap.mesh),
        }));
      }
    }
  }
  const after = createHash("sha256").update(readFileSync("data/skill4/final-clusters-catalog.json")).digest("hex");
  const report = {
    experimental: true,
    catalogUnchanged: before === after,
    catalogHash: after.slice(0, 16),
    snapshot: "C:/Users/User/AppData/Local/lm-catalog-snapshot-2026-11-25",
    note: "Distance samples share one lattice. Gaps narrower than 0.55 cell stay closed to the exterior flood. The surface is not relaxed.",
    rows,
  };
  writeFileSync(`${outDir}/report.json`, JSON.stringify(report, null, 2));
  console.log("CATALOG", report.catalogUnchanged, report.catalogHash);
}

void main();
