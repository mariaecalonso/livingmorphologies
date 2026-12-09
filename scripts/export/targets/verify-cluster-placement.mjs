/**
 * One Cluster Placement slide.
 * Records the authored 30 second reconstruction from the live viewports,
 * then builds a 24:7 deck with a clean 7680 × 2240 plate.
 *
 *   npx --yes tsx scripts/export/targets/verify-cluster-placement.mjs
 */
import { mkdir, readFile, writeFile, appendFile, rm } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { DEMO_CHAPTERS } from "../../../lib/demo-workflow/chapters.ts";
import {
  FRAME,
  captureFrame,
  installExportFrame,
  launchExportBrowser,
  raiseExportResolution,
  withCaptureChrome,
} from "../capture.mjs";
import { createNavigator } from "../navigate.mjs";
import { buildWorkflowPages } from "../registry.mjs";
import { PNG_SCALE, hideAnimatedRegions } from "./presentation.mjs";
import { videoQualityProfile } from "./video-quality.mjs";
import {
  assembleDeck,
  extractEntry,
  listPackage,
  mp4DurationSeconds,
  pointsForBox,
  restoreEmbeddedFile,
  sha256,
  verifyEmbeddedImage,
} from "./presentation-package.mjs";
import { placeOverlay } from "./presentation.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const outDir = path.join(root, "exports", "verify", "cluster-placement-slide");
const evidence = path.join(outDir, "evidence");
const base = process.env.EXPORT_BASE ?? "http://127.0.0.1:43141";
const muxer = path.join(root, "node_modules", "mp4-muxer", "build", "mp4-muxer.js");
const durationMs = 30_000;
const holdMs = 3_000;

await mkdir(evidence, { recursive: true });
const pages = buildWorkflowPages();
const entry = pages.find((page) => page.title === "Cluster Placement");
if (!entry) throw new Error("Cluster Placement is not in the live registry.");

