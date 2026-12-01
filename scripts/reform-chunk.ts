import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { booleanUnion, isoMeshToBooleanMesh } from "@/lib/skill4/boolean-adapter";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { baselinePartsDir, groupComponents, loadRefinedMeshes } from "@/lib/interpretation/reformation/components";
import { capFaces, extractSurface, maxDistanceOutside, writeObj } from "@/lib/interpretation/reformation/extract";
import { baseBlendRadii, buildChunkFloor, buildUnionFloor, clipBelow, clustersUnderFloor, extendFieldDown, extrudeFloor, extrudeRings, filletJunction, floorFromOutline, floorOutsideVoid, floorRegions, floorRegionsFor, polynomialSmoothUnion, polynomialSmoothUnionVarying, slabField, wideGaps, type ChunkFloor, type FloorReport, type WallPlan } from "@/lib/interpretation/reformation/floor";
import { REFORM_DEFAULTS, readChunk, type ReformParameters } from "@/lib/interpretation/reformation/parameters";
import { assertDistanceTransform, blurField, gridFor, maskFromField, openField, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";
import { PLACEMENT_VOID_HUG_GAP_FT } from "@/lib/skill5/placement-network-void";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { designerZoningForNetwork } from "@/lib/skill5/designer-zoning";
import type { OccupancyGrid } from "@/lib/interpretation/reformation/volume";

const VOID_NOTE = "skipped: the stored void cache keeps voidMesh only. generateNetworkConstrainedVoid builds its occupancy grid in memory and does not write it, so the overflow was not measured and the result was not clipped.";

const PRIVATE_STAFF_PROTOTYPING = [
  "occ-z15--1",
  "occ-z15--3",
  "occ-z15--5",
  "occ-z15--1h",
  "occ-z43--i",
  "occ-z43--b",
];

function option(name: string) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value.`);
  return value;
}

function optionFeet(name: string) {
  const value = option(name);
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${name} must be a positive number of feet.`);
  return number;
}

function optionFeetAllowZero(name: string) {
  const value = option(name);
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error(`${name} must be zero or a positive number of feet.`);
  return number;
}

function chunkId() {
  const value = option("--chunk");
  if (!value) throw new Error("Pass --chunk public-lobby or --chunk private-staff-prototyping.");
  return value;
}

function applyOverrides(parameters: ReformParameters): ReformParameters {
  return {
    ...parameters,
    voxelSize: optionFeet("--voxelSize") ?? parameters.voxelSize,
    mergeGap: parameters.mergeGap,
    closeRadius: optionFeet("--closeRadius") ?? parameters.closeRadius,
    thickenRadius: optionFeet("--thickenRadius") ?? parameters.thickenRadius,
    smoothSigma: optionFeet("--smoothSigma") ?? parameters.smoothSigma,
    floorThickness: optionFeet("--floorThickness") ?? parameters.floorThickness,
    floorCloseRadius: optionFeet("--floorCloseRadius") ?? parameters.floorCloseRadius,
    junctionRadius: optionFeet("--junctionRadius") ?? parameters.junctionRadius,
    junctionScale: optionFeet("--junctionScale") ?? parameters.junctionScale,
    junctionMin: optionFeet("--junctionMin") ?? parameters.junctionMin,
    junctionMax: optionFeet("--junctionMax") ?? parameters.junctionMax,
    openRadius: optionFeetAllowZero("--openRadius") ?? parameters.openRadius,
    regularSigma: optionFeet("--regularSigma") ?? parameters.regularSigma,
    pocketMinDepth: optionFeet("--pocketMinDepth") ?? parameters.pocketMinDepth,
    pocketMinMouth: optionFeet("--pocketMinMouth") ?? parameters.pocketMinMouth,
    pocketMaxMouth: optionFeet("--pocketMaxMouth") ?? parameters.pocketMaxMouth,
    pocketMinHeight: optionFeet("--pocketMinHeight") ?? parameters.pocketMinHeight,
    pocketProtect: optionFeet("--pocketProtect") ?? parameters.pocketProtect,
    restoreWeight: optionFeetAllowZero("--restoreWeight") ?? parameters.restoreWeight,
    restoreRange: optionFeet("--restoreRange") ?? parameters.restoreRange,
    creaseAngle: optionFeet("--creaseAngle") ?? parameters.creaseAngle,
    creaseIterations: optionFeet("--creaseIterations") ?? parameters.creaseIterations,
    junctionProfile: optionProfile("--junctionProfile") ?? parameters.junctionProfile,
    floorOutline: option("--floorOutline") ?? parameters.floorOutline,
  };
}

function optionProfile(name: string) {
  const value = option(name);
  if (value === undefined) return undefined;
  if (value !== "cubic" && value !== "fillet") throw new Error(`${name} must be cubic or fillet.`);
  return value;
}

function floorOn() {
  return process.argv.includes("--floor")
    || process.argv.includes("--floorOutline")
    || process.argv.includes("--floorThickness")
    || process.argv.includes("--floorCloseRadius")
    || process.argv.includes("--junctionRadius");
}

function outputDirectory(chunk: string) {
  const label = option("--label");
  if (label !== undefined && !/^[A-Za-z0-9_-]+$/.test(label)) throw new Error("--label must be a plain folder name.");
  return path.join(process.cwd(), "data", "interpretation", "reformed", chunk, ...(label ? [label] : []));
}

function loadChunk(id: string) {
  const partitionFile = path.join(process.cwd(), "data", "interpretation", "building-partition.json");
  if (existsSync(partitionFile)) {
    const book = JSON.parse(readFileSync(partitionFile, "utf8")) as { chunks?: { id: string; occupancyIds: string[] }[] };
    if (id === "studio-block-uniform") {
      const joined = JSON.parse(readFileSync(path.join(process.cwd(), "data/interpretation/reformed/studio-block/S2g-fuse-interior-v3-joined/components.json"), "utf8")) as { components: { occupancyIds: string[] }[] };
      return { occupancyIds: [...new Set(joined.components.flatMap((component) => component.occupancyIds))], parameters: REFORM_DEFAULTS, parameterSource: "data/interpretation/chunk-recipe.json", floorShape: { mode: "union" as const, roomIds: [], cornerRadius: 0, minPieceArea: 0 } };
    }
    const listed = book.chunks?.find((chunk) => chunk.id === id);
    if (listed) {
      return { occupancyIds: listed.occupancyIds, parameters: REFORM_DEFAULTS, parameterSource: "data/interpretation/chunk-recipe.json", floorShape: { mode: "union" as const, roomIds: [], cornerRadius: 0, minPieceArea: 0 } };
    }
  }
  if (id === "private-staff-prototyping") {
    return { occupancyIds: PRIVATE_STAFF_PROTOTYPING, parameters: REFORM_DEFAULTS, parameterSource: "defaults", floorShape: { mode: "trim" as const, roomIds: [], cornerRadius: 0, minPieceArea: 0 } };
  }
  return readChunk(id);
}

function seconds(start: number) {
  return (performance.now() - start) / 1000;
}

function dropFloorSpikes(field: Float32Array, grid: OccupancyGrid) {
  const { nx, ny, nz, voxel, originY } = grid;
  const wall = new Uint8Array(nx * nz);
  const low = new Uint8Array(nx * nz);
  const top = new Float32Array(nx * nz);
  const bottom = new Float32Array(nx * nz);
  bottom.fill(Infinity);
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const column = x + nx * z;
      for (let y = 0; y < ny; y += 1) {
        if (field[x + nx * (y + ny * z)] <= 0) continue;
        const worldY = originY + (y + 0.5) * voxel;
        top[column] = Math.max(top[column], worldY);
        bottom[column] = Math.min(bottom[column], worldY);
        if (worldY >= 3) wall[column] = 1;
      }
      if (top[column] > 0 && top[column] < 3) low[column] = 1;
    }
  }
  const seen = new Uint8Array(nx * nz);
  let removed = 0;
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const start = x + nx * z;
      if (!low[start] || wall[start] || seen[start]) continue;
      const stack = [start];
      const piece: number[] = [];
      let attached = false;
      let maxY = -Infinity;
      let minY = Infinity;
      seen[start] = 1;
      while (stack.length) {
        const index = stack.pop()!;
        piece.push(index);
        maxY = Math.max(maxY, top[index]);
        minY = Math.min(minY, bottom[index]);
        const ix = index % nx;
        const iz = (index - ix) / nx;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx0 = ix + dx;
          const nz0 = iz + dz;
          if (nx0 < 0 || nz0 < 0 || nx0 >= nx || nz0 >= nz) continue;
          const next = nx0 + nx * nz0;
          if (wall[next]) attached = true;
          if (!low[next] || seen[next]) continue;
          seen[next] = 1;
          stack.push(next);
        }
      }
      const area = piece.length * voxel * voxel;
      if (attached || area >= 4 || maxY - minY >= 3) continue;
      for (const index of piece) {
        const ix = index % nx;
        const iz = (index - ix) / nx;
        for (let y = 0; y < ny; y += 1) {
          const worldY = originY + (y + 0.5) * voxel;
          if (worldY >= 3) continue;
          const cell = ix + nx * (y + ny * iz);
          if (field[cell] > 0) {
            field[cell] = -voxel;
            removed += 1;
          }
        }
      }
    }
  }
  return removed;
}

