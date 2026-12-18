/**
 * Plan and section sheets for one chunk, in the chunk 1 solid style.
 * The Drawing tab lists the saved slices. Cuts stay preview.
 *
 * Usage: npx tsx scripts/chunk-solid-sheet.ts <chunk-number>
 * Re-running replaces chunk-N-01 and chunk-N-02 and writes the next revisions.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectToSheet } from "@/lib/drawing/sheet";
import { sheetFrameOf, writeDrawingOverlay, type DrawingOverlay } from "@/lib/drawing/overlays";
import type { SheetMark, SheetPath } from "@/lib/drawing/document";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";

const port = process.env.SLICING_PORT ?? "43141";
const origin = `http://127.0.0.1:${port}`;
const SLICE_FILE = "data/skill5/evaluated-slices.json";

type Pt = { x: number; y: number };
type Ring = { x: number; z: number }[];

function kindOf(sources: string[]) {
  if (!sources.length) return "other";
  const kind = sources[0]?.split(":")[0];
  if (sources.some((source) => source.split(":")[0] !== kind)) return "mixed";
  return kind === "mass" || kind === "glass" || kind === "skin" ? kind : "other";
}

function round(value: number, places = 2) {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

function endOfObject(raw: string, start: number) {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let index = start; index < raw.length; index += 1) {
    const char = raw[index];
    if (inString) {
      if (escape) escape = false;
      else if (char === "\\") escape = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") {
      inString = true;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  throw new Error("Unclosed slice.");
}

function sliceSpan(raw: string, sampleId: string) {
  const needle = `"sampleId": "${sampleId}"`;
  const at = raw.indexOf(needle);
  if (at < 0 || raw.indexOf(needle, at + needle.length) >= 0) throw new Error(`Expected one ${sampleId}.`);
  const start = raw.lastIndexOf("{", at);
  return { start, end: endOfObject(raw, start) };
}

function indent(value: unknown) {
  return JSON.stringify(value, null, 2).split("\n").map((line, index) => (index === 0 ? line : `    ${line}`)).join("\n");
}

function canon(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canon).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canon(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function hashSlice(slice: EvaluatedSlice) {
  return createHash("sha256").update(canon(slice)).digest("hex").slice(0, 16);
}

function crossings(ring: Ring, x: number) {
  const hits: number[] = [];
  for (let index = 0; index < ring.length; index += 1) {
    const a = ring[index];
    const b = ring[(index + 1) % ring.length];
    const span = b.x - a.x;
    if (Math.abs(span) < 1e-8) continue;
    const t = (x - a.x) / span;
    if (t < 0 || t >= 1) continue;
    hits.push(a.z + t * (b.z - a.z));
  }
  hits.sort((left, right) => left - right);
  let length = 0;
  for (let index = 0; index + 1 < hits.length; index += 2) length += Math.max(0, hits[index + 1] - hits[index]);
  return length;
}

function outlineFile(massFile: string) {
  const directory = path.dirname(massFile);
  const version = massFile.match(/-v(\d+)\.obj$/i)?.[1];
  const versioned = version ? path.join(directory, `floor-outline-v${version}.json`) : "";
  if (versioned && existsSync(versioned)) return versioned;
  const plain = path.join(directory, "floor-outline.json");
  if (existsSync(plain)) return plain;
  throw new Error(`No floor outline next to ${massFile}.`);
}

function project(slice: EvaluatedSlice, point: { x: number; y: number; z: number }) {
  return projectToSheet(point, slice.plane.origin, slice.sheet);
}

function sheetPoint(point: Pt): Pt {
  return { x: round(point.x), y: round(point.y) };
}

function boundsOf(rings: Pt[][]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const ring of rings) for (const point of ring) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  return { minX, maxX, minY, maxY };
}

function legend(rings: Pt[][]) {
  const measured = boundsOf(rings);
  const span = Math.max(measured.maxX - measured.minX, measured.maxY - measured.minY, 1);
  const pad = Math.max(18, Math.min(42, span * 0.45));
  const feet = [10, 20, 50, 100, 200, 400].reduce((best, item) => (item <= span * 0.28 ? item : best), 10);
  const originX = measured.minX + Math.min(span * 0.46, feet * 1.6);
  const swatch = Math.max(8, pad * 0.16);
  const row = pad * 0.11;
  const y = measured.maxY + pad * 0.7 - row;
  const size = pad * 0.05;
  const paths: SheetPath[] = [
    {
      id: "solid-legend-mask",
      rings: [[
        { x: round(originX - 1), y: round(y - row * 0.42) },
        { x: round(originX + swatch + size * 8), y: round(y - row * 0.42) },
        { x: round(originX + swatch + size * 8), y: round(y + size * 1.15) },
        { x: round(originX - 1), y: round(y + size * 1.15) },
      ]],
      fill: "#000000",
      fillRule: null,
      stroke: null,
      lineWeight: null,
    },
    {
      id: "solid-legend-roof",
      rings: [[
        { x: round(originX), y: round(y - 0.75) },
        { x: round(originX + swatch), y: round(y - 0.75) },
        { x: round(originX + swatch), y: round(y + 0.75) },
        { x: round(originX), y: round(y + 0.75) },
      ]],
      fill: "#d0d0cc",
      fillRule: null,
      stroke: null,
      lineWeight: null,
    },
  ];
  const marks: SheetMark[] = [{
    kind: "text",
    id: "solid-legend-roof-label",
    text: "ROOF",
    at: { x: round(originX + swatch + size * 1.2), y: round(y) },
    sizeFt: round(size),
    color: "#9a9a9a",
    anchor: "start",
  }];
  return { paths, marks };
}

function massPaths(slice: EvaluatedSlice): SheetPath[] {
  return slice.regions.flatMap((region, index) => {
    if (region.role !== "subject" || kindOf(region.sources) !== "mass") return [];
    const rings = [region.outer, ...region.holes].map((ring) => ring.map((point) => sheetPoint(project(slice, point))));
    return [{
      id: `solid-mass-${index}`,
      rings,
      fill: "#f2f2ee",
      fillRule: "evenodd" as const,
      stroke: null,
      lineWeight: null,
      paint: "cut-mass" as const,
    }];
  });
}

function glassPaths(slice: EvaluatedSlice): SheetPath[] {
  return slice.regions.flatMap((region, index) => {
    if (region.role !== "subject" || kindOf(region.sources) !== "glass") return [];
    return [region.outer, ...region.holes].map((ring, ringIndex) => ({
      id: `solid-glass-${index}-${ringIndex}`,
      rings: [ring.map((point) => sheetPoint(project(slice, point)))],
      fill: null,
      fillRule: null,
      stroke: "#9a9a9a",
      lineWeight: "note" as const,
    }));
  });
}

function floorPaths(slice: EvaluatedSlice, file: string): SheetPath[] {
  const outline = JSON.parse(readFileSync(file, "utf8")) as { loops: { x: number; z: number }[][] };
  return outline.loops.map((loop, index) => ({
    id: `solid-floor-${index}`,
    rings: [loop.map((point) => sheetPoint(project(slice, { x: point.x, y: 0, z: point.z })))],
    fill: "#333333",
    fillRule: "evenodd" as const,
    stroke: null,
    lineWeight: null,
  }));
}

function roofPaths(slice: EvaluatedSlice): SheetPath[] {
  return slice.regions.flatMap((region, index) => {
    if (region.role !== "subject" || kindOf(region.sources) !== "skin" || region.outer.length < 3) return [];
    const rings = [region.outer, ...region.holes].map((ring) => ring.map((point) => sheetPoint(project(slice, point))));
    return [{
      id: `solid-roof-${index}`,
      rings,
      fill: "#d0d0cc",
      fillRule: "evenodd" as const,
      stroke: null,
      lineWeight: null,
    }];
  });
}

function subjectRings(slice: EvaluatedSlice) {
  const rings: Pt[][] = [];
  for (const region of slice.regions) {
    if (region.role !== "subject") continue;
    const kind = kindOf(region.sources);
    if (kind !== "mass" && kind !== "glass") continue;
    rings.push(region.outer.map((point) => project(slice, point)));
  }
  return rings;
}

function withoutSkin(slice: EvaluatedSlice): EvaluatedSlice {
  return {
    ...slice,
    regions: slice.regions.filter((region) => kindOf(region.sources) !== "skin"),
    openChains: slice.openChains.filter((chain) => kindOf(chain.sources) !== "skin"),
    updatedAt: new Date().toISOString(),
  };
}

async function postJson(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = text ? JSON.parse(text) as { error?: string; drawingId?: string; revision?: number; svg?: string } : {};
  if (!response.ok) throw new Error(parsed.error || text.slice(0, 500) || `Request failed (${response.status}).`);
  return parsed;
}

function readCatalogue() {
  return JSON.parse(readFileSync(SLICE_FILE, "utf8")) as { slices: EvaluatedSlice[] };
}

function replaceSlice(raw: string, slice: EvaluatedSlice) {
  const span = sliceSpan(raw, slice.sampleId);
  return `${raw.slice(0, span.start)}${indent(slice)}${raw.slice(span.end)}`;
}

async function main() {
  const chunkNumber = Number(process.argv.slice(2).find((arg) => /^\d+$/.test(arg)));
  if (!Number.isInteger(chunkNumber) || chunkNumber < 1) {
    console.error("Usage: npx tsx scripts/chunk-solid-sheet.ts <chunk-number>");
    process.exit(1);
  }
  const chunkId = `chunk-${chunkNumber}`;
  const planId = `${chunkId}-01`;
  const sectionId = `${chunkId}-02`;
  const manifestPath = path.join("data", "interpretation", "lab", `${chunkId}-final`, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`Missing ${manifestPath}.`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { pieces?: { kind?: string; file?: string }[] };
  const massFile = manifest.pieces?.find((piece) => piece.kind === "mass" && piece.file)?.file;
  if (!massFile) throw new Error(`${manifestPath} has no mass piece.`);
  const outline = outlineFile(massFile);

  const before = readCatalogue();
  const protectedHashes = new Map(before.slices.filter((slice) => slice.sliceId !== planId && slice.sliceId !== sectionId).map((slice) => [slice.sliceId, hashSlice(slice)]));

  await postJson(`${origin}/api/slicing/definitions`, {
    sliceId: planId,
    name: `Chunk ${chunkNumber} plan 4.01`,
    scope: "selected-chunks",
    elementIds: ["mass", "glass", "skin"],
    roomId: null,
    type: "horizontal",
    offsetFt: 4.01,
    rotationY: 0,
    showSubject: true,
    showContext: false,
    keepNormalSide: false,
    model: `chunk:${chunkId}`,
  });

  const planned = readCatalogue().slices.find((slice) => slice.sliceId === planId);
  if (!planned) throw new Error(`${planId} was not saved.`);
  if (planned.sourceKind !== "preview" || planned.sourceFinalModelRevisionId !== null) throw new Error("Plan lineage must stay preview.");
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const massRings: Ring[] = [];
  for (const region of planned.regions) {
    if (region.role !== "subject" || kindOf(region.sources) !== "mass") continue;
    const ring = region.outer.map((point) => ({ x: point.x, z: point.z }));
    massRings.push(ring);
    for (const point of ring) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z);
      maxZ = Math.max(maxZ, point.z);
    }
  }
  if (!massRings.length) throw new Error(`${planId} has no mass cut.`);
  const floor = JSON.parse(readFileSync(outline, "utf8")) as { loops: { x: number; z: number }[][] };
  for (const loop of floor.loops) for (const point of loop) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minZ = Math.min(minZ, point.z);
    maxZ = Math.max(maxZ, point.z);
  }
  let best = { ratio: 0.47, x: minX + (maxX - minX) * 0.47, massFt: -1 };
  for (let ratio = 0.37; ratio <= 0.57001; ratio += 0.005) {
    const x = minX + (maxX - minX) * ratio;
    const massFt = massRings.reduce((sum, ring) => sum + crossings(ring, x), 0);
    const closer = Math.abs(ratio - 0.47) < Math.abs(best.ratio - 0.47) - 1e-9;
    if (massFt > best.massFt + 0.05 || (Math.abs(massFt - best.massFt) <= 0.05 && closer)) best = { ratio, x, massFt };
  }
  const offsetFt = round(best.x - planned.plane.origin.x, 3);

  await postJson(`${origin}/api/slicing/definitions`, {
    sliceId: sectionId,
    name: `Chunk ${chunkNumber} section A-A`,
    scope: "selected-chunks",
    elementIds: ["mass", "glass", "skin"],
    roomId: null,
    type: "vertical",
    offsetFt,
    rotationY: Math.PI / 2,
    showSubject: true,
    showContext: false,
    keepNormalSide: false,
    model: `chunk:${chunkId}`,
  });

  const saved = readCatalogue();
  for (const slice of saved.slices) {
    if (slice.sliceId === planId || slice.sliceId === sectionId) continue;
    if (protectedHashes.get(slice.sliceId) !== hashSlice(slice)) throw new Error(`${slice.sliceId} changed while saving ${chunkId}.`);
  }
  const plan = saved.slices.find((slice) => slice.sliceId === planId);
  const section = saved.slices.find((slice) => slice.sliceId === sectionId);
  if (!plan || !section) throw new Error("The saved chunk slices are missing.");
  if (section.sourceKind !== "preview" || section.sourceFinalModelRevisionId !== null) throw new Error("Section lineage must stay preview.");
  if (section.sheet.rightLabel !== "N" || section.sheet.right.z !== 1 || section.sheet.look.x >= 0 || !section.sheet.caption.includes("N →")) {
    throw new Error(`Section sheet is ${section.sheet.caption}.`);
  }
  const roofs = roofPaths(section);
  if (!roofs.length) throw new Error(`${sectionId} skin cut has no closed roof region.`);
  const skinChains = section.openChains.filter((chain) => kindOf(chain.sources) === "skin").length;

  let raw = readFileSync(SLICE_FILE, "utf8");
  const untouched = new Map([...protectedHashes.keys()].map((id) => {
    const sample = saved.slices.find((slice) => slice.sliceId === id);
    if (!sample) throw new Error(`Missing ${id}.`);
    const span = sliceSpan(raw, sample.sampleId);
    return [id, raw.slice(span.start, span.end)] as const;
  }));
  const planClean = withoutSkin(plan);
  const sectionClean = withoutSkin(section);
  raw = replaceSlice(raw, sectionClean);
  raw = replaceSlice(raw, planClean);
  for (const [id, text] of untouched) {
    const sample = saved.slices.find((slice) => slice.sliceId === id);
    const span = sliceSpan(raw, sample!.sampleId);
    if (raw.slice(span.start, span.end) !== text) throw new Error(`${id} was rewritten.`);
  }
  JSON.parse(raw);
  const temporary = `${SLICE_FILE}.tmp`;
  writeFileSync(temporary, raw);
  rmSync(SLICE_FILE, { force: true });
  renameSync(temporary, SLICE_FILE);

  const planSheet = await postJson(`${origin}/api/drawing/generate`, { sliceId: planId, fast: true });
  const sectionSheet = await postJson(`${origin}/api/drawing/generate`, { sliceId: sectionId, fast: true });
  if (!planSheet.drawingId || !sectionSheet.drawingId || planSheet.revision == null || sectionSheet.revision == null) {
    throw new Error("Generate did not return a revision.");
  }
  if ((planSheet.svg ?? "").includes('id="skin-') || (sectionSheet.svg ?? "").includes('id="skin-')) throw new Error("Skin is still drawn.");

  const stored = readCatalogue();
  const planRecord = stored.slices.find((slice) => slice.sliceId === planId);
  const sectionRecord = stored.slices.find((slice) => slice.sliceId === sectionId);
  if (!planRecord || !sectionRecord) throw new Error("Edited slices did not persist.");
  const planeX = sectionRecord.plane.origin.x;
  const south = project(planRecord, { x: planeX, y: 4.01, z: minZ });
  const north = project(planRecord, { x: planeX, y: 4.01, z: maxZ });
  const lineY = round(south.y);
  const cutPath: SheetPath & { dash?: number[] } = {
    id: "solid-cut-a",
    rings: [[{ x: round(south.x), y: lineY }, { x: round(north.x), y: lineY }]],
    fill: null,
    fillRule: null,
    stroke: "#9a9a9a",
    lineWeight: "note",
    open: true,
    dash: [1.5, 0.9],
  };
  const cutMarks: SheetMark[] = [
    { kind: "text", id: "solid-cut-a-south", text: "A-A", at: { x: round(south.x + 1.2), y: round(lineY + 1.8) }, sizeFt: 2.2, color: "#9a9a9a", anchor: "start" },
    { kind: "text", id: "solid-cut-a-north", text: "A-A", at: { x: round(north.x - 1.2), y: round(lineY + 1.8) }, sizeFt: 2.2, color: "#9a9a9a", anchor: "end" },
  ];
  const planLegend = legend(subjectRings(planClean));
  const sectionLegend = legend(subjectRings(sectionClean));
  const roofMark = roofs[0]?.rings[0]?.[0];
  const planOverlay: DrawingOverlay = {
    contract: "skill5-drawing-overlay-v1",
    drawingId: planSheet.drawingId,
    basedOnRevision: planSheet.revision,
    drawingType: "floor-plan",
    furniture: [...floorPaths(planRecord, outline), ...massPaths(planRecord), ...glassPaths(planRecord), ...planLegend.paths, cutPath],
    entourage: [],
    annotations: [...planLegend.marks, ...cutMarks],
    visibility: { furniture: true },
    sheetFrame: sheetFrameOf(planRecord),
    updatedAt: "",
  };
  const sectionOverlay: DrawingOverlay = {
    contract: "skill5-drawing-overlay-v1",
    drawingId: sectionSheet.drawingId,
    basedOnRevision: sectionSheet.revision,
    drawingType: "section",
    furniture: [...roofs, ...glassPaths(sectionRecord), ...sectionLegend.paths],
    entourage: [],
    annotations: [
      ...sectionLegend.marks,
      ...(roofMark ? [{ kind: "text" as const, id: "solid-roof-note", text: "Roof (reference)", at: { x: roofMark.x, y: round(roofMark.y + 2.4) }, sizeFt: 2.4, color: "#9a9a9a", anchor: "start" as const }] : []),
    ],
    visibility: { furniture: true },
    sheetFrame: sheetFrameOf(sectionRecord),
    updatedAt: "",
  };
  writeDrawingOverlay(planOverlay);
  writeDrawingOverlay(sectionOverlay);

  console.log(JSON.stringify({
    plan: planRecord.name,
    section: sectionRecord.name,
    drawing: { plan: `${planSheet.drawingId} r${planSheet.revision}`, section: `${sectionSheet.drawingId} r${sectionSheet.revision}` },
    planeX: round(planeX, 3),
    ratio: round(best.ratio, 3),
    massFt: round(best.massFt, 1),
    caption: sectionRecord.sheet.caption,
    roofs: roofs.length,
    skinChainsDropped: skinChains,
  }));
}

void main();
