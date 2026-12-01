import { NextResponse } from "next/server";
import { readCompositionBrief } from "@/lib/interpretation/composition-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const brief = await readCompositionBrief();
    return NextResponse.json(brief, { headers: { "Cache-Control": "no-store" } });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The composition inputs could not be read.";
    return NextResponse.json({ error: message }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
