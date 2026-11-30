"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { assetPreview, DRAWING_ASSETS } from "@/lib/drawing/assets";
import { EXPORT_SCALES } from "@/lib/drawing/physical-svg";
import { assignGroup, duplicateElement, membersOf, moveUnlocked, snapPoint } from "@/lib/drawing/edit";
import { DRAWING_LAYER_CONTROLS, LAYER_GROUPS } from "@/lib/drawing/layers";
import type { DrawingElement, DrawingElementKind } from "@/lib/drawing/symbols";
import styles from "./drawing-studio.module.css";

type Tool = "navigate" | DrawingElementKind;

type SliceRow = {
  sliceId: string;
  name: string;
  type: string;
  scope: "whole-building" | "selected-chunks" | "room-program";
  roomId: string | null;
  elementIds?: string[];
};

function isPlan(type: string) {
  return type === "floor-plan" || type === "horizontal";
}

function isSection(type: string) {
  return type === "section" || type === "vertical";
}

type DrawingRow = {
  drawingId: string;
  sourceSliceId: string;
  revision: number;
  drawingType: "floor-plan" | "section";
  status: string;
};

type SheetBody = {
  svg: string | null;
  drawingId: string | null;
  revision: number | null;
  drawingType: "floor-plan" | "section" | null;
  status: string | null;
  elements: DrawingElement[];
  visibility: Partial<Record<string, boolean>>;
  coordinateStatus?: "current" | "check";
  representation?: GraphicSettings;
  geometry?: { id: string; status: string; note: string }[];
  editing?: { snap: boolean; snapFt: number; align: boolean };
  groups?: { id: string; name: string; locked: boolean }[];
  error?: string;
};

type GraphicSettings = {
  background: string;
  cutMass: string;
  occupied: string;
  enclosure: string;
  surfaceNear: string;
  surfaceFar: string;
  typeScale: number;
  typeWeight: number;
  typeTracking: number;
  typeColor: string;
  contourSpacing: number;
  maxDeviationFt: number;
  maxAreaFraction: number;
  depthMiddle: number;
  depthFar: number;
  depthLowQuantile: number;
  depthHighQuantile: number;
  screenPx: Record<string, number>;
  exportMm: Record<string, number>;
};

const LINE_WEIGHTS: { key: string; label: string }[] = [
  { key: "subject-cut", label: "Cut profile" },
  { key: "subject-hole", label: "Cut hole" },
  { key: "enclosure", label: "Enclosure" },
  { key: "beyond-silhouette", label: "Silhouette" },
  { key: "beyond", label: "Beyond" },
  { key: "chain", label: "Open cut" },
  { key: "secondary", label: "Secondary" },
  { key: "furniture", label: "Furniture" },
  { key: "entourage", label: "Figures" },
  { key: "note", label: "Annotation" },
  { key: "scale", label: "Scale" },
  { key: "arrow", label: "Arrow" },
  { key: "contour", label: "Contour" },
  { key: "context", label: "Context" },
  { key: "context-hole", label: "Context hole" },
];

type Point = { x: number; y: number };
type Camera = { minX: number; minY: number; width: number; height: number };

