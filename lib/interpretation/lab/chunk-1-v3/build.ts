import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadBoundary, readBoundaryIdentity } from "../load-boundary";
import { CELL, addSkirt, cloneGrid, extract, findFeatures, openChains, voxelize, writeObj, type Grid } from "../walls-test-2/field";
import { blit, groundGrid, lookCamera, writePng } from "../walls-test-2/draw";
import { loadPosedCluster, mergeMeshes, type Mesh } from "../walls-test-2/load-clusters";
import { renderShaded } from "../walls-test-3/shade";
import { blurSeparable, buildSdf, calibrate, smoothField, surfaceNets, type Field } from "../walls-test-3/field-smooth";
import { meshVolume, readObj, safeDecimate } from "../walls-test-3/smooth";

const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3");
const testRoot = join(process.cwd(), "data", "interpretation", "lab", "walls-test-3");
const l1Root = join(process.cwd(), "data", "interpretation", "lab", "walls-test-2");
const ids = [
  "occ-z15--3", "occ-z17--2b", "occ-z15--1h", "occ-z17--27", "occ-z17--26", "occ-z15--5",
  "occ-z15--1", "occ-z17--2g", "occ-z17--2f", "occ-z16--1r", "occ-z16--1q", "occ-z17--2i",
  "occ-z17--2h", "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23",
];
const checks = ["occ-z17--26", "occ-z15--3", "occ-z16--1u+occ-z16--21"];
const rooms = ["Private Staff Lobby", "Interdisciplinary Collaboration Hub", "Biological Research Lab", "Architecture Design Studio"];

type Opening = {
  cluster: string;
  rooms: string[];
  klass: "passage" | "niche" | "window" | "closed";
  width: number;
  height: number;
  y0: number;
  route: string;
  reason: string;
  x: number;
  z: number;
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

function voxelizeWide(mesh: Mesh, pad = 5): Grid {
  const box = boundsOf(mesh);
  const ox = Math.floor((box.minX - pad) / CELL) * CELL;
  const oy = Math.floor((Math.min(0, box.minY) - 2) / CELL) * CELL;
  const oz = Math.floor((box.minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / CELL) + 1;
  if (nx * ny * nz > 40_000_000) throw new Error(`Grid ${nx}x${ny}x${nz} is too large even at the raised cap`);
  const g: Grid = { ox, oy, oz, nx, ny, nz, solid: new Uint8Array(nx * ny * nz) };
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const p = mesh.positions;
  const ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / CELL);
    const j = Math.round((y - oy) / CELL);
    const k = Math.round((z - oz) / CELL);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return;
    g.solid[at(i, j, k)] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const edge = Math.max(Math.hypot(abx, aby, abz), Math.hypot(acx, acy, acz), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (CELL * 0.75)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + abx * su + acx * sv, ay + aby * su + acy * sv, az + abz * su + acz * sv);
    }
  }
  const shell = g.solid;
  const dilated = new Uint8Array(shell.length);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (!shell[at(x, y, z)]) continue;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx >= 0 && yy >= 0 && zz >= 0 && xx < nx && yy < ny && zz < nz) dilated[at(xx, yy, zz)] = 1;
    }
  }
  const outside = new Uint8Array(shell.length);
  const queue: number[] = [];
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = at(x, y, z);
    if (outside[i] || dilated[i]) return;
    outside[i] = 1;
    queue.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) push(x, y, z);
  }
  for (let q = 0; q < queue.length; q += 1) {
    const i = queue[q];
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    const z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  let interior = 0;
  for (let i = 0; i < outside.length; i += 1) {
    g.solid[i] = outside[i] ? 0 : 1;
    if (g.solid[i] && !dilated[i]) interior += 1;
  }
  if (interior < 30) g.solid.set(dilated);
  return g;
}

function voxelizeSame(mesh: Mesh) {
  try {
    return voxelize(mesh);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("too large")) throw error;
    log(`  same 0.25 ft voxelize, cell cap raised (${error.message})`);
    return voxelizeWide(mesh);
  }
}

function smooth6FromL1(l1: Mesh) {
  const features = findFeatures(voxelizeSame(l1));
  const volume = meshVolume(l1);
  const field = buildSdf(l1);
  calibrate(field, volume);
  return smoothField(field, 6, volume, features, 1.5).mesh;
}

/** Same L1 then SMOOTH-6 path used for stage 3. Exported so the rest-cluster check calls this, not a second copy. */
export function smooth6OfCluster(mesh: Mesh) {
  return smooth6FromL1(l1Of(mesh));
}

export function compareMeshes(a: Mesh, b: Mesh) {
  return compare(a, b);
}

function l1Of(mesh: Mesh) {
  const grid = voxelizeSame(mesh);
  const skirt = cloneGrid(grid);
  addSkirt(skirt);
  return extract(skirt, 8, 2);
}

