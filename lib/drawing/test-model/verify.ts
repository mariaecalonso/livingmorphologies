import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { openDrawing, presentDrawing, composeSheet } from "@/lib/drawing/compose";
import { CLEAN_POCHE, buildDrawingSheet, exportStrokeFeet } from "@/lib/drawing/document";
import { frameAtScale, parseViewBox, scopePixelsPerFoot } from "@/lib/drawing/framing";
import { drawingStore } from "@/lib/drawing/geometry-source";
import { cleanPochePreset, elementOcclusion, projectLinework } from "@/lib/drawing/linework";
import { resolveRepresentation } from "@/lib/drawing/representation";
import { geometryChecks } from "@/lib/drawing/migration";
import { moveUnlocked } from "@/lib/drawing/edit";
import { DRAWING_OVERLAY_CONTRACT, readDrawingOverlay, sheetFrameOf, writeDrawingOverlay } from "@/lib/drawing/overlays";
import { architecturalSvg, renderPresentationSvg, sheetForItem } from "@/lib/drawing/presentation-sheet";
import { appendComposition, readPresentations, type DrawingComposition } from "@/lib/drawing/presentations";
import { readDrawingRecords } from "@/lib/drawing/records";
import { projectToSheet } from "@/lib/drawing/sheet";
import { applyRepresentation, renderSheetSvg, repairStoredFont } from "@/lib/drawing/svg";
import { readVerifiedGeometry } from "@/lib/drawing/verified-geometry";
import { buildTestModel, TEST_MODEL_LABEL, TEST_REVISION_IDS, TEST_SOURCE_REVISION } from "./model";
import { buildTestSlices } from "./publish";

const root = process.cwd();
const store = drawingStore("drawing-lab-test");
const storedPath = path.join(root, "data", "drawing", "test-model", "evaluated-slices.json");
const projectSlices = readFileSync(path.join(root, "data", "skill5", "evaluated-slices.json"));
const projectDrawings = readFileSync(path.join(root, "data", "skill5", "drawings.json"));
const pipeline = readFileSync(path.join(root, "data", "skill5", "downstream-pipeline.json"));
const projectPresentationPath = path.join(root, "data", "skill5", "drawing-presentations.json");
const projectPresentations = existsSync(projectPresentationPath) ? readFileSync(projectPresentationPath) : null;
const projectOverlay = readFileSync(path.join(root, "data", "skill5", "drawing-overlays", "D01.json"));

function ringContains(point: { x: number; y: number }, ring: readonly { x: number; y: number }[]) {
  if (ring.length < 3) return false;
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const start = ring[previous];
    const end = ring[index];
    if ((start.y > point.y) === (end.y > point.y)) continue;
    const x = start.x + ((end.x - start.x) * (point.y - start.y)) / (end.y - start.y);
    if (point.x < x) inside = !inside;
  }
  return inside;
}

function centroid(points: readonly { x: number; y: number }[]) {
  const total = points.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }), { x: 0, y: 0 });
  return { x: total.x / points.length, y: total.y / points.length };
}

function openingWidths(rings: readonly { closed?: boolean; points: { x: number; y: number }[] }[]) {
  const ends = rings.filter((ring) => ring.closed === false && ring.points.length >= 2).flatMap((ring) => [ring.points[0], ring.points[ring.points.length - 1]]);
  const widths: number[] = [];
  const used = new Set<number>();
  for (let index = 0; index < ends.length; index += 1) {
    let nearest = Infinity;
    let nearestIndex = -1;
    for (let other = 0; other < ends.length; other += 1) {
      if (other === index) continue;
      const distance = Math.hypot(ends[index].x - ends[other].x, ends[index].y - ends[other].y);
      if (distance < nearest) {
        nearest = distance;
        nearestIndex = other;
      }
    }
    if (nearest > 1.2 && nearest < 12 && !used.has(index)) {
      widths.push(nearest);
      used.add(index);
      if (nearestIndex >= 0) used.add(nearestIndex);
    }
  }
  return widths;
}

