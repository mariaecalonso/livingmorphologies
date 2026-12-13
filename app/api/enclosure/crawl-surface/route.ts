import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { buildCrawlSurfaceFromBodies, DEFAULT_BRIDGE_R_FT } from "@/lib/enclosure/crawl-sdf";
import { loadEnclosureDisplayBodies } from "@/lib/enclosure/test-substrate";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const CACHE_DIR = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");

function packF32(values: Float32Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

function packU32(values: Uint32Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

function cachePath(key: string) {
  return path.join(CACHE_DIR, `crawl-surface-v2-${key}.json`);
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const bridgeRaw = Number(url.searchParams.get("bridgeR") ?? DEFAULT_BRIDGE_R_FT);
    const bridgeR = Number.isFinite(bridgeRaw) ? Math.max(0.5, Math.min(24, bridgeRaw)) : DEFAULT_BRIDGE_R_FT;
    const assembly = selectedClusterAssembly();
    const key = [
      assembly?.assemblyId ?? "none",
      assembly?.updatedAt ?? "0",
      assembly?.selectedNetworkId ?? "0",
      bridgeR.toFixed(2),
    ].join("__").replace(/[^\w.-]+/g, "_");
    const file = cachePath(key);
    if (existsSync(file)) {
      return NextResponse.json(JSON.parse(readFileSync(file, "utf8")));
    }
    const bodies = loadEnclosureDisplayBodies();
    if (!bodies.solids.length) {
      return NextResponse.json({ error: "No cluster solids are available for the crawl surface." }, { status: 404 });
    }
    if (!bodies.voidMesh) {
      return NextResponse.json({ error: "Habitable void mesh is missing for the crawl surface." }, { status: 404 });
    }
    const notes: string[] = [];
    const mesh = buildCrawlSurfaceFromBodies(
      bodies.solids.map((solid) => ({ positions: solid.positions, indices: solid.indices })),
      bodies.voidMesh,
      bridgeR,
      (message) => notes.push(message),
    );
    const payload = {
      contract: "enclosure-crawl-surface-v1",
      bridgeR: mesh.bridgeR,
      cell: mesh.cell,
      voxelCount: mesh.voxelCount,
      triangleCount: mesh.indices.length / 3,
      notes,
      positions: packF32(mesh.positions),
      normals: packF32(mesh.normals),
      indices: packU32(mesh.indices),
    };
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify(payload));
    return NextResponse.json(payload);
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : "Crawl surface could not be built.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
