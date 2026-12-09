/**
 * Reusable frame capture for Living Morphologies exports.
 * PDF keeps HTML text and SVG as vectors. Canvas, WebGL, and video are
 * stamped as rasters at their backing-store size when the buffer can be read.
 * PNG is a full-frame screenshot. SVG is reserved for a later exporter.
 */

import { mkdir } from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer-core";

export const CHROME_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

/** Authored classroom sheet. The live CSS ratio is 1920 × 2160/7407, which is this sheet. */
export const FRAME = { width: 1920, height: 560 };

export const FORMATS = ["pdf", "png", "svg"];

const SESSION_CSS = `
  html, body { background: #000 !important; }
  body.lm-export > .site-frame {
    transform: none !important;
    width: ${FRAME.width}px !important;
    height: ${FRAME.height}px !important;
    min-width: ${FRAME.width}px !important;
    min-height: ${FRAME.height}px !important;
    overflow: hidden !important;
  }
  body.lm-export .home-hero,
  body.lm-export .home-rail,
  body.lm-export .site-display-tools,
  body.lm-export .screen-record,
  body.lm-export .home-scroll-cue,
  body.lm-export nextjs-portal {
    display: none !important;
  }
  body.lm-export .site-shell,
  body.lm-export .site-edit-canvas,
  body.lm-export .site-main,
  body.lm-export .home-page,
  body.lm-export #demo-workflow {
    height: ${FRAME.height}px !important;
    min-height: ${FRAME.height}px !important;
    max-height: ${FRAME.height}px !important;
    overflow: hidden !important;
    background: #000 !important;
    scroll-snap-type: none !important;
  }
  body.lm-export #demo-workflow {
    padding-bottom: 0 !important;
  }
  @page { size: ${FRAME.width}px ${FRAME.height}px; margin: 0; }
`;

const CAPTURE_CSS = `
  body.lm-export-capture #demo-workflow header nav,
  body.lm-export-capture #demo-workflow header button,
  body.lm-export-capture #demo-workflow [class*="cursor"],
  body.lm-export-capture #demo-workflow [class*="videoPage"] button {
    display: none !important;
  }
  /* The lab column is sized to its content. In print that width becomes a blank page. */
  body.lm-export-capture #demo-workflow [class*="logic"] {
    grid-template-columns: 11.5rem minmax(0, 1.35fr) minmax(0, 1fr) !important;
  }
  body.lm-export-capture #demo-workflow [class*="logic"] > section {
    width: auto !important;
    max-width: 100% !important;
    min-width: 0 !important;
    overflow: hidden !important;
  }
  /* The lab is max-content. Wider than the sheet, Chrome prints an empty page. */
  body.lm-export-capture #demo-workflow [class*="watch"] {
    width: 100% !important;
    max-width: 100% !important;
    grid-template-columns: minmax(0, 8.4rem) minmax(0, 1fr) !important;
  }
  /* Print collapses the aerial enclosure flex chain, so the canvas paints as a corner thumbnail. */
  body.lm-export-capture #demo-workflow [data-part="enclosure-aerial"],
  body.lm-export-capture #demo-workflow [data-part="enclosure-aerial"] .site-view,
  body.lm-export-capture #demo-workflow [data-part="enclosure-aerial"] .site-enclosure-gen-frame,
  body.lm-export-capture #demo-workflow [data-part="enclosure-aerial"] .site-enclosure-gen-view,
  body.lm-export-capture #demo-workflow [data-part="enclosure-aerial"] canvas {
    width: 100% !important;
    height: 100% !important;
    min-height: 520px !important;
  }
`;

