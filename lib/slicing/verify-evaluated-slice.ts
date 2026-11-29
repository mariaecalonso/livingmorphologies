import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDrawingSheet } from "@/lib/drawing/document";
import { readEvaluatedSlice as acceptForDrawing } from "@/lib/drawing/handoff";
import { saveEvaluatedSlice, readEvaluatedSlice } from "./definitions";
import { assembleEvaluatedSlice, sheetFrame } from "./evaluated-slice";
import { cuttingFrame } from "./plane";
import type { Contour, SliceEvaluation, Vec3 } from "./types";

const anchor = { x: 0, y: 0, z: 0 };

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
  return {
    elementId: sources[0],
    sources,
    role,
    reason: "selected",
    closed,
    hole,
    points: uv.map(([u, v]) => world(frame, u, v)),
  };
}

const section = cuttingFrame({ type: "vertical", offsetFt: 0, rotationY: 0 }, anchor);
const evaluation: SliceEvaluation = {
  plane: section.plane,
  membership: [],
  contours: [
    contour("subject", ["a"], false, true, [[0, 0], [6, 0], [6, 6], [0, 6]], section.frame),
    contour("subject", ["a"], true, true, [[1, 1], [2, 1], [2, 2], [1, 2]], section.frame),
    contour("context", ["b"], false, true, [[10, 0], [12, 0], [12, 2], [10, 2]], section.frame),
    contour("subject", ["a"], false, false, [[0, 0], [1, 2], [2, 1]], section.frame),
  ],
  counts: { subjectElements: 1, contextElements: 1, closedLoops: 2, holes: 1, openChains: 1, subjectContours: 3, contextContours: 1 },
};
const model = {
  sourceKind: "preview" as const,
  sourceRevision: "preview:A07:sample",
  finalEnclosedModelRevisionId: null,
  assemblyId: "A07",
};
const published = saveEvaluatedSlice({
  name: "Sample section",
  scope: { scope: "selected-chunks", elementIds: ["a"] },
  showContext: false,
  evaluation,
  frame: section.frame,
  model,
}, path.join(mkdtempSync(path.join(os.tmpdir(), "evaluated-slice-")), "evaluated-slices.json"));

assert.equal(published.contract, "skill5-drawing-evaluated-slice-v1");
assert.equal(published.type, "section");
assert.equal(published.showContext, false);
assert.equal(published.regions.filter((region) => region.role === "context").length, 1, "context geometry stays in the record when visibility is off");
const subject = published.regions.find((region) => region.role === "subject");
assert.ok(subject);
assert.equal(subject.holes.length, 1);
assert.deepEqual(subject.sources, ["a"]);
assert.equal(published.openChains.length, 1);
assert.equal(published.openChains[0].points.length, 3);
assert.deepEqual(published.sheet.look, { x: 0, y: 0, z: 1 });
assert.equal(published.sheet.caption, "E → · look north");
assert.equal(published.plane.normal.z, 1);
assert.ok(Math.abs(published.plane.u.y - 1) < 1e-9);
assert.equal(published.sourceFinalModelRevisionId, null);

const file = path.join(os.tmpdir(), "evaluated-slice-roundtrip.json");
rmSync(file, { force: true });
const stored = saveEvaluatedSlice({
  name: "Sample section",
  scope: { scope: "selected-chunks", elementIds: ["a"] },
  showContext: false,
  evaluation,
  frame: section.frame,
  model,
}, file);
const loaded = readEvaluatedSlice(stored.sliceId, file);
assert.equal(loaded?.regions[0].holes.length, 1);
assert.equal(loaded?.openChains.length, 1);
const drawn = buildDrawingSheet(acceptForDrawing(JSON.parse(JSON.stringify(loaded))));
assert.equal(drawn.layers.find((layer) => layer.id === "chains")?.paths.length, 1);
assert.equal(drawn.layers.find((layer) => layer.id === "subject-cut")?.paths.filter((path) => path.lineWeight === "subject-hole").length, 1);
assert.equal(drawn.source.sourceFinalModelRevisionId, null);

const plan = cuttingFrame({ type: "horizontal", offsetFt: 4, rotationY: 1 }, anchor);
assert.deepEqual(sheetFrame("horizontal", plan.frame.normal).look, { x: 0, y: -1, z: 0 });
assert.equal(sheetFrame("horizontal", plan.frame.normal).caption, "W ↑ · N →");

const orphan = assembleEvaluatedSlice({
  name: "Orphan hole",
  scope: { scope: "whole-building" },
  showContext: false,
  evaluation: { ...evaluation, contours: [contour("subject", ["a"], true, true, [[1, 1], [2, 1], [2, 2], [1, 2]], section.frame)] },
  frame: section.frame,
  model,
});
assert.ok(orphan.errors.some((error) => error.includes("hole")));

const empty = assembleEvaluatedSlice({
  name: "Empty",
  scope: { scope: "whole-building" },
  showContext: false,
  evaluation: { ...evaluation, contours: [] },
  frame: section.frame,
  model,
});
assert.ok(empty.errors.some((error) => error.includes("stored cut geometry")));

console.log("evaluated slice handoff ok");
