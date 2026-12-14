/**
 * Process folder records. Student reasoning is not written.
 * Chat files are imported from a folder the team exports by hand.
 */
import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { reviewTree } from "../shared/privacy.mjs";
import { d7SkillRoot } from "./local-paths.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const skill = d7SkillRoot();

export async function collectProcess(packageRoot, { chatImport = null } = {}) {
  const processDir = path.join(packageRoot, "06_process");
  await mkdir(path.join(processDir, "agent_instructions"), { recursive: true });
  await mkdir(path.join(processDir, "phase_reports"), { recursive: true });
  await mkdir(path.join(processDir, "chat"), { recursive: true });
  await copyText(path.join(root, ".cursor", "rules"), path.join(processDir, "agent_instructions", "rules"), ".mdc");
  await copyText(path.join(root, ".cursor", "skills"), path.join(processDir, "agent_instructions", "skills"), "SKILL.md");
  for (const name of ["demo-workflow-chapters-01-03-audit.md", "DEPLOYMENT_READINESS_AUDIT.md", "skill2-calibration-report.md"]) {
    await cp(path.join(root, "docs", name), path.join(processDir, "phase_reports", name));
  }
  execFileSync("node", [
    path.join(skill, "scripts", "git-timeline.mjs"),
    "--repo", root,
    "--out", processDir,
  ], { stdio: "inherit" });
  if (chatImport) {
    await mkdir(path.join(processDir, "chat", "imported"), { recursive: true });
    for (const name of await readdir(chatImport)) {
      const source = path.join(chatImport, name);
      await cp(source, path.join(processDir, "chat", "imported", name));
    }
  } else {
    await writeFile(path.join(processDir, "chat", "NOT_AVAILABLE.md"), "Local Claude Code and Codex logs were not imported in this infrastructure run. Cursor and ChatGPT conversations have to be exported by each teammate and placed in this folder. Cloud agent transcripts are not on this computer automatically.\n");
  }
  const review = await reviewTree(path.join(processDir, "chat"));
  const candidates = await decisionCandidates();
  await writeFile(path.join(processDir, "decision_candidates.json"), `${JSON.stringify(candidates, null, 2)}\n`);
  return { review, candidates: candidates.length };
}

async function decisionCandidates() {
  const notes = JSON.parse(await readFile(path.join(root, "content/designers-notes/notes.source.json"), "utf8"));
  return (notes.decisions ?? []).map((item) => ({
    id: item.id,
    title: item.title,
    status: item.status,
    approved: item.approved,
    phase: item.phase ?? null,
    studentReason: null,
    provisionalWebsiteTextUsed: false,
  }));
}

async function copyText(from, to, match) {
  let entries = [];
  try { entries = await readdir(from, { withFileTypes: true }); } catch { return; }
  await mkdir(to, { recursive: true });
  for (const entry of entries) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) await copyText(source, target, match);
    else if (entry.name === match || entry.name.endsWith(match)) await cp(source, target);
  }
}
