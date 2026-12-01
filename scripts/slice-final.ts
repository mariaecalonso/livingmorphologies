/**
 * Cuts a reformed variant with the existing slicer and writes one SVG and PNG
 * per plane into that variant's review folder. Does not change the slicer
 * and does not write the slice catalogue.
 *
 * Usage:
 *   npx tsx scripts/slice-final.ts <variant> --plans 4,12,24 --section x:0:90 --section z:-40:0 --contact
 *   npx tsx scripts/slice-final.ts <variant> --density 4
 *
 * A plan elevation is feet up. A section is axis:offsetFt:rotationDeg.
 * offsetFt is the slicer offset from the chunk anchor along the plane normal.
 * rotationDeg 0 faces north (normal +Z). rotationDeg 90 faces east (normal +X).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { evaluateSlice } from "@/lib/slicing/evaluate";
import type { Bounds, MorphElement, PlaneSpec, PreviewModel } from "@/lib/slicing/types";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");

type Cut = { file: string; title: string; plane: PlaneSpec };

function readObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      const a = Number(part[1].split("/")[0]);
      const b = Number(part[2].split("/")[0]);
      const c = Number(part[3].split("/")[0]);
      if (a && b && c) indices.push(a - 1, b - 1, c - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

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

function argValue(flag: string) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function parseCuts(): Cut[] {
  const cuts: Cut[] = [];
  const plans = argValue("--plans");
  if (plans) {
    for (const elevation of plans.split(",").map((item) => Number(item.trim())).filter((item) => Number.isFinite(item))) {
      cuts.push({
        file: `plan-y${elevation}`,
        title: `Plan y = ${elevation} ft`,
        plane: { type: "horizontal", offsetFt: elevation, rotationY: 0 },
      });
    }
  }
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] !== "--section") continue;
    const part = (process.argv[index + 1] ?? "").split(":");
    const axis = part[0];
    const offsetFt = Number(part[1]);
    const rotationDeg = Number(part[2]);
    if ((axis !== "x" && axis !== "z") || !Number.isFinite(offsetFt) || !Number.isFinite(rotationDeg)) {
      throw new Error(`A section is axis:offsetFt:rotationDeg. Got ${process.argv[index + 1] ?? ""}.`);
    }
    cuts.push({
      file: `section-${axis}-${offsetFt}`,
      title: `Section ${axis.toUpperCase()} offset ${offsetFt} ft, rotation ${rotationDeg}°`,
      plane: { type: "vertical", offsetFt, rotationY: rotationDeg * Math.PI / 180 },
    });
  }
  return cuts;
}

function svgOf(name: string, contours: { elementId?: string; points: { u: number; v: number }[]; closed: boolean }[]) {
  const framed = contours.filter((contour) => contour.elementId !== "floor");
  const points = (framed.length ? framed : contours).flatMap((contour) => contour.points);
  if (!points.length) return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="100%" height="100%" fill="#000"/><text x="40" y="80" fill="#c77e5f" font-size="28">${name}: no contours</text></svg>`;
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
  const width = 1600;
  const height = 1000;
  const scale = Math.min((width - pad * 2) / Math.max(maxU - minU, 1), (height - pad * 2) / Math.max(maxV - minV, 1));
  const map = (u: number, v: number) => `${(pad + (u - minU) * scale).toFixed(1)},${(pad + (maxV - v) * scale).toFixed(1)}`;
  const paths = contours.map((contour) => `<path d="${contour.points.map((point, index) => `${index === 0 ? "M" : "L"}${map(point.u, point.v)}`).join(" ")}${contour.closed ? " Z" : ""}" fill="none" stroke="#49d7de" stroke-width="1.2"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#000"/>${paths}<text x="24" y="36" fill="#c77e5f" font-family="sans-serif" font-size="20">${name}</text></svg>`;
}

function loadModel(folder: string): PreviewModel {
  const names = readdirSync(folder).filter((name) => name.endsWith(".obj") && name !== "chunk.obj" && !name.startsWith("bridge-")).sort();
  if (!names.length) throw new Error(`No OBJ files in ${folder}.`);
  const elements: MorphElement[] = names.map((name) => {
    const mesh = readObj(path.join(folder, name));
    return {
      id: name.replace(/\.obj$/, ""),
      zoneId: "final",
      programLabel: "studio-block",
      solidKind: name === "floor.obj" ? "ground-slab" : "cluster",
      positions: mesh.positions,
      indices: mesh.indices,
      bounds: boundsOf(mesh.positions),
    };
  });
  const bounds = elements.reduce((total, element) => ({
    minX: Math.min(total.minX, element.bounds.minX),
    maxX: Math.max(total.maxX, element.bounds.maxX),
    minY: Math.min(total.minY, element.bounds.minY),
    maxY: Math.max(total.maxY, element.bounds.maxY),
    minZ: Math.min(total.minZ, element.bounds.minZ),
    maxZ: Math.max(total.maxZ, element.bounds.maxZ),
  }), elements[0].bounds);
  return {
    sourceKind: "preview",
    assemblyId: path.basename(folder),
    assemblyUpdatedAt: "slice-final",
    morphologyContract: "obj-components",
    morphologyRef: path.basename(folder),
    sourceRevision: "slice-final",
    finalEnclosedModelRevisionId: null,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    elements,
    zones: [],
    rooms: [],
    bounds,
    anchor: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z: (bounds.minZ + bounds.maxZ) / 2 },
  };
}

async function contactSheet(folder: string, items: { title: string; png: string }[]) {
  const columns = Math.max(...[3, Math.ceil(items.length / 2)]);
  const cellW = 640;
  const cellH = 420;
  const rows = Math.ceil(items.length / columns);
  const width = columns * cellW;
  const height = rows * cellH;
  const composites = [];
  for (let index = 0; index < items.length; index += 1) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const fitted = await sharp(items[index].png).resize(cellW - 16, cellH - 36, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 1 } }).png().toBuffer();
    composites.push({ input: fitted, left: column * cellW + 8, top: row * cellH + 28 });
  }
  const labels = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${items.map((item, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    return `<text x="${column * cellW + 16}" y="${row * cellH + 22}" fill="#c77e5f" font-family="sans-serif" font-size="16">${item.title}</text>`;
  }).join("")}</svg>`);
  await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } })
    .composite([...composites, { input: labels, left: 0, top: 0 }])
    .png()
    .toFile(path.join(folder, "slicing-contact.png"));
}

async function main() {
  const variant = process.argv[2];
  if (!variant || variant.startsWith("--")) throw new Error("Usage: tsx scripts/slice-final.ts <variant> --plans 4,12 --section x:0:90 --contact");
  const folder = path.isAbsolute(variant) ? variant : path.join(BLOCK, variant);
  const review = path.join(folder, "review");
  const model = loadModel(folder);
  const density = argValue("--density");
  if (density) {
    const elevation = Number(density);
    const evaluation = evaluateSlice(model, { scope: "whole-building" }, { type: "horizontal", offsetFt: elevation, rotationY: 0 }, true);
    const xs = evaluation.contours.flatMap((contour) => contour.points.map((point) => point.x)).sort((a, b) => a - b);
    const zs = evaluation.contours.flatMap((contour) => contour.points.map((point) => point.z)).sort((a, b) => a - b);
    const band = (values: number[]) => {
      const low = values[Math.floor(values.length * 0.05)] ?? values[0];
      const high = values[Math.floor(values.length * 0.95)] ?? values[values.length - 1];
      return { low, high };
    };
    const sample = (axis: "x" | "z", low: number, high: number) => {
      const rotation = axis === "x" ? Math.PI / 2 : 0;
      const scored: { world: number; loops: number }[] = [];
      for (let world = low; world <= high; world += 30) {
        const offsetFt = world - (axis === "x" ? model.anchor.x : model.anchor.z);
        const cut = evaluateSlice(model, { scope: "whole-building" }, { type: "vertical", offsetFt, rotationY: rotation }, true);
        scored.push({ world: Number(world.toFixed(2)), loops: cut.counts.closedLoops + cut.counts.holes });
      }
      const chosen: { world: number; loops: number; offsetFt: number; section: string }[] = [];
      for (const item of [...scored].sort((a, b) => b.loops - a.loops)) {
        if (chosen.some((other) => Math.abs(other.world - item.world) < 50)) continue;
        const offsetFt = Number((item.world - (axis === "x" ? model.anchor.x : model.anchor.z)).toFixed(1));
        chosen.push({ ...item, offsetFt, section: `${axis}:${offsetFt}:${axis === "x" ? 90 : 0}` });
        if (chosen.length === 2) break;
      }
      return chosen;
    };
    const xBand = band(xs);
    const zBand = band(zs);
    const x = sample("x", xBand.low, xBand.high);
    const z = sample("z", zBand.low, zBand.high);
    console.log(JSON.stringify({ anchor: model.anchor, xBand, zBand, x, z }, null, 2));
    return;
  }
  const cuts = parseCuts();
  if (!cuts.length) throw new Error("Give --plans and/or --section axis:offsetFt:rotationDeg.");
  mkdirSync(review, { recursive: true });
  const written: { title: string; png: string; counts: unknown }[] = [];
  for (const cut of cuts) {
    const evaluation = evaluateSlice(model, { scope: "whole-building" }, cut.plane, true);
    const svg = svgOf(cut.title, evaluation.contours);
    const svgPath = path.join(review, `${cut.file}.svg`);
    const pngPath = path.join(review, `${cut.file}.png`);
    writeFileSync(svgPath, svg);
    await sharp(Buffer.from(svg)).png().toFile(pngPath);
    written.push({ title: cut.title, png: pngPath, counts: { ...evaluation.counts, origin: evaluation.plane.origin, normal: evaluation.plane.normal } });
    console.log(`${cut.file}: ${evaluation.counts.closedLoops} loops, ${evaluation.counts.holes} holes, ${evaluation.counts.openChains} chains`);
  }
  if (process.argv.includes("--contact")) await contactSheet(review, written);
  writeFileSync(path.join(review, "slice-report.json"), `${JSON.stringify({ variant, folder, anchor: model.anchor, cuts: written.map((item) => ({ title: item.title, counts: item.counts })) }, null, 2)}\n`);
  console.log(`review ${review}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
