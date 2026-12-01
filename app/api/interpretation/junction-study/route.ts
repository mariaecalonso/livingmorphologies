import { NextResponse } from "next/server";
import { readJunctionStudy } from "@/lib/interpretation/experiment/junction-soften";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(readJunctionStudy(), { headers: { "Cache-Control": "no-store" } });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The junction study could not be built.";
    return NextResponse.json({ error: message }, { status: 409, headers: { "Cache-Control": "no-store" } });
  }
}
