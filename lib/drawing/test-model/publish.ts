import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { evaluateSlice } from "@/lib/slicing/evaluate";
import { assembleEvaluatedSlice, EVALUATED_SLICE_CONTRACT, type EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import { cuttingFrame } from "@/lib/slicing/plane";
import type { PlaneSpec, ScopeRequest } from "@/lib/slicing/types";
import { generateDrawing } from "@/lib/drawing/compose";
import { drawingStore } from "@/lib/drawing/geometry-source";
import { readDrawingRecords, type DrawingRecord } from "@/lib/drawing/records";
import { readSiteContextSource } from "@/lib/skill5/site-context-source";
import { buildTestModel, TEST_MODEL_LABEL, TEST_SOURCE_REVISION, TEST_STAMP } from "./model";

const ROOT = path.join(process.cwd(), "data", "drawing", "test-model");

type Cut = {
  id: string;
  drawingId: string;
  name: string;
  scope: ScopeRequest;
  plane: PlaneSpec;
  showContext: boolean;
};

function cuts(): Cut[] {
  const anchor = buildTestModel().preview.anchor;
  const throughX = (x: number): PlaneSpec => ({ type: "vertical", offsetFt: x - anchor.x, rotationY: Math.PI / 2 });
  return [
    { id: "T01", drawingId: "DT01", name: `${TEST_MODEL_LABEL} · Whole building · Level 1`, scope: { scope: "whole-building" }, plane: { type: "horizontal", offsetFt: 4, rotationY: 0 }, showContext: false },
    { id: "T02", drawingId: "DT02", name: `${TEST_MODEL_LABEL} · Whole building · Level 2`, scope: { scope: "whole-building" }, plane: { type: "horizontal", offsetFt: 15, rotationY: 0 }, showContext: false },
    { id: "T03", drawingId: "DT03", name: `${TEST_MODEL_LABEL} · Whole building · East section`, scope: { scope: "whole-building" }, plane: throughX(18), showContext: false },
    { id: "T08", drawingId: "DT08", name: `${TEST_MODEL_LABEL} · Whole building · Section through clusters`, scope: { scope: "whole-building" }, plane: { type: "vertical", offsetFt: 0 - anchor.z, rotationY: 0 }, showContext: false },
    { id: "T04", drawingId: "DT04", name: `${TEST_MODEL_LABEL} · Selected chunks · Level 1`, scope: { scope: "selected-chunks", elementIds: ["test-studio", "test-slab-l1-studio"] }, plane: { type: "horizontal", offsetFt: 4, rotationY: 0 }, showContext: true },
    { id: "T05", drawingId: "DT05", name: `${TEST_MODEL_LABEL} · Selected chunks · Section`, scope: { scope: "selected-chunks", elementIds: ["test-studio", "test-slab-l1-studio"] }, plane: throughX(9), showContext: true },
    { id: "T06", drawingId: "DT06", name: `${TEST_MODEL_LABEL} · Room program · Studio`, scope: { scope: "room-program", roomId: "test-studio" }, plane: { type: "horizontal", offsetFt: 4, rotationY: 0 }, showContext: true },
    { id: "T07", drawingId: "DT07", name: `${TEST_MODEL_LABEL} · Room program · Studio section`, scope: { scope: "room-program", roomId: "test-studio" }, plane: throughX(9), showContext: true },
  ];
}

export function buildTestSlices(): EvaluatedSlice[] {
  const model = buildTestModel().preview;
  const previous = existsSync(path.join(ROOT, "evaluated-slices.json"))
    ? JSON.parse(readFileSync(path.join(ROOT, "evaluated-slices.json"), "utf8")) as { slices?: { sliceId?: string; createdAt?: string }[] }
    : { slices: [] };
  const createdAt = new Map((previous.slices ?? []).map((slice) => [slice.sliceId, slice.createdAt]));
  return cuts().map((cut) => {
    const evaluation = evaluateSlice(model, cut.scope, cut.plane, true);
    const framed = cuttingFrame(cut.plane, model.anchor);
    const { draft, errors } = assembleEvaluatedSlice({
      name: cut.name,
      scope: cut.scope,
      showSubject: true,
      showContext: cut.showContext,
      evaluation,
      frame: framed.frame,
      model,
    });
    if (errors.length) throw new Error(`${cut.id}: ${errors[0]}`);
    return { ...draft, sliceId: cut.id, sampleId: cut.id, createdAt: createdAt.get(cut.id) ?? TEST_STAMP, updatedAt: TEST_STAMP };
  });
}

export function writeTestCatalogue() {
  const built = buildTestModel();
  const slices = buildTestSlices();
  mkdirSync(ROOT, { recursive: true });
  const manifest = {
    contract: "drawing-lab-test-model-v1",
    label: TEST_MODEL_LABEL,
    sourceRevision: TEST_SOURCE_REVISION,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    floors: [
      { id: "level-1", elevationFt: 0, thicknessFt: 0.45 },
      { id: "level-2", elevationFt: 12, thicknessFt: 0.45 },
    ],
    rooms: built.preview.rooms,
    openings: built.openings,
    occupied: built.occupied.map((item) => ({ id: item.id, use: item.use })),
    surfaces: built.surfaces.map((item) => ({ id: item.id, depth: item.depth })),
    elements: built.preview.elements.map((item) => ({ id: item.id, zoneId: item.zoneId, programLabel: item.programLabel, solidKind: item.solidKind })),
    note: "Synthetic Drawing Lab Test Model. Meshes are rebuilt by buildTestModel(). This file is not Architectural Interpretation and not A07.",
  };
  writeFileSync(path.join(ROOT, "model.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(path.join(ROOT, "evaluated-slices.json"), `${JSON.stringify({
    contract: EVALUATED_SLICE_CONTRACT,
    note: `${TEST_MODEL_LABEL}. Isolated from the project slice catalogue.`,
    slices,
  }, null, 2)}\n`);
  ensureCutRecords(slices);
  return slices;
}

function ensureCutRecords(slices: EvaluatedSlice[]) {
  const file = path.join(ROOT, "drawings.json");
  const site = readSiteContextSource().revision;
  const existing = readDrawingRecords(file);
  const known = new Set(existing.map((record) => record.sourceSliceId));
  const additions: DrawingRecord[] = slices.flatMap((slice, index) => {
    if (known.has(slice.sliceId)) return [];
    return [{
      contract: "skill5-drawing-v1",
      drawingId: cuts()[index].drawingId,
      revision: 1,
      sourceSliceId: slice.sliceId,
      sourceSliceUpdatedAt: slice.updatedAt,
      sourceRevision: slice.sourceRevision,
      sourceFinalModelRevisionId: null,
      assemblyId: slice.assemblyId,
      drawingType: slice.drawingType,
      siteContextRevision: site,
      status: "provisional",
      createdAt: slice.createdAt,
      updatedAt: slice.updatedAt,
    }];
  });
  if (existing.length && !additions.length) return;
  const note = `${TEST_MODEL_LABEL}. These records do not cite the project drawings.`;
  const prior = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as { note?: string; drawings?: DrawingRecord[] } : null;
  writeFileSync(file, `${JSON.stringify({
    contract: "skill5-drawing-v1",
    note: prior?.note ?? note,
    drawings: [...(prior?.drawings ?? []), ...additions],
  }, null, 2)}\n`);
}

function main() {
  const slices = writeTestCatalogue();
  const store = drawingStore("drawing-lab-test");
  for (const slice of slices) {
    const generated = generateDrawing(slice.sliceId, store);
    if (!generated?.svg) throw new Error(`No sheet for ${slice.sliceId}`);
    console.log(`${slice.sliceId} ${generated.record?.drawingId} r${generated.record?.revision} ${slice.scope} ${slice.type} regions ${slice.regions.length}`);
  }
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("lib/drawing/test-model/publish.ts")) main();
