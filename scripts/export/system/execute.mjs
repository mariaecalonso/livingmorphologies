/**
 * Execution is opt-in. A plan is the default.
 * Outputs go to a stage. A receipt is written there only after verification.
 * This runner does not replace the finished archive or sealed evidence.
 */
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { hashFile } from "./fingerprint.mjs";
import { sealReceipt } from "./ledger.mjs";
import { runSheetProducer } from "./sheets.mjs";
import { compilePdfs } from "./compile-pdf.mjs";
import { compilePptx, slidesFromAssets } from "./compile-pptx.mjs";
import { assertSafeOutput, createStage, promoteVerified, writeStageReport } from "./stage.mjs";
import { PRODUCERS } from "./producers.mjs";
import { readLedger } from "./ledger.mjs";

const CAPTURE_FAMILIES = new Set(["pdf", "png"]);

export async function executePlan(root, report, planned, options = {}, runners = {}) {
  const assets = report.assets.filter((asset) => plannedAssets(planned, asset));
  const captures = assets.filter((asset) => CAPTURE_FAMILIES.has(asset.family) && !asset.reuse);
  const compiles = assets.filter((asset) => asset.family === "compiled-pdf" || asset.family === "compiled-pptx");
  const runnable = captures.length + compiles.length;
  if (runnable > 1 && !options.allowBulk) {
    const refused = {
      ...planned,
      execution: "refused",
      reason: "More than one sheet or compiled document was selected. Pass one --id or --page. Bulk archive generation stays off.",
      stage: null,
      results: [],
      failures: [],
    };
    return refused;
  }

  const stage = await createStage(root, options.stageLabel || `${planned.mode}-${Date.now()}`);
  const ledger = options.promote ? await readLedger(root) : null;
  const results = [];
  for (const asset of assets) {
    const result = await runOne(root, report, asset, stage, options, runners);
    if (options.promote && result.verification?.status === "pass" && result.receiptBody) {
      try {
        const promoted = await promoteVerified(root, {
          stageFile: result.artifact,
          assetId: asset.id,
          verification: result.verification,
          receipt: result.receiptBody,
          authorized: true,
          ledger: ledger ?? { contract: "living-morphologies-export-ledger-v1", knownIds: [], receipts: {} },
        });
        if (ledger) Object.assign(ledger, promoted.ledger);
        result.action = "promoted";
        result.artifact = promoted.destination;
        result.receipt = "ledger";
      } catch (error) {
        result.action = "failed";
        result.reason = error instanceof Error ? error.message : String(error);
        result.receipt = null;
      }
    }
    results.push(result);
  }
  const failures = results.filter((item) => item.action === "failed" || item.action === "refused");
  const execution = failures.length && results.every((item) => item.action === "refused")
    ? "refused"
    : failures.some((item) => item.action === "failed")
      ? "failed"
      : "staged";
  const reportBody = {
    contract: "living-morphologies-export-execution-v1",
    generatedAt: new Date().toISOString(),
    mode: planned.mode,
    execution,
    stage,
    promoted: false,
    results,
    failures,
  };
  await writeStageReport(stage, reportBody);
  return { ...planned, ...reportBody, refusedWrite: null };
}

function plannedAssets(planned, asset) {
  const ids = new Set([...(planned.reuse ?? []), ...(planned.regenerate ?? []), ...(planned.unsupported ?? []).map((item) => item.id)]);
  if (planned.mode === "selective") return ids.has(asset.id) || (planned.reuse ?? []).includes(asset.id) || (planned.regenerate ?? []).includes(asset.id);
  return ids.has(asset.id);
}

async function runOne(root, report, asset, stage, options, runners) {
  if (asset.status === "unsupported") {
    return { id: asset.id, action: "refused", reason: asset.reason, receipt: null };
  }
  if (asset.reuse && asset.support === "verified") {
    return reuseVerified(root, asset);
  }
  if (asset.support === "bound") {
    return {
      id: asset.id,
      action: "ready",
      producer: asset.producer,
      parameters: asset.parameters,
      reason: asset.reason,
      receipt: null,
    };
  }
  if (asset.family === "compiled-pptx") {
    return compileDeck(root, report, asset, stage, runners.assemble);
  }
  if (asset.family === "compiled-pdf") {
    return compileCurrent(root, report, asset, stage);
  }
  if (CAPTURE_FAMILIES.has(asset.family)) {
    return captureSheet(root, asset, stage, runners.sheet ?? runSheetProducer);
  }
  const producer = asset.producer || asset.availableProducer;
  if (producer === "retrieve-original") {
    return retrieveOriginal(root, asset, stage);
  }
  if (PRODUCERS[producer]) {
    return {
      id: asset.id,
      action: "refused",
      reason: `Shared producer ${producer} is ${PRODUCERS[producer].status}. It is not bound to this page, so this record was not recorded.`,
      receipt: null,
    };
  }
  return { id: asset.id, action: "failed", reason: "No producer is connected for this asset.", receipt: null };
}

async function reuseVerified(root, asset) {
  const artifact = path.join(root, asset.artifact);
  try {
    const sha256 = await hashFile(artifact);
    return {
      id: asset.id,
      action: "reused",
      artifact: asset.artifact,
      sha256,
      verification: asset.verification,
      receipt: "existing",
      reason: "The sealed artifact is current. It was not rewritten.",
    };
  } catch (error) {
    return {
      id: asset.id,
      action: "failed",
      reason: `The sealed artifact could not be read: ${error instanceof Error ? error.message : String(error)}`,
      receipt: null,
    };
  }
}

