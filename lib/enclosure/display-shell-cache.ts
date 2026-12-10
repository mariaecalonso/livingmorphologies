/**
 * Browser cache for the display enclosure.
 * Base = pre-polish shell (skips growth on warm loads).
 * Polished = finished result after smoothing (written for reference; each
 * generation still re-runs the smoothing step from base).
 */
import type { PorousEnvelope } from "./porous-envelope";

const DB_NAME = "lm-enclosure-display";
const STORE = "shells";
const DB_VERSION = 1;

export type CachedDisplayShell = {
  buildId: string;
  polishId: string;
  kind: "base" | "polished";
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  pore: Float32Array;
  rim: Float32Array;
  span: Float32Array;
  faceVerts: Int32Array;
  vertexCount: number;
  baseCount: number;
  basis: Int32Array;
  basePore: Float32Array;
  faceCount: number;
  veilAudit: PorousEnvelope["veilAudit"];
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("indexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
  });
}

function cacheKey(buildId: string, polishId: string, kind: "base" | "polished") {
  return kind === "base" ? `base:${buildId}` : `polished:${buildId}:${polishId}`;
}

function pack(shell: CachedDisplayShell) {
  return {
    buildId: shell.buildId,
    polishId: shell.polishId,
    kind: shell.kind,
    positions: shell.positions.buffer.slice(
      shell.positions.byteOffset,
      shell.positions.byteOffset + shell.positions.byteLength,
    ),
    normals: shell.normals.buffer.slice(shell.normals.byteOffset, shell.normals.byteOffset + shell.normals.byteLength),
    indices: shell.indices.buffer.slice(shell.indices.byteOffset, shell.indices.byteOffset + shell.indices.byteLength),
    pore: shell.pore.buffer.slice(shell.pore.byteOffset, shell.pore.byteOffset + shell.pore.byteLength),
    rim: shell.rim.buffer.slice(shell.rim.byteOffset, shell.rim.byteOffset + shell.rim.byteLength),
    span: shell.span.buffer.slice(shell.span.byteOffset, shell.span.byteOffset + shell.span.byteLength),
    faceVerts: shell.faceVerts.buffer.slice(
      shell.faceVerts.byteOffset,
      shell.faceVerts.byteOffset + shell.faceVerts.byteLength,
    ),
    vertexCount: shell.vertexCount,
    baseCount: shell.baseCount,
    basis: shell.basis.buffer.slice(shell.basis.byteOffset, shell.basis.byteOffset + shell.basis.byteLength),
    basePore: shell.basePore.buffer.slice(
      shell.basePore.byteOffset,
      shell.basePore.byteOffset + shell.basePore.byteLength,
    ),
    faceCount: shell.faceCount,
    veilAudit: shell.veilAudit,
  };
}

function unpack(raw: ReturnType<typeof pack>): CachedDisplayShell {
  return {
    buildId: raw.buildId,
    polishId: raw.polishId,
    kind: raw.kind,
    positions: new Float32Array(raw.positions as ArrayBuffer),
    normals: new Float32Array(raw.normals as ArrayBuffer),
    indices: new Uint32Array(raw.indices as ArrayBuffer),
    pore: new Float32Array(raw.pore as ArrayBuffer),
    rim: new Float32Array(raw.rim as ArrayBuffer),
    span: new Float32Array(raw.span as ArrayBuffer),
    faceVerts: new Int32Array(raw.faceVerts as ArrayBuffer),
    vertexCount: raw.vertexCount,
    baseCount: raw.baseCount,
    basis: new Int32Array(raw.basis as ArrayBuffer),
    basePore: new Float32Array(raw.basePore as ArrayBuffer),
    faceCount: raw.faceCount,
    veilAudit: raw.veilAudit,
  };
}

async function idbGet(key: string): Promise<CachedDisplayShell | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => {
        const value = req.result;
        resolve(value ? unpack(value) : null);
      };
      req.onerror = () => reject(req.error ?? new Error("indexedDB get failed"));
    });
  } catch {
    return null;
  }
}

async function idbSet(key: string, shell: CachedDisplayShell): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(pack(shell), key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("indexedDB put failed"));
    });
  } catch {
    /* cache is best-effort */
  }
}

/** In-tab mirror so HMR / same-session edits hit without waiting on IndexedDB. */
const memory = (() => {
  const g = globalThis as typeof globalThis & {
    __lmDisplayShellCache?: Map<string, CachedDisplayShell>;
  };
  if (!g.__lmDisplayShellCache) g.__lmDisplayShellCache = new Map();
  return g.__lmDisplayShellCache;
})();

