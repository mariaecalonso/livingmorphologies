import { NextResponse } from "next/server";
import { presentDrawing } from "@/lib/drawing/compose";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const sliceId = new URL(request.url).searchParams.get("sliceId") ?? "";
  const presented = sliceId ? presentDrawing(sliceId) : null;
  if (!presented) return NextResponse.json({ error: "That slice has no drawing sheet." }, { status: 404 });
  return NextResponse.json(presented, { headers: { "Cache-Control": "no-store" } });
}
