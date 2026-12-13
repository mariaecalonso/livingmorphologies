import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { buildCrawlField, DEFAULT_BRIDGE_R_FT } from "@/lib/enclosure/crawl-sdf";
import { loadEnclosureDisplayBodies } from "@/lib/enclosure/test-substrate";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const CACHE_DIR = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");
const CACHE_CONTRACT = "enclosure-crawl-field-v3";

function packF32(values: Float32Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

function packU16(values: Uint16Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

function packU8(values: Uint8Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

function cacheFile(key: string) {
  return path.join(CACHE_DIR, `crawl-field-v3-${key}.json`);
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const bridgeRaw = Number(url.searchParams.get("bridgeR") ?? DEFAULT_BRIDGE_R_FT);
    const bridgeR = Number.isFinite(bridgeRaw) ? Math.max(0.5, Math.min(24, bridgeRaw)) : DEFAULT_BRIDGE_R_FT;
    const includeLongCorridor = url.searchParams.get("longCorridor") === "1";
    const assembly = selectedClusterAssembly();
    const key = [
      assembly?.assemblyId ?? "none",
      assembly?.updatedAt ?? "0",
      assembly?.selectedNetworkId ?? "0",
      bridgeR.toFixed(2),
      includeLongCorridor ? "long" : "short",
    ].join("__").replace(/[^\w.-]+/g, "_");
    const file = cacheFile(key);
    if (existsSync(file)) {
      return NextResponse.json(JSON.parse(readFileSync(file, "utf8")));
    }
    const bodies = loadEnclosureDisplayBodies();
    if (!bodies.solids.length || !bodies.voidMesh) {
      return NextResponse.json({ error: "Cluster solids or void mesh missing for the crawl field." }, { status: 404 });
    }
    const notes: string[] = [];
    const field = buildCrawlField(
      bodies.solids.map((solid) => ({ positions: solid.positions, indices: solid.indices })),
      bodies.voidMesh,
      bridgeR,
      {
        cell: Math.max(3.25, Math.min(5, bridgeR / 1.6)),
        clusterLabels: bodies.clusterLabels,
        includeLongCorridor,
        log: (message) => notes.push(message),
      },
    );
    const payload = {
      contract: CACHE_CONTRACT,
      bridgeR: field.bridgeR,
      includeLongCorridor: field.includeLongCorridor === true,
      notes,
      grid: field.grid,
      clusterLabels: field.clusterLabels,
      corridorsBaked: field.corridorsBaked ?? [],
      corridorsSkipped: field.corridorsSkipped ?? [],
      dCrawl: packF32(field.dCrawl),
      dCluster: packF32(field.dCluster),
      dVoid: packF32(field.dVoid),
      clusterIds: packU16(field.clusterIds),
      corridorIds: field.corridorIds ? packU8(field.corridorIds) : null,
    };
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify(payload));
    return NextResponse.json(payload);
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : "Crawl field could not be built.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
