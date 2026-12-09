/**
 * Samples bound presentation records on their authored clocks.
 * A changed frame is component readiness. It does not write a media deliverable.
 *
 *   npx --yes tsx scripts/export/system/sample-timelines.mjs
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEMO_CHAPTERS } from "../../../lib/demo-workflow/chapters.ts";
import { launchExportBrowser, installExportFrame } from "../capture.mjs";
import { createNavigator } from "../navigate.mjs";
import { buildWorkflowPages } from "../registry.mjs";
import { producerForKind } from "./producers.mjs";
import { loadPhysarumFilm } from "./physarum-film.mjs";

const root = process.cwd();
const base = process.env.EXPORT_BASE ?? "http://127.0.0.1:43141";
const frames = path.join(root, "exports", "scratch", "timeline-frames");
await mkdir(frames, { recursive: true });
const inventory = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(root, "exports/assets/inventory.json"), "utf8"));
const sealed = new Set(["wf-film-research", "wf-film-generative", "06-placement", "08-renders", "02-parameters", "02-agent", "03-cluster-spin", "06-hybrid-catalog"]);
const items = inventory.presentationMedia.items.filter((item) => !sealed.has(item.id));
const film = await loadPhysarumFilm(root);
const pages = buildWorkflowPages();
const session = await launchExportBrowser({ deviceScaleFactor: 1, protocolTimeout: 180000 });
const navigation = createNavigator(session.page, DEMO_CHAPTERS, { timeout: 90000, settleMs: 200, retries: 1 });
const kept = new Set(["wf-film-vertical", "wf-film-wind", "wf-film-zoning", "wf-film-connection", "wf-film-interpretation", "video-physarum"]);
let results = {};
try {
  const prior = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(root, "exports/current/timeline-checks.json"), "utf8"));
  results = Object.fromEntries(Object.entries(prior.items ?? {}).filter(([id]) => kept.has(id)));
} catch { /* the first pass writes the file */ }

const marksFor = {
  "wf-film-vertical": [0, 2600, 10400],
  "wf-film-wind": [0, 2600, 10400],
  "wf-film-zoning": [0, 2600, 7800],
  "wf-film-connection": [0, 2600, 7800],
  "wf-film-interpretation": [0, 2600, 7800],
  "02-lab-playback": [0, 4000, 12000],
  "02-optimization": [0, 4800, 20000],
  "02-selection-flight": [0, 4000, 16000],
  "02-reading-reveal": [0, 4000, 8000],
  "01-criteria-meters": [0, 3000, 12000],
  "03-process": [0, 4000, 12000],
  "03-iterations": [0, 4000, 12000],
  "04-site-analysis": [0, 8000, 16000],
  "05-strategy": [0, 4000, 14000],
  "05-zoning": [0, 5200, 20400],
  "06-method-morphologies": [0, 700, 2800],
  "06-hybrid-sim": [0, 4000, 14000],
  "06-void-enclosure": [0, 2000, 8000],
  "07-aerial": [0, 8000, 16000],
  "07-process-film": [0, 2000, 6000],
  "07-slicing": [0, 3000, 10000],
  "03-cluster-lab": [0, 12000, 24000],
};
const selectorFor = {
  "wf-film-vertical": '[aria-label="Retained plates becoming a continuous field, then a surface"], [aria-label="Network morphology in the 20 by 20 by 20 module"]',
  "wf-film-wind": '[aria-label^="Site wind"]',
  "wf-film-zoning": '[aria-label="3D zoning"]',
  "wf-film-connection": '[aria-label="Relative compatibility changes the recorded separation"]',
  "wf-film-interpretation": '[aria-label="South selection"]',
  "video-physarum": ".pv-scene",
};

