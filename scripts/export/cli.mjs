/**
 * Export system entry.
 *
 *   npx --yes tsx scripts/export/cli.mjs audit
 *   npx --yes tsx scripts/export/cli.mjs selective --id media:08-renders
 *   npx --yes tsx scripts/export/cli.mjs selective --page Rendering
 *   npx --yes tsx scripts/export/cli.mjs incremental
 *   npx --yes tsx scripts/export/cli.mjs regenerate
 *   npx --yes tsx scripts/export/cli.mjs selective --id media:08-renders --execute
 *   npx --yes tsx scripts/export/cli.mjs selective --id <staged asset> --execute --promote
 *   npx --yes tsx scripts/export/cli.mjs snapshot --label <name>
 *   npx --yes tsx scripts/export/cli.mjs registry
 *
 * Planning is the default. --execute stages one selected asset.
 * --allow-bulk is required before more than one sheet or compiled document runs.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWorkflowPages } from "./registry.mjs";
import { buildDesignersNotesPages } from "./designers-notes-registry.mjs";
import { readFinalViewSpreads } from "./system/spreads.mjs";
import { runMode } from "./system/modes.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const [mode = "help", ...rest] = process.argv.slice(2);
const options = parse(rest);

if (mode === "help") {
  console.log("Export modes: audit, selective, incremental, regenerate, snapshot, registry");
  console.log("Options: --id <id>  --page <title>  --family <pdf|png|gif|mp4|image-sequence>  --label <snapshot>  --execute  --promote  --allow-bulk");
  console.log("Without --execute, selective, incremental, and regenerate only plan. --write is the same flag as --execute.");
  process.exit(0);
}

if (mode === "registry") {
  const spreads = await readFinalViewSpreads(root);
  for (const page of buildWorkflowPages()) {
    console.log(`${page.folder} / ${String(page.fileOrder).padStart(2, "0")} ${page.title}`);
    if (page.id === "vertical" && page.title === "Final View") {
      if (!spreads.ok) console.log(`  spreads uncertain: ${spreads.reason}`);
      for (const [index, spread] of spreads.spreads.entries()) {
        console.log(`  ${String(page.fileOrder).padStart(2, "0")}${String.fromCharCode(97 + index)} ${page.title} — ${spread.label}`);
      }
    }
  }
  console.log("Designer's Notes");
  for (const page of await buildDesignersNotesPages(root)) {
    console.log(`${page.folder} / ${String(page.fileOrder).padStart(2, "0")} ${page.title}`);
  }
  process.exit(0);
}

const result = await runMode(root, mode, options);
if (result.execution) {
  console.log(JSON.stringify({
    mode: result.mode,
    execution: result.execution,
    stage: result.stage ?? null,
    count: result.count ?? null,
    regenerate: result.regenerate?.length ?? null,
    reuse: result.reuse?.length ?? null,
    reason: result.reason ?? null,
    failures: result.failures?.length ?? null,
    results: (result.results ?? []).map((item) => ({ id: item.id, action: item.action, reason: item.reason })),
  }, null, 2));
} else if (result.summary) {
  console.log(JSON.stringify({
    mode: result.mode ?? mode,
    summary: result.summary,
    baseline: result.baseline ?? null,
    spreads: result.structure?.finalViewSpreads ?? null,
    spreadDiscovery: result.structure?.finalViewSpreadDiscovery ?? null,
  }, null, 2));
  if (result.unsupported) {
    console.log(`unsupported ${result.unsupported.length}`);
    for (const item of result.unsupported) console.log(`${item.mediaId ?? item.id}  ${item.kind}  ${item.exportMethod ?? ""}  ${item.reason}`);
  }
  if (result.producers) {
    console.log("producers");
    for (const producer of result.producers) console.log(`${producer.status.padEnd(12)} ${producer.id}  ${producer.covers}`);
  }
} else {
  console.log(JSON.stringify({ mode: result.mode, directory: result.directory ?? null, summary: result.summary ?? null }, null, 2));
}

function parse(args) {
  const options = { execute: false, allowBulk: false, promote: false };
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === "--execute" || token === "--write") options.execute = true;
    else if (token === "--promote") options.promote = true;
    else if (token === "--allow-bulk") options.allowBulk = true;
    else if (token === "--dry-run") options.execute = false;
    else if (token === "--id") options.id = args[++index];
    else if (token === "--page") options.page = args[++index];
    else if (token === "--family") options.family = args[++index];
    else if (token === "--label") options.label = args[++index];
    else throw new Error(`Unknown option ${token}`);
  }
  return options;
}
