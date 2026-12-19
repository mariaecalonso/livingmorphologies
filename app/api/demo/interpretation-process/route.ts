import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { warmInterpretationLab } from "@/lib/interpretation/lab/warm-production";
import { INTERPRETATION_STATIC_PREFIX, readTextOrStatic } from "@/lib/production-files";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import type { ClusterSitePose } from "@/lib/skill5/placed-cluster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ring = [number, number][];
type Kind = "lobby" | "gathering" | "workspace";

type Model = {
  counts: { clusters: number; lobby: number; gathering: number; workspace: number; south: number; focus: number };
  volumes: { voidCubicFeet: number; occupiedCubicFeet: number } | null;
  site: Ring;
  water: Ring;
  roads: Ring[];
  voidOutline: Ring;
  placements: { id: string; x: number; z: number; kind: Kind; south: boolean; focus: boolean }[];
  focus: { id: string; programId: string; finishedClusterId: string; transform: ClusterSitePose }[];
  footprints: { id: string; ring: Ring }[];
  chunks: { id: string; clusterIds: string[] }[];
};

let cached: Model | null = null;

function asKind(value: string | undefined): Kind | null {
  return value === "lobby" || value === "gathering" || value === "workspace" ? value : null;
}

function decodeFloats(value: string) {
  const binary = Buffer.from(value, "base64");
  const copy = new Float32Array(Math.floor(binary.byteLength / 4));
  copy.set(new Float32Array(binary.buffer, binary.byteOffset, copy.length));
  return copy;
}

function voidRecord() {
  const dir = path.join(process.cwd(), "data", "skill5", ".void-cache");
  const published = [
    "data/skill5/.void-cache/098f48dc5827c19f42f836eccc256976d0cd0564.json",
    "data/skill5/.void-cache/pose-76e5e96f15f6be6cabef9435648d78450203ea9b.json",
  ];
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => path.join(dir, name)) : published;
  type VoidCacheRecord = { voidCubicFeet?: number; occupiedCubicFeet?: number; minSolidGapFt?: number; voidMesh?: { positions?: string } };
  let chosen: VoidCacheRecord | null = null;
  for (const file of files) {
    try {
      const text = existsSync(file) ? readFileSync(file, "utf8") : readTextOrStatic(file, INTERPRETATION_STATIC_PREFIX);
      const body = JSON.parse(text) as VoidCacheRecord;
      if (!body.voidMesh?.positions) continue;
      if (!chosen || (body.minSolidGapFt ?? 0) > (chosen.minSolidGapFt ?? 0)) chosen = body;
    } catch {
      /* Production reads the published gzip copy after warm. */
    }
  }
  return chosen;
}

function voidPlan(positions: Float32Array): Ring {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index];
    const z = positions[index + 2];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxZ <= minZ) return [];
  const cols = 42;
  const rows = 96;
  const grid = new Uint8Array(cols * rows);
  for (let index = 0; index < positions.length; index += 12) {
    const x = positions[index];
    const z = positions[index + 2];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    const column = Math.min(cols - 1, Math.max(0, Math.floor(((x - minX) / (maxX - minX)) * (cols - 1))));
    const row = Math.min(rows - 1, Math.max(0, Math.floor(((z - minZ) / (maxZ - minZ)) * (rows - 1))));
    grid[row * cols + column] = 1;
  }
  const west: Ring = [];
  const east: Ring = [];
  const width = maxX - minX;
  const depth = maxZ - minZ;
  for (let row = 0; row < rows; row += 1) {
    let first = -1;
    let last = -1;
    for (let column = 0; column < cols; column += 1) {
      if (!grid[row * cols + column]) continue;
      if (first < 0) first = column;
      last = column;
    }
    if (first < 0) continue;
    const z = minZ + ((row + 0.5) / rows) * depth;
    west.push([minX + ((first + 0.5) / cols) * width, z]);
    east.push([minX + ((last + 0.5) / cols) * width, z]);
  }
  return [...west, ...east.reverse()];
}

function nearParcel(ring: Ring, minX: number, maxX: number, minZ: number, maxZ: number) {
  return ring.some(([x, z]) => x >= minX && x <= maxX && z >= minZ && z <= maxZ);
}

