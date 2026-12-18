/**
 * Grid, distance, and mesh helpers for chunk 2.
 * Does not read or write chunk-1 files.
 */
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { mergeMeshes } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { meshVolume } from "../lib/interpretation/lab/walls-test-3/smooth";

export type { Mesh };
export { mergeMeshes, meshVolume };

export type GridSpec = {
  ox: number;
  oy: number;
  oz: number;
  nx: number;
  ny: number;
  nz: number;
  cell: number;
};

export type Box = {
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
};

const INF = 1e12;

export function bounds(mesh: Mesh): Box {
  const p = mesh.positions;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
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

export function boxGap(a: Box, b: Box) {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  const dz = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ);
  return Math.hypot(dx, dy, dz);
}

export function unionBox(boxes: Box[], pad: number): Box {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const box of boxes) {
    if (box.minX < minX) minX = box.minX;
    if (box.minY < minY) minY = box.minY;
    if (box.minZ < minZ) minZ = box.minZ;
    if (box.maxX > maxX) maxX = box.maxX;
    if (box.maxY > maxY) maxY = box.maxY;
    if (box.maxZ > maxZ) maxZ = box.maxZ;
  }
  return { minX: minX - pad, minY: minY - pad, minZ: minZ - pad, maxX: maxX + pad, maxY: maxY + pad, maxZ: maxZ + pad };
}

export function gridForBox(box: Box, cell: number): GridSpec {
  const ox = Math.floor(box.minX / cell) * cell;
  const oy = Math.floor(box.minY / cell) * cell;
  const oz = Math.floor(box.minZ / cell) * cell;
  const nx = Math.ceil((box.maxX - ox) / cell) + 1;
  const ny = Math.ceil((box.maxY - oy) / cell) + 1;
  const nz = Math.ceil((box.maxZ - oz) / cell) + 1;
  return { ox, oy, oz, nx, ny, nz, cell };
}

export function gridForMesh(mesh: Mesh, cell: number, pad: number) {
  return gridForBox(unionBox([bounds(mesh)], pad), cell);
}

export function signedVolume(mesh: Mesh) {
  const p = mesh.positions;
  let x = 0, y = 0, z = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) {
    x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1;
  }
  if (!n) return 0;
  const cx = x / n, cy = y / n, cz = z / n;
  const ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz;
    const bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz;
    const cxv = p[c] - cx, cyv = p[c + 1] - cy, czv = p[c + 2] - cz;
    v += ax * (by * czv - bz * cyv) - ay * (bx * czv - bz * cxv) + az * (bx * cyv - by * cxv);
  }
  return v / 6;
}

export function flip(mesh: Mesh): Mesh {
  const indices = new Uint32Array(mesh.indices);
  for (let i = 0; i < indices.length; i += 3) {
    const tmp = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = tmp;
  }
  return { positions: mesh.positions, indices };
}

export function componentsOf(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number) => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) {
      const next = parent[a];
      parent[a] = root;
      a = next;
    }
    return root;
  };
  const ix = mesh.indices;
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let i = 0; i < ix.length; i += 3) {
    unite(ix[i], ix[i + 1]);
    unite(ix[i], ix[i + 2]);
  }
  const groups = new Map<number, number[]>();
  const order: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    let list = groups.get(root);
    if (!list) {
      list = [];
      groups.set(root, list);
      order.push(root);
    }
    list.push(ix[i], ix[i + 1], ix[i + 2]);
  }
  return order.map((root) => {
    const faces = groups.get(root)!;
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let id = map.get(vertex);
      if (id === undefined) {
        id = positions.length / 3;
        map.set(vertex, id);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(id);
    }
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  });
}

export function windOutward(mesh: Mesh) {
  const parts = componentsOf(mesh);
  let flipped = 0;
  const wound = parts.map((part) => {
    if (signedVolume(part) >= 0) return part;
    flipped += 1;
    return flip(part);
  });
  return { mesh: mergeMeshes(wound), components: parts.length, flipped };
}

export function edgeCensus(mesh: Mesh) {
  const ix = mesh.indices;
  const map = new Map<string, number>();
  const add = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]);
    add(ix[i + 1], ix[i + 2]);
    add(ix[i + 2], ix[i]);
  }
  let open = 0;
  let nonManifold = 0;
  for (const count of map.values()) {
    if (count === 1) open += 1;
    else if (count > 2) nonManifold += 1;
  }
  return { open, nonManifold };
}

