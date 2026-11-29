import { NextResponse } from "next/server";
import { resolveDownstreamPipeline } from "@/lib/skill5/downstream-pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  return NextResponse.json({
    ...resolveDownstreamPipeline().slicing,
    lineageOnly: true,
    geometryCatalogue: "data/skill5/evaluated-slices.json",
  }, { headers });
}

export async function POST() {
  return NextResponse.json({
    error: "Cut geometry is stored in the evaluated-slice catalogue. This lineage route does not publish a slice.",
  }, { status: 409, headers });
}