function box(component: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }) {
  const n = (value: number) => value.toFixed(2);
  return `(${n(component.minX)}, ${n(component.minY)}, ${n(component.minZ)}) to (${n(component.maxX)}, ${n(component.maxY)}, ${n(component.maxZ)})`;
}

function boundsOf(positions: Float32Array) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function componentRecord(
  number: number,
  component: { ids: string[]; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number },
  filename: string,
  faces: number,
  parameters: ReformParameters,
  meshBounds: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | null,
) {
  return {
    number,
    occupancyIds: component.ids,
    file: filename,
    bounds: meshBounds ?? {
      minX: component.minX,
      minY: component.minY,
      minZ: component.minZ,
      maxX: component.maxX,
      maxY: component.maxY,
      maxZ: component.maxZ,
    },
    faces,
    parameters,
    voxelSize: parameters.voxelSize,
  };
}

async function main() {
  const id = chunkId();
  const noCrossRoom = process.argv.includes("--noCrossRoom");
  const useFloor = floorOn();
  assertDistanceTransform();
  const chunk = loadChunk(id);
  const parameters = applyOverrides(chunk.parameters);
  const only = option("--only");
  const junctionReach = parameters.junctionScale > 0 ? parameters.junctionMax : parameters.junctionRadius;
  const pad = Math.max(
    parameters.closeRadius + parameters.thickenRadius + 3 * parameters.smoothSigma,
    useFloor ? parameters.floorThickness + junctionReach + 3 * parameters.smoothSigma : 0,
  );
  let peak = process.memoryUsage().rss;
  const note = () => {
    peak = Math.max(peak, process.memoryUsage().rss);
  };
  console.log(`chunk ${id}`);
  console.log(`baseline ${path.relative(process.cwd(), baselinePartsDir())}`);
  console.log(`parameters from ${chunk.parameterSource}: voxel ${parameters.voxelSize} ft, merge ${parameters.mergeGap} ft, close ${parameters.closeRadius} ft, thicken ${parameters.thickenRadius} ft, smooth ${parameters.smoothSigma} ft`);
  if (useFloor) console.log(parameters.junctionScale > 0
    ? `floor ${parameters.floorThickness} ft, outline ${parameters.floorOutline || "generated"}, ${parameters.junctionProfile} ${parameters.junctionScale}× thickness, ${parameters.junctionMin}–${parameters.junctionMax} ft`
    : `floor ${parameters.floorThickness} ft, floor close ${parameters.floorCloseRadius} ft, junction ${parameters.junctionRadius} ft`);
  if (noCrossRoom) console.log("no cross-room merge");
  console.log(`clusters ${chunk.occupancyIds.join(", ")}`);
  const meshes = loadRefinedMeshes(chunk.occupancyIds);
  note();
  const components = groupComponents(meshes, parameters.mergeGap, noCrossRoom);
  console.log(`components ${components.length}`);
  for (const [index, component] of components.entries()) {
    console.log(`component ${index + 1}: ${component.ids.join(", ")}`);
    console.log(`  box ${box(component)}  faces ${component.faces}`);
  }
  const selected = components.filter((_, index) => {
    if (!only) return true;
    return String(index + 1).padStart(2, "0") === only.padStart(2, "0");
  });
  if (only && selected.length === 0) throw new Error(`No component matches --only ${only}.`);
  const outDir = outputDirectory(id);
  mkdirSync(outDir, { recursive: true });
  console.log(`output ${outDir}`);
  console.log(`fluidVoidMesh push-off ${PLACEMENT_VOID_HUG_GAP_FT} ft (PLACEMENT_VOID_HUG_GAP_FT, the leaveGap in repelFromSolids)`);
  const catalog: ReturnType<typeof componentRecord>[] = [];
  const rows: string[] = [];
  const summary: {
    floor: (FloorReport & { covered?: string[]; uncovered?: string[]; outlineTolerance?: number; outlineArea?: number; pieces?: number; voidOutsideArea?: number; voidOutsideMax?: number }) | null;
    gaps: { width: number; x: number; z: number; area: number }[];
    floorFile: string;
    floorFaces: number;
    floorManifold: string;
    floorSec: number;
    chunkFile: string;
    chunkFaces: number;
    chunkRawFaces: number;
    chunkManifold: string;
    unionSec: number;
  } = {
    floor: null,
    gaps: [],
    floorFile: "",
    floorFaces: 0,
    floorManifold: "",
    floorSec: 0,
    chunkFile: "",
    chunkFaces: 0,
    chunkRawFaces: 0,
    chunkManifold: "",
    unionSec: 0,
  };
  const writeCatalog = () => {
    const file = path.join(outDir, "components.json");
    let components = catalog;
    if ((only || process.argv.includes("--resume")) && existsSync(file)) {
      const prior = JSON.parse(readFileSync(file, "utf8")) as { components?: { number: number }[] };
      const kept = (prior.components ?? []).filter((item) => !catalog.some((row) => row.number === item.number));
      components = [...kept, ...catalog].sort((a, b) => a.number - b.number);
    }
    writeFileSync(file, `${JSON.stringify({ chunk: id, ...summary, components }, null, 2)}\n`);
  };
  const jobs: { index: number; label: string; component: (typeof components)[number]; grid: ReturnType<typeof gridFor> | null; rasterSec: number; occupied: number }[] = [];
  for (const [index, component] of components.entries()) {
    const label = String(index + 1).padStart(2, "0");
    if (!selected.some((item) => item === component)) continue;
    if (useFloor && parameters.floorOutline) {
      jobs.push({ index, label, component, grid: null, rasterSec: 0, occupied: 0 });
      continue;
    }
    const source = useFloor ? { ...component, minY: Math.min(component.minY, -parameters.floorThickness) } : component;
    const grid = gridFor(source, parameters.voxelSize, pad);
    const cells = grid.nx * grid.ny * grid.nz;
    console.log(`component ${label} grid ${grid.nx} x ${grid.ny} x ${grid.nz} (${cells.toLocaleString()} cells)`);
    if (cells > 80_000_000) throw new Error(`Component ${label} needs ${cells.toLocaleString()} cells. Stopped before allocating it.`);
    const started = performance.now();
    rasterizeSolids(grid, component.meshes);
    const rasterSec = seconds(started);
    let occupied = 0;
    for (let cell = 0; cell < grid.cells.length; cell += 1) occupied += grid.cells[cell];
    if (occupied === 0) throw new Error(`Component ${label} rasterized to an empty grid.`);
    console.log(`  raster ${rasterSec.toFixed(1)} s, occupied ${occupied.toLocaleString()}, odd columns ${grid.oddColumns}`);
    note();
    jobs.push({ index, label, component, grid, rasterSec, occupied });
  }
  let chunkFloor: ChunkFloor | null = null;
  let floorMesh: IsoMesh | null = null;
  let floorStatus = "";
  let floorFaces = 0;
  let floorSec = 0;
  const wallPlans: WallPlan[] = [];
  const compareJunction = optionFeet("--compareJunction");
  const blendRadii: number[] = [];
  if (useFloor && parameters.floorOutline) {
    const started = performance.now();
    const outlinePath = path.join(process.cwd(), "data", "interpretation", "reformed", "building", `floor-${parameters.floorOutline}-outline.json`);
    const outline = JSON.parse(readFileSync(outlinePath, "utf8")) as { rings: [number, number][][] };
    const factory = (await import("manifold-3d")).default;
    const wasm = await factory();
    wasm.setup();
    const shape = new wasm.CrossSection(outline.rings, "Positive");
    const parts = shape.decompose();
    const kept: [number, number][][] = [];
    const zones = designerZoningForNetwork(selectedClusterAssembly()?.selectedNetworkId ?? "");
    for (const part of parts) {
      const polygons = part.toPolygons() as [number, number][][];
      const area = part.area();
      const low: string[] = [];
      const inside: string[] = [];
      for (const mesh of meshes) {
        let minY = Infinity;
        let plan = false;
        let lowVertex = false;
        for (let vertex = 0; vertex < mesh.positions.length; vertex += 3) {
          const y = mesh.positions[vertex + 1];
          if (y < minY) minY = y;
          if (!insideRings(polygons, mesh.positions[vertex], mesh.positions[vertex + 2])) continue;
          plan = true;
          if (y <= 1.5) lowVertex = true;
        }
        if (!plan) continue;
        inside.push(`${mesh.id} minY ${minY.toFixed(2)}`);
        if (lowVertex && minY < 1.5) low.push(mesh.id);
      }
      part.delete();
      if (area < 1000 && low.length === 0) {
        const centroid = ringCentroid(polygons[0] ?? []);
        const named = zones.filter((zone) => insideRing(zone.points, centroid.x, centroid.z)).map((zone) => `${zone.name} (${zone.id})`);
        console.log(`dropped floor piece ${area.toFixed(1)} sf at (${centroid.x.toFixed(1)}, ${centroid.z.toFixed(1)}), zones ${named.join(", ") || "none"}, clusters inside ${inside.join(", ") || "none"}`);
        summary.droppedFloor = { area, centroid, zones: named, clusters: inside };
        continue;
      }
      kept.push(...polygons);
    }
    shape.delete();
    chunkFloor = floorFromOutline(kept, parameters.voxelSize);
    const plate = await extrudeRings(kept, parameters.floorThickness);
    const checked = await isoMeshToBooleanMesh(plate.mesh);
    checked.mesh?.release();
    floorSec = seconds(started);
    floorStatus = checked.status === "ready" ? "manifold" : checked.status;
    floorFaces = plate.faces;
    summary.floorSec = floorSec;
    summary.floorFaces = floorFaces;
    summary.floorManifold = floorStatus;
    summary.floor = { outline: parameters.floorOutline, pieces: plate.pieces, area: plate.area };
    console.log(`floor ${parameters.floorOutline} ${plate.pieces} piece${plate.pieces === 1 ? "" : "s"}, area ${plate.area.toFixed(1)} sf, ${floorStatus}, ${floorFaces.toLocaleString()} faces, ${floorSec.toFixed(1)} s`);
    const coverage = clustersUnderFloor(meshes, plate.rings);
    console.log(`floor under ${coverage.on.join(", ") || "none"}`);
    console.log(`no floor under ${coverage.off.join(", ") || "none"}`);
    if (plate.faces > 0 && floorStatus === "manifold") {
      floorMesh = plate.mesh;
      summary.floorFile = "floor.obj";
      await writeObj(path.join(outDir, "floor.obj"), plate.mesh);
    }
    writeCatalog();
    note();
  } else if (useFloor) {
    const started = performance.now();
    const regions = chunk.floorShape.roomIds.length ? floorRegionsFor(chunk.floorShape.roomIds) : floorRegions(id);
    chunkFloor = chunk.floorShape.mode === "union"
      ? buildUnionFloor(jobs.map((job) => job.grid), regions.zones, parameters.floorCloseRadius, regions.zoneIds)
      : buildChunkFloor(jobs.map((job) => job.grid), parameters.floorCloseRadius, regions.zones, regions.courts, regions.zoneIds, regions.courtIds);
    const report = chunkFloor.report;
    summary.floor = report;
    console.log(`footprint ${report.footprintArea.toFixed(1)} sf over ${regions.zoneIds.join(", ")}`);
    console.log(`extension max ${report.extensionMax.toFixed(2)} ft, area ${report.extensionArea.toFixed(1)} sf`);
    console.log(`courtyard removed ${report.courtyardRemoved.toFixed(1)} sf (${regions.courtIds.join(", ") || "none"})`);
    console.log(`zone trim removed ${report.zoneTrimRemoved.toFixed(1)} sf`);
    const plate = await extrudeFloor(chunkFloor, parameters.floorThickness, 0.25, {
      cornerRadius: chunk.floorShape.cornerRadius,
      minPieceArea: chunk.floorShape.minPieceArea,
    });
    const checked = await isoMeshToBooleanMesh(plate.mesh);
    checked.mesh?.release();
    floorSec = seconds(started);
    floorStatus = checked.status === "ready" ? "manifold" : checked.status;
    floorFaces = plate.faces;
    summary.floorSec = floorSec;
    summary.floorFaces = floorFaces;
    summary.floorManifold = floorStatus;
    console.log(`floor outline tolerance ${plate.tolerance.toFixed(2)} ft, corner ${chunk.floorShape.cornerRadius.toFixed(2)} ft, ${plate.pieces} piece${plate.pieces === 1 ? "" : "s"}, area ${plate.area.toFixed(1)} sf, ${floorStatus}, ${floorFaces.toLocaleString()} faces, ${floorSec.toFixed(1)} s`);
    const coverage = clustersUnderFloor(meshes, plate.rings);
    console.log(`floor under ${coverage.on.join(", ") || "none"}`);
    console.log(`no floor under ${coverage.off.join(", ") || "none"}`);
    const outside = floorOutsideVoid(plate.rings, parameters.voxelSize);
    console.log(`void section y = 1 ft, ${outside.chains} chains, from ${outside.file}`);
    console.log(`floor outside void ${outside.outsideArea.toFixed(1)} sf, maximum ${outside.outsideMax.toFixed(2)} ft`);
    summary.floor = { ...report, covered: coverage.on, uncovered: coverage.off, outlineTolerance: plate.tolerance, outlineArea: plate.area, pieces: plate.pieces, voidOutsideArea: outside.outsideArea, voidOutsideMax: outside.outsideMax };
    if (plate.faces > 0 && floorStatus === "manifold") {
      floorMesh = plate.mesh;
      summary.floorFile = "floor.obj";
      await writeObj(path.join(outDir, "floor.obj"), plate.mesh);
    }
    writeCatalog();
    note();
  }
  const walls: IsoMesh[] = [];
  for (const job of jobs) {
    let { label, component, grid, rasterSec } = job;
    if (process.argv.includes("--resume") && existsSync(path.join(outDir, `component-${label}.obj`))) {
      console.log(`component ${label} already written, kept`);
      continue;
    }
    if (!grid) {
      const source = { ...component, minY: Math.min(component.minY, -parameters.floorThickness) };
      grid = gridFor(source, parameters.voxelSize, pad);
      const cells = grid.nx * grid.ny * grid.nz;
      console.log(`component ${label} grid ${grid.nx} x ${grid.ny} x ${grid.nz} (${cells.toLocaleString()} cells)`);
      if (cells > 80_000_000) throw new Error(`Component ${label} needs ${cells.toLocaleString()} cells. Stopped before allocating it.`);
      const started = performance.now();
      rasterizeSolids(grid, component.meshes);
      rasterSec = seconds(started);
      let occupied = 0;
      for (let cell = 0; cell < grid.cells.length; cell += 1) occupied += grid.cells[cell];
      if (occupied === 0) throw new Error(`Component ${label} rasterized to an empty grid.`);
      console.log(`  raster ${rasterSec.toFixed(1)} s, occupied ${occupied.toLocaleString()}, odd columns ${grid.oddColumns}`);
      note();
    }
    try {
    const index = job.index;
    if (process.argv.includes("--underhang")) {
      const started = performance.now();
      fillUnderhangs(grid, component.meshes, label, true, chunkFloor, meshes);
      console.log(`  underhang ${seconds(started).toFixed(1)} s`);
      note();
    }
    console.log(`component ${label} field`);
    const step = (name: string, start: number) => console.log(`  ${name} ${seconds(start).toFixed(1)} s`);
    let clock = performance.now();
    const occupancyField = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
    let field = occupancyField;
    const distanceSec = seconds(clock);
    step("distance", clock);
    note();
    clock = performance.now();
    let mask = maskFromField(field, -parameters.closeRadius);
    field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
    mask = maskFromField(field, parameters.closeRadius);
    field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
    const closeSec = seconds(clock);
    step("close", clock);
    note();
    clock = performance.now();
    mask = maskFromField(field, -parameters.thickenRadius);
    field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
    if (parameters.openRadius > 0) field = openField(field, grid.nx, grid.ny, grid.nz, grid.voxel, parameters.openRadius);
    const thickenSec = seconds(clock);
    step("thicken", clock);
    note();
    const planCells = new Uint8Array(grid.nx * grid.nz);
    for (let z = 0; z < grid.nz; z += 1) {
      for (let x = 0; x < grid.nx; x += 1) {
        for (let y = 0; y < grid.ny; y += 1) {
          if (field[x + grid.nx * (y + grid.ny * z)] >= -parameters.smoothSigma) {
            planCells[x + grid.nx * z] = 1;
            break;
          }
        }
      }
    }
    wallPlans.push({ label, originX: grid.originX, originZ: grid.originZ, voxel: grid.voxel, nx: grid.nx, nz: grid.nz, cells: planCells });
    let joinSec = 0;
    if (compareJunction !== undefined && jobs[0]?.label === label && chunkFloor) {
      const copy = field.slice();
      const alternate = slabField(grid, chunkFloor, parameters.floorThickness);
      polynomialSmoothUnion(copy, alternate, compareJunction);
      clipBelow(copy, grid, -parameters.floorThickness);
      blurField(copy, grid.nx, grid.ny, grid.nz, grid.voxel, parameters.smoothSigma);
      const variant = await extractSurface({
        values: copy,
        originX: grid.originX,
        originY: grid.originY,
        originZ: grid.originZ,
        voxel: grid.voxel,
        nx: grid.nx,
        ny: grid.ny,
        nz: grid.nz,
      });
      const variantDir = path.join(outDir, "J1");
      mkdirSync(variantDir, { recursive: true });
      if (variant.faces > 0 && variant.status === "manifold") await writeObj(path.join(variantDir, `component-${label}.obj`), variant.mesh);
      console.log(`J1 component ${label} junction ${compareJunction.toFixed(2)} ft, ${variant.status}, ${variant.faces.toLocaleString()} faces`);
    }
    if (useFloor && chunkFloor) {
      clock = performance.now();
      if (parameters.junctionProfile === "fillet") {
        extendFieldDown(field, grid, 0.5);
        const slab = slabField(grid, chunkFloor, parameters.floorThickness);
        const caps = filletJunction(field, slab, grid, parameters.junctionScale, parameters.junctionMin, parameters.junctionMax);
        console.log(`fillet caps ${caps.capMin} at min, ${caps.capMax} at max, of ${caps.baseColumns} base columns`);
      } else if (parameters.junctionScale > 0) {
        extendFieldDown(field, grid, 0.5);
        const blend = baseBlendRadii(field, grid, parameters.junctionScale, parameters.junctionMin, parameters.junctionMax);
        for (const radius of blend.used) blendRadii.push(radius);
        const slab = slabField(grid, chunkFloor, parameters.floorThickness);
        polynomialSmoothUnionVarying(field, slab, blend.radii);
      } else {
        const slab = slabField(grid, chunkFloor, parameters.floorThickness);
        polynomialSmoothUnion(field, slab, parameters.junctionRadius);
      }
      clipBelow(field, grid, -parameters.floorThickness);
      const spikes = dropFloorSpikes(field, grid);
      if (spikes > 0) console.log(`  floor spikes removed ${spikes} cells`);
      joinSec = seconds(clock);
      step("junction", clock);
      note();
    }
    clock = performance.now();
    blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, parameters.regularSigma);
    const smoothSec = seconds(clock);
    step("smooth", clock);
    note();
    clock = performance.now();
    const fieldSample = {
      values: field,
      originX: grid.originX,
      originY: grid.originY,
      originZ: grid.originZ,
      voxel: grid.voxel,
      nx: grid.nx,
      ny: grid.ny,
      nz: grid.nz,
    };
    const extracted = parameters.junctionScale > 0 && chunkFloor
      ? await extractBand(component, fieldSample, chunkFloor, parameters, blendRadii)
      : await extractSurface(fieldSample);
    const extractSec = seconds(clock);
    note();
    const outsideFt = maxDistanceOutside({
      values: occupancyField,
      originX: grid.originX,
      originY: grid.originY,
      originZ: grid.originZ,
      voxel: grid.voxel,
      nx: grid.nx,
      ny: grid.ny,
      nz: grid.nz,
    }, extracted.mesh.positions);
    const filename = `component-${label}.obj`;
    const file = path.join(outDir, filename);
    const written = extracted.faces > 0 && extracted.status === "manifold";
    if (written) {
      await writeObj(file, extracted.mesh);
      walls.push(extracted.mesh);
      if (compareJunction !== undefined && jobs[0]?.label === label) {
        const variantDir = path.join(outDir, "J2");
        mkdirSync(variantDir, { recursive: true });
        await writeObj(path.join(variantDir, filename), extracted.mesh);
        console.log(`J2 component ${label} junction ${parameters.junctionRadius.toFixed(2)} ft, ${extracted.faces.toLocaleString()} faces`);
      }
    }
    const meshBounds = extracted.mesh.positions.length > 0 ? boundsOf(extracted.mesh.positions) : null;
    catalog.push(componentRecord(index + 1, component, written ? filename : "", extracted.faces, parameters, meshBounds));
    writeCatalog();
    const row = {
      component: label,
      clusters: component.ids.length,
      inputFaces: component.faces,
      grid: `${grid.nx}x${grid.ny}x${grid.nz}`,
      rasterSec: rasterSec.toFixed(1),
      distanceSec: distanceSec.toFixed(1),
      closeSec: closeSec.toFixed(1),
      thickenSec: thickenSec.toFixed(1),
      smoothSec: smoothSec.toFixed(1),
      junctionSec: joinSec.toFixed(1),
      extractSec: extractSec.toFixed(1),
      rawFaces: extracted.rawFaces,
      outputFaces: extracted.faces,
      outsideOccupancyFt: outsideFt.toFixed(2),
      bounds: meshBounds ?? box(component),
      manifold: extracted.simplified ? `${extracted.status}, simplified` : extracted.status,
      voidOverflow: "not measured",
      file: extracted.status === "manifold" && extracted.faces > 0 ? file : "",
    };
    rows.push(JSON.stringify(row));
    console.log(JSON.stringify(row));
    occupancyField.fill(0);
    field = new Float32Array(0);
    mask = new Uint8Array(0);
    grid.cells = new Uint8Array(0);
    note();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`component ${label} failed: ${message}`);
      rows.push(JSON.stringify({ component: label, manifold: "failed", error: message }));
      if (grid) grid.cells = new Uint8Array(0);
      note();
    }
  }
  if (blendRadii.length > 0) {
    const sorted = blendRadii.slice().sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    summary.blend = { min: sorted[0], median, max: sorted[sorted.length - 1], columns: sorted.length };
    console.log(`blend radius min ${sorted[0].toFixed(2)} ft, median ${median.toFixed(2)} ft, max ${sorted[sorted.length - 1].toFixed(2)} ft, ${sorted.length} columns`);
  }
  if (chunkFloor && wallPlans.length > 0) {
    const gaps = wideGaps(chunkFloor, wallPlans, 12);
    summary.gaps = gaps;
    console.log(gaps.length === 0 ? "no gap over 12 ft inside the block" : `gaps over 12 ft: ${gaps.length}`);
    for (const gap of gaps) console.log(`  ${gap.width.toFixed(1)} ft at (${gap.x.toFixed(1)}, ${gap.z.toFixed(1)}), open ${gap.area.toFixed(0)} sf`);
  }
  if (useFloor && floorMesh && walls.length > 0 && !only) {
    const started = performance.now();
    let combined = floorMesh;
    for (const wall of walls) {
      const joined = await booleanUnion(combined, wall);
      if (!joined.mesh) throw new Error(`Chunk union failed: ${joined.reason}`);
      combined = joined.mesh;
    }
    const rawFaces = combined.triangles;
    const capped = capFaces(combined, 600_000, parameters.voxelSize);
    const checked = await isoMeshToBooleanMesh(capped.mesh);
    checked.mesh?.release();
    const status = checked.status === "ready" ? "manifold" : checked.status;
    summary.unionSec = seconds(started);
    summary.chunkRawFaces = rawFaces;
    summary.chunkFaces = capped.mesh.triangles;
    summary.chunkManifold = capped.simplified ? `${status}, simplified` : status;
    if (capped.mesh.triangles > 0 && status === "manifold") {
      summary.chunkFile = "chunk.obj";
      await writeObj(path.join(outDir, "chunk.obj"), capped.mesh);
    }
    writeCatalog();
    note();
    console.log(`chunk ${summary.chunkManifold}, ${summary.chunkFaces.toLocaleString()} faces from ${rawFaces.toLocaleString()}, ${summary.unionSec.toFixed(1)} s`);
  }
  console.log("void " + VOID_NOTE);
  console.log(`peak memory ${(peak / (1024 * 1024)).toFixed(0)} MB rss`);
  console.log(rows.join("\n"));
  if (rows.some((row) => row.includes("\"manifold\":\"failed\""))) process.exitCode = 1;
}