function edt1(f: Float64Array, out: Float64Array, v: Int32Array, z: Float64Array, n: number) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q += 1) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (k > 0 && s <= z[k]) {
      k -= 1;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1] < q) k += 1;
    const dx = q - v[k];
    out[q] = dx * dx + f[v[k]];
  }
}

/** Squared distance in cells. Seeds (nonzero) are distance 0. */
export function edt(seedZero: Uint8Array, nx: number, ny: number, nz: number) {
  const dist = new Float32Array(seedZero.length);
  for (let i = 0; i < seedZero.length; i += 1) dist[i] = seedZero[i] ? 0 : INF;
  const nMax = Math.max(nx, ny, nz);
  const f = new Float64Array(nMax);
  const out = new Float64Array(nMax);
  const v = new Int32Array(nMax);
  const z = new Float64Array(nMax + 1);
  for (let zz = 0; zz < nz; zz += 1) for (let y = 0; y < ny; y += 1) {
    const base = nx * (y + ny * zz);
    for (let x = 0; x < nx; x += 1) f[x] = dist[base + x];
    edt1(f, out, v, z, nx);
    for (let x = 0; x < nx; x += 1) dist[base + x] = out[x];
  }
  for (let zz = 0; zz < nz; zz += 1) for (let x = 0; x < nx; x += 1) {
    const step = nx;
    const base = x + nx * ny * zz;
    for (let y = 0; y < ny; y += 1) f[y] = dist[base + y * step];
    edt1(f, out, v, z, ny);
    for (let y = 0; y < ny; y += 1) dist[base + y * step] = out[y];
  }
  const stride = nx * ny;
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    const base = x + nx * y;
    for (let zz = 0; zz < nz; zz += 1) f[zz] = dist[base + zz * stride];
    edt1(f, out, v, z, nz);
    for (let zz = 0; zz < nz; zz += 1) dist[base + zz * stride] = out[zz];
  }
  return dist;
}

export function rasterShell(mesh: Mesh, spec: GridSpec) {
  const { ox, oy, oz, nx, ny, nz, cell } = spec;
  const shell = new Uint8Array(nx * ny * nz);
  const p = mesh.positions;
  const ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / cell);
    const j = Math.round((y - oy) / cell);
    const k = Math.round((z - oz) / cell);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    shell[i + nx * (j + ny * k)] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const edge = Math.max(
      Math.hypot(bx - ax, by - ay, bz - az),
      Math.hypot(cx - ax, cy - ay, cz - az),
      Math.hypot(cx - bx, cy - by, cz - bz),
    );
    const n = Math.max(1, Math.ceil(edge / (cell * 0.7)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + (bx - ax) * su + (cx - ax) * sv, ay + (by - ay) * su + (cy - ay) * sv, az + (bz - az) * su + (cz - az) * sv);
    }
  }
  return shell;
}

/** 6-connected seal, then outside flood. Same solid fill as the chunk-1 distance field, without a skirt. */
export function sealSolid(shell: Uint8Array, spec: GridSpec) {
  const { nx, ny, nz } = spec;
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const dilated = new Uint8Array(shell.length);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    if (!shell[at(x, y, z)]) continue;
    dilated[at(x, y, z)] = 1;
    dilated[at(x + 1, y, z)] = 1;
    dilated[at(x - 1, y, z)] = 1;
    dilated[at(x, y + 1, z)] = 1;
    dilated[at(x, y - 1, z)] = 1;
    dilated[at(x, y, z + 1)] = 1;
    dilated[at(x, y, z - 1)] = 1;
  }
  const outside = new Uint8Array(shell.length);
  const queue = new Int32Array(shell.length);
  let head = 0;
  let tail = 0;
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = at(x, y, z);
    if (outside[i] || dilated[i]) return;
    outside[i] = 1;
    queue[tail++] = i;
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) push(x, y, z);
  }
  while (head < tail) {
    const i = queue[head++];
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    const z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z);
    push(x, y + 1, z); push(x, y - 1, z);
    push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  let interior = 0;
  for (let i = 0; i < solid.length; i += 1) {
    solid[i] = outside[i] ? 0 : 1;
    if (solid[i] && !dilated[i]) interior += 1;
  }
  if (interior < 20) solid.set(dilated);
  return { solid, interior };
}

export function sdfFromSolid(solid: Uint8Array, spec: GridSpec) {
  const { nx, ny, nz, cell } = spec;
  const outside = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) outside[i] = solid[i] ? 0 : 1;
  const distIn = edt(outside, nx, ny, nz);
  const sdf = new Float32Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i]) sdf[i] = -Math.sqrt(Math.max(0, distIn[i])) * cell;
  const distOut = edt(solid, nx, ny, nz);
  for (let i = 0; i < solid.length; i += 1) if (!solid[i]) sdf[i] = Math.sqrt(Math.max(0, distOut[i])) * cell;
  return sdf;
}

