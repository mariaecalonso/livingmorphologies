import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { fitFrame, frameAtScale, sameScale, setPixelsPerFoot } from "./framing";
import { paperMillimetres, physicalSvg } from "./physical-svg";
import { renderPresentationSvg } from "./presentation-sheet";
import { appendComposition, readPresentations, type DrawingComposition } from "./presentations";

async function main() {
const baked = 0.35 * 100 / 304.8;
const sample = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -10 10 10" width="100%" height="100%" data-export-scale="100"><g id="subject-cut"><path d="M0 0 L10 0" fill="none" stroke="#fff" data-line-weight="subject-cut" stroke-width="${baked}"/></g><g id="computational-boundary" data-role="authoritative" display="none"><path d="M0 0 L10 0"/></g></svg>`;

for (const scale of [50, 100, 200, 500]) {
  const svg = physicalSvg(sample, scale, null);
  const width = Number(svg.match(/width="([0-9.]+)mm"/)?.[1]);
  assert.ok(Math.abs(width - paperMillimetres(10, scale)) < 1e-4, `paper width at 1:${scale}`);
  const stroke = Number(svg.match(/stroke-width="([0-9.]+)"/)?.[1]);
  const paperStroke = stroke * (304.8 / scale);
  assert.ok(Math.abs(paperStroke - 0.35) < 1e-4, `stroke mm at 1:${scale} is ${paperStroke}`);
  assert.match(svg, /id="computational-boundary"[^>]*display="none"|display="none"[^>]*id="computational-boundary"/);
  assert.doesNotMatch(svg, /vector-effect/);
  assert.match(svg, new RegExp(`data-paper-scale="1:${scale}"`));
}
const wide = Number(physicalSvg(sample, 50, null).match(/width="([0-9.]+)mm"/)?.[1]);
const narrow = Number(physicalSvg(sample, 200, null).match(/width="([0-9.]+)mm"/)?.[1]);
assert.ok(Math.abs(wide / narrow - 4) < 1e-6);

const hidden = physicalSvg(sample.replace("<g id=\"subject-cut\"", "<g id=\"architectural-annotation\"></g><g id=\"subject-cut\""), 100, false);
assert.match(hidden, /id="architectural-annotation" display="none"/);

const sheet = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40" width="100%" height="100%"><g id="subject-cut"><path data-line-weight="subject-cut" stroke-width="2.8" vector-effect="non-scaling-stroke" d="M0 0 L10 0"/></g></svg>`;
const shared = 12;
const scaled = frameAtScale({ minX: 0, minY: 0, width: 100, height: 40 }, { x: 640, y: 120, width: 3200, height: 1880 }, shared);
const fitted = setPixelsPerFoot(fitFrame({ minX: 0, minY: 0, width: 50, height: 25 }, { x: 4000, y: 120, width: 3200, height: 1880 }), shared);
assert.ok(sameScale([scaled, fitted]));
assert.ok(Math.abs(scaled.slot.width / scaled.view.width - shared) < 1e-6);
assert.ok(Math.abs(scaled.slot.height / scaled.view.height - shared) < 1e-6);
assert.ok(Math.abs(fitted.slot.width / fitted.view.width - shared) < 1e-6);
assert.ok(Math.abs(scaled.view.width / scaled.view.height - scaled.slot.width / scaled.slot.height) < 1e-6);
const left = { pixelsPerFoot: shared, scaleGroupId: null, slot: { x: 640, y: 120, width: 960, height: 240 }, view: { minX: 10, minY: 4, width: 80, height: 20 } };
const right = { pixelsPerFoot: shared, scaleGroupId: null, slot: { x: 4000, y: 120, width: 600, height: 300 }, view: { minX: 0, minY: 0, width: 50, height: 25 } };

const composition: DrawingComposition = {
  id: "c-scale",
  name: "Pair",
  kind: "comparative",
  pixelsPerFoot: shared,
  scaleGroupId: "sg-room-program",
  revisedFrom: null,
  title: "Pair",
  narrative: "",
  createdAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
  items: [
    { drawingId: "D01", sliceId: "S01", revision: 5, drawingType: "floor-plan", scope: "room-program", sourceView: { minX: 0, minY: 0, width: 100, height: 40 }, elements: [], visibility: { furniture: true }, frame: left, caption: "D01" },
    { drawingId: "D02", sliceId: "S04", revision: 5, drawingType: "section", scope: "room-program", sourceView: { minX: 0, minY: 0, width: 50, height: 25 }, elements: [], visibility: {}, frame: right, caption: "D02" },
  ],
};
const drawn = renderPresentationSvg(composition, [sheet, sheet]);
assert.match(drawn, /width="7407"/);
assert.match(drawn, /12 px\/ft/);
assert.match(drawn, /viewBox="10 4 80 20"/);
assert.match(drawn, /vector-effect="non-scaling-stroke"/);
assert.doesNotMatch(drawn, /data-editing/);
const ratios = [...drawn.matchAll(/<svg x="[^"]*" y="[^"]*" width="([^"]+)" height="([^"]+)" viewBox="([^"]+)"/g)];
assert.equal(ratios.length, 2);
for (const ratio of ratios) {
  const [, width, height, box] = ratio;
  const parts = box.split(" ").map(Number);
  assert.ok(Math.abs(Number(width) / parts[2] - shared) < 1e-6);
  assert.ok(Math.abs(Number(height) / parts[3] - shared) < 1e-6);
}

const directory = mkdtempSync(path.join(os.tmpdir(), "drawing-scale-"));
const file = path.join(directory, "presentations.json");
appendComposition(composition, file);
const revised: DrawingComposition = { ...composition, id: "c-scale-b", revisedFrom: "c-scale", pixelsPerFoot: 18, items: composition.items.map((item) => ({ ...item, frame: setPixelsPerFoot(item.frame, 18) })) };
appendComposition(revised, file);
const stored = readPresentations(file).compositions;
assert.equal(stored.length, 2);
assert.equal(stored[0].pixelsPerFoot, 12);
assert.equal(stored[0].items[0].frame.view.minX, 10);
assert.equal(stored[1].revisedFrom, "c-scale");
assert.equal(stored[1].pixelsPerFoot, 18);
assert.equal(stored[1].items[0].elements.length, stored[0].items[0].elements.length);

const png = await sharp(Buffer.from(drawn)).resize(7407, 2160, { fit: "fill" }).png().toBuffer();
const meta = await sharp(png).metadata();
assert.equal(meta.width, 7407);
assert.equal(meta.height, 2160);

console.log("drawing scale ok");
}

void main();
