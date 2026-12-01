/**
 * Prefer a passage the wall already has. A crossing within 12 ft of an
 * opening at least 6 ft wide and 8 ft tall is re-routed through that opening
 * and is not cut. Then the loose red-stroke links are added.
 *
 * Usage: npx tsx scripts/use-existing-openings.ts
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildField } from "./circulation-plan";
import { calibrate, fitLocked, lengthOf, pointLine, readShot, strokesFrom } from "./circulation-pass2";

const ROOT = process.cwd();
const PLAN = path.join(ROOT, "data", "interpretation", "circulation-plan.json");
const PATHS = path.join(ROOT, "data", "interpretation", "circulation-paths.json");
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block", "S2g");

type Pt = { x: number; z: number };
type Door = {
  id: string;
  status: string;
  kind: string;
  position: { x: number; y: number; z: number };
  direction: { x: number; z: number };
  width: number;
  height: number;
  component: string;
  route: string;
  [key: string]: unknown;
};
type Route = { id: string; points: Pt[]; kind?: string; width?: number; from?: string; to?: string; status?: string; length?: number; zones?: string[] };

function readObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function soffitAt(meshes: { positions: Float32Array; indices: Uint32Array }[], x: number, z: number) {
  let low = Infinity;
  for (const mesh of meshes) {
    const p = mesh.positions;
    const idx = mesh.indices;
    for (let face = 0; face < idx.length; face += 3) {
      const a = idx[face] * 3;
      const b = idx[face + 1] * 3;
      const c = idx[face + 2] * 3;
      const y0 = p[a + 1];
      const y1 = p[b + 1];
      const y2 = p[c + 1];
      const maxY = Math.max(y0, y1, y2);
      const minY = Math.min(y0, y1, y2);
      if (maxY < 0.5 || minY > 30) continue;
      const e1x = p[b] - p[a];
      const e1y = y1 - y0;
      const e1z = p[b + 2] - p[a + 2];
      const e2x = p[c] - p[a];
      const e2y = y2 - y0;
      const e2z = p[c + 2] - p[a + 2];
      const hx = e2z;
      const hz = -e2x;
      const det = e1x * hx + e1z * hz;
      if (Math.abs(det) < 1e-8) continue;
      const inv = 1 / det;
      const sx = x - p[a];
      const sz = z - p[a + 2];
      const u = inv * (sx * hx + sz * hz);
      if (u < -1e-4 || u > 1 + 1e-4) continue;
      const qy = sz * e1x - sx * e1z;
      const v = inv * qy;
      if (v < -1e-4 || u + v > 1 + 1e-4) continue;
      const height = y0 + u * e1y + v * e2y;
      if (height > 0.5 && height < low) low = height;
    }
  }
  return low;
}

async function main() {
  const plan = JSON.parse(readFileSync(PLAN, "utf8")) as { doors: Door[]; routes: Route[]; contract?: string };
  const field = buildField(BLOCK);
  const meshes = readdirSync(BLOCK).filter((name) => /^component-\d+\.obj$/.test(name)).sort().map((file) => readObj(path.join(BLOCK, file)));
  const cell = (x: number, z: number) => {
    const ix = Math.floor((x - field.originX) / 0.5);
    const iz = Math.floor((z - field.originZ) / 0.5);
    if (ix < 0 || iz < 0 || ix >= field.nx || iz >= field.nz) return -1;
    return ix + field.nx * iz;
  };
  const world = (index: number) => ({
    x: field.originX + (index % field.nx + 0.5) * 0.5,
    z: field.originZ + (Math.floor(index / field.nx) + 0.5) * 0.5,
  });
  const open = (index: number) => field.floor[index] === 1 && field.wall[index] === 0;
  const componentOf = (label: string) => Number(label);
  const flank = (index: number) => {
    const ix = index % field.nx;
    const iz = Math.floor(index / field.nx);
    const pairs: [number, number][] = [[1, 0], [0, 1], [1, 1], [1, -1]];
    let width = Infinity;
    let hit = false;
    for (const [dx, dz] of pairs) {
      const reach = (sx: number, sz: number) => {
        for (let step = 1; step <= 20; step += 1) {
          const nx0 = ix + sx * step;
          const nz0 = iz + sz * step;
          if (nx0 < 0 || nz0 < 0 || nx0 >= field.nx || nz0 >= field.nz) return null;
          if (field.wall[nx0 + field.nx * nz0]) return step * 0.5 * Math.hypot(dx, dz);
        }
        return null;
      };
      const left = reach(dx, dz);
      const right = reach(-dx, -dz);
      if (left === null || right === null || left > 10 || right > 10) continue;
      hit = true;
      width = Math.min(width, left + right);
    }
    return hit ? width : 0;
  };
  const crossings: Record<string, { x: number; z: number; kind: string }> = {
    D01: { x: 4.3, z: -535.87, kind: "secondary" },
    D02: { x: 153.53, z: -496.7, kind: "main" },
    D03: { x: 21.99, z: -480.09, kind: "secondary" },
    D04: { x: 111.53, z: -454.3, kind: "main" },
    D05: { x: 38.76, z: -445.35, kind: "secondary" },
    D06: { x: 48.63, z: -436.89, kind: "secondary" },
  };
  const stored = JSON.parse(readFileSync(PATHS, "utf8")) as { paths: { id: string; points: Pt[] }[] };
  plan.routes = plan.routes.filter((route) => route.status !== "added");
  for (const route of plan.routes) {
    const source = stored.paths.find((item) => item.id === route.id && !("added" in item && item.added));
    if (source) route.points = source.points.map((point) => ({ x: point.x, z: point.z }));
  }
  for (const door of plan.doors) {
    const crossing = crossings[door.id];
    if (!crossing) continue;
    door.kind = crossing.kind;
    door.position = { x: crossing.x, y: 0, z: crossing.z };
  }
  const order = [...plan.doors].sort((a, b) => {
    const rank = (id: string) => id === "D05" || id === "D06" ? 0 : 1;
    return rank(a.id) - rank(b.id) || a.id.localeCompare(b.id);
  });
  const found: { id: string; width: number; height: number; x: number; z: number }[] = [];
  for (const door of order) {
    if (door.kind === "existing") continue;
    const doorCell = cell(door.position.x, door.position.z);
    if (doorCell < 0) continue;
    const want = componentOf(door.component);
    const samples: { x: number; z: number }[] = [];
    for (let dz = -20; dz <= 20; dz += 1) for (let dx = -20; dx <= 20; dx += 1) {
      if (dx * dx + dz * dz > 20 * 20) continue;
      const ix = doorCell % field.nx + dx;
      const iz = Math.floor(doorCell / field.nx) + dz;
      if (ix < 0 || iz < 0 || ix >= field.nx || iz >= field.nz) continue;
      const index = ix + field.nx * iz;
      if (field.wall[index] && field.component[index] === want) samples.push(world(index));
    }
    if (samples.length < 4) continue;
    let meanX = 0;
    let meanZ = 0;
    for (const sample of samples) {
      meanX += sample.x;
      meanZ += sample.z;
    }
    meanX /= samples.length;
    meanZ /= samples.length;
    let xx = 0;
    let xz = 0;
    let zz = 0;
    for (const sample of samples) {
      const dx = sample.x - meanX;
      const dz = sample.z - meanZ;
      xx += dx * dx;
      xz += dx * dz;
      zz += dz * dz;
    }
    const angle = 0.5 * Math.atan2(2 * xz, xx - zz);
    const tangent = { x: Math.cos(angle), z: Math.sin(angle) };
    const gapToward = (sign: number) => {
      let wall = 0;
      let openRun = 0;
      let started = false;
      for (let step = 1; step <= 24; step += 1) {
        const x = door.position.x + tangent.x * sign * step * 0.5;
        const z = door.position.z + tangent.z * sign * step * 0.5;
        const index = cell(x, z);
        if (index < 0) break;
        const blocked = field.wall[index] === 1 && field.component[index] === want;
        if (!started) {
          if (blocked) wall += 1;
          else if (wall > 0 && open(index)) started = true;
          else if (open(index) && step <= 4) started = true;
          if (!started) continue;
        }
        if (open(index)) openRun += 0.5;
        else if (blocked && openRun >= 6) return { width: openRun, distance: (step - 1) * 0.5 - openRun / 2 };
        else break;
      }
      return null;
    };
    const forward = gapToward(1);
    const backward = gapToward(-1);
    const gap = [forward, backward].filter((item): item is { width: number; distance: number } => item !== null).sort((a, b) => a.distance - b.distance)[0];
    if (!gap || gap.distance > 12) continue;
    const sign = forward && gap === forward ? 1 : -1;
    const at = {
      x: door.position.x + tangent.x * sign * gap.distance,
      z: door.position.z + tangent.z * sign * gap.distance,
    };
    const height = soffitAt(meshes, at.x, at.z);
    const clear = Number.isFinite(height) ? height : 24;
    if (clear < 8) {
      console.log(`${door.id} gap ${gap.width.toFixed(1)} ft at ${gap.distance.toFixed(1)} ft is only ${clear.toFixed(1)} ft tall`);
      continue;
    }
    const refinedWidth = gap.width;
    door.kind = "existing";
    door.position = { x: Number(at.x.toFixed(2)), y: 0, z: Number(at.z.toFixed(2)) };
    door.width = Number(refinedWidth.toFixed(1));
    door.height = Number(clear.toFixed(1));
    door.cutterDepth = 0;
    door.cutterStart = undefined;
    const route = plan.routes.find((item) => item.id === door.route);
    if (route?.points?.length) {
      let segment = 0;
      let closest = Infinity;
      for (let index = 1; index < route.points.length; index += 1) {
        const from = route.points[index - 1];
        const to = route.points[index];
        const length = Math.hypot(to.x - from.x, to.z - from.z) || 1;
        const dx = (to.x - from.x) / length;
        const dz = (to.z - from.z) / length;
        const along = Math.max(0, Math.min(length, (door.position.x - from.x) * dx + (door.position.z - from.z) * dz));
        const gap = Math.hypot(door.position.x - (from.x + dx * along), door.position.z - (from.z + dz * along));
        if (gap < closest) {
          closest = gap;
          segment = index;
        }
      }
      const already = route.points.some((point) => Math.hypot(point.x - at.x, point.z - at.z) < 3);
      if (!already) route.points.splice(segment, 0, { x: Number(at.x.toFixed(2)), z: Number(at.z.toFixed(2)) });
    }
    found.push({ id: door.id, width: door.width, height: door.height, x: at.x, z: at.z });
    console.log(`${door.id} existing opening ${door.width} ft wide, ${door.height} ft tall at (${at.x.toFixed(1)}, ${at.z.toFixed(1)})${door.height >= 24 ? ", clear above 24 ft" : ""}`);
  }
  const placeOnRoute = (door: Door, at: Pt) => {
    const route = plan.routes.find((item) => item.id === door.route);
    if (!route?.points?.length) return;
    let segment = 0;
    let closest = Infinity;
    for (let index = 1; index < route.points.length; index += 1) {
      const from = route.points[index - 1];
      const to = route.points[index];
      const length = Math.hypot(to.x - from.x, to.z - from.z) || 1;
      const dx = (to.x - from.x) / length;
      const dz = (to.z - from.z) / length;
      const along = Math.max(0, Math.min(length, (at.x - from.x) * dx + (at.z - from.z) * dz));
      const gap = Math.hypot(at.x - (from.x + dx * along), at.z - (from.z + dz * along));
      if (gap < closest) {
        closest = gap;
        segment = index;
      }
    }
    const already = route.points.some((point) => Math.hypot(point.x - at.x, point.z - at.z) < 3);
    if (!already) route.points.splice(segment, 0, { x: Number(at.x.toFixed(2)), z: Number(at.z.toFixed(2)) });
  };
  for (const door of order) {
    if (door.kind === "existing") continue;
    const crossing = crossings[door.id];
    const same = found.filter((item) => {
      const host = plan.doors.find((other) => other.id === item.id);
      return host?.component === door.component && Math.hypot(crossing.x - item.x, crossing.z - item.z) <= 12;
    }).sort((a, b) => Math.hypot(crossing.x - a.x, crossing.z - a.z) - Math.hypot(crossing.x - b.x, crossing.z - b.z))[0];
    if (!same) continue;
    door.kind = "existing";
    door.position = { x: Number(same.x.toFixed(2)), y: 0, z: Number(same.z.toFixed(2)) };
    door.width = same.width;
    door.height = same.height;
    door.cutterDepth = 0;
    placeOnRoute(door, { x: same.x, z: same.z });
    found.push({ id: door.id, width: same.width, height: same.height, x: same.x, z: same.z });
    console.log(`${door.id} uses the same opening, ${same.width} ft wide and ${same.height} ft tall, ${Math.hypot(crossing.x - same.x, crossing.z - same.z).toFixed(1)} ft from the crossing`);
  }

  const walk = (from: Pt, to: Pt) => {
    const start = cell(from.x, from.z);
    const goal = cell(to.x, to.z);
    if (start < 0 || goal < 0) return null;
    const nearest = (target: number) => {
      if (open(target)) return target;
      const ix = target % field.nx;
      const iz = Math.floor(target / field.nx);
      let best = -1;
      let bestDist = 40 * 40;
      for (let dz = -30; dz <= 30; dz += 1) for (let dx = -30; dx <= 30; dx += 1) {
        const nx0 = ix + dx;
        const nz0 = iz + dz;
        if (nx0 < 0 || nz0 < 0 || nx0 >= field.nx || nz0 >= field.nz) continue;
        const index = nx0 + field.nx * nz0;
        if (!open(index)) continue;
        const dist = dx * dx + dz * dz;
        if (dist < bestDist) {
          bestDist = dist;
          best = index;
        }
      }
      return best;
    };
    const a = nearest(start);
    const b = nearest(goal);
    if (a < 0 || b < 0) return null;
    const seen = new Int32Array(field.floor.length);
    seen.fill(-1);
    const queue = [a];
    seen[a] = a;
    for (let head = 0; head < queue.length; head += 1) {
      const current = queue[head];
      if (current === b) break;
      const ix = current % field.nx;
      const iz = Math.floor(current / field.nx);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx0 = ix + dx;
        const nz0 = iz + dz;
        if (nx0 < 0 || nz0 < 0 || nx0 >= field.nx || nz0 >= field.nz) continue;
        const next = nx0 + field.nx * nz0;
        if (seen[next] >= 0 || !open(next)) continue;
        seen[next] = current;
        queue.push(next);
      }
    }
    if (seen[b] < 0) return null;
    const points: Pt[] = [];
    let cursor = b;
    while (cursor !== a) {
      points.push(world(cursor));
      cursor = seen[cursor];
    }
    points.push(world(a));
    points.reverse();
    const sparse = [points[0]];
    for (let index = 1; index < points.length; index += 4) sparse.push(points[index]);
    sparse.push(points[points.length - 1]);
    return sparse;
  };

  const doorAt = (id: string) => plan.doors.find((door) => door.id === id);
  const d01 = doorAt("D01");
  const d03 = doorAt("D03");
  const added: string[] = [];
  const sites = Object.entries(crossings).map(([id, point]) => ({ id, x: point.x, z: point.z }));
  const wideFile = "C:\\Users\\renat\\.cursor\\projects\\c-Users-renat-livingmorphologies-main\\assets\\image-20e5db09-7715-45cd-af82-94d81e2a6f5b.png";
  const archFile = "C:\\Users\\renat\\.cursor\\projects\\c-Users-renat-livingmorphologies-main\\assets\\image-0cd594de-3639-4f1d-8a97-2d93e815d5bb.png";
  let wideFit: ReturnType<typeof calibrate> | null = null;
  let wide: Awaited<ReturnType<typeof readShot>> | null = null;
  try {
    wide = await readShot(wideFile);
    wideFit = calibrate(wide.markers, sites);
    console.log(`connector view residual ${wideFit.rms.toFixed(2)} ft over ${wideFit.pairs.length} doors`);
  } catch (error) {
    console.log(`Connector strokes not used: ${error instanceof Error ? error.message : String(error)}`);
  }
  let link: Pt[] | null = null;
  try {
    if (!wideFit) throw new Error("the wide view was not calibrated");
    const arch = await readShot(archFile);
    const archSites = sites.filter((site) => site.id === "D01" || site.id === "D03");
    const archFit = fitLocked(arch.markers, archSites, wideFit.xform);
    const strokes = strokesFrom(arch.red, arch.width, arch.height, archFit.xform, "arch");
    if (d01 && d03 && strokes.length) {
      const ordered = strokes.map((stroke) => stroke.points);
      const points: Pt[] = [{ x: crossings.D01.x, z: crossings.D01.z }];
      let current = points[0];
      const used = new Set<number>();
      while (used.size < ordered.length) {
        let best = 0;
        let reverse = false;
        let gap = Infinity;
        ordered.forEach((line, index) => {
          if (used.has(index)) return;
          const d0 = Math.hypot(current.x - line[0].x, current.z - line[0].z);
          const d1 = Math.hypot(current.x - line[line.length - 1].x, current.z - line[line.length - 1].z);
          if (d0 < gap) { gap = d0; best = index; reverse = false; }
          if (d1 < gap) { gap = d1; best = index; reverse = true; }
        });
        used.add(best);
        const line = reverse ? [...ordered[best]].reverse() : ordered[best];
        points.push(...line);
        current = line[line.length - 1];
      }
      points.push({ x: crossings.D03.x, z: crossings.D03.z });
      link = points;
      console.log(`P19 follows the arch strokes, ${lengthOf(points).toFixed(1)} ft, residual ${archFit.rms.toFixed(2)} ft`);
    }
  } catch (error) {
    console.log(`Arch strokes not used: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!link && d01 && d03) link = walk({ x: crossings.D01.x, z: crossings.D01.z }, { x: crossings.D03.x, z: crossings.D03.z });
  if (link && d01 && d03) {
    plan.routes.push({ id: "P19", from: d01.from as string, to: d03.from as string, status: "added", kind: "link", width: 8, points: link, length: Number(lengthOf(link).toFixed(1)) });
    added.push("P19");
    console.log(`P19 links door 1 to door 3, ${lengthOf(link).toFixed(1)} ft`);
  }
  const wideStrokes = wide && wideFit ? strokesFrom(wide.red, wide.width, wide.height, wideFit.xform, "connectors") : [];
  let connector = 20;
  for (const stroke of wideStrokes) {
    const length = lengthOf(stroke.points);
    const near = Math.min(
      pointLine({ x: crossings.D05.x, z: crossings.D05.z }, stroke.points),
      pointLine({ x: crossings.D06.x, z: crossings.D06.z }, stroke.points),
    );
    if (length > 25 || near > 32) {
      console.log(`stroke left out, ${length.toFixed(1)} ft, ${near.toFixed(1)} ft from doors 5 and 6`);
      continue;
    }
    const points = stroke.points.map((point) => ({ x: Number(point.x.toFixed(2)), z: Number(point.z.toFixed(2)) }));
    for (const end of [0, points.length - 1]) {
      let nearest: Pt | null = null;
      let gap = 25;
      for (const route of plan.routes) {
        if (route.status === "added") continue;
        for (const point of route.points) {
          const next = Math.hypot(point.x - points[end].x, point.z - points[end].z);
          if (next < gap) {
            gap = next;
            nearest = point;
          }
        }
      }
      if (nearest) points[end] = { x: nearest.x, z: nearest.z };
    }
    const id = `P${connector}`;
    connector += 1;
    plan.routes.push({ id, from: "door 5", to: "door 6", status: "added", kind: "connector", width: 8, points, length: Number(length.toFixed(1)) });
    added.push(id);
    console.log(`${id} short connector ${length.toFixed(1)} ft, ${near.toFixed(1)} ft from doors 5 and 6`);
  }

  const parent = plan.routes.map((_, index) => index);
  const find = (index: number): number => parent[index] === index ? index : (parent[index] = find(parent[index]));
  const join = (a: number, b: number) => {
    const pa = find(a);
    const pb = find(b);
    if (pa !== pb) parent[pa] = pb;
  };
  for (let i = 0; i < plan.routes.length; i += 1) {
    for (let j = i + 1; j < plan.routes.length; j += 1) {
      const left = plan.routes[i].points ?? [];
      const right = plan.routes[j].points ?? [];
      let close = false;
      for (const a of left) {
        for (const b of right) if (Math.hypot(a.x - b.x, a.z - b.z) <= 6) close = true;
        if (close) break;
      }
      if (close) join(i, j);
    }
  }
  const groups = new Map<number, string[]>();
  plan.routes.forEach((route, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), route.id]);
  });
  writeFileSync(PLAN, `${JSON.stringify(plan, null, 2)}\n`);
  const paths = JSON.parse(readFileSync(PATHS, "utf8")) as { paths: { id: string; points: Pt[]; width: number; kind?: string; added?: boolean }[] };
  paths.paths = paths.paths.filter((item) => !item.added);
  for (const id of added) {
    const route = plan.routes.find((item) => item.id === id);
    if (!route || paths.paths.some((item) => item.id === id)) continue;
    paths.paths.push({ id, points: route.points, width: 8, kind: route.kind, added: true });
  }
  writeFileSync(PATHS, `${JSON.stringify(paths, null, 2)}\n`);
  console.log(JSON.stringify({ existing: found, stillCut: plan.doors.filter((door) => door.kind !== "existing").map((door) => door.id), added, components: [...groups.values()] }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
