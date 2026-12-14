/**
 * One screenshot of the published site. It does not deploy or change the project.
 *   npx --yes tsx scripts/academic/capture-published-revision.mjs
 */
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { CHROME_CANDIDATES } from "../export/capture.mjs";

const out = path.join(os.tmpdir(), "lm-diag", "published");
await mkdir(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME_CANDIDATES.find((candidate) => existsSync(candidate)),
  headless: true,
  args: ["--hide-scrollbars", "--window-size=1920,640"],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 560, deviceScaleFactor: 2 });
  const response = await page.goto("https://livingmorphologies.vercel.app/", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const file = path.join(out, "published-home.png");
  await page.screenshot({ path: file, type: "png" });
  const meta = await sharp(file).metadata();
  console.log(JSON.stringify({ status: response?.status(), width: meta.width, height: meta.height, file }));
} finally {
  await browser.close();
}
