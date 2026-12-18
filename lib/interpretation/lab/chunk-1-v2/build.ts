import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { loadBoundary, readBoundaryIdentity } from "../load-boundary";
import { addSkirt, cloneGrid, extract, findFeatures, openChains, voxelize, writeObj } from "../walls-test-2/field";
import { groundGrid, lookCamera, writePng } from "../walls-test-2/draw";
import { loadPosedCluster, mergeMeshes, type Mesh } from "../walls-test-2/load-clusters";
import { renderShaded } from "../walls-test-3/shade";
import { buildSdf, calibrate, extractEdited, smoothField, solidify, type Field } from "../walls-test-3/field-smooth";
import { bumpCount, meshVolume, readObj, reliefRms, safeDecimate } from "../walls-test-3/smooth";

const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v2");
const ids = [
  "occ-z15--3", "occ-z17--2b", "occ-z15--1h", "occ-z17--27", "occ-z17--26", "occ-z15--5",
  "occ-z15--1", "occ-z17--2g", "occ-z17--2f", "occ-z16--1r", "occ-z16--1q", "occ-z17--2i",
  "occ-z17--2h", "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23",
];
const partials: Record<string, string> = {
  "occ-z15--1": "north",
  "occ-z16--1q": "east",
  "occ-z17--2h": "west",
  "occ-z16--22": "west",
  "occ-z16--23": "west",
};
let floorAreaFt = 0;
const rooms = [
  "Private Staff Lobby",
  "Interdisciplinary Collaboration Hub",
  "Biological Research Lab",
  "Architecture Design Studio",
];

type Opening = {
  cluster: string;
  x: number;
  z: number;
  width: number;
  height: number;
  y0: number;
  circularity: number;
  rooms: string[];
  route: string;
  klass: "passage" | "niche" | "window" | "closed";
  reason: string;
};

function log(message: string) {
  const line = `${message}\n`;
  process.stdout.write(line);
  appendFileSync(join(outDir, "build.log"), line);
}

function boundsOf(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function keepTriangles(mesh: Mesh, keep: (x: number, z: number) => boolean): Mesh {
  const p = mesh.positions;
  const ix = mesh.indices;
  const map = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  const use = (v: number) => {
    const found = map.get(v);
    if (found !== undefined) return found;
    const n = positions.length / 3;
    map.set(v, n);
    positions.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);
    return n;
  };
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const x = (p[a * 3] + p[b * 3] + p[c * 3]) / 3;
    const z = (p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3;
    if (!keep(x, z)) continue;
    indices.push(use(a), use(b), use(c));
  }
  if (indices.length < 30) return mesh;
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function axisOf(mesh: Mesh) {
  const p = mesh.positions;
  let cx = 0, cz = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) { cx += p[i]; cz += p[i + 2]; n += 1; }
  cx /= n; cz /= n;
  let xx = 0, xz = 0, zz = 0;
  for (let i = 0; i < p.length; i += 300) {
    const dx = p[i] - cx, dz = p[i + 2] - cz;
    xx += dx * dx; xz += dx * dz; zz += dz * dz;
  }
  const ang = 0.5 * Math.atan2(2 * xz, xx - zz);
  return { cx, cz, ax: Math.cos(ang), az: Math.sin(ang) };
}

async function redSitePoints() {
  const file = join(process.cwd(), "data", "interpretation", "lab", "pick-sheet", "user-picks-overlay.png");
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const points: { x: number; z: number }[] = [];
  for (let y = 0; y < info.height; y += 1) for (let x = 0; x < info.width; x += 1) {
    const o = (y * info.width + x) * info.channels;
    const r = data[o], g = data[o + 1], b = data[o + 2];
    if (r < 150 || r < g * 1.5 || r < b * 1.5) continue;
    const du = x - 438.62;
    const dv = y - 242.63;
    points.push({ x: 112.36 + dv * 0.8136, z: -242.58 + du * 0.8136 });
  }
  return points;
}

function decideTrim(id: string, mesh: Mesh, red: { x: number; z: number }[]) {
  const side = partials[id];
  if (!side) return { mesh, note: "whole" };
  const box = boundsOf(mesh);
  const near = red.filter((point) => point.x > box.minX - 12 && point.x < box.maxX + 12 && point.z > box.minZ - 12 && point.z < box.maxZ + 12);
  const axis = axisOf(mesh);
  const proj = near.map((point) => (point.x - axis.cx) * axis.ax + (point.z - axis.cz) * axis.az);
  const named = side === "north" ? (box.maxZ + box.minZ) / 2 : side === "east" ? (box.maxX + box.minX) / 2 : (box.maxX + box.minX) / 2;
  const redOnNamedSide = side === "north"
    ? near.filter((point) => point.z > named).length
    : side === "east"
      ? near.filter((point) => point.x > named).length
      : near.filter((point) => point.x < named).length;
  const span = Math.hypot(box.maxX - box.minX, box.maxZ - box.minZ);
  const redSpan = proj.length ? Math.max(...proj) - Math.min(...proj) : 0;
  const reliable = near.length >= 25 && redOnNamedSide > near.length * 0.6 && redSpan < span * 0.72 && redSpan > 4;
  if (!reliable) {
    return { mesh, note: `kept whole (${near.length} red px within 12 ft, named-side share ${near.length ? (redOnNamedSide / near.length).toFixed(2) : "0"}, red span ${redSpan.toFixed(1)} ft)` };
  }
  const limit = (side === "west" ? Math.max(...near.map((point) => point.x)) : side === "east" ? Math.min(...near.map((point) => point.x)) : Math.min(...near.map((point) => point.z)));
  const cut = side === "west" ? limit + 6 : side === "east" ? limit - 6 : limit - 6;
  const trimmed = keepTriangles(mesh, (x, z) => side === "west" ? x < cut : side === "east" ? x > cut : z > cut);
  if (trimmed === mesh) return { mesh, note: "kept whole (trim removed too much)" };
  return { mesh: trimmed, note: `trimmed to the ${side} stroke plus 6 ft` };
}

