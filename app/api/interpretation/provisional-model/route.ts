import { NextResponse } from "next/server";
import { PipelineError } from "@/lib/interpretation/pipeline/contracts";
import { readProvisionalModel } from "@/lib/interpretation/pipeline/provisional-model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    return NextResponse.json(await readProvisionalModel(), { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The provisional model could not be read.";
    const code = caught instanceof PipelineError ? caught.code : "provisional-model";
    const status = code === "no-assembly" ? 409 : 400;
    return NextResponse.json({ error: message, code }, { status, headers });
  }
}
