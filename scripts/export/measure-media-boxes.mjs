/**
 * Measure animated-media boxes on the 1920 × 560 sheet.
 * Writes a scratch JSON only. Does not touch the PDF or PNG archives.
 */
import { writeFile } from "node:fs/promises";
import { DEMO_CHAPTERS } from "../../lib/demo-workflow/chapters.ts";
import { installExportFrame, launchExportBrowser, uiClick } from "./capture.mjs";
import { measureSheet } from "./measure.mjs";
import { createNavigator, readSpreadLabels, sleep } from "./navigate.mjs";

const base = process.env.EXPORT_BASE ?? "http://127.0.0.1:43141";
const out = process.env.TEMP + "\\lm-media-boxes.json";

const { browser, page } = await launchExportBrowser({ deviceScaleFactor: 1 });
const navigation = createNavigator(page, DEMO_CHAPTERS, { timeout: 8000, settleMs: 0, retries: 3 });
const records = [];
try {
  await page.goto(`${base}/#demo-workflow`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector("#demo-workflow article, #demo-workflow [role='group']", { timeout: 90000 });
  await installExportFrame(page);
  await page.waitForFunction(() => !document.body.innerText.includes("Hydration failed"), { timeout: 20000 }).catch(() => undefined);
  await sleep(2500);
  records.push({ chapter: "Workflow", title: "Workflow", ...(await measureSheet(page)) });

  for (const chapter of DEMO_CHAPTERS) {
    const chapterName = chapter.video ? chapter.title : `${chapter.index} ${chapter.title}`;
    try {
      await navigation.showChapter(chapter);
      await sleep(600);
      if (chapter.video) {
        records.push({ chapter: chapterName, title: chapter.title, ...(await measureSheet(page)) });
        continue;
      }
      records.push({ chapter: chapterName, title: "Introduction", ...(await measureSheet(page)) });
      if (chapter.pages?.length) {
        await navigation.openFirst(chapter);
        await sleep(800);
        records.push({ chapter: chapterName, title: chapter.pages[0].name, ...(await measureSheet(page)) });
        for (let index = 1; index < chapter.pages.length; index += 1) {
          await navigation.showSheet(chapter, index);
          await sleep(600);
          records.push({ chapter: chapterName, title: chapter.pages[index].name, ...(await measureSheet(page)) });
          if (chapter.pages[index].name === "Final View") {
            const labels = await readSpreadLabels(page);
            for (const label of labels) {
              await uiClick(page, `[...document.querySelectorAll("#demo-workflow .final-row")].find((row) => row.getAttribute("aria-label") === ${JSON.stringify(label)})?.querySelector("[data-place='front-center']")`);
              await page.waitForFunction(() => Boolean(document.querySelector("#demo-workflow .final-spread")), { timeout: 8000 });
              await sleep(500);
              records.push({ chapter: chapterName, title: `Final View — ${label}`, ...(await measureSheet(page)) });
              await uiClick(page, `[...document.querySelectorAll("#demo-workflow button")].find((button) => button.textContent?.trim() === "Back to catalog")`);
              await page.waitForFunction(() => !document.querySelector("#demo-workflow .final-spread"), { timeout: 8000 });
            }
          }
        }
      } else {
        await navigation.showBoard(chapter);
        await sleep(800);
        records.push({ chapter: chapterName, title: chapter.title, ...(await measureSheet(page)) });
      }
      process.stdout.write(`${chapterName}\n`);
    } catch (error) {
      process.stdout.write(`${chapterName} FAIL ${error instanceof Error ? error.message : error}\n`);
    }
  }
} finally {
  await writeFile(out, JSON.stringify(records, null, 2));
  console.log(out);
  console.log(`pages ${records.length}`);
  await browser.close();
}