function readViewBox(svg: string): Camera | null {
  const match = /viewBox="([^"]+)"/.exec(svg);
  if (!match) return null;
  const [minX, minY, width, height] = match[1].trim().split(/[\s,]+/).map(Number);
  if (![minX, minY, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { minX, minY, width, height };
}

function formatViewBox(camera: Camera) {
  const num = (value: number) => String(Math.round(value * 1e4) / 1e4);
  return `${num(camera.minX)} ${num(camera.minY)} ${num(camera.width)} ${num(camera.height)}`;
}

const FURNITURE = DRAWING_ASSETS.filter((asset) => asset.category !== "figure");
const FIGURES = DRAWING_ASSETS.filter((asset) => asset.category === "figure");

function GraphicControls({ graphic, disabled, onChange, onReset }: { graphic: GraphicSettings; disabled: boolean; onChange: (next: GraphicSettings) => void; onReset: () => void }) {
  function color(key: "background" | "cutMass" | "occupied" | "enclosure" | "surfaceNear" | "surfaceFar", value: string) {
    onChange({ ...graphic, [key]: value });
  }
  function screen(key: string, value: number) {
    onChange({ ...graphic, screenPx: { ...graphic.screenPx, [key]: value } });
  }
  function paper(key: string, value: number) {
    onChange({ ...graphic, exportMm: { ...graphic.exportMm, [key]: value } });
  }
  const row = (label: string, control: ReactNode) => (
    <label><span>{label}</span>{control}</label>
  );
  return (
    <details className={styles.graphic}>
      <summary>Graphic</summary>
      <div className={styles.grid}>
        {row("Ground", <input type="color" value={graphic.background} disabled={disabled} onChange={(event) => color("background", event.target.value)} />)}
        {row("Cut", <input type="color" value={graphic.cutMass} disabled={disabled} onChange={(event) => color("cutMass", event.target.value)} />)}
        {row("Occupied", <input type="color" value={graphic.occupied} disabled title="Deferred until a hole has a verified use" />)}
        {row("Enclosure", <input type="color" value={graphic.enclosure} disabled={disabled} onChange={(event) => color("enclosure", event.target.value)} />)}
        {row("Surface near", <input type="color" value={graphic.surfaceNear} disabled title="Reserved for a verified surface fill" />)}
        {row("Surface far", <input type="color" value={graphic.surfaceFar} disabled title="Reserved for a verified surface fill" />)}
        {row("Type scale", <input type="number" min={0.75} max={1.5} step={0.05} value={graphic.typeScale} disabled={disabled} onChange={(event) => onChange({ ...graphic, typeScale: Number(event.target.value) })} />)}
        {row("Type weight", <input type="number" min={200} max={700} step={100} value={graphic.typeWeight} disabled={disabled} onChange={(event) => onChange({ ...graphic, typeWeight: Number(event.target.value) })} />)}
        {row("Tracking", <input type="number" min={0.5} max={2} step={0.05} value={graphic.typeTracking} disabled={disabled} onChange={(event) => onChange({ ...graphic, typeTracking: Number(event.target.value) })} />)}
        {row("Type color", <input type="color" value={graphic.typeColor || "#f2f2ee"} disabled={disabled} onChange={(event) => onChange({ ...graphic, typeColor: event.target.value })} />)}
        {row("Contour ft", <input type="number" min={0} max={20} step={0.5} value={graphic.contourSpacing} disabled={disabled} onChange={(event) => onChange({ ...graphic, contourSpacing: Number(event.target.value) })} />)}
        {row("Depth middle", <input type="number" min={0.2} max={1} step={0.01} value={graphic.depthMiddle} disabled={disabled} onChange={(event) => onChange({ ...graphic, depthMiddle: Number(event.target.value) })} />)}
        {row("Depth far", <input type="number" min={0.2} max={1} step={0.01} value={graphic.depthFar} disabled={disabled} onChange={(event) => onChange({ ...graphic, depthFar: Number(event.target.value) })} />)}
        {row("Depth low", <input type="number" min={0.05} max={0.4} step={0.01} value={graphic.depthLowQuantile} disabled={disabled} onChange={(event) => onChange({ ...graphic, depthLowQuantile: Number(event.target.value) })} />)}
        {row("Depth high", <input type="number" min={0.6} max={0.95} step={0.01} value={graphic.depthHighQuantile} disabled={disabled} onChange={(event) => onChange({ ...graphic, depthHighQuantile: Number(event.target.value) })} />)}
        {row("Deviation ft", <input type="number" min={0.05} max={2} step={0.05} value={graphic.maxDeviationFt} disabled={disabled} onChange={(event) => onChange({ ...graphic, maxDeviationFt: Number(event.target.value) })} />)}
        {row("Area fraction", <input type="number" min={0.005} max={0.08} step={0.005} value={graphic.maxAreaFraction} disabled={disabled} onChange={(event) => onChange({ ...graphic, maxAreaFraction: Number(event.target.value) })} />)}
      </div>
      <div className={styles.weights}>
        <span />
        <span>px</span>
        <span>mm</span>
        {LINE_WEIGHTS.map((item) => (
          <label key={item.key}>
            <span>{item.label}</span>
            <input type="number" min={0} max={12} step={0.1} aria-label={`${item.label} screen pixels`} value={graphic.screenPx[item.key] ?? 0} disabled={disabled} onChange={(event) => screen(item.key, Number(event.target.value))} />
            <input type="number" min={0} max={2} step={0.01} aria-label={`${item.label} export millimetres`} value={graphic.exportMm[item.key] ?? 0} disabled={disabled} onChange={(event) => paper(item.key, Number(event.target.value))} />
          </label>
        ))}
      </div>
      <button className={styles.textButton} type="button" disabled={disabled} onClick={onReset}>Reset preset</button>
    </details>
  );
}

const SOURCE_FILTERS = [
  { id: "all", label: "All" },
  { id: "whole-building", label: "Whole Building" },
  { id: "selected-chunks", label: "Selected Chunks" },
  { id: "room-program", label: "Room Program" },
] as const;

function scopeLabel(scope: string) {
  if (scope === "whole-building") return "Whole Building";
  if (scope === "selected-chunks") return "Selected Chunks";
  if (scope === "room-program") return "Room Program";
  return scope;
}

function kindLabel(kind: DrawingElementKind) {
  return DRAWING_ASSETS.find((item) => item.kind === kind)?.label
    ?? (kind === "room-label" ? "Room label" : kind === "note" ? "Note" : kind === "dimension" ? "Dimension" : kind === "scale-bar" ? "Scale bar" : kind === "research" ? "Research note" : "Section reference");
}

function sheetPoint(svg: SVGSVGElement, clientX: number, clientY: number): Point | null {
  const point = svg.createSVGPoint();
  point.x = clientX;
  point.y = clientY;
  const matrix = svg.getScreenCTM();
  if (!matrix) return null;
  const local = point.matrixTransform(matrix.inverse());
  return { x: local.x, y: -local.y };
}

function reach(kind: DrawingElementKind) {
  const asset = DRAWING_ASSETS.find((item) => item.kind === kind);
  if (asset) return Math.max(asset.widthFt, asset.depthFt) / 2 + 0.8;
  if (kind === "dimension" || kind === "section-reference" || kind === "scale-bar") return 2.5;
  return 2.4;
}

function distanceToSegment(point: Point, start: Point, end: Point) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = dx * dx + dy * dy;
  if (length < 1e-6) return Math.hypot(point.x - start.x, point.y - start.y);
  const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / length));
  return Math.hypot(point.x - (start.x + dx * t), point.y - (start.y + dy * t));
}

