import { NextResponse } from "next/server";
import { readDrawingArtifact } from "@/lib/drawing/artifacts";
import { presentDrawing } from "@/lib/drawing/compose";
import {
  clampPixelsPerFoot,
  contentSlot,
  frameAtScale,
  parseViewBox,
  scopePixelsPerFoot,
  setPixelsPerFoot,
  type CompositionFrame,
  type PresentationSlot,
  type SheetWindow,
} from "@/lib/drawing/framing";
import { renderPresentationSvg, sheetForItem } from "@/lib/drawing/presentation-sheet";
import {
  appendComposition,
  readPresentations,
  upsertScaleGroup,
  upsertSequence,
  PRESENTATIONS_PATH,
  type CompositionKind,
  type DrawingComposition,
  type PresentationSequence,
  type ScaleGroup,
} from "@/lib/drawing/presentations";
import { drawingSourceId, drawingStore } from "@/lib/drawing/geometry-source";
import { readDrawingRecords } from "@/lib/drawing/records";
import { readEvaluatedSlice as readStoredSlice } from "@/lib/slicing/definitions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function kindOf(value: unknown): CompositionKind {
  return value === "narrative" || value === "comparative" ? value : "single";
}

function scopeOf(value: unknown): ScaleGroup["scope"] | null {
  return value === "whole-building" || value === "selected-chunks" || value === "room-program" ? value : null;
}

function boxOf(value: unknown, origin: "slot" | "view"): PresentationSlot | SheetWindow | null {
  if (!value || typeof value !== "object") return null;
  const box = value as { x?: unknown; y?: unknown; minX?: unknown; minY?: unknown; width?: unknown; height?: unknown };
  const x = origin === "slot" ? box.x : box.minX;
  const y = origin === "slot" ? box.y : box.minY;
  if (![x, y, box.width, box.height].every((item) => typeof item === "number" && Number.isFinite(item))) return null;
  if (Number(box.width) <= 0 || Number(box.height) <= 0) return null;
  return origin === "slot"
    ? { x: Number(x), y: Number(y), width: Number(box.width), height: Number(box.height) }
    : { minX: Number(x), minY: Number(y), width: Number(box.width), height: Number(box.height) };
}

/** Keeps a shared scale. An already matching window keeps its clip position. */
function alignFrame(slot: PresentationSlot, view: SheetWindow, pixelsPerFoot: number, scaleGroupId: string | null): CompositionFrame {
  const scale = clampPixelsPerFoot(pixelsPerFoot);
  const width = slot.width / scale;
  const height = slot.height / scale;
  const matched = Math.abs(view.width - width) / width < 0.001 && Math.abs(view.height - height) / height < 0.001;
  const centerX = view.minX + view.width / 2;
  const centerY = view.minY + view.height / 2;
  return {
    scaleGroupId,
    pixelsPerFoot: scale,
    slot,
    view: matched ? { minX: view.minX, minY: view.minY, width, height } : { minX: centerX - width / 2, minY: centerY - height / 2, width, height },
  };
}

function storeFor(request: Request, bodySource?: unknown) {
  const url = new URL(request.url);
  const raw = typeof bodySource === "string" ? bodySource : url.searchParams.get("source");
  const source = drawingSourceId(raw);
  const store = drawingStore(source);
  return { source, store, presentations: store.presentationFile ?? PRESENTATIONS_PATH };
}