/** Sync memory hit — use before setState so auto-play cannot race IndexedDB. */
export function peekDisplayShellCache(
  buildId: string,
  polishId: string,
  kind: "base" | "polished",
): CachedDisplayShell | null {
  const key = cacheKey(buildId, polishId, kind);
  const warm = memory.get(key);
  if (warm) return cloneShell(warm);
  return null;
}

export async function readDisplayShellCache(
  buildId: string,
  polishId: string,
  kind: "base" | "polished",
): Promise<CachedDisplayShell | null> {
  const warm = peekDisplayShellCache(buildId, polishId, kind);
  if (warm) return warm;
  const key = cacheKey(buildId, polishId, kind);
  const stored = await idbGet(key);
  if (stored) {
    memory.set(key, stored);
    return cloneShell(stored);
  }
  return null;
}

export async function hasWarmDisplayShell(buildId: string, polishId: string) {
  if (peekDisplayShellCache(buildId, polishId, "polished")) return true;
  if (peekDisplayShellCache(buildId, polishId, "base")) return true;
  if (await readDisplayShellCache(buildId, polishId, "polished")) return true;
  if (await readDisplayShellCache(buildId, polishId, "base")) return true;
  return false;
}

export async function writeDisplayShellCache(shell: CachedDisplayShell): Promise<void> {
  const key = cacheKey(shell.buildId, shell.polishId, shell.kind);
  const copy = cloneShell(shell);
  memory.set(key, copy);
  await idbSet(key, copy);
}

/** Drop in-tab + IndexedDB display shells (use after pore/base corruption). */
export async function clearDisplayShellCache(): Promise<void> {
  memory.clear();
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("indexedDB clear failed"));
    });
  } catch {
    /* best-effort */
  }
}

export function envelopeFromCache(cached: CachedDisplayShell): PorousEnvelope {
  const faceCount = cached.faceCount;
  const vertexCount = cached.baseCount;
  return {
    positions: new Float32Array(cached.positions),
    normals: new Float32Array(cached.normals),
    indices: new Uint32Array(cached.indices),
    /** Display pore may be fully capped; basePore stays open for pocket tubes. */
    pore: new Float32Array(cached.pore),
    span: new Float32Array(cached.span),
    rim: new Float32Array(cached.rim),
    faceVerts: new Int32Array(cached.faceVerts),
    vertexCount: cached.vertexCount,
    baseCount: cached.baseCount,
    basis: new Int32Array(cached.basis),
    basePore: new Float32Array(cached.basePore),
    shown: new Float32Array(faceCount).fill(1),
    shownAt: new Int32Array(faceCount).fill(0),
    scratchCover: new Float32Array(vertexCount),
    scratchWeight: new Float32Array(vertexCount),
    scratchShown: new Float32Array(faceCount),
    scratchAge: new Float32Array(vertexCount),
    veilAudit: cached.veilAudit,
  };
}

export function cacheFromEnvelope(
  env: PorousEnvelope,
  buildId: string,
  polishId: string,
  kind: "base" | "polished",
): CachedDisplayShell {
  return {
    buildId,
    polishId,
    kind,
    positions: new Float32Array(env.positions),
    normals: new Float32Array(env.normals),
    indices: new Uint32Array(env.indices),
    pore: new Float32Array(env.pore),
    rim: new Float32Array(env.rim),
    span: new Float32Array(env.span),
    faceVerts: new Int32Array(env.faceVerts),
    vertexCount: env.vertexCount,
    baseCount: env.baseCount,
    basis: new Int32Array(env.basis),
    basePore: new Float32Array(env.basePore),
    faceCount: env.shown.length,
    veilAudit: env.veilAudit,
  };
}

function cloneShell(shell: CachedDisplayShell): CachedDisplayShell {
  return {
    ...shell,
    positions: new Float32Array(shell.positions),
    normals: new Float32Array(shell.normals),
    indices: new Uint32Array(shell.indices),
    pore: new Float32Array(shell.pore),
    rim: new Float32Array(shell.rim),
    span: new Float32Array(shell.span),
    faceVerts: new Int32Array(shell.faceVerts),
    basis: new Int32Array(shell.basis),
    basePore: new Float32Array(shell.basePore),
  };
}
