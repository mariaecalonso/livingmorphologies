import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadBoundary } from "../load-boundary";
import { loadPosedCluster, mergeMeshes, type Mesh } from "./load-clusters";
import { blit, groundGrid, label, lookCamera, renderView, writePng } from "./draw";
import {
  addSkirt,
  CELL,
  cellId,
  cloneGrid,
  crownTop,
  decimate,
  extract,
  findFeatures,
  normalizeThickness,
  openChains,
  relaxPlan,
  tiltSolid,
  voxelize,
  writeObj,
  type Feature,
  type Grid,
} from "./field";
import { featureShift, floorToTop, openingsOf, reliefRms, thicknessStats, verticalShare, within2 } from "./measure";

const root = join(process.cwd(), "data", "interpretation", "lab", "walls-test-2");
const panelW = 450;
const panelH = 320;
const gap = 16;
const tests = [
  { name: "occ-z17--26", ids: ["occ-z17--26"] },
  { name: "occ-z15--3", ids: ["occ-z15--3"] },
  { name: "occ-z16--1u+occ-z16--21", ids: ["occ-z16--1u", "occ-z16--21"] },
];

function clearanceOf(mesh: Mesh, skin: Float32Array, box: ReturnType<typeof bounds>) {
  const bins = new Map<string, number[]>();
  const cell = 8;
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  let kept = 0;
  for (let i = 0; i < skin.length; i += 3) {
    const x = skin[i], y = skin[i + 1], z = skin[i + 2];
    if (x < box.minX - 80 || x > box.maxX + 80 || y < box.minY - 80 || y > box.maxY + 40 || z < box.minZ - 80 || z > box.maxZ + 80) continue;
    const k = key(x, y, z);
    const list = bins.get(k);
    if (list) list.push(x, y, z);
    else bins.set(k, [x, y, z]);
    kept += 1;
  }
  if (!kept) return 0;
  let min = Infinity;
  const p = mesh.positions;
  const stride = Math.max(1, Math.floor(p.length / 3 / 2500));
  for (let v = 0; v < p.length; v += stride * 3) {
    const x = p[v], y = p[v + 1], z = p[v + 2];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = bins.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (let i = 0; i < list.length; i += 3) {
        const d = Math.hypot(list[i] - x, list[i + 1] - y, list[i + 2] - z);
        if (d < min) min = d;
      }
    }
  }
  return Number.isFinite(min) ? min : 0;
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
  const perspective = lookCamera(eye, center, [0, 1, 0], false, panelW * 0.95, panelW, panelH);
  const planDist = Math.max(spanX, spanZ);
  const plan = lookCamera([center[0], center[1] + planDist + 20, center[2]], center, [-1, 0, 0], true, (panelW * 0.78) / Math.max(planDist, 1), panelW, panelH);
  plan.right = [-plan.right[0], -plan.right[1], -plan.right[2]];
  const elevTarget: [number, number, number] = [center[0], center[1], center[2]];
  const elevEye: [number, number, number] = spanZ >= spanX ? [b.maxX + planDist, center[1], center[2]] : [center[0], center[1], b.maxZ + planDist];
  const elevation = lookCamera(elevEye, elevTarget, [0, 1, 0], true, (panelH * 0.72) / Math.max(b.maxY - b.minY, planDist * 0.45, 1), panelW, panelH);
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

function sheet(name: string, kind: string, cams: ReturnType<typeof cameras>["perspective"] | ReturnType<typeof cameras>["plan"], meshes: Array<Mesh | null>, ghost: Array<Mesh | null>, ground: Mesh) {
  const width = panelW * 4 + gap * 5;
  const height = panelH + 44;
  const rgb = Buffer.alloc(width * height * 3, 12);
  const titles = ["ORIGINAL", "L1", "L2", "L3"];
  for (let i = 0; i < 4; i += 1) {
    const x = gap + i * (panelW + gap);
    const view = renderView(panelW, panelH, cams, meshes[i], ghost[i], ground);
    blit(rgb, width, view, panelW, panelH, x, 32);
    label(rgb, width, titles[i], x + 8, 8);
  }
  writePng(join(root, `${name}-dial-${kind}.png`), width, height, rgb);
}

