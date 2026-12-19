import { NextResponse } from "next/server";
import { chunkById, lastBuiltStage } from "@/lib/interpretation/lab/read-chunks";
import { warmChunkStage, warmDrawingProduction } from "@/lib/interpretation/lab/warm-production";
import { chunkIdFromSource, chunkSlicingSession, isChunkSlicingSource } from "@/lib/slicing/chunk-model-source";
import { previewSession } from "@/lib/slicing/cache";
import { readEvaluatedCatalogue } from "@/lib/slicing/definitions";
import { summarizeSlice } from "@/lib/slicing/evaluated-slice";
import { warmA07Preview } from "@/lib/slicing/preview-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  try {
    const model = new URL(request.url).searchParams.get("model");
    if (model && isChunkSlicingSource(model)) {
      await warmDrawingProduction();
      const chunk = chunkById(chunkIdFromSource(model));
      if (chunk) await warmChunkStage(chunk, lastBuiltStage(chunk));
    } else {
      await warmA07Preview();
    }
    const session = model && isChunkSlicingSource(model) ? chunkSlicingSession(model) : previewSession();
    const saved = readEvaluatedCatalogue();
    return NextResponse.json({ ...session, catalogue: saved.slices.map((slice) => summarizeSlice(slice, session.sourceRevision)), catalogueNote: saved.note }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The slicing preview could not be read.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