function hitElement(elements: readonly DrawingElement[], point: Point) {
  let best: DrawingElement | null = null;
  let bestDistance = Infinity;
  for (const element of elements) {
    const distance = element.kind === "dimension" || element.kind === "section-reference"
      ? distanceToSegment(point, element, { x: element.x2 ?? element.x, y: element.y2 ?? element.y })
      : Math.hypot(point.x - element.x, point.y - element.y);
    const limit = reach(element.kind);
    if (distance <= limit && distance < bestDistance) {
      best = element;
      bestDistance = distance;
    }
  }
  return best;
}

function elementId() {
  return `el-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function DrawingStudio({ initialSliceId, initialDrawingId }: { initialSliceId?: string; initialDrawingId?: string }) {
  const router = useRouter();
  const viewportRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  const elementsRef = useRef<DrawingElement[]>([]);
  const visibilityRef = useRef<Partial<Record<string, boolean>>>({});
  const editingRef = useRef({ snap: false, snapFt: 1, align: false });
  const groupsRef = useRef<{ id: string; name: string; locked: boolean }[]>([]);
  const undoRef = useRef<DrawingElement[][]>([]);
  const redoRef = useRef<DrawingElement[][]>([]);
  const metaRef = useRef({ drawingId: null as string | null, revision: null as number | null, drawingType: "floor-plan" as "floor-plan" | "section" });
  const saveQueue = useRef(Promise.resolve());
  const fittedRef = useRef<Camera | null>(null);
  const dragRef = useRef<
    | { mode: "pan"; x: number; y: number; camera: Camera }
    | { mode: "move"; id: string; origin: Point; element: DrawingElement }
    | null
  >(null);
  const [slices, setSlices] = useState<SliceRow[]>([]);
  const [drawings, setDrawings] = useState<DrawingRow[]>([]);
  const [sliceId, setSliceId] = useState<string | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [drawingId, setDrawingId] = useState<string | null>(null);
  const [revision, setRevision] = useState<number | null>(null);
  const [drawingType, setDrawingType] = useState<"floor-plan" | "section">("floor-plan");
  const [status, setStatus] = useState<string | null>(null);
  const [elements, setElements] = useState<DrawingElement[]>([]);
  const [visibility, setVisibility] = useState<Partial<Record<string, boolean>>>({});
  const [graphic, setGraphic] = useState<GraphicSettings | null>(null);
  const [filter, setFilter] = useState<(typeof SOURCE_FILTERS)[number]["id"]>("all");
  const [tool, setTool] = useState<Tool>("navigate");
  const [labelText, setLabelText] = useState("");
  const [pending, setPending] = useState<Point | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<Camera | null>(null);
  const [coordinateStatus, setCoordinateStatus] = useState<"current" | "check">("current");
  const [geometry, setGeometry] = useState<{ id: string; status: string; note: string }[]>([]);
  const [editing, setEditing] = useState({ snap: false, snapFt: 1, align: false });
  const [groups, setGroups] = useState<{ id: string; name: string; locked: boolean }[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [researchExport, setResearchExport] = useState(true);
  const [exportScale, setExportScale] = useState<(typeof EXPORT_SCALES)[number]>(100);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  elementsRef.current = elements;
  visibilityRef.current = visibility;
  editingRef.current = editing;
  groupsRef.current = groups;
  metaRef.current = { drawingId, revision, drawingType };

  function applySheet(body: SheetBody) {
    setSvg(body.svg);
    setDrawingId(body.drawingId);
    setRevision(body.revision);
    setDrawingType(body.drawingType ?? "floor-plan");
    setStatus(body.status);
    setElements(body.elements ?? []);
    setVisibility(body.visibility ?? {});
    setGraphic(body.representation ?? null);
    setCoordinateStatus(body.coordinateStatus ?? "current");
    setGeometry(body.geometry ?? []);
    if (body.editing) setEditing(body.editing);
    if (body.groups) setGroups(body.groups);
  }

  async function openSlice(nextSliceId: string, replaceAddress = true) {
    setSliceId(nextSliceId);
    setSelectedId(null);
    setSelectedIds([]);
    undoRef.current = [];
    redoRef.current = [];
    setPending(null);
    setTool("navigate");
    setView(null);
    setError(null);
    if (replaceAddress) router.replace(`/lab/drawing?slice=${encodeURIComponent(nextSliceId)}`, { scroll: false });
    const response = await fetch(`/api/drawing/sheet?sliceId=${encodeURIComponent(nextSliceId)}`, { cache: "no-store" });
    const body = await response.json() as SheetBody;
    if (!response.ok) {
      setSvg(null);
      setDrawingId(null);
      setError(body.error || "The drawing could not be opened.");
      return;
    }
    applySheet(body);
  }

  useEffect(() => {
    let live = true;
    void fetch("/api/documentation/catalogue", { cache: "no-store" }).then(async (response) => {
      const body = await response.json() as { slices?: SliceRow[]; drawings?: DrawingRow[] };
      if (!live) return;
      const nextSlices = body.slices ?? [];
      const nextDrawings = body.drawings ?? [];
      setSlices(nextSlices);
      setDrawings(nextDrawings);
      const cited = initialDrawingId ? nextDrawings.find((item) => item.drawingId === initialDrawingId)?.sourceSliceId : undefined;
      const requested = cited ?? initialSliceId;
      const available = requested && (nextSlices.some((item) => item.sliceId === requested) || nextDrawings.some((item) => item.sourceSliceId === requested))
        ? requested
        : nextSlices.find((item) => isPlan(item.type))?.sliceId ?? nextSlices[0]?.sliceId;
      if (available) void openSlice(available, false);
    }).catch(() => {
      if (live) setError("The drawing catalogue could not be read.");
    });
    return () => { live = false; };
    // The studio opens once from the address. Later choices go through openSlice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fittedRef.current = svg ? readViewBox(svg) : null;
    const node = viewportRef.current?.querySelector("svg");
    if (!node) return;
    const camera = view ?? fittedRef.current;
    if (camera) node.setAttribute("viewBox", formatViewBox(camera));
  }, [svg, view]);

  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const fitted = fittedRef.current;
      const svgNode = node.querySelector("svg");
      if (!fitted || !svgNode) return;
      const rect = svgNode.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const u = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      const v = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
      setView((current) => {
        const camera = current ?? fitted;
        const factor = event.deltaY > 0 ? 1 / 0.92 : 0.92;
        const width = Math.min(fitted.width / 0.35, Math.max(fitted.width / 8, camera.width * factor));
        const height = camera.height * (width / camera.width);
        const anchorX = camera.minX + u * camera.width;
        const anchorY = camera.minY + v * camera.height;
        return { minX: anchorX - u * width, minY: anchorY - v * height, width, height };
      });
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [svg]);

  function saveGraphic(next: GraphicSettings | null) {
    const run = saveQueue.current.then(async () => {
      const meta = metaRef.current;
      if (!meta.drawingId) return;
      const response = await fetch("/api/drawing/overlay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          drawingId: meta.drawingId,
          basedOnRevision: meta.revision,
          drawingType: meta.drawingType,
          ...(next ? { representation: next } : { resetRepresentation: true }),
        }),
      });
      const body = await response.json() as SheetBody;
      if (!response.ok) throw new Error(body.error || "The representation could not be saved.");
      applySheet(body);
    });
    saveQueue.current = run.then(() => undefined, () => undefined);
  }

  function persist(nextElements: DrawingElement[], nextVisibility: Partial<Record<string, boolean>>) {
    const run = saveQueue.current.then(async () => {
      const meta = metaRef.current;
      if (!meta.drawingId) return;
      const response = await fetch("/api/drawing/overlay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          drawingId: meta.drawingId,
          basedOnRevision: meta.revision,
          drawingType: meta.drawingType,
          elements: nextElements,
          visibility: nextVisibility,
          editing: editingRef.current,
          groups: groupsRef.current,
        }),
      });
      const body = await response.json() as SheetBody;
      if (!response.ok) throw new Error(body.error || "The drawing notes could not be saved.");
      applySheet(body);
    });
    saveQueue.current = run.then(() => undefined, () => undefined);
    return run;
  }

  function remember(next: DrawingElement[]) {
    undoRef.current.push(elementsRef.current);
    redoRef.current = [];
    setElements(next);
    return persist(next, visibilityRef.current);
  }

  function locked(element: DrawingElement) {
    if (element.locked) return true;
    return groupsRef.current.some((group) => group.id === element.groupId && group.locked);
  }

  function place(partial: Omit<DrawingElement, "id" | "rotation"> & { rotation?: number }) {
    const origin = snapPoint(partial, editingRef.current, elementsRef.current);
    const end = partial.x2 == null ? null : snapPoint({ x: partial.x2, y: partial.y2 ?? partial.y }, editingRef.current, elementsRef.current);
    const next = [...elementsRef.current, {
      rotation: 0,
      ...partial,
      ...origin,
      ...(end ? { x2: end.x, y2: end.y } : {}),
      id: elementId(),
    }];
    setSelectedId(next[next.length - 1].id);
    setSelectedIds([next[next.length - 1].id]);
    void remember(next).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!svg) return;
    const svgNode = viewportRef.current?.querySelector("svg");
    if (!svgNode) return;
    const point = sheetPoint(svgNode, event.clientX, event.clientY);
    if (!point) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (tool === "navigate") {
      const hit = hitElement(elementsRef.current, point);
      if (hit) {
        const nextIds = event.shiftKey
          ? (selectedIds.includes(hit.id) ? selectedIds.filter((id) => id !== hit.id) : [...selectedIds, hit.id])
          : [hit.id];
        setSelectedId(hit.id);
        setSelectedIds(nextIds);
        if (!locked(hit)) dragRef.current = { mode: "move", id: hit.id, origin: point, element: hit };
      } else if (!event.shiftKey) {
        setSelectedId(null);
        setSelectedIds([]);
        const camera = view ?? fittedRef.current;
        if (camera) dragRef.current = { mode: "pan", x: event.clientX, y: event.clientY, camera };
      }
      return;
    }
    if (tool === "dimension" || tool === "section-reference" || tool === "scale-bar") {
      if (!pending) {
        setPending(point);
        return;
      }
      place({
        kind: tool,
        x: pending.x,
        y: pending.y,
        x2: point.x,
        y2: point.y,
        text: tool === "section-reference" || tool === "scale-bar" ? labelText.trim() : undefined,
      });
      setPending(null);
      return;
    }
    if ((tool === "room-label" || tool === "note" || tool === "research") && !labelText.trim()) {
      labelRef.current?.focus();
      return;
    }
    place({
      kind: tool,
      x: point.x,
      y: point.y,
      text: tool === "room-label" || tool === "note" || tool === "research" ? labelText.trim() : undefined,
    });
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.mode === "pan") {
      const svgNode = viewportRef.current?.querySelector("svg");
      const rect = svgNode?.getBoundingClientRect();
      if (!rect || rect.width < 1 || rect.height < 1) return;
      const dx = ((event.clientX - drag.x) / rect.width) * drag.camera.width;
      const dy = ((event.clientY - drag.y) / rect.height) * drag.camera.height;
      setView({
        minX: drag.camera.minX - dx,
        minY: drag.camera.minY - dy,
        width: drag.camera.width,
        height: drag.camera.height,
      });
      return;
    }
    const svgNode = viewportRef.current?.querySelector("svg");
    if (!svgNode) return;
    const point = sheetPoint(svgNode, event.clientX, event.clientY);
    if (!point) return;
    const dx = point.x - drag.origin.x;
    const dy = point.y - drag.origin.y;
    const moving = membersOf(elementsRef.current, drag.element).filter((element) => !locked(element));
    moving.forEach((element) => {
      svgNode.querySelectorAll(`[data-element="${CSS.escape(element.id)}"]`).forEach((node) => {
        node.setAttribute("transform", `translate(${dx} ${-dy})`);
      });
    });
  }

  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.mode !== "move") return;
    const svgNode = viewportRef.current?.querySelector("svg");
    const point = svgNode ? sheetPoint(svgNode, event.clientX, event.clientY) : null;
    if (!point) return;
    const dx = point.x - drag.origin.x;
    const dy = point.y - drag.origin.y;
    if (Math.hypot(dx, dy) < 0.05) return;
    const landed = snapPoint({ x: drag.element.x + dx, y: drag.element.y + dy }, editingRef.current, elementsRef.current.filter((element) => element.id !== drag.id));
    const ids = membersOf(elementsRef.current, drag.element).filter((element) => !locked(element)).map((element) => element.id);
    if (!ids.length) return;
    const next = moveUnlocked(elementsRef.current, ids, landed.x - drag.element.x, landed.y - drag.element.y);
    void remember(next).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function toggleLayer(id: string) {
    const showing = visibility[id] !== false;
    const next = { ...visibility, [id]: !showing };
    setVisibility(next);
    const node = viewportRef.current?.querySelector(`svg g[id="${CSS.escape(id)}"]`);
    if (node) {
      if (next[id] === false) node.setAttribute("display", "none");
      else node.removeAttribute("display");
    }
    void persist(elementsRef.current, next).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The layer setting could not be saved.");
    });
  }

  function rotateSelected(degrees = 15) {
    const current = elementsRef.current.find((element) => element.id === selectedId);
    if (!current || locked(current)) return;
    const next = elementsRef.current.map((element) => {
      if (element.id !== current.id) return element;
      if ((element.kind === "dimension" || element.kind === "section-reference" || element.kind === "scale-bar") && element.x2 != null && element.y2 != null) {
        const radians = (degrees * Math.PI) / 180;
        const cos = Math.cos(radians);
        const sin = Math.sin(radians);
        const x = element.x2 - element.x;
        const y = element.y2 - element.y;
        return { ...element, x2: element.x + x * cos - y * sin, y2: element.y + x * sin + y * cos };
      }
      return { ...element, rotation: element.rotation + degrees };
    });
    void remember(next).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function deleteSelected() {
    const ids = new Set(selectedIds.length ? selectedIds : selectedId ? [selectedId] : []);
    if (!ids.size) return;
    const blocked = elementsRef.current.some((element) => ids.has(element.id) && locked(element));
    if (blocked) {
      setError("A locked element stays.");
      return;
    }
    const next = elementsRef.current.filter((element) => !ids.has(element.id));
    setSelectedId(null);
    setSelectedIds([]);
    void remember(next).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function undo() {
    const previous = undoRef.current.pop();
    if (!previous) return;
    redoRef.current.push(elementsRef.current);
    setElements(previous);
    void persist(previous, visibilityRef.current).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function redo() {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(elementsRef.current);
    setElements(next);
    void persist(next, visibilityRef.current).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function duplicateSelected() {
    const current = elementsRef.current.find((element) => element.id === selectedId);
    if (!current) return;
    const copy = duplicateElement(current, elementId());
    setSelectedId(copy.id);
    setSelectedIds([copy.id]);
    void remember([...elementsRef.current, copy]).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function groupSelected() {
    const ids = selectedIds.length ? selectedIds : selectedId ? [selectedId] : [];
    if (ids.length < 2) return;
    const groupId = `grp-${Date.now().toString(36)}`;
    const nextGroups = [...groupsRef.current, { id: groupId, name: "Group", locked: false }];
    setGroups(nextGroups);
    groupsRef.current = nextGroups;
    void remember(assignGroup(elementsRef.current, ids, groupId)).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function lockSelected() {
    const ids = new Set(selectedIds.length ? selectedIds : selectedId ? [selectedId] : []);
    if (!ids.size) return;
    const next = elementsRef.current.map((element) => ids.has(element.id) ? { ...element, locked: !element.locked } : element);
    void remember(next).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function writeNumber(key: "x" | "y" | "rotation", value: number) {
    const current = elementsRef.current.find((element) => element.id === selectedId);
    if (!current || locked(current) || !Number.isFinite(value)) return;
    if (key === "rotation") {
      const delta = value - current.rotation;
      rotateSelected(delta);
      return;
    }
    const ids = membersOf(elementsRef.current, current).filter((element) => !locked(element)).map((element) => element.id);
    const dx = key === "x" ? value - current.x : 0;
    const dy = key === "y" ? value - current.y : 0;
    void remember(moveUnlocked(elementsRef.current, ids, dx, dy)).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function setSnap(partial: Partial<{ snap: boolean; snapFt: number; align: boolean }>) {
    const next = { ...editingRef.current, ...partial };
    editingRef.current = next;
    setEditing(next);
    void persist(elementsRef.current, visibilityRef.current).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (event.key === "Escape") {
        setTool("navigate");
        setPending(null);
        setSelectedId(null);
        setSelectedIds([]);
      }
      if ((event.key === "Delete" || event.key === "Backspace") && selectedId) {
        event.preventDefault();
        deleteSelected();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d" && selectedId) {
        event.preventDefault();
        duplicateSelected();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function generate() {
    if (!sliceId) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/drawing/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sliceId }),
      });
      const body = await response.json() as SheetBody;
      if (!response.ok) throw new Error(body.error || "The sheet could not be drawn.");
      applySheet(body);
      const catalogue = await fetch("/api/documentation/catalogue", { cache: "no-store" });
      if (catalogue.ok) {
        const listed = await catalogue.json() as { drawings?: DrawingRow[] };
        setDrawings(listed.drawings ?? []);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The sheet could not be drawn.");
    } finally {
      setBusy(false);
    }
  }

  const active = slices.find((slice) => slice.sliceId === sliceId) ?? null;
  const selected = elements.find((element) => element.id === selectedId) ?? null;
  const visibleSlices = slices.filter((slice) => filter === "all" || slice.scope === filter);
  const plans = visibleSlices.filter((slice) => isPlan(slice.type));
  const sections = visibleSlices.filter((slice) => isSection(slice.type));
  const orphans = drawings.filter((drawing) => !slices.some((slice) => slice.sliceId === drawing.sourceSliceId));
  const orphanPlans = filter === "all" ? orphans.filter((item) => item.drawingType === "floor-plan") : [];
  const orphanSections = filter === "all" ? orphans.filter((item) => item.drawingType === "section") : [];
  const placing = tool !== "navigate";

  function catalogueRow(slice: SliceRow) {
    return (
      <button key={slice.sliceId} type="button" data-on={slice.sliceId === sliceId ? "true" : "false"} data-slice-id={slice.sliceId} data-slice-type={slice.type} data-scope={slice.scope} onClick={() => void openSlice(slice.sliceId)}>
        <strong>{slice.name}</strong>
        <span>{scopeLabel(slice.scope)}</span>
      </button>
    );
  }

  return (
    <div className={styles.studio} data-studio="drawing">
      <aside className={styles.panel} aria-label="Drawing controls">
        <section className={styles.band}>
          <h2><i>01</i>Source</h2>
          <div className={styles.filters} role="group" aria-label="Source">
            {SOURCE_FILTERS.map((item) => (
              <button key={item.id} type="button" data-on={filter === item.id ? "true" : "false"} onClick={() => setFilter(item.id)}>{item.label}</button>
            ))}
          </div>
          {active ? <p className={styles.note}>{active.name} · {scopeLabel(active.scope)}{active.scope === "room-program" && active.roomId ? ` · ${active.roomId.replaceAll("-", " ")}` : ""}{active.scope === "selected-chunks" ? ` · ${active.elementIds?.length ?? 0} chunks` : ""}</p> : <p className={styles.note}>No saved slice.</p>}
        </section>
        <section className={styles.band}>
          <h2><i>02</i>Representation</h2>
          <p className={styles.note}>{active?.scope === "whole-building" ? "Whole Building. Morphology and organization. Furniture and room notes start hidden." : active?.scope === "selected-chunks" ? "Selected Chunks. Relationships and local detail, with the closer contour spacing." : "Room Program. Occupation and detail. Morphological contours start hidden."} A layer you change stays. Plans stay flat. Surface fills and occupied interiors wait for verified geometry.</p>
          <button className={styles.textButton} type="button" onClick={() => void generate()} disabled={!sliceId || busy || !active}>{svg ? "Regenerate" : "Generate"}</button>
          {graphic ? <GraphicControls graphic={graphic} disabled={!drawingId || busy} onChange={(next) => void saveGraphic(next)} onReset={() => void saveGraphic(null)} /> : null}
        </section>
        <section className={styles.band}>
          <h2><i>03</i>Layers</h2>
          <div className={styles.groups}>
            {LAYER_GROUPS.map((group) => (
              <details key={group.id} open>
                <summary>{group.label}</summary>
                {group.layers.map((id) => {
                  const layer = DRAWING_LAYER_CONTROLS.find((item) => item.id === id);
                  if (!layer) return null;
                  return (
                    <button key={layer.id} className={styles.switch} type="button" data-layer-control={layer.id} data-on={visibility[layer.id] === false ? "false" : "true"} aria-pressed={visibility[layer.id] !== false} onClick={() => toggleLayer(layer.id)}>
                      {layer.label}
                      <b />
                    </button>
                  );
                })}
              </details>
            ))}
          </div>
        </section>
        <section className={styles.band}>
          <h2><i>04</i>Furniture</h2>
          <p className={styles.quiet}>Linework, in feet, placed from the insertion origin. Nothing is drawn until you click the sheet.</p>
          <div className={styles.tools}>
            {FURNITURE.map((item) => (
              <button key={item.id} type="button" data-asset={item.id} data-on={tool === item.kind ? "true" : "false"} onClick={() => { setTool(item.kind); setPending(null); }}>
                <span className={styles.preview} dangerouslySetInnerHTML={{ __html: assetPreview(item) }} />
                {item.label}
              </button>
            ))}
          </div>
        </section>
        <section className={styles.band}>
          <h2><i>05</i>Entourage</h2>
          <div className={styles.tools}>
            {FIGURES.map((item) => (
              <button key={item.id} type="button" data-asset={item.id} data-on={tool === item.kind ? "true" : "false"} onClick={() => { setTool(item.kind); setPending(null); }}>
                <span className={styles.preview} dangerouslySetInnerHTML={{ __html: assetPreview(item) }} />
                {item.label}
              </button>
            ))}
          </div>
        </section>
        <section className={styles.band}>
          <h2><i>06</i>Annotations</h2>
          <label className={styles.field}>
            <span>Text</span>
            <input ref={labelRef} value={labelText} onChange={(event) => setLabelText(event.target.value)} placeholder="Label" />
          </label>
          <div className={styles.tools}>
            <button type="button" data-on={tool === "room-label" ? "true" : "false"} onClick={() => { setTool("room-label"); setPending(null); }}>Room label</button>
            <button type="button" data-on={tool === "note" ? "true" : "false"} onClick={() => { setTool("note"); setPending(null); }}>Note</button>
            <button type="button" data-on={tool === "dimension" ? "true" : "false"} onClick={() => { setTool("dimension"); setPending(null); }}>Dimension</button>
            <button type="button" data-on={tool === "section-reference" ? "true" : "false"} onClick={() => { setTool("section-reference"); setPending(null); }}>Section reference</button>
            <button type="button" data-on={tool === "scale-bar" ? "true" : "false"} onClick={() => { setTool("scale-bar"); setPending(null); }}>Scale bar</button>
            <button type="button" data-on={tool === "research" ? "true" : "false"} onClick={() => { setTool("research"); setPending(null); }}>Research note</button>
          </div>
          <div className={styles.tools}>
            <button type="button" data-on={editing.snap ? "true" : "false"} onClick={() => setSnap({ snap: !editing.snap })}>Snap</button>
            <button type="button" data-on={editing.align ? "true" : "false"} onClick={() => setSnap({ align: !editing.align })}>Align</button>
          </div>
          {pending ? <p className={styles.note}>Click the other end.</p> : null}
        </section>
        <section className={styles.band}>
          <h2><i>07</i>Export</h2>
          {drawingId && svg ? (
            <div className={styles.tools}>
              <label className={styles.field}><span>Paper</span>
                <select value={exportScale} onChange={(event) => setExportScale(Number(event.target.value) as (typeof EXPORT_SCALES)[number])}>
                  {EXPORT_SCALES.map((scale) => <option key={scale} value={scale}>1:{scale}</option>)}
                </select>
              </label>
              <a className={styles.export} href={`/api/drawing/export?drawingId=${drawingId}&scale=${exportScale}&research=${researchExport ? "1" : "0"}`} data-export="svg">SVG</a>
              <a className={styles.export} href={`/lab/drawing?mode=present&drawing=${drawingId}`}>Present</a>
              <button type="button" data-on={researchExport ? "true" : "false"} onClick={() => setResearchExport((value) => !value)}>Research notes</button>
            </div>
          ) : <p className={styles.quiet}>Generate a sheet to export it.</p>}
        </section>
        {selected ? (
          <section className={styles.band}>
            <h2>Selection</h2>
            <div className={styles.selection}>
              <p>{kindLabel(selected.kind)}{selected.locked ? " · locked" : ""}{selected.groupId ? " · grouped" : ""}</p>
              <label className={styles.field}><span>X</span><input type="number" step="0.1" value={selected.x} onChange={(event) => writeNumber("x", Number(event.target.value))} /></label>
              <label className={styles.field}><span>Y</span><input type="number" step="0.1" value={selected.y} onChange={(event) => writeNumber("y", Number(event.target.value))} /></label>
              <label className={styles.field}><span>Rotation</span><input type="number" step="1" value={selected.rotation} onChange={(event) => writeNumber("rotation", Number(event.target.value))} /></label>
              <button className={styles.textButton} type="button" onClick={() => rotateSelected()}>Rotate</button>
              <button className={styles.textButton} type="button" onClick={duplicateSelected}>Duplicate</button>
              <button className={styles.textButton} type="button" onClick={groupSelected}>Group</button>
              <button className={styles.textButton} type="button" onClick={lockSelected}>{selected.locked ? "Unlock" : "Lock"}</button>
              <button className={styles.textButton} type="button" onClick={undo}>Undo</button>
              <button className={styles.textButton} type="button" onClick={redo}>Redo</button>
              <button className={styles.textButton} type="button" onClick={deleteSelected}>Delete</button>
            </div>
          </section>
        ) : null}
        {error ? <p className={styles.note}>{error}</p> : null}
        {status === "missing-slice" ? <p className={styles.note}>The source slice is no longer in the catalogue. This sheet is kept.</p> : null}
        {coordinateStatus === "check" ? <p className={styles.note}>The source moved after these additions. They stay where they were drawn.</p> : null}
        {geometry.filter((item) => item.status !== "current").map((item) => <p key={item.id} className={styles.note} data-check={item.status}>{item.note}</p>)}
      </aside>
      <section className={`${styles.frame} ${styles.viewportFrame}`} aria-label="Drawing">
        {svg ? (
          <div
            ref={viewportRef}
            className={styles.viewport}
            data-tool={placing ? "place" : "navigate"}
            data-drawing-id={drawingId ?? ""}
            data-drawing-type={drawingType}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          >
            <button className={`${styles.textButton} ${styles.fit}`} type="button" onPointerDown={(event) => event.stopPropagation()} onClick={() => setView(null)}>Fit</button>
            <div className={styles.canvas} dangerouslySetInnerHTML={{ __html: svg }} />
          </div>
        ) : <p className={styles.empty}>{active ? "No saved drawing. Generate writes this sheet and keeps it." : "No saved drawing."}</p>}
      </section>
      <section className={`${styles.frame} ${styles.catalogueFrame}`} aria-label="Drawings">
        <div className={styles.catalogue}>
          <div className={styles.group}>
            <h3><i>01</i>Floor Plans</h3>
            <div className={styles.list} data-catalogue="floor-plan">
              {plans.map(catalogueRow)}
              {orphanPlans.map((item) => (
                <button key={item.drawingId} type="button" data-on={item.sourceSliceId === sliceId ? "true" : "false"} data-drawing-id={item.drawingId} onClick={() => void openSlice(item.sourceSliceId)}>
                  <strong>{item.drawingId}</strong>
                  <span>Saved</span>
                </button>
              ))}
              {!plans.length && !orphanPlans.length ? <p className={styles.quiet}>None in this source.</p> : null}
            </div>
          </div>
          <div className={styles.group}>
            <h3><i>02</i>Sections</h3>
            <div className={styles.list} data-catalogue="section">
              {sections.map(catalogueRow)}
              {orphanSections.map((item) => (
                <button key={item.drawingId} type="button" data-on={item.sourceSliceId === sliceId ? "true" : "false"} data-drawing-id={item.drawingId} onClick={() => void openSlice(item.sourceSliceId)}>
                  <strong>{item.drawingId}</strong>
                  <span>Saved</span>
                </button>
              ))}
              {!sections.length && !orphanSections.length ? <p className={styles.quiet}>None in this source.</p> : null}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
