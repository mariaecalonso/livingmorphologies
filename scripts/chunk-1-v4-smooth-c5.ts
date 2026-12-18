/**
 * Chunk 1 smooth C5. Reads stage-3-smooth-c4.obj only.
 * Each cluster stays separate. A 0.25 ft distance field is blurred with a
 * 2.75 ft Gaussian (0.9 ft on the long arms), re-thresholded to the C4 volume,
 * meshed, Taubin-smoothed, then pulled back where it has drifted more than
 * 0.8 ft from C4 (0.4 ft on the arms).
 * Writes stage-3-smooth-c5.obj and smooth-c5-report.json. Does not edit chunks.json.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const CELL = 0.25;
const SIGMA_FT = 2.75;
const ARM_SIGMA_FT = 0.9;
const LIMIT_BODY = 0.8;
const LIMIT_ARM = 0.4;
const LAMBDA = 0.5;
const MU = -0.53;
const ids = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];
const ARM_IDS = new Set(["occ-z15--1", "occ-z16--1u"]);

type Field = { ox: number; oy: number; oz: number; nx: number; ny: number; nz: number; cell: number };

function idOf(nx: number, ny: number, x: number, y: number, z: number) {
  return x + nx * (y + ny * z);
}

function bounds(mesh: Mesh) {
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

function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
}

function spanPlan(mesh: Mesh) {
  const box = bounds(mesh);
  return Math.max(box.maxX - box.minX, box.maxZ - box.minZ);
}

function componentsOf(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    let x = a;
    while (parent[x] !== r) { const n = parent[x]; parent[x] = r; x = n; }
    return r;
  };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const ra = find(ix[i]), rb = find(ix[i + 1]), rc = find(ix[i + 2]);
    if (ra !== rb) parent[rb] = ra;
    if (ra !== rc) parent[rc] = ra;
  }
  const groups = new Map<number, number[]>();
  const order: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    let list = groups.get(root);
    if (!list) { list = []; groups.set(root, list); order.push(root); }
    list.push(ix[i], ix[i + 1], ix[i + 2]);
  }
  return order.map((root) => {
    const faces = groups.get(root)!;
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let next = map.get(vertex);
      if (next === undefined) {
        next = positions.length / 3;
        map.set(vertex, next);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(next);
    }
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  });
}

function largestMesh(mesh: Mesh) {
  const parts = componentsOf(mesh);
  if (parts.length <= 1) return mesh;
  parts.sort((a, b) => meshVolume(b) - meshVolume(a));
  return parts[0];
}

function signedVolume(mesh: Mesh) {
  const c = center(mesh);
  const p = mesh.positions, ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c2 = ix[i + 2] * 3;
    const ax = p[a] - c.x, ay = p[a + 1] - c.y, az = p[a + 2] - c.z;
    const bx = p[b] - c.x, by = p[b + 1] - c.y, bz = p[b + 2] - c.z;
    const cx = p[c2] - c.x, cy = p[c2 + 1] - c.y, cz = p[c2 + 2] - c.z;
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

function flip(mesh: Mesh): Mesh {
  const indices = new Uint32Array(mesh.indices);
  for (let i = 0; i < indices.length; i += 3) {
    const t = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = t;
  }
  return { positions: mesh.positions, indices };
}

function occupy(mesh: Mesh): Field & { solid: Uint8Array } {
  const box = bounds(mesh);
  const pad = SIGMA_FT * 3 + CELL * 2;
  const ox = Math.floor((box.minX - pad) / CELL) * CELL;
  const oy = Math.floor((box.minY - pad) / CELL) * CELL;
  const oz = Math.floor((box.minZ - pad) / CELL) * CELL;
  const nx = Math.ceil((box.maxX + pad - ox) / CELL) + 1;
  const ny = Math.ceil((box.maxY + pad - oy) / CELL) + 1;
  const nz = Math.ceil((box.maxZ + pad - oz) / CELL) + 1;
  if (nx * ny * nz > 28_000_000) throw new Error(`Grid ${nx}x${ny}x${nz} is too large`);
  const shell = new Uint8Array(nx * ny * nz);
  const at = (x: number, y: number, z: number) => idOf(nx, ny, x, y, z);
  const p = mesh.positions, ix = mesh.indices;
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / CELL);
    const j = Math.round((y - oy) / CELL);
    const k = Math.round((z - oz) / CELL);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    shell[at(i, j, k)] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const edge = Math.max(Math.hypot(bx - ax, by - ay, bz - az), Math.hypot(cx - ax, cy - ay, cz - az), Math.hypot(cx - bx, cy - by, cz - bz));
    const n = Math.max(1, Math.ceil(edge / (CELL * 0.7)));
    for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
      const su = i / n, sv = j / n;
      mark(ax + (bx - ax) * su + (cx - ax) * sv, ay + (by - ay) * su + (cy - ay) * sv, az + (bz - az) * su + (cz - az) * sv);
    }
  }
  const dilated = new Uint8Array(shell.length);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    if (!shell[at(x, y, z)]) continue;
    dilated[at(x, y, z)] = 1;
    dilated[at(x + 1, y, z)] = 1; dilated[at(x - 1, y, z)] = 1;
    dilated[at(x, y + 1, z)] = 1; dilated[at(x, y - 1, z)] = 1;
    dilated[at(x, y, z + 1)] = 1; dilated[at(x, y, z - 1)] = 1;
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
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  let interior = 0;
  for (let i = 0; i < solid.length; i += 1) {
    solid[i] = outside[i] ? 0 : 1;
    if (solid[i] && !dilated[i]) interior += 1;
  }
  if (interior < 20) solid.set(dilated);
  return { ox, oy, oz, nx, ny, nz, cell: CELL, solid };
}

function edt(seedZero: Uint8Array, nx: number, ny: number, nz: number) {
  const vol = nx * ny * nz;
  const dist = new Float64Array(vol);
  for (let i = 0; i < vol; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const maxN = Math.max(nx, ny, nz);
  const f = new Float64Array(maxN);
  const out = new Float64Array(maxN);
  const v = new Int32Array(maxN);
  const zpar = new Float64Array(maxN + 1);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0;
    v[0] = 0;
    zpar[0] = -Infinity;
    zpar[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) {
        k -= 1;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k += 1;
      v[k] = q;
      zpar[k] = s;
      zpar[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q += 1) {
      while (zpar[k + 1] < q) k += 1;
      const d = q - v[k];
      out[q] = d * d + f[v[k]];
    }
    for (let t = 0; t < n; t += 1) push(t, out);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    const base = nx * (y + ny * z);
    pass(nx, (t, into) => { into[t] = dist[base + t]; }, (t, from) => { dist[base + t] = from[t]; });
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    pass(ny, (t, into) => { into[t] = dist[idOf(nx, ny, x, t, z)]; }, (t, from) => { dist[idOf(nx, ny, x, t, z)] = from[t]; });
  }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    pass(nz, (t, into) => { into[t] = dist[idOf(nx, ny, x, y, t)]; }, (t, from) => { dist[idOf(nx, ny, x, y, t)] = from[t]; });
  }
  return dist;
}

function edtPlan(seedZero: Uint8Array, nx: number, nz: number) {
  const dist = new Float64Array(nx * nz);
  for (let i = 0; i < dist.length; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const nMax = Math.max(nx, nz);
  const f = new Float64Array(nMax);
  const out = new Float64Array(nMax);
  const v = new Int32Array(nMax);
  const zpar = new Float64Array(nMax + 1);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0;
    v[0] = 0; zpar[0] = -Infinity; zpar[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) {
        k -= 1;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k += 1; v[k] = q; zpar[k] = s; zpar[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q += 1) {
      while (zpar[k + 1] < q) k += 1;
      const d = q - v[k];
      out[q] = d * d + f[v[k]];
    }
    for (let t = 0; t < n; t += 1) push(t, out);
  };
  for (let z = 0; z < nz; z += 1) pass(nx, (t, into) => { into[t] = dist[t + nx * z]; }, (t, from) => { dist[t + nx * z] = from[t]; });
  for (let x = 0; x < nx; x += 1) pass(nz, (t, into) => { into[t] = dist[x + nx * t]; }, (t, from) => { dist[x + nx * t] = from[t]; });
  return dist;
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

function blurGaussian(src: Float32Array, field: Field, sigmaFt: number) {
  const { nx, ny, nz } = field;
  const kernel = gaussianKernel(sigmaFt / CELL);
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
        line[t] = input[idOf(nx, ny, x, y, z)];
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
        next[idOf(nx, ny, x, y, z)] = w > 0 ? acc / w : line[t];
      }
    }
    return next;
  };
  return blurAxis(blurAxis(blurAxis(src, 0), 1), 2);
}

function sharpSdf(solid: Uint8Array, field: Field) {
  const { nx, ny, nz } = field;
  const outside = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) outside[i] = solid[i] ? 0 : 1;
  const distIn = edt(outside, nx, ny, nz);
  const sdf = new Float32Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) if (solid[i]) sdf[i] = -Math.sqrt(Math.max(0, distIn[i])) * CELL;
  const distOut = edt(solid, nx, ny, nz);
  for (let i = 0; i < solid.length; i += 1) if (!solid[i]) sdf[i] = Math.sqrt(Math.max(0, distOut[i])) * CELL;
  return sdf;
}

/** Plan columns of a long arm narrower than the body, so the strong blur does not eat it. */
function armColumns(solid: Uint8Array, field: Field) {
  const { nx, ny, nz } = field;
  const columns = new Uint8Array(nx * nz);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    for (let y = 0; y < ny; y += 1) if (solid[idOf(nx, ny, x, y, z)]) { columns[x + nx * z] = 1; break; }
  }
  const outside = new Uint8Array(columns.length);
  for (let i = 0; i < columns.length; i += 1) outside[i] = columns[i] ? 0 : 1;
  const dist = edtPlan(outside, nx, nz);
  const radius = Math.round(5 / CELL);
  const core = new Uint8Array(columns.length);
  for (let i = 0; i < columns.length; i += 1) if (columns[i] && dist[i] >= radius * radius) core[i] = 1;
  const seen = new Int32Array(columns.length).fill(-1);
  const arm = new Uint8Array(columns.length);
  const stamp = (x: number, z: number, bag: number[]) => {
    if (x < 0 || z < 0 || x >= nx || z >= nz) return;
    const i = x + nx * z;
    if (seen[i] !== -1 || !columns[i] || core[i]) return;
    seen[i] = 1;
    bag.push(i);
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!columns[x + nx * z] || core[x + nx * z] || seen[x + nx * z] !== -1) continue;
    const bag: number[] = [];
    stamp(x, z, bag);
    let minX = x, maxX = x, minZ = z, maxZ = z;
    for (let q = 0; q < bag.length; q += 1) {
      const i = bag[q], xx = i % nx, zz = Math.floor(i / nx);
      if (xx < minX) minX = xx; if (xx > maxX) maxX = xx;
      if (zz < minZ) minZ = zz; if (zz > maxZ) maxZ = zz;
      stamp(xx + 1, zz, bag); stamp(xx - 1, zz, bag); stamp(xx, zz + 1, bag); stamp(xx, zz - 1, bag);
    }
    const span = Math.max(maxX - minX, maxZ - minZ) * CELL;
    if (span < 8) continue;
    for (const i of bag) arm[i] = 1;
  }
  const reach = new Int16Array(arm.length).fill(9999);
  const seeds: number[] = [];
  for (let i = 0; i < arm.length; i += 1) if (arm[i]) { reach[i] = 0; seeds.push(i); }
  for (let q = 0; q < seeds.length; q += 1) {
    const i = seeds[q], x = i % nx, z = Math.floor(i / nx);
    if (reach[i] >= 8) continue;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      const j = xx + nx * zz;
      if (reach[j] <= reach[i] + 1) continue;
      reach[j] = reach[i] + 1;
      seeds.push(j);
    }
  }
  return reach;
}

