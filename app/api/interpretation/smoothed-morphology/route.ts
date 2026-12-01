import { NextResponse } from "next/server";
import { readSmoothedMorphology, readSmoothedPart, updateSmoothedMorphology } from "@/lib/interpretation/smoothed-morphology";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  try {
    const part = new URL(request.url).searchParams.get("part");
    if (part) return NextResponse.json(readSmoothedPart(part), { headers });
    const morphology = readSmoothedMorphology();
    return NextResponse.json(morphology ?? { status: "absent", approved: false, operations: [], parts: [], message: "No smoothed morphology is saved." }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The smoothed morphology could not be read.";
    return NextResponse.json({ error: message }, { status: 500, headers });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { action?: unknown };
    return NextResponse.json(updateSmoothedMorphology(body), { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The smoothed morphology could not be updated.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
