import { NextResponse } from "next/server";
import { presentDrawing } from "@/lib/drawing/compose";
import { drawingSourceId, drawingStore } from "@/lib/drawing/geometry-source";
import { readEvaluatedSlice } from "@/lib/drawing/handoff";
import { DRAWING_LAYER_CONTROLS } from "@/lib/drawing/layers";
import { readDrawingOverlay, sameSheetFrame, sheetFrameOf, writeDrawingOverlay, type DrawingEditing, type DrawingGroup } from "@/lib/drawing/overlays";
import { assetById } from "@/lib/drawing/assets";
import { readDrawingRecords } from "@/lib/drawing/records";
import { readEvaluatedSlice as readStoredSlice } from "@/lib/slicing/definitions";
import { profileLayerDefaults, representationOverrideOf } from "@/lib/drawing/representation";
import { clampFurnitureParameters, familyOf, FURNITURE_ASSET_VERSION, isParametricAsset } from "@/lib/drawing/furniture-geometry";
import { DRAWING_ELEMENT_KINDS, type DrawingElement } from "@/lib/drawing/symbols";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LAYER_IDS = new Set<string>(DRAWING_LAYER_CONTROLS.map((layer) => layer.id));
const KINDS = new Set<string>(DRAWING_ELEMENT_KINDS);

function elementsOf(value: unknown): DrawingElement[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return [];
  const elements: DrawingElement[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const element = item as DrawingElement;
    if (typeof element.id !== "string" || !/^el-[a-z0-9-]+$/i.test(element.id)) continue;
    if (!KINDS.has(element.kind)) continue;
    if (!Number.isFinite(element.x) || !Number.isFinite(element.y) || !Number.isFinite(element.rotation)) continue;
    const next: DrawingElement = {
      id: element.id,
      kind: element.kind,
      x: element.x,
      y: element.y,
      rotation: element.rotation,
    };
    if (typeof element.x2 === "number" && Number.isFinite(element.x2)) next.x2 = element.x2;
    if (typeof element.y2 === "number" && Number.isFinite(element.y2)) next.y2 = element.y2;
    if (typeof element.text === "string") next.text = element.text.slice(0, 160);
    if (typeof element.assetId === "string" && (assetById(element.assetId) || isParametricAsset(element.assetId))) next.assetId = element.assetId;
    const family = familyOf(next);
    if (family) {
      next.parameters = clampFurnitureParameters(element.parameters, family);
      next.assetVersion = element.assetVersion === FURNITURE_ASSET_VERSION ? FURNITURE_ASSET_VERSION : FURNITURE_ASSET_VERSION;
    }
    if (element.space === "world" && element.world && [element.world.x, element.world.y, element.world.z, element.world.yaw].every((item) => typeof item === "number" && Number.isFinite(item))) {
      next.space = "world";
      next.world = { x: element.world.x, y: element.world.y, z: element.world.z, yaw: element.world.yaw };
    } else if (element.space === "sheet") next.space = "sheet";
    if (typeof element.groupId === "string" && /^grp-[a-z0-9-]+$/i.test(element.groupId)) next.groupId = element.groupId;
    if (element.locked === true) next.locked = true;
    elements.push(next);
  }
  return elements;
}

function visibilityOf(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const visibility: Partial<Record<string, boolean>> = {};
  for (const [id, visible] of Object.entries(value)) {
    if (!LAYER_IDS.has(id) || typeof visible !== "boolean") continue;
    visibility[id] = visible;
  }
  return visibility;
}

function manualVisibility(value: unknown, scope: string | null) {
  const incoming = visibilityOf(value);
  if (!incoming) return undefined;
  const defaults = profileLayerDefaults(scope);
  const manual: Partial<Record<string, boolean>> = {};
  for (const [id, visible] of Object.entries(incoming)) {
    if (visible !== (defaults[id] !== false)) manual[id] = visible;
  }
  return manual;
}

function editingOf(value: unknown): DrawingEditing | undefined {
  if (!value || typeof value !== "object") return undefined;
  const editing = value as DrawingEditing;
  const snapFt = typeof editing.snapFt === "number" && editing.snapFt > 0 && editing.snapFt <= 20 ? editing.snapFt : 1;
  return { snap: editing.snap === true, align: editing.align === true, snapFt };
}

function groupsOf(value: unknown): DrawingGroup[] {
  if (!Array.isArray(value)) return [];
  const groups: DrawingGroup[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const group = item as DrawingGroup;
    if (typeof group.id !== "string" || !/^grp-[a-z0-9-]+$/i.test(group.id)) continue;
    groups.push({ id: group.id, name: typeof group.name === "string" ? group.name.slice(0, 40) : "Group", locked: group.locked === true });
  }
  return groups;
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as {
    drawingId?: unknown;
    basedOnRevision?: unknown;
    drawingType?: unknown;
    elements?: unknown;
    visibility?: unknown;
    representation?: unknown;
    resetRepresentation?: unknown;
    editing?: unknown;
    groups?: unknown;
    source?: unknown;
  } | null;
  const store = drawingStore(drawingSourceId(typeof body?.source === "string" ? body.source : new URL(request.url).searchParams.get("source")));
  const drawingId = typeof body?.drawingId === "string" && /^D(?:T)?\d+$/.test(body.drawingId) ? body.drawingId : "";
  const record = drawingId ? readDrawingRecords(store.drawingFile).find((item) => item.drawingId === drawingId) : undefined;
  if (!record) return NextResponse.json({ error: "That drawing is not in the catalogue." }, { status: 404 });
  const current = readDrawingOverlay(drawingId, store.overlayDir);
  const elements = elementsOf(body?.elements);
  const drawingType = body?.drawingType === "section" || body?.drawingType === "floor-plan"
    ? body.drawingType
    : current.drawingType ?? record.drawingType;
  const stored = readStoredSlice(record.sourceSliceId, store.sliceFile);
  const scope = stored?.scope ?? null;
  const liveFrame = stored ? sheetFrameOf(readEvaluatedSlice(stored)) : null;
  const sheetFrame = current.sheetFrame && liveFrame && !sameSheetFrame(current.sheetFrame, liveFrame)
    ? current.sheetFrame
    : liveFrame ?? current.sheetFrame;
  writeDrawingOverlay({
    ...current,
    drawingId,
    basedOnRevision: typeof body?.basedOnRevision === "number" ? body.basedOnRevision : record.revision,
    drawingType,
    elements: elements ?? current.elements,
    visibility: body?.visibility !== undefined ? manualVisibility(body.visibility, scope) : current.visibility,
    representation: body?.resetRepresentation === true ? undefined : body?.representation !== undefined ? representationOverrideOf(body.representation) : current.representation,
    editing: body?.editing !== undefined ? editingOf(body.editing) ?? current.editing : current.editing,
    groups: body?.groups !== undefined ? groupsOf(body.groups) : current.groups,
    sheetFrame,
    furniture: current.furniture,
    entourage: current.entourage,
    annotations: current.annotations,
  }, store.overlayDir);
  const presented = presentDrawing(record.sourceSliceId, store);
  return NextResponse.json(presented, { headers: { "Cache-Control": "no-store" } });
}