function surfaceNets(field: Field, sdf: Float32Array, iso: number): Mesh {
  const { nx, ny, nz, ox, oy, oz, cell } = field;
  const vertOf = new Int32Array(nx * ny * nz);
  vertOf.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = (x: number, y: number, z: number) => sdf[idOf(nx, ny, x, y, z)] - iso;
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
    vertOf[idOf(nx, ny, x, y, z)] = positions.length / 3;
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
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vertOf[idOf(nx, ny, x, y, z)];
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x + 1, y, z) < 0)) continue;
    quad(at(x, y - 1, z - 1), at(x, y, z - 1), at(x, y, z), at(x, y - 1, z), x, y, z);
  }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y + 1, z) < 0)) continue;
    quad(at(x - 1, y, z - 1), at(x, y, z - 1), at(x, y, z), at(x - 1, y, z), x, y, z);
  }
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y, z + 1) < 0)) continue;
    quad(at(x - 1, y - 1, z), at(x, y - 1, z), at(x, y, z), at(x - 1, y, z), x, y, z);
  }
  const kept: number[] = [];
  const remap = new Int32Array(Math.max(1, positions.length / 3)).fill(-1);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
    if (Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) < 1e-8) continue;
    kept.push(indices[i], indices[i + 1], indices[i + 2]);
  }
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

