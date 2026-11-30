import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { openDrawing } from "@/lib/drawing/compose";
import { readDrawingRecords } from "@/lib/drawing/records";
import { inspectSvg } from "@/lib/drawing/svg";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const drawingId = url.searchParams.get("drawingId") ?? "";
  const sliceId = url.searchParams.get("sliceId")
    ?? (drawingId ? readDrawingRecords().find((record) => record.drawingId === drawingId)?.sourceSliceId : "")
    ?? "";
  const opened = sliceId ? openDrawing(sliceId) : null;
  if (!opened?.record || !opened.svg) {
    return NextResponse.json({ error: "No saved drawing for that slice." }, { status: 404 });
  }
  const inspected = inspectSvg(opened.svg);
  if (!inspected.ok) return NextResponse.json({ error: inspected.reason }, { status: 422 });
  const name = `${opened.record.drawingId}-r${opened.record.revision}.svg`;
  return new NextResponse(opened.svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
      "X-Artifact-Sha": createHash("sha256").update(opened.svg).digest("hex"),
    },
  });
}
