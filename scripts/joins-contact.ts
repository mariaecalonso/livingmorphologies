/**
 * Contact sheet of joins J01–J31.
 * Left: S2g-fuse-interior-v3-paths. Right: S2g-fuse-interior-v3-joined.
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const LEFT = path.join(BLOCK, "S2g-fuse-interior-v3-paths");
const RIGHT = path.join(BLOCK, "S2g-fuse-interior-v3-joined");
const OUT = path.join(BLOCK, "review");
const REACH = 26;
const CROP = 240;

type Join = { id: string; gap: number; axis: "x" | "z"; x: number; z: number; y: number; pieces: string; hosts: string[]; applied: boolean };

function objs(dir: string) {
  return readdirSync(dir).filter((name) => /^(component-\d+|floor)\.obj$/.test(name)).map((name) => path.join(dir, name));
}

function bridgeFiles() {
  const dir = path.join(RIGHT, "bridges");
  return readdirSync(dir).filter((name) => /^bridge-J\d+\.obj$/.test(name)).map((name) => path.join(dir, name));
}

function joins(): Join[] {
  const book = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "unions.json"), "utf8")) as {
    unions: { id: string; gap?: number; axis?: "x" | "z"; site?: { x: number; z: number }; pieces?: string[]; applied?: boolean; lofts?: { sections?: { top?: number }[] }[] }[];
  };
  return book.unions.filter((item) => /^J\d+$/.test(item.id)).sort((a, b) => a.id.localeCompare(b.id)).map((item) => {
    const tops = (item.lofts ?? []).flatMap((loft) => loft.sections ?? []).map((section) => section.top ?? 8);
    const top = tops.length ? Math.max(...tops) : 8;
    const bridge = path.join(RIGHT, "bridges", `bridge-${item.id}.obj`);
    let y = top / 2;
    try {
      let minY = Infinity;
      let maxY = -Infinity;
      for (const line of readFileSync(bridge, "utf8").split("\n")) {
        if (!line.startsWith("v ")) continue;
        const height = Number(line.trim().split(/\s+/)[2]);
        minY = Math.min(minY, height);
        maxY = Math.max(maxY, height);
      }
      if (Number.isFinite(minY)) y = (minY + maxY) / 2;
    } catch { /* the loft top is the fallback */ }
    return {
      id: item.id,
      gap: item.gap ?? 0,
      axis: item.axis === "x" ? "x" : "z",
      x: item.site?.x ?? 0,
      z: item.site?.z ?? 0,
      y,
      pieces: (item.pieces ?? []).join(" · "),
      hosts: item.pieces ?? [],
      applied: item.applied !== false,
    };
  });
}

function crop(file: string, items: Join[], into: number[][]) {
  const positions: number[] = [];
  const text = readFileSync(file, "utf8");
  for (const line of text.split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      const ids = [1, 2, 3].map((index) => (Number(part[index].split("/")[0]) - 1) * 3);
      const ax = positions[ids[0]];
      const ay = positions[ids[0] + 1];
      const az = positions[ids[0] + 2];
      const bx = positions[ids[1]];
      const by = positions[ids[1] + 1];
      const bz = positions[ids[1] + 2];
      const cx = positions[ids[2]];
      const cy = positions[ids[2] + 1];
      const cz = positions[ids[2] + 2];
      const mx = (ax + bx + cx) / 3;
      const mz = (az + bz + cz) / 3;
      for (let index = 0; index < items.length; index += 1) {
        const join = items[index];
        if (Math.hypot(mx - join.x, mz - join.z) > REACH) continue;
        into[index].push(ax, ay, az, bx, by, bz, cx, cy, cz);
      }
    }
  }
}

