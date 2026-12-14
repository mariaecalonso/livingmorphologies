/**
 * Preliminary academic folder outside the repository. Copies text only.
 *   npx --yes tsx scripts/academic/stage-package.mjs
 */
import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { academicPackageRoot } from "./local-paths.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const pkg = academicPackageRoot();
const dirs = [
  "01_text", "02_site", "03_images", "04_movies", "05_outputs/models", "05_outputs/drawings", "05_outputs/data",
  "06_process/agent_instructions", "06_process/phase_reports", "07_versions", "08_source",
];
for (const dir of dirs) await mkdir(path.join(pkg, dir), { recursive: true });

await writeFile(path.join(pkg, "project.json"), `${JSON.stringify({
  title: "Living Morphologies",
  course: "Design 7",
  year: 2026,
  deadline: "2026-12-18",
  authors: "The student names have not been supplied. This folder name is preliminary.",
  proportion: "24:7",
  videoProfile: "3840x1120 at 30 fps",
  systems: ["Research Export System", "Academic Packaging System"],
}, null, 2)}\n`);

await writeFile(path.join(pkg, "README.md"), `# Living Morphologies — preliminary academic package

This folder is a staging copy outside the repository. Originals stay where they are.

The folder name is not the submission name. Author surnames have not been confirmed.

The design statement, the AI-use statement, and the reasoning inside each decision moment are still for the students to write. The provisional website essays are not those statements.

A static copy of pages is not a locally executable Lab. That claim is not made here.
`);

await writeFile(path.join(pkg, "01_text", "statement.md"), `# Design statement

This file is reserved for the student-authored statement of at least 300 words.

The provisional website essay is not this statement.
`);
await writeFile(path.join(pkg, "01_text", "ai_use.md"), `# AI use

This file is reserved for the student-authored AI-use statement of at least 150 words.

The provisional website essay is not this statement.
`);
await writeFile(path.join(pkg, "06_process", "decision_moments.md"), `# Decision moments

Eight candidate moments are prepared in the project and remain unapproved.

Each moment still needs the students' own reasoning. The academic package keeps them separate from the Workflow sequence: one statement state and one state per decision, nine capture states in all.
`);

const rules = path.join(root, ".cursor", "rules");
for (const name of await readdir(rules)) {
  if (name.endsWith(".mdc")) await cp(path.join(rules, name), path.join(pkg, "06_process", "agent_instructions", name));
}
const skills = path.join(root, ".cursor", "skills");
await copySkills(skills, path.join(pkg, "06_process", "agent_instructions", "skills"));

const reports = [
  "docs/demo-workflow-chapters-01-03-audit.md",
  "docs/DEPLOYMENT_READINESS_AUDIT.md",
  "docs/skill2-calibration-report.md",
];
for (const relative of reports) {
  await cp(path.join(root, relative), path.join(pkg, "06_process", "phase_reports", path.basename(relative)));
}

const commit = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const log = execFileSync("git", ["-C", root, "log", "--date=short", "--pretty=format:%h %ad %s", "-n", "40"], { encoding: "utf8" });
await writeFile(path.join(pkg, "07_versions", "README.md"), `# Historical versions

No git tags exist, so Assignment 1–4 and the midterm are not named commits. These are the forty most recent commits on the current branch. Rebuilding them is not part of this staging pass. Old Vercel deployments are often removed, so a date search is the recovery route, not a stored URL.

Current HEAD: \`${commit}\`

\`\`\`
${log}
\`\`\`
`);

