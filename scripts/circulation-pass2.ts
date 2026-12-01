/**
 * Add the second-pass red strokes to the circulation network.
 * The close-up is the door 1 to door 3 route. The wide view is the connectors.
 *
 * Usage: npx tsx scripts/circulation-pass2.ts <arch.png> <connectors.png>
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { buildField, clearDoor, erode, type Door } from "./circulation-plan";

const ROOT = process.cwd();
const PLAN = path.join(ROOT, "data", "interpretation", "circulation-plan.json");
const PATHS = path.join(ROOT, "data", "interpretation", "circulation-paths.json");
const MARKDOWN = path.join(ROOT, "data", "interpretation", "circulation-plan.md");

type Pt = { x: number; z: number };
type Pix = { x: number; y: number };
type Xform = { a: number; b: number; tx: number; tz: number; flip: boolean };
type Stroke = { points: Pt[]; source: string };

const archFile = process.argv[2];
const wideFile = process.argv[3];

function solve(matrix: number[][], right: number[]) {
  const rows = matrix.map((row, index) => [...row, right[index]]);
  const n = right.length;
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const div = rows[col][col];
    if (Math.abs(div) < 1e-9) return null;
    for (let k = col; k <= n; k += 1) rows[col][k] /= div;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = rows[row][col];
      for (let k = col; k <= n; k += 1) rows[row][k] -= factor * rows[col][k];
    }
  }
  return rows.map((row) => row[n]);
}

function fitLinear(pairs: { pix: Pix; site: Pt }[], flip: boolean): Xform | null {
  const ata = Array.from({ length: 4 }, () => Array(4).fill(0));
  const atb = [0, 0, 0, 0];
  for (const pair of pairs) {
    const py = flip ? -pair.pix.y : pair.pix.y;
    const cols = [
      [pair.pix.x, -py, 1, 0],
      [py, pair.pix.x, 0, 1],
    ];
    const target = [pair.site.x, pair.site.z];
    for (let eq = 0; eq < 2; eq += 1) {
      for (let row = 0; row < 4; row += 1) {
        atb[row] += cols[eq][row] * target[eq];
        for (let col = 0; col < 4; col += 1) ata[row][col] += cols[eq][row] * cols[eq][col];
      }
    }
  }
  const solved = solve(ata, atb);
  if (!solved) return null;
  return { a: solved[0], b: solved[1], tx: solved[2], tz: solved[3], flip };
}

function apply(xform: Xform, pix: Pix): Pt {
  const py = xform.flip ? -pix.y : pix.y;
  return { x: xform.a * pix.x - xform.b * py + xform.tx, z: xform.b * pix.x + xform.a * py + xform.tz };
}

function dist(a: Pt, b: Pt) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function lengthOf(points: Pt[]) {
  let length = 0;
  for (let index = 1; index < points.length; index += 1) length += dist(points[index - 1], points[index]);
  return length;
}

function simplify(points: Pt[], tolerance: number) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const mark = (from: number, to: number) => {
    let farthest = from;
    let distance = 0;
    const a = points[from];
    const b = points[to];
    const span = dist(a, b) || 1;
    for (let index = from + 1; index < to; index += 1) {
      const point = points[index];
      const gap = Math.abs((b.x - a.x) * (a.z - point.z) - (a.x - point.x) * (b.z - a.z)) / span;
      if (gap > distance) {
        distance = gap;
        farthest = index;
      }
    }
    if (distance > tolerance) {
      keep[farthest] = 1;
      mark(from, farthest);
      mark(farthest, to);
    }
  };
  mark(0, points.length - 1);
  return points.filter((_, index) => keep[index]);
}

function resample(points: Pt[], step: number) {
  if (points.length < 2) return points;
  const out = [points[0]];
  let carried = 0;
  for (let index = 1; index < points.length; index += 1) {
    let ax = points[index - 1].x;
    let az = points[index - 1].z;
    let remain = dist(points[index - 1], points[index]);
    const dx = remain ? (points[index].x - ax) / remain : 0;
    const dz = remain ? (points[index].z - az) / remain : 0;
    while (carried + remain >= step) {
      const need = step - carried;
      ax += dx * need;
      az += dz * need;
      out.push({ x: ax, z: az });
      remain -= need;
      carried = 0;
    }
    carried += remain;
  }
  const last = points[points.length - 1];
  if (dist(out[out.length - 1], last) > step * 0.4) out.push(last);
  return out;
}

export function pointLine(point: Pt, line: Pt[]) {
  let best = Infinity;
  for (let index = 1; index < line.length; index += 1) {
    const a = line[index - 1];
    const b = line[index];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const denom = abx * abx + abz * abz || 1;
    const t = Math.max(0, Math.min(1, ((point.x - a.x) * abx + (point.z - a.z) * abz) / denom));
    best = Math.min(best, Math.hypot(point.x - (a.x + abx * t), point.z - (a.z + abz * t)));
  }
  if (line.length === 1) best = dist(point, line[0]);
  return best;
}

function lineLine(a: Pt[], b: Pt[]) {
  let best = Infinity;
  const samples = resample(a, 2);
  for (const point of samples) best = Math.min(best, pointLine(point, b));
  return best;
}

function components(mask: Uint8Array, width: number, height: number, minArea: number, maxArea: number) {
  const seen = new Uint8Array(mask.length);
  const found: { cx: number; cy: number; pixels: number[] }[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    const pixels: number[] = [];
    while (stack.length) {
      const current = stack.pop() as number;
      pixels.push(current);
      const x = current % width;
      const y = Math.floor(current / width);
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = nx + width * ny;
        if (!mask[next] || seen[next]) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    if (pixels.length < minArea || pixels.length > maxArea) continue;
    let sx = 0;
    let sy = 0;
    for (const pixel of pixels) {
      sx += pixel % width;
      sy += Math.floor(pixel / width);
    }
    found.push({ cx: sx / pixels.length, cy: sy / pixels.length, pixels });
  }
  return found;
}

function thin(source: Uint8Array, width: number, height: number) {
  const img = Uint8Array.from(source);
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : img[x + width * y]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const step of [0, 1]) {
      const remove: number[] = [];
      for (let y = 1; y < height - 1; y += 1) for (let x = 1; x < width - 1; x += 1) {
        if (!img[x + width * y]) continue;
        const p = [at(x, y - 1), at(x + 1, y - 1), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1), at(x - 1, y + 1), at(x - 1, y), at(x - 1, y - 1)];
        let count = 0;
        let transitions = 0;
        for (let index = 0; index < 8; index += 1) {
          count += p[index];
          if (!p[index] && p[(index + 1) % 8]) transitions += 1;
        }
        const odd = p[0] * p[2] * p[4] === 0 && p[2] * p[4] * p[6] === 0;
        const even = p[0] * p[2] * p[6] === 0 && p[0] * p[4] * p[6] === 0;
        if (count >= 2 && count <= 6 && transitions === 1 && (step === 0 ? odd : even)) remove.push(x + width * y);
      }
      if (remove.length) changed = true;
      for (const index of remove) img[index] = 0;
    }
  }
  return img;
}

function neighborsOf(index: number, img: Uint8Array, width: number, height: number) {
  const x = index % width;
  const y = Math.floor(index / width);
  const found: number[] = [];
  for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
    if (!dx && !dy) continue;
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    const next = nx + width * ny;
    if (img[next]) found.push(next);
  }
  return found;
}

function traceSkeleton(img: Uint8Array, width: number, height: number) {
  const degree = new Map<number, number[]>();
  for (let index = 0; index < img.length; index += 1) if (img[index]) degree.set(index, neighborsOf(index, img, width, height));
  const used = new Set<string>();
  const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const chains: number[][] = [];
  const walk = (start: number, next: number) => {
    const chain = [start];
    let previous = start;
    let current = next;
    used.add(key(start, next));
    while (true) {
      chain.push(current);
      const nbrs = degree.get(current) ?? [];
      if (nbrs.length !== 2) break;
      const onward = nbrs[0] === previous ? nbrs[1] : nbrs[0];
      if (used.has(key(current, onward))) break;
      used.add(key(current, onward));
      previous = current;
      current = onward;
    }
    return chain;
  };
  for (const [index, nbrs] of degree) {
    if (nbrs.length === 2) continue;
    for (const next of nbrs) if (!used.has(key(index, next))) chains.push(walk(index, next));
  }
  for (const [index, nbrs] of degree) for (const next of nbrs) if (!used.has(key(index, next))) chains.push(walk(index, next));
  return chains.filter((chain) => chain.length >= 3);
}

function inside(points: readonly Pt[], x: number, z: number) {
  let hit = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const a = points[index];
    const b = points[previous];
    const crosses = (a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z + 1e-12) + a.x;
    if (crosses) hit = !hit;
  }
  return hit;
}

function loadZones() {
  const atlas = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "decision-atlas.json"), "utf8")) as unknown;
  const rooms: { name: string; zones: string[] }[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      if (node.length && node.every((item) => item && typeof item === "object" && "roomId" in item && "name" in item)) {
        for (const item of node as { name: string }[]) {
          const zones = new Set<string>();
          const collect = (value: unknown) => {
            if (!value || typeof value !== "object") return;
            if (Array.isArray((value as { zoneIds?: unknown }).zoneIds)) for (const id of (value as { zoneIds: unknown[] }).zoneIds) if (typeof id === "string") zones.add(id);
            for (const child of Object.values(value)) collect(child);
          };
          collect(item);
          rooms.push({ name: item.name, zones: [...zones] });
        }
      }
      for (const item of node) walk(item);
      return;
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(atlas);
  const body = JSON.parse(readFileSync(path.join(ROOT, "data", "skill5", "designer-zoning.json"), "utf8")) as { regions: { id: string; name: string; points: Pt[] }[] };
  return body.regions.map((region) => ({
    name: region.name,
    points: region.points,
    rooms: rooms.filter((room) => room.zones.includes(region.id)).map((room) => room.name),
  }));
}

export async function readShot(file: string) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const width = info.width;
  const height = info.height;
  const yellow = new Uint8Array(width * height);
  const red = new Uint8Array(width * height);
  const dark = new Uint8Array(width * height);
  for (let index = 0; index < width * height; index += 1) {
    const r = data[index * 4];
    const g = data[index * 4 + 1];
    const b = data[index * 4 + 2];
    if (r > 145 && g > 115 && b < 180 && g > r * 0.65 && r - b > 25 && g - b > 15 && r - g < 90) yellow[index] = 1;
    if (r > 140 && g < 120 && b < 120 && r > g + 50 && r > b + 50) red[index] = 1;
    if (r < 55 && g < 55 && b < 55) dark[index] = 1;
  }
  const digits = components(yellow, width, height, 6, 900);
  const used = new Uint8Array(digits.length);
  const markers: Pix[] = [];
  for (let index = 0; index < digits.length; index += 1) {
    if (used[index]) continue;
    const group = [index];
    used[index] = 1;
    for (let other = index + 1; other < digits.length; other += 1) {
      if (used[other]) continue;
      if (Math.hypot(digits[index].cx - digits[other].cx, digits[index].cy - digits[other].cy) > 18) continue;
      used[other] = 1;
      group.push(other);
    }
    let sx = 0;
    let sy = 0;
    let count = 0;
    for (const item of group) {
      sx += digits[item].cx * digits[item].pixels.length;
      sy += digits[item].cy * digits[item].pixels.length;
      count += digits[item].pixels.length;
    }
    const cx = sx / count;
    const cy = sy / count;
    let disk = 0;
    for (let dy = -28; dy <= 28; dy += 1) for (let dx = -28; dx <= 28; dx += 1) {
      if (dx * dx + dy * dy > 784) continue;
      const x = Math.round(cx + dx);
      const y = Math.round(cy + dy);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      if (dark[x + width * y]) disk += 1;
    }
    if (disk < 8) continue;
    markers.push({ x: cx, y: cy });
  }
  if (markers.length < 2) console.log(`weak markers ${markers.length} yellow parts ${digits.length} in ${width}x${height}`);
  return { data, width, height, red, markers };
}

export function calibrate(markers: Pix[], sites: { id: string; x: number; z: number }[]) {
  let best: { xform: Xform; rms: number; pairs: { id: string; residual: number }[] } | null = null;
  const score = (xform: Xform) => {
    const pool = sites.map((site) => ({ ...site }));
    const pairs: { id: string; pix: Pix; site: Pt; residual: number }[] = [];
    for (const marker of markers) {
      const site = apply(xform, marker);
      let pick = -1;
      let gap = 15;
      pool.forEach((item, index) => {
        const next = Math.hypot(item.x - site.x, item.z - site.z);
        if (next < gap) {
          gap = next;
          pick = index;
        }
      });
      if (pick < 0) continue;
      pairs.push({ id: pool[pick].id, pix: marker, site: { x: pool[pick].x, z: pool[pick].z }, residual: gap });
      pool.splice(pick, 1);
    }
    return pairs;
  };
  for (const flip of [false, true]) {
    for (let i = 0; i < markers.length; i += 1) for (let j = i + 1; j < markers.length; j += 1) {
      const span = Math.hypot(markers[i].x - markers[j].x, markers[i].y - markers[j].y);
      if (span < 25) continue;
      for (let a = 0; a < sites.length; a += 1) for (let b = a + 1; b < sites.length; b += 1) {
        const siteSpan = Math.hypot(sites[a].x - sites[b].x, sites[a].z - sites[b].z);
        const scale = siteSpan / span;
        if (scale < 0.05 || scale > 3) continue;
        for (const order of [0, 1]) {
          const seed = fitLinear([
            { pix: markers[i], site: order ? sites[b] : sites[a] },
            { pix: markers[j], site: order ? sites[a] : sites[b] },
          ], flip);
          if (!seed) continue;
          const pairs = score(seed);
          if (pairs.length < Math.min(4, sites.length)) continue;
          const refined = fitLinear(pairs, flip);
          if (!refined) continue;
          const scored = score(refined);
          const rms = Math.sqrt(scored.reduce((sum, pair) => sum + pair.residual ** 2, 0) / scored.length);
          if (!best || scored.length > best.pairs.length || (scored.length === best.pairs.length && rms < best.rms)) {
            best = { xform: refined, rms, pairs: scored.map((pair) => ({ id: pair.id, residual: Number(pair.residual.toFixed(2)) })) };
          }
        }
      }
    }
  }
  if (!best) throw new Error(`No calibration. Markers ${markers.length}.`);
  return best;
}

export function fitLocked(markers: Pix[], sites: { id: string; x: number; z: number }[], basis: Xform) {
  const scale0 = Math.hypot(basis.a, basis.b) || 1;
  const c = basis.a / scale0;
  const si = basis.b / scale0;
  const uv = (pix: Pix) => {
    const py = basis.flip ? -pix.y : pix.y;
    return { u: c * pix.x - si * py, v: si * pix.x + c * py };
  };
  const solveScale = (pairs: { pix: Pix; site: Pt }[]) => {
    const ata = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const atb = [0, 0, 0];
    for (const pair of pairs) {
      const local = uv(pair.pix);
      const cols = [[local.u, 1, 0], [local.v, 0, 1]];
      const target = [pair.site.x, pair.site.z];
      for (let eq = 0; eq < 2; eq += 1) for (let row = 0; row < 3; row += 1) {
        atb[row] += cols[eq][row] * target[eq];
        for (let col = 0; col < 3; col += 1) ata[row][col] += cols[eq][row] * cols[eq][col];
      }
    }
    const solved = solve(ata, atb);
    if (!solved || solved[0] < 0.05 || solved[0] > 4) return null;
    return { a: c * solved[0], b: si * solved[0], tx: solved[1], tz: solved[2], flip: basis.flip };
  };
  let best: { xform: Xform; rms: number; pairs: { id: string; residual: number }[] } | null = null;
  for (let i = 0; i < markers.length; i += 1) for (let j = i + 1; j < markers.length; j += 1) {
    for (let a = 0; a < sites.length; a += 1) for (let b = 0; b < sites.length; b += 1) {
      if (a === b) continue;
      const seed = solveScale([
        { pix: markers[i], site: sites[a] },
        { pix: markers[j], site: sites[b] },
      ]);
      if (!seed) continue;
      const pool = sites.map((site) => ({ ...site }));
      const pairs: { id: string; pix: Pix; site: Pt; residual: number }[] = [];
      for (const marker of markers) {
        const site = apply(seed, marker);
        let pick = -1;
        let gap = 12;
        pool.forEach((item, index) => {
          const next = Math.hypot(item.x - site.x, item.z - site.z);
          if (next < gap) {
            gap = next;
            pick = index;
          }
        });
        if (pick < 0) continue;
        pairs.push({ id: pool[pick].id, pix: marker, site: { x: pool[pick].x, z: pool[pick].z }, residual: gap });
        pool.splice(pick, 1);
      }
      if (pairs.length < Math.min(2, sites.length)) continue;
      const refined = solveScale(pairs) ?? seed;
      const rms = Math.sqrt(pairs.reduce((sum, pair) => sum + dist(apply(refined, pair.pix), pair.site) ** 2, 0) / pairs.length);
      if (!best || pairs.length > best.pairs.length || (pairs.length === best.pairs.length && rms < best.rms)) {
        best = { xform: refined, rms, pairs: pairs.map((pair) => ({ id: pair.id, residual: Number(dist(apply(refined, pair.pix), pair.site).toFixed(2)) })) };
      }
    }
  }
  if (!best) throw new Error("The arch view did not match door 1 and door 3.");
  return best;
}

export function strokesFrom(red: Uint8Array, width: number, height: number, xform: Xform, source: string) {
  const occupied = new Map<string, { ix: number; iz: number }>();
  let minIx = Infinity;
  let maxIx = -Infinity;
  let minIz = Infinity;
  let maxIz = -Infinity;
  for (let index = 0; index < red.length; index += 1) {
    if (!red[index]) continue;
    const point = apply(xform, { x: index % width, y: Math.floor(index / width) });
    const ix = Math.round(point.x / 1.5);
    const iz = Math.round(point.z / 1.5);
    occupied.set(`${ix}:${iz}`, { ix, iz });
    minIx = Math.min(minIx, ix);
    maxIx = Math.max(maxIx, ix);
    minIz = Math.min(minIz, iz);
    maxIz = Math.max(maxIz, iz);
  }
  if (!occupied.size) return [] as Stroke[];
  const pad = 3;
  const ox = minIx - pad;
  const oz = minIz - pad;
  const gw = maxIx - minIx + pad * 2 + 1;
  const gh = maxIz - minIz + pad * 2 + 1;
  const grid = new Uint8Array(gw * gh);
  for (const cell of occupied.values()) grid[cell.ix - ox + gw * (cell.iz - oz)] = 1;
  const dilated = Uint8Array.from(grid);
  for (let z = 1; z < gh - 1; z += 1) for (let x = 1; x < gw - 1; x += 1) {
    if (grid[x + gw * z]) continue;
    for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) if (grid[x + dx + gw * (z + dz)]) dilated[x + gw * z] = 1;
  }
  const chains = traceSkeleton(thin(dilated, gw, gh), gw, gh);
  return chains.map((chain) => {
    const points = simplify(chain.map((index) => ({ x: (ox + (index % gw)) * 1.5, z: (oz + Math.floor(index / gw)) * 1.5 })), 2);
    return { points, source };
  }).filter((stroke) => lengthOf(stroke.points) >= 8);
}

function chainRoute(strokes: Stroke[], start: Pt, end: Pt) {
  const unused = strokes.map((stroke) => stroke.points);
  const points = [start];
  let current = start;
  const used = new Set<number>();
  while (used.size < unused.length) {
    let best = -1;
    let reverse = false;
    let gap = Infinity;
    unused.forEach((line, index) => {
      if (used.has(index)) return;
      const d0 = dist(current, line[0]);
      const d1 = dist(current, line[line.length - 1]);
      if (d0 < gap) {
        gap = d0;
        best = index;
        reverse = false;
      }
      if (d1 < gap) {
        gap = d1;
        best = index;
        reverse = true;
      }
    });
    used.add(best);
    const line = reverse ? [...unused[best]].reverse() : unused[best];
    points.push(...line);
    current = line[line.length - 1];
  }
  points.push(end);
  return simplify(points, 1.5);
}

async function main() {
  const plan = JSON.parse(readFileSync(PLAN, "utf8")) as {
    assumptions: string[];
    routes: { id: string; points: Pt[]; kind: string; zones?: string[]; length?: number; from?: string; to?: string; status?: string }[];
    doors: Door[];
    reaches?: unknown;
  };
  const pathFile = JSON.parse(readFileSync(PATHS, "utf8")) as { paths: { id: string; points: Pt[]; width: number; kind: string; added?: boolean }[]; calibration: unknown };
  const sites = plan.doors.map((door) => ({ id: door.id, x: door.position.x, z: door.position.z }));
  const door1 = sites.find((site) => site.id === "D01");
  const door3 = sites.find((site) => site.id === "D03");
  if (!door1 || !door3) throw new Error("Door 1 and door 3 are not in the plan.");

  const arch = await readShot(archFile);
  const wide = await readShot(wideFile);
  console.log(`markers wide ${wide.markers.length} arch ${arch.markers.length}`);
  const wideFit = calibrate(wide.markers, sites);
  const archSites = sites.filter((site) => site.id === "D01" || site.id === "D03");
  const archFit = fitLocked(arch.markers, archSites, wideFit.xform);
  console.log(JSON.stringify({
    wide: { markers: wide.markers.length, residual: Number(wideFit.rms.toFixed(2)), pairs: wideFit.pairs },
    arch: { markers: arch.markers.length, residual: Number(archFit.rms.toFixed(2)), pairs: archFit.pairs, red: arch.red.reduce((s, v) => s + v, 0) },
  }, null, 2));

  const archStrokes = strokesFrom(arch.red, arch.width, arch.height, archFit.xform, "arch");
  const wideStrokes = strokesFrom(wide.red, wide.width, wide.height, wideFit.xform, "connectors");
  const connectors = wideStrokes.filter((stroke) => archStrokes.every((other) => lineLine(stroke.points, other.points) > 8));
  console.log(`arch strokes ${archStrokes.length} connector strokes ${connectors.length}`);
  for (const stroke of [...archStrokes, ...connectors]) {
    console.log(`  ${stroke.source} ${lengthOf(stroke.points).toFixed(1)} ft  ${stroke.points[0].x.toFixed(1)},${stroke.points[0].z.toFixed(1)} -> ${stroke.points.at(-1)!.x.toFixed(1)},${stroke.points.at(-1)!.z.toFixed(1)}`);
  }

  const existing = plan.routes.map((route) => ({ id: route.id, points: route.points, kind: route.kind, zones: route.zones ?? [] }));
  const route13 = chainRoute(archStrokes, door1, door3);
  const added: { id: string; points: Pt[]; kind: "main" | "branch" | "link"; width: number; joins: string[]; note: string }[] = [{
    id: "P19",
    points: route13,
    kind: "link",
    width: 8,
    joins: ["D01", "D03"],
    note: "The two arch strokes, joined through the wall where the strokes do not meet, from door 1 to door 3.",
  }];
  connectors.forEach((stroke, index) => {
    const near = existing.filter((route) => lineLine(stroke.points, route.points) <= 6).map((route) => route.id);
    const nearDoors = sites.filter((site) => pointLine(site, stroke.points) <= 6).map((site) => site.id);
    added.push({
      id: `P${20 + index}`,
      points: simplify(stroke.points, 1.5),
      kind: lengthOf(stroke.points) >= 70 ? "main" : "branch",
      width: 8,
      joins: [...new Set([...near, ...nearDoors])],
      note: "",
    });
  });

  const zones = loadZones();
  const zoneName = (x: number, z: number) => {
    const hits = zones.filter((zone) => inside(zone.points, x, z));
    const named = hits.filter((zone) => zone.rooms.some((room) => room !== "Studio block"));
    const zone = (named[0] ?? hits[0]);
    if (!zone) return "outside a named zone";
    const programs = zone.rooms.filter((room) => room !== "Studio block");
    return `${zone.name} · ${programs.length ? programs.join(", ") : "no assigned program"}`;
  };
  const zoneList = (points: Pt[]) => [...new Set(resample(points, 3).map((point) => zoneName(point.x, point.z)))];

  const network = [
    ...existing.map((route) => ({ ...route, added: false })),
    ...added.map((route) => ({ id: route.id, points: route.points, kind: route.kind, zones: zoneList(route.points), added: true })),
  ];

  const field = buildField();
  const cellAt = (x: number, z: number) => {
    const cx = Math.floor((x - field.originX) / 0.5);
    const cz = Math.floor((z - field.originZ) / 0.5);
    if (cx < 0 || cz < 0 || cx >= field.nx || cz >= field.nz) return -1;
    return cx + field.nx * cz;
  };
  const wallNear = (x: number, z: number, radius: number) => {
    let component = 0;
    let nearest = radius;
    let hit = { x, z };
    const reach = Math.ceil(radius / 0.5);
    for (let dz = -reach; dz <= reach; dz += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      const gap = Math.hypot(dx, dz) * 0.5;
      if (gap > nearest) continue;
      const cell = cellAt(x + dx * 0.5, z + dz * 0.5);
      if (cell < 0 || !field.wall[cell] || !field.component[cell]) continue;
      nearest = gap;
      component = field.component[cell];
      hit = { x: x + dx * 0.5, z: z + dz * 0.5 };
    }
    return component ? { component, ...hit, gap: nearest } : null;
  };

  const fresh: Door[] = [];
  for (const route of network) {
    if (route.kind === "entrance") continue;
    const samples = resample(route.points, 0.5);
    let run: { x: number; z: number; component: number; tx: number; tz: number }[] = [];
    const flush = () => {
      if (!run.length) return;
      const along = run.reduce((sum, item, index) => index === 0 ? 0 : sum + Math.hypot(item.x - run[index - 1].x, item.z - run[index - 1].z), 0);
      if (along > 18) {
        run = [];
        return;
      }
      const mid = run[Math.floor(run.length / 2)];
      const tangent = Math.hypot(mid.tx, mid.tz) || 1;
      const main = route.kind === "main" || route.kind === "link";
      fresh.push({
        id: "",
        status: "proposed",
        from: "",
        to: "",
        position: { x: Number(mid.x.toFixed(2)), y: 0, z: Number(mid.z.toFixed(2)) },
        direction: { x: Number((mid.tx / tangent).toFixed(3)), z: Number((mid.tz / tangent).toFixed(3)) },
        width: main ? 8 : 5,
        height: main ? 10 : 8,
        kind: main ? "main" : "secondary",
        component: String(mid.component).padStart(2, "0"),
        route: route.id,
        fromZone: "",
        toZone: "",
      });
      run = [];
    };
    for (let index = 1; index < samples.length; index += 1) {
      const hit = wallNear(samples[index].x, samples[index].z, 1.6);
      if (!hit) {
        flush();
        continue;
      }
      run.push({ x: hit.x, z: hit.z, component: hit.component, tx: samples[index].x - samples[index - 1].x, tz: samples[index].z - samples[index - 1].z });
    }
    flush();
  }

  const kept: Door[] = plan.doors.map((door) => ({ ...door }));
  const parent = fresh.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  for (let a = 0; a < fresh.length; a += 1) for (let b = a + 1; b < fresh.length; b += 1) {
    if (dist(fresh[a].position, fresh[b].position) <= 8) parent[find(b)] = find(a);
  }
  const groups = new Map<number, Door[]>();
  fresh.forEach((door, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), door]);
  });
  let nextId = 7;
  const doors: Door[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "main" ? -1 : 1));
    const door = { ...group[0] };
    const prior = kept.find((item) => dist(item.position, door.position) <= 8);
    if (prior) {
      if (door.kind === "main" && prior.kind === "secondary") {
        prior.kind = "main";
        prior.width = 8;
        prior.height = 10;
      }
      doors.push(prior);
      kept.splice(kept.indexOf(prior), 1);
      continue;
    }
    door.id = `D${String(nextId).padStart(2, "0")}`;
    nextId += 1;
    const samples = resample(network.find((route) => route.id === door.route)?.points ?? [], 0.5);
    let nearest = 0;
    let bestGap = Infinity;
    samples.forEach((sample, index) => {
      const gap = dist(sample, door.position);
      if (gap < bestGap) {
        bestGap = gap;
        nearest = index;
      }
    });
    const clear = (sample: Pt) => {
      const cell = cellAt(sample.x, sample.z);
      return cell < 0 || !field.wall[cell];
    };
    const before = [...samples.slice(0, nearest)].reverse().find(clear);
    const after = samples.slice(nearest + 1).find(clear);
    door.fromZone = before ? zoneName(before.x, before.z) : zoneName(door.position.x, door.position.z);
    door.toZone = after ? zoneName(after.x, after.z) : door.fromZone;
    door.from = door.fromZone;
    door.to = door.toZone;
    doors.push(door);
  }
  for (const prior of kept) doors.push(prior);
  doors.sort((a, b) => a.id.localeCompare(b.id));

  const touches = (a: Pt[], b: Pt[]) => lineLine(a, b) <= 6 || dist(a[0], b[0]) <= 6 || dist(a[0], b[b.length - 1]) <= 6 || dist(a[a.length - 1], b[0]) <= 6 || dist(a[a.length - 1], b[b.length - 1]) <= 6;
  const sameDoor = (a: Pt[], b: Pt[]) => doors.some((door) => pointLine(door.position, a) <= 6 && pointLine(door.position, b) <= 6);
  const parentPath = network.map((_, index) => index);
  const findPath = (index: number): number => (parentPath[index] === index ? index : (parentPath[index] = findPath(parentPath[index])));
  for (let a = 0; a < network.length; a += 1) for (let b = a + 1; b < network.length; b += 1) {
    if (network[a].kind === "entrance" || network[b].kind === "entrance") continue;
    if (touches(network[a].points, network[b].points) || sameDoor(network[a].points, network[b].points)) parentPath[findPath(b)] = findPath(a);
  }
  const componentIds = new Map<number, string[]>();
  network.forEach((route, index) => {
    if (route.kind === "entrance") return;
    const root = findPath(index);
    componentIds.set(root, [...(componentIds.get(root) ?? []), route.id]);
  });

  const dangling: { path: string; x: number; z: number; gap: number; nearest: string }[] = [];
  for (const route of network) {
    if (route.kind === "entrance" || route.points.length < 2) continue;
    for (const end of [route.points[0], route.points[route.points.length - 1]]) {
      const others = network.filter((item) => item.id !== route.id && item.kind !== "entrance");
      let gap = Infinity;
      let nearest = "";
      for (const other of others) {
        const next = pointLine(end, other.points);
        if (next < gap) {
          gap = next;
          nearest = other.id;
        }
      }
      const doorGap = doors.reduce((best, door) => Math.min(best, dist(end, door.position)), Infinity);
      const wall = wallNear(end.x, end.z, 6);
      const cell = cellAt(end.x, end.z);
      const open = cell >= 0 && field.floor[cell] && !field.wall[cell];
      if (open && gap > 6 && doorGap > 6 && !wall) dangling.push({ path: route.id, x: Number(end.x.toFixed(1)), z: Number(end.z.toFixed(1)), gap: Number(gap.toFixed(1)), nearest });
    }
  }

  const linked = (ax: number, az: number, bx: number, bz: number) => {
    const nearest = (x: number, z: number) => {
      let best = -1;
      let bestDist = 40 * 40;
      const cx = Math.floor((x - field.originX) / 0.5);
      const cz = Math.floor((z - field.originZ) / 0.5);
      for (let dz = -40; dz <= 40; dz += 1) for (let dx = -40; dx <= 40; dx += 1) {
        const nx0 = cx + dx;
        const nz0 = cz + dz;
        if (nx0 < 0 || nz0 < 0 || nx0 >= field.nx || nz0 >= field.nz) continue;
        const index = nx0 + field.nx * nz0;
        if (!field.eroded[index]) continue;
        const gap = dx * dx + dz * dz;
        if (gap < bestDist) {
          bestDist = gap;
          best = index;
        }
      }
      return best;
    };
    const start = nearest(ax, az);
    const goal = nearest(bx, bz);
    if (start < 0 || goal < 0) return false;
    if (start === goal) return true;
    const seen = new Uint8Array(field.floor.length);
    const queue = [start];
    seen[start] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      const current = queue[head];
      if (current === goal) return true;
      const x = current % field.nx;
      const z = Math.floor(current / field.nx);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx0 = x + dx;
        const nz0 = z + dz;
        if (nx0 < 0 || nz0 < 0 || nx0 >= field.nx || nz0 >= field.nz) continue;
        const next = nx0 + field.nx * nz0;
        if (seen[next] || !field.eroded[next]) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    return false;
  };
  for (const door of doors) clearDoor(field, door);
  erode(field);
  const door1Reaches3 = linked(door1.x, door1.z, door3.x, door3.z);
  const bio = network.find((route) => route.zones.some((zone) => zone.includes("Biological Research")));
  const lobby = network.find((route) => route.zones.some((zone) => zone.includes("Private Staff Lobby")));
  const bioReachesLobby = bio && lobby ? linked(bio.points[0].x, bio.points[0].z, lobby.points[0].x, lobby.points[0].z) : false;
  const bioComponent = bio ? [...componentIds.values()].find((ids) => ids.includes(bio.id)) : [];
  const lobbyInBioComponent = lobby ? (bioComponent ?? []).includes(lobby.id) : false;

  const round = (points: Pt[]) => points.map((point) => ({ x: Number(point.x.toFixed(2)), z: Number(point.z.toFixed(2)) }));
  pathFile.paths = pathFile.paths.filter((item) => !item.added);
  for (const route of added) {
    pathFile.paths.push({ id: route.id, points: round(route.points), width: 8, kind: route.kind, added: true });
  }
  writeFileSync(PATHS, `${JSON.stringify(pathFile, null, 2)}\n`);

  const routes = [
    ...plan.routes.filter((route) => !String(route.id).startsWith("P19") && !added.some((item) => item.id === route.id)),
    ...added.map((route) => ({
      id: route.id,
      from: zoneList(route.points)[0] ?? "",
      to: zoneList(route.points).at(-1) ?? "",
      status: "proposed",
      kind: route.kind,
      added: true,
      length: Number(lengthOf(route.points).toFixed(1)),
      points: round(route.points),
      zones: zoneList(route.points),
      joins: route.joins,
      note: route.note,
    })),
  ];
  const nextPlan = {
    ...plan,
    contract: "circulation-plan-v2.1",
    assumptions: [
      ...plan.assumptions,
      "Pass 2 adds the new red strokes. P19 is the arch route from door 1 to door 3, including the wall gap between the two strokes. The other added paths are the connector strokes. No other links were added.",
    ],
    routes,
    doors: doors.map((door) => ({ ...door, fromName: door.fromZone, toName: door.toZone })),
    continuity: {
      components: [...componentIds.values()],
      dangling,
      door1ReachesDoor3: door1Reaches3,
      biologicalResearchReachesPrivateStaffLobby: bioReachesLobby,
      samePathComponent: lobbyInBioComponent,
    },
  };
  writeFileSync(PLAN, `${JSON.stringify(nextPlan, null, 2)}\n`);

  const lines = [
    "# Circulation plan v2.1",
    "",
    "Pass 2 adds the new red strokes. The earlier paths stay. P19 links door 1 to door 3.",
    "",
    `Wide-view calibration residual ${wideFit.rms.toFixed(2)} ft. Arch-view residual ${archFit.rms.toFixed(2)} ft.`,
    "",
    "## Added paths",
    "",
    ...added.map((route) => `${route.id} (${route.kind}, ${lengthOf(route.points).toFixed(0)} ft) joins ${route.joins.join(", ") || "no path within 6 ft"}. ${route.note}`.trim()),
    "",
    "## Components",
    "",
    ...[...componentIds.values()].map((ids, index) => `${index + 1}. ${ids.join(", ")}`),
    "",
    "## Dangling ends",
    "",
    ...(dangling.length ? dangling.map((end) => `${end.path} at ${end.x}, ${end.z}, ${end.gap} ft from ${end.nearest}`) : ["None."]),
    "",
    `Door 1 reaches door 3 on a 4 ft route: ${door1Reaches3 ? "yes" : "no"}.`,
    `Biological Research Lab reaches the Private Staff Lobby on a 4 ft route: ${bioReachesLobby ? "yes" : "no"}.`,
    "",
    "## Doors",
    "",
    "| Id | Kind | From | To | Component | Position | Route |",
    "|---|---|---|---|---|---|---|",
    ...doors.map((door) => `| ${door.id} | ${door.kind} | ${door.fromZone} | ${door.toZone} | ${door.component} | ${door.position.x}, ${door.position.z} | ${door.route} |`),
    "",
  ];
  writeFileSync(MARKDOWN, lines.join("\n"));
  console.log(JSON.stringify({
    added: added.map((route) => ({ id: route.id, joins: route.joins, length: Number(lengthOf(route.points).toFixed(1)) })),
    components: [...componentIds.values()],
    dangling,
    doors: doors.map((door) => door.id),
    door1ReachesDoor3: door1Reaches3,
    biologicalResearchReachesPrivateStaffLobby: bioReachesLobby,
  }, null, 2));
}

const calledDirectly = process.argv[1] && path.resolve(process.argv[1]).includes("circulation-pass2");
if (calledDirectly) {
  if (!archFile || !wideFile) throw new Error("Usage: tsx scripts/circulation-pass2.ts <arch.png> <connectors.png>");
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
