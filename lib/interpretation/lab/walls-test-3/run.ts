import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadBoundary } from "../load-boundary";
import { blit, groundGrid, lookCamera, renderView, writePng } from "../walls-test-2/draw";
import { renderShaded } from "./shade";
import { findFeatures, openChains, voxelize, writeObj, CELL, cellId, type Grid } from "../walls-test-2/field";
import { loadPosedCluster, mergeMeshes, type Mesh } from "../walls-test-2/load-clusters";
import { featureShift, openingsOf, thicknessStats, within2 } from "../walls-test-2/measure";
import { buildSdf, calibrate, smoothField } from "./field-smooth";
import {
  bumpCount,
  leanFaces,
  leanStats,
  meanEdge,
  meshVolume,
  readObj,
  reliefRms,
  restoreVolume,
  safeDecimate,
  speckleStats,
  upwardOnly,
} from "./smooth";

const root = join(process.cwd(), "data", "interpretation", "lab", "walls-test-3");
const l1root = join(process.cwd(), "data", "interpretation", "lab", "walls-test-2");
const panelW = 360;
const panelH = 260;
const gap = 12;
const tests = [
  { name: "occ-z17--26", ids: ["occ-z17--26"] },
  { name: "occ-z15--3", ids: ["occ-z15--3"] },
  { name: "occ-z16--1u+occ-z16--21", ids: ["occ-z16--1u", "occ-z16--21"] },
];
const levels = ["original", "L1", "S3", "S6", "S10", "S6L"] as const;

