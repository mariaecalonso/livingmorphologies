import { readFileSync, writeFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const root = join(process.cwd(), "data", "interpretation", "lab", "walls-test-3");
const bundled = join(process.cwd(), "lib", "interpretation", "lab", "walls-test-3", "viewer-bundle.js");
const esbuild = "C:\\Users\\renat\\AppData\\Local\\Temp\\cursor-sandbox-cache\\44bb5e5869184c1adb9be5e18212b453\\npm\\_npx\\fd45a72a545557e9\\node_modules\\esbuild\\bin\\esbuild";
const build = spawnSync(process.execPath, [esbuild, "lib/interpretation/lab/walls-test-3/viewer-src.mjs", "--bundle", "--format=iife", "--outfile=" + bundled], { stdio: "inherit" });
if (build.status !== 0) process.exit(build.status ?? 1);

const pack = JSON.parse(readFileSync(join(root, "viewer-pack.json"), "utf8"));
const bins = {};
for (const [cluster, levels] of Object.entries(pack.display)) {
  bins[cluster] = {};
  for (const [level, mesh] of Object.entries(levels)) {
    const light = { positions: Float32Array.from(mesh.positions), indices: Uint32Array.from(mesh.indices) };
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
    <option value="S3">SMOOTH-3</option>
    <option value="S6">SMOOTH-6</option>
    <option value="S10">SMOOTH-10</option>
    <option value="S6L">SMOOTH-6-LEAN</option>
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
