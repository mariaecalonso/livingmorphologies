/**
 * Recapture Workflow drawings after excluding the playback cursor SVG.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEMO_CHAPTERS } from "../../lib/demo-workflow/chapters.ts";
import {
  installExportFrame,
  launchExportBrowser,
  withCaptureChrome,
} from "../export/capture.mjs";
import { createNavigator, sleep } from "../export/navigate.mjs";
import { buildWorkflowPages } from "../export/registry.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.join(root, "public/designers-notes");
const base = process.env.EXPORT_BASE ?? "http://127.0.0.1:43141";
await mkdir(outDir, { recursive: true });

const pages = buildWorkflowPages();
const drawings = pages.find((page) => page.title === "Drawings");
const processPage = pages.find((page) => page.title === "Process" && page.chapter?.includes("Architectural Interpretation"));
if (!drawings) throw new Error("Drawings page missing");

const { browser, page } = await launchExportBrowser({ deviceScaleFactor: 2, liftWebGlRatio: true, protocolTimeout: 1200000 });
page.setDefaultTimeout(600000);
const navigation = createNavigator(page, DEMO_CHAPTERS, { timeout: 180000, retries: 2, settleMs: 600 });
const failures = [];

try {
  await page.goto(`${base}/#demo-workflow`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector("#demo-workflow header button", { timeout: 120000 });
  await installExportFrame(page);
  await page.waitForFunction(() => document.querySelectorAll("#demo-workflow header button").length > 8, { timeout: 120000 });

  if (processPage) {
    await navigation.prepare(processPage);
    await sleep(1500);
    try {
      await page.waitForFunction(() => {
        const host = document.querySelector('#demo-workflow [data-part="interpretation-process"] canvas');
        return Boolean(host && host.width > 16);
      }, { timeout: 90000 });
      await withCaptureChrome(page, async () => {
        await sleep(800);
        const handle = await page.$('#demo-workflow [data-part="interpretation-process"]');
        if (!handle) throw new Error("missing process host");
        await handle.screenshot({ path: path.join(outDir, "interpretation-process.png"), type: "png" });
        await handle.dispose();
        console.log("wrote interpretation-process.png");
      });
    } catch (error) {
      failures.push(`Process: ${error.message}`);
    }
  }

  await navigation.prepare(drawings);
  await sleep(800);
  try {
    await page.waitForFunction(() => {
      const host = document.querySelector('#demo-workflow [data-part="interpretation-drawings"]');
      if (!host) return false;
      const text = (host.textContent || "").toLowerCase();
      if (text.includes("reading the selected") || text.includes("could not")) return false;
      return Boolean(host.querySelector('[data-studio="drawing"] svg, [data-studio="drawing"] img'));
    }, { timeout: 180000 });
    await sleep(4000);
    await withCaptureChrome(page, async () => {
      const handle = await page.$('#demo-workflow [data-part="interpretation-drawings"] [data-studio="drawing"], #demo-workflow [data-part="interpretation-drawings"]');
      if (!handle) throw new Error("missing drawing studio");
      await handle.screenshot({ path: path.join(outDir, "interpretation-drawings.png"), type: "png" });
      await handle.dispose();
      console.log("wrote interpretation-drawings.png");
    });
  } catch (error) {
    const note = await page.evaluate(() => document.querySelector('#demo-workflow [data-part="interpretation-drawings"]')?.textContent?.slice(0, 240) ?? "");
    failures.push(`Drawings: ${error.message} :: ${note}`);
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
}
