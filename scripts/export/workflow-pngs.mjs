/**
 * High-resolution PNG export of the finalized Workflow pages.
 * Renders the live sheet at 4× (7680 × 2240). Does not scale the PDFs.
 *
 *   npx --yes tsx scripts/export/workflow-pngs.mjs
 *   WORKFLOW_EXPORT_TITLES="Final View|Void and Enclosure" npx --yes tsx scripts/export/workflow-pngs.mjs
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { DEMO_CHAPTERS } from "../../lib/demo-workflow/chapters.ts";
import {
  FRAME,
  captureFrame,
  installExportFrame,
  launchExportBrowser,
  measureCanvases,
  raiseExportResolution,
  settleFrame,
  uiClick,
  waitForMembrane,
  withCaptureChrome,
} from "./capture.mjs";
import { createNavigator, readSpreadLabels, sleep } from "./navigate.mjs";
import { selectedSpreadLabels, spreadFilterFromEnv, spreadOnlyFromEnv } from "./system/spreads.mjs";
import { sheetRelative, spreadFileLabel } from "./names.mjs";
import { sheetHoldMs } from "./playback.mjs";
import { buildWorkflowPages } from "./registry.mjs";
import { WORKFLOW_EXPORT_DIR } from "./workflow-dir.mjs";
import { verifyExportTarget } from "./export-base.mjs";

const SCALE = 4;
const TARGET = { width: FRAME.width * SCALE, height: FRAME.height * SCALE };
const { base } = await verifyExportTarget();
const outDir = path.join(WORKFLOW_EXPORT_DIR, "png");
const titles = new Set((process.env.WORKFLOW_EXPORT_TITLES ?? "").split("|").map((item) => item.trim()).filter(Boolean));

let researchFilm;
let generativeFilm;

async function filmUrl(file, frame) {
  const png = await sharp(file, { animated: true, page: frame, pages: 1 }).flatten({ background: "#000000" }).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

async function placeRepresentativeFilms(page) {
  researchFilm ??= await filmUrl("public/assets/skill0/physarum-growth.gif", 18);
  generativeFilm ??= await filmUrl("public/assets/skill0/void-growth-2.gif", 8);
  return page.evaluate((research, generative) => {
    let replaced = 0;
    for (const img of document.querySelectorAll("#demo-workflow img")) {
      const src = img.getAttribute("src") || img.currentSrc || "";
      if (src.includes("physarum-growth")) {
        img.src = research;
        replaced += 1;
      } else if (src.includes("void-growth-2")) {
        img.src = generative;
        replaced += 1;
      }
    }
    return replaced;
  }, researchFilm, generativeFilm);
}

async function holdVideoFrame(page) {
  return page.evaluate(async () => {
    const notes = [];
    for (const video of document.querySelectorAll("#demo-workflow video")) {
      video.muted = true;
      if (video.readyState < 2) {
        await new Promise((resolve) => {
          video.addEventListener("loadeddata", () => resolve(), { once: true });
          setTimeout(resolve, 5000);
        });
      }
      try { await video.play(); } catch { /* a decoded frame is enough */ }
      if (video.duration > 2 && video.currentTime < 0.4) {
        video.currentTime = Math.min(4, video.duration * 0.35);
        await new Promise((resolve) => {
          video.addEventListener("seeked", () => resolve(), { once: true });
          setTimeout(resolve, 2500);
        });
      }
      video.pause();
      notes.push(video.videoWidth ? `Video frame ${video.videoWidth}×${video.videoHeight}` : "Video had no decoded frame");
    }
    return notes;
  });
}

function webglSummary(canvases) {
  const webgl = canvases.filter((canvas) => canvas.kind === "webgl");
  if (!webgl.length) return { webglPixelRatio: null, native: "no WebGL on this sheet" };
  const ratios = webgl.map((canvas) => canvas.ratio);
  const min = Math.min(...ratios);
  const max = Math.max(...ratios);
  const native = webgl.map((canvas) => `${canvas.bufferW}×${canvas.bufferH} buffer in ${canvas.cssW}×${canvas.cssH} CSS (${canvas.ratio}×)`).join("; ");
  return { webglPixelRatio: min === max ? min : `${min}–${max}`, native };
}

