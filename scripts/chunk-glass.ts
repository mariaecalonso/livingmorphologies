/**
 * Glass for one chunk.
 *
 * Tagged floor outline (chunks 2 and 3 use their own floor-outline.json):
 *   npx tsx scripts/chunk-glass.ts --chunk 1 --outline data/interpretation/lab/chunk-1-v4/floor-outline.json
 *
 * --mass, --skin, and --out default to that chunk's v4 folder:
 * stage-3b-connect-v3-repaired.obj, skin-ghost.obj, and glass-v4.obj.
 * The report uses the obj base name, so glass-v4.obj still writes glass-v4.json.
 *
 * Older floor-mesh path:
 *   npx tsx scripts/chunk-glass.ts --mass <obj> --floor <obj> --skin <obj> --out <obj>
 */
import { existsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildChunkGlass, buildOutlinedGlass } from "../lib/interpretation/lab/glass/build";

function optional(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

function required(name: string) {
  const value = optional(name);
  if (!value) throw new Error(`Missing --${name}.`);
  return value;
}

function chunkIdOf(value: string) {
  if (/^\d+$/.test(value)) return `chunk-${value}`;
  if (/^chunk-\d+$/.test(value)) return value;
  throw new Error("--chunk expects a chunk number.");
}

function refusePartner(file: string) {
  const resolved = path.resolve(file);
  const base = path.basename(resolved).toLowerCase();
  if (base === "boundary-config.json" || base === "primary.bin") throw new Error(`Refusing to write ${resolved}`);
  if (/^stage-.*\.obj$/.test(base) || base === "skin-ghost.obj") throw new Error(`Refusing to overwrite ${resolved}`);
  return resolved;
}

const outline = optional("outline");
if (outline) {
  const chunkId = chunkIdOf(required("chunk"));
  const dir = path.resolve("data", "interpretation", "lab", `${chunkId}-v4`);
  const massFile = path.resolve(optional("mass") ?? path.join(dir, "stage-3b-connect-v3-repaired.obj"));
  const skinFile = path.resolve(optional("skin") ?? path.join(dir, "skin-ghost.obj"));
  const outFile = refusePartner(optional("out") ?? path.join(dir, "glass-v4.obj"));
  if (!existsSync(massFile)) throw new Error(`Mass mesh not found: ${massFile}`);
  if (!existsSync(skinFile)) throw new Error(`Skin mesh not found: ${skinFile}`);
  if (existsSync(outFile)) throw new Error(`Refusing to overwrite ${outFile}`);
  const report = buildOutlinedGlass({
    chunkId,
    outlineFile: path.resolve(outline),
    massFile,
    skinFile,
    outFile,
    log: (message) => console.log(message),
  });
  const reportFile = path.join(path.dirname(outFile), `${path.basename(outFile, ".obj")}.json`);
  if (existsSync(reportFile)) throw new Error(`Refusing to overwrite ${reportFile}`);
  writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({
    runCount: report.runCount,
    totalLengthFt: report.totalLengthFt,
    heightFt: report.heightFt,
    everyPieceClosed: report.everyPieceClosed,
    openEdges: report.openEdges,
    nonManifoldEdges: report.nonManifoldEdges,
    outward: report.outward,
    skinRayMisses: report.skinRayMisses,
    fileSizeBytes: report.fileSizeBytes,
    runtimeMs: report.runtimeMs,
    obj: outFile,
    report: reportFile,
  }, null, 2));
} else {
  function refuseProtected(file: string) {
    const resolved = path.resolve(file);
    if (resolved.includes(`${path.sep}chunk-1-v4${path.sep}`)) throw new Error(`Refusing to write into chunk-1-v4: ${resolved}`);
    return resolved;
  }
  const massFile = required("mass");
  const floorFile = required("floor");
  const skinFile = required("skin");
  const outFile = refuseProtected(required("out"));
  const planFile = refuseProtected(optional("plan") ?? path.join(os.tmpdir(), "chunk-glass-top.png"));
  const dataRoot = path.resolve("data");
  if (planFile === dataRoot || planFile.startsWith(dataRoot + path.sep)) throw new Error("The plan PNG has to stay outside data/.");
  const report = buildChunkGlass({
    massFile,
    floorFile,
    skinFile,
    outFile,
    planFile,
    log: (message) => console.log(message),
  });
  const reportFile = path.join(path.dirname(outFile), "glass-report.json");
  writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({
    runCount: report.runCount,
    totalLengthFt: report.totalLengthFt,
    heightFt: report.heightFt,
    skinRayMissRuns: report.skinRayMissRuns,
    everyPieceClosed: report.everyPieceClosed,
    openEdges: report.openEdges,
    nonManifoldEdges: report.nonManifoldEdges,
    outward: report.outward,
    fileSizeBytes: report.fileSizeBytes,
    runtimeMs: report.runtimeMs,
    planPng: report.planPng,
    report: reportFile,
  }, null, 2));
}
