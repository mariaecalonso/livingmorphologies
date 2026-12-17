/**
 * Isolated checks for export validity. They use fixture records, not the archives.
 *
 *   npx --yes tsx scripts/export/system/check-ledger.mjs
 */
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { judgeAsset } from "./ledger.mjs";
import { snapshot } from "./modes.mjs";

const live = [
  { path: "source.png", role: "media", sha256: "aaa", missing: false },
];
const asset = {
  id: "media:example",
  support: "verified",
  coverage: "complete",
  parameters: { hold: "loop" },
  reason: "",
};
const present = { present: true, sha256: "a".repeat(64) };
const receipt = {
  artifact: "fixtures/example.bin",
  artifactSha256: present.sha256,
  parameters: { hold: "loop" },
  dependencies: [{ path: "source.png", sha256: "aaa" }],
  verification: { status: "verified" },
};

assert(judgeAsset(asset, receipt, live, present).status === "current", "matching fingerprints stay current");
assert(judgeAsset(asset, receipt, [{ ...live[0], sha256: "bbb" }], present).status === "outdated", "a changed fingerprint is outdated");
assert(judgeAsset(asset, receipt, [{ ...live[0], missing: true, sha256: null }], present).status === "uncertain", "a missing dependency is uncertain");
assert(judgeAsset({ ...asset, coverage: "partial", reason: "incomplete" }, receipt, live, present).status === "uncertain", "partial coverage is not current");
assert(judgeAsset(asset, null, live, present).status === "missing", "a complete asset without a receipt is missing");
assert(judgeAsset(asset, receipt, live, { present: false, sha256: null }).status === "missing", "a missing artifact is not current");
assert(judgeAsset(asset, receipt, live, { present: true, sha256: "b".repeat(64) }).status === "outdated", "a different artifact hash is outdated");
assert(judgeAsset({ ...asset, support: "unsupported", reason: "new type" }, null, live).status === "unsupported", "an unknown type stays visible");
assert(judgeAsset({ ...asset, parameters: { hold: "final-frame-overlay" } }, receipt, live, present).status === "outdated", "a parameter change is outdated");

const root = path.join(os.tmpdir(), `lm-export-snapshot-${Date.now()}`);
await mkdir(path.join(root, "exports", "assets"), { recursive: true });
await mkdir(path.join(root, "content", "designers-notes"), { recursive: true });
await mkdir(path.join(root, "public", "assets", "skill0"), { recursive: true });
await mkdir(path.join(root, "public", "rendering"), { recursive: true });
await mkdir(path.join(root, "components", "demo-workflow"), { recursive: true });
await mkdir(path.join(root, "components", "render"), { recursive: true });
await mkdir(path.join(root, "lib", "demo-workflow"), { recursive: true });
await mkdir(path.join(root, "scripts", "export", "targets"), { recursive: true });
const project = process.cwd();
const { cp } = await import("node:fs/promises");
await cp(path.join(project, "exports", "assets", "inventory.json"), path.join(root, "exports", "assets", "inventory.json"));
await cp(path.join(project, "content", "designers-notes", "notes.source.json"), path.join(root, "content", "designers-notes", "notes.source.json"));
await cp(path.join(project, "lib", "demo-workflow", "chapters.ts"), path.join(root, "lib", "demo-workflow", "chapters.ts"));
await cp(path.join(project, "scripts", "export", "playback.mjs"), path.join(root, "scripts", "export", "playback.mjs"));
await cp(path.join(project, "public", "rendering", "catalogue.json"), path.join(root, "public", "rendering", "catalogue.json"));
await cp(path.join(project, "components", "demo-workflow", "rendering-playback.tsx"), path.join(root, "components", "demo-workflow", "rendering-playback.tsx"));
await cp(path.join(project, "components", "render", "render-lab.tsx"), path.join(root, "components", "render", "render-lab.tsx"));
await cp(path.join(project, "components", "demo-workflow", "overview-films.tsx"), path.join(root, "components", "demo-workflow", "overview-films.tsx"));
await cp(path.join(project, "lib", "demo-workflow", "placement-reconstruction.ts"), path.join(root, "lib", "demo-workflow", "placement-reconstruction.ts"));
await cp(path.join(project, "components", "demo-workflow", "use-placement-reconstruction.ts"), path.join(root, "components", "demo-workflow", "use-placement-reconstruction.ts"));
await cp(path.join(project, "scripts", "export", "targets", "video-quality.mjs"), path.join(root, "scripts", "export", "targets", "video-quality.mjs"));
await cp(path.join(project, "public", "assets", "skill0", "physarum-growth.gif"), path.join(root, "public", "assets", "skill0", "physarum-growth.gif"));
await cp(path.join(project, "public", "assets", "skill0", "void-growth-2.gif"), path.join(root, "public", "assets", "skill0", "void-growth-2.gif"));

const first = await snapshot(root, "baseline");
let refused = false;
try {
  await snapshot(root, "baseline");
} catch (error) {
  refused = error instanceof Error && error.message.includes("not overwritten");
}
assert(refused, "an existing snapshot is kept");
assert(first.directory.endsWith(`${path.sep}baseline`), "the snapshot has its own directory");
await rm(root, { recursive: true, force: true });
console.log("export ledger checks passed");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
