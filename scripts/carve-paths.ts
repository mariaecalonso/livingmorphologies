/**
 * Sweeps an arched tunnel along each circulation path and subtracts it
 * from the wall components. The floor is copied. The cutter stops at 12 ft,
 * so roof-extension lofts above 16 ft are not cut.
 *
 * Usage: npx tsx scripts/carve-paths.ts <variant> [outputFolder]
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const PATHS = path.join(ROOT, "data", "interpretation", "circulation-paths.json");
const PLAN = path.join(ROOT, "data", "interpretation", "circulation-plan.json");

type Pt = { x: number; z: number };
type PathItem = { id: string; points: Pt[]; kind?: string };
type Mesh = { positions: Float32Array; indices: Uint32Array; min: [number, number, number]; max: [number, number, number] };
type Segment = { id: string; ox: number; oz: number; dx: number; dz: number; length: number; width: number; height: number };
type DoorItem = { id: string; status: string; kind: string; width?: number; position: { x: number; z: number }; direction: { x: number; z: number }; overrideWidth?: number; overrideHeight?: number };

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      const x = Number(part[1]);
      const y = Number(part[2]);
      const z = Number(part[3]);
      positions.push(x, y, z);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices), min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function writeObj(file: string, positions: Float32Array, indices: Uint32Array) {
  const lines: string[] = [];
  for (let index = 0; index < positions.length; index += 3) lines.push(`v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}`);
  for (let index = 0; index < indices.length; index += 3) lines.push(`f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function archProfile(width: number, height = 12) {
  const y0 = 0.05;
  const half = width / 2;
  // The named height is the clearance. The apex sits 0.05 ft above it.
  // A vertex exactly on that plane splits the wall section into open chains.
  const crown = height + 0.05;
  const rise = Math.min(half, Math.max(1, crown - y0 - 1));
  const spring = Math.max(y0 + 0.5, crown - rise);
  const ring: [number, number][] = [[-half, y0], [half, y0], [half, spring]];
  for (let step = 1; step <= 16; step += 1) {
    const angle = Math.PI * (step / 16);
    ring.push([Math.cos(angle) * half, spring + Math.sin(angle) * rise]);
  }
  ring.push([-half, spring]);
  return ring;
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
    const span = Math.hypot(b.x - a.x, b.z - a.z) || 1;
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

function segmentsOf(item: PathItem): Segment[] {
  const width = item.kind === "main" ? 10 : 8;
  const points = simplify(item.points, 1.5);
  const out: Segment[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    let dx = to.x - from.x;
    let dz = to.z - from.z;
    let length = Math.hypot(dx, dz);
    if (length < 0.5) continue;
    dx /= length;
    dz /= length;
    let ox = from.x;
    let oz = from.z;
    if (index === 1) {
      ox -= dx * 10;
      oz -= dz * 10;
      length += 10;
    } else {
      ox -= dx * (width / 2);
      oz -= dz * (width / 2);
      length += width / 2;
    }
    if (index === points.length - 1) length += 10;
    else length += width / 2;
    out.push({ id: item.id, ox, oz, dx, dz, length, width, height: 12 });
  }
  return out;
}

/** A path segment that lies in an existing opening is not swept. The clear length includes the tunnel half-width and the 10 ft end extension, so the cutter stops at the opening. */
function clipOpenings(segment: Segment, openings: { x: number; z: number; radius: number }[]): Segment[] {
  const cut: [number, number][] = [];
  for (const opening of openings) {
    const ax = segment.ox - opening.x;
    const az = segment.oz - opening.z;
    const b = 2 * (ax * segment.dx + az * segment.dz);
    const c = ax * ax + az * az - opening.radius * opening.radius;
    const disc = b * b - 4 * c;
    if (disc < 0) continue;
    const root = Math.sqrt(disc);
    const t0 = Math.max(0, (-b - root) / 2);
    const t1 = Math.min(segment.length, (-b + root) / 2);
    if (t1 - t0 > 0.2) cut.push([t0, t1]);
  }
  if (!cut.length) return [segment];
  cut.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const span of cut) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1] + 0.2) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  const kept: Segment[] = [];
  const emit = (from: number, to: number) => {
    if (to - from < 0.5) return;
    kept.push({ ...segment, ox: segment.ox + segment.dx * from, oz: segment.oz + segment.dz * from, length: to - from });
  };
  let cursor = 0;
  for (const [from, to] of merged) {
    emit(cursor, from);
    cursor = to;
  }
  emit(cursor, segment.length);
  return kept;
}

