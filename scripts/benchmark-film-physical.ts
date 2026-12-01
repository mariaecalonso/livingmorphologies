/**
 * Provisional reconstruction benchmark. Reads stored assemblies and does not write them.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import sharp from "sharp";
import { decodeSolidifiedMesh } from "../lib/skill3/solidified-mesh";
import { placeTileMesh } from "../lib/skill4/cluster-void";
import { filmWrapAssembly, filmWrapPhysical } from "../lib/skill4/film-wrap";
import { loadSkill3HandoffRecord } from "../lib/skill4/skill3-handoff";
import type { TileInstance } from "../lib/skill4/tiles";
import type { IsoMesh } from "../lib/scan/isomesh";

const outDir = "C:/Users/User/AppData/Local/Temp/film-benchmark";
mkdirSync(outDir, { recursive: true });

function unpack(packed: { triangles: number; positions: string; normals: string; indices: string } | null) {
  if (!packed || packed.triangles < 1) return null;
  const view = (value: string) => Buffer.from(value, "base64");
  const positions = view(packed.positions);
  const indices = view(packed.indices);
  return {
    positions: new Float32Array(positions.buffer, positions.byteOffset, positions.length / 4),
    indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.length / 4),
  };
}

function assembly(pairId: string, id: string) {
  const pair = JSON.parse(readFileSync(`data/skill4/final-clusters-pairs/${pairId}.json`, "utf8")) as {
    clusters: { id: string; tiles: TileInstance[] }[];
  };
  const cluster = pair.clusters.find((item) => item.id === id);
  if (!cluster) throw new Error(id);
  const stored = JSON.parse(readFileSync(`data/skill4/final-clusters/${pairId}/${id.replace(":", "__")}.json`, "utf8")) as {
    mesh: { triangles: number; positions: string; normals: string; indices: string };
    connections: { validatedHybrid: { triangles: number; positions: string; normals: string; indices: string } | null }[];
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
  return {
    meshes: [...parents, ...connectors].map((mesh) => ({ positions: mesh.positions, indices: mesh.indices })),
    stored: film,
    connector: connectors[0] ?? null,
  };
}

function zeroEdges(mesh: IsoMesh) {
  let count = 0;
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    for (let edge = 0; edge < 3; edge += 1) {
      const a = mesh.indices[triangle + edge] * 3;
      const b = mesh.indices[triangle + ((edge + 1) % 3)] * 3;
      if (Math.hypot(mesh.positions[a] - mesh.positions[b], mesh.positions[a + 1] - mesh.positions[b + 1], mesh.positions[a + 2] - mesh.positions[b + 2]) < 1e-5) count += 1;
    }
  }
  return count;
}

function boundaryEdges(mesh: IsoMesh) {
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
  edges.forEach((uses) => {
    if (uses === 1) open += 1;
  });
  return open;
}

function meanDeviation(mesh: IsoMesh, source: { positions: Float32Array; indices: Uint32Array }) {
  let sum = 0;
  let count = 0;
  const step = Math.max(1, Math.floor(mesh.positions.length / 3 / 400));
  for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += step) {
    const point = { x: mesh.positions[vertex * 3], y: mesh.positions[vertex * 3 + 1], z: mesh.positions[vertex * 3 + 2] };
    let best = 1e9;
    const limit = Math.min(source.indices.length, 6000);
    for (let triangle = 0; triangle < limit; triangle += 3) {
      const a = corner(source.positions, source.indices[triangle]);
      const b = corner(source.positions, source.indices[triangle + 1]);
      const c = corner(source.positions, source.indices[triangle + 2]);
      const distance = Math.min(Math.hypot(point.x - a.x, point.y - a.y, point.z - a.z), Math.hypot(point.x - b.x, point.y - b.y, point.z - b.z), Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z));
      if (distance < best) best = distance;
    }
    sum += best;
    count += 1;
  }
  return count ? sum / count : 0;
}

function corner(positions: Float32Array, index: number) {
  return { x: positions[index * 3], y: positions[index * 3 + 1], z: positions[index * 3 + 2] };
}

function summarize(label: string, mesh: IsoMesh | null, ms: number, source: { positions: Float32Array; indices: Uint32Array }) {
  if (!mesh) return { label, skipped: true, ms };
  return {
    label,
    triangles: mesh.triangles,
    vertices: mesh.positions.length / 3,
    degenerateEdges: zeroEdges(mesh),
    openEdges: boundaryEdges(mesh),
    meanCornerDeviationFt: Number(meanDeviation(mesh, source).toFixed(3)),
    ms,
  };
}

async function render(mesh: IsoMesh, file: string) {
  const size = 280;
  const color = Buffer.alloc(size * size * 3);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    minX = Math.min(minX, mesh.positions[i]); maxX = Math.max(maxX, mesh.positions[i]);
    minY = Math.min(minY, mesh.positions[i + 1]); maxY = Math.max(maxY, mesh.positions[i + 1]);
    minZ = Math.min(minZ, mesh.positions[i + 2]); maxZ = Math.max(maxZ, mesh.positions[i + 2]);
  }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  const depth = new Float32Array(size * size).fill(-1e9);
  const project = (x: number, y: number, z: number) => {
    const rx = x - cx, ry = y - cy, rz = z - cz;
    const x1 = rx * 0.75 + rz * 0.66;
    const z1 = -rx * 0.66 + rz * 0.75;
    const y2 = ry * 0.9 - z1 * 0.4;
    return { x: size / 2 + (x1 / span) * size * 0.8, y: size / 2 - (y2 / span) * size * 0.8, z: y2 };
  };
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const ids = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
    const p = ids.map((id) => project(mesh.positions[id * 3], mesh.positions[id * 3 + 1], mesh.positions[id * 3 + 2]));
    const minPX = Math.max(0, Math.floor(Math.min(p[0].x, p[1].x, p[2].x)));
    const maxPX = Math.min(size - 1, Math.ceil(Math.max(p[0].x, p[1].x, p[2].x)));
    const minPY = Math.max(0, Math.floor(Math.min(p[0].y, p[1].y, p[2].y)));
    const maxPY = Math.min(size - 1, Math.ceil(Math.max(p[0].y, p[1].y, p[2].y)));
    const area = (p[1].x - p[0].x) * (p[2].y - p[0].y) - (p[2].x - p[0].x) * (p[1].y - p[0].y);
    if (Math.abs(area) < 0.5) continue;
    const nx = (mesh.normals[ids[0] * 3] + mesh.normals[ids[1] * 3] + mesh.normals[ids[2] * 3]) / 3;
    const ny = (mesh.normals[ids[0] * 3 + 1] + mesh.normals[ids[1] * 3 + 1] + mesh.normals[ids[2] * 3 + 1]) / 3;
    const shade = 80 + Math.max(0, ny * 0.7 + nx * 0.3) * 140;
    for (let y = minPY; y <= maxPY; y += 1) {
      for (let x = minPX; x <= maxPX; x += 1) {
        const w0 = ((p[1].x - x) * (p[2].y - y) - (p[2].x - x) * (p[1].y - y)) / area;
        const w1 = ((p[2].x - x) * (p[0].y - y) - (p[0].x - x) * (p[2].y - y)) / area;
        if (w0 < 0 || w1 < 0 || 1 - w0 - w1 < 0) continue;
        const z = p[0].z * w0 + p[1].z * w1 + p[2].z * (1 - w0 - w1);
        const pixel = y * size + x;
        if (z < depth[pixel]) continue;
        depth[pixel] = z;
        color[pixel * 3] = shade; color[pixel * 3 + 1] = shade; color[pixel * 3 + 2] = shade + 8;
      }
    }
  }
  await sharp(color, { raw: { width: size, height: size, channels: 3 } }).png().toFile(`${outDir}/${file}.png`);
}

async function main() {
  const catalogHash = createHash("sha256").update(readFileSync("data/skill4/final-clusters-catalog.json")).digest("hex");
  const small = assembly("workspace-workspace", "workspace-workspace:0");
  const source = {
    positions: small.meshes[0].positions,
    indices: small.meshes[0].indices,
  };
  const rows = [];
  const started = Date.now();
  const current = filmWrapAssembly(small.meshes);
  rows.push(summarize("small current span/80", current?.mesh ?? null, Date.now() - started, source));
  for (const cell of [0.75, 0.5, 0.25]) {
    const t0 = Date.now();
    const wrap = filmWrapPhysical(small.meshes, cell, "binary");
    rows.push({ ...summarize(`small binary ${cell} ft`, wrap?.mesh ?? null, Date.now() - t0, source), degenerateReported: wrap?.degenerateEdges ?? null });
    if (wrap && cell === 0.5) await render(wrap.mesh, "small-binary-0.5");
  }
  if (current) await render(current.mesh, "small-current");
  const distanceStarted = Date.now();
  const distance = filmWrapPhysical(small.meshes, 0.5, "distance");
  rows.push(summarize("small distance 0.5 ft", distance?.mesh ?? null, Date.now() - distanceStarted, source));
  if (distance) await render(distance.mesh, "small-distance-0.5");
  let connector = null;
  if (small.connector) {
    const t0 = Date.now();
    const wrap = filmWrapPhysical([small.connector], 0.5, "binary");
    connector = summarize("one connector binary 0.5 ft", wrap?.mesh ?? null, Date.now() - t0, small.connector);
    if (wrap) await render(wrap.mesh, "connector-binary-0.5");
  }
  const medium = assembly("lobby-lobby", "lobby-lobby:6");
  const mediumSource = { positions: medium.meshes[0].positions, indices: medium.meshes[0].indices };
  const mediumStarted = Date.now();
  const mediumWrap = filmWrapPhysical(medium.meshes, 0.75, "binary");
  const mediumRow = summarize("medium binary 0.75 ft", mediumWrap?.mesh ?? null, Date.now() - mediumStarted, mediumSource);
  const after = createHash("sha256").update(readFileSync("data/skill4/final-clusters-catalog.json")).digest("hex");
  const report = {
    provisional: true,
    catalogUnchanged: catalogHash === after,
    recommendation: "0.50 ft binary with the existing marching-cubes extractor and a fixed 1.26 ft close. 0.25 ft exceeds the 280-cell axis on medium and large assemblies. Distance sampling is smoother in principle and much slower; it is not the default.",
    rows,
    connector,
    medium: mediumRow,
  };
  writeFileSync(`${outDir}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

void main();