export async function GET(request: Request) {
  const { presentations } = storeFor(request);
  return NextResponse.json(readPresentations(presentations), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as {
    preview?: unknown;
    scaleGroup?: { name?: unknown; scope?: unknown; pixelsPerFoot?: unknown };
    sequence?: { id?: unknown; name?: unknown; compositionIds?: unknown };
    composition?: {
      reviseFrom?: unknown;
      kind?: unknown;
      drawingIds?: unknown;
      title?: unknown;
      narrative?: unknown;
      name?: unknown;
      pixelsPerFoot?: unknown;
      scaleGroupId?: unknown;
      frames?: unknown;
    };
    source?: unknown;
  } | null;
  const { store, presentations } = storeFor(request, body?.source);

  if (body?.scaleGroup) {
    const scope = scopeOf(body.scaleGroup.scope);
    if (!scope || typeof body.scaleGroup.pixelsPerFoot !== "number") {
      return NextResponse.json({ error: "A scale group needs a scope and a pixels-per-foot value." }, { status: 400 });
    }
    const group: ScaleGroup = {
      id: `sg-${scope}`,
      name: typeof body.scaleGroup.name === "string" && body.scaleGroup.name.trim() ? body.scaleGroup.name.trim().slice(0, 80) : scope,
      scope,
      pixelsPerFoot: clampPixelsPerFoot(body.scaleGroup.pixelsPerFoot),
    };
    return NextResponse.json(upsertScaleGroup(group, presentations), { headers: { "Cache-Control": "no-store" } });
  }

  if (body?.sequence) {
    const ids = Array.isArray(body.sequence.compositionIds)
      ? body.sequence.compositionIds.filter((id): id is string => typeof id === "string" && /^c-[a-z0-9-]+$/i.test(id))
      : [];
    const sequence: PresentationSequence = {
      id: typeof body.sequence.id === "string" && /^seq-[a-z0-9-]+$/i.test(body.sequence.id) ? body.sequence.id : `seq-${Date.now().toString(36)}`,
      name: typeof body.sequence.name === "string" && body.sequence.name.trim() ? body.sequence.name.trim().slice(0, 80) : "Sequence",
      compositionIds: ids,
    };
    return NextResponse.json(upsertSequence(sequence, presentations), { headers: { "Cache-Control": "no-store" } });
  }

  const requestComposition = body?.composition;
  const kind = kindOf(requestComposition?.kind);
  const catalogue = readPresentations(presentations);
  const source = typeof requestComposition?.reviseFrom === "string"
    ? catalogue.compositions.find((item) => item.id === requestComposition.reviseFrom) ?? null
    : null;
  const drawingIds = source
    ? source.items.map((item) => item.drawingId)
    : Array.isArray(requestComposition?.drawingIds)
      ? requestComposition.drawingIds.filter((id): id is string => typeof id === "string")
      : [];
  const records = readDrawingRecords(store.drawingFile).filter((record) => drawingIds.includes(record.drawingId));
  const chosen = (source ? source.items.map((item) => records.find((record) => record.drawingId === item.drawingId)).filter((record) => !!record) : records)
    .slice(0, kind === "comparative" ? 2 : 1);
  if (!chosen.length) return NextResponse.json({ error: "Choose a saved drawing." }, { status: 400 });

  const scopes = chosen.map((record) => readStoredSlice(record.sourceSliceId, store.sliceFile)?.scope ?? "room-program");
  const requestedGroup = typeof requestComposition?.scaleGroupId === "string"
    ? catalogue.scaleGroups.find((group) => group.id === requestComposition.scaleGroupId) ?? null
    : null;
  const scopeGroup = catalogue.scaleGroups.find((group) => group.scope === scopes[0]) ?? null;
  const pixelsPerFoot = clampPixelsPerFoot(typeof requestComposition?.pixelsPerFoot === "number"
    ? requestComposition.pixelsPerFoot
    : requestedGroup?.pixelsPerFoot ?? scopeGroup?.pixelsPerFoot ?? scopePixelsPerFoot(scopes[0]));
  const scaleGroupId = requestedGroup?.id ?? (scopes.length === 1 ? scopeGroup?.id ?? null : null);
  const frames = Array.isArray(requestComposition?.frames) ? requestComposition.frames : [];

  const items = chosen.map((record, index) => {
    const previous = source?.items.find((item) => item.drawingId === record.drawingId);
    const presented = previous ? null : presentDrawing(record.sourceSliceId, store);
    const artifact = readDrawingArtifact(record.drawingId, previous?.revision ?? record.revision, store.artifactDir);
    const viewBox = artifact ? parseViewBox(artifact.svg) : null;
    const incoming = frames.find((item) => item && typeof item === "object" && (item as { drawingId?: unknown }).drawingId === record.drawingId) as { slot?: unknown; view?: unknown } | undefined;
    const slot = boxOf(incoming?.slot, "slot") as PresentationSlot | null;
    const view = boxOf(incoming?.view, "view") as SheetWindow | null;
    const sourceView = previous?.sourceView ?? viewBox;
    const fallback = sourceView ? frameAtScale(sourceView, contentSlot(kind, index), pixelsPerFoot, scaleGroupId) : null;
    const frame = slot && view
      ? alignFrame(slot, view, pixelsPerFoot, scaleGroupId)
      : previous
        ? setPixelsPerFoot({ ...previous.frame, scaleGroupId }, pixelsPerFoot)
        : fallback;
    if (!frame || !sourceView || (!previous && !presented)) return null;
    return {
      drawingId: record.drawingId,
      sliceId: previous?.sliceId ?? record.sourceSliceId,
      revision: previous?.revision ?? record.revision,
      drawingType: previous?.drawingType ?? record.drawingType,
      scope: previous?.scope ?? scopes[index],
      sourceView,
      elements: previous?.elements ?? presented?.elements ?? [],
      visibility: previous?.visibility ?? presented?.visibility ?? {},
      representation: previous?.representation ?? presented?.representation,
      frame,
      caption: previous?.caption ?? record.drawingId,
    };
  }).filter((item) => item !== null);

  if (!items.length || items.some((item) => item.frame.pixelsPerFoot !== pixelsPerFoot)) {
    return NextResponse.json({ error: "The composition needs a drawing and one shared scale." }, { status: 400 });
  }
  const now = new Date().toISOString();
  const composition: DrawingComposition = {
    id: `c-${Date.now().toString(36)}`,
    name: typeof requestComposition?.name === "string" && requestComposition.name.trim() ? requestComposition.name.trim().slice(0, 80) : chosen[0].drawingId,
    kind,
    pixelsPerFoot,
    scaleGroupId,
    revisedFrom: source?.id ?? null,
    title: typeof requestComposition?.title === "string" ? requestComposition.title.slice(0, 120) : source?.title ?? chosen[0].drawingId,
    narrative: typeof requestComposition?.narrative === "string" ? requestComposition.narrative.slice(0, 600) : source?.narrative ?? "",
    createdAt: now,
    updatedAt: now,
    items,
  };

  if (body?.preview === true) {
    const sheets = composition.items.map((item) => sheetForItem(item, store.artifactDir));
    if (sheets.some((sheet) => !sheet)) return NextResponse.json({ error: "A pinned drawing revision is missing." }, { status: 404 });
    return NextResponse.json({
      composition,
      svg: renderPresentationSvg(composition, sheets.filter((sheet): sheet is string => !!sheet)),
    }, { headers: { "Cache-Control": "no-store" } });
  }

  return NextResponse.json(appendComposition(composition, presentations), { headers: { "Cache-Control": "no-store" } });
}
