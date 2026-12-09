/**
 * Fixture checks for binding, deck refusal, and promotion.
 * These do not capture a workflow page and do not assemble a deck in PowerPoint.
 *
 *   npx --yes tsx scripts/export/system/check-connect.mjs
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { bindMedia } from "./bind-media.mjs";
import { compilePptx } from "./compile-pptx.mjs";
import { dependenciesForSheet } from "./sheet-dependencies.mjs";
import { assertSafeOutput, promoteVerified } from "./stage.mjs";
import { emptyLedger } from "./ledger.mjs";
import { readFinalViewSpreads } from "./spreads.mjs";

const project = process.cwd();
const inventory = JSON.parse(await readFile(path.join(project, "exports/assets/inventory.json"), "utf8"));
const items = inventory.presentationMedia.items.filter((item) => !["wf-film-research", "wf-film-generative", "06-placement", "08-renders"].includes(item.id));
assert(items.length === 27, "the unbound presentation records are the remaining 27");
const bound = items.map((item) => ({ id: item.id, ...bindMedia(item) }));
assert(bound.every((item) => item.producer), "each record names a shared producer");
const parameters = items.find((item) => item.id === "02-parameters");
const parametersBinding = bindMedia(parameters);
assert(parametersBinding.producer === "record-canvas", "parameters mapping uses the canvas recorder");
assert(parametersBinding.parameters.hold === "loop", "the hold is the authored inventory hold");
const component = await readFile(path.join(project, "components/demo-workflow/simulation-logic.tsx"), "utf8");
assert(component.includes("paintParameters"), "the workflow component still owns the parameters drawing");
assert(parametersBinding.parameters.verificationScope === "producer-binding", "binding is not a workflow recording");

const selection = JSON.parse(await readFile(path.join(project, "data/skill3/final-selection.json"), "utf8"));
const spreads = await readFinalViewSpreads(project);
const lobby = spreads.spreads[0];
const covered = await dependenciesForSheet(project, inventory, {
  chapter: "03 Vertical Propagation",
  title: `Final View — ${lobby.label}`,
}, { label: lobby.label, ids: lobby.ids }, selection);
const geometry = covered.dependencies.filter((item) => item.role === "geometry");
assert(covered.coverage === "complete" && geometry.length === 5, "the discovered spread fingerprints its five mounted meshes");

let calls = 0;
const refused = await compilePptx({
  slides: [{ page: "Client", backgroundStatus: "uncertain", media: [], background: "missing.png" }],
  outputDir: os.tmpdir(),
  assemble: async () => { calls += 1; },
});
assert(!refused.ok && calls === 0, "an unverified slide does not call the assembler");
const ordered = [];
const accepted = await compilePptx({
  slides: [
    { page: "One", backgroundStatus: "current", background: "one.png", media: [{ status: "current" }] },
    { page: "Two", backgroundStatus: "current", background: "two.png", media: [] },
  ],
  outputDir: os.tmpdir(),
  assemble: async (request) => { ordered.push(request.background); },
});
assert(accepted.ok && ordered.join() === "one.png,two.png", "current slides are assembled in order");

const root = path.join(os.tmpdir(), `lm-promote-${Date.now()}`);
await mkdir(root, { recursive: true });
const stage = path.join(root, "stage.bin");
await writeFile(stage, "verified-bytes");
const acceptedFile = path.join(root, "exports", "current", "artifacts", "media-example", "stage.bin");
await mkdir(path.dirname(acceptedFile), { recursive: true });
await writeFile(acceptedFile, "accepted");
let blocked = false;
try {
  await promoteVerified(root, { stageFile: stage, assetId: "media:example", verification: { status: "fail" }, receipt: { id: "media:example" }, authorized: true, ledger: emptyLedger() });
} catch { blocked = true; }
assert(blocked && (await readFile(acceptedFile, "utf8")) === "accepted", "a failed export leaves the accepted file");
let unauthorized = false;
try {
  await promoteVerified(root, { stageFile: stage, assetId: "media:other", verification: { status: "pass" }, receipt: { id: "media:other" }, authorized: false, ledger: emptyLedger() });
} catch { unauthorized = true; }
assert(unauthorized, "promotion requires authorization");
const ledger = emptyLedger();
const promoted = await promoteVerified(root, {
  stageFile: stage,
  assetId: "media:other",
  verification: { status: "pass" },
  receipt: { id: "media:other", parameters: { hold: "loop" }, dependencies: [] },
  authorized: true,
  ledger,
});
assert(promoted.destination.startsWith("exports/current/artifacts/"), "the current slot receives the verified file");
assert((await readFile(path.join(root, promoted.destination))).toString() === "verified-bytes", "the promoted bytes match the stage");
const stored = JSON.parse(await readFile(path.join(root, "exports/current/ledger.json"), "utf8"));
assert(stored.receipts["media:other"].artifact === promoted.destination, "the ledger changes after the copy");
let sealed = false;
try { assertSafeOutput(project, path.join(project, "exports", "verify", "example.pptx")); } catch { sealed = true; }
assert(sealed, "sealed evidence is not a promotion destination");
await rm(root, { recursive: true, force: true });
console.log("connection checks passed");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
