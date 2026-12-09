/**
 * One regular sheet and one discovered Final View spread, PDF and PNG.
 * Output stays in exports/scratch. The finished archive is not written.
 *
 *   npx --yes tsx scripts/export/system/verify-sheets.mjs
 */
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { runSheetProducer } from "./sheets.mjs";
import { createStage, scratchRoot } from "./stage.mjs";
import { readFinalViewSpreads } from "./spreads.mjs";

const root = process.cwd();
const spreads = await readFinalViewSpreads(root);
if (!spreads.ok) throw new Error(spreads.reason);
const spread = spreads.spreads[0];
const jobs = [
  { id: "client-pdf", family: "pdf", title: "Client" },
  { id: "client-png", family: "png", title: "Client" },
  { id: "spread-pdf", family: "pdf", title: "Final View", spreadLabel: spread.label },
  { id: "spread-png", family: "png", title: "Final View", spreadLabel: spread.label },
];
const results = [];
for (const job of jobs) {
  const stage = path.join(scratchRoot(root), job.id);
  await rm(stage, { recursive: true, force: true });
  await createStage(root, job.id);
  const started = Date.now();
  try {
    await runSheetProducer({ root, family: job.family, title: job.title, spreadLabel: job.spreadLabel ?? null, stageDir: stage });
    const files = await walk(stage);
    const produced = files.filter((file) => file.endsWith(job.family === "pdf" ? ".pdf" : ".png"));
    const check = produced.length === 1 ? await measure(produced[0], job.family) : { ok: false, detail: `${produced.length} files` };
    results.push({ id: job.id, spread: job.spreadLabel ?? null, file: produced[0] ?? null, ms: Date.now() - started, ...check });
  } catch (error) {
    results.push({ id: job.id, ok: false, ms: Date.now() - started, detail: error instanceof Error ? error.message : String(error) });
  }
  console.log(JSON.stringify(results.at(-1)));
}
const failed = results.filter((item) => !item.ok);
if (failed.length) process.exitCode = 1;
console.log(JSON.stringify({ verified: results.filter((item) => item.ok).length, failed: failed.length, spread: spread.label }, null, 2));

async function measure(file, family) {
  if (family === "png") {
    const info = await sharp(file).metadata();
    const ok = info.width === 7680 && info.height === 2240;
    return { ok, width: info.width, height: info.height };
  }
  const text = (await readFile(file)).toString("latin1");
  const media = text.match(/\/MediaBox\s*\[\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\]/);
  const width = media ? Number(media[3]) - Number(media[1]) : 0;
  const height = media ? Number(media[4]) - Number(media[2]) : 0;
  const pages = text.match(/\/Type\s*\/Page\b/g)?.length ?? 0;
  const ok = pages === 1 && Math.round(width) === 1440 && Math.round(height) === 420;
  return { ok, pages, width: Math.round(width), height: Math.round(height) };
}

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else files.push(full);
  }
  return files;
}