try {
  await session.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
  await session.page.goto(`${base}/#demo-workflow`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await session.page.waitForSelector("[data-demo-root]", { timeout: 90000 });
  await installExportFrame(session.page);
  try {
    await navigation.prepare(pages[0]);
  } catch {
    navigation.reset();
    await session.page.reload({ waitUntil: "domcontentloaded", timeout: 180000 });
    await session.page.waitForSelector("[data-demo-root]", { timeout: 90000 });
    await installExportFrame(session.page);
    await navigation.prepare(pages[0]);
  }
  await session.page.evaluate(installClock);
  await session.page.evaluate(() => window.__lmHold());
  const generative = pages.find((page) => page.chapter.startsWith("02 "));
  await navigation.prepare(generative);
  await session.page.evaluate((ms) => window.__lmAdvance(ms), 800);
  await navigation.prepare(pages[0]);
  await session.page.evaluate((ms) => window.__lmAdvance(ms), 800);

  const groups = new Map();
  for (const item of items) {
    const key = `${item.chapter}\t${item.page}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const [key, group] of groups) {
    if (group.every((item) => kept.has(item.id))) continue;
    const [chapter, title] = key.split("\t");
    const entry = pages.find((page) => page.chapter === chapter && page.title === title);
    await session.page.evaluate(() => window.__lmCut?.()).catch(() => undefined);
    let navError = null;
    if (!entry) navError = "The page is not in the live chapter registry.";
    else if (!(chapter === "Workflow" && title === "Workflow")) {
      try {
        await navigation.prepare(entry);
        await session.page.evaluate((ms) => window.__lmAdvance(ms), 800);
        const landed = await session.page.evaluate((expected) => {
          const article = [...document.querySelectorAll("#demo-workflow article[data-phase]")].find((node) => !node.closest("[aria-hidden]"))?.getAttribute("aria-label") ?? "";
          const heading = document.querySelector("#demo-workflow h2")?.textContent ?? "";
          const video = Boolean(document.querySelector("#demo-workflow [class*='videoPage']"));
          if (expected.kind === "video") return video;
          if (expected.kind === "overview") return heading === "Workflow";
          return article === expected.article;
        }, {
          kind: entry.kind,
          article: entry.kind === "focused" || entry.kind === "page" ? `${entry.chapter}, ${entry.title}` : entry.chapter,
          heading: entry.chapter.replace(/^\d+\s/, ""),
        });
        if (!landed) throw new Error(`The workflow stayed off ${entry.chapter} / ${entry.title}.`);
      } catch (error) {
        navError = error instanceof Error ? error.message : String(error);
        navigation.reset();
      }
    }
    if (navError) {
      for (const item of group) {
        results[item.id] = finish(item, { blocker: "navigation-failure", readiness: "not-mounted", playbackVerification: "not-observed", reason: navError });
        console.log(`${item.id} navigation-failure`);
      }
      continue;
    }
    const shared = chapter === "Workflow" && title === "Workflow";
    const marks = group[0].id === "video-physarum"
      ? [0, Math.round(film.clips[0].at * 1000), Math.round(film.clips[3].at * 1000), Math.round(film.filmEndSeconds * 1000)]
      : (marksFor[group[0].id] ?? [0, 2000, 6000]);
    const columns = Object.fromEntries(group.map((item) => [item.id, []]));
    try {
      let cursor = 0;
      for (const mark of marks) {
        const delta = Math.max(0, mark - cursor);
        if (delta) await session.page.evaluate((ms) => window.__lmAdvance(ms), delta);
        cursor = mark;
        if (mark === marks[0]) {
          await session.page.waitForFunction((selectors) => selectors.some((selector) => selector && document.querySelector(selector)) || Boolean(document.querySelector("#demo-workflow canvas, #demo-workflow video, #demo-workflow svg")), { timeout: 8000 }, group.map((item) => selectorFor[item.id] ?? null)).catch(() => undefined);
        }
        for (const item of group) {
          const sample = await session.page.evaluate(readStage, selectorFor[item.id] ?? null);
          columns[item.id].push({ mark, ...sample });
        }
      }
      for (const item of group) {
        const shot = await shotOf(session.page, item.id, columns[item.id].at(-1));
        results[item.id] = classify(item, columns[item.id], shot, shared);
        console.log(`${item.id} ${results[item.id].blocker ?? results[item.id].playbackVerification}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const item of group) {
        if (results[item.id]) continue;
        results[item.id] = finish(item, { blocker: "navigation-failure", readiness: "not-mounted", playbackVerification: "not-observed", reason: `The page left the workflow during the clock step. ${message}` });
        console.log(`${item.id} navigation-failure`);
      }
      navigation.reset();
      await session.page.goto(`${base}/#demo-workflow`, { waitUntil: "domcontentloaded", timeout: 180000 }).catch(() => undefined);
      await session.page.evaluate(installClock).catch(() => undefined);
      await session.page.evaluate(() => window.__lmHold?.()).catch(() => undefined);
    }
  }
} finally {
  await session.browser.close();
}

