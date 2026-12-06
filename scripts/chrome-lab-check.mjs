import puppeteer from "puppeteer-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const outDir = join(process.env.TEMP ?? ".", "lm-chrome-lab-check");
mkdirSync(outDir, { recursive: true });
const routes = [
  "/lab/hybrid?wall=1&frame=1",
  "/lab/hybrid/catalog?wall=1&frame=1",
  "/lab/hybrid/method?wall=1&frame=1",
];

const browser = await puppeteer.connect({
  browserURL: "http://127.0.0.1:9222",
  defaultViewport: null,
});

const results = [];
const pages = await browser.pages();
let page = pages.find((item) => item.url().includes("127.0.0.1:43141")) ?? pages.at(-1);
if (!page) throw new Error("no Chrome page");
await page.setCacheEnabled(false);

for (const route of routes) {
  const url = `http://127.0.0.1:43141${route}`;
  await page.goto(url, { waitUntil: "networkidle2", timeout: 120000 });
  await new Promise((r) => setTimeout(r, 1500));

  const frame = page.frames().find((item) => item.url().includes("wall=1")) ?? page.mainFrame();
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(String(err)));

  if (route.includes("/lab/hybrid") && !route.includes("catalog") && !route.includes("method")) {
    await frame.evaluate(() => {
      const selects = [...document.querySelectorAll("select")];
      const size = selects[1];
      if (size) {
        size.value = "2";
        size.dispatchEvent(new Event("change", { bubbles: true }));
      }
      const grow = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Grow tree");
      grow?.click();
    });
    await new Promise((r) => setTimeout(r, 4000));
  }

  const probe = await frame.evaluate(() => {
    const presenters = document.querySelectorAll(".hybrid-mesh-present").length;
    const hidden = document.querySelectorAll(".hybrid-mesh-source").length;
    const canvas = document.querySelector(".hybrid-stage-canvas, .hybrid-stage canvas, .final-clusters-thumb canvas, .hybrid-preview-canvas");
    let lit = false;
    let backing = null;
    let presentLit = false;
    if (canvas) {
      backing = `${canvas.width}x${canvas.height}`;
      const gl = canvas.getContext("webgl2");
      if (gl) {
        const px = new Uint8Array(4);
        gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        lit = px[0] + px[1] + px[2] > 12;
      }
      const present = canvas.nextElementSibling;
      if (present?.classList?.contains("hybrid-mesh-present") && present.width > 0) {
        const ctx = present.getContext("2d");
        if (ctx) {
          const px = ctx.getImageData(Math.floor(present.width / 2), Math.floor(present.height / 2), 1, 1).data;
          presentLit = px[0] + px[1] + px[2] > 12;
        }
      }
    }
    return { presenters, hidden, backing, lit, presentLit, title: document.title };
  });

  const shot = join(outDir, route.replace(/[?&=/]/g, "_") + ".png");
  await page.screenshot({ path: shot, fullPage: false });
  results.push({ route, probe, errors: errors.slice(0, 8), shot });
}

writeFileSync(join(outDir, "report.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));