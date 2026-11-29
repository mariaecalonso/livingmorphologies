import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { extractFaceProfile } from "@/lib/skill4/face-profile";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { evaluateSlice } from "./evaluate";
import { cuttingFrame } from "./plane";
import { sectionLoops, sectionStats } from "./profile";
import { loadA07Preview } from "./preview-source";
import type { Bounds, Contour, MorphElement, PreviewModel } from "./types";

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

function element(id: string, xyz: number[], indices: number[], zoneId = "z1"): MorphElement {
  const positions = Float32Array.from(xyz);
  return { id, zoneId, programLabel: id, solidKind: "cluster", positions, indices: Uint32Array.from(indices), bounds: boundsOf(positions) };
}

function quad(into: number[], indices: number[], a: number[], b: number[], c: number[], d: number[]) {
  const base = into.length / 3;
  into.push(...a, ...b, ...c, ...d);
  indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function box(id: string, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, zoneId = "z1") {
  const xyz: number[] = [];
  const indices: number[] = [];
  const corners = [
    [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1],
    [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1],
  ];
  const faces = [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
  for (const face of faces) quad(xyz, indices, corners[face[0]], corners[face[1]], corners[face[2]], corners[face[3]]);
  return element(id, xyz, indices, zoneId);
}

function modelOf(elements: MorphElement[]): PreviewModel {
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
    zones: [{ id: "z1", points: [{ x: -10, z: -10 }, { x: 40, z: -10 }, { x: 40, z: 40 }, { x: -10, z: 40 }], baseFt: 0, heightFt: 20 }],
    rooms: [{ roomId: "room", zoneIds: ["z1"] }],
    bounds,
    anchor: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z: (bounds.minZ + bounds.maxZ) / 2 },
  };
}

function area(contour: Contour) {
  let sum = 0;
  for (let index = 0; index < contour.points.length; index += 1) {
    const next = contour.points[(index + 1) % contour.points.length];
    sum += contour.points[index].u * next.v - next.u * contour.points[index].v;
  }
  return Math.abs(sum) * 0.5;
}

function contains(contour: Contour, u: number, v: number) {
  let inside = false;
  const points = contour.points;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const a = points[previous];
    const b = points[index];
    if ((a.v > v) === (b.v > v)) continue;
    if (u < a.u + ((b.u - a.u) * (v - a.v)) / (b.v - a.v)) inside = !inside;
  }
  return inside;
}

function interior(contour: Contour) {
  let u = 0;
  let v = 0;
  for (const point of contour.points) {
    u += point.u;
    v += point.v;
  }
  return { u: u / contour.points.length, v: v / contour.points.length };
}

const overlap = modelOf([box("a", 0, 4, 0, 2, 0, 4), box("b", 2, 6, 0, 2, 0, 4)]);
const overlapCut = evaluateSlice(overlap, { scope: "whole-building" }, { type: "horizontal", offsetFt: 1, rotationY: 0 });
const overlapOuters = overlapCut.contours.filter((contour) => contour.closed && !contour.hole);
assert.equal(overlapOuters.length, 1, "overlapping solids become one region");
assert.equal(overlapCut.counts.holes, 0);
assert.ok(Math.abs(area(overlapOuters[0]) - 24) < 0.05, `union area ${area(overlapOuters[0])}`);
assert.deepEqual(overlapOuters[0].sources.sort(), ["a", "b"]);

const ringXyz: number[] = [];
const ringIndex: number[] = [];
const lift = (point: number[], y: number) => [point[0], y, point[2]];
const outer = [[0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]];
const inner = [[3, 0, 3], [7, 0, 3], [7, 0, 7], [3, 0, 7]];
for (let index = 0; index < 4; index += 1) {
  const next = (index + 1) % 4;
  quad(ringXyz, ringIndex, lift(outer[index], 0), lift(outer[next], 0), lift(outer[next], 4), lift(outer[index], 4));
  quad(ringXyz, ringIndex, lift(inner[index], 0), lift(inner[next], 0), lift(inner[next], 4), lift(inner[index], 4));
}
const ring = element("annulus", ringXyz, ringIndex);
const ringCut = evaluateSlice(modelOf([ring]), { scope: "whole-building" }, { type: "horizontal", offsetFt: 2, rotationY: 0 });
assert.equal(ringCut.counts.closedLoops, 1);
assert.equal(ringCut.counts.holes, 1, "a genuine hole stays a hole");
assert.ok(Math.abs(area(ringCut.contours.find((contour) => !contour.hole)!) - 100) < 0.05);
assert.ok(Math.abs(area(ringCut.contours.find((contour) => contour.hole)!) - 16) < 0.05);

