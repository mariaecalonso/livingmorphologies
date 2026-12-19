/**
 * Production geometry delivery: tracked research files stay in data/.
 * Gzip copies under public/ are CDN-only and must match the tracked bytes.
 * Serverless functions must not pack the large binaries.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

export const ENCLOSURE_STATIC_PREFIX = "enclosure-final-v1";
export const INTERPRETATION_STATIC_PREFIX = "interpretation-v1";

export function repoRelative(file: string) {
  const root = path.resolve(process.cwd());
  const resolved = path.resolve(root, file);
  const relative = path.relative(root, resolved).replaceAll("\\", "/");
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("The production path is outside the project.");
  }
  return relative;
}

function trackedPath(relative: string) {
  return path.join(process.cwd(), relative);
}

function staticGzipPath(prefix: string, relative: string) {
  return path.join(process.cwd(), "public", prefix, `${relative}.gz`);
}

export function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

const memory = new Map<string, Buffer>();

export function readTextOrStatic(file: string, prefix: string): string {
  const relative = repoRelative(path.isAbsolute(file) ? file : path.join(process.cwd(), file));
  const tracked = trackedPath(relative);
  if (existsSync(tracked)) return readFileSync(tracked, "utf8");
  return readTrackedOrStatic(relative, prefix).toString("utf8");
}

export function hasTrackedOrStatic(relative: string, prefix: string) {
  const key = `${prefix}:${relative}`;
  if (memory.has(key)) return true;
  if (existsSync(trackedPath(relative))) return true;
  return existsSync(staticGzipPath(prefix, relative));
}

export async function readTextOrStaticAsync(file: string, prefix: string): Promise<string> {
  const relative = repoRelative(path.isAbsolute(file) ? file : path.join(process.cwd(), file));
  return (await readTrackedOrStaticAsync(relative, prefix)).toString("utf8");
}

export function readTrackedFile(relative: string): Buffer | null {
  const file = trackedPath(relative);
  if (!existsSync(file)) return null;
  return readFileSync(file);
}

export function readStaticGzip(prefix: string, relative: string): Buffer | null {
  const file = staticGzipPath(prefix, relative);
  if (!existsSync(file)) return null;
  return gunzipSync(readFileSync(file));
}

/** Tracked file first. Static gzip is the production CDN copy, not a second authority. */
export function readTrackedOrStatic(relative: string, prefix: string): Buffer {
  const cached = memory.get(`${prefix}:${relative}`);
  if (cached) return cached;
  const key = `${prefix}:${relative}`;
  const tracked = readTrackedFile(relative);
  if (tracked) {
    memory.set(key, tracked);
    return tracked;
  }
  const packed = readStaticGzip(prefix, relative);
  if (packed) {
    memory.set(key, packed);
    return packed;
  }
  throw new Error(`Missing production file ${relative}`);
}

export function productionOrigin() {
  if (process.env.EXPORT_BASE) return process.env.EXPORT_BASE.replace(/\/$/, "");
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL.replace(/^https?:\/\//, "")}`;
  return "";
}

export async function readTrackedOrStaticAsync(relative: string, prefix: string): Promise<Buffer> {
  try {
    return readTrackedOrStatic(relative, prefix);
  } catch {
    const origin = productionOrigin();
    if (!origin) throw new Error(`Missing production file ${relative}`);
    const headers: Record<string, string> = {};
    const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    if (bypass) headers["x-vercel-protection-bypass"] = bypass;
    const response = await fetch(`${origin}/${prefix}/${relative}.gz`, { headers });
    if (!response.ok) throw new Error(`Missing production file ${relative}`);
    const compressed = Buffer.from(await response.arrayBuffer());
    const bytes = compressed[0] === 0x1f && compressed[1] === 0x8b ? gunzipSync(compressed) : compressed;
    memory.set(`${prefix}:${relative}`, bytes);
    return bytes;
  }
}
