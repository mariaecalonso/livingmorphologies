/**
 * Contact sheet: interior v3 beside soft2.
 * Usage: npx tsx scripts/v3-soft2-sheet.ts
 */
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const V3 = "S2g-fuse-interior-v3";
const SOFT = "S2g-fuse-soft2";
const OUT = path.join(BLOCK, SOFT, "v3-vs-soft2.png");
const LABELS = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"];

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Shot = { id: string; label: string; file: string; eye: { x: number; y: number; z: number }; look: { x: number; y: number; z: number }; stairsV3: number; stairsSoft: number };

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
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

function bounds(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]); minY = Math.min(minY, p[i + 1]); minZ = Math.min(minZ, p[i + 2]);
    maxX = Math.max(maxX, p[i]); maxY = Math.max(maxY, p[i + 1]); maxZ = Math.max(maxZ, p[i + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function stairShare(mesh: Mesh) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const count = p.length / 3;
  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const nz = new Float32Array(count);
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face], b = idx[face + 1], c = idx[face + 2];
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    nx[a] += cx; ny[a] += cy; nz[a] += cz;
    nx[b] += cx; ny[b] += cy; nz[b] += cz;
    nx[c] += cx; ny[c] += cy; nz[c] += cz;
  }
  for (let vertex = 0; vertex < count; vertex += 1) {
    const length = Math.hypot(nx[vertex], ny[vertex], nz[vertex]) || 1;
    nx[vertex] /= length; ny[vertex] /= length; nz[vertex] /= length;
  }
  const ring: number[][] = Array.from({ length: count }, () => []);
  const seen = new Set<string>();
  for (let face = 0; face < idx.length; face += 3) {
    const corners = [idx[face], idx[face + 1], idx[face + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge], b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ring[a].push(b); ring[b].push(a);
    }
  }
  const limit = Math.cos(30 * Math.PI / 180);
  let turned = 0, used = 0;
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (!ring[vertex].length) continue;
    used += 1;
    for (const other of ring[vertex]) {
      if (nx[vertex] * nx[other] + ny[vertex] * ny[other] + nz[vertex] * nz[other] < limit) {
        turned += 1;
        break;
      }
    }
  }
  return used ? turned / used : 0;
}

function shots(): Shot[] {
  const stairs = new Map<string, { v3: number; soft: number }>();
  for (const label of LABELS) {
    const v3 = readObj(path.join(BLOCK, V3, `component-${label}.obj`));
    const soft = readObj(path.join(BLOCK, SOFT, `component-${label}.obj`));
    stairs.set(label, { v3: stairShare(v3), soft: stairShare(soft) });
    console.log(`${label} stairs ${stairs.get(label)!.v3.toFixed(3)} ${stairs.get(label)!.soft.toFixed(3)}`);
  }
  const list: Shot[] = [];
  for (const label of LABELS) {
    const mesh = readObj(path.join(BLOCK, V3, `component-${label}.obj`));
    const box = bounds(mesh);
    const span = Math.max(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ);
    const look = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, z: (box.minZ + box.maxZ) / 2 };
    const eye = { x: box.maxX + span * 0.35, y: box.maxY + span * 0.22, z: box.maxZ + span * 0.45 };
    const score = stairs.get(label)!;
    list.push({ id: label, label, file: `component-${label}.obj`, eye, look, stairsV3: score.v3, stairsSoft: score.soft });
  }
  const ribs = list.find((shot) => shot.label === "02")!;
  const skirt = list.find((shot) => shot.label === "10")!;
  list.splice(list.findIndex((shot) => shot.label === "02") + 1, 0, {
    ...ribs,
    id: "02-ribs",
    eye: { x: 112.429 - 0.8133 * 20, y: 16.9, z: -414.592 - 0.5812 * 20 },
    look: { x: 112.429, y: 12.9, z: -414.592 },
  });
  list.splice(list.findIndex((shot) => shot.id === "10") + 1, 0, {
    ...skirt,
    id: "10-skirt",
    eye: { x: 104.743 - 0.9231 * 8, y: 7.604, z: -226.501 + 0.116 * 8 },
    look: { x: 104.743, y: 0.604, z: -226.501 },
  });
  return list;
}

