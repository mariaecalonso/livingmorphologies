/**
 * Same-camera pairs of S2g and S2g-interior-v3.
 * Component 02 ribbed face, component 10 skirt, component 03 wall.
 * Usage: npx tsx scripts/interior-v3-views.ts
 */
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const OUT = path.join(BLOCK, "S2g-interior-v3");

type Shot = { id: string; file: string; x: number; z: number; y0: number; y1: number; title: string };

const SHOTS: Shot[] = [
  { id: "component-02-ribs", file: "component-02.obj", x: 111.19, z: -424.68, y0: 4, y1: 16, title: "02 RIBBED FACE" },
  { id: "component-10-skirt", file: "component-10.obj", x: 98.68, z: -233.61, y0: 0.6, y1: 6, title: "10 SKIRT" },
  { id: "component-03-wall", file: "component-03.obj", x: 125.78, z: -573.16, y0: 6, y1: 16, title: "03 WALL" },
];

function readMesh(file: string) {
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
  return { positions, indices };
}

function aim(file: string, shot: Shot) {
  const { positions, indices } = readMesh(file);
  const count = positions.length / 3;
  const ring: number[][] = Array.from({ length: count }, () => []);
  const seen = new Set<string>();
  const link = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) return;
    seen.add(key);
    ring[a].push(b);
    ring[b].push(a);
  };
  for (let face = 0; face < indices.length; face += 3) {
    link(indices[face], indices[face + 1]);
    link(indices[face + 1], indices[face + 2]);
    link(indices[face + 2], indices[face]);
  }
  let best = -1;
  let vertex = 0;
  for (let index = 0; index < count; index += 1) {
    const y = positions[index * 3 + 1];
    if (y < shot.y0 || y > shot.y1) continue;
    const x = positions[index * 3];
    const z = positions[index * 3 + 2];
    if (Math.hypot(x - shot.x, z - shot.z) > 48) continue;
    let sx = 0;
    let sz = 0;
    const neighbors = ring[index];
    if (neighbors.length < 2) continue;
    for (const other of neighbors) {
      sx += positions[other * 3];
      sz += positions[other * 3 + 2];
    }
    const residual = Math.hypot(x - sx / neighbors.length, z - sz / neighbors.length);
    const low = shot.id.includes("skirt") ? Math.max(0, 5 - y) : 1;
    const score = residual * low;
    if (score <= best) continue;
    best = score;
    vertex = index;
  }
  const x = positions[vertex * 3];
  const y = positions[vertex * 3 + 1];
  const z = positions[vertex * 3 + 2];
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let face = 0; face < indices.length; face += 3) {
    const a = indices[face];
    const b = indices[face + 1];
    const c = indices[face + 2];
    if (a !== vertex && b !== vertex && c !== vertex) continue;
    const abx = positions[b * 3] - positions[a * 3];
    const aby = positions[b * 3 + 1] - positions[a * 3 + 1];
    const abz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const acx = positions[c * 3] - positions[a * 3];
    const acy = positions[c * 3 + 1] - positions[a * 3 + 1];
    const acz = positions[c * 3 + 2] - positions[a * 3 + 2];
    nx += aby * acz - abz * acy;
    ny += abz * acx - abx * acz;
    nz += abx * acy - aby * acx;
  }
  const length = Math.hypot(nx, ny, nz) || 1;
  let fx = nx / length;
  let fy = ny / length;
  let fz = nz / length;
  let forward = 0;
  let backward = 0;
  for (let index = 0; index < count; index += 40) {
    const dx = positions[index * 3] - x;
    const dy = positions[index * 3 + 1] - y;
    const dz = positions[index * 3 + 2] - z;
    if (dx * dx + dy * dy + dz * dz > 900) continue;
    const side = fx * dx + fy * dy + fz * dz;
    if (side > 1.5) forward += 1;
    else if (side < -1.5) backward += 1;
  }
  if (backward > forward) {
    fx = -fx;
    fy = -fy;
    fz = -fz;
  }
  return { x, y, z, nx: fx, ny: fy, nz: fz, area: best };
}

function pageHtml(shot: Shot, target: ReturnType<typeof aim>) {
  const skirt = shot.id.includes("skirt");
  const distance = skirt ? 8 : 20;
  const eye = { x: target.x + target.nx * distance, y: target.y + (skirt ? 7 : 4), z: target.z + target.nz * distance };
  const side = { x: -target.nz, y: 0.15, z: target.nx };
  const look = { x: target.x, y: target.y, z: target.z };
  const files = [
    `data/interpretation/reformed/studio-block/S2g/${shot.file}`,
    `data/interpretation/reformed/studio-block/S2g-interior-v3/${shot.file}`,
  ];
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  html,body{margin:0;background:#000;color:#49d7de;font-family:Arial,sans-serif}
  #row{display:flex;width:1280px;height:640px}
  .pane{position:relative;width:640px;height:640px}
  canvas{width:640px;height:640px;display:block}
  label{position:absolute;left:16px;top:16px;font-size:13px;letter-spacing:1px}
</style></head>
<body>
<div id="row">
  <div class="pane"><canvas id="c0" width="640" height="640"></canvas><label>S2G · ${shot.title}</label></div>
  <div class="pane"><canvas id="c1" width="640" height="640"></canvas><label>S2G-INTERIOR-V3</label></div>
</div>
<script type="importmap">{ "imports": { "three": "/node_modules/three/build/three.module.js" } }</script>
<script type="module">
import * as THREE from "three";
import { OBJLoader } from "/node_modules/three/examples/jsm/loaders/OBJLoader.js";
const eye = ${JSON.stringify(eye)};
const look = ${JSON.stringify(look)};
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
    const key = new THREE.DirectionalLight(0xffffff, 1.35);
    key.position.set(eye.x + ${side.x} * 18, eye.y + 6, eye.z + ${side.z} * 18);
    scene.add(key);
    group.traverse((child) => { if (child.isMesh) child.material = material; });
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
  const shots = SHOTS.map((shot) => ({ shot, target: aim(path.join(BLOCK, "S2g", shot.file), shot) }));
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".obj": "text/plain" };
  const server = createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    const found = shots.find((item) => url.pathname === `/${item.shot.id}.html`);
    if (found) {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(pageHtml(found.shot, found.target));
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
  mkdirSync(OUT, { recursive: true });
  const written: string[] = [];
  for (const item of shots) {
    const page = await browser.newPage();
    page.setDefaultTimeout(180000);
    await page.setViewport({ width: 1280, height: 640, deviceScaleFactor: 1 });
    page.on("pageerror", (error) => console.log(error.message));
    await page.goto(`http://127.0.0.1:${port}/${item.shot.id}.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction("window.reviewReady === true");
    const file = path.join(OUT, `${item.shot.id}.png`);
    writeFileSync(file, await page.screenshot({ type: "png" }));
    written.push(file);
    await page.close();
    console.log(JSON.stringify({ file, target: item.target }));
  }
  await browser.close();
  server.close();
  console.log(JSON.stringify({ written }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
