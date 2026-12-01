/**
 * Drawing-level boundary refinement. Does not recut or rewrite the catalogues.
 * Run: npx tsx --tsconfig tsconfig.json lib/drawing/verify-refinement.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { BOUNDARY_REFINEMENT, refineClosed, refineOpen } from "./refine-boundary";
import { buildDrawingSheet } from "./document";
import { presentOnScreen, renderSheetSvg } from "./svg";
import { DRAWINGS_PATH } from "./records";
import { EVALUATED_SLICES_PATH } from "@/lib/slicing/definitions";
import type { EvaluatedSlice } from "@/lib/slicing/evaluated-slice";
import type { SheetPoint } from "./sheet";

function sha(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

const sliceHash = sha(EVALUATED_SLICES_PATH);
const drawingHash = sha(DRAWINGS_PATH);

function stairWall(length: number, amplitude: number, height: number): SheetPoint[] {
  const points: SheetPoint[] = [];
  for (let step = 0; step < length; step += 2) {
    points.push({ x: step, y: 0 }, { x: step + 1, y: 0 }, { x: step + 1, y: amplitude }, { x: step + 2, y: amplitude }, { x: step + 2, y: 0 });
  }
  points.push({ x: length, y: height }, { x: 0, y: height });
  return points;
}

const corner: SheetPoint[] = [
  { x: 0, y: 0 },
  { x: 7, y: 0 },
  { x: 7, y: 15 },
  { x: 0, y: 15 },
];
const keptCorner = refineClosed(corner, "outer");
assert.equal(keptCorner.points.length, 4);
assert.notEqual(keptCorner.reason, "refined");

const lattice: SheetPoint[] = [];
for (let step = 0; step <= 6; step += 1) lattice.push({ x: step * 2, y: step % 2 === 0 ? 0 : 2 });
lattice.push({ x: 12, y: 10 }, { x: 0, y: 10 });
const keptLattice = refineClosed(lattice, "outer");
assert.equal(keptLattice.reason, "lattice");
assert.equal(keptLattice.points.length, lattice.length);

const hole: SheetPoint[] = [
  { x: 0, y: 0 },
  { x: 3, y: 0 },
  { x: 3, y: 2 },
  { x: 0, y: 2 },
];
const keptHole = refineClosed(hole, "hole");
assert.equal(keptHole.reason, "small");
assert.equal(keptHole.points.length, 4);

const smooth = refineClosed(stairWall(80, 0.3, 80), "outer");
assert.equal(smooth.reason, "refined");
assert.ok(smooth.points.length < 20);
assert.ok(smooth.maxDeviationFt <= BOUNDARY_REFINEMENT.maxDeviationFt);
assert.ok(Math.abs(smooth.areaRefined - smooth.areaOriginal) / smooth.areaOriginal <= BOUNDARY_REFINEMENT.maxAreaFraction);
assert.ok(smooth.perimeterRefined < smooth.perimeterOriginal);
const again = refineClosed(smooth.points, "outer");
assert.deepEqual(again.points, smooth.points);

const rejected = refineClosed(stairWall(100, 0.3, 4), "outer");
assert.equal(rejected.reason, "area");
assert.ok(rejected.points.some((point) => Math.abs(point.y - 0.3) < 1e-9));
assert.equal(rejected.maxDeviationFt, 0);

const chain = refineOpen([
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 0.3 },
  { x: 2, y: 0.3 },
  { x: 2, y: 0 },
  { x: 3, y: 0 },
  { x: 3, y: 0.3 },
  { x: 4, y: 0.3 },
  { x: 4, y: 0 },
  { x: 24, y: 0 },
]);
assert.equal(chain.reason, "refined");
assert.deepEqual(chain.points[0], { x: 0, y: 0 });
assert.deepEqual(chain.points[chain.points.length - 1], { x: 24, y: 0 });
assert.ok(chain.maxDeviationFt <= BOUNDARY_REFINEMENT.maxDeviationFt);

const world = stairWall(80, 0.3, 80).map((point) => ({ x: -point.y, y: 0, z: point.x }));
const slice = {
  sliceId: "T-refine",
  name: "Refinement fixture",
  drawingType: "floor-plan",
  sourceKind: "preview",
  sourceRevision: "fixture",
  sourceFinalModelRevisionId: null,
  assemblyId: "A07",
  showSubject: true,
  showContext: false,
  regions: [{ role: "subject", outer: world, holes: [hole.map((point) => ({ x: -(point.y + 20), y: 0, z: point.x + 20 }))] }],
  openChains: [],
  sheet: {
    caption: "W ↑ · N →",
    rightLabel: "N",
    upLabel: "W",
    right: { x: 0, y: 0, z: 1 },
    up: { x: -1, y: 0, z: 0 },
    look: { x: 0, y: -1, z: 0 },
  },
  view: { label: "look down" },
  plane: { origin: { x: 0, y: 0, z: 0 } },
} as unknown as EvaluatedSlice;

const sheet = buildDrawingSheet(slice);
assert.ok(sheet.refinement.maxDeviationFt <= BOUNDARY_REFINEMENT.maxDeviationFt);
assert.ok(sheet.refinement.refined >= 1);
assert.equal(sheet.authoritative.length, 1);
assert.ok(sheet.authoritative[0].rings[0].length > sheet.layers.find((layer) => layer.id === "subject-cut")!.paths[0].rings[0].length);
const holePath = sheet.layers.find((layer) => layer.id === "subject-cut")!.paths.find((path) => path.id.startsWith("hole-"));
assert.equal(holePath?.rings[0].length, 4);
const exported = renderSheetSvg(sheet);
const screen = presentOnScreen(exported);
assert.match(exported, /id="computational-boundary"/);
assert.match(exported, /display="none"/);
assert.equal(exported.includes("vector-effect"), false);
assert.ok(screen.includes('vector-effect="non-scaling-stroke"'));
const cut = exported.match(/<g id="subject-cut"[^>]*>[\s\S]*?<\/g>/)?.[0] ?? "";
const cutScreen = screen.match(/<g id="subject-cut"[^>]*>[\s\S]*?<\/g>/)?.[0] ?? "";
const geometry = (value: string) => [...value.matchAll(/d="([^"]+)"/g)].map((match) => match[1]).join("|");
assert.equal(geometry(cut), geometry(cutScreen));
assert.match(exported, /data-refine-max-ft="/);
assert.ok(!exported.includes("#49d7de"));
assert.ok(!exported.includes("#c77e5f"));

assert.equal(sha(EVALUATED_SLICES_PATH), sliceHash);
assert.equal(sha(DRAWINGS_PATH), drawingHash);
console.log("refinement ok");
