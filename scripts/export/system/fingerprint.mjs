/**
 * Content fingerprints for export validity.
 * Modification times and Git commits are not evidence. The working tree can
 * hold uncommitted edits, so a fingerprint is a hash of the bytes that define
 * the asset.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function hashJson(value) {
  return sha256(Buffer.from(canonical(value)));
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function hashFile(file) {
  return sha256(await readFile(file));
}

/** Hash each declared file. A missing file is recorded; it is not treated as unchanged. */
export async function fingerprintDependencies(root, dependencies) {
  const records = [];
  for (const dependency of dependencies) {
    if (dependency.role === "derived") {
      records.push({ ...dependency, sha256: dependency.sha256 });
      continue;
    }
    try {
      records.push({ ...dependency, sha256: await hashFile(`${root}/${dependency.path}`), missing: false });
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      records.push({ ...dependency, sha256: null, missing: true });
    }
  }
  return records;
}

export function sameFingerprints(recorded = [], live = []) {
  if (recorded.length !== live.length) return false;
  const byPath = new Map(recorded.map((item) => [item.path, item.sha256]));
  return live.every((item) => !item.missing && byPath.get(item.path) === item.sha256);
}
