import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { saveEvaluatedSlice, readEvaluatedCatalogue } from "./definitions";
import { evaluateSlice, visibleContours } from "./evaluate";
import { cuttingFrame } from "./plane";
import { loadA07Preview } from "./preview-source";
import type { Bounds, Contour, MorphElement, PreviewModel, SliceEvaluation } from "./types";

function boundsOf(positions: Float32Array): Bounds {
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let index = 0; index < positions.length; index += 3) {
    bounds.minX = Math.min(bounds.minX, positions[index]);
    bounds.maxX = Math.max(bounds.maxX, positions[index]);
    bounds.minY = Math.min(bounds.minY, positions[index + 1]);
    bounds.maxY = Math.max(bounds.maxY, positions[index + 1]);
    bounds.minZ = Math.min(bounds.minZ, positions[index + 2]);
    bounds.maxZ = Math.max(bounds.maxZ, positions[index + 2]);
  }
  return bounds;
}

function element(id: string, xyz: number[], indices: number[], zoneId: string, programLabel: string): MorphElement {
  const positions = Float32Array.from(xyz);
  return { id, zoneId, programLabel, solidKind: "cluster", positions, indices: Uint32Array.from(indices), bounds: boundsOf(positions) };
}

function quad(into: number[], indices: number[], a: number[], b: number[], c: number[], d: number[]) {
  const base = into.length / 3;
  into.push(...a, ...b, ...c, ...d);
  indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function wall(into: number[], indices: number[], a: number[], b: number[], c: number[], d: number[]) {
  quad(into, indices, a, b, c, d);
}

function annulus(): MorphElement {
  const xyz: number[] = [];
  const indices: number[] = [];
  const outer: number[][] = [[0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]];
  const inner: number[][] = [[3, 0, 3], [7, 0, 3], [7, 0, 7], [3, 0, 7]];
  const lift = (point: number[], y: number) => [point[0], y, point[2]];
  for (let index = 0; index < 4; index += 1) {
    const next = (index + 1) % 4;
    wall(xyz, indices, lift(outer[index], 0), lift(outer[next], 0), lift(outer[next], 4), lift(outer[index], 4));
    wall(xyz, indices, lift(inner[index], 0), lift(inner[next], 0), lift(inner[next], 4), lift(inner[index], 4));
  }
  return element("annulus", xyz, indices, "z1", "not-a-room");
}

function modelOf(elements: MorphElement[], rooms: { roomId: string; zoneIds: string[] }[] = []): PreviewModel {
  const bounds = elements.reduce((total, item) => ({
    minX: Math.min(total.minX, item.bounds.minX), maxX: Math.max(total.maxX, item.bounds.maxX),
    minY: Math.min(total.minY, item.bounds.minY), maxY: Math.max(total.maxY, item.bounds.maxY),
    minZ: Math.min(total.minZ, item.bounds.minZ), maxZ: Math.max(total.maxZ, item.bounds.maxZ),
  }), elements[0].bounds);
  return {
    sourceKind: "preview",
    assemblyId: "synthetic",
    assemblyUpdatedAt: "synthetic",
    morphologyContract: "synthetic",
    morphologyRef: "synthetic",
    sourceRevision: "preview:synthetic",
    finalEnclosedModelRevisionId: null,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    elements,
    zones: [{ id: "z1", points: [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 0, z: 10 }], baseFt: 0, heightFt: 10 }],
    rooms,
    bounds,
    anchor: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z: (bounds.minZ + bounds.maxZ) / 2 },
  };
}

function span(contours: Contour[], axis: "x" | "y" | "z") {
  const values = contours.flatMap((contour) => contour.points.map((point) => point[axis]));
  return values.length ? Math.max(...values) - Math.min(...values) : 0;
}

function svg(title: string, contours: Contour[], width: number, height: number) {
  const points = contours.flatMap((contour) => contour.points);
  if (!points.length) return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><text x="24" y="40" fill="#c77e5f">${title}: no intersection</text></svg>`;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const point of points) {
    minU = Math.min(minU, point.u);
    maxU = Math.max(maxU, point.u);
    minV = Math.min(minV, point.v);
    maxV = Math.max(maxV, point.v);
  }
  const pad = 28;
  const scale = Math.min((width - pad * 2) / Math.max(1, maxU - minU), (height - pad * 2) / Math.max(1, maxV - minV));
  const map = (u: number, v: number) => `${pad + (u - minU) * scale},${height - pad - (v - minV) * scale}`;
  const paths = contours.map((contour) => {
    const step = Math.max(1, Math.floor(contour.points.length / 800));
    const sampled = contour.points.filter((_, index) => index % step === 0);
    const d = sampled.map((point, index) => `${index === 0 ? "M" : "L"}${map(point.u, point.v)}`).join(" ");
    const color = contour.hole ? "#c77e5f" : contour.role === "context" ? "#66707a" : contour.closed ? "#49d7de" : "#f4f1ea";
    return `<path d="${d}${contour.closed ? " Z" : ""}" fill="none" stroke="${color}" stroke-width="${contour.role === "context" ? 1 : 1.6}"/>`;
  }).join("");
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${paths}<text x="16" y="22" fill="#f4f1ea" font-size="13" font-family="sans-serif">${title}</text></svg>`;
}

