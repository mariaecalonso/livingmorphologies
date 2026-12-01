import { NextResponse } from "next/server";
import { croppedFloorPlate, displayedGroundPlate } from "@/lib/interpretation/spaces-floor-mesh";
import { readSpacesDraft, updateSpacesDraft, type SpacesDraft } from "@/lib/interpretation/spaces-prototype";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

async function withPlate(draft: SpacesDraft) {
  try {
    return { ...draft, plate: await displayedGroundPlate(draft) };
  } catch (caught) {
    console.error(caught);
    return { ...draft, plate: null };
  }
}

export async function GET(request: Request) {
  try {
    const crop = new URL(request.url).searchParams.get("crop");
    if (crop) {
      const draft = readSpacesDraft();
      const zoneIds = crop.split(",").map((id) => id.trim()).filter(Boolean);
      const plate = await croppedFloorPlate(draft.zoneIds, zoneIds);
      return NextResponse.json({ plate }, { headers });
    }
    return NextResponse.json(await withPlate(readSpacesDraft()), { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The spaces draft could not be read.";
    return NextResponse.json({ error: message }, { status: 500, headers });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { action?: unknown; id?: unknown; offsetFt?: unknown };
    return NextResponse.json(await withPlate(updateSpacesDraft(body)), { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The spaces draft could not be saved.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
