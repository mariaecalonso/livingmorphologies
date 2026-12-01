/**
 * Fused wall-to-skin attach. Works on any studio-block variant.
 *   npx tsx scripts/fuse-attach.ts S2e
 * Writes <variant>-fuse. Does not modify the source, the Enclosure, or lib/enclosure/.
 * Extensions are lofts of each wall's own cross-section. No columns, flare, or fillet.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const sourceName = process.argv[2] || "S2e";
const sourceDirect = path.resolve(sourceName);
const SRC = existsSync(sourceDirect) && readdirSync(sourceDirect).some((name) => /^component-\d+\.obj$/i.test(name))
  ? sourceDirect
  : path.join(ROOT, "data", "interpretation", "reformed", "studio-block", sourceName);
const outArg = process.argv[3];
const OUT = outArg && !outArg.startsWith("--") ? path.resolve(outArg) : path.join(ROOT, "data", "interpretation", "reformed", "studio-block", `${sourceName}-fuse`);
const PRIMARY = path.join(ROOT, "data", "interpretation", "enclosure-reference", "v1", "primary.bin");
const DISPLAY = path.join(process.env.TEMP ?? "C:/Users/renat/AppData/Local/Temp", "lm-reform-view", "cache", "primary-enclosure-display.bin");
const SKIP = SRC.includes(`${path.sep}studio-block${path.sep}`) ? new Set(["08", "09", "10"]) : new Set<string>();
const outOfReach: { id: string; x: number; y: number; z: number; gap: number }[] = [];
const VOXEL = 0.5;
const BOUNDARY_FT = 3;
const NEAR_TOP_FT = 3;

function argvValue(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const extendArg = argvValue("--extendWithin");
const EXTEND_WITHIN = extendArg === undefined ? NEAR_TOP_FT : Number(extendArg);
const EXTEND_EXPLICIT = extendArg !== undefined;
const DUMP = process.argv.includes("--dump");
const LOFT_FILE = argvValue("--loft");
const LOFT_COMPONENT = argvValue("--component");
const FUSE_OVERLAP = 0.5;
const OUTER_CLEAR = 0.3;
const SLOT_FT = 3;
const SECTION_FT = 1.25;
const SLIVER_FT = 0.5;
const TAPER_FT = 3;
const SAMPLE_FT = 2;
const RAY_FT = 60;
const SOLID_NY = -0.25;

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Skin = { minX: number; minZ: number; cell: number; nx: number; nz: number; tri: Float32Array; bins: number[][] };
type Plan = { originX: number; originZ: number; voxel: number; nx: number; nz: number; wall: Uint8Array; top: Float32Array };
type Sample = {
  x: number; z: number; ox: number; oz: number; halfIn: number; halfOut: number;
  y0: number; yTop: number; yTarget: number; extra: number; slot: number; innerY: number; outerY: number | null;
};

function log(message: string) {
  console.log(`${message}  (rss ${(process.memoryUsage().rss / 1024 ** 3).toFixed(2)} GB)`);
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function readObj(file: string): Mesh {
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

function evenOdd(rings: number[][][], x: number, z: number) {
  let inside = false;
  for (const ring of rings) {
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
      const ax = ring[index][0];
      const az = ring[index][1];
      const bx = ring[previous][0];
      const bz = ring[previous][1];
      if ((az > z) !== (bz > z) && x < ((bx - ax) * (z - az)) / (bz - az + 1e-12) + ax) inside = !inside;
    }
  }
  return inside;
}

function segmentDistance(x: number, z: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax;
  const dz = bz - az;
  const length = dx * dx + dz * dz;
  const t = length < 1e-8 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / length));
  return Math.hypot(x - (ax + dx * t), z - (az + dz * t));
}

function nearestBoundary(rings: number[][][], x: number, z: number) {
  let best = Infinity;
  for (const ring of rings) {
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
      best = Math.min(best, segmentDistance(x, z, ring[previous][0], ring[previous][1], ring[index][0], ring[index][1]));
    }
  }
  return best;
}

function nearestOpen(edges: { id: string; points: [number, number][] }[], x: number, z: number) {
  let best = Infinity;
  for (const edge of edges) {
    for (let index = 1; index < edge.points.length; index += 1) {
      best = Math.min(best, segmentDistance(x, z, edge.points[index - 1][0], edge.points[index - 1][1], edge.points[index][0], edge.points[index][1]));
    }
  }
  return best;
}

function sectionAt(mesh: Mesh, yPlane: number, voxel: number): Plan {
  const p = mesh.positions;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < p.length; index += 3) {
    minX = Math.min(minX, p[index]);
    maxX = Math.max(maxX, p[index]);
    minZ = Math.min(minZ, p[index + 2]);
    maxZ = Math.max(maxZ, p[index + 2]);
  }
  const originX = Math.floor(minX / voxel) * voxel;
  const originZ = Math.floor(minZ / voxel) * voxel;
  const nx = Math.max(1, Math.ceil((maxX - originX) / voxel) + 1);
  const nz = Math.max(1, Math.ceil((maxZ - originZ) / voxel) + 1);
  const columns = nx * nz;
  const counts = new Uint32Array(columns);
  const { indices } = mesh;
  const cover = (collect: boolean, ys?: Float32Array, offset?: Uint32Array) => {
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const ia = indices[triangle] * 3;
      const ib = indices[triangle + 1] * 3;
      const ic = indices[triangle + 2] * 3;
      const ax = p[ia];
      const ay = p[ia + 1];
      const az = p[ia + 2];
      const bx = p[ib];
      const by = p[ib + 1];
      const bz = p[ib + 2];
      const cx = p[ic];
      const cy = p[ic + 1];
      const cz = p[ic + 2];
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      if (Math.abs(area) < 1e-8) continue;
      const x0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / voxel));
      const x1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / voxel));
      const z0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / voxel));
      const z1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / voxel));
      for (let z = z0; z <= z1; z += 1) {
        const pz = originZ + (z + 0.5) * voxel;
        for (let x = x0; x <= x1; x += 1) {
          const px = originX + (x + 0.5) * voxel;
          const w0 = (bx - px) * (cz - pz) - (cx - px) * (bz - pz);
          const w1 = (cx - px) * (az - pz) - (ax - px) * (cz - pz);
          const w2 = (ax - px) * (bz - pz) - (bx - px) * (az - pz);
          const inside = area > 0 ? w0 >= 0 && w1 > 0 && w2 > 0 : w0 <= 0 && w1 < 0 && w2 < 0;
          if (!inside) continue;
          const column = x + nx * z;
          if (!collect) counts[column] += 1;
          else if (ys && offset) ys[offset[column] + counts[column]++] = (w0 * ay + w1 * by + w2 * cy) / (w0 + w1 + w2);
        }
      }
    }
  };
  cover(false);
  let hits = 0;
  for (const value of counts) hits += value;
  const ys = new Float32Array(hits);
  const offset = new Uint32Array(columns + 1);
  for (let index = 0; index < columns; index += 1) offset[index + 1] = offset[index] + counts[index];
  counts.fill(0);
  cover(true, ys, offset);
  const wall = new Uint8Array(columns);
  const top = new Float32Array(columns);
  top.fill(Number.NaN);
  for (let column = 0; column < columns; column += 1) {
    const start = offset[column];
    const count = counts[column];
    if (count < 2) continue;
    const slice = Array.from(ys.subarray(start, start + count)).sort((a, b) => a - b);
    const unique: number[] = [];
    for (const value of slice) if (unique.length === 0 || value - unique[unique.length - 1] > 1e-3) unique.push(value);
    let solid = false;
    let peak = Number.NaN;
    const pairs = unique.length - (unique.length % 2);
    for (let pair = 0; pair < pairs; pair += 2) {
      if (unique[pair] <= yPlane && unique[pair + 1] >= yPlane) solid = true;
      if (unique[pair + 1] >= yPlane && (Number.isNaN(peak) || unique[pair + 1] > peak)) peak = unique[pair + 1];
    }
    if (solid && peak > yPlane) {
      wall[column] = 1;
      top[column] = peak;
    }
  }
  return { originX, originZ, voxel, nx, nz, wall, top };
}

function loadSkin(minX: number, minZ: number, maxX: number, maxZ: number): Skin {
  log("Reading the Primary Enclosure");
  const bytes = readFileSync(PRIMARY);
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  const positions = new Float32Array(bytes.buffer, bytes.byteOffset + 8, vertices * 3);
  const indices = new Uint32Array(bytes.buffer, bytes.byteOffset + 8 + vertices * 12, indexCount);
  const cell = 4;
  const originX = Math.floor(minX / cell) * cell;
  const originZ = Math.floor(minZ / cell) * cell;
  const nx = Math.max(1, Math.ceil((maxX - originX) / cell));
  const nz = Math.max(1, Math.ceil((maxZ - originZ) / cell));
  const kept: number[] = [];
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const ax = positions[indices[triangle] * 3];
    const az = positions[indices[triangle] * 3 + 2];
    const bx = positions[indices[triangle + 1] * 3];
    const bz = positions[indices[triangle + 1] * 3 + 2];
    const cx = positions[indices[triangle + 2] * 3];
    const cz = positions[indices[triangle + 2] * 3 + 2];
    if (Math.max(ax, bx, cx) < minX || Math.min(ax, bx, cx) > maxX || Math.max(az, bz, cz) < minZ || Math.min(az, bz, cz) > maxZ) continue;
    kept.push(triangle);
  }
  const tri = new Float32Array(kept.length * 12);
  const bins: number[][] = Array.from({ length: nx * nz }, () => []);
  for (let index = 0; index < kept.length; index += 1) {
    const triangle = kept[index];
    const ia = indices[triangle] * 3;
    const ib = indices[triangle + 1] * 3;
    const ic = indices[triangle + 2] * 3;
    const at = index * 12;
    const ax = positions[ia];
    const ay = positions[ia + 1];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const by = positions[ib + 1];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cy = positions[ic + 1];
    const cz = positions[ic + 2];
    const ex = bx - ax;
    const ey = by - ay;
    const ez = bz - az;
    const fx = cx - ax;
    const fy = cy - ay;
    const fz = cz - az;
    const nx0 = ey * fz - ez * fy;
    const ny = ez * fx - ex * fz;
    const nz0 = ex * fy - ey * fx;
    const length = Math.hypot(nx0, ny, nz0) || 1;
    tri.set([ax, ay, az, bx, by, bz, cx, cy, cz, nx0 / length, ny / length, nz0 / length], at);
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / cell));
    const x1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / cell));
    const z0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / cell));
    const z1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / cell));
    for (let z = z0; z <= z1; z += 1) for (let x = x0; x <= x1; x += 1) bins[x + nx * z].push(index);
  }
  log(`Skin triangles in range ${kept.length}`);
  return { minX: originX, minZ: originZ, cell, nx, nz, tri, bins };
}

function trianglesAt(skin: Skin, x: number, z: number, radius: number) {
  const x0 = Math.max(0, Math.floor((x - radius - skin.minX) / skin.cell));
  const x1 = Math.min(skin.nx - 1, Math.floor((x + radius - skin.minX) / skin.cell));
  const z0 = Math.max(0, Math.floor((z - radius - skin.minZ) / skin.cell));
  const z1 = Math.min(skin.nz - 1, Math.floor((z + radius - skin.minZ) / skin.cell));
  const found: number[] = [];
  const seen = new Set<number>();
  for (let iz = z0; iz <= z1; iz += 1) for (let ix = x0; ix <= x1; ix += 1) {
    for (const index of skin.bins[ix + skin.nx * iz]) if (!seen.has(index)) {
      seen.add(index);
      found.push(index);
    }
  }
  return found;
}

function columnLayers(skin: Skin, x: number, z: number, y0: number) {
  let inner = Infinity;
  let outer = Infinity;
  for (const index of trianglesAt(skin, x, z, 0.1)) {
    const at = index * 12;
    const ax = skin.tri[at];
    const az = skin.tri[at + 2];
    const bx = skin.tri[at + 3];
    const bz = skin.tri[at + 5];
    const cx = skin.tri[at + 6];
    const cz = skin.tri[at + 8];
    const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
    if (Math.abs(area) < 1e-8) continue;
    const w0 = (bx - x) * (cz - z) - (cx - x) * (bz - z);
    const w1 = (cx - x) * (az - z) - (ax - x) * (cz - z);
    const w2 = (ax - x) * (bz - z) - (bx - x) * (az - z);
    const inside = area > 0 ? w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 : w0 <= 1e-4 && w1 <= 1e-4 && w2 <= 1e-4;
    if (!inside) continue;
    const y = (w0 * skin.tri[at + 1] + w1 * skin.tri[at + 4] + w2 * skin.tri[at + 7]) / (w0 + w1 + w2);
    const ny = skin.tri[at + 10];
    if (y < y0 - 1 || y > y0 + RAY_FT) continue;
    if (ny <= SOLID_NY && y < inner) inner = y;
    if (ny >= 0.25 && y < outer) outer = y;
  }
  if (!Number.isFinite(inner)) return null;
  if (!(outer > inner + 0.02)) {
    outer = Infinity;
    for (const index of trianglesAt(skin, x, z, 0.1)) {
      const at = index * 12;
      if (skin.tri[at + 10] < 0.25) continue;
      const ax = skin.tri[at];
      const az = skin.tri[at + 2];
      const bx = skin.tri[at + 3];
      const bz = skin.tri[at + 5];
      const cx = skin.tri[at + 6];
      const cz = skin.tri[at + 8];
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      if (Math.abs(area) < 1e-8) continue;
      const w0 = (bx - x) * (cz - z) - (cx - x) * (bz - z);
      const w1 = (cx - x) * (az - z) - (ax - x) * (cz - z);
      const w2 = (ax - x) * (bz - z) - (bx - x) * (az - z);
      const inside = area > 0 ? w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 : w0 <= 1e-4 && w1 <= 1e-4 && w2 <= 1e-4;
      if (!inside) continue;
      const y = (w0 * skin.tri[at + 1] + w1 * skin.tri[at + 4] + w2 * skin.tri[at + 7]) / (w0 + w1 + w2);
      if (y > inner + 0.02 && y < outer) outer = y;
    }
  }
  return { inner, outer: Number.isFinite(outer) ? outer : null };
}

function rayLayers(skin: Skin, x: number, y: number, z: number, dx: number, dz: number, maxT: number) {
  const hits: { t: number; facing: number }[] = [];
  for (const index of trianglesAt(skin, x + dx * maxT * 0.5, z + dz * maxT * 0.5, maxT * 0.5 + 2)) {
    const at = index * 12;
    const ax = skin.tri[at] - x;
    const ay = skin.tri[at + 1] - y;
    const az = skin.tri[at + 2] - z;
    const e1x = skin.tri[at + 3] - skin.tri[at];
    const e1y = skin.tri[at + 4] - skin.tri[at + 1];
    const e1z = skin.tri[at + 5] - skin.tri[at + 2];
    const e2x = skin.tri[at + 6] - skin.tri[at];
    const e2y = skin.tri[at + 7] - skin.tri[at + 1];
    const e2z = skin.tri[at + 8] - skin.tri[at + 2];
    const px = -dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-8) continue;
    const inv = 1 / det;
    const u = (ax * px + ay * py + az * pz) * inv;
    if (u < -1e-4 || u > 1) continue;
    const qx = ay * e1z - az * e1y;
    const qy = az * e1x - ax * e1z;
    const qz = ax * e1y - ay * e1x;
    const v = (dx * qx + qy * 0 + dz * qz) * inv;
    if (v < -1e-4 || u + v > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t < 0.05 || t > maxT) continue;
    const facing = skin.tri[at + 9] * dx + skin.tri[at + 11] * dz;
    hits.push({ t, facing });
  }
  hits.sort((a, b) => a.t - b.t);
  if (!hits.length) return null;
  const facingInner = hits.find((hit) => hit.facing < -0.2);
  const inner = facingInner && facingInner.t <= hits[0].t + 1 ? facingInner : hits[0];
  const outer = hits.find((hit) => hit.t > inner.t + 0.15 && hit.facing > 0.05)
    ?? hits.find((hit) => hit.t > inner.t + 0.15);
  return { inner: inner.t, outer: outer ? outer.t : null };
}

function fuseTarget(inner: number, outer: number | null, floor: number) {
  const overlap = outer == null ? inner + FUSE_OVERLAP : Math.min(inner + FUSE_OVERLAP, outer - OUTER_CLEAR);
  if (!(overlap > inner + 0.04) || overlap < floor + 0.2) return null;
  return overlap;
}

function classifyFaces(mesh: Mesh, rings: number[][][]) {
  const sides = new Uint8Array(mesh.indices.length / 3);
  let exterior = 0;
  const p = mesh.positions;
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ia = mesh.indices[triangle] * 3;
    const ib = mesh.indices[triangle + 1] * 3;
    const ic = mesh.indices[triangle + 2] * 3;
    const ax = p[ia];
    const ay = p[ia + 1];
    const az = p[ia + 2];
    const bx = p[ib];
    const by = p[ib + 1];
    const bz = p[ib + 2];
    const cx = p[ic];
    const cy = p[ic + 1];
    const cz = p[ic + 2];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const horizontal = Math.hypot(nx, nz);
    const cx0 = (ax + bx + cx) / 3;
    const cz0 = (az + bz + cz) / 3;
    let out = false;
    if (horizontal > 1e-4 && Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1) < 0.75) {
      const ox = cx0 + (nx / horizontal) * 2;
      const oz = cz0 + (nz / horizontal) * 2;
      const here = evenOdd(rings, cx0, cz0);
      const ahead = evenOdd(rings, ox, oz);
      out = here && !ahead || !here && !ahead && nearestBoundary(rings, ox, oz) >= nearestBoundary(rings, cx0, cz0);
    }
    if (out) {
      sides[triangle / 3] = 1;
      exterior += 1;
    }
  }
  return { sides, exterior, interior: sides.length - exterior };
}

function cellX(plan: Plan, index: number) {
  return plan.originX + ((index % plan.nx) + 0.5) * plan.voxel;
}

function cellZ(plan: Plan, index: number) {
  return plan.originZ + (Math.floor(index / plan.nx) + 0.5) * plan.voxel;
}

function chains(cells: number[], plan: Plan) {
  const set = new Set(cells);
  const used = new Set<number>();
  const neighbors = (index: number) => {
    const x = index % plan.nx;
    const z = Math.floor(index / plan.nx);
    const found: number[] = [];
    for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ix = x + sx;
      const iz = z + sz;
      if (ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz) continue;
      const next = ix + plan.nx * iz;
      if (set.has(next)) found.push(next);
    }
    return found;
  };
  const built: number[][] = [];
  const starts = cells.filter((index) => neighbors(index).length <= 1);
  const ordered = starts.concat(cells.filter((index) => neighbors(index).length > 1));
  for (const seed of ordered) {
    if (used.has(seed)) continue;
    const chain = [seed];
    used.add(seed);
    let cursor = seed;
    let guard = 0;
    while (guard++ < cells.length) {
      const step = chain.length > 1 ? chain[chain.length - 1] - chain[chain.length - 2] : 0;
      const next = neighbors(cursor).filter((item) => !used.has(item)).sort((a, b) => {
        const score = (item: number) => (item - cursor) * step;
        return score(b) - score(a);
      })[0];
      if (next === undefined) break;
      chain.push(next);
      used.add(next);
      cursor = next;
    }
    if (chain.length > 1) built.push(chain);
  }
  return built;
}

function resample(chain: number[], plan: Plan) {
  const points = chain.map((index) => ({ x: cellX(plan, index), z: cellZ(plan, index), index }));
  const out = [points[0]];
  let carry = 0;
  for (let index = 1; index < points.length; index += 1) {
    let ax = out[out.length - 1].x;
    let az = out[out.length - 1].z;
    const bx = points[index].x;
    const bz = points[index].z;
    let distance = Math.hypot(bx - ax, bz - az);
    while (carry + distance >= SAMPLE_FT) {
      const t = (SAMPLE_FT - carry) / distance;
      ax += (bx - ax) * t;
      az += (bz - az) * t;
      out.push({ x: ax, z: az, index: points[index].index });
      distance = Math.hypot(bx - ax, bz - az);
      carry = 0;
    }
    carry += distance;
  }
  const last = points[points.length - 1];
  if (Math.hypot(last.x - out[out.length - 1].x, last.z - out[out.length - 1].z) > 0.4) out.push(last);
  return out;
}

type SectionSlice = { y: number; cx: number; cz: number; ax: number; az: number; across: number; along: number };

function medianOf(values: number[]) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function sectionSize(mesh: Mesh) {
  const p = mesh.positions;
  const idx = mesh.indices;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let index = 1; index < p.length; index += 3) {
    minY = Math.min(minY, p[index]);
    maxY = Math.max(maxY, p[index]);
  }
  const span = maxY - minY;
  if (!(span > 0.05)) return { along: 0, across: 0, minY, maxY, slices: [] as SectionSlice[] };
  const steps = Math.max(4, Math.ceil(span / 2));
  const slices: SectionSlice[] = [];
  for (let step = 1; step < steps; step += 1) {
    const y = minY + span * (step / steps);
    const points: { x: number; z: number }[] = [];
    for (let triangle = 0; triangle < idx.length; triangle += 3) {
      const verts = [idx[triangle], idx[triangle + 1], idx[triangle + 2]];
      for (let edge = 0; edge < 3; edge += 1) {
        const a = verts[edge] * 3;
        const b = verts[(edge + 1) % 3] * 3;
        const ay = p[a + 1];
        const by = p[b + 1];
        if ((ay - y) * (by - y) > 0 || Math.abs(by - ay) < 1e-6) continue;
        const t = (y - ay) / (by - ay);
        if (t < -1e-4 || t > 1.0001) continue;
        points.push({ x: p[a] + (p[b] - p[a]) * t, z: p[a + 2] + (p[b + 2] - p[a + 2]) * t });
      }
    }
    if (points.length < 2) continue;
    let mx = 0;
    let mz = 0;
    for (const point of points) {
      mx += point.x;
      mz += point.z;
    }
    mx /= points.length;
    mz /= points.length;
    let cxx = 0;
    let czz = 0;
    let cxz = 0;
    for (const point of points) {
      const dx = point.x - mx;
      const dz = point.z - mz;
      cxx += dx * dx;
      czz += dz * dz;
      cxz += dx * dz;
    }
    const theta = 0.5 * Math.atan2(2 * cxz, cxx - czz);
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const point of points) {
      const dx = point.x - mx;
      const dz = point.z - mz;
      const u = dx * c + dz * s;
      const v = -dx * s + dz * c;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const uSpan = maxU - minU;
    const vSpan = maxV - minV;
    const acrossIsU = uSpan <= vSpan;
    let ax = acrossIsU ? c : -s;
    let az = acrossIsU ? s : c;
    if (slices.length && ax * slices[slices.length - 1].ax + az * slices[slices.length - 1].az < 0) {
      ax = -ax;
      az = -az;
    }
    slices.push({ y, cx: mx, cz: mz, ax, az, across: Math.min(uSpan, vSpan), along: Math.max(uSpan, vSpan) });
  }
  return { along: medianOf(slices.map((slice) => slice.along)), across: medianOf(slices.map((slice) => slice.across)), minY, maxY, slices };
}

function thickenLoft(mesh: Mesh, section: { minY: number; across: number; slices: SectionSlice[] }) {
  const full = SECTION_FT / section.across;
  const p = mesh.positions;
  const slices = section.slices;
  for (let index = 0; index < p.length; index += 3) {
    const y = p[index + 1];
    let hi = 0;
    while (hi < slices.length - 1 && slices[hi + 1].y < y) hi += 1;
    const a = slices[Math.min(hi, slices.length - 1)];
    const b = slices[Math.min(hi + 1, slices.length - 1)];
    const span = b.y - a.y;
    const t = span > 1e-6 ? Math.min(1, Math.max(0, (y - a.y) / span)) : 0;
    const cx = a.cx + (b.cx - a.cx) * t;
    const cz = a.cz + (b.cz - a.cz) * t;
    let ax = a.ax + (b.ax - a.ax) * t;
    let az = a.az + (b.az - a.az) * t;
    const length = Math.hypot(ax, az) || 1;
    ax /= length;
    az /= length;
    const dx = p[index] - cx;
    const dz = p[index + 2] - cz;
    const u = dx * ax + dz * az;
    const rise = Math.min(1, Math.max(0, (y - section.minY) / TAPER_FT));
    const ease = rise * rise * (3 - 2 * rise);
    const scale = 1 + (full - 1) * ease;
    p[index] = cx + (dx - u * ax) + u * scale * ax;
    p[index + 2] = cz + (dz - u * az) + u * scale * az;
  }
}

function settleLoft(loft: Mesh) {
  const section = sectionSize(loft);
  if (!(section.across >= SLIVER_FT) || !section.slices.length) return { action: "drop" as const, along: section.along, across: section.across };
  if (section.across < SECTION_FT) {
    thickenLoft(loft, section);
    return { action: "thicken" as const, along: section.along, across: section.across };
  }
  return { action: "keep" as const, along: section.along, across: section.across };
}

function artifactOf(samples: Sample[]) {
  const top = Math.max(...samples.map((sample) => sample.yTop));
  const sheet = Math.max(...samples.map((sample) => sample.yTop - sample.y0));
  const rise = Math.max(...samples.map((sample) => sample.yTarget - sample.yTop));
  if (top < 1) return "slab sheet";
  if (sheet < 1.25 && rise < 0.3) return "thin flap";
  return null;
}

function blendOf(extension: number, thickness: number) {
  const wanted = extension >= 18 ? 6 : extension >= 8 ? 4.5 : 3;
  return Math.min(wanted, Math.max(0.4, thickness - 0.15));
}

function loftMesh(samples: Sample[]) {
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = (sample: Sample, side: -1 | 1, y: number) => {
    const span = side < 0 ? sample.halfIn : sample.halfOut + sample.extra;
    const index = positions.length / 3;
    positions.push(sample.x + sample.ox * side * span, y, sample.z + sample.oz * side * span);
    return index;
  };
  const quad = (a: number, b: number, c: number, d: number) => indices.push(a, b, c, a, c, d);
  const section = (sample: Sample) => {
    const blended = Math.max(0, sample.yTop - blendOf(sample.yTarget - sample.yTop, sample.halfIn + sample.halfOut));
    const yBottom = sample.y0 > 0 ? Math.min(sample.y0, blended) : blended;
    return [
      corner(sample, -1, yBottom),
      corner(sample, 1, yBottom),
      corner(sample, 1, sample.yTarget),
      corner(sample, -1, sample.yTarget),
    ];
  };
  let previous = section(samples[0]);
  quad(previous[0], previous[1], previous[2], previous[3]);
  for (let index = 1; index < samples.length; index += 1) {
    const next = section(samples[index]);
    quad(previous[0], next[0], next[1], previous[1]);
    quad(previous[1], next[1], next[2], previous[2]);
    quad(previous[2], next[2], next[3], previous[3]);
    quad(previous[3], next[3], next[0], previous[0]);
    previous = next;
  }
  quad(previous[0], previous[3], previous[2], previous[1]);
  const mesh = { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  let volume = 0;
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const a = mesh.indices[index] * 3;
    const b = mesh.indices[index + 1] * 3;
    const c = mesh.indices[index + 2] * 3;
    const ax = mesh.positions[a];
    const ay = mesh.positions[a + 1];
    const az = mesh.positions[a + 2];
    const bx = mesh.positions[b];
    const by = mesh.positions[b + 1];
    const bz = mesh.positions[b + 2];
    const cx = mesh.positions[c];
    const cy = mesh.positions[c + 1];
    const cz = mesh.positions[c + 2];
    volume += ax * (by * cz - cy * bz) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  if (volume < 0) for (let index = 0; index < mesh.indices.length; index += 3) {
    const swap = mesh.indices[index + 1];
    mesh.indices[index + 1] = mesh.indices[index + 2];
    mesh.indices[index + 2] = swap;
  }
  return mesh;
}

function stats(values: number[]) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return { min: round(sorted[0]), median: round(sorted[Math.floor(sorted.length / 2)]), max: round(sorted[sorted.length - 1]) };
}

function boundsOf(positions: Float32Array) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

async function extendComponent(label: string, skin: Skin, rings: number[][][], edges: { points: [number, number][] }[]) {
  const mesh = readObj(path.join(SRC, `component-${label}.obj`));
  const classified = classifyFaces(mesh, rings);
  if (SKIP.has(label)) {
    log(`Component ${label}: interior, left unextended`);
    return { label, classified, ok: true, status: "skipped", faces: mesh.indices.length / 3, bounds: null, walls: [], overlaps: 0, slots: 0, tops: 0, loftFaces: 0, considered: { perimeter: false, reason: "farther than 3 ft from the floor boundary; left as an interior wall" } };
  }
  log(`Component ${label}: section`);
  const plan = sectionAt(mesh, 3, VOXEL);
  const outer = new Uint8Array(plan.wall.length);
  const outwardX = new Float32Array(plan.wall.length);
  const outwardZ = new Float32Array(plan.wall.length);
  let openSkipped = 0;
  for (let index = 0; index < plan.wall.length; index += 1) {
    if (!plan.wall[index]) continue;
    const x = index % plan.nx;
    const z = Math.floor(index / plan.nx);
    const cx = cellX(plan, index);
    const cz = cellZ(plan, index);
    for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ix = x + sx;
      const iz = z + sz;
      if (ix >= 0 && iz >= 0 && ix < plan.nx && iz < plan.nz && plan.wall[ix + plan.nx * iz]) continue;
      const faceX = cx + sx * plan.voxel;
      const faceZ = cz + sz * plan.voxel;
      if (evenOdd(rings, cx + sx * (plan.voxel + 1.5), cz + sz * (plan.voxel + 1.5))) continue;
      if (nearestBoundary(rings, faceX, faceZ) > BOUNDARY_FT) continue;
      if (nearestOpen(edges, faceX, faceZ) <= 4) {
        openSkipped += 1;
        continue;
      }
      outer[index] = 1;
      outwardX[index] = sx;
      outwardZ[index] = sz;
    }
  }
  const faceGaps: number[] = [];
  let exteriorOffSection = 0;
  const pendingFaces: { x: number; z: number; y: number; ox: number; oz: number; inner: number; outer: number | null }[] = [];
  const { positions: facePositions, indices: faceIndices } = mesh;
  for (let triangle = 0; triangle < classified.sides.length; triangle += 1) {
    if (classified.sides[triangle] !== 1) continue;
    const ia = faceIndices[triangle * 3] * 3;
    const ib = faceIndices[triangle * 3 + 1] * 3;
    const ic = faceIndices[triangle * 3 + 2] * 3;
    const ax = facePositions[ia];
    const ay = facePositions[ia + 1];
    const az = facePositions[ia + 2];
    const bx = facePositions[ib];
    const by = facePositions[ib + 1];
    const bz = facePositions[ib + 2];
    const cx = facePositions[ic];
    const cy = facePositions[ic + 1];
    const cz = facePositions[ic + 2];
    const nx0 = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const nz0 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const horizontal = Math.hypot(nx0, nz0);
    if (horizontal < 1e-4) continue;
    const ox = nx0 / horizontal;
    const oz = nz0 / horizontal;
    const fx = (ax + bx + cx) / 3;
    const fy = (ay + by + cy) / 3;
    const fz = (az + bz + cz) / 3;
    const hit = rayLayers(skin, fx, fy, fz, ox, oz, SLOT_FT + 2);
    if (!hit || hit.inner > SLOT_FT + 2) continue;
    faceGaps.push(hit.inner);
    if (hit.inner > SLOT_FT) continue;
    if (nearestOpen(edges, fx, fz) <= 4) continue;
    let stamped = false;
    for (let step = 0; step <= 24; step += 1) {
      const sx = fx - ox * step * VOXEL;
      const sz = fz - oz * step * VOXEL;
      const ix = Math.floor((sx - plan.originX) / plan.voxel);
      const iz = Math.floor((sz - plan.originZ) / plan.voxel);
      if (ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz) continue;
      const cell = ix + plan.nx * iz;
      if (!plan.wall[cell]) continue;
      outer[cell] = 1;
      outwardX[cell] = ox;
      outwardZ[cell] = oz;
      stamped = true;
      break;
    }
    if (!stamped) {
      exteriorOffSection += 1;
      pendingFaces.push({ x: fx, z: fz, y: fy, ox, oz, inner: hit.inner, outer: hit.outer });
    }
  }
  const selected = new Uint8Array(plan.wall.length);
  const reach = new Float32Array(plan.wall.length);
  reach.fill(Number.POSITIVE_INFINITY);
  const queue: number[] = [];
  for (let index = 0; index < outer.length; index += 1) if (outer[index]) {
    selected[index] = 1;
    reach[index] = 0;
    queue.push(index);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const x = index % plan.nx;
    const z = Math.floor(index / plan.nx);
    for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ix = x + sx;
      const iz = z + sz;
      if (ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz) continue;
      const next = ix + plan.nx * iz;
      const step = reach[index] + plan.voxel;
      if (!plan.wall[next] || step > 6 || step >= reach[next]) continue;
      reach[next] = step;
      selected[next] = 1;
      queue.push(next);
    }
  }
  const near = new Uint8Array(plan.wall.length);
  let tops = 0;
  for (let index = 0; index < plan.wall.length; index += 1) {
    if (!plan.wall[index] || selected[index]) continue;
    const layers = columnLayers(skin, cellX(plan, index), cellZ(plan, index), Math.max(0, plan.top[index] - 1));
    if (!layers) continue;
    const gap = layers.inner - plan.top[index];
    if (gap >= -0.2 && gap <= EXTEND_WITHIN) {
      near[index] = 1;
      selected[index] = 1;
      tops += 1;
    }
  }
  const spine = [...outer].map((value, index) => (value ? index : -1)).filter((index) => index >= 0);
  const nearEdge = (index: number) => {
    const x = index % plan.nx;
    const z = Math.floor(index / plan.nx);
    for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ix = x + sx;
      const iz = z + sz;
      if (ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz || !near[ix + plan.nx * iz]) return true;
    }
    return false;
  };
  const nearCells = [...near].map((value, index) => (value && nearEdge(index) ? index : -1)).filter((index) => index >= 0);
  const slotAt = (x: number, yTop: number, z: number, ox: number, oz: number) => {
    let best: { inner: number; outer: number | null } | null = null;
    const yRayTop = Math.max(2, yTop);
    for (let y = 2; y <= yRayTop + 0.01; y += 4) {
      const hit = rayLayers(skin, x, Math.min(y, Math.max(1, yTop - 0.25)), z, ox, oz, SLOT_FT + 2);
      if (hit && (!best || hit.inner < best.inner)) best = hit;
    }
    return best;
  };
  const gaps: number[] = [];
  for (let index = 0; index < outer.length; index += 1) {
    if (!outer[index]) continue;
    const yTop = plan.top[index];
    if (!Number.isFinite(yTop)) continue;
    const hit = slotAt(cellX(plan, index), yTop, cellZ(plan, index), outwardX[index], outwardZ[index]);
    if (hit) gaps.push(hit.inner);
  }
  const guides = chains(spine, plan).map((chain) => ({ chain, perimeter: true })).concat(chains(nearCells, plan).map((chain) => ({ chain, perimeter: false })));
  const lofts: Mesh[] = [];
  const walls: Record<string, unknown>[] = [];
  const dropped: Record<string, unknown>[] = [];
  let overlaps = 0;
  let slots = 0;
  let piece = 0;
  let skinTops = 0;
  for (const guide of guides) {
    const samples: Sample[] = [];
    let farthest: { x: number; y: number; z: number; gap: number } | null = null;
    const points = resample(guide.chain, plan);
    for (let index = 0; index < points.length; index += 1) {
      const previous = points[Math.max(0, index - 1)];
      const next = points[Math.min(points.length - 1, index + 1)];
      let tx = next.x - previous.x;
      let tz = next.z - previous.z;
      const length = Math.hypot(tx, tz) || 1;
      tx /= length;
      tz /= length;
      let ox = outwardX[points[index].index];
      let oz = outwardZ[points[index].index];
      if (!ox && !oz) {
        ox = tz;
        oz = -tx;
        if (evenOdd(rings, points[index].x + ox, points[index].z + oz)) {
          ox = -ox;
          oz = -oz;
        }
      }
      const column = Math.max(0, Math.min(plan.nx - 1, Math.floor((points[index].x - plan.originX) / plan.voxel)))
        + plan.nx * Math.max(0, Math.min(plan.nz - 1, Math.floor((points[index].z - plan.originZ) / plan.voxel)));
      const yTop = Number.isFinite(plan.top[column]) ? plan.top[column] : plan.top[points[index].index];
      if (!Number.isFinite(yTop)) continue;
      let inward = 0;
      for (let step = 1; step <= 14; step += 1) {
        const sx = points[index].x - ox * step * VOXEL;
        const sz = points[index].z - oz * step * VOXEL;
        const ix = Math.floor((sx - plan.originX) / plan.voxel);
        const iz = Math.floor((sz - plan.originZ) / plan.voxel);
        if (ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz || !plan.wall[ix + plan.nx * iz]) break;
        inward = step * VOXEL;
      }
      const half = Math.max(0.35, inward * 0.5);
      let layers = columnLayers(skin, points[index].x - ox * half, points[index].z - oz * half, Math.max(0, yTop - 2));
      if (!layers) layers = columnLayers(skin, points[index].x, points[index].z, Math.max(0, yTop - 1));
      const slotRay = guide.perimeter ? slotAt(points[index].x, yTop, points[index].z, ox, oz) : null;
      const slotExtra = slotRay && slotRay.inner <= SLOT_FT ? Math.max(0, slotRay.outer == null ? slotRay.inner + FUSE_OVERLAP : Math.min(slotRay.inner + FUSE_OVERLAP, slotRay.outer - OUTER_CLEAR)) : 0;
      const target = layers ? fuseTarget(layers.inner, layers.outer, yTop) : null;
      const yTarget = target ?? yTop;
      const skinGap = layers == null ? Infinity : layers.inner - yTop;
      if (EXTEND_EXPLICIT && skinGap > EXTEND_WITHIN && (!farthest || skinGap < farthest.gap)) {
        farthest = { x: round(points[index].x), y: round(yTop), z: round(points[index].z), gap: round(skinGap) };
      }
      const needed = EXTEND_EXPLICIT ? skinGap >= -0.2 && skinGap <= EXTEND_WITHIN : guide.perimeter || (layers != null && layers.inner - yTop <= NEAR_TOP_FT);
      if (!needed || (yTarget < yTop + 0.3 && slotExtra < 0.3)) continue;
      samples.push({
        x: points[index].x - ox * half,
        z: points[index].z - oz * half,
        ox,
        oz,
        halfIn: Math.max(0.3, half - 0.08),
        halfOut: slotExtra > 0.2 ? half : Math.max(0.3, half - 0.08),
        y0: 0, yTop, yTarget: Math.max(yTarget, yTop), extra: slotExtra, slot: slotExtra, innerY: layers?.inner ?? yTop, outerY: layers?.outer ?? null,
      });
    }
    if (samples.length < 2) {
      if (farthest) outOfReach.push({ id: `${label}-short-${outOfReach.length + 1}`, ...farthest });
      continue;
    }
    const reason = artifactOf(samples);
    if (reason) {
      dropped.push({ kind: guide.perimeter ? "perimeter" : "near-roof", reason, topFt: round(Math.max(...samples.map((sample) => sample.yTop))) });
      continue;
    }
    piece += 1;
    const before = samples.map((sample) => sample.yTop);
    const after = samples.map((sample) => sample.yTarget);
    const extension = samples.map((sample) => sample.yTarget - sample.yTop);
    const slotFill = samples.reduce((sum, sample) => sum + (sample.slot > 0 ? 1 : 0), 0);
    const loft = loftMesh(samples);
    const section = settleLoft(loft);
    if (section.action === "drop") {
      dropped.push({ id: `${label}-${piece}`, kind: guide.perimeter ? "perimeter" : "near-roof", reason: "sliver", alongFt: round(section.along), acrossFt: round(section.across), extensionFt: round(Math.max(...extension, 0)) });
      continue;
    }
    skinTops += samples.filter((sample) => Math.abs(sample.yTarget - sample.innerY) <= 0.5).length;
    if (slotFill) slots += 1;
    overlaps += samples.length;
    lofts.push(loft);
    walls.push({
      id: `${label}-${piece}`,
      component: label,
      kind: guide.perimeter ? "perimeter" : "near-roof",
      samples: samples.length,
      heightBefore: stats(before),
      heightAfter: stats(after),
      extension: stats(extension),
      anchor: (() => {
        const peak = samples.reduce((best, sample) => (sample.yTarget - sample.yTop > best.yTarget - best.yTop ? sample : best));
        return { x: round(peak.x), y: round(peak.yTarget), z: round(peak.z) };
      })(),
      over30: Math.max(...extension, ...samples.map((sample) => sample.slot)) > 30,
      overlapFt: FUSE_OVERLAP,
      outerClearFt: OUTER_CLEAR,
      slotSamples: slotFill,
      slotFillFt: stats(samples.filter((sample) => sample.slot > 0).map((sample) => sample.slot)),
      tops: guide.perimeter ? 0 : samples.length,
      disposition: section.action === "thicken" ? "thickened" : "kept",
      medianAcrossFt: round(section.across),
      alongFt: round(section.along),
    });
  }
  if (pendingFaces.length) {
    const cell = 1.5;
    const nodes = new Map<string, { x: number; z: number; yMin: number; yMax: number; ox: number; oz: number; inner: number; outer: number | null }>();
    for (const hit of pendingFaces) {
      const key = `${Math.round(hit.x / cell)}_${Math.round(hit.z / cell)}`;
      const node = nodes.get(key);
      if (!node) nodes.set(key, { x: hit.x, z: hit.z, yMin: hit.y, yMax: hit.y, ox: hit.ox, oz: hit.oz, inner: hit.inner, outer: hit.outer });
      else {
        node.yMin = Math.min(node.yMin, hit.y);
        node.yMax = Math.max(node.yMax, hit.y);
        if (hit.inner < node.inner) {
          node.inner = hit.inner;
          node.outer = hit.outer;
          node.ox = hit.ox;
          node.oz = hit.oz;
          node.x = hit.x;
          node.z = hit.z;
        }
      }
    }
    const list = [...nodes.values()];
    const used = new Set<number>();
    const nearNode = (index: number) => list.map((node, item) => ({ item, distance: Math.hypot(node.x - list[index].x, node.z - list[index].z), align: node.ox * list[index].ox + node.oz * list[index].oz })).filter((item) => item.item !== index && item.distance < 2.2 && item.align > 0.3).sort((a, b) => a.distance - b.distance);
    const seeds = list.map((_, index) => index).sort((a, b) => nearNode(a).length - nearNode(b).length);
    for (const seed of seeds) {
      if (used.has(seed)) continue;
      const chain = [seed];
      used.add(seed);
      let cursor = seed;
      let guard = 0;
      while (guard++ < list.length) {
        const next = nearNode(cursor).find((item) => !used.has(item.item));
        if (!next) break;
        chain.push(next.item);
        used.add(next.item);
        cursor = next.item;
      }
      if (chain.length < 2) continue;
      const samples: Sample[] = chain.map((index) => {
        const node = list[index];
        const slotExtra = Math.max(0, node.outer == null ? node.inner + FUSE_OVERLAP : Math.min(node.inner + FUSE_OVERLAP, node.outer - OUTER_CLEAR));
        return {
          x: node.x, z: node.z, ox: node.ox, oz: node.oz,
          halfIn: 0.5, halfOut: 0, y0: Math.max(0, node.yMin - 0.25), yTop: node.yMax, yTarget: node.yMax,
          extra: slotExtra, slot: slotExtra, innerY: node.yMax, outerY: node.outer,
        };
      }).filter((sample) => sample.slot >= 0.3);
      if (samples.length < 2) continue;
      const reason = artifactOf(samples);
      if (reason) {
        dropped.push({ kind: "face", reason, topFt: round(Math.max(...samples.map((sample) => sample.yTop))) });
        continue;
      }
      piece += 1;
      const slotFill = samples.length;
      const loft = loftMesh(samples);
      const section = settleLoft(loft);
      if (section.action === "drop") {
        dropped.push({ id: `${label}-${piece}`, kind: "face", reason: "sliver", alongFt: round(section.along), acrossFt: round(section.across), extensionFt: 0 });
        continue;
      }
      skinTops += samples.filter((sample) => Math.abs(sample.yTarget - sample.innerY) <= 0.5).length;
      slots += 1;
      overlaps += samples.length;
      lofts.push(loft);
      walls.push({
        id: `${label}-${piece}`,
        component: label,
        kind: "perimeter",
        samples: samples.length,
        heightBefore: stats(samples.map((sample) => sample.yTop)),
        heightAfter: stats(samples.map((sample) => sample.yTarget)),
        extension: stats(samples.map(() => 0)),
        anchor: { x: round(samples[0].x), y: round(samples[0].yTop), z: round(samples[0].z) },
        over30: Math.max(...samples.map((sample) => sample.slot)) > 30,
        overlapFt: FUSE_OVERLAP,
        outerClearFt: OUTER_CLEAR,
        slotSamples: slotFill,
        slotFillFt: stats(samples.map((sample) => sample.slot)),
        tops: 0,
        disposition: section.action === "thicken" ? "thickened" : "kept",
        medianAcrossFt: round(section.across),
        alongFt: round(section.along),
      });
    }
  }
  const considered = {
    perimeter: true,
    perimeterCells: spine.length,
    guides: guides.length,
    lofts: lofts.length,
    openEdgeFacesLeftFree: openSkipped,
    nearRoofCells: tops,
    outerFaceToSkinFt: stats(gaps),
    outerFacesWithin3Ft: gaps.filter((gap) => gap <= SLOT_FT).length,
    exteriorFaceToSkinFt: stats(faceGaps),
    exteriorFacesWithin3Ft: faceGaps.filter((gap) => gap <= SLOT_FT).length,
    exteriorFacesOffSection: exteriorOffSection,
    topsWithinHalfFt: skinTops,
    droppedArtifacts: dropped,
  };
  log(`Component ${label}: guides ${guides.length}, lofts ${lofts.length}, open-edge faces left free ${openSkipped}, near-roof cells ${tops}, outer faces ${spine.length}, within 3 ft ${considered.outerFacesWithin3Ft}`);
  if (DUMP) {
    const dir = path.join(OUT, "lofts");
    mkdirSync(dir, { recursive: true });
    for (let index = 0; index < lofts.length; index += 1) {
      writeObj(path.join(dir, `${String(walls[index].id)}.obj`), lofts[index].positions, lofts[index].indices);
    }
    return { label, classified, ok: true, status: "listed", faces: mesh.indices.length / 3, bounds: null, walls, overlaps, slots, tops, loftFaces: lofts.reduce((sum, item) => sum + item.indices.length / 3, 0), considered };
  }
  if (!lofts.length) {
    return { label, classified, ok: true, status: "NoError", faces: mesh.indices.length / 3, bounds: null, walls, overlaps, slots, tops, loftFaces: 0, considered };
  }
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const toManifold = (item: Mesh) => new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties: item.positions, triVerts: item.indices }));
  let extension = toManifold(lofts[0]);
  for (let index = 1; index < lofts.length; index += 1) {
    const part = toManifold(lofts[index]);
    const next = extension.add(part);
    extension.delete();
    part.delete();
    extension = next;
  }
  const base = toManifold(mesh);
  const united = base.add(extension);
  base.delete();
  extension.delete();
  const status = united.status();
  if (status !== "NoError" || united.isEmpty()) {
    united.delete();
    return { label, classified, ok: false, status, faces: mesh.indices.length / 3, bounds: null, walls, overlaps, slots, tops, loftFaces: 0, considered };
  }
  const raw = united.getMesh();
  united.delete();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = raw.vertProperties[index * stride];
    positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
    positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
  }
  const indices = Uint32Array.from(raw.triVerts);
  writeObj(path.join(OUT, `component-${label}.obj`), positions, indices);
  log(`Component ${label}: wrote ${indices.length / 3} faces`);
  return { label, classified, ok: true, status, faces: indices.length / 3, bounds: boundsOf(positions), walls, overlaps, slots, tops, loftFaces: lofts.reduce((sum, item) => sum + item.indices.length / 3, 0), mesh: { positions, indices }, considered };
}

function readBin(file: string): Mesh {
  const bytes = readFileSync(file);
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  return {
    positions: new Float32Array(bytes.buffer, bytes.byteOffset + 8, vertices * 3).slice(),
    indices: new Uint32Array(bytes.buffer, bytes.byteOffset + 8 + vertices * 12, indexCount).slice(),
  };
}

function crop(mesh: Mesh, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): Mesh {
  const map = new Int32Array(mesh.positions.length / 3);
  map.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const keep = (index: number) => {
    const x = mesh.positions[index * 3];
    const y = mesh.positions[index * 3 + 1];
    const z = mesh.positions[index * 3 + 2];
    return x >= minX && x <= maxX && y >= minY && y <= maxY && z >= minZ && z <= maxZ;
  };
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const a = mesh.indices[index];
    const b = mesh.indices[index + 1];
    const c = mesh.indices[index + 2];
    if (!keep(a) || !keep(b) || !keep(c)) continue;
    for (const vertex of [a, b, c]) if (map[vertex] < 0) {
      map[vertex] = positions.length / 3;
      positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
    }
    indices.push(map[a], map[b], map[c]);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function nearestApproach(mesh: Mesh, skin: Mesh) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  const step = Math.max(1, Math.floor(mesh.positions.length / 3 / 2500));
  for (let index = 0; index < mesh.positions.length; index += step * 3) {
    minX = Math.min(minX, mesh.positions[index]);
    maxX = Math.max(maxX, mesh.positions[index]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
  }
  const cell = 6;
  const originX = Math.floor((minX - 2) / cell) * cell;
  const originZ = Math.floor((minZ - 2) / cell) * cell;
  const nx = Math.max(1, Math.ceil((maxX + 2 - originX) / cell));
  const nz = Math.max(1, Math.ceil((maxZ + 2 - originZ) / cell));
  const bins: number[][] = Array.from({ length: nx * nz }, () => []);
  for (let triangle = 0; triangle < skin.indices.length; triangle += 3) {
    const ax = skin.positions[skin.indices[triangle] * 3];
    const az = skin.positions[skin.indices[triangle] * 3 + 2];
    const bx = skin.positions[skin.indices[triangle + 1] * 3];
    const bz = skin.positions[skin.indices[triangle + 1] * 3 + 2];
    const cx = skin.positions[skin.indices[triangle + 2] * 3];
    const cz = skin.positions[skin.indices[triangle + 2] * 3 + 2];
    if (Math.max(ax, bx, cx) < minX - 2 || Math.min(ax, bx, cx) > maxX + 2 || Math.max(az, bz, cz) < minZ - 2 || Math.min(az, bz, cz) > maxZ + 2) continue;
    const ix = Math.max(0, Math.min(nx - 1, Math.floor(((ax + bx + cx) / 3 - originX) / cell)));
    const iz = Math.max(0, Math.min(nz - 1, Math.floor(((az + bz + cz) / 3 - originZ) / cell)));
    bins[ix + nx * iz].push(triangle);
  }
  let best = Infinity;
  const pointLine = (px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const length = dx * dx + dy * dy + dz * dz || 1;
    const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / length));
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t), pz - (az + dz * t));
  };
  for (let index = 0; index < mesh.positions.length; index += step * 3) {
    const px = mesh.positions[index];
    const py = mesh.positions[index + 1];
    const pz = mesh.positions[index + 2];
    const ix = Math.max(0, Math.min(nx - 1, Math.floor((px - originX) / cell)));
    const iz = Math.max(0, Math.min(nz - 1, Math.floor((pz - originZ) / cell)));
    for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const bx = ix + dx;
      const bz = iz + dz;
      if (bx < 0 || bz < 0 || bx >= nx || bz >= nz) continue;
      for (const triangle of bins[bx + nx * bz]) {
        const a = skin.indices[triangle] * 3;
        const b = skin.indices[triangle + 1] * 3;
        const c = skin.indices[triangle + 2] * 3;
        const ax = skin.positions[a];
        const ay = skin.positions[a + 1];
        const az = skin.positions[a + 2];
        const ux = skin.positions[b] - ax;
        const uy = skin.positions[b + 1] - ay;
        const uz = skin.positions[b + 2] - az;
        const vx = skin.positions[c] - ax;
        const vy = skin.positions[c + 1] - ay;
        const vz = skin.positions[c + 2] - az;
        const nx0 = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz0 = ux * vy - uy * vx;
        const length = nx0 * nx0 + ny * ny + nz0 * nz0 || 1;
        const dist = ((px - ax) * nx0 + (py - ay) * ny + (pz - az) * nz0) / Math.sqrt(length);
        const qx = px - nx0 * dist / Math.sqrt(length);
        const qy = py - ny * dist / Math.sqrt(length);
        const qz = pz - nz0 * dist / Math.sqrt(length);
        const area = ux * vz - uz * vx;
        const w0 = (skin.positions[b] - qx) * (skin.positions[c + 2] - qz) - (skin.positions[c] - qx) * (skin.positions[b + 2] - qz);
        const w1 = (skin.positions[c] - qx) * (az - qz) - (ax - qx) * (skin.positions[c + 2] - qz);
        const w2 = (ax - qx) * (skin.positions[b + 2] - qz) - (skin.positions[b] - qx) * (az - qz);
        const inside = area > 0 ? w0 >= -0.2 && w1 >= -0.2 && w2 >= -0.2 : w0 <= 0.2 && w1 <= 0.2 && w2 <= 0.2;
        const distance = inside ? Math.abs(dist) : Math.min(pointLine(px, py, pz, ax, ay, az, skin.positions[b], skin.positions[b + 1], skin.positions[b + 2]), pointLine(px, py, pz, skin.positions[b], skin.positions[b + 1], skin.positions[b + 2], skin.positions[c], skin.positions[c + 1], skin.positions[c + 2]), pointLine(px, py, pz, skin.positions[c], skin.positions[c + 1], skin.positions[c + 2], ax, ay, az));
        if (distance < best) best = distance;
      }
    }
  }
  return { distance: best };
}

function paintGrid(grid: { originX: number; originY: number; originZ: number; voxel: number; nx: number; ny: number; nz: number; skin: Uint8Array; comp: Uint8Array }, mesh: Mesh, component: number) {
  const { positions, indices } = mesh;
  const { originX, originY, originZ, voxel, nx, ny, nz, skin, comp } = grid;
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const ia = indices[triangle] * 3;
    const ib = indices[triangle + 1] * 3;
    const ic = indices[triangle + 2] * 3;
    const ax = positions[ia];
    const ay = positions[ia + 1];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const by = positions[ib + 1];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cy = positions[ic + 1];
    const cz = positions[ic + 2];
    if (Math.max(ax, bx, cx) < originX || Math.min(ax, bx, cx) > originX + nx * voxel) continue;
    if (Math.max(ay, by, cy) < originY || Math.min(ay, by, cy) > originY + ny * voxel) continue;
    if (Math.max(az, bz, cz) < originZ || Math.min(az, bz, cz) > originZ + nz * voxel) continue;
    const span = Math.max(Math.hypot(bx - ax, by - ay, bz - az), Math.hypot(cx - bx, cy - by, cz - bz), Math.hypot(ax - cx, ay - cy, az - cz));
    const steps = Math.max(1, Math.ceil(span / (voxel * 0.45)));
    for (let row = 0; row <= steps; row += 1) {
      for (let column = 0; column <= steps - row; column += 1) {
        const u = column / steps;
        const v = row / steps;
        const w = 1 - u - v;
        const x = ax * w + bx * u + cx * v;
        const y = ay * w + by * u + cy * v;
        const z = az * w + bz * u + cz * v;
        const ix = Math.floor((x - originX) / voxel);
        const iy = Math.floor((y - originY) / voxel);
        const iz = Math.floor((z - originZ) / voxel);
        if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) continue;
        const cell = ix + nx * (iy + ny * iz);
        if (component === 0) skin[cell] = 1;
        else comp[cell] = component;
      }
    }
  }
}

function voxelProof(display: Mesh, parts: { label: string; mesh: Mesh }[], floor: Mesh | null) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const part of parts) {
    const box = boundsOf(part.mesh.positions);
    minX = Math.min(minX, box.minX);
    minY = Math.min(minY, box.minY);
    minZ = Math.min(minZ, box.minZ);
    maxX = Math.max(maxX, box.maxX);
    maxY = Math.max(maxY, box.maxY);
    maxZ = Math.max(maxZ, box.maxZ);
  }
  const voxel = VOXEL;
  const originX = Math.floor((minX - 4) / voxel) * voxel;
  const originY = Math.floor((minY - 1) / voxel) * voxel;
  const originZ = Math.floor((minZ - 4) / voxel) * voxel;
  const nx = Math.ceil((maxX + 4 - originX) / voxel);
  const ny = Math.ceil((maxY + 4 - originY) / voxel);
  const nz = Math.ceil((maxZ + 4 - originZ) / voxel);
  const grid = { originX, originY, originZ, voxel, nx, ny, nz, skin: new Uint8Array(nx * ny * nz), comp: new Uint8Array(nx * ny * nz) };
  paintGrid(grid, display, 0);
  if (floor) paintGrid(grid, floor, 255);
  for (const part of parts) paintGrid(grid, part.mesh, Number(part.label));
  const band = Math.round(4 / voxel);
  let zone = new Uint8Array(grid.skin.length);
  for (let index = 0; index < zone.length; index += 1) if (grid.comp[index] && grid.comp[index] !== 255) zone[index] = 1;
  for (let pass = 0; pass < band; pass += 1) {
    const grown = zone.slice();
    for (let index = 0; index < zone.length; index += 1) {
      if (!zone[index]) continue;
      const x = index % nx;
      const yz = (index - x) / nx;
      const y = yz % ny;
      const z = (yz - y) / ny;
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
        const ix = x + dx;
        const iy = y + dy;
        const iz = z + dz;
        if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) continue;
        grown[ix + nx * (iy + ny * iz)] = 1;
      }
    }
    zone = grown;
  }
  const seen = new Uint8Array(grid.skin.length);
  const area = new Map<string, number>();
  let pieces = 0;
  const stack: number[] = [];
  for (let start = 0; start < seen.length; start += 1) {
    if (!zone[start] || seen[start] || (!grid.skin[start] && !grid.comp[start])) continue;
    pieces += 1;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const cell = stack.pop()!;
      const x = cell % nx;
      const yz = (cell - x) / nx;
      const y = yz % ny;
      const z = (yz - y) / ny;
      const id = grid.comp[cell];
      if (id && id !== 255) {
        const key = String(id).padStart(2, "0");
        let touch = grid.skin[cell] ? 1 : 0;
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
          const ix = x + dx;
          const iy = y + dy;
          const iz = z + dz;
          if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) continue;
          const next = ix + nx * (iy + ny * iz);
          if (!grid.skin[cell] && grid.skin[next]) touch += 1;
          if (zone[next] && !seen[next] && (grid.skin[next] || grid.comp[next])) {
            seen[next] = 1;
            stack.push(next);
          }
        }
        if (touch) area.set(key, (area.get(key) ?? 0) + touch * voxel * voxel);
      } else {
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
          const ix = x + dx;
          const iy = y + dy;
          const iz = z + dz;
          if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) continue;
          const next = ix + nx * (iy + ny * iz);
          if (zone[next] && !seen[next] && (grid.skin[next] || grid.comp[next])) {
            seen[next] = 1;
            stack.push(next);
          }
        }
      }
    }
  }
  return { pieces, voxelFt: voxel, cells: nx * ny * nz, contactSqFt: Object.fromEntries([...area.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, round(value)])) };
}

async function pieces(meshes: Mesh[]) {
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const parts = [];
  for (const mesh of meshes) {
    if (mesh.indices.length < 3) continue;
    try {
      const solid = new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
      if (solid.status() !== "NoError" || solid.isEmpty()) {
        solid.delete();
        continue;
      }
      parts.push(solid);
    } catch {
      return { pieces: 0, status: "NotManifold", faces: 0 };
    }
  }
  if (!parts.length) return { pieces: 0, status: "empty", faces: 0 };
  let solid = parts[0];
  for (let index = 1; index < parts.length; index += 1) {
    const next = solid.add(parts[index]);
    solid.delete();
    parts[index].delete();
    solid = next;
  }
  const status = solid.status();
  let count = 0;
  if (status === "NoError") {
    const found = solid.decompose();
    count = found.length;
    for (const item of found) item.delete();
  }
  const faces = status === "NoError" ? solid.numTri() : 0;
  solid.delete();
  return { pieces: count, status, faces };
}

async function unionLoft() {
  if (!LOFT_FILE || !LOFT_COMPONENT) return false;
  mkdirSync(OUT, { recursive: true });
  const names = readdirSync(SRC).filter((name) => /^component-\d+\.obj$/i.test(name)).sort();
  for (const name of names) copyFileSync(path.join(SRC, name), path.join(OUT, name));
  if (existsSync(path.join(SRC, "floor.obj"))) copyFileSync(path.join(SRC, "floor.obj"), path.join(OUT, "floor.obj"));
  if (existsSync(path.join(SRC, "components.json"))) copyFileSync(path.join(SRC, "components.json"), path.join(OUT, "components.json"));
  const label = LOFT_COMPONENT.padStart(2, "0");
  const mesh = readObj(path.join(SRC, `component-${label}.obj`));
  const loft = readObj(LOFT_FILE);
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const base = new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
  const extra = new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties: loft.positions, triVerts: loft.indices }));
  const united = base.add(extra);
  base.delete();
  extra.delete();
  if (united.status() !== "NoError" || united.isEmpty()) {
    united.delete();
    throw new Error(`extension union failed on component ${label}`);
  }
  const raw = united.getMesh();
  united.delete();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = raw.vertProperties[index * stride];
    positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
    positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
  }
  writeObj(path.join(OUT, `component-${label}.obj`), positions, Uint32Array.from(raw.triVerts));
  return true;
}

async function main() {
  if (await unionLoft()) return;
  if (!existsSync(SRC)) throw new Error(`${sourceName} is not in the studio block.`);
  mkdirSync(OUT, { recursive: true });
  const names = readdirSync(SRC).filter((name) => /^component-\d+\.obj$/i.test(name)).sort();
  if (!DUMP) for (const name of names) copyFileSync(path.join(SRC, name), path.join(OUT, name));
  if (existsSync(path.join(SRC, "floor.obj"))) copyFileSync(path.join(SRC, "floor.obj"), path.join(OUT, "floor.obj"));
  if (existsSync(path.join(SRC, "components.json"))) copyFileSync(path.join(SRC, "components.json"), path.join(OUT, "components.json"));
  const outline = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: number[][][] };
  const edges = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-open-edges.json"), "utf8")) as { points: [number, number][] }[];
  const catalog = JSON.parse(readFileSync(path.join(SRC, "components.json"), "utf8")) as { components: { number: number; bounds: { minX: number; minZ: number; maxX: number; maxZ: number } }[] };
  const boxes = catalog.components.map((item) => item.bounds);
  const skin = loadSkin(Math.min(...boxes.map((box) => box.minX)) - 30, Math.min(...boxes.map((box) => box.minZ)) - 30, Math.max(...boxes.map((box) => box.maxX)) + 30, Math.max(...boxes.map((box) => box.maxZ)) + 30);
  const results = [];
  for (const name of names) results.push(await extendComponent(name.match(/(\d+)/)![1], skin, outline.rings, edges));
  const sides: Record<string, { faces: number; exterior: number; interior: number; encoding: string }> = {};
  for (const result of results) {
    sides[result.label] = {
      faces: result.classified.sides.length,
      exterior: result.classified.exterior,
      interior: result.classified.interior,
      encoding: Buffer.from(result.classified.sides).toString("base64"),
    };
  }
  writeFileSync(path.join(OUT, "face-sides.json"), JSON.stringify({ contract: "studio-block-face-sides-v1", variant: `${sourceName}-fuse`, source: sourceName, legend: { 0: "interior-facing", 1: "exterior-facing" }, components: sides }, null, 2));
  const body = JSON.parse(readFileSync(path.join(OUT, "components.json"), "utf8")) as { components: { number: number; faces: number; bounds: Record<string, number> }[]; chunkFile?: string; attachment?: unknown };
  for (const result of results) {
    if (!result.bounds) continue;
    const component = body.components.find((item) => String(item.number).padStart(2, "0") === result.label);
    if (!component) continue;
    component.faces = result.faces;
    component.bounds = result.bounds;
  }
  body.chunkFile = "";
  body.attachment = { source: sourceName, file: "attachments.json", chunk: "not copied" };
  writeFileSync(path.join(OUT, "components.json"), `${JSON.stringify(body, null, 2)}\n`);
  const walls = results.flatMap((result) => result.walls);
  const flagged = walls.filter((wall) => wall.over30).map((wall) => wall.id);
  let proof: { before: number; after: number; voxelFt: number; contactBefore: Record<string, number>; contactAfter: Record<string, number> } | null = null;
  const perimeter = results.filter((result) => !SKIP.has(result.label));
  if (!DUMP && perimeter.length && existsSync(DISPLAY)) {
    log("Voxel fusion proof at 0.5 ft");
    const display = readBin(DISPLAY);
    const floor = existsSync(path.join(SRC, "floor.obj")) ? readObj(path.join(SRC, "floor.obj")) : null;
    const before = voxelProof(display, perimeter.map((result) => ({ label: result.label, mesh: readObj(path.join(SRC, `component-${result.label}.obj`)) })), floor);
    log(`Perimeter pieces before ${before.pieces}`);
    const after = voxelProof(display, perimeter.map((result) => ({ label: result.label, mesh: result.mesh ?? readObj(path.join(OUT, `component-${result.label}.obj`)) })), floor);
    proof = { before: before.pieces, after: after.pieces, voxelFt: VOXEL, contactBefore: before.contactSqFt, contactAfter: after.contactSqFt };
    log(`Perimeter pieces after ${after.pieces}`);
  }
  const report = {
    contract: "studio-block-skin-attachment-v2",
    status: "provisional",
    approved: false,
    variant: `${sourceName}-fuse`,
    source: sourceName,
    method: "Smooth loft of each wall cross-section up to the skin. The cut overlaps the inner face by 0.5 ft and stops 0.3 ft before the outer face. No flare, fillet, or column strips. The skin is not written into the meshes.",
    rules: { fuseOverlapFt: FUSE_OVERLAP, outerClearFt: OUTER_CLEAR, nearTopFt: EXTEND_WITHIN, extendWithin: EXTEND_EXPLICIT ? EXTEND_WITHIN : null, slotFt: SLOT_FT, sampleFt: SAMPLE_FT, blendFt: [3, 6], sectionFt: SECTION_FT, sliverFt: SLIVER_FT, taperFt: TAPER_FT, interiorLeft: ["08", "09", "10"] },
    overlaps: results.reduce((sum, result) => sum + result.overlaps, 0),
    slotFills: results.reduce((sum, result) => sum + result.slots, 0),
    tops: results.reduce((sum, result) => sum + result.tops, 0),
    faceSides: Object.fromEntries(results.map((result) => [result.label, { exterior: result.classified.exterior, interior: result.classified.interior }])),
    results: results.map((result) => ({ component: result.label, ok: result.ok, manifold: result.status, faces: result.faces, overlaps: result.overlaps, slots: result.slots, tops: result.tops, considered: result.considered, walls: result.walls })),
    fusionPreview: proof,
    flaggedOver30: flagged,
    outOfReach,
  };
  writeFileSync(path.join(OUT, "attachments.json"), `${JSON.stringify(report, null, 2)}\n`);
  for (const result of results) console.log(`${result.label} ${result.ok ? result.status : "FAILED " + result.status} faces ${result.faces}`);
  if (proof) console.log(`fusion voxels ${proof.voxelFt} ft, pieces before ${proof.before} after ${proof.after}`);
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
