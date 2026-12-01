/**
 * Drawing studio checks that do not recut the live catalogue.
 * Run: npx tsx --tsconfig tsconfig.json lib/drawing/verify-studio.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLEAN_POCHE, exportStrokeFeet, buildDrawingSheet } from "./document";
import { profileLayerDefaults, resolveRepresentation } from "./representation";
import { sectionDepthBands } from "./linework";
import { applyLayerVisibility } from "./layers";
import { readDrawingOverlay, writeDrawingOverlay } from "./overlays";
import { materializeElements } from "./symbols";
import { inspectSvg, presentOnScreen, renderSheetSvg } from "./svg";
import { DRAWINGS_PATH } from "./records";
import { EVALUATED_SLICES_PATH } from "@/lib/slicing/definitions";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";

function sha(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

const sliceHash = sha(EVALUATED_SLICES_PATH);
const drawingHash = sha(DRAWINGS_PATH);

assert.notEqual(CLEAN_POCHE.silhouette, CLEAN_POCHE.cutMass);
assert.equal(CLEAN_POCHE.background, "#000000");
assert.equal(CLEAN_POCHE.cutMass, "#f2f2ee");
assert.equal(CLEAN_POCHE.occupied, "#191919");
assert.equal(CLEAN_POCHE.surfaceNear, "#333333");
assert.equal(CLEAN_POCHE.surfaceFar, "#242424");
assert.equal(CLEAN_POCHE.exportMm.enclosure, 0.5);
assert.equal(CLEAN_POCHE.screenPx.enclosure, 3.5);
assert.equal(CLEAN_POCHE.enclosure, "#d0d0cc");
assert.equal(CLEAN_POCHE.screenPx["subject-cut"], 0);
assert.equal(CLEAN_POCHE.screenPx.enclosure, 3.5);
assert.equal(CLEAN_POCHE.screenPx["beyond-silhouette"], 3.4);
assert.equal(CLEAN_POCHE.screenPx.beyond, 2.6);
assert.equal(CLEAN_POCHE.screenPx.secondary, 2.2);
assert.equal(CLEAN_POCHE.screenPx.furniture, 1.5);
assert.equal(CLEAN_POCHE.screenPx.note, 1.5);
assert.equal(CLEAN_POCHE.screenPx.contour, 1.8);
assert.equal(CLEAN_POCHE.screenPx.context, 1.8);
assert.equal(CLEAN_POCHE.screenPx["context-hole"], 1.8);
assert.notEqual(CLEAN_POCHE.contextLine, CLEAN_POCHE.projectedContext);
assert.equal(exportStrokeFeet("subject-cut"), 0);
assert.ok(exportStrokeFeet("enclosure") > 0);
assert.notEqual(CLEAN_POCHE.screenPx.enclosure, exportStrokeFeet("enclosure"));

const slice = {
  sliceId: "T01",
  name: "Fixture",
  drawingType: "floor-plan",
  sourceKind: "preview",
  sourceRevision: "fixture",
  sourceFinalModelRevisionId: null,
  assemblyId: "A07",
  showSubject: true,
  showContext: false,
  regions: [{
    role: "subject",
    outer: [
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
      { x: 10, y: 0, z: 10 },
      { x: 0, y: 0, z: 10 },
    ],
    holes: [],
  }],
  openChains: [],
  sheet: {
    caption: "W ↑ · N →",
    rightLabel: "N",
    upLabel: "W",
    right: { x: 0, y: 0, z: 1 },
    up: { x: -1, y: 0, z: 0 },
    look: { x: 0, y: -1, z: 0 },
  },
  view: { label: "look down" },
  plane: { origin: { x: 0, y: 0, z: 0 } },
} as unknown as EvaluatedSlice;

const sheet = buildDrawingSheet(slice, {
  beyond: {
    status: "projected",
    paths: [
      {
        id: "contour-subject-0",
        rings: [[{ x: 1, y: 1 }, { x: 4, y: 1 }]],
        fill: null,
        fillRule: null,
        stroke: CLEAN_POCHE.contourLine,
        lineWeight: "contour",
      },
      {
        id: "beyond-subject-silhouette-0",
        rings: [[{ x: 0, y: 0 }, { x: 2, y: 3 }]],
        fill: null,
        fillRule: null,
        stroke: CLEAN_POCHE.secondaryLine,
        lineWeight: "beyond-silhouette",
      },
    ],
  },
});
assert.equal(sheet.layers.find((layer) => layer.id === "contours")?.paths.length, 1);
assert.equal(sheet.layers.find((layer) => layer.id === "beyond-cut")?.paths.length, 1);
assert.equal(sheet.layers.find((layer) => layer.id === "subject-cut")?.paths[0]?.stroke, CLEAN_POCHE.silhouette);
assert.equal(sheet.layers.find((layer) => layer.id === "subject-poche")?.paths[0]?.fill, CLEAN_POCHE.cutMass);
assert.equal(sheet.layers.find((layer) => layer.id === "occupied-interior")?.paths.length, 0);
assert.equal(sheet.layers.find((layer) => layer.id === "occupied-interior")?.status, "no-verified-occupation");
assert.equal(sheet.layers.find((layer) => layer.id === "enclosure")?.paths.length, 0);
assert.equal(sheet.layers.find((layer) => layer.id === "enclosure")?.status, "no-verified-enclosure");
assert.doesNotMatch(renderSheetSvg(sheet), /data-paint="surface-near"|data-paint="occupied"/);
const clamped = resolveRepresentation({ maxDeviationFt: 40, maxAreaFraction: 0, background: "red", fontFamily: "Times", typeWeight: 900 });
assert.equal(clamped.maxDeviationFt, 2);
assert.equal(clamped.maxAreaFraction, 0.005);
assert.equal(clamped.background, "#000000");
assert.equal(clamped.fontFamily, CLEAN_POCHE.fontFamily);
assert.equal(clamped.typeWeight, 700);
assert.equal(profileLayerDefaults("room-program").contours, false);
assert.equal(profileLayerDefaults("whole-building").furniture, false);
assert.equal(profileLayerDefaults("selected-chunks").entourage, false);
assert.equal(resolveRepresentation(undefined, "selected-chunks").contourSpacing, 2);
assert.equal(resolveRepresentation({ contourSpacing: 9 }, "selected-chunks").contourSpacing, 9);
assert.equal(resolveRepresentation(undefined, "whole-building").depthMinSpanFt, 6);
assert.equal(resolveRepresentation(undefined, "selected-chunks").depthMinSpanFt, 3);
assert.equal(resolveRepresentation(undefined, "room-program").depthMinSpanFt, 2);
assert.equal(resolveRepresentation({ depthMinSpanFt: 4 }, "whole-building").depthMinSpanFt, 4);
assert.equal(resolveRepresentation({ occupied: "#123456" }, "room-program").occupied, "#123456");
assert.equal(resolveRepresentation({ occupied: "#123456" }, "room-program").surfaceFar, "#242424");
assert.equal(resolveRepresentation({ exportMm: { enclosure: 0.35 } }, "whole-building").exportMm.enclosure, 0.35);
assert.equal(resolveRepresentation({ exportMm: { enclosure: 0.35 } }, "whole-building").screenPx.enclosure, 3.5);

const title = sheet.layers.find((layer) => layer.id === "annotation")?.marks.find((mark) => mark.kind === "text" && mark.id === "title");
assert.equal(title?.kind === "text" ? title.text : "", "Fixture");
assert.equal(sheet.layers.find((layer) => layer.id === "annotation")?.marks.some((mark) => mark.kind === "text" && (mark.id === "stamp" || mark.id === "gaze")), false);
const scale = sheet.layers.find((layer) => layer.id === "annotation")?.marks.find((mark) => mark.kind === "scale");
assert.equal(scale?.kind === "scale" ? scale.feet : 0, 10);
assert.equal(scale?.kind === "scale" ? scale.label : "", "10 ft");

const svg = renderSheetSvg(sheet);
const inspected = inspectSvg(svg);
assert.equal(inspected.ok, true, inspected.reason);
assert.ok(svg.includes('id="contours"'));
assert.ok(svg.includes("data-style=\"clean-poche\""));
assert.ok(svg.includes('data-representation="export"'));
assert.doesNotMatch(svg, /PREVIEW|id="gaze"/);
assert.match(svg, /data-source-slice="T01"/);
assert.match(svg, /data-line-weight="subject-cut" stroke-width="[^"]+"/);
assert.doesNotMatch(svg, /vector-effect/);
const screen = presentOnScreen(svg);
assert.ok(screen.includes('vector-effect="non-scaling-stroke"'));
assert.ok(screen.includes(`stroke-width="${CLEAN_POCHE.screenPx["subject-cut"]}"`));
assert.ok(screen.includes('data-representation="screen"'));
const shallow = sectionDepthBands([2, 3, 4, 5, 6, 7.17], { ...CLEAN_POCHE.depth, minSpanFt: 6 });
assert.equal(shallow?.flat, true);
const chunks = sectionDepthBands([2, 3, 4, 5, 6, 7.17], { ...CLEAN_POCHE.depth, minSpanFt: 3 });
assert.equal(chunks?.flat, false);
const flat = sectionDepthBands([10, 10.2, 10.4, 10.5, 10.6, 10.8]);
assert.equal(flat?.flat, true);
const spread = sectionDepthBands([2, 4, 8, 12, 20, 30, 40, 80]);
assert.equal(spread?.flat, false);
assert.ok((spread?.highFt ?? 0) < 80);
assert.ok((spread?.nearFt ?? 0) < (spread?.farFt ?? 0));

const hidden = applyLayerVisibility(svg, { "subject-poche": false, "beyond-cut": true });
assert.match(hidden, /<g id="subject-poche" display="none"/);
assert.doesNotMatch(hidden, /<g id="beyond-cut" display="none"/);

const plan = materializeElements([{
  id: "el-desk",
  kind: "desk",
  x: 10,
  y: 20,
  rotation: 0,
}], "floor-plan");
const desk = plan.furniture[0].rings[0];
const width = Math.max(...desk.map((point) => point.x)) - Math.min(...desk.map((point) => point.x));
const depth = Math.max(...desk.map((point) => point.y)) - Math.min(...desk.map((point) => point.y));
assert.equal(width, 5);
assert.equal(depth, 2.5);

const figure = materializeElements([{
  id: "el-person",
  kind: "person",
  x: 0,
  y: 0,
  rotation: 0,
}], "section");
const top = Math.max(...figure.entourage.flatMap((path) => path.rings.flat().map((point) => point.y)));
assert.ok(top > 5.7 && top < 5.9, `section figure height ${top}`);

const rotated = materializeElements([{
  id: "el-chair",
  kind: "chair",
  x: 0,
  y: 0,
  rotation: 90,
}], "floor-plan");
const chair = rotated.furniture[0].rings[0];
assert.ok(Math.max(...chair.map((point) => point.x)) - Math.min(...chair.map((point) => point.x)) > 1.4);

const directory = mkdtempSync(path.join(os.tmpdir(), "drawing-studio-"));
const written = writeDrawingOverlay({
  contract: "skill5-drawing-overlay-v1",
  drawingId: "D99",
  basedOnRevision: 1,
  drawingType: "floor-plan",
  furniture: [],
  entourage: [],
  annotations: [],
  elements: [{ id: "el-desk", kind: "desk", x: 10, y: 20, rotation: 0 }],
  visibility: { furniture: false, "subject-cut": true },
  updatedAt: "",
}, directory);
const read = readDrawingOverlay("D99", directory);
assert.equal(read.elements?.length, 1);
assert.equal(read.elements?.[0]?.kind, "desk");
assert.equal(read.visibility?.furniture, false);
assert.equal(read.drawingType, "floor-plan");
assert.equal(written.furniture.length, 1);
assert.equal(sha(EVALUATED_SLICES_PATH), sliceHash);
assert.equal(sha(DRAWINGS_PATH), drawingHash);
console.log(JSON.stringify({ studio: "ok", overlay: path.join(directory, "D99.json") }));
