import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBoundary } from "../load-boundary";
import { blit, label, lookCamera, renderPanel, writePng, type Cam } from "./draw";
import { buildA, buildB, buildC, measureForm, meshFromGrid, readForm, surfaceSamples, voxelize, within3, worldBox, writeObj, type Grid, type Reading } from "./forms";
import { loadPosedCluster, mergeMeshes, type Mesh } from "./load-clusters";

const outDir = path.join(process.cwd(), "data", "interpretation", "lab", "walls-test");
const tests = [
  { name: "occ-z15--3", ids: ["occ-z15--3"] },
  { name: "occ-z16--1u+occ-z16--21", ids: ["occ-z16--1u", "occ-z16--21"] },
  { name: "occ-z17--26", ids: ["occ-z17--26"] },
];

type Built = { key: "A" | "B" | "C"; grid: Grid; opening: Uint8Array; mesh: Mesh };

function log(message: string) {
  console.log(message);
}

function normalize(v: number[]) {
  const L = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / L, v[1] / L, v[2] / L];
}

function cameras(box: ReturnType<typeof worldBox>, panelW: number, panelH: number) {
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  const cz = (box.minZ + box.maxZ) / 2;
  const spanX = Math.max(1, box.maxX - box.minX);
  const spanY = Math.max(6, box.maxY - Math.min(0, box.minY));
  const spanZ = Math.max(1, box.maxZ - box.minZ);
  const radius = 0.5 * Math.hypot(spanX, spanY, spanZ);
  const dir = normalize([0.72, 0.42, 0.86]);
  const dist = radius * 2.8;
  const perspective = lookCamera(
    [cx + dir[0] * dist, cy + dir[1] * dist, cz + dir[2] * dist],
    [cx, cy, cz],
    [0, 1, 0],
    false,
    panelW * 1.05,
    panelW,
    panelH,
  );
  const plan = lookCamera([cx, box.maxY + radius + 40, cz], [cx, cy, cz], [-1, 0, 0], true, 1, panelW, panelH);
  plan.right = [-plan.right[0], -plan.right[1], -plan.right[2]];
  plan.scale = Math.min((panelW - 40) / spanZ, (panelH - 40) / spanX);
  const longX = spanX >= spanZ;
  const elevEye: [number, number, number] = longX
    ? [cx, cy + spanY * 0.15, cz + Math.max(spanX, spanZ) * 1.4]
    : [cx + Math.max(spanX, spanZ) * 1.4, cy + spanY * 0.15, cz];
  const elevation = lookCamera(elevEye, [cx, cy, cz], [0, 1, 0], true, 1, panelW, panelH);
  elevation.scale = Math.min((panelW - 40) / (longX ? spanX : spanZ), (panelH - 40) / spanY);
  return { perspective, plan, elevation };
}

function row(file: string, cams: Cam, panels: { title: string; solid: Mesh | null; ghost: Mesh | null }[], panelW: number, panelH: number) {
  const gap = 16;
  const head = 28;
  const width = gap + panels.length * (panelW + gap);
  const height = head + panelH + gap;
  const rgb = Buffer.alloc(width * height * 3);
  panels.forEach((panel, index) => {
    const x = gap + index * (panelW + gap);
    const shot = renderPanel(panelW, panelH, cams, panel.solid, panel.ghost);
    blit(rgb, width, shot, panelW, panelH, x, head);
    label(rgb, width, panel.title, x, 6, [231, 226, 216], 2);
  });
  writePng(file, width, height, rgb);
}