function weld(mesh: Mesh, tol = 0.02): Mesh {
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

function adjacency(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const ix = mesh.indices;
  const degree = new Int32Array(count);
  const touch = (a: number, b: number) => { if (a !== b) { degree[a] += 1; degree[b] += 1; } };
  for (let i = 0; i < ix.length; i += 3) {
    touch(ix[i], ix[i + 1]); touch(ix[i + 1], ix[i + 2]); touch(ix[i + 2], ix[i]);
  }
  const off = new Int32Array(count + 1);
  for (let i = 0; i < count; i += 1) off[i + 1] = off[i] + degree[i];
  const nbr = new Int32Array(off[count]);
  const fill = new Int32Array(count);
  const add = (a: number, b: number) => {
    if (a === b) return;
    nbr[off[a] + fill[a]] = b; fill[a] += 1;
    nbr[off[b] + fill[b]] = a; fill[b] += 1;
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
  }
  return { off, nbr };
}

function taubinPasses(mesh: Mesh, iterations: number, pin: Float32Array | null) {
  const src = mesh.positions;
  const count = src.length / 3;
  const { off, nbr } = adjacency(mesh);
  let cur = Float32Array.from(src);
  const step = (pos: Float32Array, lambda: number) => {
    const next = new Float32Array(pos.length);
    for (let v = 0; v < count; v += 1) {
      const start = off[v], end = off[v + 1];
      if (start === end) {
        next[v * 3] = pos[v * 3]; next[v * 3 + 1] = pos[v * 3 + 1]; next[v * 3 + 2] = pos[v * 3 + 2];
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
    cur = step(cur, LAMBDA);
    cur = step(cur, MU);
  }
  return { positions: cur, indices: mesh.indices };
}

function pinBottom(mesh: Mesh, minY: number) {
  const pin = new Float32Array(mesh.positions.length / 3);
  const p = mesh.positions;
  for (let i = 0; i < pin.length; i += 1) {
    const y = p[i * 3 + 1];
    if (y <= minY + 0.8) pin[i] = 1;
    else if (y < minY + 2.4) pin[i] = (minY + 2.4 - y) / 1.6;
  }
  return pin;
}

function edgeCensus(mesh: Mesh) {
  const ix = mesh.indices;
  const map = new Map<string, number>();
  const add = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
  }
  let open = 0;
  for (const count of map.values()) if (count === 1) open += 1;
  return open;
}

function castRay(mesh: Mesh, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) {
  const p = mesh.positions, ix = mesh.indices;
  let best = Infinity, dot = 0, hits = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c2 = ix[i + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const e1x = p[b] - ax, e1y = p[b + 1] - ay, e1z = p[b + 2] - az;
    const e2x = p[c2] - ax, e2y = p[c2 + 1] - ay, e2z = p[c2 + 2] - az;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-8) continue;
    const inv = 1 / det;
    const tx = ox - ax, ty = oy - ay, tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t <= 1e-4) continue;
    hits += 1;
    if (t < best) {
      best = t;
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      dot = nx * dx + ny * dy + nz * dz;
    }
  }
  return hits > 0 && hits % 2 === 0 && dot < 0;
}

