import { NextResponse } from "next/server";
import { readDrawingRecords } from "@/lib/drawing/records";

export const runtime = "nodejs";
export const revalidate = 300;

export async function GET() {
  return NextResponse.json({ drawings: readDrawingRecords() }, { headers: { "Cache-Control": "public, max-age=300, s-maxage=300" } });
}