function maskWithin(seed: Uint8Array, spec: GridSpec, radiusFt: number, keepInside: boolean) {
  const { nx, ny, nz, cell } = spec;
  const dist = edt(seed, nx, ny, nz);
  const limit = (radiusFt / cell) ** 2;
  const out = new Uint8Array(seed.length);
  for (let i = 0; i < seed.length; i += 1) out[i] = dist[i] <= limit ? 1 : 0;
  if (!keepInside) return out;
  return out;
}

export function dilate(solid: Uint8Array, spec: GridSpec, radiusFt: number) {
  return maskWithin(solid, spec, radiusFt, true);
}

export function erode(solid: Uint8Array, spec: GridSpec, radiusFt: number) {
  const outside = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) outside[i] = solid[i] ? 0 : 1;
  const { nx, ny, nz, cell } = spec;
  const dist = edt(outside, nx, ny, nz);
  const limit = (radiusFt / cell) ** 2;
  const out = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) out[i] = dist[i] >= limit ? 1 : 0;
  return out;
}

export function countSolid(solid: Uint8Array) {
  let n = 0;
  for (let i = 0; i < solid.length; i += 1) n += solid[i];
  return n;
}

/** Close, then open. A collapsed open falls back to the closed mask. */
export function morphCloseOpen(solid: Uint8Array, spec: GridSpec, closeFt: number, openFt: number) {
  let mask = erode(dilate(solid, spec, closeFt), spec, closeFt);
  const closed = countSolid(mask);
  const opened = dilate(erode(mask, spec, openFt), spec, openFt);
  const openCount = countSolid(opened);
  if (openCount < 100 || openCount < closed * 0.08) return { solid: mask, collapsed: true, closed, opened: openCount };
  return { solid: opened, collapsed: false, closed, opened: openCount };
}

function gaussianKernel(sigmaCells: number) {
  const radius = Math.max(1, Math.ceil(sigmaCells * 3));
  const kernel = new Float64Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const weight = Math.exp(-0.5 * (i / sigmaCells) ** 2);
    kernel[i + radius] = weight;
    sum += weight;
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
  return kernel;
}

export function blurGaussian(src: Float32Array, spec: GridSpec, sigmaFt: number) {
  const { nx, ny, nz, cell } = spec;
  const kernel = gaussianKernel(sigmaFt / cell);
  const radius = (kernel.length - 1) >> 1;
  const blurAxis = (input: Float32Array, axis: 0 | 1 | 2) => {
    const next = new Float32Array(input.length);
    const n = axis === 0 ? nx : axis === 1 ? ny : nz;
    const aN = axis === 0 ? ny : nx;
    const bN = axis === 2 ? ny : nz;
    const line = new Float64Array(n);
    for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
      for (let t = 0; t < n; t += 1) {
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        line[t] = input[x + nx * (y + ny * z)];
      }
      for (let t = 0; t < n; t += 1) {
        let acc = 0;
        let w = 0;
        const lo = Math.max(0, t - radius);
        const hi = Math.min(n - 1, t + radius);
        for (let k = lo; k <= hi; k += 1) {
          const weight = kernel[k - t + radius];
          acc += line[k] * weight;
          w += weight;
        }
        const x = axis === 0 ? t : a;
        const y = axis === 1 ? t : axis === 0 ? a : b;
        const z = axis === 2 ? t : b;
        next[x + nx * (y + ny * z)] = w > 0 ? acc / w : line[t];
      }
    }
    return next;
  };
  return blurAxis(blurAxis(blurAxis(src, 0), 1), 2);
}

