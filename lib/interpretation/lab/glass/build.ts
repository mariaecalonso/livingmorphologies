import { readFileSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { clusterFootprints, clusterTouching } from "./clusters";
import { auditSolid, boundsOf, readObj, writeObj } from "./mesh";
import { readMassHeights } from "./mass-height";
import { floorOutline, resample, smoothLoop } from "./outline";
import { glassRunsFromOutline, selfCheckOutlineRuns, type TaggedPoint } from "./outline-runs";
import { occupiedAtMidHeight, sliceMeshMany } from "./section";
import { assertRayHitsPlane, buildRayIndex, rayUp } from "./rays";
import { writeGlassPlan } from "./plan";
import { frameCenterline, glassCenterlines, ribbonSolid, selfCheckRibbon, type GlassRun } from "./ribbon";

export type GlassReport = {
  mass: string;
  floor: string;
  skin: string;
  provisional: boolean;
  note: string;
  floorTopY: number;
  massMaxY: number;
  sampleSpacingFt: number;
  solidDistanceFt: number;
  minRunFt: number;
  thicknessFt: number;
  wallOverlapFt: number;
  outlineLoops: number;
  outlineFt: number;
  samples: number;
  solidSamples: number;
  runs: {
    id: number;
    lengthFt: number;
    closedRibbon: boolean;
    heightMinFt: number;
    heightMaxFt: number;
    heightMeanFt: number;
    skinRayMisses: number;
    openEdges: number;
    nonManifoldEdges: number;
    outward: boolean;
    signedVolume: number;
  }[];
  runCount: number;
  totalLengthFt: number;
  heightFt: { min: number; max: number; mean: number };
  skinRayMissRuns: number[];
  everyPieceClosed: boolean;
  openEdges: number;
  nonManifoldEdges: number;
  outward: boolean;
  fileSizeBytes: number;
  runtimeMs: number;
  planPng: string;
};

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

export function buildChunkGlass(options: {
  massFile: string;
  floorFile: string;
  skinFile: string;
  outFile: string;
  planFile: string;
  log?: (message: string) => void;
}): GlassReport {
  const started = Date.now();
  const log = options.log ?? (() => undefined);
  selfCheckRibbon();
  assertRayHitsPlane();
  log("reading meshes");
  const floor = readObj(options.floorFile);
  const mass = readObj(options.massFile);
  const skin = readObj(options.skinFile);
  const floorBounds = boundsOf(floor);
  const massBounds = boundsOf(mass);
  const floorTopY = floorBounds.maxY;
  const massMaxY = massBounds.maxY;
  log(`floor top ${floorTopY.toFixed(3)} ft, mass max ${massMaxY.toFixed(3)} ft`);
  const loops = floorOutline(floor, floorTopY).filter((loop) => loop.lengthFt >= 3 && loop.closed);
  if (loops.length === 0) throw new Error("The floor mesh has no closed plan outline at its top face.");
  log(`outline loops ${loops.length}, ${round(loops.reduce((sum, loop) => sum + loop.lengthFt, 0))} ft`);
  const heights: number[] = [];
  for (let y = floorTopY + 2; y <= massMaxY - 1; y += 2) heights.push(y);
  if (heights.length === 0) heights.push((floorTopY + massMaxY) / 2);
  log(`slicing mass at ${heights.length} heights`);
  const slices = sliceMeshMany(mass, heights, massBounds, 2);
  log("classifying outline");
  const samples: { x: number; z: number }[][] = [];
  const solid: boolean[][] = [];
  let sampleCount = 0;
  let solidSamples = 0;
  for (const loop of loops) {
    const rough = resample(loop.points, true, 1);
    const smooth = smoothLoop(rough, 8, 1.25, true);
    const even = resample(smooth, true, 1);
    const flags = even.map((point) => {
      const occupied = occupiedAtMidHeight(slices, point.x, point.z);
      sampleCount += 1;
      if (occupied) solidSamples += 1;
      if (sampleCount % 200 === 0) log(`  ${sampleCount} samples`);
      return occupied;
    });
    samples.push(even);
    solid.push(flags);
  }
  log(`${sampleCount} samples, ${solid.reduce((sum, flags) => sum + flags.filter(Boolean).length, 0)} solid`);
  log("casting skin");
  const rays = buildRayIndex(skin, 4);
  const runs: GlassRun[] = [];
  for (let loopIndex = 0; loopIndex < samples.length; loopIndex += 1) {
    const lines = glassCenterlines(samples[loopIndex], solid[loopIndex], true);
    for (const line of lines) {
      const framed = frameCenterline(line.points, line.closed);
      let misses = 0;
      const stations = framed.map((point) => {
        const hit = rayUp(rays, point.x, point.z, floorTopY);
        const skinMiss = hit === null;
        if (skinMiss) misses += 1;
        return { ...point, yb: floorTopY, yt: skinMiss ? massMaxY : hit, skinMiss };
      });
      const mesh = ribbonSolid(stations, line.closed);
      const checked = auditSolid(mesh.positions, mesh.indices);
      runs.push({
        id: runs.length + 1,
        lengthFt: line.lengthFt,
        closed: line.closed,
        stations,
        skinMisses: misses,
        audit: checked,
        mesh,
      });
    }
  }
  mkdirSync(path.dirname(options.outFile), { recursive: true });
  writeObj(options.outFile, runs.map((run) => ({ name: `glass-${String(run.id).padStart(2, "0")}`, positions: run.mesh.positions, indices: run.mesh.indices })));
  log("drawing plan");
  const planBounds = {
    minX: Math.min(floorBounds.minX, massBounds.minX),
    maxX: Math.max(floorBounds.maxX, massBounds.maxX),
    minY: massBounds.minY,
    maxY: massBounds.maxY,
    minZ: Math.min(floorBounds.minZ, massBounds.minZ),
    maxZ: Math.max(floorBounds.maxZ, massBounds.maxZ),
  };
  writeGlassPlan(options.planFile, mass, runs, planBounds);
  const fileSizeBytes = statSync(options.outFile).size;
  let lengthWeight = 0;
  let heightSum = 0;
  let heightMin = Infinity;
  let heightMax = -Infinity;
  const runRows = runs.map((run) => {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let weight = 0;
    const stations = run.stations;
    const span = run.closed ? stations.length : stations.length - 1;
    for (let i = 0; i < stations.length; i += 1) {
      const height = stations[i].yt - stations[i].yb;
      if (height < min) min = height;
      if (height > max) max = height;
    }
    for (let i = 0; i < span; i += 1) {
      const j = (i + 1) % stations.length;
      const w = Math.hypot(stations[j].x - stations[i].x, stations[j].z - stations[i].z);
      const h = ((stations[i].yt - stations[i].yb) + (stations[j].yt - stations[j].yb)) / 2;
      sum += h * w;
      weight += w;
    }
    const mean = weight ? sum / weight : 0;
    if (min < heightMin) heightMin = min;
    if (max > heightMax) heightMax = max;
    heightSum += sum;
    lengthWeight += weight;
    return {
      id: run.id,
      lengthFt: round(run.lengthFt),
      closedRibbon: run.closed,
      heightMinFt: round(min),
      heightMaxFt: round(max),
      heightMeanFt: round(mean),
      skinRayMisses: run.skinMisses,
      openEdges: run.audit.openEdges,
      nonManifoldEdges: run.audit.nonManifoldEdges,
      outward: run.audit.outward,
      signedVolume: round(run.audit.signedVolume),
    };
  });
  const openEdges = runRows.reduce((sum, run) => sum + run.openEdges, 0);
  const nonManifoldEdges = runRows.reduce((sum, run) => sum + run.nonManifoldEdges, 0);
  const report: GlassReport = {
    mass: options.massFile,
    floor: options.floorFile,
    skin: options.skinFile,
    provisional: true,
    note: "Glass on the current floor outline. The floor mesh is the older bubbly plate, so this result is provisional and the same script should be run again on the final meshes. A sample is solid only when the mass at that sample's mid-height is within 1 ft.",
    floorTopY,
    massMaxY: round(massMaxY),
    sampleSpacingFt: 1,
    solidDistanceFt: 1,
    minRunFt: 3,
    thicknessFt: 0.25,
    wallOverlapFt: 0.5,
    outlineLoops: loops.length,
    outlineFt: round(loops.reduce((sum, loop) => sum + loop.lengthFt, 0)),
    samples: sampleCount,
    solidSamples,
    runs: runRows,
    runCount: runs.length,
    totalLengthFt: round(runs.reduce((sum, run) => sum + run.lengthFt, 0)),
    heightFt: {
      min: runs.length ? round(heightMin) : 0,
      max: runs.length ? round(heightMax) : 0,
      mean: lengthWeight ? round(heightSum / lengthWeight) : 0,
    },
    skinRayMissRuns: runs.filter((run) => run.skinMisses > 0).map((run) => run.id),
    everyPieceClosed: runs.length > 0 && runs.every((run) => run.audit.closed),
    openEdges,
    nonManifoldEdges,
    outward: runs.length > 0 && runs.every((run) => run.audit.outward),
    fileSizeBytes,
    runtimeMs: Date.now() - started,
    planPng: options.planFile,
  };
  return report;
}

export type OutlineGlassRun = {
  id: number;
  lengthFt: number;
  heightMinFt: number;
  heightMaxFt: number;
  heightMeanFt: number;
  endpoints: {
    start: { x: number; z: number; cluster: string };
    end: { x: number; z: number; cluster: string };
  };
  closed: boolean;
  outward: boolean;
  openEdges: number;
  nonManifoldEdges: number;
  skinRayMisses: number;
};

export type OutlineGlassReport = {
  chunk: string;
  floorY: number;
  thicknessFt: number;
  wallOverlapFt: number;
  runCount: number;
  totalLengthFt: number;
  heightFt: { min: number; max: number; mean: number };
  everyPieceClosed: boolean;
  openEdges: number;
  nonManifoldEdges: number;
  outward: boolean;
  skinRayMisses: number;
  fileSizeBytes: number;
  runtimeMs: number;
  runs: OutlineGlassRun[];
};

const FLOOR_Y = 0;
const NEIGHBOUR_FT = 12;

function readTaggedLoops(file: string): TaggedPoint[][] {
  const body = JSON.parse(readFileSync(file, "utf8")) as { loops?: unknown };
  if (!Array.isArray(body.loops)) throw new Error("The floor outline has no loops.");
  return body.loops.map((loop, loopIndex) => {
    if (!Array.isArray(loop) || loop.length < 3) throw new Error(`Outline loop ${loopIndex + 1} is too short.`);
    return loop.map((point, pointIndex) => {
      const item = point as { x?: unknown; z?: unknown; tag?: unknown };
      if (typeof item.x !== "number" || typeof item.z !== "number" || (item.tag !== "wall" && item.tag !== "glass")) {
        throw new Error(`Outline loop ${loopIndex + 1} point ${pointIndex + 1} needs x, z, and a wall or glass tag.`);
      }
      return { x: item.x, z: item.z, tag: item.tag };
    });
  });
}

/** Glass from a tagged floor outline. Floor is y = 0. Each run is one closed solid. */
export function buildOutlinedGlass(options: {
  chunkId: string;
  outlineFile: string;
  massFile: string;
  skinFile: string;
  outFile: string;
  log?: (message: string) => void;
}): OutlineGlassReport {
  const started = Date.now();
  const log = options.log ?? (() => undefined);
  selfCheckRibbon();
  selfCheckOutlineRuns();
  assertRayHitsPlane();
  const runsIn = glassRunsFromOutline(readTaggedLoops(options.outlineFile));
  const taggedLength = runsIn.reduce((sum, run) => sum + run.lengthFt, 0);
  log(`${runsIn.length} glass runs, ${round(taggedLength)} ft on the outline`);
  log("reading mass heights");
  const masses = readMassHeights(options.massFile);
  log(`mass max ${masses.maxY.toFixed(2)} ft`);
  log("reading skin");
  const skin = readObj(options.skinFile);
  const rays = buildRayIndex(skin, 4);
  log("placing clusters");
  const footprints = clusterFootprints(options.chunkId, log);
  const built: GlassRun[] = [];
  const touches: { start: ReturnType<typeof clusterTouching>; end: ReturnType<typeof clusterTouching> }[] = [];
  for (const run of runsIn) {
    const framed = frameCenterline(run.points, run.closed);
    let misses = 0;
    const stations = framed.map((point) => {
      const hit = rayUp(rays, point.x, point.z, FLOOR_Y);
      const skinMiss = hit === null;
      if (skinMiss) misses += 1;
      const yt = skinMiss ? (masses.nearby(point.x, point.z, NEIGHBOUR_FT) ?? masses.maxY) : hit;
      return { ...point, yb: FLOOR_Y, yt: Math.max(FLOOR_Y + 0.05, yt), skinMiss };
    });
    const mesh = ribbonSolid(stations, run.closed);
    const checked = auditSolid(mesh.positions, mesh.indices);
    touches.push({
      start: clusterTouching(footprints, run.touchStart.x, run.touchStart.z),
      end: clusterTouching(footprints, run.touchEnd.x, run.touchEnd.z),
    });
    built.push({
      id: built.length + 1,
      lengthFt: run.lengthFt,
      closed: run.closed,
      stations,
      skinMisses: misses,
      audit: checked,
      mesh,
    });
  }
  mkdirSync(path.dirname(options.outFile), { recursive: true });
  writeObj(options.outFile, built.map((run) => ({
    name: `glass-${String(run.id).padStart(2, "0")}`,
    positions: run.mesh.positions,
    indices: run.mesh.indices,
  })));
  let lengthWeight = 0;
  let heightSum = 0;
  let heightMin = Infinity;
  let heightMax = -Infinity;
  const runRows: OutlineGlassRun[] = built.map((run, index) => {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let weight = 0;
    const stations = run.stations;
    const span = run.closed ? stations.length : Math.max(0, stations.length - 1);
    for (const station of stations) {
      const height = station.yt - station.yb;
      if (height < min) min = height;
      if (height > max) max = height;
    }
    for (let i = 0; i < span; i += 1) {
      const j = (i + 1) % stations.length;
      const w = Math.hypot(stations[j].x - stations[i].x, stations[j].z - stations[i].z);
      const h = ((stations[i].yt - stations[i].yb) + (stations[j].yt - stations[j].yb)) / 2;
      sum += h * w;
      weight += w;
    }
    if (min < heightMin) heightMin = min;
    if (max > heightMax) heightMax = max;
    heightSum += sum;
    lengthWeight += weight;
    const touch = touches[index];
    return {
      id: run.id,
      lengthFt: round(run.lengthFt),
      heightMinFt: round(min),
      heightMaxFt: round(max),
      heightMeanFt: round(weight ? sum / weight : 0),
      endpoints: {
        start: { x: round(runsIn[index].start.x), z: round(runsIn[index].start.z), cluster: touch.start.id },
        end: { x: round(runsIn[index].end.x), z: round(runsIn[index].end.z), cluster: touch.end.id },
      },
      closed: run.audit.closed,
      outward: run.audit.outward,
      openEdges: run.audit.openEdges,
      nonManifoldEdges: run.audit.nonManifoldEdges,
      skinRayMisses: run.skinMisses,
    };
  });
  const openEdges = runRows.reduce((sum, run) => sum + run.openEdges, 0);
  const nonManifoldEdges = runRows.reduce((sum, run) => sum + run.nonManifoldEdges, 0);
  return {
    chunk: options.chunkId,
    floorY: FLOOR_Y,
    thicknessFt: 0.25,
    wallOverlapFt: 0.3,
    runCount: built.length,
    totalLengthFt: round(built.reduce((sum, run) => sum + run.lengthFt, 0)),
    heightFt: {
      min: built.length ? round(heightMin) : 0,
      max: built.length ? round(heightMax) : 0,
      mean: lengthWeight ? round(heightSum / lengthWeight) : 0,
    },
    everyPieceClosed: built.length > 0 && built.every((run) => run.audit.closed),
    openEdges,
    nonManifoldEdges,
    outward: built.length > 0 && built.every((run) => run.audit.outward),
    skinRayMisses: built.reduce((sum, run) => sum + run.skinMisses, 0),
    fileSizeBytes: statSync(options.outFile).size,
    runtimeMs: Date.now() - started,
    runs: runRows,
  };
}
