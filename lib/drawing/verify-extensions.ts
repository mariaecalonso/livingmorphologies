import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { DRAWING_ASSETS, assetForElement, assetInventory } from "./assets";
import { moveUnlocked, snapPoint } from "./edit";
import { geometryChecks } from "./migration";
import { applyDrawingOverlay, DRAWING_OVERLAY_CONTRACT, type DrawingOverlay } from "./overlays";
import { architecturalSvg, renderPresentationSvg } from "./presentation-sheet";
import { appendComposition, readPresentations, type DrawingComposition } from "./presentations";
import { materializeElements, type DrawingElement } from "./symbols";
import { readVerifiedGeometry } from "./verified-geometry";

async function main() {
const ids = DRAWING_ASSETS.map((asset) => asset.id);
assert.equal(new Set(ids).size, ids.length);
for (const asset of DRAWING_ASSETS) {
  assert.ok(asset.widthFt > 0 && asset.depthFt > 0 && asset.heightFt > 0);
  const resolved = assetForElement({ kind: asset.kind });
  assert.ok(resolved);
  assert.equal(resolved.id, asset.id);
  assert.ok(asset.plan.length > 0 && asset.section.length > 0);
}

const verified = readVerifiedGeometry();
assert.equal(verified.enclosure.curves.length, 0);
assert.equal(verified.occupied.regions.length, 0);
assert.equal(verified.surfaces.faces.length, 0);
assert.equal(verified.enclosure.status, "no-verified-enclosure");
assert.equal(verified.occupied.status, "no-verified-occupation");

const sectionDesk = materializeElements([{ id: "el-desk", kind: "desk", x: 0, y: 0, rotation: 0 }], "section");
assert.equal(sectionDesk.furniture.every((path) => path.open === true), true);
const desk = materializeElements([{ id: "el-desk", kind: "desk", x: 10, y: 20, rotation: 0 }], "floor-plan");
const deskRing = desk.furniture[0].rings[0];
assert.equal(Math.max(...deskRing.map((point) => point.x)) - Math.min(...deskRing.map((point) => point.x)), 5);
assert.equal(desk.furniture[0].fill, null);

const figure = materializeElements([{ id: "el-person", kind: "person", x: 0, y: 0, rotation: 0, assetId: "figure.standing" }], "section");
assert.equal(figure.entourage[0].fill, "#6a6a66");
assert.equal(figure.entourage.every((path) => path.fill === "#6a6a66" && path.stroke === null && path.open !== true), true);
const top = Math.max(...figure.entourage.flatMap((path) => path.rings.flat().map((point) => point.y)));
assert.ok(top > 5.7 && top < 5.9, `section figure height ${top}`);
const inventory = assetInventory();
assert.equal(inventory.length, DRAWING_ASSETS.length);
for (const item of inventory) {
  if (item.category === "figure") {
    assert.equal(item.plan, "filled", item.id);
    assert.equal(item.section, "filled", item.id);
  } else {
    assert.equal(item.graphic, "line", item.id);
    assert.equal(item.plan, "line", item.id);
    assert.equal(item.section, "line", item.id);
  }
}
for (const id of ["figure.standing", "figure.seated", "figure.walking"] as const) {
  const asset = DRAWING_ASSETS.find((item) => item.id === id);
  assert.ok(asset);
  for (const drawingType of ["floor-plan", "section"] as const) {
    const drawn = materializeElements([{ id: "el-figure", kind: asset.kind, x: 0, y: 0, rotation: 0, assetId: id }], drawingType);
    assert.equal(drawn.entourage.every((path) => path.fill === "#6a6a66" && path.stroke === null), true, `${id} ${drawingType}`);
  }
}

const reference = materializeElements([{ id: "el-ref", kind: "section-reference", x: 0, y: 0, x2: 8, y2: 0, rotation: 0, text: "A" }], "floor-plan");
assert.ok(reference.sectionReferencePaths.length >= 2);
assert.equal(reference.sectionReferences[0].kind, "text");

const snapped = snapPoint({ x: 1.2, y: 3.6 }, { snap: true, snapFt: 1, align: false });
assert.deepEqual(snapped, { x: 1, y: 4 });
const free = snapPoint({ x: 1.2, y: 3.6 }, { snap: false, snapFt: 1, align: false });
assert.deepEqual(free, { x: 1.2, y: 3.6 });

const locked: DrawingElement = { id: "el-lock", kind: "chair", x: 4, y: 5, rotation: 0, locked: true };
const moved = moveUnlocked([locked], ["el-lock"], 10, 10);
assert.equal(moved[0].x, 4);
assert.equal(moved[0].y, 5);

const overlay: DrawingOverlay = {
  contract: DRAWING_OVERLAY_CONTRACT,
  drawingId: "D01",
  basedOnRevision: 1,
  furniture: [],
  entourage: [],
  annotations: [],
  elements: [{ id: "el-note", kind: "research", x: 3, y: 4, rotation: 0, text: "See D99" }],
  sheetFrame: {
    sourceRevision: "older",
    sourceSliceUpdatedAt: "then",
    origin: { x: 0, y: 0, z: 0 },
    right: { x: 0, y: 0, z: 1 },
    up: { x: -1, y: 0, z: 0 },
  },
  updatedAt: "",
};
const checks = geometryChecks(overlay, {
  sourceRevision: "newer",
  sourceSliceUpdatedAt: "now",
  origin: { x: 1, y: 0, z: 0 },
  right: { x: 0, y: 0, z: 1 },
  up: { x: -1, y: 0, z: 0 },
}, 5, ["D01"]);
assert.equal(checks.find((item) => item.id === "coordinate-frame")?.status, "conflict");
assert.equal(checks.find((item) => item.id === "drawing-revision")?.status, "conflict");
assert.equal(checks.find((item) => item.id === "annotation-reference")?.status, "conflict");
assert.equal(checks.find((item) => item.id === "solid-intersection")?.status, "unverified");
assert.equal(checks.find((item) => item.id === "occupied-space")?.status, "unverified");
assert.equal(overlay.elements?.[0].x, 3);

const sheet = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g id="furniture"></g><g id="entourage"></g><g id="program-labels"></g><g id="dimensions"></g><g id="section-references"></g><g id="annotation"></g><g id="architectural-annotation"></g></svg>`;
const painted = applyDrawingOverlay(sheet, overlay);
assert.match(painted, /See D99/);
const sectionSheet = applyDrawingOverlay(sheet, { ...overlay, drawingType: "section", elements: [{ id: "el-desk", kind: "desk", x: 0, y: 0, rotation: 0 }] });
const deskMarkup = sectionSheet.match(/<g id="furniture"[\s\S]*?<\/g>/)?.[0] ?? "";
assert.doesNotMatch(deskMarkup, /Z/);
assert.doesNotMatch(painted, /data-editing/);
const hidden = architecturalSvg(`${painted.replace("<path", '<path vector-effect="non-scaling-stroke"')}`, false);
assert.doesNotMatch(hidden, /vector-effect/);
assert.match(hidden, /id="architectural-annotation" display="none"/);

const directory = mkdtempSync(path.join(os.tmpdir(), "drawing-present-"));
const file = path.join(directory, "presentations.json");
const composition: DrawingComposition = {
  id: "c-test",
  name: "Test",
  kind: "single",
  pixelsPerFoot: 20,
  scaleGroupId: null,
  revisedFrom: null,
  title: "Lobby",
  narrative: "Kept",
  createdAt: "2026-11-30T00:00:00.000Z",
  updatedAt: "2026-11-30T00:00:00.000Z",
  items: [{
    drawingId: "D01",
    sliceId: "S01",
    revision: 5,
    drawingType: "floor-plan",
    scope: "room-program",
    sourceView: { minX: 0, minY: 0, width: 100, height: 40 },
    elements: [{ id: "el-desk", kind: "desk", x: 1, y: 2, rotation: 0 }],
    visibility: { furniture: true },
    frame: {
      pixelsPerFoot: 20,
      scaleGroupId: null,
      slot: { x: 640, y: 100, width: 2000, height: 800 },
      view: { minX: 0, minY: 0, width: 100, height: 40 },
    },
    caption: "D01",
  }],
};
appendComposition(composition, file);
const saved = readPresentations(file).compositions[0];
saved.items[0].elements = [];
assert.equal(readPresentations(file).compositions[0].items[0].elements.length, 1);
assert.equal(readPresentations(file).compositions[0].pixelsPerFoot, 20);

const presentation = renderPresentationSvg(composition, [sheet]);
assert.match(presentation, /width="7407"/);
assert.match(presentation, /height="2160"/);
assert.match(presentation, /Lobby/);
assert.match(presentation, /20 px\/ft/);
const png = await sharp(Buffer.from(presentation)).png().toBuffer();
assert.equal(png[0], 0x89);
assert.ok(png.length > 32);

console.log("drawing extensions ok");
}

void main();