function pageHtml(shot: Shot) {
  const files = [V3, SOFT].map((dir) => `data/interpretation/reformed/studio-block/${dir}/${shot.file}`);
  const caption = `${shot.id.toUpperCase()}  ·  STAIRS  V3 ${shot.stairsV3.toFixed(3)}  ·  SOFT2 ${shot.stairsSoft.toFixed(3)}`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;background:#000;color:#49d7de;font-family:Arial,sans-serif}
  h1{margin:0;height:28px;line-height:28px;padding:0 12px;font-size:13px;font-weight:400;letter-spacing:0.12em}
  #row{display:flex;width:1920px;height:360px}.pane{position:relative;width:480px;height:360px}
  canvas{width:480px;height:360px;display:block}
  label{position:absolute;left:10px;top:8px;font-size:11px;letter-spacing:0.08em}
</style></head><body>
<h1>${caption}</h1>
<div id="row">
  <div class="pane"><canvas id="c0" width="480" height="360"></canvas><label>V3 · FLAT</label></div>
  <div class="pane"><canvas id="c1" width="480" height="360"></canvas><label>SOFT2 · FLAT</label></div>
  <div class="pane"><canvas id="c2" width="480" height="360"></canvas><label>V3 · SMOOTH</label></div>
  <div class="pane"><canvas id="c3" width="480" height="360"></canvas><label>SOFT2 · SMOOTH</label></div>
</div>
<script type="importmap">{ "imports": { "three": "/node_modules/three/build/three.module.js" } }</script>
<script type="module">
import * as THREE from "three";
import { OBJLoader } from "/node_modules/three/examples/jsm/loaders/OBJLoader.js";
const eye = ${JSON.stringify(shot.eye)};
const look = ${JSON.stringify(shot.look)};
const files = ${JSON.stringify(files)};
const loader = new OBJLoader();
const load = (file) => new Promise((resolve, reject) => loader.load(file, resolve, undefined, reject));
const groups = await Promise.all(files.map(load));
const draw = (canvasId, group, flat) => {
  const canvas = document.getElementById(canvasId);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setSize(480, 360, false);
  renderer.setClearColor(0x000000, 1);
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 0.45));
  const key = new THREE.DirectionalLight(0xffffff, 1.25);
  key.position.set(eye.x + 12, eye.y + 18, eye.z - 8);
  scene.add(key);
  const clone = group.clone(true);
  const material = new THREE.MeshLambertMaterial({ color: 0xd7d2c8, side: THREE.DoubleSide, flatShading: flat });
  clone.traverse((child) => {
    if (!child.isMesh) return;
    child.material = material;
    if (!flat) child.geometry.computeVertexNormals();
  });
  scene.add(clone);
  const camera = new THREE.PerspectiveCamera(38, 480 / 360, 0.1, 4000);
  camera.position.set(eye.x, eye.y, eye.z);
  camera.up.set(0, 1, 0);
  camera.lookAt(look.x, look.y, look.z);
  renderer.render(scene, camera);
};
draw("c0", groups[0], true);
draw("c1", groups[1], true);
draw("c2", groups[0], false);
draw("c3", groups[1], false);
window.reviewReady = true;
</script></body></html>`;
}

async function main() {
  const list = shots();
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".obj": "text/plain" };
  const server = createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    const found = list.find((shot) => url.pathname === `/${shot.id}.html`);
    if (found) { response.writeHead(200, { "content-type": "text/html" }); response.end(pageHtml(found)); return; }
    const file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname).replace(/^[/\\]+/, "")));
    if (!file.startsWith(ROOT)) { response.writeHead(403); response.end(); return; }
    try { const body = readFileSync(file); response.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" }); response.end(body); }
    catch { response.writeHead(404); response.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const browser = await puppeteer.launch({ executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", headless: true, args: ["--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--hide-scrollbars"] });
  const rows: Buffer[] = [];
  for (const shot of list) {
    const page = await browser.newPage();
    page.setDefaultTimeout(240000);
    await page.setViewport({ width: 1920, height: 388, deviceScaleFactor: 1 });
    page.on("pageerror", (error) => console.log(error.message));
    await page.goto(`http://127.0.0.1:${port}/${shot.id}.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction("window.reviewReady === true");
    rows.push(Buffer.from(await page.screenshot({ type: "png" })));
    await page.close();
    console.log(shot.id);
  }
  await browser.close();
  server.close();
  const meta = await Promise.all(rows.map((row) => sharp(row).metadata()));
  const width = meta[0].width ?? 1920;
  const height = meta.reduce((sum, item) => sum + (item.height ?? 0), 0);
  const composite = rows.map((row, index) => ({
    input: row,
    top: meta.slice(0, index).reduce((sum, item) => sum + (item.height ?? 0), 0),
    left: 0,
  }));
  await sharp({ create: { width, height, channels: 3, background: "#000000" } }).composite(composite).png().toFile(OUT);
  console.log(JSON.stringify({ file: OUT, rows: list.length, width, height }));
}

main().catch((error) => { console.error(error); process.exit(1); });