export async function launchExportBrowser(options = {}) {
  let executablePath = process.env.CHROME_PATH;
  if (!executablePath) {
    const { existsSync } = await import("node:fs");
    executablePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  }
  if (!executablePath) throw new Error("Chrome was not found. Set CHROME_PATH.");
  const deviceScaleFactor = options.deviceScaleFactor ?? (Number(process.env.EXPORT_DPR) || 2);
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    protocolTimeout: options.protocolTimeout ?? 600000,
    args: [
      `--window-size=${FRAME.width},${FRAME.height + 80}`,
      "--hide-scrollbars",
      "--enable-webgl",
      "--ignore-gpu-blocklist",
      "--use-angle=default",
      "--force-color-profile=srgb",
    ],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: FRAME.width, height: FRAME.height, deviceScaleFactor });
  await page.emulateMediaType("screen");
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await page.evaluateOnNewDocument((ratio) => {
    const root = window;
    root.__lmExportLock = true;
    root.__lmExportRatio = ratio || 0;
    const original = HTMLElement.prototype.click;
    HTMLElement.prototype.click = function patchedClick(...args) {
      if (root.__lmExportLock && this.closest("#demo-workflow header")) return undefined;
      return original.apply(this, args);
    };
    window.addEventListener("lm-catalog-handoff", (event) => {
      if (root.__lmExportLock) event.stopImmediatePropagation();
    }, true);
    if (!ratio) return;
    const min = Math.min;
    Math.min = function (...args) {
      if (args.length === 2 && typeof args[0] === "number" && typeof args[1] === "number") {
        const dpr = window.devicePixelRatio || ratio;
        const other = args[0] === dpr ? args[1] : args[1] === dpr ? args[0] : null;
        if (other === 1.25 || other === 1.5 || other === 2) return dpr;
      }
      return min.apply(this, args);
    };
  }, options.liftWebGlRatio ? deviceScaleFactor : 0);
  return { browser, page };
}

export async function installExportFrame(page) {
  await page.addStyleTag({ content: SESSION_CSS + CAPTURE_CSS });
  await page.evaluate(() => document.body.classList.add("lm-export"));
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
}

/** Hide chapter navigation and playback for the capture, then restore them. */
export async function withCaptureChrome(page, run) {
  await page.evaluate(() => document.body.classList.add("lm-export-capture"));
  try {
    return await run();
  } finally {
    await page.evaluate(() => document.body.classList.remove("lm-export-capture")).catch(() => undefined);
  }
}

