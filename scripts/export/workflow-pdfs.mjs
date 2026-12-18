/**
 * Export every Workflow page on the website as its own PDF.
 * Inventory follows lib/demo-workflow/chapters.ts. The site source is not modified.
 *
 *   node scripts/export/workflow-pdfs.mjs
 *   WORKFLOW_EXPORT_ONLY=overview,research node scripts/export/workflow-pdfs.mjs
 */

import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { DEMO_CHAPTERS } from "../../lib/demo-workflow/chapters.ts";
import {
  FRAME,
  captureFrame,
  captureRasterFallback,
  installExportFrame,
  launchExportBrowser,
  settleFrame,
  uiClick,
  waitForMembrane,
  withCaptureChrome,
} from "./capture.mjs";
import { createNavigator, sleep } from "./navigate.mjs";
import { sheetHoldMs } from "./playback.mjs";
import { buildWorkflowPages } from "./registry.mjs";
import { sheetRelative, spreadFileLabel } from "./names.mjs";
import { selectedSpreadLabels, spreadFilterFromEnv, spreadOnlyFromEnv } from "./system/spreads.mjs";
import { WORKFLOW_EXPORT_DIR } from "./workflow-dir.mjs";
import { verifyExportTarget } from "./export-base.mjs";

const { base } = await verifyExportTarget();
const outDir = WORKFLOW_EXPORT_DIR;
const only = new Set((process.env.WORKFLOW_EXPORT_ONLY ?? "").split(",").map((item) => item.trim()).filter(Boolean));

const titles = new Set((process.env.WORKFLOW_EXPORT_TITLES ?? "").split("|").map((item) => item.trim()).filter(Boolean));

function wanted(page) {
  if (titles.size && !titles.has(page.title)) return false;
  if (!only.size) return true;
  if (page.id === "overview" && only.has("overview")) return true;
  return only.has(page.id);
}

function pdfInfo(buffer) {
  const text = buffer.toString("latin1");
  const pages = text.match(/\/Type\s*\/Page\b/g)?.length ?? 0;
  const media = text.match(/\/MediaBox\s*\[\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\]/);
  const widthPt = media ? Number(media[3]) - Number(media[1]) : 0;
  const heightPt = media ? Number(media[4]) - Number(media[2]) : 0;
  let fonts = (text.match(/\/Type\s*\/Font\b/g) ?? []).length;
  let images = (text.match(/\/Subtype\s*\/Image\b/g) ?? []).length;
  const streams = [...text.matchAll(/stream\r?\n([\s\S]*?)endstream/g)];
  for (const match of streams) {
    const raw = Buffer.from(match[1], "latin1");
    try {
      const inflated = inflateSync(raw).toString("latin1");
      fonts += (inflated.match(/\/Type\s*\/Font\b/g) ?? []).length;
      images += (inflated.match(/\/Subtype\s*\/Image\b/g) ?? []).length;
    } catch {
      // Not a flate stream.
    }
  }
  return {
    pages,
    widthPx: Math.round(widthPt * 96 / 72),
    heightPx: Math.round(heightPt * 96 / 72),
    fonts,
    images,
  };
}

