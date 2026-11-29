import { NextResponse } from "next/server";
import { readEvaluatedCatalogue } from "@/lib/slicing/definitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

/** Authoritative evaluated-slice catalogue. Drawing consumes this and does not recalculate the cut. */
export async function GET() {
  return NextResponse.json(readEvaluatedCatalogue(), { headers });
}