function indexMesh(mesh: Mesh) {
  const buckets = new Map<string, number[]>();
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face] * 3;
    const b = idx[face + 1] * 3;
    const c = idx[face + 2] * 3;
    const minY = Math.min(p[a + 1], p[b + 1], p[c + 1]);
    const maxY = Math.max(p[a + 1], p[b + 1], p[c + 1]);
    if (maxY < 0.4 || minY > 14) continue;
    const minX = Math.min(p[a], p[b], p[c]);
    const maxX = Math.max(p[a], p[b], p[c]);
    const minZ = Math.min(p[a + 2], p[b + 2], p[c + 2]);
    const maxZ = Math.max(p[a + 2], p[b + 2], p[c + 2]);
    for (let ix = Math.floor(minX / 8); ix <= Math.floor(maxX / 8); ix += 1) {
      for (let iz = Math.floor(minZ / 8); iz <= Math.floor(maxZ / 8); iz += 1) {
        const key = `${ix}:${iz}`;
        const list = buckets.get(key);
        if (list) list.push(face);
        else buckets.set(key, [face]);
      }
    }
  }
  return buckets;
}

function rayHits(mesh: Mesh, buckets: Map<string, number[]>, ox: number, oy: number, oz: number, dx: number, dz: number) {
  const faces = new Set<number>();
  for (let step = -80; step <= 80; step += 8) {
    const list = buckets.get(`${Math.floor((ox + dx * step) / 8)}:${Math.floor((oz + dz * step) / 8)}`);
    if (list) for (const face of list) faces.add(face);
  }
  const hits: number[] = [];
  const p = mesh.positions;
  const idx = mesh.indices;
  for (const face of faces) {
    const a = idx[face] * 3;
    const b = idx[face + 1] * 3;
    const c = idx[face + 2] * 3;
    const ay = p[a + 1];
    const by = p[b + 1];
    const cy = p[c + 1];
    if ((ay < oy && by < oy && cy < oy) || (ay > oy && by > oy && cy > oy)) continue;
    const e1x = p[b] - p[a];
    const e1y = by - ay;
    const e1z = p[b + 2] - p[a + 2];
    const e2x = p[c] - p[a];
    const e2y = cy - ay;
    const e2z = p[c + 2] - p[a + 2];
    const hx = -dz * e2y;
    const hy = dz * e2x - dx * e2z;
    const hz = dx * e2y;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < 1e-8) continue;
    const inv = 1 / det;
    const sx = ox - p[a];
    const sy = oy - ay;
    const sz = oz - p[a + 2];
    const u = inv * (sx * hx + sy * hy + sz * hz);
    if (u < -1e-4 || u > 1 + 1e-4) continue;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = inv * (dx * qx + dz * qz);
    if (v < -1e-4 || u + v > 1 + 1e-4) continue;
    const t = inv * (e2x * qx + e2y * qy + e2z * qz);
    if (t > -40 && t < 40) hits.push(t);
  }
  hits.sort((left, right) => left - right);
  const unique: number[] = [];
  for (const t of hits) if (!unique.length || t - unique[unique.length - 1] > 0.12) unique.push(t);
  return unique;
}

function outside(hits: number[], t: number) {
  return hits.filter((hit) => hit < t - 0.08).length % 2 === 0;
}

