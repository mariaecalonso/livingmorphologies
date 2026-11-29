import { NextResponse } from "next/server";
import { packSubstrate } from "@/lib/enclosure/codec";
import { resolveEnclosureSubstrate } from "@/lib/enclosure/test-substrate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET() {
  try {
    const substrate = resolveEnclosureSubstrate();
    return NextResponse.json(packSubstrate(substrate), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The enclosure substrate could not be built.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