const filled = evaluateSlice(modelOf([ring, box("plug", 2, 8, 0, 4, 2, 8)]), { scope: "whole-building" }, { type: "horizontal", offsetFt: 2, rotationY: 0 });
assert.equal(filled.counts.holes, 0, "a solid inside a hole removes that hole");
assert.equal(filled.counts.closedLoops, 1);
assert.ok(filled.contours[0].sources.includes("annulus") && filled.contours[0].sources.includes("plug"));

const open = element("open", [0, 0, 0, 6, 2, 0, 0, 2, 4], [0, 1, 2]);
const openCut = evaluateSlice(modelOf([open]), { scope: "whole-building" }, { type: "horizontal", offsetFt: 1, rotationY: 0 });
assert.equal(openCut.counts.openChains, 1);
assert.equal(openCut.counts.closedLoops, 0);
assert.deepEqual(openCut.contours[0].sources, ["open"]);

const frame = cuttingFrame({ type: "horizontal", offsetFt: 2, rotationY: 0 }, { x: 5, y: 2, z: 5 });
const mesh: IsoMesh = { positions: ring.positions, normals: new Float32Array(0), indices: ring.indices, triangles: ring.indices.length / 3 };
const reference = extractFaceProfile(mesh, frame.frame, 0);
const local = sectionLoops(ring, frame.frame);
assert.equal(local.filter((loop) => loop.closed).length, reference.loops.filter((loop) => loop.closed).length, "fast section matches the reference loop count");

const selected = evaluateSlice(overlap, { scope: "selected-chunks", elementIds: ["a"] }, { type: "horizontal", offsetFt: 1, rotationY: 0 });
assert.deepEqual(selected.contours.filter((contour) => contour.role === "subject").flatMap((contour) => contour.sources), ["a"]);
const room = evaluateSlice(overlap, { scope: "room-program", roomId: "room" }, { type: "horizontal", offsetFt: 1, rotationY: 0 });
assert.equal(room.counts.closedLoops, 1);

console.log("synthetic phase 1 checks passed");

const loadedAt = performance.now();
const preview = loadA07Preview();
const loadMs = Math.round(performance.now() - loadedAt);
const slabs = preview.elements.filter((item) => item.solidKind === "ground-slab");
assert.ok(slabs.length > 0);
assert.ok(slabs.every((item) => item.bounds.maxY - item.bounds.minY > 0.44 && item.bounds.maxY - item.bounds.minY < 0.46));
assert.ok(preview.sourceRevision.includes(":slab:"));
const slabPiece = slabs.find((item) => item.bounds.maxX - item.bounds.minX > 4 && item.bounds.maxZ - item.bounds.minZ > 4) ?? slabs[0];
const slabStation = ((slabPiece.bounds.minZ + slabPiece.bounds.maxZ) / 2) - preview.anchor.z;
const slabOnly = evaluateSlice(preview, { scope: "selected-chunks", elementIds: [slabPiece.id] }, { type: "vertical", offsetFt: slabStation, rotationY: 0 });
const slabSubject = slabOnly.contours.filter((contour) => contour.role === "subject");
const slabPoints = slabSubject.flatMap((contour) => contour.points);
assert.ok(slabPoints.length > 0, "a vertical plane through the slab misses it");
const slabYs = slabPoints.map((point) => point.y);
const thickness = Math.max(...slabYs) - Math.min(...slabYs);
assert.ok(Math.abs(thickness - 0.45) < 0.02, `slab section thickness ${thickness}`);
assert.ok(slabSubject.every((contour) => contour.sources.every((id) => id === slabPiece.id)));