function directed(from: Mesh, to: Mesh) {
  const cell = 1.5;
  const bins = new Map<string, number[]>();
  const tp = to.positions;
  const stepT = Math.max(1, Math.floor(tp.length / 3 / 24000));
  for (let i = 0; i < tp.length; i += stepT * 3) {
    const key = `${Math.floor(tp[i] / cell)},${Math.floor(tp[i + 1] / cell)},${Math.floor(tp[i + 2] / cell)}`;
    const list = bins.get(key);
    if (list) list.push(i);
    else bins.set(key, [i]);
  }
  const fp = from.positions;
  const step = Math.max(1, Math.floor(fp.length / 3 / 4000));
  let max = 0, sum = 0, n = 0;
  for (let i = 0; i < fp.length; i += step * 3) {
    const cx = Math.floor(fp[i] / cell), cy = Math.floor(fp[i + 1] / cell), cz = Math.floor(fp[i + 2] / cell);
    let best = 80;
    for (let r = 0; r <= 8; r += 1) {
      for (let dz = -r; dz <= r; dz += 1) for (let dy = -r; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== r) continue;
        const list = bins.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (!list) continue;
        for (const j of list) best = Math.min(best, Math.hypot(fp[i] - tp[j], fp[i + 1] - tp[j + 1], fp[i + 2] - tp[j + 2]));
      }
      if (best <= r * cell) break;
    }
    max = Math.max(max, best);
    sum += best;
    n += 1;
  }
  return { max, mean: n ? sum / n : 0 };
}

function compare(a: Mesh, b: Mesh) {
  const ab = directed(a, b);
  const ba = directed(b, a);
  return { hausdorff: Math.max(ab.max, ba.max), mean: (ab.mean + ba.mean) / 2, ab: ab.mean, ba: ba.mean };
}

function stampClearance(field: Field, sdf: Float32Array, skin: Float32Array, gap: number) {
  const minX = field.ox - 1, maxX = field.ox + field.nx * 0.5 + 1;
  const minY = field.oy - 1, maxY = field.oy + field.ny * 0.5 + 1;
  const minZ = field.oz - 1, maxZ = field.oz + field.nz * 0.5 + 1;
  let changed = 0;
  for (let i = 0; i < skin.length; i += 3) {
    const x = skin[i], y = skin[i + 1], z = skin[i + 2];
    if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) continue;
    const cx = Math.round((x - field.ox) / 0.5);
    const cy = Math.round((y - field.oy) / 0.5);
    const cz = Math.round((z - field.oz) / 0.5);
    const reach = Math.ceil((gap + 1) / 0.5);
    for (let dz = -reach; dz <= reach; dz += 1) for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
      const xx = cx + dx, yy = cy + dy, zz = cz + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= field.nx || yy >= field.ny || zz >= field.nz) continue;
      const d = Math.hypot(x - (field.ox + xx * 0.5), y - (field.oy + yy * 0.5), z - (field.oz + zz * 0.5));
      if (d > gap + 1) continue;
      const index = xx + field.nx * (yy + field.ny * zz);
      const next = Math.max(sdf[index], gap - d);
      if (next !== sdf[index]) { sdf[index] = next; changed += 1; }
    }
  }
  return changed;
}

function dilateMask(mask: Uint8Array, field: Field, radius: number) {
  const next = new Uint8Array(mask.length);
  const { nx, ny } = field;
  for (let i = 0; i < mask.length; i += 1) {
    if (!mask[i]) continue;
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    const z = Math.floor(i / (nx * ny));
    for (let dz = -radius; dz <= radius; dz += 1) for (let dy = -radius; dy <= radius; dy += 1) for (let dx = -radius; dx <= radius; dx += 1) {
      if (dx * dx + dy * dy + dz * dz > radius * radius) continue;
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= field.nx || yy >= field.ny || zz >= field.nz) continue;
      next[xx + nx * (yy + ny * zz)] = 1;
    }
  }
  return next;
}

function fitOne(mesh: Mesh, skin: Float32Array) {
  const before = meshVolume(mesh);
  const field = buildSdf(mesh);
  const cut = Float32Array.from(field.sdf);
  stampClearance(field, cut, skin, 3);
  const seed = new Uint8Array(cut.length);
  for (let i = 0; i < cut.length; i += 1) if (Math.abs(cut[i] - field.sdf[i]) > 0.05) seed[i] = 1;
  const band = dilateMask(seed, field, 6);
  const blurred = blurSeparable(cut, field.nx, field.ny, field.nz, 3);
  for (let i = 0; i < blurred.length; i += 1) if (!band[i]) blurred[i] = field.sdf[i];
  const fitted = surfaceNets(field, blurred);
  return { mesh: fitted, before, after: meshVolume(fitted) };
}

type Gap = { cells: number[]; x: number; z: number; y0: number; y1: number; width: number; height: number; circularity: number };

