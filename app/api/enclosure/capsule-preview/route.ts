import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import {
  DEFAULT_PRUNE_L_FT,
  DEFAULT_TERO_ITERS,
  DEFAULT_TERO_MU,
} from "@/lib/enclosure/centerline-consolidate";
import { buildCapsuleStages, type CapsuleBuildMode } from "@/lib/enclosure/capsule-stages";
import { R_MAX_FT, R_MIN_FT } from "@/lib/enclosure/network-sdf-mesh";
import { CRAWL_SDF_CONTRACT, DEFAULT_BRIDGE_R_FT, type CrawlField } from "@/lib/enclosure/crawl-sdf";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

const CACHE_DIR = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");

type Body = {
  bridgeR?: number;
  pruneL?: number;
  includeLongCorridor?: boolean;
  mu?: number;
  teroIters?: number;
  rMin?: number;
  rMax?: number;
  mode?: CapsuleBuildMode;
  tubes?: { radius: number; points: number[] }[];
  visitedClusterIds?: number[];
};

function unpackF32(b64: string) {
  const buf = Buffer.from(b64, "base64");
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

function unpackU16(b64: string) {
  const buf = Buffer.from(b64, "base64");
  return new Uint16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
}

function unpackU8(b64: string) {
  const buf = Buffer.from(b64, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function packF32(values: Float32Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

function packU32(values: Uint32Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
}

function loadCrawl(bridgeR: number, includeLongCorridor: boolean): { field: CrawlField; ms: number; cached: boolean } {
  const started = Date.now();
  const assembly = selectedClusterAssembly();
  const key = [
    assembly?.assemblyId ?? "none",
    assembly?.updatedAt ?? "0",
    assembly?.selectedNetworkId ?? "0",
    bridgeR.toFixed(2),
    includeLongCorridor ? "long" : "short",
  ].join("__").replace(/[^\w.-]+/g, "_");
  const file = path.join(CACHE_DIR, `crawl-field-v3-${key}.json`);
  if (!existsSync(file)) throw new Error(`Crawl field cache missing (${path.basename(file)}).`);
  const packed = JSON.parse(readFileSync(file, "utf8")) as {
    grid: CrawlField["grid"];
    dCrawl: string;
    dCluster: string;
    dVoid: string;
    clusterIds: string;
    corridorIds?: string | null;
    clusterLabels?: string[];
    bridgeR: number;
    corridorsBaked?: CrawlField["corridorsBaked"];
    corridorsSkipped?: CrawlField["corridorsSkipped"];
    includeLongCorridor?: boolean;
  };
  return {
    cached: true,
    ms: Date.now() - started,
    field: {
      contract: CRAWL_SDF_CONTRACT,
      grid: packed.grid,
      dCrawl: unpackF32(packed.dCrawl),
      dCluster: unpackF32(packed.dCluster),
      dVoid: unpackF32(packed.dVoid),
      dClosed: unpackF32(packed.dCrawl),
      clusterIds: unpackU16(packed.clusterIds),
      clusterLabels: packed.clusterLabels ?? [],
      bridgeR: packed.bridgeR,
      corridorIds: packed.corridorIds ? unpackU8(packed.corridorIds) : undefined,
      corridorsBaked: packed.corridorsBaked,
      corridorsSkipped: packed.corridorsSkipped,
      includeLongCorridor: packed.includeLongCorridor === true,
    },
  };
}

export async function POST(request: Request) {
  const started = Date.now();
  try {
    const body = await request.json() as Body;
    if (!body.tubes?.length) {
      return NextResponse.json({ error: "Capsule preview needs growth tubes." }, { status: 400 });
    }
    if (body.includeLongCorridor === true) {
      return NextResponse.json({ error: "Long-corridor island stays out of capsule preview for now." }, { status: 400 });
    }
    const bridgeR = Number.isFinite(body.bridgeR) ? Number(body.bridgeR) : DEFAULT_BRIDGE_R_FT;
    const pruneL = Number.isFinite(body.pruneL) ? Math.max(2, Math.min(40, Number(body.pruneL))) : DEFAULT_PRUNE_L_FT;
    const mu = Number.isFinite(body.mu) ? Number(body.mu) : DEFAULT_TERO_MU;
    const teroIters = Number.isFinite(body.teroIters) ? Math.max(4, Math.min(80, Number(body.teroIters))) : DEFAULT_TERO_ITERS;
    const rMin = Number.isFinite(body.rMin) ? Number(body.rMin) : R_MIN_FT;
    const rMax = Number.isFinite(body.rMax) ? Number(body.rMax) : R_MAX_FT;
    const mode: CapsuleBuildMode = body.mode === "final" ? "final" : "preview";
    const crawl = loadCrawl(bridgeR, false);
    const visited = body.visitedClusterIds ?? [];
    const report = buildCapsuleStages(body.tubes, crawl.field, visited, {
      pruneL,
      mu,
      teroIters,
      rMin,
      rMax,
      bridgeR,
      mode,
    });
    const stages = [
      { name: "crawl field", ms: crawl.ms, cached: crawl.cached },
      ...report.stages,
    ];
    const payload = {
      completed: true,
      mode,
      length: report.length,
      afterSkeleton: report.afterSkeleton,
      afterPrune: report.afterPrune,
      afterTero: report.afterTero,
      pruneL,
      mu,
      teroIters,
      rMin,
      rMax,
      removedEdges: report.afterPrune.removedEdges,
      edgeCount: report.graph.edges.length,
      nodeCount: report.graph.nodes.length,
      graphComponents: report.graphComponents,
      meshComponents: report.meshComponents,
      centerlineComponents: report.centerlineComponents,
      trailComponents: report.trailComponents,
      graphSource: report.graphSource,
      trailCellFt: report.trailCellFt,
      belowThreshold: report.afterTero.belowThreshold,
      graph: {
        nodes: report.graph.nodes.map((node) => [node.id, node.x, node.y, node.z]),
        edges: report.graph.edges.map((edge) => [edge.a, edge.b, edge.flux, edge.radius ?? 0]),
      },
      voxelSizeFt: report.voxelSizeFt,
      requestedVoxelSizeFt: report.requestedVoxelSizeFt,
      voxelCapped: report.voxelCapped,
      warning: report.warning,
      activeVoxels: report.activeVoxels,
      triangleCount: report.triangleCount,
      buildMs: report.meshBuildMs,
      totalMs: Date.now() - started,
      stages,
      reran: report.reran,
      note: mode === "preview"
        ? "Fast capsule preview: instanced Murray cylinders. Build final for the SDF mesh."
        : (report.warning ?? "Final SDF capsule mesh."),
    };
    try {
      mkdirSync(CACHE_DIR, { recursive: true });
      writeFileSync(path.join(CACHE_DIR, "capsule-preview-last.json"), JSON.stringify({
        ...payload,
        bridgeR,
        includeLongCorridor: false,
        tubeCount: body.tubes.length,
        at: new Date().toISOString(),
      }, null, 2));
    } catch {
      /** Last-build cache is diagnostic only. */
    }
    return NextResponse.json({
      ...payload,
      positions: report.mesh ? packF32(report.mesh.positions) : undefined,
      normals: report.mesh ? packF32(report.mesh.normals) : undefined,
      indices: report.mesh ? packU32(report.mesh.indices) : undefined,
    });
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : "Capsule preview failed.";
    if (message !== "aborted" && message !== "This operation was aborted") {
      try {
        mkdirSync(CACHE_DIR, { recursive: true });
        writeFileSync(path.join(CACHE_DIR, "capsule-preview-last.json"), JSON.stringify({
          completed: false,
          error: message,
          buildMs: Date.now() - started,
          at: new Date().toISOString(),
        }, null, 2));
      } catch {
        /** Last-build cache is diagnostic only. */
      }
    }
    return NextResponse.json({ error: message, completed: false, buildMs: Date.now() - started }, { status: 500 });
  }
}