function page() {
  return `<!DOCTYPE html><html><head><style>html,body{margin:0;background:#000}</style></head><body>
<script type="importmap">{ "imports": { "three": "/node_modules/three/build/three.module.js" } }</script>
<script type="module">
import * as THREE from "three";
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(${CROP}, ${CROP}, false);
renderer.setClearColor(0x000000, 1);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const root = new THREE.Group();
root.scale.set(1, 1, -1);
scene.add(root);
scene.add(new THREE.HemisphereLight(0xf4efe6, 0x6e675e, 1.1));
const sun = new THREE.DirectionalLight(0xfff6ee, 1.2);
sun.position.set(80, 160, 40);
scene.add(sun);
const clay = new THREE.MeshLambertMaterial({ color: 0xd4cfc6, side: THREE.DoubleSide });
const tint = new THREE.MeshLambertMaterial({ color: 0x49d7de, side: THREE.DoubleSide });
const fov = 2 * Math.atan(20 / 30) * 180 / Math.PI;
const camera = new THREE.PerspectiveCamera(fov, 1, 0.2, 400);
function addSoup(bytes, material) {
  if (!bytes || !bytes.length) return;
  const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(bytes, 3)), material);
  mesh.geometry.computeVertexNormals();
  root.add(mesh);
}
window.renderCrop = (wall, joinSoup, join, tintJoin) => {
  root.clear();
  addSoup(wall, clay);
  if (tintJoin) addSoup(joinSoup, tint);
  const eye = { x: join.x, y: join.y, z: join.z };
  if (join.axis === "x") eye.x += 30;
  else eye.z += 30;
  camera.position.set(eye.x, eye.y, -eye.z);
  camera.up.set(0, 1, 0);
  camera.lookAt(join.x, join.y, -join.z);
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
};
window.renderTop = async () => {
  root.clear();
  const floor = new Float32Array(await (await fetch("/walls.bin")).arrayBuffer());
  const joins = new Float32Array(await (await fetch("/joins.bin")).arrayBuffer());
  addSoup(floor, clay);
  addSoup(joins, tint);
  const box = new THREE.Box3().setFromObject(root);
  const center = box.getCenter(new THREE.Vector3());
  const span = Math.max(box.max.x - box.min.x, box.max.z - box.min.z, 40);
  const aspect = 1280 / 720;
  const top = new THREE.OrthographicCamera(-span * 0.55 * aspect, span * 0.55 * aspect, span * 0.55, -span * 0.55, 0.5, 8000);
  top.position.set(center.x, box.max.y + 200, center.z);
  top.up.set(-1, 0, 0);
  top.lookAt(center.x, 0, center.z);
  renderer.setSize(1280, 720, false);
  renderer.render(scene, top);
};
window.ready = true;
</script></body></html>`;
}

