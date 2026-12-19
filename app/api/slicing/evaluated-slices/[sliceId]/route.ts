import { NextResponse } from "next/server";
import { syncDrawingLineage } from "@/lib/drawing/records";
import { deleteEvaluatedSlice, readEvaluatedCatalogue, readEvaluatedSlice, updateEvaluatedSliceSettings } from "@/lib/slicing/definitions";
import { summarizeSlice } from "@/lib/slicing/evaluated-slice";
import { warmDrawingProduction } from "@/lib/interpretation/lab/warm-production";
import { a07PreviewRevision, warmA07Preview } from "@/lib/slicing/preview-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

function liveRevision() {
  try {
    return a07PreviewRevision();
  } catch {
    return "";
  }
}

export async function GET(_request: Request, context: { params: Promise<{ sliceId: string }> }) {
  const { sliceId } = await context.params;
  await warmDrawingProduction();
  await warmA07Preview();
  const slice = readEvaluatedSlice(decodeURIComponent(sliceId));
  if (!slice) return NextResponse.json({ error: "No evaluated slice with that id." }, { status: 404, headers });
  const live = liveRevision();
  return NextResponse.json({ ...slice, status: slice.sourceRevision === live ? "current" : "stale" }, { headers });
}

export async function PATCH(request: Request, context: { params: Promise<{ sliceId: string }> }) {
  try {
    const { sliceId } = await context.params;
    const body = await request.json() as { name?: unknown; showSubject?: unknown; showContext?: unknown; keepNormalSide?: unknown };
    if (typeof body.name !== "string") return NextResponse.json({ error: "A slice needs a name." }, { status: 400, headers });
    const record = updateEvaluatedSliceSettings(decodeURIComponent(sliceId), {
      name: body.name,
      showSubject: typeof body.showSubject === "boolean" ? body.showSubject : undefined,
      showContext: typeof body.showContext === "boolean" ? body.showContext : undefined,
      keepNormalSide: typeof body.keepNormalSide === "boolean" ? body.keepNormalSide : undefined,
    });
    const live = liveRevision();
    syncDrawingLineage(readEvaluatedCatalogue().slices, live);
    return NextResponse.json({ record: summarizeSlice(record, live) }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The slice could not be renamed.";
    const status = message.includes("No evaluated slice") ? 404 : 400;
    return NextResponse.json({ error: message }, { status, headers });
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ sliceId: string }> }) {
  const { sliceId } = await context.params;
  const removed = deleteEvaluatedSlice(decodeURIComponent(sliceId));
  if (!removed) return NextResponse.json({ error: "No evaluated slice with that id." }, { status: 404, headers });
  const live = liveRevision();
  syncDrawingLineage(readEvaluatedCatalogue().slices, live);
  return NextResponse.json({ deleted: decodeURIComponent(sliceId) }, { headers });
}