async function captureEntry(page, entry) {
  const relative = sheetRelative(entry, "pdf");
  const file = path.join(outDir, relative);
  const notes = [];
  let skipped = null;
  const partial = `${file}.next.pdf`;
  await withCaptureChrome(page, async () => {
    const settleTimeout = entry.title === "Drawings" || entry.title === "Interpretation" ? 280000 : entry.title === "Final enclosure" ? 90000 : entry.kind === "page" ? 28000 : 18000;
    notes.push(...await settleFrame(page, { timeout: settleTimeout }));
    if (entry.kind === "video") {
      await page.evaluate(() => {
        document.querySelectorAll("#demo-workflow video").forEach((video) => {
          video.muted = true;
          void video.play().catch(() => undefined);
        });
      });
    }
    const hold = sheetHoldMs(entry.title);
    await sleep(hold);
    if (entry.title === "Final enclosure" || entry.title === "Drawings" || entry.title === "Interpretation") {
      notes.push(...await settleFrame(page, { timeout: entry.title === "Drawings" ? 60000 : 90000 }));
    }
    if (entry.title === "Void and Enclosure") {
      const membrane = await waitForMembrane(page, { timeout: 420000 });
      if (!membrane.ready) {
        notes.push(`The membrane was not ready. Last status: ${membrane.note || "no status"}. The baseline PDF was kept.`);
        skipped = true;
        return;
      }
      notes.push(`Membrane ready: ${membrane.note}`);
    }
    const captured = await captureFrame(page, { format: "pdf", file: partial, width: FRAME.width, height: FRAME.height });
    notes.push(...captured.notes);
    let info = pdfInfo(await readFile(partial));
    if (info.fonts === 0 && info.images === 0 && entry.title !== "Lab Simulation") {
      const fallback = await captureRasterFallback(page, partial);
      notes.push(...fallback.notes);
    }
  });
  if (skipped) {
    await unlink(partial).catch(() => undefined);
    return {
      chapter: entry.chapter,
      title: entry.title,
      sourceRoute: entry.route,
      state: entry.state,
      file: relative.replaceAll("\\", "/"),
      widthPx: FRAME.width,
      heightPx: FRAME.height,
      verification: "fail",
      skipped: true,
      captureMethod: "not recaptured",
      effectiveResolution: "baseline kept",
      vectorPreservation: "baseline kept",
      visualVerification: "fail",
      notes,
    };
  }
  const info = pdfInfo(await readFile(partial));
  if (entry.title === "Lab Simulation" && info.fonts === 0) {
    await unlink(partial).catch(() => undefined);
    notes.push("Vector print was still empty. The baseline raster PDF was kept.");
    return {
      chapter: entry.chapter,
      title: entry.title,
      sourceRoute: entry.route,
      state: entry.state,
      file: relative.replaceAll("\\", "/"),
      widthPx: FRAME.width,
      heightPx: FRAME.height,
      verification: "fail",
      skipped: true,
      captureMethod: "not recaptured",
      effectiveResolution: "baseline kept",
      vectorPreservation: "baseline kept",
      visualVerification: "fail",
      notes,
    };
  }
  await rename(partial, file);
  const sizeOk = Math.abs(info.widthPx - FRAME.width) <= 2 && Math.abs(info.heightPx - FRAME.height) <= 2;
  const raster = notes.some((note) => note.includes("2× screen capture"));
  const structureOk = info.pages === 1 && sizeOk && (info.fonts > 0 || (raster && info.images > 0));
  let verification = structureOk ? "pass" : "fail";
  const stillBusy = notes.some((note) => note.includes("loading message was still visible"));
  if (stillBusy && !notes.some((note) => note.startsWith("Membrane ready"))) verification = "fail";
  const captureMethod = raster
    ? "full-page raster"
    : notes.some((note) => note.includes("composited canvas") || note.includes("canvas drawings"))
      ? "vector print with raster canvases"
      : "vector print";
  const vectorPreservation = raster
    ? "none — the page is one image"
    : info.fonts > 0
      ? "text and SVG stay vectors; canvases and video are rasters"
      : "no embedded font";
  const contentClass = raster || info.fonts === 0 ? "raster" : info.images > 0 ? "mixed" : "vector";
  if (!sizeOk) notes.push(`PDF page is ${info.widthPx}×${info.heightPx}px, expected ${FRAME.width}×${FRAME.height}.`);
  if (info.pages !== 1) notes.push(`PDF has ${info.pages} pages.`);
  if (!info.fonts && !raster) notes.push("No embedded font was found.");
  if (!info.images && !raster && entry.kind !== "introduction") notes.push("No raster image was embedded. Diagrams may be vector-only, or a canvas was missed.");
  return {
    chapter: entry.chapter,
    title: entry.title,
    sourceRoute: entry.route,
    state: entry.state,
    file: relative.replaceAll("\\", "/"),
    widthPx: info.widthPx || FRAME.width,
    heightPx: info.heightPx || FRAME.height,
    fonts: info.fonts,
    images: info.images,
    verification,
    captureMethod,
    contentClass,
    effectiveResolution: `page ${FRAME.width}×${FRAME.height} CSS px; raster scale ${raster ? "2× full sheet" : "see audit"}`,
    vectorPreservation,
    visualVerification: verification,
    notes,
  };
}

async function captureFinalSpreads(page, entry) {
  const labels = await page.evaluate(() => [...document.querySelectorAll("#demo-workflow .final-row")].map((row) => row.getAttribute("aria-label")).filter(Boolean));
  const spreads = [];
  for (const { label, index } of selectedSpreadLabels(labels, spreadFilterFromEnv())) {
    try {
      await uiClick(page, `[...document.querySelectorAll("#demo-workflow .final-row")].find((row) => row.getAttribute("aria-label") === ${JSON.stringify(label)})?.querySelector("[data-place='front-center']")`);
      await page.waitForFunction(() => Boolean(document.querySelector("#demo-workflow .final-spread")), { timeout: 20000 });
      const nested = {
        ...entry,
        title: `${entry.title} — ${label}`,
        state: `${entry.state} / ${label}`,
        fileLabel: spreadFileLabel(entry, index, label, "pdf"),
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
        notes: [error instanceof Error ? error.message : String(error)],
      });
    }
  }
  return spreads;
}

