/**
 * Integrated final, re-runnable from the latest joined variant.
 *
 *   npx tsx scripts/integrate-final.ts
 *
 * Starts from S2g-fuse-interior-v3-joined (U01 and every join already unioned,
 * no flares, no tunnels). Does not re-apply the joins. Adds flares one at a
 * time, then the path and door tunnels. A step stays only when the slice is
 * closed at y = 4, 12, and 24.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SNAPSHOT = path.join(ROOT, "data", "interpretation", "final", "inputs-snapshot", "S2g-fuse-interior-v3");
const BASE = "S2g-final-from-base";
const FINAL = "S2g-final-integrated";

type Chains = { y4: number; y12: number; y24: number };
type LogEntry = { id: string; kind: "union" | "join" | "flare" | "tunnel"; result: "included" | "dropped"; reason: string; volumeAdded: number | null; openChains?: Chains };

const log: LogEntry[] = [];
const volumes: { step: string; volumeAdded: number }[] = [];

function run(command: string) {
  const result = spawnSync(command, { shell: true, cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=8192" } });
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (result.status !== 0) return { ok: false, text };
  return { ok: true, text };
}

function solids(folder: string) {
  return readdirSync(path.join(BLOCK, folder)).filter((name) => name === "floor.obj" || /^component-\d+\.obj$/.test(name));
}

function copySolidsAbsolute(from: string, toName: string) {
  const dest = path.join(BLOCK, toName);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(from)) {
    if (name === "floor.obj" || /^component-\d+\.obj$/.test(name)) copyFileSync(path.join(from, name), path.join(dest, name));
  }
  const attachments = path.join(ROOT, "data", "interpretation", "final", "inputs-snapshot", "attachments.json");
  if (existsSync(attachments)) copyFileSync(attachments, path.join(dest, "attachments.json"));
}

function excludeExcept(unionsPath: string, ids: string[]) {
  const book = JSON.parse(readFileSync(unionsPath, "utf8")) as { unions: { id: string }[] };
  const keep = new Set(ids);
  return book.unions.map((union) => union.id).filter((id) => !keep.has(id)).join(",");
}

function copySolids(from: string, to: string) {
  const dest = path.join(BLOCK, to);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const name of solids(from)) copyFileSync(path.join(BLOCK, from, name), path.join(dest, name));
  for (const name of ["unions-report.json", "attachments.json"]) {
    const file = path.join(BLOCK, from, name);
    if (existsSync(file)) copyFileSync(file, path.join(dest, name));
  }
  const attachments = path.join(BLOCK, "S2g-fuse", "attachments.json");
  if (!existsSync(path.join(dest, "attachments.json")) && existsSync(attachments)) copyFileSync(attachments, path.join(dest, "attachments.json"));
}

function meshVolume(file: string) {
  let volume = 0;
  const positions: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      const a = (Number(part[1]) - 1) * 3;
      const b = (Number(part[2]) - 1) * 3;
      const c = (Number(part[3]) - 1) * 3;
      volume += (positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1])
        + positions[a + 1] * (positions[b + 2] * positions[c] - positions[b] * positions[c + 2])
        + positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c])) / 6;
    }
  }
  return volume;
}

function folderVolume(folder: string) {
  return solids(folder).filter((name) => name.startsWith("component-")).reduce((sum, name) => sum + meshVolume(path.join(BLOCK, folder, name)), 0);
}

function faceCount(folder: string) {
  let faces = 0;
  for (const name of solids(folder)) {
    for (const line of readFileSync(path.join(BLOCK, folder, name), "utf8").split("\n")) if (line.startsWith("f ")) faces += 1;
  }
  return faces;
}

function sliceOf(folder: string): Chains {
  const sliced = run(`npx tsx scripts/slice-final.ts ${folder} --plans 4,12,24`);
  if (!sliced.ok) throw new Error(`slice failed for ${folder}\n${sliced.text.slice(-2000)}`);
  const report = JSON.parse(readFileSync(path.join(BLOCK, folder, "review", "slice-report.json"), "utf8")) as { cuts: { title: string; counts: { openChains: number } }[] };
  const at = (title: string) => report.cuts.find((cut) => cut.title === title)?.counts.openChains ?? -1;
  const chains = { y4: at("Plan y = 4 ft"), y12: at("Plan y = 12 ft"), y24: at("Plan y = 24 ft") };
  console.log(`${folder} chains y4=${chains.y4} y12=${chains.y12} y24=${chains.y24}`);
  return chains;
}

function closed(chains: Chains) {
  return chains.y4 === 0 && chains.y12 === 0 && chains.y24 === 0;
}

if (!existsSync(SNAPSHOT)) throw new Error(`Missing ${SNAPSHOT}.`);
copySolidsAbsolute(SNAPSHOT, BASE);
const unionsFile = path.join(ROOT, "data", "interpretation", "final", "inputs-snapshot", "unions.json");
const unions = existsSync(unionsFile) ? unionsFile : path.join(ROOT, "data", "interpretation", "unions.json");

let source = BASE;
let serial = 0;
function fresh() {
  serial += 1;
  return `S2g-final-i${String(serial).padStart(2, "0")}`;
}
const u01 = fresh();
const beforeU01 = folderVolume(source);
const u01Run = run(`npx tsx scripts/apply-unions.ts ${source} ${unions} ${u01} --exclude-unions ${excludeExcept(unions, ["U01"])}`);
if (!u01Run.ok) throw new Error(u01Run.text.slice(-2000));
const u01Report = JSON.parse(readFileSync(path.join(BLOCK, u01, "unions-report.json"), "utf8")) as { unions: { id: string; status: string }[] };
const u01ok = u01Report.unions.some((union) => union.id === "U01" && union.status === "manifold");
const u01Chains = sliceOf(u01);
if (u01ok && closed(u01Chains)) {
  volumes.push({ step: "U01", volumeAdded: Number((folderVolume(u01) - beforeU01).toFixed(1)) });
  log.push({ id: "U01", kind: "union", result: "included", reason: "manifold, open chains 0, no joins", volumeAdded: volumes[volumes.length - 1].volumeAdded, openChains: u01Chains });
  source = u01;
  const attachments = path.join(ROOT, "data", "interpretation", "final", "inputs-snapshot", "attachments.json");
  if (existsSync(attachments)) copyFileSync(attachments, path.join(BLOCK, source, "attachments.json"));
} else {
  log.push({ id: "U01", kind: "union", result: "dropped", reason: u01ok ? `open chains y4=${u01Chains.y4} y12=${u01Chains.y12} y24=${u01Chains.y24}` : "not manifold", volumeAdded: null, openChains: u01Chains });
  rmSync(path.join(BLOCK, u01), { recursive: true, force: true });
}
const listed = run(`npx tsx scripts/apply-flares.ts ${source} flare-list --list`);
if (!listed.ok) throw new Error(listed.text.slice(-2000));
const flareIds = listed.text.split("\n").map((line) => line.trim()).filter((line) => /^\d\d-\d+$/.test(line));
console.log(`flares ${flareIds.join(", ")}`);

for (const id of flareIds) {
  const dest = fresh();
  const before = folderVolume(source);
  const built = run(`npx tsx scripts/apply-flares.ts ${source} ${dest} --only ${id}`);
  if (!built.ok) {
    log.push({ id, kind: "flare", result: "dropped", reason: "build failed", volumeAdded: null });
    rmSync(path.join(BLOCK, dest), { recursive: true, force: true });
    continue;
  }
  const reportPath = path.join(BLOCK, dest, "flares-report.json");
  const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) as { poked: string[]; items: { id: string; manifold: string }[] } : { poked: [], items: [] };
  const item = report.items.find((entry) => entry.id === id);
  if (!item || item.manifold !== "NoError" || report.poked.includes(id)) {
    log.push({ id, kind: "flare", result: "dropped", reason: !item ? "no manifold flare" : report.poked.includes(id) ? "pokes through the skin" : item.manifold, volumeAdded: null });
    rmSync(path.join(BLOCK, dest), { recursive: true, force: true });
    continue;
  }
  const chains = sliceOf(dest);
  if (!closed(chains)) {
    log.push({ id, kind: "flare", result: "dropped", reason: `open chains y4=${chains.y4} y12=${chains.y12} y24=${chains.y24}`, volumeAdded: null, openChains: chains });
    rmSync(path.join(BLOCK, dest), { recursive: true, force: true });
    continue;
  }
  for (const name of ["unions-report.json", "attachments.json"]) {
    const carried = path.join(BLOCK, source, name);
    const stamp = path.join(BLOCK, dest, name);
    if (existsSync(carried) && !existsSync(stamp)) copyFileSync(carried, stamp);
  }
  const attachments = path.join(BLOCK, "S2g-fuse", "attachments.json");
  if (!existsSync(path.join(BLOCK, dest, "attachments.json")) && existsSync(attachments)) copyFileSync(attachments, path.join(BLOCK, dest, "attachments.json"));
  const added = Number((folderVolume(dest) - before).toFixed(1));
  volumes.push({ step: id, volumeAdded: added });
  log.push({ id, kind: "flare", result: "included", reason: "manifold, open chains 0, inside the skin", volumeAdded: added, openChains: chains });
  if (source !== BASE) rmSync(path.join(BLOCK, source), { recursive: true, force: true });
  source = dest;
}

rmSync(path.join(BLOCK, FINAL), { recursive: true, force: true });
const beforeTunnels = folderVolume(source);
const carved = run(`npx tsx scripts/carve-paths.ts ${source} ${FINAL}`);
if (!carved.ok) {
  log.push({ id: "tunnels", kind: "tunnel", result: "dropped", reason: "carve failed", volumeAdded: null });
  copySolids(source, FINAL);
} else {
  const chains = sliceOf(FINAL);
  if (!closed(chains)) {
    log.push({ id: "tunnels", kind: "tunnel", result: "dropped", reason: `open chains y4=${chains.y4} y12=${chains.y12} y24=${chains.y24}`, volumeAdded: null, openChains: chains });
    copySolids(source, FINAL);
  } else {
    const added = Number((folderVolume(FINAL) - beforeTunnels).toFixed(1));
    volumes.push({ step: "tunnels", volumeAdded: added });
    const paths = JSON.parse(readFileSync(path.join(BLOCK, FINAL, "paths-report.json"), "utf8")) as { paths: string[]; doors: { id: string; through: string }[] };
    for (const id of paths.paths) log.push({ id, kind: "tunnel", result: "included", reason: "natural arches kept, open chains 0", volumeAdded: null, openChains: chains });
    for (const door of paths.doors) log.push({ id: door.id, kind: "tunnel", result: "included", reason: "natural arches kept, open chains 0", volumeAdded: null, openChains: chains });
    log.push({ id: "tunnels", kind: "tunnel", result: "included", reason: "path and door arches kept, open chains 0", volumeAdded: added, openChains: chains });
  }
}
if (source !== BASE) rmSync(path.join(BLOCK, source), { recursive: true, force: true });

function writeChunk(dir: string) {
  const parts = [...readdirSync(dir).filter((name) => /^component-\d+\.obj$/.test(name)).sort(), ...(existsSync(path.join(dir, "floor.obj")) ? ["floor.obj"] : [])];
  const chunkPath = path.join(dir, "chunk.obj");
  writeFileSync(chunkPath, "# feet. +X east, +Y up, +Z north.\n");
  let vertexBase = 0;
  let vertices = 0;
  let faces = 0;
  for (const name of parts) {
    const body: string[] = [`# ${name}`];
    let fileVertices = 0;
    for (const line of readFileSync(path.join(dir, name), "utf8").split("\n")) {
      if (line.startsWith("v ")) {
        body.push(line);
        fileVertices += 1;
      } else if (line.startsWith("f ")) {
        const ids = line.trim().split(/\s+/).slice(1).map((part) => String(Number(part.split("/")[0]) + vertexBase));
        body.push(`f ${ids.join(" ")}`);
        faces += 1;
      }
    }
    vertexBase += fileVertices;
    vertices += fileVertices;
    writeFileSync(chunkPath, `${body.join("\n")}\n`, { flag: "a" });
  }
  return { file: "chunk.obj", units: "feet", axes: "+X east, +Y up, +Z north", parts, vertices, faces };
}

const finalDir = path.join(BLOCK, FINAL);
const floorContact = solids(FINAL).filter((name) => name.startsWith("component-")).map((name) => {
  let minY = Infinity;
  for (const line of readFileSync(path.join(finalDir, name), "utf8").split("\n")) {
    if (!line.startsWith("v ")) continue;
    minY = Math.min(minY, Number(line.trim().split(/\s+/)[2]));
  }
  return { component: name.replace("component-", "").replace(".obj", ""), minY: Number(minY.toFixed(2)), touchesFloor: minY <= 0.5 };
});
const chains = sliceOf(FINAL);
const pathsReport = existsSync(path.join(finalDir, "paths-report.json"))
  ? JSON.parse(readFileSync(path.join(finalDir, "paths-report.json"), "utf8")) as { crossings?: { path: string; through: string }[]; doors?: { id: string; through: string }[]; open?: number; closed?: string[] }
  : null;
const chunk = writeChunk(finalDir);
const report = {
  geometry: BASE,
  joined: "none",
  output: FINAL,
  order: ["U01", "flares", "tunnels"],
  faces: faceCount(FINAL),
  chunk,
  floorContact,
  openingsThrough: pathsReport ? { paths: pathsReport.crossings ?? [], doors: pathsReport.doors ?? [], open: pathsReport.open ?? 0, closed: pathsReport.closed ?? [] } : { paths: [], doors: [], open: 0, closed: [], note: "tunnels were not kept" },
  openChains: chains,
  volumeAdded: volumes,
};
writeFileSync(path.join(finalDir, "integration-log.json"), `${JSON.stringify({ source: SNAPSHOT, joins: "none", entries: log }, null, 2)}\n`);
writeFileSync(path.join(finalDir, "final-report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({
  output: FINAL,
  openChains: chains,
  included: log.filter((entry) => entry.result === "included" && (entry.kind === "flare" || entry.kind === "tunnel")).map((entry) => entry.id),
  dropped: log.filter((entry) => entry.result === "dropped").map((entry) => entry.id),
}, null, 2));