function outward(mesh: Mesh) {
  const box = bounds(mesh);
  const midY = (box.minY + box.maxY) / 2;
  const midZ = (box.minZ + box.maxZ) / 2;
  const midX = (box.minX + box.maxX) / 2;
  return castRay(mesh, box.minX - 8, midY, midZ, 1, 0, 0)
    || castRay(mesh, box.minX - 8, box.minY + (box.maxY - box.minY) * 0.35, box.minZ + (box.maxZ - box.minZ) * 0.35, 1, 0, 0)
    || castRay(mesh, midX, box.minY - 8, midZ, 0, 1, 0);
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

function faceBuckets(mesh: Mesh, size: number) {
  const buckets = new Map<string, number[]>();
  const sp = mesh.positions, ix = mesh.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const key = `${Math.floor((sp[a] + sp[b] + sp[c]) / (3 * size))},${Math.floor((sp[a + 1] + sp[b + 1] + sp[c + 1]) / (3 * size))},${Math.floor((sp[a + 2] + sp[b + 2] + sp[c + 2]) / (3 * size))}`;
    const list = buckets.get(key);
    if (list) list.push(t); else buckets.set(key, [t]);
  }
  return buckets;
}

function closestPoint(mesh: Mesh, buckets: Map<string, number[]>, x: number, y: number, z: number, size = 4) {
  const sp = mesh.positions, ix = mesh.indices;
  const sx = Math.floor(x / size), sy = Math.floor(y / size), sz = Math.floor(z / size);
  let bestD = 48;
  let bx = x, by = y, bz = z;
  const scan = (rad: number) => {
    for (let dz = -rad; dz <= rad; dz += 1) for (let dy = -rad; dy <= rad; dy += 1) for (let dx = -rad; dx <= rad; dx += 1) {
      if (rad > 1 && Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) < rad) continue;
      const list = buckets.get(`${sx + dx},${sy + dy},${sz + dz}`);
      if (!list) continue;
      for (const t of list) {
        const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
        const hit = pointTri(x, y, z, sp[a], sp[a + 1], sp[a + 2], sp[b], sp[b + 1], sp[b + 2], sp[c], sp[c + 1], sp[c + 2]);
        if (hit.d < bestD) { bestD = hit.d; bx = hit.x; by = hit.y; bz = hit.z; }
      }
    }
  };
  scan(1);
  if (bestD > 1) scan(2);
  return { d: bestD, x: bx, y: by, z: bz };
}

function maxDistance(source: Mesh, result: Mesh) {
  const buckets = faceBuckets(source, 4);
  const p = result.positions;
  const step = Math.max(1, Math.floor(p.length / 3 / 4000));
  const found: number[] = [];
  for (let i = 0; i < p.length; i += step * 3) {
    const hit = closestPoint(source, buckets, p[i], p[i + 1], p[i + 2]);
    found.push(hit.d);
  }
  found.sort((a, b) => a - b);
  const n = found.length;
  const sum = found.reduce((s, d) => s + d, 0);
  const at = (q: number) => found[Math.min(n - 1, Math.max(0, Math.floor(q * (n - 1))))] ?? 0;
  return { mean: n ? sum / n : 0, max: n ? found[n - 1] : 0, p95: at(0.95), over: n ? found.filter((d) => d > 0.8).length / n : 0 };
}

function sampleSdf(field: Field, sdf: Float32Array, x: number, y: number, z: number) {
  const gx = (x - field.ox) / field.cell;
  const gy = (y - field.oy) / field.cell;
  const gz = (z - field.oz) / field.cell;
  const clampI = (v: number, n: number) => Math.max(0, Math.min(n - 1, v));
  const x0 = clampI(Math.floor(gx), field.nx);
  const y0 = clampI(Math.floor(gy), field.ny);
  const z0 = clampI(Math.floor(gz), field.nz);
  const x1 = clampI(x0 + 1, field.nx);
  const y1 = clampI(y0 + 1, field.ny);
  const z1 = clampI(z0 + 1, field.nz);
  const tx = Math.min(1, Math.max(0, gx - Math.floor(gx)));
  const ty = Math.min(1, Math.max(0, gy - Math.floor(gy)));
  const tz = Math.min(1, Math.max(0, gz - Math.floor(gz)));
  const at = (ix: number, iy: number, iz: number) => sdf[idOf(field.nx, field.ny, ix, iy, iz)];
  const c00 = at(x0, y0, z0) * (1 - tx) + at(x1, y0, z0) * tx;
  const c01 = at(x0, y0, z1) * (1 - tx) + at(x1, y0, z1) * tx;
  const c10 = at(x0, y1, z0) * (1 - tx) + at(x1, y1, z0) * tx;
  const c11 = at(x0, y1, z1) * (1 - tx) + at(x1, y1, z1) * tx;
  return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
}

/** Move along the smooth normal by the low-passed drift, so short ripples are not copied back from C4. */
function vertexNormals(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const count = p.length / 3;
  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const nz = new Float32Array(count);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
    const acx = p[c * 3] - p[a * 3], acy = p[c * 3 + 1] - p[a * 3 + 1], acz = p[c * 3 + 2] - p[a * 3 + 2];
    const x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    nx[a] += x; ny[a] += y; nz[a] += z;
    nx[b] += x; ny[b] += y; nz[b] += z;
    nx[c] += x; ny[c] += y; nz[c] += z;
  }
  return { nx, ny, nz };
}

