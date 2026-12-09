/**
 * The ledger is the current export record.
 * Sealed evidence under exports/verify and historical snapshots are not ledger
 * files. A snapshot is a copy of this record and is never replaced.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { hashJson } from "./fingerprint.mjs";

export const LEDGER_CONTRACT = "living-morphologies-export-ledger-v1";

export function ledgerPath(root) {
  return path.join(root, "exports", "current", "ledger.json");
}

export function auditPath(root) {
  return path.join(root, "exports", "current", "audit.json");
}

export function snapshotRoot(root) {
  return path.join(root, "exports", "snapshots");
}

export async function readLedger(root) {
  try {
    const parsed = JSON.parse(await readFile(ledgerPath(root), "utf8"));
    if (parsed.contract !== LEDGER_CONTRACT) throw new Error("The export ledger is not the current contract.");
    return parsed;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

export async function writeLedger(root, ledger) {
  const file = ledgerPath(root);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(ledger, null, 2)}\n`);
  return file;
}

export function emptyLedger() {
  return {
    contract: LEDGER_CONTRACT,
    updatedAt: null,
    knownIds: [],
    receipts: {},
  };
}

/** A sealed receipt remembers the artifact hash and the fingerprints that matched it. */
export function sealReceipt(asset, liveDependencies, artifactSha256) {
  if (!/^[a-f0-9]{64}$/.test(artifactSha256 ?? "")) throw new Error("A receipt requires the artifact hash.");
  return {
    id: asset.id,
    sealed: true,
    artifact: asset.artifact,
    artifactSha256,
    manifest: asset.manifest,
    producer: asset.producer,
    parameters: asset.parameters,
    quality: asset.quality,
    dependencies: liveDependencies.map((item) => ({
      path: item.path,
      role: item.role,
      sha256: item.sha256,
    })),
    verification: { status: "verified", manifest: asset.manifest },
    recordedAt: new Date().toISOString(),
  };
}

export function validReceipt(receipt) {
  return Boolean(
    receipt
    && typeof receipt.artifact === "string"
    && receipt.artifact
    && /^[a-f0-9]{64}$/.test(receipt.artifactSha256 ?? "")
    && (receipt.verification?.status === "verified" || receipt.verification?.status === "pass")
    && Array.isArray(receipt.dependencies),
  );
}

export function parametersMatch(recorded, live) {
  return hashJson(recorded ?? {}) === hashJson(live ?? {});
}

/**
 * Decide one asset. Current requires a valid receipt, the artifact file,
 * a matching artifact hash, complete coverage, and matching dependencies.
 * A declared path without the file is missing. Unsupported types stay visible.
 */
export function judgeAsset(asset, receipt, liveDependencies, artifact = { present: false, sha256: null }) {
  if (asset.support === "unsupported") {
    return { status: "unsupported", requiresRegeneration: false, reuse: false, reason: asset.reason };
  }
  const missingDependency = liveDependencies.some((item) => item.missing);
  if (asset.coverage !== "complete" || missingDependency) {
    return {
      status: "uncertain",
      requiresRegeneration: true,
      reuse: false,
      reason: missingDependency
        ? "A declared dependency is missing. The export cannot be treated as current."
        : asset.reason || "Dependency coverage is incomplete. Regeneration is required before this export can be treated as current.",
    };
  }
  if (!validReceipt(receipt) || !artifact.present || !artifact.sha256) {
    const declared = asset.artifact || receipt?.artifact;
    return {
      status: "missing",
      requiresRegeneration: true,
      reuse: false,
      reason: declared
        ? "The artifact file is missing or its receipt has no integrity hash. It is not current."
        : "No receipt records this asset.",
    };
  }
  if (artifact.sha256 !== receipt.artifactSha256) {
    return {
      status: "outdated",
      requiresRegeneration: true,
      reuse: false,
      reason: "The artifact bytes differ from the receipt.",
    };
  }
  const recorded = new Map((receipt.dependencies ?? []).map((item) => [item.path, item.sha256]));
  const drifted = liveDependencies.some((item) => recorded.get(item.path) !== item.sha256);
  const retuned = !parametersMatch(receipt.parameters, asset.parameters);
  if (drifted || retuned) {
    return {
      status: "outdated",
      requiresRegeneration: true,
      reuse: false,
      reason: drifted ? "A source fingerprint differs from the receipt." : "Export parameters differ from the receipt.",
    };
  }
  return { status: "current", requiresRegeneration: false, reuse: true, reason: "The artifact, its hash, the source fingerprints, and the parameters match the receipt." };
}
