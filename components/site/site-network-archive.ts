import { readArchitecturalRecord } from "@/lib/skill5/architectural-strategy";
import { missingPublishedIterations, publishedZoning, readStrategyCatalog, serializeArchiveIteration } from "@/lib/skill5/strategy-archive";
import { readNetworkNode, type NetworkIteration, type NetworkNode } from "./site-network";

const DB_NAME = "living-morphologies";
const STORE = "site-network-iterations";

type StoredIteration = Omit<NetworkIteration, "trails"> & {
  trails: ArrayBuffer;
};

function openArchive() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function asNodes(value: unknown): NetworkNode[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const node = readNetworkNode(item);
    return node ? [node] : [];
  });
}

function readTrails(value: unknown, inkSize: number): Float32Array | null {
  const count = inkSize * inkSize;
  if (value instanceof Float32Array && value.length === count) return new Float32Array(value);
  if (value instanceof ArrayBuffer && value.byteLength === count * 4) return new Float32Array(value);
  return null;
}

function readIteration(value: unknown): NetworkIteration | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<StoredIteration>;
  if (typeof record.id !== "string" || typeof record.seed !== "number" || typeof record.inkSize !== "number") return null;
  if (typeof record.cellFeet !== "number" || !Number.isFinite(record.cellFeet) || record.cellFeet <= 0) return null;
  const branches = readBranches(record.branches);
  // Strategy display uses branches. Skip decoding 640² trail buffers when branches are present.
  const trails = branches && branches.length > 0
    ? new Float32Array(0)
    : readTrails(record.trails, record.inkSize);
  if (!trails && !(branches && branches.length > 0)) return null;
  return {
    id: record.id,
    index: typeof record.index === "number" ? record.index : 0,
    seed: record.seed,
    nodes: asNodes(record.nodes),
    step: typeof record.step === "number" ? record.step : 0,
    settled: Boolean(record.settled),
    reached: typeof record.reached === "number" ? record.reached : 0,
    total: typeof record.total === "number" ? record.total : 0,
    reachedIds: Array.isArray(record.reachedIds) ? record.reachedIds.filter((item) => typeof item === "string") : [],
    connectedIds: Array.isArray(record.connectedIds) ? record.connectedIds.filter((item) => typeof item === "string") : [],
    note: typeof record.note === "string" ? record.note : null,
    trails: trails ?? new Float32Array(0),
    inkSize: record.inkSize,
    traversable: typeof record.traversable === "number" && Number.isFinite(record.traversable) ? record.traversable : undefined,
    cellFeet: record.cellFeet,
    generator: record.generator === "flow" || record.generator === "agents" ? record.generator : undefined,
    branches,
    layoutId: typeof record.layoutId === "string" ? record.layoutId : undefined,
    layoutTitle: typeof record.layoutTitle === "string" ? record.layoutTitle : undefined,
    layoutFamily: record.layoutFamily === "waterfront" || record.layoutFamily === "internal" || record.layoutFamily === "road-buffered" || record.layoutFamily === "sketch" || record.layoutFamily === "strategy" ? record.layoutFamily : undefined,
    architectureRecord: readArchitecturalRecord(record.architectureRecord),
    spacingFeet: typeof record.spacingFeet === "number" && Number.isFinite(record.spacingFeet) ? record.spacingFeet : undefined,
    windFromDegrees: typeof record.windFromDegrees === "number" && Number.isFinite(record.windFromDegrees) ? record.windFromDegrees : record.windFromDegrees === null ? null : undefined,
  };
}

function readBranches(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  const branches: NonNullable<NetworkIteration["branches"]> = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const edge = item as { x0?: unknown; z0?: unknown; x1?: unknown; z1?: unknown; conductivity?: unknown };
    const x0 = Number(edge.x0);
    const z0 = Number(edge.z0);
    const x1 = Number(edge.x1);
    const z1 = Number(edge.z1);
    const conductivity = Number(edge.conductivity);
    if (![x0, z0, x1, z1, conductivity].every(Number.isFinite)) continue;
    branches.push({ x0, z0, x1, z1, conductivity });
  }
  return branches.length > 0 ? branches : undefined;
}

let strategyArchiveInstall: Promise<{ massingNetworkId: string | null; zoningShortlist: string[] } | null> | null = null;

/**
 * Pull published strategy iterations into IndexedDB.
 * Concurrent callers share one in-flight fetch; each new mount re-checks for missing ids
 * so batch publishes show up in the Networks pane without a stuck cache.
 */
