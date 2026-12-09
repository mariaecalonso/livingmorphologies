/**
 * Short checks of bound presentation records on the live workflow.
 * One sample per page. No archival movie is encoded.
 *
 *   npx --yes tsx scripts/export/system/probe-media.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEMO_CHAPTERS } from "../../../lib/demo-workflow/chapters.ts";
import { launchExportBrowser, installExportFrame } from "../capture.mjs";
import { createNavigator } from "../navigate.mjs";
import { buildWorkflowPages } from "../registry.mjs";
import { loadPhysarumFilm } from "./physarum-film.mjs";

const root = process.cwd();
const base = process.env.EXPORT_BASE ?? "http://127.0.0.1:43141";
const inventory = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(root, "exports/assets/inventory.json"), "utf8"));
const sealed = new Set(["wf-film-research", "wf-film-generative", "06-placement", "08-renders"]);
const items = inventory.presentationMedia.items.filter((item) => !sealed.has(item.id));
const pages = buildWorkflowPages();
const groups = new Map();
for (const item of items) {
  const key = `${item.chapter}\t${item.page}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(item);
}

const prior = await readFile(path.join(root, "exports/current/component-checks.json"), "utf8").then((text) => JSON.parse(text).items ?? {}).catch(() => ({}));
const session = await launchExportBrowser({ deviceScaleFactor: 1, protocolTimeout: 180000 });
const navigation = createNavigator(session.page, DEMO_CHAPTERS, { timeout: 90000, settleMs: 1200, retries: 1 });
const results = { ...prior };
try {
  await session.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  await session.page.goto(`${base}/#demo-workflow`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await session.page.waitForSelector("[data-demo-root]", { timeout: 60000 });
  await installExportFrame(session.page);
  const film = await loadPhysarumFilm(root);
  for (const [key, group] of groups) {
    if (group.every((item) => prior[item.id]?.status === "verified")) continue;
    const [chapter, title] = key.split("\t");
    const entry = pages.find((page) => page.chapter === chapter && page.title === title);
    let sample = null;
    let error = null;
    if (!entry) error = "The page is not in the live chapter registry.";
    else {
      try {
        await navigation.prepare(entry);
        const boxes = group.map((item) => item.box ?? null);
        sample = await session.page.evaluate(async (regions) => {
          const root = document.querySelector("#demo-workflow");
          const nodes = [...root.querySelectorAll("canvas, video, img, svg")];
          const read = (node) => {
            const box = node.getBoundingClientRect();
            let pixels = null;
            const paintable = node instanceof HTMLCanvasElement ? node.width > 0 && node.height > 0
              : node instanceof HTMLVideoElement ? node.videoWidth > 0
              : node instanceof HTMLImageElement ? node.naturalWidth > 0 : false;
            if (paintable) {
              try {
                const copy = document.createElement("canvas");
                copy.width = 8;
                copy.height = 8;
                copy.getContext("2d", { willReadFrequently: true }).drawImage(node, 0, 0, 8, 8);
                pixels = copy.toDataURL();
              } catch { pixels = "unreadable"; }
            }
            return {
              tag: node.tagName,
              width: node instanceof HTMLVideoElement ? node.videoWidth : node instanceof HTMLCanvasElement ? node.width : node instanceof HTMLImageElement ? node.naturalWidth : box.width,
              height: node instanceof HTMLVideoElement ? node.videoHeight : node instanceof HTMLCanvasElement ? node.height : node instanceof HTMLImageElement ? node.naturalHeight : box.height,
              left: box.left, top: box.top, right: box.right, bottom: box.bottom,
              time: node instanceof HTMLVideoElement ? node.currentTime : null,
              pixels,
            };
          };
          const inside = (node, region) => {
            if (!region) return true;
            const box = node.getBoundingClientRect();
            const cx = box.left + box.width / 2;
            const cy = box.top + box.height / 2;
            return cx >= region.x && cx <= region.x + region.w && cy >= region.y && cy <= region.y + region.h;
          };
          const first = nodes.map(read);
          await new Promise((resolve) => setTimeout(resolve, 2200));
          const second = nodes.map(read);
          return regions.map((region) => {
            const indexes = nodes.map((node, index) => inside(node, region) ? index : -1).filter((index) => index >= 0);
            const chosen = indexes.map((index) => second[index]);
            const changed = indexes.some((index) => first[index].pixels && second[index].pixels && first[index].pixels !== second[index].pixels)
              || indexes.some((index) => first[index].time != null && second[index].time != null && second[index].time > first[index].time + 0.05);
            const sized = chosen.find((item) => item.width > 2 && item.height > 2) ?? null;
            return {
              count: indexes.length,
              videos: chosen.filter((item) => item.tag === "VIDEO").length,
              canvases: chosen.filter((item) => item.tag === "CANVAS").length,
              changed,
              sized,
            };
          });
        }, boxes);
      } catch (failure) {
        error = failure instanceof Error ? failure.message : String(failure);
        navigation.reset();
      }
    }
    for (const [index, item] of group.entries()) {
      const reading = Array.isArray(sample) ? sample[index] : sample;
      results[item.id] = judge(item, reading, error, item.id === "video-physarum" ? film : null);
      console.log(`${item.id} ${results[item.id].status} ${results[item.id].finalState}`);
    }
  }
} finally {
  await session.browser.close();
}

const report = {
  contract: "living-morphologies-component-check-v1",
  generatedAt: new Date().toISOString(),
  scope: "workflow-component",
  note: "Short mounted samples. Full-length archival media was not encoded. A last-frame hold is verified only when the ending was watched.",
  items: results,
};
await writeFile(path.join(root, "exports/current/component-checks.json"), `${JSON.stringify(report, null, 2)}\n`);
const verified = Object.values(results).filter((item) => item.status === "verified").length;
const open = Object.values(results).filter((item) => item.status !== "verified");
console.log(JSON.stringify({ verified, open: open.map((item) => `${item.id}: ${item.finalState}`) }, null, 2));

function judge(item, sample, error, film) {
  const timing = {
    durationMs: item.durationMs ?? null,
    loop: Boolean(item.loop),
    hold: item.powerpoint?.hold ?? null,
    filmEndSeconds: film?.filmEndSeconds ?? null,
    clips: film?.clips?.length ?? null,
  };
  if (error || !sample) {
    return { id: item.id, status: "unsupported", readiness: "not-mounted", timing, resolution: null, playback: "not-observed", finalState: "not-observed", reason: error ?? "The page did not mount." };
  }
  const resolution = sample.sized ? { width: Math.round(sample.sized.width), height: Math.round(sample.sized.height), canvases: sample.canvases, videos: sample.videos } : null;
  const readiness = sample.count > 0 ? "mounted" : "empty";
  const playback = sample.changed ? "moving" : "still";
  let finalState = "not-observed";
  let status = "unsupported";
  if (film && sample.videos + sample.canvases > 0) {
    finalState = "source-hold-not-watched";
    status = "unsupported";
  } else if (readiness === "mounted" && item.loop && playback === "moving") {
    finalState = "loop-observed";
    status = "verified";
  } else if (readiness === "mounted" && !item.loop && playback === "moving") {
    finalState = "hold-not-watched";
    status = "unsupported";
  } else if (readiness === "mounted") {
    finalState = playback === "still" ? "still-no-motion" : "not-observed";
    status = "unsupported";
  }
  return { id: item.id, status, readiness, timing, resolution, playback, finalState, reason: status === "verified" ? "The mounted component was moving and its hold is a loop." : `Mounted check did not establish the final state (${finalState}).` };
}
