/**
 * Side-by-side perspective of one interior wall.
 * Usage: npx tsx scripts/interior-compare.ts
 * Same camera for S2e, S2e-interior-strong, and S2e-interior-strong2.
 */
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const OUT = path.join(BLOCK, "S2e-interior-strong2", "interior-wall.png");

function largestWall(file: string) {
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
  let best = 0;
  let pick = { x: 0, y: 8, z: 0, nx: 1, ny: 0, nz: 0 };
  for (let face = 0; face < indices.length; face += 3) {
    const a = indices[face] * 3;
    const b = indices[face + 1] * 3;
    const c = indices[face + 2] * 3;
    const y = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
    if (y < 6 || y > 14) continue;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const area = Math.hypot(nx, ny, nz) * 0.5;
    const length = Math.hypot(nx, ny, nz) || 1;
    if (Math.abs(ny / length) > 0.35 || area < best) continue;
    best = area;
    pick = {
      x: (positions[a] + positions[b] + positions[c]) / 3,
      y,
      z: (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3,
      nx: nx / length,
      ny: ny / length,
      nz: nz / length,
    };
  }
  return { target: pick, distance: 18 };
}

function pageHtml(camera: ReturnType<typeof largestWall>) {
  const eye = {
    x: camera.target.x + camera.target.nx * camera.distance,
    y: camera.target.y + 2,
    z: camera.target.z + camera.target.nz * camera.distance,
  };
  const files = [
    "data/interpretation/reformed/studio-block/S2e/component-10.obj",
    "data/interpretation/reformed/studio-block/S2e-interior-strong/component-10.obj",
    "data/interpretation/reformed/studio-block/S2e-interior-strong2/component-10.obj",
  ];
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  html,body{margin:0;background:#000;color:#49d7de;font-family:Arial,sans-serif}
  #row{display:flex;width:1920px;height:640px}
  .pane{position:relative;width:640px;height:640px}
  canvas{width:640px;height:640px;display:block}
  label{position:absolute;left:16px;top:16px;font-size:13px;letter-spacing:1px}
</style></head>
<body>
<div id="row">
  <div class="pane"><canvas id="c0" width="640" height="640"></canvas><label>S2E</label></div>
  <div class="pane"><canvas id="c1" width="640" height="640"></canvas><label>S2E-INTERIOR-STRONG</label></div>
  <div class="pane"><canvas id="c2" width="640" height="640"></canvas><label>S2E-INTERIOR-STRONG2</label></div>
</div>
<script type="importmap">{ "imports": { "three": "/node_modules/three/build/three.module.js" } }</script>
<script type="module">
import * as THREE from "three";
import { OBJLoader } from "/node_modules/three/examples/jsm/loaders/OBJLoader.js";
const eye = ${JSON.stringify(eye)};
const target = ${JSON.stringify({ x: camera.target.x, y: camera.target.y, z: camera.target.z })};
const files = ${JSON.stringify(files)};
const loader = new OBJLoader();
const material = new THREE.MeshLambertMaterial({ color: 0xd7d2c8, side: THREE.DoubleSide });
await Promise.all(files.map((file, index) => new Promise((resolve, reject) => {
  loader.load(file, (group) => {
    const canvas = document.getElementById("c" + index);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setSize(640, 640, false);
    renderer.setClearColor(0x000000, 1);
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(eye.x, eye.y + 20, eye.z);
    scene.add(key);
    group.traverse((child) => { if (child.isMesh) child.material = material; });
    scene.add(group);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 2000);
    camera.position.set(eye.x, eye.y, eye.z);
    camera.up.set(0, 1, 0);
    camera.lookAt(target.x, target.y, target.z);
    renderer.render(scene, camera);
    resolve();
  }, undefined, reject);
})));
window.reviewReady = true;
</script>
</body></html>`;
}

async function main() {
  const camera = largestWall(path.join(BLOCK, "S2e", "component-10.obj"));
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".obj": "text/plain" };
  const html = pageHtml(camera);
  const server = createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (url.pathname === "/compare.html") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(html);
      return;
    }
    const relative = decodeURIComponent(url.pathname).replace(/^[/\\]+/, "");
    const file = path.normalize(path.join(ROOT, relative));
    if (!file.startsWith(ROOT)) {
      response.writeHead(403);
      response.end();
      return;
    }
    try {
      const body = readFileSync(file);
      response.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const browser = await puppeteer.launch({
    executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--hide-scrollbars"],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(180000);
  await page.setViewport({ width: 1920, height: 640, deviceScaleFactor: 1 });
  page.on("pageerror", (error) => console.log(error.message));
  await page.goto(`http://127.0.0.1:${port}/compare.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction("window.reviewReady === true");
  mkdirSync(path.dirname(OUT), { recursive: true });
  const png = await page.screenshot({ type: "png" });
  writeFileSync(OUT, png);
  await browser.close();
  server.close();
  console.log(JSON.stringify({ file: OUT, target: camera.target }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
