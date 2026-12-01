/**
 * Shortest gaps between the separate circulation pieces.
 * Usage: npx tsx scripts/circulation-connectors.ts
 * Does not write the plan.
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "S2g-fuse-interior-v3");
const PATHS = path.join(ROOT, "data", "interpretation", "circulation-paths.json");
const PLAN = path.join(ROOT, "data", "interpretation", "circulation-plan.json");

type Pt = { x: number; z: number };
type Route = { id: string; points: Pt[]; kind?: string; from?: string; to?: string };

function distPoint(points: Pt[], x: number, z: number) {
  let best = Infinity;
  let at = points[0];
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = dx * dx + dz * dz;
    const t = len < 1e-8 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len));
    const px = a.x + dx * t;
    const pz = a.z + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) { best = d; at = { x: px, z: pz }; }
  }
  if (points.length < 2) return { d: Math.hypot(points[0].x - x, points[0].z - z), at: points[0] };
  return { d: best, at };
}

function gapOf(a: Pt[], b: Pt[]) {
  let best = { d: Infinity, a: a[0], b: b[0] };
  for (const point of a) {
    const hit = distPoint(b, point.x, point.z);
    if (hit.d < best.d) best = { d: hit.d, a: point, b: hit.at };
  }
  for (const point of b) {
    const hit = distPoint(a, point.x, point.z);
    if (hit.d < best.d) best = { d: hit.d, a: hit.at, b: point };
  }
  return best;
}

async function main() {
  const paths = (JSON.parse(readFileSync(PATHS, "utf8")) as { paths: Route[] }).paths;
  const plan = JSON.parse(readFileSync(PLAN, "utf8")) as { routes: Route[]; doors: { id: string; kind?: string; position?: Pt; width?: number }[] };
  const names = new Map(plan.routes.map((route) => [route.id, `${route.from ?? ""} → ${route.to ?? ""}`]));
  const parent = paths.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  for (let a = 0; a < paths.length; a += 1) {
    for (let b = a + 1; b < paths.length; b += 1) {
      if (gapOf(paths[a].points, paths[b].points).d <= 4) parent[find(b)] = find(a);
    }
  }
  const groups = new Map<number, Route[]>();
  paths.forEach((route, index) => {
    const root = find(index);
    const list = groups.get(root) ?? [];
    list.push(route);
    groups.set(root, list);
  });
  const pieces = [...groups.values()];
  const wall: Pt[] = [];
  for (const name of readdirSync(SOURCE).filter((file) => /^component-\d+\.obj$/.test(file))) {
    const lines = readFileSync(path.join(SOURCE, name), "utf8").split("\n");
    for (let index = 0; index < lines.length; index += 12) {
      const line = lines[index];
      if (!line.startsWith("v ")) continue;
      const part = line.trim().split(/\s+/);
      const y = Number(part[2]);
      if (y < 1 || y > 8) continue;
      wall.push({ x: Number(part[1]), z: Number(part[3]) });
    }
  }
  const existing = plan.doors.filter((door) => door.kind === "existing" && door.position);
  const between = (a: Pt, b: Pt) => {
    const samples = [0.35, 0.5, 0.65].map((t) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }));
    const opening = existing.find((door) => samples.some((sample) => Math.hypot(sample.x - door.position!.x, sample.z - door.position!.z) <= (door.width ?? 8) / 2 + 2));
    if (opening) return `existing opening ${opening.id}`;
    let nearest = Infinity;
    for (const sample of samples) {
      for (let index = 0; index < wall.length; index += 1) {
        const d = Math.hypot(wall[index].x - sample.x, wall[index].z - sample.z);
        if (d < nearest) nearest = d;
        if (d < 2) return "wall";
      }
    }
    return nearest < 3 ? "wall" : "open floor";
  };
  const pairs: { i: number; j: number; d: number; a: Pt; b: Pt; what: string }[] = [];
  for (let i = 0; i < pieces.length; i += 1) {
    for (let j = i + 1; j < pieces.length; j += 1) {
      const left = pieces[i].flatMap((route) => route.points);
      const right = pieces[j].flatMap((route) => route.points);
      const gap = gapOf(left, right);
      pairs.push({ i, j, d: gap.d, a: gap.a, b: gap.b, what: between(gap.a, gap.b) });
    }
  }
  const neighbors: typeof pairs = [];
  for (let i = 0; i < pieces.length; i += 1) {
    const mine = pairs.filter((pair) => pair.i === i || pair.j === i).sort((a, b) => a.d - b.d).slice(0, 2);
    for (const pair of mine) if (!neighbors.includes(pair)) neighbors.push(pair);
  }
  neighbors.sort((a, b) => a.d - b.d);
  const label = (index: number) => pieces[index].map((route) => route.id).join("+");
  const rows = neighbors.map((pair, index) => ({
    n: index + 1,
    pieces: `${label(pair.i)} · ${label(pair.j)}`,
    from: `${pair.a.x.toFixed(1)}, ${pair.a.z.toFixed(1)}`,
    to: `${pair.b.x.toFixed(1)}, ${pair.b.z.toFixed(1)}`,
    distance: Number(pair.d.toFixed(1)),
    between: pair.what,
  }));
  const doors = plan.doors.filter((door) => door.id === "D01" || door.id === "D03");
  const dots: [number, number][] = [];
  for (const name of readdirSync(SOURCE).filter((file) => /^component-\d+\.obj$/.test(file))) {
    const mesh = readFileSync(path.join(SOURCE, name), "utf8").split("\n");
    for (let index = 0; index < mesh.length; index += 180) {
      const line = mesh[index];
      if (!line?.startsWith("v ")) continue;
      const part = line.trim().split(/\s+/);
      dots.push([Number(part[1]), Number(part[3])]);
    }
  }
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of dots) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  minX -= 20; maxX += 20; minZ -= 20; maxZ += 20;
  const width = 1600, height = 1000;
  const sx = (x: number) => (x - minX) / (maxX - minX) * (width - 80) + 40;
  const sz = (z: number) => (maxZ - z) / (maxZ - minZ) * (height - 80) + 40;
  const dust = dots.map(([x, z]) => `<circle cx="${sx(x).toFixed(1)}" cy="${sz(z).toFixed(1)}" r="0.6" fill="#2a2a2a"/>`).join("");
  const routes = paths.map((route) => `<polyline fill="none" stroke="#14383b" stroke-width="2" points="${route.points.map((point) => `${sx(point.x).toFixed(1)},${sz(point.z).toFixed(1)}`).join(" ")}"/>`).join("");
  const marks = neighbors.map((pair, index) => `<g><line x1="${sx(pair.a.x).toFixed(1)}" y1="${sz(pair.a.z).toFixed(1)}" x2="${sx(pair.b.x).toFixed(1)}" y2="${sz(pair.b.z).toFixed(1)}" stroke="#c77e5f" stroke-width="3"/><circle cx="${sx((pair.a.x + pair.b.x) / 2).toFixed(1)}" cy="${sz((pair.a.z + pair.b.z) / 2).toFixed(1)}" r="9" fill="#c77e5f"/><text x="${(sx((pair.a.x + pair.b.x) / 2) + 12).toFixed(1)}" y="${(sz((pair.a.z + pair.b.z) / 2) - 6).toFixed(1)}" fill="#49d7de" font-size="16" font-family="Arial">${index + 1}</text></g>`).join("");
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#000"/>${dust}${routes}${marks}</svg>`;
  const png = path.join(ROOT, "data", "interpretation", "circulation-connectors.png");
  mkdirSync(path.dirname(png), { recursive: true });
  await sharp(Buffer.from(svg)).png().toFile(png);
  const report = { pieces: pieces.map((piece) => piece.map((route) => route.id)), rows, doors: doors.map((door) => ({ id: door.id, ...door.position })), names: Object.fromEntries(names) };
  writeFileSync(path.join(BLOCK, "review", "circulation-connectors.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report.rows, null, 2));
  console.log("pieces", report.pieces.map((piece) => piece.join("+")).join(" | "));
  console.log("doors", report.doors);
}

main().catch((error) => { console.error(error); process.exit(1); });