function volumeOf(raw: { numProp: number; vertProperties: Float32Array | number[]; triVerts: Uint32Array | number[] }) {
  const stride = raw.numProp || 3;
  let sum = 0;
  for (let index = 0; index < raw.triVerts.length; index += 3) {
    const a = Number(raw.triVerts[index]) * stride;
    const b = Number(raw.triVerts[index + 1]) * stride;
    const c = Number(raw.triVerts[index + 2]) * stride;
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
  return Math.abs(sum) / 6;
}

function overlaps(mesh: Mesh, segment: Segment) {
  const pad = segment.width / 2 + 2;
  const ax = segment.ox;
  const az = segment.oz;
  const bx = segment.ox + segment.dx * segment.length;
  const bz = segment.oz + segment.dz * segment.length;
  const minX = Math.min(ax, bx) - pad;
  const maxX = Math.max(ax, bx) + pad;
  const minZ = Math.min(az, bz) - pad;
  const maxZ = Math.max(az, bz) + pad;
  return maxX >= mesh.min[0] && minX <= mesh.max[0] && maxZ >= mesh.min[2] && minZ <= mesh.max[2] && mesh.min[1] < 16;
}

function stampCells(cells: Map<string, number[]>, x: number, y: number, z: number) {
  const key = `${Math.round(x / 0.5)},${Math.round(y / 0.5)},${Math.round(z / 0.5)}`;
  const list = cells.get(key);
  if (list) list.push(x, y, z);
  else cells.set(key, [x, y, z]);
}

function touchesFloor(raw: { numProp: number; vertProperties: ArrayLike<number> }) {
  const stride = raw.numProp || 3;
  let minY = Infinity;
  for (let index = 1; index < raw.vertProperties.length; index += stride) minY = Math.min(minY, Number(raw.vertProperties[index]));
  return minY <= 0.5;
}

function surfaceCells(dir: string, skip: string, body: { getMesh(): { numProp: number; vertProperties: ArrayLike<number> } } | undefined) {
  const cells = new Map<string, number[]>();
  const stamp = (positions: ArrayLike<number>, stride: number) => {
    for (let index = 0; index < positions.length; index += stride) stampCells(cells, Number(positions[index]), Number(positions[index + 1]), Number(positions[index + 2]));
  };
  if (body) {
    const raw = body.getMesh();
    stamp(raw.vertProperties, raw.numProp || 3);
  }
  for (const name of readdirSync(dir)) {
    if (!/^component-\d+\.obj$/.test(name) || name === skip) continue;
    stamp(readObj(path.join(dir, name)).positions, 3);
  }
  return cells;
}

function nearCells(raw: { numProp: number; vertProperties: ArrayLike<number> }, cells: Map<string, number[]>) {
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const step = Math.max(1, Math.floor(count / 2000));
  for (let index = 0; index < count; index += step) {
    const x = Number(raw.vertProperties[index * stride]);
    const y = Number(raw.vertProperties[index * stride + 1]);
    const z = Number(raw.vertProperties[index * stride + 2]);
    const ix = Math.round(x / 0.5);
    const iy = Math.round(y / 0.5);
    const iz = Math.round(z / 0.5);
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = cells.get(`${ix + dx},${iy + dy},${iz + dz}`);
      if (!list) continue;
      for (let point = 0; point < list.length; point += 3) {
        if (Math.hypot(x - list[point], y - list[point + 1], z - list[point + 2]) <= 0.5) return true;
      }
    }
  }
  return false;
}

