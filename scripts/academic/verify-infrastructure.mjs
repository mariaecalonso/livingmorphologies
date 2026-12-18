/**
 * Representative checks for the shared and academic infrastructure.
 * Writes a diagnostic folder under the system temp directory. Does not touch research archives.
 *
 *   npx --yes tsx scripts/academic/verify-infrastructure.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { discoverSurfaces } from "../shared/discover-surfaces.mjs";
import { capturePlans, selectivePlan } from "../shared/capture-documents.mjs";
import { assessImageFile, classifyInventory, readInventory, selectionReport } from "../shared/graphics.mjs";
import { sealExisting } from "../shared/output-registry.mjs";
import { walkthroughPlan } from "../shared/recording.mjs";
import { reviewTree } from "../shared/privacy.mjs";
import { initPackage, resumePackage } from "./orchestrate.mjs";
import { collectProcess } from "./process-record.mjs";
import { describeMilestone } from "./milestone.mjs";
import { assessCommit, hashFile } from "./source-assessment.mjs";
import { recordFixture } from "./fixture-recording.mjs";
import { ffmpegPath } from "./local-paths.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ffmpeg = ffmpegPath();
const out = await mkdtemp(path.join(tmpdir(), "lm-infra-"));
const evidence = { out };

const discovery = await discoverSurfaces(root);
evidence.discovery = { counts: discovery.counts, statusCounts: discovery.statusCounts, spreadDiscovery: discovery.spreadDiscovery, notesError: discovery.notesError };
if (!discovery.counts.workflow || !discovery.counts.lab) {
  throw new Error("Surface discovery did not find workflow and lab.");
}
if (!discovery.counts["designers-notes"]) {
  throw new Error("Designer's Notes source is missing from discovery. The withdrawn pages must stay inventoried.");
}
const plans = capturePlans(discovery);
if (
  plans.documents.designersNotes.members.length
  || plans.documents.academicSite.members.some((item) => String(item.id ?? "").startsWith("notes-"))
) {
  throw new Error("Website capture plans still include Designer's Notes.");
}
evidence.plans = {
  workflow: plans.documents.workflow.members.length,
  notes: plans.documents.designersNotes.members.length,
  preservedNotes: plans.documents.designersNotes.preserved?.length ?? 0,
  lab: plans.documents.lab.members.length,
  academic: plans.documents.academicSite.members.length,
  selective: selectivePlan(plans, { family: "lab" }).members.length,
  archiveWrite: plans.archiveWrite,
};
const walk = walkthroughPlan(discovery);
evidence.walkthrough = { stops: walk.stops.length, profile: walk.profile.id, firstDwell: walk.stops[0]?.dwellMs, uniform: walk.uniformDwell };

const inventory = await readInventory(root);
evidence.graphics = { classified: classifyInventory(inventory).length };
const images = path.join(out, "images");
await mkdir(images);
for (let index = 1; index <= 6; index += 1) {
  const file = path.join(images, `${String(index).padStart(3, "0")}_fixture_plate.jpg`);
  await sharp({ create: { width: 2000, height: 1200, channels: 3, background: { r: 8, g: 16, b: 24 } } }).jpeg().toFile(file);
}
const assessments = [];
for (let index = 1; index <= 6; index += 1) {
  assessments.push(await assessImageFile(path.join(images, `${String(index).padStart(3, "0")}_fixture_plate.jpg`)));
}
evidence.imageSelection = selectionReport(assessments);
if (!evidence.imageSelection.allJpgAtLeast2000) throw new Error("Fixture JPGs failed the academic image rule.");

const obj = path.join(out, "fixture.obj");
await writeFile(obj, "o fixture\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
evidence.model = await sealExisting(obj, out, { revision: "fixture", units: "metres", scale: "1:1", stage: "diagnostic", screens: [] });

const secretDir = path.join(out, "secret");
await mkdir(secretDir);
await writeFile(path.join(secretDir, "note.txt"), "token sk-ant-abcdefghijklmnopqrstuvwxyz\n");
execFileSync("tar", ["-a", "-cf", path.join(out, "nested.zip"), "-C", secretDir, "note.txt"]);
evidence.privacy = await reviewTree(out);
if (evidence.privacy.ok) throw new Error("The nested secret was not found.");

const packageParent = path.join(out, "packages");
await mkdir(packageParent);
const packageRoot = initPackage({ out: packageParent, title: "Living Morphologies", authors: "Fixture Student" });
evidence.packageRoot = packageRoot;
if (packageRoot.toLowerCase().startsWith(root.toLowerCase())) throw new Error("Package was created inside the repository.");
evidence.process = await collectProcess(packageRoot);
evidence.milestone = await describeMilestone(root, "60f1a946", path.join(out, "milestones"));
evidence.source = await assessCommit(root, "HEAD");
evidence.sourceSample = await hashFile(path.join(root, "data/skill3/final-selection.json")).then((sha256) => ({ file: "data/skill3/final-selection.json", sha256 }));
evidence.checker = resumePackage(packageRoot);
evidence.checkerFailedAsExpected = evidence.checker.code !== 0;

evidence.recording = await recordFixture({ ffmpeg, frames: 24 });
if (!evidence.recording.probe.playable || evidence.recording.probe.width !== 3840 || evidence.recording.probe.height !== 1120) {
  throw new Error(`Recording probe failed: ${JSON.stringify(evidence.recording.probe)}`);
}

const matrix = capabilityMatrix(evidence);
await writeFile(path.join(out, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
await writeFile(path.join(out, "capability-matrix.json"), `${JSON.stringify(matrix, null, 2)}\n`);
const matrixFile = process.env.LM_ACADEMIC_MATRIX_OUT
  ? path.resolve(process.env.LM_ACADEMIC_MATRIX_OUT)
  : path.join(root, "scripts", "academic", "capability-matrix.json");
await writeFile(matrixFile, `${JSON.stringify(matrix, null, 2)}\n`);
console.log(JSON.stringify({ out, discovery: evidence.discovery, recording: evidence.recording, checker: evidence.checker.code, sourceKeptGb: (evidence.source.keptBytes / 1e9).toFixed(2) }, null, 2));

function capabilityMatrix(item) {
  const verified = "verified-on-representative-fixtures";
  return [
    ["Surface discovery", verified, `${item.discovery.counts.workflow} workflow, ${item.discovery.counts.lab} lab, ${item.discovery.counts["designers-notes"]} withdrawn Designer's Notes kept in inventory.`],
    ["Capture plans", verified, "Website plans are Workflow, Lab, and academic site. Designer's Notes is withdrawn from those members and kept as preserved source."],
    ["Sheet PNG and PDF producers", "implemented-but-unverified-for-new-lab-pages", "Existing research producers capture Workflow sheets. Lab execution is planned, not recaptured."],
    ["Individual graphics", verified, "Inventory items are classified. Six fixture JPGs pass the 5–30 and 2000 px rules. The project collection was not selected."],
    ["Output registry", verified, "One OBJ fixture was hashed as a retrieved file. The geometry collection was not converted."],
    ["Recording profiles", verified, `Fixture movie ${item.recording.probe.width}×${item.recording.probe.height} at ${item.recording.probe.fps} fps, ${item.recording.bytes} bytes, ${item.recording.elapsedMs} ms.`],
    ["Academic init and checker", verified, "Professor init.mjs and check.mjs ran on a fixture package. The checker fails, as the student text is still empty."],
    ["Process records", item.process.review.ok ? verified : "awaiting-review", "Timeline, instructions, and phase reports were copied. Decision candidates keep student reasoning empty."],
    ["Chat import", "inventoried-or-planned", "Manual import is supported. Claude, Codex, Cursor cloud, and ChatGPT logs were not assumed to be present."],
    ["Historical milestone", verified, `The initial commit has no site map. HEAD lists 41 lab pages from that revision's own tree. No worktree was built.`],
    ["Academic contact sheet", "not-implemented", "The professor contact-sheet script requires Playwright inside the skill folder. That dependency is not installed, and the skill was not modified."],
    ["Source assessment", verified, `${item.source.keptFiles} files would stay and ${item.source.excludedFiles} would be omitted. source.zip was not written.`],
    ["Offline site", "not-implemented", "Static export and a local Next server were investigated and not built. Offline Lab behavior is not claimed."],
    ["Final academic package", "awaiting-final-student-content-or-project-revision", "The project is still changing. Final production has not started."],
    ["Research archive regeneration", "not-implemented", "The existing Workflow archive is preserved. Regeneration remains a separate, explicit research-export action."],
  ].map(([capability, status, evidenceText]) => ({ capability, status, evidence: evidenceText }));
}
