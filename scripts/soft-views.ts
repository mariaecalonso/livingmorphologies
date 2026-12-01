/**
 * Two-up flat and smooth views of S2g-fuse and S2g-fuse-soft.
 * Usage: npx tsx scripts/soft-views.ts
 */
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const OUT = path.join(BLOCK, "S2g-fuse-soft");

const PANELS = [
  { dir: "S2g-fuse", label: "S2G-FUSE" },
  { dir: "S2g-fuse-soft", label: "SOFT" },
];

type Shot = { id: string; file: string; eye: { x: number; y: number; z: number }; look: { x: number; y: number; z: number }; title: string };

function bounds(file: string) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.startsWith("v ")) continue;
    const part = line.trim().split(/\s+/);
    const x = Number(part[1]), y = Number(part[2]), z = Number(part[3]);
    minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function shots(): Shot[] {
  const box = bounds(path.join(BLOCK, "S2g-fuse", "component-06.obj"));
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  const cz = (box.minZ + box.maxZ) / 2;
  const span = Math.max(box.maxX - box.minX, box.maxZ - box.minZ);
  const box3 = bounds(path.join(BLOCK, "S2g-fuse", "component-03.obj"));
  const c3x = (box3.minX + box3.maxX) / 2;
  const c3y = (box3.minY + box3.maxY) / 2;
  const c3z = (box3.minZ + box3.maxZ) / 2;
  const span3 = Math.max(box3.maxX - box3.minX, box3.maxZ - box3.minZ);
  return [
    { id: "component-02-ribs", file: "component-02.obj", title: "02 RIBBED FACE", look: { x: 112.429, y: 12.9, z: -414.592 }, eye: { x: 112.429 + -0.8133 * 20, y: 16.9, z: -414.592 + -0.5812 * 20 } },
    { id: "component-10-skirt", file: "component-10.obj", title: "10 SKIRT", look: { x: 104.743, y: 0.604, z: -226.501 }, eye: { x: 104.743 + -0.9231 * 8, y: 7.604, z: -226.501 + 0.116 * 8 } },
    { id: "component-06", file: "component-06.obj", title: "06", look: { x: cx, y: cy, z: cz }, eye: { x: box.maxX + span * 0.35, y: box.maxY + span * 0.28, z: box.maxZ + span * 0.45 } },
    { id: "component-03", file: "component-03.obj", title: "03", look: { x: c3x, y: c3y, z: c3z }, eye: { x: box3.maxX + span3 * 0.35, y: box3.maxY + span3 * 0.28, z: box3.maxZ + span3 * 0.45 } },
  ];
}

function pageHtml(shot: Shot, flat: boolean) {
  const files = PANELS.map((panel) => `data/interpretation/reformed/studio-block/${panel.dir}/${shot.file}`);
  const labels = PANELS.map((panel) => panel.label);
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  html,body{margin:0;background:#000;color:#49d7de;font-family:Arial,sans-serif}
  #row{display:flex;width:1280px;height:640px}
  .pane{position:relative;width:640px;height:640px}
  canvas{width:640px;height:640px;display:block}
  label{position:absolute;left:14px;top:14px;font-size:12px;letter-spacing:1px}
</style></head>
<body>
<div id="row">${labels.map((label, index) => `<div class="pane"><canvas id="c${index}" width="640" height="640"></canvas><label>${label} · ${shot.title}${flat ? " · FLAT" : " · SMOOTH"}</label></div>`).join("")}</div>
<script type="importmap">{ "imports": { "three": "/node_modules/three/build/three.module.js" } }</script>
<script type="module">
import * as THREE from "three";
import { OBJLoader } from "/node_modules/three/examples/jsm/loaders/OBJLoader.js";
const eye = ${JSON.stringify(shot.eye)};
const look = ${JSON.stringify(shot.look)};
const files = ${JSON.stringify(files)};
const loader = new OBJLoader();
const material = new THREE.MeshLambertMaterial({ color: 0xd7d2c8, side: THREE.DoubleSide, flatShading: ${flat ? "true" : "false"} });
await Promise.all(files.map((file, index) => new Promise((resolve, reject) => {
  loader.load(file, (group) => {
    const canvas = document.getElementById("c" + index);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setSize(640, 640, false);
    renderer.setClearColor(0x000000, 1);
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 0.45));
    const key = new THREE.DirectionalLight(0xffffff, 1.25);
    key.position.set(eye.x + 12, eye.y + 18, eye.z - 8);
    scene.add(key);
    group.traverse((child) => {
      if (!child.isMesh) return;
      child.material = material;
      if (!${flat ? "true" : "false"}) child.geometry.computeVertexNormals();
    });
    scene.add(group);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 4000);
    camera.position.set(eye.x, eye.y, eye.z);
    camera.up.set(0, 1, 0);
    camera.lookAt(look.x, look.y, look.z);
    renderer.render(scene, camera);
    resolve();
  }, undefined, reject);
})));
window.reviewReady = true;
</script>
</body></html>`;
}

async function main() {
  const list = shots().filter((shot) => {
    const soft = path.join(OUT, shot.file);
    return soft && readFileSync ? true : true;
  }).filter((shot) => {
    try { readFileSync(path.join(OUT, shot.file)); return true; } catch { console.log(JSON.stringify({ missing: shot.file })); return false; }
  });
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".obj": "text/plain" };
  const server = createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    const found = list.find((shot) => url.pathname === `/${shot.id}-flat.html` || url.pathname === `/${shot.id}-smooth.html`);
    if (found) {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(pageHtml(found, url.pathname.endsWith("-flat.html")));
      return;
    }
    const relative = decodeURIComponent(url.pathname).replace(/^[/\\]+/, "");
    const file = path.normalize(path.join(ROOT, relative));
    if (!file.startsWith(ROOT)) { response.writeHead(403); response.end(); return; }
    try {
      const body = readFileSync(file);
      response.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
      response.end(body);
    } catch { response.writeHead(404); response.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const browser = await puppeteer.launch({
    executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--hide-scrollbars"],
  });
  mkdirSync(OUT, { recursive: true });
  for (const shot of list) {
    for (const shading of ["flat", "smooth"] as const) {
      const page = await browser.newPage();
      page.setDefaultTimeout(180000);
      await page.setViewport({ width: 1280, height: 640, deviceScaleFactor: 1 });
      page.on("pageerror", (error) => console.log(error.message));
      await page.goto(`http://127.0.0.1:${port}/${shot.id}-${shading}.html`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction("window.reviewReady === true");
      const file = path.join(OUT, `${shot.id}-${shading}.png`);
      writeFileSync(file, await page.screenshot({ type: "png" }));
      await page.close();
      console.log(JSON.stringify({ file }));
    }
  }
  await browser.close();
  server.close();
}

main().catch((error) => { console.error(error); process.exit(1); });