const inventory = buildWorkflowPages().filter(wanted);
await mkdir(outDir, { recursive: true });
const { browser, page } = await launchExportBrowser();
const navigation = createNavigator(page, DEMO_CHAPTERS);
const manifestPages = [];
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

  for (const entry of inventory) {
    process.stdout.write(`${entry.chapter} · ${entry.title} `);
    try {
      await navigation.prepare(entry);
      if (entry.id === "vertical" && entry.title === "Final View" && spreadOnlyFromEnv()) {
        const spreads = await captureFinalSpreads(page, entry);
        for (const spread of spreads) {
          manifestPages.push(spread);
          process.stdout.write(`  ${spread.title} ${spread.verification}\n`);
        }
        continue;
      }
      const record = await captureEntry(page, entry);
      manifestPages.push(record);
      process.stdout.write(`${record.verification}\n`);
      if (entry.id === "vertical" && entry.title === "Final View") {
        const spreads = await captureFinalSpreads(page, entry);
        for (const spread of spreads) {
          manifestPages.push(spread);
          process.stdout.write(`  ${spread.title} ${spread.verification}\n`);
        }
        const following = inventory.filter((item) => item.id === "vertical" && item.kind === "page" && item.sheetIndex > entry.sheetIndex);
        if (following.length) {
          // Spreads return to the catalogue. Later sheets still navigate forward from Final View.
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push({ chapter: entry.chapter, title: entry.title, message });
      manifestPages.push({
        chapter: entry.chapter,
        title: entry.title,
        sourceRoute: entry.route,
        state: entry.state,
        file: "",
        widthPx: 0,
        heightPx: 0,
        verification: "fail",
        notes: [message],
      });
      navigation.reset();
      process.stdout.write(`fail ${message}\n`);
    }
  }
} finally {
  await browser.close();
}

const limitations = [
  "Every Workflow page is a state of /#demo-workflow. There is no separate URL per chapter page.",
  "Global rail, display controls, chapter switching, and playback controls are omitted. Page titles, step labels, and legends stay.",
  "Pages are the authored 1920 × 560 classroom sheet, not a paper size.",
  "1920 × 560 is the PDF page size in CSS pixels (1440 × 420 pt), not the pixel size of the pictures inside it. Chrome paints vector text at 3.125× that sheet. Baseline canvas stamps are 2× the on-screen size. Lab Simulation and Void and Enclosure were recaptured at a 3× device scale.",
  "WebGL canvases are drawn at a device pixel ratio of 1. A screenshot can be larger than that buffer, but it cannot add mesh detail the GPU did not draw.",
  "HTML text and inline SVG stay in the PDF as vectors. 2D canvases, video frames, and WebGL views are embedded as rasters. SVG export of a whole page is reserved and not implemented.",
  "Reduced motion is requested so clocks that support it hold a finished frame. The export blocks those finished frames from advancing the chapter on their own.",
  "Catalog tabs, analysis tabs, seasons, and the joint-refinement sequence are states of one page. One representative frame is exported for each.",
  "The Initial Morphology Catalog opens on Vertical Void, the demonstrated archetype. The other archetype tabs are the same page.",
  "The Physarum video is one decoded frame, not the moving film.",
  "The Context chapter's Watch the site control is not reachable from the live page sequence, so it is not a separate export.",
  "Lab Simulation keeps vector text. Chrome prints that sheet blank when the Physarum field is left as a container-sized square, so the field box is pinned to its on-screen size before print and the canvases are embedded as rasters.",
  "Void and Enclosure is captured only after the page reads Enclosure generation complete and the enclosure canvas has stopped changing.",
  "The Workflow overview films for chapters 01 and 02 are one fully rendered GIF frame each, placed in the existing slots: physarum-growth.gif frame 18 of 20 at 400×400, and void-growth-2.gif frame 8 of 18 at 1024×1024. The rest of that sheet was not reprinted.",
  "Optimization is held at the end of its reduced-motion clock, so the candidates evaluation plate is empty while the timeline and Pareto view are filled.",
  "Slicing shows the assembly. The floor-plan pane has no saved plans, which is the live preview state.",
];

let previous = [];
if (titles.size || only.size) {
  try {
    previous = JSON.parse(await readFile(path.join(outDir, "manifest.json"), "utf8")).pages ?? [];
  } catch {
    previous = [];
  }
}
const byState = new Map(previous.map((item) => [item.state, item]));
for (const item of manifestPages) {
  if (item.skipped) continue;
  byState.set(item.state, item);
}
const pages = titles.size || only.size
  ? [...byState.values()]
  : manifestPages;

const manifest = {
  generatedAt: new Date().toISOString(),
  directory: outDir,
  frame: FRAME,
  identified: pages.length,
  exported: pages.filter((item) => item.verification !== "fail" && item.file).length,
  pages,
  failures,
  limitations,
};

await writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`${manifest.exported}/${manifest.identified} exported`);
console.log(outDir);
if (failures.length) process.exitCode = 1;
