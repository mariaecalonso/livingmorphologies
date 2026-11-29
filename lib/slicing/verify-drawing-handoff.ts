import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { buildDrawingSheet } from "@/lib/drawing/document";
import { readEvaluatedSlice as acceptForDrawing } from "@/lib/drawing/handoff";
import { projectToSheet } from "@/lib/drawing/sheet";
import { renderSheetSvg } from "@/lib/drawing/svg";
import { EVALUATED_SLICES_PATH, readEvaluatedCatalogue, saveEvaluatedSlice } from "./definitions";
import { evaluateSlice } from "./evaluate";
import { cuttingFrame } from "./plane";
import { loadA07Preview } from "./preview-source";
import type { EvaluatedSlice, SlicePoint } from "./evaluated-slice";
import type { PlaneSpec } from "./types";

const liveBefore = existsSync(EVALUATED_SLICES_PATH) ? createHash("sha1").update(readFileSync(EVALUATED_SLICES_PATH)).digest("hex") : null;
const store = path.join(os.tmpdir(), "slicing-drawing-handoff.json");
rmSync(store, { force: true });
const preview = loadA07Preview();
const scope = { scope: "room-program" as const, roomId: "public-lobby" };

function publish(name: string, spec: PlaneSpec, sliceId: string) {
  const evaluation = evaluateSlice(preview, scope, spec, true);
  const frame = cuttingFrame(spec, preview.anchor).frame;
  const slice = saveEvaluatedSlice({
    name,
    scope,
    showContext: true,
    evaluation,
    frame,
    model: preview,
    sliceId,
  }, store);
  return { spec, evaluation, slice };
}

function planeDistance(point: SlicePoint, slice: EvaluatedSlice) {
  const { origin, normal } = slice.plane;
  return (point.x - origin.x) * normal.x + (point.y - origin.y) * normal.y + (point.z - origin.z) * normal.z;
}

function pointsOf(slice: EvaluatedSlice) {
  return [
    ...slice.regions.flatMap((region) => [region.outer, ...region.holes].flat()),
    ...slice.openChains.flatMap((chain) => chain.points),
  ];
}

const plan = publish("Provisional floor plan", { type: "horizontal", offsetFt: 0.2, rotationY: 0 }, "S01");
const subjects = preview.elements.filter((element) => plan.evaluation.membership.some((item) => item.id === element.id && item.role === "subject" && element.solidKind === "cluster"));
assert.ok(subjects.length > 0, "public lobby has no cluster subject");
const center = subjects.reduce((sum, element) => ({
  x: sum.x + (element.bounds.minX + element.bounds.maxX) / 2,
  z: sum.z + (element.bounds.minZ + element.bounds.maxZ) / 2,
}), { x: 0, z: 0 });
center.x /= subjects.length;
center.z /= subjects.length;
const throughLobby = (center.z - preview.anchor.z);
const sectionCandidates = [0, 12, -12, 24, -24].map((shift) => throughLobby + shift);
let section = publish("Provisional section", { type: "vertical", offsetFt: sectionCandidates[0], rotationY: 0 }, "S02");
for (const offsetFt of sectionCandidates.slice(1)) {
  if (section.evaluation.counts.openChains > 0 && section.evaluation.counts.subjectContours > 0) break;
  section = publish("Provisional section", { type: "vertical", offsetFt, rotationY: 0 }, "S02");
}

const catalogue = readEvaluatedCatalogue(store);
const report: Record<string, unknown>[] = [];