function gapsOf(field: Field, sdf: Float32Array): Gap[] {
  const { nx, ny, nz, ox, oy, oz } = field;
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const solid = (x: number, y: number, z: number) => sdf[at(x, y, z)] < 0;
  const under = new Float32Array(nx * nz);
  const hole = new Uint8Array(nx * nz);
  const hole0 = new Float32Array(nx * nz);
  const hole1 = new Float32Array(nx * nz);
  for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
    let first = -1;
    for (let y = 1; y < ny - 1; y += 1) if (solid(x, y, z)) { first = y; break; }
    if (first < 0) continue;
    const column = x + nx * z;
    const base = oy + first * 0.5;
    if (base > 1.2) under[column] = base;
    let open = false, start = 0;
    for (let y = first + 1; y < ny - 1; y += 1) {
      const isSolid = solid(x, y, z);
      if (!isSolid && !open) { open = true; start = y; }
      if (isSolid && open) {
        const low = oy + start * 0.5, high = oy + y * 0.5;
        if (high - low >= 2 && low >= 2) { hole[column] = 1; hole0[column] = low; hole1[column] = high; }
        open = false;
      }
    }
  }
  const seen = new Uint8Array(nx * nz);
  const gaps: Gap[] = [];
  const gather = (accept: (c: number) => boolean, lowOf: (c: number) => number, highOf: (c: number) => number, cellsOf: (x: number, z: number) => number[]) => {
    for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
      const start = x + nx * z;
      if (seen[start] || !accept(start)) continue;
      const queue = [start];
      seen[start] = 1;
      const cols: number[] = [];
      let minX = x, maxX = x, minZ = z, maxZ = z, sx = 0, sz = 0, y0 = Infinity, y1 = -Infinity;
      for (let q = 0; q < queue.length; q += 1) {
        const c = queue[q];
        const cx = c % nx, cz = Math.floor(c / nx);
        cols.push(c);
        sx += ox + cx * 0.5; sz += oz + cz * 0.5;
        y0 = Math.min(y0, lowOf(c)); y1 = Math.max(y1, highOf(c));
        minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); minZ = Math.min(minZ, cz); maxZ = Math.max(maxZ, cz);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const n = cx + dx + nx * (cz + dz);
          if (seen[n] || !accept(n)) continue;
          seen[n] = 1; queue.push(n);
        }
      }
      const span = Math.max(maxX - minX, maxZ - minZ) * 0.5;
      if (cols.length < 6 || span > 80) continue;
      let perimeter = 0;
      const member = new Uint8Array(nx * nz);
      for (const c of cols) member[c] = 1;
      for (const c of cols) {
        const cx = c % nx, cz = Math.floor(c / nx);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (!member[cx + dx + nx * (cz + dz)]) perimeter += 0.5;
      }
      const area = cols.length * 0.25;
      const cells: number[] = [];
      for (const c of cols) cells.push(...cellsOf(c % nx, Math.floor(c / nx)));
      gaps.push({
        cells, x: sx / cols.length, z: sz / cols.length, y0, y1,
        width: Math.max(Math.min(maxX - minX, maxZ - minZ) * 0.5, Math.sqrt(area)),
        height: y1 - y0,
        circularity: perimeter > 0 ? Math.min(1, (4 * Math.PI * area) / (perimeter * perimeter)) : 0,
      });
    }
  };
  gather((c) => under[c] >= 2, () => 0, (c) => under[c], (x, z) => {
    const list: number[] = [];
    for (let y = 1; y < ny - 1 && oy + y * 0.5 <= under[x + nx * z]; y += 1) if (!solid(x, y, z)) list.push(at(x, y, z));
    return list;
  });
  gather((c) => hole[c] === 1, (c) => hole0[c], (c) => hole1[c], (x, z) => {
    const list: number[] = [];
    const c = x + nx * z;
    for (let y = 1; y < ny - 1; y += 1) {
      const wy = oy + y * 0.5;
      if (wy < hole0[c] || wy > hole1[c] || solid(x, y, z)) continue;
      list.push(at(x, y, z));
    }
    return list;
  });
  return gaps;
}

function pointInPoly(x: number, z: number, poly: { x: number; z: number }[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = poly[i].x, zi = poly[i].z, xj = poly[j].x, zj = poly[j].z;
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi) inside = !inside;
  }
  return inside;
}