/** Plan reach from long arms. 0 on an arm, rising to 8, then 9999 on the body. */
export function armColumns(solid: Uint8Array, spec: GridSpec) {
  const { nx, ny, nz, cell } = spec;
  const columns = new Uint8Array(nx * nz);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    for (let y = 0; y < ny; y += 1) if (solid[x + nx * (y + ny * z)]) {
      columns[x + nx * z] = 1;
      break;
    }
  }
  const outside = new Uint8Array(columns.length);
  for (let i = 0; i < columns.length; i += 1) outside[i] = columns[i] ? 0 : 1;
  const dist = new Float32Array(columns.length);
  for (let i = 0; i < outside.length; i += 1) dist[i] = outside[i] ? 0 : INF;
  const nMax = Math.max(nx, nz);
  const f = new Float64Array(nMax);
  const out = new Float64Array(nMax);
  const v = new Int32Array(nMax);
  const zpar = new Float64Array(nMax + 1);
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) f[x] = dist[x + nx * z];
    edt1(f, out, v, zpar, nx);
    for (let x = 0; x < nx; x += 1) dist[x + nx * z] = out[x];
  }
  for (let x = 0; x < nx; x += 1) {
    for (let z = 0; z < nz; z += 1) f[z] = dist[x + nx * z];
    edt1(f, out, v, zpar, nz);
    for (let z = 0; z < nz; z += 1) dist[x + nx * z] = out[z];
  }
  const radius = Math.round(5 / cell);
  const core = new Uint8Array(columns.length);
  const limit = radius * radius;
  for (let i = 0; i < columns.length; i += 1) if (columns[i] && dist[i] >= limit) core[i] = 1;
  const fromCore = new Int16Array(columns.length).fill(9999);
  const grow: number[] = [];
  for (let i = 0; i < core.length; i += 1) if (core[i]) {
    fromCore[i] = 0;
    grow.push(i);
  }
  for (let q = 0; q < grow.length; q += 1) {
    const i = grow[q];
    const x = i % nx;
    const z = Math.floor(i / nx);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      const j = xx + nx * zz;
      if (!columns[j] || fromCore[j] <= fromCore[i] + 1) continue;
      fromCore[j] = fromCore[i] + 1;
      grow.push(j);
    }
  }
  const farCells = Math.round(8 / cell);
  const arm = new Uint8Array(columns.length);
  let hasCore = false;
  for (let i = 0; i < core.length; i += 1) if (core[i]) hasCore = true;
  if (!hasCore) {
    let minX = nx, maxX = 0, minZ = nz, maxZ = 0, any = false;
    for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) if (columns[x + nx * z]) {
      any = true;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (any && Math.max(maxX - minX, maxZ - minZ) * cell >= 8) {
      for (let i = 0; i < columns.length; i += 1) if (columns[i]) arm[i] = 1;
    }
  } else {
    for (let i = 0; i < columns.length; i += 1) if (columns[i] && fromCore[i] >= farCells) arm[i] = 1;
  }
  const reach = new Int16Array(arm.length).fill(9999);
  const seeds: number[] = [];
  for (let i = 0; i < arm.length; i += 1) if (arm[i]) {
    reach[i] = 0;
    seeds.push(i);
  }
  for (let q = 0; q < seeds.length; q += 1) {
    const i = seeds[q];
    if (reach[i] >= 8) continue;
    const x = i % nx;
    const z = Math.floor(i / nx);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      const j = xx + nx * zz;
      if (reach[j] <= reach[i] + 1) continue;
      reach[j] = reach[i] + 1;
      seeds.push(j);
    }
  }
  let arms = 0;
  for (let i = 0; i < arm.length; i += 1) arms += arm[i];
  return { reach, arms };
}

export function sampleSdf(spec: GridSpec, sdf: Float32Array, x: number, y: number, z: number) {
  const { nx, ny, nz, ox, oy, oz, cell } = spec;
  const gx = (x - ox) / cell;
  const gy = (y - oy) / cell;
  const gz = (z - oz) / cell;
  const clampI = (value: number, n: number) => Math.max(0, Math.min(n - 1, value));
  const x0 = clampI(Math.floor(gx), nx);
  const y0 = clampI(Math.floor(gy), ny);
  const z0 = clampI(Math.floor(gz), nz);
  const x1 = clampI(x0 + 1, nx);
  const y1 = clampI(y0 + 1, ny);
  const z1 = clampI(z0 + 1, nz);
  const tx = Math.min(1, Math.max(0, gx - Math.floor(gx)));
  const ty = Math.min(1, Math.max(0, gy - Math.floor(gy)));
  const tz = Math.min(1, Math.max(0, gz - Math.floor(gz)));
  const at = (ix: number, iy: number, iz: number) => sdf[ix + nx * (iy + ny * iz)];
  const c00 = at(x0, y0, z0) * (1 - tx) + at(x1, y0, z0) * tx;
  const c01 = at(x0, y0, z1) * (1 - tx) + at(x1, y0, z1) * tx;
  const c10 = at(x0, y1, z0) * (1 - tx) + at(x1, y1, z0) * tx;
  const c11 = at(x0, y1, z1) * (1 - tx) + at(x1, y1, z1) * tx;
  return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
}