const { browser, page } = await launchExportBrowser({ deviceScaleFactor: PNG_SCALE, liftWebGlRatio: true, protocolTimeout: 1200000 });
page.setDefaultTimeout(600000);
page.setDefaultNavigationTimeout(180000);
const navigation = createNavigator(page, DEMO_CHAPTERS, { timeout: 180000, retries: 2, settleMs: 500 });
let measured = [];
let encoded = [];
try {
  await page.goto(`${base}/#demo-workflow`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector("#demo-workflow header button", { timeout: 120000 });
  await installExportFrame(page);
  await page.waitForFunction(() => document.querySelectorAll("#demo-workflow header button").length > 8, { timeout: 120000 });
  await navigation.prepare(entry);
  await page.waitForFunction(() => {
    const host = document.querySelector("[data-reconstruction]");
    const phase = host?.getAttribute("data-reconstruction");
    const caption = host?.textContent ?? "";
    const plan = document.querySelector('[data-view="plan"] canvas');
    const view = document.querySelector('[data-view="view"] canvas');
    if (caption.includes("could not be read")) return true;
    return (phase === "playing" || phase === "done") && plan?.width > 16 && view?.width > 16;
  }, { timeout: 240000 });
  const failed = await page.evaluate(() => document.querySelector("[data-reconstruction]")?.textContent?.includes("could not be read") ?? false);
  if (failed) throw new Error("The saved assembly could not be read, so the reconstruction did not play.");
  await raiseExportResolution(page, PNG_SCALE);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  await withCaptureChrome(page, async () => {
    measured = await page.evaluate(() => {
      const root = document.querySelector("#demo-workflow").getBoundingClientRect();
      const largest = (pane) => [...pane.querySelectorAll("canvas")].sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
      return ["plan", "view"].map((name) => {
        const pane = document.querySelector(`[data-view="${name}"]`);
        const canvas = largest(pane);
        const rect = canvas.getBoundingClientRect();
        return {
          name,
          x: rect.left - root.left,
          y: rect.top - root.top,
          w: rect.width,
          h: rect.height,
          bufferWidth: canvas.width,
          bufferHeight: canvas.height,
        };
      });
    });
  });
  await page.addScriptTag({ path: muxer });
  const files = { plan: path.join(outDir, "plan.mp4"), view: path.join(outDir, "perspective.mp4") };
  for (const file of Object.values(files)) await rm(file, { force: true });
  await page.exposeFunction("lmAppendMp4", async (name, b64) => {
    await appendFile(files[name], Buffer.from(b64, "base64"));
  });
  await page.exposeFunction("lmLog", (message) => process.stdout.write(`${message}\n`));
  const archival = videoQualityProfile();
  encoded = await page.evaluate(async (settings) => {
    const durationMs = settings.durationMs;
    const avcDecoderDescription = (data) => {
      let sps = null;
      let pps = null;
      let offset = 0;
      while (offset + 4 < data.length) {
        const length = (data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3];
        if (length <= 0 || offset + 4 + length > data.length) break;
        const nal = data.subarray(offset + 4, offset + 4 + length);
        const kind = nal[0] & 0x1f;
        if (kind === 7) sps = nal;
        if (kind === 8) pps = nal;
        offset += 4 + length;
      }
      if (!sps || !pps) return null;
      const record = new Uint8Array(11 + sps.length + pps.length);
      record[0] = 1;
      record[1] = sps[1];
      record[2] = sps[2];
      record[3] = sps[3];
      record[4] = 0xff;
      record[5] = 0xe1;
      record[6] = sps.length >> 8;
      record[7] = sps.length & 0xff;
      record.set(sps, 8);
      const at = 8 + sps.length;
      record[at] = 1;
      record[at + 1] = pps.length >> 8;
      record[at + 2] = pps.length & 0xff;
      record.set(pps, at + 3);
      return record.buffer;
    };
    const largest = (pane) => [...pane.querySelectorAll("canvas")].sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
    const sources = ["plan", "view"].map((name) => {
      const canvas = largest(document.querySelector(`[data-view="${name}"]`));
      const width = canvas.width - (canvas.width % 2);
      const height = canvas.height - (canvas.height % 2);
      const copy = document.createElement("canvas");
      copy.width = width;
      copy.height = height;
      return { name, canvas, copy, width, height, context: copy.getContext("2d", { alpha: false }) };
    });
    const bitrateFor = (width, height) => Math.round(settings.referenceBitrate * settings.bitrateFactor * (width * height) / settings.referencePixels);
    const codecs = settings.codecCandidates;
    const tracks = [];
    for (const source of sources) {
      const base = {
        width: source.width,
        height: source.height,
        bitrate: bitrateFor(source.width, source.height),
        framerate: 30,
        avc: { format: "avc" },
        hardwareAcceleration: settings.hardwareAcceleration,
        latencyMode: settings.latencyMode,
      };
      let codec = "";
      for (const candidate of codecs) {
        const supported = await VideoEncoder.isConfigSupported({ ...base, codec: candidate });
        if (supported.supported) {
          codec = candidate;
          break;
        }
      }
      if (!codec) throw new Error(`No H.264 encoder for ${source.width}×${source.height}.`);
      const target = new Mp4Muxer.ArrayBufferTarget();
      const muxer = new Mp4Muxer.Muxer({
        target,
        fastStart: "in-memory",
        firstTimestampBehavior: "offset",
        video: { codec: "avc", width: source.width, height: source.height },
      });
      let described = false;
      let cachedDescription = null;
      let chain = Promise.resolve();
      const encoder = new VideoEncoder({
        output: (chunk, meta) => {
          chain = chain.then(async () => {
            const incoming = meta?.decoderConfig ?? null;
            if (incoming?.description) {
              described = true;
              cachedDescription = incoming.description;
            }
            let description = incoming?.description ?? cachedDescription;
            if (!description) {
              const bytes = new Uint8Array(chunk.byteLength);
              await chunk.copyTo(bytes);
              description = avcDecoderDescription(bytes);
              if (description) cachedDescription = description;
            }
            if (!description) throw new Error("The H.264 encoder did not provide a decoder description.");
            muxer.addVideoChunk(chunk, {
              ...meta,
              decoderConfig: {
                codec,
                description,
                colorSpace: incoming?.colorSpace ?? { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false },
              },
            });
          });
        },
        error: (error) => { throw error; },
      });
      encoder.configure({ ...base, codec });
      tracks.push({ ...source, codec, bitrate: base.bitrate, target, muxer, encoder, frames: 0, described: () => described, done: () => chain });
    }
    const replay = [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Replay");
    if (!replay) throw new Error("The reconstruction replay control is not on the page.");
    const originalNow = performance.now.bind(performance);
    const originalFrame = window.requestAnimationFrame.bind(window);
    let frozenAt = null;
    let offset = 0;
    let freezeReal = 0;
    const virtualNow = () => (frozenAt != null ? frozenAt : originalNow() - offset);
    performance.now = () => virtualNow();
    window.requestAnimationFrame = (callback) => originalFrame(() => callback(virtualNow()));
    const hold = (paused) => {
      const real = originalNow();
      if (paused && frozenAt == null) {
        frozenAt = real - offset;
        freezeReal = real;
      } else if (!paused && frozenAt != null) {
        offset += real - freezeReal;
        frozenAt = null;
      }
    };
    const paint = () => new Promise((resolve) => originalFrame(() => originalFrame(resolve)));
    const fps = 30;
    const frameCount = Math.round((durationMs / 1000) * fps);
    await window.lmLog(`encoder ${tracks.map((track) => `${track.name} ${track.width}x${track.height} ${track.codec} ${track.bitrate}`).join(" | ")}`);
    hold(true);
    replay.click();
    await paint();
    for (let index = 0; index < frameCount; index += 1) {
      if (index > 0) {
        hold(false);
        const slice = performance.now();
        while (performance.now() - slice < 1000 / fps) {
          await new Promise((resolve) => originalFrame(resolve));
        }
        hold(true);
        await paint();
      }
      const timestamp = index === frameCount - 1 ? durationMs * 1000 : Math.round((index / fps) * 1_000_000);
      for (const track of tracks) {
        while (track.encoder.encodeQueueSize > 6) {
          await new Promise((resolve) => setTimeout(resolve, 8));
        }
        track.context.drawImage(track.canvas, 0, 0, track.width, track.height);
        const frame = new VideoFrame(track.copy, { timestamp, duration: Math.round(1_000_000 / fps) });
        track.encoder.encode(frame, { keyFrame: index % fps === 0 });
        frame.close();
        track.frames += 1;
      }
      if (index % fps === 0) {
        const phase = document.querySelector("[data-reconstruction]")?.getAttribute("data-reconstruction");
        await window.lmLog(`frame ${index} ${phase ?? "unknown"}`);
      }
    }
    performance.now = originalNow;
    window.requestAnimationFrame = originalFrame;
    for (const track of tracks) {
      await track.encoder.flush();
      await track.done();
      track.encoder.close();
      track.muxer.finalize();
      const bytes = new Uint8Array(track.target.buffer);
      const step = 512 * 1024;
      for (let offset = 0; offset < bytes.length; offset += step) {
        let binary = "";
        const slice = bytes.subarray(offset, Math.min(bytes.length, offset + step));
        const piece = 0x8000;
        for (let index = 0; index < slice.length; index += piece) {
          binary += String.fromCharCode(...slice.subarray(index, index + piece));
        }
        await window.lmAppendMp4(track.name, btoa(binary));
      }
    }
    return tracks.map((track) => ({
      name: track.name,
      width: track.width,
      height: track.height,
      frames: track.frames,
      codec: track.codec,
      bitrate: track.bitrate,
      bytes: track.target.buffer.byteLength,
      decoderConfigFromEncoder: track.described(),
    }));
  }, { durationMs, ...archival });
  console.log(JSON.stringify(encoded));
  await withCaptureChrome(page, async () => {
    const hidden = await hideAnimatedRegions(page, ['[data-view="plan"] canvas', '[data-view="view"] canvas']);
    if (hidden < 2) throw new Error(`Expected to hide both placement views, hid ${hidden}.`);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await captureFrame(page, { format: "png", file: path.join(outDir, "background.png") });
  });
} finally {
  await browser.close();
}

const backgroundPath = path.join(outDir, "background.png");
const backgroundInfo = await sharp(backgroundPath).metadata();
if (backgroundInfo.width !== FRAME.width * PNG_SCALE || backgroundInfo.height !== FRAME.height * PNG_SCALE) {
  throw new Error(`Clean plate is ${backgroundInfo.width}×${backgroundInfo.height}.`);
}

const videos = [];
for (const box of measured) {
  const file = path.join(outDir, box.name === "plan" ? "plan.mp4" : "perspective.mp4");
  const data = await readFile(file);
  const place = placeOverlay(box, null);
  const points = pointsForBox(box);
  videos.push({
    id: box.name === "plan" ? "plan" : "perspective",
    file,
    name: box.name === "plan" ? "Placement plan" : "Placement perspective",
    ...points,
    place,
    box,
    bytes: data.length,
    sha256: sha256(data),
    durationSeconds: mp4DurationSeconds(data),
  });
}

const deck = path.join(outDir, "cluster-placement.pptx");
const assembled = await assembleDeck({
  deck,
  background: backgroundPath,
  videos: videos.map((video) => ({
    file: video.file,
    name: video.name,
    left: video.left,
    top: video.top,
    width: video.width,
    height: video.height,
  })),
});

const before = await listPackage(deck);
const pngEntry = before.find((item) => item.name === "ppt/media/image1.png")
  ?? before.find((item) => item.name.startsWith("ppt/media/") && item.name.endsWith(".png"));
const mp4Entries = before.filter((item) => item.name.startsWith("ppt/media/") && item.name.endsWith(".mp4"));
if (!pngEntry) throw new Error("The package has no background PNG.");
await restoreEmbeddedFile(deck, pngEntry.name, backgroundPath);
for (const entry of mp4Entries) {
  const extracted = path.join(evidence, `before-${path.basename(entry.name)}`);
  await extractEntry(deck, entry.name, extracted);
  const packed = sha256(await readFile(extracted));
  const source = videos.find((video) => video.sha256 === packed) ?? videos.find((video) => video.bytes === entry.bytes);
  if (source && packed !== source.sha256) await restoreEmbeddedFile(deck, entry.name, source.file);
}
const imageCheck = await verifyEmbeddedImage(deck, pngEntry.name, {
  width: FRAME.width * PNG_SCALE,
  height: FRAME.height * PNG_SCALE,
  source: backgroundPath,
});
const mediaCheck = [];
for (const entry of mp4Entries) {
  const extracted = path.join(evidence, `packed-${path.basename(entry.name)}`);
  await extractEntry(deck, entry.name, extracted);
  const data = await readFile(extracted);
  const digest = sha256(data);
  const source = videos.find((video) => video.sha256 === digest) ?? videos.find((video) => video.bytes === data.length);
  mediaCheck.push({
    entry: entry.name,
    sha256: digest,
    source: source?.id ?? null,
    matchesSource: source ? digest === source.sha256 : false,
    durationSeconds: mp4DurationSeconds(data),
    bytes: data.length,
  });
}
const relCheck = await listPackage(deck);
const relNames = relCheck.filter((item) => item.name.endsWith(".rels"));
let externalLinks = false;
for (const rel of relNames) {
  const dest = path.join(evidence, rel.name.replaceAll("/", "-"));
  await extractEntry(deck, rel.name, dest);
  const text = await readFile(dest, "utf8");
  if (/TargetMode="External"|file:\/\//i.test(text)) externalLinks = true;
}

const play = await new Promise((resolve) => {
  const child = spawn("powershell.exe", [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    path.join(root, "scripts", "export", "targets", "play-workflow-slide.ps1"),
    "-Deck",
    deck,
    "-Evidence",
    evidence,
    "-Delays",
    "1000,10000,20000,28000,34000",
  ], { windowsHide: false });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  child.on("close", (code) => resolve({ code, stdout, stderr }));
});

let playback = { verifiedInSlideshow: false, error: play.stderr.slice(0, 1500) };
if (play.code === 0) {
  const parsed = JSON.parse(play.stdout);
  const hashes = [];
  for (const shot of parsed.shots) {
    hashes.push(sha256(await readFile(shot)));
  }
  playback = {
    verifiedInSlideshow: true,
    mode: parsed.mode,
    slideWidth: parsed.slideWidth,
    slideHeight: parsed.slideHeight,
    captures: parsed.shots,
    distinctFrames: new Set(hashes).size,
    note: "Captured from the PowerPoint slideshow window at 1s, 10s, 20s, 28s, and 34s. 28s is inside the final three-second hold. 34s is after the video has ended.",
  };
}

const manifest = {
  generatedAt: new Date().toISOString(),
  directory: outDir,
  page: "Cluster Placement",
  reconstruction: { durationMs, holdMs, loop: false, seed: 20261126 },
  background: imageCheck,
  videos: videos.map(({ file, ...video }) => ({ ...video, file: path.basename(file) })),
  encoded,
  assembly: assembled,
  package: { externalLinks, media: mediaCheck, offline: !externalLinks && imageCheck.matchesSource && mediaCheck.every((item) => item.matchesSource) },
  playback,
  limitations: [],
};
await writeFile(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify({
  deck,
  image: imageCheck,
  media: mediaCheck,
  playback: playback.verifiedInSlideshow ? playback.distinctFrames : playback.error,
}, null, 2));
if (!imageCheck.matchesDimensions || !imageCheck.matchesSource || externalLinks || mediaCheck.some((item) => !item.matchesSource)) process.exitCode = 1;
