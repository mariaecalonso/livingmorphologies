import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { NextResponse } from "next/server";
import { packSubstrate } from "@/lib/enclosure/codec";
import { resolveEnclosureSubstrate } from "@/lib/enclosure/test-substrate";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { ensureEnclosureCacheDir } from "@/lib/enclosure/cache-write";
import { warmEnclosureDisplayMeshes } from "@/lib/interpretation/lab/warm-production";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const CACHE_DIR = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");
const SUBSTRATE_CACHE_FILE = path.join(CACHE_DIR, "substrate-packed-v1.json.gz");
const SUBSTRATE_CACHE_KEY_FILE = path.join(CACHE_DIR, "substrate-packed-v1.key");

type MemoryCache = { key: string; gzip: Buffer; etag: string };
const globalCache = globalThis as typeof globalThis & { __enclosureSubstrateCache?: MemoryCache | null };

function cacheKey() {
  const assembly = selectedClusterAssembly();
  if (!assembly) return null;
  return [assembly.assemblyId, assembly.updatedAt, assembly.selectedNetworkId, String(assembly.occupancy.length), "enclosure-test-v1"].join("|");
}

function etagFor(key: string) {
  return `"${Buffer.from(key).toString("base64url")}"`;
}

function cacheHeaders(etag: string, gzipped: boolean) {
  return {
    ETag: etag,
    "Cache-Control": "private, max-age=86400, stale-while-revalidate=604800",
    "Content-Type": "application/json; charset=utf-8",
    ...(gzipped ? { "Content-Encoding": "gzip", Vary: "Accept-Encoding" } : {}),
  };
}

function gzipResponse(gzip: Buffer, etag: string) {
  return new NextResponse(new Uint8Array(gzip), { status: 200, headers: cacheHeaders(etag, true) });
}

function writeCache(key: string, gzip: Buffer) {
  const etag = etagFor(key);
  globalCache.__enclosureSubstrateCache = { key, gzip, etag };
  if (!ensureEnclosureCacheDir(CACHE_DIR)) return;
  try {
    const temp = `${SUBSTRATE_CACHE_FILE}.${process.pid}.tmp`;
    writeFileSync(temp, gzip);
    renameSync(temp, SUBSTRATE_CACHE_FILE);
    writeFileSync(SUBSTRATE_CACHE_KEY_FILE, key, "utf8");
  } catch {
    /* Memory cache already holds the substrate payload. */
  }
}

function readCache(key: string): MemoryCache | null {
  const warm = globalCache.__enclosureSubstrateCache;
  if (warm?.key === key && Buffer.isBuffer(warm.gzip) && warm.gzip.length > 2) return warm;
  if (!existsSync(SUBSTRATE_CACHE_FILE) || !existsSync(SUBSTRATE_CACHE_KEY_FILE)) return null;
  try {
    const cachedKey = readFileSync(SUBSTRATE_CACHE_KEY_FILE, "utf8");
    if (cachedKey !== key) return null;
    const gzip = readFileSync(SUBSTRATE_CACHE_FILE);
    if (gzip.length < 2) return null;
    const next = { key, gzip, etag: etagFor(key) };
    globalCache.__enclosureSubstrateCache = next;
    return next;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  try {
    await warmEnclosureDisplayMeshes();
    const key = cacheKey();
    const etag = key ? etagFor(key) : null;
    if (key && etag && request.headers.get("if-none-match") === etag) {
      return new NextResponse(null, { status: 304, headers: cacheHeaders(etag, false) });
    }
    if (key && etag) {
      const cached = readCache(key);
      if (cached) return gzipResponse(cached.gzip, cached.etag);
    }
    const substrate = resolveEnclosureSubstrate();
    const packed = packSubstrate(substrate);
    const gzip = gzipSync(Buffer.from(JSON.stringify(packed), "utf8"));
    if (key && etag) writeCache(key, gzip);
    if (etag) return gzipResponse(gzip, etag);
    return gzipResponse(gzip, etagFor("none"));
  } catch (error) {
    const message = error instanceof Error ? error.message : "The enclosure substrate could not be built.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

queueMicrotask(() => {
  try {
    const key = cacheKey();
    if (key) readCache(key);
  } catch {
    /* Assembly may be unavailable during build. */
  }
});
