/**
 * One Workflow overview slide.
 * Clean 7680 × 2240 plate, live GIF boxes, original GIF bytes embedded.
 * Writes only under exports/verify/workflow-overview-slide.
 *
 *   npx --yes tsx scripts/export/targets/verify-workflow-slide.mjs
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import sharp from "sharp";
import { fileURLToPath } from "node:url";
import {
  FRAME,
  captureFrame,
  installExportFrame,
  launchExportBrowser,
  withCaptureChrome,
} from "../capture.mjs";
import { PNG_SCALE, SHEET_RATIO, VERIFICATION_SLIDE, hideAnimatedRegions, placeOverlay, platePixels, playbackForSlide, slideEmus, slideInches } from "./presentation.mjs";
import { buildPictureSlide } from "./pptx-slide.mjs";
import { readZip } from "./zip-store.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const outDir = path.join(root, "exports", "verify", "workflow-overview-slide");
const base = process.env.EXPORT_BASE ?? "http://127.0.0.1:43141";
const films = [
  {
    id: "wf-film-research",
    fileName: "physarum-growth.gif",
    source: path.join(root, "public", "assets", "skill0", "physarum-growth.gif"),
    selector: '#demo-workflow img[src*="physarum-growth"]',
    contentType: "image/gif",
    loop: true,
  },
  {
    id: "wf-film-generative",
    fileName: "void-growth-2.gif",
    source: path.join(root, "public", "assets", "skill0", "void-growth-2.gif"),
    selector: '#demo-workflow img[src*="void-growth-2"]',
    contentType: "image/gif",
    loop: true,
  },
];

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function gifTiming(buffer) {
  const delays = [];
  let loop = null;
  for (let index = 0; index < buffer.length - 10; index += 1) {
    if (buffer[index] === 0x21 && buffer[index + 1] === 0xff) {
      const size = buffer[index + 2];
      const label = buffer.slice(index + 3, index + 3 + size).toString("ascii");
      if (label.startsWith("NETSCAPE")) {
        const sub = index + 3 + size;
        if (buffer[sub] === 3) loop = buffer.readUInt16LE(sub + 2);
      }
    }
    if (buffer[index] === 0x21 && buffer[index + 1] === 0xf9 && buffer[index + 2] === 4) {
      delays.push(buffer.readUInt16LE(index + 4) * 10);
    }
  }
  return { loop, frames: delays.length, delaysMs: delays, durationMs: delays.reduce((sum, delay) => sum + delay, 0) };
}

function extractRect(rect, width, height) {
  const left = Math.max(0, rect.x);
  const top = Math.max(0, rect.y);
  const right = Math.min(width, rect.x + rect.w);
  const bottom = Math.min(height, rect.y + rect.h);
  return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

async function meanAbsDiff(left, right, rect) {
  const meta = await sharp(left).metadata();
  const area = extractRect(rect, meta.width, meta.height);
  const a = await sharp(left).extract(area).raw().toBuffer({ resolveWithObject: true });
  const b = await sharp(right).extract(area).raw().toBuffer({ resolveWithObject: true });
  const length = Math.min(a.data.length, b.data.length);
  let sum = 0;
  let changed = 0;
  const channels = a.info.channels;
  for (let index = 0; index < length; index += channels) {
    let pixel = 0;
    for (let channel = 0; channel < Math.min(3, channels); channel += 1) {
      pixel += Math.abs(a.data[index + channel] - b.data[index + channel]);
    }
    sum += pixel / 3;
    if (pixel / 3 > 24) changed += 1;
  }
  const pixels = length / channels;
  return { mean: sum / pixels, changedFraction: changed / pixels };
}

function diffBounds(a, b, info, window) {
  const { width, channels } = info;
  let minX = window.x + window.w;
  let minY = window.y + window.h;
  let maxX = window.x;
  let maxY = window.y;
  let changed = 0;
  for (let y = window.y; y < window.y + window.h; y += 1) {
    for (let x = window.x; x < window.x + window.w; x += 1) {
      const index = (y * width + x) * channels;
      let pixel = 0;
      for (let channel = 0; channel < 3; channel += 1) pixel += Math.abs(a[index + channel] - b[index + channel]);
      if (pixel / 3 > 24) {
        changed += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (!changed) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, changed };
}

function runPowerShell(script, args) {
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args], { windowsHide: false });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

await mkdir(outDir, { recursive: true });
const evidence = path.join(outDir, "evidence");
await mkdir(evidence, { recursive: true });

const { browser, page } = await launchExportBrowser({ deviceScaleFactor: PNG_SCALE, liftWebGlRatio: true });
let measured = [];
try {
  await page.goto(`${base}/#demo-workflow`, { waitUntil: "networkidle0", timeout: 180000 });
  await page.waitForSelector("#demo-workflow", { timeout: 90000 });
  await installExportFrame(page);
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll("#demo-workflow img")];
    const ready = (token) => images.some((img) => (img.currentSrc || img.src).includes(token) && img.complete && img.naturalWidth > 0);
    return ready("physarum-growth") && ready("void-growth-2") && ready("chapter-steps-membrane");
  }, { timeout: 60000 });
  await new Promise((resolve) => setTimeout(resolve, 800));

  await withCaptureChrome(page, async () => {
    measured = await page.evaluate(() => {
      const root = document.querySelector("#demo-workflow").getBoundingClientRect();
      return [...document.querySelectorAll("#demo-workflow img")].filter((img) => /physarum-growth|void-growth-2/.test(img.currentSrc || img.src)).map((img) => {
        const rect = img.getBoundingClientRect();
        const scale = Math.min(rect.width / img.naturalWidth, rect.height / img.naturalHeight);
        const paintedW = img.naturalWidth * scale;
        const paintedH = img.naturalHeight * scale;
        return {
          src: img.currentSrc || img.src,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          element: {
            x: rect.left - root.left,
            y: rect.top - root.top,
            w: rect.width,
            h: rect.height,
          },
          painted: {
            x: rect.left - root.left + (rect.width - paintedW) / 2,
            y: rect.top - root.top + (rect.height - paintedH) / 2,
            w: paintedW,
            h: paintedH,
          },
        };
      });
    });
    if (measured.length !== 2) throw new Error(`Expected 2 GIF elements, found ${measured.length}.`);
    const reference = path.join(evidence, "with-films.png");
    await captureFrame(page, { format: "png", file: reference });
    const hidden = await hideAnimatedRegions(page, VERIFICATION_SLIDE.omitSelectors);
    if (hidden !== 2) throw new Error(`Expected to hide 2 GIF elements, hid ${hidden}.`);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await captureFrame(page, { format: "png", file: path.join(outDir, "background.png") });
  });
} finally {
  await browser.close();
}

const backgroundPath = path.join(outDir, "background.png");
const backgroundInfo = await sharp(backgroundPath).metadata();
if (backgroundInfo.width !== FRAME.width * PNG_SCALE || backgroundInfo.height !== FRAME.height * PNG_SCALE) {
  throw new Error(`Clean plate is ${backgroundInfo.width}×${backgroundInfo.height}, expected ${FRAME.width * PNG_SCALE}×${FRAME.height * PNG_SCALE}.`);
}

const referencePath = path.join(evidence, "with-films.png");
const referenceRaw = await sharp(referencePath).raw().toBuffer({ resolveWithObject: true });
const cleanRaw = await sharp(backgroundPath).raw().toBuffer({ resolveWithObject: true });
const overlays = [];
const alignment = [];
for (const film of films) {
  const live = measured.find((item) => item.src.includes(film.fileName));
  if (!live) throw new Error(`No mounted element for ${film.fileName}.`);
  const box = live.painted;
  const place = placeOverlay(box, { x: 0, y: 0, w: 1, h: 1 });
  const pixels = platePixels(box);
  const window = {
    x: Math.max(0, pixels.x - 16),
    y: Math.max(0, pixels.y - 16),
    w: Math.min(backgroundInfo.width - Math.max(0, pixels.x - 16), pixels.w + 32),
    h: Math.min(backgroundInfo.height - Math.max(0, pixels.y - 16), pixels.h + 32),
  };
  const bounds = diffBounds(referenceRaw.data, cleanRaw.data, referenceRaw.info, window);
  const inside = await meanAbsDiff(referencePath, backgroundPath, pixels);
  const data = await readFile(film.source);
  const timing = gifTiming(data);
  overlays.push({
    id: film.id,
    fileName: film.fileName,
    contentType: film.contentType,
    data,
    place,
    sourceBytes: data.length,
    sourceSha256: sha256(data),
    timing,
    playback: playbackForSlide({ loop: film.loop, powerpoint: { startMs: 0, hold: "loop" }, durationMs: timing.durationMs }),
    live: { element: live.element, painted: live.painted, natural: { width: live.naturalWidth, height: live.naturalHeight } },
    platePixels: pixels,
    removal: { meanAbsDiff: inside.mean, changedFraction: inside.changedFraction, diffBounds: bounds },
  });
  alignment.push({
    id: film.id,
    plate: pixels,
    diffBounds: bounds,
    edgeErrorPx: bounds ? {
      left: bounds.x - pixels.x,
      top: bounds.y - pixels.y,
      right: (bounds.x + bounds.w) - (pixels.x + pixels.w),
      bottom: (bounds.y + bounds.h) - (pixels.y + pixels.h),
    } : null,
  });
}

const pptx = buildPictureSlide({
  background: await readFile(backgroundPath),
  overlays,
});
const pptxPath = path.join(outDir, "workflow-overview.pptx");
throw new Error("PowerPoint rejected the hand-built package. The verification deck is assembled by scripts/export/targets/assemble-workflow-slide.ps1, then the background part is restored from background.png.");

const packed = readZip(pptx);
const relTexts = packed.filter((entry) => entry.name.endsWith(".rels")).map((entry) => entry.data.toString("utf8"));
const externalLinks = relTexts.some((text) => /TargetMode="External"|file:\/\//i.test(text));
const presentationXml = packed.find((entry) => entry.name === "ppt/presentation.xml").data.toString("utf8");
const sizeMatch = presentationXml.match(/cx="(\d+)" cy="(\d+)"/);
const widthEmu = Number(sizeMatch[1]);
const heightEmu = Number(sizeMatch[2]);
const { widthEmu: expectedWidth, heightEmu: expectedHeight } = slideEmus();
const embedded = overlays.map((overlay) => {
  const entry = packed.find((item) => item.name === `ppt/media/${overlay.fileName}`);
  return {
    id: overlay.id,
    part: entry?.name ?? null,
    bytes: entry?.data.length ?? 0,
    sha256: entry ? sha256(entry.data) : null,
    matchesSource: entry ? sha256(entry.data) === overlay.sourceSha256 : false,
    loopInFile: overlay.timing.loop,
    durationMs: overlay.timing.durationMs,
    frames: overlay.timing.frames,
  };
});

const playbackScript = path.join(evidence, "slideshow.ps1");
await writeFile(playbackScript, `
param([string]$Deck, [string]$Dir)
$ErrorActionPreference = "Stop"
$ppt = New-Object -ComObject PowerPoint.Application
$ppt.Visible = -1
$pres = $ppt.Presentations.Open($Deck, $true, $false, $true)
try {
  $shapes = @()
  foreach ($shape in $pres.Slides.Item(1).Shapes) {
    $link = ""
    try { $link = [string]$shape.LinkFormat.SourceFullName } catch { $link = "" }
    $shapes += [pscustomobject]@{ Name = [string]$shape.Name; Type = [int]$shape.Type; Link = $link; Left = [double]$shape.Left; Top = [double]$shape.Top; Width = [double]$shape.Width; Height = [double]$shape.Height }
  }
  $pres.SlideShowSettings.ShowType = 2
  $pres.SlideShowSettings.AdvanceMode = 1
  $show = $pres.SlideShowSettings.Run()
  Start-Sleep -Milliseconds 700
  $window = $pres.SlideShowWindow
  $window.Left = 20
  $window.Top = 20
  $window.Width = 960
  $window.Height = 280
  Start-Sleep -Milliseconds 400
  Add-Type -AssemblyName System.Drawing
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LmSlideShot {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
}
"@
  $hwnd = [IntPtr]$window.HWND
  $rect = New-Object LmSlideShot+RECT
  [LmSlideShot]::GetClientRect($hwnd, [ref]$rect) | Out-Null
  $origin = New-Object LmSlideShot+POINT
  [LmSlideShot]::ClientToScreen($hwnd, [ref]$origin) | Out-Null
  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  $times = 400, 1600, 3200, 5600, 8200
  $shots = @()
  foreach ($delay in $times) {
    Start-Sleep -Milliseconds 500
    $bmp = New-Object System.Drawing.Bitmap $width, $height
    $graphics = [System.Drawing.Graphics]::FromImage($bmp)
    $graphics.CopyFromScreen($origin.X, $origin.Y, 0, 0, $bmp.Size)
    $file = Join-Path $Dir ("slideshow-{0}.png" -f $delay)
    $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $bmp.Dispose()
    $shots += $file
  }
  $result = [pscustomobject]@{
    mode = "windowed slideshow"
    client = [pscustomobject]@{ x = $origin.X; y = $origin.Y; w = $width; h = $height }
    shapes = $shapes
    shots = $shots
  }
  $result | ConvertTo-Json -Depth 5
} finally {
  try { $pres.SlideShowWindow.View.Exit() } catch {}
  $pres.Close()
  $ppt.Quit()
}
`);

const playbackRun = await runPowerShell(playbackScript, [pptxPath, evidence]);
let playback = { available: true, application: "Microsoft PowerPoint", exitCode: playbackRun.code, error: playbackRun.stderr.slice(0, 2000) };
if (playbackRun.code === 0) {
  const parsed = JSON.parse(playbackRun.stdout);
  const shots = parsed.shots.map((file) => file);
  const regions = [];
  for (const overlay of overlays) {
    const hashes = [];
    for (const shot of shots) {
      const info = await sharp(shot).metadata();
      const rect = extractRect({
        x: Math.round(overlay.place.x / widthEmu * info.width),
        y: Math.round(overlay.place.y / heightEmu * info.height),
        w: Math.max(1, Math.round(overlay.place.cx / widthEmu * info.width)),
        h: Math.max(1, Math.round(overlay.place.cy / heightEmu * info.height)),
      }, info.width, info.height);
      const crop = await sharp(shot).extract(rect).raw().toBuffer();
      hashes.push(sha256(crop));
    }
    regions.push({
      id: overlay.id,
      distinctFrames: new Set(hashes).size,
      samples: hashes.length,
      playing: new Set(hashes).size > 1,
    });
  }
  playback = {
    ...playback,
    verifiedInSlideshow: true,
    mode: parsed.mode,
    client: parsed.client,
    clientAspect: parsed.client.w / parsed.client.h,
    shapes: parsed.shapes,
    regions,
    note: "Distinct crops across the slideshow captures mean the GIF frames changed while the slide was showing. This is application playback, not a reading of the package.",
  };
} else {
  playback.verifiedInSlideshow = false;
  playback.note = "PowerPoint did not complete a slideshow capture. Package inspection is separate and does not prove playback.";
}

const inches = slideInches();
const manifest = {
  generatedAt: new Date().toISOString(),
  directory: outDir,
  files: {
    presentation: pptxPath,
    background: backgroundPath,
    presentationBytes: pptx.length,
    backgroundBytes: (await readFile(backgroundPath)).length,
  },
  slide: {
    widthEmu,
    heightEmu,
    widthIn: inches.widthIn,
    heightIn: inches.heightIn,
    ratio: widthEmu / heightEmu,
    expectedRatio: SHEET_RATIO[0] / SHEET_RATIO[1],
    ratioMatches: widthEmu === expectedWidth && heightEmu === expectedHeight && widthEmu * SHEET_RATIO[1] === heightEmu * SHEET_RATIO[0],
  },
  background: {
    widthPx: backgroundInfo.width,
    heightPx: backgroundInfo.height,
    hidden: VERIFICATION_SLIDE.omitSelectors,
  },
  overlays: overlays.map(({ data, ...overlay }) => overlay),
  alignment,
  package: {
    externalLinks,
    embedded,
    offline: !externalLinks && embedded.every((item) => item.matchesSource),
  },
  playback,
  limitations: [
    "The two GIF files keep their own frame delays and Netscape loop count. PowerPoint is not given a shared clock.",
    "A loop count of 0 in the GIF means the file asks to repeat. Slideshow captures can show that frames change. They do not by themselves prove the repeat continues after the first cycle.",
    "Other overview films stay in the plate and may still be moving. Only the two GIF images were hidden.",
    "Inventory coordinates were not used.",
  ],
};
await writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({
  pptx: pptxPath,
  bytes: pptx.length,
  ratioMatches: manifest.slide.ratioMatches,
  embedded: embedded.map((item) => ({ id: item.id, matchesSource: item.matchesSource, loop: item.loopInFile })),
  alignment: alignment.map((item) => item.edgeErrorPx),
  playback: playback.verifiedInSlideshow ? playback.regions : playback.note,
}, null, 2));
if (!manifest.slide.ratioMatches || externalLinks || embedded.some((item) => !item.matchesSource)) process.exitCode = 1;