type PlanMesh = { id: string; positions: Float32Array; indices: Uint32Array; minY: number; minX: number; minZ: number; maxX: number; maxZ: number };

/** Coarse decision reused by the fine band so the circulation test is not recomputed on a half-band. */
let strictPlan: { originX: number; originZ: number; voxel: number; nx: number; nz: number; fill: Uint8Array; open: Uint8Array } | null = null;

const walkState = { mark: new Int32Array(0), steps: new Uint16Array(0), stamp: 1 };

function floorCell(floor: ChunkFloor, wx: number, wz: number) {
  const fx = Math.floor((wx - floor.originX) / floor.voxel);
  const fz = Math.floor((wz - floor.originZ) / floor.voxel);
  if (fx < 0 || fz < 0 || fx >= floor.nx || fz >= floor.nz) return -1;
  return fx + floor.nx * fz;
}

function stampMeshFootprint(blocked: Uint8Array, floor: ChunkFloor, mesh: PlanMesh) {
  const { positions, indices } = mesh;
  const { originX, originZ, voxel, nx, nz } = floor;
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const ia = indices[triangle] * 3;
    const ib = indices[triangle + 1] * 3;
    const ic = indices[triangle + 2] * 3;
    const ay = positions[ia + 1];
    const by = positions[ib + 1];
    const cy = positions[ic + 1];
    if (Math.max(ay, by, cy) < 0.5 || Math.min(ay, by, cy) > 7) continue;
    const ax = positions[ia];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cz = positions[ic + 2];
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / voxel));
    const x1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / voxel));
    const z0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / voxel));
    const z1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / voxel));
    if (x1 < x0 || z1 < z0) continue;
    for (let z = z0; z <= z1; z += 1) {
      const wz = originZ + (z + 0.5) * voxel;
      for (let x = x0; x <= x1; x += 1) {
        const wx = originX + (x + 0.5) * voxel;
        const w0 = (bx - wx) * (cz - wz) - (cx - wx) * (bz - wz);
        const w1 = (cx - wx) * (az - wz) - (ax - wx) * (cz - wz);
        const w2 = (ax - wx) * (bz - wz) - (bx - wx) * (az - wz);
        if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) blocked[x + nx * z] = 1;
      }
    }
  }
}

