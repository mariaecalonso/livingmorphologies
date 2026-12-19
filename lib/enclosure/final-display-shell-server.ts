/** Server-only durable final Enclosure shell — binary parts + small meta JSON. */
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { FINAL_SHELL_CONTRACT } from "./final-display-shell";
import { SHELL_BUILD_ID } from "./primary-shell-client";
import type { PorousEnvelope } from "./porous-envelope";

const CACHE_DIR = path.join(process.cwd(), "data", "skill5", ".enclosure-cache");
export const FINAL_DIR = path.join(CACHE_DIR, "final-display-shell-v1");
const META_FILE = path.join(FINAL_DIR, "meta.json");
/** Local (non-OneDrive) mirror — OneDrive reads of 20–90MB parts were ~30s each and stalled the tab. */
export const LOCAL_FINAL_DIR = path.join(
  process.env.LOCALAPPDATA || os.tmpdir(),
  "LivingMorphologies",
  "final-display-shell-v1",
);

export const FINAL_PART_NAMES = [
  "positions.f32",
  "normals.f32",
  "indices.u32",
  "pore.f32",
  "rim.f32",
  "span.f32",
  "faceVerts.i32",
  "basis.i32",
  "basePore.f32",
] as const;

export type FinalShellMeta = {
  contract: typeof FINAL_SHELL_CONTRACT;
  buildId: string;
  polishId: string;
  vertexCount: number;
  baseCount: number;
  faceCount: number;
  veilAudit: PorousEnvelope["veilAudit"];
};

function partPath(name: string) {
  return path.join(FINAL_DIR, name);
}

function localPartPath(name: string) {
  return path.join(LOCAL_FINAL_DIR, name);
}

function mirrorOne(name: string, force = false) {
  mkdirSync(LOCAL_FINAL_DIR, { recursive: true });
  const dst = localPartPath(name);
  const gz = `${dst}.gz`;
  const src = partPath(name);
  if (!existsSync(src)) {
    if (existsSync(gz) && statSync(gz).size > 64) return { dst, gz, needGz: false };
    if (existsSync(dst) && statSync(dst).size > 64) return { dst, gz, needGz: true };
    const published = publicPartGzip(name);
    if (existsSync(published) && statSync(published).size > 64) return { dst: published, gz: published, needGz: false };
    return null;
  }
  const srcM = statSync(src).mtimeMs;
  const needCopy =
    force
    || !existsSync(dst)
    || statSync(dst).mtimeMs + 1 < srcM;
  if (needCopy) {
    const tmp = `${dst}.${process.pid}.tmp`;
    copyFileSync(src, tmp);
    renameSync(tmp, dst);
  }
  const needGz =
    force
    || !existsSync(gz)
    || !existsSync(dst)
    || statSync(gz).mtimeMs + 1 < statSync(dst).mtimeMs;
  /**
   * Serve existing gzip when it still matches the local raw copy.
   * Do not skip forever — a new POST must refresh via force/mtime.
   */
  return { dst, gz, needGz };
}

/** Ensure a part is mirrored locally; kick gzip in background when stale. */
export function ensureLocalFinalPart(name: string): { file: string; gzip: boolean } | null {
  const mirrored = mirrorOne(name);
  if (!mirrored) return null;
  if (mirrored.needGz) {
    void (async () => {
      try {
        const tmp = `${mirrored.gz}.${process.pid}.tmp`;
        await pipeline(createReadStream(mirrored.dst), createGzip({ level: 4 }), createWriteStream(tmp));
        renameSync(tmp, mirrored.gz);
      } catch {
        /* best-effort */
      }
    })();
  }
  if (existsSync(mirrored.gz) && !mirrored.needGz) {
    return { file: mirrored.gz, gzip: true };
  }
  return { file: mirrored.dst, gzip: false };
}

const PUBLIC_FINAL_DIR = path.join(process.cwd(), "public", "enclosure-final-v1");
const PUBLIC_META_FILE = path.join(PUBLIC_FINAL_DIR, "meta.json");

function publicPartGzip(name: string) {
  return path.join(PUBLIC_FINAL_DIR, `${name}.gz`);
}

function syncPublicPart(name: string) {
  const gz = `${localPartPath(name)}.gz`;
  if (!existsSync(gz)) return;
  mkdirSync(PUBLIC_FINAL_DIR, { recursive: true });
  const dest = path.join(PUBLIC_FINAL_DIR, `${name}.gz`);
  const tmp = `${dest}.${process.pid}.tmp`;
  copyFileSync(gz, tmp);
  renameSync(tmp, dest);
}

/** Mirror + gzip all parts (used after save and on meta GET). */
export async function warmLocalFinalParts(force = false) {
  if (!existsSync(META_FILE)) return;
  mkdirSync(LOCAL_FINAL_DIR, { recursive: true });
  mkdirSync(PUBLIC_FINAL_DIR, { recursive: true });
  try {
    copyFileSync(META_FILE, path.join(LOCAL_FINAL_DIR, "meta.json"));
    copyFileSync(META_FILE, path.join(PUBLIC_FINAL_DIR, "meta.json"));
  } catch {
    /* ignore */
  }
  for (const name of FINAL_PART_NAMES) {
    const mirrored = mirrorOne(name, force);
    if (!mirrored) continue;
    if (mirrored.needGz || force) {
      try {
        const tmp = `${mirrored.gz}.${process.pid}.tmp`;
        await pipeline(createReadStream(mirrored.dst), createGzip({ level: 4 }), createWriteStream(tmp));
        renameSync(tmp, mirrored.gz);
      } catch {
        /* best-effort */
      }
    }
    try {
      syncPublicPart(name);
    } catch {
      /* best-effort */
    }
  }
}

