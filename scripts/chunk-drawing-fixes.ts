/**
 * Apply hand corrections to one chunk's plan and section sheets.
 *
 * Reads data/interpretation/lab/chunk-N-v4/drawing-fixes.json and writes
 * only elements tagged "fix-" into the drawing overlay. A second run replaces
 * those elements. Everything else in the overlay stays. A missing file clears
 * the corrections.
 *
 * Coordinates are sheet feet. Usage:
 *   npx tsx scripts/chunk-drawing-fixes.ts <chunk-number>
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { CLEAN_POCHE, type SheetMark } from "@/lib/drawing/document";
import {
  DRAWING_FIX_PREFIX,
  drawingOverlayPath,
  readDrawingOverlay,
  sheetFrameOf,
  writeDrawingOverlay,
  type DrawingOverlay,
  type DrawingOverlayPath,
} from "@/lib/drawing/overlays";
import { readDrawingRecords } from "@/lib/drawing/records";
import { readEvaluatedSlice } from "@/lib/slicing/definitions";

const WALL_THICKNESS_FT = 0.5;
const CIRCULATION_DASH = [1.5, 0.9];

type Point = { x: number; y: number };
type SheetKey = "plan" | "section";

type WallPatch = { id: string; thickness?: number; polygon?: Point[]; polyline?: Point[] };
type Opening = { id: string; kind: "door" | "window" | "passage"; at: Point; width: number; rotation: number; depth?: number };
type Circulation = { id: string; points: Point[]; label?: string };
type SheetFixes = { wallPatches?: WallPatch[]; openings?: Opening[]; circulation?: Circulation[] };

const args = process.argv.slice(2);
const chunkNumber = Number(args.find((arg) => /^\d+$/.test(arg)));
if (!Number.isInteger(chunkNumber) || chunkNumber < 1) {
  console.error("Usage: npx tsx scripts/chunk-drawing-fixes.ts <chunk-number>");
  process.exit(1);
}

const chunkId = `chunk-${chunkNumber}`;
const fixesFile = path.join(process.cwd(), "data", "interpretation", "lab", `${chunkId}-v4`, "drawing-fixes.json");

function fail(message: string): never {
  throw new Error(message);
}

function point(value: unknown, where: string): Point {
  if (!value || typeof value !== "object") fail(`${where} needs a point.`);
  const item = value as { x?: unknown; y?: unknown };
  if (typeof item.x !== "number" || typeof item.y !== "number" || !Number.isFinite(item.x) || !Number.isFinite(item.y)) {
    fail(`${where} needs finite x and y.`);
  }
  return { x: round(item.x), y: round(item.y) };
}

function round(value: number) {
  return Math.round(value * 1e4) / 1e4;
}

function points(value: unknown, where: string, minimum: number) {
  if (!Array.isArray(value) || value.length < minimum) fail(`${where} needs at least ${minimum} points.`);
  return value.map((item, index) => point(item, `${where} point ${index + 1}`));
}

function readFixes(): { plan: SheetFixes; section: SheetFixes } {
  if (!existsSync(fixesFile)) return { plan: {}, section: {} };
  const parsed = JSON.parse(readFileSync(fixesFile, "utf8")) as { plan?: unknown; section?: unknown };
  return { plan: sheetFixes(parsed.plan, "plan"), section: sheetFixes(parsed.section, "section") };
}

function sheetFixes(value: unknown, sheet: SheetKey): SheetFixes {
  if (value == null) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${sheet} must be an object.`);
  const body = value as SheetFixes;
  const patches = body.wallPatches?.map((item, index) => wallPatch(item, `${sheet}.wallPatches[${index}]`)) ?? [];
  const openings = body.openings?.map((item, index) => opening(item, `${sheet}.openings[${index}]`)) ?? [];
  const circulation = body.circulation?.map((item, index) => circulationItem(item, `${sheet}.circulation[${index}]`)) ?? [];
  const ids = [...patches, ...openings, ...circulation].map((item) => item.id);
  if (new Set(ids).size !== ids.length) fail(`${sheet} repeats an id.`);
  return { wallPatches: patches, openings, circulation };
}

function wallPatch(value: unknown, where: string): WallPatch {
  if (!value || typeof value !== "object") fail(`${where} must be an object.`);
  const item = value as WallPatch;
  if (typeof item.id !== "string" || !item.id.trim()) fail(`${where} needs an id.`);
  const polygon = item.polygon == null ? undefined : points(item.polygon, `${where}.polygon`, 3);
  const polyline = item.polyline == null ? undefined : points(item.polyline, `${where}.polyline`, 2);
  if (Boolean(polygon) === Boolean(polyline)) fail(`${where} needs a polygon or a polyline.`);
  const thickness = item.thickness == null ? WALL_THICKNESS_FT : item.thickness;
  if (typeof thickness !== "number" || !Number.isFinite(thickness) || thickness <= 0 || thickness > 20) {
    fail(`${where} thickness must be between 0 and 20 ft.`);
  }
  return { id: item.id.trim(), thickness, polygon, polyline };
}

function opening(value: unknown, where: string): Opening {
  if (!value || typeof value !== "object") fail(`${where} must be an object.`);
  const item = value as Opening;
  if (typeof item.id !== "string" || !item.id.trim()) fail(`${where} needs an id.`);
  if (item.kind !== "door" && item.kind !== "window" && item.kind !== "passage") fail(`${where} kind must be door, window, or passage.`);
  const width = item.width;
  const depth = item.depth == null ? WALL_THICKNESS_FT : item.depth;
  const rotation = item.rotation;
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0 || width > 40) fail(`${where} width must be between 0 and 40 ft.`);
  if (typeof depth !== "number" || !Number.isFinite(depth) || depth <= 0 || depth > 20) fail(`${where} depth must be between 0 and 20 ft.`);
  if (typeof rotation !== "number" || !Number.isFinite(rotation)) fail(`${where} needs a rotation in degrees.`);
  return { id: item.id.trim(), kind: item.kind, at: point(item.at, `${where}.at`), width: round(width), rotation: round(rotation), depth: round(depth) };
}

function circulationItem(value: unknown, where: string): Circulation {
  if (!value || typeof value !== "object") fail(`${where} must be an object.`);
  const item = value as Circulation;
  if (typeof item.id !== "string" || !item.id.trim()) fail(`${where} needs an id.`);
  const label = item.label == null ? undefined : item.label;
  if (label != null && typeof label !== "string") fail(`${where} label must be text.`);
  return { id: item.id.trim(), points: points(item.points, `${where}.points`, 2), label: label?.trim() || undefined };
}

function place(local: Point, at: Point, rotation: number): Point {
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { x: round(at.x + local.x * cos - local.y * sin), y: round(at.y + local.x * sin + local.y * cos) };
}

function ring(corners: Point[]) {
  const first = corners[0];
  const last = corners[corners.length - 1];
  const closed = first && last && first.x === last.x && first.y === last.y;
  return closed ? corners.slice(0, -1) : corners;
}

function thickPolyline(line: Point[], thickness: number): Point[] {
  const half = thickness / 2;
  const left: Point[] = [];
  const right: Point[] = [];
  for (let index = 0; index < line.length; index += 1) {
    const previous = line[Math.max(0, index - 1)];
    const next = line[Math.min(line.length - 1, index + 1)];
    const length = Math.hypot(next.x - previous.x, next.y - previous.y) || 1;
    const nx = -(next.y - previous.y) / length;
    const ny = (next.x - previous.x) / length;
    left.push({ x: round(line[index].x + nx * half), y: round(line[index].y + ny * half) });
    right.push({ x: round(line[index].x - nx * half), y: round(line[index].y - ny * half) });
  }
  return [...left, ...right.reverse()];
}

function rectangle(width: number, depth: number): Point[] {
  const hx = width / 2;
  const hy = depth / 2;
  return [{ x: -hx, y: -hy }, { x: hx, y: -hy }, { x: hx, y: hy }, { x: -hx, y: hy }];
}

function arc(center: Point, from: Point, to: Point) {
  const start = Math.atan2(from.y - center.y, from.x - center.x);
  let sweep = Math.atan2(to.y - center.y, to.x - center.x) - start;
  if (sweep <= -Math.PI) sweep += Math.PI * 2;
  if (sweep > Math.PI) sweep -= Math.PI * 2;
  const radius = Math.hypot(from.x - center.x, from.y - center.y);
  const steps = 12;
  return Array.from({ length: steps + 1 }, (_, index) => {
    const angle = start + sweep * (index / steps);
    return { x: round(center.x + Math.cos(angle) * radius), y: round(center.y + Math.sin(angle) * radius) };
  });
}

function arrowHead(from: Point, to: Point): Point[][] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  const size = Math.min(8, length * 0.28);
  const ux = dx / length;
  const uy = dy / length;
  const base = { x: to.x - ux * size, y: to.y - uy * size };
  return [
    [to, { x: round(base.x + uy * size * 0.45), y: round(base.y - ux * size * 0.45) }],
    [to, { x: round(base.x - uy * size * 0.45), y: round(base.y + ux * size * 0.45) }],
  ];
}

function filled(id: string, loop: Point[], fill: string, paint?: DrawingOverlayPath["paint"]): DrawingOverlayPath {
  return {
    id,
    rings: [ring(loop)],
    fill,
    fillRule: "evenodd",
    stroke: null,
    lineWeight: null,
    ...(paint ? { paint } : {}),
  };
}

function stroke(id: string, loops: Point[][], weight: DrawingOverlayPath["lineWeight"], color: string, dash?: number[]): DrawingOverlayPath {
  return {
    id,
    rings: loops,
    fill: null,
    fillRule: null,
    stroke: color,
    lineWeight: weight,
    open: true,
    ...(dash ? { dash } : {}),
  };
}

function build(sheet: SheetKey, fixes: SheetFixes) {
  const paths: DrawingOverlayPath[] = [];
  const marks: SheetMark[] = [];
  const id = (role: string, name: string) => `${DRAWING_FIX_PREFIX}${sheet}-${role}-${name}`;
  for (const patch of fixes.wallPatches ?? []) {
    const loop = patch.polygon ? ring(patch.polygon) : thickPolyline(patch.polyline ?? [], patch.thickness ?? WALL_THICKNESS_FT);
    paths.push(filled(id("wall", patch.id), loop, CLEAN_POCHE.cutMass, "cut-mass"));
  }
  for (const item of fixes.openings ?? []) {
    const depth = item.depth ?? WALL_THICKNESS_FT;
    const gap = rectangle(item.width, depth).map((corner) => place(corner, item.at, item.rotation));
    paths.push(filled(id(item.kind, item.id), gap, CLEAN_POCHE.background));
    if (item.kind === "door") {
      const hinge = place({ x: -item.width / 2, y: 0 }, item.at, item.rotation);
      const closed = place({ x: item.width / 2, y: 0 }, item.at, item.rotation);
      const opened = place({ x: -item.width / 2, y: item.width }, item.at, item.rotation);
      paths.push(stroke(id("door", `${item.id}-swing`), [arc(hinge, closed, opened)], "note", CLEAN_POCHE.annotationQuiet));
    }
    if (item.kind === "window") {
      const inset = Math.min(0.15, item.width * 0.04);
      const lines = [-0.25, 0, 0.25].map((band) => [
        place({ x: -item.width / 2 + inset, y: depth * band }, item.at, item.rotation),
        place({ x: item.width / 2 - inset, y: depth * band }, item.at, item.rotation),
      ]);
      paths.push(stroke(id("window", `${item.id}-lines`), lines, "note", CLEAN_POCHE.annotationQuiet));
    }
  }
  for (const item of fixes.circulation ?? []) {
    paths.push(stroke(id("circulation", item.id), [item.points], "arrow", CLEAN_POCHE.annotation, CIRCULATION_DASH));
    const last = item.points[item.points.length - 1];
    const before = item.points[item.points.length - 2];
    paths.push(stroke(id("circulation", `${item.id}-head`), arrowHead(before, last), "arrow", CLEAN_POCHE.annotation));
    if (item.label) {
      const mid = item.points[Math.floor((item.points.length - 1) / 2)];
      marks.push({
        kind: "text",
        id: id("circulation", `${item.id}-label`),
        text: item.label,
        at: { x: mid.x, y: round(mid.y + 1.6) },
        sizeFt: 2.4,
        color: CLEAN_POCHE.annotation,
        anchor: "middle",
      });
    }
  }
  return { paths, marks };
}

function sameDrawn(overlay: DrawingOverlay, next: DrawingOverlay) {
  return JSON.stringify(overlay.furniture) === JSON.stringify(next.furniture)
    && JSON.stringify(overlay.entourage) === JSON.stringify(next.entourage)
    && JSON.stringify(overlay.annotations) === JSON.stringify(next.annotations)
    && JSON.stringify(overlay.elements ?? null) === JSON.stringify(next.elements ?? null)
    && overlay.basedOnRevision === next.basedOnRevision
    && JSON.stringify(overlay.sheetFrame ?? null) === JSON.stringify(next.sheetFrame ?? null);
}

function applySheet(sliceId: string, sheet: SheetKey, fixes: SheetFixes) {
  const record = readDrawingRecords().find((item) => item.sourceSliceId === sliceId);
  if (!record) fail(`No drawing record cites ${sliceId}.`);
  const slice = readEvaluatedSlice(sliceId);
  if (!slice) fail(`${sliceId} is not in the evaluated catalogue.`);
  const drawn = build(sheet, fixes);
  const overlay = readDrawingOverlay(record.drawingId);
  const furniture = [...overlay.furniture.filter((item) => !item.id.startsWith(DRAWING_FIX_PREFIX)), ...drawn.paths];
  const entourage = overlay.entourage.filter((item) => !item.id.startsWith(DRAWING_FIX_PREFIX));
  const annotations = [...overlay.annotations.filter((item) => !item.id.startsWith(DRAWING_FIX_PREFIX)), ...drawn.marks];
  const elements = Array.isArray(overlay.elements) ? overlay.elements.filter((item) => !item.id.startsWith(DRAWING_FIX_PREFIX)) : undefined;
  const file = drawingOverlayPath(record.drawingId);
  const hadFile = existsSync(file);
  const graphics = furniture.length + entourage.length + annotations.length + (elements?.length ?? 0);
  const settings = Boolean(overlay.visibility || overlay.representation || overlay.editing || overlay.groups?.length);
  if (!graphics && !settings) {
    if (hadFile) rmSync(file);
    return { drawingId: record.drawingId, sliceId, paths: 0, marks: 0, removed: hadFile };
  }
  const next: DrawingOverlay = {
    ...overlay,
    drawingId: record.drawingId,
    basedOnRevision: record.revision,
    drawingType: slice.drawingType,
    sheetFrame: sheetFrameOf(slice),
    furniture,
    entourage,
    annotations,
    elements,
  };
  if (sameDrawn(overlay, next)) {
    return { drawingId: record.drawingId, sliceId, paths: drawn.paths.length, marks: drawn.marks.length, unchanged: true };
  }
  writeDrawingOverlay(next);
  return { drawingId: record.drawingId, sliceId, paths: drawn.paths.length, marks: drawn.marks.length, file };
}

function main() {
  const fixes = readFixes();
  const plan = applySheet(`${chunkId}-01`, "plan", fixes.plan);
  const section = applySheet(`${chunkId}-02`, "section", fixes.section);
  console.log(JSON.stringify({ chunkId, fixesFile, present: existsSync(fixesFile), plan, section }));
}

try {
  main();
} catch (reason) {
  console.error(reason instanceof Error ? reason.message : reason);
  process.exit(1);
}
