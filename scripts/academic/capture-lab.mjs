/**
 * Lab and Designer's Notes decision capture without the workflow export stylesheet.
 * The workflow stylesheet collapses the lab frame.
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { CHROME_CANDIDATES, installExportFrame, withCaptureChrome } from "../export/capture.mjs";
import { ffmpegPath } from "./local-paths.mjs";
import { verifyExportTarget } from "../export/export-base.mjs";

const outFlag = process.argv.indexOf("--out");
const out = path.resolve(process.argv[outFlag + 1]);
const { base } = await verifyExportTarget();
const ffmpeg = ffmpegPath();
await mkdir(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME_CANDIDATES.find((candidate) => existsSync(candidate)),
  headless: true,
  protocolTimeout: 180000,
  args: ["--hide-scrollbars", "--enable-webgl", "--ignore-gpu-blocklist", "--window-size=1920,640"],
});
const report = { shots: [] };
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 560, deviceScaleFactor: 2 });
  await page.goto(`${base}/?notesSheet=decisions&notesMoment=01#designers-notes`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector("[data-notes-root]", { timeout: 60000 });
  await installExportFrame(page);
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll("[data-notes-root] button")];
    buttons[1]?.click();
    const shell = document.querySelector(".site-shell");
    const target = document.querySelector("#designers-notes");
    if (shell && target) shell.scrollTop = target.offsetTop;
  });
  await page.waitForFunction(() => document.body.innerText.includes("Architectural Criteria"), { timeout: 20000 });
  await withCaptureChrome(page, async () => {
    report.shots.push(await saveShot(page, path.join(out, "notes-decision-01.png")));
  });

  await page.goto(`${base}/lab/physarum?wall=1&frame=1`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector("canvas, h1, h2", { timeout: 60000 }).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  report.shots.push(await saveShot(page, path.join(out, "lab-physarum.png")));
  report.physarum = await sample(page);

  const frames = [];
  for (let index = 0; index < 6; index += 1) {
    frames.push(await page.screenshot({ type: "jpeg", quality: 75 }));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await page.goto(`${base}/lab/slicing?wall=1&frame=1`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector("canvas", { timeout: 45000 }).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 4000));
  report.shots.push(await saveShot(page, path.join(out, "lab-slicing.png")));
  report.slicing = await sample(page);
  for (let index = 0; index < 6; index += 1) {
    frames.push(await page.screenshot({ type: "jpeg", quality: 75 }));
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const dir = path.join(out, "frames");
  await mkdir(dir, { recursive: true });
  for (let index = 0; index < frames.length; index += 1) await writeFile(path.join(dir, `frame-${String(index).padStart(4, "0")}.jpg`), frames[index]);
  const movie = path.join(out, "lab-navigation.mp4");
  await new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ["-y", "-framerate", "8", "-i", path.join(dir, "frame-%04d.jpg"), "-c:v", "libx264", "-pix_fmt", "yuv420p", movie], { stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`)));
  });
  report.movie = movie;
} finally {
  await browser.close();
}
await writeFile(path.join(out, "lab-report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));

async function saveShot(page, file) {
  await page.screenshot({ path: file, type: "png" });
  const meta = await sharp(file).metadata();
  const stats = await sharp(file).stats();
  return { file, width: meta.width, height: meta.height, mean: stats.channels.map((channel) => Math.round(channel.mean)) };
}

function sample(page) {
  return page.evaluate(() => [...document.querySelectorAll("canvas")].slice(0, 3).map((canvas) => {
    let bytes = 0;
    try { bytes = canvas.toDataURL("image/jpeg", 0.5).length; } catch { bytes = 0; }
    return { width: canvas.width, height: canvas.height, dataUrlLength: bytes };
  }));
}
