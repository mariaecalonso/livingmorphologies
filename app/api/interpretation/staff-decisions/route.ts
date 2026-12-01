import { NextResponse } from "next/server";
import { readStaffDecisions, updateStaffDecisions } from "@/lib/interpretation/staff-decisions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    const decisions = readStaffDecisions();
    return NextResponse.json(decisions ?? { status: "absent", approved: false, operations: [], parts: [], message: "No staff decisions are saved." }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The staff decisions could not be read.";
    return NextResponse.json({ error: message }, { status: 500, headers });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { action?: unknown };
    return NextResponse.json(updateStaffDecisions(body), { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The staff decisions could not be updated.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
