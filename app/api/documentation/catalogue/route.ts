import { NextResponse } from "next/server";
import { sliceStanding } from "@/lib/documentation/standing";
import { catalogueLabel, drawingSourceId, drawingStore, sourceRevisionFor } from "@/lib/drawing/geometry-source";
import { standingDrawingRecords } from "@/lib/drawing/records";
import { warmDrawingProduction } from "@/lib/interpretation/lab/warm-production";
import { warmA07Preview } from "@/lib/slicing/preview-source";
import { readEvaluatedCatalogue } from "@/lib/slicing/definitions";
import { summarizeSlice } from "@/lib/slicing/evaluated-slice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

/** Evaluated slices plus the drawing records that cite them. Not the empty lineage catalogue. */
export async function GET(request: Request) {
  const source = drawingSourceId(new URL(request.url).searchParams.get("source"));
  if (source !== "drawing-lab-test") {
    await warmDrawingProduction();
    await warmA07Preview();
  }
  const store = drawingStore(source);
  const slices = readEvaluatedCatalogue(store.sliceFile).slices;
  const livePreviewRevision = sourceRevisionFor({ assemblyId: source === "drawing-lab-test" ? "drawing-lab-test" : "A07" });
  const liveFor = (slice: { assemblyId: string | null }) => sourceRevisionFor(slice);
  const drawings = standingDrawingRecords(slices, livePreviewRevision, store.drawingFile, liveFor);
  return NextResponse.json({
    contract: "skill5-slice-drawing-integration-v1",
    catalogue: source === "drawing-lab-test" ? "data/drawing/test-model/evaluated-slices.json" : "data/skill5/evaluated-slices.json",
    source,
    sourceLabel: catalogueLabel(source),
    lineageCatalogue: "skill5-slicing-v1",
    livePreviewRevision,
    production: "blocked",
    slices: slices.map((slice) => {
      const live = liveFor(slice);
      return { ...summarizeSlice(slice, live), status: sliceStanding(slice, live) };
    }),
    drawings,
  }, { headers });
}
