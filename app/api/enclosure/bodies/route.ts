import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { NextResponse } from "next/server";
import { programColorBuffers } from "@/lib/enclosure/program-zoning-source";
import { loadEnclosureDisplayBodies } from "@/lib/enclosure/test-substrate";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { ensureEnclosureCacheDir } from "@/lib/enclosure/cache-write";
import { warmEnclosureDisplayMeshes } from "@/lib/interpretation/lab/warm-production";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Match the last visually successful Enclosure display weld — keep cluster form readable. */
const SOLID_DISPLAY_CELL_FT = 1.5;
const CACHE_DIR = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");
/** Gzipped pre-stringified payload — warm hits stream the file without re-stringify. */
const DISPLAY_CACHE_FILE = path.join(CACHE_DIR, "display-bodies-v13-fidelity.json.gz");
const DISPLAY_CACHE_KEY_FILE = path.join(CACHE_DIR, "display-bodies-v13-fidelity.key");
const VOID_CACHE_FILE = path.join(CACHE_DIR, "display-bodies-v13-fidelity-void.json.gz");
const VOID_CACHE_KEY_FILE = path.join(CACHE_DIR, "display-bodies-v13-fidelity-void.key");

type PackedDisplayMesh = {
  positions: string;
  indices: string;
  programColor: string | null;
  occupancyId: string | null;
  zoneId: string | null;
  zoneName: string | null;
  zoneKind: string | null;
};

type DisplayBodiesPayload = {
  solids: PackedDisplayMesh[];
  voidMesh: { positions: string; indices: string } | null;
};

type MemoryCache = { key: string; gzip: Buffer; etag: string };
const globalCache = globalThis as typeof globalThis & { __enclosureDisplayBodiesCache?: MemoryCache | null };
function memoryCache() {
  return globalCache.__enclosureDisplayBodiesCache ?? null;
}
function setMemoryCache(next: MemoryCache | null) {
  globalCache.__enclosureDisplayBodiesCache = next;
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

/** Display weld. The placed meshes stay on disk; this only lightens the inspection drawing. */
function displaySolid(positions: Float32Array, indices: Uint32Array, colors?: Float32Array) {
  const map = new Map<string, number>();
  const remap = new Int32Array(positions.length / 3);
  const coords: number[] = [];
  const colorOut: number[] = [];
  const cell = SOLID_DISPLAY_CELL_FT;
  for (let index = 0; index < positions.length; index += 3) {
    const key = `${Math.round(positions[index] / cell)}:${Math.round(positions[index + 1] / cell)}:${Math.round(positions[index + 2] / cell)}`;
    let id = map.get(key);
    if (id == null) {
      id = coords.length / 3;
      coords.push(positions[index], positions[index + 1], positions[index + 2]);
      if (colors && colors.length === positions.length) colorOut.push(colors[index], colors[index + 1], colors[index + 2]);
      map.set(key, id);
    }
    remap[index / 3] = id;
  }
  const seen = new Set<string>();
  const triangles: number[] = [];
  for (let index = 0; index < indices.length; index += 3) {
    const a = remap[indices[index]];
    const b = remap[indices[index + 1]];
    const c = remap[indices[index + 2]];
    if (a === b || b === c || c === a) continue;
    const key = a < b && b < c ? `${a}:${b}:${c}` : [a, b, c].sort((left, right) => left - right).join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    triangles.push(a, b, c);
  }
  return {
    positions: Float32Array.from(coords),
    indices: Uint32Array.from(triangles),
    colors: colorOut.length === coords.length ? Float32Array.from(colorOut) : null,
  };
}

function packMesh(positions: Float32Array, indices: Uint32Array) {
  return {
    positions: Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).toString("base64"),
    indices: Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).toString("base64"),
  };
}

function displayCacheKey() {
  const assembly = selectedClusterAssembly();
  if (!assembly) return null;
  return [
    assembly.assemblyId,
    assembly.updatedAt,
    assembly.selectedNetworkId,
    assembly.occupancy.length,
    SOLID_DISPLAY_CELL_FT,
    "display-bodies-v13-fidelity",
  ].join("|");
}

type MemoryVoidCache = { key: string; gzip: Buffer; etag: string };
const globalVoid = globalThis as typeof globalThis & { __enclosureDisplayVoidCache?: MemoryVoidCache | null };
function voidMemoryCache() {
  return globalVoid.__enclosureDisplayVoidCache ?? null;
}
function setVoidMemoryCache(next: MemoryVoidCache | null) {
  globalVoid.__enclosureDisplayVoidCache = next;
}

function writeDisplayCache(key: string, gzip: Buffer, voidGzip: Buffer) {
  const etag = etagFor(key);
  setMemoryCache({ key, gzip, etag });
  setVoidMemoryCache({ key, gzip: voidGzip, etag: etagFor(`${key}|void`) });
  if (!ensureEnclosureCacheDir(CACHE_DIR)) return;
  try {
    const temp = `${DISPLAY_CACHE_FILE}.${process.pid}.tmp`;
    writeFileSync(temp, gzip);
    renameSync(temp, DISPLAY_CACHE_FILE);
    writeFileSync(DISPLAY_CACHE_KEY_FILE, key, "utf8");
    const voidTemp = `${VOID_CACHE_FILE}.${process.pid}.tmp`;
    writeFileSync(voidTemp, voidGzip);
    renameSync(voidTemp, VOID_CACHE_FILE);
    writeFileSync(VOID_CACHE_KEY_FILE, key, "utf8");
  } catch {
    /* Memory cache already holds the display payload. */
  }
}