async function carve(variant: string, outputName: string) {
  const source = path.join(BLOCK, variant);
  const out = path.join(BLOCK, outputName);
  if (path.resolve(out) === path.resolve(source)) throw new Error("The carve output must be a new folder.");
  const catalog = JSON.parse(readFileSync(PATHS, "utf8")) as { paths: PathItem[] };
  const paths = catalog.paths.filter((item) => item.kind !== "entrance" && item.id !== "P02" && item.id !== "P07" && item.points.length >= 2);
  const plan = JSON.parse(readFileSync(PLAN, "utf8")) as { doors: DoorItem[] };
  const doors = plan.doors.filter((door) => door.status !== "removed" && door.kind !== "existing" && door.position && door.direction);
  const doorSegments = doors.map((door) => {
    const span = Math.hypot(door.direction.x, door.direction.z) || 1;
    const dx = door.direction.x / span;
    const dz = door.direction.z / span;
    const custom = typeof door.overrideWidth === "number" && typeof door.overrideHeight === "number";
    const width = custom ? door.overrideWidth : 10;
    const height = custom ? door.overrideHeight : 12;
    return { id: door.id, ox: door.position.x - dx * 20, oz: door.position.z - dz * 20, dx, dz, length: 40, width, height };
  });
  const openings = plan.doors
    .filter((door) => door.kind === "existing" && door.position)
    .map((door) => ({ x: door.position.x, z: door.position.z, half: (door.width ?? 6) / 2 }));
  const swept = [
    ...paths.flatMap(segmentsOf).flatMap((segment) => clipOpenings(segment, openings.map((opening) => ({ x: opening.x, z: opening.z, radius: opening.half + segment.width / 2 + 10 })))),
    ...doorSegments,
  ];
  const bridgeFiles: string[] = [];
  const listBridges = (dir: string) => {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const full = path.join(dir, name);
      if (name.endsWith(".obj")) bridgeFiles.push(full);
      else if (!name.includes(".")) listBridges(full);
    }
  };
  const bridgeRoot = existsSync(path.join(source, "bridges")) ? path.join(source, "bridges") : path.join(BLOCK, "S2g-fuse-interior-v3-joined", "bridges");
  listBridges(bridgeRoot);
  const bridges: { id: string; minX: number; maxX: number; minZ: number; maxZ: number }[] = [];
  for (const file of bridgeFiles) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.startsWith("v ")) continue;
      const part = line.trim().split(/\s+/);
      const x = Number(part[1]);
      const z = Number(part[3]);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    if (minX < Infinity) bridges.push({ id: path.basename(file, ".obj").replace(/^bridge-/, ""), minX, maxX, minZ, maxZ });
  }
  const crossesBridge = (segment: Segment) => {
    const pad = segment.width / 2;
    for (let t = 0; t <= segment.length; t += 1) {
      const x = segment.ox + segment.dx * t;
      const z = segment.oz + segment.dz * t;
      if (bridges.some((box) => x >= box.minX - pad && x <= box.maxX + pad && z >= box.minZ - pad && z <= box.maxZ + pad)) return true;
    }
    return false;
  };
  const keptSweep: Segment[] = [];
  const skippedJoins: string[] = [];
  for (const segment of swept) {
    const doorway = segment.id.startsWith("D");
    if (!doorway && crossesBridge(segment)) {
      skippedJoins.push(segment.id);
      console.log(`  ${segment.id} skipped, it would cut a join bridge`);
      continue;
    }
    keptSweep.push(segment);
  }
  const segments = keptSweep;
  console.log(`${variant}: ${paths.length} paths, ${doors.length} doors, ${segments.length} segments, ${skippedJoins.length} sweeps kept off joins`);
  mkdirSync(out, { recursive: true });
  copyFileSync(path.join(source, "floor.obj"), path.join(out, "floor.obj"));
  const files = readdirSync(source).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  for (const file of files) copyFileSync(path.join(source, file), path.join(out, file));
  const planned: { path: string; x: number; z: number; dx: number; dz: number; back: number; fore: number; thickness: number }[] = [];
  const doorWalls: { id: string; x: number; z: number; dx: number; dz: number; back: number; fore: number; thickness: number }[] = [];
  const dangling: { id: string; x: number; z: number }[] = [];
  {
    const sourceMeshes = files.map((file) => readObj(path.join(source, file)));
    const sourceIndex = sourceMeshes.map((mesh) => indexMesh(mesh));
    const hitsAt = (x: number, z: number, dx: number, dz: number) => {
      const hits = sourceMeshes.flatMap((mesh, meshIndex) => rayHits(mesh, sourceIndex[meshIndex], x, 4, z, dx, dz));
      hits.sort((left, right) => left - right);
      const unique: number[] = [];
      for (const t of hits) if (!unique.length || t - unique[unique.length - 1] > 0.12) unique.push(t);
      return unique;
    };
    const openAt = (x: number, z: number, dx: number, dz: number) => {
      const hits = hitsAt(x, z, dx, dz);
      return outside(hits, 0.25) && outside(hits, -0.25);
    };
    const pierBlocks = (x: number, z: number, dx: number, dz: number) => {
      const px = -dz;
      const pz = dx;
      return [-2, 2].some((side) => !openAt(x + px * side, z + pz * side, dx, dz));
    };
    const byPath = new Map<string, Segment[]>();
    for (const seg of segments) {
      if (!seg.id.startsWith("P")) continue;
      const list = byPath.get(seg.id) ?? [];
      list.push(seg);
      byPath.set(seg.id, list);
    }
    for (const [id, segs] of byPath) {
      segs.forEach((seg, index) => {
        const last = index === segs.length - 1;
        const limit = seg.length + 80;
        let runStart = -1;
        let runEnd = -1;
        let extendedTo = seg.length;
        for (let t = 0; t <= limit; t += 1) {
          const x = seg.ox + seg.dx * t;
          const z = seg.oz + seg.dz * t;
          if (!openAt(x, z, seg.dx, seg.dz)) {
            if (runStart < 0) runStart = t;
            runEnd = t;
            continue;
          }
          if (runStart < 0 || t < runEnd + 3) continue;
          if (t > seg.length) extendedTo = Math.max(extendedTo, t);
          if (pierBlocks(x, z, seg.dx, seg.dz)) seg.width = 12;
          runStart = -1;
          runEnd = -1;
        }
        if (runStart >= 0 && last && runStart >= seg.length - 12) {
          dangling.push({ id, x: Number((seg.ox + seg.dx * Math.min(runStart, seg.length)).toFixed(1)), z: Number((seg.oz + seg.dz * Math.min(runStart, seg.length)).toFixed(1)) });
          if (runStart < seg.length) seg.length = Math.max(1, runStart - 0.5);
          console.log(`  ${id} dangling end at (${dangling[dangling.length - 1].x}, ${dangling[dangling.length - 1].z}), not cut`);
          return;
        }
        if (extendedTo > seg.length + 0.5) {
          console.log(`  ${id} extended ${(extendedTo - seg.length).toFixed(1)} ft, width ${seg.width}`);
          seg.length = extendedTo;
        }
      });
    }
    for (const item of paths) {
      const segs = byPath.get(item.id);
      const seg = segs?.[segs.length - 1];
      const end = item.points[item.points.length - 1];
      if (!seg || !end) continue;
      const hits = hitsAt(end.x, end.z, seg.dx, seg.dz);
      const merged: [number, number][] = [];
      for (let pair = 0; pair + 1 < hits.length; pair += 2) {
        const solid: [number, number] = [hits[pair], hits[pair + 1]];
        if (solid[1] < 0 || solid[0] > 40 || solid[1] - solid[0] < 1.5) continue;
        const previous = merged[merged.length - 1];
        if (previous && solid[0] - previous[1] < 3) previous[1] = Math.max(previous[1], solid[1]);
        else merged.push(solid);
      }
      const wall = merged.find((solid) => solid[0] <= 4 && solid[1] > 0.5);
      if (!wall) continue;
      const endT = (end.x - seg.ox) * seg.dx + (end.z - seg.oz) * seg.dz;
      if (wall[1] + 3 <= 80 && outside(hits, wall[1] + 3)) {
        const need = endT + wall[1] + 3;
        if (pierBlocks(end.x + seg.dx * (wall[1] + 3), end.z + seg.dz * (wall[1] + 3), seg.dx, seg.dz)) seg.width = 12;
        if (need > seg.length) {
          console.log(`  ${item.id} end cleared ${wall[1].toFixed(1)} ft wall, +${(need - seg.length).toFixed(1)} ft, width ${seg.width}`);
          seg.length = need;
        }
        const drop = dangling.findIndex((entry) => entry.id === item.id);
        if (drop >= 0) dangling.splice(drop, 1);
      } else if (!dangling.some((entry) => entry.id === item.id)) {
        dangling.push({ id: item.id, x: Number(end.x.toFixed(1)), z: Number(end.z.toFixed(1)) });
        if (wall[0] < 1) seg.length = Math.max(1, endT + wall[0] - 0.5);
        console.log(`  ${item.id} dangling end, no open floor within 40 ft`);
      }
    }
    for (const item of paths) {
      let carry = 0;
      for (let index = 1; index < item.points.length; index += 1) {
        const from = item.points[index - 1];
        const to = item.points[index];
        const span = Math.hypot(to.x - from.x, to.z - from.z);
        if (span < 0.5) continue;
        const dx = (to.x - from.x) / span;
        const dz = (to.z - from.z) / span;
        for (let walked = 0; walked <= span; walked += 2) {
          if (carry > 0) {
            carry -= 2;
            continue;
          }
          const x = from.x + dx * walked;
          const z = from.z + dz * walked;
          const unique = hitsAt(x, z, dx, dz);
          const solids: [number, number][] = [];
          for (let pair = 0; pair + 1 < unique.length; pair += 2) solids.push([unique[pair], unique[pair + 1]]);
          const solid = solids.find((interval) => interval[0] <= 0.6 && interval[1] >= -0.6 && interval[1] - interval[0] >= 1.5 && interval[1] - interval[0] < 40);
          if (!solid) continue;
          planned.push({
            path: item.id,
            x: Number((x + dx * ((solid[0] + solid[1]) / 2)).toFixed(2)),
            z: Number((z + dz * ((solid[0] + solid[1]) / 2)).toFixed(2)),
            dx,
            dz,
            back: solid[0],
            fore: solid[1],
            thickness: Number((solid[1] - solid[0]).toFixed(1)),
          });
          carry = solid[1];
        }
      }
    }
    for (const door of doorSegments) {
      const originX = door.ox + door.dx * 20;
      const originZ = door.oz + door.dz * 20;
      const unique = hitsAt(originX, originZ, door.dx, door.dz);
      const solids: [number, number][] = [];
      for (let pair = 0; pair + 1 < unique.length; pair += 2) solids.push([unique[pair], unique[pair + 1]]);
      for (const solid of solids) {
        if (solid[1] < -20 || solid[0] > 20) continue;
        if (solid[1] - solid[0] < 1.5 || solid[1] - solid[0] >= 40) continue;
        doorWalls.push({
          id: door.id,
          x: Number((originX + door.dx * ((solid[0] + solid[1]) / 2)).toFixed(2)),
          z: Number((originZ + door.dz * ((solid[0] + solid[1]) / 2)).toFixed(2)),
          dx: door.dx,
          dz: door.dz,
          back: solid[0],
          fore: solid[1],
          thickness: Number((solid[1] - solid[0]).toFixed(1)),
        });
      }
    }
    const reachPast = (seg: Segment) => {
      const hits = hitsAt(seg.ox, seg.oz, seg.dx, seg.dz);
      const solids: [number, number][] = [];
      for (let pair = 0; pair + 1 < hits.length; pair += 2) {
        const solid: [number, number] = [hits[pair], hits[pair + 1]];
        if (solid[1] < 0 || solid[0] > seg.length + 1 || solid[1] - solid[0] < 1.5) continue;
        const previous = solids[solids.length - 1];
        if (previous && solid[0] - previous[1] < 3) previous[1] = Math.max(previous[1], solid[1]);
        else solids.push(solid);
      }
      for (const solid of solids) {
        const clear = solid[1] + 3;
        if (clear <= seg.length + 0.05 || !outside(hits, clear)) continue;
        console.log(`  ${seg.id} far face ${solid[1].toFixed(1)} ft, open floor at ${clear.toFixed(1)} ft`);
        seg.length = Math.max(seg.length, clear);
      }
    };
    for (const seg of segments) reachPast(seg);
    console.log(`  ${planned.length} wall crossings on the source, ${doorWalls.length} door walls`);
  }
  const wasm = await loadBooleanKernel();
  const sections = new Map<string, { extrude: (depth: number) => { transform: (matrix: number[]) => { delete: () => void }; delete: () => void }; delete: () => void }>();
  const sectionFor = (width: number, height: number) => {
    const key = `${width}x${height}`;
    let section = sections.get(key);
    if (!section) {
      section = new wasm.CrossSection([archProfile(width, height)], "Positive");
      sections.set(key, section);
    }
    return section;
  };
  const removed: { component: string; volume: number }[] = [];
  for (const file of files) {
    const label = file.slice("component-".length, -".obj".length);
    const mesh = readObj(path.join(source, file));
    if (mesh.min[1] > 16) {
      console.log(`  ${label} is above 16 ft. Left untouched.`);
      continue;
    }
    const mine = segments.filter((segment) => overlaps(mesh, segment));
    if (!mine.length) {
      console.log(`  ${label} no path`);
      continue;
    }
    let current = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    if (current.status() !== "NoError") {
      console.log(`  ${label} source ${current.status()}`);
      current.delete();
      continue;
    }
    const before = current.decompose();
    const beforeCount = before.length;
    for (const piece of before) piece.delete();
    for (const segment of mine) {
      const section = sectionFor(segment.width, segment.height);
      const prism = section.extrude(segment.length);
      const matrix = [
        -segment.dz, 0, segment.dx, 0,
        0, 1, 0, 0,
        segment.dx, 0, segment.dz, 0,
        segment.ox, 0, segment.oz, 1,
      ];
      const tool = prism.transform(matrix);
      prism.delete();
      const next = current.subtract(tool);
      tool.delete();
      const status = next.status();
      current.delete();
      current = next;
      if (status !== "NoError") {
        console.log(`  ${label} ${segment.id} ${status}`);
        break;
      }
    }
    if (current.status() !== "NoError") {
      current.delete();
      continue;
    }
    const pieces = current.decompose();
    const measured = pieces.map((piece) => ({ piece, volume: volumeOf(piece.getMesh()) })).sort((a, b) => b.volume - a.volume);
    const created = pieces.length > beforeCount;
    const keep = measured.length ? [measured[0]] : [];
    const proximity = created ? surfaceCells(out, file, measured[0]?.piece) : null;
    for (const item of measured.slice(1)) {
      if (!(created && item.volume > 20)) {
        keep.push(item);
        continue;
      }
      const raw = item.piece.getMesh();
      const grounded = touchesFloor(raw) || (proximity ? nearCells(raw, proximity) : false);
      if (grounded) {
        keep.push(item);
        console.log(`  ${label} fragment ${item.volume.toFixed(1)} cu ft merged`);
      } else {
        removed.push({ component: label, volume: Number(item.volume.toFixed(1)) });
        console.log(`  ${label} fragment ${item.volume.toFixed(1)} cu ft removed`);
        item.piece.delete();
      }
    }
    if (created && keep.length !== measured.length && keep[0]) {
      let body = keep[0].piece;
      for (let index = 1; index < keep.length; index += 1) {
        const next = body.add(keep[index].piece);
        body.delete();
        keep[index].piece.delete();
        body = next;
      }
      current.delete();
      current = body;
    } else {
      for (const item of measured) item.piece.delete();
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
      console.log(`  ${label} carved, ${mine.length} segments, ${raw.triVerts.length / 3} faces`);
    }
    current.delete();
  }
  for (const entry of sections.values()) entry.delete();

  const carved = readdirSync(out).filter((name) => /^component-\d+\.obj$/.test(name)).sort().map((file) => readObj(path.join(out, file)));
  const carvedIndex = carved.map((mesh) => indexMesh(mesh));
  const crossings = planned.map((item) => {
    const originX = item.x - item.dx * ((item.back + item.fore) / 2);
    const originZ = item.z - item.dz * ((item.back + item.fore) / 2);
    const slices: Record<string, "yes" | "no"> = {};
    for (const y of [1, 4, 7]) {
      const layer = carved.flatMap((mesh, meshIndex) => rayHits(mesh, carvedIndex[meshIndex], originX, y, originZ, item.dx, item.dz));
      layer.sort((left, right) => left - right);
      const unique: number[] = [];
      for (const t of layer) if (!unique.length || t - unique[unique.length - 1] > 0.12) unique.push(t);
      let open = outside(unique, item.back - 3) && outside(unique, item.fore + 3);
      for (let t = item.back; t <= item.fore && open; t += 0.5) if (!outside(unique, t)) open = false;
      slices[`y${y}`] = open ? "yes" : "no";
    }
    return {
      path: item.path,
      x: item.x,
      z: item.z,
      thickness: item.thickness,
      y1: slices.y1 as "yes" | "no",
      y4: slices.y4 as "yes" | "no",
      y7: slices.y7 as "yes" | "no",
      through: slices.y1 === "yes" && slices.y4 === "yes" && slices.y7 === "yes" ? "yes" as const : "no" as const,
    };
  });
  const doorReports = doorSegments.map((door) => {
    const walls = doorWalls.filter((wall) => wall.id === door.id);
    const originX = door.ox + door.dx * 20;
    const originZ = door.oz + door.dz * 20;
    const checked = walls.map((wall) => {
      const slices: Record<string, "yes" | "no"> = {};
      for (const y of [1, 4, 7]) {
        const layer = carved.flatMap((mesh, meshIndex) => rayHits(mesh, carvedIndex[meshIndex], originX, y, originZ, wall.dx, wall.dz));
        layer.sort((left, right) => left - right);
        const unique: number[] = [];
        for (const t of layer) if (!unique.length || t - unique[unique.length - 1] > 0.12) unique.push(t);
        let open = outside(unique, wall.back - 3) && outside(unique, wall.fore + 3);
        for (let t = wall.back; t <= wall.fore && open; t += 0.5) if (!outside(unique, t)) open = false;
        slices[`y${y}`] = open ? "yes" : "no";
      }
      return { x: wall.x, z: wall.z, thickness: wall.thickness, y1: slices.y1, y4: slices.y4, y7: slices.y7, through: slices.y1 === "yes" && slices.y4 === "yes" && slices.y7 === "yes" ? "yes" as const : "no" as const };
    });
    return { id: door.id, width: door.width, height: door.height, walls: checked, through: checked.length > 0 && checked.every((wall) => wall.through === "yes") ? "yes" as const : "no" as const };
  });
  const report = {
    source: variant,
    output: outputName,
    paths: paths.map((item) => item.id),
    widths: { main: 10, other: 8 },
    height: 12,
    arch: "semicircle on straight jambs",
    bottom: 0.05,
    endExtension: 10,
    floor: "copied",
    roofAbove16: "untouched",
    crossings,
    open: crossings.filter((item) => item.through === "yes").length,
    closed: crossings.filter((item) => item.through === "no").map((item) => item.path),
    dangling,
    fragmentsRemoved: removed,
    doors: doorReports,
  };
  writeFileSync(path.join(out, "paths-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ output: outputName, crossings: crossings.length, open: report.open, closed: report.closed, dangling, fragments: removed, doors: doorReports.map((door) => ({ id: door.id, through: door.through, width: door.width, height: door.height, walls: door.walls.length })) }, null, 2));
}

async function main() {
  const variant = process.argv[2] || "S2g-fuse-interior-v3";
  const outputName = process.argv[3] || `${variant}-paths`;
  await carve(variant, outputName);
  if (variant === "S2g-fuse-interior-v3" && process.argv.includes("--soft2")) {
    const soft = path.join(BLOCK, "S2g-fuse-soft2");
    if (readdirSync(BLOCK).includes("S2g-fuse-soft2")) {
      console.log(`soft2 present at ${soft}`);
      await carve("S2g-fuse-soft2", "S2g-fuse-soft2-paths");
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