const mid = preview.bounds.minY + (preview.bounds.maxY - preview.bounds.minY) * 0.42;
const time = (label: string, run: () => ReturnType<typeof evaluateSlice>) => {
  const mark = performance.now();
  const evaluation = run();
  return { label, ms: Math.round(performance.now() - mark), counts: evaluation.counts, evaluation };
};
sectionStats.reset();
const whole = time("whole-building", () => evaluateSlice(preview, { scope: "whole-building" }, { type: "horizontal", offsetFt: mid, rotationY: 0 }));
const wholeStats = { triangles: sectionStats.triangles, hits: sectionStats.hits };
const wholeAgain = time("whole-building-second", () => evaluateSlice(preview, { scope: "whole-building" }, { type: "horizontal", offsetFt: mid + 1, rotationY: 0 }));
const floor = time("slab-elevation", () => evaluateSlice(preview, { scope: "whole-building" }, { type: "horizontal", offsetFt: 0.2, rotationY: 0 }));
const chunkIds = preview.elements.filter((item) => item.solidKind === "cluster").slice(0, 2).map((item) => item.id);
const chunks = time("selected-chunks", () => evaluateSlice(preview, { scope: "selected-chunks", elementIds: chunkIds }, { type: "horizontal", offsetFt: mid, rotationY: 0 }, false));
const lobby = time("room-lobby", () => evaluateSlice(preview, { scope: "room-program", roomId: "public-lobby" }, { type: "horizontal", offsetFt: 0.2, rotationY: 0 }, false));
const studio = time("room-studio", () => evaluateSlice(preview, { scope: "room-program", roomId: "product-design-studio" }, { type: "horizontal", offsetFt: mid, rotationY: 0 }, false));

const outers = whole.evaluation.contours.filter((contour) => contour.role === "subject" && contour.closed && !contour.hole);
let overlapping = 0;
for (let left = 0; left < outers.length; left += 1) {
  const sample = interior(outers[left]);
  if (!contains(outers[left], sample.u, sample.v)) continue;
  for (let right = left + 1; right < outers.length; right += 1) {
    const otherHoles = whole.evaluation.contours.filter((contour) => contour.hole && contour.elementId === outers[right].elementId && contour.sources.join() === outers[right].sources.join());
    const insideOuter = contains(outers[right], sample.u, sample.v);
    const insideHole = otherHoles.some((hole) => contains(hole, sample.u, sample.v));
    if (insideOuter && !insideHole) overlapping += 1;
  }
}
assert.equal(overlapping, 0, "union leaves no overlapping solid regions");
assert.ok(floor.evaluation.contours.some((contour) => contour.sources.some((id) => id.startsWith("ground-slab:"))));
assert.equal(floor.evaluation.contours.filter((contour) => contour.sources.some((id) => id.startsWith("ground-slab:"))).every((contour) => Math.abs(contour.points[0].y - 0.2) < 1e-3), true);
assert.ok(chunks.evaluation.contours.filter((contour) => contour.role === "subject").every((contour) => contour.sources.every((id) => chunkIds.includes(id))));
assert.ok(lobby.evaluation.membership.some((item) => item.role === "subject" && item.id.startsWith("ground-slab:") && lobby.evaluation.membership.filter((room) => room.role === "subject").some(() => preview.rooms.find((room) => room.roomId === "public-lobby")?.zoneIds.includes(item.zoneId))));
const studioSlab = studio.evaluation.membership.filter((item) => item.id.startsWith("ground-slab:") && item.role === "subject");
assert.ok(studioSlab.every((item) => preview.rooms.find((room) => room.roomId === "product-design-studio")?.zoneIds.includes(item.zoneId)));

const report = {
  loadMs,
  slabPieces: slabs.length,
  slabCells: preview.sourceRevision.split(":slab:")[1],
  slabY: { min: Math.min(...slabs.map((item) => item.bounds.minY)), max: Math.max(...slabs.map((item) => item.bounds.maxY)) },
  overlapArea: area(overlapOuters[0]),
  ring: ringCut.counts,
  filled: filled.counts,
  open: openCut.counts,
  whole: { ms: whole.ms, counts: whole.counts, triangles: wholeStats.triangles, hits: wholeStats.hits },
  wholeAgain: { ms: wholeAgain.ms, counts: wholeAgain.counts },
  floor: { ms: floor.ms, counts: floor.counts },
  chunks: { ms: chunks.ms, ids: chunkIds, counts: chunks.counts },
  lobby: { ms: lobby.ms, counts: lobby.counts, slabZones: lobby.evaluation.membership.filter((item) => item.role === "subject" && item.id.startsWith("ground-slab:")).map((item) => item.zoneId) },
  studio: { ms: studio.ms, counts: studio.counts, subjects: studio.evaluation.counts.subjectElements },
  overlappingRegions: overlapping,
};
console.log(JSON.stringify(report, null, 2));