function walkableFloor(floor: ChunkFloor, grid: OccupancyGrid, own: Set<string>, meshes: PlanMesh[]) {
  const blocked = new Uint8Array(floor.nx * floor.nz);
  const { nx, ny, nz, voxel, originX, originY, originZ, cells } = grid;
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      for (let y = 0; y < ny; y += 1) {
        const world = originY + (y + 0.5) * voxel;
        if (world < 0.5) continue;
        if (world >= 7) break;
        if (!cells[x + nx * (y + ny * z)]) continue;
        const id = floorCell(floor, originX + (x + 0.5) * voxel, originZ + (z + 0.5) * voxel);
        if (id >= 0) blocked[id] = 1;
        break;
      }
    }
  }
  for (const mesh of meshes) {
    if (own.has(mesh.id)) continue;
    stampMeshFootprint(blocked, floor, mesh);
  }
  const walkable = new Uint8Array(floor.mask.length);
  let openCells = 0;
  for (let index = 0; index < walkable.length; index += 1) {
    if (!floor.mask[index] || blocked[index]) continue;
    walkable[index] = 1;
    openCells += 1;
  }
  console.log(`  walkable floor ${floor.nx} x ${floor.nz}, open cells ${openCells.toLocaleString()}`);
  return walkable;
}

function memberRun(columns: number[], nx: number, voxel: number, dx: number, dz: number) {
  const set = new Set(columns);
  const step = voxel * Math.hypot(dx, dz);
  let best = 0;
  for (const column of columns) {
    let dist = step;
    for (const sign of [-1, 1]) {
      let x = column % nx;
      let z = Math.floor(column / nx);
      for (;;) {
        x += dx * sign;
        z += dz * sign;
        if (!set.has(x + nx * z)) break;
        dist += step;
      }
    }
    best = Math.max(best, dist);
  }
  return best;
}

