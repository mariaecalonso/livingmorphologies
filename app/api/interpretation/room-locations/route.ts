import { NextResponse } from "next/server";
import { clearRoomLocation, confirmRoomLocation, readRoomLocations, RoomLocationError } from "@/lib/interpretation/room-locations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failure(caught: unknown) {
  const message = caught instanceof Error ? caught.message : "The room locations could not be saved.";
  const status = caught instanceof RoomLocationError ? caught.status : 500;
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  try {
    return NextResponse.json(readRoomLocations(), { headers: { "Cache-Control": "no-store" } });
  } catch (caught) {
    return failure(caught);
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { action?: unknown; roomId?: unknown; zoneIds?: unknown; occupancyIds?: unknown; boundary?: unknown };
    const view = body.action === "clear"
      ? clearRoomLocation(body.roomId)
      : body.action === "confirm"
        ? confirmRoomLocation({
            roomId: body.roomId,
            zoneIds: body.zoneIds,
            occupancyIds: body.occupancyIds,
            boundary: body.boundary,
          })
        : null;
    if (!view) return NextResponse.json({ error: "Choose confirm or clear." }, { status: 400, headers: { "Cache-Control": "no-store" } });
    return NextResponse.json(view, { headers: { "Cache-Control": "no-store" } });
  } catch (caught) {
    return failure(caught);
  }
}