const GLYPH: Record<string, string[]> = {
  A: ["01110", "10001", "11111", "10001", "10001", "10001", "10001"],
  G: ["01111", "10000", "10111", "10001", "10001", "10001", "01110"],
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  R: ["11110", "10001", "11110", "10100", "10010", "10001", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "3": ["11110", "00001", "01110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

function label(rgb: Buffer, width: number, text: string, x: number, y: number) {
  let cursor = x;
  for (const char of text) {
    const rows = GLYPH[char] ?? GLYPH[" "];
    for (let gy = 0; gy < rows.length; gy += 1) for (let gx = 0; gx < 5; gx += 1) {
      if (rows[gy][gx] !== "1") continue;
      for (let sy = 0; sy < 2; sy += 1) for (let sx = 0; sx < 2; sx += 1) {
        const px = cursor + gx * 2 + sx;
        const py = y + gy * 2 + sy;
        if (px < 0 || py < 0 || px >= width) continue;
        const o = (py * width + px) * 3;
        if (o < 0 || o + 2 >= rgb.length) continue;
        rgb[o] = 231; rgb[o + 1] = 226; rgb[o + 2] = 216;
      }
    }
    cursor += 12;
  }
}

function log(message: string) {
  process.stdout.write(`${message}\n`);
}

function bounds(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    minX = Math.min(minX, mesh.positions[i]); minY = Math.min(minY, mesh.positions[i + 1]); minZ = Math.min(minZ, mesh.positions[i + 2]);
    maxX = Math.max(maxX, mesh.positions[i]); maxY = Math.max(maxY, mesh.positions[i + 1]); maxZ = Math.max(maxZ, mesh.positions[i + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function cameras(mesh: Mesh) {
  const b = bounds(mesh);
  const center: [number, number, number] = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2];
  const radius = Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ) * 0.5;
  const spanX = b.maxX - b.minX, spanZ = b.maxZ - b.minZ;
  const dir = [0.72, 0.42, 0.86];
  const dl = Math.hypot(dir[0], dir[1], dir[2]);
  const eye: [number, number, number] = [center[0] + (dir[0] / dl) * radius * 2.8, center[1] + (dir[1] / dl) * radius * 2.8, center[2] + (dir[2] / dl) * radius * 2.8];
  const perspective = lookCamera(eye, center, [0, 1, 0], false, panelW * 0.92, panelW, panelH);
  const planDist = Math.max(spanX, spanZ);
  const plan = lookCamera([center[0], center[1] + planDist + 20, center[2]], center, [-1, 0, 0], true, (panelW * 0.78) / Math.max(planDist, 1), panelW, panelH);
  plan.right = [-plan.right[0], -plan.right[1], -plan.right[2]];
  const elevEye: [number, number, number] = spanZ >= spanX ? [b.maxX + planDist, center[1], center[2]] : [center[0], center[1], b.maxZ + planDist];
  const elevation = lookCamera(elevEye, center, [0, 1, 0], true, (panelH * 0.72) / Math.max(b.maxY - b.minY, planDist * 0.45, 1), panelW, panelH);
  return { perspective, plan, elevation, bounds: b, center, radius };
}

function walkCamera(g: Grid) {
  const yMid = Math.max(0, Math.min(g.ny - 1, Math.round((6 - g.oy) / CELL)));
  let bestX = Math.floor(g.nx / 2), bestZ = Math.floor(g.nz / 2), best = -1;
  for (let z = 1; z < g.nz - 1; z += 1) for (let x = 1; x < g.nx - 1; x += 1) {
    if (!g.solid[cellId(g, x, yMid, z)]) continue;
    const open = !g.solid[cellId(g, x + 1, yMid, z)] || !g.solid[cellId(g, x - 1, yMid, z)] || !g.solid[cellId(g, x, yMid, z + 1)] || !g.solid[cellId(g, x, yMid, z - 1)];
    if (!open) continue;
    const score = Math.abs(x - g.nx / 2) + Math.abs(z - g.nz / 2);
    if (score > best) { best = score; bestX = x; bestZ = z; }
  }
  const x = g.ox + bestX * CELL, z = g.oz + bestZ * CELL;
  let nx = 0, nz = 0;
  if (!g.solid[cellId(g, Math.min(g.nx - 1, bestX + 1), yMid, bestZ)]) nx += 1;
  if (!g.solid[cellId(g, Math.max(0, bestX - 1), yMid, bestZ)]) nx -= 1;
  if (!g.solid[cellId(g, bestX, yMid, Math.min(g.nz - 1, bestZ + 1))]) nz += 1;
  if (!g.solid[cellId(g, bestX, yMid, Math.max(0, bestZ - 1))]) nz -= 1;
  const len = Math.hypot(nx, nz) || 1;
  nx /= len; nz /= len;
  const eye: [number, number, number] = [x + nx * 6, 5.5, z + nz * 6];
  const target: [number, number, number] = [x - nz * 18, 5.5, z + nx * 18];
  return lookCamera(eye, target, [0, 1, 0], false, panelW * 1.15, panelW, panelH);
}

function faceClose(g: Grid) {
  const yMid = Math.max(0, Math.min(g.ny - 1, Math.round((6 - g.oy) / CELL)));
  let bestX = Math.floor(g.nx / 2), bestZ = Math.floor(g.nz / 2), best = -1;
  for (let z = 1; z < g.nz - 1; z += 1) for (let x = 1; x < g.nx - 1; x += 1) {
    if (!g.solid[cellId(g, x, yMid, z)]) continue;
    const open = !g.solid[cellId(g, x + 1, yMid, z)] || !g.solid[cellId(g, x - 1, yMid, z)] || !g.solid[cellId(g, x, yMid, z + 1)] || !g.solid[cellId(g, x, yMid, z - 1)];
    if (!open) continue;
    const score = Math.abs(x - g.nx / 2) + Math.abs(z - g.nz / 2);
    if (score > best) { best = score; bestX = x; bestZ = z; }
  }
  const x = g.ox + bestX * CELL, z = g.oz + bestZ * CELL;
  const dx = x - (g.ox + g.nx * CELL * 0.5);
  const dz = z - (g.oz + g.nz * CELL * 0.5);
  const len = Math.hypot(dx, dz) || 1;
  const eye: [number, number, number] = [x + (dx / len) * 6, 6, z + (dz / len) * 6];
  const target: [number, number, number] = [x, 6, z];
  return lookCamera(eye, target, [0, 1, 0], false, 640, panelW, panelH);
}

function clearanceOf(mesh: Mesh, skin: Float32Array, box: ReturnType<typeof bounds>) {
  const bins = new Map<string, number[]>();
  const cell = 8;
  let kept = 0;
  for (let i = 0; i < skin.length; i += 3) {
    const x = skin[i], y = skin[i + 1], z = skin[i + 2];
    if (x < box.minX - 80 || x > box.maxX + 80 || y < box.minY - 80 || y > box.maxY + 40 || z < box.minZ - 80 || z > box.maxZ + 80) continue;
    const k = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    const list = bins.get(k);
    if (list) list.push(x, y, z);
    else bins.set(k, [x, y, z]);
    kept += 1;
  }
  if (!kept) return 0;
  let min = Infinity;
  const p = mesh.positions;
  const stride = Math.max(1, Math.floor(p.length / 3 / 2000));
  for (let v = 0; v < p.length; v += stride * 3) {
    const x = p[v], y = p[v + 1], z = p[v + 2];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = bins.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (let i = 0; i < list.length; i += 3) min = Math.min(min, Math.hypot(list[i] - x, list[i + 1] - y, list[i + 2] - z));
    }
  }
  return Number.isFinite(min) ? min : 0;
}

function sheet(name: string, kind: string, cam: ReturnType<typeof cameras>["perspective"], meshes: Mesh[], ghost: Array<Mesh | null>, ground: Mesh) {
  const width = panelW * 6 + gap * 7;
  const height = panelH + 44;
  const rgb = Buffer.alloc(width * height * 3, 12);
  const titles = ["ORIGINAL", "L1", "S3", "S6", "S10", "S6L"];
  for (let i = 0; i < 6; i += 1) {
    const x = gap + i * (panelW + gap);
    blit(rgb, width, renderShaded(panelW, panelH, cam, meshes[i], ghost[i], ground), panelW, panelH, x, 32);
    label(rgb, width, titles[i], x + 8, 8);
  }
  writePng(join(root, `${name}-mid-${kind}.png`), width, height, rgb);
}

function specklePlate(mesh: Mesh) {
  const b = bounds(mesh);
  const center: [number, number, number] = [(b.minX + b.maxX) / 2, b.maxY - 1, (b.minZ + b.maxZ) / 2];
  const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
  const cam = lookCamera([center[0], center[1] + span, center[2]], center, [-1, 0, 0], true, (640 * 2.4) / span, 640, 480);
  cam.right = [-cam.right[0], -cam.right[1], -cam.right[2]];
  const ground = groundGrid(b.minX - 8, b.maxX + 8, b.minZ - 8, b.maxZ + 8);
  const width = 640 * 3 + 48;
  const rgb = Buffer.alloc(width * 500 * 3, 12);
  blit(rgb, width, renderView(640, 480, cam, mesh, null, ground), 640, 480, 12, 28);
  blit(rgb, width, renderView(640, 480, cam, upwardOnly(mesh), null, ground), 640, 480, 664, 28);
  blit(rgb, width, renderShaded(640, 480, cam, mesh, null, ground), 640, 480, 1316, 28);
  label(rgb, width, "FLAT", 12, 6);
  label(rgb, width, "TOP", 664, 6);
  label(rgb, width, "SHADED", 1316, 6);
  writePng(join(root, "occ-z17--26-speckle-closeup.png"), width, 500, rgb);
}

async function main() {
  mkdirSync(root, { recursive: true });
  log("speckle");
  const probe = readObj(join(l1root, "occ-z17--26-L1.obj"));
  const speck = speckleStats(probe);
  log(`speckle rms ${speck.rmsUnder1ft.toFixed(3)} spike ${speck.spikeShare.toFixed(3)} opposed ${speck.opposed}/${speck.tested}`);
  specklePlate(probe);
  writeFileSync(join(root, "speckle.json"), JSON.stringify(speck, null, 2));

  log("boundary");
  const boundary = loadBoundary();
  const header = ["cluster", "level", "noise3ft", "noise3pctOfL1", "noise6ft", "noise6pctOfL1", "bumpsPer1000", "meanThicknessFt", "minThicknessFt", "thicknessMeanDeltaPct", "thicknessMinDeltaPct", "volume", "volumeDeltaPct", "lean0to5", "lean5to15", "lean15to30", "leanOver30", "planarVerticalPct", "originalWithin2ft", "resultWithin2ft", "featureDisplacementFt", "openings", "openingWidthFt", "narrowestFt", "chains4", "chains12", "chains24", "clearanceFt"];
  const rows = [header.join(",")];
  const display: Record<string, Record<string, Mesh>> = {};
  const metricPack: Record<string, Record<string, number[]>> = {};

  for (const test of tests) {
    log(`load ${test.name}`);
    const original = mergeMeshes(test.ids.map((id) => loadPosedCluster(id)));
    const l1 = readObj(join(l1root, `${test.name}-L1.obj`));
    const edge = meanEdge(l1);
    log(`edge ${edge.toFixed(3)}`);
    const grid = voxelize(l1);
    const features = findFeatures(grid);
    const vol = meshVolume(l1);
    const sdfStarted = Date.now();
    const field = buildSdf(l1);
    const sdfSeconds = (Date.now() - sdfStarted) / 1000;
    const baseIso = calibrate(field, vol);
    log(`sdf ${sdfSeconds.toFixed(1)}s ${field.nx}x${field.ny}x${field.nz} baseIso ${baseIso.toFixed(3)}`);
    const s3r = smoothField(field, 3, vol, features, 1.5);
    const s6r = smoothField(field, 6, vol, features, 1.5);
    const s10r = smoothField(field, 10, vol, features, 1.5);
    log(`smooth S3 ${s3r.seconds.toFixed(1)}s iso ${s3r.iso.toFixed(3)} move ${s3r.fieldMoveFt.toFixed(3)} | S6 ${s6r.seconds.toFixed(1)}s iso ${s6r.iso.toFixed(3)} move ${s6r.fieldMoveFt.toFixed(3)} | S10 ${s10r.seconds.toFixed(1)}s iso ${s10r.iso.toFixed(3)} move ${s10r.fieldMoveFt.toFixed(3)}`);
    const s3 = s3r.mesh;
    const s6 = s6r.mesh;
    const s10 = s10r.mesh;
    let s6l = leanFaces(s6, l1);
    s6l = restoreVolume(s6l, vol);
    const timing = { cluster: test.name, sdfSeconds, s3: s3r.seconds, s6: s6r.seconds, s10: s10r.seconds, iso: { s3: s3r.iso, s6: s6r.iso, s10: s10r.iso } };
    writeFileSync(join(root, `${test.name}-time.json`), JSON.stringify(timing, null, 2));
    const built: Record<string, Mesh> = { original, L1: l1, S3: s3, S6: s6, S10: s10, S6L: s6l };
    const l1noise3 = reliefRms(l1, 3) || 1;
    const l1noise6 = reliefRms(l1, 6) || 1;
    const l1thick = thicknessStats(grid, l1);
    const l1vol = vol;
    const originalGrid = voxelize(original);
    for (const level of levels) {
      const mesh = built[level];
      if (level !== "original" && level !== "L1") await writeObj(join(root, `${test.name}-${level}.obj`), mesh);
      const solid = level === "original" ? originalGrid : level === "L1" ? grid : voxelize(mesh);
      const thick = thicknessStats(solid, mesh);
      const holes = openingsOf(originalGrid, solid);
      const noise3 = reliefRms(mesh, 3);
      const noise6 = reliefRms(mesh, 6);
      const bumps = bumpCount(mesh);
      const volume = meshVolume(mesh);
      const lean = leanStats(mesh);
      const origNear = level === "original" ? 1 : within2(original, solid);
      const resultNear = level === "original" ? 1 : within2(mesh, originalGrid);
      const shift = level === "original" ? 0 : featureShift(features, mesh);
      const chains = [openChains(mesh, 4.01), openChains(mesh, 12.01), openChains(mesh, 24.01)];
      const clearance = clearanceOf(mesh, boundary.positions, bounds(mesh));
      const meanDelta = l1thick.mean ? (100 * (thick.mean - l1thick.mean)) / l1thick.mean : 0;
      const minDelta = l1thick.min ? (100 * (thick.min - l1thick.min)) / l1thick.min : 0;
      const volDelta = l1vol ? (100 * (volume - l1vol)) / l1vol : 0;
      rows.push([
        test.name, level, noise3.toFixed(3), ((100 * noise3) / l1noise3).toFixed(1), noise6.toFixed(3), ((100 * noise6) / l1noise6).toFixed(1),
        bumps.toFixed(2), thick.mean.toFixed(2), thick.min.toFixed(2), meanDelta.toFixed(1), minDelta.toFixed(1), volume.toFixed(0), volDelta.toFixed(1),
        lean.b0.toFixed(1), lean.b5.toFixed(1), lean.b15.toFixed(1), lean.b30.toFixed(1), lean.planar.toFixed(1),
        origNear.toFixed(3), resultNear.toFixed(3), shift.toFixed(2), holes.count, holes.total.toFixed(1), holes.narrowest.toFixed(1),
        chains[0], chains[1], chains[2], clearance.toFixed(2),
      ].join(","));
      metricPack[test.name] ??= {};
      metricPack[test.name][level] = [ (100 * noise3) / l1noise3, bumps, thick.mean, lean.b5 + lean.b15, lean.b0, lean.planar ];
      log(`${test.name} ${level} noise3 ${((100 * noise3) / l1noise3).toFixed(0)}% bumps ${bumps.toFixed(1)} thick ${thick.mean.toFixed(2)} vol ${volDelta.toFixed(1)}% chains ${chains.join("/")}`);
    }
    const cams = cameras(l1);
    const ground = groundGrid(cams.bounds.minX - 12, cams.bounds.maxX + 12, cams.bounds.minZ - 12, cams.bounds.maxZ + 12);
    const show = levels.map((level) => safeDecimate(built[level], 0.28));
    const none = levels.map(() => null);
    sheet(test.name, "perspective", cams.perspective, show, none, ground);
    sheet(test.name, "plan", cams.plan, show, none, ground);
    sheet(test.name, "elevation", cams.elevation, show, none, ground);
    sheet(test.name, "interior", walkCamera(grid), show, none, ground);
    sheet(test.name, "ghost", cams.perspective, show, levels.map((level) => level === "original" ? null : show[0]), ground);
    const close = faceClose(grid);
    const closeRgb = Buffer.alloc(panelW * panelH * 3, 12);
    blit(closeRgb, panelW, renderShaded(panelW, panelH, close, s10, null, ground), panelW, panelH, 0, 0);
    writePng(join(root, `${test.name}-mid-closeup.png`), panelW, panelH, closeRgb);
    if (test.name === "occ-z17--26") {
      const bigW = 960, bigH = 640;
      const big = faceClose(grid);
      big.scale = 820;
      writePng(join(root, "occ-z17--26-s10-closeup.png"), bigW, bigH, renderShaded(bigW, bigH, big, s10, null, ground));
    }
    display[test.name] = {};
    for (const level of levels) display[test.name][level] = safeDecimate(built[level], 0.7);
    log(`drew ${test.name}`);
  }
  writeFileSync(join(root, "metrics.csv"), rows.join("\n"));
  writeFileSync(join(root, "viewer-pack.json"), JSON.stringify({ metrics: metricPack, display }, (_k, v) => v instanceof Float32Array || v instanceof Uint32Array ? Array.from(v) : v));
  log("metrics written");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