function mouth(x: number, z: number, dx: number, dz: number, member: Uint8Array, kind: Uint8Array, grid: OccupancyGrid, floor: ChunkFloor, walkable: Uint8Array) {
  const { nx, nz, voxel, originX, originZ } = grid;
  let cx = x;
  let cz = z;
  for (let guard = 0; guard < 600; guard += 1) {
    cx += dx;
    cz += dz;
    const wx = originX + (cx + 0.5) * voxel;
    const wz = originZ + (cz + 0.5) * voxel;
    const id = floorCell(floor, wx, wz);
    if (cx < 0 || cz < 0 || cx >= nx || cz >= nz) return id >= 0 && walkable[id] ? id : -1;
    const column = cx + nx * cz;
    if (member[column]) continue;
    if (kind[column] === 0 && id >= 0 && walkable[id]) return id;
    return -1;
  }
  return -1;
}

function shortest(sources: number[], targets: number[], floor: ChunkFloor, walkable: Uint8Array, opening: Uint8Array, allowOpening: boolean) {
  if (walkState.mark.length !== walkable.length) {
    walkState.mark = new Int32Array(walkable.length);
    walkState.steps = new Uint16Array(walkable.length);
    walkState.stamp = 1;
  }
  walkState.stamp += 1;
  if (walkState.stamp >= 0x7fffffff) {
    walkState.mark.fill(0);
    walkState.stamp = 1;
  }
  const stamp = walkState.stamp;
  const mark = walkState.mark;
  const steps = walkState.steps;
  const target = new Set(targets);
  for (const id of sources) if (target.has(id)) return 0;
  const passable = (id: number) => (opening[id] ? allowOpening : walkable[id] === 1);
  const queue = new Int32Array(walkable.length);
  let head = 0;
  let tail = 0;
  for (const id of sources) {
    if (id < 0 || mark[id] === stamp || !passable(id)) continue;
    mark[id] = stamp;
    steps[id] = 0;
    queue[tail] = id;
    tail += 1;
  }
  const nx = floor.nx;
  const nz = floor.nz;
  while (head < tail) {
    const id = queue[head];
    head += 1;
    if (target.has(id)) return steps[id] * floor.voxel;
    const x = id % nx;
    const z = Math.floor(id / nx);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx0 = x + dx;
      const nz0 = z + dz;
      if (nx0 < 0 || nz0 < 0 || nx0 >= nx || nz0 >= nz) continue;
      const next = nx0 + nx * nz0;
      if (mark[next] === stamp || !passable(next)) continue;
      mark[next] = stamp;
      steps[next] = steps[id] + 1;
      queue[tail] = next;
      tail += 1;
    }
  }
  return Infinity;
}

function pathGain(region: { columns: number[] }, axis: [number, number], grid: OccupancyGrid, floor: ChunkFloor, walkable: Uint8Array, kind: Uint8Array) {
  const { nx, voxel, originX, originZ } = grid;
  const [dx, dz] = axis;
  const member = new Uint8Array(kind.length);
  const opening = new Uint8Array(walkable.length);
  const front: number[] = [];
  const back: number[] = [];
  let sx = 0;
  let sz = 0;
  for (const column of region.columns) {
    member[column] = 1;
    const x = column % nx;
    const z = Math.floor(column / nx);
    sx += originX + (x + 0.5) * voxel;
    sz += originZ + (z + 0.5) * voxel;
  }
  for (const column of region.columns) {
    const x = column % nx;
    const z = Math.floor(column / nx);
    const onFloor = floorCell(floor, originX + (x + 0.5) * voxel, originZ + (z + 0.5) * voxel);
    if (onFloor >= 0) opening[onFloor] = 1;
    const ahead = mouth(x, z, dx, dz, member, kind, grid, floor, walkable);
    const behind = mouth(x, z, -dx, -dz, member, kind, grid, floor, walkable);
    if (ahead >= 0) front.push(ahead);
    if (behind >= 0) back.push(behind);
  }
  const x = sx / region.columns.length;
  const z = sz / region.columns.length;
  if (!front.length || !back.length) return { gain: 0, unbounded: false, x, z };
  const through = shortest(front, back, floor, walkable, opening, true);
  if (!Number.isFinite(through)) return { gain: 0, unbounded: false, x, z };
  const around = shortest(front, back, floor, walkable, opening, false);
  if (!Number.isFinite(around)) return { gain: through, unbounded: true, x, z };
  return { gain: around - through, unbounded: false, x, z };
}

function stampShortFills(grid: OccupancyGrid, fill: Uint8Array, height: Float32Array, limit: number) {
  const { nx, ny, nz, voxel, originY, cells } = grid;
  let added = 0;
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const column = x + nx * z;
      if (!fill[column] || !(height[column] > 0) || height[column] >= limit) continue;
      const top = height[column];
      for (let y = 0; y < ny; y += 1) {
        const world = originY + (y + 0.5) * voxel;
        if (world < 0 || world >= top) continue;
        const index = x + nx * (y + ny * z);
        if (!cells[index]) added += 1;
        cells[index] = 1;
      }
    }
  }
  return added;
}

function applyStoredUnderhang(grid: OccupancyGrid, plan: NonNullable<typeof strictPlan>) {
  const { nx, ny, nz, voxel, originX, originY, originZ, cells } = grid;
  const columns = nx * nz;
  const fill = new Uint8Array(columns);
  const height = new Float32Array(columns);
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const column = x + nx * z;
      let bottom = Infinity;
      for (let y = 0; y < ny; y += 1) {
        if (!cells[x + nx * (y + ny * z)]) continue;
        const world = originY + (y + 0.5) * voxel;
        if (world < 0) continue;
        bottom = originY + y * voxel;
        break;
      }
      if (!Number.isFinite(bottom) || bottom <= 0) continue;
      height[column] = bottom;
      const fx = Math.floor((originX + (x + 0.5) * voxel - plan.originX) / plan.voxel);
      const fz = Math.floor((originZ + (z + 0.5) * voxel - plan.originZ) / plan.voxel);
      const inside = fx >= 0 && fz >= 0 && fx < plan.nx && fz < plan.nz;
      const index = inside ? fx + plan.nx * fz : -1;
      if (index >= 0 && plan.open[index]) continue;
      if ((index >= 0 && plan.fill[index]) || bottom < 3) fill[column] = 1;
    }
  }
  const fillField = new Float32Array(cells.length);
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const column = x + nx * z;
      if (!fill[column]) continue;
      const top = height[column];
      for (let y = 0; y < ny; y += 1) {
        const world = originY + (y + 0.5) * voxel;
        if (world < 0 || world >= top) continue;
        fillField[x + nx * (y + ny * z)] = 1;
      }
    }
  }
  blurField(fillField, nx, ny, nz, voxel, 1.5);
  let united = 0;
  for (let index = 0; index < fillField.length; index += 1) {
    if (fillField[index] < 0.5) continue;
    if (!cells[index]) united += 1;
    cells[index] = 1;
  }
  united += stampShortFills(grid, fill, height, 3);
  console.log(`  underhang fine band reapplied, ${united.toLocaleString()} new cells`);
}

