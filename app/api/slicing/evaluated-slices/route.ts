import { NextResponse } from "next/server";
import { readEvaluatedCatalogue } from "@/lib/slicing/definitions";
import { summarizeSlice } from "@/lib/slicing/evaluated-slice";
import { warmDrawingProduction } from "@/lib/interpretation/lab/warm-production";
import { a07PreviewRevision, warmA07Preview } from "@/lib/slicing/preview-source";

export const runtime = "nodejs";
export const revalidate = 300;

const headers = { "Cache-Control": "public, max-age=300, s-maxage=300" };

function liveRevision() {
  try {
    return a07PreviewRevision();
  } catch {
    return "";
  }
}

/** Authoritative evaluated-slice catalogue. Drawing consumes this and does not recalculate the cut. */
export async function GET(request: Request) {
  const saved = readEvaluatedCatalogue();
  if (new URL(request.url).searchParams.get("summary") === "1") {
    await warmDrawingProduction();
    await warmA07Preview();
    const live = liveRevision();
    return NextResponse.json({ catalogue: saved.slices.map((slice) => summarizeSlice(slice, live)) }, { headers });
  }
  return NextResponse.json(saved, { headers });
}