function limitDrift(mesh: Mesh, field: Field, sharp: Float32Array, limitAt: (x: number, z: number) => number) {
  const p = mesh.positions;
  const count = p.length / 3;
  const normals = vertexNormals(mesh);
  const stride = Math.max(1, Math.floor(count / 12000));
  const samples: number[] = [];
  for (let v = 0; v < count; v += stride) samples.push(v);
  const cell = 1;
  const box = bounds(mesh);
  const ox = box.minX - 2, oy = box.minY - 2, oz = box.minZ - 2;
  const nx = Math.max(2, Math.ceil((box.maxX - ox + 2) / cell));
  const ny = Math.max(2, Math.ceil((box.maxY - oy + 2) / cell));
  const nz = Math.max(2, Math.ceil((box.maxZ - oz + 2) / cell));
  const weight = new Float64Array(nx * ny * nz);
  const drift = new Float64Array(nx * ny * nz);
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  for (const v of samples) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const signed = sampleSdf(field, sharp, x, y, z);
    const ix = Math.max(0, Math.min(nx - 1, Math.round((x - ox) / cell)));
    const iy = Math.max(0, Math.min(ny - 1, Math.round((y - oy) / cell)));
    const iz = Math.max(0, Math.min(nz - 1, Math.round((z - oz) / cell)));
    const i = at(ix, iy, iz);
    weight[i] += 1;
    drift[i] += signed;
  }
  const sigma = 3 / cell;
  const blur = (src: Float64Array) => {
    const radius = Math.max(1, Math.ceil(sigma * 2));
    const kernel = gaussianKernel(sigma);
    const k0 = (kernel.length - 1) >> 1;
    const pass = (input: Float64Array, axis: 0 | 1 | 2) => {
      const next = new Float64Array(input.length);
      const n = axis === 0 ? nx : axis === 1 ? ny : nz;
      const aN = axis === 0 ? ny : nx;
      const bN = axis === 2 ? ny : nz;
      const line = new Float64Array(n);
      for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
        for (let t = 0; t < n; t += 1) {
          const x = axis === 0 ? t : a;
          const y = axis === 1 ? t : axis === 0 ? a : b;
          const z = axis === 2 ? t : b;
          line[t] = input[at(x, y, z)];
        }
        for (let t = 0; t < n; t += 1) {
          let acc = 0, w = 0;
          const lo = Math.max(0, t - radius);
          const hi = Math.min(n - 1, t + radius);
          for (let k = lo; k <= hi; k += 1) {
            const wk = kernel[k - t + k0];
            acc += line[k] * wk;
            w += wk;
          }
          const x = axis === 0 ? t : a;
          const y = axis === 1 ? t : axis === 0 ? a : b;
          const z = axis === 2 ? t : b;
          next[at(x, y, z)] = w > 0 ? acc / w : line[t];
        }
      }
      return next;
    };
    return pass(pass(pass(src, 0), 1), 2);
  };
  const wBlur = blur(weight);
  const dBlur = blur(drift);
  const sample = (grid: Float64Array, x: number, y: number, z: number) => {
    const ix = Math.max(0, Math.min(nx - 1, Math.round((x - ox) / cell)));
    const iy = Math.max(0, Math.min(ny - 1, Math.round((y - oy) / cell)));
    const iz = Math.max(0, Math.min(nz - 1, Math.round((z - oz) / cell)));
    return grid[at(ix, iy, iz)];
  };
  let moved = 0;
  for (let v = 0; v < count; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const w = sample(wBlur, x, y, z);
    if (w < 1e-4) continue;
    const signed = sample(dBlur, x, y, z) / w;
    const limit = limitAt(x, z);
    const nl = Math.hypot(normals.nx[v], normals.ny[v], normals.nz[v]) || 1;
    let pull = 0;
    if (signed > limit) pull = -(signed - limit);
    else if (signed < -limit) pull = -signed - limit;
    if (Math.abs(pull) < 0.02) continue;
    pull = Math.max(-2, Math.min(2, pull));
    p[v * 3] = x + (normals.nx[v] / nl) * pull;
    p[v * 3 + 1] = y + (normals.ny[v] / nl) * pull;
    p[v * 3 + 2] = z + (normals.nz[v] / nl) * pull;
    moved += 1;
  }
  return moved;
}

/** Bring only the far tail back to the limit. The rest of the low-pass stays untouched. */
function pullTail(mesh: Mesh, source: Mesh, field: Field, sharp: Float32Array, limitAt: (x: number, z: number) => number) {
  const buckets = faceBuckets(source, 4);
  const p = mesh.positions;
  const count = p.length / 3;
  let moved = 0;
  for (let v = 0; v < count; v += 1) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const limit = limitAt(x, z);
    if (Math.abs(sampleSdf(field, sharp, x, y, z)) <= limit * 0.65) continue;
    const hit = closestPoint(source, buckets, x, y, z);
    if (hit.d <= limit || hit.d > 8) continue;
    const scale = limit / hit.d;
    p[v * 3] = hit.x + (x - hit.x) * scale;
    p[v * 3 + 1] = hit.y + (y - hit.y) * scale;
    p[v * 3 + 2] = hit.z + (z - hit.z) * scale;
    moved += 1;
  }
  return moved;
}

