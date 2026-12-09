/**
 * The Rendering slide sequence.
 * Image files come from the catalogue. Timing and order come from the authored beat list.
 * Neither the catalogue length nor the Next counts are written here.
 */
import { readFile } from "node:fs/promises";
import { readCatalogue } from "../../../lib/render/catalogue.ts";

const CATEGORY_BY_LABEL = {
  All: "all",
  Exterior: "exterior",
  Interior: "interior",
  Details: "details",
};

export async function loadRenderingSequence(root) {
  const sourcePath = `${root}/components/demo-workflow/rendering-playback.tsx`;
  const source = await readFile(sourcePath, "utf8");
  const catalogue = readCatalogue(`${root}/public/rendering/catalogue.json`);
  const authored = authoredBeats(source);
  const sequence = walkCatalogue(catalogue, authored.beats, authored.leadMs);
  return { ...sequence, leadMs: authored.leadMs, beatCount: authored.beats.length, catalogueCount: sequence.images.length };
}

/** Reads the beat array and the cursor lead from the playback source. */
export function authoredBeats(source) {
  const lead = source.match(/if \(!reduce\) await sleep\((\d+)\)/);
  const start = source.indexOf("const BEATS");
  const arrayStart = source.indexOf("= [", start);
  const arrayEnd = source.indexOf("\n];", arrayStart);
  if (!lead || start < 0 || arrayStart < 0 || arrayEnd < 0) {
    throw new Error("The Rendering beat list could not be read.");
  }
  const body = source.slice(arrayStart + 1, arrayEnd);
  const beats = [];
  const token = /\.\.\.Array\.from\(\{\s*length:\s*(\d+)\s*\},\s*\(\)\s*=>\s*\(\s*(\{[\s\S]*?\})\s*\)\)|(\{[^{}]*selector:[^{}]*\})/g;
  for (const match of body.matchAll(token)) {
    const count = match[1] ? Number(match[1]) : 1;
    const object = match[2] || match[3];
    const beat = readBeat(object);
    for (let index = 0; index < count; index += 1) beats.push({ ...beat });
  }
  if (!beats.length) throw new Error("The Rendering beat list is empty.");
  return { leadMs: Number(lead[1]), beats };
}

function readBeat(object) {
  const text = object.match(/text:\s*"([^"]+)"/);
  const ms = object.match(/ms:\s*(\d+)/);
  const selector = object.match(/selector:\s*"([^"]+)"/) ?? object.match(/selector:\s*'([^']+)'/);
  if (!ms || !selector) throw new Error("A Rendering beat is missing its selector or duration.");
  return {
    selector: selector[1],
    text: text ? text[1] : "",
    ms: Number(ms[1]),
    next: selector[1].includes("Next"),
  };
}

/**
 * Plays the beat list against the presentation images.
 * A disabled Next adds no time, matching the playback loop.
 * The last image stays. The website loop is not copied.
 */
export function walkCatalogue(catalogue, beats, leadMs) {
  const images = catalogue.renders
    .filter((item) => item.media?.kind === "image" && item.showInPresentation)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  let category = "all";
  let index = 0;
  const visible = () => images.filter((item) => category === "all" || item.category === category);
  const current = () => {
    const list = visible();
    if (!list.length) return null;
    return list[Math.min(index, list.length - 1)];
  };

  const events = [{ at: 0, id: current()?.id ?? null }];
  let time = 0;
  for (const beat of beats) {
    if (beat.next) {
      const list = visible();
      if (!current() || index >= list.length - 1) continue;
      time += leadMs;
      index += 1;
    } else {
      const nextCategory = CATEGORY_BY_LABEL[beat.text];
      if (!nextCategory) throw new Error(`The beat "${beat.text}" is not a Rendering category.`);
      time += leadMs;
      category = nextCategory;
      index = 0;
    }
    events.push({ at: time, id: current()?.id ?? null });
    time += beat.ms;
  }

  const spans = [];
  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    const nextAt = eventIndex + 1 < events.length ? events[eventIndex + 1].at : time;
    if (!event.id) continue;
    const previous = spans[spans.length - 1];
    if (previous && previous.id === event.id && previous.endMs === event.at) {
      previous.endMs = nextAt;
      continue;
    }
    spans.push({ id: event.id, startMs: event.at, endMs: nextAt });
  }
  if (spans.length) spans[spans.length - 1].endMs = null;
  return { images, events, spans, durationMs: time };
}

/** object-fit: contain inside the measured viewport. The picture is not cropped. */
export function containFrame(viewport, width, height) {
  const scale = Math.min(viewport.w / width, viewport.h / height);
  const w = width * scale;
  const h = height * scale;
  return {
    x: viewport.x + (viewport.w - w) / 2,
    y: viewport.y + (viewport.h - h) / 2,
    w,
    h,
  };
}