const report = {
  contract: "living-morphologies-timeline-check-v1",
  generatedAt: new Date().toISOString(),
  note: "Clocks were stepped to authored marks. No archival movie was encoded. A moving sample is not a media deliverable.",
  items: results,
};
await writeFile(path.join(root, "exports/current/timeline-checks.json"), `${JSON.stringify(report, null, 2)}\n`);
const blocked = Object.values(results).filter((item) => item.blocker);
console.log(JSON.stringify({ checked: Object.keys(results).length, blocked: blocked.map((item) => `${item.id}: ${item.blocker}`) }, null, 2));

function finish(item, fields) {
  return {
    id: item.id,
    producer: item.id === "video-physarum" ? "physarum-sequence" : producerForKind(item.kind),
    artifactValidity: "no-deliverable",
    ...fields,
  };
}

function classify(item, samples, shot, sharedOverview) {
  const mounted = samples.some((sample) => sample.mounted);
  const changed = samples.some((sample, index) => index > 0 && sample.signature !== samples[0].signature);
  const live = samples.map((sample) => sample.live).find((box) => box && box.w > 2) ?? null;
  const inventory = item.box ?? null;
  const measurement = inventory && live && !overlaps(inventory, live) ? "incorrect-measurement" : "live-bounds";
  const authored = item.durationMs ?? null;
  const reached = samples.at(-1)?.mark ?? 0;
  const finalReached = authored == null || reached >= authored - 500;
  let blocker = null;
  let readiness = mounted ? "mounted" : "not-mounted";
  let playbackVerification = "not-observed";
  if (!mounted) {
    blocker = "mounting-failure";
    playbackVerification = "not-observed";
  } else if (!changed && samples.some((sample) => sample.unreadable)) {
    blocker = "recording-limitation";
    playbackVerification = "controller-advanced-buffer-unreadable";
  } else if (!changed) {
    blocker = "inactive-playback";
    playbackVerification = "no-change-across-marks";
  } else if (!finalReached) {
    playbackVerification = "timeline-observed-final-not-reached";
    blocker = "recording-limitation";
  } else {
    playbackVerification = "initial-intermediate-final";
  }
  if (sharedOverview && item.id !== "wf-film-wind" && changed) {
    playbackVerification = finalReached ? "initial-intermediate-final" : playbackVerification;
  }
  const reason = [
    blocker ? `Blocker: ${blocker}.` : "The authored clock changed the mounted component.",
    `Readiness: ${readiness}.`,
    `Playback: ${playbackVerification}.`,
    live ? `Live bounds ${Math.round(live.x)},${Math.round(live.y)} ${Math.round(live.w)}×${Math.round(live.h)}.` : "No live bounds.",
    measurement === "incorrect-measurement" ? "The inventory box does not meet those bounds." : "Bounds were measured on the mounted component.",
    `Marks ${samples.map((sample) => sample.mark).join(", ")} ms.`,
    shot ? `Frame ${shot}.` : "",
    "No media deliverable was written.",
  ].filter(Boolean).join(" ");
  return finish(item, { blocker, readiness, playbackVerification, measurement, live, samples: samples.map(({ signature, ...sample }) => sample), reason });
}

function overlaps(inventory, live) {
  return inventory.x < live.x + live.w && inventory.x + inventory.w > live.x && inventory.y < live.y + live.h && inventory.y + inventory.h > live.y;
}

async function shotOf(page, id, sample) {
  const live = sample?.live;
  if (!live || live.w < 4 || live.h < 4) return null;
  const file = path.join(frames, `${id}.png`);
  try {
    await page.screenshot({
      path: file,
      clip: { x: Math.max(0, live.x), y: Math.max(0, live.y), width: Math.min(live.w, 1920), height: Math.min(live.h, 560) },
    });
    return path.relative(root, file);
  } catch {
    return null;
  }
}

