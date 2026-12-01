import { NextResponse } from "next/server";
import { readConnectionDraft, updateConnectionDraft } from "@/lib/interpretation/connection-draft";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const draft = readConnectionDraft();
    return NextResponse.json(draft ?? { status: "absent", approved: false, message: "No proposed connection is saved." }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The connection draft could not be read.";
    return NextResponse.json({ error: message }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { action?: unknown };
    return NextResponse.json(updateConnectionDraft(body), { headers: { "Cache-Control": "no-store" } });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The connection draft could not be updated.";
    return NextResponse.json({ error: message }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}
