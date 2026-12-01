import { NextResponse } from "next/server";
import { readChunkPreview, updateChunkPreview } from "@/lib/interpretation/chunk-preview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    const preview = readChunkPreview();
    return NextResponse.json(preview ?? { status: "absent", approved: false, parts: [], message: "No architectural chunk preview is saved." }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The architectural chunk preview could not be read.";
    return NextResponse.json({ error: message }, { status: 500, headers });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { action?: unknown };
    return NextResponse.json(updateChunkPreview(body), { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The architectural chunk preview could not be updated.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