function anchorScale(mesh: Mesh, target: number, minY: number) {
  const volume = meshVolume(mesh);
  if (!volume) return mesh;
  const gap = Math.abs(volume - target) / target;
  if (gap <= 0.03) return mesh;
  const scale = Math.cbrt(target / volume);
  if (scale < 0.98 || scale > 1.02) return mesh;
  const c = center(mesh);
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    p[i] = c.x + (p[i] - c.x) * scale;
    p[i + 1] = minY + (p[i + 1] - minY) * scale;
    p[i + 2] = c.z + (p[i + 2] - c.z) * scale;
  }
  return mesh;
}

/**
 * Short-wave height against the cluster's own 4 ft low-pass.
 * The smooth bulge (scales longer than about 8 ft) is taken out, so the
 * number is the ripple and not the cluster's overall curvature.
 */
function rippleOf(mesh: Mesh) {
  const p = mesh.positions;
  const count = p.length / 3;
  const ix = mesh.indices;
  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const nz = new Float32Array(count);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
    const acx = p[c * 3] - p[a * 3], acy = p[c * 3 + 1] - p[a * 3 + 1], acz = p[c * 3 + 2] - p[a * 3 + 2];
    const x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    nx[a] += x; ny[a] += y; nz[a] += z;
    nx[b] += x; ny[b] += y; nz[b] += z;
    nx[c] += x; ny[c] += y; nz[c] += z;
  }
  const buckets = new Map<string, number[]>();
  const cell = 1;
  const keyOf = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  const keep = Math.max(1, Math.floor(count / 35000));
  for (let v = 0; v < count; v += keep) {
    const key = keyOf(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);
    const list = buckets.get(key);
    if (list) list.push(v); else buckets.set(key, [v]);
  }
  const step = Math.max(1, Math.floor(count / 5000));
  const sigma = 2.75;
  const rad = 8;
  const reach = Math.ceil(rad / cell);
  const samples: { x: number; y: number; z: number; h: number }[] = [];
  for (let v = 0; v < count; v += step) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    const nl = Math.hypot(nx[v], ny[v], nz[v]) || 1;
    const nnx = nx[v] / nl, nny = ny[v] / nl, nnz = nz[v] / nl;
    let sx = 0, sy = 0, sz = 0, wsum = 0;
    const ix0 = Math.floor(x / cell), iy0 = Math.floor(y / cell), iz0 = Math.floor(z / cell);
    for (let dz = -reach; dz <= reach; dz += 1) for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      const list = buckets.get(`${ix0 + dx},${iy0 + dy},${iz0 + dz}`);
      if (!list) continue;
      for (const u of list) {
        const ddx = p[u * 3] - x, ddy = p[u * 3 + 1] - y, ddz = p[u * 3 + 2] - z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 > rad * rad) continue;
        const w = Math.exp(-0.5 * d2 / (sigma * sigma));
        sx += p[u * 3] * w; sy += p[u * 3 + 1] * w; sz += p[u * 3 + 2] * w;
        wsum += w;
      }
    }
    if (wsum < 1e-6) continue;
    const h = (x - sx / wsum) * nnx + (y - sy / wsum) * nny + (z - sz / wsum) * nnz;
    samples.push({ x, y, z, h });
  }
  if (samples.length < 20) return { rms: 0, bandY: 0, bandH: 0 };
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const s of samples) {
    if (s.x < minX) minX = s.x; if (s.y < minY) minY = s.y; if (s.z < minZ) minZ = s.z;
    if (s.x > maxX) maxX = s.x; if (s.y > maxY) maxY = s.y; if (s.z > maxZ) maxZ = s.z;
  }
  const tCell = 0.5;
  const tox = minX - tCell, toy = minY - tCell, toz = minZ - tCell;
  const tnx = Math.max(2, Math.ceil((maxX - tox + tCell) / tCell));
  const tny = Math.max(2, Math.ceil((maxY - toy + tCell) / tCell));
  const tnz = Math.max(2, Math.ceil((maxZ - toz + tCell) / tCell));
  const tAt = (x: number, y: number, z: number) => x + tnx * (y + tny * z);
  const heightSum = new Float64Array(tnx * tny * tnz);
  const heightW = new Float64Array(tnx * tny * tnz);
  for (const s of samples) {
    const ix = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const iy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const iz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const slot = tAt(ix, iy, iz);
    heightSum[slot] += s.h;
    heightW[slot] += 1;
  }
  const blurTrend = (src: Float64Array) => {
    const sigmaCells = 0.75 / tCell;
    const kernel = gaussianKernel(sigmaCells);
    const k0 = (kernel.length - 1) >> 1;
    const radius = k0;
    const pass = (input: Float64Array, axis: 0 | 1 | 2) => {
      const next = new Float64Array(input.length);
      const n = axis === 0 ? tnx : axis === 1 ? tny : tnz;
      const aN = axis === 0 ? tny : tnx;
      const bN = axis === 2 ? tny : tnz;
      const line = new Float64Array(n);
      for (let b = 0; b < bN; b += 1) for (let a = 0; a < aN; a += 1) {
        for (let t = 0; t < n; t += 1) {
          const x = axis === 0 ? t : a;
          const y = axis === 1 ? t : axis === 0 ? a : b;
          const z = axis === 2 ? t : b;
          line[t] = input[tAt(x, y, z)];
        }
        for (let t = 0; t < n; t += 1) {
          let acc = 0, w = 0;
          const lo = Math.max(0, t - radius);
          const hi = Math.min(n - 1, t + radius);
          for (let k = lo; k <= hi; k += 1) {
            const wk = kernel[k - t + k0];
            acc += line[k] * wk;
            w += wk;
          }
          const x = axis === 0 ? t : a;
          const y = axis === 1 ? t : axis === 0 ? a : b;
          const z = axis === 2 ? t : b;
          next[tAt(x, y, z)] = w > 0 ? acc / w : line[t];
        }
      }
      return next;
    };
    return pass(pass(pass(src, 0), 1), 2);
  };
  const trendSum = blurTrend(heightSum);
  const trendW = blurTrend(heightW);
  const residual = new Float64Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const ix = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const iy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const iz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const w = trendW[tAt(ix, iy, iz)];
    const trend = w > 1e-4 ? trendSum[tAt(ix, iy, iz)] / w : 0;
    residual[i] = s.h - trend;
  }
  let sum = 0;
  for (let i = 0; i < residual.length; i += 1) sum += residual[i] * residual[i];
  const rms = residual.length ? Math.sqrt(sum / residual.length) : 0;
  const binStd = (coord: (i: number) => number, width: number) => {
    const bins = new Map<number, { sum: number; n: number }>();
    for (let i = 0; i < residual.length; i += 1) {
      const id = Math.round(coord(i) / width);
      const bin = bins.get(id);
      if (bin) { bin.sum += residual[i]; bin.n += 1; }
      else bins.set(id, { sum: residual[i], n: 1 });
    }
    const means: number[] = [];
    for (const bin of bins.values()) if (bin.n >= 12) means.push(bin.sum / bin.n);
    if (means.length < 3) return 0;
    let m = 0;
    for (const value of means) m += value;
    m /= means.length;
    let v = 0;
    for (const value of means) v += (value - m) ** 2;
    return Math.sqrt(v / means.length);
  };
  const cx = samples.reduce((s, o) => s + o.x, 0) / Math.max(1, samples.length);
  const cz = samples.reduce((s, o) => s + o.z, 0) / Math.max(1, samples.length);
  return {
    rms,
    bandY: binStd((i) => samples[i].y, 1),
    bandH: binStd((i) => Math.atan2(samples[i].x - cx, samples[i].z - cz), Math.PI / 12),
  };
}