function build(): Model {
  if (cached) return cached;
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") {
    throw new Error("The process page needs the selected assembly A07.");
  }
  const site = JSON.parse(readFileSync(path.join(process.cwd(), "data", "skill5", "herald-site.json"), "utf8")) as {
    site: { ring: Ring };
    water: { ring: Ring };
    roads: { path: Ring }[];
  };
  const parcel = site.site.ring;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of parcel) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const southCut = minZ + (maxZ - minZ) / 3;
  const kindOf = new Map(assembly.zones.map((zone) => [zone.id, asKind(zone.kind)]));
  const placed = assembly.occupancy.flatMap((record) => {
    const kind = kindOf.get(record.zoneId);
    if (!kind) return [];
    return [{
      id: record.occupancyId,
      x: record.transform.x,
      z: record.transform.z,
      kind,
      zoneId: record.zoneId,
      programId: record.programId,
      finishedClusterId: record.finishedClusterId,
      transform: record.transform,
    }];
  });
  const south = placed.filter((item) => item.z < southCut);
  const workspaceMeans = new Map<string, { sum: number; count: number }>();
  for (const item of south) {
    if (item.kind !== "workspace") continue;
    const current = workspaceMeans.get(item.zoneId) ?? { sum: 0, count: 0 };
    current.sum += item.z;
    current.count += 1;
    workspaceMeans.set(item.zoneId, current);
  }
  let southWorkspace = "";
  let southWorkspaceZ = Infinity;
  for (const [zoneId, stat] of workspaceMeans) {
    const mean = stat.sum / stat.count;
    if (mean < southWorkspaceZ) {
      southWorkspace = zoneId;
      southWorkspaceZ = mean;
    }
  }
  const focusIds = new Set(south.filter((item) => item.kind === "lobby" || item.zoneId === southWorkspace).map((item) => item.id));
  const counts = { clusters: placed.length, lobby: 0, gathering: 0, workspace: 0, south: south.length, focus: focusIds.size };
  for (const item of placed) counts[item.kind] += 1;
  const pad = 140;
  const roads = site.roads
    .map((road) => road.path)
    .filter((path) => nearParcel(path, minX - pad, maxX + pad, minZ - pad, maxZ + pad));
  const stored = voidRecord();
  const outline = stored?.voidMesh?.positions ? voidPlan(decodeFloats(stored.voidMesh.positions)) : [];
  const footprints = JSON.parse(readTextOrStatic(path.join(process.cwd(), "data", "interpretation", "lab", "building-footprints.json"), INTERPRETATION_STATIC_PREFIX)) as {
    clusters?: { id?: string; ring?: Ring }[];
  };
  const catalogue = JSON.parse(readTextOrStatic(path.join(process.cwd(), "data", "interpretation", "lab", "chunks.json"), INTERPRETATION_STATIC_PREFIX)) as {
    chunks?: { id?: string; clusterIds?: string[] }[];
  };
  const chunks = (catalogue.chunks ?? [])
    .filter((chunk) => typeof chunk.id === "string" && !/legacy/i.test(chunk.id))
    .slice(0, 3)
    .map((chunk) => ({
      id: chunk.id as string,
      clusterIds: (chunk.clusterIds ?? []).filter((id) => typeof id === "string"),
    }));
  cached = {
    counts,
    volumes: stored ? {
      voidCubicFeet: stored.voidCubicFeet ?? 0,
      occupiedCubicFeet: stored.occupiedCubicFeet ?? 0,
    } : null,
    site: parcel,
    water: site.water.ring,
    roads,
    voidOutline: outline,
    placements: placed.map((item) => ({
      id: item.id,
      x: item.x,
      z: item.z,
      kind: item.kind,
      south: item.z < southCut,
      focus: focusIds.has(item.id),
    })),
    focus: placed.filter((item) => focusIds.has(item.id)).map((item) => ({
      id: item.id,
      programId: item.programId,
      finishedClusterId: item.finishedClusterId,
      transform: item.transform,
    })),
    footprints: (footprints.clusters ?? []).flatMap((cluster) => (
      typeof cluster.id === "string" && Array.isArray(cluster.ring) && cluster.ring.length > 2
        ? [{ id: cluster.id, ring: cluster.ring }]
        : []
    )),
    chunks,
  };
  return cached;
}

export async function GET() {
  try {
    await warmInterpretationLab();
    return NextResponse.json(build(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The interpretation process could not be read.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