async function captureEntry(page, entry) {
  const relative = sheetRelative(entry, "png");
  const file = path.join(outDir, relative);
  const notes = [];
  const limitations = [];
  await withCaptureChrome(page, async () => {
    const settleTimeout = entry.title === "Drawings" || entry.title === "Interpretation" ? 280000 : entry.title === "Final enclosure" ? 90000 : entry.kind === "page" ? 28000 : 18000;
    notes.push(...await settleFrame(page, { timeout: settleTimeout }));
    const hold = sheetHoldMs(entry.title);
    await sleep(hold);
    if (entry.title === "Final enclosure" || entry.title === "Drawings" || entry.title === "Interpretation") {
      notes.push(...await settleFrame(page, { timeout: entry.title === "Drawings" ? 60000 : 90000 }));
    }
    if (entry.title === "Void and Enclosure" && process.env.SKIP_MEMBRANE !== "1") {
      const membrane = await waitForMembrane(page, { timeout: 420000 });
      if (!membrane.ready) notes.push(`The membrane was not ready. Last status: ${membrane.note || "no status"}.`);
      else notes.push(`Membrane ready: ${membrane.note}`);
    }
    if (entry.kind === "video") notes.push(...await holdVideoFrame(page));
    const films = await placeRepresentativeFilms(page);
    if (films) notes.push(`Representative GIF frames placed: physarum-growth frame 18, void-growth-2 frame 8 (${films} image${films === 1 ? "" : "s"}).`);
    const raised = await raiseExportResolution(page, SCALE);
    notes.push(`WebGL raise: ${raised.renderers} three.js renderer${raised.renderers === 1 ? "" : "s"}, ${raised.stores} fiber store${raised.stores === 1 ? "" : "s"}. ${(raised.fibers ?? []).join(" | ")}`);
    if (entry.title === "Void and Enclosure" && process.env.SKIP_MEMBRANE !== "1") {
      const again = await waitForMembrane(page, { timeout: 120000 });
      notes.push(again.ready ? "High-resolution enclosure frame held still." : "The high-resolution enclosure frame was still changing.");
    } else {
      await sleep(700);
    }
    await captureFrame(page, { format: "png", file, width: FRAME.width, height: FRAME.height });
  });
  const info = await sharp(file).metadata();
  const canvases = await measureCanvases(page);
  const summary = webglSummary(canvases);
  const flat = canvases.filter((canvas) => canvas.kind !== "webgl" && canvas.ratio > 0 && canvas.ratio < SCALE - 0.25);
  if (flat.length) limitations.push(`Some non-WebGL canvases stay at their authored buffer: ${flat.map((canvas) => `${canvas.bufferW}×${canvas.bufferH} shown in ${canvas.cssW}×${canvas.cssH}`).join("; ")}.`);
  const soft = canvases.filter((canvas) => canvas.kind === "webgl" && canvas.ratio < SCALE - 0.25);
  if (soft.length) limitations.push(`WebGL buffers below the ${SCALE}× target: ${soft.map((canvas) => `${canvas.bufferW}×${canvas.bufferH} in ${canvas.cssW}×${canvas.cssH} CSS (${canvas.ratio}×)`).join("; ")}.`);
  if (info.width !== TARGET.width || info.height !== TARGET.height) limitations.push(`PNG is ${info.width}×${info.height}, expected ${TARGET.width}×${TARGET.height}.`);
  const membraneReady = notes.some((note) => note.startsWith("Membrane ready") || note.includes("held still"));
  const stillBusy = !membraneReady && notes.some((note) => note.includes("loading message was still visible") || note.includes("was not ready") || note.includes("still changing"));
  const verification = info.width === TARGET.width && info.height === TARGET.height && !stillBusy ? "pass" : "fail";
  return {
    chapter: entry.chapter,
    title: entry.title,
    sourceRoute: entry.route,
    state: entry.state,
    file: relative,
    widthPx: info.width,
    heightPx: info.height,
    layoutCss: `${FRAME.width}×${FRAME.height}`,
    targetPx: `${TARGET.width}×${TARGET.height}`,
    captureMethod: "live sheet screenshot at device scale 4, after raising three.js pixel ratio in the export browser",
    webglPixelRatio: summary.webglPixelRatio,
    nativeRenderingResolution: summary.native,
    canvases,
    verification,
    limitations,
    notes,
  };
}

