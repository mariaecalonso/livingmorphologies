/**
 * The only reader of the interpretation envelope files.
 * Other lab code asks this module for the inner skin or its identity.
 * It does not import enclosure code.
 */
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export type BoundaryConfig = {
  path: string;
  version: string;
  status: string;
};

export type BoundaryIdentity = BoundaryConfig & { hash: string };

export type BoundarySkin = BoundaryIdentity & {
  positions: Float32Array;
  indices: Uint32Array;
};

const CONFIG = path.join(process.cwd(), "data", "interpretation", "lab", "boundary-config.json");

let identityCache: { file: string; mtime: number; size: number; identity: BoundaryIdentity } | null = null;
let skinCache: { file: string; mtime: number; size: number; skin: BoundarySkin } | null = null;

function insideRepo(file: string) {
  const root = path.resolve(process.cwd());
  const resolved = path.resolve(root, file);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("The boundary path is outside the project.");
  return resolved;
}

function readConfig(): BoundaryConfig {
  const body = JSON.parse(readFileSync(CONFIG, "utf8")) as Partial<BoundaryConfig>;
  if (typeof body.path !== "string" || typeof body.version !== "string" || typeof body.status !== "string") {
    throw new Error("Boundary config needs path, version, and status.");
  }
  return { path: body.path, version: body.version, status: body.status };
}

function hashedFile(config: BoundaryConfig) {
  const file = insideRepo(config.path);
  const stat = statSync(file);
  return { config, file, mtime: stat.mtimeMs, size: stat.size };
}

/** Version, status, and file hash. Does not expand the skin into arrays. */
export function readBoundaryIdentity(): BoundaryIdentity {
  const located = hashedFile(readConfig());
  if (identityCache && identityCache.file === located.file && identityCache.mtime === located.mtime && identityCache.size === located.size) {
    return identityCache.identity;
  }
  const hash = createHash("sha256").update(readFileSync(located.file)).digest("hex");
  const identity = { ...located.config, hash };
  identityCache = { file: located.file, mtime: located.mtime, size: located.size, identity };
  return identity;
}

/** Inner skin of the configured envelope. The default config points at the locked v1 primary reference. */
export function loadBoundary(): BoundarySkin {
  const located = hashedFile(readConfig());
  if (skinCache && skinCache.file === located.file && skinCache.mtime === located.mtime && skinCache.size === located.size) {
    return skinCache.skin;
  }
  const bytes = readFileSync(located.file);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  const positionBytes = vertices * 12;
  const indexBytes = indexCount * 4;
  if (8 + positionBytes + indexBytes > bytes.length) throw new Error("The boundary skin is shorter than its header.");
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  Buffer.from(positions.buffer).set(bytes.subarray(8, 8 + positionBytes));
  Buffer.from(indices.buffer).set(bytes.subarray(8 + positionBytes, 8 + positionBytes + indexBytes));
  const skin: BoundarySkin = { ...located.config, hash, positions, indices };
  skinCache = { file: located.file, mtime: located.mtime, size: located.size, skin };
  identityCache = { file: located.file, mtime: located.mtime, size: located.size, identity: { ...located.config, hash } };
  return skin;
}
