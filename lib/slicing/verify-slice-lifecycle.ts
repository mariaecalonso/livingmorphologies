import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deleteEvaluatedSlice, EVALUATED_SLICES_PATH, readEvaluatedCatalogue, renameEvaluatedSlice, saveEvaluatedSlice, updateEvaluatedSliceSettings } from "./definitions";
import { contoursFromSlice, gazeCaption, sheetFrame, sliceStatus } from "./evaluated-slice";
import { cuttingFrame } from "./plane";
import type { Contour, SliceEvaluation, Vec3 } from "./types";

const liveBefore = existsSync(EVALUATED_SLICES_PATH) ? createHash("sha1").update(readFileSync(EVALUATED_SLICES_PATH)).digest("hex") : null;
const store = path.join(os.tmpdir(), "slicing-lifecycle.json");
rmSync(store, { force: true });

function world(frame: { origin: Vec3; u: Vec3; v: Vec3 }, u: number, v: number): Contour["points"][number] {
  return {
    x: frame.origin.x + frame.u.x * u + frame.v.x * v,
    y: frame.origin.y + frame.u.y * u + frame.v.y * v,
    z: frame.origin.z + frame.u.z * u + frame.v.z * v,
    u,
    v,
  };
}

function contour(role: Contour["role"], sources: string[], hole: boolean, closed: boolean, uv: [number, number][], frame: ReturnType<typeof cuttingFrame>["frame"]): Contour {
  return { elementId: sources[0], sources, role, reason: "selected", closed, hole, points: uv.map(([u, v]) => world(frame, u, v)) };
}

const section = cuttingFrame({ type: "vertical", offsetFt: 0, rotationY: 0 }, { x: 0, y: 0, z: 0 });
const evaluation: SliceEvaluation = {
  plane: section.plane,
  membership: [],
  contours: [
    contour("subject", ["a"], false, true, [[0, 0], [6, 0], [6, 6], [0, 6]], section.frame),
    contour("subject", ["a"], true, true, [[1, 1], [2, 1], [2, 2], [1, 2]], section.frame),
    contour("context", ["b"], false, true, [[10, 0], [12, 0], [12, 2], [10, 2]], section.frame),
    contour("subject", ["a"], false, false, [[0, 1], [3, 1]], section.frame),
  ],
  counts: { subjectElements: 1, contextElements: 1, closedLoops: 2, holes: 1, openChains: 1, subjectContours: 3, contextContours: 1 },
};
const model = { sourceKind: "preview" as const, sourceRevision: "preview:A07:lifecycle", finalEnclosedModelRevisionId: null, assemblyId: "A07" };
const input = {
  name: "First",
  scope: { scope: "selected-chunks" as const, elementIds: ["a"] },
  showSubject: true,
  showContext: false,
  keepNormalSide: true,
  evaluation,
  frame: section.frame,
  model,
};

const created = saveEvaluatedSlice(input, store);
const waitUntil = Date.now() + 5;
while (Date.now() < waitUntil) { /* createdAt and updatedAt need different timestamps */ }
const updated = saveEvaluatedSlice({ ...input, name: "Updated", sliceId: created.sliceId }, store);
assert.equal(updated.sliceId, created.sliceId);
assert.equal(updated.createdAt, created.createdAt);
assert.notEqual(updated.updatedAt, created.updatedAt);
assert.equal(updated.regions.length, created.regions.length);
assert.equal(updated.showContext, false);
assert.ok(updated.regions.some((region) => region.role === "context"));
assert.equal(updated.showSubject, true);
assert.equal(updated.view.keepNormalSide, true);
assert.equal(updated.view.look.z, -updated.sheet.look.z);
assert.equal(updated.view.label, "look south");
assert.equal(sliceStatus(updated.sourceRevision, model.sourceRevision), "current");
assert.equal(sliceStatus(updated.sourceRevision, "preview:A07:later"), "stale");

const renamed = renameEvaluatedSlice(created.sliceId, "Renamed", store);
assert.equal(renamed.sliceId, created.sliceId);
assert.equal(renamed.createdAt, created.createdAt);
assert.equal(renamed.name, "Renamed");
assert.equal(JSON.stringify(renamed.regions), JSON.stringify(updated.regions));
assert.equal(JSON.stringify(renamed.openChains), JSON.stringify(updated.openChains));

const restored = contoursFromSlice(renamed);
assert.equal(restored.filter((contour) => contour.hole).length, 1);
assert.equal(restored.filter((contour) => !contour.closed).length, 1);
assert.deepEqual(restored.find((contour) => contour.hole)?.points, renamed.regions.find((region) => region.role === "subject")?.holes[0]);

const geometry = JSON.stringify({ regions: renamed.regions, openChains: renamed.openChains, plane: renamed.plane, sheet: renamed.sheet });
const waitSettings = Date.now() + 5;
while (Date.now() < waitSettings) { /* settings update needs its own timestamp */ }
const settings = updateEvaluatedSliceSettings(created.sliceId, { name: "Settings", showSubject: false, showContext: true, keepNormalSide: false }, store);
assert.equal(settings.createdAt, created.createdAt);
assert.notEqual(settings.updatedAt, renamed.updatedAt);
assert.equal(settings.name, "Settings");
assert.equal(settings.showSubject, false);
assert.equal(settings.showContext, true);
assert.equal(settings.view.keepNormalSide, false);
assert.equal(settings.view.label, "look north");
assert.equal(settings.sheet.caption, "E → · look north");
assert.equal(JSON.stringify({ regions: settings.regions, openChains: settings.openChains, plane: settings.plane, sheet: settings.sheet }), geometry);
assert.equal(gazeCaption("vertical", settings.plane.normal, false), "E → · look north");
assert.equal(gazeCaption("vertical", settings.plane.normal, true), "E → · look south");
const longitudinal = cuttingFrame({ type: "vertical", offsetFt: 4, rotationY: Math.PI / 2 }, { x: 0, y: 0, z: 0 });
assert.equal(sheetFrame("vertical", longitudinal.frame.normal).caption, "N → · look west");
assert.equal(gazeCaption("vertical", longitudinal.frame.normal, false), "N → · look west");
assert.equal(gazeCaption("vertical", longitudinal.frame.normal, true), "N → · look east");
assert.equal(gazeCaption("horizontal", longitudinal.frame.normal, true), "W ↑ · N →");

const building = saveEvaluatedSlice({ ...input, name: "Whole", scope: { scope: "whole-building" } }, store);
const hiddenContext = updateEvaluatedSliceSettings(building.sliceId, { name: "Whole", showContext: true, keepNormalSide: true }, store);
assert.equal(hiddenContext.showContext, false);
assert.equal(hiddenContext.view.keepNormalSide, true);
assert.equal(hiddenContext.view.label, "look south");
assert.equal(JSON.stringify(hiddenContext.regions), JSON.stringify(building.regions));

assert.equal(deleteEvaluatedSlice(created.sliceId, store), true);
assert.equal(deleteEvaluatedSlice(building.sliceId, store), true);
assert.equal(readEvaluatedCatalogue(store).slices.length, 0);
assert.equal(deleteEvaluatedSlice(created.sliceId, store), false);
const liveAfter = existsSync(EVALUATED_SLICES_PATH) ? createHash("sha1").update(readFileSync(EVALUATED_SLICES_PATH)).digest("hex") : null;
assert.equal(liveAfter, liveBefore, "the lifecycle test wrote the live catalogue");
console.log("slice lifecycle ok");