async function stampPaintedMedia(page) {
  return page.evaluate(async () => {
    const notes = [];
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const gifs = [...document.querySelectorAll("#demo-workflow img")].filter((img) => /\.gif(\?|$)/i.test(img.currentSrc || img.src));
    let stampedGifs = 0;
    const sampleInk = (source) => {
      const probe = document.createElement("canvas");
      const width = Math.min(64, source.naturalWidth || source.width || 64);
      const height = Math.min(64, source.naturalHeight || source.height || 64);
      probe.width = width;
      probe.height = height;
      const context = probe.getContext("2d", { willReadFrequently: true });
      if (!context) return 0;
      context.drawImage(source, 0, 0, width, height);
      const data = context.getImageData(0, 0, width, height).data;
      let ink = 0;
      for (let index = 0; index < data.length; index += 16) {
        if (data[index] + data[index + 1] + data[index + 2] > 48) ink += 1;
      }
      return ink;
    };
    for (const img of gifs) {
      if (!img.naturalWidth || !img.naturalHeight) continue;
      let best = "";
      let bestInk = -1;
      const until = performance.now() + 10000;
      while (performance.now() < until) {
        const ink = sampleInk(img);
        if (ink > bestInk) {
          const canvas = document.createElement("canvas");
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const context = canvas.getContext("2d");
          if (!context) break;
          try {
            context.drawImage(img, 0, 0);
            best = canvas.toDataURL("image/png");
            bestInk = ink;
          } catch {
            notes.push("A GIF frame could not be copied into the PDF.");
            break;
          }
        }
        if (bestInk > 120) break;
        await sleep(200);
      }
      if (best) {
        img.src = best;
        stampedGifs += 1;
      }
    }
    if (stampedGifs) notes.push(`${stampedGifs} animated GIF frames embedded at their native pixel size.`);
    const canvases = [...document.querySelectorAll("#demo-workflow canvas")];
    let stamped = 0;
    for (const canvas of canvases) {
      if (!canvas.width || !canvas.height) continue;
      let context = null;
      try { context = canvas.getContext("2d"); } catch { continue; }
      if (!context) continue;
      try {
        const url = canvas.toDataURL("image/png");
        if (!url || url.length < 200) continue;
        const image = document.createElement("img");
        image.alt = canvas.getAttribute("aria-label") || "";
        image.dataset.exportStamp = "canvas";
        image.src = url;
        image.style.position = "absolute";
        image.style.inset = "0";
        image.style.width = "100%";
        image.style.height = "100%";
        image.style.objectFit = "contain";
        image.style.pointerEvents = "none";
        const parent = canvas.parentElement;
        if (!parent) continue;
        if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
        canvas.style.visibility = "hidden";
        parent.appendChild(image);
        stamped += 1;
      } catch {
        // A live canvas can stay for the printer when its buffer cannot be copied.
      }
    }
    if (stamped) notes.push(`${stamped} canvas drawings embedded at their buffer size.`);
    const videos = [...document.querySelectorAll("#demo-workflow video")];
    for (const video of videos) {
      if (video.readyState < 2) {
        await new Promise((resolve) => {
          const done = () => resolve();
          video.addEventListener("loadeddata", done, { once: true });
          setTimeout(done, 4000);
        });
      }
      if (video.duration > 2 && video.currentTime < 0.4) {
        const target = Math.min(4, video.duration * 0.35);
        await new Promise((resolve) => {
          const done = () => resolve();
          video.addEventListener("seeked", done, { once: true });
          try { video.currentTime = target; } catch { resolve(); }
          setTimeout(done, 2500);
        });
      }
      video.pause();
      if (!video.videoWidth) {
        notes.push("A video had no decoded frame and was left as a video element.");
        continue;
      }
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext("2d");
      if (!context) continue;
      context.drawImage(video, 0, 0);
      const image = document.createElement("img");
      image.alt = "";
      image.dataset.exportStamp = "video";
      image.src = canvas.toDataURL("image/png");
      const computed = getComputedStyle(video);
      image.style.position = "absolute";
      image.style.inset = "0";
      image.style.width = "100%";
      image.style.height = "100%";
      image.style.objectFit = computed.objectFit;
      image.style.objectPosition = computed.objectPosition;
      image.style.transform = computed.transform;
      image.style.transformOrigin = computed.transformOrigin;
      const parent = video.parentElement;
      if (parent && getComputedStyle(parent).position === "static") parent.style.position = "relative";
      video.style.visibility = "hidden";
      parent?.appendChild(image);
      notes.push(`Video frame stamped at ${video.videoWidth}×${video.videoHeight}.`);
    }

    const canvasCount = document.querySelectorAll("#demo-workflow canvas").length;
    if (canvasCount) notes.push(`${canvasCount} canvas surfaces left in the live frame so WebGL buffers are not replaced with a blank read.`);
    await sleep(30);
    return notes;
  });
}

