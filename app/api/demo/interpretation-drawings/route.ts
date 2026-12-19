import { NextResponse } from "next/server";
import { buildDrawingSheet } from "@/lib/drawing/document";
import { projectLinework } from "@/lib/drawing/linework";
import { resolveRepresentation } from "@/lib/drawing/representation";
import { presentOnScreen, renderSheetSvg } from "@/lib/drawing/svg";
import { cachedPreview } from "@/lib/slicing/cache";
import { warmA07Preview } from "@/lib/slicing/preview-source";
import { assembleEvaluatedSlice, type EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import { evaluateSlice } from "@/lib/slicing/evaluate";
import { cuttingFrame } from "@/lib/slicing/plane";
import type { SliceType } from "@/lib/slicing/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

type Cut = { type: SliceType; offsetFt: number; rotationY: number; name: string; sliceId: string };

function draftCut(elementIds: string[], cut: Cut) {
  const model = cachedPreview();
  const scope = { scope: "selected-chunks" as const, elementIds, roomId: null };
  const plane = { type: cut.type, offsetFt: cut.offsetFt, rotationY: cut.type === "horizontal" ? 0 : cut.rotationY };
  const evaluation = evaluateSlice(model, scope, plane, false);
  const frame = cuttingFrame(plane, model.anchor).frame;
  const assembled = assembleEvaluatedSlice({
    name: cut.name,
    scope,
    showSubject: true,
    showContext: false,
    keepNormalSide: false,
    evaluation,
    frame,
    model,
  });
  const slice: EvaluatedSlice = {
    ...assembled.draft,
    sliceId: cut.sliceId,
    createdAt: "chapter-simulation",
    updatedAt: "chapter-simulation",
  };
  return { slice, regions: slice.regions.filter((region) => region.role === "subject").length };
}

function publish(slice: EvaluatedSlice) {
  const settings = resolveRepresentation(null, "selected-chunks");
  const beyond = projectLinework(slice);
  const built = buildDrawingSheet(slice, {
    beyond,
    depth: beyond.depth,
    lineage: "provisional",
  });
  return presentOnScreen(renderSheetSvg(built), settings.screenPx);
}

/** Chapter drawing pass. The sheets are drafted in memory from the selected chunk and are not saved. */
export async function POST(request: Request) {
  try {
    const body = await request.json() as { elementIds?: unknown };
    const elementIds = Array.isArray(body.elementIds) ? body.elementIds.filter((item): item is string => typeof item === "string") : [];
    await warmA07Preview();
    const model = cachedPreview();
    const chosen = model.elements.filter((element) => elementIds.includes(element.id));
    if (!chosen.length) return NextResponse.json({ error: "The selected chunk is not in the slicing preview." }, { status: 404, headers });
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const element of chosen) {
      minY = Math.min(minY, element.bounds.minY);
      maxY = Math.max(maxY, element.bounds.maxY);
      minZ = Math.min(minZ, element.bounds.minZ);
      maxZ = Math.max(maxZ, element.bounds.maxZ);
    }
    const midY = (minY + maxY) / 2;
    const spanY = Math.max(maxY - minY, 1);
    const station = (minZ + maxZ) / 2 - model.anchor.z;
    const spanZ = Math.max(maxZ - minZ, 1);
    const plan = [0, -0.22, 0.22].map((shift) => draftCut(elementIds, {
      type: "horizontal",
      offsetFt: midY + spanY * shift,
      rotationY: 0,
      name: "Plan",
      sliceId: "chunk-plan",
    })).reduce((best, item) => item.regions > best.regions ? item : best);
    const section = [0, -0.18, 0.18].map((shift) => draftCut(elementIds, {
      type: "vertical",
      offsetFt: station + spanZ * shift,
      rotationY: 0,
      name: "Section",
      sliceId: "chunk-section",
    })).reduce((best, item) => item.regions > best.regions ? item : best);
    const sheets = [
      { sliceId: "chunk-section", name: "Section", type: "section" as const, scope: "selected-chunks" as const, elementIds, svg: publish(section.slice) },
      { sliceId: "chunk-plan", name: "Plan", type: "floor-plan" as const, scope: "selected-chunks" as const, elementIds, svg: publish(plan.slice) },
    ];
    return NextResponse.json({ sheets }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The chunk drawings could not be drafted.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
