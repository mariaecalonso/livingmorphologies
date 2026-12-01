/**
 * Perimeter wall extension to the Primary Enclosure, option B (decision 9).
 * Components 03 and 06 only. Writes <variant>-attach. Does not modify the source variant.
 * Default source is S2. Pass a variant name: npx tsx scripts/attach-skin.ts S2a
 * Manifold booleans on the meshes. The skin is queried, never copied in.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const sourceName = process.argv[2] || "S2";
const S2 = path.join(ROOT, "data", "interpretation", "reformed", "studio-block", sourceName);
const OUT = path.join(ROOT, "data", "interpretation", "reformed", "studio-block", `${sourceName}-attach`);
const PRIMARY = path.join(ROOT, "data", "interpretation", "enclosure-reference", "v1", "primary.bin");
const LABELS = ["03", "06"] as const;
const VOXEL = 0.5;
const BOUNDARY_FT = 3;
const CLEARANCE_FT = 0.5;
const RAY_FT = 60;
const NEAREST_FT = 8;
const SKIN_PLAN_FT = 15;
const THICKNESS_FT = 6;
const FLARE_FT = 0.35;
const FLARE_RISE_FT = 1.75;
const SOLID_NY = -0.25;

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Skin = {
  minX: number;
  minZ: number;
  cell: number;
  nx: number;
  nz: number;
  tri: Float32Array;
  bins: number[][];
};

function log(message: string) {
  const rss = process.memoryUsage().rss / 1024 ** 3;
  console.log(`${message}  (rss ${rss.toFixed(2)} GB)`);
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
  for (let index = 0; index < positions.length; index += 3) {
    lines.push(`v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}`);
  }
  for (let index = 0; index < indices.length; index += 3) {
    lines.push(`f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}`);
  }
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
      if ((az > z) !== (bz > z) && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
    }
  }
  return inside;
}

function segmentDistance(x: number, z: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax;
  const dz = bz - az;
  const length = dx * dx + dz * dz;
  const t = length < 1e-8 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / length));
  const px = ax + dx * t;
  const pz = az + dz * t;
  return { distance: Math.hypot(x - px, z - pz), x: px, z: pz };
}

function nearestBoundary(rings: number[][][], x: number, z: number) {
  let best = Infinity;
  let px = x;
  let pz = z;
  for (const ring of rings) {
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
      const hit = segmentDistance(x, z, ring[previous][0], ring[previous][1], ring[index][0], ring[index][1]);
      if (hit.distance < best) {
        best = hit.distance;
        px = hit.x;
        pz = hit.z;
      }
    }
  }
  return { distance: best, x: px, z: pz };
}

function nearestOpen(edges: { id: string; points: [number, number][] }[], x: number, z: number) {
  let best = Infinity;
  let id = "";
  for (const edge of edges) {
    const points = edge.points;
    for (let index = 1; index < points.length; index += 1) {
      const hit = segmentDistance(x, z, points[index - 1][0], points[index - 1][1], points[index][0], points[index][1]);
      if (hit.distance < best) {
        best = hit.distance;
        id = edge.id;
      }
    }
  }
  return { distance: best, id };
}

function sectionAt(mesh: Mesh, yPlane: number, voxel: number) {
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
          else if (ys && offset) {
            const slot = offset[column] + counts[column];
            counts[column] += 1;
            const denom = w0 + w1 + w2;
            ys[slot] = (w0 * ay + w1 * by + w2 * cy) / denom;
          }
        }
      }
    }
  };
  cover(false);
  let hits = 0;
  for (let index = 0; index < counts.length; index += 1) hits += counts[index];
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
      const low = unique[pair];
      const high = unique[pair + 1];
      if (low <= yPlane && high >= yPlane) solid = true;
      if (high >= yPlane && (Number.isNaN(peak) || high > peak)) peak = high;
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
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  Buffer.from(positions.buffer).set(bytes.subarray(8, 8 + positions.byteLength));
  Buffer.from(indices.buffer).set(bytes.subarray(8 + positions.byteLength, 8 + positions.byteLength + indices.byteLength));
  const cell = 4;
  const originX = Math.floor(minX / cell) * cell;
  const originZ = Math.floor(minZ / cell) * cell;
  const nx = Math.max(1, Math.ceil((maxX - originX) / cell));
  const nz = Math.max(1, Math.ceil((maxZ - originZ) / cell));
  const kept: number[] = [];
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const ia = indices[triangle] * 3;
    const ib = indices[triangle + 1] * 3;
    const ic = indices[triangle + 2] * 3;
    const ax = positions[ia];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cz = positions[ic + 2];
    if (Math.max(ax, bx, cx) < minX || Math.min(ax, bx, cx) > maxX || Math.max(az, bz, cz) < minZ || Math.min(az, bz, cz) > maxZ) continue;
    kept.push(triangle);
  }
  const tri = new Float32Array(kept.length * 10);
  const bins: number[][] = Array.from({ length: nx * nz }, () => []);
  let facingDown = 0;
  let facingUp = 0;
  for (let index = 0; index < kept.length; index += 1) {
    const triangle = kept[index];
    const ia = indices[triangle] * 3;
    const ib = indices[triangle + 1] * 3;
    const ic = indices[triangle + 2] * 3;
    const at = index * 10;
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
    tri[at] = ax;
    tri[at + 1] = ay;
    tri[at + 2] = az;
    tri[at + 3] = bx;
    tri[at + 4] = by;
    tri[at + 5] = bz;
    tri[at + 6] = cx;
    tri[at + 7] = cy;
    tri[at + 8] = cz;
    tri[at + 9] = ny / length;
    if (tri[at + 9] <= SOLID_NY) facingDown += 1;
    if (tri[at + 9] >= 0.4) facingUp += 1;
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / cell));
    const x1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / cell));
    const z0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / cell));
    const z1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / cell));
    for (let z = z0; z <= z1; z += 1) for (let x = x0; x <= x1; x += 1) bins[x + nx * z].push(index);
  }
  log(`Skin triangles in range ${kept.length}, inner ${facingDown}, roof ${facingUp}`);
  return { minX: originX, minZ: originZ, cell, nx, nz, tri, bins };
}

function trianglesAt(skin: Skin, x: number, z: number, radius: number) {
  const x0 = Math.max(0, Math.floor((x - radius - skin.minX) / skin.cell));
  const x1 = Math.min(skin.nx - 1, Math.floor((x + radius - skin.minX) / skin.cell));
  const z0 = Math.max(0, Math.floor((z - radius - skin.minZ) / skin.cell));
  const z1 = Math.min(skin.nz - 1, Math.floor((z + radius - skin.minZ) / skin.cell));
  const found: number[] = [];
  for (let iz = z0; iz <= z1; iz += 1) for (let ix = x0; ix <= x1; ix += 1) found.push(...skin.bins[ix + skin.nx * iz]);
  return found;
}

function barycentric(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, x: number, z: number) {
  const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
  if (Math.abs(area) < 1e-8) return null;
  const w0 = (bx - x) * (cz - z) - (cx - x) * (bz - z);
  const w1 = (cx - x) * (az - z) - (ax - x) * (cz - z);
  const w2 = (ax - x) * (bz - z) - (bx - x) * (az - z);
  const inside = area > 0 ? w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 : w0 <= 1e-4 && w1 <= 1e-4 && w2 <= 1e-4;
  if (!inside) return null;
  const denom = w0 + w1 + w2;
  return { w0: w0 / denom, w1: w1 / denom, w2: w2 / denom };
}

function hitColumn(skin: Skin, x: number, z: number, y0: number) {
  let bestY = Infinity;
  let bestNy = 0;
  let found = false;
  for (const index of trianglesAt(skin, x, z, 0)) {
    const at = index * 10;
    const weights = barycentric(skin.tri[at], skin.tri[at + 2], skin.tri[at + 3], skin.tri[at + 5], skin.tri[at + 6], skin.tri[at + 8], x, z);
    if (!weights) continue;
    const y = weights.w0 * skin.tri[at + 1] + weights.w1 * skin.tri[at + 4] + weights.w2 * skin.tri[at + 7];
    if (y < y0 + 0.05 || y > y0 + RAY_FT || y >= bestY) continue;
    bestY = y;
    bestNy = skin.tri[at + 9];
    found = true;
  }
  return found ? { y: bestY, solid: bestNy <= SOLID_NY } : null;
}

function nearestSolid(skin: Skin, x: number, z: number) {
  let best = Infinity;
  let y = Number.NaN;
  const seen = new Set<number>();
  for (const index of trianglesAt(skin, x, z, NEAREST_FT)) {
    if (seen.has(index)) continue;
    seen.add(index);
    const at = index * 10;
    if (skin.tri[at + 9] > SOLID_NY) continue;
    const ax = skin.tri[at];
    const az = skin.tri[at + 2];
    const bx = skin.tri[at + 3];
    const bz = skin.tri[at + 5];
    const cx = skin.tri[at + 6];
    const cz = skin.tri[at + 8];
    const cx0 = (ax + bx + cx) / 3;
    const cz0 = (az + bz + cz) / 3;
    const reach = Math.hypot(cx0 - x, cz0 - z);
    if (reach > NEAREST_FT + 4) continue;
    const samples = [
      [ax, az, skin.tri[at + 1]],
      [bx, bz, skin.tri[at + 4]],
      [cx, cz, skin.tri[at + 7]],
      [cx0, cz0, (skin.tri[at + 1] + skin.tri[at + 4] + skin.tri[at + 7]) / 3],
    ];
    for (const sample of samples) {
      const distance = Math.hypot(sample[0] - x, sample[1] - z);
      if (distance <= NEAREST_FT && distance < best) {
        best = distance;
        y = sample[2];
      }
    }
  }
  return Number.isFinite(y) ? { y, distance: best } : null;
}

function skinAbove(skin: Skin, x: number, z: number, y0: number) {
  const hit = hitColumn(skin, x, z, y0);
  if (hit?.solid) return { y: hit.y, method: "direct" as const };
  if (hit && !hit.solid) {
    const near = nearestSolid(skin, x, z);
    return near ? { y: near.y, method: "nearest" as const, pore: true } : { y: null, method: "free" as const, pore: true };
  }
  const near = nearestSolid(skin, x, z);
  return near ? { y: near.y, method: "nearest" as const } : { y: null, method: "free" as const };
}

function withinSkinPlan(skin: Skin, x: number, z: number) {
  for (const index of trianglesAt(skin, x, z, SKIN_PLAN_FT)) {
    const at = index * 10;
    if (skin.tri[at + 9] > SOLID_NY) continue;
    const cx = (skin.tri[at] + skin.tri[at + 3] + skin.tri[at + 6]) / 3;
    const cz = (skin.tri[at + 2] + skin.tri[at + 5] + skin.tri[at + 8]) / 3;
    if (Math.hypot(cx - x, cz - z) <= SKIN_PLAN_FT) return true;
  }
  return false;
}

function stats(values: number[]) {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    min: round(sorted[0]),
    median: round(sorted[Math.floor(sorted.length / 2)]),
    max: round(sorted[sorted.length - 1]),
  };
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

type Run = { x0: number; x1: number; z: number; bottom: number; target: number; top: number };

function buildRuns(plan: ReturnType<typeof sectionAt>, selected: Uint8Array, target: Float32Array): Run[] {
  const runs: Run[] = [];
  for (let z = 0; z < plan.nz; z += 1) {
    let x = 0;
    while (x < plan.nx) {
      const index = x + plan.nx * z;
      if (!selected[index] || !Number.isFinite(target[index])) {
        x += 1;
        continue;
      }
      let x1 = x;
      const baseTarget = target[index];
      const baseBottom = Math.max(1, plan.top[index] - blendOf(target[index] - plan.top[index]));
      while (x1 + 1 < plan.nx) {
        const next = x1 + 1 + plan.nx * z;
        if (!selected[next] || !Number.isFinite(target[next])) break;
        const bottom = Math.max(1, plan.top[next] - blendOf(target[next] - plan.top[next]));
        if (Math.abs(target[next] - baseTarget) > 0.6 || Math.abs(bottom - baseBottom) > 1) break;
        x1 += 1;
      }
      let lowTarget = Infinity;
      let lowBottom = Infinity;
      let lowTop = Infinity;
      for (let cursor = x; cursor <= x1; cursor += 1) {
        const cell = cursor + plan.nx * z;
        lowTarget = Math.min(lowTarget, target[cell]);
        lowTop = Math.min(lowTop, plan.top[cell]);
        lowBottom = Math.min(lowBottom, Math.max(1, plan.top[cell] - blendOf(target[cell] - plan.top[cell])));
      }
      if (lowTarget - lowBottom >= 0.4) runs.push({ x0: x, x1, z, bottom: lowBottom, target: lowTarget, top: lowTop });
      x = x1 + 1;
    }
  }
  return runs;
}

function blendOf(extension: number) {
  if (extension >= 18) return 6;
  if (extension >= 8) return 4.5;
  return 3;
}

async function extendComponent(label: string, skin: Skin, rings: number[][][], edges: { id: string; points: [number, number][] }[]) {
  log(`Component ${label}: section`);
  const mesh = readObj(path.join(S2, `component-${label}.obj`));
  const plan = sectionAt(mesh, 3, VOXEL);
  let wallCells = 0;
  for (const value of plan.wall) wallCells += value;
  const outer = new Uint8Array(plan.wall.length);
  const outward = new Int8Array(plan.wall.length * 2);
  let outerCells = 0;
  let openEdgeSkipped = 0;
  for (let z = 0; z < plan.nz; z += 1) {
    for (let x = 0; x < plan.nx; x += 1) {
      const index = x + plan.nx * z;
      if (!plan.wall[index]) continue;
      const cx = plan.originX + (x + 0.5) * plan.voxel;
      const cz = plan.originZ + (z + 0.5) * plan.voxel;
      let dx = 0;
      let dz = 0;
      let faces = 0;
      for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ix = x + sx;
        const iz = z + sz;
        if (ix >= 0 && iz >= 0 && ix < plan.nx && iz < plan.nz && plan.wall[ix + plan.nx * iz]) continue;
        const faceX = cx + sx * plan.voxel;
        const faceZ = cz + sz * plan.voxel;
        const beyondX = cx + sx * (plan.voxel + 1.5);
        const beyondZ = cz + sz * (plan.voxel + 1.5);
        if (evenOdd(rings, beyondX, beyondZ)) continue;
        const boundary = nearestBoundary(rings, faceX, faceZ);
        if (boundary.distance > BOUNDARY_FT) continue;
        const open = nearestOpen(edges, faceX, faceZ);
        if (open.distance <= 4) {
          openEdgeSkipped += 1;
          continue;
        }
        dx += sx;
        dz += sz;
        faces += 1;
      }
      if (!faces) continue;
      outer[index] = 1;
      outward[index * 2] = Math.sign(dx);
      outward[index * 2 + 1] = Math.sign(dz);
      outerCells += 1;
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
    const z = (index - x) / plan.nx;
    for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ix = x + sx;
      const iz = z + sz;
      if (ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz) continue;
      const next = ix + plan.nx * iz;
      if (!plan.wall[next]) continue;
      const step = reach[index] + plan.voxel;
      if (step > THICKNESS_FT || step >= reach[next]) continue;
      reach[next] = step;
      selected[next] = 1;
      queue.push(next);
    }
  }
  log(`Component ${label}: wall cells ${wallCells}, outer faces ${outerCells}, thickness cells ${queue.length}, open-edge faces left free ${openEdgeSkipped}`);
  const target = new Float32Array(plan.wall.length);
  target.fill(Number.NaN);
  const method = new Uint8Array(plan.wall.length);
  const free: { x: number; z: number; top: number; reason: string }[] = [];
  let direct = 0;
  let nearest = 0;
  let skippedFar = 0;
  let already = 0;
  for (let index = 0; index < selected.length; index += 1) {
    if (!selected[index]) continue;
    const x = index % plan.nx;
    const z = (index - x) / plan.nx;
    const cx = plan.originX + (x + 0.5) * plan.voxel;
    const cz = plan.originZ + (z + 0.5) * plan.voxel;
    const topY = plan.top[index];
    if (!withinSkinPlan(skin, cx, cz)) {
      selected[index] = 0;
      skippedFar += 1;
      continue;
    }
    const skinHit = skinAbove(skin, cx, cz, topY);
    if (skinHit.y == null) {
      selected[index] = 0;
      method[index] = 3;
      if (free.length < 240) free.push({ x: round(cx), z: round(cz), top: round(topY), reason: skinHit.pore ? "pore, no solid skin within 8 ft" : "no solid skin within 60 ft or 8 ft" });
      continue;
    }
    const stop = skinHit.y - CLEARANCE_FT;
    if (stop <= topY + 0.25) {
      selected[index] = 0;
      already += 1;
      continue;
    }
    target[index] = stop;
    method[index] = skinHit.method === "direct" ? 1 : 2;
    if (skinHit.method === "direct") direct += 1;
    else nearest += 1;
  }
  const seen = new Uint8Array(selected.length);
  const walls: Record<string, unknown>[] = [];
  let piece = 0;
  for (let start = 0; start < selected.length; start += 1) {
    if (!selected[start] || seen[start]) continue;
    const cells: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const index = stack.pop()!;
      cells.push(index);
      const x = index % plan.nx;
      const z = (index - x) / plan.nx;
      for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ix = x + sx;
        const iz = z + sz;
        if (ix < 0 || iz < 0 || ix >= plan.nx || iz >= plan.nz) continue;
        const next = ix + plan.nx * iz;
        if (seen[next] || !selected[next]) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    piece += 1;
    const before = cells.map((index) => plan.top[index]);
    const after = cells.map((index) => target[index]);
    const extension = cells.map((index) => target[index] - plan.top[index]);
    let openId = "";
    let openDistance = Infinity;
    for (const index of cells) {
      if (!outer[index]) continue;
      const x = index % plan.nx;
      const z = (index - x) / plan.nx;
      const cx = plan.originX + (x + 0.5) * plan.voxel + outward[index * 2] * plan.voxel;
      const cz = plan.originZ + (z + 0.5) * plan.voxel + outward[index * 2 + 1] * plan.voxel;
      const hit = nearestOpen(edges, cx, cz);
      if (hit.distance < openDistance) {
        openDistance = hit.distance;
        openId = hit.id;
      }
    }
    const maxExtension = Math.max(...extension);
    walls.push({
      id: `${label}-${piece}`,
      component: label,
      cells: cells.length,
      heightBefore: stats(before),
      heightAfter: stats(after),
      extension: stats(extension),
      over30: maxExtension > 30,
      besideOpenEdge: openDistance <= 6 ? openId : "",
      openEdgeFt: Number.isFinite(openDistance) ? round(openDistance) : null,
      note: "Existing footprint extended upward. No new wall was added on an open edge.",
    });
  }
  log(`Component ${label}: walls ${walls.length}, direct ${direct}, nearest ${nearest}, free ${free.length}, far ${skippedFar}, already ${already}`);
  const runs = buildRuns(plan, selected, target);
  log(`Component ${label}: ${runs.length} extension runs`);
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const base = new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
  if (base.status() !== "NoError") {
    const status = base.status();
    base.delete();
    return { ok: false, status, walls, free, direct, nearest, skippedFar, already, openEdgeSkipped, faces: mesh.indices.length / 3 };
  }
  if (runs.length === 0) {
    base.delete();
    return { ok: true, status: "NoError", walls, free, direct, nearest, skippedFar, already, openEdgeSkipped, faces: mesh.indices.length / 3, bounds: null as ReturnType<typeof boundsOf> | null };
  }
  const parts = [];
  for (const run of runs) {
    const x = plan.originX + run.x0 * plan.voxel;
    const z = plan.originZ + run.z * plan.voxel;
    const length = (run.x1 - run.x0 + 1) * plan.voxel;
    const shaftTop = Math.max(run.bottom + 0.35, run.target - FLARE_RISE_FT);
    const shaft = wasm.Manifold.cube([length, Math.max(0.05, shaftTop - run.bottom), plan.voxel], false).translate([x, run.bottom, z]);
    parts.push(shaft);
    const rise = run.target - shaftTop;
    if (rise > 0.05) {
      const flare = wasm.Manifold.cube([length + FLARE_FT * 2, rise, plan.voxel + FLARE_FT * 2], false).translate([x - FLARE_FT, shaftTop, z - FLARE_FT]);
      parts.push(flare);
    }
  }
  let extension: InstanceType<typeof wasm.Manifold> | null = null;
  for (let index = 0; index < parts.length; index += 40) {
    const batch = parts.slice(index, index + 40);
    const merged = batch.length === 1 ? batch[0] : wasm.Manifold.union(batch);
    if (batch.length > 1) for (const item of batch) item.delete();
    if (!extension) {
      extension = merged;
      continue;
    }
    const next = extension.add(merged);
    extension.delete();
    merged.delete();
    extension = next;
    if (extension.status() !== "NoError") break;
  }
  if (!extension || extension.status() !== "NoError") {
    const status = extension ? extension.status() : "empty";
    extension?.delete();
    base.delete();
    return { ok: false, status, walls, free, direct, nearest, skippedFar, already, openEdgeSkipped, faces: mesh.indices.length / 3 };
  }
  const united = base.add(extension);
  base.delete();
  extension.delete();
  const status = united.status();
  if (status !== "NoError" || united.isEmpty()) {
    united.delete();
    return { ok: false, status, walls, free, direct, nearest, skippedFar, already, openEdgeSkipped, faces: mesh.indices.length / 3 };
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
  const outIndices = Uint32Array.from(raw.triVerts);
  const bounds = boundsOf(positions);
  writeObj(path.join(OUT, `component-${label}.obj`), positions, outIndices);
  log(`Component ${label}: wrote ${outIndices.length / 3} faces`);
  return { ok: true, status, walls, free, direct, nearest, skippedFar, already, openEdgeSkipped, faces: outIndices.length / 3, bounds };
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

async function main() {
  mkdirSync(OUT, { recursive: true });
  for (const file of ["floor.obj", "components.json", "component-01.obj", "component-02.obj", "component-04.obj", "component-05.obj", "component-07.obj", "component-08.obj", "component-09.obj", "component-10.obj"]) {
    copyFileSync(path.join(S2, file), path.join(OUT, file));
  }
  for (const label of LABELS) copyFileSync(path.join(S2, `component-${label}.obj`), path.join(OUT, `component-${label}.obj`));
  const outline = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: number[][][] };
  const edges = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-open-edges.json"), "utf8")) as { id: string; points: [number, number][] }[];
  const boxes = LABELS.map((label) => {
    const catalog = JSON.parse(readFileSync(path.join(S2, "components.json"), "utf8")) as { components: { number: number; bounds: { minX: number; minZ: number; maxX: number; maxZ: number } }[] };
    const component = catalog.components.find((item) => String(item.number).padStart(2, "0") === label)!;
    return component.bounds;
  });
  const skin = loadSkin(
    Math.min(...boxes.map((box) => box.minX)) - 20,
    Math.min(...boxes.map((box) => box.minZ)) - 20,
    Math.max(...boxes.map((box) => box.maxX)) + 20,
    Math.max(...boxes.map((box) => box.maxZ)) + 20,
  );
  const results = [];
  for (const label of LABELS) results.push({ label, ...(await extendComponent(label, skin, outline.rings, edges)) });
  const catalog = JSON.parse(readFileSync(path.join(OUT, "components.json"), "utf8")) as { components: { number: number; faces: number; bounds: Record<string, number> }[]; chunkFile?: string };
  for (const result of results) {
    if (!result.ok || !result.bounds) continue;
    const component = catalog.components.find((item) => String(item.number).padStart(2, "0") === result.label);
    if (!component) continue;
    component.faces = result.faces;
    component.bounds = result.bounds;
  }
  const body = catalog as { chunkFile?: string; attachment?: unknown };
  body.chunkFile = "";
  body.attachment = { source: sourceName, components: [3, 6], file: "attachments.json", chunk: `not copied; ${sourceName} chunk does not include the extensions` };
  writeFileSync(path.join(OUT, "components.json"), `${JSON.stringify(catalog, null, 2)}\n`);
  const flagged = results.flatMap((result) => result.walls.filter((wall) => (wall as { over30: boolean }).over30).map((wall) => (wall as { id: string }).id));
  const report = {
    contract: "studio-block-skin-attachment-v1",
    status: "provisional",
    approved: false,
    variant: `${sourceName}-attach`,
    source: sourceName,
    option: "B",
    decision: 9,
    components: ["03", "06"],
    method: "Vertical rays from the wall footprint to the Primary Enclosure inner surface. Extension solids are unioned with manifold-3d. The voxel pipeline is not used. Skin geometry is not written into the meshes.",
    rules: {
      floorBoundaryFt: BOUNDARY_FT,
      noFloorOnOuterSide: true,
      skinPlanFt: SKIN_PLAN_FT,
      clearanceFt: CLEARANCE_FT,
      toleranceFt: 2,
      rayFt: RAY_FT,
      nearestSolidFt: NEAREST_FT,
      blendFt: [3, 6],
      flareFt: FLARE_FT,
      flareRiseFt: FLARE_RISE_FT,
      thicknessWalkFt: THICKNESS_FT,
      interior: "left free-standing",
      openEdge: "no new walls; only an existing footprint is extended",
    },
    results: results.map((result) => ({
      component: result.label,
      ok: result.ok,
      manifold: result.status,
      faces: result.faces,
      direct: result.direct,
      nearest: result.nearest,
      free: result.free.length,
      skippedFarFromSkin: result.skippedFar,
      alreadyAtSkin: result.already,
      openEdgeFacesLeftFree: result.openEdgeSkipped,
      walls: result.walls,
      freeColumns: result.free,
    })),
    flaggedOver30: flagged,
  };
  writeFileSync(path.join(OUT, "attachments.json"), `${JSON.stringify(report, null, 2)}\n`);
  for (const result of results) {
    console.log(`\n${result.label} ${result.ok ? "union ok" : "FAILED " + result.status}`);
    for (const wall of result.walls) {
      const item = wall as { id: string; heightBefore: { max: number }; heightAfter: { max: number }; extension: { max: number }; over30: boolean; cells: number };
      console.log(`${item.id}  cells ${item.cells}  before max ${item.heightBefore.max} ft  after max ${item.heightAfter.max} ft  extension max ${item.extension.max} ft${item.over30 ? "  OVER 30" : ""}`);
    }
  }
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
