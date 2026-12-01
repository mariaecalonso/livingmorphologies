/**
 * Isolated documentation lifecycle.
 * Writes only under the OS temp directory. The user catalogue is hashed before and after.
 * Run: npx tsx --tsconfig tsconfig.json lib/documentation/verify-lifecycle.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { drawingArtifactPath, readDrawingArtifact } from "@/lib/drawing/artifacts";
import { projectBeyondCut } from "@/lib/drawing/beyond-cut";
import { generateDrawing, openDrawing } from "@/lib/drawing/compose";
import { buildDrawingSheet } from "@/lib/drawing/document";
import { readEvaluatedSlice as acceptSlice } from "@/lib/drawing/handoff";
import { DRAWINGS_PATH } from "@/lib/drawing/records";
import { cachedPreview } from "@/lib/slicing/cache";
import { EVALUATED_SLICES_PATH, deleteEvaluatedSlice, readEvaluatedSlice, saveEvaluatedSlice } from "@/lib/slicing/definitions";
import { evaluateSlice } from "@/lib/slicing/evaluate";
import { cuttingFrame } from "@/lib/slicing/plane";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import type { PlaneSpec } from "@/lib/slicing/types";

function sha(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function fingerprint(slice: EvaluatedSlice) {
  const points = slice.regions.flatMap((region) => region.outer.map((point) => `${point.x},${point.y},${point.z}`));
  return createHash("sha256").update(points.join("|")).digest("hex");
}

function publish(name: string, spec: PlaneSpec, showContext: boolean, sliceId: string | undefined, file: string) {
  const model = cachedPreview();
  const scope = { scope: "room-program" as const, roomId: "public-exhibition-gallery" };
  const evaluation = evaluateSlice(model, scope, spec, true);
  const saved = saveEvaluatedSlice({
    name,
    scope,
    showSubject: true,
    showContext,
    keepNormalSide: true,
    evaluation,
    frame: cuttingFrame(spec, model.anchor).frame,
    model,
    sliceId,
  }, file);
  return { model, evaluation, saved };
}

const sliceHash = sha(EVALUATED_SLICES_PATH);
const drawingHash = sha(DRAWINGS_PATH);
const directory = mkdtempSync(path.join(os.tmpdir(), "slice-drawing-lifecycle-"));
const sliceFile = path.join(directory, "evaluated-slices.json");
const drawingFile = path.join(directory, "drawings.json");
const artifactDir = path.join(directory, "drawing-artifacts");
const stores = { sliceFile, drawingFile, artifactDir };

const created = publish("Lifecycle isolated section", { type: "vertical", offsetFt: 6, rotationY: 0.6 }, false, undefined, sliceFile);
const saved = created.saved;
const live = created.model.sourceRevision;
assert.equal(saved.sliceId, "S01");
assert.equal(saved.label, "preview");
assert.equal(saved.sourceRevision, live);
assert.equal(saved.sourceFinalModelRevisionId, null);
assert.equal(saved.showContext, false);
assert.equal(saved.view.keepNormalSide, true);
assert.ok(Math.abs(saved.view.look.x + saved.sheet.look.x) < 1e-6);
assert.ok(Math.abs(saved.view.look.y + saved.sheet.look.y) < 1e-6);
assert.ok(Math.abs(saved.view.look.z + saved.sheet.look.z) < 1e-6);
assert.ok(saved.view.label.startsWith("look "));
assert.ok(saved.regions.some((region) => region.role === "context"), "context geometry is retained");
assert.ok(saved.regions.some((region) => region.role === "subject"));
const createdAt = saved.createdAt;
const firstStamp = saved.updatedAt;
const firstCut = fingerprint(saved);

const opened = acceptSlice(readEvaluatedSlice(saved.sliceId, sliceFile));
assert.equal(opened.sourceRevision, live);
assert.equal(opened.view.label, saved.view.label);
assert.equal(opened.showContext, false);
const firstSheet = buildDrawingSheet(opened);
assert.equal(firstSheet.layers.find((layer) => layer.id === "context")?.paths.length, 0);
assert.ok((firstSheet.layers.find((layer) => layer.id === "subject-poche")?.paths.length ?? 0) > 0);
assert.equal(firstSheet.source.sourceRevision, live);
const beyond = projectBeyondCut(opened);
assert.notEqual(beyond.status, "source-revision-differs");
assert.notEqual(beyond.status, "production-blocked");

const beforeGenerate = openDrawing(saved.sliceId, stores);
assert.equal(beforeGenerate?.record ?? null, null);
assert.equal(beforeGenerate?.svg ?? null, null);

const generatedView = generateDrawing(saved.sliceId, stores);
assert.ok(generatedView?.record);
assert.ok(generatedView.svg);
const generated = generatedView.record;
assert.equal(generated.status, "provisional");
assert.equal(generated.revision, 1);
assert.equal(generated.sourceSliceId, saved.sliceId);
assert.equal(generated.sourceSliceUpdatedAt, firstStamp);
assert.equal(generated.sourceRevision, live);
assert.equal(generated.sourceFinalModelRevisionId, null);
const firstSvg = generatedView.svg;
const firstArtifact = drawingArtifactPath(generated.drawingId, 1, artifactDir);
const firstArtifactHash = sha(firstArtifact);
assert.equal(generatedView.artifact?.sourceSliceUpdatedAt, firstStamp);
assert.equal(generatedView.artifact?.viewLabel, saved.view.label);
assert.equal(generatedView.artifact?.showContext, false);
assert.equal(generatedView.artifact?.keepNormalSide, true);
assert.equal(generatedView.artifact?.sourceFinalModelRevisionId, null);

const openedDrawing = openDrawing(saved.sliceId, stores);
assert.equal(openedDrawing?.record?.revision, 1);
assert.equal(openedDrawing?.record?.status, "provisional");
assert.equal(openedDrawing?.svg, firstSvg);
assert.equal(sha(firstArtifact), firstArtifactHash);

const updated = publish("Lifecycle isolated section", { type: "vertical", offsetFt: 18, rotationY: 0.6 }, true, saved.sliceId, sliceFile).saved;
assert.equal(updated.sliceId, saved.sliceId);
assert.equal(updated.createdAt, createdAt);
assert.notEqual(updated.updatedAt, firstStamp);
assert.equal(updated.cutter.offsetFt, 18);
assert.equal(updated.showContext, true);
assert.equal(updated.view.keepNormalSide, true);
assert.equal(updated.sourceRevision, live);
assert.notEqual(fingerprint(updated), firstCut);
const updatedSheet = buildDrawingSheet(acceptSlice(updated));
assert.ok((updatedSheet.layers.find((layer) => layer.id === "context")?.paths.length ?? 0) > 0);
assert.equal(updatedSheet.source.sourceRevision, live);

const stale = openDrawing(updated.sliceId, stores);
assert.ok(stale?.record);
assert.equal(stale.record.status, "stale-preview");
assert.equal(stale.record.revision, 1);
assert.equal(stale.record.sourceSliceUpdatedAt, firstStamp);
assert.equal(stale.record.sourceRevision, live);
assert.equal(stale.svg, firstSvg);
assert.equal(sha(firstArtifact), firstArtifactHash);
assert.equal(stale.artifact?.showContext, false);
assert.equal(stale.artifact?.sourceSliceUpdatedAt, firstStamp);

const regeneratedView = generateDrawing(updated.sliceId, stores);
assert.ok(regeneratedView?.record);
const regenerated = regeneratedView.record;
assert.equal(regenerated.revision, 2);
assert.equal(regenerated.status, "provisional");
assert.equal(regenerated.sourceSliceUpdatedAt, updated.updatedAt);
assert.equal(regenerated.sourceRevision, live);
assert.equal(regenerated.sourceFinalModelRevisionId, null);
assert.equal(regenerated.drawingId, generated.drawingId);
assert.notEqual(regeneratedView.svg, firstSvg);
assert.equal(regeneratedView.artifact?.showContext, true);
assert.equal(regeneratedView.artifact?.viewLabel, updated.view.label);
assert.equal(readDrawingArtifact(generated.drawingId, 1, artifactDir)?.svg, firstSvg);
assert.equal(sha(firstArtifact), firstArtifactHash);
const current = openDrawing(updated.sliceId, stores);
assert.equal(current?.record?.revision, 2);
assert.equal(current?.record?.status, "provisional");
assert.equal(current?.svg, regeneratedView.svg);
assert.equal(fingerprint(acceptSlice(readEvaluatedSlice(updated.sliceId, sliceFile)!)), fingerprint(updated));

assert.equal(deleteEvaluatedSlice(updated.sliceId, sliceFile), true);
assert.equal(readEvaluatedSlice(updated.sliceId, sliceFile), null);
const missing = openDrawing(updated.sliceId, stores);
assert.ok(missing?.record);
assert.equal(missing.record.status, "missing-slice");
assert.equal(missing.record.drawingId, generated.drawingId);
assert.equal(missing.record.revision, 2);
assert.equal(missing.record.sourceSliceId, saved.sliceId);
assert.equal(missing.record.sourceRevision, live);
assert.equal(missing.svg, regeneratedView.svg);
assert.equal(readDrawingArtifact(generated.drawingId, 1, artifactDir)?.svg, firstSvg);
assert.equal(generateDrawing(updated.sliceId, stores), null);

assert.equal(sha(EVALUATED_SLICES_PATH), sliceHash);
assert.equal(sha(DRAWINGS_PATH), drawingHash);

console.log(JSON.stringify({
  directory,
  sliceId: saved.sliceId,
  drawingId: generated.drawingId,
  revisions: [1, 2],
  sourceRevision: live,
  view: saved.view.label,
  contextRetainedWhenHidden: true,
  userCatalogueUnchanged: true,
}, null, 2));
