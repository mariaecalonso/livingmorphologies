/**
 * Discovery check for Designer's Notes.
 * No browser and no sheet capture.
 *
 *   npx --yes tsx scripts/export/verify-designers-notes.mjs
 */
import assert from "node:assert/strict";
import { buildWorkflowPages } from "./registry.mjs";
import { buildDesignersNotesPages } from "./designers-notes-registry.mjs";
import { buildCatalog } from "./system/catalog.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workflow = buildWorkflowPages();
const notes = await buildDesignersNotesPages(root);
assert.equal(notes.filter((page) => page.compile).length, 9);
assert.equal(notes[0].id, "notes-01");
assert.deepEqual(notes.slice(1).map((page) => page.moment), ["01", "02", "03", "04", "05", "06", "07", "08"]);
assert.equal(notes.find((page) => page.moment === "02").comparisonKind, "alternatives-selected");
assert.equal(notes.filter((page) => page.plates.includes("/demo/chapters/system-ca.webp")).length, 1);
const moment02 = notes.find((page) => page.moment === "02");
assert.ok(moment02.plates.includes("/demo/chapters/system-wfc.webp"));
assert.ok(moment02.plates.includes("/demo/chapters/system-stigmergy.webp"));
assert.equal(moment02.plates.length, 3);
assert.equal(new Set(notes.map((page) => page.id)).size, notes.length);

const catalog = await buildCatalog(root);
const workflowPdf = catalog.assets.find((asset) => asset.id === "compiled:workflow-pdf");
const notesPdf = catalog.assets.find((asset) => asset.id === "compiled:designers-notes-pdf");
const workflowDeck = catalog.assets.find((asset) => asset.id === "compiled:workflow-pptx");
assert.ok(workflowPdf && notesPdf && workflowDeck);
assert.equal(notesPdf.members.length, 9);
assert.equal(workflowPdf.members.some((id) => id.includes("Designer's Notes")), false);
assert.equal(workflowDeck.members.some((id) => id.includes("Designer's Notes")), false);
assert.equal(notesPdf.members.some((id) => workflowPdf.members.includes(id)), false);
const noteAssets = catalog.assets.filter((asset) => asset.parameters?.sequence === "designers-notes" && asset.family === "pdf");
assert.equal(noteAssets.length, 9);
assert.ok(noteAssets.every((asset) => asset.producer === "designers-notes-pdfs"));
assert.equal(noteAssets.filter((asset) => asset.parameters.compile).length, 9);
assert.equal(catalog.structure.designersNotes.length, 9);
assert.equal(workflow.length > 0, true);
console.log(`designers notes ${notes.length} captures; workflow compile excludes them`);
