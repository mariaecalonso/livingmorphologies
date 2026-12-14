import { readFileSync, writeFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const root = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3");
const esbuild = "C:\\Users\\renat\\AppData\\Local\\Temp\\cursor-sandbox-cache\\44bb5e5869184c1adb9be5e18212b453\\npm\\_npx\\fd45a72a545557e9\\node_modules\\esbuild\\bin\\esbuild";
const bundled = join(process.cwd(), "lib", "interpretation", "lab", "chunk-1-v3", "viewer-bundle.js");
const build = spawnSync(process.execPath, [esbuild, "lib/interpretation/lab/chunk-1-v3/viewer-src.mjs", "--bundle", "--format=iife", "--outfile=" + bundled], { stdio: "inherit" });
if (build.status !== 0) process.exit(build.status ?? 1);

function readObj(file) {
  const positions = [];
  const indices = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function decimate(mesh, cell) {
  const bins = new Map();
  const p = mesh.positions;
  const ix = mesh.indices;
  const acc = [];
  const map = new Int32Array(p.length / 3);
  map.fill(-1);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
    const acx = p[c * 3] - p[a * 3], acy = p[c * 3 + 1] - p[a * 3 + 1], acz = p[c * 3 + 2] - p[a * 3 + 2];
    const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const oct = (nx >= 0 ? 1 : 0) + (ny >= 0 ? 2 : 0) + (nz >= 0 ? 4 : 0);
    for (const v of [a, b, c]) {
      if (map[v] >= 0) continue;
      const key = `${Math.round(p[v * 3] / cell)},${Math.round(p[v * 3 + 1] / cell)},${Math.round(p[v * 3 + 2] / cell)},${oct}`;
      let id = bins.get(key);
      if (id === undefined) {
        id = acc.length;
        bins.set(key, id);
        acc.push([0, 0, 0, 0]);
      }
      acc[id][0] += p[v * 3];
      acc[id][1] += p[v * 3 + 1];
      acc[id][2] += p[v * 3 + 2];
      acc[id][3] += 1;
      map[v] = id;
    }
  }
  const positions = new Float32Array(acc.length * 3);
  for (let i = 0; i < acc.length; i += 1) {
    positions[i * 3] = acc[i][0] / acc[i][3];
    positions[i * 3 + 1] = acc[i][1] / acc[i][3];
    positions[i * 3 + 2] = acc[i][2] / acc[i][3];
  }
  const faces = [];
  const seen = new Set();
  for (let i = 0; i < ix.length; i += 3) {
    const a = map[ix[i]], b = map[ix[i + 1]], c = map[ix[i + 2]];
    if (a === b || b === c || c === a) continue;
    const key = [a, b, c].sort((x, y) => x - y).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    faces.push(a, b, c);
  }
  return { positions, indices: Uint32Array.from(faces) };
}

const files = {
  enclosure: "stage-1-enclosure.obj",
  clusters: "stage-2-clusters.obj",
  smooth: "stage-3-smooth.obj",
  floor: "stage-4-floor.obj",
  fit: "stage-5-fit.obj",
  openings: "stage-6-openings.obj",
  complete: "stage-7-complete.obj",
  skin: "skin-ghost.obj",
};
const summary = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "lab", "chunks.json"), "utf8"));
const chunk = summary.chunks.find((item) => item.id === "chunk-1");
const metrics = {};
for (const stage of chunk.stages) metrics[stage.id] = stage.metrics;
const bins = {};
for (const [level, file] of Object.entries(files)) {
  if (level === "complete") { bins.complete = bins.openings; console.log("complete reuses openings"); continue; }
  const light = decimate(readObj(join(root, file)), level === "enclosure" ? 2.4 : level === "skin" ? 6 : 1.8);
  bins[level] = {
    p: Buffer.from(light.positions.buffer).toString("base64"),
    i: Buffer.from(light.indices.buffer).toString("base64"),
  };
  console.log(`${level} ${light.positions.length / 3} verts`);
}
const script = readFileSync(bundled, "utf8");
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Chunk 1</title>
<style>
  html, body { margin: 0; height: 100%; background: #0c0c0c; color: #e7e2d8; font: 12px/1.4 "Segoe UI", sans-serif; overflow: hidden; }
  #bar { position: fixed; z-index: 2; left: 12px; top: 12px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  select, button { background: #141414; color: #e7e2d8; border: 1px solid #3a4448; padding: 4px 8px; }
  label { display: flex; gap: 4px; align-items: center; }
  #readout { position: fixed; z-index: 2; left: 12px; bottom: 12px; letter-spacing: 0.04em; }
</style>
</head>
<body>
<div id="bar">
  <select id="level">
    <option value="enclosure">Enclosure</option>
    <option value="clusters">Clusters</option>
    <option value="smooth">Smooth</option>
    <option value="floor">Floor</option>
    <option value="fit">Fit to skin</option>
    <option value="openings">Openings</option>
    <option value="complete">Complete chunk</option>
  </select>
  <label><input id="ghost" type="checkbox"> ghost clusters</label>
  <label><input id="wire" type="checkbox"> wireframe</label>
  <button id="skin" type="button">skin</button>
  <button id="perspective" type="button">perspective</button>
  <button id="plan" type="button">plan</button>
  <button id="walk" type="button">walk</button>
</div>
<div id="readout"></div>
<script>${script}</script>
<script>
const PACK = ${JSON.stringify({ metrics, bins, boundary: `${chunk.stages[0].boundary?.status ?? "stand-in"} ${chunk.stages[0].boundary?.version ?? "v1"}` })};
function bytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}
const display = {};
for (const [level, mesh] of Object.entries(PACK.bins)) {
  display[level] = {
    positions: new Float32Array(bytes(mesh.p).buffer),
    indices: new Uint32Array(bytes(mesh.i).buffer),
  };
}
bootChunk({ metrics: PACK.metrics, display, boundary: PACK.boundary });
</script>
</body>
</html>
`;
const out = join(root, "viewer.html");
writeFileSync(out, html);
const mb = statSync(out).size / 1024 / 1024;
console.log(`viewer ${mb.toFixed(1)} MB`);
if (mb > 25) process.exit(2);
