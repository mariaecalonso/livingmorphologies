/**
 * Reads one frame from an existing MP4. Does not re-encode the file.
 */
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer-core";

const chrome = process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

export async function extractVideoFrame(file, dest, { fraction = 1 } = {}) {
  const root = path.dirname(path.resolve(file));
  const name = path.basename(file);
  const server = createServer(async (request, response) => {
    const asked = decodeURIComponent((request.url || "/").split("?")[0]);
    if (asked === "/frame.html") {
      response.setHeader("content-type", "text/html");
      response.end(`<!doctype html><body style="margin:0;background:#000"><video id="v" muted playsinline></video></body>`);
      return;
    }
    const target = path.join(root, path.basename(asked));
    let size = 0;
    try { size = statSync(target).size; } catch { response.statusCode = 404; response.end(); return; }
    response.setHeader("content-type", "video/mp4");
    response.setHeader("accept-ranges", "bytes");
    const range = request.headers.range;
    if (range) {
      const match = /bytes=(\d+)-(\d+)?/.exec(range);
      const start = match ? Number(match[1]) : 0;
      const end = match && match[2] ? Number(match[2]) : Math.min(size - 1, start + 1024 * 1024 - 1);
      response.statusCode = 206;
      response.setHeader("content-range", `bytes ${start}-${end}/${size}`);
      response.setHeader("content-length", String(end - start + 1));
      createReadStream(target, { start, end }).pipe(response);
      return;
    }
    response.setHeader("content-length", String(size));
    createReadStream(target).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    protocolTimeout: 120000,
    args: ["--autoplay-policy=no-user-gesture-required", "--disable-gpu-sandbox"],
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    await page.goto(`http://127.0.0.1:${port}/frame.html`, { waitUntil: "domcontentloaded" });
    await page.evaluate((src) => {
      const video = document.querySelector("video");
      video.src = src;
      video.load();
    }, `/${name}`);
    let duration = 0;
    let width = 0;
    let height = 0;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const state = await page.evaluate(() => {
        const video = document.querySelector("video");
        return { ready: video.readyState, duration: video.duration, width: video.videoWidth, height: video.videoHeight, error: video.error ? video.error.code : 0 };
      });
      if (state.error) throw new Error(`The video could not be opened (${state.error}).`);
      if (state.ready >= 1 && Number.isFinite(state.duration) && state.duration > 0 && state.width > 0) {
        duration = state.duration;
        width = state.width;
        height = state.height;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!duration) throw new Error(`No frame metadata for ${name}.`);
    const at = Math.max(0, Math.min(duration - 0.001, duration * fraction));
    await page.evaluate((time) => { document.querySelector("video").currentTime = time; }, at);
    let landed = 0;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const state = await page.evaluate(() => {
        const video = document.querySelector("video");
        return { ready: video.readyState, time: video.currentTime, seeking: video.seeking };
      });
      if (!state.seeking && state.ready >= 2 && state.time >= at - 0.2) {
        landed = state.time;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!landed) throw new Error(`Could not seek ${name} to the requested frame.`);
    const png = await page.evaluate(() => {
      const video = document.querySelector("video");
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0);
      return canvas.toDataURL("image/png");
    });
    const bytes = Buffer.from(png.split(",")[1], "base64");
    await writeFile(dest, bytes);
    return { width, height, duration, time: landed, bytes: bytes.length };
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
