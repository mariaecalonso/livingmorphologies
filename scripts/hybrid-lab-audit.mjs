/**
 * Headed Chrome walkthrough of Hybrid Cluster (presentation classroom).
 * Writes MP4, per-stop PNGs, and a diagnostic report under %TEMP%\lm-hybrid-audit\
 */
import { spawn } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import puppeteer from "puppeteer-core";

const require = createRequire(import.meta.url);
let ffmpeg = process.env.FFMPEG;
if (!ffmpeg) {
  try {
    ffmpeg = require("ffmpeg-static");
  } catch {
    ffmpeg = null;
  }
}
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const base = "http://127.0.0.1:43141";
const outDir = join(process.env.TEMP ?? ".", "lm-hybrid-audit");
const framesDir = join(outDir, "frames");
const width = 1920;
const height = 560;

const stops = [
  { id: "process-idle", path: "/lab/hybrid", hold: 3500, act: null },
  { id: "process-grow", path: "/lab/hybrid", hold: 5000, act: "grow" },
  { id: "process-orbit", path: "/lab/hybrid", hold: 4000, act: "orbit" },
  { id: "catalog", path: "/lab/hybrid/catalog", hold: 6000, act: "catalog-scroll" },
  { id: "method", path: "/lab/hybrid/method", hold: 6000, act: null },
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`))));
  });
}

function probeFrame(frame) {
  return frame.evaluate(() => {
    const presenters = document.querySelectorAll(".hybrid-mesh-present").length;
    const methodPresent = document.querySelectorAll("[data-method-present='1']").length;
    const hiddenSources = document.querySelectorAll(".hybrid-mesh-source").length;
    const canvases = [...document.querySelectorAll("canvas")];
    const webgl = canvases.filter((c) => c.getContext("webgl2", { failIfMajorPerformanceCaveat: false }));
    const stages = document.querySelectorAll(".hybrid-stage-canvas, .hybrid-stage canvas").length;
    const main = document.querySelector(".hybrid-stage-canvas, .hybrid-stage canvas");
    let lit = false;
    let presentLit = false;
    let backing = null;
    if (main) {
      backing = `${main.width}x${main.height}`;
      const gl = main.getContext("webgl2");
      if (gl) {
        const px = new Uint8Array(4);
        gl.readPixels(Math.floor(main.width / 2), Math.floor(main.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        lit = px[0] + px[1] + px[2] > 12;
      }
      const present = main.nextElementSibling;
      if (present?.classList?.contains("hybrid-mesh-present") && present.width > 0) {
        const ctx = present.getContext("2d");
        if (ctx) {
          const px = ctx.getImageData(Math.floor(present.width / 2), Math.floor(present.height / 2), 1, 1).data;
          presentLit = px[0] + px[1] + px[2] > 12;
        }
      }
    }
    return {
      presenters,
      methodPresent,
      hiddenSources,
      canvasCount: canvases.length,
      webglCount: webgl.length,
      stageCanvases: stages,
      backing,
      lit,
      presentLit,
      presentation: Boolean(document.querySelector("[data-view-mode='presentation']")),
      title: document.title,
    };
  });
}

async function actOnFrame(page, frame, act, grown) {
  if (!act) return grown;
  if (act === "grow" && !grown) {
    await frame.evaluate(() => {
      const selects = [...document.querySelectorAll("select")];
      const size = selects[1];
      if (size) {
        size.value = "2";
        size.dispatchEvent(new Event("change", { bubbles: true }));
      }
      const grow = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Grow tree");
      grow?.click();
    });
    await sleep(3500);
    return true;
  }
  if (act === "orbit") {
    const handle = await frame.$(".hybrid-stage-canvas");
    if (handle) {
      const box = await handle.boundingBox();
      if (box) {
        const cx = box.x + box.width * 0.5;
        const cy = box.y + box.height * 0.5;
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx + 120, cy + 40, { steps: 12 });
        await page.mouse.up();
        await sleep(800);
      }
    }
  }
  if (act === "catalog-scroll") {
    await frame.evaluate(() => {
      const grid = document.querySelector(".hybrid-catalog-grid, .final-clusters-band");
      grid?.scrollBy?.(0, 280);
    });
    await sleep(1200);
  }
  return grown;
}

await rm(outDir, { recursive: true, force: true });
await mkdir(framesDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  defaultViewport: { width, height, deviceScaleFactor: 1 },
  args: ["--hide-scrollbars", "--disable-dev-shm-usage", `--window-size=${width},${height}`],
});

const page = await browser.newPage();
const consoleErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text());
});
page.on("pageerror", (err) => consoleErrors.push(String(err)));

await page.evaluateOnNewDocument(() => {
  localStorage.setItem("lm-view-mode", "presentation");
  localStorage.setItem("lm-site-display", "classroom");
});

let frameCount = 0;
let grown = false;
const report = { stops: [], consoleErrors: [] };

async function shoot() {
  const shot = await page.screenshot({ type: "jpeg", quality: 72 });
  await writeFile(join(framesDir, `f${String(frameCount).padStart(5, "0")}.jpg`), shot);
  frameCount += 1;
}

async function hold(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const began = Date.now();
    await shoot();
    const rest = 120 - (Date.now() - began);
    if (rest > 0) await sleep(rest);
  }
}

async function visit(stop) {
  await page.goto(`${base}${stop.path}?wall=1&frame=1`, { waitUntil: "networkidle2", timeout: 120000 });
  await sleep(1200);
  let frame = page.frames().find((item) => item.url().includes("wall=1") && item.url().includes("frame=1"));
  if (!frame) frame = page.mainFrame();
  await frame.waitForSelector(".hybrid-view, .stage-body, .hybrid-process-grid", { timeout: 60000 }).catch(() => {});
  grown = await actOnFrame(page, frame, stop.act, grown);
  await sleep(600);
  const probe = await probeFrame(frame);
  const png = join(outDir, `${stop.id}.jpg`);
  await page.screenshot({ path: png, type: "jpeg", quality: 85 });
  report.stops.push({ ...stop, probe, png });
  report.consoleErrors = [...new Set([...report.consoleErrors, ...consoleErrors])];
  consoleErrors.length = 0;
  await hold(stop.hold);
}

try {
  for (const stop of stops) await visit(stop);
} finally {
  await browser.close();
}

const files = (await readdir(framesDir)).filter((name) => name.endsWith(".jpg"));
const span = stops.reduce((sum, item) => sum + item.hold, 0) / 1000;
const fps = Math.max(5, Math.min(12, files.length / span));

if (ffmpeg && files.length >= 2) {
  await run(ffmpeg, [
    "-y",
    "-framerate",
    String(fps),
    "-i",
    join(framesDir, "f%05d.jpg"),
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    join(outDir, "hybrid-walk.mp4"),
  ]);
}

report.video = ffmpeg ? join(outDir, "hybrid-walk.mp4") : null;
report.frames = files.length;
report.fps = fps;
await writeFile(join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));