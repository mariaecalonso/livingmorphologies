/**
 * Replace one chunk's two drawings in place: plan at y 4.01 (chunk-N-01)
 * and the long-axis section (chunk-N-02).
 * Generate runs only when the mesh is small enough that one sheet should finish
 * within two minutes. The Complete mesh is larger than that.
 *
 * Usage: npx tsx scripts/chunk-resave-slices.ts <chunk-number>
 */
import { loadChunkSlicingModel } from "@/lib/slicing/chunk-model-source";
import { chooseChunkSection, sectionOffsetFt } from "@/lib/slicing/chunk-section-plane";

const GENERATE_TRIANGLE_LIMIT = 80_000;
const port = process.env.SLICING_PORT ?? "43141";
const origin = `http://127.0.0.1:${port}`;

const args = process.argv.slice(2);
const chunkNumber = Number(args.find((arg) => /^\d+$/.test(arg)));
const fast = !args.includes("--full") && !args.includes("--fast=false");
if (!Number.isInteger(chunkNumber) || chunkNumber < 1) {
  console.error("Usage: npx tsx scripts/chunk-resave-slices.ts <chunk-number> [--fast|--full]");
  process.exit(1);
}

const chunkId = `chunk-${chunkNumber}`;
const modelId = `chunk:${chunkId}`;
const started = Date.now();
const model = loadChunkSlicingModel(modelId);
const section = chooseChunkSection(chunkId);
const offsetFt = Math.round(sectionOffsetFt(section, model.anchor) * 1000) / 1000;
const triangles = model.elements.reduce((sum, element) => sum + element.indices.length / 3, 0);

console.log(JSON.stringify({
  model: modelId,
  sourceRevision: model.sourceRevision,
  elements: model.elements.map((element) => element.id),
  triangles,
  section: {
    rotationY: Number(section.rotationY.toFixed(6)),
    rotationDeg: Number(section.rotationDeg.toFixed(2)),
    offsetFt,
    crossed: section.crossed,
    total: section.total,
    clusterIds: section.clusterIds,
  },
  loadMs: Date.now() - started,
}));

async function save(sliceId: string, name: string, type: "horizontal" | "vertical", cutOffset: number, rotationY: number) {
  const response = await fetch(`${origin}/api/slicing/definitions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sliceId,
      name,
      scope: "whole-building",
      elementIds: [],
      roomId: null,
      type,
      offsetFt: cutOffset,
      rotationY,
      showSubject: true,
      showContext: false,
      keepNormalSide: false,
      model: modelId,
    }),
  });
  const body = await response.json() as { error?: string; record?: { sliceId?: string; sourceRevision?: string; type?: string; cutter?: { offsetFt?: number; rotationY?: number } } };
  if (!response.ok) throw new Error(body.error || `Save ${sliceId} failed (${response.status}).`);
  console.log(JSON.stringify({
    saved: body.record?.sliceId,
    name,
    type: body.record?.type,
    offsetFt: body.record?.cutter?.offsetFt,
    rotationY: body.record?.cutter?.rotationY,
    sourceRevision: body.record?.sourceRevision,
  }));
}

async function main() {
  await save(`chunk-${chunkNumber}-01`, `Chunk ${chunkNumber} plan 4.01`, "horizontal", 4.01, 0);
  await save(`chunk-${chunkNumber}-02`, `Chunk ${chunkNumber} section`, "vertical", offsetFt, section.rotationY);

  if (!fast && triangles > GENERATE_TRIANGLE_LIMIT) {
    console.log(JSON.stringify({
      generate: "skipped",
      fast,
      triangles,
      limit: GENERATE_TRIANGLE_LIMIT,
      reason: "The full sheet projects every triangle. Pass no flag for the cuts-only sheet.",
    }));
    return;
  }
  for (const sliceId of [`chunk-${chunkNumber}-01`, `chunk-${chunkNumber}-02`]) {
    const mark = Date.now();
    const response = await fetch(`${origin}/api/drawing/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sliceId, fast }),
    });
    const ms = Date.now() - mark;
    const body = await response.json().catch(() => ({})) as { error?: string; svg?: string; drawingId?: string; revision?: number };
    console.log(JSON.stringify({
      generate: sliceId,
      fast,
      status: response.status,
      ms,
      drawingId: body.drawingId ?? null,
      revision: body.revision ?? null,
      error: body.error ?? null,
      svgChars: typeof body.svg === "string" ? body.svg.length : 0,
    }));
    if (!fast && ms >= 120_000) {
      console.log(JSON.stringify({ generate: "stopped", reason: `${sliceId} took ${ms} ms.` }));
      break;
    }
  }
}

void main();