async function main() {
  const organic = process.argv.includes("--organic");
  const organicDir = path.join(RIGHT, "bridges", "organic");
  const items = joins();
  if (items.length !== 31) console.log(`join count ${items.length}`);
  const left = items.map(() => [] as number[]);
  const right = items.map(() => [] as number[]);
  const tintSoup = items.map(() => [] as number[]);
  for (const file of objs(LEFT)) {
    console.log(`left ${path.basename(file)}`);
    crop(file, items, left);
  }
  const joinedHosts = new Set(readdirSync(RIGHT).filter((name) => /^component-\d+\.obj$/.test(name)));
  const rightFiles = organic
    ? objs(LEFT)
    : objs(LEFT).map((file) => {
      const joined = path.join(RIGHT, path.basename(file));
      return existsSync(joined) ? joined : file;
    });
  const bridgeDir = organic && existsSync(organicDir) ? organicDir : path.join(RIGHT, "bridges");
  const bridges = readdirSync(bridgeDir).filter((name) => /^bridge-J\d+\.obj$/.test(name)).map((name) => path.join(bridgeDir, name)).filter((file) => {
    const id = path.basename(file).replace("bridge-", "").replace(".obj", "");
    const join = items.find((item) => item.id === id);
    if (!join?.applied) return false;
    if (organic) return true;
    const hosts = join.hosts.map((piece) => `component-${piece.slice(0, 2)}.obj`);
    return hosts.some((name) => !joinedHosts.has(name));
  });
  for (const file of rightFiles) {
    console.log(`right ${path.basename(file)}`);
    crop(file, items, right);
  }
  for (const file of bridges) {
    console.log(`tint ${path.basename(file)}`);
    crop(file, items, organic ? tintSoup : right);
  }
  const bins = new Map<string, Buffer>();
  const server = createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    const bin = bins.get(url.pathname);
    if (bin) {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(bin);
      return;
    }
    if (url.pathname === "/") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(page());
      return;
    }
    if (!url.pathname.startsWith("/node_modules/")) {
      response.writeHead(404);
      response.end();
      return;
    }
    const relative = decodeURIComponent(url.pathname).replace(/^[/\\]+/, "");
    const file = path.normalize(path.join(ROOT, relative));
    if (!file.startsWith(ROOT)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/javascript" });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const browser = await puppeteer.launch({
    executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--hide-scrollbars"],
  });
  const view = await browser.newPage();
  view.setDefaultTimeout(120000);
  await view.setViewport({ width: CROP, height: CROP, deviceScaleFactor: 1 });
  await view.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
  await view.waitForFunction("window.ready === true");
  const cells: Buffer[] = [];
  const topOnly = process.argv.includes("--top-only");
  for (let index = 0; index < items.length && !topOnly; index += 1) {
    const join = items[index];
    const pair: Buffer[] = [];
    const shots = organic
      ? [{ wall: left[index], joinSoup: [] as number[], tintJoin: false }, { wall: left[index], joinSoup: tintSoup[index], tintJoin: true }]
      : [{ wall: left[index], joinSoup: [] as number[], tintJoin: false }, { wall: right[index], joinSoup: [] as number[], tintJoin: false }];
    for (const shot of shots) {
      await view.evaluate((wall, joinSoup, spec, tintJoin) => {
        window.renderCrop(new Float32Array(wall), new Float32Array(joinSoup), spec, tintJoin);
      }, shot.wall, shot.joinSoup, { x: join.x, y: join.y, z: join.z, axis: join.axis }, shot.tintJoin);
      pair.push(Buffer.from(await view.screenshot({ type: "png" })));
    }
    const caption = Buffer.from(`<svg width="488" height="36" xmlns="http://www.w3.org/2000/svg"><rect width="488" height="36" fill="#000"/><text x="8" y="24" fill="#49d7de" font-family="ui-sans-serif,sans-serif" font-size="13" letter-spacing="1.2">${join.id} · ${join.gap.toFixed(1)} FT · ${join.pieces}${join.applied ? "" : " · NOT APPLIED"}</text></svg>`);
    cells.push(await sharp({ create: { width: 488, height: 284, channels: 3, background: "#000000" } })
      .composite([
        { input: caption, top: 0, left: 0 },
        { input: pair[0], top: 40, left: 0 },
        { input: pair[1], top: 40, left: 248 },
      ])
      .png()
      .toBuffer());
    console.log(join.id);
  }
  if (organic) {
    const marked: number[] = [];
    for (const file of bridges) {
      const positions: number[] = [];
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (line.startsWith("v ")) {
          const part = line.trim().split(/\s+/);
          positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
        } else if (line.startsWith("f ")) {
          const part = line.trim().split(/\s+/);
          const ids = [1, 2, 3].map((index) => (Number(part[index].split("/")[0]) - 1) * 3);
          marked.push(positions[ids[0]], positions[ids[0] + 1], positions[ids[0] + 2], positions[ids[1]], positions[ids[1] + 1], positions[ids[1] + 2], positions[ids[2]], positions[ids[2] + 1], positions[ids[2] + 2]);
        }
      }
    }
    bins.set("/walls.bin", Buffer.from(new Float32Array(left.flat()).buffer));
    bins.set("/joins.bin", Buffer.from(new Float32Array(marked).buffer));
    await view.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await view.evaluate(async () => { await window.renderTop(); });
    const topFile = path.join(OUT, "joins-top-organic.png");
    writeFileSync(topFile, Buffer.from(await view.screenshot({ type: "png" })));
    console.log(topFile);
  }
  await browser.close();
  server.close();
  mkdirSync(OUT, { recursive: true });
  if (topOnly) {
    // The top view is written above. The contact sheets stay as the last full run.
  } else {
  const columns = 4;
  const sheets: Buffer[][] = [];
  for (let index = 0; index < cells.length; index += 16) sheets.push(cells.slice(index, index + 16));
  const names = sheets.map((_, index) => {
    const stem = index === 0 ? "joins-contact" : `joins-contact-${String.fromCharCode(97 + index)}`;
    return organic ? `${stem}-organic.png` : `${stem}.png`;
  });
  for (let sheet = 0; sheet < sheets.length; sheet += 1) {
    const tiles = sheets[sheet];
    const rows = Math.ceil(tiles.length / columns);
    const width = columns * 488 + (columns + 1) * 16;
    const height = rows * 284 + (rows + 1) * 16;
    const composite = tiles.map((input, index) => ({
      input,
      left: 16 + (index % columns) * (488 + 16),
      top: 16 + Math.floor(index / columns) * (284 + 16),
    }));
    const file = path.join(OUT, names[sheet]);
    await sharp({ create: { width, height, channels: 3, background: "#000000" } }).composite(composite).png().toFile(file);
    console.log(file);
  }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