function tube(a: [number, number, number], b: [number, number, number], radius: number): Mesh {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  const ux = dx / len, uy = dy / len, uz = dz / len;
  const px = Math.abs(ux) < 0.9 ? 1 : 0;
  const py = Math.abs(ux) < 0.9 ? 0 : 1;
  let rx = uy * 0 - uz * py, ry = uz * px - ux * 0, rz = ux * py - uy * px;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  const qx = uy * rz - uz * ry, qy = uz * rx - ux * rz, qz = ux * ry - uy * rx;
  const sides = 8;
  const rings = 6;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= rings; i += 1) {
    const t = i / rings;
    const x = a[0] + dx * t, y = a[1] + dy * t, z = a[2] + dz * t;
    for (let s = 0; s < sides; s += 1) {
      const ang = (s / sides) * Math.PI * 2;
      positions.push(x + (rx * Math.cos(ang) + qx * Math.sin(ang)) * radius, y + (ry * Math.cos(ang) + qy * Math.sin(ang)) * radius, z + (rz * Math.cos(ang) + qz * Math.sin(ang)) * radius);
    }
  }
  const cap = (ring: number, inward: number) => {
    const c = positions.length / 3;
    positions.push(a[0] + dx * (ring / rings), a[1] + dy * (ring / rings), a[2] + dz * (ring / rings));
    for (let s = 0; s < sides; s += 1) {
      const v0 = ring * sides + s;
      const v1 = ring * sides + ((s + 1) % sides);
      if (inward > 0) indices.push(c, v0, v1);
      else indices.push(c, v1, v0);
    }
  };
  for (let i = 0; i < rings; i += 1) for (let s = 0; s < sides; s += 1) {
    const a0 = i * sides + s;
    const b0 = i * sides + ((s + 1) % sides);
    const a1 = (i + 1) * sides + s;
    const b1 = (i + 1) * sides + ((s + 1) % sides);
    indices.push(a0, b0, a1, b0, b1, a1);
  }
  cap(0, -1);
  cap(rings, 1);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function closest(a: Mesh, b: Mesh) {
  const stepA = Math.max(1, Math.floor(a.positions.length / 3 / 800));
  const stepB = Math.max(1, Math.floor(b.positions.length / 3 / 800));
  let best = Infinity;
  let pa: [number, number, number] = [0, 0, 0];
  let pb: [number, number, number] = [0, 0, 0];
  const bins = new Map<string, number[]>();
  const cell = 4;
  for (let i = 0; i < b.positions.length; i += stepB * 3) {
    const key = `${Math.floor(b.positions[i] / cell)},${Math.floor(b.positions[i + 2] / cell)}`;
    const list = bins.get(key);
    if (list) list.push(i);
    else bins.set(key, [i]);
  }
  for (let i = 0; i < a.positions.length; i += stepA * 3) {
    const cx = Math.floor(a.positions[i] / cell), cz = Math.floor(a.positions[i + 2] / cell);
    for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = bins.get(`${cx + dx},${cz + dz}`);
      if (!list) continue;
      for (const j of list) {
        const d = Math.hypot(a.positions[i] - b.positions[j], a.positions[i + 1] - b.positions[j + 1], a.positions[i + 2] - b.positions[j + 2]);
        if (d < best) {
          best = d;
          pa = [a.positions[i], a.positions[i + 1], a.positions[i + 2]];
          pb = [b.positions[j], b.positions[j + 1], b.positions[j + 2]];
        }
      }
    }
  }
  return { distance: best, pa, pb };
}

function shareWithin(source: Mesh, target: Mesh, limit: number) {
  const bins = new Map<string, number[]>();
  const cell = limit;
  const tp = target.positions;
  const stepT = Math.max(1, Math.floor(tp.length / 3 / 12000));
  for (let i = 0; i < tp.length; i += stepT * 3) {
    const key = `${Math.floor(tp[i] / cell)},${Math.floor(tp[i + 1] / cell)},${Math.floor(tp[i + 2] / cell)}`;
    const list = bins.get(key);
    if (list) list.push(i);
    else bins.set(key, [i]);
  }
  const sp = source.positions;
  const step = Math.max(1, Math.floor(sp.length / 3 / 4000));
  let hit = 0, n = 0;
  for (let i = 0; i < sp.length; i += step * 3) {
    n += 1;
    const cx = Math.floor(sp[i] / cell), cy = Math.floor(sp[i + 1] / cell), cz = Math.floor(sp[i + 2] / cell);
    let near = false;
    for (let dz = -1; dz <= 1 && !near; dz += 1) for (let dy = -1; dy <= 1 && !near; dy += 1) for (let dx = -1; dx <= 1 && !near; dx += 1) {
      const list = bins.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const j of list) {
        if (Math.hypot(sp[i] - tp[j], sp[i + 1] - tp[j + 1], sp[i + 2] - tp[j + 2]) <= limit) { near = true; break; }
      }
    }
    if (near) hit += 1;
  }
  return n ? hit / n : 0;
}

function clearanceTo(mesh: Mesh, skin: Float32Array) {
  const bins = new Map<string, number[]>();
  const cell = 8;
  const box = boundsOf(mesh);
  for (let i = 0; i < skin.length; i += 3) {
    const x = skin[i], y = skin[i + 1], z = skin[i + 2];
    if (x < box.minX - 20 || x > box.maxX + 20 || z < box.minZ - 20 || z > box.maxZ + 20 || y < -5 || y > box.maxY + 20) continue;
    const key = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    const list = bins.get(key);
    if (list) list.push(x, y, z);
    else bins.set(key, [x, y, z]);
  }
  let min = Infinity;
  const p = mesh.positions;
  const step = Math.max(1, Math.floor(p.length / 3 / 2500));
  for (let v = 0; v < p.length; v += step * 3) {
    const cx = Math.floor(p[v] / cell), cy = Math.floor(p[v + 1] / cell), cz = Math.floor(p[v + 2] / cell);
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = bins.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (let i = 0; i < list.length; i += 3) min = Math.min(min, Math.hypot(list[i] - p[v], list[i + 1] - p[v + 1], list[i + 2] - p[v + 2]));
    }
  }
  return Number.isFinite(min) ? min : 0;
}