function polish(mesh: Mesh, name: string) {
  const box = bounds(mesh);
  const target = meshVolume(mesh);
  const grid = occupy(mesh);
  const field: Field = grid;
  const sharp = sharpSdf(grid.solid, field);
  let sdf = blurGaussian(sharp, field, SIGMA_FT);
  let reach: Int16Array | null = null;
  if (ARM_IDS.has(name)) {
    const mild = blurGaussian(sharp, field, ARM_SIGMA_FT);
    reach = armColumns(grid.solid, field);
    const { nx, ny } = field;
    const mixed = new Float32Array(sdf.length);
    for (let i = 0; i < sdf.length; i += 1) {
      const x = i % nx;
      const z = Math.floor(i / (nx * ny));
      const d = reach[x + nx * z];
      if (d <= 0) mixed[i] = mild[i];
      else if (d < 8) mixed[i] = mild[i] * (1 - d / 8) + sdf[i] * (d / 8);
      else mixed[i] = sdf[i];
    }
    sdf = mixed;
  }
  let best: Mesh | null = null;
  let bestAny: Mesh | null = null;
  let bestScore = Infinity;
  let bestGap = Infinity;
  let lowIso = -0.6, highIso = 1.6;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const iso = (lowIso + highIso) / 2;
    let trial = surfaceNets(field, sdf, iso);
    if (!trial.indices.length) { lowIso = iso; continue; }
    if (signedVolume(trial) < 0) trial = flip(trial);
    trial = largestMesh(weld(trial));
    const volume = meshVolume(trial);
    const y = bounds(trial).minY;
    const gap = Math.abs(volume - target) / target;
    const yGap = Math.abs(y - box.minY);
    const yOk = yGap <= 0.5;
    const score = gap + (yOk ? 0 : yGap);
    if (gap < bestGap) { bestAny = trial; bestGap = gap; }
    if (yOk && score < bestScore) { best = trial; bestScore = score; }
    if (volume > target) highIso = iso; else lowIso = iso;
    if (gap <= 0.03 && yOk) { best = trial; break; }
  }
  if (!best) best = bestAny;
  if (!best) throw new Error("no surface within the height band");
  const floor = bounds(best).minY;
  let meshOut = taubinPasses(best, 24, pinBottom(best, floor));
  if (signedVolume(meshOut) < 0) meshOut = flip(meshOut);
  const limitAt = (x: number, z: number) => {
    if (!reach) return LIMIT_BODY;
    const ix = Math.round((x - field.ox) / CELL);
    const iz = Math.round((z - field.oz) / CELL);
    if (ix < 0 || iz < 0 || ix >= field.nx || iz >= field.nz) return LIMIT_BODY;
    const column = reach[ix + field.nx * iz];
    if (column <= 0) return LIMIT_ARM;
    if (column < 8) return LIMIT_ARM + (LIMIT_BODY - LIMIT_ARM) * (column / 8);
    return LIMIT_BODY;
  };
  if (!process.env.SKIP_CLAMP) {
    limitDrift(meshOut, field, sharp, limitAt);
    meshOut = anchorScale(meshOut, target, bounds(meshOut).minY);
    limitDrift(meshOut, field, sharp, limitAt);
  }
  const landed = bounds(meshOut).minY;
  const floorLimit = box.minY - 0.4;
  const ceilLimit = box.minY + 0.4;
  const dy = landed < floorLimit ? floorLimit - landed : landed > ceilLimit ? ceilLimit - landed : 0;
  if (dy !== 0 && Math.abs(dy) <= 0.5) {
    const pos = meshOut.positions;
    for (let i = 1; i < pos.length; i += 3) pos[i] += dy;
  }
  if (!process.env.SKIP_CLAMP) pullTail(meshOut, mesh, field, sharp, limitAt);
  return meshOut;
}