function artifactDigest(directory: string) {
  const hash = createHash("sha256");
  for (const name of readdirSync(directory).sort()) hash.update(name).update(readFileSync(path.join(directory, name)));
  return hash.digest("hex");
}

async function main() {
  const artifactHash = artifactDigest(store.artifactDir ?? "");
  const model = buildTestModel();
  const previous = buildTestModel("v1");
  assert.equal(model.preview.units, "foot");
  assert.equal(model.preview.axes.x, "east");
  assert.equal(model.preview.axes.y, "up");
  assert.equal(model.preview.axes.z, "north");
  assert.equal(model.preview.sourceRevision, TEST_SOURCE_REVISION);
  assert.equal(model.preview.sourceRevision, TEST_REVISION_IDS.v2);
  assert.notEqual(previous.preview.sourceRevision, model.preview.sourceRevision);
  assert.match(previous.openings[0].note, /4\.8 ft/);
  assert.match(model.openings[0].note, /6\.2 ft/);
  assert.equal(model.preview.rooms.length, 3);
  assert.equal(model.occupied.filter((item) => item.use !== "circulation").length, 3);
  assert.ok(model.occupied.some((item) => item.use === "circulation"));
  assert.equal(model.surfaces.length, 2);
  assert.equal(model.openings.length, 2);
  assert.equal(readVerifiedGeometry().enclosure.curves.length, 0);
  assert.equal(readVerifiedGeometry().occupied.status, "no-verified-occupation");

  const slices = buildTestSlices();
  const stored = JSON.parse(readFileSync(storedPath, "utf8")) as { slices: { sliceId: string }[] };
  assert.deepEqual(stored.slices.map((slice) => slice.sliceId), slices.map((slice) => slice.sliceId));
  for (const slice of slices) {
    assert.equal(slice.sourceRevision, TEST_SOURCE_REVISION);
    assert.ok(slice.name.startsWith(TEST_MODEL_LABEL));
    assert.ok(slice.regions.length > 0, `${slice.sliceId} has no cut`);
  }
  const scopes = new Set(slices.map((slice) => `${slice.scope}:${slice.type}`));
  for (const scope of ["whole-building", "selected-chunks", "room-program"]) {
    assert.ok(scopes.has(`${scope}:floor-plan`), scope);
    assert.ok(scopes.has(`${scope}:section`), scope);
  }

  const level1 = slices.find((slice) => slice.sliceId === "T01");
  const level2 = slices.find((slice) => slice.sliceId === "T02");
  const through = slices.find((slice) => slice.sliceId === "T08");
  assert.ok(level1 && level2 && through);
  assert.ok(through.regions.length >= 2, "the cluster section should cut more than the east wall");
  const level1Verified = readVerifiedGeometry(level1);
  const level2Verified = readVerifiedGeometry(level2);
  assert.equal(level1Verified.enclosure.status, "verified");
  assert.equal(level2Verified.enclosure.status, "verified");
  const door = openingWidths(level1Verified.enclosure.curves.flatMap((curve) => curve.rings));
  const window = openingWidths(level2Verified.enclosure.curves.flatMap((curve) => curve.rings));
  assert.ok(door.some((width) => width > 3 && width < 9), `door gap ${door.join(",")}`);
  assert.ok(window.some((width) => width > 3 && width < 9), `window gap ${window.join(",")}`);
  assert.ok(level1Verified.enclosure.curves.reduce((sum, curve) => sum + curve.rings.reduce((count, ring) => count + ring.points.length, 0), 0) > 20);

  const throughVerified = readVerifiedGeometry(through);
  assert.ok(throughVerified.occupied.regions.length >= 2);
  for (const slice of [level1, through]) {
    const verified = readVerifiedGeometry(slice);
    for (const region of verified.occupied.regions) {
      for (const ring of region.rings) {
        const point = centroid(ring.points);
        const insideCut = slice.regions.filter((item) => item.role === "subject").some((solid) => {
          const outer = solid.outer.map((corner) => projectToSheet(corner, slice.plane.origin, slice.sheet));
          const holes = solid.holes.map((hole) => hole.map((corner) => projectToSheet(corner, slice.plane.origin, slice.sheet)));
          return ringContains(point, outer) && !holes.some((hole) => ringContains(point, hole));
        });
        assert.equal(insideCut, false, `${slice.sliceId} ${region.id} overlaps cut solid`);
      }
    }
  }

  const studioSection = slices.find((slice) => slice.sliceId === "T05");
  assert.ok(studioSection);
  const occlusion = elementOcclusion(studioSection, "test-surface-far");
  assert.ok(occlusion && occlusion.segments > 0, "far surface has no silhouette beyond the studio section");
  assert.ok(occlusion.hidden > 0, "far surface is fully visible");
  const near = elementOcclusion(studioSection, "test-surface-near");
  assert.ok(near && near.hidden > 0 && near.visible > 0);

  const occupiedPoint = centroid(level1Verified.occupied.regions[0].rings[0].points);
  const sheetRing = (points: readonly { x: number; y: number; z: number }[]) => points.map((point) => projectToSheet(point, level1.plane.origin, level1.sheet));
  const insideCut = (point: { x: number; y: number }) => level1.regions.some((region) => {
    if (region.role !== "subject") return false;
    const outer = sheetRing(region.outer);
    const holes = region.holes.map((hole) => sheetRing(hole));
    return ringContains(point, outer) && !holes.some((hole) => ringContains(point, hole));
  });
  let shellPoint: { x: number; y: number } | null = null;
  for (const region of level1.regions) {
    if (region.role !== "subject" || !region.holes.length) continue;
    const outer = sheetRing(region.outer);
    const center = centroid(sheetRing(region.holes[0]));
    for (const vertex of outer) {
      const point = { x: vertex.x * 0.72 + center.x * 0.28, y: vertex.y * 0.72 + center.y * 0.28 };
      if (insideCut(point)) shellPoint = point;
    }
  }
  assert.ok(shellPoint);
  const clear = { id: "el-chair", kind: "chair" as const, x: occupiedPoint.x, y: occupiedPoint.y, rotation: 0 };
  const blocked = { id: "el-desk", kind: "desk" as const, x: shellPoint.x, y: shellPoint.y, rotation: 0 };
  const frame = sheetFrameOf(level1);
  const oldFrame = { ...frame, sourceRevision: TEST_REVISION_IDS.v1, sourceSliceUpdatedAt: "2026-11-30T00:00:00.000Z" };
  const overlay = {
    contract: DRAWING_OVERLAY_CONTRACT,
    drawingId: "DT01",
    basedOnRevision: 1,
    drawingType: "floor-plan" as const,
    furniture: [],
    entourage: [],
    annotations: [],
    elements: [clear, blocked, { id: "el-note", kind: "note" as const, x: 0, y: 0, rotation: 0, text: "See DT02" }],
    sheetFrame: oldFrame,
    updatedAt: "",
  };
  const before = overlay.elements.map((element) => element.x);
  const checks = geometryChecks(overlay, frame, 2, ["DT01", "DT02"], {
    drawingType: "floor-plan",
    solids: level1.regions.filter((region) => region.role === "subject").map((region) => ({ outer: sheetRing(region.outer), holes: region.holes.map((hole) => sheetRing(hole)) })),
    occupied: level1Verified.occupied,
  });
  assert.equal(checks.find((item) => item.id === "coordinate-frame")?.status, "conflict");
  assert.equal(checks.find((item) => item.id === "drawing-revision")?.status, "conflict");
  assert.equal(checks.find((item) => item.id === "annotation-reference")?.status, "current");
  assert.equal(checks.find((item) => item.id === "solid-intersection")?.status, "conflict");
  assert.ok(checks.find((item) => item.id === "solid-intersection")?.note.includes("el-desk"));
  assert.equal(checks.find((item) => item.id === "occupied-space")?.status, "conflict");
  assert.deepEqual(overlay.elements.map((element) => element.x), before);
  const kept = moveUnlocked(overlay.elements, ["el-chair"], 4, 4);
  assert.equal(kept.find((element) => element.id === "el-chair")?.x, occupiedPoint.x + 4);
  const locked = moveUnlocked([{ ...clear, locked: true }], ["el-chair"], 4, 4);
  assert.equal(locked[0].x, occupiedPoint.x);

  const directory = mkdtempSync(path.join(os.tmpdir(), "drawing-test-overlay-"));
  writeDrawingOverlay(overlay, directory);
  assert.equal(readDrawingOverlay("DT01", directory).elements?.[0].x, occupiedPoint.x);

  const presented = {
    whole: presentDrawing("T01", store),
    chunks: presentDrawing("T04", store),
    room: presentDrawing("T06", store),
  };
  assert.equal(presented.whole?.visibility.furniture, false);
  assert.equal(presented.whole?.visibility["program-labels"], false);
  assert.equal(presented.chunks?.visibility.entourage, false);
  assert.notEqual(presented.chunks?.visibility.furniture, false);
  assert.equal(presented.room?.visibility.contours, false);
  assert.notEqual(presented.room?.visibility.furniture, false);

  const opened = openDrawing("T01", store);
  assert.ok(opened?.svg);
  const recolored = composeSheet(opened.svg, { ...overlay, representation: { occupied: "#123456" }, sheetFrame: frame, basedOnRevision: opened.record?.revision ?? 1 }, false, "whole-building");
  assert.match(recolored, /#123456/);
  const exported = architecturalSvg(opened.svg, false, 100);
  assert.match(exported, /data-export-scale="100"/);
  const box = parseViewBox(opened.svg);
  assert.ok(box);
  const fitted = frameAtScale(box, { x: 80, y: 280, width: 1200, height: 720 }, scopePixelsPerFoot("whole-building"), "sg-whole-building");
  assert.equal(fitted.pixelsPerFoot, scopePixelsPerFoot("whole-building"));
  assert.ok(Math.abs(fitted.view.width - 1200 / fitted.pixelsPerFoot) < 0.001);

  const records = readDrawingRecords(store.drawingFile);
  const current = records.find((record) => record.drawingId === "DT01");
  assert.ok(current && current.revision >= 2);
  assert.equal(current.sourceRevision, TEST_REVISION_IDS.v2);
  const first = JSON.parse(readFileSync(path.join(store.artifactDir ?? "", "DT01-r1.json"), "utf8")) as { revision: number; sourceRevision: string; svg: string };
  const second = JSON.parse(readFileSync(path.join(store.artifactDir ?? "", `DT01-r${current.revision}.json`), "utf8")) as { revision: number; sourceRevision: string; svg: string };
  assert.equal(first.revision, 1);
  assert.equal(first.sourceRevision, TEST_REVISION_IDS.v1);
  assert.equal(second.revision, current.revision);
  assert.equal(second.sourceRevision, TEST_REVISION_IDS.v2);
  assert.notEqual(first.svg, second.svg);

  const presentationFile = store.presentationFile ?? "";
  const view = parseViewBox(first.svg);
  assert.ok(view);
  if (!readPresentations(presentationFile).compositions.some((item) => item.id === "c-test-v1")) {
    const composition: DrawingComposition = {
      id: "c-test-v1",
      name: "Drawing Lab Test Model v1",
      kind: "single",
      pixelsPerFoot: scopePixelsPerFoot("whole-building"),
      scaleGroupId: null,
      revisedFrom: null,
      title: "Drawing Lab Test Model",
      narrative: "Pinned to the first test revision.",
      createdAt: "2026-11-30T00:00:00.000Z",
      updatedAt: "2026-11-30T00:00:00.000Z",
      items: [{
        drawingId: "DT01",
        sliceId: "T01",
        revision: 1,
        drawingType: "floor-plan",
        scope: "whole-building",
        sourceView: view,
        elements: [clear],
        visibility: { furniture: true, "occupied-interior": true },
        frame: frameAtScale(view, { x: 80, y: 280, width: 1200, height: 720 }, scopePixelsPerFoot("whole-building"), null),
        caption: "DT01 r1",
      }],
    };
    appendComposition(composition, presentationFile);
  }
  const snapshot = readPresentations(presentationFile).compositions.find((item) => item.id === "c-test-v1");
  assert.ok(snapshot);
  const pinned = sheetForItem(snapshot.items[0], store.artifactDir);
  snapshot.items[0].elements = [];
  assert.equal(readPresentations(presentationFile).compositions.find((item) => item.id === "c-test-v1")?.items[0].elements.length, 1);
  assert.equal(readPresentations(presentationFile).compositions.find((item) => item.id === "c-test-v1")?.items[0].revision, 1);
  assert.ok(pinned);
  assert.match(pinned, /data-drawing-revision="1"/);
  assert.match(pinned, /synthetic:v1/);
  const presentation = renderPresentationSvg(snapshot, [pinned]);
  assert.match(presentation, /width="7407"/);
  assert.match(presentation, /Drawing Lab Test Model/);
  const png = await sharp(Buffer.from(presentation)).png().toBuffer();
  assert.equal(png[0], 0x89);
  const historicalPath = path.join(store.artifactDir ?? "", "DT01-r1.json");
  const historical = readFileSync(historicalPath);
  const historicalSvg = repairStoredFont((JSON.parse(historical.toString("utf8")) as { svg: string }).svg).replace("width=\"100%\" height=\"100%\"", "width=\"900\" height=\"1800\"");
  const historicalPng = await sharp(Buffer.from(historicalSvg)).png().toBuffer();
  assert.equal(historicalPng[0], 0x89);
  assert.equal(createHash("sha256").update(readFileSync(historicalPath)).digest("hex"), createHash("sha256").update(historical).digest("hex"));
  assert.equal(artifactDigest(store.artifactDir ?? ""), artifactHash);

  const expectedSpan = { "whole-building": 6, "selected-chunks": 3, "room-program": 2 } as const;
  for (const slice of slices.filter((item) => ["T01", "T05", "T08", "T06", "T07"].includes(item.sliceId))) {
    const settings = resolveRepresentation(undefined, slice.scope);
    assert.equal(settings.depthMinSpanFt, expectedSpan[slice.scope]);
    assert.equal(settings.background, "#000000");
    assert.equal(settings.cutMass, "#f2f2ee");
    assert.equal(settings.occupied, "#191919");
    assert.equal(settings.surfaceFar, "#242424");
    assert.equal(settings.surfaceNear, "#333333");
    assert.equal(settings.exportMm.enclosure, 0.5);
    assert.equal(settings.screenPx.enclosure, 3.5);
    const preset = cleanPochePreset();
    preset.contourSpacing = settings.contourSpacing;
    if (preset.depth) preset.depth = { ...preset.depth, minSpanFt: settings.depthMinSpanFt };
    const beyond = projectLinework(slice, preset);
    if (slice.drawingType === "floor-plan") assert.equal(beyond.depth, null, `${slice.sliceId} plan stays flat`);
    if (slice.sliceId === "T05") assert.equal(beyond.depth?.flat, false);
    if (slice.sliceId === "T08") assert.equal(beyond.depth?.flat, true);
    const sheet = buildDrawingSheet(slice, { beyond, depth: beyond.depth, lineage: "provisional" });
    const svg = renderSheetSvg(sheet);
    assert.equal(sheet.background, "#000000");
    assert.doesNotMatch(svg, /PREVIEW|id="gaze"/);
    assert.match(svg, new RegExp(`>${slice.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}<`));
    assert.match(svg, new RegExp(`data-source-slice="${slice.sliceId}"`));
    assert.match(svg, /data-source-revision="/);
    const occupied = [...svg.matchAll(/data-paint="occupied"[^>]*fill="([^"]+)"/g)].map((match) => match[1]);
    if (occupied.length) assert.ok(occupied.every((fill) => fill === "#191919"), `${slice.sliceId} occupied`);
    const surfaces = [...svg.matchAll(/<path\b(?=[^>]*data-paint="surface-(?:near|far)")[^>]*>/g)].map((match) => match[0]);
    for (const path of surfaces) {
      assert.match(path, /fill="#(?:333333|242424)"/);
      assert.match(path, /stroke="none"/);
      assert.doesNotMatch(path, /data-line-weight=/);
    }
    assert.doesNotMatch(svg, /stroke="#(?:333333|242424|191919)"[^>]*data-line-weight="(?:beyond|contour|beyond-silhouette)"/);
    const enclosureWidth = svg.match(/data-line-weight="enclosure" stroke-width="([^"]+)"/)?.[1];
    if (enclosureWidth) assert.ok(Math.abs(Number(enclosureWidth) - exportStrokeFeet("enclosure")) < 1e-4);
    const paper = architecturalSvg(svg, false, 100);
    const paperWide = architecturalSvg(svg, false, 50);
    assert.match(paper, /data-paper-scale="1:100"/);
    assert.match(paperWide, /data-paper-scale="1:50"/);
    const screen = applyRepresentation(svg, settings);
    assert.match(screen, /fill="#191919"/);
    const raster = svg.replace('width="100%" height="100%"', 'width="640" height="480"');
    const png = await sharp(Buffer.from(raster)).png().toBuffer();
    assert.equal(png[0], 0x89);
    assert.equal(CLEAN_POCHE.screenPx.enclosure, 3.5);
  }
  const sampleSheet = renderSheetSvg(buildDrawingSheet(slices.find((item) => item.sliceId === "T01")!, { beyond: { status: "projected", paths: [] }, depth: null, lineage: "provisional" }));
  const optionSheet = renderPresentationSvg({
    id: "c-option-a",
    name: "Option A",
    kind: "single",
    pixelsPerFoot: 6,
    scaleGroupId: null,
    revisedFrom: null,
    title: "Option A",
    narrative: "",
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
    items: [{
      drawingId: "DT01",
      sliceId: "T01",
      revision: 3,
      drawingType: "floor-plan",
      scope: "whole-building",
      sourceView: { minX: 0, minY: 0, width: 20, height: 20 },
      elements: [],
      visibility: {},
      frame: { pixelsPerFoot: 6, scaleGroupId: null, slot: { x: 80, y: 280, width: 120, height: 120 }, view: { minX: 0, minY: 0, width: 20, height: 20 } },
      caption: "DT01",
    }],
  }, [sampleSheet]);
  assert.match(optionSheet, /width="7407"/);
  const presentedPng = await sharp(Buffer.from(optionSheet)).png().toBuffer();
  assert.equal(presentedPng[0], 0x89);

  assert.equal(readFileSync(path.join(root, "data", "skill5", "evaluated-slices.json")).equals(projectSlices), true);
  assert.equal(readFileSync(path.join(root, "data", "skill5", "drawings.json")).equals(projectDrawings), true);
  assert.equal(readFileSync(path.join(root, "data", "skill5", "downstream-pipeline.json")).equals(pipeline), true);
  assert.equal(existsSync(projectPresentationPath), projectPresentations !== null);
  if (projectPresentations) assert.equal(readFileSync(projectPresentationPath).equals(projectPresentations), true);
  assert.equal(readFileSync(path.join(root, "data", "skill5", "drawing-overlays", "D01.json")).equals(projectOverlay), true);
  console.log("drawing test model ok");
}

void main();
