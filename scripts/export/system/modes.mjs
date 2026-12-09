/**
 * Operating modes for the export system.
 * Planning is the default. --execute stages one selected asset.
 * snapshot writes only a new directory under exports/snapshots.
 * Nothing here writes exports/workflow, exports/verify, or an existing snapshot.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildCatalog } from "./catalog.mjs";
import { fingerprintDependencies } from "./fingerprint.mjs";
import { executePlan } from "./execute.mjs";
import {
  auditPath,
  emptyLedger,
  judgeAsset,
  readLedger,
  sealReceipt,
  snapshotRoot,
  writeLedger,
} from "./ledger.mjs";

const PROTECTED = ["exports/workflow", "exports/verify", "exports/snapshots"];

export async function runMode(root, mode, options = {}) {
  if (mode === "snapshot") return snapshot(root, options.label);
  const report = await audit(root);
  if (mode === "audit") return report;
  const planned = mode === "selective" ? select(report, options)
    : mode === "incremental" ? incremental(report)
      : mode === "regenerate" ? regenerate(report)
        : null;
  if (!planned) throw new Error(`Unknown export mode ${mode}.`);
  if (!options.execute) return planned;
  return executePlan(root, report, planned, options);
}

export async function audit(root) {
  const catalog = await buildCatalog(root);
  const ledger = (await readLedger(root)) ?? emptyLedger();
  const previous = new Set(ledger.knownIds ?? []);
  const baseline = previous.size === 0;
  const judged = [];
  const receipts = { ...ledger.receipts };

  for (const asset of catalog.assets) {
    const live = await fingerprintDependencies(root, asset.dependencies ?? []);
    if (asset.support === "verified" && asset.coverage === "complete" && asset.artifact && !receipts[asset.id] && live.every((item) => !item.missing && item.sha256)) {
      receipts[asset.id] = sealReceipt(asset, live);
    }
    const deliverable = receipts[asset.id]?.artifact ? receipts[asset.id] : null;
    const decision = judgeAsset(asset, deliverable, live);
    let status = decision.status;
    if (!baseline && !previous.has(asset.id) && status !== "unsupported") status = "added";
    judged.push({
      id: asset.id,
      family: asset.family,
      chapter: asset.chapter ?? null,
      page: asset.page ?? null,
      mediaId: asset.mediaId ?? null,
      kind: asset.kind ?? asset.family,
      exportMethod: asset.exportMethod ?? null,
      support: asset.support,
      coverage: asset.coverage,
      producer: asset.producer,
      availableProducer: asset.availableProducer ?? null,
      source: asset.source ?? null,
      members: asset.members ?? null,
      status,
      requiresRegeneration: status === "added" ? true : decision.requiresRegeneration,
      reuse: status === "current",
      reason: decision.reason,
      quality: asset.quality ?? null,
      componentReadiness: asset.componentReadiness ?? null,
      playbackVerification: asset.playbackVerification ?? null,
      artifactValidity: asset.artifactValidity ?? (receipts[asset.id]?.artifact ? "receipt" : "no-deliverable"),
      parameters: asset.parameters,
      artifact: deliverable?.artifact ?? null,
      verification: deliverable?.verification ?? null,
    });
  }

  const known = new Set(catalog.assets.map((asset) => asset.id));
  const removed = baseline ? [] : [...previous].filter((id) => !known.has(id)).map((id) => ({
    id,
    status: "removed",
    requiresRegeneration: false,
    reason: "The current catalogue no longer contains this asset. Its file is not deleted automatically.",
  }));

  const compiled = judged.filter((item) => item.family === "compiled-pdf" || item.family === "compiled-pptx");
  for (const item of compiled) {
    if (item.support === "unsupported") continue;
    const asset = catalog.assets.find((entry) => entry.id === item.id);
    const members = judged.filter((entry) => asset.members?.includes(entry.id));
    const blocking = members.filter((entry) => entry.status !== "current");
    if (blocking.length) {
      item.status = "uncertain";
      item.requiresRegeneration = true;
      item.reuse = false;
      item.reason = `${blocking.length} member assets are not current. ${item.reason}`;
    }
  }

  const summary = count(judged, removed);
  summary.bound = judged.filter((item) => item.support === "bound").length;
  const report = {
    contract: "living-morphologies-export-audit-v1",
    generatedAt: new Date().toISOString(),
    mode: "audit",
    sourceOfTruth: "Working-tree content fingerprints. File modification times and Git commits are not used.",
    baseline,
    summary,
    notes: catalog.notes,
    structure: catalog.structure,
    limitations: limitations(),
    producers: catalog.producers,
    unsupported: judged.filter((item) => item.status === "unsupported"),
    uncertain: judged.filter((item) => item.status === "uncertain"),
    requiresRegeneration: judged.filter((item) => item.requiresRegeneration).map((item) => item.id),
    reusable: judged.filter((item) => item.reuse).map((item) => item.id),
    removed,
    assets: judged,
  };

  for (const [id, receipt] of Object.entries(receipts)) {
    if (!receipt?.artifact) delete receipts[id];
  }
  const nextLedger = {
    contract: ledger.contract,
    updatedAt: report.generatedAt,
    knownIds: catalog.assets.map((asset) => asset.id),
    receipts,
  };
  await writeLedger(root, nextLedger);
  await mkdir(path.dirname(auditPath(root)), { recursive: true });
  await writeFile(auditPath(root), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

function select(report, options) {
  const assets = report.assets.filter((asset) => {
    if (options.id && asset.mediaId !== options.id && asset.id !== options.id) return false;
    if (options.page && asset.page !== options.page) return false;
    if (options.family && asset.family !== options.family) return false;
    return true;
  });
  return {
    ...plan(report, assets, "selective"),
  };
}

function incremental(report) {
  const assets = report.assets.filter((asset) => ["outdated", "missing", "added", "uncertain"].includes(asset.status));
  return plan(report, assets, "incremental");
}

function regenerate(report) {
  const assets = report.assets.filter((asset) => asset.status !== "unsupported");
  return plan(report, assets, "regenerate");
}

function plan(report, assets, mode) {
  return {
    contract: "living-morphologies-export-plan-v1",
    generatedAt: new Date().toISOString(),
    mode,
    execution: "not-run",
    reason: "Planning is the default. Pass --execute to stage one selected export. Finished archives and sealed evidence are not destinations.",
    protected: PROTECTED,
    reuse: assets.filter((asset) => asset.reuse).map((asset) => asset.id),
    regenerate: assets.filter((asset) => asset.requiresRegeneration).map((asset) => asset.id),
    unsupported: (mode === "selective" ? assets : report.unsupported).filter((asset) => asset.status === "unsupported").map((asset) => ({
      id: asset.id,
      kind: asset.kind,
      exportMethod: asset.exportMethod,
      reason: asset.reason,
    })),
    removed: report.removed,
    count: assets.length,
  };
}

export async function snapshot(root, label) {
  const report = await audit(root);
  const name = sanitizeLabel(label || report.generatedAt);
  const dest = path.join(snapshotRoot(root), name);
  await mkdir(snapshotRoot(root), { recursive: true });
  try {
    await mkdir(dest, { recursive: false });
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error(`Snapshot ${name} already exists and is not overwritten.`);
    throw error;
  }
  await writeFile(path.join(dest, "audit.json"), `${JSON.stringify(report, null, 2)}\n`);
  const ledger = await readLedger(root);
  await writeFile(path.join(dest, "ledger.json"), `${JSON.stringify(ledger, null, 2)}\n`);
  await writeFile(path.join(dest, "README.txt"), [
    "This snapshot is a copy of the export ledger and audit.",
    "It is not a media archive.",
    "Do not replace these files. Create a new snapshot label instead.",
    `Recorded ${report.generatedAt}`,
    "",
  ].join("\n"));
  return { mode: "snapshot", directory: dest, summary: report.summary };
}

function sanitizeLabel(value) {
  const cleaned = String(value).replace(/[<>:"/\\|?*]/g, "-").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") throw new Error("The snapshot label is empty.");
  return cleaned;
}

function count(assets, removed) {
  const summary = { current: 0, outdated: 0, missing: 0, added: 0, removed: removed.length, uncertain: 0, unsupported: 0 };
  for (const asset of assets) {
    if (summary[asset.status] != null) summary[asset.status] += 1;
  }
  return summary;
}

function limitations() {
  return [
    "Sheet PDFs and PNGs are implemented and remain uncertain until a staged capture is verified. Their finished archives are not treated as current, because the graphics inside each mounted page are not fully fingerprinted.",
    "Final View spreads are discovered from the catalogue row source. A discovery failure stays in the audit as an uncertain asset.",
    "Presentation media that are not in the inventory audit are outside this catalogue.",
    "A timeline sample can show that a component mounted and moved. It is not a media deliverable. A receipt counts only when it names an artifact file.",
    "Execution stages one selected asset unless bulk execution is explicitly allowed. --promote copies a verified staged file into exports/current/artifacts and then updates the ledger. The finished archive and sealed evidence stay in place.",
    "Snapshots store the ledger and the audit. They do not copy the PDF or PNG archives, and an existing snapshot label is left untouched.",
  ];
}