async function captureFinalSpreads(page, entry) {
  const labels = await readSpreadLabels(page);
  const spreads = [];
  for (const { label, index } of selectedSpreadLabels(labels, spreadFilterFromEnv())) {
    try {
      await uiClick(page, `[...document.querySelectorAll("#demo-workflow .final-row")].find((row) => row.getAttribute("aria-label") === ${JSON.stringify(label)})?.querySelector("[data-place='front-center']")`);
      await page.waitForFunction(() => Boolean(document.querySelector("#demo-workflow .final-spread")), { timeout: 20000 });
      const nested = {
        ...entry,
        title: `${entry.title} — ${label}`,
        state: `${entry.state} / ${label}`,
        fileOrder: entry.fileOrder,
        fileLabel: spreadFileLabel(entry, index, label, "png"),
        nested: true,
        kind: "page",
      };
      spreads.push(await captureEntry(page, nested));
      await uiClick(page, `[...document.querySelectorAll("#demo-workflow button")].find((button) => button.textContent?.trim() === "Back to catalog")`);
      await page.waitForFunction(() => !document.querySelector("#demo-workflow .final-spread"), { timeout: 20000 });
    } catch (error) {
      spreads.push({
        chapter: entry.chapter,
        title: `${entry.title} — ${label}`,
        sourceRoute: entry.route,
        state: `${entry.state} / ${label}`,
        file: "",
        widthPx: 0,
        heightPx: 0,
        verification: "fail",
        limitations: [error instanceof Error ? error.message : String(error)],
        notes: [],
      });
    }
  }
  return spreads;
}

const inventory = buildWorkflowPages().filter((page) => !titles.size || titles.has(page.title));

await mkdir(outDir, { recursive: true });
const { browser, page } = await launchExportBrowser({ deviceScaleFactor: SCALE, liftWebGlRatio: true });
const navigation = createNavigator(page, DEMO_CHAPTERS);
const pages = [];
const failures = [];

