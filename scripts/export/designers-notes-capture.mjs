/**
 * Capture one Designer's Notes sheet into the staged export directory.
 * NOTES_EXPORT_ID selects the registry page. The script refuses to capture more than one.
 *
 *   NOTES_EXPORT_ID=notes-01 npx --yes tsx scripts/export/designers-notes-capture.mjs
 */
import { mkdir, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FRAME,
  captureFrame,
  installExportFrame,
  launchExportBrowser,
  settleFrame,
  withCaptureChrome,
} from "./capture.mjs";
import { sheetRelative } from "./names.mjs";
import { buildDesignersNotesPages } from "./designers-notes-registry.mjs";
import { WORKFLOW_EXPORT_DIR } from "./workflow-dir.mjs";
import { verifyExportTarget } from "./export-base.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const id = process.env.NOTES_EXPORT_ID ?? "";
const family = process.env.NOTES_EXPORT_FAMILY === "png" ? "png" : "pdf";
const pages = await buildDesignersNotesPages(root);
const entry = pages.find((page) => page.id === id);
if (!entry) {
  console.error(`NOTES_EXPORT_ID must be one Designer's Notes page. Received "${id}".`);
  process.exit(1);
}

const { base } = await verifyExportTarget();
const outDir = WORKFLOW_EXPORT_DIR;
const relative = sheetRelative(entry, family);
const file = path.join(outDir, relative);
await mkdir(path.dirname(file), { recursive: true });
const partial = `${file}.next.${family}`;

const scale = family === "png" ? 4 : 1;
const { browser, page } = await launchExportBrowser(scale === 4 ? { deviceScaleFactor: scale } : {});
try {
  await page.goto(`${base}${entry.route}`, { waitUntil: "networkidle0", timeout: 180000 });
  await page.waitForSelector(`[data-notes-root][data-notes-sheet="${entry.sheet}"]`, { timeout: 60000 });
  if (entry.moment) {
    await page.waitForSelector(`[data-notes-root][data-notes-moment="${entry.moment}"]`, { timeout: 20000 });
  }
  await installExportFrame(page);
  await page.evaluate(() => {
    const shell = document.querySelector(".site-shell");
    const target = document.querySelector("#designers-notes");
    if (shell && target) shell.scrollTop = target.offsetTop;
  });
  await settleFrame(page, { timeout: 20000 });
  await withCaptureChrome(page, async () => {
    await captureFrame(page, { format: family, file: partial, width: FRAME.width, height: FRAME.height });
  });
  await rename(partial, file);
  console.log(`${entry.id} ${relative}`);
} catch (error) {
  await unlink(partial).catch(() => undefined);
  throw error;
} finally {
  await browser.close();
}

await readFile(file);
