import { mkdirSync } from "node:fs";

/** Local research machines keep the durable cache. Vercel is read-only under /var/task. */
export function enclosureCacheWritable() {
  return process.env.VERCEL !== "1";
}

export function ensureEnclosureCacheDir(directory: string) {
  if (!enclosureCacheWritable()) return false;
  try {
    mkdirSync(directory, { recursive: true });
    return true;
  } catch {
    return false;
  }
}
