/**
 * Trace the red circulation sketch into site coordinates and replace the plan.
 * The numbered door markers calibrate a similarity from image pixels to site x, z.
 *
 * Usage: npx tsx scripts/trace-circulation-sketch.ts <screenshot.png>
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { buildField, type Door } from "./circulation-plan";

const ROOT = process.cwd();
const PLAN = path.join(ROOT, "data", "interpretation", "circulation-plan.json");
const PATHS = path.join(ROOT, "data", "interpretation", "circulation-paths.json");
const MARKDOWN = path.join(ROOT, "data", "interpretation", "circulation-plan.md");
const DEBUG = path.join(ROOT, "data", "interpretation", "circulation-sketch-fit.png");

type Pt = { x: number; z: number };
type Pix = { x: number; y: number };
type Xform = { a: number; b: number; tx: number; tz: number; flip: boolean };

const sketch = process.argv[2];
if (!sketch) throw new Error("Usage: tsx scripts/trace-circulation-sketch.ts <screenshot.png>");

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

function components(mask: Uint8Array, width: number, height: number, minArea: number, maxArea: number) {
  const seen = new Uint8Array(mask.length);
  const found: { pixels: number[]; cx: number; cy: number }[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const pixels: number[] = [];
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const current = stack.pop() as number;
      pixels.push(current);
      const x = current % width;
      const y = Math.floor(current / width);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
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
    }
    if (pixels.length < minArea || pixels.length > maxArea) continue;
    let sx = 0;
    let sy = 0;
    for (const pixel of pixels) {
      sx += pixel % width;
      sy += Math.floor(pixel / width);
    }
    found.push({ pixels, cx: sx / pixels.length, cy: sy / pixels.length });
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
      for (let y = 1; y < height - 1; y += 1) {
        for (let x = 1; x < width - 1; x += 1) {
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
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (!dx && !dy) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = nx + width * ny;
      if (img[next]) found.push(next);
    }
  }
  return found;
}

function traceSkeleton(img: Uint8Array, width: number, height: number) {
  const degree = new Map<number, number[]>();
  for (let index = 0; index < img.length; index += 1) {
    if (img[index]) degree.set(index, neighborsOf(index, img, width, height));
  }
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
  for (const [index, nbrs] of degree) {
    for (const next of nbrs) if (!used.has(key(index, next))) chains.push(walk(index, next));
  }
  return chains.filter((chain) => chain.length >= 4);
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
    const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    for (let index = from + 1; index < to; index += 1) {
      const point = points[index];
      const dist = Math.abs((b.x - a.x) * (a.z - point.z) - (a.x - point.x) * (b.z - a.z)) / length;
      if (dist > distance) {
        distance = dist;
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

function lengthOf(points: Pt[]) {
  let length = 0;
  for (let index = 1; index < points.length; index += 1) length += Math.hypot(points[index].x - points[index - 1].x, points[index].z - points[index - 1].z);
  return length;
}

function resample(points: Pt[], step: number) {
  if (points.length < 2) return points;
  const out = [points[0]];
  let carried = 0;
  for (let index = 1; index < points.length; index += 1) {
    let ax = points[index - 1].x;
    let az = points[index - 1].z;
    let remain = Math.hypot(points[index].x - ax, points[index].z - az);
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
  if (Math.hypot(out[out.length - 1].x - last.x, out[out.length - 1].z - last.z) > step * 0.4) out.push(last);
  return out;
}

async function main() {
  const archive = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "circulation-plan-v1.json"), "utf8")) as { doors: Door[] };
  const sites: { id: string; x: number; z: number }[] = [];
  for (const door of archive.doors) {
    if (sites.some((site) => Math.hypot(site.x - door.position.x, site.z - door.position.z) < 1)) continue;
    sites.push({ id: door.id, x: door.position.x, z: door.position.z });
  }
  const { data, info } = await sharp(sketch).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const width = info.width;
  const height = info.height;
  const yellow = new Uint8Array(width * height);
  const red = new Uint8Array(width * height);
  const grey = new Uint8Array(width * height);
  for (let index = 0; index < width * height; index += 1) {
    const r = data[index * 4];
    const g = data[index * 4 + 1];
    const b = data[index * 4 + 2];
    if (r > 145 && g > 115 && b < 180 && g > r * 0.65 && r - b > 25 && g - b > 15 && r - g < 90) yellow[index] = 1;
    if (r > 130 && g < 130 && b < 130 && r > g + 45 && r > b + 45) red[index] = 1;
    const luma = 0.3 * r + 0.5 * g + 0.2 * b;
    if (luma > 90 && luma < 210 && r < g + 25) grey[index] = 1;
  }
  const dark = new Uint8Array(width * height);
  for (let index = 0; index < width * height; index += 1) {
    const r = data[index * 4];
    const g = data[index * 4 + 1];
    const b = data[index * 4 + 2];
    if (r < 55 && g < 55 && b < 55) dark[index] = 1;
  }
  const digits = components(yellow, width, height, 6, 180);
  const usedDigit = new Uint8Array(digits.length);
  const markers: Pix[] = [];
  for (let index = 0; index < digits.length; index += 1) {
    if (usedDigit[index]) continue;
    const group = [index];
    usedDigit[index] = 1;
    for (let other = index + 1; other < digits.length; other += 1) {
      if (usedDigit[other]) continue;
      if (Math.hypot(digits[index].cx - digits[other].cx, digits[index].cy - digits[other].cy) > 14) continue;
      usedDigit[other] = 1;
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
    for (let dy = -11; dy <= 11; dy += 1) {
      for (let dx = -11; dx <= 11; dx += 1) {
        if (dx * dx + dy * dy > 121) continue;
        const x = Math.round(cx + dx);
        const y = Math.round(cy + dy);
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        if (dark[x + width * y]) disk += 1;
      }
    }
    if (disk < 40 || count > 220) continue;
    markers.push({ x: cx, y: cy });
  }

  console.log(`markers ${markers.length} sites ${sites.length} red ${red.reduce((sum, value) => sum + value, 0)}`);
  let best: { xform: Xform; rms: number; pairs: { id: string; pix: Pix; residual: number }[] } | null = null;
  const pairOf = (xform: Xform) => {
    const pool = sites.map((site) => ({ ...site }));
    const pairs: { id: string; pix: Pix; site: Pt; residual: number }[] = [];
    for (const marker of markers) {
      const site = apply(xform, marker);
      let pick = -1;
      let dist = 12;
      for (let index = 0; index < pool.length; index += 1) {
        const gap = Math.hypot(pool[index].x - site.x, pool[index].z - site.z);
        if (gap < dist) {
          dist = gap;
          pick = index;
        }
      }
      if (pick < 0) continue;
      pairs.push({ id: pool[pick].id, pix: marker, site: { x: pool[pick].x, z: pool[pick].z }, residual: dist });
      pool.splice(pick, 1);
    }
    return pairs;
  };
  for (const flip of [false, true]) {
    for (let i = 0; i < markers.length; i += 1) {
      for (let j = i + 1; j < markers.length; j += 1) {
        const span = Math.hypot(markers[i].x - markers[j].x, markers[i].y - markers[j].y);
        if (span < 40) continue;
        for (let a = 0; a < sites.length; a += 3) {
          for (let b = a + 1; b < sites.length; b += 2) {
            const siteSpan = Math.hypot(sites[a].x - sites[b].x, sites[a].z - sites[b].z);
            if (siteSpan < 30) continue;
            const scaleGuess = siteSpan / span;
            if (scaleGuess < 0.15 || scaleGuess > 2.5) continue;
            for (const order of [0, 1]) {
              const first = order ? sites[b] : sites[a];
              const second = order ? sites[a] : sites[b];
              const seed = fitLinear(
                [
                  { pix: markers[i], site: first },
                  { pix: markers[j], site: second },
                ],
                flip,
              );
              if (!seed) continue;
              const scale = Math.hypot(seed.a, seed.b);
              if (scale < 0.05 || scale > 4) continue;
              const pairs = pairOf(seed);
              if (pairs.length < 8) continue;
              const refined = fitLinear(pairs, flip);
              if (!refined) continue;
              const scored = pairOf(refined);
              if (scored.length < 8) continue;
              const rms = Math.sqrt(scored.reduce((sum, pair) => sum + pair.residual ** 2, 0) / scored.length);
              if (!best || scored.length > best.pairs.length || (scored.length === best.pairs.length && rms < best.rms)) {
                best = { xform: refined, rms, pairs: scored.map((pair) => ({ id: pair.id, pix: pair.pix, residual: pair.residual })) };
              }
            }
          }
        }
      }
    }
  }
  if (!best) throw new Error(`No calibration. Markers ${markers.length}, sites ${sites.length}.`);

  const closed = new Uint8Array(red.length);
  for (let y = 2; y < height - 2; y += 1) {
    for (let x = 2; x < width - 2; x += 1) {
      let on = 0;
      for (let dy = -2; dy <= 2 && !on; dy += 1) for (let dx = -2; dx <= 2; dx += 1) if (dx * dx + dy * dy <= 4 && red[x + dx + width * (y + dy)]) on = 1;
      closed[x + width * y] = on;
    }
  }
  const skeleton = thin(closed, width, height);
  const degree1: number[] = [];
  for (let index = 0; index < skeleton.length; index += 1) {
    if (skeleton[index] && neighborsOf(index, skeleton, width, height).length === 1) degree1.push(index);
  }
  const tipDir = (index: number) => {
    const nbrs = neighborsOf(index, skeleton, width, height);
    let x = index % width;
    let y = Math.floor(index / width);
    let previous = index;
    let current = nbrs[0] ?? index;
    for (let step = 0; step < 6 && current !== previous; step += 1) {
      const next = neighborsOf(current, skeleton, width, height).find((item) => item !== previous);
      previous = current;
      current = next ?? current;
      x = previous % width;
      y = Math.floor(previous / width);
    }
    const dx = (index % width) - x;
    const dy = Math.floor(index / width) - y;
    const span = Math.hypot(dx, dy) || 1;
    return { x: dx / span, y: dy / span };
  };
  for (let left = 0; left < degree1.length; left += 1) {
    for (let right = left + 1; right < degree1.length; right += 1) {
      const ax = degree1[left] % width;
      const ay = Math.floor(degree1[left] / width);
      const bx = degree1[right] % width;
      const by = Math.floor(degree1[right] / width);
      const gap = Math.hypot(ax - bx, ay - by);
      if (gap < 2 || gap > 12) continue;
      const da = tipDir(degree1[left]);
      const db = tipDir(degree1[right]);
      const toward = { x: (bx - ax) / gap, y: (by - ay) / gap };
      if (da.x * toward.x + da.y * toward.y < 0.4) continue;
      if (db.x * -toward.x + db.y * -toward.y < 0.4) continue;
      const steps = Math.ceil(gap);
      for (let step = 0; step <= steps; step += 1) {
        const x = Math.round(ax + (bx - ax) * (step / steps));
        const y = Math.round(ay + (by - ay) * (step / steps));
        skeleton[x + width * y] = 1;
      }
    }
  }
  const chains = traceSkeleton(skeleton, width, height).filter((chain) => chain.length >= 4);
  console.log(`skeleton chains ${chains.length}`);
  const greyNear = (pix: Pix) => {
    let count = 0;
    for (let dy = -6; dy <= 6; dy += 1) {
      for (let dx = -6; dx <= 6; dx += 1) {
        const x = Math.round(pix.x + dx);
        const y = Math.round(pix.y + dy);
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        if (grey[x + width * y]) count += 1;
      }
    }
    return count > 12;
  };
  const xform = best.xform;
  const pieces = chains.map((chain) => chain.map((index) => ({ x: index % width, y: Math.floor(index / width) })));
  const outward = (pixels: Pix[], atStart: boolean) => {
    const tip = atStart ? pixels[0] : pixels[pixels.length - 1];
    const back = atStart ? pixels[Math.min(6, pixels.length - 1)] : pixels[Math.max(0, pixels.length - 7)];
    const span = Math.hypot(tip.x - back.x, tip.y - back.y) || 1;
    return { x: (tip.x - back.x) / span, y: (tip.y - back.y) / span };
  };
  const nextPiece = new Map<string, { piece: number; flip: boolean }>();
  const endsAt = new Map<string, { piece: number; atStart: boolean; dir: Pix }[]>();
  pieces.forEach((pixels, piece) => {
    for (const atStart of [true, false]) {
      const tip = atStart ? pixels[0] : pixels[pixels.length - 1];
      const key = `${Math.round(tip.x / 4)}:${Math.round(tip.y / 4)}`;
      const list = endsAt.get(key) ?? [];
      list.push({ piece, atStart, dir: outward(pixels, atStart) });
      endsAt.set(key, list);
    }
  });
  for (const ends of endsAt.values()) {
    const open = new Set(ends.map((_, index) => index));
    while (open.size >= 2) {
      let bestPair: [number, number] | null = null;
      let bestDot = -0.15;
      for (const left of open) {
        for (const right of open) {
          if (right <= left || ends[left].piece === ends[right].piece) continue;
          const dot = ends[left].dir.x * ends[right].dir.x + ends[left].dir.y * ends[right].dir.y;
          if (dot < bestDot) {
            bestDot = dot;
            bestPair = [left, right];
          }
        }
      }
      if (!bestPair) break;
      open.delete(bestPair[0]);
      open.delete(bestPair[1]);
      const a = ends[bestPair[0]];
      const b = ends[bestPair[1]];
      nextPiece.set(`${a.piece}:${a.atStart ? "s" : "e"}`, { piece: b.piece, flip: b.atStart });
      nextPiece.set(`${b.piece}:${b.atStart ? "s" : "e"}`, { piece: a.piece, flip: a.atStart });
    }
  }
  const usedPiece = new Uint8Array(pieces.length);
  const follow = (piece: number, enteredAtStart: boolean): Pix[] => {
    if (usedPiece[piece]) return [];
    usedPiece[piece] = 1;
    const pixels = enteredAtStart ? pieces[piece] : [...pieces[piece]].reverse();
    const exitAtStart = !enteredAtStart;
    const link = nextPiece.get(`${piece}:${exitAtStart ? "s" : "e"}`);
    if (!link || usedPiece[link.piece]) return pixels;
    return pixels.concat(follow(link.piece, link.flip));
  };
  const joined: Pix[][] = [];
  for (let start = 0; start < pieces.length; start += 1) {
    if (usedPiece[start]) continue;
    const forward = follow(start, true);
    const backLink = nextPiece.get(`${start}:s`);
    const backward = backLink && !usedPiece[backLink.piece] ? follow(backLink.piece, backLink.flip).reverse() : [];
    const pixels = backward.concat(forward);
    if (pixels.length >= 4) joined.push(pixels);
  }
  console.log(`joined strokes ${joined.length} from ${pieces.length} pieces`);
  const rawPaths = joined.map((pixels) => {
    const points = simplify(pixels.map((pix) => apply(xform, pix)), 1.5);
    return { pixels, points, outsideStart: !greyNear(pixels[0]), outsideEnd: !greyNear(pixels[pixels.length - 1]) };
  }).filter((path) => lengthOf(path.points) >= 8);

  const arrowTips = rawPaths
    .flatMap((path, index) => [
      { index, y: path.pixels[0].y, atStart: true, outside: path.outsideStart },
      { index, y: path.pixels[path.pixels.length - 1].y, atStart: false, outside: path.outsideEnd },
    ])
    .filter((tip) => tip.outside || tip.y < height * 0.28)
    .sort((a, b) => a.y - b.y)
    .slice(0, 2);
  const splitPaths: typeof rawPaths = [];
  const entranceIndex = new Set<number>();
  rawPaths.forEach((path, index) => {
    const tip = arrowTips.find((item) => item.index === index);
    if (!tip) {
      splitPaths.push(path);
      return;
    }
    const pixels = tip.atStart ? path.pixels : [...path.pixels].reverse();
    let cut = pixels.findIndex((pix, pixIndex) => pixIndex > 8 && greyNear(pix));
    if (cut < 0) cut = pixels.length;
    const head = pixels.slice(0, Math.max(cut, 4));
    const tail = pixels.slice(Math.max(cut - 1, 0));
    const toPath = (line: Pix[]) => ({
      pixels: line,
      points: simplify(line.map((pix) => apply(xform, pix)), 1.5),
      outsideStart: !greyNear(line[0]),
      outsideEnd: !greyNear(line[line.length - 1]),
    });
    entranceIndex.add(splitPaths.length);
    splitPaths.push(toPath(head));
    if (tail.length >= 8 && lengthOf(toPath(tail).points) >= 8) splitPaths.push(toPath(tail));
  });
  const entrance = entranceIndex;

  const imageY = (point: Pt) => {
    const dx = point.x - xform.tx;
    const dz = point.z - xform.tz;
    const det = xform.a * xform.a + xform.b * xform.b || 1;
    const py = (xform.a * dz - xform.b * dx) / det;
    return xform.flip ? -py : py;
  };
  const occupied = new Map<string, { ix: number; iz: number; y: number }>();
  let minIx = Infinity;
  let maxIx = -Infinity;
  let minIz = Infinity;
  let maxIz = -Infinity;
  for (let index = 0; index < red.length; index += 1) {
    if (!red[index]) continue;
    const point = apply(xform, { x: index % width, y: Math.floor(index / width) });
    const ix = Math.round(point.x / 2);
    const iz = Math.round(point.z / 2);
    const key = `${ix}:${iz}`;
    const y = Math.floor(index / width);
    const prior = occupied.get(key);
    if (!prior || y < prior.y) occupied.set(key, { ix, iz, y });
    minIx = Math.min(minIx, ix);
    maxIx = Math.max(maxIx, ix);
    minIz = Math.min(minIz, iz);
    maxIz = Math.max(maxIz, iz);
  }
  const pad = 3;
  const ox = minIx - pad;
  const oz = minIz - pad;
  const gw = maxIx - minIx + pad * 2 + 1;
  const gh = maxIz - minIz + pad * 2 + 1;
  const grid = new Uint8Array(gw * gh);
  const cellY = new Float32Array(gw * gh);
  cellY.fill(1e9);
  for (const cell of occupied.values()) {
    const slot = cell.ix - ox + gw * (cell.iz - oz);
    grid[slot] = 1;
    cellY[slot] = Math.min(cellY[slot], cell.y);
  }
  const dilated = Uint8Array.from(grid);
  for (let z = 1; z < gh - 1; z += 1) {
    for (let x = 1; x < gw - 1; x += 1) {
      if (grid[x + gw * z]) continue;
      for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) if (grid[x + dx + gw * (z + dz)]) dilated[x + gw * z] = 1;
    }
  }
  const siteChains = traceSkeleton(thin(dilated, gw, gh), gw, gh).filter((chain) => chain.length >= 3);
  console.log(`site chains ${siteChains.length}`);
  const sitePieces = siteChains.map((chain) => chain.map((index) => {
    const point = { x: (ox + (index % gw)) * 2, z: (oz + Math.floor(index / gw)) * 2 };
    return { ...point, y: cellY[index] < 1e8 ? cellY[index] : imageY(point) };
  }));
  const siteEnds = new Map<string, { piece: number; atStart: boolean; dir: Pt }[]>();
  const siteNext = new Map<string, { piece: number; atStart: boolean }>();
  sitePieces.forEach((pixels, piece) => {
    for (const atStart of [true, false]) {
      const tip = atStart ? pixels[0] : pixels[pixels.length - 1];
      const back = atStart ? pixels[Math.min(3, pixels.length - 1)] : pixels[Math.max(0, pixels.length - 4)];
      const span = Math.hypot(tip.x - back.x, tip.z - back.z) || 1;
      const key = `${Math.round(tip.x / 4)}:${Math.round(tip.z / 4)}`;
      const list = siteEnds.get(key) ?? [];
      list.push({ piece, atStart, dir: { x: (tip.x - back.x) / span, z: (tip.z - back.z) / span } });
      siteEnds.set(key, list);
    }
  });
  for (const ends of siteEnds.values()) {
    const open = new Set(ends.map((_, index) => index));
    while (open.size >= 2) {
      let pair: [number, number] | null = null;
      let bestDot = -0.2;
      for (const left of open) for (const right of open) {
        if (right <= left || ends[left].piece === ends[right].piece) continue;
        const dot = ends[left].dir.x * ends[right].dir.x + ends[left].dir.z * ends[right].dir.z;
        if (dot < bestDot) {
          bestDot = dot;
          pair = [left, right];
        }
      }
      if (!pair) break;
      open.delete(pair[0]);
      open.delete(pair[1]);
      siteNext.set(`${ends[pair[0]].piece}:${ends[pair[0]].atStart ? "s" : "e"}`, { piece: ends[pair[1]].piece, atStart: ends[pair[1]].atStart });
      siteNext.set(`${ends[pair[1]].piece}:${ends[pair[1]].atStart ? "s" : "e"}`, { piece: ends[pair[0]].piece, atStart: ends[pair[0]].atStart });
    }
  }
  const usedSite = new Uint8Array(sitePieces.length);
  const followSite = (piece: number, atStart: boolean): { x: number; z: number; y: number }[] => {
    if (usedSite[piece]) return [];
    usedSite[piece] = 1;
    const pixels = atStart ? sitePieces[piece] : [...sitePieces[piece]].reverse();
    const link = siteNext.get(`${piece}:${atStart ? "e" : "s"}`);
    if (!link || usedSite[link.piece]) return pixels;
    return pixels.concat(followSite(link.piece, link.atStart));
  };
  const siteStrokes: { points: Pt[]; y0: number; y1: number }[] = [];
  for (let start = 0; start < sitePieces.length; start += 1) {
    if (usedSite[start]) continue;
    const forward = followSite(start, true);
    const back = siteNext.get(`${start}:s`);
    const backward = back && !usedSite[back.piece] ? followSite(back.piece, back.atStart).reverse() : [];
    const pixels = backward.concat(forward);
    const points = simplify(pixels.map((point) => ({ x: point.x, z: point.z })), 3);
    if (lengthOf(points) < 12) continue;
    siteStrokes.push({ points, y0: pixels[0]?.y ?? 1e9, y1: pixels[pixels.length - 1]?.y ?? 1e9 });
  }
  console.log(`site strokes ${siteStrokes.length}`);
  const rankedTips = siteStrokes.flatMap((stroke, index) => [
    { index, y: stroke.y0, atStart: true },
    { index, y: stroke.y1, atStart: false },
  ]).sort((a, b) => a.y - b.y).slice(0, 2);
  const cutFrom = (points: Pt[], atStart: boolean) => {
    const line = resample(atStart ? points : [...points].reverse(), 2);
    let covered = 0;
    let cut = Math.max(1, line.length - 1);
    for (let index = 1; index < line.length; index += 1) {
      covered += Math.hypot(line[index].x - line[index - 1].x, line[index].z - line[index - 1].z);
      if (covered >= 28) {
        cut = index;
        break;
      }
    }
    return { head: line.slice(0, cut + 1), tail: line.slice(cut) };
  };
  const traced: { points: Pt[]; kind: "entrance" | "main" | "branch" }[] = [];
  siteStrokes.forEach((stroke, index) => {
    const tip = rankedTips.find((item) => item.index === index);
    if (!tip) {
      traced.push({ points: stroke.points, kind: lengthOf(stroke.points) >= 80 ? "main" : "branch" });
      return;
    }
    const parts = cutFrom(stroke.points, tip.atStart);
    traced.push({ points: parts.head, kind: "entrance" });
    if (lengthOf(parts.tail) >= 12) traced.push({ points: parts.tail, kind: lengthOf(parts.tail) >= 80 ? "main" : "branch" });
  });
  const paths = traced.map((path, index) => ({
    id: `P${String(index + 1).padStart(2, "0")}`,
    points: path.points.map((point) => ({ x: Number(point.x.toFixed(2)), z: Number(point.z.toFixed(2)) })),
    width: 8,
    kind: path.kind,
    length: Number(lengthOf(path.points).toFixed(1)),
  }));

  const field = buildField();
  const cellAt = (x: number, z: number) => {
    const cx = Math.floor((x - field.originX) / 0.5);
    const cz = Math.floor((z - field.originZ) / 0.5);
    if (cx < 0 || cz < 0 || cx >= field.nx || cz >= field.nz) return -1;
    return cx + field.nx * cz;
  };
  const nearWall = [0, 0, 0, 0];
  for (const route of paths) {
    for (const sample of resample(route.points, 2)) {
      let nearest = 99;
      for (let dz = -16; dz <= 16; dz += 1) {
        for (let dx = -16; dx <= 16; dx += 1) {
          const cell = cellAt(sample.x + dx * 0.5, sample.z + dz * 0.5);
          if (cell < 0 || !field.wall[cell]) continue;
          nearest = Math.min(nearest, Math.hypot(dx, dz) * 0.5);
        }
      }
      if (nearest <= 1.5) nearWall[0] += 1;
      else if (nearest <= 4) nearWall[1] += 1;
      else if (nearest <= 8) nearWall[2] += 1;
      else nearWall[3] += 1;
    }
  }
  console.log(`wall proximity <=1.5 / <=4 / <=8 / farther: ${nearWall.join(" ")}`);
  const zones = loadZones();
  const zoneName = (x: number, z: number) => {
    const hits = zones.filter((zone) => inside(zone.points, x, z));
    const named = hits.filter((zone) => zone.rooms.some((room) => room !== "Studio block"));
    const zone = (named.length ? named : hits)[0];
    if (!zone) return "outside a named zone";
    const programs = zone.rooms.filter((room) => room !== "Studio block");
    return `${zone.name} · ${programs.length ? programs.join(", ") : "no assigned program"}`;
  };

  const doors: Door[] = [];
  for (const route of paths) {
    if (route.kind === "entrance") continue;
    const samples = resample(route.points, 0.5);
    let run: { x: number; z: number; component: number; tangentX: number; tangentZ: number }[] = [];
    const flush = () => {
      if (run.length < 1) return;
      const mid = run[Math.floor(run.length / 2)];
      const tangent = Math.hypot(mid.tangentX, mid.tangentZ) || 1;
      doors.push({
        id: "",
        status: "proposed",
        from: "",
        to: "",
        position: { x: Number(mid.x.toFixed(2)), y: 0, z: Number(mid.z.toFixed(2)) },
        direction: { x: Number((mid.tangentX / tangent).toFixed(3)), z: Number((mid.tangentZ / tangent).toFixed(3)) },
        width: route.kind === "main" ? 8 : 5,
        height: route.kind === "main" ? 10 : 8,
        kind: route.kind === "main" ? "main" : "secondary",
        component: String(mid.component).padStart(2, "0"),
        route: route.id,
        fromZone: "",
        toZone: "",
      });
      run = [];
    };
    for (let index = 1; index < samples.length; index += 1) {
      const sample = samples[index];
      let component = 0;
      let hitX = sample.x;
      let hitZ = sample.z;
      let nearest = 1.6;
      for (let dz = -3; dz <= 3; dz += 1) {
        for (let dx = -3; dx <= 3; dx += 1) {
          const gap = Math.hypot(dx, dz) * 0.5;
          if (gap > nearest) continue;
          const cell = cellAt(sample.x + dx * 0.5, sample.z + dz * 0.5);
          if (cell < 0 || !field.wall[cell] || !field.component[cell]) continue;
          nearest = gap;
          component = field.component[cell];
          hitX = sample.x + dx * 0.5;
          hitZ = sample.z + dz * 0.5;
        }
      }
      if (!component) {
        flush();
        continue;
      }
      run.push({
        x: hitX,
        z: hitZ,
        component,
        tangentX: sample.x - samples[index - 1].x,
        tangentZ: sample.z - samples[index - 1].z,
      });
    }
    flush();
  }

  const parent = doors.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  for (let a = 0; a < doors.length; a += 1) {
    for (let b = a + 1; b < doors.length; b += 1) {
      const gap = Math.hypot(doors[a].position.x - doors[b].position.x, doors[a].position.z - doors[b].position.z);
      if (gap <= 8) parent[find(b)] = find(a);
    }
  }
  const groups = new Map<number, number[]>();
  doors.forEach((_, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), index]);
  });
  const kept: Door[] = [];
  for (const group of groups.values()) {
    const members = group.map((index) => doors[index]);
    members.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "main" ? -1 : 1));
    const door = members[0];
    if (members.length > 1) {
      door.position.x = Number((members.reduce((sum, item) => sum + item.position.x, 0) / members.length).toFixed(2));
      door.position.z = Number((members.reduce((sum, item) => sum + item.position.z, 0) / members.length).toFixed(2));
      const cell = cellAt(door.position.x, door.position.z);
      if (cell >= 0 && field.component[cell]) door.component = String(field.component[cell]).padStart(2, "0");
    }
    const samples = resample(paths.find((path) => path.id === door.route)?.points ?? [], 0.5);
    let nearest = 0;
    let bestDist = Infinity;
    samples.forEach((sample, index) => {
      const dist = Math.hypot(sample.x - door.position.x, sample.z - door.position.z);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = index;
      }
    });
    const before = [...samples.slice(0, nearest)].reverse().find((sample) => {
      const cell = cellAt(sample.x, sample.z);
      return cell < 0 || !field.wall[cell];
    });
    const after = samples.slice(nearest + 1).find((sample) => {
      const cell = cellAt(sample.x, sample.z);
      return cell < 0 || !field.wall[cell];
    });
    door.fromZone = before ? zoneName(before.x, before.z) : zoneName(door.position.x, door.position.z);
    door.toZone = after ? zoneName(after.x, after.z) : door.fromZone;
    door.from = door.fromZone;
    door.to = door.toZone;
    kept.push(door);
  }
  kept.sort((a, b) => a.position.z - b.position.z || a.position.x - b.position.x);
  kept.forEach((door, index) => {
    door.id = `D${String(index + 1).padStart(2, "0")}`;
  });

  const touched = paths.map((route) => {
    const names = new Set<string>();
    for (const point of resample(route.points, 2)) names.add(zoneName(point.x, point.z));
    return { id: route.id, kind: route.kind, length: route.length, zones: [...names] };
  });
  const mentions = (needle: string) => touched.filter((route) => route.zones.some((zone) => zone.includes(needle))).map((route) => route.id);

  const calibration = {
    residualFt: Number(best.rms.toFixed(2)),
    matchedDoors: best.pairs.length,
    markers: markers.length,
    scaleFtPerPixel: Number(Math.hypot(xform.a, xform.b).toFixed(4)),
    reflection: xform.flip,
    pairs: best.pairs.map((pair) => ({ id: pair.id, residualFt: Number(pair.residual.toFixed(2)) })).sort((a, b) => a.id.localeCompare(b.id)),
  };
  const pathFile = {
    contract: "circulation-paths-v1",
    source: path.basename(sketch),
    calibration,
    paths: paths.map(({ id, points, width, kind }) => ({ id, points, width, kind })),
  };
  writeFileSync(PATHS, `${JSON.stringify(pathFile, null, 2)}\n`);

  const plan = {
    contract: "circulation-plan-v2",
    generatedAt: new Date().toISOString(),
    source: "The red circulation drawn on the viewer top view, calibrated by the numbered door markers.",
    assumptions: [
      "The routes are the traced red polylines. They replace the zone-pair routes.",
      "A path is 8 ft wide. A door is 8 by 10 ft on a main path and 5 by 8 ft on a short branch.",
      "A door is cut only where a path crosses an S2g wall cell between y = 0.5 and 7 ft. Crossings within 8 ft become one door, and the larger kind is kept.",
      "The two red lines that end in arrowheads at the top edge are outside entries. They are recorded and they are not carved. Openings in the skin belong to Enclosure.",
      `The pixel-to-site fit is a similarity. Its residual is ${calibration.residualFt} ft across ${calibration.matchedDoors} markers.`,
    ],
    calibration,
    reaches: {
      privateStaffLobby: mentions("Private Staff Lobby"),
      hub: mentions("Interdisciplinary Collaboration Hub"),
      biologicalResearchLab: mentions("Biological Research"),
    },
    routes: paths.map((route) => ({
      id: route.id,
      from: touched.find((item) => item.id === route.id)?.zones[0] ?? "",
      to: touched.find((item) => item.id === route.id)?.zones.at(-1) ?? "",
      status: route.kind === "entrance" ? "entrance" : "proposed",
      kind: route.kind,
      length: route.length,
      points: route.points,
      zones: touched.find((item) => item.id === route.id)?.zones ?? [],
    })),
    doors: kept.map((door) => ({ ...door, fromName: door.fromZone, toName: door.toZone })),
  };
  writeFileSync(PLAN, `${JSON.stringify(plan, null, 2)}\n`);

  const lines = [
    "# Circulation plan v2",
    "",
    "Traced from the red sketch. The zone-pair plan is archived as circulation-plan-v1.json.",
    "",
    `Calibration residual ${calibration.residualFt} ft on ${calibration.matchedDoors} door markers. Scale ${calibration.scaleFtPerPixel} ft per pixel. Reflection ${calibration.reflection ? "yes" : "no"}.`,
    "",
    `Doors ${kept.length}. Entrances are recorded and not carved.`,
    "",
    "## Paths",
    "",
    "| Path | Kind | Length ft | Zones |",
    "|---|---|---|---|",
    ...touched.map((route) => `| ${route.id} | ${route.kind} | ${route.length} | ${route.zones.join("; ")} |`),
    "",
    `Private Staff Lobby: ${plan.reaches.privateStaffLobby.join(", ") || "none"}.`,
    `Hub: ${plan.reaches.hub.join(", ") || "none"}.`,
    `Biological Research Lab: ${plan.reaches.biologicalResearchLab.join(", ") || "none"}.`,
    "",
    "## Doors",
    "",
    "| Id | Kind | From | To | Component | Position |",
    "|---|---|---|---|---|---|",
    ...kept.map((door) => `| ${door.id} | ${door.kind} | ${door.fromZone} | ${door.toZone} | ${door.component} | ${door.position.x}, ${door.position.z} |`),
    "",
  ];
  writeFileSync(MARKDOWN, lines.join("\n"));

  const overlay = Buffer.from(data);
  const paint = (x: number, y: number, color: [number, number, number]) => {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= width || py >= height) return;
    const offset = (px + width * py) * 4;
    overlay[offset] = color[0];
    overlay[offset + 1] = color[1];
    overlay[offset + 2] = color[2];
  };
  for (const pair of best.pairs) {
    for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) if (dx * dx + dy * dy < 16) paint(pair.pix.x + dx, pair.pix.y + dy, [0, 255, 180]);
  }
  for (const chain of chains) {
    for (const index of chain) paint(index % width, Math.floor(index / width), [0, 180, 255]);
  }
  await sharp(overlay, { raw: { width, height, channels: 4 } }).png().toFile(DEBUG);
  console.log(JSON.stringify({ markers: markers.length, sites: sites.length, residual: calibration.residualFt, matched: calibration.matchedDoors, paths: paths.length, entrances: paths.filter((path) => path.kind === "entrance").length, doors: kept.length, reaches: plan.reaches }, null, 2));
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
            if (Array.isArray((value as { zoneIds?: unknown }).zoneIds)) {
              for (const id of (value as { zoneIds: unknown[] }).zoneIds) if (typeof id === "string") zones.add(id);
            }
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
    id: region.id,
    name: region.name,
    points: region.points,
    rooms: rooms.filter((room) => room.zones.includes(region.id)).map((room) => room.name),
  }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
