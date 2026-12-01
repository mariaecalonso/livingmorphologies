import { NextResponse } from "next/server";
import { buildProgramAssignment, saveAssignmentOverride } from "@/lib/enclosure/program-assignment-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  try {
    return NextResponse.json(buildProgramAssignment(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The program assignment could not be read.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { occupancyId?: string; roomId?: string | null };
    if (!body.occupancyId) return NextResponse.json({ error: "A cluster is required." }, { status: 400 });
    saveAssignmentOverride(body.occupancyId, body.roomId ?? null);
    return NextResponse.json(buildProgramAssignment());
  } catch (error) {
    const message = error instanceof Error ? error.message : "The assignment could not be saved.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
