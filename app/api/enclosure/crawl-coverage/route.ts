import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { DEFAULT_BRIDGE_R_FT } from "@/lib/enclosure/crawl-sdf";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DIR = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");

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
    const file = path.join(CACHE_DIR, `crawl-coverage-audit-v1-${key}.json`);
    if (!existsSync(file)) {
      return NextResponse.json(
        { error: "Coverage audit cache missing. Run scripts/diagnose-crawl-coverage.ts first." },
        { status: 404 },
      );
    }
    return NextResponse.json(JSON.parse(readFileSync(file, "utf8")));
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : "Coverage audit could not be loaded.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
