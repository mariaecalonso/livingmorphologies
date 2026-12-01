import { NextResponse } from "next/server";
import { readSpacesDraft } from "@/lib/interpretation/spaces-prototype";
import { readWorkingChunkView, updateWorkingChunk, WorkingChunkError } from "@/lib/interpretation/working-chunk";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withGroundFloor(view: Awaited<ReturnType<typeof readWorkingChunkView>>) {
  const draft = readSpacesDraft();
  const proposal = draft.proposals.find((item) => item.id === draft.selectedId) ?? draft.proposals[0];
  return {
    ...view,
    groundFloor: proposal
      ? {
        chunkId: draft.chunkId,
        elementKind: draft.elementKind,
        roomRefs: draft.roomRefs,
        zoneIds: draft.zoneIds,
        areaSf: proposal.areaSf,
        clearanceFt: proposal.clearanceFt,
        offsetFt: proposal.offsetFt,
        cellCount: proposal.cells.length,
        status: draft.status,
      }
      : null,
  };
}

export async function GET() {
  try {
    return NextResponse.json(withGroundFloor(await readWorkingChunkView()), { headers: { "Cache-Control": "no-store" } });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The working scope could not be read.";
    const status = caught instanceof WorkingChunkError ? caught.status : 500;
    return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as { action?: unknown; roomId?: unknown; name?: unknown; zoneIds?: unknown; occupancyIds?: unknown; roomRefs?: unknown; zoneId?: unknown; occupancyId?: unknown };
    updateWorkingChunk(body);
    return NextResponse.json(withGroundFloor(await readWorkingChunkView()), { headers: { "Cache-Control": "no-store" } });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The working scope could not be saved.";
    const status = caught instanceof WorkingChunkError ? caught.status : 400;
    return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
