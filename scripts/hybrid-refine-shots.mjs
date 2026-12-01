import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const out = join(process.env.TEMP ?? ".", "lm-hybrid-refine");
mkdirSync(out, { recursive: true });
const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const shots = [
  ["catalog", "http://127.0.0.1:43141/lab/hybrid/catalog?wall=1&frame=1"],
  ["method", "http://127.0.0.1:43141/lab/hybrid/method?wall=1&frame=1"],
];

const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  defaultViewport: { width: 1920, height: 560, deviceScaleFactor: 1 },
  args: ["--hide-scrollbars", "--window-size=1920,560"],
});
const page = await browser.newPage();
await page.evaluateOnNewDocument(() => {
  localStorage.setItem("lm-view-mode", "presentation");
});
for (const [id, url] of shots) {
  await page.goto(url, { waitUntil: "networkidle2", timeout: 120000 });
  await new Promise((r) => setTimeout(r, 2500));
  if (id === "catalog") {
    const frame = page.frames().find((item) => item.url().includes("catalog")) ?? page.mainFrame();
    const card = await frame.$("[data-catalog-card]");
    await page.screenshot({ path: join(out, "01-catalog.jpg"), type: "jpeg", quality: 70 });
    if (card) {
      await card.click();
      await new Promise((r) => setTimeout(r, 2000));
      await page.screenshot({ path: join(out, "02-catalog-detail.jpg"), type: "jpeg", quality: 70 });
    }
  } else {
    const frame = page.frames().find((item) => item.url().includes("method")) ?? page.mainFrame();
    await page.screenshot({ path: join(out, "03-methodology.jpg"), type: "jpeg", quality: 70 });
    const analysis = await frame.$("button");
    const buttons = await frame.$$("button");
    for (const button of buttons) {
      const text = await button.evaluate((node) => node.textContent?.trim());
      if (text === "Analysis") {
        await button.click();
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 1500));
    await page.screenshot({ path: join(out, "04-analysis.jpg"), type: "jpeg", quality: 70 });
  }
}
await browser.close();
console.log(out);
