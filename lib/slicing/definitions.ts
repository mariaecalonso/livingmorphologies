import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assembleEvaluatedSlice, EVALUATED_SLICE_CONTRACT, viewingDirection, type EvaluatedSlice, type EvaluatedSliceDraft, type PublishInput } from "./evaluated-slice";

/** One catalogue. Drawing reads this file. Older count-only definition files are not current geometry. */
export const EVALUATED_SLICES_PATH = path.join(process.cwd(), "data", "skill5", "evaluated-slices.json");

export type EvaluatedCatalogue = {
  contract: typeof EVALUATED_SLICE_CONTRACT;
  note: string;
  slices: EvaluatedSlice[];
};

const NOTE = "Authoritative evaluated slices. Each record stores the cut geometry. A preview source revision is not the Final Enclosed Model.";

function emptyFile(): EvaluatedCatalogue {
  return { contract: EVALUATED_SLICE_CONTRACT, note: NOTE, slices: [] };
}

function isVec(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const point = value as { x?: unknown; y?: unknown; z?: unknown };
  return typeof point.x === "number" && typeof point.y === "number" && typeof point.z === "number";
}

function isSlice(value: unknown): value is EvaluatedSlice {
  if (!value || typeof value !== "object") return false;
  const body = value as EvaluatedSlice;
  return body.contract === EVALUATED_SLICE_CONTRACT
    && typeof body.sliceId === "string"
    && (body.type === "floor-plan" || body.type === "section")
    && (body.scope === "whole-building" || body.scope === "selected-chunks" || body.scope === "room-program")
    && typeof body.sourceRevision === "string"
    && typeof body.showContext === "boolean"
    && body.label === "preview"
    && body.drawingType === body.type
    && isVec(body.plane?.origin) && isVec(body.plane?.normal) && isVec(body.plane?.u) && isVec(body.plane?.v)
    && typeof body.sheet?.rightLabel === "string" && typeof body.sheet?.upLabel === "string"
    && isVec(body.sheet?.right) && isVec(body.sheet?.up) && isVec(body.sheet?.look)
    && Array.isArray(body.regions) && Array.isArray(body.openChains)
    && body.regions.every((region) => Array.isArray(region.outer) && Array.isArray(region.holes) && Array.isArray(region.sources))
    && body.openChains.every((chain) => Array.isArray(chain.points) && Array.isArray(chain.sources));
}

const catalogueMemo = new Map<string, { mtime: number; data: EvaluatedCatalogue }>();

export function readEvaluatedCatalogue(file = EVALUATED_SLICES_PATH): EvaluatedCatalogue {
  try {
    const mtime = statSync(file).mtimeMs;
    const hit = catalogueMemo.get(file);
    if (hit && hit.mtime === mtime) return hit.data;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<EvaluatedCatalogue>;
    if (parsed.contract !== EVALUATED_SLICE_CONTRACT || !Array.isArray(parsed.slices)) return emptyFile();
    const data: EvaluatedCatalogue = { contract: EVALUATED_SLICE_CONTRACT, note: NOTE, slices: parsed.slices.flatMap((item) => { const slice = normalizeSlice(item); return slice ? [slice] : []; }) };
    catalogueMemo.set(file, { mtime, data });
    return data;
  } catch {
    return emptyFile();
  }
}

export function readEvaluatedSlice(sliceId: string, file = EVALUATED_SLICES_PATH): EvaluatedSlice | null {
  return readEvaluatedCatalogue(file).slices.find((slice) => slice.sliceId === sliceId) ?? null;
}

function normalizeSlice(value: unknown): EvaluatedSlice | null {
  if (!isSlice(value)) return null;
  const body = value as EvaluatedSlice;
  const look = body.view?.look && isVec(body.view.look) ? body.view.look : body.sheet.look;
  return {
    ...body,
    showSubject: body.showSubject !== false,
    view: body.view?.label ? { keepNormalSide: body.view.keepNormalSide === true, look, label: body.view.label } : viewingDirection(look, body.view?.keepNormalSide === true),
  };
}

function nextId(ids: string[]) {
  let max = 0;
  for (const id of ids) {
    const match = /^S(\d+)$/.exec(id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `S${String(max + 1).padStart(2, "0")}`;
}

function writeCatalogue(document: EvaluatedCatalogue, file: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  rmSync(file, { force: true });
  renameSync(temporary, file);
  catalogueMemo.delete(file);
}

export function saveEvaluatedSlice(input: PublishInput & { sliceId?: string }, file = EVALUATED_SLICES_PATH): EvaluatedSlice {
  const { draft, errors } = assembleEvaluatedSlice(input);
  if (errors.length) throw new Error(errors[0]);
  return storeDraft(draft, input.sliceId, file);
}

export function storeDraft(draft: EvaluatedSliceDraft, sliceId: string | undefined, file = EVALUATED_SLICES_PATH): EvaluatedSlice {
  const document = readEvaluatedCatalogue(file);
  const now = new Date().toISOString();
  const id = sliceId ?? nextId(document.slices.map((item) => item.sliceId));
  const existing = document.slices.find((item) => item.sliceId === id);
  const record: EvaluatedSlice = { ...draft, sliceId: id, sampleId: existing?.sampleId ?? id, createdAt: existing?.createdAt ?? now, updatedAt: now };
  document.slices = [...document.slices.filter((item) => item.sliceId !== id), record];
  writeCatalogue(document, file);
  return record;
}

export function renameEvaluatedSlice(sliceId: string, name: string, file = EVALUATED_SLICES_PATH): EvaluatedSlice {
  const existing = readEvaluatedSlice(sliceId, file);
  if (!existing) throw new Error("No evaluated slice with that id.");
  return updateEvaluatedSliceSettings(sliceId, {
    name,
    showSubject: existing.showSubject,
    showContext: existing.showContext,
    keepNormalSide: existing.view.keepNormalSide,
  }, file);
}

/** Name, visibility, and gaze. The stored rings, plane, and sheet basis stay as evaluated. */
export function updateEvaluatedSliceSettings(sliceId: string, settings: { name: string; showSubject?: boolean; showContext?: boolean; keepNormalSide?: boolean }, file = EVALUATED_SLICES_PATH): EvaluatedSlice {
  const trimmed = settings.name.trim().slice(0, 80);
  if (!trimmed) throw new Error("A slice needs a name.");
  const document = readEvaluatedCatalogue(file);
  const existing = document.slices.find((item) => item.sliceId === sliceId);
  if (!existing) throw new Error("No evaluated slice with that id.");
  const showSubject = typeof settings.showSubject === "boolean" ? settings.showSubject : existing.showSubject;
  const showContext = (typeof settings.showContext === "boolean" ? settings.showContext : existing.showContext) && existing.scope !== "whole-building";
  const keepNormalSide = existing.type === "section" && (typeof settings.keepNormalSide === "boolean" ? settings.keepNormalSide : existing.view.keepNormalSide);
  const record: EvaluatedSlice = {
    ...existing,
    name: trimmed,
    showSubject,
    showContext,
    view: viewingDirection(existing.sheet.look, keepNormalSide),
    updatedAt: new Date().toISOString(),
  };
  document.slices = document.slices.map((item) => item.sliceId === sliceId ? record : item);
  writeCatalogue(document, file);
  return record;
}

export function deleteEvaluatedSlice(sliceId: string, file = EVALUATED_SLICES_PATH): boolean {
  const document = readEvaluatedCatalogue(file);
  if (!document.slices.some((item) => item.sliceId === sliceId)) return false;
  document.slices = document.slices.filter((item) => item.sliceId !== sliceId);
  writeCatalogue(document, file);
  return true;
}
