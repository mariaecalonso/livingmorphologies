import { NextResponse } from "next/server";
import { readChunkSimplification } from "@/lib/interpretation/chunk-simplification";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const level = new URL(request.url).searchParams.get("level");
  if (level !== "moderate" && level !== "strong") {
    return NextResponse.json({ error: "The simplification level is missing." }, { status: 400, headers });
  }
  return NextResponse.json({ level, parts: readChunkSimplification(level) }, { headers });
}
