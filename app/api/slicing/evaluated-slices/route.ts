import { NextResponse } from "next/server";
import { readEvaluatedCatalogue } from "@/lib/slicing/definitions";
import { summarizeSlice } from "@/lib/slicing/evaluated-slice";
import { a07PreviewRevision } from "@/lib/slicing/preview-source";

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

/** Authoritative evaluated-slice catalogue. Drawing consumes this and does not recalculate the cut. */
export async function GET(request: Request) {
  const saved = readEvaluatedCatalogue();
  if (new URL(request.url).searchParams.get("summary") === "1") {
    const live = liveRevision();
    return NextResponse.json({ catalogue: saved.slices.map((slice) => summarizeSlice(slice, live)) }, { headers });
  }
  return NextResponse.json(saved, { headers });
}