function stampSkinClearance(field: Field, sdf: Float32Array, skin: Float32Array) {
  const minX = field.ox - 4, maxX = field.ox + field.nx * 0.5 + 4;
  const minY = field.oy - 4, maxY = field.oy + field.ny * 0.5 + 4;
  const minZ = field.oz - 4, maxZ = field.oz + field.nz * 0.5 + 4;
  let pushed = 0;
  for (let i = 0; i < skin.length; i += 3) {
    const x = skin[i], y = skin[i + 1], z = skin[i + 2];
    if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) continue;
    const cx = Math.round((x - field.ox) / 0.5);
    const cy = Math.round((y - field.oy) / 0.5);
    const cz = Math.round((z - field.oz) / 0.5);
    for (let dz = -8; dz <= 8; dz += 1) for (let dy = -8; dy <= 8; dy += 1) for (let dx = -8; dx <= 8; dx += 1) {
      if (dx * dx + dy * dy + dz * dz > 80) continue;
      const xx = cx + dx, yy = cy + dy, zz = cz + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= field.nx || yy >= field.ny || zz >= field.nz) continue;
      const d = Math.hypot(x - (field.ox + xx * 0.5), y - (field.oy + yy * 0.5), z - (field.oz + zz * 0.5));
      if (d >= 5) continue;
      const index = xx + field.nx * (yy + field.ny * zz);
      const next = Math.max(sdf[index], 3.6 - d);
      if (next !== sdf[index]) { sdf[index] = next; pushed += 1; }
    }
  }
  return pushed;
}

function skinDistance(field: Field, skin: Float32Array) {
  const bins = new Map<string, number[]>();
  const cell = 4;
  const minX = field.ox - 6, maxX = field.ox + field.nx * 0.5 + 6;
  const minY = field.oy - 6, maxY = field.oy + field.ny * 0.5 + 6;
  const minZ = field.oz - 6, maxZ = field.oz + field.nz * 0.5 + 6;
  for (let i = 0; i < skin.length; i += 6) {
    const x = skin[i], y = skin[i + 1], z = skin[i + 2];
    if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) continue;
    const key = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    const list = bins.get(key);
    if (list) list.push(x, y, z);
    else bins.set(key, [x, y, z]);
  }
  const dist = new Float32Array(field.sdf.length);
  dist.fill(99);
  for (let z = 0; z < field.nz; z += 1) for (let y = 0; y < field.ny; y += 1) for (let x = 0; x < field.nx; x += 1) {
    const index = x + field.nx * (y + field.ny * z);
    if (Math.abs(field.sdf[index]) > 3) continue;
    const wx = field.ox + x * 0.5, wy = field.oy + y * 0.5, wz = field.oz + z * 0.5;
    const cx = Math.floor(wx / cell), cy = Math.floor(wy / cell), cz = Math.floor(wz / cell);
    let best = 99;
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = bins.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (let i = 0; i < list.length; i += 3) best = Math.min(best, Math.hypot(list[i] - wx, list[i + 1] - wy, list[i + 2] - wz));
    }
    dist[index] = best;
  }
  return dist;
}

function pointInPoly(x: number, z: number, poly: { x: number; z: number }[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = poly[i].x, zi = poly[i].z, xj = poly[j].x, zj = poly[j].z;
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi) inside = !inside;
  }
  return inside;
}

function roomAt(x: number, z: number, polys: { name: string; points: { x: number; z: number }[] }[]) {
  const names: string[] = [];
  for (const poly of polys) if (pointInPoly(x, z, poly.points)) names.push(poly.name);
  return names;
}

function segmentDistance(x: number, z: number, branches: { x0: number; z0: number; x1: number; z1: number }[]) {
  let best = Infinity;
  let which = -1;
  for (let i = 0; i < branches.length; i += 1) {
    const branch = branches[i];
    const dx = branch.x1 - branch.x0, dz = branch.z1 - branch.z0;
    const len = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - branch.x0) * dx + (z - branch.z0) * dz) / len));
    const d = Math.hypot(x - (branch.x0 + dx * t), z - (branch.z0 + dz * t));
    if (d < best) { best = d; which = i; }
  }
  return { distance: best, index: which };
}

function nearestCluster(x: number, z: number, samples: { id: string; x: number; z: number }[]) {
  let best = samples[0]?.id ?? "";
  let d = Infinity;
  for (const sample of samples) {
    const dist = Math.hypot(sample.x - x, sample.z - z);
    if (dist < d) { d = dist; best = sample.id; }
  }
  return best;
}

type Component = { cells: number[]; y0: number; y1: number; width: number; circularity: number; x: number; z: number };

function componentsOf(field: Field, sdf: Float32Array) {
  const { nx, ny, nz, ox, oy, oz } = field;
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const solidAt = (x: number, y: number, z: number) => sdf[at(x, y, z)] < 0;
  const under = new Float32Array(nx * nz);
  const hole = new Uint8Array(nx * nz);
  const hole0 = new Float32Array(nx * nz);
  const hole1 = new Float32Array(nx * nz);
  for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
    let first = -1;
    for (let y = 1; y < ny - 1; y += 1) if (solidAt(x, y, z)) { first = y; break; }
    if (first < 0) continue;
    const column = x + nx * z;
    const base = oy + first * 0.5;
    if (base > 1.5) under[column] = base;
    let inGap = false;
    let gapStart = 0;
    for (let y = first + 1; y < ny - 1; y += 1) {
      const isSolid = solidAt(x, y, z);
      if (!isSolid && !inGap) { inGap = true; gapStart = y; }
      if (isSolid && inGap) {
        const low = oy + gapStart * 0.5;
        const high = oy + y * 0.5;
        if (high - low >= 2 && low >= 2) { hole[column] = 1; hole0[column] = low; hole1[column] = high; }
        inGap = false;
      }
    }
  }
  const seen = new Uint8Array(nx * nz);
  const comps: Component[] = [];
  const gather = (
    accept: (column: number) => boolean,
    cellsOf: (x: number, z: number) => number[],
    lowOf: (column: number) => number,
    highOf: (column: number) => number,
  ) => {
    for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
      const start = x + nx * z;
      if (seen[start] || !accept(start)) continue;
      const queue = [start];
      seen[start] = 1;
      const columns: number[] = [];
      let minX = x, maxX = x, minZ = z, maxZ = z, sx = 0, sz = 0, y0 = Infinity, y1 = -Infinity;
      for (let q = 0; q < queue.length; q += 1) {
        const column = queue[q];
        const cx = column % nx;
        const cz = Math.floor(column / nx);
        columns.push(column);
        sx += ox + cx * 0.5;
        sz += oz + cz * 0.5;
        y0 = Math.min(y0, lowOf(column));
        y1 = Math.max(y1, highOf(column));
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cz < minZ) minZ = cz;
        if (cz > maxZ) maxZ = cz;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const next = cx + dx + nx * (cz + dz);
          if (seen[next] || !accept(next)) continue;
          seen[next] = 1;
          queue.push(next);
        }
      }
      const span = Math.max((maxX - minX) * 0.5, (maxZ - minZ) * 0.5);
      if (columns.length < 6 || span > 80) continue;
      let perimeter = 0;
      const member = new Uint8Array(nx * nz);
      for (const column of columns) member[column] = 1;
      for (const column of columns) {
        const cx = column % nx;
        const cz = Math.floor(column / nx);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          if (!member[cx + dx + nx * (cz + dz)]) perimeter += 0.5;
        }
      }
      const area = columns.length * 0.25;
      const cells: number[] = [];
      for (const column of columns) cells.push(...cellsOf(column % nx, Math.floor(column / nx)));
      comps.push({
        cells,
        y0,
        y1,
        width: Math.max((Math.min(maxX - minX, maxZ - minZ)) * 0.5, Math.sqrt(area)),
        circularity: perimeter > 0 ? Math.min(1, (4 * Math.PI * area) / (perimeter * perimeter)) : 0,
        x: sx / columns.length,
        z: sz / columns.length,
      });
    }
  };
  gather(
    (column) => under[column] >= 2,
    (x, z) => {
      const list: number[] = [];
      const top = under[x + nx * z];
      for (let y = 1; y < ny - 1; y += 1) {
        if (oy + y * 0.5 > top) break;
        if (!solidAt(x, y, z)) list.push(at(x, y, z));
      }
      return list;
    },
    () => 0,
    (column) => under[column],
  );
  gather(
    (column) => hole[column] === 1,
    (x, z) => {
      const list: number[] = [];
      const column = x + nx * z;
      for (let y = 1; y < ny - 1; y += 1) {
        const wy = oy + y * 0.5;
        if (wy < hole0[column] || wy > hole1[column]) continue;
        if (!solidAt(x, y, z)) list.push(at(x, y, z));
      }
      return list;
    },
    (column) => hole0[column],
    (column) => hole1[column],
  );
  return comps;
}