const tree = execFileSync("git", ["-C", root, "ls-tree", "-r", "-l", commit], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const bulk = /\.(zip|7z|rar|tar|tgz|gz|bz2|xz|dmg|iso|bin|obj|stl|glb|gltf|fbx|3dm|ply|usdz|e57|las|gif|mp4|mov|webm|avi|mkv|wav|mp3|psd|ai|tif|tiff|exr|hdr|pdf)$/i;
let tracked = 0;
let kept = 0;
let excludedBytes = 0;
let keptBytes = 0;
const groups = new Map();
for (const line of tree.split(/\r?\n/)) {
  if (!line) continue;
  const tab = line.indexOf("\t");
  if (tab < 0) continue;
  const file = line.slice(tab + 1);
  const size = Number(line.slice(0, tab).trim().split(/\s+/).at(-1)) || 0;
  tracked += 1;
  const omit = size > 10_000_000 || bulk.test(file);
  if (omit) {
    excludedBytes += size;
    const folder = file.split("/")[0];
    const current = groups.get(folder) ?? { files: 0, bytes: 0 };
    current.files += 1;
    current.bytes += size;
    groups.set(folder, current);
  } else {
    kept += 1;
    keptBytes += size;
  }
}
const rows = [...groups.entries()].sort((a, b) => b[1].bytes - a[1].bytes)
  .map(([folder, value]) => `| ${folder} | ${value.files} | ${(value.bytes / 1e9).toFixed(2)} GB |`).join("\n");
await writeFile(path.join(pkg, "08_source", "EXCLUSION_AUDIT.md"), `# Source archive exclusions

This is an estimate of \`git archive\` at \`${commit}\` using the professor's rules: bulk media and geometry extensions, and any file over 10 MB. \`source.zip\` has not been built.

| | |
| --- | ---: |
| Tracked files | ${tracked} |
| Files a source zip would keep | ${kept} |
| Kept size | ${(keptBytes / 1e6).toFixed(0)} MB |
| Omitted size | ${(excludedBytes / 1e9).toFixed(2)} GB |

Omitted files by top folder:

| Folder | Files | Size |
| --- | ---: | ---: |
${rows}

Essential omitted geometry, media, and research datasets would be restored from \`03_images\`, \`04_movies\`, and \`05_outputs\` in the finished package, or from GitHub at the submission commit. Uncommitted Designer's Notes content is not in this commit, so it would be absent from a zip of HEAD until it is committed. This pass does not commit it.

A source zip plus a static page copy does not run the Lab, the growth crawl, or PowerPoint. Offline execution has not been tested.
`);

await writeFile(path.join(pkg, "05_outputs", "README.md"), `# Outputs

Original models, drawings, and datasets stay in the repository. This folder will receive copies when collection is authorized. Nothing was regenerated.

Likely sources, still in the project:

- Drawings: the Drawing Lab output and \`exports\` drawing artifacts already on disk.
- Models: Cluster Integration, Architectural Interpretation, and Enclosure meshes under \`data/\`.
- Datasets: \`data/skill3\`, \`data/skill5\`, and \`data/experiments\`.

The finished Workflow PDFs and PNGs remain in \`Documents\\\\Living Morphologies\\\\Workflow\`. The sheet audit in \`02_site\` says which of those copies can be reused.
`);

await writeFile(path.join(pkg, "03_images", "README.md"), `# Candidate individual images

Individual images for the five-to-thirty image requirement have not been selected or upscaled. Workflow sheets are 7680 × 2240 and stay in the website documentation folder once copied. They are not cropped into this folder in this pass.
`);

await writeFile(path.join(pkg, "04_movies", "README.md"), `# Movies

The twelve PowerPoint animation blockers do not block a continuous browser recording. The academic walkthrough is recorded in the browser at 3840 × 1120, 30 frames per second.

3840 × 1120 preserves 24:7 and is 1120 pixels tall. Conventional 1080p is 1920 × 1080. This profile is not 1080p and it does not add black bars.

A short probe may be written here. The complete website walkthrough is not recorded in this pass. Authored durations and geometry readiness govern the later edit. A six-second dwell is not the timing rule.
`);

console.log(pkg);

async function copySkills(from, to) {
  let entries = [];
  try { entries = await readdir(from, { withFileTypes: true }); } catch { return; }
  await mkdir(to, { recursive: true });
  for (const entry of entries) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) await copySkills(source, target);
    else if (entry.name === "SKILL.md") await cp(source, target);
  }
  const info = await stat(to);
  if (!info.isDirectory()) return;
}
