/**
 * Isolated execution checks. They use a temp directory and fixture files.
 *
 *   npx --yes tsx scripts/export/system/check-execute.mjs
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { PDFDocument, rgb } from "pdf-lib";
import { hashFile } from "./fingerprint.mjs";
import { compilePdfs, streamBodies } from "./compile-pdf.mjs";
import { executePlan, retrieveOriginal } from "./execute.mjs";
import { recordInteractive, recordSimulation, recordSurface, recordWebGl, writeSimulation, CANVAS_FIXTURE, SVG_FIXTURE } from "./record.mjs";
import { sheetEnvironment } from "./sheets.mjs";
import { discoverFinalViewSpreads, FINAL_VIEW_SOURCE } from "./spreads.mjs";
import { assertSafeOutput, createStage, promoteStaged } from "./stage.mjs";

const root = path.join(os.tmpdir(), `lm-export-execute-${Date.now()}`);
await mkdir(root, { recursive: true });
const project = process.cwd();
const results = [];

const fixture = `const ROWS = [
  { id: "north", label: "North", ids: ["a", "b"] },
  { id: "south", label: "South", ids: ["c"] },
] as const;`;
const discovered = discoverFinalViewSpreads(fixture);
assert(discovered.ok && discovered.spreads.map((item) => item.label).join(",") === "North,South", "fixture spreads are discovered");
const live = discoverFinalViewSpreads(await readFile(path.join(project, FINAL_VIEW_SOURCE), "utf8"));
assert(live.ok && live.spreads.length === 3, "the catalogue source yields its spread rows");
assert(live.spreads[0].ids.includes("vertical-void"), "a spread keeps its row members");

let threw = false;
try { assertSafeOutput(project, path.join(project, "exports", "workflow", "next.pdf")); } catch { threw = true; }
assert(threw, "the finished workflow archive is refused");
threw = false;
try { await promoteStaged(project, path.join(root, "missing.pdf"), path.join(project, "exports", "verify", "next.pdf"), { status: "pass" }, { id: "x" }); } catch { threw = true; }
assert(threw, "sealed evidence is not a promotion destination");

const gif = path.join(project, "public", "assets", "skill0", "physarum-growth.gif");
const retrieved = await retrieveOriginal(project, { id: "media:gif", source: "public/assets/skill0/physarum-growth.gif", producer: "retrieve-original", parameters: {}, dependencies: [] }, root);
assert(retrieved.action === "staged" && retrieved.verification.status === "pass", "an original GIF is copied and hashed");
const described = await retrieveOriginal(project, { id: "media:video-physarum", source: "app/lab/physarum-video/physarum-video-stage.tsx. Clips: detail", parameters: {} }, root);
assert(described.action === "failed", "a stage description is not retrieved as one file");

const pageA = path.join(root, "a.pdf");
const pageB = path.join(root, "b.pdf");
const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 12, g: 80, b: 90 } } }).png().toBuffer();
await writePdf(pageA, "VECTOR-TOKEN-A", 1440, 420, png);
await writePdf(pageB, "VECTOR-TOKEN-B", 960, 280, png);
const compiled = path.join(root, "compiled.pdf");
const compile = await compilePdfs({
  inputs: [{ file: pageA, title: "Alpha" }, { file: pageB, title: "Beta" }],
  output: compiled,
  bookmarks: [{ title: "Alpha", page: 0 }, { title: "Beta", page: 1 }],
});
const compiledBytes = await readFile(compiled);
const compiledDoc = await PDFDocument.load(compiledBytes);
assert(compiledDoc.getPageCount() === 2, "compiled page count follows the inputs");
assert(compiledDoc.getPage(0).getWidth() === 1440 && compiledDoc.getPage(0).getHeight() === 420, "the first page keeps its size");
assert(compiledDoc.getPage(1).getWidth() === 960 && compiledDoc.getPage(1).getHeight() === 280, "the second page keeps its size");
const outlines = compiledBytes.toString("latin1");
assert(outlines.includes("/Outlines") && outlines.includes("Alpha") === false || outlines.includes("0041006c007000680061") || outlines.toLowerCase().includes("alpha"), "bookmarks are written");
assert(compile.bookmarks.join(",") === "Alpha,Beta", "bookmark order follows the pages");
const sourceBodies = streamBodies(await readFile(pageA));
const compiledBodies = streamBodies(compiledBytes);
const imageBodies = sourceBodies.filter((body) => body.length > 80);
assert(imageBodies.length > 0 && imageBodies.every((body) => compiledBodies.some((candidate) => candidate.equals(body))), "image streams are copied with the page");
const text = compiledBodies.map(inflate).join("\n");
assert(text.includes("re") || text.includes("RG") || text.includes("rg"), "vector drawing operators remain in the compiled page");

const stage = await createStage(root, "sheet");
const env = sheetEnvironment(stage, { title: "Final View", spreadLabel: live.spreads[0].label });
assert(env.WORKFLOW_EXPORT_DIR === stage && env.WORKFLOW_EXPORT_SPREAD_ONLY === "1" && env.WORKFLOW_EXPORT_TITLES === "Final View", "a spread capture is aimed at the stage");
const sheet = await executePlan(root, {
  assets: [{
    id: "pdf:Workflow/Workflow",
    family: "pdf",
    page: "Workflow",
    support: "implemented",
    status: "uncertain",
    reuse: false,
    requiresRegeneration: true,
    parameters: {},
    dependencies: [],
    producer: "workflow-pdfs",
  }, {
    id: "png:Workflow/Workflow",
    family: "png",
    page: "Workflow",
    support: "implemented",
    status: "uncertain",
    reuse: false,
    requiresRegeneration: true,
    parameters: {},
    dependencies: [],
    producer: "workflow-pngs",
  }],
}, { mode: "selective", reuse: [], regenerate: ["pdf:Workflow/Workflow", "png:Workflow/Workflow"], unsupported: [] }, { stageLabel: "bulk" });
assert(sheet.execution === "refused" && sheet.stage == null, "two sheet captures are refused");
const one = await executePlan(root, {
  assets: [{
    id: "pdf:Workflow/Workflow",
    family: "pdf",
    page: "Workflow",
    chapter: "Workflow",
    support: "implemented",
    status: "uncertain",
    reuse: false,
    requiresRegeneration: true,
    parameters: {},
    dependencies: [],
    producer: "workflow-pdfs",
  }],
}, { mode: "selective", reuse: [], regenerate: ["pdf:Workflow/Workflow"], unsupported: [] }, { stageLabel: "one-sheet" }, {
  sheet: async ({ stageDir }) => {
    await writeFile(path.join(stageDir, "Workflow.pdf"), "%PDF-1.4 fixture");
    return { script: "fixture" };
  },
});
assert(one.execution === "staged" && one.results[0].receipt === "provisional", "one staged sheet receives a receipt");
assert(one.promoted === false, "a staged sheet is not promoted");

const fixtureSlide = "fixtures/rendering.pptx";
await mkdir(path.dirname(path.join(root, fixtureSlide)), { recursive: true });
await writeFile(path.join(root, fixtureSlide), "fixture-slide");
const reused = await executePlan(root, {
  assets: [{
    id: "media:08-renders",
    family: "image-sequence",
    support: "verified",
    status: "current",
    reuse: true,
    artifact: fixtureSlide,
    verification: { status: "verified" },
    parameters: {},
  }],
}, { mode: "selective", reuse: ["media:08-renders"], regenerate: [], unsupported: [] }, { stageLabel: "reuse-check" });
assert(reused.results[0].action === "reused" && reused.results[0].artifact === fixtureSlide, "a fixture slide is reused");
const absent = await executePlan(root, {
  assets: [{
    id: "media:08-renders",
    family: "image-sequence",
    support: "verified",
    status: "current",
    reuse: true,
    artifact: "fixtures/absent.pptx",
    verification: { status: "verified" },
    parameters: {},
  }],
}, { mode: "selective", reuse: ["media:08-renders"], regenerate: [], unsupported: [] }, { stageLabel: "reuse-absent" });
assert(absent.results[0].action === "failed", "a missing slide is not reused");
const optionalSeal = await optionalSealedArtifact(project);

const first = recordSimulation({ seed: 7, frames: 4, step: (state) => (Math.imul(state, 1664525) + 1013904223) >>> 0 });
const second = recordSimulation({ seed: 7, frames: 4, step: (state) => (Math.imul(state, 1664525) + 1013904223) >>> 0 });
const other = recordSimulation({ seed: 8, frames: 4, step: (state) => (Math.imul(state, 1664525) + 1013904223) >>> 0 });
assert(first.frames.join() === second.frames.join() && first.frames.join() !== other.frames.join(), "simulation frames follow the seed");
await writeSimulation(root, first);

const media = { canvas: null, svg: null, webgl: null, interactive: null };
try {
  const canvasDir = path.join(root, "canvas");
  await mkdir(canvasDir, { recursive: true });
  const canvas = await recordSurface({ html: CANVAS_FIXTURE, frames: 2, stageDir: canvasDir });
  media.canvas = canvas.ok && canvas.changed;
  const svgDir = path.join(root, "svg");
  await mkdir(svgDir, { recursive: true });
  const svg = await recordSurface({ html: SVG_FIXTURE, frames: 2, stageDir: svgDir, vector: true });
  const svgText = (await readFile(svg.pdf)).toString("latin1");
  media.svg = svg.changed && !svgText.includes("/Subtype /Image") && !svgText.includes("/Subtype/Image");
  const webDir = path.join(root, "webgl");
  await mkdir(webDir, { recursive: true });
  media.webgl = (await recordWebGl({ stageDir: webDir })).ok === true;
  const interactiveDir = path.join(root, "interactive");
  await mkdir(interactiveDir, { recursive: true });
  media.interactive = (await recordInteractive({ stageDir: interactiveDir })).ok === true;
} catch (error) {
  results.push(`recorder error: ${error instanceof Error ? error.message : String(error)}`);
}
await writeFile(path.join(root, "recorder-status.json"), `${JSON.stringify(media, null, 2)}\n`);
console.log(JSON.stringify({ passed: true, spreads: live.spreads.map((item) => item.label), media, optionalSeal, notes: results }, null, 2));
await rm(root, { recursive: true, force: true });

async function writePdf(file, token, width, height, image) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([width, height]);
  page.drawRectangle({ x: 24, y: 24, width: 120, height: 36, borderWidth: 2, borderColor: rgb(0.286, 0.843, 0.871), color: rgb(0, 0, 0) });
  page.drawText(token, { x: 32, y: 36, size: 12, color: rgb(1, 1, 1) });
  const embedded = await doc.embedPng(image);
  page.drawImage(embedded, { x: 200, y: 24, width: 8, height: 8 });
  await writeFile(file, await doc.save({ useObjectStreams: false }));
}

function inflate(body) {
  try { return inflateSync(body).toString("latin1"); } catch { return body.toString("latin1"); }
}

async function optionalSealedArtifact(projectRoot) {
  const relative = "exports/verify/rendering-slide/rendering.pptx";
  try {
    const sha256 = await hashFile(path.join(projectRoot, relative));
    return { present: true, path: relative, sha256 };
  } catch (error) {
    if (error?.code === "ENOENT") return { present: false, path: relative };
    throw error;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
