import { NextResponse } from "next/server";
import { readChunkDecisions, updateChunkDecisions } from "@/lib/interpretation/chunk-decisions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    const decisions = readChunkDecisions();
    return NextResponse.json(decisions ?? { status: "absent", approved: false, operations: [], parts: [], message: "No chunk decisions are saved." }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The chunk decisions could not be read.";
    return NextResponse.json({ error: message }, { status: 500, headers });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { action?: unknown };
    return NextResponse.json(updateChunkDecisions(body), { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The chunk decisions could not be updated.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
