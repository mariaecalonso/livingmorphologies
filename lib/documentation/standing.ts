import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";

/**
 * Shared Slicing → Drawing standing.
 * A1 writes the evaluated slice. A2 draws it. This module decides whether that
 * drawing is a current preview, a stale preview, or blocked production.
 * Final Enclosed Model acceptance stays upstream and is never granted here.
 */

export type DocumentationStanding = "provisional" | "stale-preview" | "production-blocked" | "missing-slice";

export function productionBlocked(slice: Pick<EvaluatedSlice, "sourceKind" | "sourceFinalModelRevisionId" | "label">) {
  if (slice.label !== "preview") return true;
  if (slice.sourceKind !== "preview") return true;
  if (slice.sourceFinalModelRevisionId !== null) return true;
  return false;
}

/** Current only when the stored preview revision is the live A07 preview. */
export function sliceStanding(slice: Pick<EvaluatedSlice, "sourceKind" | "sourceFinalModelRevisionId" | "label" | "sourceRevision">, livePreviewRevision: string): DocumentationStanding {
  if (productionBlocked(slice)) return "production-blocked";
  if (!livePreviewRevision || slice.sourceRevision !== livePreviewRevision) return "stale-preview";
  return "provisional";
}

/**
 * A drawing cites the slice revision it was generated from.
 * Opening it does not advance that citation. A newer slice, or a missing slice,
 * leaves the saved sheet in place and marks the record stale or missing.
 * Only an explicit regenerate moves the citation.
 */
export function drawingRecordStanding(
  record: { sourceSliceUpdatedAt: string; sourceRevision: string },
  slice: Pick<EvaluatedSlice, "sourceKind" | "sourceFinalModelRevisionId" | "label" | "sourceRevision" | "updatedAt"> | null,
  livePreviewRevision: string,
): DocumentationStanding {
  if (!slice) return "missing-slice";
  const source = sliceStanding(slice, livePreviewRevision);
  if (source !== "provisional") return source;
  if (record.sourceSliceUpdatedAt !== slice.updatedAt || record.sourceRevision !== slice.sourceRevision) return "stale-preview";
  return "provisional";
}

/**
 * Both roles stay on the record. A consumer drops a role only when its flag is off.
 * `showSubject` defaults on for records written before that flag existed.
 */
export function roleVisible(slice: Pick<EvaluatedSlice, "showSubject" | "showContext">, role: "subject" | "context") {
  if (role === "subject") return slice.showSubject !== false;
  return slice.showContext === true;
}

/** Persisted gaze. Flip side lives on `view`; the sheet compass stays unflipped. */
export function persistedLook(slice: Pick<EvaluatedSlice, "view" | "sheet">) {
  const look = slice.view?.look ?? slice.sheet.look;
  return {
    look,
    keepNormalSide: slice.view?.keepNormalSide === true,
    label: slice.view?.label ?? "",
  };
}