export async function installPublishedStrategy() {
  if (strategyArchiveInstall) return strategyArchiveInstall;
  strategyArchiveInstall = (async () => {
    const response = await fetch("/api/site/strategy-archive", { cache: "no-store" });
    if (!response.ok) return null;
    const body = await response.json() as unknown;
    const zoning = publishedZoning(body);
    if (!zoning) return null;
    const local = await loadNetworkIterations();
    const publishedIds = new Set(
      Array.isArray((body as { iterations?: unknown }).iterations)
        ? (body as { iterations: unknown[] }).iterations.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const id = (item as { id?: unknown }).id;
          return typeof id === "string" ? [id] : [];
        })
        : [],
    );
    // Drop published batch copies that were removed from the archive (keep local live captures).
    for (const iteration of local) {
      if (!iteration.id.startsWith("batch-")) continue;
      if (publishedIds.size > 0 && !publishedIds.has(iteration.id)) {
        await deleteNetworkIteration(iteration.id);
      }
    }
    const remaining = await loadNetworkIterations();
    const missing = missingPublishedIterations(body, new Set(remaining.map((item) => item.id)));
    for (const iteration of missing) await saveNetworkIteration(iteration);
    return zoning;
  })()
    .catch(() => null)
    .finally(() => {
      strategyArchiveInstall = null;
    });
  return strategyArchiveInstall;
}

export const SELECTED_SITE_NETWORK_EVENT = "living-morphologies.selected-site-network";

export function announceSelectedSiteNetwork(massingNetworkId: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(SELECTED_SITE_NETWORK_EVENT, { detail: { massingNetworkId } }));
}

/** Persist the production selection to the published archive. Preview and historical view must not call this. */
export async function persistDesignerZoning(regions: unknown) {
  try {
    const response = await fetch("/api/site/designer-zoning", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ regions }),
    });
    if (!response.ok) return false;
    return true;
  } catch {
    return false;
  }
}

export async function loadDesignerZoning() {
  try {
    const response = await fetch("/api/site/designer-zoning", { cache: "no-store" });
    if (!response.ok) return [];
    const body = await response.json() as { regions?: unknown };
    return Array.isArray(body.regions) ? body.regions : [];
  } catch {
    return [];
  }
}

export async function persistPublishedSelection(massingNetworkId: string, iteration?: NetworkIteration) {
  try {
    const response = await fetch("/api/site/selected-network", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        massingNetworkId,
        iteration: iteration ? serializeArchiveIteration(iteration) : undefined,
      }),
    });
    const body = await response.json() as { massingNetworkId?: unknown; error?: unknown };
    if (!response.ok || typeof body.massingNetworkId !== "string") {
      return { ok: false as const, error: typeof body.error === "string" ? body.error : "The published Site Strategy selection could not be saved." };
    }
    announceSelectedSiteNetwork(body.massingNetworkId);
    return { ok: true as const, massingNetworkId: body.massingNetworkId };
  } catch {
    return { ok: false as const, error: "The published Site Strategy selection could not be saved." };
  }
}

export async function loadStrategyCatalog(): Promise<NetworkIteration[]> {
  try {
    const response = await fetch("/api/site/strategy-catalog", { cache: "no-store" });
    if (!response.ok) return [];
    const body = await response.json() as unknown;
    return readStrategyCatalog(body).sort((a, b) => b.index - a.index);
  } catch {
    return [];
  }
}

let iterationMemory: NetworkIteration[] | null = null;

/** Last archive read in this page. Zoning can frame the network before IndexedDB answers again. */
export function peekNetworkIterations() {
  return iterationMemory;
}

export async function loadNetworkIterations(): Promise<NetworkIteration[]> {
  if (typeof indexedDB === "undefined") return iterationMemory ?? [];
  const db = await openArchive();
  try {
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
      request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
      request.onerror = () => reject(request.error);
    });
    const iterations = rows
      .map((row) => readIteration(row))
      .filter((row): row is NetworkIteration => row !== null)
      .sort((a, b) => a.index - b.index);
    iterationMemory = iterations;
    return iterations;
  } finally {
    db.close();
  }
}

export async function saveNetworkIteration(iteration: NetworkIteration) {
  if (typeof indexedDB === "undefined") return;
  const db = await openArchive();
  try {
    const hasBranches = (iteration.branches?.length ?? 0) > 0;
    const stored: StoredIteration = {
      ...iteration,
      nodes: iteration.nodes.map((node) => ({ ...node })),
      reachedIds: [...iteration.reachedIds],
      connectedIds: [...iteration.connectedIds],
      // Prefer branches; avoid writing multi-MB empty trail rasters for Strategy archives.
      trails: hasBranches && iteration.trails.length === 0
        ? new ArrayBuffer(0)
        : iteration.trails.slice().buffer,
    };
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(STORE, "readwrite").objectStore(STORE).put(stored);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function deleteNetworkIteration(id: string) {
  if (typeof indexedDB === "undefined") return;
  const db = await openArchive();
  try {
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(STORE, "readwrite").objectStore(STORE).delete(id);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function clearNetworkIterations() {
  if (typeof indexedDB === "undefined") return;
  const db = await openArchive();
  try {
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(STORE, "readwrite").objectStore(STORE).clear();
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}
