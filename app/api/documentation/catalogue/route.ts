import { NextResponse } from "next/server";
import { sliceStanding } from "@/lib/documentation/standing";
import { syncDrawingLineage } from "@/lib/drawing/records";
import { previewSession } from "@/lib/slicing/cache";
import { readEvaluatedCatalogue } from "@/lib/slicing/definitions";
import { summarizeSlice } from "@/lib/slicing/evaluated-slice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

/** Evaluated slices plus the drawing records that cite them. Not the empty lineage catalogue. */
export async function GET() {
  let livePreviewRevision = "";
  try {
    livePreviewRevision = previewSession().sourceRevision;
  } catch {
    livePreviewRevision = "";
  }
  const slices = readEvaluatedCatalogue().slices;
  const drawings = syncDrawingLineage(slices, livePreviewRevision);
  return NextResponse.json({
    contract: "skill5-slice-drawing-integration-v1",
    catalogue: "data/skill5/evaluated-slices.json",
    lineageCatalogue: "skill5-slicing-v1",
    livePreviewRevision,
    production: "blocked",
    slices: slices.map((slice) => ({ ...summarizeSlice(slice, livePreviewRevision), status: sliceStanding(slice, livePreviewRevision) })),
    drawings,
  }, { headers });
}
