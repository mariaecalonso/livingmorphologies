/**
 * Staged exports are written before any current file can be replaced.
 * Finished archives, sealed evidence, and snapshots are not stage destinations.
 */
import { copyFile, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { hashFile } from "./fingerprint.mjs";
import { writeLedger } from "./ledger.mjs";
import { WORKFLOW_EXPORT_DIR } from "../workflow-dir.mjs";

const PROTECTED = ["exports/workflow", "exports/verify", "exports/snapshots"];
const LEDGER_FILES = ["exports/current/ledger.json", "exports/current/audit.json"];

export function scratchRoot(root) {
  return path.join(root, "exports", "scratch");
}

export function assertSafeOutput(root, target) {
  const resolved = path.resolve(target);
  const archive = path.resolve(WORKFLOW_EXPORT_DIR);
  if (resolved === archive || resolved.startsWith(`${archive}${path.sep}`)) {
    throw new Error(`Refusing to write the finished archive at ${archive}.`);
  }
  const relative = path.relative(path.resolve(root), resolved);
  const inside = relative && !relative.startsWith("..") && !path.isAbsolute(relative);
  if (!inside) return resolved;
  const portable = relative.replaceAll("\\", "/");
  if (LEDGER_FILES.includes(portable)) throw new Error(`Refusing to write ${portable}.`);
  if (portable.startsWith("exports/current/") && !portable.startsWith("exports/current/artifacts/")) {
    throw new Error(`Refusing to write ${portable}. Current artifacts are the only promotion destination.`);
  }
  for (const prefix of PROTECTED) {
    if (portable === prefix || portable.startsWith(`${prefix}/`)) {
      throw new Error(`Refusing to write ${portable}. Stage the export, verify it, and record a receipt first.`);
    }
  }
  return resolved;
}

export async function createStage(root, label) {
  const cleaned = String(label || "run").replace(/[<>:"/\\|?*]/g, "-").trim();
  const dir = assertSafeOutput(root, path.join(scratchRoot(root), cleaned));
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function writeStageReport(dir, report) {
  const file = path.join(dir, "execution.json");
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  return file;
}

/**
 * Promotion runs only after verification has passed and a receipt exists.
 * The finished Workflow archive, sealed evidence, and snapshots are not destinations.
 */
export function currentArtifactPath(root, assetId, filename) {
  const safe = String(assetId).replace(/[<>:"/\\|?*]/g, "-");
  return path.join(root, "exports", "current", "artifacts", safe, filename);
}

/**
 * Copies a verified staged file into the current artifact slot, then updates the ledger.
 * The finished archive and sealed evidence are not destinations.
 * A failed verification leaves any accepted file where it is.
 */
export async function promoteVerified(root, { stageFile, assetId, verification, receipt, authorized, ledger }) {
  if (!authorized) throw new Error("Promotion requires --promote.");
  if (verification?.status !== "pass") throw new Error("A failed or incomplete export is not promoted.");
  if (!receipt || !ledger) throw new Error("A receipt is required before the ledger can change.");
  const destination = assertSafeOutput(root, currentArtifactPath(root, assetId, path.basename(stageFile)));
  const incoming = `${destination}.incoming`;
  const held = `${destination}.held`;
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(stageFile, incoming);
  if (await hashFile(stageFile) !== await hashFile(incoming)) {
    await unlink(incoming).catch(() => undefined);
    throw new Error("The promoted copy does not match the staged file. The current file was left unchanged.");
  }
  let replaced = false;
  try {
    await rename(destination, held);
    replaced = true;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  try {
    await rename(incoming, destination);
    const relative = path.relative(root, destination).replaceAll("\\", "/");
    const artifactSha256 = await hashFile(destination);
    const next = {
      ...ledger,
      updatedAt: new Date().toISOString(),
      receipts: {
        ...ledger.receipts,
        [assetId]: {
          ...receipt,
          artifact: relative,
          artifactSha256,
          verification: receipt.verification ?? { status: "verified" },
          provisional: false,
          promoted: true,
          sealed: false,
        },
      },
    };
    await writeLedger(root, next);
    if (replaced) await unlink(held).catch(() => undefined);
    return { destination: relative, ledger: next };
  } catch (error) {
    await unlink(destination).catch(() => undefined);
    if (replaced) await rename(held, destination).catch(() => undefined);
    await unlink(incoming).catch(() => undefined);
    throw error;
  }
}

export async function promoteStaged(root, stageFile, destination, verification, receipt) {
  if (verification?.status !== "pass") throw new Error("A failed export is not promoted.");
  if (!receipt) throw new Error("A receipt is required before an export can replace a current file.");
  const from = path.resolve(stageFile);
  const to = assertSafeOutput(root, destination);
  if (from === to) return to;
  await mkdir(path.dirname(to), { recursive: true });
  await rename(from, to);
  return to;
}
