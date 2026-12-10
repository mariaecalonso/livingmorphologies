/**
 * Renders the finished building film.
 * Preview stills: npx tsx scripts/export-cinematic-building.ts --preview
 * Full MP4:      npx tsx scripts/export-cinematic-building.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { CINE_FPS, CINE_FRAMES } from "../lib/render/cinematic-path";

const preview = process.argv.includes("--preview");
const outDir = path.join(process.cwd(), "data", "render");
mkdirSync(outDir, { recursive: true });

async function main() {
const browser = await puppeteer.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: true,
  defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
  protocolTimeout: 1_800_000,
  args: [
    "--use-angle=d3d11",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--enable-gpu",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--window-size=1280,720",
    "--js-flags=--max-old-space-size=8192",
  ],
});

const page = await browser.newPage();
page.setDefaultTimeout(0);
page.on("console", (message) => {
  const text = message.text();
  if (text.startsWith("[cine]") || message.type() === "error") console.log(text);
});
page.on("pageerror", (error) => console.log(`page ${error.message}`));

const url = `http://127.0.0.1:43141/render/cinematic${preview ? "?preview=1" : ""}`;
console.log(`opening ${url}`);
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });

type CineState = { phase: string; frame: number; frames: number; error: string | null; done: boolean; bytes: number };

if (preview) {
  await page.waitForFunction("window.__cinePreviewDone === true", { timeout: 0 });
  const state = await page.evaluate("window.__cine") as CineState;
  console.log(state);
  const shots = await page.evaluate("window.__cinePreviews") as { name: string; jpeg: string }[] | null;
  if (state?.error && !shots?.length) throw new Error(state.error);
  for (const shot of shots ?? []) {
    const comma = shot.jpeg.indexOf(",");
    const buffer = Buffer.from(shot.jpeg.slice(comma + 1), "base64");
    const file = path.join(outDir, `${shot.name}.jpg`);
    writeFileSync(file, buffer);
    console.log(`wrote ${file} (${buffer.length} bytes)`);
  }
} else {
  const framesDir = path.join(outDir, "cinematic-frames");
  mkdirSync(framesDir, { recursive: true });
  const { existsSync, statSync } = await import("node:fs");
  const total = CINE_FRAMES;
  let frame = 0;
  while (frame < total) {
    const file = path.join(framesDir, `frame-${String(frame).padStart(3, "0")}.jpg`);
    if (existsSync(file) && statSync(file).size > 20000) {
      frame += 1;
      continue;
    }
    try {
      await page.waitForFunction("window.__cineReady === true", { timeout: 0 });
      const jpeg = await page.evaluate(`window.__cineGrab(${frame})`) as string;
      const comma = jpeg.indexOf(",");
      const buffer = Buffer.from(jpeg.slice(comma + 1), "base64");
      if (buffer.length < 20000) throw new Error(`Frame ${frame} is only ${buffer.length} bytes.`);
      writeFileSync(file, buffer);
      if (frame % 15 === 0) console.log(`frame ${frame + 1} / ${total}`);
      frame += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/context was destroyed|Target closed|Execution context/i.test(message)) throw error;
      console.log(`page reloaded at frame ${frame}, resuming`);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 }).catch(() => undefined);
    }
  }
  const ffmpeg = "C:\\Users\\julie\\AppData\\Local\\Temp\\ffstatic\\node_modules\\ffmpeg-static\\ffmpeg.exe";
  const file = path.join(outDir, "cinematic-building.mp4");
  const { spawn } = await import("node:child_process");
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(ffmpeg, [
      "-y",
      "-framerate", String(CINE_FPS),
      "-i", path.join(framesDir, "frame-%03d.jpg"),
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      "-crf", "16",
      "-preset", "medium",
      "-movflags", "+faststart",
      file,
    ], { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", resolve);
  });
  if (code !== 0) throw new Error(`ffmpeg exited ${code}`);
  console.log(`wrote ${file}`);
}

await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
