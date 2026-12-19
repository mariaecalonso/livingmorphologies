/**
 * Vertical section for one chunk: the plane that runs along the cluster long axis
 * and crosses the most of that chunk's clusters.
 * Rotation is radians, matching cuttingFrame (normal x = sin, z = cos).
 */
import path from "node:path";
import { INTERPRETATION_STATIC_PREFIX, readTextOrStatic } from "@/lib/production-files";
import { chunkById } from "@/lib/interpretation/lab/read-chunks";
import type { Vec3 } from "./types";

type Box = { minX: number; maxX: number; minZ: number; maxZ: number };

type Placement = {
  id: string;
  x: number;
  z: number;
  rotationY: number;
  rotationX: number;
  rotationZ: number;
  mirrorX: number;
  mirrorZ: number;
  programId: string;
  finishedClusterId: string;
};

export type ChunkSectionPlane = {
  rotationY: number;
  rotationDeg: number;
  normal: { x: number; z: number };
  /** Feet from the cluster centroid along the plane normal. */
  stationFt: number;
  worldPoint: { x: number; z: number };
  crossed: number;
  total: number;
  clusterIds: string[];
};

const boxes = new Map<string, Box>();

function boxOf(programId: string, finishedClusterId: string): Box {
  const key = `${programId}|${finishedClusterId}`;
  const cached = boxes.get(key);
  if (cached) return cached;
  const file = path.join(process.cwd(), "data", "skill4", "final-clusters", programId, `${finishedClusterId.replaceAll(":", "__")}.json`);
  const body = JSON.parse(readTextOrStatic(file, INTERPRETATION_STATIC_PREFIX)) as { mesh?: { positions?: string } };
  if (!body.mesh?.positions) throw new Error(`Cluster ${finishedClusterId} has no mesh positions.`);
  const binary = Buffer.from(body.mesh.positions, "base64");
  const values = new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < values.length; index += 3) {
    const x = values[index];
    const z = values[index + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const box = { minX, maxX, minZ, maxZ };
  boxes.set(key, box);
  return box;
}

function placements(chunkId: string): Placement[] {
  const chunk = chunkById(chunkId);
  if (!chunk) throw new Error(`No chunk is named ${chunkId}.`);
  const wanted = new Set(chunk.clusterIds);
  const document = JSON.parse(readTextOrStatic(path.join(process.cwd(), "data", "skill5", "cluster-assemblies.json"), INTERPRETATION_STATIC_PREFIX)) as {
    selectedAssemblyId?: string;
    assemblies?: { assemblyId?: string; occupancy?: { occupancyId?: string; programId?: string; finishedClusterId?: string; transform?: { x?: number; z?: number; rotationY?: number; rotationX?: number; rotationZ?: number; mirror?: string | null } }[] }[];
  };
  const assembly = document.assemblies?.find((item) => item.assemblyId === document.selectedAssemblyId) ?? document.assemblies?.[0];
  const rows: Placement[] = [];
  for (const item of assembly?.occupancy ?? []) {
    if (!item.occupancyId || !wanted.has(item.occupancyId) || !item.transform || !item.programId || !item.finishedClusterId) continue;
    rows.push({
      id: item.occupancyId,
      x: item.transform.x ?? 0,
      z: item.transform.z ?? 0,
      rotationY: item.transform.rotationY ?? 0,
      rotationX: item.transform.rotationX ?? 0,
      rotationZ: item.transform.rotationZ ?? 0,
      mirrorX: item.transform.mirror === "x" ? -1 : 1,
      mirrorZ: item.transform.mirror === "z" ? -1 : 1,
      programId: item.programId,
      finishedClusterId: item.finishedClusterId,
    });
  }
  if (rows.length === 0) throw new Error(`${chunkId} has no placed clusters.`);
  return rows;
}

/** Half-width of the placed cluster along a horizontal axis, after the same pose as the site mesh. */
function extentAlong(row: Placement, axis: { x: number; z: number }) {
  const box = boxOf(row.programId, row.finishedClusterId);
  const rx = row.rotationX * Math.PI / 180;
  const ry = -row.rotationY * Math.PI / 180;
  const rz = row.rotationZ * Math.PI / 180;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  const ox = (box.minX + box.maxX) / 2;
  const oz = (box.minZ + box.maxZ) / 2;
  const corners = [
    [box.minX, box.minZ],
    [box.maxX, box.minZ],
    [box.maxX, box.maxZ],
    [box.minX, box.maxZ],
  ];
  let max = 0;
  for (const [rawX, rawZ] of corners) {
    const x = (rawX - ox) * row.mirrorX;
    const z = (rawZ - oz) * row.mirrorZ;
    const x1 = x * cz;
    const y1 = x * sz;
    const z1 = z;
    const z2 = y1 * sx + z1 * cx;
    const x3 = x1 * cy + z2 * sy;
    const z3 = -x1 * sy + z2 * cy;
    max = Math.max(max, Math.abs(x3 * axis.x + z3 * axis.z));
  }
  return max;
}

function longAxis(rows: Placement[]) {
  let mx = 0;
  let mz = 0;
  for (const row of rows) {
    mx += row.x;
    mz += row.z;
  }
  mx /= rows.length;
  mz /= rows.length;
  let xx = 0;
  let zz = 0;
  let xz = 0;
  for (const row of rows) {
    const dx = row.x - mx;
    const dz = row.z - mz;
    xx += dx * dx;
    zz += dz * dz;
    xz += dx * dz;
  }
  const trace = xx + zz;
  const det = xx * zz - xz * xz;
  const lambda = trace / 2 + Math.sqrt(Math.max(0, (trace * trace) / 4 - det));
  let lx = Math.abs(xz) > 1e-8 ? lambda - zz : xx >= zz ? 1 : 0;
  let lz = Math.abs(xz) > 1e-8 ? xz : xx >= zz ? 0 : 1;
  const length = Math.hypot(lx, lz) || 1;
  lx /= length;
  lz /= length;
  return { mean: { x: mx, z: mz }, short: { x: -lz, z: lx } };
}

/** Offset of this world plane from a slicing anchor, in feet along the normal. */
export function sectionOffsetFt(plane: ChunkSectionPlane, anchor: Vec3) {
  return (plane.worldPoint.x - anchor.x) * plane.normal.x + (plane.worldPoint.z - anchor.z) * plane.normal.z;
}

export function chooseChunkSection(chunkId: string): ChunkSectionPlane {
  const rows = placements(chunkId);
  const { mean, short } = longAxis(rows);
  const samples = rows.map((row) => ({
    id: row.id,
    station: (row.x - mean.x) * short.x + (row.z - mean.z) * short.z,
    extent: extentAlong(row, short),
  }));
  let low = Infinity;
  let high = -Infinity;
  for (const sample of samples) {
    low = Math.min(low, sample.station - sample.extent);
    high = Math.max(high, sample.station + sample.extent);
  }
  let bestStation = 0;
  let bestCount = -1;
  let bestIds: string[] = [];
  for (let station = low; station <= high + 1e-6; station += 0.5) {
    const hit = samples.filter((sample) => Math.abs(sample.station - station) <= sample.extent + 1e-6);
    const closer = Math.abs(station) < Math.abs(bestStation) - 1e-6;
    if (hit.length > bestCount || (hit.length === bestCount && closer)) {
      bestCount = hit.length;
      bestStation = station;
      bestIds = hit.map((sample) => sample.id);
    }
  }
  let normal = { ...short };
  let rotationY = Math.atan2(normal.x, normal.z);
  if (rotationY < 0) {
    rotationY += Math.PI;
    normal = { x: -normal.x, z: -normal.z };
    bestStation = -bestStation;
  }
  return {
    rotationY,
    rotationDeg: (rotationY * 180) / Math.PI,
    normal,
    stationFt: bestStation,
    worldPoint: { x: mean.x + normal.x * bestStation, z: mean.z + normal.z * bestStation },
    crossed: bestCount,
    total: rows.length,
    clusterIds: bestIds,
  };
}