function reasons(evaluation: SliceEvaluation) {
  return evaluation.membership.reduce<Record<string, number>>((counts, item) => {
    const key = `${item.role}:${item.reason}`;
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
}

const pipelinePath = path.join(process.cwd(), "data", "skill5", "downstream-pipeline.json");
const pipelineBefore = createHash("sha1").update(readFileSync(pipelinePath)).digest("hex");

const ring = annulus();
const ringModel = modelOf([ring]);
const cut = evaluateSlice(ringModel, { scope: "whole-building" }, { type: "horizontal", offsetFt: 2, rotationY: 0 });
assert.equal(cut.counts.holes, 1, "annulus horizontal cut should keep one hole");
assert.ok(cut.counts.closedLoops >= 1, "annulus should keep an outer loop");
assert.ok(cut.contours.every((contour) => Math.abs(contour.points[0].y - 2) < 1e-3), "horizontal points stay at the plane height in feet");

const open = element("open", [0, 0, 0, 6, 2, 0, 0, 2, 4], [0, 1, 2], "z1", "not-a-room");
const openCut = evaluateSlice(modelOf([open]), { scope: "whole-building" }, { type: "horizontal", offsetFt: 1, rotationY: 0 });
assert.equal(openCut.counts.openChains, 1, "a single triangle should stay an open intersection");
assert.equal(openCut.counts.closedLoops, 0);

const low = evaluateSlice(ringModel, { scope: "whole-building" }, { type: "horizontal", offsetFt: 1, rotationY: 9 });
const high = evaluateSlice(ringModel, { scope: "whole-building" }, { type: "horizontal", offsetFt: 3, rotationY: 0 });
assert.ok(Math.abs(low.plane.origin.y - 1) < 1e-6 && Math.abs(high.plane.origin.y - 3) < 1e-6, "horizontal position is adjustable in feet");
assert.equal(low.plane.rotationY, 0, "horizontal rotation is stored as zero");
const east = evaluateSlice(ringModel, { scope: "whole-building" }, { type: "vertical", offsetFt: 0, rotationY: 0 });
const north = evaluateSlice(ringModel, { scope: "whole-building" }, { type: "vertical", offsetFt: 0, rotationY: Math.PI / 2 });
assert.ok(Math.abs(east.plane.normal.z) > 0.9 && Math.abs(north.plane.normal.x) > 0.9, "vertical rotation turns the plane");
assert.notEqual(span(east.contours, "x").toFixed(2), span(north.contours, "x").toFixed(2));

const inside = element("inside", [8, 1, 2, 10, 1, 2, 10, 3, 2, 8, 3, 2, 8, 1, 5, 10, 1, 5, 10, 3, 5, 8, 3, 5], [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 0, 4, 7, 0, 7, 3, 1, 5, 6, 1, 6, 2], "z9", "lobby-lobby");
const touch = element("touch", [10.3, 1, 2, 12.5, 1, 2, 12.5, 3, 2, 10.3, 3, 2, 10.3, 1, 5, 12.5, 1, 5, 12.5, 3, 5, 10.3, 3, 5], [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 0, 4, 7, 0, 7, 3, 1, 5, 6, 1, 6, 2], "z9", "public-lobby");
const far = element("far", [40, 1, 40, 44, 1, 40, 44, 3, 40, 40, 3, 40, 40, 1, 44, 44, 1, 44, 44, 3, 44, 40, 3, 44], [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 0, 4, 7, 0, 7, 3, 1, 5, 6, 1, 6, 2], "z9", "public-lobby");
const roomModel = modelOf([inside, touch, far], [{ roomId: "public-lobby", zoneIds: ["z1"] }]);
const room = evaluateSlice(roomModel, { scope: "room-program", roomId: "public-lobby" }, { type: "horizontal", offsetFt: 2, rotationY: 0 });
const byReason = new Map(room.membership.map((item) => [item.id, item.reason]));
assert.equal(byReason.get("inside"), "geometry", "a cluster inside the zone is kept by geometry, not its label");
assert.equal(byReason.get("touch"), "connection", "a touching neighbor is an architectural connection");
assert.equal(byReason.get("far"), "outside", "a matching program label outside the room stays context");
assert.equal(visibleContours(room, false).some((contour) => contour.elementId === "far"), false);
assert.equal(visibleContours(room, true).some((contour) => contour.elementId === "far"), true);

const picked = evaluateSlice(roomModel, { scope: "selected-chunks", elementIds: ["inside", "touch"] }, { type: "horizontal", offsetFt: 2, rotationY: 0 });
assert.deepEqual(picked.membership.filter((item) => item.role === "subject").map((item) => item.id).sort(), ["inside", "touch"]);
const region = evaluateSlice(roomModel, { scope: "selected-chunks", region: { min: { x: 39, y: 0, z: 39 }, max: { x: 45, y: 4, z: 45 } } }, { type: "horizontal", offsetFt: 2, rotationY: 0 });
assert.deepEqual(region.membership.filter((item) => item.role === "subject").map((item) => item.id), ["far"]);

console.log("synthetic checks passed");
console.log("loading smooth refined A07 preview");
const preview = loadA07Preview();
assert.equal(preview.assemblyId, "A07");
assert.equal(preview.finalEnclosedModelRevisionId, null);
assert.equal(preview.elements.filter((item) => item.solidKind === "cluster").length, 54);
assert.ok(preview.elements.some((item) => item.solidKind === "ground-slab"), "the provisional ground slab is part of the preview");
assert.equal(preview.units, "foot");

const height = preview.bounds.minY + (preview.bounds.maxY - preview.bounds.minY) * 0.42;
const wholeH = evaluateSlice(preview, { scope: "whole-building" }, { type: "horizontal", offsetFt: height, rotationY: 0 });
const wholeV = evaluateSlice(preview, { scope: "whole-building" }, { type: "vertical", offsetFt: 0, rotationY: 0 });
const wholeR = evaluateSlice(preview, { scope: "whole-building" }, { type: "vertical", offsetFt: 18, rotationY: 0.65 });
assert.ok(wholeH.counts.subjectContours > 0, "whole-building horizontal cut missed the refined assembly");
assert.ok(wholeV.counts.subjectContours > 0, "whole-building vertical cut missed the refined assembly");
assert.notEqual(wholeV.counts.subjectContours, wholeR.counts.subjectContours);

const staff = preview.elements.filter((item) => item.zoneId === "z15").slice(0, 3).map((item) => item.id);
assert.ok(staff.length >= 2, "A07 should have z15 morphological elements");
const chunk = evaluateSlice(preview, { scope: "selected-chunks", elementIds: staff }, { type: "horizontal", offsetFt: height, rotationY: 0 });
assert.equal(chunk.counts.subjectElements, staff.length);
assert.ok(chunk.counts.contextElements > 0);
assert.equal(visibleContours(chunk, false).every((contour) => contour.sources.every((id) => staff.includes(id))), true);
const staffBounds = preview.elements.filter((item) => staff.includes(item.id));
const box = staffBounds.reduce((total, item) => ({
  min: { x: Math.min(total.min.x, item.bounds.minX), y: Math.min(total.min.y, item.bounds.minY), z: Math.min(total.min.z, item.bounds.minZ) },
  max: { x: Math.max(total.max.x, item.bounds.maxX), y: Math.max(total.max.y, item.bounds.maxY), z: Math.max(total.max.z, item.bounds.maxZ) },
}), { min: { x: Infinity, y: Infinity, z: Infinity }, max: { x: -Infinity, y: -Infinity, z: -Infinity } });
const regional = evaluateSlice(preview, { scope: "selected-chunks", region: box }, { type: "horizontal", offsetFt: height, rotationY: 0 });
assert.ok(regional.counts.subjectElements >= staff.length);

const lobby = evaluateSlice(preview, { scope: "room-program", roomId: "public-lobby" }, { type: "horizontal", offsetFt: height, rotationY: 0.4 });
const lobbySubjects = lobby.membership.filter((item) => item.role === "subject");
assert.ok(lobbySubjects.length > 0, "public lobby should resolve refined morphology");
assert.ok(lobbySubjects.every((item) => item.reason === "zone" || item.reason === "geometry" || item.reason === "connection"));
assert.equal(lobbySubjects.some((item) => item.programLabel === "public-lobby"), false);
const studios = ["product-design-studio", "prototyping-fabrication-lab"].map((roomId) => evaluateSlice(preview, { scope: "room-program", roomId }, { type: "horizontal", offsetFt: height, rotationY: 0 }));
const sharedZones = new Set(preview.rooms.filter((room) => room.roomId === "product-design-studio" || room.roomId === "prototyping-fabrication-lab").flatMap((room) => room.zoneIds));
assert.ok(sharedZones.has("z18") && sharedZones.has("z19"));

const store = path.join(os.tmpdir(), "slicing-foundation-evaluated-slices.json");
rmSync(store, { force: true });
const wholeSpec = { type: "horizontal" as const, offsetFt: height, rotationY: 0 };
const chunkSpec = { type: "horizontal" as const, offsetFt: height, rotationY: 0 };
const lobbySpec = { type: "horizontal" as const, offsetFt: height, rotationY: 0.4 };
const saved = [
  saveEvaluatedSlice({ name: "A07 whole", scope: { scope: "whole-building" }, showContext: false, evaluation: wholeH, frame: cuttingFrame(wholeSpec, preview.anchor).frame, model: preview }, store),
  saveEvaluatedSlice({ name: "A07 chunks", scope: { scope: "selected-chunks", elementIds: staff, region: box }, showContext: true, evaluation: chunk, frame: cuttingFrame(chunkSpec, preview.anchor).frame, model: preview }, store),
  saveEvaluatedSlice({ name: "A07 lobby", scope: { scope: "room-program", roomId: "public-lobby" }, showContext: true, evaluation: lobby, frame: cuttingFrame(lobbySpec, preview.anchor).frame, model: preview }, store),
];
const loaded = readEvaluatedCatalogue(store);
assert.equal(loaded.contract, "skill5-drawing-evaluated-slice-v1");
assert.equal(loaded.slices.length, 3);
assert.equal(saved[0].type, "floor-plan");
assert.ok(saved[0].regions.length > 0);
assert.ok(saved[0].regions.every((region) => region.outer.length >= 3 && region.sources.length > 0));
assert.equal(saved[0].sheet.look.y, -1);
assert.equal(saved[0].plane.u.x, 1);
assert.equal(saved[0].plane.v.z, 1);
assert.ok(saved[1].showContext);
assert.ok(saved[1].regions.some((region) => region.role === "context") || saved[1].openChains.some((chain) => chain.role === "context"));
assert.deepEqual(saved[1].elementIds, staff);
assert.equal(saved[2].type, "floor-plan");
assert.equal(saved[2].roomId, "public-lobby");
assert.equal(saved[2].elementIds.length, 0);
assert.ok(saved.every((item) => item.sourceFinalModelRevisionId === null && item.sourceRevision.startsWith("preview:A07:") && item.regions.length + item.openChains.length > 0));
assert.equal(readEvaluatedCatalogue(store).slices[0].regions.length, saved[0].regions.length);
assert.equal(createHash("sha1").update(readFileSync(pipelinePath)).digest("hex"), pipelineBefore, "downstream pipeline was written");

const report = {
  sourceRevision: preview.sourceRevision,
  bounds: preview.bounds,
  anchor: preview.anchor,
  wholeHorizontal: { height, ...wholeH.counts, reasons: reasons(wholeH) },
  wholeVertical: wholeV.counts,
  wholeRotated: { rotationY: 0.65, offsetFt: 18, ...wholeR.counts },
  chunks: { elementIds: staff, ...chunk.counts, contextHidden: visibleContours(chunk, false).length, contextShown: visibleContours(chunk, true).length },
  region: { ...regional.counts, subjectIds: regional.membership.filter((item) => item.role === "subject").map((item) => item.id) },
  lobby: { ...lobby.counts, reasons: reasons(lobby), subjects: lobbySubjects.map((item) => ({ id: item.id, zoneId: item.zoneId, programLabel: item.programLabel, reason: item.reason, sharedZone: item.sharedZone })) },
  studios: studios.map((item, index) => ({ roomId: index === 0 ? "product-design-studio" : "prototyping-fabrication-lab", ...item.counts, reasons: reasons(item) })),
  definitions: loaded.slices.map((item) => ({ sliceId: item.sliceId, scope: item.scope, roomId: item.roomId, elementIds: item.elementIds, showContext: item.showContext, sourceRevision: item.sourceRevision, sourceFinalModelRevisionId: item.sourceFinalModelRevisionId })),
};
const out = path.join(os.tmpdir(), "slicing-foundation");
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
const boards = [
  ["Whole building · horizontal", visibleContours(wholeH, false)],
  ["Whole building · vertical", visibleContours(wholeV, false)],
  ["Whole building · rotated vertical", visibleContours(wholeR, false)],
  ["Selected chunks · context hidden", visibleContours(chunk, false)],
  ["Selected chunks · context shown", visibleContours(chunk, true)],
  ["Room · public lobby", visibleContours(lobby, true)],
] as const;
const html = `<!doctype html><meta charset="utf-8"><title>Slicing foundation</title><body style="margin:0;background:#000;color:#f4f1ea;font-family:sans-serif">${boards.map(([title, contours]) => `<section style="margin:28px;border:1px solid #243036;padding:12px">${svg(title, contours, 920, 520)}</section>`).join("")}</body>`;
writeFileSync(path.join(out, "index.html"), html);
console.log(JSON.stringify(report, null, 2));
console.log(out);
