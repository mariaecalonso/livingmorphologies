import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { rebuildFromBoundary, setDesignerZones, useRebuildOutput, buildFloor, roomPolygons } from "../lib/interpretation/lab/chunk-1-v3/from-boundary";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const sourceDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3");
const names = ["stage-1-enclosure.obj", "stage-5-fit.obj", "stage-6-openings.obj", "stage-7-complete.obj", "skin-ghost.obj"];

function arg(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] ?? "" : "";
}

function hashFile(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function partnerRun() {
  const out = arg("--out");
  const skinFile = arg("--skin");
  const version = arg("--version");
  const status = arg("--status");
  if (!out || !skinFile || !version || !status) throw new Error("Need --out, --skin, --version, and --status.");
  if (out.replace(/\\/g, "/").endsWith("/chunk-1-v3") || out.replace(/\\/g, "/").endsWith("\\chunk-1-v3")) {
    throw new Error("Refusing to write the partner trial into chunk-1-v3.");
  }
  mkdirSync(out, { recursive: true });
  copyFileSync(join(sourceDir, "stage-2-clusters.obj"), join(out, "stage-2-clusters.obj"));
  copyFileSync(join(sourceDir, "stage-3-smooth.obj"), join(out, "stage-3-smooth.obj"));
  setDesignerZones(false);
  useRebuildOutput(out);
  const rooms = roomPolygons();
  console.log(`room polygons ${rooms.polys.length}, missing ${rooms.missing.join(", ") || "none"}`);
  const floor = await buildFloor(readObj(join(out, "stage-3-smooth.obj")), rooms.polys);
  console.log(`untrimmed floor ${floor.area} sq ft`);
  const skin = readObj(skinFile);
  const built = await rebuildFromBoundary({
    outDir: out,
    writeCatalogue: false,
    skin: { ...skin, version, status, hash: hashFile(skinFile) },
  });
  console.log(`boundary ${built.identity.version} ${built.identity.status} ${built.identity.hash}`);
  console.log(`floor after trim ${built.floorArea} sq ft`);
  console.log(`openings ${built.openings.length}`);
}

async function studioRun() {
  setDesignerZones(true);
  useRebuildOutput(sourceDir);
  const rooms = roomPolygons();
  console.log(`polygons ${rooms.polys.length}; missing ${rooms.missing.join(", ") || "none"}`);
  const floor = await buildFloor(readObj(join(sourceDir, "stage-3-smooth.obj")), rooms.polys);
  console.log(`untrimmed floor ${floor.area} sq ft`);
  const built = await rebuildFromBoundary({ skipEnclosure: true });
  console.log(`boundary ${built.identity.version} ${built.identity.status} ${built.identity.hash}`);
  console.log(`floor after trim ${built.floorArea} sq ft`);
  const counts = { passage: 0, niche: 0, window: 0, closed: 0 };
  for (const item of built.openings) counts[item.klass] += 1;
  console.log(`openings ${JSON.stringify(counts)}`);
}

const outFlag = arg("--out");
if (process.argv.includes("--studio")) {
  studioRun().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else if (outFlag) {
  partnerRun().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  setDesignerZones(false);
  const outDir = sourceDir;
  function hash(name: string) {
    return hashFile(join(outDir, name));
  }
  const before = Object.fromEntries(names.filter((name) => {
    try { hash(name); return true; } catch { return false; }
  }).map((name) => [name, hash(name)]));
  rebuildFromBoundary().then((built) => {
    const after = Object.fromEntries(names.map((name) => [name, hash(name)]));
    let same = true;
    for (const name of names) {
      const match = before[name] && before[name] === after[name];
      if (before[name] && !match) same = false;
      console.log(`${name} ${match ? "identical" : before[name] ? "CHANGED" : "written"} ${after[name].slice(0, 12)}`);
    }
    console.log(`boundary ${built.identity.version} ${built.identity.status} ${built.identity.hash}`);
    console.log(same ? "stand-in rebuild matches the meshes already on disk" : "stand-in rebuild changed a mesh");
    if (!same && Object.keys(before).length === names.length) process.exit(1);
  }).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