try {
  await page.goto(`${base}/#demo-workflow`, { waitUntil: "networkidle0", timeout: 180000 });
  await page.waitForSelector("[data-demo-root]", { timeout: 60000 });
  await installExportFrame(page);
  await page.evaluate(() => {
    const shell = document.querySelector(".site-shell");
    if (shell) shell.scrollTop = 0;
  });
  await settleFrame(page, { timeout: 20000 });
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  console.log(`devicePixelRatio ${ratio}`);

  async function reopenWorkflow() {
    navigation.reset();
    await page.goto(`${base}/#demo-workflow`, { waitUntil: "networkidle0", timeout: 180000 });
    await page.waitForSelector("[data-demo-root]", { timeout: 60000 });
    await installExportFrame(page);
    await page.evaluate(() => {
      const shell = document.querySelector(".site-shell");
      if (shell) shell.scrollTop = 0;
    });
    await settleFrame(page, { timeout: 20000 });
  }

  async function capturePrepared(entry) {
    await navigation.prepare(entry);
    if (entry.id === "vertical" && entry.title === "Final View" && spreadOnlyFromEnv()) {
      for (const spread of await captureFinalSpreads(page, entry)) {
        pages.push(spread);
        process.stdout.write(`  ${spread.title} ${spread.verification} ${spread.widthPx}×${spread.heightPx}\n`);
        if (spread.verification !== "pass") failures.push(`${spread.file}: ${(spread.limitations ?? []).join(" ")}`);
      }
      return;
    }
    const record = await captureEntry(page, entry);
    pages.push(record);
    process.stdout.write(`${record.verification} ${record.widthPx}×${record.heightPx} webgl ${record.webglPixelRatio ?? "—"}\n`);
    if (record.verification !== "pass") failures.push(`${record.file}: ${record.limitations.join(" ") || record.notes.join(" ")}`);
    if (entry.id === "vertical" && entry.title === "Final View") {
      for (const spread of await captureFinalSpreads(page, entry)) {
        pages.push(spread);
        process.stdout.write(`  ${spread.title} ${spread.verification} ${spread.widthPx}×${spread.heightPx}\n`);
        if (spread.verification !== "pass") failures.push(`${spread.file}: ${(spread.limitations ?? []).join(" ")}`);
      }
    }
  }

  for (const entry of inventory) {
    process.stdout.write(`${entry.chapter} · ${entry.title} `);
    try {
      await capturePrepared(entry);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const lost = /context was destroyed|navigation|Target closed|detached/i.test(message);
      if (!lost) {
        failures.push(`${entry.chapter} / ${entry.title}: ${message}`);
        pages.push({
          chapter: entry.chapter,
          title: entry.title,
          sourceRoute: entry.route,
          state: entry.state,
          file: "",
          widthPx: 0,
          heightPx: 0,
          verification: "fail",
          limitations: [message],
          notes: [],
        });
        process.stdout.write(`fail ${message}\n`);
        continue;
      }
      process.stdout.write(`lost the page (${message}). reopening\n`);
      try {
        await reopenWorkflow();
        process.stdout.write(`${entry.chapter} · ${entry.title} `);
        await capturePrepared(entry);
      } catch (retryError) {
        const retryMessage = retryError instanceof Error ? retryError.message : String(retryError);
        failures.push(`${entry.chapter} / ${entry.title}: ${retryMessage}`);
        pages.push({
          chapter: entry.chapter,
          title: entry.title,
          sourceRoute: entry.route,
          state: entry.state,
          file: "",
          widthPx: 0,
          heightPx: 0,
          verification: "fail",
          limitations: [retryMessage],
          notes: [`First attempt: ${message}`],
        });
        process.stdout.write(`fail ${retryMessage}\n`);
        try { await reopenWorkflow(); } catch { /* the next sheet starts from the overview if this also fails */ }
      }
    }
  }
} finally {
  const manifest = {
    generatedAt: new Date().toISOString(),
    directory: outDir,
    reference: path.join(WORKFLOW_EXPORT_DIR, "manifest.json"),
    layoutCss: FRAME,
    targetPx: TARGET,
    deviceScaleFactor: SCALE,
    identified: titles.size ? inventory.length : 43,
    exported: pages.filter((page) => page.verification === "pass").length,
    pages,
    failures,
    limitations: [
      "Each PNG is a lossless screenshot of the live 1920 × 560 sheet at device scale 4, so text and SVG are rasterized at 7680 × 2240 rather than scaled up from the PDF.",
      "Three.js views found in the page have their pixel ratio raised to 4 inside the export browser. Camera, materials, and geometry are not edited. Views whose code caps pixel ratio at 1 and does not expose the renderer stay at that buffer, and the sheet screenshot scales that buffer.",
      "Caps of 1.25, 1.5, and 2 on devicePixelRatio are lifted to 4 in the export browser only. The website source is unchanged.",
      "Chapter 01 and 02 overview films use the same representative GIF frames as the PDF archive: physarum-growth.gif frame 18 at 400×400, and void-growth-2.gif frame 8 at 1024×1024. Those assets are not re-simulated.",
      "Stored simulation recordings and photographs keep their native pixel size. A 4× sheet can scale those bitmaps when the asset is smaller than its slot.",
      "Reduced motion, the enclosure completion check, and the same hold times as the PDF export choose the representative state.",
      "WebGL mesh detail cannot exceed the GPU renderbuffer limit. A failed page is listed in failures and is not replaced with an upscale of the PDF.",
    ],
  };
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await browser.close();
}

if (failures.length) process.exitCode = 1;
