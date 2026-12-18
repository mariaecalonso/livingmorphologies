"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { assetPreview, DRAWING_ASSETS } from "@/lib/drawing/assets";
import { clampFurnitureParameters, defaultFurnitureParameters, familyOf, FURNITURE_ASSET_VERSION, sheetPose, shiftWorldElement, yawFromSheet, type FurnitureParameters } from "@/lib/drawing/furniture-geometry";
import type { SheetFrame } from "@/lib/drawing/overlays";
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
  sheetFrame?: SheetFrame | null;
  sheetLook?: { x: number; y: number; z: number } | null;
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

function fitCamera(fitted: Camera, widthPx: number, heightPx: number): Camera {
  const scale = Math.max(fitted.width / widthPx, fitted.height / heightPx);
  const width = scale * widthPx;
  const height = scale * heightPx;
  const centerX = fitted.minX + fitted.width / 2;
  const centerY = fitted.minY + fitted.height / 2;
  return { minX: centerX - width / 2, minY: centerY - height / 2, width, height };
}

function zoomCamera(camera: Camera, factor: number, u: number, v: number, fitted: Camera, widthPx: number, heightPx: number): Camera {
  const fittedView = fitCamera(fitted, widthPx, heightPx);
  const width = Math.min(Math.max(fittedView.width * 8, fitted.width / 0.35), Math.max(fitted.width / 8, camera.width * factor));
  const height = width * (heightPx / widthPx);
  const anchorX = camera.minX + u * camera.width;
  const anchorY = camera.minY + v * camera.height;
  return { minX: anchorX - u * width, minY: anchorY - v * height, width, height };
}

const FURNITURE = DRAWING_ASSETS.filter((asset) => asset.category !== "figure");
const FIGURES = DRAWING_ASSETS.filter((asset) => asset.category === "figure");
const FURNITURE_PROGRAMS = [
  ["work", "Work"],
  ["meet", "Meet"],
  ["lounge", "Lounge"],
  ["support", "Support"],
] as const;

function CoordinateField({ label, value, onCommit }: { label: string; value: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (Number.isFinite(value) ? value.toFixed(2) : "");
  return (
    <label className={styles.field}>
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={shown}
        onFocus={() => setDraft(Number.isFinite(value) ? String(value) : "")}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft != null && draft.trim() !== "") {
            const next = Number(draft);
            if (Number.isFinite(next) && next !== value) onCommit(next);
          }
          setDraft(null);
        }}
      />
    </label>
  );
}

function LayerDetails({ startOpen, label, children, className }: { startOpen: boolean; label: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.open = startOpen;
  }, [startOpen]);
  return (
    <details ref={ref} className={className}>
      <summary>{label}</summary>
      {children}
    </details>
  );
}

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
    <div className={styles.graphic}>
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
    </div>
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
    const distance = element.kind === "dimension" || element.kind === "section-reference" || element.kind === "scale-bar"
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

type HistoryEntry = { elements: DrawingElement[]; groups: { id: string; name: string; locked: boolean }[] };

export type EmbeddedDrawingSheet = {
  sliceId: string;
  name: string;
  type: "floor-plan" | "section";
  scope: "selected-chunks";
  elementIds: string[];
  svg: string;
};