function installClock() {
  if (window.__lmAdvance) return;
  const nativeNow = performance.now.bind(performance);
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCancelRaf = window.cancelAnimationFrame.bind(window);
  const nativeTimeout = window.setTimeout.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  const nativeInterval = window.setInterval.bind(window);
  const nativeClearInterval = window.clearInterval.bind(window);
  let virtual = nativeNow();
  let manual = false;
  let seq = 1;
  const rafs = new Map();
  const timers = new Map();
  const cancelled = new Set();
  performance.now = () => (manual ? virtual : nativeNow());
  window.requestAnimationFrame = (callback) => {
    if (!manual) return nativeRaf(callback);
    const id = ++seq;
    rafs.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    rafs.delete(id);
    nativeCancelRaf(id);
  };
  window.setTimeout = (fn, ms, ...args) => {
    const delay = Number(ms) || 0;
    if (!manual || delay < 32) return nativeTimeout(fn, delay, ...args);
    const id = ++seq;
    timers.set(id, { at: virtual + delay, fn, args, interval: 0 });
    return id;
  };
  window.setInterval = (fn, ms, ...args) => {
    const delay = Number(ms) || 0;
    if (!manual || delay < 32) return nativeInterval(fn, delay, ...args);
    const id = ++seq;
    timers.set(id, { at: virtual + delay, fn, args, interval: delay });
    return id;
  };
  window.clearTimeout = (id) => {
    cancelled.add(id);
    timers.delete(id);
    nativeClearTimeout(id);
  };
  window.clearInterval = (id) => {
    cancelled.add(id);
    timers.delete(id);
    nativeClearInterval(id);
  };
  window.__lmHold = () => {
    manual = true;
    virtual = nativeNow();
  };
  window.__lmCut = () => {
    timers.clear();
    rafs.clear();
  };
  window.__lmAdvance = (ms) => {
    const end = virtual + ms;
    let guard = 0;
    while (virtual < end - 0.01 && guard < 40000) {
      guard += 1;
      let nextAt = end;
      for (const timer of timers.values()) if (timer.at < nextAt) nextAt = timer.at;
      virtual += Math.max(1, Math.min(32, nextAt - virtual, end - virtual));
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= virtual + 0.01);
      for (const [id, timer] of due) {
        timers.delete(id);
        try { timer.fn(...(timer.args ?? [])); } catch { /* one frame must not stop the clock */ }
        if (timer.interval && !cancelled.has(id)) timers.set(id, { at: virtual + timer.interval, fn: timer.fn, args: timer.args, interval: timer.interval });
      }
      const batch = [...rafs.entries()];
      rafs.clear();
      for (const [, callback] of batch) {
        try { callback(virtual); } catch { /* keep stepping */ }
      }
    }
    return guard;
  };
}

function readStage(selector) {
  const node = selector ? document.querySelector(selector) : null;
  const scope = node ?? document.querySelector("#demo-workflow [class*='videoPage']") ?? [...document.querySelectorAll("#demo-workflow article")].find((item) => !item.closest("[aria-hidden]")) ?? document.querySelector("#demo-workflow");
  const sheet = document.querySelector("#demo-workflow")?.getBoundingClientRect();
  const media = [...scope.querySelectorAll("canvas, video, img, svg")];
  const boxes = media.map((item) => {
    const box = item.getBoundingClientRect();
    return { x: box.x - (sheet?.x ?? 0), y: box.y - (sheet?.y ?? 0), w: box.width, h: box.height, tag: item.tagName };
  }).filter((box) => box.w > 2 && box.h > 2);
  const live = boxes.sort((left, right) => (right.w * right.h) - (left.w * left.h))[0] ?? null;
  let pixels = "";
  let unreadable = false;
  const paintable = media.find((item) => item instanceof HTMLCanvasElement ? item.width > 0 : item instanceof HTMLVideoElement ? item.videoWidth > 0 : item instanceof HTMLImageElement ? item.naturalWidth > 0 : false);
  if (paintable) {
    try {
      const copy = document.createElement("canvas");
      copy.width = 8;
      copy.height = 8;
      copy.getContext("2d", { willReadFrequently: true }).drawImage(paintable, 0, 0, 8, 8);
      pixels = copy.toDataURL();
    } catch {
      unreadable = true;
    }
  }
  const wind = document.querySelector("[aria-label^='Site wind']")?.getAttribute("aria-label") ?? "";
  const windows = [...document.querySelectorAll(".pv-window")].filter((item) => {
    const opacity = Number(getComputedStyle(item).opacity);
    return opacity > 0.05 && item.getBoundingClientRect().width > 1;
  }).length;
  const videos = [...scope.querySelectorAll("video")].map((item) => ({ w: item.videoWidth, h: item.videoHeight, t: Number(item.currentTime.toFixed(2)) }));
  const layout = boxes.slice(0, 8).map((box) => `${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.w)}x${Math.round(box.h)}`).join(";");
  const signature = `${pixels}|${layout}|${wind}|${windows}|${videos.map((item) => item.t).join(",")}|${scope.innerText?.slice(0, 120) ?? ""}`;
  return { mounted: Boolean(node || live), live, unreadable, wind, windows, videos, text: (scope.innerText ?? "").slice(0, 160), signature };
}