function fillUnderhangs(grid: OccupancyGrid, meshes: PlanMesh[], label: string, record: boolean, floor: ChunkFloor | null, allMeshes: PlanMesh[]) {
  const strict = process.argv.includes("--strictDoors");
  if (strict && !record) {
    if (!strictPlan) throw new Error("The fine band has no coarse under-hang plan.");
    applyStoredUnderhang(grid, strictPlan);
    return;
  }
  const { nx, ny, nz, voxel, originX, originY, originZ, cells } = grid;
  const columns = nx * nz;
  const kind = new Uint8Array(columns);
  const height = new Float32Array(columns);
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const column = x + nx * z;
      let bottom = Infinity;
      for (let y = 0; y < ny; y += 1) {
        if (!cells[x + nx * (y + ny * z)]) continue;
        const world = originY + (y + 0.5) * voxel;
        if (world < 0) continue;
        bottom = originY + y * voxel;
        break;
      }
      if (!Number.isFinite(bottom)) continue;
      // A strict rebuild treats any air under the solid as a gap. Half a voxel was previously read as contact.
      if (bottom <= (strict ? 0 : 0.5)) kind[column] = 1;
      else {
        kind[column] = 2;
        height[column] = bottom;
      }
    }
  }
  const stepOf = (dx: number, dz: number) => voxel * Math.hypot(dx, dz);
  const walk = (x: number, z: number, dx: number, dz: number) => {
    let cx = x;
    let cz = z;
    let dist = 0;
    const step = stepOf(dx, dz);
    for (let guard = 0; guard < 600; guard += 1) {
      cx += dx;
      cz += dz;
      dist += step;
      if (cx < 0 || cz < 0 || cx >= nx || cz >= nz) return { dist, exit: "open" as const };
      const next = kind[cx + nx * cz];
      if (next === 2) continue;
      return { dist, exit: next === 0 ? "open" as const : "wall" as const };
    }
    return { dist, exit: "wall" as const };
  };
  const run = (x: number, z: number, dx: number, dz: number) => {
    let dist = stepOf(dx, dz);
    for (const sign of [-1, 1]) {
      let cx = x;
      let cz = z;
      for (;;) {
        cx += dx * sign;
        cz += dz * sign;
        if (cx < 0 || cz < 0 || cx >= nx || cz >= nz || kind[cx + nx * cz] !== 2) break;
        dist += stepOf(dx, dz);
      }
    }
    return dist;
  };
  const passage = (x: number, z: number, h: number) => {
    if (h < 7) return { width: 0, axis: 0 };
    const axes: [number, number, number, number][] = [
      [1, 0, 0, 1],
      [0, 1, 1, 0],
      [1, 1, 1, -1],
      [1, -1, 1, 1],
    ];
    const spanMin = strict ? 4 : 3;
    let width = 0;
    let axis = 0;
    for (let index = 0; index < axes.length; index += 1) {
      const [dx, dz, px, pz] = axes[index];
      const forward = walk(x, z, dx, dz);
      const back = walk(x, z, -dx, -dz);
      if (forward.exit !== "open" || back.exit !== "open") continue;
      if (forward.dist > 6 || back.dist > 6) continue;
      const span = run(x, z, px, pz);
      if (span < spanMin) continue;
      if (width === 0 || span > width) {
        width = span;
        axis = index;
      }
    }
    return { width, axis };
  };
  const open = new Uint8Array(columns);
  const fill = new Uint8Array(columns);
  const gainOf = new Float32Array(columns);
  const spanOf = new Float32Array(columns);
  let openColumns = 0;
  let fillColumns = 0;
  const axes: [number, number][] = [[1, 0], [0, 1], [1, 1], [1, -1]];
  if (process.argv.includes("--naturalArches")) {
    for (let column = 0; column < columns; column += 1) {
      if (kind[column] !== 2) continue;
      const x = column % nx;
      const z = Math.floor(column / nx);
      const span = Math.min(run(x, z, 1, 0), run(x, z, 0, 1));
      if (height[column] >= 7 && span >= 4) {
        open[column] = 1;
        openColumns += 1;
      } else {
        fill[column] = 1;
        fillColumns += 1;
      }
    }
  } else if (!strict) {
    for (let column = 0; column < columns; column += 1) {
      if (kind[column] !== 2) continue;
      const x = column % nx;
      const z = Math.floor(column / nx);
      const h = height[column];
      const found = passage(x, z, h);
      const narrow = Math.min(run(x, z, 1, 0), run(x, z, 0, 1));
      const highArch = h > 12 && narrow >= 3;
      if (found.width > 0 || highArch) {
        open[column] = 1;
        openColumns += 1;
      } else {
        fill[column] = 1;
        fillColumns += 1;
      }
    }
  } else {
    if (!floor) throw new Error("A strict door rebuild needs the F5a floor.");
    const own = new Set(meshes.map((mesh) => mesh.id));
    const walkable = walkableFloor(floor, grid, own, allMeshes);
    const candidate = new Uint8Array(columns);
    const axisOf = new Uint8Array(columns);
    for (let column = 0; column < columns; column += 1) {
      if (kind[column] !== 2) continue;
      const found = passage(column % nx, Math.floor(column / nx), height[column]);
      if (found.width <= 0) continue;
      candidate[column] = 1;
      axisOf[column] = found.axis;
      spanOf[column] = found.width;
    }
    const seenRegion = new Uint8Array(columns);
    const regions: { columns: number[]; axis: number; width: number; minH: number }[] = [];
    for (let column = 0; column < columns; column += 1) {
      if (!candidate[column] || seenRegion[column]) continue;
      const stack = [column];
      const member = [column];
      seenRegion[column] = 1;
      const votes = [0, 0, 0, 0];
      let minH = Infinity;
      while (stack.length) {
        const current = stack.pop()!;
        votes[axisOf[current]] += 1;
        minH = Math.min(minH, height[current]);
        const x = current % nx;
        const z = Math.floor(current / nx);
        for (let dz = -1; dz <= 1; dz += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dz === 0) continue;
            const nx0 = x + dx;
            const nz0 = z + dz;
            if (nx0 < 0 || nz0 < 0 || nx0 >= nx || nz0 >= nz) continue;
            const next = nx0 + nx * nz0;
            if (!candidate[next] || seenRegion[next]) continue;
            seenRegion[next] = 1;
            stack.push(next);
            member.push(next);
          }
        }
      }
      let axis = 0;
      for (let index = 1; index < votes.length; index += 1) if (votes[index] > votes[axis]) axis = index;
      const perp: [number, number][] = [[0, 1], [1, 0], [1, -1], [1, 1]];
      const [px, pz] = perp[axis];
      regions.push({ columns: member, axis, width: memberRun(member, nx, voxel, px, pz), minH });
    }
    const scored = regions.map((region) => ({ ...region, ...pathGain(region, axes[region.axis], grid, floor, walkable, kind) }));
    const qualifying = scored.filter((region) => region.width >= 4 && (region.unbounded || region.gain >= 15));
    qualifying.sort((a, b) => (a.unbounded === b.unbounded ? b.gain - a.gain : a.unbounded ? -1 : 1));
    const keptRegions = qualifying.slice(0, 6);
    const keptColumns = new Set(keptRegions.flatMap((region) => region.columns));
    const released = qualifying.slice(6).map((region) => ({
      component: label,
      qualified: qualifying.length,
      kept: keptRegions.length,
      x: region.x,
      z: region.z,
      clearHeight: region.minH,
      width: region.width,
      pathLengthGain: region.unbounded ? null : region.gain,
    }));
    if (qualifying.length > 6) console.log(`  circulation qualified ${qualifying.length}, kept 6`);
    else console.log(`  circulation qualified ${qualifying.length}, kept ${keptRegions.length}`);
    mergeRecords(path.join(outputDirectory(chunkId()), "openings.json"), "capped", released, label);
    for (const region of keptRegions) {
      const gain = region.unbounded ? -1 : region.gain;
      for (const column of region.columns) {
        open[column] = 1;
        gainOf[column] = gain;
        spanOf[column] = region.width;
      }
      console.log(`  opening (${region.x.toFixed(1)}, ${region.z.toFixed(1)}) h ${region.minH.toFixed(1)} span ${region.width.toFixed(1)} columns ${region.columns.length} gain ${region.unbounded ? "unbounded" : region.gain.toFixed(1)}`);
    }
    for (let column = 0; column < columns; column += 1) {
      if (kind[column] !== 2) continue;
      if (keptColumns.has(column)) openColumns += 1;
      else {
        fill[column] = 1;
        fillColumns += 1;
      }
    }
  }
  const seen = new Uint8Array(columns);
  const drop: number[] = [];
  for (let column = 0; column < columns; column += 1) {
    if (!fill[column] || seen[column]) continue;
    const stack = [column];
    const member = [column];
    seen[column] = 1;
    while (stack.length) {
      const current = stack.pop()!;
      const x = current % nx;
      const z = Math.floor(current / nx);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx0 = x + dx;
        const nz0 = z + dz;
        if (nx0 < 0 || nz0 < 0 || nx0 >= nx || nz0 >= nz) continue;
        const next = nx0 + nx * nz0;
        if (!fill[next] || seen[next]) continue;
        seen[next] = 1;
        stack.push(next);
        member.push(next);
      }
    }
    if (member.length * voxel * voxel < 4 && !process.argv.includes("--naturalArches")) {
      let minH = Infinity;
      for (const current of member) minH = Math.min(minH, height[current]);
      // Gaps under 7 ft stay, including the 0.75 ft and 5.25 ft cuts. Taller slivers under 4 sq ft still drop.
      if (!(strict && minH < 7)) drop.push(...member);
    }
  }
  for (const column of drop) fill[column] = 0;
  const fillField = new Float32Array(cells.length);
  let fillVoxels = 0;
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const column = x + nx * z;
      if (!fill[column]) continue;
      const top = height[column];
      for (let y = 0; y < ny; y += 1) {
        const world = originY + (y + 0.5) * voxel;
        if (world < 0 || world >= top) continue;
        fillField[x + nx * (y + ny * z)] = 1;
        fillVoxels += 1;
      }
    }
  }
  blurField(fillField, nx, ny, nz, voxel, 1.5);
  let united = 0;
  for (let index = 0; index < fillField.length; index += 1) {
    if (fillField[index] < 0.5) continue;
    if (!cells[index]) united += 1;
    cells[index] = 1;
  }
  if (strict) united += stampShortFills(grid, fill, height, 3);
  console.log(`  underhang open ${openColumns.toLocaleString()} columns, fill ${fillColumns.toLocaleString()} columns, ${drop.length.toLocaleString()} dropped under 4 sf, blur union ${united.toLocaleString()} new cells`);
  if (strict) {
    strictPlan = { originX, originZ, voxel, nx, nz, fill, open };
  }
  if (!record) return;
  const openings = componentsOf(open, height, grid, label, "opening", strict ? gainOf : undefined, strict ? spanOf : undefined);
  const fills = componentsOf(fill, height, grid, label, "fill");
  const raised = meshes.filter((mesh) => mesh.minY > 4).map((mesh) => {
    let kept = 0;
    let filled = 0;
    const x0 = Math.max(0, Math.floor((mesh.minX - originX) / voxel));
    const x1 = Math.min(nx - 1, Math.floor((mesh.maxX - originX) / voxel));
    const z0 = Math.max(0, Math.floor((mesh.minZ - originZ) / voxel));
    const z1 = Math.min(nz - 1, Math.floor((mesh.maxZ - originZ) / voxel));
    for (let z = z0; z <= z1; z += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const column = x + nx * z;
        if (kind[column] !== 2 || height[column] < mesh.minY - 1 || height[column] > mesh.minY + 4) continue;
        if (open[column]) kept += 1;
        if (fill[column]) filled += 1;
      }
    }
    const outcome = !strict
      ? mesh.minY > 12
        ? kept && !filled ? "left open, high arch" : filled && !kept ? "filled, footprint narrower than 3 ft" : kept ? "high arch kept, narrow parts filled" : "no under-hang in this component"
        : filled && !kept ? "filled, not a passage" : kept && !filled ? "kept open, passage" : kept ? "part passage, part filled" : "no under-hang in this component"
      : mesh.minY > 12
        ? kept && !filled ? "left open, circulation" : filled && !kept ? "filled, failed the circulation test" : kept ? "circulation kept, other parts filled" : "no under-hang in this component"
        : filled && !kept ? "filled, not a circulation opening" : kept && !filled ? "kept open, circulation" : kept ? "part circulation, part filled" : "no under-hang in this component";
    return { component: label, cluster: mesh.id, minY: mesh.minY, openColumns: kept, filledColumns: filled, outcome };
  }).filter((item) => item.openColumns + item.filledColumns > 0);
  for (const item of raised) console.log(`  raised ${item.cluster} y ${item.minY.toFixed(1)}: ${item.outcome} (open ${item.openColumns}, filled ${item.filledColumns})`);
  mergeRecords(path.join(outputDirectory(chunkId()), "openings.json"), "openings", openings, label);
  mergeRecords(path.join(outputDirectory(chunkId()), "fills.json"), "fills", fills, label);
  mergeRecords(path.join(outputDirectory(chunkId()), "fills.json"), "raised", raised, label);
}