export function chooseIso(sdf: Float32Array, targetCount: number) {
  let low = -1.2;
  let high = 1.8;
  for (let attempt = 0; attempt < 14; attempt += 1) {
    const mid = (low + high) / 2;
    let count = 0;
    for (let i = 0; i < sdf.length; i += 1) if (sdf[i] < mid) count += 1;
    if (count > targetCount) high = mid;
    else low = mid;
  }
  return (low + high) / 2;
}

export function negativeCount(sdf: Float32Array) {
  let count = 0;
  for (let i = 0; i < sdf.length; i += 1) if (sdf[i] < 0) count += 1;
  return count;
}

export function surfaceNets(spec: GridSpec, sdf: Float32Array, iso: number): Mesh {
  const { nx, ny, nz, ox, oy, oz, cell } = spec;
  const vertOf = new Int32Array(nx * ny * nz);
  vertOf.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = (x: number, y: number, z: number) => sdf[x + nx * (y + ny * z)] - iso;
  const edges: [number, number, number, number, number, number][] = [
    [0, 0, 0, 1, 0, 0], [1, 0, 0, 1, 1, 0], [0, 1, 0, 1, 1, 0], [0, 0, 0, 0, 1, 0],
    [0, 0, 1, 1, 0, 1], [1, 0, 1, 1, 1, 1], [0, 1, 1, 1, 1, 1], [0, 0, 1, 0, 1, 1],
    [0, 0, 0, 0, 0, 1], [1, 0, 0, 1, 0, 1], [0, 1, 0, 0, 1, 1], [1, 1, 0, 1, 1, 1],
  ];
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    let inside = 0;
    for (let dz = 0; dz < 2; dz += 1) for (let dy = 0; dy < 2; dy += 1) for (let dx = 0; dx < 2; dx += 1) {
      if (corner(x + dx, y + dy, z + dz) < 0) inside += 1;
    }
    if (inside === 0 || inside === 8) continue;
    let ax = 0, ay = 0, az = 0, count = 0;
    for (const e of edges) {
      const va = corner(x + e[0], y + e[1], z + e[2]);
      const vb = corner(x + e[3], y + e[4], z + e[5]);
      if ((va < 0) === (vb < 0)) continue;
      const t = va / (va - vb);
      ax += (x + e[0]) + (e[3] - e[0]) * t;
      ay += (y + e[1]) + (e[4] - e[1]) * t;
      az += (z + e[2]) + (e[5] - e[2]) * t;
      count += 1;
    }
    if (!count) continue;
    vertOf[x + nx * (y + ny * z)] = positions.length / 3;
    positions.push(ox + (ax / count) * cell, oy + (ay / count) * cell, oz + (az / count) * cell);
  }
  const quad = (a: number, b: number, c: number, d: number, px: number, py: number, pz: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const ia = a * 3, ib = b * 3, ic = c * 3;
    const nx0 = (positions[ib + 1] - positions[ia + 1]) * (positions[ic + 2] - positions[ia + 2]) - (positions[ib + 2] - positions[ia + 2]) * (positions[ic + 1] - positions[ia + 1]);
    const ny0 = (positions[ib + 2] - positions[ia + 2]) * (positions[ic] - positions[ia]) - (positions[ib] - positions[ia]) * (positions[ic + 2] - positions[ia + 2]);
    const nz0 = (positions[ib] - positions[ia]) * (positions[ic + 1] - positions[ia + 1]) - (positions[ib + 1] - positions[ia + 1]) * (positions[ic] - positions[ia]);
    const gx = corner(Math.min(nx - 1, px + 1), py, pz) - corner(Math.max(0, px - 1), py, pz);
    const gy = corner(px, Math.min(ny - 1, py + 1), pz) - corner(px, Math.max(0, py - 1), pz);
    const gz = corner(px, py, Math.min(nz - 1, pz + 1)) - corner(px, py, Math.max(0, pz - 1));
    if (nx0 * gx + ny0 * gy + nz0 * gz > 0) indices.push(a, b, c, a, c, d);
    else indices.push(a, c, b, a, d, c);
  };
  const atVert = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vertOf[x + nx * (y + ny * z)];
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x + 1, y, z) < 0)) continue;
    quad(atVert(x, y - 1, z - 1), atVert(x, y, z - 1), atVert(x, y, z), atVert(x, y - 1, z), x, y, z);
  }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y + 1, z) < 0)) continue;
    quad(atVert(x - 1, y, z - 1), atVert(x, y, z - 1), atVert(x, y, z), atVert(x - 1, y, z), x, y, z);
  }
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y, z + 1) < 0)) continue;
    quad(atVert(x - 1, y - 1, z), atVert(x, y - 1, z), atVert(x, y, z), atVert(x - 1, y, z), x, y, z);
  }
  const kept: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
    if (Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) < 1e-8) continue;
    kept.push(indices[i], indices[i + 1], indices[i + 2]);
  }
  const remap = new Int32Array(Math.max(1, positions.length / 3)).fill(-1);
  const outP: number[] = [];
  const outI: number[] = [];
  for (const vertex of kept) {
    let next = remap[vertex];
    if (next < 0) {
      next = outP.length / 3;
      remap[vertex] = next;
      outP.push(positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
    }
    outI.push(next);
  }
  return { positions: Float32Array.from(outP), indices: Uint32Array.from(outI) };
}

