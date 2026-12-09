/**
 * One Rendering slide.
 * The catalogue supplies the image files. The authored beat list supplies the order and timing.
 * The pictures stay individual files. Nothing is written into the PDF or PNG archives.
 *
 *   npx --yes tsx scripts/export/targets/verify-rendering-slide.mjs
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { DEMO_CHAPTERS } from "../../../lib/demo-workflow/chapters.ts";
import { FRAME, captureFrame, installExportFrame, launchExportBrowser, withCaptureChrome } from "../capture.mjs";
import { createNavigator } from "../navigate.mjs";
import { buildWorkflowPages } from "../registry.mjs";
import { PNG_SCALE, SHEET_RATIO, slidePoints } from "./presentation.mjs";
import { containFrame, loadRenderingSequence } from "./rendering-sequence.mjs";
import {
  assembleDeck,
  listPackage,
  pointsForBox,
  restoreShapeImages,
  sha256,
  verifyEmbeddedImage,
} from "./presentation-package.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const out = path.join(root, "exports", "verify", "rendering-slide");
const deck = path.join(out, "rendering.pptx");
const base = process.env.EXPORT_BASE ?? "http://127.0.0.1:43141";

await mkdir(out, { recursive: true });
const sequence = await loadRenderingSequence(root);
const pages = buildWorkflowPages();
const entry = pages.find((page) => page.title === "Rendering");
if (!entry) throw new Error("Rendering is not in the live registry.");

const reusePlate = process.env.RENDER_REUSE_PLATE === "1";
let viewport;
if (reusePlate) {
  viewport = JSON.parse(await readFile(path.join(out, "assembly.json"), "utf8")).viewport;
} else {
const { browser, page } = await launchExportBrowser({ deviceScaleFactor: PNG_SCALE, protocolTimeout: 600000 });
page.setDefaultTimeout(180000);
page.setDefaultNavigationTimeout(180000);
const navigation = createNavigator(page, DEMO_CHAPTERS, { timeout: 180000, retries: 2, settleMs: 500 });
try {
  await page.goto(`${base}/#demo-workflow`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector("#demo-workflow header button", { timeout: 120000 });
  await installExportFrame(page);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  await page.evaluate(() => document.querySelector("[data-demo-root]")?.setAttribute("data-held", "true"));
  await page.waitForFunction(() => document.querySelectorAll("#demo-workflow header button").length > 8, { timeout: 120000 });
  await navigation.prepare(entry);
  await page.waitForFunction(() => {
    const image = document.querySelector("[data-part='rendering'] img");
    return Boolean(image && image.complete && image.naturalWidth > 0);
  }, { timeout: 120000 });
  viewport = await page.evaluate(() => {
    const root = document.querySelector("#demo-workflow");
    const node = document.querySelector("[data-part='rendering'] img")?.parentElement;
    const base = root.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    const scale = base.width / root.offsetWidth || 1;
    return {
      x: (rect.left - base.left) / scale,
      y: (rect.top - base.top) / scale,
      w: rect.width / scale,
      h: rect.height / scale,
    };
  });
  if (viewport.w < 12 || viewport.h < 12) throw new Error("The rendering viewport has no live box.");
  await page.evaluate(() => {
    for (const image of document.querySelectorAll("[data-part='rendering'] img")) image.style.visibility = "hidden";
    const cursor = document.querySelector("[data-part='rendering'] span[aria-hidden='true']");
    if (cursor) cursor.style.visibility = "hidden";
    for (const node of document.querySelectorAll("[data-part='rendering'] footer strong, [data-part='rendering'] footer span, [data-part='rendering'] footer p")) node.textContent = "";
  });
  await withCaptureChrome(page, async () => {
    await captureFrame(page, { format: "png", file: path.join(out, "background.png") });
  });
} finally {
  await browser.close();
}
}

const background = await sharp(path.join(out, "background.png")).metadata();
if (background.width !== FRAME.width * PNG_SCALE || background.height !== FRAME.height * PNG_SCALE) {
  throw new Error(`Background is ${background.width}×${background.height}.`);
}

const shows = new Map();
for (const span of sequence.spans) {
  const list = shows.get(span.id) ?? [];
  list.push({ startMs: span.startMs, endMs: span.endMs });
  shows.set(span.id, list);
}
const pictures = [];
for (const [id, intervals] of shows) {
  const record = sequence.images.find((item) => item.id === id);
  const file = path.join(root, "public", "rendering", "media", record.media.file);
  const info = await sharp(file).metadata();
  const frame = containFrame(viewport, info.width, info.height);
  const placed = pointsForBox(frame);
  pictures.push({
    id,
    file,
    name: id,
    ...placed,
    frame,
    pixels: { width: info.width, height: info.height },
    shows: intervals,
  });
}

const assembled = await assembleDeck({
  deck,
  background: path.join(out, "background.png"),
  pictures,
  trailingBlankSlide: true,
});
const restored = await restoreShapeImages(deck, [
  { name: "Background", file: path.join(out, "background.png") },
  ...pictures.map((picture) => ({ name: picture.name, file: picture.file })),
]);
const checks = [];
for (const item of restored) {
  if (item.name === "Background") {
    checks.push(await verifyEmbeddedImage(deck, item.entry, {
      width: FRAME.width * PNG_SCALE,
      height: FRAME.height * PNG_SCALE,
      source: path.join(out, "background.png"),
    }));
    continue;
  }
  const picture = pictures.find((entry) => entry.name === item.name);
  checks.push(await verifyEmbeddedImage(deck, item.entry, {
    width: picture.pixels.width,
    height: picture.pixels.height,
    source: picture.file,
  }));
}
if (checks.some((item) => !item.matchesDimensions || !item.matchesSource)) {
  throw new Error(`Embedded image bytes do not match the originals: ${JSON.stringify(checks)}`);
}
const packageParts = await listPackage(deck);
const external = packageParts.filter((part) => part.name.endsWith(".rels"));
const points = slidePoints();
const ratio = points.widthPt / points.heightPt;
if (Math.abs(ratio - SHEET_RATIO[0] / SHEET_RATIO[1]) > 1e-9) throw new Error("The slide is not 24:7.");

const samples = sequence.spans.map((span) => ({
  at: span.startMs + Math.min(400, span.endMs == null ? 400 : Math.max(50, (span.endMs - span.startMs) / 2)),
  id: span.id,
}));
const gap = sequence.events.find((event, index) => !event.id && sequence.events[index + 1]);
if (gap) {
  const next = sequence.events[sequence.events.indexOf(gap) + 1];
  samples.push({ at: Math.round((gap.at + next.at) / 2), id: null });
}
samples.push({ at: sequence.durationMs + 8000, id: sequence.spans.at(-1).id });

await writeFile(path.join(out, "assembly.json"), `${JSON.stringify({
  viewport,
  sequence: {
    leadMs: sequence.leadMs,
    beatCount: sequence.beatCount,
    catalogueCount: sequence.catalogueCount,
    durationMs: sequence.durationMs,
    visited: [...shows.keys()],
    spans: sequence.spans,
  },
  pictures: await Promise.all(pictures.map(async (picture) => ({
    id: picture.id,
    width: picture.pixels.width,
    height: picture.pixels.height,
    frame: picture.frame,
    shows: picture.shows,
    sha256: sha256(await readFile(picture.file)),
  }))),
  assembled,
  checks,
  external: external.map((part) => part.name),
  samples,
  deckSha256: sha256(await readFile(deck)),
}, null, 2)}\n`);

console.log(JSON.stringify({
  viewport,
  beats: sequence.beatCount,
  catalogue: sequence.catalogueCount,
  visited: pictures.length,
  durationMs: sequence.durationMs,
  images: checks.every((item) => item.matchesSource && item.matchesDimensions),
  samples: samples.map((sample) => sample.at),
}, null, 2));
