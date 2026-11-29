import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { saveEvaluatedSlice } from "./definitions";
import { evaluateSlice } from "./evaluate";
import { cuttingFrame } from "./plane";
import { loadA07Preview } from "./preview-source";

const preview = loadA07Preview();
const ids = preview.elements.filter((element) => element.solidKind === "ground-slab").map((element) => element.id);
assert.ok(ids.length > 1);
const spec = { type: "horizontal" as const, offsetFt: 0.2, rotationY: 0 };
const evaluation = evaluateSlice(preview, { scope: "selected-chunks", elementIds: ids }, spec, false);
const frame = cuttingFrame(spec, preview.anchor).frame;
const file = path.join(mkdtempSync(path.join(os.tmpdir(), "slice-holes-")), "evaluated-slices.json");
const saved = saveEvaluatedSlice({
  name: "Slab",
  scope: { scope: "selected-chunks", elementIds: ids },
  showContext: false,
  evaluation,
  frame,
  model: preview,
}, file);
const holes = saved.regions.reduce((count, region) => count + region.holes.length, 0);
assert.ok(saved.regions.some((region) => region.role === "subject" && region.sources.some((source) => ids.includes(source))));
assert.ok(holes > 0, "slab cells should keep internal holes on the saved region");
assert.equal(saved.regions.filter((region) => region.role === "context").length, 0);
console.log(JSON.stringify({ slabs: ids.length, regions: saved.regions.length, holes, rawHoles: evaluation.counts.holes, points: saved.regions[0]?.outer.length }));