export function weld(mesh: Mesh, tol = 0.02): Mesh {
  const p = mesh.positions;
  const map = new Map<string, number>();
  const remap = new Int32Array(p.length / 3);
  const positions: number[] = [];
  const q = (value: number) => Math.round(value / tol);
  for (let i = 0; i < p.length; i += 3) {
    const key = `${q(p[i])},${q(p[i + 1])},${q(p[i + 2])}`;
    let id = map.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      map.set(key, id);
      positions.push(p[i], p[i + 1], p[i + 2]);
    }
    remap[i / 3] = id;
  }
  const indices: number[] = [];
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = remap[ix[i]], b = remap[ix[i + 1]], c = remap[ix[i + 2]];
    if (a !== b && b !== c && c !== a) indices.push(a, b, c);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

export function keepLargest(mesh: Mesh) {
  const parts = componentsOf(mesh);
  if (parts.length <= 1) return { mesh, components: parts.length, kept: 1 };
  const volumes = parts.map((part) => Math.abs(signedVolume(part)));
  let best = 0;
  for (let i = 1; i < volumes.length; i += 1) if (volumes[i] > volumes[best]) best = i;
  const substantial = parts.filter((_, index) => volumes[index] > volumes[best] * 0.02);
  if (substantial.length <= 1) return { mesh: parts[best], components: parts.length, kept: 1 };
  return { mesh: mergeMeshes(substantial), components: parts.length, kept: substantial.length };
}

function adjacency(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const ix = mesh.indices;
  const degree = new Int32Array(count);
  for (let i = 0; i < ix.length; i += 3) {
    const bump = (a: number, b: number) => { if (a !== b) { degree[a] += 1; degree[b] += 1; } };
    bump(ix[i], ix[i + 1]); bump(ix[i + 1], ix[i + 2]); bump(ix[i + 2], ix[i]);
  }
  const off = new Int32Array(count + 1);
  for (let i = 0; i < count; i += 1) off[i + 1] = off[i] + degree[i];
  const nbr = new Int32Array(off[count]);
  const fill = new Int32Array(count);
  const add = (a: number, b: number) => {
    if (a === b) return;
    nbr[off[a] + fill[a]] = b;
    fill[a] += 1;
    nbr[off[b] + fill[b]] = a;
    fill[b] += 1;
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
  }
  return { off, nbr };
}

export function taubinPasses(mesh: Mesh, iterations: number, pin: Float32Array | null) {
  const src = mesh.positions;
  const count = src.length / 3;
  const { off, nbr } = adjacency(mesh);
  let cur = Float32Array.from(src);
  const step = (pos: Float32Array, lambda: number) => {
    const next = new Float32Array(pos.length);
    for (let v = 0; v < count; v += 1) {
      const start = off[v], end = off[v + 1];
      if (start === end) {
        next[v * 3] = pos[v * 3];
        next[v * 3 + 1] = pos[v * 3 + 1];
        next[v * 3 + 2] = pos[v * 3 + 2];
        continue;
      }
      let x = 0, y = 0, z = 0;
      for (let k = start; k < end; k += 1) {
        const u = nbr[k] * 3;
        x += pos[u]; y += pos[u + 1]; z += pos[u + 2];
      }
      const inv = 1 / (end - start);
      const w = pin ? pin[v] : 0;
      const sx = pos[v * 3] + lambda * (x * inv - pos[v * 3]);
      const sy = pos[v * 3 + 1] + lambda * (y * inv - pos[v * 3 + 1]);
      const sz = pos[v * 3 + 2] + lambda * (z * inv - pos[v * 3 + 2]);
      next[v * 3] = sx * (1 - w) + src[v * 3] * w;
      next[v * 3 + 1] = sy * (1 - w) + src[v * 3 + 1] * w;
      next[v * 3 + 2] = sz * (1 - w) + src[v * 3 + 2] * w;
    }
    return next;
  };
  for (let i = 0; i < iterations; i += 1) {
    cur = step(cur, 0.5);
    cur = step(cur, -0.53);
  }
  return { positions: cur, indices: mesh.indices };
}

