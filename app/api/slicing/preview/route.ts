import { NextResponse } from "next/server";
import { buildingV0Session } from "@/lib/slicing/building-v0-source";
import { previewSession } from "@/lib/slicing/cache";
import { readEvaluatedCatalogue } from "@/lib/slicing/definitions";
import { summarizeSlice } from "@/lib/slicing/evaluated-slice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  try {
    const model = new URL(request.url).searchParams.get("model");
    const session = model === "building-v0" ? buildingV0Session() : previewSession();
    const saved = readEvaluatedCatalogue();
    return NextResponse.json({ ...session, catalogue: saved.slices.map((slice) => summarizeSlice(slice, session.sourceRevision)), catalogueNote: saved.note }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The slicing preview could not be read.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
