import { NextResponse } from "next/server";
import { chunkById, lastBuiltStage } from "@/lib/interpretation/lab/read-chunks";
import { warmChunkStage, warmDrawingProduction } from "@/lib/interpretation/lab/warm-production";
import { chunkIdFromSource, isChunkSlicingSource, loadChunkSlicingModel } from "@/lib/slicing/chunk-model-source";
import { cachedPreview } from "@/lib/slicing/cache";
import { warmA07Preview } from "@/lib/slicing/preview-source";
import { readEvaluatedCatalogue, saveEvaluatedSlice } from "@/lib/slicing/definitions";
import { evaluateSlice } from "@/lib/slicing/evaluate";
import { summarizeSlice } from "@/lib/slicing/evaluated-slice";
import { cuttingFrame } from "@/lib/slicing/plane";
import type { PlaneSpec, ScopeRequest, SliceScope, SliceType } from "@/lib/slicing/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

function isScope(value: unknown): value is SliceScope {
  return value === "whole-building" || value === "selected-chunks" || value === "room-program";
}

/** New chunk cuts get their own ids. S01 and the other A07 ids are never reused. */
function chunkSliceId(model: `chunk:${string}`, requested: unknown) {
  const prefix = `${model.slice("chunk:".length)}-`;
  const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+)$`);
  if (typeof requested === "string" && pattern.test(requested)) return requested;
  let max = 0;
  for (const slice of readEvaluatedCatalogue().slices) {
    const match = pattern.exec(slice.sliceId);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}${String(max + 1).padStart(2, "0")}`;
}

export async function GET() {
  const document = readEvaluatedCatalogue();
  return NextResponse.json(document, { headers });
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as {
      name?: unknown;
      scope?: unknown;
      elementIds?: unknown;
      roomId?: unknown;
      type?: unknown;
      offsetFt?: unknown;
      rotationY?: unknown;
      showSubject?: unknown;
      showContext?: unknown;
      keepNormalSide?: unknown;
      sliceId?: unknown;
      model?: unknown;
    };
    const chunkModel = typeof body.model === "string" && isChunkSlicingSource(body.model) ? body.model : null;
    if (chunkModel) {
      await warmDrawingProduction();
      const chunk = chunkById(chunkIdFromSource(chunkModel));
      if (chunk) await warmChunkStage(chunk, lastBuiltStage(chunk));
    } else {
      await warmA07Preview();
    }
    if (!isScope(body.scope)) return NextResponse.json({ error: "Scope must be whole-building, selected-chunks, or room-program." }, { status: 400, headers });
    if (body.type !== "horizontal" && body.type !== "vertical") return NextResponse.json({ error: "Cut type must be horizontal or vertical." }, { status: 400, headers });
    const offsetFt = Number(body.offsetFt);
    const rotationY = Number(body.rotationY);
    if (!Number.isFinite(offsetFt) || !Number.isFinite(rotationY)) return NextResponse.json({ error: "Offset and rotation must be numbers." }, { status: 400, headers });
    const elementIds = Array.isArray(body.elementIds) ? body.elementIds.filter((item): item is string => typeof item === "string") : [];
    const roomId = typeof body.roomId === "string" ? body.roomId : null;
    const scope: ScopeRequest = { scope: body.scope, elementIds, roomId };
    const type = body.type as SliceType;
    const planeSpec: PlaneSpec = { type, offsetFt, rotationY: type === "horizontal" ? 0 : rotationY };
    const model = chunkModel ? loadChunkSlicingModel(chunkModel) : cachedPreview();
    const showContext = body.showContext === true && body.scope !== "whole-building";
    const evaluation = evaluateSlice(model, scope, planeSpec, body.scope !== "whole-building");
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 80) : type === "horizontal" ? "Floor plan" : "Section";
    const sliceId = chunkModel
      ? chunkSliceId(chunkModel, body.sliceId)
      : (typeof body.sliceId === "string" && /^S\d+$/.test(body.sliceId) ? body.sliceId : undefined);
    const record = saveEvaluatedSlice({
      name,
      scope,
      showSubject: body.showSubject !== false,
      showContext,
      keepNormalSide: body.keepNormalSide === true,
      evaluation,
      frame: cuttingFrame(planeSpec, model.anchor).frame,
      model,
      sliceId,
    });
    return NextResponse.json({ record: summarizeSlice(record, model.sourceRevision), note: "Preview slice. sourceFinalModelRevisionId is null because this is not the Final Enclosed Model." }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The slice could not be saved.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