export function pinBottom(mesh: Mesh) {
  const minY = bounds(mesh).minY;
  const pin = new Float32Array(mesh.positions.length / 3);
  const p = mesh.positions;
  for (let i = 0; i < pin.length; i += 1) {
    const y = p[i * 3 + 1];
    if (y <= minY + 0.8) pin[i] = 1;
    else if (y < minY + 2.4) pin[i] = (minY + 2.4 - y) / 1.6;
  }
  return pin;
}

export function orientOutward(mesh: Mesh) {
  return signedVolume(mesh) < 0 ? flip(mesh) : mesh;
}

export function clampToLimit(mesh: Mesh, spec: GridSpec, sdf: Float32Array, limitAt: (x: number, z: number) => number) {
  const p = mesh.positions;
  const { nx, ny, nz } = spec;
  let moved = 0;
  for (let v = 0; v < p.length; v += 3) {
    const x = p[v], y = p[v + 1], z = p[v + 2];
    const d = sampleSdf(spec, sdf, x, y, z);
    const limit = limitAt(x, z);
    let delta = 0;
    if (d > limit) delta = -(d - limit);
    else if (d < -limit) delta = -d - limit;
    else continue;
    const gx = Math.max(1, Math.min(nx - 2, Math.round((x - spec.ox) / spec.cell)));
    const gy = Math.max(1, Math.min(ny - 2, Math.round((y - spec.oy) / spec.cell)));
    const gz = Math.max(1, Math.min(nz - 2, Math.round((z - spec.oz) / spec.cell)));
    const i = gx + nx * (gy + ny * gz);
    const gsx = sdf[i + 1] - sdf[i - 1];
    const gsy = sdf[i + nx] - sdf[i - nx];
    const gsz = sdf[i + nx * ny] - sdf[i - nx * ny];
    const gl = Math.hypot(gsx, gsy, gsz) || 1;
    p[v] += (gsx / gl) * delta;
    p[v + 1] += (gsy / gl) * delta;
    p[v + 2] += (gsz / gl) * delta;
    moved += 1;
  }
  return moved;
}

export function anchorScale(mesh: Mesh, target: number) {
  const volume = meshVolume(mesh);
  if (!volume || !target) return false;
  const gap = Math.abs(volume - target) / target;
  if (gap <= 0.03) return false;
  const scale = Math.cbrt(target / volume);
  if (scale < 0.98 || scale > 1.02) return false;
  const box = bounds(mesh);
  let cx = 0, cz = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { cx += p[i]; cz += p[i + 2]; n += 1; }
  cx /= n; cz /= n;
  const minY = box.minY;
  for (let i = 0; i < p.length; i += 3) {
    p[i] = cx + (p[i] - cx) * scale;
    p[i + 1] = minY + (p[i + 1] - minY) * scale;
    p[i + 2] = cz + (p[i + 2] - cz) * scale;
  }
  return true;
}

export function smoothMin(a: number, b: number, radius: number) {
  const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (b - a) / radius));
  return a * h + b * (1 - h) - radius * h * (1 - h);
}

export function falloff(distance: number, radius: number) {
  if (!(distance < radius)) return 0;
  const t = 1 - distance / radius;
  return t * t * (3 - 2 * t);
}

export type Accel = { mesh: Mesh; cell: number; buckets: Map<string, number[]> };

export function buildAccel(mesh: Mesh, cell = 2): Accel {
  const buckets = new Map<string, number[]>();
  const p = mesh.positions;
  const ix = mesh.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const key = `${Math.floor((p[a] + p[b] + p[c]) / (3 * cell))},${Math.floor((p[a + 1] + p[b + 1] + p[c + 1]) / (3 * cell))},${Math.floor((p[a + 2] + p[b + 2] + p[c + 2]) / (3 * cell))}`;
    const list = buckets.get(key);
    if (list) list.push(t);
    else buckets.set(key, [t]);
  }
  return { mesh, cell, buckets };
}

