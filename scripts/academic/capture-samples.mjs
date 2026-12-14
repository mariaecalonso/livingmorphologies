/**
 * One Designer's Notes sheet and two Lab screens, written only to the given directory.
 *   npx --yes tsx scripts/academic/capture-samples.mjs --out <scratch>
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import {
  installExportFrame,
  launchExportBrowser,
  settleFrame,
  withCaptureChrome,
} from "../export/capture.mjs";
import { buildDesignersNotesPages } from "../export/designers-notes-registry.mjs";
import { fileURLToPath } from "node:url";
import { ffmpegPath } from "./local-paths.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outFlag = process.argv.indexOf("--out");
const out = outFlag >= 0 ? path.resolve(process.argv[outFlag + 1]) : path.join(root, "exports", "scratch", "academic-capture");
const base = process.env.EXPORT_BASE || "http://127.0.0.1:43141";
const ffmpeg = ffmpegPath();
await mkdir(out, { recursive: true });

const notes = (await buildDesignersNotesPages(root)).find((page) => page.id === "notes-02-01");
const report = { out, notes: null, labs: [], recording: null };
const { browser, page } = await launchExportBrowser({ deviceScaleFactor: 2 });
try {
  report.notes = await shoot(page, `${base}${notes.route}`, path.join(out, "notes-02-01"), async () => {
    await page.waitForSelector(`[data-notes-root][data-notes-moment="01"]`, { timeout: 60000 });
  });
  report.labs.push(await shoot(page, `${base}/lab/physarum`, path.join(out, "lab-physarum"), async () => {
    await page.waitForSelector("canvas, .site-shell", { timeout: 60000 });
  }));
  report.labs[0].graphics = await sampleCanvases(page);
  const framesDir = path.join(out, "frames");
  await mkdir(framesDir, { recursive: true });
  const frames = [];
  for (let index = 0; index < 8; index += 1) {
    frames.push(await page.screenshot({ type: "jpeg", quality: 70 }));
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  await page.goto(`${base}/lab/slicing`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector("canvas, button", { timeout: 90000 });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  report.labs.push({ route: "/lab/slicing", graphics: await sampleCanvases(page) });
  for (let index = 0; index < 8; index += 1) {
    frames.push(await page.screenshot({ type: "jpeg", quality: 70 }));
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  for (let index = 0; index < frames.length; index += 1) {
    await writeFile(path.join(framesDir, `frame-${String(index).padStart(4, "0")}.jpg`), frames[index]);
  }
  const movie = path.join(out, "lab-navigation.mp4");
  await encode(ffmpeg, framesDir, movie);
  const probe = await probeMovie(ffmpeg, movie);
  report.recording = { frames: frames.length, ...probe, file: movie };
} finally {
  await browser.close();
}
await writeFile(path.join(out, "capture-report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));

async function shoot(page, url, stem, ready) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
  await ready();
  await installExportFrame(page);
  await settleFrame(page, { timeout: 20000 }).catch(() => undefined);
  const png = `${stem}.png`;
  const pdf = `${stem}.pdf`;
  await withCaptureChrome(page, async () => {
    const box = await page.evaluate(() => {
      const node = document.querySelector(".site-shell") || document.body;
      const rect = node.getBoundingClientRect();
      return { x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
    });
    await page.screenshot({ path: png, type: "png", clip: box });
    await page.pdf({ path: pdf, width: "1920px", height: "560px", printBackground: true, preferCSSPageSize: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
  });
  const image = await sharp(png).metadata();
  const doc = await PDFDocument.load(await (await import("node:fs/promises")).readFile(pdf));
  const media = doc.getPage(0);
  return {
    url,
    png: { file: png, width: image.width, height: image.height },
    pdf: { file: pdf, pages: doc.getPageCount(), width: media.getWidth(), height: media.getHeight() },
  };
}

async function sampleCanvases(page) {
  return page.evaluate(() => {
    const canvases = [...document.querySelectorAll("canvas")];
    return canvases.slice(0, 4).map((canvas) => {
      let mode = "none";
      try {
        if (canvas.getContext("webgl2") || canvas.getContext("webgl")) mode = "webgl";
        else if (canvas.getContext("2d")) mode = "2d";
      } catch { mode = "taken"; }
      let sample = 0;
      try {
        const url = canvas.toDataURL("image/png");
        sample = url.length;
      } catch { sample = 0; }
      return { width: canvas.width, height: canvas.height, mode, dataUrlLength: sample };
    });
  });
}

function encode(ffmpeg, dir, file) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ["-y", "-framerate", "10", "-i", path.join(dir, "frame-%04d.jpg"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", file], { stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`)));
  });
}

function probeMovie(ffmpeg, file) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ["-i", file], { stdio: ["ignore", "ignore", "pipe"] });
    let text = "";
    child.stderr.on("data", (chunk) => { text += chunk; });
    child.on("error", reject);
    child.on("exit", () => {
      const size = text.match(/(\d{3,5})x(\d{3,5})/);
      resolve({ playable: /Video: h264/.test(text), width: size ? Number(size[1]) : null, height: size ? Number(size[2]) : null });
    });
  });
}