async function main() {
  mkdirSync(root, { recursive: true });
  console.log("boundary");
  const boundary = loadBoundary();
  const rows: string[] = ["cluster,level,verticalSharePct,floorToTopSharePct,meanThicknessFt,minThicknessFt,openings,openingWidthFt,narrowestFt,originalWithin2ft,resultWithin2ft,featureDisplacementFt,reliefKeptPct,chains4,chains12,chains24,clearanceFt"];
  const display: Record<string, Record<string, Mesh>> = {};
  const metricPack: Record<string, Record<string, number[]>> = {};
  for (const test of tests) {
    console.log(`load ${test.name}`);
    const mesh = mergeMeshes(test.ids.map((id) => loadPosedCluster(id)));
    const original = voxelize(mesh);
    const features: Feature[] = findFeatures(original);
    console.log(`features ${features.length} grid ${original.nx}x${original.ny}x${original.nz}`);
    const l1g = cloneGrid(original);
    addSkirt(l1g);
    const thickened = cloneGrid(l1g);
    normalizeThickness(thickened);
    const l2g = cloneGrid(thickened);
    tiltSolid(l2g, original, 15, 2, features);
    crownTop(l2g);
    const l3g = cloneGrid(thickened);
    tiltSolid(l3g, original, 35, 4, features);
    crownTop(l3g);
    relaxPlan(l2g, 1);
    relaxPlan(l3g, 1);
    console.log("extract");
    const l1 = extract(l1g, 8, 2);
    const l2 = extract(l2g, 12, 3);
    const l3 = extract(l3g, 12, 3);
    const levels: Array<[string, Mesh, Grid | null]> = [["original", mesh, original], ["L1", l1, l1g], ["L2", l2, l2g], ["L3", l3, l3g]];
    for (const [level, built, grid] of levels) {
      if (level !== "original" && grid) await writeObj(join(root, `${test.name}-${level}.obj`), built);
      const share = verticalShare(built);
      const reach = grid ? floorToTop(grid) : 0;
      const thick = grid ? thicknessStats(grid, built) : { mean: 0, min: 0 };
      const holes = grid && level !== "original" ? openingsOf(original, grid) : { count: 0, total: 0, narrowest: 0 };
      const origNear = grid && level !== "original" ? within2(mesh, grid) : 1;
      const resultNear = level === "original" ? 1 : within2(built, original);
      const shift = level === "original" ? 0 : featureShift(features, built);
      const relief = reliefRms(built);
      const baseRelief = reliefRms(mesh) || 1;
      const chains = level === "original" ? [0, 0, 0] : [openChains(built, 4.01), openChains(built, 12.01), openChains(built, 24.01)];
      const clearance = clearanceOf(built, boundary.positions, bounds(built));
      rows.push([test.name, level, share.toFixed(1), reach.toFixed(1), thick.mean.toFixed(2), thick.min.toFixed(2), holes.count, holes.total.toFixed(1), holes.narrowest.toFixed(1), origNear.toFixed(3), resultNear.toFixed(3), shift.toFixed(2), ((100 * relief) / baseRelief).toFixed(1), chains[0], chains[1], chains[2], (clearance === Infinity ? 0 : clearance).toFixed(2)].join(","));
      metricPack[test.name] ??= {};
      metricPack[test.name][level] = [share, thick.mean, origNear, resultNear];
      console.log(`${test.name} ${level} wall ${share.toFixed(1)} near ${origNear.toFixed(2)}/${resultNear.toFixed(2)} thick ${thick.mean.toFixed(2)} chains ${chains.join("/")}`);
    }
    const cams = cameras(mesh);
    const ground = groundGrid(cams.bounds.minX - 12, cams.bounds.maxX + 12, cams.bounds.minZ - 12, cams.bounds.maxZ + 12);
    const solids = [decimate(mesh, 0.2), decimate(l1, 0.2), decimate(l2, 0.2), decimate(l3, 0.2)];
    const none = [null, null, null, null];
    sheet(test.name, "perspective", cams.perspective, solids, none, ground);
    sheet(test.name, "plan", cams.plan, solids, none, ground);
    sheet(test.name, "elevation", cams.elevation, solids, none, ground);
    sheet(test.name, "interior", walkCamera(l2g), solids, none, ground);
    sheet(test.name, "ghost", cams.perspective, solids, [null, solids[0], solids[0], solids[0]], ground);
    const close = cameras(mesh).perspective;
    close.scale *= 1.5;
    const closeRgb = Buffer.alloc(panelW * panelH * 3, 12);
    blit(closeRgb, panelW, renderView(panelW, panelH, close, l2, null, ground), panelW, panelH, 0, 0);
    writePng(join(root, `${test.name}-dial-closeup.png`), panelW, panelH, closeRgb);
    display[test.name] = { original: decimate(mesh, 0.32), L1: decimate(l1, 0.32), L2: decimate(l2, 0.32), L3: decimate(l3, 0.32) };
    console.log(`drew ${test.name}`);
  }
  writeFileSync(join(root, "metrics.csv"), rows.join("\n"));
  writeFileSync(join(root, "viewer-pack.json"), JSON.stringify({ metrics: metricPack, display }, (_k, v) => v instanceof Float32Array || v instanceof Uint32Array ? Array.from(v) : v));
  console.log("metrics written");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