function pointTri(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return { d: Math.hypot(apx, apy, apz), x: ax, y: ay, z: az };
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return { d: Math.hypot(bpx, bpy, bpz), x: bx, y: by, z: bz };
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return { d: Math.hypot(cpx, cpy, cpz), x: cx, y: cy, z: cz };
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const x = ax + abx * v, y = ay + aby * v, z = az + abz * v;
    return { d: Math.hypot(x - px, y - py, z - pz), x, y, z };
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const x = ax + acx * w, y = ay + acy * w, z = az + acz * w;
    return { d: Math.hypot(x - px, y - py, z - pz), x, y, z };
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const x = bx + (cx - bx) * w, y = by + (cy - by) * w, z = bz + (cz - bz) * w;
    return { d: Math.hypot(x - px, y - py, z - pz), x, y, z };
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  const x = ax + abx * v + acx * w, y = ay + aby * v + acy * w, z = az + abz * v + acz * w;
  return { d: Math.hypot(x - px, y - py, z - pz), x, y, z };
}

export function closestPoint(accel: Accel, x: number, y: number, z: number, giveUp = 8) {
  const { mesh, cell, buckets } = accel;
  const p = mesh.positions;
  const ix = mesh.indices;
  const sx = Math.floor(x / cell), sy = Math.floor(y / cell), sz = Math.floor(z / cell);
  let best = giveUp;
  let bx = x, by = y, bz = z;
  let nx = 0, ny = 1, nz = 0;
  const scan = (rad: number, inner: number) => {
    for (let dz = -rad; dz <= rad; dz += 1) for (let dy = -rad; dy <= rad; dy += 1) for (let dx = -rad; dx <= rad; dx += 1) {
      const ring = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
      if (ring < inner || ring > rad) continue;
      const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
      if (!list) continue;
      for (const t of list) {
        const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
        const hit = pointTri(x, y, z, p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]);
        if (hit.d < best) {
          best = hit.d;
          bx = hit.x; by = hit.y; bz = hit.z;
          const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
          const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
          nx = e1y * e2z - e1z * e2y;
          ny = e1z * e2x - e1x * e2z;
          nz = e1x * e2y - e1y * e2x;
        }
      }
    }
  };
  scan(1, 0);
  if (best > cell) scan(2, 2);
  if (best > cell * 2) scan(4, 3);
  const nl = Math.hypot(nx, ny, nz) || 1;
  const dot = ((x - bx) * nx + (y - by) * ny + (z - bz) * nz) / nl;
  return { d: best, x: bx, y: by, z: bz, inside: dot < -0.02 && best < giveUp };
}

export type ContactPoint = { x: number; y: number; z: number };

/** Minimum gap and the surface points where the gap is within `limit` ft. */
export function approach(from: Mesh, to: Accel, limit: number) {
  const p = from.positions;
  const step = Math.max(1, Math.floor((p.length / 3) / 40000));
  const box = bounds(to.mesh);
  let min = Infinity;
  let inside = 0;
  const contacts: ContactPoint[] = [];
  for (let i = 0; i < p.length; i += step * 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    const dx = Math.max(0, box.minX - x, x - box.maxX);
    const dy = Math.max(0, box.minY - y, y - box.maxY);
    const dz = Math.max(0, box.minZ - z, z - box.maxZ);
    const lower = Math.hypot(dx, dy, dz);
    if (lower > limit) {
      if (lower < min) min = lower;
      continue;
    }
    const hit = closestPoint(to, x, y, z, Math.max(limit + 1.5, 3));
    if (hit.d < min) min = hit.d;
    if (hit.inside) inside += 1;
    if (hit.d <= limit) contacts.push({ x: hit.x, y: hit.y, z: hit.z });
  }
  return { min, inside, contacts };
}

export function contactSize(points: ContactPoint[], ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  let nx = bx - ax, ny = by - ay, nz = bz - az;
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl; ny /= nl; nz /= nl;
  let ux = -nz, uy = 0, uz = nx;
  if (Math.hypot(ux, uz) < 0.25) { ux = 1; uz = 0; }
  const ul = Math.hypot(ux, uz) || 1;
  ux /= ul; uz /= ul;
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  let x = 0, y = 0, z = 0;
  for (const point of points) {
    const u = point.x * ux + point.y * uy + point.z * uz;
    const v = point.x * vx + point.y * vy + point.z * vz;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    x += point.x; y += point.y; z += point.z;
  }
  const n = Math.max(1, points.length);
  return {
    centre: { x: x / n, y: y / n, z: z / n },
    widthFt: points.length ? maxU - minU : 0,
    heightFt: points.length ? maxV - minV : 0,
  };
}
