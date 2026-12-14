/**
 * PDF and PNG execution calls the existing producers.
 * Their output directory is the stage. The finished archive is not the destination.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { assertSafeOutput } from "./stage.mjs";
import { WORKFLOW_EXPORT_DIR } from "../workflow-dir.mjs";

export function sheetEnvironment(stageDir, { title, spreadLabel, notesId, family }) {
  const env = { ...process.env, WORKFLOW_EXPORT_DIR: stageDir };
  delete env.WORKFLOW_EXPORT_SPREADS;
  delete env.WORKFLOW_EXPORT_SPREAD_ONLY;
  delete env.NOTES_EXPORT_ID;
  delete env.NOTES_EXPORT_FAMILY;
  if (notesId) {
    env.NOTES_EXPORT_ID = notesId;
    env.NOTES_EXPORT_FAMILY = family;
    delete env.WORKFLOW_EXPORT_TITLES;
    return env;
  }
  if (spreadLabel) {
    env.WORKFLOW_EXPORT_TITLES = "Final View";
    env.WORKFLOW_EXPORT_SPREADS = spreadLabel;
    env.WORKFLOW_EXPORT_SPREAD_ONLY = "1";
  } else {
    env.WORKFLOW_EXPORT_TITLES = title;
  }
  return env;
}

export async function runSheetProducer({ root, family, title, spreadLabel, stageDir, producer, notesId, spawnImpl = spawnExportScript }) {
  assertSafeOutput(root, stageDir);
  if (path.resolve(stageDir) === path.resolve(WORKFLOW_EXPORT_DIR)) {
    throw new Error("The sheet producer was pointed at the finished archive.");
  }
  const notes = producer === "designers-notes-pdfs" || producer === "designers-notes-pngs";
  const script = notes
    ? "scripts/export/designers-notes-capture.mjs"
    : family === "png" ? "scripts/export/workflow-pngs.mjs" : "scripts/export/workflow-pdfs.mjs";
  const env = sheetEnvironment(stageDir, { title, spreadLabel, notesId: notes ? notesId : null, family });
  await spawnImpl(script, { cwd: root, env });
  return { script, env: { WORKFLOW_EXPORT_DIR: env.WORKFLOW_EXPORT_DIR, WORKFLOW_EXPORT_TITLES: env.WORKFLOW_EXPORT_TITLES, WORKFLOW_EXPORT_SPREADS: env.WORKFLOW_EXPORT_SPREADS ?? null, WORKFLOW_EXPORT_SPREAD_ONLY: env.WORKFLOW_EXPORT_SPREAD_ONLY ?? null } };
}

export function spawnExportScript(script, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["--yes", "tsx", script], { cwd, env, stdio: "inherit", shell: true });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${script} exited ${code}.`));
    });
  });
}
