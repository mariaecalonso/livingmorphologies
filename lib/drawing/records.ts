import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { drawingRecordStanding, sliceStanding, type DocumentationStanding } from "@/lib/documentation/standing";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import { readSiteContextSource } from "@/lib/skill5/site-context-source";

export const DRAWING_RECORD_CONTRACT = "skill5-drawing-v1" as const;
export const DRAWINGS_PATH = path.join(process.cwd(), "data", "skill5", "drawings.json");

export type DrawingRecord = {
  contract: typeof DRAWING_RECORD_CONTRACT;
  drawingId: string;
  revision: number;
  sourceSliceId: string;
  sourceSliceUpdatedAt: string;
  sourceRevision: string;
  sourceFinalModelRevisionId: string | null;
  assemblyId: string | null;
  drawingType: EvaluatedSlice["drawingType"];
  siteContextRevision: string;
  status: DocumentationStanding;
  createdAt: string;
  updatedAt: string;
};

type DrawingFile = {
  contract: typeof DRAWING_RECORD_CONTRACT;
  note: string;
  drawings: DrawingRecord[];
};

const NOTE = "Drawing records. Each one cites a saved evaluated slice. This file is not a slice catalogue.";

function emptyFile(): DrawingFile {
  return { contract: DRAWING_RECORD_CONTRACT, note: NOTE, drawings: [] };
}

function isRecord(value: unknown): value is DrawingRecord {
  if (!value || typeof value !== "object") return false;
  const body = value as DrawingRecord;
  return body.contract === DRAWING_RECORD_CONTRACT
    && typeof body.drawingId === "string"
    && typeof body.revision === "number"
    && typeof body.sourceSliceId === "string"
    && typeof body.sourceRevision === "string";
}

export function readDrawingRecords(file = DRAWINGS_PATH): DrawingRecord[] {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<DrawingFile>;
    if (parsed.contract !== DRAWING_RECORD_CONTRACT || !Array.isArray(parsed.drawings)) return [];
    return parsed.drawings.filter(isRecord);
  } catch {
    return [];
  }
}

function writeRecords(drawings: DrawingRecord[], file: string) {
  const document: DrawingFile = { contract: DRAWING_RECORD_CONTRACT, note: NOTE, drawings };
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  rmSync(file, { force: true });
  renameSync(temporary, file);
}

function nextId(ids: string[]) {
  let max = 0;
  for (const id of ids) {
    const match = /^D(\d+)$/.exec(id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `D${String(max + 1).padStart(2, "0")}`;
}

/** Cite the live preview revision. A mismatch marks the drawing stale and does not recut it. */
export function standingDrawingRecords(
  slices: readonly EvaluatedSlice[],
  livePreviewRevision: string,
  file = DRAWINGS_PATH,
  liveRevisionFor?: (slice: EvaluatedSlice) => string,
): DrawingRecord[] {
  const drawings = readDrawingRecords(file);
  const byId = new Map(slices.map((slice) => [slice.sliceId, slice]));
  return drawings.map((record) => {
    const slice = byId.get(record.sourceSliceId) ?? null;
    const live = slice && liveRevisionFor ? liveRevisionFor(slice) : livePreviewRevision;
    const status: DocumentationStanding = drawingRecordStanding(record, slice, live);
    if (record.status === status) return record;
    return { ...record, status };
  });
}

/** Persist standing only from an explicit write. Catalogue GET must use standingDrawingRecords. */
export function syncDrawingLineage(
  slices: readonly EvaluatedSlice[],
  livePreviewRevision: string,
  file = DRAWINGS_PATH,
  liveRevisionFor?: (slice: EvaluatedSlice) => string,
): DrawingRecord[] {
  const drawings = readDrawingRecords(file);
  const next = standingDrawingRecords(slices, livePreviewRevision, file, liveRevisionFor);
  const changed = next.some((record, index) => record.status !== drawings[index]?.status);
  if (changed) {
    writeRecords(next.map((record, index) => (
      record.status === drawings[index]?.status ? record : { ...record, updatedAt: new Date().toISOString() }
    )), file);
    return next;
  }
  return drawings;
}

/**
 * Explicit generate only. Opening a drawing must not call this.
 * A newer slice timestamp advances the revision and leaves the previous artifact in place.
 */
export function ensureDrawingRecord(slice: EvaluatedSlice, livePreviewRevision = "", file = DRAWINGS_PATH): DrawingRecord {
  const drawings = readDrawingRecords(file);
  const siteContextRevision = readSiteContextSource().revision;
  const now = new Date().toISOString();
  const status = sliceStanding(slice, livePreviewRevision);
  const existing = drawings.find((item) => item.sourceSliceId === slice.sliceId);
  if (existing && existing.sourceSliceUpdatedAt === slice.updatedAt && existing.sourceRevision === slice.sourceRevision) {
    if (existing.status === status) return existing;
    const current = { ...existing, status, updatedAt: now };
    writeRecords(drawings.map((item) => item.drawingId === current.drawingId ? current : item), file);
    return current;
  }
  const record: DrawingRecord = existing
    ? {
      ...existing,
      revision: existing.revision + 1,
      sourceSliceUpdatedAt: slice.updatedAt,
      sourceRevision: slice.sourceRevision,
      sourceFinalModelRevisionId: slice.sourceFinalModelRevisionId,
      assemblyId: slice.assemblyId,
      drawingType: slice.drawingType,
      siteContextRevision,
      status,
      updatedAt: now,
    }
    : {
      contract: DRAWING_RECORD_CONTRACT,
      drawingId: nextId(drawings.map((item) => item.drawingId)),
      revision: 1,
      sourceSliceId: slice.sliceId,
      sourceSliceUpdatedAt: slice.updatedAt,
      sourceRevision: slice.sourceRevision,
      sourceFinalModelRevisionId: slice.sourceFinalModelRevisionId,
      assemblyId: slice.assemblyId,
      drawingType: slice.drawingType,
      siteContextRevision,
      status,
      createdAt: now,
      updatedAt: now,
    };
  writeRecords([...drawings.filter((item) => item.drawingId !== record.drawingId), record], file);
  return record;
}
