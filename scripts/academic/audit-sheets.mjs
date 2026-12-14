/**
 * Read-only check of the finished Workflow archive against the live catalogue.
 * It does not write the archive, the ledger, or a new sheet.
 *
 *   npx --yes tsx scripts/academic/audit-sheets.mjs --out <package>/02_site/sheet-audit.json
 */
import { execFileSync } from "node:child_process";
import { readFile, mkdir, writeFile, access, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { buildWorkflowPages } from "../export/registry.mjs";
import { readFinalViewSpreads } from "../export/system/spreads.mjs";
import { sheetRelative, spreadFileLabel } from "../export/names.mjs";
import { dependenciesForSheet } from "../export/system/sheet-dependencies.mjs";
import { WORKFLOW_EXPORT_DIR } from "../export/workflow-dir.mjs";
import { buildDesignersNotesPages } from "../export/designers-notes-registry.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outFlag = process.argv.indexOf("--out");
const outFile = outFlag >= 0 ? path.resolve(process.argv[outFlag + 1]) : path.join(root, "exports", "scratch", "academic-sheet-audit.json");

const PNG = { width: 7680, height: 2240 };
const PDF = { width: 1440, height: 420 };

const inventory = JSON.parse(await readFile(path.join(root, "exports/assets/inventory.json"), "utf8"));
let selection = { selections: [] };
try {
  selection = JSON.parse(await readFile(path.join(root, "data/skill3/final-selection.json"), "utf8"));
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}
const spreads = await readFinalViewSpreads(root);
const pages = buildWorkflowPages();
const sheets = [];
for (const page of pages) {
  sheets.push({ ...page, spread: null });
  if (page.id === "vertical" && page.title === "Final View" && spreads.ok) {
    spreads.spreads.forEach((spread, index) => {
      sheets.push({
        ...page,
        title: `${page.title} — ${spread.label}`,
        fileLabel: spreadFileLabel(page, index, spread.label, "pdf").replace(/\.pdf$/, ""),
        spread,
      });
    });
  }
}

const commitDates = new Map();
for (const line of execFileSync("git", ["-C", root, "log", "--name-only", "--pretty=format:%cI"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split(/\r?\n/)) {
  if (!line) continue;
  if (/^\d{4}-\d{2}-\d{2}T/.test(line)) {
    commitDates.set("__date", Date.parse(line));
    continue;
  }
  if (!commitDates.has(line)) commitDates.set(line, commitDates.get("__date"));
}
const dirty = new Set(execFileSync("git", ["-C", root, "status", "--porcelain", "-uall"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
  .split(/\r?\n/).map((line) => line.slice(3).replace(/\\/g, "/")).filter(Boolean));

const results = [];
for (const sheet of sheets) {
  const relative = sheet.fileLabel
    ? `${sheet.folder}/${sheet.fileLabel}`
    : sheetRelative(sheet, "pdf").replace(/\.pdf$/, "");
  const pdfPath = path.join(WORKFLOW_EXPORT_DIR, `${relative}.pdf`);
  const pngPath = path.join(WORKFLOW_EXPORT_DIR, "png", `${relative}.png`);
  const covered = await dependenciesForSheet(
    root,
    inventory,
    { chapter: sheet.chapter, title: sheet.spread ? "Final View" : sheet.title },
    sheet.spread ? { label: sheet.spread.label, ids: sheet.spread.ids } : null,
    selection,
  );
  const pdf = await inspectPdf(pdfPath);
  const png = await inspectPng(pngPath);
  const dependencyReady = covered.coverage === "complete";
  const geometryReady = pdf.ok && png.ok;
  const changed = sourcesChangedSince(covered.dependencies, png.mtimeMs);
  const verdict = !dependencyReady || !geometryReady ? "regenerate" : changed.length ? "selective-regeneration" : "reuse-unreceipted";
  results.push({
    id: `${sheet.folder}/${path.basename(relative)}`,
    chapter: sheet.chapter,
    title: sheet.title,
    route: sheet.route,
    coverage: covered.coverage,
    gaps: covered.gaps,
    dependencyCount: covered.dependencies.length,
    sourcesChangedSinceArchive: changed,
    pdf,
    png,
    verdict,
    reason: verdict === "reuse-unreceipted"
      ? "The file is present at 24:7, its declared sources exist, and those sources have no commit or working-tree change after the archive file. No receipt binds these bytes, so it is an archival copy rather than a current export."
      : verdict === "selective-regeneration"
        ? "A declared source changed after this archive file was written."
        : !dependencyReady
          ? "A declared source is missing or unresolved."
          : "The file is missing or its page size is not the classroom proportion.",
  });
}

let notes = [];
try {
  notes = (await buildDesignersNotesPages(root)).map((page) => ({
    id: page.id,
    title: page.title,
    route: page.route,
    sequence: "designers-notes",
    separateFromWorkflow: true,
    captured: false,
  }));
} catch (error) {
  notes = [{ error: error instanceof Error ? error.message : String(error) }];
}

const compiled = path.join(WORKFLOW_EXPORT_DIR, "compiled", "Living_Morphologies_Complete_Workflow.pdf");
const report = {
  contract: "living-morphologies-academic-sheet-audit-v1",
  generatedAt: new Date().toISOString(),
  archive: WORKFLOW_EXPORT_DIR,
  proportion: "24:7",
  pngTarget: PNG,
  pdfTargetPoints: PDF,
  summary: {
    sheets: results.length,
    reuseUnreceipted: results.filter((item) => item.verdict === "reuse-unreceipted").length,
    selectiveRegeneration: results.filter((item) => item.verdict === "selective-regeneration").length,
    regenerate: results.filter((item) => item.verdict === "regenerate").length,
    designersNotesStates: Array.isArray(notes) ? notes.length : 0,
  },
  compiledWorkflowPdf: {
    path: compiled,
    present: await exists(compiled),
    note: "This is the extra PDF in the archive. It is not one of the sheet captures, and it is not current while member sheets have no receipts.",
  },
  designersNotes: notes,
  sheets: results,
};
await mkdir(path.dirname(outFile), { recursive: true });
await writeFile(outFile, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.summary));
console.log(outFile);

function sourcesChangedSince(dependencies, archiveMs) {
  if (!archiveMs) return dependencies.map((item) => item.path);
  return dependencies.filter((item) => dirty.has(item.path) || (commitDates.get(item.path) ?? 0) > archiveMs).map((item) => item.path);
}

async function inspectPdf(file) {
  try {
    await access(file);
  } catch {
    return { present: false, ok: false };
  }
  const bytes = await readFile(file);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = doc.getPage(0);
  const width = round(page.getWidth());
  const height = round(page.getHeight());
  const raw = bytes.toString("latin1");
  return {
    present: true,
    pages: doc.getPageCount(),
    width,
    height,
    textObjects: (raw.match(/BT/g) ?? []).length,
    imageObjects: (raw.match(/\/Image/g) ?? []).length,
    ok: doc.getPageCount() === 1 && width === PDF.width && height === PDF.height,
  };
}

async function inspectPng(file) {
  try {
    await access(file);
  } catch {
    return { present: false, ok: false };
  }
  const meta = await sharp(file).metadata();
  const info = await stat(file);
  return {
    present: true,
    width: meta.width,
    height: meta.height,
    mtimeMs: info.mtimeMs,
    ok: meta.width === PNG.width && meta.height === PNG.height,
  };
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}