function componentsOf(mask: Uint8Array, height: Float32Array, grid: OccupancyGrid, label: string, mode: "opening" | "fill", gainOf?: Float32Array, spanOf?: Float32Array) {
  const { nx, nz, voxel, originX, originZ } = grid;
  const seen = new Uint8Array(mask.length);
  const records: { component: string; x: number; z: number; clearHeight?: number; width?: number; volume?: number; pathLengthGain?: number | null }[] = [];
  for (let column = 0; column < mask.length; column += 1) {
    if (!mask[column] || seen[column]) continue;
    const stack = [column];
    const member = [column];
    seen[column] = 1;
    while (stack.length) {
      const current = stack.pop()!;
      const x = current % nx;
      const z = Math.floor(current / nx);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx0 = x + dx;
        const nz0 = z + dz;
        if (nx0 < 0 || nz0 < 0 || nx0 >= nx || nz0 >= nz) continue;
        const next = nx0 + nx * nz0;
        if (!mask[next] || seen[next]) continue;
        seen[next] = 1;
        stack.push(next);
        member.push(next);
      }
    }
    let sx = 0;
    let sz = 0;
    let minH = Infinity;
    let volume = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const current of member) {
      const x = current % nx;
      const z = Math.floor(current / nx);
      sx += originX + (x + 0.5) * voxel;
      sz += originZ + (z + 0.5) * voxel;
      minH = Math.min(minH, height[current]);
      volume += height[current] * voxel * voxel;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    let width = Math.min((maxX - minX + 1) * voxel, (maxZ - minZ + 1) * voxel);
    if (spanOf) {
      width = Infinity;
      for (const current of member) if (spanOf[current] > 0) width = Math.min(width, spanOf[current]);
      if (!Number.isFinite(width)) width = 0;
    }
    const point = { component: label, x: sx / member.length, z: sz / member.length };
    if (mode === "opening") {
      const stored = gainOf ? gainOf[member[0]] : 0;
      records.push({ ...point, clearHeight: minH, width, ...(gainOf ? { pathLengthGain: stored < 0 ? null : stored } : {}) });
    } else records.push({ ...point, volume });
  }
  return records;
}

function mergeRecords(file: string, key: "openings" | "fills" | "raised" | "capped", records: { component: string }[], label: string) {
  const body = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Record<string, { component: string }[]> : {};
  const prior = (body[key] ?? []).filter((item) => item.component !== label);
  body[key] = [...prior, ...records];
  writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
}

function bandCount(bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, voxel: number, pad: number, minY: number, maxY: number) {
  const originX = Math.floor((bounds.minX - pad) / voxel) * voxel;
  const originZ = Math.floor((bounds.minZ - pad) / voxel) * voxel;
  const originY = Math.floor(minY / voxel) * voxel;
  const nx = Math.max(1, Math.ceil((bounds.maxX + pad - originX) / voxel));
  const nz = Math.max(1, Math.ceil((bounds.maxZ + pad - originZ) / voxel));
  const ny = Math.max(1, Math.ceil((maxY - originY) / voxel));
  return nx * ny * nz;
}

function bandGrid(bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, voxel: number, pad: number, minY: number, maxY: number): OccupancyGrid {
  const originX = Math.floor((bounds.minX - pad) / voxel) * voxel;
  const originZ = Math.floor((bounds.minZ - pad) / voxel) * voxel;
  const originY = Math.floor(minY / voxel) * voxel;
  const nx = Math.max(1, Math.ceil((bounds.maxX + pad - originX) / voxel));
  const nz = Math.max(1, Math.ceil((bounds.maxZ + pad - originZ) / voxel));
  const ny = Math.max(1, Math.ceil((maxY - originY) / voxel));
  return { originX, originY, originZ, voxel, nx, ny, nz, cells: new Uint8Array(nx * ny * nz), oddColumns: 0 };
}

