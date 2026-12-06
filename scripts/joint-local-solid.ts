/**
 * Joint-local solidification test for two Shrink Wrap study clusters.
 * Reads the production catalog. Writes only under data/skill4/experiments/distance-field.
 * Does not regenerate connectors or rewrite parent poses.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";
import type { IsoMesh } from "../lib/scan/isomesh";
import { diagnoseTopology } from "../lib/skill4/boolean-conditioning";
import { signedMeshVolume } from "../lib/skill4/compact-measures";
import { placeTileMesh } from "../lib/skill4/cluster-void";
import { placementFit, projectPlacement } from "../lib/skill4/draw-placed";
import { solidifyJointLocal } from "../lib/skill4/joint-local-solid";
import { loadSkill3HandoffRecord } from "../lib/skill4/skill3-handoff";
import { decodeSolidifiedMesh } from "../lib/skill3/solidified-mesh";
import { solidSummary, type PatchMesh } from "../lib/skill6/patch";
import { CLUSTER_REFINEMENT } from "../lib/skill6/refine-mesh";
import type { TileInstance } from "../lib/skill4/tiles";

const OUT = "data/skill4/experiments/distance-field";
const YAW = 0.85;
const PITCH = -0.55;
const EYE = 4.6;
const MATERIAL: [number, number, number] = [0.84, 0.84, 0.82];
const CASES = [
  { role: "medium", pairId: "workspace-workspace", id: "workspace-workspace:9" },
  { role: "cross", pairId: "workspace-lobby", id: "workspace-lobby:20" },
] as const;

type Packed = { triangles: number; positions: string; normals: string; indices: string };

function unpack(packed: { triangles?: number; positions: string; normals?: string; indices: string } | null): (PatchMesh & { normals: Float32Array }) | null {
  if (!packed?.positions || !packed.indices) return null;
  const positions = Buffer.from(packed.positions, "base64");
  const indices = Buffer.from(packed.indices, "base64");
  const normals = packed.normals ? Buffer.from(packed.normals, "base64") : null;
  const positionView = new Float32Array(positions.buffer, positions.byteOffset, positions.byteLength / 4);
  return {
    positions: positionView,
    indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.byteLength / 4),
    normals: normals ? new Float32Array(normals.buffer, normals.byteOffset, normals.byteLength / 4) : vertexNormals({ positions: positionView, indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.byteLength / 4) }),
  };
}

function vertexNormals(mesh: PatchMesh): Float32Array {
  const normals = new Float32Array(mesh.positions.length);
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    const ax = mesh.positions[ids[0] * 3];
    const ay = mesh.positions[ids[0] * 3 + 1];
    const az = mesh.positions[ids[0] * 3 + 2];
    const bx = mesh.positions[ids[1] * 3] - ax;
    const by = mesh.positions[ids[1] * 3 + 1] - ay;
    const bz = mesh.positions[ids[1] * 3 + 2] - az;
    const cx = mesh.positions[ids[2] * 3] - ax;
    const cy = mesh.positions[ids[2] * 3 + 1] - ay;
    const cz = mesh.positions[ids[2] * 3 + 2] - az;
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;
    for (const id of ids) {
      normals[id * 3] += nx;
      normals[id * 3 + 1] += ny;
      normals[id * 3 + 2] += nz;
    }
  }
  for (let index = 0; index < normals.length; index += 3) {
    const span = Math.hypot(normals[index], normals[index + 1], normals[index + 2]) || 1;
    normals[index] /= span;
    normals[index + 1] /= span;
    normals[index + 2] /= span;
  }
  return normals;
}

function pack(mesh: PatchMesh & { normals?: Float32Array }): Packed {
  const normals = mesh.normals ?? vertexNormals(mesh);
  const bytes = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
  return {
    triangles: mesh.indices.length / 3,
    positions: bytes(mesh.positions),
    normals: bytes(normals),
    indices: bytes(mesh.indices),
  };
}

function loadCase(pairId: string, id: string) {
  const pair = JSON.parse(readFileSync(`data/skill4/final-clusters-pairs/${pairId}.json`, "utf8")) as {
    clusters: { id: string; tileCount: number; tiles: TileInstance[] }[];
  };
  const cluster = pair.clusters.find((item) => item.id === id);
  if (!cluster) throw new Error(id);
  const stored = JSON.parse(readFileSync(`data/skill4/final-clusters/${pairId}/${id.replaceAll(":", "__")}.json`, "utf8")) as {
    mesh: Packed | null;
    connections: { rawHybrid?: Packed | null; validatedHybrid: Packed | null; connectionKind?: string }[];
  };
  const parents = cluster.tiles.map((tile) => {
    const record = loadSkill3HandoffRecord(tile.archetypeId);
    if (!record) throw new Error(tile.archetypeId);
    const placed = placeTileMesh(tile, decodeSolidifiedMesh(record.geometry));
    return { id: tile.instanceId, archetypeId: tile.archetypeId, mesh: { positions: placed.positions, indices: placed.indices, normals: placed.normals } };
  });
  const connectors = stored.connections.map((connection, index) => {
    const raw = unpack(connection.rawHybrid ?? null);
    const storedConnector = unpack(connection.validatedHybrid);
    return {
      index,
      kind: connection.connectionKind ?? "unspecified",
      rawRecovered: Boolean(raw),
      mesh: raw ?? storedConnector,
      source: raw ? "raw" as const : storedConnector ? "validated-shrink-wrap" as const : "missing" as const,
    };
  });
  const film = unpack(stored.mesh);
  if (!film) throw new Error(`${id} has no shrink wrap`);
  return { cluster, parents, connectors, film };
}

function merge(meshes: readonly (PatchMesh & { normals?: Float32Array })[]): PatchMesh & { normals: Float32Array } {
  let positionCount = 0;
  let indexCount = 0;
  for (const mesh of meshes) {
    positionCount += mesh.positions.length;
    indexCount += mesh.indices.length;
  }
  const positions = new Float32Array(positionCount);
  const normals = new Float32Array(positionCount);
  const indices = new Uint32Array(indexCount);
  let positionCursor = 0;
  let indexCursor = 0;
  let base = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, positionCursor);
    normals.set(mesh.normals ?? vertexNormals(mesh), positionCursor);
    for (let index = 0; index < mesh.indices.length; index += 1) indices[indexCursor + index] = mesh.indices[index] + base;
    positionCursor += mesh.positions.length;
    indexCursor += mesh.indices.length;
    base += mesh.positions.length / 3;
  }
  return { positions, normals, indices };
}

function edgeCensus(mesh: PatchMesh) {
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
  return { open, nonManifold, edges: edges.size };
}

function boundsOf(mesh: PatchMesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    minY = Math.min(minY, mesh.positions[index + 1]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxX = Math.max(maxX, mesh.positions[index]);
    maxY = Math.max(maxY, mesh.positions[index + 1]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
  }
  return {
    minX, minY, minZ, maxX, maxY, maxZ,
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    span: Math.max(maxX - minX, maxY - minY, maxZ - minZ),
  };
}

function outsideRetention(parts: readonly PatchMesh[], seam: PatchMesh, solid: PatchMesh) {
  const reach = CLUSTER_REFINEMENT.seamReach + CLUSTER_REFINEMENT.seamFade;
  const cell = 0.08;
  const bins = new Map<string, number[]>();
  for (let vertex = 0; vertex < solid.positions.length / 3; vertex += 1) {
    const key = `${Math.floor(solid.positions[vertex * 3] / cell)}:${Math.floor(solid.positions[vertex * 3 + 1] / cell)}:${Math.floor(solid.positions[vertex * 3 + 2] / cell)}`;
    const list = bins.get(key);
    if (list) list.push(vertex);
    else bins.set(key, [vertex]);
  }
  const seamPoints: [number, number, number][] = [];
  for (let index = 0; index < seam.positions.length; index += 3) seamPoints.push([seam.positions[index], seam.positions[index + 1], seam.positions[index + 2]]);
  let remote = 0;
  let kept = 0;
  let max = 0;
  for (const part of parts) {
    const step = Math.max(1, Math.floor(part.positions.length / 3 / 2500));
    for (let vertex = 0; vertex < part.positions.length / 3; vertex += step) {
      const x = part.positions[vertex * 3];
      const y = part.positions[vertex * 3 + 1];
      const z = part.positions[vertex * 3 + 2];
      let nearestSeam = Infinity;
      for (const point of seamPoints) nearestSeam = Math.min(nearestSeam, Math.hypot(point[0] - x, point[1] - y, point[2] - z));
      if (nearestSeam <= reach) continue;
      remote += 1;
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      const cz = Math.floor(z / cell);
      let best = Infinity;
      for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const list = bins.get(`${cx + dx}:${cy + dy}:${cz + dz}`);
        if (!list) continue;
        for (const other of list) {
          best = Math.min(best, Math.hypot(solid.positions[other * 3] - x, solid.positions[other * 3 + 1] - y, solid.positions[other * 3 + 2] - z));
        }
      }
      max = Math.max(max, best);
      if (best <= 0.02) kept += 1;
    }
  }
  return { reach, remote, kept, keptShare: remote ? kept / remote : null, maxMiss: remote ? max : 0 };
}

async function render(mesh: PatchMesh & { normals?: Float32Array }, frame: ReturnType<typeof boundsOf>, file: string, span: number, lookAt: { x: number; y: number; z: number }) {
  const size = 560;
  const color = Buffer.alloc(size * size * 3);
  const depth = new Float32Array(size * size).fill(1e9);
  const normals = mesh.normals ?? vertexNormals(mesh);
  const fit = placementFit(span, 1);
  const light = { x: 0.25, y: 0.86, z: 0.44 };
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    const projected = ids.map((id) => {
      const point = projectPlacement(
        { x: mesh.positions[id * 3], y: mesh.positions[id * 3 + 1], z: mesh.positions[id * 3 + 2] },
        lookAt,
        YAW,
        PITCH,
        fit,
        size,
        size,
        EYE,
      );
      return { ...point, z: mesh.positions[id * 3 + 1] };
    });
    const minX = Math.max(0, Math.floor(Math.min(projected[0].x, projected[1].x, projected[2].x)));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(projected[0].x, projected[1].x, projected[2].x)));
    const minY = Math.max(0, Math.floor(Math.min(projected[0].y, projected[1].y, projected[2].y)));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(projected[0].y, projected[1].y, projected[2].y)));
    const area = (projected[1].x - projected[0].x) * (projected[2].y - projected[0].y) - (projected[2].x - projected[0].x) * (projected[1].y - projected[0].y);
    if (Math.abs(area) < 0.2) continue;
    const nx = (normals[ids[0] * 3] + normals[ids[1] * 3] + normals[ids[2] * 3]) / 3;
    const ny = (normals[ids[0] * 3 + 1] + normals[ids[1] * 3 + 1] + normals[ids[2] * 3 + 1]) / 3;
    const nz = (normals[ids[0] * 3 + 2] + normals[ids[1] * 3 + 2] + normals[ids[2] * 3 + 2]) / 3;
    const lambert = Math.max(0.22, nx * light.x + ny * light.y + nz * light.z);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const w0 = ((projected[1].x - x) * (projected[2].y - y) - (projected[2].x - x) * (projected[1].y - y)) / area;
        const w1 = ((projected[2].x - x) * (projected[0].y - y) - (projected[0].x - x) * (projected[2].y - y)) / area;
        if (w0 < 0 || w1 < 0 || 1 - w0 - w1 < 0) continue;
        const z = projected[0].z * w0 + projected[1].z * w1 + projected[2].z * (1 - w0 - w1);
        const pixel = y * size + x;
        if (z > depth[pixel]) continue;
        depth[pixel] = z;
        color[pixel * 3] = Math.round(MATERIAL[0] * lambert * 255);
        color[pixel * 3 + 1] = Math.round(MATERIAL[1] * lambert * 255);
        color[pixel * 3 + 2] = Math.round(MATERIAL[2] * lambert * 255);
      }
    }
  }
  await sharp(color, { raw: { width: size, height: size, channels: 3 } }).png().toFile(file);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const catalogPath = "data/skill4/final-clusters-catalog.json";
  const before = createHash("sha256").update(readFileSync(catalogPath)).digest("hex");
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as {
    clusters: { id: string; pairId: string; tileCount: number; assignedBias?: string }[];
  };
  const rows = [];
  for (const item of CASES) {
    const entry = catalog.clusters.find((cluster) => cluster.id === item.id);
    if (!entry) throw new Error(`catalog is missing ${item.id}`);
    console.log(`loading ${item.id}`);
    const loaded = loadCase(item.pairId, item.id);
    const parentMeshes = loaded.parents.map((parent) => parent.mesh);
    const connectorMeshes = loaded.connectors.flatMap((connector) => (connector.mesh ? [connector.mesh] : []));
    const parts = [...parentMeshes, ...connectorMeshes];
    const bridges: [number, number][] = [];
    for (let parent = 0; parent < parentMeshes.length; parent += 1) {
      for (let connector = 0; connector < connectorMeshes.length; connector += 1) bridges.push([parent, parentMeshes.length + connector]);
    }
    console.log(`${item.id} parents ${parentMeshes.length} connectors ${connectorMeshes.length} triangles ${parts.reduce((sum, mesh) => sum + mesh.indices.length / 3, 0)}`);
    const built = await solidifyJointLocal(parts, bridges);
    if (!built.mesh || !built.refined) {
      rows.push({ id: item.id, role: item.role, blocked: true, unionStatus: built.unionStatus, rejected: built.rejected, gaps: built.gaps });
      console.log(`blocked ${item.id} ${built.unionStatus}`);
      continue;
    }
    const kernel = await solidSummary(built.mesh);
    const census = edgeCensus(built.mesh);
    const refused = built.rejected.filter((index) => index < parts.length).map((index) => {
      const mesh = parts[index];
      const topology = diagnoseTopology({
        positions: mesh.positions,
        indices: mesh.indices,
        normals: mesh.normals ?? new Float32Array(mesh.positions.length),
        triangles: mesh.indices.length / 3,
      });
      return {
        index,
        role: index < parentMeshes.length ? "parent" : "connector",
        triangles: topology.triangleCount,
        boundaryEdges: topology.boundaryEdgeCount,
        nonManifoldEdges: topology.nonManifoldEdgeCount,
        components: topology.componentCount,
        closed: topology.closed,
      };
    });
    const filmCensus = edgeCensus(loaded.film);
    const assembly = merge(parts);
    const retention = {
      parents: outsideRetention(parentMeshes, built.seam, built.mesh),
      connectors: outsideRetention(connectorMeshes, built.seam, built.mesh),
    };
    const focus = boundsOf(built.seam.positions.length ? built.seam : built.mesh).center;
    const frame = boundsOf(assembly);
    const jointNormals = vertexNormals(built.mesh);
    const jointMesh = { ...built.mesh, normals: jointNormals };
    await render(assembly, frame, `${OUT}/joint-${item.role}-assembly.png`, frame.span, frame.center);
    await render(loaded.film, frame, `${OUT}/joint-${item.role}-wrap.png`, frame.span, frame.center);
    await render(jointMesh, frame, `${OUT}/joint-${item.role}-solid.png`, frame.span, frame.center);
    const strip = await sharp({ create: { width: 1680, height: 560, channels: 3, background: "#000" } })
      .composite([
        { input: `${OUT}/joint-${item.role}-assembly.png`, left: 0, top: 0 },
        { input: `${OUT}/joint-${item.role}-wrap.png`, left: 560, top: 0 },
        { input: `${OUT}/joint-${item.role}-solid.png`, left: 1120, top: 0 },
      ])
      .png()
      .toBuffer();
    writeFileSync(`${OUT}/joint-${item.role}-compare.png`, strip);
    const viewer = {
      id: item.id,
      note: "Connectors refused by the Boolean kernel. Joint-local shows the five parent solids only.",
      focus,
      assembly: pack(assembly),
      wrap: pack(loaded.film),
      joint: pack(jointMesh),
    };
    writeFileSync(`${OUT}/joint-${item.role}.json`, JSON.stringify(viewer));
    const parentVolume = loaded.parents.reduce((sum, parent) => sum + Math.abs(signedMeshVolume(parent.mesh)), 0);
    const connectorVolume = loaded.connectors.reduce((sum, connector) => sum + (connector.mesh ? Math.abs(signedMeshVolume(connector.mesh)) : 0), 0);
    rows.push({
      id: item.id,
      role: item.role,
      pairId: item.pairId,
      assignedBias: entry.assignedBias ?? null,
      tileCount: entry.tileCount,
      blocked: false,
      connectors: loaded.connectors.map((connector) => ({ index: connector.index, kind: connector.kind, source: connector.source, triangles: connector.mesh ? connector.mesh.indices.length / 3 : 0 })),
      rawConnectorsRecovered: loaded.connectors.filter((connector) => connector.rawRecovered).length,
      frameLift: built.frameLift,
      seamSamples: built.seam.positions.length / 3,
      gaps: built.gaps.filter((gap) => gap.patched || gap.gap <= 0.55),
      unionStatus: built.unionStatus,
      rejected: built.rejected,
      refused,
      kernel,
      census,
      selfIntersections: built.refined.penetrations,
      grazes: built.refined.grazes,
      maxPenetration: built.refined.maxPenetration,
      outsideMoved: built.refined.outsideMoved,
      outsideMax: built.refined.outsideMax,
      maxShift: built.refined.maxShift,
      meanShift: built.refined.meanShift,
      cavitiesFilled: built.refined.cavitiesFilled,
      sharpEdgesBefore: built.refined.sharpEdgesBefore,
      sharpEdgesAfter: built.refined.sharpEdgesAfter,
      seamSharpEdgesBefore: built.refined.seamSharpEdgesBefore,
      seamSharpEdgesAfter: built.refined.seamSharpEdgesAfter,
      retention,
      triangles: {
        assembly: assembly.indices.length / 3,
        shrinkWrap: loaded.film.indices.length / 3,
        joint: built.mesh.indices.length / 3,
      },
      volume: {
        parents: parentVolume,
        connectors: connectorVolume,
        joint: kernel.volume,
        shrinkWrap: signedMeshVolume(loaded.film),
      },
      shrinkWrap: {
        triangles: loaded.film.indices.length / 3,
        openEdges: filmCensus.open,
        nonManifoldEdges: filmCensus.nonManifold,
        components: null,
      },
      milliseconds: built.milliseconds,
    });
    console.log(JSON.stringify(rows[rows.length - 1], null, 2));
  }
  const after = createHash("sha256").update(readFileSync(catalogPath)).digest("hex");
  const report = {
    experimental: true,
    catalogUnchanged: before === after,
    catalogHash: before,
    cases: CASES.map((item) => item.id),
    note: "Raw hybrid connectors are not stored. The catalog write sets rawHybrid to null. The stored connectors are shrink-wrapped, index-closed, and rejected by manifold-3d as NotManifold, including after a 1e-5 weld. The Boolean therefore contains the posed parents only. Parent poses were not rewritten. A temporary Z lift keeps Skill 6's ground clamp off the hybrid and is reversed.",
    rows,
  };
  writeFileSync(`${OUT}/joint-report.json`, JSON.stringify(report, null, 2));
  console.log(`catalog unchanged ${report.catalogUnchanged}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
