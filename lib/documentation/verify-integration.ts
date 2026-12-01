import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { buildDrawingSheet } from "@/lib/drawing/document";
import { readEvaluatedSlice as acceptSlice } from "@/lib/drawing/handoff";
import { ensureDrawingRecord, syncDrawingLineage } from "@/lib/drawing/records";
import { persistedLook, productionBlocked, roleVisible, sliceStanding } from "@/lib/documentation/standing";
import { previewSession } from "@/lib/slicing/cache";
import { readEvaluatedCatalogue } from "@/lib/slicing/definitions";
import { EVALUATED_SLICE_CONTRACT, type EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import { readDownstreamPipelineFile } from "@/lib/skill5/downstream-pipeline";

function ring() {
  return [
    { x: 0, y: 0, z: 0, u: 0, v: 0 },
    { x: 2, y: 0, z: 0, u: 2, v: 0 },
    { x: 0, y: 0, z: 2, u: 0, v: 2 },
  ];
}

function sample(flags: { showSubject?: boolean; showContext?: boolean; finalId?: string | null; revision?: string }): EvaluatedSlice {
  const look = { x: 0, y: 1, z: 0 };
  return {
    contract: EVALUATED_SLICE_CONTRACT,
    label: "preview",
    sampleId: "S90",
    sliceId: "S90",
    name: "Integration sample",
    type: "floor-plan",
    drawingType: "floor-plan",
    scope: "room-program",
    elementIds: [],
    roomId: "public-lobby",
    showSubject: flags.showSubject !== false,
    showContext: flags.showContext === true,
    sourceKind: "preview",
    sourceRevision: flags.revision ?? "preview:A07:sample",
    sourceFinalModelRevisionId: flags.finalId === undefined ? null : flags.finalId,
    assemblyId: "A07",
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    plane: { origin: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 }, u: { x: 1, y: 0, z: 0 }, v: { x: 0, y: 0, z: 1 } },
    cutter: { offsetFt: 1, rotationY: 0 },
    view: { keepNormalSide: true, look: { x: 0, y: -1, z: 0 }, label: "look down" },
    sheet: { right: { x: 0, y: 0, z: 1 }, up: { x: -1, y: 0, z: 0 }, look, rightLabel: "N", upLabel: "W", caption: "W ↑ · N →" },
    regions: [
      { role: "subject", sources: ["subject-a"], reason: "zone", outer: ring(), holes: [] },
      { role: "context", sources: ["context-b"], reason: "outside", outer: ring(), holes: [] },
    ],
    openChains: [],
    note: "preview",
    createdAt: "2026-11-29T00:00:00.000Z",
    updatedAt: "2026-11-29T00:00:00.000Z",
  };
}

const hidden = sample({ showContext: false });
assert.equal(hidden.regions.length, 2);
assert.equal(roleVisible(hidden, "context"), false);
assert.equal(roleVisible(hidden, "subject"), true);
const hiddenSheet = buildDrawingSheet(hidden);
assert.equal(hiddenSheet.layers.find((layer) => layer.id === "context")?.paths.length, 0);
assert.ok((hiddenSheet.layers.find((layer) => layer.id === "subject-poche")?.paths.length ?? 0) > 0);

const subjectOff = sample({ showSubject: false, showContext: true });
const subjectOffSheet = buildDrawingSheet(subjectOff);
assert.equal(subjectOffSheet.layers.find((layer) => layer.id === "subject-poche")?.paths.length, 0);
assert.ok((subjectOffSheet.layers.find((layer) => layer.id === "context")?.paths.length ?? 0) > 0);
assert.equal(subjectOff.regions.filter((region) => region.role === "subject").length, 1);

const gaze = persistedLook(hidden);
assert.equal(gaze.keepNormalSide, true);
assert.equal(gaze.look.y, -1);
assert.equal(gaze.label, "look down");
assert.notEqual(gaze.look.y, hidden.sheet.look.y);

assert.equal(sliceStanding(hidden, hidden.sourceRevision), "provisional");
assert.equal(sliceStanding(hidden, "preview:A07:other"), "stale-preview");
assert.equal(productionBlocked(sample({ finalId: "M01" })), true);
assert.equal(sliceStanding(sample({ finalId: "M01" }), hidden.sourceRevision), "production-blocked");

assert.throws(() => acceptSlice({ ...hidden, view: undefined }), /viewing direction/);
assert.equal(acceptSlice(hidden).sliceId, "S90");

const recordFile = path.join(os.tmpdir(), "slice-drawing-integration-records.json");
const fresh = ensureDrawingRecord(hidden, hidden.sourceRevision, recordFile);
assert.equal(fresh.status, "provisional");
assert.equal(fresh.revision, 1);
const again = ensureDrawingRecord(hidden, hidden.sourceRevision, recordFile);
assert.equal(again.revision, 1);
const stale = syncDrawingLineage([hidden], "preview:A07:moved", recordFile);
assert.equal(stale[0].status, "stale-preview");
assert.equal(stale[0].revision, 1);
const missing = syncDrawingLineage([], hidden.sourceRevision, recordFile);
assert.equal(missing[0].status, "missing-slice");

const lineage = readDownstreamPipelineFile();
assert.equal(lineage.slices.length, 0);
assert.equal(lineage.drawings.length, 0);

const catalogue = readEvaluatedCatalogue();
assert.ok(catalogue.slices.length > 0, "the evaluated-slice catalogue is empty");
const live = previewSession().sourceRevision;
for (const stored of catalogue.slices) {
  const slice = acceptSlice(stored);
  assert.equal(slice.sourceFinalModelRevisionId, null);
  assert.equal(slice.label, "preview");
  assert.ok(slice.view.label.length > 0);
  assert.ok(Number.isFinite(slice.view.look.x + slice.view.look.y + slice.view.look.z));
  assert.equal(slice.regions.length + slice.openChains.length > 0, true);
  const standing = sliceStanding(slice, live);
  assert.equal(standing, slice.sourceRevision === live ? "provisional" : "stale-preview");
}

async function livePage(base: string) {
  const catalogueResponse = await fetch(`${base}/api/documentation/catalogue`);
  const body = await catalogueResponse.json() as { production?: string; slices?: { status: string }[]; catalogue?: string };
  assert.equal(catalogueResponse.status, 200);
  assert.equal(body.catalogue, "data/skill5/evaluated-slices.json");
  assert.equal(body.production, "blocked");
  assert.ok((body.slices?.length ?? 0) > 0);
  const slicingPost = await fetch(`${base}/api/pipeline/slicing`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const drawingPost = await fetch(`${base}/api/pipeline/drawing`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(slicingPost.status, 409);
  assert.equal(drawingPost.status, 409);
  const page = await fetch(`${base}/lab/drawing`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.ok(html.includes("data-drawing-source"));
  assert.ok(html.includes("data-view-label"));
  assert.equal(html.includes("generation not implemented"), false);
  assert.equal(html.includes("Send to Drawing is not implemented"), false);
}

const base = process.env.SLICE_DRAWING_BASE;
const report = () => console.log(`slice-drawing integration ok · ${catalogue.slices.length} slices · ${live}`);
if (base) {
  livePage(base).then(report).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
} else report();
