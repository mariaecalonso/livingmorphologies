import { NextResponse } from "next/server";
import { resolveDownstreamPipeline } from "@/lib/skill5/downstream-pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  const resolved = resolveDownstreamPipeline();
  return NextResponse.json({
    ...resolved.drawing,
    lineageOnly: true,
    geometryCatalogue: "data/skill5/evaluated-slices.json",
    drawingRecords: "data/skill5/drawings.json",
    siteContext: resolved.siteContext,
  }, { headers });
}

export async function POST() {
  return NextResponse.json({
    error: "Drawing records cite evaluated slices. This lineage route does not store a second catalogue.",
  }, { status: 409, headers });
}
