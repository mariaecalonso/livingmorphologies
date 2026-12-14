/**
 * Capture individual Workflow graphics for Designer's Notes comparisons.
 * This is not a bulk Workflow export.
 *
 *   npx --yes tsx scripts/designers-notes/capture-plates.mjs
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEMO_CHAPTERS } from "../../lib/demo-workflow/chapters.ts";
import {
  installExportFrame,
  launchExportBrowser,
  raiseExportResolution,
  waitForMembrane,
  withCaptureChrome,
} from "../export/capture.mjs";
import { createNavigator, sleep } from "../export/navigate.mjs";
import { buildWorkflowPages } from "../export/registry.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.join(root, "public/designers-notes");
const base = process.env.EXPORT_BASE ?? "http://127.0.0.1:43141";
await mkdir(outDir, { recursive: true });

const pages = buildWorkflowPages();
const byTitle = (title) => {
  const entry = pages.find((page) => page.title === title);
  if (!entry) throw new Error(`Workflow page not found: ${title}`);
  return entry;
};

async function crop(page, selector, file) {
  const handle = await page.$(selector);
  if (!handle) throw new Error(`Missing ${selector}`);
  await handle.screenshot({ path: path.join(outDir, file), type: "png" });
  await handle.dispose();
  console.log(`wrote ${file}`);
}

async function waitFor(page, evaluate, timeout, label) {
  try {
    await page.waitForFunction(evaluate, { timeout });
    return true;
  } catch (error) {
    console.log(`${label}: ${error.message}`);
    return false;
  }
}

const { browser, page } = await launchExportBrowser({ deviceScaleFactor: 2, liftWebGlRatio: true, protocolTimeout: 1200000 });
page.setDefaultTimeout(600000);
const navigation = createNavigator(page, DEMO_CHAPTERS, { timeout: 180000, retries: 2, settleMs: 600 });
const failures = [];

try {
  await page.goto(`${base}/#demo-workflow`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector("#demo-workflow header button", { timeout: 120000 });
  await installExportFrame(page);
  await page.waitForFunction(() => document.querySelectorAll("#demo-workflow header button").length > 8, { timeout: 120000 });

  async function open(title) {
    await navigation.prepare(byTitle(title));
    await sleep(800);
  }

  await open("Optimization");
  const paretoReady = await waitFor(page, () => {
    const field = document.querySelector('#demo-workflow [aria-label="Pareto space"]');
    return Boolean(field && field.querySelectorAll("[data-dot]").length > 20);
  }, 90000, "Optimization");
  try {
    if (!paretoReady) throw new Error("Pareto space did not fill");
    await withCaptureChrome(page, async () => {
      await raiseExportResolution(page, 2);
      await sleep(600);
      await crop(page, '#demo-workflow [aria-label="Pareto space"]', "evaluation-pareto.png");
    });
  } catch (error) {
    failures.push(`Optimization crop: ${error.message}`);
  }

  await open("Zoning Simulation");
  const zoningReady = await waitFor(page, () => {
    const host = document.querySelector('#demo-workflow [data-part="zoning"]');
    const canvas = host?.querySelector("canvas");
    const title = host?.querySelector(".site-morph-title")?.textContent ?? "";
    return Boolean(canvas && canvas.width > 16 && /zoning|assignment|pocket/i.test(title));
  }, 90000, "Zoning");
  try {
    await withCaptureChrome(page, async () => {
      await raiseExportResolution(page, 2);
      await sleep(1200);
      await crop(page, '#demo-workflow [data-part="zoning"] .site-view, #demo-workflow [data-part="zoning"]', "zoning-simulation.png");
    });
    if (!zoningReady) failures.push("Zoning: canvas captured before the 3D zoning title settled");
  } catch (error) {
    failures.push(`Zoning: ${error.message}`);
  }

  await open("Cluster Placement");
  try {
    const status = await page.waitForFunction(() => {
      const host = document.querySelector("#demo-workflow [data-reconstruction]");
      const phase = host?.getAttribute("data-reconstruction");
      const caption = host?.textContent ?? "";
      const plan = document.querySelector('#demo-workflow [data-view="plan"] canvas');
      const view = document.querySelector('#demo-workflow [data-view="view"] canvas');
      if (caption.includes("could not be read")) return "failed";
      return (phase === "playing" || phase === "done") && plan?.width > 16 && view?.width > 16 ? "ready" : false;
    }, { timeout: 240000 });
    const value = await status.jsonValue();
    if (value === "failed") throw new Error("saved assembly could not be read");
    await withCaptureChrome(page, async () => {
      await raiseExportResolution(page, 2);
      await sleep(1600);
      await crop(page, '#demo-workflow [data-view="plan"]', "cluster-placement-plan.png");
      await crop(page, '#demo-workflow [data-view="view"]', "cluster-placement-view.png");
    });
  } catch (error) {
    failures.push(`Cluster Placement: ${error.message}`);
  }

  await open("Void and Enclosure");
  const voidReady = await waitFor(page, () => {
    const host = document.querySelector('#demo-workflow [aria-label="Habitable void"] canvas');
    const note = document.querySelector('#demo-workflow [aria-label="Habitable void"] p')?.textContent ?? "";
    return Boolean(host && host.width > 16 && !/reading|could not/i.test(note));
  }, 120000, "Habitable void");
  try {
    if (!voidReady) throw new Error("habitable void canvas did not appear");
    await withCaptureChrome(page, async () => {
      await raiseExportResolution(page, 2);
      await sleep(800);
      await crop(page, '#demo-workflow [aria-label="Habitable void"]', "habitable-void.png");
    });
  } catch (error) {
    failures.push(`Habitable void: ${error.message}`);
  }
  try {
    const membrane = await waitForMembrane(page, { timeout: 180000 });
    console.log(membrane.ready ? `membrane ready: ${membrane.note}` : `membrane not ready: ${membrane.note}`);
    await withCaptureChrome(page, async () => {
      await raiseExportResolution(page, 2);
      await sleep(800);
      await crop(page, '#demo-workflow [aria-label="Final result"]', "void-enclosure-result.png");
    });
    if (!membrane.ready) failures.push(`Void enclosure membrane: ${membrane.note || "not ready"}`);
  } catch (error) {
    failures.push(`Void enclosure result: ${error.message}`);
  }

  await open("Final enclosure");
  try {
    const aerialReady = await waitFor(page, () => {
      const host = document.querySelector('#demo-workflow [data-part="enclosure-aerial"]');
      const canvas = host?.querySelector("canvas");
      const notes = [...(host?.querySelectorAll(".site-note") ?? [])].map((node) => node.textContent || "");
      const busy = notes.some((note) => /loading the building|preparing the enclosure|growing the enclosure|scanning the enclosure/i.test(note));
      const complete = notes.some((note) => /enclosure generation complete/i.test(note));
      return Boolean(canvas && canvas.width > 16 && (complete || !busy));
    }, 180000, "Final enclosure");
    await withCaptureChrome(page, async () => {
      await raiseExportResolution(page, 2);
      await sleep(1200);
      await crop(page, '#demo-workflow [data-part="enclosure-aerial"]', "final-enclosure.png");
    });
    if (!aerialReady) failures.push("Final enclosure: canvas captured before generation complete");
  } catch (error) {
    failures.push(`Final enclosure: ${error.message}`);
  }

  await open("Drawings");
  try {
    const ready = await waitFor(page, () => {
      const host = document.querySelector('#demo-workflow [data-part="interpretation-drawings"]');
      return Boolean(host?.querySelector("svg"));
    }, 180000, "Drawings");
    if (!ready) throw new Error("no drafted drawing svg");
    await sleep(2500);
    await withCaptureChrome(page, async () => {
      await crop(page, '#demo-workflow [data-part="interpretation-drawings"]', "interpretation-drawings.png");
    });
  } catch (error) {
    failures.push(`Drawings: ${error.message}`);
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log("captured designers-notes plates");
}
