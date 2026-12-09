/**
 * Checks the shared registry and the presentation placement rules.
 * No browser, no media, no PowerPoint.
 */
import assert from "node:assert/strict";
import { DEMO_CHAPTERS } from "../../lib/demo-workflow/chapters.ts";
import { buildWorkflowPages, mediaForPage, selectPages } from "./registry.mjs";
import { placeOverlay, playbackForSlide, slideInches, SHEET_RATIO } from "./targets/presentation.mjs";

const pages = buildWorkflowPages();
const chapters = DEMO_CHAPTERS;

let expected = 1;
for (const chapter of chapters) {
  expected += 1;
  if (!chapter.video) expected += chapter.pages?.length ? chapter.pages.length : 1;
}
assert.equal(pages.length, expected);
assert.equal(pages.filter((page) => page.title === "Final View — Lobby").length, 0);
assert.equal(pages.filter((page) => page.kind === "video").length, chapters.filter((chapter) => chapter.video).length);

const workflow = selectPages(pages, { titles: ["Workflow"] });
assert.equal(workflow.length, 1);
assert.equal(workflow[0].id, "overview");

const films = mediaForPage([
  { id: "wf-film-research", chapter: "Workflow", page: "Workflow", box: { x: 1, y: 1, w: 1, h: 1 }, loop: true, powerpoint: { startMs: 0, hold: "loop" }, durationMs: 2760 },
  { id: "other", chapter: "Video", page: "Video" },
], workflow[0]);
assert.equal(films.length, 1);

assert.throws(() => placeOverlay(null, films[0].box), /live box/);
const placed = placeOverlay({ x: 177, y: 231, w: 139, h: 139 }, films[0].box);
assert.ok(placed.cx > 0 && placed.cy > 0);

const size = slideInches();
assert.ok(Math.abs(size.widthIn / size.heightIn - SHEET_RATIO[0] / SHEET_RATIO[1]) < 1e-9);

const play = playbackForSlide(films[0]);
assert.equal(play.embed, true);
assert.equal(play.loop, true);
assert.equal(play.hold, "loop");

console.log(`registry ${pages.length} sheets, presentation placement checks passed`);