for (const item of [plan, section]) {
  const slice = catalogue.slices.find((entry) => entry.sliceId === item.slice.sliceId);
  assert.ok(slice, item.slice.sliceId);
  const stored = JSON.parse(JSON.stringify(slice)) as EvaluatedSlice;
  const holes = stored.regions.reduce((count, region) => count + region.holes.length, 0);
  const roles = new Set(stored.regions.map((region) => region.role).concat(stored.openChains.map((chain) => chain.role)));
  const furthest = pointsOf(stored).reduce((max, point) => Math.max(max, Math.abs(planeDistance(point, stored))), 0);
  assert.ok(furthest < 0.002, `${stored.sliceId} left the cutting plane by ${furthest} ft`);
  assert.equal(holes, item.evaluation.counts.holes, `${stored.sliceId} dropped a hole`);
  assert.equal(stored.openChains.length, item.evaluation.counts.openChains, `${stored.sliceId} dropped an open chain`);
  assert.ok(stored.regions.some((region) => region.role === "subject"));
  assert.ok(roles.has("context"), `${stored.sliceId} has no context geometry`);
  assert.equal(stored.units, "foot");
  assert.equal(stored.label, "preview");
  assert.equal(stored.sourceKind, "preview");
  assert.equal(stored.sourceFinalModelRevisionId, null);
  assert.equal(stored.sampleId, stored.sliceId);
  assert.ok(stored.regions.every((region) => region.sources.length > 0 && region.sources.every((id) => preview.elements.some((element) => element.id === id))));
  for (const point of pointsOf(stored)) {
    const u = (point.x - stored.plane.origin.x) * stored.plane.u.x + (point.y - stored.plane.origin.y) * stored.plane.u.y + (point.z - stored.plane.origin.z) * stored.plane.u.z;
    const v = (point.x - stored.plane.origin.x) * stored.plane.v.x + (point.y - stored.plane.origin.y) * stored.plane.v.y + (point.z - stored.plane.origin.z) * stored.plane.v.z;
    assert.ok(Math.abs(u - point.u) < 0.002 && Math.abs(v - point.v) < 0.002);
  }

  const accepted = acceptForDrawing(stored);
  const sheet = buildDrawingSheet(accepted);
  assert.equal(sheet.source.sourceKind, "preview");
  assert.equal(sheet.source.sourceRevision, stored.sourceRevision);
  assert.equal(sheet.source.sourceFinalModelRevisionId, null);
  assert.equal(sheet.source.assemblyId, "A07");
  assert.equal(sheet.caption, stored.sheet.caption);
  assert.equal(sheet.drawingType, stored.drawingType);
  assert.equal(sheet.label, "preview");
  const subjectRegions = stored.regions.filter((region) => region.role === "subject");
  const subjectHoles = subjectRegions.reduce((count, region) => count + region.holes.length, 0);
  const poche = sheet.layers.find((layer) => layer.id === "subject-poche");
  const cut = sheet.layers.find((layer) => layer.id === "subject-cut");
  const context = sheet.layers.find((layer) => layer.id === "context");
  const chains = sheet.layers.find((layer) => layer.id === "chains");
  assert.equal(poche?.paths.length, subjectRegions.length);
  assert.equal(cut?.paths.filter((path) => path.lineWeight === "subject-hole").length, subjectHoles);
  assert.ok((context?.paths.length ?? 0) > 0);
  assert.equal(chains?.paths.length, stored.openChains.length);
  const scale = sheet.layers.find((layer) => layer.id === "annotation")?.marks.find((mark) => mark.kind === "scale");
  assert.ok(scale && scale.kind === "scale" && scale.label.endsWith(" ft") && scale.feet > 0);
  const sample = stored.regions[0].outer[0];
  const projected = projectToSheet(sample, stored.plane.origin, stored.sheet);
  const x = stored.sheet.right.x * (sample.x - stored.plane.origin.x) + stored.sheet.right.y * (sample.y - stored.plane.origin.y) + stored.sheet.right.z * (sample.z - stored.plane.origin.z);
  const y = stored.sheet.up.x * (sample.x - stored.plane.origin.x) + stored.sheet.up.y * (sample.y - stored.plane.origin.y) + stored.sheet.up.z * (sample.z - stored.plane.origin.z);
  assert.ok(Math.abs(projected.x - x) < 1e-6 && Math.abs(projected.y - y) < 1e-6);

  const directory = path.join(os.tmpdir(), "slicing-drawing-compare");
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${stored.sliceId}.svg`);
  writeFileSync(file, renderSheetSvg(sheet), "utf8");
  report.push({
    sliceId: stored.sliceId,
    name: stored.name,
    type: stored.drawingType,
    scope: stored.scope,
    roomId: stored.roomId,
    sourceKind: stored.sourceKind,
    sourceRevision: stored.sourceRevision,
    sourceFinalModelRevisionId: stored.sourceFinalModelRevisionId,
    units: stored.units,
    sheet: stored.sheet.caption,
    rightLabel: stored.sheet.rightLabel,
    upLabel: stored.sheet.upLabel,
    look: stored.sheet.look,
    subjectRegions: subjectRegions.length,
    contextRegions: stored.regions.length - subjectRegions.length,
    holes,
    openChains: stored.openChains.length,
    furthestFromPlaneFt: furthest,
    drawingScale: scale.label,
    svg: file,
  });
}

assert.equal(report[0].type, "floor-plan");
assert.ok(Number(report[0].holes) > 0, "the floor plan did not retain a hole");
assert.equal(report[1].type, "section");
assert.equal(report[1].openChains, section.evaluation.counts.openChains);
const liveAfter = existsSync(EVALUATED_SLICES_PATH) ? createHash("sha1").update(readFileSync(EVALUATED_SLICES_PATH)).digest("hex") : null;
assert.equal(liveAfter, liveBefore, "the verifier wrote the live catalogue");
console.log(JSON.stringify(report, null, 2));
