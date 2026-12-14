import { NextResponse } from "next/server";
import { compareCurrentGenerator } from "@/lib/skill3/experiments/generator-compare";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export function GET(request: Request) {
  const url = new URL(request.url);
  const archetypeId = url.searchParams.get("archetype") ?? "";
  const candidateId = Number(url.searchParams.get("candidate"));
  const continuationId = url.searchParams.get("continuation") ?? "";
  if (!archetypeId || !Number.isInteger(candidateId) || !/^N\d{2}$/.test(continuationId)) {
    return NextResponse.json({ error: "The comparison needs an archetype, candidate, and continuation." }, { status: 400 });
  }
  try {
    return NextResponse.json(compareCurrentGenerator(archetypeId, candidateId, continuationId));
  } catch (caught) {
    const error = caught instanceof Error ? caught.message : "The current generator could not be read.";
    return NextResponse.json({ error }, { status: 422 });
  }
}
