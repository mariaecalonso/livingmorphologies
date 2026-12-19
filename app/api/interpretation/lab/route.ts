import { NextResponse } from "next/server";
import { readBoundaryIdentity } from "@/lib/interpretation/lab/load-boundary";
import { readChunkCatalogue } from "@/lib/interpretation/lab/read-chunks";
import { warmInterpretationLab } from "@/lib/interpretation/lab/warm-production";

export const runtime = "nodejs";
export const revalidate = 300;

const headers = { "Cache-Control": "public, max-age=300, s-maxage=300" };

export async function GET() {
  try {
    await warmInterpretationLab();
    const catalogue = readChunkCatalogue();
    const boundary = readBoundaryIdentity();
    return NextResponse.json({
      ...catalogue,
      boundary: { version: boundary.version, status: boundary.status, hash: boundary.hash },
    }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The chunk catalogue could not be read.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
