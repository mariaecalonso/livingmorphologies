/**
 * Writes the Vertical Void N24 generation replay.
 * Reads the recovered generator and the stored meshes. Writes only under
 * data/experiments/process-generation/. Does not touch production code or stored morphologies.
 * Aborts with no files if any extracted mesh differs from its stored reference.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { architecturalIntentFor } from "@/lib/skill3/architectural-intent";
import { naturalContinuationId, naturalContinuationSeed, type NaturalContinuation } from "@/lib/skill3/continuations";
import { continuationRecipesFor } from "@/lib/skill3/continuation-recipes";
import { createIntegratedEmphasis } from "@/lib/skill3/diagnostic-emphasis";
import { DEFAULT_EVENT_CONFIG, sampleFromParent } from "@/lib/skill3/events";
import { openVerifiedSemanticHandoff } from "@/lib/skill3/semantic-handoff";
import { decodeSolidifiedMesh } from "@/lib/skill3/solidified-mesh";
import { toVerticalViewerField } from "@/lib/skill3/viewer-field";
import { buildXytMacroCase, type GenerationCapture } from "./historical-xyt";

const PLATES = [600, 620, 631, 639, 648, 660];
const GRID = 72;
const FORMATION = "buildXytMacroCase(prefix, true, false, false, true, false, true, false)";
const OUT = path.join(process.cwd(), "data", "experiments", "process-generation", "vertical-void-351", "N24");

function loadStored(file: string): IsoMesh {
  const record = JSON.parse(readFileSync(file, "utf8")) as { geometry: { encoding: string; positions: string; normals: string; indices: string; triangles: number } };
  return decodeSolidifiedMesh(record.geometry);
}

function hashPositions(mesh: IsoMesh) {
  return createHash("sha256").update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength)).digest("hex");
}

function prefix(base: NaturalContinuation, count: number): NaturalContinuation {
  const slices = base.field.slices.slice(0, count);
  const iterations = new Set(slices.map((slice) => slice.iteration));
  return {
    ...base,
    acceptedIterations: base.acceptedIterations.filter((iteration) => iterations.has(iteration)),
    events: base.events.filter((event) => iterations.has(event.iteration)),
    sampleCount: slices.length,
    eventCount: Math.max(0, slices.length - 1),
    field: { ...base.field, slices },
  };
}

function loadN24(): NaturalContinuation {
  const opened = openVerifiedSemanticHandoff({ archetypeId: "vertical-void", candidateId: 351 });
  if (!opened) throw new Error("verified Vertical Void 351 Z0 is not stored");
  const { record, handoff } = opened;
  const identity = {
    typologyId: record.identity.typologyId,
    archetypeId: record.identity.archetypeId,
    archetypeName: record.identity.archetypeName,
    candidateId: record.identity.candidateId,
    runKey: record.identity.runKey,
  };
  const branch = 24;
  const recipe = continuationRecipesFor(identity.archetypeId, identity.candidateId).recipes[branch - 1];
  const continuationSeed = naturalContinuationSeed(identity, branch);
  if (!recipe || recipe.id !== naturalContinuationId(branch) || recipe.seed !== continuationSeed) {
    throw new Error("N24 recipe does not match the stored continuation");
  }
  const profile = architecturalIntentFor(identity.archetypeId);
  const { transform } = createIntegratedEmphasis(handoff.selected.simulationState, profile, recipe.schedule);
  const sampling = sampleFromParent(handoff.selected.simulationState, handoff, record, continuationSeed, DEFAULT_EVENT_CONFIG, transform);
  const events = sampling.samples.map((sample) => ({
    index: sample.index,
    iteration: sample.iteration,
    reason: sample.reason,
    referenceIteration: sample.referenceIteration,
    delta: sample.measures.delta,
    persistence: sample.measures.persistence,
    migration: sample.measures.migration,
    reinforcement: sample.measures.reinforcement,
    connectivityChange: sample.measures.connectivityChange,
  }));
  return {
    id: "N24",
    index: branch,
    continuationSeed,
    focus: recipe.focus,
    families: recipe.families,
    ...identity,
    z0Iteration: record.z0.iteration,
    parentChecksum: record.z0.checksum,
    acceptedIterations: events.map((event) => event.iteration),
    sampleCount: events.length,
    eventCount: events.filter((event) => event.reason !== "z0").length,
    events,
    field: toVerticalViewerField(sampling, "N24"),
  };
}

function rangeOf(field: Float32Array) {
  let min = Infinity;
  let max = -Infinity;
  for (let index = 0; index < field.length; index += 1) {
    const value = field[index];
    if (!Number.isFinite(value)) throw new Error("field contains a non-finite value");
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { min: Number(min.toFixed(6)), max: Number(max.toFixed(6)) };
}

const continuation = loadN24();
const iterations = continuation.field.slices.map((slice) => slice.iteration);
if (iterations.join(",") !== PLATES.join(",")) {
  throw new Error(`N24 retained iterations are ${iterations.join(",")}, not ${PLATES.join(",")}`);
}

const pending: { retained: number; iterations: number[]; triangles: number; positionHash: string; xyt: Float32Array; macro: Float32Array; processed: Float32Array }[] = [];

for (const retained of [2, 3, 4, 5, 6]) {
  const storedFile = retained === 6
    ? path.join(process.cwd(), "data", "experiments", "criteria-hybrid", "vertical-void-351", "N24.json")
    : path.join(process.cwd(), "data", "experiments", "process-form", "vertical-void-351", "N24", `p${String(retained).padStart(2, "0")}.json`);
  const stored = loadStored(storedFile);
  const capture = {} as GenerationCapture;
  const built = buildXytMacroCase(prefix(continuation, retained), true, false, false, true, false, true, false, 0, 1, 0, 0, false, false, null, capture);
  const builtHash = hashPositions(built.mesh);
  const storedHash = hashPositions(stored);
  if (builtHash !== storedHash || built.mesh.triangles !== stored.triangles || built.mesh.indices.length !== stored.indices.length) {
    throw new Error(`p${String(retained).padStart(2, "0")} does not match the stored mesh`);
  }
  for (const field of [capture.xyt, capture.macro, capture.processed]) {
    if (field.length !== GRID * GRID * GRID) throw new Error("field is not 72³");
  }
  pending.push({
    retained,
    iterations: iterations.slice(0, retained),
    triangles: built.mesh.triangles,
    positionHash: builtHash,
    xyt: capture.xyt,
    macro: capture.macro,
    processed: capture.processed,
  });
  console.log(`MATCH ${retained} ${built.mesh.triangles} ${builtHash.slice(0, 16)}`);
}

mkdirSync(OUT, { recursive: true });
const manifest = {
  contract: "process-generation-replay-v1",
  archetypeId: "vertical-void",
  candidateId: 351,
  continuationId: "N24",
  grid: GRID,
  module: 20,
  formation: FORMATION,
  iterations: PLATES,
  axis: "Field x is module X, field y is module Z, field z is temporal module Y.",
  display: "The viewer requests uint8 bytes, round(clamp(float32, 0, 1) * 255). That quantization is for display. The files here are the float32 fields. The surface stage uses the stored mesh, whose positions were identical to this extraction.",
  limitation: "The first retained sample does not build a volume. The generator returns the envelope field used for surface extraction. It does not return the pre-envelope sculpt volume as its own result. XYT is the interpolated trail. Macro is the normalized blur of that trail.",
  prefixes: pending.map((item) => ({
    retained: item.retained,
    iterations: item.iterations,
    triangles: item.triangles,
    positionHash: item.positionHash,
    xyt: rangeOf(item.xyt),
    macro: rangeOf(item.macro),
    processed: rangeOf(item.processed),
  })),
};
for (const item of pending) {
  const stem = `p${String(item.retained).padStart(2, "0")}`;
  writeFileSync(path.join(OUT, `${stem}-xyt.f32`), Buffer.from(item.xyt.buffer, item.xyt.byteOffset, item.xyt.byteLength));
  writeFileSync(path.join(OUT, `${stem}-macro.f32`), Buffer.from(item.macro.buffer, item.macro.byteOffset, item.macro.byteLength));
  writeFileSync(path.join(OUT, `${stem}-processed.f32`), Buffer.from(item.processed.buffer, item.processed.byteOffset, item.processed.byteLength));
}
writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`WROTE ${OUT}`);