export async function settleFrame(page, { timeout = 22000 } = {}) {
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  const started = Date.now();
  const notes = [];
  let last = ["Workflow frame is missing."];
  while (Date.now() - started < timeout) {
    last = await page.evaluate(() => {
      const root = document.querySelector("#demo-workflow");
      if (!root) return ["Workflow frame is missing."];
      const text = root.innerText || "";
      const images = [...root.querySelectorAll("img")];
      const waiting = images.filter((img) => img.getAttribute("src") && (!img.complete || img.naturalWidth === 0));
      const busy = /reading the selected|could not be|building the primary|smoothing the enclosure|still landing|still loading|preparing the enclosure|loading the building|growing the enclosure|primary membrane/i.test(text) || waiting.length > 0;
      if (busy) return null;
      const left = [];
      if (waiting.length) left.push(`${waiting.length} images had not decoded.`);
      return left;
    });
    if (last) break;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if (!last) {
    notes.push("A loading message was still visible at capture.");
  } else {
    notes.push(...last);
  }
  const hasCanvas = await page.evaluate(() => [...document.querySelectorAll("#demo-workflow canvas")].some((canvas) => canvas.offsetWidth > 0)).catch(() => false);
  if (hasCanvas) await new Promise((resolve) => setTimeout(resolve, 900));
  return notes;
}

const MEMBRANE_PROGRESS = /still landing|still loading|building the primary|smoothing the enclosure|seating pocket|reading the room|preparing the enclosure|loading the building|growing the enclosure|program map is still|scanning the enclosure/i;

/**
 * Ready when the enclosure reports generation complete, progress notes are gone,
 * and the live canvas has stopped changing. A fixed delay is not the condition.
 */
export async function waitForMembrane(page, { timeout = 420000 } = {}) {
  const started = Date.now();
  let last = "";
  const sample = async () => {
    const handle = await page.$("#demo-workflow [data-part='void-enclosure'] .site-canvas, #demo-workflow [data-part='void-enclosure'] canvas");
    if (!handle) return "";
    const buffer = Buffer.from(await handle.screenshot({ type: "png" }));
    await handle.dispose();
    let hash = 0;
    for (let index = 0; index < buffer.length; index += 64) hash = (hash + buffer[index] * (index + 1)) % 1000000007;
    return `${buffer.length}:${hash}`;
  };
  while (Date.now() - started < timeout) {
    const state = await page.evaluate(() => {
      const root = document.querySelector("#demo-workflow");
      const notes = [...root.querySelectorAll(".site-note")].map((node) => (node.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean);
      const canvases = [...root.querySelectorAll("canvas")].filter((canvas) => canvas.getBoundingClientRect().width > 80).length;
      return { notes, canvases };
    });
    last = state.notes.join(" | ");
    const complete = state.notes.some((note) => /enclosure generation complete/i.test(note));
    const busy = state.notes.some((note) => MEMBRANE_PROGRESS.test(note));
    if (complete && !busy && state.canvases > 0) {
      const first = await sample();
      await new Promise((resolve) => setTimeout(resolve, 500));
      const second = await sample();
      if (first && first === second) return { ready: true, note: last };
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return { ready: false, note: last };
}

/** The aerial enclosure canvas collapses to a corner unless its box is pinned to the page panel. */
async function pinEnclosureAerial(page) {
  await page.evaluate(() => {
    const host = document.querySelector("#demo-workflow [data-part='enclosure-aerial']");
    const panel = host?.closest("section");
    if (!host || !panel) return;
    const box = panel.getBoundingClientRect();
    const pin = (node) => {
      node.style.position = "absolute";
      node.style.inset = "0";
      node.style.width = `${box.width}px`;
      node.style.height = `${box.height}px`;
      node.style.minHeight = "0";
    };
    pin(host);
    host.querySelectorAll(".site-view, .site-enclosure-gen-frame, .site-enclosure-gen-view").forEach((node) => {
      if (node instanceof HTMLElement) pin(node);
    });
    window.dispatchEvent(new Event("resize"));
  });
  await new Promise((resolve) => setTimeout(resolve, 1200));
}

async function pinPrintBoxes(page) {
  await page.evaluate(() => {
    document.querySelectorAll("#demo-workflow [class*='watch'] [class*='field']").forEach((node) => {
      if (!(node instanceof HTMLElement)) return;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return;
      node.style.setProperty("width", `${Math.round(rect.width)}px`, "important");
      node.style.setProperty("height", `${Math.round(rect.height)}px`, "important");
      node.style.setProperty("max-width", `${Math.round(rect.width)}px`, "important");
      node.style.setProperty("max-height", `${Math.round(rect.height)}px`, "important");
    });
  });
}
async function stampCompositedCanvases(page) {
  if (await page.$("#demo-workflow [data-part='enclosure-aerial']")) await pinEnclosureAerial(page);
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await new Promise((resolve) => setTimeout(resolve, 400));
  const boxes = await page.evaluate(() => {
    return [...document.querySelectorAll("#demo-workflow canvas")].flatMap((canvas, index) => {
      if (canvas.dataset.exportStamped === "canvas") return [];
      const style = getComputedStyle(canvas);
      if (style.display === "none" || style.visibility === "hidden") return [];
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return [];
      canvas.dataset.exportCanvasIndex = String(index);
      return [{ index, width: Math.round(rect.width), height: Math.round(rect.height) }];
    });
  });
  let largest = 0;
  let stamped = 0;
  for (const box of boxes) {
    const handle = await page.$(`#demo-workflow canvas[data-export-canvas-index="${box.index}"]`);
    if (!handle) continue;
    const buffer = Buffer.from(await handle.screenshot({ type: "png" }));
    await handle.dispose();
    if (!buffer.length) continue;
    await page.evaluate((index, url, width, height) => {
      const canvas = document.querySelector(`#demo-workflow canvas[data-export-canvas-index="${index}"]`);
      if (!canvas?.parentElement) return;
      const image = document.createElement("img");
      image.alt = "";
      image.dataset.exportStamp = "webgl";
      image.src = url;
      image.style.position = "absolute";
      image.style.left = "0";
      image.style.top = "0";
      image.style.width = `${width}px`;
      image.style.height = `${height}px`;
      image.style.maxWidth = "none";
      image.style.objectFit = "fill";
      image.style.pointerEvents = "none";
      image.style.zIndex = "1";
      const parent = canvas.parentElement;
      if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
      canvas.style.visibility = "hidden";
      parent.appendChild(image);
    }, box.index, `data:image/png;base64,${buffer.toString("base64")}`, box.width, box.height);
    stamped += 1;
    largest = Math.max(largest, box.width * box.height);
  }
  if (!stamped) return [];
  return [`${stamped} composited canvas views embedded from the live frame. Largest view covers ${largest} CSS pixels.`];
}

/**
 * Capture the prepared workflow frame.
 * `format: "svg"` is intentionally unimplemented so a later exporter can add it
 * without a second pipeline.
 */
export async function captureFrame(page, { format, file, width = FRAME.width, height = FRAME.height }) {
  if (!FORMATS.includes(format)) throw new Error(`Unknown format ${format}`);
  if (format === "svg") {
    throw new Error("SVG export is reserved. The capture pipeline accepts the format, and a full-page SVG writer is not implemented yet.");
  }
  await mkdir(path.dirname(file), { recursive: true });
  const stampNotes = format === "pdf" ? [...await stampPaintedMedia(page), ...await stampCompositedCanvases(page)] : [];
  if (format === "pdf") await pinPrintBoxes(page);
  if (format === "png") {
    const box = await page.evaluate(() => {
      const node = document.querySelector("#demo-workflow");
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
    await page.screenshot({
      path: file,
      type: "png",
      clip: { x: box.x, y: box.y, width: box.width, height: box.height },
    });
    return { notes: stampNotes, width: box.width, height: box.height };
  }
  await page.pdf({
    path: file,
    width: `${width}px`,
    height: `${height}px`,
    printBackground: true,
    preferCSSPageSize: true,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    pageRanges: "1",
  });
  return { notes: stampNotes, width, height };
}

/** Used when Chrome prints an empty page for a sheet that is visible on screen. */
export async function captureRasterFallback(page, file) {
  const box = await page.evaluate(() => {
    const node = document.querySelector("#demo-workflow");
    const rect = node.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
  const png = await page.screenshot({ type: "png", clip: box });
  const raster = await page.browser().newPage();
  await raster.setViewport({ width: FRAME.width, height: FRAME.height, deviceScaleFactor: 1 });
  await raster.setContent(`<!doctype html><html><body style="margin:0;background:#000"><img alt="" width="${FRAME.width}" height="${FRAME.height}" src="data:image/png;base64,${Buffer.from(png).toString("base64")}"></body></html>`, { waitUntil: "load" });
  await raster.pdf({
    path: file,
    width: `${FRAME.width}px`,
    height: `${FRAME.height}px`,
    printBackground: true,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    pageRanges: "1",
  });
  await raster.close();
  return { notes: ["Chrome printed an empty page for this sheet. The PDF embeds a 2× screen capture, so its text is not selectable."], width: FRAME.width, height: FRAME.height };
}

export async function uiClick(page, source) {
  const ok = await page.evaluate((finder) => {
    const node = new Function(`return (${finder});`)();
    if (!(node instanceof HTMLElement)) return false;
    window.__lmExportLock = false;
    node.click();
    window.__lmExportLock = true;
    return true;
  }, source);
  if (!ok) throw new Error(`No control matched ${source}`);
}

/**
 * Raise three.js pixel ratio inside this page only. Geometry, cameras, and materials stay.
 * Raw WebGL that already reads devicePixelRatio is left to that path.
 * Object ids have to stay on one CDP session; a second session cannot see them.
 */
export async function raiseExportResolution(page, ratio) {
  const client = await page.createCDPSession();
  let renderers = 0;
  try {
    const evaluated = await client.send("Runtime.evaluate", {
      expression: `(() => {
        const root = document.querySelector("#demo-workflow");
        const key = root && Object.keys(root).find((name) => name.startsWith("__reactFiber$") || name.startsWith("__reactContainer$"));
        let fiber = key ? root[key] : null;
        if (fiber && fiber.stateNode && fiber.stateNode.current) fiber = fiber.stateNode.current;
        const seen = new Set();
        let found = null;
        const consider = (value, depth) => {
          if (!value || typeof value !== "object" || seen.has(value) || depth > 5 || found) return;
          seen.add(value);
          if (typeof value.setPixelRatio === "function" && value.domElement instanceof HTMLCanvasElement) {
            found = value;
            return;
          }
          if (value.gl && typeof value.gl.setPixelRatio === "function" && value.gl.domElement instanceof HTMLCanvasElement) {
            found = value.gl;
            return;
          }
          if (value.renderer) consider(value.renderer, depth + 1);
          if (value.stage) consider(value.stage, depth + 1);
          if (value.current) consider(value.current, depth + 1);
        };
        const walk = (node, guard) => {
          if (!node || seen.has(node) || guard > 12000 || found) return;
          seen.add(node);
          let hook = node.memoizedState;
          let count = 0;
          while (hook && count < 40) {
            consider(hook.memoizedState, 0);
            hook = hook.next;
            count += 1;
          }
          walk(node.child, guard + 1);
          walk(node.sibling, guard + 1);
        };
        walk(fiber, 0);
        return found ? Object.getPrototypeOf(found) : null;
      })()`,
      returnByValue: false,
    });
    if (evaluated.result?.objectId) {
      const queried = await client.send("Runtime.queryObjects", { prototypeObjectId: evaluated.result.objectId });
      const applied = await client.send("Runtime.callFunctionOn", {
        objectId: queried.objects.objectId,
        functionDeclaration: `function (ratio) {
          const force = (object) => {
            if (!object || typeof object.setPixelRatio !== "function") return;
            if (!object.__lmForcedRatio) {
              const original = object.setPixelRatio;
              object.setPixelRatio = function (value) {
                const floor = window.__lmExportRatio || ratio;
                return original.call(this, Math.max(Number(value) || 0, floor));
              };
              object.__lmForcedRatio = true;
            }
            if (!object.__lmGuardedSize && typeof object.setSize === "function") {
              const originalSize = object.setSize;
              object.setSize = function (width, height, updateStyle) {
                const canvas = this.domElement;
                const cssW = canvas?.clientWidth || 0;
                const cssH = canvas?.clientHeight || 0;
                const pixelRatio = this.getPixelRatio?.() || window.__lmExportRatio || 1;
                if (cssW > 8 && cssH > 8 && Math.abs(width - cssW) < 3 && Math.abs(height - cssH) < 3) {
                  const readyW = Math.round(cssW * pixelRatio);
                  const readyH = Math.round(cssH * pixelRatio);
                  if (Math.abs(canvas.width - readyW) < 4 && Math.abs(canvas.height - readyH) < 4) return undefined;
                }
                return originalSize.call(this, width, height, updateStyle);
              };
              object.__lmGuardedSize = true;
            }
          };
          let count = 0;
          for (const renderer of this) {
            const canvas = renderer && renderer.domElement;
            if (!(canvas instanceof HTMLCanvasElement) || canvas.clientWidth < 2 || canvas.clientHeight < 2) continue;
            force(Object.getPrototypeOf(renderer));
            force(renderer);
            renderer.setPixelRatio(ratio);
            renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
            count += 1;
          }
          return count;
        }`,
        arguments: [{ value: ratio }],
        returnByValue: true,
      });
      renderers = applied.result?.value ?? 0;
    }
  } catch (error) {
    renderers = 0;
    await page.evaluate((message) => {
      window.__lmExportRatioNote = message;
    }, error instanceof Error ? error.message : String(error)).catch(() => undefined);
  }
  await client.detach().catch(() => undefined);
  const stores = await page.evaluate(async (ratio) => {
    const seen = new Set();
    let stores = 0;
    const consider = (value, depth) => {
      if (!value || typeof value !== "object" || seen.has(value) || depth > 5) return;
      seen.add(value);
      if (typeof value.setDpr === "function" && value.gl && typeof value.gl.setPixelRatio === "function") {
        value.setDpr(ratio);
        value.invalidate?.();
        stores += 1;
        return;
      }
      if (value.current) consider(value.current, depth + 1);
      if (value.gl && value.gl !== value) consider(value.gl, depth + 1);
    };
    for (const canvas of document.querySelectorAll("#demo-workflow canvas")) {
      const key = Object.keys(canvas).find((name) => name.startsWith("__reactFiber$"));
      let fiber = key ? canvas[key] : null;
      let guard = 0;
      while (fiber && guard < 40) {
        let hook = fiber.memoizedState;
        let count = 0;
        while (hook && count < 40) {
          consider(hook.memoizedState, 0);
          hook = hook.next;
          count += 1;
        }
        fiber = fiber.return;
        guard += 1;
      }
    }
    window.dispatchEvent(new Event("resize"));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return { stores, fibers: [...document.querySelectorAll("#demo-workflow canvas")].map((canvas) => {
      const own = Object.keys(canvas).filter((name) => name.startsWith("__")).map((name) => name.split("$")[0]);
      return `${canvas.className || "canvas"} fibers=${own.join(",") || "none"} ${canvas.clientWidth}x${canvas.clientHeight}`;
    }) };
  }, ratio);
  return { renderers, stores: stores.stores, fibers: stores.fibers };
}

export async function measureCanvases(page) {
  return page.evaluate(() => {
    const root = document.querySelector("#demo-workflow");
    const glLimits = { max: 0 };
    return [...root.querySelectorAll("canvas")].map((canvas) => {
      const cssW = Math.round(canvas.clientWidth);
      const cssH = Math.round(canvas.clientHeight);
      let kind = "blank";
      try {
        const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
        if (gl) {
          kind = "webgl";
          glLimits.max = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || glLimits.max;
        }
      } catch {
        kind = "2d";
      }
      if (kind === "blank") {
        try {
          kind = canvas.getContext("2d") ? "2d" : "painted";
        } catch {
          kind = "painted";
        }
      }
      const ratio = cssW > 0 ? Math.round((canvas.width / cssW) * 100) / 100 : 0;
      return { kind, cssW, cssH, bufferW: canvas.width, bufferH: canvas.height, ratio, maxBuffer: glLimits.max };
    }).filter((canvas) => canvas.cssW > 8 && canvas.cssH > 8);
  });
}
