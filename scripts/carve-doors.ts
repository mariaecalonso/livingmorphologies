/**
 * Cuts proposed or approved doors out of a variant's wall components.
 * The floor slab is copied and not cut. S2g itself is never the output.
 *
 * Usage: npx tsx scripts/carve-doors.ts <variant> <plan>
 * The test output is <variant>-doors, or S2g-doors-test when the variant is S2g.
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { buildField, clearDoor, erode, type Door } from "./circulation-plan";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");

type Plan = {
  routes: { id: string; fromId?: string; from: string; to: string; status: string }[];
  doors: Door[];
};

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

function writeObj(file: string, positions: Float32Array, indices: Uint32Array) {
  const lines: string[] = [];
  for (let index = 0; index < positions.length; index += 3) lines.push(`v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}`);
  for (let index = 0; index < indices.length; index += 3) lines.push(`f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(high, value));
}

function openingProfile(width: number, height: number) {
  const y0 = 0.05;
  const fillet = Math.min(1, width / 2 - 0.3);
  const springMin = y0 + fillet + 0.5;
  const half = width / 2;
  let rise = Math.min(half, Math.max(1, height - springMin));
  let spring = height - rise;
  if (spring < springMin) {
    spring = springMin;
    rise = Math.max(1, height - spring);
  }
  const ring: [number, number][] = [];
  const push = (x: number, y: number) => {
    const last = ring[ring.length - 1];
    if (!last || Math.hypot(last[0] - x, last[1] - y) > 0.02) ring.push([x, y]);
  };
  push(-half + fillet, y0);
  push(half - fillet, y0);
  for (let step = 1; step <= 8; step += 1) {
    const angle = -Math.PI / 2 + (Math.PI / 2) * (step / 8);
    push(half - fillet + Math.cos(angle) * fillet, y0 + fillet + Math.sin(angle) * fillet);
  }
  push(half, spring);
  for (let step = 1; step <= 16; step += 1) {
    const angle = Math.PI * (step / 16);
    push(Math.cos(angle) * half, spring + Math.sin(angle) * rise);
  }
  push(-half, spring);
  push(-half, y0 + fillet);
  for (let step = 1; step <= 8; step += 1) {
    const angle = Math.PI + (Math.PI / 2) * (step / 8);
    push(-half + fillet + Math.cos(angle) * fillet, y0 + fillet + Math.sin(angle) * fillet);
  }
  return ring;
}

type SolidIndex = { positions: Float32Array; buckets: Map<string, number[]> };

function indexSolid(mesh: { positions: Float32Array; indices: Uint32Array }): SolidIndex {
  const buckets = new Map<string, number[]>();
  const add = (key: string, face: number) => {
    const list = buckets.get(key);
    if (list) list.push(face);
    else buckets.set(key, [face]);
  };
  for (let face = 0; face < mesh.indices.length; face += 3) {
    const a = mesh.indices[face] * 3;
    const b = mesh.indices[face + 1] * 3;
    const c = mesh.indices[face + 2] * 3;
    const minX = Math.min(mesh.positions[a], mesh.positions[b], mesh.positions[c]);
    const maxX = Math.max(mesh.positions[a], mesh.positions[b], mesh.positions[c]);
    const minZ = Math.min(mesh.positions[a + 2], mesh.positions[b + 2], mesh.positions[c + 2]);
    const maxZ = Math.max(mesh.positions[a + 2], mesh.positions[b + 2], mesh.positions[c + 2]);
    for (let ix = Math.floor(minX / 8); ix <= Math.floor(maxX / 8); ix += 1) {
      for (let iz = Math.floor(minZ / 8); iz <= Math.floor(maxZ / 8); iz += 1) add(`${ix}:${iz}`, face);
    }
  }
  return { positions: mesh.positions, buckets };
}

function insideSolid(index: SolidIndex, indices: Uint32Array, x: number, z: number) {
  const faces = index.buckets.get(`${Math.floor(x / 8)}:${Math.floor(z / 8)}`);
  if (!faces) return false;
  let hits = 0;
  const p = index.positions;
  for (const face of faces) {
    const a = indices[face] * 3;
    const b = indices[face + 1] * 3;
    const c = indices[face + 2] * 3;
    const minY = Math.min(p[a + 1], p[b + 1], p[c + 1]);
    const maxY = Math.max(p[a + 1], p[b + 1], p[c + 1]);
    if (maxY < 0.4 || minY > 12) continue;
    const e1x = p[b] - p[a];
    const e1y = p[b + 1] - p[a + 1];
    const e1z = p[b + 2] - p[a + 2];
    const e2x = p[c] - p[a];
    const e2y = p[c + 1] - p[a + 1];
    const e2z = p[c + 2] - p[a + 2];
    const hx = e2z;
    const hz = -e2x;
    const det = e1x * hx + e1z * hz;
    if (Math.abs(det) < 1e-8) continue;
    const f = 1 / det;
    const sx = x - p[a];
    const sy = 0.3 - p[a + 1];
    const sz = z - p[a + 2];
    const u = f * (sx * hx + sz * hz);
    if (u < 0 || u > 1) continue;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = f * qy;
    if (v < 0 || u + v > 1) continue;
    const t = f * (e2x * qx + e2y * qy + e2z * qz);
    if (t > 0.2) hits += 1;
  }
  return hits % 2 === 1;
}

function sizeDoor(door: Door, wallHeight: number, forcedWidth?: number) {
  const base = clamp(0.8 * wallHeight, 10, 24);
  const sized = door.kind === "main" ? Math.min(24, base * 1.2) : base;
  const width = typeof forcedWidth === "number" ? forcedWidth : typeof door.overrideWidth === "number" ? door.overrideWidth : sized;
  const height = typeof door.overrideHeight === "number" ? door.overrideHeight : Math.max(4, Math.min(1.6 * width, wallHeight - 2));
  return { width, height, pointed: false, arch: "round" as const };
}

function fitCutter(door: Door, mesh: { positions: Float32Array; indices: Uint32Array }, index = indexSolid(mesh)) {
  const length = Math.hypot(door.direction.x, door.direction.z) || 1;
  const dx = door.direction.x / length;
  const dz = door.direction.z / length;
  const solid = (t: number) => insideSolid(index, mesh.indices, door.position.x + dx * t, door.position.z + dz * t);
  const face = (sign: number) => {
    let last = solid(0) ? 0 : sign * 0.5;
    let outside = 0;
    for (let step = 1; step <= 160; step += 1) {
      const t = sign * step * 0.5;
      if (solid(t)) {
        last = t;
        outside = 0;
      } else {
        outside += 0.5;
        if (outside >= 2) break;
      }
    }
    return last;
  };
  let back = face(-1);
  let fore = face(1);
  if (fore < back) [back, fore] = [fore, back];
  if (fore - back < 0.5) {
    back = -6;
    fore = 6;
  }
  const start = { x: door.position.x + dx * (back - 2), z: door.position.z + dz * (back - 2) };
  const depth = fore - back + 4;
  let wallHeight = 0;
  const p = mesh.positions;
  for (let vertex = 0; vertex < p.length; vertex += 3) {
    if (p[vertex + 1] < 0.4) continue;
    const along = (p[vertex] - door.position.x) * dx + (p[vertex + 2] - door.position.z) * dz;
    if (along < back - 1 || along > fore + 1) continue;
    const side = Math.hypot(p[vertex] - (door.position.x + dx * along), p[vertex + 2] - (door.position.z + dz * along));
    if (side <= 4) wallHeight = Math.max(wallHeight, p[vertex + 1]);
  }
  if (wallHeight < 8) wallHeight = 8;
  return { dx, dz, start, depth, wallHeight, back, fore };
}

function rayHits(mesh: { positions: Float32Array; indices: Uint32Array }, ox: number, oy: number, oz: number, dx: number, dz: number) {
  const hits: number[] = [];
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face] * 3;
    const b = idx[face + 1] * 3;
    const c = idx[face + 2] * 3;
    const ax = p[a];
    const ay = p[a + 1];
    const az = p[a + 2];
    const bx = p[b];
    const by = p[b + 1];
    const bz = p[b + 2];
    const cx = p[c];
    const cy = p[c + 1];
    const cz = p[c + 2];
    if ((ay < oy && by < oy && cy < oy) || (ay > oy && by > oy && cy > oy)) continue;
    const near = (x: number, z: number) => {
      const along = (x - ox) * dx + (z - oz) * dz;
      return Math.hypot(x - ox - dx * along, z - oz - dz * along) < 20 || (along > -45 && along < 45 && Math.hypot(x - ox - dx * along, z - oz - dz * along) < 20);
    };
    if (!near(ax, az) && !near(bx, bz) && !near(cx, cz)) continue;
    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    const hx = -dz * e2y;
    const hy = dz * e2x - dx * e2z;
    const hz = dx * e2y;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < 1e-8) continue;
    const inv = 1 / det;
    const sx = ox - ax;
    const sy = oy - ay;
    const sz = oz - az;
    const u = inv * (sx * hx + sy * hy + sz * hz);
    if (u < -1e-4 || u > 1 + 1e-4) continue;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = inv * (dx * qx + qz * dz);
    if (v < -1e-4 || u + v > 1 + 1e-4) continue;
    const t = inv * (e2x * qx + e2y * qy + e2z * qz);
    if (t > -40 && t < 40) hits.push(t);
  }
  hits.sort((p, q) => p - q);
  const unique: number[] = [];
  for (const t of hits) if (!unique.length || t - unique[unique.length - 1] > 0.12) unique.push(t);
  return unique;
}

function mergedSolids(hits: number[]) {
  const intervals: [number, number][] = [];
  for (let index = 0; index + 1 < hits.length; index += 2) intervals.push([hits[index], hits[index + 1]]);
  const merged: [number, number][] = [];
  for (const interval of intervals) {
    const last = merged[merged.length - 1];
    if (last && interval[0] - last[1] < 1.5) last[1] = Math.max(last[1], interval[1]);
    else merged.push([...interval]);
  }
  return merged;
}

function outputName(variant: string) {
  return variant === "S2g" ? "S2g-doors-test" : `${variant}-doors`;
}

async function main() {
  const variant = process.argv[2];
  const planPath = process.argv[3];
  if (!variant || !planPath) throw new Error("Usage: tsx scripts/carve-doors.ts <variant> <plan> [sourceFolder] [outputFolder]");
  const source = path.join(BLOCK, process.argv[4] || variant);
  const out = path.join(BLOCK, process.argv[5] || outputName(variant));
  if (path.resolve(out) === path.resolve(source)) throw new Error("The carve output must be a new folder.");
  const plan = JSON.parse(readFileSync(path.resolve(planPath), "utf8")) as Plan & { routes: { points?: { x: number; z: number }[] }[] };
  const doors = plan.doors.filter((door) => (door.status === "proposed" || door.status === "approved") && door.kind !== "existing");
  console.log("walkability before");
  const field = buildField();
  const linked = (ax: number, az: number, bx: number, bz: number) => {
    const nearest = (x: number, z: number) => {
      let best = -1;
      let bestDist = 20 * 20;
      const cx = Math.floor((x - field.originX) / 0.5);
      const cz = Math.floor((z - field.originZ) / 0.5);
      for (let dz = -40; dz <= 40; dz += 1) {
        for (let dx = -40; dx <= 40; dx += 1) {
          const nx0 = cx + dx;
          const nz0 = cz + dz;
          if (nx0 < 0 || nz0 < 0 || nx0 >= field.nx || nz0 >= field.nz) continue;
          const index = nx0 + field.nx * nz0;
          if (!field.eroded[index]) continue;
          const dist = dx * dx + dz * dz;
          if (dist < bestDist) {
            bestDist = dist;
            best = index;
          }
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
  const before = plan.routes.map((route) => {
    const last = route.points?.[route.points.length - 1];
    const open = route.points?.length ? linked(route.points[0].x, route.points[0].z, last.x, last.z) : false;
    return { id: route.id, from: route.from, to: route.to, planStatus: route.status, fourFootRoute: open };
  });
  const prepared = new Map<string, ReturnType<typeof fitCutter> & ReturnType<typeof sizeDoor>>();
  const adjustments = new Map<string, { shift: number; width: number; through: boolean; note: string }>();
  const cutLabels = new Map<string, string[]>();
  const wallSnapshot = field.wall.slice();
  const componentAt = (x: number, z: number) => {
    const cx = Math.floor((x - field.originX) / 0.5);
    const cz = Math.floor((z - field.originZ) / 0.5);
    if (cx < 0 || cz < 0 || cx >= field.nx || cz >= field.nz) return 0;
    return field.component[cx + field.nx * cz];
  };
  const corridorOpen = (door: Door, fit: { dx: number; dz: number; back: number; fore: number }) => {
    const band = (t: number) => {
      const cells: number[] = [];
      const x = door.position.x + fit.dx * t;
      const z = door.position.z + fit.dz * t;
      const cx = Math.floor((x - field.originX) / 0.5);
      const cz = Math.floor((z - field.originZ) / 0.5);
      for (let dz = -20; dz <= 20; dz += 1) for (let dx = -20; dx <= 20; dx += 1) {
        const nx0 = cx + dx;
        const nz0 = cz + dz;
        if (nx0 < 0 || nz0 < 0 || nx0 >= field.nx || nz0 >= field.nz) continue;
        const index = nx0 + field.nx * nz0;
        if (!field.eroded[index]) continue;
        const wx = field.originX + (nx0 + 0.5) * 0.5;
        const wz = field.originZ + (nz0 + 0.5) * 0.5;
        const along = (wx - door.position.x) * fit.dx + (wz - door.position.z) * fit.dz;
        const side = Math.hypot(wx - (door.position.x + fit.dx * along), wz - (door.position.z + fit.dz * along));
        if (side > door.width / 2 + 0.6 || Math.abs(along - t) > 3) continue;
        cells.push(index);
      }
      return cells;
    };
    const starts = band(fit.back - 1);
    const goals = new Set(band(fit.fore + 1));
    if (!starts.length || !goals.size) return false;
    const seen = new Uint8Array(field.floor.length);
    const queue = starts;
    for (const cell of starts) seen[cell] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      const current = queue[head];
      if (goals.has(current)) return true;
      const x = current % field.nx;
      const z = Math.floor(current / field.nx);
      for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx0 = x + sx;
        const nz0 = z + sz;
        if (nx0 < 0 || nz0 < 0 || nx0 >= field.nx || nz0 >= field.nz) continue;
        const next = nx0 + field.nx * nz0;
        if (seen[next] || !field.eroded[next]) continue;
        const wx = field.originX + (nx0 + 0.5) * 0.5;
        const wz = field.originZ + (nz0 + 0.5) * 0.5;
        const along = (wx - door.position.x) * fit.dx + (wz - door.position.z) * fit.dz;
        const side = Math.hypot(wx - (door.position.x + fit.dx * along), wz - (door.position.z + fit.dz * along));
        if (side > door.width / 2 + 0.6 || along < fit.back - 4 || along > fit.fore + 4) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    return false;
  };
  const cellKind = (x: number, z: number) => {
    const cx = Math.floor((x - field.originX) / 0.5);
    const cz = Math.floor((z - field.originZ) / 0.5);
    if (cx < 0 || cz < 0 || cx >= field.nx || cz >= field.nz) return "off" as const;
    const index = cx + field.nx * cz;
    if (wallSnapshot[index]) return "wall" as const;
    if (field.floor[index]) return "open" as const;
    return "off" as const;
  };
  const gridCross = (x: number, z: number, dx: number, dz: number) => {
    const kind = (t: number) => cellKind(x + dx * t, z + dz * t);
    let seed: number | null = null;
    let seedDist = 99;
    for (let t = -20; t <= 20; t += 0.5) {
      if (kind(t) !== "wall") continue;
      if (Math.abs(t) < seedDist) {
        seedDist = Math.abs(t);
        seed = t;
      }
    }
    if (seed === null) return null;
    const grow = (sign: number, start: number) => {
      let edge = start;
      for (let guard = 0; guard < 12; guard += 1) {
        let open = 0;
        let nextWall: number | null = null;
        for (let step = 1; step <= 80; step += 1) {
          const t = edge + sign * step * 0.5;
          const here = kind(t);
          if (here === "wall") {
            nextWall = t;
            break;
          }
          if (here === "open") open += 0.5;
          else open = 0;
          if (open >= 4) return edge;
        }
        if (nextWall === null) return null;
        edge = nextWall;
      }
      return null;
    };
    const backEdge = grow(-1, seed);
    const foreEdge = grow(1, seed);
    if (backEdge === null || foreEdge === null) return null;
    const back = backEdge - 1;
    const fore = foreEdge + 1;
    if (kind(back - 3) !== "open" || kind(fore + 3) !== "open") return null;
    if (kind(back) !== "open" || kind(fore) !== "open") return null;
    return { back, fore };
  };
  const finishFit = (door: Door, mesh: { positions: Float32Array; indices: Uint32Array }, index: SolidIndex, forcedWidth?: number) => {
    const fitted = fitCutter(door, mesh, index);
    const grid = gridCross(door.position.x, door.position.z, fitted.dx, fitted.dz);
    if (grid) {
      fitted.back = grid.back;
      fitted.fore = grid.fore;
      fitted.start = { x: door.position.x + fitted.dx * grid.back, z: door.position.z + fitted.dz * grid.back };
      fitted.depth = grid.fore - grid.back;
    }
    const sized = sizeDoor(door, fitted.wallHeight, forcedWidth);
    return { ...fitted, ...sized, exits: grid !== null };
  };
  const accept = (door: Door, fit: ReturnType<typeof finishFit>, shift: number, through: boolean, note: string) => {
    door.width = fit.width;
    door.height = fit.height;
    door.wallHeight = Number(fit.wallHeight.toFixed(1));
    door.arch = fit.arch;
    door.direction = { x: fit.dx, z: fit.dz };
    door.position = { x: Number(door.position.x.toFixed(2)), y: 0, z: Number(door.position.z.toFixed(2)) };
    door.cutterStart = { x: Number(fit.start.x.toFixed(2)), z: Number(fit.start.z.toFixed(2)) };
    door.cutterDepth = Number(fit.depth.toFixed(2));
    prepared.set(door.id, fit);
    adjustments.set(door.id, { shift: Number(shift.toFixed(1)), width: Number(fit.width.toFixed(2)), through, note });
    const labels = new Set<string>([door.component]);
    const acrossX = -fit.dz;
    const acrossZ = fit.dx;
    for (let along = fit.back; along <= fit.fore; along += 0.5) {
      for (let side = -fit.width / 2; side <= fit.width / 2; side += 0.5) {
        const id = componentAt(door.position.x + fit.dx * along + acrossX * side, door.position.z + fit.dz * along + acrossZ * side);
        if (id > 0) labels.add(String(id).padStart(2, "0"));
      }
    }
    cutLabels.set(door.id, [...labels]);
  };
  const samplesAlong = (points: { x: number; z: number }[], anchor: { x: number; z: number }) => {
    const stations: { x: number; z: number; dx: number; dz: number; distance: number }[] = [];
    let cursor = 0;
    for (let index = 1; index < points.length; index += 1) {
      const from = points[index - 1];
      const to = points[index];
      const length = Math.hypot(to.x - from.x, to.z - from.z);
      if (length < 0.05) continue;
      const dx = (to.x - from.x) / length;
      const dz = (to.z - from.z) / length;
      for (let step = 0; step <= length; step += 1) stations.push({ x: from.x + dx * step, z: from.z + dz * step, dx, dz, distance: cursor + step });
      cursor += length;
    }
    let nearest = stations[0];
    let best = Infinity;
    for (const station of stations) {
      const gap = Math.hypot(station.x - anchor.x, station.z - anchor.z);
      if (gap < best) {
        best = gap;
        nearest = station;
      }
    }
    return stations.filter((station) => nearest && Math.abs(station.distance - nearest.distance) <= 15);
  };
  const clearWidthOf = (door: Door, fit: { dx: number; dz: number; start: { x: number; z: number }; depth: number }) => {
    let narrow = Infinity;
    for (let t = 0; t <= fit.depth; t += 1) {
      const ox = fit.start.x + fit.dx * t;
      const oz = fit.start.z + fit.dz * t;
      const centerX = Math.floor((ox - field.originX) / 0.5);
      const centerZ = Math.floor((oz - field.originZ) / 0.5);
      const center = centerX >= 0 && centerZ >= 0 && centerX < field.nx && centerZ < field.nz && field.eroded[centerX + field.nx * centerZ] === 1;
      let reach = 0;
      for (const sign of [-1, 1]) {
        for (let side = 0.5; side <= door.width / 2 + 1; side += 0.5) {
          const x = ox - fit.dz * side * sign;
          const z = oz + fit.dx * side * sign;
          const ix = Math.floor((x - field.originX) / 0.5);
          const iz = Math.floor((z - field.originZ) / 0.5);
          if (ix < 0 || iz < 0 || ix >= field.nx || iz >= field.nz || !field.eroded[ix + field.nx * iz]) break;
          reach += 0.5;
        }
      }
      narrow = Math.min(narrow, center ? reach + 0.5 : 0);
    }
    return narrow === Infinity ? 0 : narrow;
  };
  const componentFiles = readdirSync(source).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  const componentMeshes = componentFiles.map((file) => ({
    label: file.slice("component-".length, -".obj".length),
    mesh: readObj(path.join(source, file)),
  }));
  const hitsAt = (x: number, z: number, dx: number, dz: number, y: number) => {
    const all: number[] = [];
    for (const item of componentMeshes) all.push(...rayHits(item.mesh, x, y, z, dx, dz));
    all.sort((a, b) => a - b);
    const unique: number[] = [];
    for (const t of all) if (!unique.length || t - unique[unique.length - 1] > 0.12) unique.push(t);
    return unique;
  };
  const insideAt = (hits: number[], t: number) => hits.filter((hit) => hit < t - 0.08).length % 2 === 1;
  const measureWall = (x: number, z: number, dx: number, dz: number) => {
    const hits = hitsAt(x, z, dx, dz, 4);
    const solids = mergedSolids(hits);
    let best: [number, number] | null = null;
    let bestDist = Infinity;
    for (const interval of solids) {
      const dist = interval[0] <= 0.3 && interval[1] >= -0.3 ? 0 : Math.min(Math.abs(interval[0]), Math.abs(interval[1]));
      if (dist < bestDist) {
        bestDist = dist;
        best = interval;
      }
    }
    if (!best || bestDist > 8) return { solid: 0, back: 0, fore: 0, cutter: 0, existing: true, fits: false };
    let back = best[0];
    let fore = best[1];
    for (let guard = 0; guard < 12; guard += 1) {
      if (fore - back >= 25 || fore - back + 6 > 30) break;
      const earlier = insideAt(hits, back - 3);
      const later = insideAt(hits, fore + 3);
      if (!earlier && !later) break;
      if (earlier) {
        let edge = back - 3;
        while (edge > back - 30 && insideAt(hits, edge)) edge -= 0.5;
        back = edge + 0.5;
      }
      if (later) {
        let edge = fore + 3;
        while (edge < fore + 30 && insideAt(hits, edge)) edge += 0.5;
        fore = edge - 0.5;
      }
    }
    const cutter = fore - back + 6;
    return { solid: Number((fore - back).toFixed(2)), back, fore, cutter, existing: false, fits: fore - back < 25 && cutter <= 30 && !insideAt(hits, back - 3) && !insideAt(hits, fore + 3) };
  };
  const aims = new Map<string, { dx: number; dz: number; angle: number; solid: number; cutter: number; back: number; fore: number; mode: "cut" | "existing opening" | "cannot cut" }>();
  for (const door of doors) {
    const route = plan.routes.find((item) => item.id === door.route);
    let pathX = door.direction.x;
    let pathZ = door.direction.z;
    if (route?.points && route.points.length > 1) {
      let best = Infinity;
      for (let index = 1; index < route.points.length; index += 1) {
        const from = route.points[index - 1];
        const to = route.points[index];
        const length = Math.hypot(to.x - from.x, to.z - from.z) || 1;
        const dx = (to.x - from.x) / length;
        const dz = (to.z - from.z) / length;
        const along = Math.max(0, Math.min(length, (door.position.x - from.x) * dx + (door.position.z - from.z) * dz));
        const gap = Math.hypot(door.position.x - (from.x + dx * along), door.position.z - (from.z + dz * along));
        if (gap < best) {
          best = gap;
          pathX = dx;
          pathZ = dz;
        }
      }
    }
    const pathLength = Math.hypot(pathX, pathZ) || 1;
    pathX /= pathLength;
    pathZ /= pathLength;
    let chosen: { dx: number; dz: number; angle: number; solid: number; back: number; fore: number; cutter: number } | null = null;
    let thinnest = Infinity;
    let sawWall = false;
    for (let angle = -60; angle <= 60; angle += 5) {
      const radians = angle * Math.PI / 180;
      const dx = pathX * Math.cos(radians) - pathZ * Math.sin(radians);
      const dz = pathX * Math.sin(radians) + pathZ * Math.cos(radians);
      const measured = measureWall(door.position.x, door.position.z, dx, dz);
      if (measured.existing) continue;
      sawWall = true;
      thinnest = Math.min(thinnest, measured.solid);
      if (!measured.fits) continue;
      if (!chosen || measured.solid < chosen.solid - 0.05 || (Math.abs(measured.solid - chosen.solid) <= 0.05 && Math.abs(angle) < Math.abs(chosen.angle))) {
        chosen = { dx, dz, angle, solid: measured.solid, back: measured.back, fore: measured.fore, cutter: measured.cutter };
      }
    }
    if (!sawWall) {
      aims.set(door.id, { dx: pathX, dz: pathZ, angle: 0, solid: 0, cutter: 0, back: 0, fore: 0, mode: "existing opening" });
      door.status = "removed";
      console.log(`  ${door.id} existing opening`);
      continue;
    }
    if (!chosen || chosen.solid >= 25) {
      aims.set(door.id, { dx: pathX, dz: pathZ, angle: 0, solid: Number.isFinite(thinnest) ? thinnest : 0, cutter: 0, back: 0, fore: 0, mode: chosen && chosen.solid === 0 ? "existing opening" : "cannot cut" });
      door.status = "removed";
      console.log(`  ${door.id} ${chosen && chosen.solid === 0 ? "existing opening" : `cannot cut, thinnest solid ${Number.isFinite(thinnest) ? thinnest.toFixed(1) : "none"} ft`}`);
      continue;
    }
    if (chosen.solid === 0) {
      aims.set(door.id, { dx: chosen.dx, dz: chosen.dz, angle: chosen.angle, solid: 0, cutter: 0, back: 0, fore: 0, mode: "existing opening" });
      door.status = "removed";
      console.log(`  ${door.id} existing opening`);
      continue;
    }
    const mesh = componentMeshes.find((item) => item.label === door.component)?.mesh;
    let wallHeight = 0;
    if (mesh) {
      const p = mesh.positions;
      for (let vertex = 0; vertex < p.length; vertex += 3) {
        if (p[vertex + 1] < 0.4) continue;
        const along = (p[vertex] - door.position.x) * chosen.dx + (p[vertex + 2] - door.position.z) * chosen.dz;
        if (along < chosen.back - 1 || along > chosen.fore + 1) continue;
        const side = Math.hypot(p[vertex] - (door.position.x + chosen.dx * along), p[vertex + 2] - (door.position.z + chosen.dz * along));
        if (side <= 6) wallHeight = Math.max(wallHeight, p[vertex + 1]);
      }
    }
    if (wallHeight < 8) wallHeight = 8;
    const sized = sizeDoor(door, wallHeight);
    const start = { x: door.position.x + chosen.dx * (chosen.back - 3), z: door.position.z + chosen.dz * (chosen.back - 3) };
    const depth = chosen.fore - chosen.back + 6;
    door.width = sized.width;
    door.height = sized.height;
    door.wallHeight = Number(wallHeight.toFixed(1));
    door.arch = "round";
    door.direction = { x: chosen.dx, z: chosen.dz };
    door.cutterStart = { x: Number(start.x.toFixed(2)), z: Number(start.z.toFixed(2)) };
    door.cutterDepth = Number(depth.toFixed(2));
    aims.set(door.id, { ...chosen, cutter: Number(depth.toFixed(2)), mode: "cut" });
    const labels = new Set<string>([door.component]);
    for (let along = chosen.back; along <= chosen.fore; along += 0.5) {
      const id = componentAt(door.position.x + chosen.dx * along, door.position.z + chosen.dz * along);
      if (id > 0) labels.add(String(id).padStart(2, "0"));
      for (const side of [-door.width / 2, door.width / 2]) {
        const sideId = componentAt(door.position.x + chosen.dx * along - chosen.dz * side, door.position.z + chosen.dz * along + chosen.dx * side);
        if (sideId > 0) labels.add(String(sideId).padStart(2, "0"));
      }
    }
    cutLabels.set(door.id, [...labels]);
    console.log(`  ${door.id} aim ${chosen.angle}° solid ${chosen.solid.toFixed(1)} ft cutter ${depth.toFixed(1)} ft`);
  }
  field.wall.set(wallSnapshot);
  for (const door of doors) if (door.status !== "removed") clearDoor(field, door);
  erode(field);
  const after = plan.routes.map((route) => {
    const last = route.points?.[route.points.length - 1];
    const open = route.points?.length ? linked(route.points[0].x, route.points[0].z, last.x, last.z) : false;
    return { id: route.id, from: route.from, to: route.to, fourFootRoute: open };
  });
  const passage: { id: string; through: "yes" | "no"; mode: string; angle: number; solid: number; length: number; direction: { x: number; z: number }; slices: Record<string, "yes" | "no">; width: number; height: number; arch: string }[] = [];
  mkdirSync(out, { recursive: true });
  copyFileSync(path.join(source, "floor.obj"), path.join(out, "floor.obj"));
  const files = readdirSync(source).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  for (const file of files) copyFileSync(path.join(source, file), path.join(out, file));
  const wasm = await loadBooleanKernel();
  const cuts: { door: string; component: string; status: string; faces: number; width?: number; height?: number; wallHeight?: number; arch?: string; depth?: number; fragments?: { volume: number; action: string }[] }[] = [];
  for (const file of files) {
    const label = file.slice("component-".length, -".obj".length);
    const mine = doors.filter((door) => door.status !== "removed" && (cutLabels.get(door.id) ?? [door.component]).includes(label));
    if (!mine.length) continue;
    let mesh = readObj(path.join(out, file));
    let current = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    if (current.status() !== "NoError") {
      cuts.push({ door: mine.map((door) => door.id).join(","), component: label, status: current.status(), faces: mesh.indices.length / 3 });
      current.delete();
      continue;
    }
    const beforePieces = current.decompose();
    const beforeCount = beforePieces.length;
    for (const piece of beforePieces) piece.delete();
    for (const door of mine) {
      const ring = openingProfile(door.width, door.height);
      const section = new wasm.CrossSection([ring], "Positive");
      const depth = door.cutterDepth ?? 12;
      const prism = section.extrude(depth);
      section.delete();
      const acrossX = -door.direction.z;
      const acrossZ = door.direction.x;
      const ox = door.cutterStart?.x ?? door.position.x - door.direction.x * depth / 2;
      const oz = door.cutterStart?.z ?? door.position.z - door.direction.z * depth / 2;
      const matrix = [
        acrossX, 0, acrossZ, 0,
        0, 1, 0, 0,
        door.direction.x, 0, door.direction.z, 0,
        ox, 0, oz, 1,
      ];
      const tool = prism.transform(matrix);
      prism.delete();
      const next = current.subtract(tool);
      tool.delete();
      current.delete();
      current = next;
      const status = current.status();
      cuts.push({ door: door.id, component: label, status: status === "NoError" ? "manifold" : status, faces: status === "NoError" ? current.getMesh().triVerts.length / 3 : 0, width: door.width, height: door.height, wallHeight: door.wallHeight ?? 0, arch: door.arch ?? "round", depth });
      console.log(`  ${door.id} on ${label}: ${status} ${door.width.toFixed(1)}x${door.height.toFixed(1)} wall ${door.wallHeight} ft depth ${depth.toFixed(1)}`);
      if (status !== "NoError") break;
    }
    const fragments: { volume: number; action: "deleted" | "flagged" }[] = [];
    if (current.status() === "NoError") {
      const pieces = current.decompose();
      const measured = pieces.map((piece) => {
        const raw = piece.getMesh();
        const stride = raw.numProp || 3;
        let sum = 0;
        for (let index = 0; index < raw.triVerts.length; index += 3) {
          const a = raw.triVerts[index] * stride;
          const b = raw.triVerts[index + 1] * stride;
          const c = raw.triVerts[index + 2] * stride;
          const ax = raw.vertProperties[a];
          const ay = raw.vertProperties[a + 1];
          const az = raw.vertProperties[a + 2];
          const bx = raw.vertProperties[b];
          const by = raw.vertProperties[b + 1];
          const bz = raw.vertProperties[b + 2];
          const cx = raw.vertProperties[c];
          const cy = raw.vertProperties[c + 1];
          const cz = raw.vertProperties[c + 2];
          sum += ax * (by * cz - cy * bz) + bx * (cy * az - ay * cz) + cx * (ay * bz - by * az);
        }
        return { piece, volume: Math.abs(sum) / 6 };
      }).sort((a, b) => b.volume - a.volume);
      const keep = [];
      measured.forEach((item, index) => {
        const created = pieces.length > beforeCount && index > 0;
        if (created && item.volume < 50) {
          fragments.push({ volume: Number(item.volume.toFixed(1)), action: "deleted" });
          item.piece.delete();
          return;
        }
        if (created) fragments.push({ volume: Number(item.volume.toFixed(1)), action: "flagged" });
        keep.push(item.piece);
      });
      if (keep.length !== measured.length) {
        let body = keep[0];
        for (let index = 1; index < keep.length; index += 1) {
          const next = body.add(keep[index]);
          body.delete();
          keep[index].delete();
          body = next;
        }
        current.delete();
        current = body;
      } else {
        for (const item of keep) item.delete();
      }
      if (fragments.length) cuts.push({ door: mine.map((door) => door.id).join(","), component: label, status: "fragments", faces: 0, fragments });
    }
    if (current.status() === "NoError") {
      const raw = current.getMesh();
      const stride = raw.numProp || 3;
      const count = raw.vertProperties.length / stride;
      const positions = new Float32Array(count * 3);
      for (let index = 0; index < count; index += 1) {
        positions[index * 3] = raw.vertProperties[index * stride];
        positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
        positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
      }
      writeObj(path.join(out, file), positions, raw.triVerts);
    }
    current.delete();
  }
  const cutMeshes = readdirSync(out).filter((name) => /^component-\d+\.obj$/.test(name)).map((file) => readObj(path.join(out, file)));
  const sliceHits = (x: number, z: number, dx: number, dz: number, y: number) => {
    const all: number[] = [];
    for (const mesh of cutMeshes) all.push(...rayHits(mesh, x, y, z, dx, dz));
    all.sort((a, b) => a - b);
    const unique: number[] = [];
    for (const t of all) if (!unique.length || t - unique[unique.length - 1] > 0.12) unique.push(t);
    return unique;
  };
  const outside = (hits: number[], t: number) => hits.filter((hit) => hit < t - 0.08).length % 2 === 0;
  for (const door of doors) {
    const aim = aims.get(door.id);
    if (!aim) continue;
    const slices: Record<string, "yes" | "no"> = {};
    if (aim.mode === "cut") {
      for (const y of [1, 4, 7]) {
        const hits = sliceHits(door.position.x, door.position.z, aim.dx, aim.dz, y);
        let broken = outside(hits, aim.back - 3) && outside(hits, aim.fore + 3);
        for (let t = aim.back; t <= aim.fore && broken; t += 0.5) if (!outside(hits, t)) broken = false;
        slices[`y${y}`] = broken ? "yes" : "no";
      }
    }
    const through = aim.mode === "existing opening" ? "yes" : aim.mode === "cut" && slices.y1 === "yes" && slices.y4 === "yes" && slices.y7 === "yes" ? "yes" : "no";
    passage.push({
      id: door.id,
      through,
      mode: aim.mode,
      angle: aim.angle,
      solid: aim.solid,
      length: aim.cutter,
      direction: { x: Number(aim.dx.toFixed(3)), z: Number(aim.dz.toFixed(3)) },
      slices,
      width: Number(door.width.toFixed(1)),
      height: Number(door.height.toFixed(1)),
      arch: "round",
    });
  }
  const stored = JSON.parse(readFileSync(planPath, "utf8")) as { doors: Door[] };
  for (const door of stored.doors) {
    const live = doors.find((item) => item.id === door.id);
    if (!live) continue;
    door.width = Number(live.width.toFixed(2));
    door.height = Number(live.height.toFixed(2));
    door.wallHeight = live.wallHeight;
    door.arch = live.arch;
    door.cutterDepth = live.cutterDepth;
    door.cutterStart = live.cutterStart;
    door.direction = live.direction;
    door.position = live.position;
    door.status = live.status;
  }
  writeFileSync(planPath, `${JSON.stringify(stored, null, 2)}\n`);
  const doorAt = (id: string) => doors.find((door) => door.id === id);
  const fromDoor = doorAt("D01");
  const toDoor = doorAt("D03");
  const door1ToDoor3 = fromDoor && toDoor ? linked(fromDoor.position.x, fromDoor.position.z, toDoor.position.x, toDoor.position.z) : false;
  const blocked = passage.filter((door) => door.through !== "yes").map((door) => door.id);
  const held = passage.filter((door) => door.mode === "existing opening" || door.mode === "cannot cut");
  const report = {
    source: variant,
    output: path.basename(out),
    doors: doors.length,
    sizes: passage,
    blocked,
    walkability: {
      before,
      after,
      note: "A 4 ft route is a path on the floor at least 2 ft from a wall. Each door is tested on its own centerline after the cutter is opened.",
    },
    cuts,
  };
  writeFileSync(path.join(out, "doors-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ output: path.basename(out), doors: passage, blocked, held: held.length, heldDoors: held.map((door) => ({ id: door.id, mode: door.mode, solid: door.solid })), fragments: cuts.filter((cut) => cut.fragments?.length) }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
