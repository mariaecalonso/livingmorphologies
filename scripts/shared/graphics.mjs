/**
 * Individual graphics, as distinct from a full presentation sheet.
 * An academic selection is validated. It is not chosen here.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const NAME_RE = /^\d{3}_[a-z0-9]+(?:_[a-z0-9]+)*\.jpe?g$/i;

export function classifyInventory(inventory) {
  const items = inventory?.presentationMedia?.items ?? inventory?.items ?? [];
  return items.map((item) => ({
    id: item.id,
    kind: item.kind ?? item.type ?? "unknown",
    method: methodFor(item),
    source: item.source ?? item.src ?? item.dataSource ?? null,
    wholeSheet: false,
  }));
}

export async function assessImageFile(file) {
  const meta = await sharp(file).metadata();
  const longEdge = Math.max(meta.width ?? 0, meta.height ?? 0);
  const name = path.basename(file);
  return {
    file: name,
    format: meta.format,
    width: meta.width,
    height: meta.height,
    longEdge,
    nameOk: NAME_RE.test(name),
    academicJpg: meta.format === "jpeg" && longEdge >= 2000 && NAME_RE.test(name),
    upscale: false,
  };
}

export function selectionReport(assessments, { min = 5, max = 30 } = {}) {
  const ready = assessments.filter((item) => item.academicJpg);
  return {
    count: assessments.length,
    ready: ready.length,
    range: assessments.length >= min && assessments.length <= max,
    allJpgAtLeast2000: assessments.every((item) => item.academicJpg),
    rejected: assessments.filter((item) => !item.academicJpg).map((item) => item.file),
  };
}

function methodFor(item) {
  const kind = String(item.kind ?? item.type ?? "");
  if (/svg/i.test(kind)) return "svg-extract";
  if (/webgl|three/i.test(kind)) return "webgl-readback";
  if (/canvas/i.test(kind)) return "canvas-capture";
  if (/video|mp4|gif/i.test(kind)) return "representative-frame";
  if (/png|jpg|jpeg|webp|image/i.test(kind)) return "original-retrieve";
  return "unclassified";
}

export async function readInventory(root) {
  return JSON.parse(await readFile(path.join(root, "exports/assets/inventory.json"), "utf8"));
}
