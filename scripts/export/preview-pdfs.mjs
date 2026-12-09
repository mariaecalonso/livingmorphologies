import path from "node:path";
import { mkdir, readdir } from "node:fs/promises";
import puppeteer from "puppeteer-core";
import { WORKFLOW_EXPORT_DIR } from "./workflow-dir.mjs";

const root = WORKFLOW_EXPORT_DIR;
const files = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith("_")) continue;
      await walk(full);
    } else if (entry.name.endsWith(".pdf")) files.push(full);
  }
}
await walk(root);
const browser = await puppeteer.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: true,
});
const page = await browser.newPage();
await page.setViewport({ width: 1920, height: 700, deviceScaleFactor: 1 });
await mkdir(path.join(root, "_verify"), { recursive: true });
let index = 0;
for (const file of files) {
  const url = "file:///" + file.replaceAll("\\", "/");
  await page.goto(url, { waitUntil: "networkidle0", timeout: 60000 });
  await new Promise((resolve) => setTimeout(resolve, 1200));
  index += 1;
  const shot = path.join(root, "_verify", `${String(index).padStart(2, "0")}-${path.basename(file, ".pdf")}.png`);
  await page.screenshot({ path: shot });
  console.log(shot);
}
await browser.close();
