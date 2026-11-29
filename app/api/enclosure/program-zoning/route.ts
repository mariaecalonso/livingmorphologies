import { NextResponse } from "next/server";
import { programSamples, readStoredZoning, storePocketPrograms, zoningLegend } from "@/lib/enclosure/program-zoning-source";
import type { PocketSeed } from "@/lib/enclosure/program-zoning";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const samples = programSamples();
  return NextResponse.json({
    legend: zoningLegend(samples),
    stored: readStoredZoning(),
    samples,
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { pockets?: PocketSeed[] };
    const seeds = Array.isArray(body.pockets) ? body.pockets.slice(0, 120) : [];
    const clean = seeds.flatMap((seed) => {
      if (!seed || !Number.isFinite(seed.x) || !Number.isFinite(seed.y) || !Number.isFinite(seed.z)) return [];
      return [seed];
    });
    return NextResponse.json(storePocketPrograms(clean));
  } catch (error) {
    const message = error instanceof Error ? error.message : "The program pockets could not be stored.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