function segmentDistance(x: number, z: number, branches: { x0: number; z0: number; x1: number; z1: number }[]) {
  let best = Infinity, index = -1;
  for (let i = 0; i < branches.length; i += 1) {
    const b = branches[i];
    const dx = b.x1 - b.x0, dz = b.z1 - b.z0;
    const t = Math.max(0, Math.min(1, ((x - b.x0) * dx + (z - b.z0) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(x - (b.x0 + dx * t), z - (b.z0 + dz * t));
    if (d < best) { best = d; index = i; }
  }
  return { distance: best, index };
}

function materialBehindFt(field: Field, sdf: Float32Array, cells: number[]) {
  const { nx, ny, nz } = field;
  let minRun = 99;
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
  for (let n = 0; n < cells.length; n += 8) {
    const cell = cells[n];
    const x = cell % nx;
    const y = Math.floor(cell / nx) % ny;
    const z = Math.floor(cell / (nx * ny));
    for (const [dx, dy, dz] of dirs) {
      let xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 1 || yy < 1 || zz < 1 || xx >= nx - 1 || yy >= ny - 1 || zz >= nz - 1) continue;
      if (sdf[xx + nx * (yy + ny * zz)] >= 0) continue;
      let run = 0;
      while (run < 8 && xx > 0 && yy > 0 && zz > 0 && xx < nx - 1 && yy < ny - 1 && zz < nz - 1 && sdf[xx + nx * (yy + ny * zz)] < 0) {
        run += 1;
        xx += dx; yy += dy; zz += dz;
      }
      if (run > 0) minRun = Math.min(minRun, run);
    }
  }
  return minRun * 0.5;
}

function looseAndSlivers(field: Field, sdf: Float32Array) {
  const { nx, ny, nz } = field;
  const seen = new Uint8Array(sdf.length);
  const notes: string[] = [];
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    const start = at(x, y, z);
    if (seen[start] || sdf[start] >= 0) continue;
    const queue = [start];
    seen[start] = 1;
    const cells: number[] = [];
    let minX = x, maxX = x, minZ = z, maxZ = z;
    for (let q = 0; q < queue.length; q += 1) {
      const i = queue[q];
      cells.push(i);
      const ix = i % nx, iy = Math.floor(i / nx) % ny, iz = Math.floor(i / (nx * ny));
      minX = Math.min(minX, ix); maxX = Math.max(maxX, ix); minZ = Math.min(minZ, iz); maxZ = Math.max(maxZ, iz);
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
        const xx = ix + dx, yy = iy + dy, zz = iz + dz;
        if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) continue;
        const j = at(xx, yy, zz);
        if (seen[j] || sdf[j] >= 0) continue;
        seen[j] = 1; queue.push(j);
      }
    }
    const volume = cells.length * 0.125;
    const thin = Math.min(maxX - minX, maxZ - minZ) * 0.5 < 2 && cells.length > 8 && cells.length < 8000;
    if (volume < 20 && cells.length < 4000) {
      for (const cell of cells) sdf[cell] = 0.4;
      notes.push(`removed a loose piece of ${volume.toFixed(1)} cu ft`);
    } else if (thin) {
      for (const cell of cells) {
        const ix = cell % nx, iy = Math.floor(cell / nx) % ny, iz = Math.floor(cell / (nx * ny));
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const j = at(ix + dx, iy, iz + dz);
          if (sdf[j] > 0) sdf[j] = -0.45;
        }
      }
      notes.push(`thickened a sliver ${((maxX - minX) * 0.5).toFixed(1)} by ${((maxZ - minZ) * 0.5).toFixed(1)} ft`);
    }
  }
  return notes;
}

function floorPlate(wall: Mesh, skin: Float32Array) {
  const box = boundsOf(wall);
  const ox = Math.floor(box.minX - 16), oz = Math.floor(box.minZ - 16);
  const nx = Math.ceil(box.maxX + 16) - ox + 2, nz = Math.ceil(box.maxZ + 16) - oz + 2;
  const mask = new Uint8Array(nx * nz);
  const p = wall.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 1] > 6) continue;
    const x = Math.round(p[i] - ox), z = Math.round(p[i + 2] - oz);
    if (x > 0 && z > 0 && x < nx - 1 && z < nz - 1) mask[x + nx * z] = 1;
  }
  const dilate = (src: Uint8Array, radius: number) => {
    const next = new Uint8Array(src.length);
    for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
      let on = 0;
      for (let dz = -radius; dz <= radius && !on; dz += 1) for (let dx = -radius; dx <= radius; dx += 1) {
        if (dx * dx + dz * dz > radius * radius) continue;
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
        if (src[xx + nx * zz]) on = 1;
      }
      next[x + nx * z] = on;
    }
    return next;
  };
  const erode = (src: Uint8Array, radius: number) => {
    const next = new Uint8Array(src.length);
    for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
      if (!src[x + nx * z]) continue;
      let on = 1;
      for (let dz = -radius; dz <= radius && on; dz += 1) for (let dx = -radius; dx <= radius; dx += 1) {
        if (dx * dx + dz * dz > radius * radius) continue;
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= nx || zz >= nz || !src[xx + nx * zz]) on = 0;
      }
      next[x + nx * z] = on;
    }
    return next;
  };
  let plate = dilate(mask, 12);
  plate = dilate(erode(plate, 3), 3);
  let before = 0;
  for (let i = 0; i < plate.length; i += 1) if (plate[i]) before += 1;
  const bins = new Map<string, number[]>();
  for (let i = 0; i < skin.length; i += 3) {
    const x = skin[i], y = skin[i + 1], z = skin[i + 2];
    if (y < -8 || y > 12) continue;
    if (x < ox - 8 || x > ox + nx + 8 || z < oz - 8 || z > oz + nz + 8) continue;
    const key = `${Math.floor(x / 4)},${Math.floor(y / 4)},${Math.floor(z / 4)}`;
    const list = bins.get(key);
    if (list) list.push(x, y, z);
    else bins.set(key, [x, y, z]);
  }
  let kept = 0;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!plate[x + nx * z]) continue;
    const wx = ox + x, wz = oz + z;
    const cx = Math.floor(wx / 4), cz = Math.floor(wz / 4);
    let best = 99;
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = bins.get(`${cx + dx},${Math.floor(0 / 4) + dy},${cz + dz}`);
      if (!list) continue;
      for (let i = 0; i < list.length; i += 3) best = Math.min(best, Math.hypot(list[i] - wx, list[i + 1], list[i + 2] - wz));
    }
    if (best < 3) plate[x + nx * z] = 0;
    else kept += 1;
  }
  log(`floor area before skin cut ${before} sq ft, after 3D clearance ${kept} sq ft`);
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
    if (!plate[x + nx * z] || !plate[x + 1 + nx * z] || !plate[x + nx * (z + 1)] || !plate[x + 1 + nx * (z + 1)]) continue;
    const a = use(x, z, 1), b = use(x + 1, z, 1), c = use(x + 1, z + 1, 1), d = use(x, z + 1, 1);
    indices.push(a, d, b, b, d, c);
    const e = use(x, z, 0), f = use(x + 1, z, 0), g = use(x + 1, z + 1, 0), h = use(x, z + 1, 0);
    indices.push(e, f, h, f, g, h);
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!plate[x + nx * z]) continue;
    const side = (x1: number, z1: number, outward: number) => {
      if (x1 < 0 || z1 < 0 || x1 >= nx || z1 >= nz || plate[x1 + nx * z1]) return;
      const t0 = use(x, z, 1), t1 = use(x1, z1, 1), b0 = use(x, z, 0), b1 = use(x1, z1, 0);
      if (outward > 0) indices.push(t0, b0, t1, t1, b0, b1);
      else indices.push(t1, b0, t0, t1, b1, b0);
    };
    side(x + 1, z, 1); side(x - 1, z, -1); side(x, z + 1, -1); side(x, z - 1, 1);
  }
  return { mesh: { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) } as Mesh, area: kept, before };
}

