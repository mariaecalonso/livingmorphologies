/**
 * Review screenshots of Designer's Notes sheets. Not a bulk academic export.
 * captureFrame clips #demo-workflow, so these shots clip #designers-notes.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  FRAME,
  installExportFrame,
  launchExportBrowser,
  withCaptureChrome,
} from "../export/capture.mjs";

const outDir = path.join(os.tmpdir(), "designers-notes-mockups");
const base = process.env.EXPORT_BASE ?? "http://127.0.0.1:43141";
await mkdir(outDir, { recursive: true });

const shots = [
  ["sheet-statement.png", "/?notesSheet=statement#designers-notes", "statement", null],
  ...Array.from({ length: 8 }, (_, index) => {
    const id = String(index + 1).padStart(2, "0");
    return [`sheet-decision-${id}.png`, `/?notesSheet=decisions&notesMoment=${id}#designers-notes`, "decisions", id];
  }),
];

const { browser, page } = await launchExportBrowser({ deviceScaleFactor: 2 });
try {
  for (const [file, route, sheet, moment] of shots) {
    await page.goto(`${base}${route}`, { waitUntil: "domcontentloaded", timeout: 180000 });
    await page.evaluate((sheet) => {
      window.dispatchEvent(new Event("popstate"));
      if (sheet === "decisions") {
        document.querySelector('#designers-notes [aria-label="Design Decisions"]')?.click();
      } else {
        document.querySelector('#designers-notes [aria-label="Design Statement & AI Collaboration"]')?.click();
      }
    }, sheet);
    await page.waitForFunction((sheet) => {
      return document.querySelector("[data-notes-root]")?.getAttribute("data-notes-sheet") === sheet;
    }, { timeout: 20000 }, sheet);
    if (moment) {
      await page.evaluate((moment) => {
        document.querySelector(`#designers-notes [aria-label^="${moment} "]`)?.click();
      }, moment);
    }
    await page.waitForFunction((sheet, moment) => {
      const root = document.querySelector("[data-notes-root]");
      if (!root || root.getAttribute("data-notes-sheet") !== sheet) return false;
      if (moment && root.getAttribute("data-notes-moment") !== moment) return false;
      const heading = document.querySelector("#designers-notes h2")?.textContent ?? "";
      if (sheet === "statement") return heading.includes("Design Statement");
      const name = document.querySelector("#designers-notes h3")?.textContent ?? "";
      return heading.includes("Design Decisions") && name.startsWith(`${moment} ·`);
    }, { timeout: 60000 }, sheet, moment);
    await page.waitForFunction(() => {
      const images = [...document.querySelectorAll("#designers-notes img")];
      return images.length === 0 || images.every((img) => !img.getAttribute("src") || (img.complete && img.naturalWidth > 0));
    }, { timeout: 60000 }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 600));
    await installExportFrame(page);
    await page.addStyleTag({
      content: `
        body.lm-export .home-overview:not(#designers-notes) { display: none !important; }
        body.lm-export #designers-notes {
          height: ${FRAME.height}px !important;
          min-height: ${FRAME.height}px !important;
          max-height: ${FRAME.height}px !important;
        }
      `,
    });
    await page.evaluate(() => {
      const shell = document.querySelector(".site-shell");
      const target = document.querySelector("#designers-notes");
      if (shell && target) shell.scrollTop = target.offsetTop;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    await withCaptureChrome(page, async () => {
      const box = await page.evaluate(() => {
        const node = document.querySelector("#designers-notes");
        const rect = node.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      });
      await page.screenshot({
        path: path.join(outDir, file),
        type: "png",
        clip: { x: box.x, y: box.y, width: box.width, height: box.height },
      });
    });
    console.log(`wrote ${file}`);
  }
} finally {
  await browser.close();
}
console.log(outDir);
