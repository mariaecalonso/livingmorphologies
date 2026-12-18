/**
 * Copy tracked research geometry into public gzip for CDN delivery.
 * Does not regenerate meshes. Verifies SHA-256 of gunzipped bytes against tracked files.
 *
 *   node scripts/prepare-production-assets.mjs
 *   node scripts/prepare-production-assets.mjs --verify
 */
import { createHash } from "node:crypto";
import { cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGzip, gunzipSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verifyOnly = process.argv.includes("--verify");

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function gzipCopy(src, dest) {
  mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  await pipeline(createReadStream(src), createGzip({ level: 6 }), createWriteStream(tmp));
  rmSync(dest, { force: true });
  renameSync(tmp, dest);
}

function interpretationRequired() {
  const files = new Set([
    "data/interpretation/lab/chunks.json",
    "data/interpretation/lab/boundary-config.json",
    "data/interpretation/lab/building-footprints.json",
  ]);
  const chunks = JSON.parse(readFileSync(path.join(root, "data/interpretation/lab/chunks.json"), "utf8"));
  for (const chunk of chunks.chunks ?? []) {
    if (/legacy/i.test(chunk.id ?? "")) continue;
    if (typeof chunk.skinGhost === "string") files.add(chunk.skinGhost.replaceAll("\\", "/"));
    for (const stage of chunk.stages ?? []) {
      if (typeof stage.mesh === "string" && stage.mesh) files.add(stage.mesh.replaceAll("\\", "/"));
    }
  }
  for (const id of ["chunk-1", "chunk-2", "chunk-3"]) {
    const manifest = `data/interpretation/lab/${id}-final/manifest.json`;
    if (!existsSync(path.join(root, manifest))) continue;
    files.add(manifest);
    const body = JSON.parse(readFileSync(path.join(root, manifest), "utf8"));
    for (const piece of body.pieces ?? []) {
      if (typeof piece.file === "string") files.add(piece.file.replaceAll("\\", "/"));
    }
  }
  const config = JSON.parse(readFileSync(path.join(root, "data/interpretation/lab/boundary-config.json"), "utf8"));
  if (typeof config.path === "string") files.add(config.path.replaceAll("\\", "/"));
  files.add("data/skill5/cluster-assemblies.json");
  files.add("data/interpretation/smoothed-morphology.json");
  files.add("data/interpretation/room-locations.json");
  files.add("data/interpretation/spaces-draft.json");
  const partsDir = path.join(root, "data/interpretation/smoothed-parts");
  if (existsSync(partsDir)) {
    for (const name of readdirSync(partsDir)) {
      if (name.endsWith(".json")) files.add(`data/interpretation/smoothed-parts/${name}`);
    }
  }
  const assemblies = JSON.parse(readFileSync(path.join(root, "data/skill5/cluster-assemblies.json"), "utf8"));
  const assembly = (assemblies.assemblies ?? []).find((item) => item.assemblyId === "A07") ?? (assemblies.assemblies ?? [])[0];
  const occupancy = new Map((assembly?.occupancy ?? []).map((row) => [row.occupancyId, row]));
  for (const chunk of chunks.chunks ?? []) {
    if (/legacy/i.test(chunk.id ?? "")) continue;
    for (const occupancyId of chunk.clusterIds ?? []) {
      const row = occupancy.get(occupancyId);
      if (!row?.programId || !row.finishedClusterId) continue;
      files.add(`data/skill4/final-clusters/${row.programId}/${String(row.finishedClusterId).replaceAll(":", "__")}.json`);
    }
  }
  return [...files];
}

const enclosureDir = path.join(root, "data/skill5/.enclosure-cache/final-display-shell-v1");
const enclosurePublic = path.join(root, "public/enclosure-final-v1");
const interpretationPublic = path.join(root, "public/interpretation-v1");

const report = {
  contract: "living-morphologies-production-assets-v1",
  enclosure: { buildId: null, polishId: null, parts: [], ok: true },
  interpretation: { files: [], ok: true },
};

if (!existsSync(path.join(enclosureDir, "meta.json"))) {
  throw new Error("Tracked enclosure shell is missing.");
}
const meta = JSON.parse(readFileSync(path.join(enclosureDir, "meta.json"), "utf8"));
report.enclosure.buildId = meta.buildId;
report.enclosure.polishId = meta.polishId;
if (meta.buildId !== "primary-enclosure-open-network-v23" || meta.polishId !== "display-polish-v53-finished-calm") {
  throw new Error("Tracked enclosure ids are not the approved shell.");
}

mkdirSync(enclosurePublic, { recursive: true });
writeFileSync(path.join(enclosurePublic, "meta.json"), `${JSON.stringify(meta)}\n`);
for (const name of readdirSync(enclosureDir)) {
  if (name === "meta.json") continue;
  const src = path.join(enclosureDir, name);
  if (!statSync(src).isFile()) continue;
  const dest = path.join(enclosurePublic, `${name}.gz`);
  const tracked = readFileSync(src);
  const trackedHash = hash(tracked);
  if (!verifyOnly && (!existsSync(dest) || hash(gunzipSync(readFileSync(dest))) !== trackedHash)) {
    await gzipCopy(src, dest);
  }
  if (!existsSync(dest)) {
    report.enclosure.ok = false;
    report.enclosure.parts.push({ name, error: "missing public gzip" });
    continue;
  }
  const unpacked = gunzipSync(readFileSync(dest));
  const match = hash(unpacked) === trackedHash && unpacked.length === tracked.length;
  report.enclosure.parts.push({
    name,
    trackedBytes: tracked.length,
    gzipBytes: statSync(dest).size,
    sha256: trackedHash,
    identity: match ? "match" : "mismatch",
  });
  if (!match) report.enclosure.ok = false;
}

mkdirSync(interpretationPublic, { recursive: true });
for (const rel of interpretationRequired()) {
  const src = path.join(root, rel);
  if (!existsSync(src)) {
    report.interpretation.ok = false;
    report.interpretation.files.push({ path: rel, error: "missing tracked file" });
    continue;
  }
  const dest = path.join(interpretationPublic, `${rel}.gz`);
  const tracked = readFileSync(src);
  const trackedHash = hash(tracked);
  if (!verifyOnly && (!existsSync(dest) || hash(gunzipSync(readFileSync(dest))) !== trackedHash)) {
    await gzipCopy(src, dest);
  }
  if (!existsSync(dest)) {
    report.interpretation.ok = false;
    report.interpretation.files.push({ path: rel, error: "missing public gzip" });
    continue;
  }
  const unpacked = gunzipSync(readFileSync(dest));
  const match = hash(unpacked) === trackedHash && unpacked.length === tracked.length;
  report.interpretation.files.push({
    path: rel,
    trackedBytes: tracked.length,
    gzipBytes: statSync(dest).size,
    sha256: trackedHash,
    identity: match ? "match" : "mismatch",
  });
  if (!match) report.interpretation.ok = false;
}

const stillSrc = path.join(root, "data/skill4/display-stills");
const stillDest = path.join(root, "public/skill4/display-stills");
if (existsSync(stillSrc)) cpSync(stillSrc, stillDest, { recursive: true });

const out = path.join(root, "public", "production-assets.json");
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
const enclosureGzip = report.enclosure.parts.reduce((sum, part) => sum + (part.gzipBytes ?? 0), 0);
const interpretationGzip = report.interpretation.files.reduce((sum, file) => sum + (file.gzipBytes ?? 0), 0);
console.log(JSON.stringify({
  enclosure: report.enclosure.ok,
  enclosureParts: report.enclosure.parts.length,
  enclosureGzipMB: +(enclosureGzip / 1048576).toFixed(2),
  interpretation: report.interpretation.ok,
  interpretationFiles: report.interpretation.files.length,
  interpretationGzipMB: +(interpretationGzip / 1048576).toFixed(2),
  report: "public/production-assets.json",
}, null, 2));
if (!report.enclosure.ok || !report.interpretation.ok) process.exit(1);
