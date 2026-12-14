/**
 * Short academic walkthrough probe.
 * 3840 × 1120 is 24:7 and taller than 1080 px. It is not a 1920 × 1080 "1080p" frame.
 * The research PowerPoint producers are not used.
 *
 *   npx --yes tsx scripts/academic/video-probe.mjs --out <package>/04_movies --ffmpeg <ffmpeg>
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { CHROME_CANDIDATES } from "../export/capture.mjs";

const WIDTH = 3840;
const HEIGHT = 1120;
const FPS = 30;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outFlag = process.argv.indexOf("--out");
const ffmpegFlag = process.argv.indexOf("--ffmpeg");
const outDir = outFlag >= 0 ? path.resolve(process.argv[outFlag + 1]) : path.join(root, "exports", "scratch", "academic-video-probe");
const ffmpeg = ffmpegFlag >= 0 ? process.argv[ffmpegFlag + 1] : "ffmpeg";
const base = process.env.EXPORT_BASE || "http://127.0.0.1:43141";
const framesDir = path.join(outDir, "_probe_frames");
const output = path.join(outDir, "000_probe_walkthrough.mp4");

await mkdir(framesDir, { recursive: true });
const executablePath = process.env.CHROME_PATH || CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
if (!executablePath) throw new Error("Chrome was not found.");

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  protocolTimeout: 180000,
  args: ["--hide-scrollbars", "--enable-webgl", "--ignore-gpu-blocklist", "--force-color-profile=srgb", `--window-size=${WIDTH},${HEIGHT + 80}`],
});
const page = await browser.newPage();
await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });
await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
const client = await page.createCDPSession();
const frames = [];
client.on("Page.screencastFrame", async (event) => {
  frames.push(Buffer.from(event.data, "base64"));
  if (frames.length > 180) frames.shift();
  await client.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined);
});

const notes = [];
try {
  await page.goto(`${base}/`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForSelector("#demo-workflow, body", { timeout: 60000 });
  await new Promise((resolve) => setTimeout(resolve, 800));
  await client.send("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: WIDTH, maxHeight: HEIGHT, everyNthFrame: 1 });
  await new Promise((resolve) => setTimeout(resolve, 700));
  await page.waitForSelector("[data-site-display='classroom']", { timeout: 20000 });
  await page.click("a.home-rail-link[href='/#demo-workflow']");
  await page.waitForFunction(() => {
    const shell = document.querySelector(".site-shell");
    return shell instanceof HTMLElement && shell.scrollTop > shell.clientHeight * 0.7;
  }, { timeout: 15000 });
  notes.push("Selected Workflow on the section rail after the classroom frame was ready.");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await client.send("Page.stopScreencast").catch(() => undefined);
} finally {
  await browser.close();
}

if (frames.length < 2) throw new Error(`Only ${frames.length} frames were recorded.`);
const kept = frames.slice(-90);
for (let index = 0; index < kept.length; index += 1) {
  await writeFile(path.join(framesDir, `frame-${String(index).padStart(4, "0")}.jpg`), kept[index]);
}
await encode(framesDir, output);
const sample = kept[0];
const sharp = (await import("sharp")).default;
const first = await sharp(sample).metadata();
const file = await stat(output);
const report = {
  profile: { width: WIDTH, height: HEIGHT, fps: FPS, proportion: "24:7" },
  conventional1080p: { width: 1920, height: 1080, note: "3840 × 1120 is not 1080p. It is twice the classroom sheet on each edge and 40 pixels taller than 1080." },
  framesReceived: frames.length,
  framesReceived: frames.length,
  frames: kept.length,
  firstFrame: { width: first.width, height: first.height },
  bytes: file.size,
  output,
  notes,
};
await writeFile(path.join(outDir, "probe-report.json"), `${JSON.stringify(report, null, 2)}\n`);
await rm(framesDir, { recursive: true, force: true });
console.log(JSON.stringify(report, null, 2));

function encode(dir, target) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, [
      "-y", "-framerate", String(FPS), "-i", path.join(dir, "frame-%04d.jpg"),
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-movflags", "+faststart",
      target,
    ], { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`)));
  });
}