async function main() {
  const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
  const source = readObj(join(dir, "stage-3-smooth-c4.obj"));
  const parts = componentsOf(source);
  if (parts.length !== ids.length) throw new Error(`Expected ${ids.length} components, found ${parts.length}`);
  const { loadPosedCluster } = await import("../lib/interpretation/lab/walls-test-2/load-clusters");
  const posed = ids.map((id) => center(loadPosedCluster(id)));
  const labels = parts.map((part) => {
    const c = center(part);
    let best = 0, dist = Infinity;
    posed.forEach((point, index) => {
      const d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z);
      if (d < dist) { dist = d; best = index; }
    });
    return ids[best];
  });
  if (new Set(labels).size !== ids.length) throw new Error(`labels collided: ${labels.join(",")}`);
  const probe = process.env.PROBE ?? "";
  const out: Mesh[] = new Array(ids.length);
  const rows = [];
  const startedAll = Date.now();
  for (let index = 0; index < parts.length; index += 1) {
    if (probe && labels[index] !== probe) continue;
    const part = parts[index];
    const started = Date.now();
    const beforeY = bounds(part).minY;
    const beforeVol = meshVolume(part);
    const beforeRipple = rippleOf(part);
    const beforeSpan = spanPlan(part);
    const meshOut = polish(part, labels[index]);
    const afterBox = bounds(meshOut);
    const afterVol = meshVolume(meshOut);
    const dist = maxDistance(part, meshOut);
    const afterRipple = rippleOf(meshOut);
    const row = {
      id: labels[index],
      volumeBefore: Math.round(beforeVol),
      volumeAfter: Math.round(afterVol),
      volumeGap: Math.round(Math.abs(afterVol - beforeVol) / beforeVol * 1000) / 1000,
      minYBefore: Math.round(beforeY * 100) / 100,
      minYAfter: Math.round(afterBox.minY * 100) / 100,
      meanFt: Math.round(dist.mean * 100) / 100,
      maxFt: Math.round(dist.max * 100) / 100,
      rippleBefore: Math.round(beforeRipple.rms * 1000) / 1000,
      rippleAfter: Math.round(afterRipple.rms * 1000) / 1000,
      bandYBefore: Math.round(beforeRipple.bandY * 1000) / 1000,
      bandYAfter: Math.round(afterRipple.bandY * 1000) / 1000,
      bandHBefore: Math.round(beforeRipple.bandH * 1000) / 1000,
      bandHAfter: Math.round(afterRipple.bandH * 1000) / 1000,
      components: componentsOf(meshOut).length,
      openEdges: edgeCensus(meshOut),
      windingOk: signedVolume(meshOut) > 0 && outward(meshOut),
      armSpan: ARM_IDS.has(labels[index]) ? Math.round((spanPlan(meshOut) - beforeSpan) * 100) / 100 : 0,
      seconds: Math.round((Date.now() - started) / 100) / 10,
    };
    rows.push(row);
    out[ids.indexOf(labels[index])] = meshOut;
    console.log(`${row.id} vol ${row.volumeBefore}->${row.volumeAfter} (${row.volumeGap}) y ${row.minYBefore}->${row.minYAfter} ripple ${row.rippleBefore}->${row.rippleAfter} bandY ${row.bandYBefore}->${row.bandYAfter} bandH ${row.bandHBefore}->${row.bandHAfter} max ${row.maxFt} p95 ${Math.round(dist.p95 * 100) / 100} over ${Math.round(dist.over * 1000) / 1000} open ${row.openEdges} parts ${row.components} wind ${row.windingOk} arm ${row.armSpan} ${row.seconds}s`);
  }
  if (probe) return;
  const failed = rows.filter((row) => row.openEdges || row.components !== 1 || !row.windingOk || row.volumeGap > 0.03 || Math.abs(row.minYAfter - row.minYBefore) > 0.5 || row.maxFt > 0.9 || row.rippleAfter > 0.055 || (ARM_IDS.has(row.id) && row.armSpan < -1.25));
  writeFileSync(join(dir, "smooth-c5-report.json"), JSON.stringify({
    sigmaFt: SIGMA_FT,
    armSigmaFt: ARM_SIGMA_FT,
    limitBody: LIMIT_BODY,
    limitArm: LIMIT_ARM,
    lambda: LAMBDA,
    mu: MU,
    seconds: Math.round((Date.now() - startedAll) / 100) / 10,
    rows,
    failed: failed.map((row) => row.id),
  }, null, 2));
  if (failed.length) {
    console.log("GATES", failed.map((row) => `${row.id} gap ${row.volumeGap} y ${row.minYAfter} ripple ${row.rippleAfter} max ${row.maxFt} open ${row.openEdges}`).join(" | "));
    process.exitCode = 1;
    return;
  }
  await writeObj(join(dir, "stage-3-smooth-c5.obj"), mergeMeshes(out));
  console.log(`wrote stage-3-smooth-c5.obj in ${Math.round((Date.now() - startedAll) / 100) / 10}s`);
}

void main();