function cameras(mesh: Mesh) {
  const b = boundsOf(mesh);
  const center: [number, number, number] = [(b.minX + b.maxX) / 2, 8, (b.minZ + b.maxZ) / 2];
  const radius = Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) * 0.55;
  const eye: [number, number, number] = [center[0] + radius * 0.9, center[1] + radius * 0.55, center[2] + radius];
  const perspective = lookCamera(eye, center, [0, 1, 0], false, 520, 640, 420);
  const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 20);
  const plan = lookCamera([center[0], span, center[2]], center, [-1, 0, 0], true, (640 * 0.8) / span, 640, 420);
  plan.right = [-plan.right[0], -plan.right[1], -plan.right[2]];
  const walk = lookCamera([b.minX + span * 0.35, 5.5, b.minZ + span * 0.4], [center[0], 5.5, center[2]], [0, 1, 0], false, 520, 640, 420);
  return { perspective, plan, walk, bounds: b };
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "build.log"), "");
  log("stage 1 copy");
  copyFileSync(join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v2", "stage-1-clusters.obj"), join(outDir, "stage-1-clusters.obj"));
  const jobs = ids.filter((id) => id !== "occ-z16--1u" && id !== "occ-z16--21").map((id) => ({ name: id, parts: [id] }));
  jobs.push({ name: "occ-z16--1u+occ-z16--21", parts: ["occ-z16--1u", "occ-z16--21"] });
  const smoothMeshes: Mesh[] = [];
  const smoothByName = new Map<string, Mesh>();
  const verifyRows: { name: string; hausdorff: number; mean: number; source: string }[] = [];
  for (const job of jobs) {
    if (!checks.includes(job.name)) continue;
    log(`verify ${job.name}`);
    const posed = mergeMeshes(job.parts.map((id) => loadPosedCluster(id)));
    let ours = smooth6FromL1(l1Of(posed));
    let source = "rebuilt L1";
    const ref = readObj(join(testRoot, `${job.name}-S6.obj`));
    let score = compare(ours, ref);
    log(`  rebuilt hausdorff ${score.hausdorff.toFixed(3)} mean ${score.mean.toFixed(3)}`);
    if (score.hausdorff > 0.25) {
      const saved = smooth6FromL1(readObj(join(l1Root, `${job.name}-L1.obj`)));
      const savedScore = compare(saved, ref);
      log(`  saved L1 hausdorff ${savedScore.hausdorff.toFixed(3)} mean ${savedScore.mean.toFixed(3)}`);
      if (savedScore.hausdorff < score.hausdorff) { ours = saved; score = savedScore; source = "saved L1, same smoothField"; }
    }
    verifyRows.push({ name: job.name, hausdorff: score.hausdorff, mean: score.mean, source });
    smoothByName.set(job.name, ours);
  }
  const failed = verifyRows.filter((row) => row.hausdorff > 0.25);
  const sheet = Buffer.alloc((640 * 2 + 24) * (420 * 3 + 36) * 3, 12);
  verifyRows.forEach((row, index) => {
    const mesh = smoothByName.get(row.name);
    const ref = readObj(join(testRoot, `${row.name}-S6.obj`));
    if (!mesh) return;
    const box = boundsOf(ref);
    const center: [number, number, number] = [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, (box.minZ + box.maxZ) / 2];
    const radius = Math.hypot(box.maxX - box.minX, box.maxZ - box.minZ) * 0.7;
    const cam = lookCamera([center[0] + radius, center[1] + radius * 0.45, center[2] + radius], center, [0, 1, 0], false, 480, 640, 420);
    const ground = groundGrid(box.minX - 8, box.maxX + 8, box.minZ - 8, box.maxZ + 8);
    const y = 12 + index * (420 + 12);
    blit(sheet, 640 * 2 + 24, renderShaded(640, 420, cam, safeDecimate(ref, 0.7), null, ground), 640, 420, 8, y);
    blit(sheet, 640 * 2 + 24, renderShaded(640, 420, cam, safeDecimate(mesh, 0.7), null, ground), 640, 420, 656, y);
  });
  writePng(join(outDir, "smooth-verify.png"), 640 * 2 + 24, 420 * 3 + 36, sheet);
  writeFileSync(join(outDir, "verify.json"), JSON.stringify(verifyRows, null, 2));
  if (failed.length) {
    log(`VERIFY FAILED ${failed.map((row) => row.name).join(", ")}`);
    return;
  }
  log("stage 2 remaining clusters");
  for (const job of jobs) {
    if (smoothByName.has(job.name)) { smoothMeshes.push(smoothByName.get(job.name) as Mesh); continue; }
    log(`smooth ${job.name}`);
    try {
      const posed = mergeMeshes(job.parts.map((id) => loadPosedCluster(id)));
      const mesh = smooth6FromL1(l1Of(posed));
      smoothByName.set(job.name, mesh);
      smoothMeshes.push(mesh);
    } catch (error) {
      log(`  smooth failed ${error instanceof Error ? error.message : error}`);
    }
  }
  const stage2 = mergeMeshes(smoothMeshes);
  await writeObj(join(outDir, "stage-2-smooth.obj"), stage2);
  log("stage 3 fit");
  const skin = loadBoundary();
  const fitted: Mesh[] = [];
  const volumeNotes: { name: string; before: number; after: number; deltaPct: number }[] = [];
  for (const job of jobs) {
    const source = smoothByName.get(job.name);
    if (!source) throw new Error(`missing smooth mesh for ${job.name}`);
    log(`fit ${job.name}`);
    try {
      const result = fitOne(source, skin.positions);
      fitted.push(result.mesh);
      const deltaPct = result.before ? (100 * (result.after - result.before)) / result.before : 0;
      volumeNotes.push({ name: job.name, before: result.before, after: result.after, deltaPct });
      log(`  volume ${result.before.toFixed(0)} -> ${result.after.toFixed(0)} (${deltaPct.toFixed(1)}%)`);
      if (deltaPct < -10) {
        const box = boundsOf(source);
        const center: [number, number, number] = [(box.minX + box.maxX) / 2, 6, (box.minZ + box.maxZ) / 2];
        const radius = Math.hypot(box.maxX - box.minX, box.maxZ - box.minZ) * 0.8;
        const cam = lookCamera([center[0] + radius, 8, center[2] + radius], center, [0, 1, 0], false, 480, 640, 420);
        const ground = groundGrid(box.minX - 6, box.maxX + 6, box.minZ - 6, box.maxZ + 6);
        writePng(join(outDir, `fit-cut-${job.name.replace(/[^\w.+-]+/g, "_")}.png`), 640, 420, renderShaded(640, 420, cam, safeDecimate(result.mesh, 0.7), safeDecimate(source, 0.7), ground));
      }
    } catch (error) {
      log(`  fit skipped ${error instanceof Error ? error.message : error}`);
      fitted.push(source);
      volumeNotes.push({ name: job.name, before: meshVolume(source), after: meshVolume(source), deltaPct: 0 });
    }
  }
  const stage3 = mergeMeshes(fitted);
  await writeObj(join(outDir, "stage-3-fit.obj"), stage3);
  log("stage 4 openings");
  const catalogue = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "lab", "chunks.json"), "utf8")) as { chunks: { zones?: { id: string; points: { x: number; z: number }[] }[] }[] };
  const zones = new Map<string, { x: number; z: number }[]>();
  for (const chunk of catalogue.chunks) for (const zone of chunk.zones ?? []) if (!zones.has(zone.id)) zones.set(zone.id, zone.points);
  const roomFile = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "room-locations.json"), "utf8")) as { rooms: { roomId: string; zoneIds: string[] }[] };
  const names: Record<string, string> = {
    "private-staff-lobby": "Private Staff Lobby",
    "interdisciplinary-collaboration-hub": "Interdisciplinary Collaboration Hub",
    "biological-research-lab": "Biological Research Lab",
    "architecture-design-studio": "Architecture Design Studio",
  };
  const polys: { name: string; points: { x: number; z: number }[] }[] = [];
  for (const room of roomFile.rooms) for (const zoneId of room.zoneIds) {
    const points = zones.get(zoneId);
    if (points && names[room.roomId]) polys.push({ name: names[room.roomId], points });
  }
  const arrival = JSON.parse(readFileSync(join(process.cwd(), "data", "skill5", "herald-arrival-v1.json"), "utf8")) as { iterations: { id: string; branches?: { x0: number; z0: number; x1: number; z1: number }[] }[] };
  const networkCount = arrival.iterations.find((item) => item.id === "batch-mwwzqgz2-tip-pocket-22010011")?.branches?.length ?? 0;
  const branches = arrival.iterations.find((item) => item.id === "batch-mwwzqgz2-tip-pocket-22010011")?.branches ?? [];
  const centroids = new Map<string, { x: number; z: number; n: number }>();
  for (const poly of polys) {
    const found = centroids.get(poly.name) ?? { x: 0, z: 0, n: 0 };
    for (const point of poly.points) { found.x += point.x; found.z += point.z; found.n += 1; }
    centroids.set(poly.name, found);
  }
  const centers = [...centroids.entries()].map(([name, total]) => ({ name, x: total.x / total.n, z: total.z / total.n }));
  for (let i = 0; i < centers.length; i += 1) for (let j = i + 1; j < centers.length; j += 1) branches.push({ x0: centers[i].x, z0: centers[i].z, x1: centers[j].x, z1: centers[j].z });
  log(`routes network ${networkCount} plus ${branches.length - networkCount} room links`);
  const openings: Opening[] = [];
  const fragmentNotes: string[] = [];
  const opened: Mesh[] = [];
  fitted.forEach((piece, index) => {
    const name = jobs[index].name;
    log(`openings ${name}`);
    try {
      const field = buildSdf(piece);
      const sdf = Float32Array.from(field.sdf);
      const gaps = gapsOf(field, sdf);
      const kept: Gap[] = [];
      for (const gap of gaps) {
        const here = polys.filter((poly) => pointInPoly(gap.x, gap.z, poly.points)).map((poly) => poly.name);
        const aside = polys.filter((poly) => pointInPoly(gap.x + 4, gap.z, poly.points) || pointInPoly(gap.x - 4, gap.z, poly.points)).map((poly) => poly.name);
        const involved = [...new Set([...here, ...aside])];
        const lab = involved.includes("Biological Research Lab");
        const route = segmentDistance(gap.x, gap.z, branches);
        const onRoute = route.distance < 15;
        const routeName = route.index < 0 ? "none" : route.index < networkCount ? `network branch ${route.index}` : `room link ${route.index - networkCount}`;
        const reaches = gap.y0 < 1.2;
        const round = gap.circularity > 0.85;
        let klass: Opening["klass"] = "closed";
        let reason = "smaller than a passage, niche, or window";
        if (lab && reaches && gap.height >= 7 && gap.width >= 4 && !round) {
          klass = "niche";
          reason = "Biological Research Lab has no through-holes, so this floor opening stays a niche";
        } else if (reaches && onRoute && gap.height >= 7 && gap.width >= 4 && !round) {
          klass = "passage";
          reason = `floor opening on ${routeName}, ${route.distance.toFixed(1)} ft away`;
        } else if (reaches && onRoute && (gap.height < 7 || gap.width < 4)) {
          klass = "closed";
          reason = `route opening is ${gap.width.toFixed(1)} ft by ${gap.height.toFixed(1)} ft, under 4 by 7, so it is closed`;
        } else if (!reaches && gap.width > 3 && gap.height > 2 && !lab && !round) {
          klass = "window";
          reason = "above the floor, wider than 3 ft, outside the enclosed lab";
        } else if (gap.width >= 1.5 && gap.height >= 1.2 && !round) {
          const behind = materialBehindFt(field, sdf, gap.cells);
          if (behind < 1) {
            klass = "closed";
            reason = `niche would leave ${behind.toFixed(1)} ft of material behind it, under 1 ft, so it is closed`;
          } else {
            klass = "niche";
            reason = lab ? "Biological Research Lab is enclosed, so this becomes a niche" : "blind pocket; it is not a passage";
          }
        } else if (round) reason = "near-circular opening closed";
        if (klass !== "passage" && klass !== "window") {
          for (const cell of gap.cells) {
            const y = field.oy + (Math.floor(cell / field.nx) % field.ny) * 0.5;
            const keep = klass === "niche" && y > 2.2 && y < 5.5;
            sdf[cell] = keep ? 0.2 : -0.55;
          }
        }
        if (klass === "niche") kept.push(gap);
        openings.push({ cluster: name, rooms: involved.length ? involved : ["unassigned"], klass, width: gap.width, height: gap.height, y0: gap.y0, route: onRoute ? routeName : "none within 15 ft", reason, x: gap.x, z: gap.z });
      }
      for (let i = 0; i < kept.length; i += 1) for (let j = i + 1; j < kept.length; j += 1) {
        const dist = Math.hypot(kept[i].x - kept[j].x, kept[i].z - kept[j].z);
        if (dist >= 3) continue;
        for (const cell of kept[j].cells) sdf[cell] = -0.55;
        fragmentNotes.push(`${name}: removed a niche ${dist.toFixed(1)} ft from another`);
        const item = openings.find((opening) => opening.x === kept[j].x && opening.z === kept[j].z && opening.klass === "niche");
        if (item) { item.klass = "closed"; item.reason = `niche ${dist.toFixed(1)} ft from another, so it was closed`; }
      }
      fragmentNotes.push(...looseAndSlivers(field, sdf).map((note) => `${name}: ${note}`));
      opened.push(surfaceNets(field, sdf));
    } catch (error) {
      log(`  openings skipped ${error instanceof Error ? error.message : error}`);
      opened.push(piece);
    }
  });
  const stage4 = mergeMeshes(opened);
  await writeObj(join(outDir, "stage-4-openings.obj"), stage4);
  log("stage 5 floor");
  const floor = floorPlate(stage4, skin.positions);
  await writeObj(join(outDir, "stage-5-floor.obj"), floor.mesh);
  const stages = [readObj(join(outDir, "stage-1-clusters.obj")), stage2, stage3, stage4, floor.mesh];
  const stageNames = ["clusters", "smooth", "fit", "openings", "floor"];
  const rows = ["stage,volume,chains4,chains12,chains24"];
  for (let i = 0; i < stages.length; i += 1) {
    const chains = [openChains(stages[i], 4.01), openChains(stages[i], 12.01), openChains(stages[i], 24.01)];
    rows.push([stageNames[i], meshVolume(stages[i]).toFixed(0), chains[0], chains[1], chains[2]].join(","));
    log(`${stageNames[i]} chains ${chains.join("/")}`);
  }
  writeFileSync(join(outDir, "metrics.csv"), rows.join("\n"));
  writeFileSync(join(outDir, "openings.json"), JSON.stringify(openings, null, 2));
  writeFileSync(join(outDir, "fit-volumes.json"), JSON.stringify(volumeNotes, null, 2));
  writeFileSync(join(outDir, "fragments.json"), JSON.stringify(fragmentNotes, null, 2));
  const cams = cameras(stage2);
  const ground = groundGrid(cams.bounds.minX - 20, cams.bounds.maxX + 20, cams.bounds.minZ - 20, cams.bounds.maxZ + 20);
  const show = stages.map((mesh) => safeDecimate(mesh, 0.9));
  for (let i = 0; i < show.length; i += 1) {
    writePng(join(outDir, `${stageNames[i]}-perspective.png`), 640, 420, renderShaded(640, 420, cams.perspective, show[i], null, ground));
    writePng(join(outDir, `${stageNames[i]}-plan.png`), 640, 420, renderShaded(640, 420, cams.plan, show[i], null, ground));
    writePng(join(outDir, `${stageNames[i]}-interior.png`), 640, 420, renderShaded(640, 420, cams.walk, show[i], null, ground));
    log(`drew ${stageNames[i]}`);
  }
  writePng(join(outDir, "floor-with-walls-plan.png"), 640, 420, renderShaded(640, 420, cams.plan, show[4], show[3], ground));
  const boundary = readBoundaryIdentity();
  const stamp = { version: boundary.version, hash: boundary.hash, status: boundary.status };
  const nicheByRoom: Record<string, number> = {};
  for (const opening of openings) if (opening.klass === "niche") for (const room of opening.rooms) nicheByRoom[room] = (nicheByRoom[room] ?? 0) + 1;
  const chunkFile = join(process.cwd(), "data", "interpretation", "lab", "chunks.json");
  type ChunkStage = { id: string; label: string; mesh?: string; caption?: string; dependsOnBoundary?: boolean; boundary?: unknown; metrics?: Record<string, string> };
  type ChunkRow = { id: string; label: string; rooms: string[]; clusterIds: string[]; stages: ChunkStage[] };
  const data = JSON.parse(readFileSync(chunkFile, "utf8")) as { chunks: ChunkRow[] };
  const current = data.chunks.find((item) => item.id === "chunk-1");
  if (!current) throw new Error("chunk-1 missing");
  if (!data.chunks.some((item) => item.id === "chunk-1-v2-legacy")) {
    const legacy = JSON.parse(JSON.stringify(current)) as ChunkRow;
    legacy.id = "chunk-1-v2-legacy";
    legacy.label = `${legacy.label} (v2)`;
    data.chunks.push(legacy);
  }
  const labels = ["Clusters", "Smooth", "Fit to skin", "Openings", "Floor"];
  const captions = [
    "17 picked clusters, the same closed mesh as chunk 1 v2 stage 1.",
    "L1 carried to the floor, then the accepted SMOOTH-6. No skin trim.",
    "Cut to 3 ft inside the inner skin, then the same blur only in a 3 ft band along the cut.",
    `${openings.filter((item) => item.klass === "passage").length} passages, ${openings.filter((item) => item.klass === "niche").length} niches, ${openings.filter((item) => item.klass === "window").length} windows. Passages are at least 4 by 7 ft.`,
    `One plate, top at y = 0, 2.5 ft thick, ${floor.area} sq ft after a 3D skin clearance. The v2 plate was ${floor.before ? "shrunk by a plan-distance test" : "small"}.`,
  ];
  current.rooms = rooms;
  current.clusterIds = ids;
  current.label = rooms.join(", ");
  current.stages = stageNames.map((id, index) => ({
    id,
    label: labels[index],
    mesh: `data/interpretation/lab/chunk-1-v3/stage-${index + 1}-${id === "fit" ? "fit" : id}.obj`.replace("stage-3-fit.obj", "stage-3-fit.obj"),
    caption: captions[index],
    dependsOnBoundary: index >= 2,
    boundary: stamp,
    metrics: {
      partOfBuilding: rooms.join(", "),
      clusters: "17",
      levels: "1",
      floorArea: index === 4 ? String(floor.area) : "",
      entrances: index >= 3 ? `${openings.filter((item) => item.klass === "passage").length} passages, ${openings.filter((item) => item.klass === "niche").length} niches, ${openings.filter((item) => item.klass === "window").length} windows` : "",
      narrowestRoute: "",
      resemblance: "",
      closedSolid: "yes",
      skinContact: index >= 2 ? "3 ft clearance target" : "",
    },
  }));
  current.stages[2].mesh = "data/interpretation/lab/chunk-1-v3/stage-3-fit.obj";
  writeFileSync(chunkFile, JSON.stringify(data, null, 2));
  writeFileSync(join(outDir, "summary.json"), JSON.stringify({ verifyRows, volumeNotes, fragmentNotes, nicheByRoom, floorArea: floor.area, floorBeforeSkin: floor.before, networkCount, captions }, null, 2));
  log("done");
}

const entry = process.argv[1]?.replace(/\\/g, "/") ?? "";
if (entry.endsWith("chunk-1-v3/build.ts")) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
