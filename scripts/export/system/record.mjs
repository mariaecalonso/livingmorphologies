/**
 * Shared recording interfaces.
 * Each one is a method, not a separate engine per workflow page.
 * A page stays unsupported until a verification for that page is recorded.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { launchExportBrowser } from "../capture.mjs";

export async function recordSurface({ html, frames = 2, width = 320, height = 180, stageDir, vector = false }) {
  const session = await launchExportBrowser({ deviceScaleFactor: 1, protocolTimeout: 60000 });
  try {
    const page = session.page;
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: "load" });
    const files = [];
    for (let index = 0; index < frames; index += 1) {
      await page.evaluate((frame) => window.renderFrame?.(frame), index);
      const file = path.join(stageDir, `frame-${index}.png`);
      await page.screenshot({ path: file, clip: { x: 0, y: 0, width, height } });
      files.push(file);
    }
    let pdf = null;
    if (vector) {
      pdf = path.join(stageDir, "surface.pdf");
      await page.pdf({ path: pdf, width: `${width}px`, height: `${height}px`, printBackground: true, pageRanges: "1" });
    }
    const hashes = await Promise.all(files.map(async (file) => createHash("sha256").update(await import("node:fs/promises").then((fs) => fs.readFile(file))).digest("hex")));
    return { ok: true, files, pdf, hashes, changed: new Set(hashes).size > 1 };
  } finally {
    await session.browser.close();
  }
}

export async function recordWebGl({ stageDir, width = 64, height = 64 }) {
  const html = `<!doctype html><canvas id="c" width="${width}" height="${height}"></canvas><script>
    window.renderFrame = () => {
      const gl = document.getElementById("c").getContext("webgl", { preserveDrawingBuffer: true });
      if (!gl) { window.__gl = null; return; }
      gl.clearColor(0, 1, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const pixels = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      window.__gl = Array.from(pixels);
    };
  </script>`;
  const session = await launchExportBrowser({ deviceScaleFactor: 1, protocolTimeout: 60000 });
  try {
    const page = session.page;
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: "load" });
    await page.evaluate(() => window.renderFrame(0));
    const pixels = await page.evaluate(() => window.__gl);
    const file = path.join(stageDir, "webgl.png");
    await page.screenshot({ path: file, clip: { x: 0, y: 0, width, height } });
    return { ok: Array.isArray(pixels) && pixels[1] === 255 && pixels[0] === 0, file, pixels };
  } finally {
    await session.browser.close();
  }
}

export async function recordInteractive({ stageDir }) {
  const html = `<!doctype html><button id="go">Open</button><p id="out"></p><script>
    document.getElementById("go").addEventListener("click", () => { document.getElementById("out").textContent = "HELD-STATE"; });
  </script>`;
  const session = await launchExportBrowser({ deviceScaleFactor: 1, protocolTimeout: 60000 });
  try {
    const page = session.page;
    await page.setViewport({ width: 320, height: 180, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: "load" });
    const before = await page.$eval("#out", (node) => node.textContent);
    await page.click("#go");
    const after = await page.$eval("#out", (node) => node.textContent);
    const file = path.join(stageDir, "interactive.png");
    await page.screenshot({ path: file });
    return { ok: before === "" && after === "HELD-STATE", before, after, file };
  } finally {
    await session.browser.close();
  }
}

/** The same seed and step function produce the same frame hashes. The website simulation is not started. */
export function recordSimulation({ seed, frames, step }) {
  let state = seed >>> 0;
  const sequence = [];
  for (let index = 0; index < frames; index += 1) {
    state = step(state, index);
    sequence.push(state >>> 0);
  }
  return { ok: true, seed: seed >>> 0, frames: sequence };
}

export async function writeSimulation(stageDir, result) {
  const file = path.join(stageDir, "simulation.json");
  await writeFile(file, `${JSON.stringify(result, null, 2)}\n`);
  return file;
}

export const CANVAS_FIXTURE = `<!doctype html><canvas id="c" width="320" height="180"></canvas><script>
  window.renderFrame = (frame) => {
    const canvas = document.getElementById("c");
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, 320, 180);
    ctx.fillStyle = "#49d7de";
    ctx.fillRect(20 + frame * 40, 70, 36, 36);
  };
</script>`;

export const SVG_FIXTURE = `<!doctype html><svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">
  <circle id="dot" cx="20" cy="90" r="16" fill="#49d7de"/>
</svg><script>
  window.renderFrame = (frame) => { document.getElementById("dot").setAttribute("cx", String(20 + frame * 40)); };
</script>`;