function sampleField(field: { values: Float32Array; originX: number; originY: number; originZ: number; voxel: number; nx: number; ny: number; nz: number }, x: number, y: number, z: number) {
  const ix = Math.min(field.nx - 1, Math.max(0, Math.round((x - field.originX) / field.voxel - 0.5)));
  const iy = Math.min(field.ny - 1, Math.max(0, Math.round((y - field.originY) / field.voxel - 0.5)));
  const iz = Math.min(field.nz - 1, Math.max(0, Math.round((z - field.originZ) / field.voxel - 0.5)));
  return field.values[ix + field.nx * (iy + field.ny * iz)];
}

async function extractBand(
  component: { meshes: Parameters<typeof rasterizeSolids>[1]; minX: number; maxX: number; minZ: number; maxZ: number },
  coarse: { values: Float32Array; originX: number; originY: number; originZ: number; voxel: number; nx: number; ny: number; nz: number },
  floor: ChunkFloor,
  parameters: ReformParameters,
  radii: number[],
) {
  const bandTop = parameters.junctionProfile === "fillet" ? 6 + parameters.junctionMax + 2 : 6;
  const cells = bandCount(component, 0.25, parameters.junctionMax, -2, bandTop);
  const split = process.argv.includes("--splitBand") && cells > 36_000_000;
  if (cells > 36_000_000 && !split) {
    console.log(`fine band skipped, ${(cells / 1e6).toFixed(1)} M cells`);
    return extractSurface(coarse);
  }
  const pieces = split ? splitUntil(component, 0.25, parameters.junctionMax, -2, bandTop) : [component];
  if (split) console.log(`fine band split in ${pieces.length} along the longer axis, ${(cells / 1e6).toFixed(1)} M cells whole`);
  let fineMesh: IsoMesh | null = null;
  let fineRaw = 0;
  let fineSimplified = false;
  for (const bounds of pieces) {
    const part = await extractFineBand(bounds, coarse, floor, parameters, radii);
    if (!part) return extractSurface(coarse);
    fineRaw += part.rawFaces;
    fineSimplified = fineSimplified || part.simplified;
    if (!fineMesh) fineMesh = part.mesh;
    else {
      const joined = await booleanUnion(fineMesh, part.mesh);
      if (joined.status !== "ready" || !joined.mesh) {
        console.log(`half union ${joined.status}, using the 0.5 ft mesh`);
        return extractSurface(coarse);
      }
      fineMesh = joined.mesh;
    }
  }
  if (!fineMesh) return extractSurface(coarse);
  const upper = await extractSurface(coarse, 150_000, { minY: 5.5 });
  const joined = await booleanUnion(fineMesh, upper.mesh);
  if (joined.status !== "ready" || !joined.mesh) {
    console.log(`band union ${joined.status}, using the 0.5 ft mesh`);
    return extractSurface(coarse);
  }
  const capped = capFaces(joined.mesh, 150_000, coarse.voxel);
  const checked = await isoMeshToBooleanMesh(capped.mesh);
  checked.mesh?.release();
  return {
    mesh: capped.mesh,
    status: checked.status === "ready" ? "manifold" : checked.status,
    faces: capped.mesh.triangles,
    rawFaces: fineRaw + upper.rawFaces,
    simplified: capped.simplified || fineSimplified || upper.simplified,
  };
}

function splitUntil(
  component: { minX: number; maxX: number; minZ: number; maxZ: number },
  voxel: number,
  pad: number,
  minY: number,
  maxY: number,
  depth = 0,
): { minX: number; maxX: number; minZ: number; maxZ: number }[] {
  if (depth >= 3 || bandCount(component, voxel, pad, minY, maxY) <= 24_000_000) return [component];
  return splitBandBounds(component, voxel, pad, minY, maxY).flatMap((part) => splitUntil(part, voxel, pad, minY, maxY, depth + 1));
}

function splitBandBounds(
  component: { minX: number; maxX: number; minZ: number; maxZ: number },
  voxel: number,
  pad: number,
  minY: number,
  maxY: number,
) {
  const probe = bandGrid(component, voxel, pad, minY, maxY);
  const overlap = 6;
  if (probe.nx >= probe.nz) {
    const mid = (component.minX + component.maxX) / 2;
    return [
      { ...component, maxX: mid + overlap },
      { ...component, minX: mid - overlap },
    ];
  }
  const mid = (component.minZ + component.maxZ) / 2;
  return [
    { ...component, maxZ: mid + overlap },
    { ...component, minZ: mid - overlap },
  ];
}

async function extractFineBand(
  component: { meshes: Parameters<typeof rasterizeSolids>[1]; minX: number; maxX: number; minZ: number; maxZ: number },
  coarse: { values: Float32Array; originX: number; originY: number; originZ: number; voxel: number; nx: number; ny: number; nz: number },
  floor: ChunkFloor,
  parameters: ReformParameters,
  radii: number[],
) {
  const bandTop = parameters.junctionProfile === "fillet" ? 6 + parameters.junctionMax + 2 : 6;
  try {
  const grid = bandGrid(component, 0.25, parameters.junctionMax, -2, bandTop);
  console.log(`fine band ${grid.nx}x${grid.ny}x${grid.nz}`);
  rasterizeSolids(grid, component.meshes);
  if (process.argv.includes("--underhang")) fillUnderhangs(grid, component.meshes, "", false, null, []);
  let field = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
  let mask = maskFromField(field, -parameters.closeRadius);
  field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
  mask = maskFromField(field, parameters.closeRadius);
  field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
  mask = maskFromField(field, -parameters.thickenRadius);
  field = signedDistance(mask, grid.nx, grid.ny, grid.nz, grid.voxel);
  if (parameters.openRadius > 0) field = openField(field, grid.nx, grid.ny, grid.nz, grid.voxel, parameters.openRadius);
  extendFieldDown(field, grid, 0.5);
  const slab = slabField(grid, floor, parameters.floorThickness);
  if (parameters.junctionProfile === "fillet") {
    filletJunction(field, slab, grid, parameters.junctionScale, parameters.junctionMin, parameters.junctionMax);
  } else {
    const blend = baseBlendRadii(field, grid, parameters.junctionScale, parameters.junctionMin, parameters.junctionMax);
    for (const radius of blend.used) radii.push(radius);
    polynomialSmoothUnionVarying(field, slab, blend.radii);
  }
  clipBelow(field, grid, -parameters.floorThickness);
  const spikes = dropFloorSpikes(field, grid);
  if (spikes > 0) console.log(`  fine floor spikes removed ${spikes} cells`);
  blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, parameters.regularSigma);
  for (let z = 0; z < grid.nz; z += 1) {
    for (let y = 0; y < grid.ny; y += 1) {
      const worldY = grid.originY + (y + 0.5) * grid.voxel;
      if (worldY < 5) continue;
      const weight = Math.min(1, (worldY - 5) / 1);
      for (let x = 0; x < grid.nx; x += 1) {
        const index = x + grid.nx * (y + grid.ny * z);
        const worldX = grid.originX + (x + 0.5) * grid.voxel;
        const worldZ = grid.originZ + (z + 0.5) * grid.voxel;
        field[index] = field[index] * (1 - weight) + sampleField(coarse, worldX, worldY, worldZ) * weight;
      }
    }
  }
  const fine = await extractSurface({
    values: field,
    originX: grid.originX,
    originY: grid.originY,
    originZ: grid.originZ,
    voxel: grid.voxel,
    nx: grid.nx,
    ny: grid.ny,
    nz: grid.nz,
  });
  field = new Float32Array(0);
  grid.cells = new Uint8Array(0);
  if (fine.status !== "manifold" || fine.faces === 0) {
    console.log(`fine band ${fine.status}`);
    return null;
  }
  return { mesh: fine.mesh, rawFaces: fine.rawFaces, simplified: fine.simplified };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`fine band failed: ${message}`);
    return null;
  }
}

function insideRings(rings: readonly (readonly [number, number][])[], x: number, z: number) {
  let hits = 0;
  for (const ring of rings) if (insideRing(ring.map(([px, pz]) => ({ x: px, z: pz })), x, z)) hits += 1;
  return hits % 2 === 1;
}

function insideRing(points: readonly { x: number; z: number }[], x: number, z: number) {
  let inside = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const a = points[index];
    const b = points[previous];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function ringCentroid(ring: readonly [number, number][]) {
  let x = 0;
  let z = 0;
  for (const point of ring) {
    x += point[0];
    z += point[1];
  }
  const count = Math.max(1, ring.length);
  return { x: x / count, z: z / count };
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