export function DrawingStudio({ initialSliceId, initialDrawingId, initialSource = "project", embeddedSheets, retainRoute = false }: { initialSliceId?: string; initialDrawingId?: string; initialSource?: "project" | "test"; embeddedSheets?: EmbeddedDrawingSheet[]; retainRoute?: boolean }) {
  const router = useRouter();
  const viewportRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  const elementsRef = useRef<DrawingElement[]>([]);
  const visibilityRef = useRef<Partial<Record<string, boolean>>>({});
  const editingRef = useRef({ snap: false, snapFt: 1, align: false });
  const groupsRef = useRef<{ id: string; name: string; locked: boolean }[]>([]);
  const undoRef = useRef<HistoryEntry[]>([]);
  const redoRef = useRef<HistoryEntry[]>([]);
  const metaRef = useRef({ drawingId: null as string | null, revision: null as number | null, drawingType: "floor-plan" as "floor-plan" | "section" });
  const saveQueue = useRef(Promise.resolve());
  const fittedRef = useRef<Camera | null>(null);
  const shownRef = useRef<Camera | null>(null);
  const viewRef = useRef<Camera | null>(null);
  const spaceRef = useRef(false);
  const dragRef = useRef<
    | { mode: "pan"; x: number; y: number; camera: Camera }
    | { mode: "move"; id: string; origin: Point; element: DrawingElement }
    | null
  >(null);
  const [slices, setSlices] = useState<SliceRow[]>([]);
  const [drawings, setDrawings] = useState<DrawingRow[]>([]);
  const [catalogueStatus, setCatalogueStatus] = useState<"loading" | "ready" | "error">("loading");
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
  const [sideTab, setSideTab] = useState<"layers" | "graphics">("layers");
  const [tool, setTool] = useState<Tool>("navigate");
  const [labelText, setLabelText] = useState("");
  const [pending, setPending] = useState<Point | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const panelScrollRef = useRef<HTMLDivElement>(null);
  const dockOpen = useRef(false);
  const [view, setView] = useState<Camera | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  viewRef.current = view;
  const [coordinateStatus, setCoordinateStatus] = useState<"current" | "check">("current");
  const [geometry, setGeometry] = useState<{ id: string; status: string; note: string }[]>([]);
  const [editing, setEditing] = useState({ snap: false, snapFt: 1, align: false });
  const [groups, setGroups] = useState<{ id: string; name: string; locked: boolean }[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [sheetFrame, setSheetFrame] = useState<SheetFrame | null>(null);
  const [sharedPlacement, setSharedPlacement] = useState(false);
  const [armedParameters, setArmedParameters] = useState<FurnitureParameters | null>(null);
  const frameRef = useRef<SheetFrame | null>(null);
  const lookRef = useRef<{ x: number; y: number; z: number } | null>(null);
  useEffect(() => {
    const scroll = panelScrollRef.current;
    const open = selectedId != null;
    if (scroll && open && !dockOpen.current) {
      const max = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
      if (scroll.scrollTop > max) scroll.scrollTop = max;
    }
    dockOpen.current = open;
  }, [selectedId]);
  const [researchExport, setResearchExport] = useState(true);
  const [exportScale, setExportScale] = useState<(typeof EXPORT_SCALES)[number]>(100);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<"project" | "test">(initialSource);
  const sourceQuery = source === "test" ? "source=test" : "";
  const sliceRequest = useRef(0);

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
    frameRef.current = body.sheetFrame ?? null;
    lookRef.current = body.sheetLook ?? null;
    setSheetFrame(body.sheetFrame ?? null);
  }

  function movedElements(source: DrawingElement[], ids: string[], dx: number, dy: number) {
    const moved = moveUnlocked(source, ids, dx, dy);
    const frame = frameRef.current;
    if (!frame) return moved;
    return moved.map((element) => ids.includes(element.id) ? shiftWorldElement(element, frame, lookRef.current) : element);
  }

  function furnitureFields(kind: DrawingElement["kind"], rotation: number, point: Point): Partial<DrawingElement> {
    const asset = DRAWING_ASSETS.find((item) => item.kind === kind);
    const family = asset ? familyOf(asset) : null;
    if (!asset) return {};
    if (!family) return { assetId: asset.id };
    const parameters = clampFurnitureParameters(armedParameters ?? undefined, family);
    const frame = frameRef.current;
    if (sharedPlacement && frame) {
      return { assetId: asset.id, parameters, assetVersion: FURNITURE_ASSET_VERSION, space: "world", world: sheetPose(frame, point, 0.45, 0, yawFromSheet(frame, rotation), lookRef.current) };
    }
    return { assetId: asset.id, parameters, assetVersion: FURNITURE_ASSET_VERSION, space: "sheet" };
  }

  async function openSlice(nextSliceId: string, replaceAddress = true) {
    const embedded = embeddedSheets?.find((item) => item.sliceId === nextSliceId);
    if (embedded) {
      setSliceId(nextSliceId);
      setSvg(embedded.svg);
      setDrawingId(null);
      setRevision(null);
      setDrawingType(embedded.type);
      setStatus("current");
      setElements([]);
      setSelectedId(null);
      setSelectedIds([]);
      setView(null);
      setError(null);
      return;
    }
    const request = ++sliceRequest.current;
    setSliceId(nextSliceId);
    setSelectedId(null);
    setSelectedIds([]);
    undoRef.current = [];
    redoRef.current = [];
    setPending(null);
    setTool("navigate");
    setView(null);
    setError(null);
    const response = await fetch(`/api/drawing/sheet?sliceId=${encodeURIComponent(nextSliceId)}${sourceQuery ? `&${sourceQuery}` : ""}`, { cache: "no-store" });
    if (request !== sliceRequest.current) return;
    if (replaceAddress && !embeddedSheets?.length && !retainRoute) {
      const current = new URLSearchParams(window.location.search);
      const query = new URLSearchParams({ slice: nextSliceId });
      if (source === "test") query.set("source", "test");
      for (const key of ["wall", "frame", "mode"]) {
        const value = current.get(key);
        if (value) query.set(key, value);
      }
      router.replace(`/lab/drawing?${query.toString()}`, { scroll: false });
    }
    const body = await response.json() as SheetBody;
    if (request !== sliceRequest.current) return;
    if (!response.ok) {
      setSvg(null);
      setDrawingId(null);
      setError(body.error || "The drawing could not be opened.");
      return;
    }
    applySheet(body);
  }

  useEffect(() => {
    if (!embeddedSheets?.length) return;
    setSlices(embeddedSheets.map((item) => ({
      sliceId: item.sliceId,
      name: item.name,
      type: item.type,
      scope: item.scope,
      roomId: null,
      elementIds: item.elementIds,
    })));
    setDrawings([]);
    setFilter("selected-chunks");
    const first = embeddedSheets.find((item) => item.type === "section") ?? embeddedSheets[0];
    setSliceId(first.sliceId);
    setSvg(first.svg);
    setDrawingType(first.type);
    setStatus("current");
    setElements([]);
    setError(null);
  }, [embeddedSheets]);

  useEffect(() => {
    if (embeddedSheets?.length) return;
    let live = true;
    const query = source === "test" ? "?source=test" : "";
    setCatalogueStatus("loading");
    void fetch(`/api/documentation/catalogue${query}`, { cache: "no-store" }).then(async (response) => {
      const body = await response.json() as { slices?: SliceRow[]; drawings?: DrawingRow[] };
      if (!live) return;
      const nextSlices = body.slices ?? [];
      const nextDrawings = body.drawings ?? [];
      setSlices(nextSlices);
      setDrawings(nextDrawings);
      setCatalogueStatus("ready");
      const cited = source === initialSource && initialDrawingId ? nextDrawings.find((item) => item.drawingId === initialDrawingId)?.sourceSliceId : undefined;
      const requested = cited ?? (source === initialSource ? initialSliceId : undefined);
      const available = requested && (nextSlices.some((item) => item.sliceId === requested) || nextDrawings.some((item) => item.sourceSliceId === requested))
        ? requested
        : nextSlices.find((item) => isPlan(item.type))?.sliceId ?? nextSlices[0]?.sliceId;
      if (available) void openSlice(available, source !== initialSource);
    }).catch(() => {
      if (!live) return;
      setCatalogueStatus("error");
      setError("The drawing catalogue could not be read.");
    });
    return () => { live = false; };
    // Reload when the geometry source changes. Slice choices go through openSlice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, embeddedSheets]);

  function paintCamera(next: Camera | null) {
    const frame = viewportRef.current;
    const node = frame?.querySelector("svg");
    const fitted = fittedRef.current;
    if (!frame || !node || !fitted) return;
    const rect = frame.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const camera = next ?? fitCamera(fitted, rect.width, rect.height);
    shownRef.current = camera;
    node.setAttribute("viewBox", formatViewBox(camera));
    node.setAttribute("preserveAspectRatio", "xMidYMid meet");
  }

  useEffect(() => {
    fittedRef.current = svg ? readViewBox(svg) : null;
    paintCamera(viewRef.current);
    const frame = viewportRef.current;
    if (!frame) return;
    const observer = new ResizeObserver(() => paintCamera(viewRef.current));
    observer.observe(frame);
    return () => observer.disconnect();
  }, [svg, view]);

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space") return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']")) return;
      spaceRef.current = true;
      setSpaceHeld(true);
      event.preventDefault();
    };
    const up = (event: KeyboardEvent) => {
      if (event.code !== "Space") return;
      spaceRef.current = false;
      setSpaceHeld(false);
    };
    const clearSpace = () => {
      spaceRef.current = false;
      setSpaceHeld(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clearSpace);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clearSpace);
    };
  }, []);

  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const fitted = fittedRef.current;
      const rect = node.getBoundingClientRect();
      if (!fitted || rect.width < 1 || rect.height < 1) return;
      const u = (event.clientX - rect.left) / rect.width;
      const v = (event.clientY - rect.top) / rect.height;
      setView((current) => {
        const camera = current ?? shownRef.current;
        if (!camera) return current;
        const factor = event.deltaY > 0 ? 1 / 0.92 : 0.92;
        return zoomCamera(camera, factor, u, v, fitted, rect.width, rect.height);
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
          source,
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
          source,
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

  function remember(next: DrawingElement[], nextGroups = groupsRef.current) {
    undoRef.current.push({ elements: elementsRef.current, groups: groupsRef.current });
    redoRef.current = [];
    groupsRef.current = nextGroups;
    setGroups(nextGroups);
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
    const frame = frameRef.current;
    const world = partial.space === "world" && partial.world && frame
      ? sheetPose(frame, origin, partial.world.y, 0, partial.world.yaw, lookRef.current)
      : partial.world;
    const next = [...elementsRef.current, {
      rotation: 0,
      ...partial,
      ...origin,
      ...(world ? { world } : {}),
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
    const panning = event.button === 1 || (event.button === 0 && spaceRef.current);
    if (panning) {
      const camera = viewRef.current ?? shownRef.current;
      if (!camera) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.dataset.panning = "true";
      dragRef.current = { mode: "pan", x: event.clientX, y: event.clientY, camera };
      return;
    }
    if (event.button !== 0) return;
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
        const family = familyOf(hit);
        if (family) {
          setTool(hit.kind);
          setArmedParameters(clampFurnitureParameters(hit.parameters, family));
          setSharedPlacement(hit.space === "world");
        }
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
      ...furnitureFields(tool, 0, point),
    });
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.mode === "pan") {
      const rect = viewportRef.current?.getBoundingClientRect();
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
    event.currentTarget.dataset.panning = "false";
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
    const next = movedElements(elementsRef.current, ids, landed.x - drag.element.x, landed.y - drag.element.y);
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
      return { ...element, rotation: element.rotation + degrees, world: element.world ? { ...element.world, yaw: element.world.yaw + degrees } : undefined };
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
    redoRef.current.push({ elements: elementsRef.current, groups: groupsRef.current });
    groupsRef.current = previous.groups;
    setGroups(previous.groups);
    setElements(previous.elements);
    void persist(previous.elements, visibilityRef.current).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
    });
  }

  function redo() {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push({ elements: elementsRef.current, groups: groupsRef.current });
    groupsRef.current = next.groups;
    setGroups(next.groups);
    setElements(next.elements);
    void persist(next.elements, visibilityRef.current).catch((reason: unknown) => {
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
    void remember(assignGroup(elementsRef.current, ids, groupId), nextGroups).catch((reason: unknown) => {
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

  function toggleSelectedSpace() {
    const current = elementsRef.current.find((element) => element.id === selectedId);
    const frame = frameRef.current;
    if (!current || locked(current) || !familyOf(current) || !frame) return;
    const next = elementsRef.current.map((element) => {
      if (element.id !== current.id) return element;
      if (element.space === "world") return { ...element, space: "sheet" as const };
      const yaw = element.world?.yaw ?? yawFromSheet(frame, element.rotation);
      return { ...element, space: "world" as const, world: sheetPose(frame, { x: element.x, y: element.y }, element.world?.y ?? 0.45, 0, yaw, lookRef.current), assetVersion: FURNITURE_ASSET_VERSION };
    });
    setSharedPlacement(current.space !== "world");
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
    void remember(movedElements(elementsRef.current, ids, dx, dy)).catch((reason: unknown) => {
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
    if (!sliceId || embeddedSheets?.length) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/drawing/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sliceId, source }),
      });
      const body = await response.json() as SheetBody;
      if (!response.ok) throw new Error(body.error || "The sheet could not be drawn.");
      applySheet(body);
      const catalogue = await fetch(`/api/documentation/catalogue${source === "test" ? "?source=test" : ""}`, { cache: "no-store" });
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

  function nudgeZoom(outward: boolean) {
    const fitted = fittedRef.current;
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!fitted || !rect || rect.width < 1 || rect.height < 1) return;
    setView((current) => {
      const camera = current ?? shownRef.current;
      if (!camera) return current;
      return zoomCamera(camera, outward ? 1 / 0.92 : 0.92, 0.5, 0.5, fitted, rect.width, rect.height);
    });
  }

  const active = slices.find((slice) => slice.sliceId === sliceId) ?? null;
  const selected = elements.find((element) => element.id === selectedId) ?? null;
  const defaultLayerGroup = active?.scope === "room-program" ? "occupation" : active?.scope === "selected-chunks" ? "representation" : "architecture";
  const visibleSlices = slices.filter((slice) => filter === "all" || slice.scope === filter);
  const plans = visibleSlices.filter((slice) => isPlan(slice.type));
  const sections = visibleSlices.filter((slice) => isSection(slice.type));
  const orphans = drawings.filter((drawing) => !slices.some((slice) => slice.sliceId === drawing.sourceSliceId) && drawing.status !== "missing-slice");
  const orphanPlans = filter === "all" ? orphans.filter((item) => item.drawingType === "floor-plan") : [];
  const orphanSections = filter === "all" ? orphans.filter((item) => item.drawingType === "section") : [];
  const placing = tool !== "navigate";

  function catalogueRow(slice: SliceRow) {
    const record = drawings.find((item) => item.sourceSliceId === slice.sliceId);
    return (
      <button key={slice.sliceId} type="button" data-on={slice.sliceId === sliceId ? "true" : "false"} aria-pressed={slice.sliceId === sliceId} data-slice-id={slice.sliceId} data-slice-type={slice.type} data-scope={slice.scope} onClick={() => void openSlice(slice.sliceId)}>
        <strong>{slice.name}</strong>
        <span className={styles.rowMeta}>{record ? `${record.drawingId} · r${record.revision}` : "No drawing"}</span>
      </button>
    );
  }

  function catalogueColumn(items: SliceRow[], saved: DrawingRow[]) {
    const scopes = SOURCE_FILTERS.filter((item) => item.id !== "all" && (filter === "all" || filter === item.id));
    return (
      <>
        {scopes.map((scope) => {
          const rows = items.filter((slice) => slice.scope === scope.id);
          if (!rows.length) return null;
          return (
            <div key={scope.id} className={styles.scopeBlock}>
              <p className={styles.scopeName}>{scope.label}</p>
              {rows.map(catalogueRow)}
            </div>
          );
        })}
        {saved.map((item) => (
          <button key={item.drawingId} type="button" data-on={item.sourceSliceId === sliceId ? "true" : "false"} aria-pressed={item.sourceSliceId === sliceId} data-drawing-id={item.drawingId} onClick={() => void openSlice(item.sourceSliceId)}>
            <strong>{item.drawingId}</strong>
            <span className={styles.rowMeta}>Saved · r{item.revision}</span>
          </button>
        ))}
        {!items.length && !saved.length ? <p className={styles.quiet}>{catalogueStatus === "loading" ? "Loading drawings." : "None in this source."}</p> : null}
      </>
    );
  }

  const geometryName = source === "test" ? "Drawing Lab Test Model" : "Project geometry";

  return (
    <div className={styles.studio} data-studio="drawing" data-drawing-simulation={embeddedSheets ? "" : undefined}>
      <div className={styles.propertyColumn}>
      <h2 className={styles.panelTitle}>Drawing Properties</h2>
      <div className={styles.propertyStack}>
      <aside className={`${styles.panel} ${styles.sourcePanel}`} aria-label="Source and drawings">
        <div className={styles.panelScroll}>
        <section className={styles.band}>
          <h2>Source</h2>
          <div className={styles.filters} role="group" aria-label="Source">
            {SOURCE_FILTERS.map((item) => (
              <button key={item.id} type="button" data-on={filter === item.id ? "true" : "false"} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}</button>
            ))}
          </div>
          {active ? <p className={styles.note}>{active.name} · {scopeLabel(active.scope)}{active.scope === "room-program" && active.roomId ? ` · ${active.roomId.replaceAll("-", " ")}` : ""}{active.scope === "selected-chunks" ? ` · ${active.elementIds?.length ?? 0} chunks` : ""}</p> : <p className={styles.note}>{catalogueStatus === "loading" ? "Loading drawings." : "No saved slice."}</p>}
          <button className={styles.gradientButton} type="button" onClick={() => void generate()} disabled={!sliceId || busy || !active || Boolean(embeddedSheets?.length)}>{svg ? "Regenerate" : "Generate"}</button>
        </section>
        <section className={styles.band}>
          <h2>Drawings</h2>
          <div className={styles.sourceSwitch} data-geometry-source={source}>
            <button type="button" data-on={source === "project" ? "true" : "false"} aria-pressed={source === "project"} onClick={() => setSource("project")}>Project geometry</button>
            <button type="button" data-on={source === "test" ? "true" : "false"} aria-pressed={source === "test"} onClick={() => setSource("test")}>Drawing Lab Test Model</button>
          </div>
          <p className={styles.catalogueSource}>{geometryName}{filter === "all" ? "" : ` · ${scopeLabel(filter)}`}</p>
          <details className={styles.clipDrop}>
            <summary>Floor plans</summary>
            <div className={styles.list} data-catalogue="floor-plan">
              {catalogueColumn(plans, orphanPlans)}
            </div>
          </details>
          <details className={styles.clipDrop}>
            <summary>Sections</summary>
            <div className={styles.list} data-catalogue="section">
              {catalogueColumn(sections, orphanSections)}
            </div>
          </details>
        </section>
        {error ? <p className={styles.note}>{error}</p> : null}
        {status === "missing-slice" ? <p className={styles.note}>The source slice is no longer in the catalogue. This sheet is kept.</p> : null}
        {drawings.some((item) => item.status === "missing-slice") ? <p className={styles.note}>D03 is a historical A07 sheet. Slice S03 is not in the catalogue, so D03 stays out of the current selection.</p> : null}
        {coordinateStatus === "check" ? <p className={styles.note}>The source moved after these additions. They stay where they were drawn.</p> : null}
        {geometry.filter((item) => item.status !== "current").map((item) => <p key={item.id} className={styles.note} data-check={item.status}>{item.note}</p>)}
        </div>
      </aside>
      <aside className={`${styles.panel} ${styles.graphicPanel}`} aria-label="Layers and graphics">
        <div className={styles.layerRegion}>
          <div className={styles.sideTabs} role="tablist" aria-label="Layers and graphics">
            <button type="button" role="tab" aria-selected={sideTab === "layers"} data-on={sideTab === "layers" ? "true" : "false"} onClick={() => setSideTab("layers")}>Layers</button>
            <button type="button" role="tab" aria-selected={sideTab === "graphics"} data-on={sideTab === "graphics" ? "true" : "false"} onClick={() => setSideTab("graphics")}>Graphics</button>
          </div>
          <div className={styles.sideTabBody} role="tabpanel">
            {sideTab === "layers" ? (
              <div className={styles.groups}>
                {LAYER_GROUPS.map((group) => (
                  <LayerDetails key={`${sliceId ?? "none"}-${group.id}`} startOpen={group.id === defaultLayerGroup} label={group.label}>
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
                  </LayerDetails>
                ))}
              </div>
            ) : (
              <>
                <p className={styles.note}>{active?.scope === "whole-building" ? "Whole Building. Morphology and organization. Furniture and room notes start hidden." : active?.scope === "selected-chunks" ? "Selected Chunks. Relationships and local detail, with the closer contour spacing." : "Room Program. Occupation and detail. Morphological contours start hidden."} A layer you change stays. Plans stay flat. Surface fills and occupied interiors appear when this source has verified geometry.</p>
                {graphic ? <GraphicControls graphic={graphic} disabled={!drawingId || busy} onChange={(next) => void saveGraphic(next)} onReset={() => void saveGraphic(null)} /> : null}
              </>
            )}
          </div>
        </div>
      </aside>
      <aside className={`${styles.panel} ${styles.exportPanel}`} aria-label="Export">
        <div className={styles.panelScroll}>
          <section className={styles.band}>
            <h2>Export</h2>
            {drawingId && svg ? (
              <div className={styles.exportBlock}>
                <label className={styles.field}><span>Paper scale</span>
                  <select className={styles.scaleSelect} value={exportScale} onChange={(event) => setExportScale(Number(event.target.value) as (typeof EXPORT_SCALES)[number])}>
                    {EXPORT_SCALES.map((scale) => <option key={scale} value={scale}>1:{scale}</option>)}
                  </select>
                </label>
                <div className={styles.tools}>
                  <a className={styles.export} href={`/api/drawing/export?drawingId=${drawingId}&scale=${exportScale}&research=${researchExport ? "1" : "0"}${source === "test" ? "&source=test" : ""}`} data-export="svg">SVG</a>
                  <a className={styles.export} href={`/lab/drawing?mode=present&drawing=${drawingId}${source === "test" ? "&source=test" : ""}`}>Present</a>
                </div>
                <button className={styles.switch} type="button" data-on={researchExport ? "true" : "false"} aria-pressed={researchExport} onClick={() => setResearchExport((value) => !value)}>Research notes<b /></button>
              </div>
            ) : <p className={styles.quiet}>Generate a sheet to export it.</p>}
          </section>
        </div>
      </aside>
      </div>
      </div>
      <section className={`${styles.frame} ${styles.viewportFrame}`} aria-label="Drawing">
        <div className={styles.stageBar}>
          <p className={styles.stageMeta}>
            <strong>{active?.name ?? "No drawing"}</strong>
            <span>{active ? scopeLabel(active.scope) : "No scope"}</span>
            <span>{drawingId ? `${drawingId} · r${revision ?? "—"}` : "No revision"}</span>
            <span>{geometryName}</span>
          </p>
          {placing ? <p className={styles.stageHint}>{pending ? "Click the other end" : `Placing ${kindLabel(tool)}`}</p> : null}
          <div className={styles.stageActions}>
            <button className={styles.textButton} type="button" onClick={undo} disabled={!svg}>Undo</button>
            <button className={styles.textButton} type="button" onClick={redo} disabled={!svg}>Redo</button>
            <button className={styles.textButton} type="button" onClick={() => nudgeZoom(true)} disabled={!svg}>Zoom out</button>
            <button className={styles.textButton} type="button" onClick={() => nudgeZoom(false)} disabled={!svg}>Zoom in</button>
            <button className={styles.textButton} type="button" onClick={() => setView(null)} disabled={!svg}>Fit</button>
          </div>
        </div>
        {svg ? (
          <div
            ref={viewportRef}
            className={styles.viewport}
            data-tool={placing && !spaceHeld ? "place" : "navigate"}
            data-space={spaceHeld ? "true" : "false"}
            data-drawing-id={drawingId ?? ""}
            data-drawing-type={drawingType}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onAuxClick={(event) => event.preventDefault()}
          >
            <div className={styles.canvas} dangerouslySetInnerHTML={{ __html: svg }} />
          </div>
        ) : <p className={styles.empty}>{catalogueStatus === "loading" ? "Loading drawings." : active ? "No saved drawing. Generate writes this sheet and keeps it." : "No saved drawing."}</p>}
      </section>
      <div className={styles.toolsColumn}>
      <h2 className={styles.panelTitle}>Drawing tools</h2>
      <aside className={`${styles.panel} ${styles.toolsPanel}`} aria-label="Drawing tools">
        <div className={styles.toolHead}>
          <section className={styles.band}>
            <h2>Annotations</h2>
            <label className={styles.field}>
              <span>Text</span>
              <input ref={labelRef} value={labelText} onChange={(event) => setLabelText(event.target.value)} placeholder="Label" />
            </label>
            <div className={styles.tools}>
              <button type="button" data-on={tool === "room-label" ? "true" : "false"} aria-pressed={tool === "room-label"} onClick={() => { setTool("room-label"); setPending(null); }}>Room label</button>
              <button type="button" data-on={tool === "note" ? "true" : "false"} aria-pressed={tool === "note"} onClick={() => { setTool("note"); setPending(null); }}>Note</button>
              <button type="button" data-on={tool === "dimension" ? "true" : "false"} aria-pressed={tool === "dimension"} onClick={() => { setTool("dimension"); setPending(null); }}>Dimension</button>
              <button type="button" data-on={tool === "section-reference" ? "true" : "false"} aria-pressed={tool === "section-reference"} onClick={() => { setTool("section-reference"); setPending(null); }}>Section reference</button>
              <button type="button" data-on={tool === "scale-bar" ? "true" : "false"} aria-pressed={tool === "scale-bar"} onClick={() => { setTool("scale-bar"); setPending(null); }}>Scale bar</button>
              <button type="button" data-on={tool === "research" ? "true" : "false"} aria-pressed={tool === "research"} onClick={() => { setTool("research"); setPending(null); }}>Research note</button>
            </div>
            {pending ? <p className={styles.note}>Click the other end.</p> : null}
          </section>
          <section className={styles.band}>
            <h2>Placement</h2>
            <div className={styles.assist}>
              <span>Editing</span>
              <button type="button" data-on={editing.snap ? "true" : "false"} aria-pressed={editing.snap} onClick={() => setSnap({ snap: !editing.snap })}>Snap</button>
              <button type="button" data-on={editing.align ? "true" : "false"} aria-pressed={editing.align} onClick={() => setSnap({ align: !editing.align })}>Align</button>
            </div>
          </section>
        </div>
        <div className={styles.panelScroll} ref={panelScrollRef}>
          <section className={styles.band}>
            <h2>Entourage</h2>
            <div className={styles.library}>
              {FIGURES.map((item) => (
                <button key={item.id} type="button" data-asset={item.id} data-on={tool === item.kind ? "true" : "false"} aria-pressed={tool === item.kind} onClick={() => { setTool(item.kind); setPending(null); }}>
                  <span className={styles.preview} dangerouslySetInnerHTML={{ __html: assetPreview(item, "section") }} />
                  {item.label}
                </button>
              ))}
            </div>
          </section>
          <section className={styles.band}>
            <h2>Furniture</h2>
            <p className={styles.quiet}>Linework, in feet, placed from the insertion origin. Nothing is drawn until you click the sheet.</p>
            {FURNITURE_PROGRAMS.map(([id, label]) => {
              const items = FURNITURE.filter((item) => item.program === id);
              if (!items.length) return null;
              return (
                <LayerDetails key={id} className={styles.clipDrop} startOpen={id === "work"} label={label}>
                  <div className={styles.library}>
                    {items.map((item) => (
                      <button key={item.id} type="button" data-asset={item.id} data-on={tool === item.kind ? "true" : "false"} aria-pressed={tool === item.kind} onClick={() => { setTool(item.kind); setPending(null); const family = familyOf(item); setArmedParameters(family ? defaultFurnitureParameters(family) : null); }}>
                        <span className={styles.preview} dangerouslySetInnerHTML={{ __html: assetPreview(item) }} />
                        {item.label}
                      </button>
                    ))}
                  </div>
                </LayerDetails>
              );
            })}
            {(() => {
              const armed = FURNITURE.find((item) => item.kind === tool);
              if (!armed) return <p className={styles.quiet}>Library sizes stay with the symbol. Placement does not resize it.</p>;
              const family = familyOf(armed);
              if (!family || !armedParameters) {
                return (
                  <div className={styles.parameters} aria-label={`${armed.label} parameters`}>
                    <span>Width<b>{armed.widthFt} ft</b></span>
                    <span>Depth<b>{armed.depthFt} ft</b></span>
                    <span>Height<b>{armed.heightFt} ft</b></span>
                  </div>
                );
              }
              const writeParameter = (partial: Partial<FurnitureParameters>) => {
                const next = clampFurnitureParameters({ ...armedParameters, ...partial }, family);
                setArmedParameters(next);
                const current = elementsRef.current.find((element) => element.id === selectedId);
                if (!current || familyOf(current) !== family || locked(current)) return;
                void remember(elementsRef.current.map((element) => element.id === current.id ? { ...element, parameters: next, assetVersion: FURNITURE_ASSET_VERSION } : element)).catch((reason: unknown) => {
                  setError(reason instanceof Error ? reason.message : "The drawing notes could not be saved.");
                });
              };
              return (
                <div className={styles.parameters} aria-label={`${armed.label} parameters`}>
                  <CoordinateField label="Length" value={armedParameters.lengthFt} onCommit={(value) => writeParameter({ lengthFt: value })} />
                  <CoordinateField label="Depth" value={armedParameters.depthFt} onCommit={(value) => writeParameter({ depthFt: value })} />
                  <CoordinateField label="Height" value={armedParameters.heightFt} onCommit={(value) => writeParameter({ heightFt: value })} />
                  <CoordinateField label="Curvature" value={armedParameters.curvature} onCommit={(value) => writeParameter({ curvature: value })} />
                  <CoordinateField label="Modules" value={armedParameters.modules} onCommit={(value) => writeParameter({ modules: value })} />
                  <button type="button" className={styles.textButton} disabled={!sheetFrame} onClick={() => setSharedPlacement((value) => !value)}>{sharedPlacement ? "Shared placement" : "This drawing"}</button>
                </div>
              );
            })()}
          </section>
        </div>
        <section className={styles.selectionDock} data-state={selected ? "open" : "idle"} aria-label="Selection">
          {selected ? (
            <>
              <h2>Selection</h2>
              <div className={styles.selection}>
                <p>{kindLabel(selected.kind)}{selected.locked ? " · locked" : ""}{selected.groupId ? " · grouped" : ""}</p>
                <CoordinateField label="X" value={selected.x} onCommit={(value) => writeNumber("x", value)} />
                <CoordinateField label="Y" value={selected.y} onCommit={(value) => writeNumber("y", value)} />
                <CoordinateField label="Rotation" value={selected.rotation} onCommit={(value) => writeNumber("rotation", value)} />
                <button className={styles.textButton} type="button" onClick={() => rotateSelected()}>Rotate</button>
                {familyOf(selected) ? <button className={styles.textButton} type="button" disabled={!sheetFrame} onClick={toggleSelectedSpace}>{selected.space === "world" ? "Shared placement" : "This drawing"}</button> : null}
                <button className={styles.textButton} type="button" onClick={duplicateSelected}>Duplicate</button>
                <button className={styles.textButton} type="button" onClick={groupSelected}>Group</button>
                <button className={styles.textButton} type="button" onClick={lockSelected}>{selected.locked ? "Unlock" : "Lock"}</button>
                <button className={styles.textButton} type="button" onClick={deleteSelected}>Delete</button>
              </div>
            </>
          ) : <p className={styles.selectionStatus}>Selection · Nothing selected.</p>}
        </section>
      </aside>
      </div>
    </div>
  );
}