function readDisplayCache(key: string): MemoryCache | null {
  const warm = memoryCache();
  if (warm?.key === key && Buffer.isBuffer(warm.gzip) && warm.gzip.length > 2) return warm;
  if (!existsSync(DISPLAY_CACHE_FILE) || !existsSync(DISPLAY_CACHE_KEY_FILE)) return null;
  try {
    const cachedKey = readFileSync(DISPLAY_CACHE_KEY_FILE, "utf8");
    if (cachedKey !== key) return null;
    const gzip = readFileSync(DISPLAY_CACHE_FILE);
    if (gzip.length < 2) return null;
    const next = { key, gzip, etag: etagFor(key) };
    setMemoryCache(next);
    return next;
  } catch {
    return null;
  }
}

function readVoidCache(key: string): MemoryVoidCache | null {
  const warm = voidMemoryCache();
  if (warm?.key === key && Buffer.isBuffer(warm.gzip) && warm.gzip.length > 2) return warm;
  if (!existsSync(VOID_CACHE_FILE) || !existsSync(VOID_CACHE_KEY_FILE)) return null;
  try {
    const cachedKey = readFileSync(VOID_CACHE_KEY_FILE, "utf8");
    if (cachedKey !== key) return null;
    const gzip = readFileSync(VOID_CACHE_FILE);
    if (gzip.length < 2) return null;
    const next = { key, gzip, etag: etagFor(`${key}|void`) };
    setVoidMemoryCache(next);
    return next;
  } catch {
    return null;
  }
}

function packVoidMesh(voidMesh: { positions: Float32Array; indices: Uint32Array } | null) {
  if (!voidMesh) return null;
  /** Void keeps full source triangles — same as the last successful Enclosure display. */
  return packMesh(voidMesh.positions, voidMesh.indices);
}

function buildVoidOnlyPayload(): DisplayBodiesPayload {
  const bodies = loadEnclosureDisplayBodies();
  return { solids: [], voidMesh: packVoidMesh(bodies.voidMesh) };
}

function buildDisplayBodies(): DisplayBodiesPayload {
  const bodies = loadEnclosureDisplayBodies();
  const volumes = programColorBuffers();
  return {
    solids: bodies.solids.map((solid, index) => {
      const label = volumes.labels[index];
      /** Skip programColor buffers — white solids are enough for Enclosure inspection and cut payload hard. */
      const display = displaySolid(solid.positions, solid.indices);
      return {
        ...packMesh(display.positions, display.indices),
        programColor: null,
        occupancyId: label?.occupancyId ?? null,
        zoneId: label?.zoneId ?? null,
        zoneName: label?.name ?? null,
        zoneKind: label?.kind ?? null,
      };
    }),
    voidMesh: packVoidMesh(bodies.voidMesh),
  };
}

function packCaches(payload: DisplayBodiesPayload) {
  const gzip = gzipSync(Buffer.from(JSON.stringify(payload), "utf8"));
  const voidGzip = gzipSync(Buffer.from(JSON.stringify({ solids: [], voidMesh: payload.voidMesh }), "utf8"));
  return { gzip, voidGzip };
}

function writeVoidCache(key: string, voidGzip: Buffer) {
  const etag = etagFor(`${key}|void`);
  setVoidMemoryCache({ key, gzip: voidGzip, etag });
  if (!ensureEnclosureCacheDir(CACHE_DIR)) return;
  try {
    const voidTemp = `${VOID_CACHE_FILE}.${process.pid}.tmp`;
    writeFileSync(voidTemp, voidGzip);
    renameSync(voidTemp, VOID_CACHE_FILE);
    writeFileSync(VOID_CACHE_KEY_FILE, key, "utf8");
  } catch {
    /* Memory cache already holds the void payload. */
  }
}

export async function GET(request: Request) {
  try {
    await warmEnclosureDisplayMeshes();
    const url = new URL(request.url);
    const voidOnly = url.searchParams.get("part") === "void";
    const key = displayCacheKey();
    if (!key) {
      if (voidOnly) {
        const voidGzip = gzipSync(Buffer.from(JSON.stringify(buildVoidOnlyPayload()), "utf8"));
        return gzipResponse(voidGzip, etagFor("none|void"));
      }
      const payload = buildDisplayBodies();
      const packed = packCaches(payload);
      return gzipResponse(packed.gzip, etagFor("none"));
    }
    const etag = voidOnly ? etagFor(`${key}|void`) : etagFor(key);
    if (request.headers.get("if-none-match") === etag) {
      return new NextResponse(null, { status: 304, headers: cacheHeaders(etag, false) });
    }
    if (voidOnly) {
      const cachedVoid = readVoidCache(key);
      if (cachedVoid) return gzipResponse(cachedVoid.gzip, cachedVoid.etag);
      const voidGzip = gzipSync(Buffer.from(JSON.stringify(buildVoidOnlyPayload()), "utf8"));
      writeVoidCache(key, voidGzip);
      /** Finish the full solid payload in the background so the next full fetch is warm. */
      queueMicrotask(() => {
        try {
          if (readDisplayCache(key)) return;
          const payload = buildDisplayBodies();
          const packed = packCaches(payload);
          writeDisplayCache(key, packed.gzip, packed.voidGzip);
        } catch {
          /* Background warm only. */
        }
      });
      return gzipResponse(voidGzip, etag);
    }
    const cached = readDisplayCache(key);
    if (cached) return gzipResponse(cached.gzip, cached.etag);
    const payload = buildDisplayBodies();
    const packed = packCaches(payload);
    writeDisplayCache(key, packed.gzip, packed.voidGzip);
    return gzipResponse(packed.gzip, etag);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The enclosure display bodies could not be loaded.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

queueMicrotask(() => {
  try {
    const key = displayCacheKey();
    if (key) readDisplayCache(key);
  } catch {
    /* Assembly may be unavailable during build. */
  }
});
