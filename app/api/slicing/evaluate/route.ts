import { NextResponse } from "next/server";
import { chunkById, lastBuiltStage } from "@/lib/interpretation/lab/read-chunks";
import { warmChunkStage, warmDrawingProduction } from "@/lib/interpretation/lab/warm-production";
import { chunkIdFromSource, isChunkSlicingSource, loadChunkSlicingModel } from "@/lib/slicing/chunk-model-source";
import { cachedPreview } from "@/lib/slicing/cache";
import { evaluateSlice } from "@/lib/slicing/evaluate";
import { warmA07Preview } from "@/lib/slicing/preview-source";
import type { PlaneSpec, ScopeRequest, SliceScope, SliceType } from "@/lib/slicing/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Live cut of the preview assembly. Contours stay in site feet. */
const headers = { "Cache-Control": "no-store" };

function isScope(value: unknown): value is SliceScope {
  return value === "whole-building" || value === "selected-chunks" || value === "room-program";
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as {
      scope?: unknown;
      elementIds?: unknown;
      roomId?: unknown;
      type?: unknown;
      offsetFt?: unknown;
      rotationY?: unknown;
      showContext?: unknown;
      model?: unknown;
    };
    if (!isScope(body.scope)) return NextResponse.json({ error: "Scope must be whole-building, selected-chunks, or room-program." }, { status: 400, headers });
    if (body.type !== "horizontal" && body.type !== "vertical") return NextResponse.json({ error: "Cut type must be horizontal or vertical." }, { status: 400, headers });
    const offsetFt = Number(body.offsetFt);
    const rotationY = Number(body.rotationY);
    if (!Number.isFinite(offsetFt) || !Number.isFinite(rotationY)) return NextResponse.json({ error: "Offset and rotation must be numbers in feet and radians." }, { status: 400, headers });
    const elementIds = Array.isArray(body.elementIds) ? body.elementIds.filter((item): item is string => typeof item === "string") : [];
    const scope: ScopeRequest = {
      scope: body.scope,
      elementIds,
      roomId: typeof body.roomId === "string" ? body.roomId : null,
    };
    const plane: PlaneSpec = { type: body.type as SliceType, offsetFt, rotationY: body.type === "horizontal" ? 0 : rotationY };
    const requested = typeof body.model === "string" ? body.model : "";
    if (isChunkSlicingSource(requested)) {
      await warmDrawingProduction();
      const chunk = chunkById(chunkIdFromSource(requested));
      if (chunk) await warmChunkStage(chunk, lastBuiltStage(chunk));
    } else {
      await warmA07Preview();
    }
    const model = isChunkSlicingSource(requested) ? loadChunkSlicingModel(requested) : cachedPreview();
    const evaluation = evaluateSlice(model, scope, plane, body.scope !== "whole-building");
    return NextResponse.json({
      sourceKind: model.sourceKind,
      sourceRevision: model.sourceRevision,
      finalEnclosedModelRevisionId: null,
      units: model.units,
      axes: model.axes,
      plane: evaluation.plane,
      counts: evaluation.counts,
      membership: evaluation.membership.map((item) => ({ id: item.id, role: item.role })),
      contours: evaluation.contours,
    }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The slice could not be evaluated.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
