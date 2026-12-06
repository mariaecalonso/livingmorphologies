import { NextResponse } from "next/server";
import { generateDrawing, presentDrawing } from "@/lib/drawing/compose";
import { drawingSourceId, drawingStore } from "@/lib/drawing/geometry-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const url = new URL(request.url);
  const body = await request.json().catch(() => ({})) as { sliceId?: unknown; source?: unknown };
  const sliceId = typeof body.sliceId === "string" ? body.sliceId : "";
  const source = drawingSourceId(typeof body.source === "string" ? body.source : url.searchParams.get("source"));
  const store = drawingStore(source);
  const generated = sliceId ? generateDrawing(sliceId, store) : null;
  if (!generated?.record || !generated.svg) {
    return NextResponse.json({ error: "That saved slice is not in the evaluated catalogue." }, { status: 404 });
  }
  const presented = presentDrawing(sliceId, store);
  return NextResponse.json(presented, { headers: { "Cache-Control": "no-store" } });
}
