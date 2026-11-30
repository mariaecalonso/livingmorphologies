/**
 * Isolated projection, occlusion, and stored-sheet checks.
 * Writes only under the OS temp directory. The user catalogues are hashed before and after.
 * Run: npx tsx --tsconfig tsconfig.json lib/drawing/verify-projection.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isOccluded, projectBeyondCut, viewingSide, visibleSpans } from "@/lib/drawing/beyond-cut";
import { buildDrawingSheet } from "@/lib/drawing/document";
import { generateDrawing, openDrawing } from "@/lib/drawing/compose";
import { exportFormatAssessment } from "@/lib/drawing/formats";
import { readDrawingArtifact } from "@/lib/drawing/artifacts";
import { DRAWINGS_PATH } from "@/lib/drawing/records";
import { inspectSvg } from "@/lib/drawing/svg";
import { persistedLook } from "@/lib/documentation/standing";
import { sectionKind } from "@/lib/presentation/building-orientation";
import { cachedPreview } from "@/lib/slicing/cache";
import { EVALUATED_SLICES_PATH, deleteEvaluatedSlice, readEvaluatedSlice, saveEvaluatedSlice } from "@/lib/slicing/definitions";
import { evaluateSlice } from "@/lib/slicing/evaluate";
import { cuttingFrame } from "@/lib/slicing/plane";
import type { MorphElement, PlaneSpec, ScopeRequest, Vec3 } from "@/lib/slicing/types";

function withoutProfile(svg: string | null | undefined) {
  return svg?.replace(/<g id="(contours|furniture|entourage|program-labels|dimensions|section-references)" display="none"/g, '<g id="$1"') ?? "";
}

function sha(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function box(id: string, min: Vec3, max: Vec3): MorphElement {
  const corners = [
    min.x, min.y, min.z, max.x, min.y, min.z, max.x, max.y, min.z, min.x, max.y, min.z,
    min.x, min.y, max.z, max.x, min.y, max.z, max.x, max.y, max.z, min.x, max.y, max.z,
  ];
  const faces = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0];
  return {
    id,
    zoneId: id,
    programLabel: id,
    solidKind: "cluster",
    positions: new Float32Array(corners),
    indices: new Uint32Array(faces),
    bounds: { minX: min.x, maxX: max.x, minY: min.y, maxY: max.y, minZ: min.z, maxZ: max.z },
  };
}

const sliceHash = sha(EVALUATED_SLICES_PATH);
const drawingHash = sha(DRAWINGS_PATH);
const preview = cachedPreview();
const live = preview.sourceRevision;
const front = box("front", { x: -1, y: 0, z: 0 }, { x: 1, y: 2, z: 2 });
const back = box("back", { x: -1, y: 0, z: 5 }, { x: 1, y: 2, z: 7 });
const lookNorth = { x: 0, y: 0, z: 1 };
assert.equal(isOccluded({ x: 0, y: 1, z: 6 }, lookNorth, "back", [front, back]), true);
assert.equal(isOccluded({ x: 0, y: 1, z: 1 }, lookNorth, "front", [front, back]), false);
assert.equal(isOccluded({ x: 0, y: 1, z: -2 }, lookNorth, "eye", [front, back]), false);
const partial = visibleSpans({ x: -3, y: 1, z: 6 }, { x: 3, y: 1, z: 6 }, "line", [front, back], { x: 0, y: 0, z: 0 }, lookNorth);
assert.equal(partial.length, 2, "a hidden middle is cut out of the edge");
assert.ok(partial.every(([start, end]) => Math.max(start.x, end.x) <= -0.8 || Math.min(start.x, end.x) >= 0.8));

const directory = mkdtempSync(path.join(os.tmpdir(), "drawing-projection-"));
const sliceFile = path.join(directory, "evaluated-slices.json");
const drawingFile = path.join(directory, "drawings.json");
const artifactDir = path.join(directory, "artifacts");
const store = { sliceFile, drawingFile, artifactDir };
const chunks = preview.elements.filter((element) => element.solidKind === "cluster").slice(0, 4).map((element) => element.id);
assert.ok(chunks.length >= 2);

function publish(name: string, scope: ScopeRequest, spec: PlaneSpec, keepNormalSide = false, sliceId?: string) {
  const evaluation = evaluateSlice(preview, scope, spec, true);
  const saved = saveEvaluatedSlice({
    name,
    scope,
    showSubject: true,
    showContext: true,
    keepNormalSide,
    evaluation,
    frame: cuttingFrame(spec, preview.anchor).frame,
    model: preview,
    sliceId,
  }, sliceFile);
  assert.ok(saved.regions.length + saved.openChains.length > 0, `${name} produced no cut geometry`);
  assert.equal(saved.sourceRevision, live);
  return saved;
}

function expectView(name: string, scope: ScopeRequest, spec: PlaneSpec, kind: "horizontal" | "longitudinal" | "transverse", flipped = false) {
  const saved = publish(name, scope, spec, flipped);
  const gaze = persistedLook(saved);
  const regionHash = createHash("sha256").update(JSON.stringify(saved.regions)).digest("hex");
  const holeCount = saved.regions.filter((region) => region.role === "subject").reduce((count, region) => count + region.holes.length, 0);
  const beyond = projectBeyondCut(saved);
  assert.equal(createHash("sha256").update(JSON.stringify(saved.regions)).digest("hex"), regionHash);
  const sheet = buildDrawingSheet(saved, { beyond });
  const cut = sheet.layers.find((layer) => layer.id === "subject-cut");
  const poche = sheet.layers.find((layer) => layer.id === "subject-poche");
  assert.equal(cut?.paths.filter((path) => path.lineWeight === "subject-hole").length, holeCount);
  assert.equal(poche?.paths.length, saved.regions.filter((region) => region.role === "subject").length);
  assert.ok(sheet.layers.find((layer) => layer.id === "beyond-cut")?.paths.every((path) => path.id.startsWith("beyond-") && path.lineWeight === "beyond"));
  if (scope.scope === "whole-building") assert.equal(beyond.context, 0);
  if (scope.scope === "room-program" && saved.drawingType === "floor-plan") {
    assert.ok(beyond.subject > 0);
    assert.ok(beyond.context > 0);
    assert.ok(beyond.offPlane > 0, "a room plan should project solids that miss the cut");
  }
  const origin = saved.plane.origin;
  const toward = { x: origin.x + gaze.look.x, y: origin.y + gaze.look.y, z: origin.z + gaze.look.z };
  const away = { x: origin.x - gaze.look.x, y: origin.y - gaze.look.y, z: origin.z - gaze.look.z };
  assert.ok(viewingSide(toward, origin, gaze.look) > 0, `${name} viewing side`);
  assert.ok(viewingSide(away, origin, gaze.look) < 0, `${name} hidden side`);
  if (kind === "horizontal") {
    assert.equal(saved.drawingType, "floor-plan");
    assert.equal(saved.sheet.caption, "W ↑ · N →");
    assert.ok(Math.abs(gaze.look.y) > 0.9);
  } else {
    assert.equal(saved.drawingType, "section");
    assert.equal(sectionKind(saved.plane.normal), kind);
    assert.equal(saved.sheet.caption, kind === "longitudinal" ? "N → · look west" : "E → · look north");
  }
  if (flipped) {
    assert.equal(gaze.keepNormalSide, true);
    assert.ok(Math.abs(gaze.look.x + saved.sheet.look.x) < 1e-6);
    assert.ok(Math.abs(gaze.look.y + saved.sheet.look.y) < 1e-6);
    assert.ok(Math.abs(gaze.look.z + saved.sheet.look.z) < 1e-6);
  } else {
    assert.equal(gaze.keepNormalSide, false);
    assert.equal(gaze.look.x, saved.sheet.look.x);
    assert.equal(gaze.look.y, saved.sheet.look.y);
    assert.equal(gaze.look.z, saved.sheet.look.z);
  }
  assert.notEqual(beyond.status, "production-blocked");
  assert.notEqual(beyond.status, "source-revision-differs");
  assert.equal(readEvaluatedSlice(saved.sliceId, sliceFile)?.regions.length, saved.regions.length);
  return { saved, beyond, scope: scope.scope };
}

const room = { scope: "room-program" as const, roomId: "public-exhibition-gallery" };
const cases = [
  expectView("Room plan", room, { type: "horizontal", offsetFt: 8, rotationY: 0 }, "horizontal"),
  expectView("Room transverse", room, { type: "vertical", offsetFt: 0, rotationY: 0 }, "transverse"),
  expectView("Room longitudinal", room, { type: "vertical", offsetFt: 0, rotationY: Math.PI / 2 }, "longitudinal", true),
  expectView("Chunks plan", { scope: "selected-chunks", elementIds: chunks }, { type: "horizontal", offsetFt: 8, rotationY: 0 }, "horizontal"),
  expectView("Whole plan", { scope: "whole-building" }, { type: "horizontal", offsetFt: 8, rotationY: 0 }, "horizontal"),
];

const roomPlan = cases[0].saved;
const sliceBefore = sha(sliceFile);
const generated = generateDrawing(roomPlan.sliceId, store);
assert.ok(generated?.svg);
assert.equal(sha(sliceFile), sliceBefore);
const inspected = inspectSvg(generated.svg ?? "");
assert.equal(inspected.ok, true, inspected.reason);
assert.equal(inspected.drawingId, generated.record?.drawingId);
assert.equal(inspected.revision, String(generated.record?.revision));
const artifactPath = path.join(artifactDir, `${generated.record?.drawingId}-r${generated.record?.revision}.json`);
const stamped = statSync(artifactPath).mtimeMs;
const opened = openDrawing(roomPlan.sliceId, store);
assert.equal(withoutProfile(opened?.svg), generated.svg);
assert.equal(statSync(artifactPath).mtimeMs, stamped);
assert.equal(withoutProfile(openDrawing(roomPlan.sliceId, store)?.svg), generated.svg);
const firstSvg = generated.svg ?? "";
const firstRevision = generated.record?.revision;
const moved = publish("Room plan moved", room, { type: "horizontal", offsetFt: 12, rotationY: 0 }, false, roomPlan.sliceId);
assert.equal(moved.sliceId, roomPlan.sliceId);
const stale = openDrawing(roomPlan.sliceId, store);
assert.equal(stale?.record?.status, "stale-preview");
assert.equal(stale?.record?.revision, firstRevision);
assert.equal(withoutProfile(stale?.svg), firstSvg);
const kept = readDrawingArtifact(generated.record?.drawingId ?? "", firstRevision ?? 1, artifactDir);
assert.equal(kept?.svg, firstSvg);
const again = generateDrawing(roomPlan.sliceId, store);
assert.equal(again?.record?.revision, (firstRevision ?? 1) + 1);
assert.equal(readDrawingArtifact(generated.record?.drawingId ?? "", firstRevision ?? 1, artifactDir)?.svg, firstSvg);
assert.notEqual(again?.svg, firstSvg);
assert.equal(inspectSvg(again?.svg ?? "").ok, true);
assert.equal(deleteEvaluatedSlice(roomPlan.sliceId, sliceFile), true);
const missing = openDrawing(roomPlan.sliceId, store);
assert.equal(missing?.record?.status, "missing-slice");
assert.equal(withoutProfile(missing?.svg), again?.svg);
assert.equal(readEvaluatedSlice(roomPlan.sliceId, sliceFile), null);

const report = {
  directory,
  cases: cases.map((item) => ({
    scope: item.scope,
    slice: item.saved.sliceId,
    type: item.saved.drawingType,
    caption: item.saved.sheet.caption,
    view: item.saved.view.label,
    flipped: item.saved.view.keepNormalSide,
    beyond: item.beyond.status,
    viewSide: item.beyond.viewSide,
    occluded: item.beyond.occluded,
    subject: item.beyond.subject,
    context: item.beyond.context,
    offPlane: item.beyond.offPlane,
  })),
  storedSvgParses: true,
  openMatchesStored: true,
  previousRevisionKept: true,
  missingSliceKeepsSheet: true,
  userCatalogueUnchanged: true,
  formats: exportFormatAssessment(),
  sliceCatalogueUnchanged: sha(EVALUATED_SLICES_PATH) === sliceHash,
  drawingCatalogueUnchanged: sha(DRAWINGS_PATH) === drawingHash,
};
console.log(JSON.stringify(report, null, 2));
assert.equal(report.sliceCatalogueUnchanged, true);
assert.equal(report.drawingCatalogueUnchanged, true);
