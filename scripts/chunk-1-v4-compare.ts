/** Reads v3 and v4. Does not write chunks.json or anything under chunk-1-v3. */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";
import { evaluateSlice } from "../lib/slicing/evaluate";
import type { PreviewModel } from "../lib/slicing/types";

const root = join(process.cwd(), "data", "interpretation", "lab");
const stages = [
  "stage-1-enclosure.obj",
  "stage-2-clusters.obj",
  "stage-3-smooth.obj",
  "stage-4-floor.obj",
  "stage-5-fit.obj",
  "stage-6-openings.obj",
  "stage-7-complete.obj",
  "skin-ghost.obj",
];

function modelOf(file: string): PreviewModel {
  const mesh = readObj(file);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  const bounds = { minX, minY, minZ, maxX, maxY, maxZ };
  return {
    sourceKind: "preview",
    assemblyId: "compare",
    assemblyUpdatedAt: "complete",
    morphologyContract: "interpretation-lab-chunk",
    morphologyRef: file,
    sourceRevision: "preview:compare",
    finalEnclosedModelRevisionId: null,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    elements: [{ id: "complete", zoneId: "z15", programLabel: "chunk", solidKind: "cluster", positions: mesh.positions, indices: mesh.indices, bounds }],
    zones: [],
    rooms: [{ roomId: "chunk", zoneIds: ["z15"] }],
    bounds,
    anchor: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
  };
}

function chainsOf(file: string) {
  const model = modelOf(file);
  return [4.01, 12.01, 24.01].map((offsetFt) => evaluateSlice(model, { scope: "whole-building", elementIds: [], roomId: null }, { type: "horizontal", offsetFt, rotationY: 0 }, false).counts.openChains);
}

function openingsOf(file: string) {
  const rows = JSON.parse(readFileSync(file, "utf8")) as { klass: string; rooms: string[] }[];
  const tally = { passage: 0, niche: 0, window: 0, closed: 0, unassigned: 0 };
  for (const row of rows) {
    if (row.klass === "passage" || row.klass === "niche" || row.klass === "window" || row.klass === "closed") tally[row.klass] += 1;
    if (row.rooms.includes("unassigned")) tally.unassigned += 1;
  }
  return tally;
}

const loads = stages.map((name) => {
  const file = join(root, "chunk-1-v4", name);
  const mesh = readObj(file);
  return {
    name,
    bytes: statSync(file).size,
    vertices: mesh.positions.length / 3,
    triangles: mesh.indices.length / 3,
    volume: Math.round(meshVolume(mesh)),
    nonempty: mesh.positions.length > 0 && mesh.indices.length > 0,
  };
});
const v3Volumes = ["stage-2-clusters.obj", "stage-3-smooth.obj", "stage-4-floor.obj", "stage-5-fit.obj", "stage-6-openings.obj", "stage-7-complete.obj", "stage-1-enclosure.obj"].map((name) => {
  const mesh = readObj(join(root, "chunk-1-v3", name));
  return { name, volume: Math.round(meshVolume(mesh)), triangles: mesh.indices.length / 3 };
});
const before = JSON.parse(readFileSync(join(root, "chunk-1-v4", "reused-hashes-before.json"), "utf8")) as { files: Record<string, string>; sourceStage3: string };
const after = JSON.parse(readFileSync(join(root, "chunk-1-v4", "reused-hashes-after.json"), "utf8")) as { files: Record<string, string>; sourceStage3: string; same: boolean; sourceUntouched: boolean };
const hashRows = Object.keys(before.files).map((name) => ({ name, before: before.files[name], after: after.files[name], identical: before.files[name] === after.files[name] }));
const v3Chains = chainsOf(join(root, "chunk-1-v3", "stage-7-complete.obj"));
const v4Chains = chainsOf(join(root, "chunk-1-v4", "stage-7-complete.obj"));
const report = {
  loads,
  v3Volumes,
  v3Openings: openingsOf(join(root, "chunk-1-v3", "openings.json")),
  v4Openings: openingsOf(join(root, "chunk-1-v4", "openings.json")),
  v3Chains,
  v4Chains,
  hashes: hashRows,
  hashGate: hashRows.every((row) => row.identical) && before.sourceStage3 === after.sourceStage3 && after.sourceUntouched,
  loadGate: loads.every((row) => row.nonempty),
  chainGate: v4Chains.every((count, index) => count <= v3Chains[index] + 3),
};
console.log(JSON.stringify(report, null, 2));
