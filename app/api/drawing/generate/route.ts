import { NextResponse } from "next/server";
import { generateDrawing, presentDrawing } from "@/lib/drawing/compose";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({})) as { sliceId?: unknown };
  const sliceId = typeof body.sliceId === "string" ? body.sliceId : "";
  const generated = sliceId ? generateDrawing(sliceId) : null;
  if (!generated?.record || !generated.svg) {
    return NextResponse.json({ error: "That saved slice is not in the evaluated catalogue." }, { status: 404 });
  }
  const presented = presentDrawing(sliceId);
  return NextResponse.json(presented, { headers: { "Cache-Control": "no-store" } });
}
