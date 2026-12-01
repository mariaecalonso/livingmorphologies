/**
 * Write-up images, slice sheet, and metrics for a final variant.
 * Usage: npx tsx scripts/make-writeup-assets.ts <variant>
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const WRITEUP = path.join(ROOT, "data", "interpretation", "final", "studio-block", "writeup");
const ENVELOPE = path.join(process.env.TEMP || "", "lm-reform-view", "cache", "primary-enclosure-display.bin");

type Vec = { x: number; y: number; z: number };
type Shot = { file: string; title: string; mode: "perspective" | "ortho-z" | "top"; eye: Vec; look: Vec; envelope: number; openings: boolean; clipZ: number | null };

function variantFolder(name: string) {
  return path.isAbsolute(name) ? name : path.join(BLOCK, name);
}

function readObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
    }
  }
  return { positions, faces: indices.length / 3, indices };
}

function bounds(positions: number[]) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    minX = Math.min(minX, positions[i]); minY = Math.min(minY, positions[i + 1]); minZ = Math.min(minZ, positions[i + 2]);
    maxX = Math.max(maxX, positions[i]); maxY = Math.max(maxY, positions[i + 1]); maxZ = Math.max(maxZ, positions[i + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function run(command: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, shell: true });
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk.toString(); process.stdout.write(chunk); });
    child.stderr.on("data", (chunk) => { out += chunk.toString(); process.stderr.write(chunk); });
    child.on("close", (code) => code === 0 ? resolve(out) : reject(new Error(`${command} ${args.join(" ")} exited ${code}`)));
  });
}

function shots(folder: string, report: Record<string, unknown>): Shot[] {
  const files = readdirSync(folder).filter((name) => /^component-\d+\.obj$/.test(name));
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const cells = new Map<string, { n: number; x: number; y: number; z: number }>();
  let section: { x: number; y: number; z: number } | null = null;
  for (const name of files) {
    const mesh = readObj(path.join(folder, name));
    const box = bounds(mesh.positions);
    minX = Math.min(minX, box.minX); minY = Math.min(minY, box.minY); minZ = Math.min(minZ, box.minZ);
    maxX = Math.max(maxX, box.maxX); maxY = Math.max(maxY, box.maxY); maxZ = Math.max(maxZ, box.maxZ);
    if (name === "component-04.obj") section = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, z: (box.minZ + box.maxZ) / 2 };
    for (let i = 0; i < mesh.positions.length; i += 60) {
      const y = mesh.positions[i + 1];
      if (y < 0.4 || y > 7) continue;
      const x = mesh.positions[i], z = mesh.positions[i + 2];
      const key = `${Math.round(x / 40)}:${Math.round(z / 40)}`;
      const cell = cells.get(key) ?? { n: 0, x: 0, y: 0, z: 0 };
      cell.n += 1; cell.x += x; cell.y += y; cell.z += z;
      cells.set(key, cell);
    }
  }
  const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
  const span = Math.max(maxX - minX, maxZ - minZ, 80);
  const ranked = [...cells.values()].map((cell) => ({ n: cell.n, x: cell.x / cell.n, y: cell.y / cell.n, z: cell.z / cell.n })).sort((a, b) => b.n - a.n);
  const eyes: { x: number; y: number; z: number }[] = [];
  for (const cell of ranked) {
    if (eyes.some((other) => Math.hypot(other.x - cell.x, other.z - cell.z) < 80)) continue;
    eyes.push(cell);
    if (eyes.length === 3) break;
  }
  const flares = ((report.flares as { items?: { id: string; x: number; y: number; z: number; rise: number; volume: number }[] })?.items ?? [])
    .slice()
    .sort((a, b) => b.volume - a.volume)
    .slice(0, 2);
  const flareLook = flares.length
    ? { x: flares.reduce((s, f) => s + f.x, 0) / flares.length, y: flares.reduce((s, f) => s + f.y + f.rise * 0.5, 0) / flares.length, z: flares.reduce((s, f) => s + f.z, 0) / flares.length }
    : { x: center.x, y: maxY, z: center.z };
  const list: Shot[] = [
    { file: "aerial.png", title: "Aerial · Perspective · Envelope solid 15%", mode: "perspective", eye: { x: center.x + span * 0.55, y: center.y + span * 0.72, z: center.z + span * 0.7 }, look: center, envelope: 0.15, openings: false, clipZ: null },
    { file: "section-04.png", title: "Section 04", mode: "ortho-z", eye: { x: section?.x ?? center.x, y: section?.y ?? center.y, z: (section?.z ?? center.z) + 220 }, look: section ?? center, envelope: 1, openings: false, clipZ: section?.z ?? null },
  ];
  eyes.forEach((eye, index) => {
    list.push({
      file: `eye-${index + 1}.png`,
      title: `Eye level ${index + 1}`,
      mode: "perspective",
      eye: { x: eye.x, y: eye.y + 5.5, z: eye.z },
      look: { x: eye.x + 18, y: eye.y + 8, z: eye.z - 12 },
      envelope: 0.15,
      openings: false,
      clipZ: null,
    });
  });
  list.push({
    file: "flares.png",
    title: flares.map((flare) => flare.id).join(" · ") || "Roof flares",
    mode: "perspective",
    eye: { x: flareLook.x - 16, y: Math.max(2, flareLook.y - 14), z: flareLook.z - 22 },
    look: flareLook,
    envelope: 0.15,
    openings: false,
    clipZ: null,
  });
  list.push({ file: "top-openings.png", title: "Top · openings", mode: "top", eye: { x: center.x, y: maxY + 200, z: center.z }, look: { x: center.x, y: 0, z: center.z }, envelope: 0, openings: true, clipZ: null });
  return list;
}

function page(shot: Shot, variant: string, openings: { x: number; z: number; r: number }[]) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000}canvas{display:block}</style></head><body>
<script type="importmap">{ "imports": { "three": "/node_modules/three/build/three.module.js" } }</script>
<script type="module">
import * as THREE from "three";
import { OBJLoader } from "/node_modules/three/examples/jsm/loaders/OBJLoader.js";
const shot = ${JSON.stringify(shot)};
const openings = ${JSON.stringify(openings)};
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(1280, 720, false);
renderer.setClearColor(0x000000, 1);
renderer.localClippingEnabled = true;
document.body.appendChild(renderer.domElement);
const clip = shot.clipZ == null ? [] : [new THREE.Plane(new THREE.Vector3(0, 0, -1), shot.clipZ)];
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xf4efe6, 0x6e675e, 0.9));
const sun = new THREE.DirectionalLight(0xfff6ee, 1.15);
sun.position.set(220, 280, 160);
scene.add(sun);
const clay = new THREE.MeshLambertMaterial({ color: 0xd4cfc6, side: THREE.DoubleSide, clippingPlanes: clip });
const loader = new OBJLoader();
const group = await new Promise((resolve, reject) => loader.load("/variant/" + ${JSON.stringify(variant)} + "/chunk.obj", resolve, undefined, reject)).catch(() => null);
if (!group) {
  const names = ${JSON.stringify(readdirSync(variantFolder(process.argv[2] || "")).filter((name) => name.endsWith(".obj") && name !== "chunk.obj"))};
  for (const name of names) {
    const piece = await new Promise((resolve, reject) => loader.load("/variant/" + ${JSON.stringify(variant)} + "/" + name, resolve, undefined, reject));
    piece.traverse((child) => { if (child.isMesh) child.material = clay; });
    scene.add(piece);
  }
} else {
  group.traverse((child) => { if (child.isMesh) child.material = clay; });
  scene.add(group);
}
if (shot.envelope > 0) {
  const bytes = await (await fetch("/envelope.bin")).arrayBuffer();
  const header = new DataView(bytes);
  const vertices = header.getUint32(0, true);
  const indexCount = header.getUint32(4, true);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(bytes, 8, vertices * 3), 3));
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(bytes, 8 + vertices * 12, indexCount), 1));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color: 0xc8c2b8, transparent: true, opacity: shot.envelope, depthWrite: false, side: THREE.DoubleSide }));
  scene.add(mesh);
}
if (shot.openings) {
  for (const opening of openings) {
    const ring = new THREE.Mesh(new THREE.CircleGeometry(opening.r, 20), new THREE.MeshBasicMaterial({ color: 0xc77e5f, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(opening.x, 1.2, opening.z);
    scene.add(ring);
  }
}
const box = new THREE.Box3().setFromObject(scene);
const center = box.getCenter(new THREE.Vector3());
let camera;
if (shot.mode === "perspective") {
  camera = new THREE.PerspectiveCamera(35, 1280 / 720, 0.5, 8000);
  camera.position.set(shot.eye.x, shot.eye.y, shot.eye.z);
  camera.lookAt(shot.look.x, shot.look.y, shot.look.z);
} else if (shot.mode === "ortho-z") {
  camera = new THREE.OrthographicCamera(-70, 70, 40, -40, 0.5, 4000);
  camera.position.set(shot.eye.x, shot.eye.y, shot.eye.z);
  camera.lookAt(shot.look.x, shot.look.y, shot.look.z);
  camera.up.set(0, 1, 0);
} else {
  const span = Math.max(box.max.x - box.min.x, box.max.z - box.min.z, 40);
  const aspect = 1280 / 720;
  camera = new THREE.OrthographicCamera(-span * 0.62 * aspect, span * 0.62 * aspect, span * 0.62, -span * 0.62, 0.5, 8000);
  camera.position.set(center.x, box.max.y + 200, center.z);
  camera.up.set(0, 0, -1);
  camera.lookAt(center.x, 0, center.z);
}
renderer.render(scene, camera);
window.reviewReady = true;
</script></body></html>`;
}

function metrics(variant: string, folder: string, outDir: string) {
  const report = JSON.parse(readFileSync(path.join(folder, "final-report.json"), "utf8")) as {
    order?: string[];
    unions?: { id: string; bridgeVolume?: number; volumeAdded?: number; status?: string }[];
    flares?: { count?: number; volumeAdded?: number; items?: { id: string; volume: number }[] };
    fragments?: unknown[];
    open?: number;
    doors?: { id: string; through?: string }[];
    crossings?: { path: string; through?: string }[];
    chunk?: { faces?: number };
  };
  const faces = readdirSync(folder).filter((name) => /^component-\d+\.obj$/.test(name)).sort().map((name) => {
    const text = readFileSync(path.join(folder, name), "utf8");
    return { name, faces: text.split("\n").filter((line) => line.startsWith("f ")).length };
  });
  const contactPath = path.join(folder, "review", "contact-report.json");
  const contact = existsSync(contactPath) ? JSON.parse(readFileSync(contactPath, "utf8")) as { connectedShare?: number; connectedArea?: number; totalArea?: number } : null;
  const slicePath = path.join(folder, "review", "slice-report.json");
  const slices = existsSync(slicePath) ? JSON.parse(readFileSync(slicePath, "utf8")) as { cuts: { title: string; counts: { openChains: number } }[] } : { cuts: [] };
  const plans = slices.cuts.filter((cut) => /Plan y = (4|12|24)/.test(cut.title));
  const unionBridge = (report.unions ?? []).reduce((sum, item) => sum + (item.bridgeVolume ?? 0), 0);
  const unionDelta = (report.unions ?? []).reduce((sum, item) => sum + (item.volumeAdded ?? 0), 0);
  const throughDoors = (report.doors ?? []).filter((door) => door.through === "yes").map((door) => door.id);
  const throughPaths = [...new Set((report.crossings ?? []).filter((item) => item.through === "yes").map((item) => item.path))];
  const lines = [
    `# ${variant}`,
    "",
    "## Faces",
    "",
    "| Component | Faces |",
    "|---|---:|",
    ...faces.map((item) => `| ${item.name.replace("component-", "").replace(".obj", "")} | ${item.faces.toLocaleString("en-US")} |`),
    `| Chunk | ${(report.chunk?.faces ?? faces.reduce((sum, item) => sum + item.faces, 0)).toLocaleString("en-US")} |`,
    "",
    "## Floor contact",
    "",
    contact ? `Connected share ${(contact.connectedShare ?? 0).toFixed(3)} (${contact.connectedArea?.toLocaleString("en-US")} of ${contact.totalArea?.toLocaleString("en-US")} sq ft).` : "No contact-report.json beside this variant.",
    "",
    "## Openings through",
    "",
    `Open count ${report.open ?? 0}. Doors through: ${throughDoors.join(", ") || "none"}. Paths through: ${throughPaths.join(", ") || "none"}.`,
    "",
    "## Flares and joins",
    "",
    `Flares ${report.flares?.count ?? 0}, volume added ${report.flares?.volumeAdded ?? 0} ft³.`,
    "",
    "| Join | Bridge ft³ | Recorded delta ft³ |",
    "|---|---:|---:|",
    ...(report.unions ?? []).map((item) => `| ${item.id} | ${item.bridgeVolume ?? ""} | ${item.volumeAdded ?? ""} |`),
    "",
    "## Open chains",
    "",
    "| Cut | Open chains |",
    "|---|---:|",
    ...plans.map((cut) => `| ${cut.title} | ${cut.counts.openChains} |`),
    "",
    "## Volume added by step",
    "",
    "The recipe order is " + (report.order ?? []).join(" → ") + ".",
    "",
    "| Step | Volume added ft³ |",
    "|---|---:|",
    `| Unions, bridge solids | ${unionBridge.toFixed(1)} |`,
    `| Unions, recorded boolean delta | ${unionDelta.toFixed(1)} |`,
    `| Flares | ${report.flares?.volumeAdded ?? 0} |`,
    `| Path and door tunnels | not stored |`,
    `| Fragments over 20 ft³ | ${(report.fragments ?? []).length} removed |`,
    "",
  ];
  writeFileSync(path.join(outDir, "metrics.md"), lines.join("\n"));
}

async function renderShots(variant: string, folder: string, outDir: string, report: Record<string, unknown>) {
  const openings = [
    ...((report.doors as { position?: { x: number; z: number }; width?: number; walls?: { x: number; z: number }[] }[]) ?? []).flatMap((door) => (door.walls ?? []).map((wall) => ({ x: wall.x, z: wall.z, r: (door.width ?? 8) / 2 }))),
    ...((report.crossings as { x: number; z: number; thickness?: number }[]) ?? []).map((item) => ({ x: item.x, z: item.z, r: Math.max(4, (item.thickness ?? 8) / 4) })),
  ];
  const list = shots(folder, report);
  const server = createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (url.pathname === "/envelope.bin") {
      if (!existsSync(ENVELOPE)) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(readFileSync(ENVELOPE));
      return;
    }
    if (url.pathname.startsWith("/variant/")) {
      const file = path.normalize(path.join(BLOCK, decodeURIComponent(url.pathname.slice("/variant/".length))));
      if (!file.startsWith(BLOCK) || !existsSync(file)) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(readFileSync(file));
      return;
    }
    if (url.pathname.startsWith("/shot/")) {
      const shot = list.find((item) => item.file === url.pathname.slice("/shot/".length));
      if (!shot) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { "content-type": "text/html" });
      response.end(page(shot, variant, openings));
      return;
    }
    const relative = decodeURIComponent(url.pathname).replace(/^[/\\]+/, "");
    const file = path.normalize(path.join(ROOT, relative));
    if (!file.startsWith(ROOT) || !existsSync(file)) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { "content-type": path.extname(file) === ".js" ? "text/javascript" : "application/octet-stream" });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const browser = await puppeteer.launch({ executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", headless: true, args: ["--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--hide-scrollbars"] });
  for (const shot of list) {
    const view = await browser.newPage();
    view.setDefaultTimeout(180000);
    await view.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    view.on("pageerror", (error) => console.log(error.message));
    await view.goto(`http://127.0.0.1:${port}/shot/${shot.file}`, { waitUntil: "domcontentloaded" });
    await view.waitForFunction("window.reviewReady === true");
    const png = Buffer.from(await view.screenshot({ type: "png" }));
    writeFileSync(path.join(outDir, shot.file), png);
    await view.close();
    console.log(shot.file);
  }
  await browser.close();
  server.close();
}

async function main() {
  const variant = process.argv[2];
  if (!variant || variant.startsWith("-")) throw new Error("Usage: npx tsx scripts/make-writeup-assets.ts <variant>");
  const folder = variantFolder(variant);
  const outDir = path.join(WRITEUP, variant);
  mkdirSync(outDir, { recursive: true });
  const report = JSON.parse(readFileSync(path.join(folder, "final-report.json"), "utf8")) as Record<string, unknown>;
  const densityLog = await run("npx", ["--yes", "tsx", "scripts/slice-final.ts", variant, "--density", "4"]);
  const jsonStart = densityLog.indexOf("{");
  const chosen = JSON.parse(densityLog.slice(jsonStart)) as { x: { section: string }[]; z: { section: string }[] };
  const sections = [...chosen.x, ...chosen.z].flatMap((item) => ["--section", item.section]);
  await run("npx", ["--yes", "tsx", "scripts/slice-final.ts", variant, "--plans", "4,12,24", ...sections, "--contact"]);
  const sheet = path.join(folder, "review", "slicing-contact.png");
  if (existsSync(sheet)) copyFileSync(sheet, path.join(outDir, "slice-sheet.png"));
  metrics(variant, folder, outDir);
  await renderShots(variant, folder, outDir, report);
  console.log(JSON.stringify({ outDir, files: readdirSync(outDir) }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
