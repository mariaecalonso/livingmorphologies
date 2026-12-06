import { NextResponse } from "next/server";
import { presentDrawing } from "@/lib/drawing/compose";
import { drawingSourceId, drawingStore } from "@/lib/drawing/geometry-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const sliceId = url.searchParams.get("sliceId") ?? "";
  const presented = sliceId ? presentDrawing(sliceId, drawingStore(drawingSourceId(url.searchParams.get("source")))) : null;
  if (!presented) return NextResponse.json({ error: "That slice has no drawing sheet." }, { status: 404 });
  return NextResponse.json(presented, { headers: { "Cache-Control": "no-store" } });
}
