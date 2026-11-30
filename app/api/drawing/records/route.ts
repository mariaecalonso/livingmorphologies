import { NextResponse } from "next/server";
import { readDrawingRecords } from "@/lib/drawing/records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ drawings: readDrawingRecords() }, { headers: { "Cache-Control": "no-store" } });
}
