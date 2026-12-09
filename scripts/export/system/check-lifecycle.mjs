/**
 * Fixture for regeneration and the incremental lifecycle.
 * It does not modify research files, the sealed evidence, or the finished archives.
 *
 *   npx --yes tsx scripts/export/system/check-lifecycle.mjs
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { hashFile } from "./fingerprint.mjs";
import { judgeAsset, emptyLedger } from "./ledger.mjs";
import { promoteVerified } from "./stage.mjs";
import { compilePptx } from "./compile-pptx.mjs";

const root = path.join(os.tmpdir(), `lm-lifecycle-${Date.now()}`);
await mkdir(path.join(root, "sources"), { recursive: true });
const kinds = [
  ["media:wf-film-research", "embed-gif", "research.gif", "gif-research-v1"],
  ["media:wf-film-generative", "embed-gif", "generative.gif", "gif-generative-v1"],
  ["media:06-placement", "mp4-final-hold", "placement.mp4", "mp4-placement-v1"],
  ["media:08-renders", "image-sequence", "render-a.png", "png-render-v1"],
];
const unchanged = ["media:unchanged", "embed-gif", "unchanged.gif", "gif-unchanged"];
const files = {};
for (const [id, , name, bytes] of [...kinds, unchanged]) {
  const file = path.join(root, "sources", name);
  await writeFile(file, bytes);
  files[id] = file;
}

await mkdir(path.join(root, "artifacts"), { recursive: true });
function asset(id, producer, hash, source) {
  return {
    id,
    support: "verified",
    coverage: "complete",
    parameters: { producer, embed: "original-bytes" },
    dependencies: [{ path: source, role: "media", sha256: hash }],
    reason: "",
  };
}
const live = async (file) => [{ path: file, role: "media", sha256: await hashFile(path.join(root, file)), missing: false }];
const evidence = async (receipt) => {
  try {
    return { present: true, sha256: await hashFile(path.join(root, receipt.artifact)) };
  } catch (error) {
    if (error?.code === "ENOENT") return { present: false, sha256: null };
    throw error;
  }
};
let ledger = emptyLedger();
for (const [id, producer, name, bytes] of [...kinds, unchanged]) {
  const relative = `sources/${name}`;
  const artifact = `artifacts/${name}`;
  await writeFile(path.join(root, artifact), `artifact-${bytes}`);
  const artifactSha256 = await hashFile(path.join(root, artifact));
  ledger.receipts[id] = {
    id,
    artifact,
    artifactSha256,
    parameters: { producer, embed: "original-bytes" },
    dependencies: [{ path: relative, sha256: await hashFile(files[id]) }],
    verification: { status: "verified" },
  };
  const judged = judgeAsset(asset(id, producer, ledger.receipts[id].dependencies[0].sha256, relative), ledger.receipts[id], await live(relative), await evidence(ledger.receipts[id]));
  assert(judged.status === "current" && judged.reuse, `${id} starts current`);
}

const changed = [];
for (const [id, producer, name] of kinds) {
  const relative = `sources/${name}`;
  await writeFile(files[id], `${name}-v2`);
  const judged = judgeAsset(asset(id, producer, await hashFile(files[id]), relative), ledger.receipts[id], await live(relative), await evidence(ledger.receipts[id]));
  assert(judged.status === "outdated", `${producer} becomes outdated when its fixture source changes`);
  changed.push({ id, producer, relative, hash: await hashFile(files[id]) });
}
const still = judgeAsset(
  asset(unchanged[0], unchanged[1], await hashFile(files[unchanged[0]]), `sources/${unchanged[2]}`),
  ledger.receipts[unchanged[0]],
  await live(`sources/${unchanged[2]}`),
  await evidence(ledger.receipts[unchanged[0]]),
);
assert(still.status === "current" && still.reuse, "an unaffected fixture stays reusable");

const stage = path.join(root, "stage");
await mkdir(stage, { recursive: true });
const first = changed[0];
const regenerated = path.join(stage, path.basename(first.relative));
await writeFile(regenerated, await readFile(files[first.id]));
assert(await hashFile(regenerated) === first.hash, "regeneration copies the modified source");
const verification = { status: "pass" };
const receipt = {
  id: first.id,
  parameters: { producer: first.producer, embed: "original-bytes" },
  dependencies: [{ path: first.relative, sha256: first.hash }],
  verification,
};
const promoted = await promoteVerified(root, { stageFile: regenerated, assetId: first.id, verification, receipt, authorized: true, ledger });
ledger = promoted.ledger;
const afterA = judgeAsset(asset(first.id, first.producer, first.hash, first.relative), ledger.receipts[first.id], await live(first.relative), await evidence(ledger.receipts[first.id]));
const afterStill = judgeAsset(
  asset(unchanged[0], unchanged[1], await hashFile(files[unchanged[0]]), `sources/${unchanged[2]}`),
  ledger.receipts[unchanged[0]],
  await live(`sources/${unchanged[2]}`),
  await evidence(ledger.receipts[unchanged[0]]),
);
assert(afterA.status === "current" && afterStill.status === "current" && afterStill.reuse, "the promoted asset is current and the unaffected asset stays reusable");
for (const other of changed.slice(1)) {
  const pending = judgeAsset(asset(other.id, other.producer, other.hash, other.relative), ledger.receipts[other.id], await live(other.relative), await evidence(ledger.receipts[other.id]));
  assert(pending.status === "outdated", `${other.producer} stays outdated until its own regeneration`);
}

const slides = [
  { page: "A", backgroundStatus: "outdated", media: [], background: "a.png" },
  { page: "B", backgroundStatus: "current", media: [], background: "b.png" },
];
let calls = 0;
const refused = await compilePptx({ slides, outputDir: stage, assemble: async () => { calls += 1; } });
assert(!refused.ok && calls === 0, "a compiled document is refused while a member is outdated");
const restored = await compilePptx({
  slides: slides.map((slide) => ({ ...slide, backgroundStatus: "current" })),
  outputDir: stage,
  assemble: async () => { calls += 1; },
});
assert(restored.ok && calls === 2, "the compiled document assembles again after the member is current");
await rm(root, { recursive: true, force: true });
console.log("lifecycle checks passed");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
