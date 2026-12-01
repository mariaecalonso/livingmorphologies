/** In-tab warm cache for Enclosure payloads. Bodies stay memory-only — Cache Storage chokes on the large JSON. */

const SUBSTRATE_URL = "/api/enclosure/substrate";
const BODIES_URL = "/api/enclosure/bodies";
const BODIES_VOID_URL = "/api/enclosure/bodies?part=void";
/** Substrate is smaller; Cache Storage is safe for it. */
const HTTP_CACHE = "lm-enclosure-payloads-v15-cluster-fidelity";

type JsonRecord = Record<string, unknown>;

let substrateWarm: Promise<JsonRecord> | null = null;
let bodiesWarm: Promise<JsonRecord> | null = null;
let bodiesVoidWarm: Promise<JsonRecord> | null = null;

async function openCache() {
  if (typeof caches === "undefined") return null;
  try {
    return await caches.open(HTTP_CACHE);
  } catch {
    return null;
  }
}

async function readCache(url: string) {
  const cache = await openCache();
  if (!cache) return null;
  try {
    return await cache.match(url);
  } catch {
    return null;
  }
}

async function writeCache(url: string, response: Response) {
  const cache = await openCache();
  if (!cache || !response.ok) return;
  try {
    await cache.put(url, response.clone());
  } catch {
    /* Quota or opaque response — ignore. */
  }
}

async function revalidate(url: string) {
  try {
    const response = await fetch(url, { cache: "no-cache" });
    if (response.ok) await writeCache(url, response);
  } catch {
    /* Background only. */
  }
}

async function loadSubstrateJson(): Promise<JsonRecord> {
  const hit = await readCache(SUBSTRATE_URL);
  if (hit) {
    void revalidate(SUBSTRATE_URL);
    return hit.json() as Promise<JsonRecord>;
  }
  const response = await fetch(SUBSTRATE_URL);
  const body = await response.clone().json() as JsonRecord & { error?: string };
  if (!response.ok) throw new Error(body.error || `Could not load ${SUBSTRATE_URL}.`);
  await writeCache(SUBSTRATE_URL, response);
  return body;
}

async function loadBodiesJson(url: string): Promise<JsonRecord> {
  /** Skip Cache Storage — large display bodies stall or corrupt there. */
  const response = await fetch(url);
  const body = await response.json() as JsonRecord & { error?: string };
  if (!response.ok) throw new Error(body.error || `Could not load ${url}.`);
  return body;
}

export function loadEnclosureSubstrate<T extends JsonRecord = JsonRecord>() {
  if (!substrateWarm) {
    substrateWarm = loadSubstrateJson().catch((reason: unknown) => {
      substrateWarm = null;
      throw reason;
    });
  }
  return substrateWarm as Promise<T>;
}

/** Void-only first paint — smaller JSON so the viewport frames before solids finish. */
export function loadEnclosureBodiesVoid<T extends JsonRecord = JsonRecord>() {
  if (!bodiesVoidWarm) {
    bodiesVoidWarm = loadBodiesJson(BODIES_VOID_URL).catch((reason: unknown) => {
      bodiesVoidWarm = null;
      throw reason;
    });
  }
  return bodiesVoidWarm as Promise<T>;
}

export function loadEnclosureBodies<T extends JsonRecord = JsonRecord>() {
  if (!bodiesWarm) {
    bodiesWarm = loadBodiesJson(BODIES_URL).catch((reason: unknown) => {
      bodiesWarm = null;
      throw reason;
    });
  }
  return bodiesWarm as Promise<T>;
}

/** Warm display bodies only — substrate waits until the building is on screen. */
export function warmEnclosurePayloads() {
  void Promise.all([loadEnclosureBodiesVoid(), loadEnclosureBodies()]).catch(() => undefined);
}