function floorPlate(wall: Mesh, skin: Float32Array): Mesh {
  const box = boundsOf(wall);
  const cell = 1;
  const ox = Math.floor(box.minX - 14);
  const oz = Math.floor(box.minZ - 14);
  const nx = Math.ceil(box.maxX + 14) - ox + 2;
  const nz = Math.ceil(box.maxZ + 14) - oz + 2;
  const mask = new Uint8Array(nx * nz);
  const p = wall.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 1] > 4) continue;
    const x = Math.round(p[i] - ox), z = Math.round(p[i + 2] - oz);
    if (x < 1 || z < 1 || x >= nx - 1 || z >= nz - 1) continue;
    mask[x + nx * z] = 1;
  }
  const dilate = (src: Uint8Array, radius: number) => {
    const next = new Uint8Array(src.length);
    for (let z = radius; z < nz - radius; z += 1) for (let x = radius; x < nx - radius; x += 1) {
      let on = 0;
      for (let dz = -radius; dz <= radius && !on; dz += 1) for (let dx = -radius; dx <= radius; dx += 1) {
        if (dx * dx + dz * dz > radius * radius) continue;
        if (src[(x + dx) + nx * (z + dz)]) { on = 1; break; }
      }
      next[x + nx * z] = on;
    }
    return next;
  };
  let plate = dilate(mask, 12);
  plate = dilate(plate, 0);
  const erode = (src: Uint8Array, radius: number) => {
    const next = new Uint8Array(src.length);
    for (let z = radius; z < nz - radius; z += 1) for (let x = radius; x < nx - radius; x += 1) {
      let on = 1;
      for (let dz = -radius; dz <= radius && on; dz += 1) for (let dx = -radius; dx <= radius; dx += 1) {
        if (dx * dx + dz * dz > radius * radius) continue;
        if (!src[(x + dx) + nx * (z + dz)]) { on = 0; break; }
      }
      next[x + nx * z] = on;
    }
    return next;
  };
  const smooth = dilate(erode(plate, 3), 3);
  const bins = new Map<string, number[]>();
  for (let i = 0; i < skin.length; i += 3) {
    const x = skin[i], z = skin[i + 2];
    if (x < ox - 8 || x > ox + nx + 8 || z < oz - 8 || z > oz + nz + 8) continue;
    const key = `${Math.floor(x / 4)},${Math.floor(z / 4)}`;
    const list = bins.get(key);
    if (list) list.push(x, z);
    else bins.set(key, [x, z]);
  }
  let kept = 0;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!smooth[x + nx * z]) continue;
    const wx = ox + x, wz = oz + z;
    const cx = Math.floor(wx / 4), cz = Math.floor(wz / 4);
    let best = 99;
    for (let dz = -2; dz <= 2; dz += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = bins.get(`${cx + dx},${cz + dz}`);
      if (!list) continue;
      for (let i = 0; i < list.length; i += 2) best = Math.min(best, Math.hypot(list[i] - wx, list[i + 1] - wz));
    }
    if (best < 4.8) smooth[x + nx * z] = 0;
    else kept += 1;
  }
  floorAreaFt = kept;
  log(`floor cells ${kept}`);
  const positions: number[] = [];
  const indices: number[] = [];
  const vid = new Int32Array(nx * nz * 2);
  vid.fill(-1);
  const use = (x: number, z: number, top: number) => {
    const slot = (x + nx * z) * 2 + top;
    if (vid[slot] >= 0) return vid[slot];
    const idv = positions.length / 3;
    vid[slot] = idv;
    positions.push(ox + x, top ? 0 : -2.5, oz + z);
    return idv;
  };
  for (let z = 0; z < nz - 1; z += 1) for (let x = 0; x < nx - 1; x += 1) {
    const on = smooth[x + nx * z];
    if (!on) continue;
    const a = use(x, z, 1), b = use(x + 1, z, 1), c = use(x + 1, z + 1, 1), d = use(x, z + 1, 1);
    indices.push(a, d, b, b, d, c);
    const e = use(x, z, 0), f = use(x + 1, z, 0), g = use(x + 1, z + 1, 0), h = use(x, z + 1, 0);
    indices.push(e, f, h, f, g, h);
    const side = (x0: number, z0: number, x1: number, z1: number) => {
      if (smooth[x1 + nx * z1]) return;
      const t0 = use(x0, z0, 1), t1 = use(x0 + (x1 - x0), z0 + (z1 - z0), 1);
      const b0 = use(x0, z0, 0), b1 = use(x0 + (x1 - x0), z0 + (z1 - z0), 0);
      indices.push(t0, b0, t1, t1, b0, b1);
    };
    if (x + 1 < nx) side(x + 1, z, x + 1, z);
    if (!smooth[(x + 1) + nx * z]) {
      const t0 = use(x + 1, z, 1), t1 = use(x + 1, z + 1, 1), b0 = use(x + 1, z, 0), b1 = use(x + 1, z + 1, 0);
      indices.push(t0, b0, t1, t1, b0, b1);
    }
    if (!smooth[(x - 1) + nx * z] || x === 0) {
      const t0 = use(x, z, 1), t1 = use(x, z + 1, 1), b0 = use(x, z, 0), b1 = use(x, z + 1, 0);
      indices.push(t1, b0, t0, t1, b1, b0);
    }
    if (!smooth[x + nx * (z + 1)]) {
      const t0 = use(x, z + 1, 1), t1 = use(x + 1, z + 1, 1), b0 = use(x, z + 1, 0), b1 = use(x + 1, z + 1, 0);
      indices.push(t1, b0, t0, t1, b1, b0);
    }
    if (!smooth[x + nx * (z - 1)] || z === 0) {
      const t0 = use(x, z, 1), t1 = use(x + 1, z, 1), b0 = use(x, z, 0), b1 = use(x + 1, z, 0);
      indices.push(t0, b0, t1, t1, b0, b1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function cameras(mesh: Mesh) {
  const b = boundsOf(mesh);
  const center: [number, number, number] = [(b.minX + b.maxX) / 2, Math.max(6, (b.minY + b.maxY) / 2), (b.minZ + b.maxZ) / 2];
  const radius = Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ) * 0.5;
  const dir = [0.72, 0.42, 0.86];
  const dl = Math.hypot(dir[0], dir[1], dir[2]);
  const eye: [number, number, number] = [center[0] + (dir[0] / dl) * radius * 2.6, center[1] + (dir[1] / dl) * radius * 1.4, center[2] + (dir[2] / dl) * radius * 2.6];
  const w = 640, h = 420;
  const perspective = lookCamera(eye, center, [0, 1, 0], false, w * 0.9, w, h);
  const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
  const plan = lookCamera([center[0], center[1] + span, center[2]], center, [-1, 0, 0], true, (w * 0.8) / Math.max(span, 1), w, h);
  plan.right = [-plan.right[0], -plan.right[1], -plan.right[2]];
  const walk = lookCamera([b.minX + span * 0.35, 5.5, b.minZ + span * 0.45], [center[0], 5.5, center[2]], [0, 1, 0], false, w * 0.85, w, h);
  return { perspective, plan, walk, bounds: b };
}

function cellsOf(mesh: Mesh) {
  const box = boundsOf(mesh);
  const nx = Math.ceil((box.maxX - box.minX + 24) / 0.5) + 2;
  const ny = Math.ceil((Math.max(box.maxY, 1) - Math.min(0, box.minY) + 14) / 0.5) + 2;
  const nz = Math.ceil((box.maxZ - box.minZ + 24) / 0.5) + 2;
  return nx * ny * nz;
}

function weldGroups(parts: Mesh[], pairs: [number, number][], label: string) {
  const items = parts.map((mesh, id) => ({ mesh, id }));
  const links = pairs.map(([a, b]) => [a, b] as [number, number]);
  let moved = true;
  while (moved) {
    moved = false;
    for (const [a, b] of links) {
      const ia = items.findIndex((item) => item.id === a);
      const ib = items.findIndex((item) => item.id === b);
      if (ia < 0 || ib < 0 || ia === ib) continue;
      const merged = mergeMeshes([items[ia].mesh, items[ib].mesh]);
      if (cellsOf(merged) > 20_000_000) continue;
      log(`${label}: welding ${a} with ${b}`);
      items[ia] = { mesh: solidify(merged), id: a };
      const dropped = items[ib].id;
      items.splice(ib, 1);
      for (const link of links) {
        if (link[0] === dropped) link[0] = a;
        if (link[1] === dropped) link[1] = a;
      }
      moved = true;
      break;
    }
  }
  const left = links.filter(([a, b]) => a !== b && items.some((item) => item.id === a) && items.some((item) => item.id === b));
  if (left.length) log(`${label}: ${left.length} touching pairs did not fit in one field`);
  return items.map((item) => item.mesh);
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  if (process.argv.includes("--floor-only")) {
    const boundary = readBoundaryIdentity();
    const skin = loadBoundary();
    const wall = readObj(join(outDir, "stage-4-openings.obj"));
    const stage5 = floorPlate(wall, skin.positions);
    writeObj(join(outDir, "stage-5-floor.obj"), stage5);
    const chains = [openChains(stage5, 4.01), openChains(stage5, 12.01), openChains(stage5, 24.01)];
    const clearance = clearanceTo(stage5, skin.positions);
    log(`refloor cells ${floorAreaFt} chains ${chains.join("/")} clearance ${clearance.toFixed(2)}`);
    const stage2 = readObj(join(outDir, "stage-2-grounded.obj"));
    const cams = cameras(stage2);
    const ground = groundGrid(cams.bounds.minX - 20, cams.bounds.maxX + 20, cams.bounds.minZ - 20, cams.bounds.maxZ + 20);
    const show = safeDecimate(stage5, 0.85);
    writePng(join(outDir, "floor-perspective.png"), 640, 420, renderShaded(640, 420, cams.perspective, show, null, ground));
    writePng(join(outDir, "floor-plan.png"), 640, 420, renderShaded(640, 420, cams.plan, show, null, ground));
    writePng(join(outDir, "floor-interior.png"), 640, 420, renderShaded(640, 420, cams.walk, show, null, ground));
    const chunkFile = join(process.cwd(), "data", "interpretation", "lab", "chunks.json");
    const data = JSON.parse(readFileSync(chunkFile, "utf8")) as {
      chunks: {
        id: string;
        stages: {
          id: string;
          metrics?: Record<string, string>;
          boundary?: { version: string; hash: string; status: string };
        }[];
      }[];
    };
    const floor = data.chunks.find((item) => item.id === "chunk-1")?.stages.find((stage) => stage.id === "floor");
    if (floor?.metrics) {
      floor.metrics.floorArea = String(floorAreaFt);
      floor.metrics.skinContact = `${clearance.toFixed(1)} ft clearance`;
      floor.metrics.closedSolid = chains.every((count) => count === 0) ? "yes" : "no";
      floor.boundary = { version: boundary.version, hash: boundary.hash, status: boundary.status };
    }
    writeFileSync(chunkFile, JSON.stringify(data, null, 2));
    return;
  }
  const boundary = readBoundaryIdentity();
  const skin = loadBoundary();
  log("red strokes");
  const red = await redSitePoints();
  log(`red ${red.length}`);
  const trimNotes: { id: string; note: string }[] = [];
  const originals: Mesh[] = [];
  const grounded: Mesh[] = [];
  const samples: { id: string; x: number; z: number }[] = [];
  const features: { x: number; y: number; z: number }[] = [];
  for (const id of ids) {
    log(`cluster ${id}`);
    const posed = loadPosedCluster(id);
    const decision = decideTrim(id, posed, red);
    trimNotes.push({ id, note: decision.note });
    log(`  ${decision.note}`);
    const box = boundsOf(decision.mesh);
    const closed = cellsOf(decision.mesh) > 20_000_000 ? decision.mesh : solidify(decision.mesh);
    originals.push(closed);
    const rough = Math.ceil((box.maxX - box.minX + 12) / 0.25) * Math.ceil((box.maxY - Math.min(0, box.minY) + 8) / 0.25) * Math.ceil((box.maxZ - box.minZ + 12) / 0.25);
    const scale = rough > 12_000_000 ? 2 : 1;
    if (scale > 1) log(`  0.5 ft grid; the 0.25 ft grid is ${rough} cells`);
    const work = scale === 1 ? decision.mesh : {
      positions: Float32Array.from(decision.mesh.positions, (value) => value / scale),
      indices: decision.mesh.indices,
    };
    const grid = voxelize(work);
    for (const feature of findFeatures(grid).slice(0, 4)) features.push({ x: feature.x * scale, y: feature.y * scale, z: feature.z * scale });
    const skirt = cloneGrid(grid);
    addSkirt(skirt);
    const l1 = extract(skirt, 6, 2);
    grounded.push(scale === 1 ? l1 : { positions: Float32Array.from(l1.positions, (value) => value * scale), indices: l1.indices });
    samples.push({ id, x: (box.minX + box.maxX) / 2, z: (box.minZ + box.maxZ) / 2 });
    log(`  grounded`);
  }
  const bridgeNotes: string[] = [];
  const touchPairs: [number, number][] = [];
  const carried = grounded.slice();
  for (let i = 0; i < grounded.length; i += 1) for (let j = i + 1; j < grounded.length; j += 1) {
    const pair = closest(grounded[i], grounded[j]);
    if (pair.distance > 4) continue;
    touchPairs.push([i, j]);
    if (pair.distance < 0.8) {
      bridgeNotes.push(`${ids[i]} touches ${ids[j]}, ${pair.distance.toFixed(2)} ft`);
      continue;
    }
    carried[i] = mergeMeshes([carried[i], tube(pair.pa, pair.pb, 1.6)]);
    bridgeNotes.push(`${ids[i]} to ${ids[j]}, ${pair.distance.toFixed(2)} ft`);
    log(`bridge ${bridgeNotes.at(-1)}`);
  }
  log("stage 1");
  const stage1pieces = weldGroups(originals, touchPairs, "clusters");
  const stage1 = mergeMeshes(stage1pieces);
  writeObj(join(outDir, "stage-1-clusters.obj"), stage1);
  log("stage 2");
  const stage2pieces = weldGroups(carried, touchPairs, "grounded");
  const stage2 = mergeMeshes(stage2pieces);
  writeObj(join(outDir, "stage-2-grounded.obj"), stage2);
  const volume2 = meshVolume(stage2);
  log(`stage 2 volume ${volume2.toFixed(0)} in ${stage2pieces.length} pieces`);
  log("stage 3");
  const stage3pieces = stage2pieces.map((piece, index) => {
    log(`stage 3 piece ${index + 1}/${stage2pieces.length}`);
    if (cellsOf(piece) > 20_000_000) return piece;
    const volume = meshVolume(piece);
    const field = buildSdf(piece);
    calibrate(field, volume);
    const smooth = smoothField(field, 6, volume * 0.9, features, 1.5);
    return extractEdited(smooth.mesh, (built, sdf) => {
      const pushed = stampSkinClearance(built, sdf, skin.positions);
      log(`  skin cells pushed ${pushed}`);
      for (const comp of componentsOf(built, sdf)) {
        if (comp.y1 < 3 && comp.width < 3 && comp.y1 - comp.y0 < 3) {
          for (const cell of comp.cells) sdf[cell] = -0.45;
        }
      }
    });
  });
  const stage3 = mergeMeshes(stage3pieces);
  writeObj(join(outDir, "stage-3-walls.obj"), stage3);
  log("stage 4");
  const catalogue = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "lab", "chunks.json"), "utf8")) as { chunks: { zones?: { id: string; points: { x: number; z: number }[] }[] }[] };
  const zonePolys = new Map<string, { x: number; z: number }[]>();
  for (const chunk of catalogue.chunks) for (const zone of chunk.zones ?? []) if (!zonePolys.has(zone.id)) zonePolys.set(zone.id, zone.points);
  const roomFile = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "room-locations.json"), "utf8")) as { rooms: { roomId: string; zoneIds: string[]; boundary: unknown }[] };
  const names: Record<string, string> = {
    "private-staff-lobby": "Private Staff Lobby",
    "interdisciplinary-collaboration-hub": "Interdisciplinary Collaboration Hub",
    "biological-research-lab": "Biological Research Lab",
    "architecture-design-studio": "Architecture Design Studio",
  };
  const polys: { name: string; points: { x: number; z: number }[] }[] = [];
  const studio = roomFile.rooms.find((room) => room.roomId === "architecture-design-studio");
  for (const room of roomFile.rooms) {
    if (!names[room.roomId]) continue;
    for (const zoneId of room.zoneIds) {
      const points = zonePolys.get(zoneId);
      if (points) polys.push({ name: names[room.roomId], points });
    }
  }
  const arrival = JSON.parse(readFileSync(join(process.cwd(), "data", "skill5", "herald-arrival-v1.json"), "utf8")) as { iterations: { id: string; branches?: { x0: number; z0: number; x1: number; z1: number }[] }[] };
  const network = arrival.iterations.find((item) => item.id === "batch-mwwzqgz2-tip-pocket-22010011");
  const branches = network?.branches ?? [];
  const totals = new Map<string, { x: number; z: number; n: number }>();
  for (const poly of polys) {
    const found = totals.get(poly.name) ?? { x: 0, z: 0, n: 0 };
    for (const point of poly.points) { found.x += point.x; found.z += point.z; found.n += 1; }
    totals.set(poly.name, found);
  }
  const centroids = new Map<string, { x: number; z: number }>();
  for (const [name, total] of totals) centroids.set(name, { x: total.x / total.n, z: total.z / total.n });
  const roomNames = [...centroids.keys()];
  for (let i = 0; i < roomNames.length; i += 1) for (let j = i + 1; j < roomNames.length; j += 1) {
    const a = centroids.get(roomNames[i]);
    const b = centroids.get(roomNames[j]);
    if (!a || !b) continue;
    branches.push({ x0: a.x, z0: a.z, x1: b.x, z1: b.z });
  }
  log(`routes ${branches.length}`);
  const openings: Opening[] = [];
  const stage4pieces = stage3pieces.map((piece, index) => {
    log(`stage 4 piece ${index + 1}/${stage3pieces.length}`);
    if (cellsOf(piece) > 20_000_000) return piece;
    return extractEdited(piece, (built, sdf) => {
    const comps = componentsOf(built, sdf);
    for (const comp of comps) {
      const height = comp.y1 - comp.y0;
      const here = roomAt(comp.x, comp.z, polys);
      const aside = roomAt(comp.x + 4, comp.z, polys).concat(roomAt(comp.x - 4, comp.z, polys));
      const involved = [...new Set([...here, ...aside])];
      const lab = involved.includes("Biological Research Lab");
      const route = segmentDistance(comp.x, comp.z, branches);
      const onRoute = route.distance < 15;
      const reaches = comp.y0 < 1.2;
      const round = comp.circularity > 0.85;
      let klass: Opening["klass"] = "closed";
      let reason = "does not meet passage, niche, or window tests";
      if (reaches && height >= 6.5 && comp.width >= 3.2 && onRoute) {
        klass = "passage";
        reason = `floor opening on network branch ${route.index}, ${route.distance.toFixed(1)} ft away`;
        if (comp.width < 4) reason += "; widened toward 4 ft";
      } else if (!reaches && comp.width > 3 && height > 2 && !lab && !round) {
        klass = "window";
        reason = "opening above the floor, wider than 3 ft, not in the enclosed lab";
      } else if (comp.width >= 1.5 && height >= 1.2) {
        klass = "niche";
        reason = lab
          ? "Biological Research Lab is enclosed: through-holes and windows become niches"
          : "kept as a blind pocket; it is not a passage";
        if (round) reason += "; round outline reshaped by the pocket back";
      } else if (round) reason = "near-circular opening closed";
      if (klass !== "passage" && klass !== "window") {
        let mouthX = comp.x, mouthZ = comp.z;
        const roomName = involved[0];
        const center = roomName ? centroids.get(roomName) : undefined;
        if (center) { mouthX = center.x; mouthZ = center.z; }
        for (const cell of comp.cells) {
          const ix = cell % built.nx;
          const iy = Math.floor(cell / built.nx) % built.ny;
          const iz = Math.floor(cell / (built.nx * built.ny));
          const wx = built.ox + ix * 0.5;
          const wy = built.oy + iy * 0.5;
          const wz = built.oz + iz * 0.5;
          const depth = Math.hypot(wx - mouthX, wz - mouthZ) - Math.hypot(comp.x - mouthX, comp.z - mouthZ) + comp.width * 0.5;
          const sill = height > 4 ? wy > 1.2 : wy > 2.4 && wy < 5.2;
          const keepPocket = klass === "niche" && sill && depth < 2.2 && depth > -0.2;
          sdf[cell] = keepPocket ? 0.2 : -0.55;
        }
      } else if (klass === "passage" && comp.width < 4) {
        for (const cell of comp.cells) sdf[cell] = Math.min(sdf[cell], 0.2);
      }
      openings.push({
        cluster: nearestCluster(comp.x, comp.z, samples),
        x: comp.x,
        z: comp.z,
        width: comp.width,
        height,
        y0: comp.y0,
        circularity: comp.circularity,
        rooms: involved.length ? involved : ["unassigned"],
        route: onRoute ? `branch ${route.index}` : "none within 15 ft",
        klass,
        reason,
      });
    }
    log(`  opening skin ${stampSkinClearance(built, sdf, skin.positions)}`);
    });
  });
  const stage4 = mergeMeshes(stage4pieces);
  writeObj(join(outDir, "stage-4-openings.obj"), stage4);
  log(`openings ${openings.length}`);
  log("stage 5");
  const stage5 = floorPlate(stage4, skin.positions);
  await writeObj(join(outDir, "stage-5-floor.obj"), stage5);
  const stages = [stage1, stage2, stage3, stage4, stage5];
  const namesStage = ["clusters", "grounded", "walls", "openings", "floor"];
  const noise2 = reliefRms(stage2, 6) || 1;
  const rows = ["stage,volume,volumeDeltaPct,meanNote,bumps,noise6pctOfStage2,featureShift,passages,niches,windows,closed,clearanceFt,chains4,chains12,chains24"];
  const metrics: Record<string, Record<string, string | number>> = {};
  for (let i = 0; i < stages.length; i += 1) {
    const mesh = stages[i];
    const volume = meshVolume(mesh);
    const clearance = clearanceTo(mesh, skin.positions);
    const chains = [openChains(mesh, 4.01), openChains(mesh, 12.01), openChains(mesh, 24.01)];
    const passages = openings.filter((item) => item.klass === "passage").length;
    const niches = openings.filter((item) => item.klass === "niche").length;
    const windows = openings.filter((item) => item.klass === "window").length;
    const narrow = openings.filter((item) => item.klass === "passage").reduce((min, item) => Math.min(min, item.width), Infinity);
    metrics[namesStage[i]] = {
      partOfBuilding: rooms.join(", "),
      clusters: "17",
      levels: "1",
      floorArea: i === 4 ? String(floorAreaFt) : "",
      entrances: i >= 3 ? `${passages} passages, ${niches} niches, ${windows} windows` : "",
      narrowestRoute: Number.isFinite(narrow) ? `${narrow.toFixed(1)} ft` : "",
      resemblance: `${shareWithin(stage1, mesh, 2).toFixed(2)} of the clusters within 2 ft; ${shareWithin(mesh, stage1, 2).toFixed(2)} of this stage within 2 ft`,
      closedSolid: chains.every((count) => count === 0) ? "yes" : "no",
      skinContact: `${clearance.toFixed(1)} ft clearance`,
      volume: Math.round(volume),
      bumps: bumpCount(mesh).toFixed(1),
      noise: ((100 * reliefRms(mesh, 6)) / noise2).toFixed(1),
    };
    rows.push([namesStage[i], volume.toFixed(0), volume2 ? ((100 * (volume - volume2)) / volume2).toFixed(1) : "", "", metrics[namesStage[i]].bumps, metrics[namesStage[i]].noise, "", i >= 3 ? passages : "", i >= 3 ? niches : "", i >= 3 ? windows : "", metrics[namesStage[i]].closedSolid, clearance.toFixed(2), chains[0], chains[1], chains[2]].join(","));
    log(`${namesStage[i]} chains ${chains.join("/")} clearance ${clearance.toFixed(2)}`);
  }
  writeFileSync(join(outDir, "metrics.csv"), rows.join("\n"));
  writeFileSync(join(outDir, "openings.json"), JSON.stringify(openings, null, 2));
  writeFileSync(join(outDir, "trim.json"), JSON.stringify({ trimNotes, bridgeNotes, studioBoundary: studio?.boundary ?? null, studioEnclosedInData: false }, null, 2));
  const cams = cameras(stage2);
  const ground = groundGrid(cams.bounds.minX - 20, cams.bounds.maxX + 20, cams.bounds.minZ - 20, cams.bounds.maxZ + 20);
  const show = stages.map((mesh) => safeDecimate(mesh, 0.85));
  for (let i = 0; i < show.length; i += 1) {
    writePng(join(outDir, `${namesStage[i]}-perspective.png`), 640, 420, renderShaded(640, 420, cams.perspective, show[i], null, ground));
    writePng(join(outDir, `${namesStage[i]}-plan.png`), 640, 420, renderShaded(640, 420, cams.plan, show[i], null, ground));
    writePng(join(outDir, `${namesStage[i]}-interior.png`), 640, 420, renderShaded(640, 420, cams.walk, show[i], null, ground));
    log(`drew ${namesStage[i]}`);
  }
  const niche = openings.find((item) => item.klass === "niche");
  if (niche) {
    const eye: [number, number, number] = [niche.x + 8, 5.5, niche.z + 6];
    const cam = lookCamera(eye, [niche.x, 4, niche.z], [0, 1, 0], false, 520, 640, 420);
    writePng(join(outDir, "niche-closeup.png"), 640, 420, renderShaded(640, 420, cam, show[3], null, ground));
  }
  const markerPositions: number[] = [];
  const markerIndices: number[] = [];
  for (const opening of openings) {
    if (opening.klass !== "passage" && opening.klass !== "niche") continue;
    const y = opening.klass === "passage" ? 1 : 3.5;
    const s = opening.klass === "passage" ? 1.4 : 0.8;
    const base = markerPositions.length / 3;
    markerPositions.push(opening.x - s, y, opening.z, opening.x + s, y, opening.z, opening.x, y, opening.z - s, opening.x, y, opening.z + s);
    markerIndices.push(base, base + 1, base + 2, base, base + 3, base + 1);
  }
  const markers: Mesh = { positions: Float32Array.from(markerPositions), indices: Uint32Array.from(markerIndices) };
  writePng(join(outDir, "openings-plan.png"), 640, 420, renderShaded(640, 420, cams.plan, show[3], markers.positions.length ? markers : null, ground));
  const stamp = { version: boundary.version, hash: boundary.hash, status: boundary.status };
  const chunkFile = join(process.cwd(), "data", "interpretation", "lab", "chunks.json");
  const data = JSON.parse(readFileSync(chunkFile, "utf8")) as {
    chunks: { id: string; label: string; rooms: string[]; clusterIds: string[]; stages: unknown[] }[];
  };
  const chunk = data.chunks.find((item) => item.id === "chunk-1");
  if (!chunk) throw new Error("chunk-1 missing");
  if (!data.chunks.some((item) => item.id === "chunk-1-legacy")) {
    const legacy = JSON.parse(JSON.stringify(chunk)) as (typeof data)["chunks"][number];
    legacy.id = "chunk-1-legacy";
    legacy.label = `${legacy.label} (legacy)`;
    data.chunks.push(legacy);
  }
  chunk.rooms = rooms;
  chunk.label = rooms.join(", ");
  chunk.clusterIds = ids;
  const captions = [
    "17 picked clusters, partials kept whole where the red stroke had no reliable end. Closed on a 0.5 ft field.",
    bridgeNotes.length ? `L1 skirts. Bridges: ${bridgeNotes.join("; ")}.` : "L1 skirts. No pair was between 0.8 and 4 ft, so no bridge was added.",
    "SMOOTH-6 on the grounded mass. Base notches under 3 ft filled. Surface held 3 ft off the inner skin where the field could see it.",
    `${openings.filter((item) => item.klass === "passage").length} passages, ${openings.filter((item) => item.klass === "niche").length} niches, ${openings.filter((item) => item.klass === "window").length} windows. Biological Research Lab keeps no windows or through-holes.`,
    "One ground plate, top at y = 0, 2.5 ft thick, 12 ft margin, 3 ft plan round, 3 ft inside the inner skin.",
  ];
  const stageIds = ["clusters", "grounded", "walls", "openings", "floor"] as const;
  const labels = ["Clusters", "Grounded", "Walls", "Openings", "Floor"];
  chunk.stages = stageIds.map((id, index) => ({
    id,
    label: labels[index],
    mesh: `data/interpretation/lab/chunk-1-v2/stage-${index + 1}-${id}.obj`,
    caption: captions[index],
    dependsOnBoundary: index >= 2,
    boundary: stamp,
    metrics: metrics[id],
  }));
  writeFileSync(chunkFile, JSON.stringify(data, null, 2));
  writeFileSync(join(outDir, "summary.json"), JSON.stringify({ trimNotes, bridgeNotes, openings, captions, stamp, studioEnclosedInData: false }, null, 2));
  log("chunks.json updated");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
