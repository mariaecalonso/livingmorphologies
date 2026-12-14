import { readFileSync, writeFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const root = join(process.cwd(), "data", "interpretation", "lab", "walls-test-2");
const bundled = join(process.cwd(), "lib", "interpretation", "lab", "walls-test-2", "viewer-bundle.js");
const build = spawnSync("npx", ["--yes", "esbuild", "lib/interpretation/lab/walls-test-2/viewer-src.mjs", "--bundle", "--format=iife", "--outfile=" + bundled], { stdio: "inherit", shell: true });
if (build.status !== 0) process.exit(build.status ?? 1);

function decimate(mesh, cell) {
  const p = mesh.positions;
  const map = new Map();
  const positions = [];
  const remap = new Int32Array(p.length / 3);
  for (let i = 0; i < p.length; i += 3) {
    const k = `${Math.round(p[i] / cell)},${Math.round(p[i + 1] / cell)},${Math.round(p[i + 2] / cell)}`;
    let idv = map.get(k);
    if (idv === undefined) {
      idv = positions.length / 3;
      map.set(k, idv);
      positions.push(0, 0, 0);
    }
    positions[idv * 3] += p[i];
    positions[idv * 3 + 1] += p[i + 1];
    positions[idv * 3 + 2] += p[i + 2];
    remap[i / 3] = idv;
  }
  const tally = new Float32Array(positions.length / 3);
  for (let i = 0; i < remap.length; i += 1) tally[remap[i]] += 1;
  for (let i = 0; i < tally.length; i += 1) {
    positions[i * 3] /= tally[i];
    positions[i * 3 + 1] /= tally[i];
    positions[i * 3 + 2] /= tally[i];
  }
  const indices = [];
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = remap[ix[i]], b = remap[ix[i + 1]], c = remap[ix[i + 2]];
    if (a === b || b === c || a === c) continue;
    indices.push(a, b, c);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

const pack = JSON.parse(readFileSync(join(root, "viewer-pack.json"), "utf8"));
const bins = {};
for (const [cluster, levels] of Object.entries(pack.display)) {
  bins[cluster] = {};
  for (const [level, mesh] of Object.entries(levels)) {
    const light = decimate(mesh, 0.48);
    bins[cluster][level] = {
      p: Buffer.from(light.positions.buffer).toString("base64"),
      i: Buffer.from(light.indices.buffer).toString("base64"),
    };
    console.log(`${cluster} ${level} ${light.positions.length / 3} verts`);
  }
}
const script = readFileSync(bundled, "utf8");
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Walls dial</title>
<style>
  html, body { margin: 0; height: 100%; background: #0c0c0c; color: #e7e2d8; font: 12px/1.4 "Segoe UI", sans-serif; overflow: hidden; }
  #bar { position: fixed; z-index: 2; left: 12px; top: 12px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; max-width: calc(100% - 24px); }
  select, button { background: #141414; color: #e7e2d8; border: 1px solid #3a4448; padding: 4px 8px; }
  label { display: flex; gap: 4px; align-items: center; }
  #readout { position: fixed; z-index: 2; left: 12px; bottom: 12px; letter-spacing: 0.04em; }
</style>
</head>
<body>
<div id="bar">
  <select id="cluster"></select>
  <select id="level">
    <option value="original">Original</option>
    <option value="L1">L1</option>
    <option value="L2">L2</option>
    <option value="L3">L3</option>
  </select>
  <label><input id="compare" type="checkbox"> compare</label>
  <label><input id="ghost" type="checkbox"> ghost original</label>
  <label><input id="wire" type="checkbox"> wireframe</label>
  <button id="perspective" type="button">perspective</button>
  <button id="plan" type="button">plan</button>
  <button id="elevation" type="button">elevation</button>
  <button id="walk" type="button">walk</button>
</div>
<div id="readout"></div>
<script>${script}</script>
<script>
const PACK = ${JSON.stringify({ metrics: pack.metrics, bins })};
function bytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}
const display = {};
for (const [cluster, levels] of Object.entries(PACK.bins)) {
  display[cluster] = {};
  for (const [level, mesh] of Object.entries(levels)) {
    display[cluster][level] = {
      positions: new Float32Array(bytes(mesh.p).buffer),
      indices: new Uint32Array(bytes(mesh.i).buffer),
    };
  }
}
bootWalls({ metrics: PACK.metrics, display });
</script>
</body>
</html>
`;
const file = join(root, "viewer.html");
writeFileSync(file, html);
const mb = statSync(file).size / (1024 * 1024);
console.log(`viewer ${mb.toFixed(1)} MB`);
if (mb > 25) process.exit(2);