export function readFinalMeta(): FinalShellMeta | null {
  try {
    const metaFile = existsSync(META_FILE) ? META_FILE : PUBLIC_META_FILE;
    if (!existsSync(metaFile)) return null;
    const meta = JSON.parse(readFileSync(metaFile, "utf8")) as FinalShellMeta;
    if (meta.contract !== FINAL_SHELL_CONTRACT) return null;
    if (meta.buildId !== SHELL_BUILD_ID) return null;
    return meta;
  } catch {
    return null;
  }
}

export function readFinalDisplayShellBinary(): PorousEnvelope | null {
  try {
    const meta = readFinalMeta();
    if (!meta) return null;
    const rawFile = (name: string) => {
      ensureLocalFinalPart(name);
      const local = localPartPath(name);
      return existsSync(local) ? local : partPath(name);
    };
    const loadF32 = (name: string) => new Float32Array(readFileSync(rawFile(name)).buffer);
    const loadU32 = (name: string) => new Uint32Array(readFileSync(rawFile(name)).buffer);
    const loadI32 = (name: string) => new Int32Array(readFileSync(rawFile(name)).buffer);
    const positions = loadF32("positions.f32");
    const normals = loadF32("normals.f32");
    const indices = loadU32("indices.u32");
    const pore = loadF32("pore.f32");
    const rim = loadF32("rim.f32");
    const span = loadF32("span.f32");
    const faceVerts = loadI32("faceVerts.i32");
    const basis = loadI32("basis.i32");
    const basePore = loadF32("basePore.f32");
    const faceCount = meta.faceCount;
    const vertexCount = meta.baseCount;
    return {
      positions,
      normals,
      indices,
      pore,
      rim,
      span,
      faceVerts,
      vertexCount: meta.vertexCount,
      baseCount: meta.baseCount,
      basis,
      basePore,
      shown: new Float32Array(faceCount).fill(1),
      shownAt: new Int32Array(faceCount).fill(0),
      scratchCover: new Float32Array(vertexCount),
      scratchWeight: new Float32Array(vertexCount),
      scratchShown: new Float32Array(faceCount),
      scratchAge: new Float32Array(vertexCount),
      veilAudit: meta.veilAudit,
    };
  } catch {
    return null;
  }
}

function writePart(name: string, view: ArrayBufferView) {
  const bytes = Buffer.from(view.buffer, view.byteOffset, view.byteLength);
  const tmp = `${partPath(name)}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, partPath(name));
}

export function writeFinalDisplayShellBinary(env: PorousEnvelope, polishId: string) {
  mkdirSync(FINAL_DIR, { recursive: true });
  const pore = env.basePore?.length === env.pore.length ? env.basePore : env.pore;
  writePart("positions.f32", env.positions);
  writePart("normals.f32", env.normals);
  writePart("indices.u32", env.indices);
  writePart("pore.f32", env.pore);
  writePart("rim.f32", env.rim);
  writePart("span.f32", env.span);
  writePart("faceVerts.i32", env.faceVerts);
  writePart("basis.i32", env.basis);
  writePart("basePore.f32", pore);
  const meta: FinalShellMeta = {
    contract: FINAL_SHELL_CONTRACT,
    buildId: SHELL_BUILD_ID,
    polishId,
    vertexCount: env.vertexCount,
    baseCount: env.baseCount,
    faceCount: env.shown.length,
    veilAudit: env.veilAudit,
  };
  const tmp = `${META_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(meta));
  renameSync(tmp, META_FILE);
  void warmLocalFinalParts(true);
}

/** Pack envelope fields from a multipart form (browser upload). */
export async function writeFinalDisplayShellFromForm(form: FormData) {
  const metaRaw = form.get("meta");
  if (typeof metaRaw !== "string") throw new Error("Missing meta.");
  const meta = JSON.parse(metaRaw) as FinalShellMeta;
  if (meta.contract !== FINAL_SHELL_CONTRACT) throw new Error("Invalid contract.");
  if (meta.buildId !== SHELL_BUILD_ID) throw new Error("Build id mismatch.");
  mkdirSync(FINAL_DIR, { recursive: true });
  for (const name of FINAL_PART_NAMES) {
    const blob = form.get(name);
    if (!(blob instanceof Blob)) throw new Error(`Missing ${name}.`);
    const buf = Buffer.from(await blob.arrayBuffer());
    const tmp = `${partPath(name)}.${process.pid}.tmp`;
    writeFileSync(tmp, buf);
    renameSync(tmp, partPath(name));
  }
  const tmp = `${META_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(meta));
  renameSync(tmp, META_FILE);
  await warmLocalFinalParts(true);
}

export function clearFinalDisplayShellBinary() {
  try {
    if (existsSync(FINAL_DIR)) rmSync(FINAL_DIR, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
  try {
    if (existsSync(LOCAL_FINAL_DIR)) rmSync(LOCAL_FINAL_DIR, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
}