function clearanceOf(mesh: Mesh, skin: Float32Array, box: ReturnType<typeof worldBox>) {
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
  if (!kept) return null;
  let min = Infinity;
  const p = mesh.positions;
  const stride = Math.max(1, Math.floor(p.length / 3 / 4000));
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
  return Number.isFinite(min) ? min : null;
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  log("loading inner skin");
  const skin = loadBoundary();
  const rows: string[] = ["cluster,variant,wallSharePct,meanThicknessFt,minThicknessFt,centerlineKept,topProfileMaeFt,openings,openingWidthFt,narrowestOpeningFt,chains4,chains12,chains24,clearanceFt,resemblance3ft,peaksWithin2ft"];
  const readings: Record<string, Reading> = {};
  const notes: string[] = [];
  for (const test of tests) {
    log(`load ${test.name}`);
    const meshes = test.ids.map((id) => loadPosedCluster(id));
    const mesh = meshes.length === 1 ? meshes[0] : mergeMeshes(meshes);
    const box = worldBox(mesh);
    log(`bounds ${test.name} x ${box.minX.toFixed(1)}..${box.maxX.toFixed(1)} y ${box.minY.toFixed(1)}..${box.maxY.toFixed(1)} z ${box.minZ.toFixed(1)}..${box.maxZ.toFixed(1)}`);
    log(`voxelize ${test.name}`);
    const source = voxelize(mesh, 6);
    const reading = readForm(source);
    readings[test.name] = reading;
    log(`${test.name} samples ${reading.samples.length} peaks ${reading.peaks.length} stretches ${reading.stretches.map((item) => item.role).join(",")}`);
    const built: Built[] = [];
    for (const [key, build] of [["A", buildA], ["B", buildB], ["C", buildC]] as const) {
      log(`build ${test.name} ${key}`);
      const result = build(source, reading);
      const variant = meshFromGrid(result.grid);
      log(`${test.name} ${key} triangles ${variant.indices.length / 3}`);
      await writeObj(path.join(outDir, `${test.name}-${key}.obj`), variant);
      built.push({ key, grid: result.grid, opening: result.opening, mesh: variant });
    }
    const panelW = 450;
    const panelH = 320;
    const cams = cameras(box, panelW, panelH);
    const views: [string, Cam][] = [["perspective", cams.perspective], ["plan", cams.plan], ["elevation", cams.elevation]];
    for (const [view, cam] of views) {
      log(`draw ${test.name} ${view}`);
      row(path.join(outDir, `${test.name}-compare-${view}.png`), cam, [
        { title: "ORIGINAL", solid: mesh, ghost: null },
        { title: "A RIBBON", solid: built[0].mesh, ghost: mesh },
        { title: "B FILL", solid: built[1].mesh, ghost: mesh },
        { title: "C ROLES", solid: built[2].mesh, ghost: mesh },
      ], panelW, panelH);
    }
    const mid = reading.samples[Math.floor(reading.samples.length / 2)] ?? { x: (box.minX + box.maxX) / 2, z: (box.minZ + box.maxZ) / 2, nx: 1, nz: 0, tx: 0, tz: 1 };
    const eye: [number, number, number] = [
      mid.x - mid.tx * 14 + mid.nx * 8,
      5.5,
      mid.z - mid.tz * 14 + mid.nz * 8,
    ];
    const target: [number, number, number] = [mid.x + mid.tx * 22, 5.5, mid.z + mid.tz * 22];
    const interior = lookCamera(eye, target, [0, 1, 0], false, 520, 720, 420);
    for (const item of built) {
      const rgb = renderPanel(720, 420, interior, item.mesh, mesh);
      label(rgb, 720, `${item.key} INTERIOR`, 16, 12, [231, 226, 216], 2);
      writePng(path.join(outDir, `${test.name}-${item.key}-interior.png`), 720, 420, rgb);
    }
    const originalPoints = surfaceSamples(mesh, 1200);
    for (const item of built) {
      const metrics = measureForm(source, reading, item.grid, item.opening);
      const variantPoints = surfaceSamples(item.mesh, 1200);
      const resemblance = `${within3(originalPoints, item.grid).toFixed(3)}/${within3(variantPoints, source).toFixed(3)}`;
      const gap = clearanceOf(item.mesh, skin.positions, box);
      rows.push([
        test.name,
        item.key,
        metrics.wallShare.toFixed(1),
        metrics.meanThickness.toFixed(2),
        metrics.minThickness.toFixed(2),
        metrics.centerlineKept.toFixed(3),
        metrics.topProfileMae.toFixed(2),
        String(metrics.openings),
        metrics.openingWidth.toFixed(1),
        metrics.narrowest.toFixed(1),
        String(metrics.chains4),
        String(metrics.chains12),
        String(metrics.chains24),
        gap == null ? "" : gap.toFixed(2),
        resemblance,
        metrics.peaksOk ? "yes" : "no",
      ].join(","));
      notes.push(`${test.name} ${item.key} wallShare ${metrics.wallShare.toFixed(0)}% thickness ${metrics.meanThickness.toFixed(1)} openings ${metrics.openings} peaks ${metrics.peaksOk ? "kept" : "MISSED"}`);
      log(notes[notes.length - 1]);
    }
  }
  writeFileSync(path.join(outDir, "metrics.csv"), `${rows.join("\n")}\n`);
  writeFileSync(path.join(outDir, "centerlines.json"), JSON.stringify(Object.fromEntries(Object.entries(readings).map(([name, reading]) => [name, {
    peaks: reading.peaks,
    samples: reading.samples.map((sample) => ({ s: Number(sample.s.toFixed(2)), x: Number(sample.x.toFixed(2)), z: Number(sample.z.toFixed(2)), top: Number(sample.top.toFixed(2)), underside: Number(sample.underside.toFixed(2)), thickness: Number(sample.thickness.toFixed(2)), planK: Number(sample.planK.toFixed(4)), peak: sample.peak })),
  }])), null, 2));
  writeFileSync(path.join(outDir, "roles.json"), JSON.stringify(Object.fromEntries(Object.entries(readings).map(([name, reading]) => [name, reading.stretches])), null, 2));
  writeFileSync(path.join(outDir, "build-notes.txt"), `${notes.join("\n")}\n`);
  log("done");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