async function compileDeck(root, report, asset, stage, assemble) {
  const members = report.assets.filter((item) => asset.members?.includes(item.id));
  const slides = slidesFromAssets(members);
  const compiled = await compilePptx({
    slides,
    outputDir: stage,
    assemble: assemble ?? (async (request) => {
      const { assembleDeck } = await import("../targets/presentation-package.mjs");
      return assembleDeck(request);
    }),
  });
  if (!compiled.ok) {
    return { id: asset.id, action: "failed", verification: { status: "fail" }, receipt: null, reason: compiled.reason };
  }
  const receipt = await provisional(asset, compiled.written[0], { status: "pass", slides: compiled.written.length });
  await writeFile(path.join(stage, "receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
  return { id: asset.id, action: "staged", artifact: compiled.written[0], verification: receipt.verification, receipt: "provisional", receiptBody: receipt, reason: compiled.reason };
}

async function compileCurrent(root, report, asset, stage) {
  const members = report.assets.filter((item) => assetMembers(report, asset).includes(item.id));
  const blocking = members.filter((item) => item.status !== "current");
  if (blocking.length) {
    return {
      id: asset.id,
      action: "failed",
      verification: { status: "fail" },
      receipt: null,
      reason: `${blocking.length} member PDFs are not current. No compiled file was written.`,
    };
  }
  const output = assertSafeOutput(root, path.join(stage, "workflow.pdf"));
  const inputs = members.map((item) => ({ title: item.page ?? item.id, file: path.join(root, item.artifact) }));
  try {
    const compiled = await compilePdfs({ inputs, output, bookmarks: inputs.map((item, index) => ({ title: item.title, page: index })) });
    const receipt = await provisional(asset, output, { status: "pass", pages: compiled.pages.length, bookmarks: compiled.bookmarks });
    await writeFile(path.join(stage, "receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
    return { id: asset.id, action: "staged", artifact: output, verification: receipt.verification, receipt: "provisional", receiptBody: receipt, reason: "The compiled PDF is staged. It has not replaced a current export." };
  } catch (error) {
    return { id: asset.id, action: "failed", receipt: null, reason: error instanceof Error ? error.message : String(error) };
  }
}

function assetMembers(report, asset) {
  return report.assets.find((item) => item.id === asset.id)?.members
    ?? report.structure?.compiledMembers?.[asset.id]
    ?? [];
}

async function captureSheet(root, asset, stage, sheet) {
  const spreadLabel = asset.parameters?.spread ?? null;
  try {
    const run = await sheet({
      root,
      family: asset.family,
      title: asset.page,
      spreadLabel,
      stageDir: stage,
      producer: asset.producer,
      notesId: asset.parameters?.notesId ?? null,
    });
    const verification = await verifyStagedSheet(stage, asset);
    if (verification.status !== "pass") {
      return { id: asset.id, action: "failed", verification, receipt: null, reason: verification.notes.join(" "), producer: run.script };
    }
    const receipt = await provisional(asset, verification.file, verification);
    await writeFile(path.join(stage, `${asset.id.replace(/[<>:"/\\|?*]/g, "-")}.receipt.json`), `${JSON.stringify(receipt, null, 2)}\n`);
    return { id: asset.id, action: "staged", artifact: verification.file, verification, receipt: "provisional", receiptBody: receipt, reason: "The sheet is staged and verified. It has not replaced a current export." };
  } catch (error) {
    return { id: asset.id, action: "failed", receipt: null, reason: error instanceof Error ? error.message : String(error) };
  }
}

async function verifyStagedSheet(stage, asset) {
  const notes = [];
  const files = await walk(stage);
  const expected = asset.family === "pdf" ? ".pdf" : ".png";
  const produced = files.filter((file) => file.endsWith(expected) && !file.endsWith(".receipt.json"));
  if (produced.length !== 1) notes.push(`Expected one ${asset.family} in the stage and found ${produced.length}.`);
  return { status: notes.length ? "fail" : "pass", file: produced[0] ?? null, notes };
}

async function walk(dir) {
  const { readdir } = await import("node:fs/promises");
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else files.push(full);
  }
  return files;
}

export async function retrieveOriginal(root, asset, stageDir) {
  const source = singleMediaFile(asset);
  if (!source) {
    return { id: asset.id, action: "failed", receipt: null, reason: "The source is not one media file, so original-file retrieval does not cover it." };
  }
  const from = path.join(root, source);
  const destination = assertSafeOutput(root, path.join(stageDir, path.basename(source)));
  try {
    const before = await hashFile(from);
    await copyFile(from, destination);
    const after = await hashFile(destination);
    if (before !== after) {
      return { id: asset.id, action: "failed", receipt: null, reason: "The staged file does not match the source hash." };
    }
    const receipt = await provisional(asset, destination, { status: "pass", sha256: after, embed: "original-bytes" });
    await writeFile(`${destination}.receipt.json`, `${JSON.stringify(receipt, null, 2)}\n`);
    return { id: asset.id, action: "staged", artifact: destination, sha256: after, verification: receipt.verification, receipt: "provisional", receiptBody: receipt, reason: "The original file was copied. It was not recompressed." };
  } catch (error) {
    return { id: asset.id, action: "failed", receipt: null, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function singleMediaFile(asset) {
  const source = asset.source ?? asset.dependencies?.find((item) => item.role === "media" && !String(item.path).startsWith("derived:"))?.path;
  if (typeof source === "string" && /^(public|components|lib|app|data)\/\S+\.(gif|mp4|webm|png)$/.test(source)) return source;
  return null;
}

async function provisional(asset, artifact, verification) {
  const artifactSha256 = verification?.sha256 ?? await hashFile(artifact);
  const receipt = sealReceipt({ ...asset, artifact, manifest: null, quality: asset.quality ?? null }, asset.dependencies ?? [], artifactSha256);
  return { ...receipt, sealed: false, provisional: true, promoted: false, verification };
}

export async function readExecution(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

export { promoteVerified };
