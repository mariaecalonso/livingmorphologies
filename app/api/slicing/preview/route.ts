import { NextResponse } from "next/server";
import { previewSession } from "@/lib/slicing/cache";
import { readEvaluatedCatalogue } from "@/lib/slicing/definitions";
import { summarizeSlice } from "@/lib/slicing/evaluated-slice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    const session = previewSession();
    const saved = readEvaluatedCatalogue();
    return NextResponse.json({ ...session, catalogue: saved.slices.map((slice) => summarizeSlice(slice, session.sourceRevision)), catalogueNote: saved.note }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The slicing preview could not be read.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
