/**
 * Registry for models, drawings, and datasets.
 * Retrieval, runtime extraction, and format conversion stay separate.
 */
import { createHash } from "node:crypto";
import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";

const EXT = {
  obj: "model",
  glb: "model",
  gltf: "model",
  "3dm": "model",
  svg: "drawing",
  json: "dataset",
  csv: "dataset",
  png: "generated-image",
  jpg: "generated-image",
  jpeg: "generated-image",
};

export function recordOutput({ file, root, revision, units, scale, stage, screens, method }) {
  const relative = path.relative(root, file).replace(/\\/g, "/");
  const ext = path.extname(file).slice(1).toLowerCase();
  return {
    path: relative,
    format: ext,
    role: EXT[ext] ?? "other",
    revision: revision ?? null,
    units: units ?? "unspecified",
    scale: scale ?? null,
    stage: stage ?? null,
    screens: screens ?? [],
    method,
    conversion: method === "convert" ? "requested" : "not-converted",
  };
}

export async function sealExisting(file, root, fields) {
  await access(file);
  const info = await stat(file);
  const bytes = info.size > 2_000_000 ? null : await readFile(file);
  return {
    ...recordOutput({ file, root, method: "retrieve", ...fields }),
    bytes: info.size,
    sha256: bytes ? createHash("sha256").update(bytes).digest("hex") : null,
    hashScope: bytes ? "full-file" : "skipped-large-file",
  };
}
