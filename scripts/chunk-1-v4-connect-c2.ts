/**
 * Chunk 1 Connect, local joints only.
 * C5 triangles outside each joint stay byte-for-byte. A 0.25 ft field builds
 * the fillet or the organic gap connector, then stitches onto the C5 ring.
 * Does not edit chunks.json.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeMeshes, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const CELL = 0.25;
const BRIDGES = new Set(["P19", "P20", "P24", "P25", "P26", "P33"]);
const ids = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];

type Joint = {
  pair: string; a: string; b: string;
  ax: number; ay: number; az: number; bx: number; by: number; bz: number;
  gap: number; x: number; y: number; z: number;
  width: number; height: number; bridge: boolean;
  bow: number;
};

function idOf(nx: number, ny: number, x: number, y: number, z: number) {
  return x + nx * (y + ny * z);
}

function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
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
    const tmp = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = tmp;
  }
  return { positions: mesh.positions, indices };
}

function weld(mesh: Mesh, tol: number): Mesh {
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

function edgeCensus(mesh: Mesh) {
  const ix = mesh.indices;
  const map = new Map<string, number>();
  for (let i = 0; i < ix.length; i += 3) {
    const tri = [ix[i], ix[i + 1], ix[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const count of map.values()) if (count === 1) open += 1;
  return open;
}

function openEdgeList(mesh: Mesh) {
  const ix = mesh.indices;
  const map = new Map<string, number>();
  for (let i = 0; i < ix.length; i += 3) {
    const tri = [ix[i], ix[i + 1], ix[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
  }
  const edges: [number, number][] = [];
  for (const [key, count] of map) if (count === 1) {
    const [a, b] = key.split(",").map(Number);
    edges.push([a, b]);
  }
  return edges;
}

function distPointSeg(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const ab2 = abx * abx + aby * aby + abz * abz || 1;
  let t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / ab2;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  return Math.hypot(ax + abx * t - px, ay + aby * t - py, az + abz * t - pz);
}

function nearestSamples(a: Mesh, b: Mesh) {
  const pack = (mesh: Mesh) => {
    const p = mesh.positions;
    const fine = 1.6;
    const coarse = 12;
    const picked = new Map<string, number>();
    for (let i = 0; i < p.length / 3; i += 1) {
      const key = `${Math.floor(p[i * 3] / fine)},${Math.floor(p[i * 3 + 1] / fine)},${Math.floor(p[i * 3 + 2] / fine)}`;
      if (!picked.has(key)) picked.set(key, i);
    }
    const buckets = new Map<string, number[]>();
    for (const index of picked.values()) {
      const key = `${Math.floor(p[index * 3] / coarse)},${Math.floor(p[index * 3 + 1] / coarse)},${Math.floor(p[index * 3 + 2] / coarse)}`;
      const list = buckets.get(key);
      if (list) { if (list.length < 64) list.push(index); }
      else buckets.set(key, [index]);
    }
    return { p, buckets };
  };
  const A = pack(a), B = pack(b);
  let best = Infinity, ia = 0, ib = 0;
  for (const [key, listA] of A.buckets) {
    const [cx, cy, cz] = key.split(",").map(Number);
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const listB = B.buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!listB) continue;
      for (const i of listA) for (const j of listB) {
        const d = Math.hypot(B.p[j * 3] - A.p[i * 3], B.p[j * 3 + 1] - A.p[i * 3 + 1], B.p[j * 3 + 2] - A.p[i * 3 + 2]);
        if (d < best) { best = d; ia = i; ib = j; }
      }
    }
  }
  return {
    ax: A.p[ia * 3], ay: A.p[ia * 3 + 1], az: A.p[ia * 3 + 2],
    bx: B.p[ib * 3], by: B.p[ib * 3 + 1], bz: B.p[ib * 3 + 2],
    gap: best,
  };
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

type Field = { ox: number; oy: number; oz: number; nx: number; ny: number; nz: number; sdf: Float32Array; cell: number };

function surfaceNets(field: Field): Mesh {
  const { nx, ny, nz, ox, oy, oz, sdf, cell } = field;
  const vertOf = new Int32Array(nx * ny * nz);
  vertOf.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = (x: number, y: number, z: number) => sdf[idOf(nx, ny, x, y, z)];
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
  const lookup = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vertOf[idOf(nx, ny, x, y, z)];
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x + 1, y, z) < 0)) continue;
    quad(lookup(x, y - 1, z - 1), lookup(x, y, z - 1), lookup(x, y, z), lookup(x, y - 1, z), x, y, z);
  }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y + 1, z) < 0)) continue;
    quad(lookup(x - 1, y, z - 1), lookup(x, y, z - 1), lookup(x, y, z), lookup(x - 1, y, z), x, y, z);
  }
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if ((corner(x, y, z) < 0) === (corner(x, y, z + 1) < 0)) continue;
    quad(lookup(x - 1, y - 1, z), lookup(x, y - 1, z), lookup(x, y, z), lookup(x - 1, y, z), x, y, z);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function frameOf(dx: number, dy: number, dz: number) {
  let ux = -dx * dy, uy = 1 - dy * dy, uz = -dz * dy;
  if (Math.hypot(ux, uy, uz) < 0.25) { ux = 1 - dx * dx; uy = -dy * dx; uz = -dz * dx; }
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const sx = dy * uz - dz * uy, sy = dz * ux - dx * uz, sz = dx * uy - dy * ux;
  return { ux, uy, uz, sx, sy, sz };
}

function curvePoint(joint: Joint, t: number) {
  let dx = joint.bx - joint.ax, dy = joint.by - joint.ay, dz = joint.bz - joint.az;
  const len = Math.hypot(dx, dy, dz) || 1;
  dx /= len; dy /= len; dz /= len;
  const { ux, uy, uz, sx, sy, sz } = frameOf(dx, dy, dz);
  const inset = 2.6;
  if (t < 0) {
    return {
      x: joint.ax + dx * (t * inset), y: joint.ay + dy * (t * inset), z: joint.az + dz * (t * inset),
      dx, dy, dz, ux, uy, uz, sx, sy, sz,
    };
  }
  if (t > 1) {
    return {
      x: joint.bx + dx * ((t - 1) * inset), y: joint.by + dy * ((t - 1) * inset), z: joint.bz + dz * ((t - 1) * inset),
      dx, dy, dz, ux, uy, uz, sx, sy, sz,
    };
  }
  const env = Math.sin(Math.PI * t);
  const bow = joint.bow * env;
  const lift = joint.bow * 0.38 * Math.sin(2 * Math.PI * t) * env;
  return {
    x: joint.ax + (joint.bx - joint.ax) * t + sx * bow + ux * lift,
    y: joint.ay + (joint.by - joint.ay) * t + sy * bow + uy * lift,
    z: joint.az + (joint.bz - joint.az) * t + sz * bow + uz * lift,
    dx, dy, dz, ux, uy, uz, sx, sy, sz,
  };
}

function sectionRadius(joint: Joint, t: number, ang: number, rw: number, rh: number) {
  const base = (rw * rh) / Math.hypot(rh * Math.cos(ang), rw * Math.sin(ang));
  const bump = 1
    + 0.18 * (0.5 + 0.5 * Math.sin(3 * ang + t * 7.2 + joint.bow))
    + 0.1 * (0.5 + 0.5 * Math.sin(t * Math.PI * 2.4 + ang * 0.5));
  return base * bump;
}

function tubeDistance(joint: Joint, px: number, py: number, pz: number, rw: number, rh: number) {
  let best = Infinity;
  const samples = 28;
  let prev = curvePoint(joint, -1);
  for (let i = 1; i <= samples; i += 1) {
    const t = -1 + (2 * i) / samples;
    const cur = curvePoint(joint, t);
    const abx = cur.x - prev.x, aby = cur.y - prev.y, abz = cur.z - prev.z;
    const ab2 = abx * abx + aby * aby + abz * abz || 1;
    let u = ((px - prev.x) * abx + (py - prev.y) * aby + (pz - prev.z) * abz) / ab2;
    if (u < 0) u = 0; else if (u > 1) u = 1;
    const qx = px - (prev.x + abx * u), qy = py - (prev.y + aby * u), qz = pz - (prev.z + abz * u);
    const w = qx * cur.sx + qy * cur.sy + qz * cur.sz;
    const h = qx * cur.ux + qy * cur.uy + qz * cur.uz;
    const ang = Math.atan2(h, w);
    const tt = -1 + (2 * (i - 1 + u)) / samples;
    const r = sectionRadius(joint, Math.max(0, Math.min(1, (tt + 1) / 2)), ang, rw, rh);
    const d = Math.hypot(w, h) - r;
    if (d < best) best = d;
    prev = cur;
  }
  return best;
}

function smin(a: number, b: number, k: number) {
  const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (b - a) / k));
  return a * (1 - h) + b * h - k * h * (1 - h);
}

function sampleField(field: Field, x: number, y: number, z: number) {
  const fx = (x - field.ox) / field.cell;
  const fy = (y - field.oy) / field.cell;
  const fz = (z - field.oz) / field.cell;
  const x0 = Math.max(0, Math.min(field.nx - 1, Math.round(fx)));
  const y0 = Math.max(0, Math.min(field.ny - 1, Math.round(fy)));
  const z0 = Math.max(0, Math.min(field.nz - 1, Math.round(fz)));
  return field.sdf[idOf(field.nx, field.ny, x0, y0, z0)];
}

function localRadius(field: Field, joint: Joint, end: "a" | "b", toward: { x: number; y: number; z: number }) {
  const ox = end === "a" ? joint.ax : joint.bx;
  const oy = end === "a" ? joint.ay : joint.by;
  const oz = end === "a" ? joint.az : joint.bz;
  let dx = toward.x - ox, dy = toward.y - oy, dz = toward.z - oz;
  const len = Math.hypot(dx, dy, dz) || 1;
  dx /= len; dy /= len; dz /= len;
  let best = 0;
  for (const step of [2, 3, 4, 5]) {
    const value = sampleField(field, ox + dx * step, oy + dy * step, oz + dz * step);
    if (value < 0) best = Math.max(best, -value);
  }
  return Math.max(1.2, best);
}

function buildField(mesh: Mesh, joint: Joint, reach: number) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let t = -1; t <= 2; t += 0.25) {
    const p = curvePoint(joint, t);
    if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y; if (p.z < minZ) minZ = p.z;
    if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y; if (p.z > maxZ) maxZ = p.z;
  }
  minX -= reach; minY -= reach; minZ -= reach;
  maxX += reach; maxY += reach; maxZ += reach;
  const ox = Math.floor(minX / CELL) * CELL;
  const oy = Math.floor(minY / CELL) * CELL;
  const oz = Math.floor(minZ / CELL) * CELL;
  const nx = Math.ceil((maxX - ox) / CELL) + 1;
  const ny = Math.ceil((maxY - oy) / CELL) + 1;
  const nz = Math.ceil((maxZ - oz) / CELL) + 1;
  if (nx * ny * nz > 2_800_000) throw new Error(`${joint.pair} grid ${nx}x${ny}x${nz}`);
  const at = (x: number, y: number, z: number) => idOf(nx, ny, x, y, z);
  const p = mesh.positions, ix = mesh.indices;
  const triCell = 2;
  const buckets = new Map<string, number[]>();
  const tris: number[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const ax = p[ix[t] * 3], ay = p[ix[t] * 3 + 1], az = p[ix[t] * 3 + 2];
    const bx = p[ix[t + 1] * 3], by = p[ix[t + 1] * 3 + 1], bz = p[ix[t + 1] * 3 + 2];
    const cx = p[ix[t + 2] * 3], cy = p[ix[t + 2] * 3 + 1], cz = p[ix[t + 2] * 3 + 2];
    const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3;
    if (distPointSeg(mx, my, mz, joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz) > reach + 3) continue;
    const id = tris.length / 12;
    const nx0 = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny0 = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz0 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    tris.push(ax, ay, az, bx, by, bz, cx, cy, cz, nx0, ny0, nz0);
    const key = `${Math.floor(mx / triCell)},${Math.floor(my / triCell)},${Math.floor(mz / triCell)}`;
    const list = buckets.get(key);
    if (list) list.push(id); else buckets.set(key, [id]);
  }
  const sdf = new Float32Array(nx * ny * nz);
  sdf.fill(30);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    const px = ox + x * CELL, py = oy + y * CELL, pz = oz + z * CELL;
    const cx0 = Math.floor(px / triCell), cy0 = Math.floor(py / triCell), cz0 = Math.floor(pz / triCell);
    let best = 30, sign = 1;
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = buckets.get(`${cx0 + dx},${cy0 + dy},${cz0 + dz}`);
      if (!list) continue;
      for (const id of list) {
        const o = id * 12;
        const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
        const bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5];
        const cx = tris[o + 6], cy = tris[o + 7], cz = tris[o + 8];
        const abx = bx - ax, aby = by - ay, abz = bz - az;
        const acx = cx - ax, acy = cy - ay, acz = cz - az;
        const apx = px - ax, apy = py - ay, apz = pz - az;
        const d1 = abx * apx + aby * apy + abz * apz;
        const d2 = acx * apx + acy * apy + acz * apz;
        let qx = ax, qy = ay, qz = az;
        if (d1 <= 0 && d2 <= 0) { /* vertex a */ }
        else {
          const bpx = px - bx, bpy = py - by, bpz = pz - bz;
          const d3 = abx * bpx + aby * bpy + abz * bpz;
          const d4 = acx * bpx + acy * bpy + acz * bpz;
          const vc = d1 * d4 - d3 * d2;
          if (d3 >= 0 && d4 <= d3) { qx = bx; qy = by; qz = bz; }
          else if (vc <= 0 && d1 >= 0 && d3 <= 0) {
            const v = d1 / (d1 - d3);
            qx = ax + abx * v; qy = ay + aby * v; qz = az + abz * v;
          } else {
            const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
            const d5 = abx * cpx + aby * cpy + abz * cpz;
            const d6 = acx * cpx + acy * cpy + acz * cpz;
            const vb = d5 * d2 - d1 * d6;
            const va = d3 * d6 - d5 * d4;
            if (d6 >= 0 && d5 <= d6) { qx = cx; qy = cy; qz = cz; }
            else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
              const w = d2 / (d2 - d6);
              qx = ax + acx * w; qy = ay + acy * w; qz = az + acz * w;
            } else if (va <= 0 && d4 >= d3 && d5 >= d6) {
              const w = (d4 - d3) / ((d4 - d3) + (d5 - d6) || 1);
              qx = bx + (cx - bx) * w; qy = by + (cy - by) * w; qz = bz + (cz - bz) * w;
            } else {
              const denom = 1 / (va + vb + vc || 1);
              const v = vb * denom, w = vc * denom;
              qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w;
            }
          }
        }
        const ddx = px - qx, ddy = py - qy, ddz = pz - qz;
        const dist = Math.hypot(ddx, ddy, ddz);
        if (dist < best) {
          best = dist;
          sign = ddx * tris[o + 9] + ddy * tris[o + 10] + ddz * tris[o + 11] < 0 ? -1 : 1;
        }
      }
    }
    sdf[at(x, y, z)] = sign * best;
  }
  const jx = Math.round((joint.ax - ox) / CELL), jy = Math.round((joint.ay - oy) / CELL), jz = Math.round((joint.az - oz) / CELL);
  console.log(`tris ${tris.length / 12} jointCell ${jx} ${jy} ${jz} sdf ${jx >= 0 && jx < nx && jy >= 0 && jy < ny && jz >= 0 && jz < nz ? sdf[at(jx, jy, jz)] : "out"}`);
  return { ox, oy, oz, nx, ny, nz, sdf, cell: CELL };
}

function blurNear(field: Field, joint: Joint, reach: number) {
  const { nx, ny, nz, sdf } = field;
  const at = (x: number, y: number, z: number) => idOf(nx, ny, x, y, z);
  const sigma = 2.75 / CELL;
  const radius = Math.max(1, Math.ceil(sigma * 2));
  const kernel = new Float64Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const weight = Math.exp(-0.5 * (i / sigma) ** 2);
    kernel[i + radius] = weight;
    sum += weight;
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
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
        line[t] = input[at(x, y, z)];
      }
      for (let t = 0; t < n; t += 1) {
        let acc = 0, w = 0;
        const lo = Math.max(0, t - radius), hi = Math.min(n - 1, t + radius);
        for (let k = lo; k <= hi; k += 1) {
          const wk = kernel[k - t + radius];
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
  const blurred = blurAxis(blurAxis(blurAxis(sdf, 0), 1), 2);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    const px = field.ox + x * CELL, py = field.oy + y * CELL, pz = field.oz + z * CELL;
    const d = distPointSeg(px, py, pz, joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz);
    let w = 0;
    if (d < reach - 3.4) w = 1;
    else if (d < reach - 0.9) w = (reach - 0.9 - d) / 2.5;
    const i = at(x, y, z);
    sdf[i] = sdf[i] * (1 - w) + blurred[i] * w;
  }
}

function selectFaces(mesh: Mesh, joint: Joint, inside: boolean, limit: number): Mesh {
  const p = mesh.positions, ix = mesh.indices;
  const map = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t], b = ix[t + 1], c = ix[t + 2];
    const x = (p[a * 3] + p[b * 3] + p[c * 3]) / 3;
    const y = (p[a * 3 + 1] + p[b * 3 + 1] + p[c * 3 + 1]) / 3;
    const z = (p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3;
    const d = distPointSeg(x, y, z, joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz);
    if (inside ? d >= limit : d < limit) continue;
    for (const vertex of [a, b, c]) {
      let next = map.get(vertex);
      if (next === undefined) {
        next = positions.length / 3;
        map.set(vertex, next);
        positions.push(p[vertex * 3], p[vertex * 3 + 1], p[vertex * 3 + 2]);
      }
      indices.push(next);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function snapRing(kept: Mesh, added: Mesh, joint: Joint, reach: number) {
  const kp = kept.positions;
  const cell = 1;
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < kp.length / 3; i += 1) {
    const d = distPointSeg(kp[i * 3], kp[i * 3 + 1], kp[i * 3 + 2], joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz);
    if (d < reach - 2.4 || d > reach + 0.8) continue;
    const key = `${Math.floor(kp[i * 3] / cell)},${Math.floor(kp[i * 3 + 1] / cell)},${Math.floor(kp[i * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(i); else buckets.set(key, [i]);
  }
  const pos = added.positions;
  for (let i = 0; i < pos.length / 3; i += 1) {
    const d = distPointSeg(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz);
    if (d < reach - 1.8 || d > reach + 0.4) continue;
    const cx = Math.floor(pos[i * 3] / cell), cy = Math.floor(pos[i * 3 + 1] / cell), cz = Math.floor(pos[i * 3 + 2] / cell);
    let best = 1.5;
    let bx = pos[i * 3], by = pos[i * 3 + 1], bz = pos[i * 3 + 2];
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const j of list) {
        const dd = Math.hypot(kp[j * 3] - pos[i * 3], kp[j * 3 + 1] - pos[i * 3 + 1], kp[j * 3 + 2] - pos[i * 3 + 2]);
        if (dd < best) { best = dd; bx = kp[j * 3]; by = kp[j * 3 + 1]; bz = kp[j * 3 + 2]; }
      }
    }
    if (best < 1.5) { pos[i * 3] = bx; pos[i * 3 + 1] = by; pos[i * 3 + 2] = bz; }
  }
}

function sealShort(mesh: Mesh, kept: Mesh) {
  const q = (x: number, y: number, z: number) => `${Math.round(x / 1e-4)},${Math.round(y / 1e-4)},${Math.round(z / 1e-4)}`;
  const keys = new Set<string>();
  const kp = kept.positions;
  for (let i = 0; i < kp.length / 3; i += 1) keys.add(q(kp[i * 3], kp[i * 3 + 1], kp[i * 3 + 2]));
  const pos = Float32Array.from(mesh.positions);
  for (const [a, b] of openEdgeList(mesh)) {
    const d = Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]);
    if (d > 2) continue;
    const aKept = keys.has(q(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]));
    const bKept = keys.has(q(pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]));
    const move = aKept && !bKept ? b : bKept && !aKept ? a : !aKept && !bKept ? b : -1;
    const stay = move === a ? b : a;
    if (move < 0) continue;
    pos[move * 3] = pos[stay * 3];
    pos[move * 3 + 1] = pos[stay * 3 + 1];
    pos[move * 3 + 2] = pos[stay * 3 + 2];
  }
  let current = weld({ positions: pos, indices: mesh.indices }, 1e-4);
  const indices = Array.from(current.indices);
  const p = current.positions;
  const cell = 1;
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < p.length / 3; i += 1) {
    const key = `${Math.floor(p[i * 3] / cell)},${Math.floor(p[i * 3 + 1] / cell)},${Math.floor(p[i * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(i); else buckets.set(key, [i]);
  }
  for (const [a, b] of openEdgeList(current)) {
    const mx = (p[a * 3] + p[b * 3]) / 2, my = (p[a * 3 + 1] + p[b * 3 + 1]) / 2, mz = (p[a * 3 + 2] + p[b * 3 + 2]) / 2;
    const cx = Math.floor(mx / cell), cy = Math.floor(my / cell), cz = Math.floor(mz / cell);
    let best = 1.4, bi = -1;
    for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const j of list) {
        if (j === a || j === b) continue;
        const da = Math.hypot(p[j * 3] - p[a * 3], p[j * 3 + 1] - p[a * 3 + 1], p[j * 3 + 2] - p[a * 3 + 2]);
        const db = Math.hypot(p[j * 3] - p[b * 3], p[j * 3 + 1] - p[b * 3 + 1], p[j * 3 + 2] - p[b * 3 + 2]);
        if (da < 0.12 || db < 0.12) continue;
        const dd = Math.hypot(p[j * 3] - mx, p[j * 3 + 1] - my, p[j * 3 + 2] - mz);
        if (dd < best) { best = dd; bi = j; }
      }
    }
    if (bi >= 0) indices.push(a, b, bi);
  }
  for (let pass = 0; pass < 40; pass += 1) {
    const edges = openEdgeList({ positions: p, indices: Uint32Array.from(indices) });
    if (!edges.length) break;
    const nbr = new Map<number, number[]>();
    const link = (a: number, b: number) => {
      const list = nbr.get(a);
      if (list) list.push(b); else nbr.set(a, [b]);
    };
    for (const [a, b] of edges) { link(a, b); link(b, a); }
    const extra: number[] = [];
    const seen = new Set<string>();
    for (const [a, b] of edges) {
      for (const c of nbr.get(a) ?? []) {
        if (c === b) continue;
        const d = Math.hypot(p[c * 3] - p[b * 3], p[c * 3 + 1] - p[b * 3 + 1], p[c * 3 + 2] - p[b * 3 + 2]);
        if (d > 2.4) continue;
        const key = [a, b, c].sort((x, y) => x - y).join(",");
        if (seen.has(key)) continue;
        seen.add(key);
        extra.push(c, a, b);
        break;
      }
    }
    if (!extra.length) break;
    indices.push(...extra);
  }
  let sealed = weld({ positions: p, indices: Uint32Array.from(indices) }, 1e-4);
  for (let pass = 0; pass < 8; pass += 1) {
    const sp = Float32Array.from(sealed.positions);
    let moved = false;
    for (const [a, b] of openEdgeList(sealed)) {
      const d = Math.hypot(sp[a * 3] - sp[b * 3], sp[a * 3 + 1] - sp[b * 3 + 1], sp[a * 3 + 2] - sp[b * 3 + 2]);
      if (d > 2) continue;
      sp[b * 3] = sp[a * 3];
      sp[b * 3 + 1] = sp[a * 3 + 1];
      sp[b * 3 + 2] = sp[a * 3 + 2];
      moved = true;
    }
    if (!moved) break;
    sealed = weld({ positions: sp, indices: sealed.indices }, 1e-4);
  }
  return sealed;
}

function capHoles(mesh: Mesh, nKept: number) {
  const pos = Float32Array.from(mesh.positions);
  for (let pass = 0; pass < 3; pass += 1) {
    const edges = openEdgeList({ positions: pos, indices: mesh.indices });
    if (!edges.length) break;
    const open = new Uint8Array(pos.length / 3);
    for (const [a, b] of edges) { open[a] = 1; open[b] = 1; }
    const cell = 0.7;
    const buckets = new Map<string, number[]>();
    for (let i = 0; i < open.length; i += 1) {
      const key = `${Math.floor(pos[i * 3] / cell)},${Math.floor(pos[i * 3 + 1] / cell)},${Math.floor(pos[i * 3 + 2] / cell)}`;
      const list = buckets.get(key);
      if (list) list.push(i); else buckets.set(key, [i]);
    }
    for (let i = 0; i < open.length; i += 1) {
      if (!open[i] || i < nKept) continue;
      const cx = Math.floor(pos[i * 3] / cell), cy = Math.floor(pos[i * 3 + 1] / cell), cz = Math.floor(pos[i * 3 + 2] / cell);
      let best = 0.7, bx = pos[i * 3], by = pos[i * 3 + 1], bz = pos[i * 3 + 2], pinned = false;
      for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (!list) continue;
        for (const j of list) {
          if (j === i) continue;
          const dd = Math.hypot(pos[j * 3] - pos[i * 3], pos[j * 3 + 1] - pos[i * 3 + 1], pos[j * 3 + 2] - pos[i * 3 + 2]);
          const prefer = j < nKept;
          if (dd < best || (prefer && !pinned && dd < 0.7)) {
            if (dd < best || prefer) { best = dd; bx = pos[j * 3]; by = pos[j * 3 + 1]; bz = pos[j * 3 + 2]; pinned = prefer; }
          }
        }
      }
      if (best < 0.7) { pos[i * 3] = bx; pos[i * 3 + 1] = by; pos[i * 3 + 2] = bz; }
    }
  }
  let current = weld({ positions: pos, indices: mesh.indices }, 1e-4);
  for (let pass = 0; pass < 3; pass += 1) {
    const edges = openEdgeList(current);
    if (!edges.length) break;
    const p = current.positions;
    const open = new Uint8Array(p.length / 3);
    for (const [a, b] of edges) { open[a] = 1; open[b] = 1; }
    const cell = 1;
    const buckets = new Map<string, number[]>();
    for (let i = 0; i < open.length; i += 1) if (open[i]) {
      const key = `${Math.floor(p[i * 3] / cell)},${Math.floor(p[i * 3 + 1] / cell)},${Math.floor(p[i * 3 + 2] / cell)}`;
      const list = buckets.get(key);
      if (list) list.push(i); else buckets.set(key, [i]);
    }
    const extra: number[] = [];
    for (const [a, b] of edges) {
      const mx = (p[a * 3] + p[b * 3]) / 2, my = (p[a * 3 + 1] + p[b * 3 + 1]) / 2, mz = (p[a * 3 + 2] + p[b * 3 + 2]) / 2;
      const cx = Math.floor(mx / cell), cy = Math.floor(my / cell), cz = Math.floor(mz / cell);
      let best = 3, bi = -1;
      for (let dz = -3; dz <= 3; dz += 1) for (let dy = -3; dy <= 3; dy += 1) for (let dx = -3; dx <= 3; dx += 1) {
        const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (!list) continue;
        for (const j of list) {
          if (j === a || j === b) continue;
          const dd = Math.hypot(p[j * 3] - mx, p[j * 3 + 1] - my, p[j * 3 + 2] - mz);
          if (dd < best) { best = dd; bi = j; }
        }
      }
      if (bi >= 0) extra.push(a, b, bi);
    }
    if (!extra.length) break;
    current = {
      positions: current.positions,
      indices: Uint32Array.from([...current.indices, ...extra]),
    };
  }
  return weld(current, 1e-4);
}

function taubin(mesh: Mesh, pin: Float32Array) {
  const count = mesh.positions.length / 3;
  const ix = mesh.indices;
  const degree = new Int32Array(count);
  for (let i = 0; i < ix.length; i += 3) { degree[ix[i]] += 2; degree[ix[i + 1]] += 2; degree[ix[i + 2]] += 2; }
  const off = new Int32Array(count + 1);
  for (let i = 0; i < count; i += 1) off[i + 1] = off[i] + degree[i];
  const nbr = new Int32Array(off[count]);
  const fill = new Int32Array(count);
  const add = (a: number, b: number) => {
    nbr[off[a] + fill[a]] = b; fill[a] += 1;
  };
  for (let i = 0; i < ix.length; i += 3) {
    add(ix[i], ix[i + 1]); add(ix[i + 1], ix[i + 2]); add(ix[i + 2], ix[i]);
    add(ix[i + 1], ix[i]); add(ix[i + 2], ix[i + 1]); add(ix[i], ix[i + 2]);
  }
  let cur = Float32Array.from(mesh.positions);
  const step = (src: Float32Array, lambda: number) => {
    const next = new Float32Array(src.length);
    for (let v = 0; v < count; v += 1) {
      const w = pin[v];
      if (w >= 1 || off[v] === off[v + 1]) {
        next[v * 3] = src[v * 3]; next[v * 3 + 1] = src[v * 3 + 1]; next[v * 3 + 2] = src[v * 3 + 2];
        continue;
      }
      let x = 0, y = 0, z = 0, n = 0;
      for (let k = off[v]; k < off[v + 1]; k += 1) {
        const u = nbr[k] * 3;
        x += src[u]; y += src[u + 1]; z += src[u + 2];
        n += 1;
      }
      const inv = 1 / n;
      const sx = src[v * 3] + lambda * (x * inv - src[v * 3]);
      const sy = src[v * 3 + 1] + lambda * (y * inv - src[v * 3 + 1]);
      const sz = src[v * 3 + 2] + lambda * (z * inv - src[v * 3 + 2]);
      next[v * 3] = sx * (1 - w) + src[v * 3] * w;
      next[v * 3 + 1] = sy * (1 - w) + src[v * 3 + 1] * w;
      next[v * 3 + 2] = sz * (1 - w) + src[v * 3 + 2] * w;
    }
    return next;
  };
  for (let i = 0; i < 5; i += 1) {
    cur = step(cur, 0.5);
    cur = step(cur, -0.53);
  }
  return { positions: cur, indices: mesh.indices };
}

function makeDistance(mesh: Mesh, joint: Joint, reach: number) {
  const p = mesh.positions, ix = mesh.indices;
  const count = p.length / 3;
  const nx = new Float32Array(count), ny = new Float32Array(count), nz = new Float32Array(count);
  const cell = 1.2;
  const buckets = new Map<string, number[]>();
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t], b = ix[t + 1], c = ix[t + 2];
    const mx = (p[a * 3] + p[b * 3] + p[c * 3]) / 3;
    const my = (p[a * 3 + 1] + p[b * 3 + 1] + p[c * 3 + 1]) / 3;
    const mz = (p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3;
    if (distPointSeg(mx, my, mz, joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz) > reach + 4) continue;
    const abx = p[b * 3] - p[a * 3], aby = p[b * 3 + 1] - p[a * 3 + 1], abz = p[b * 3 + 2] - p[a * 3 + 2];
    const acx = p[c * 3] - p[a * 3], acy = p[c * 3 + 1] - p[a * 3 + 1], acz = p[c * 3 + 2] - p[a * 3 + 2];
    const x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    nx[a] += x; ny[a] += y; nz[a] += z;
    nx[b] += x; ny[b] += y; nz[b] += z;
    nx[c] += x; ny[c] += y; nz[c] += z;
    for (const v of [a, b, c]) {
      const key = `${Math.floor(p[v * 3] / cell)},${Math.floor(p[v * 3 + 1] / cell)},${Math.floor(p[v * 3 + 2] / cell)}`;
      const list = buckets.get(key);
      if (list) { if (list[list.length - 1] !== v) list.push(v); }
      else buckets.set(key, [v]);
    }
  }
  return (x: number, y: number, z: number) => {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let best = 6, vx = x, vy = y, vz = z, nnx = 0, nny = 0, nnz = 1;
    for (let dz = -4; dz <= 4; dz += 1) for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) {
      const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const v of list) {
        const d = Math.hypot(p[v * 3] - x, p[v * 3 + 1] - y, p[v * 3 + 2] - z);
        if (d < best) {
          best = d; vx = p[v * 3]; vy = p[v * 3 + 1]; vz = p[v * 3 + 2];
          nnx = nx[v]; nny = ny[v]; nnz = nz[v];
        }
      }
    }
    if (best >= 6) return 6;
    const sign = (x - vx) * nnx + (y - vy) * nny + (z - vz) * nnz < 0 ? -1 : 1;
    return sign * best;
  };
}

function cutSolid(mesh: Mesh, joint: Joint, filletR: number, rw: number, rh: number, mx: number, my: number, mz: number): Mesh {
  const p = mesh.positions, ix = mesh.indices;
  const map = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  const band = joint.bridge ? Math.max(rw, rh) * 1.35 + 4 : filletR + 1.2;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t], b = ix[t + 1], c = ix[t + 2];
    const x = (p[a * 3] + p[b * 3] + p[c * 3]) / 3;
    const y = (p[a * 3 + 1] + p[b * 3 + 1] + p[c * 3 + 1]) / 3;
    const z = (p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3;
    if (distPointSeg(x, y, z, joint.ax, joint.ay, joint.az, joint.bx, joint.by, joint.bz) <= band) {
      const inside = joint.bridge
        ? Math.min(Math.hypot(x - joint.ax, y - joint.ay, z - joint.az), Math.hypot(x - joint.bx, y - joint.by, z - joint.bz)) < Math.max(rw, rh) * 0.72
          && tubeDistance(joint, x, y, z, rw, rh) < 0.05
        : Math.hypot(x - mx, y - my, z - mz) < filletR - 0.02;
      if (inside) continue;
    }
    for (const vertex of [a, b, c]) {
      let next = map.get(vertex);
      if (next === undefined) {
        next = positions.length / 3;
        map.set(vertex, next);
        positions.push(p[vertex * 3], p[vertex * 3 + 1], p[vertex * 3 + 2]);
      }
      indices.push(next);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function boundaryLoops(mesh: Mesh) {
  const edges = openEdgeList(mesh);
  const adj = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    const list = adj.get(a);
    if (list) list.push(b); else adj.set(a, [b]);
  };
  for (const [a, b] of edges) { link(a, b); link(b, a); }
  const used = new Set<string>();
  const key = (a: number, b: number) => a < b ? `${a},${b}` : `${b},${a}`;
  const loops: number[][] = [];
  for (const [a, b] of edges) {
    if (used.has(key(a, b))) continue;
    const loop = [a];
    let prev = a, cur = b;
    used.add(key(prev, cur));
    let guard = 0;
    while (cur !== a && guard < edges.length + 2) {
      loop.push(cur);
      const nbrs = adj.get(cur) ?? [];
      const next = nbrs.find((n) => n !== prev && !used.has(key(cur, n))) ?? nbrs.find((n) => n !== prev);
      if (next === undefined || (used.has(key(cur, next)) && next !== a)) break;
      used.add(key(cur, next));
      prev = cur;
      cur = next;
      guard += 1;
    }
    if (cur === a && loop.length >= 3) loops.push(loop);
  }
  return loops;
}

function zipper(p: Float32Array, loopA: number[], loopB: number[]) {
  const n = loopA.length, m = loopB.length;
  let start = 0, best = Infinity;
  const a0 = loopA[0];
  for (let j = 0; j < m; j += 1) {
    const d = Math.hypot(p[loopB[j] * 3] - p[a0 * 3], p[loopB[j] * 3 + 1] - p[a0 * 3 + 1], p[loopB[j] * 3 + 2] - p[a0 * 3 + 2]);
    if (d < best) { best = d; start = j; }
  }
  const tris: number[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    const a1 = loopA[Math.min(i, n - 1) % n];
    const a2 = loopA[(i + 1) % n];
    const b1 = loopB[(start + Math.min(j, m - 1)) % m];
    const b2 = loopB[(start + j + 1) % m];
    const advanceA = i < n && (j >= m || Math.hypot(p[a2 * 3] - p[b1 * 3], p[a2 * 3 + 1] - p[b1 * 3 + 1], p[a2 * 3 + 2] - p[b1 * 3 + 2])
      <= Math.hypot(p[a1 * 3] - p[b2 * 3], p[a1 * 3 + 1] - p[b2 * 3 + 1], p[a1 * 3 + 2] - p[b2 * 3 + 2]));
    if (advanceA) { tris.push(a1, a2, b1); i += 1; }
    else { tris.push(a1, b2, b1); j += 1; }
    if (i + j > n + m + 2) break;
  }
  return tris;
}

function fuseJoint(mesh: Mesh, joint: Joint, centroids: Map<string, { x: number; y: number; z: number }>) {
  const filletR = Math.max(3.2, joint.gap * 0.5 + 1.8);
  const dist = makeDistance(mesh, joint, joint.bridge ? 14 : filletR + 2);
  let rw = 3.5, rh = 4.5;
  if (joint.bridge) {
    const probe = (end: "a" | "b") => {
      const ox = end === "a" ? joint.ax : joint.bx;
      const oy = end === "a" ? joint.ay : joint.by;
      const oz = end === "a" ? joint.az : joint.bz;
      const c = centroids.get(end === "a" ? joint.a : joint.b)!;
      let dx = c.x - ox, dy = c.y - oy, dz = c.z - oz;
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len; dy /= len; dz /= len;
      let best = 1.2;
      for (const step of [2, 3, 4, 5]) {
        const value = dist(ox + dx * step, oy + dy * step, oz + dz * step);
        if (value < 0) best = Math.max(best, -value);
      }
      return best;
    };
    const thin = Math.min(probe("a"), probe("b"));
    rw = Math.max(2.4, thin);
    rh = Math.max(2.8, thin * 1.15);
  }
  joint.width = Math.round((joint.bridge ? rw : filletR) * 2 * 10) / 10;
  joint.height = Math.round((joint.bridge ? rh : filletR) * 2 * 10) / 10;
  const positions: number[] = [];
  const indices: number[] = [];
  const sdfAt: number[] = [];
  if (!joint.bridge) {
    const mx = (joint.ax + joint.bx) / 2, my = (joint.ay + joint.by) / 2, mz = (joint.az + joint.bz) / 2;
    const nu = 56, nv = 28;
    const vid = (u: number, v: number) => v * nu + u;
    for (let v = 0; v <= nv; v += 1) for (let u = 0; u < nu; u += 1) {
      const ang = (u / nu) * Math.PI * 2;
      const pol = (v / nv) * Math.PI;
      const x = mx + filletR * Math.sin(pol) * Math.cos(ang);
      const y = my + filletR * Math.cos(pol);
      const z = mz + filletR * Math.sin(pol) * Math.sin(ang);
      positions.push(x, y, z);
      sdfAt.push(dist(x, y, z));
    }
    for (let v = 0; v < nv; v += 1) for (let u = 0; u < nu; u += 1) {
      const u2 = (u + 1) % nu;
      const a = vid(u, v), b = vid(u2, v), c = vid(u2, v + 1), d = vid(u, v + 1);
      const cx = (positions[a * 3] + positions[b * 3] + positions[c * 3] + positions[d * 3]) / 4;
      const cy = (positions[a * 3 + 1] + positions[b * 3 + 1] + positions[c * 3 + 1] + positions[d * 3 + 1]) / 4;
      const cz = (positions[a * 3 + 2] + positions[b * 3 + 2] + positions[c * 3 + 2] + positions[d * 3 + 2]) / 4;
      if (dist(cx, cy, cz) < -0.15) continue;
      indices.push(a, b, c, a, c, d);
    }
  } else {
    const stations = 42, angles = 28;
    const vid = (s: number, a: number) => s * angles + a;
    for (let s = 0; s <= stations; s += 1) for (let a = 0; a < angles; a += 1) {
      const t = -0.45 + (s / stations) * 1.9;
      const ang = (a / angles) * Math.PI * 2;
      const c = curvePoint(joint, Math.max(-1, Math.min(2, t)));
      const tt = Math.max(0, Math.min(1, (t + 0.15) / 1.3));
      const r = sectionRadius(joint, tt, ang, rw, rh);
      const x = c.x + c.sx * Math.cos(ang) * r + c.ux * Math.sin(ang) * r;
      const y = c.y + c.sy * Math.cos(ang) * r + c.uy * Math.sin(ang) * r;
      const z = c.z + c.sz * Math.cos(ang) * r + c.uz * Math.sin(ang) * r;
      positions.push(x, y, z);
      sdfAt.push(dist(x, y, z));
    }
    for (let s = 0; s < stations; s += 1) for (let a = 0; a < angles; a += 1) {
      const a2 = (a + 1) % angles;
      const a0 = vid(s, a), b0 = vid(s, a2), c0 = vid(s + 1, a2), d0 = vid(s + 1, a);
      indices.push(a0, b0, c0, a0, c0, d0);
    }
  }
  let patch: Mesh = weld({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }, 1e-4);
  const pin = new Float32Array(patch.positions.length / 3);
  const pp0 = patch.positions;
  for (let v = 0; v < pin.length; v += 1) {
    pin[v] = Math.abs(dist(pp0[v * 3], pp0[v * 3 + 1], pp0[v * 3 + 2])) < 0.8 ? 1 : 0;
  }
  patch = taubin(patch, pin);
  const cap = Array.from(patch.indices);
  for (const loop of boundaryLoops(patch)) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const index of loop) {
      x0 = Math.min(x0, patch.positions[index * 3]); x1 = Math.max(x1, patch.positions[index * 3]);
      y0 = Math.min(y0, patch.positions[index * 3 + 1]); y1 = Math.max(y1, patch.positions[index * 3 + 1]);
      z0 = Math.min(z0, patch.positions[index * 3 + 2]); z1 = Math.max(z1, patch.positions[index * 3 + 2]);
    }
    if (Math.hypot(x1 - x0, y1 - y0, z1 - z0) > 3.4 && loop.length > 16) continue;
    for (let i = 1; i < loop.length - 1; i += 1) cap.push(loop[0], loop[i], loop[i + 1]);
  }
  patch = weld({ positions: patch.positions, indices: Uint32Array.from(cap) }, 1e-4);
  const mx = (joint.ax + joint.bx) / 2, my = (joint.ay + joint.by) / 2, mz = (joint.az + joint.bz) / 2;
  const kept = cutSolid(mesh, joint, filletR, rw, rh, mx, my, mz);
  const off = kept.positions.length / 3;
  const joined = new Float32Array(kept.positions.length + patch.positions.length);
  joined.set(kept.positions, 0);
  joined.set(patch.positions, kept.positions.length);
  const base = Array.from(kept.indices);
  for (const index of patch.indices) base.push(index + off);
  const holeLoops = boundaryLoops(kept);
  const patchLoops = boundaryLoops(patch).map((loop) => loop.map((index) => index + off));
  const used = new Set<number>();
  const pairedHoles = new Set<number[]>();
  const options: number[][] = [];
  for (const loopA of holeLoops) {
    let ax = 0, ay = 0, az = 0;
    for (const index of loopA) { ax += joined[index * 3]; ay += joined[index * 3 + 1]; az += joined[index * 3 + 2]; }
    ax /= loopA.length; ay /= loopA.length; az /= loopA.length;
    let best = -1, bestD = Infinity;
    for (let j = 0; j < patchLoops.length; j += 1) {
      if (used.has(j)) continue;
      let bx = 0, by = 0, bz = 0;
      for (const index of patchLoops[j]) { bx += joined[index * 3]; by += joined[index * 3 + 1]; bz += joined[index * 3 + 2]; }
      bx /= patchLoops[j].length; by /= patchLoops[j].length; bz /= patchLoops[j].length;
      const d = Math.hypot(bx - ax, by - ay, bz - az);
      if (d < bestD) { bestD = d; best = j; }
    }
    if (best < 0 || bestD > 12) continue;
    used.add(best);
    pairedHoles.add(loopA);
    options.push(zipper(joined, loopA, patchLoops[best]), zipper(joined, loopA, [...patchLoops[best]].reverse()));
  }
  for (let j = 0; j < patchLoops.length; j += 1) {
    if (used.has(j)) continue;
    const loop = patchLoops[j];
    for (let i = 1; i < loop.length - 1; i += 1) base.push(loop[0], loop[i], loop[i + 1]);
  }
  for (const loop of holeLoops) {
    if (pairedHoles.has(loop)) continue;
    for (let i = 1; i < loop.length - 1; i += 1) base.push(loop[0], loop[i], loop[i + 1]);
  }
  const target = meshVolume(mesh);
  const patchAt = kept.indices.length;
  const pairs = options.length / 2;
  const limit = pairs <= 3 ? 1 << pairs : 1;
  let bestIx = Uint32Array.from(base);
  let bestScore = Infinity;
  const tried: number[] = [];
  for (let flip = 0; flip < 2; flip += 1) for (let mask = 0; mask < limit; mask += 1) {
    const ix = base.slice();
    if (flip) for (let i = patchAt; i < ix.length; i += 3) { const tmp = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = tmp; }
    for (let i = 0; i < pairs; i += 1) ix.push(...options[mask & (1 << i) ? i * 2 + 1 : i * 2]);
    const vol = meshVolume({ positions: joined, indices: Uint32Array.from(ix) });
    tried.push(Math.round(vol));
    const score = Math.abs(vol - target);
    if (score < bestScore) { bestScore = score; bestIx = Uint32Array.from(ix); }
  }
  console.log(`  vol target ${Math.round(target)} tried ${tried.join(",")}`);
  const fusedIx = bestIx;
  const extent = (loop: number[]) => {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const index of loop) {
      x0 = Math.min(x0, joined[index * 3]); x1 = Math.max(x1, joined[index * 3]);
      y0 = Math.min(y0, joined[index * 3 + 1]); y1 = Math.max(y1, joined[index * 3 + 1]);
      z0 = Math.min(z0, joined[index * 3 + 2]); z1 = Math.max(z1, joined[index * 3 + 2]);
    }
    return Math.hypot(x1 - x0, y1 - y0, z1 - z0).toFixed(1);
  };
  console.log(`  holes ${holeLoops.map((loop) => `${loop.length}/${extent(loop)}`).join("+")} patch ${patchLoops.map((loop) => `${loop.length}/${extent(loop)}`).join("+")} paired ${pairs}`);
  let fused = weld({ positions: joined, indices: fusedIx }, 1e-4);
  console.log(`  beforeCracks vol ${Math.round(meshVolume(fused))} open ${edgeCensus(fused)}`);
  const q = (x: number, y: number, z: number) => `${Math.round(x / 1e-4)},${Math.round(y / 1e-4)},${Math.round(z / 1e-4)}`;
  const keptKeys = new Set<string>();
  const kp = kept.positions;
  for (let i = 0; i < kp.length / 3; i += 1) keptKeys.add(q(kp[i * 3], kp[i * 3 + 1], kp[i * 3 + 2]));
  for (let pass = 0; pass < 6; pass += 1) {
    const edges = openEdgeList(fused);
    if (!edges.length) break;
    const sp = Float32Array.from(fused.positions);
    let moved = false;
    for (const [a, b] of edges) {
      const d = Math.hypot(sp[a * 3] - sp[b * 3], sp[a * 3 + 1] - sp[b * 3 + 1], sp[a * 3 + 2] - sp[b * 3 + 2]);
      if (d > 6) continue;
      const aKept = keptKeys.has(q(sp[a * 3], sp[a * 3 + 1], sp[a * 3 + 2]));
      const bKept = keptKeys.has(q(sp[b * 3], sp[b * 3 + 1], sp[b * 3 + 2]));
      if (aKept && bKept) continue;
      const move = aKept ? b : a;
      const stay = move === a ? b : a;
      sp[move * 3] = sp[stay * 3];
      sp[move * 3 + 1] = sp[stay * 3 + 1];
      sp[move * 3 + 2] = sp[stay * 3 + 2];
      moved = true;
    }
    if (!moved) break;
    fused = weld({ positions: sp, indices: fused.indices }, 1e-4);
  }
  for (let pass = 0; pass < 4; pass += 1) {
    const edges = openEdgeList(fused);
    if (!edges.length) break;
    const p = fused.positions;
    const cell = 1;
    const buckets = new Map<string, number[]>();
    for (let i = 0; i < p.length / 3; i += 1) {
      const key = `${Math.floor(p[i * 3] / cell)},${Math.floor(p[i * 3 + 1] / cell)},${Math.floor(p[i * 3 + 2] / cell)}`;
      const list = buckets.get(key);
      if (list) list.push(i); else buckets.set(key, [i]);
    }
    const extra: number[] = [];
    for (const [a, b] of edges) {
      const cx = Math.floor(p[a * 3] / cell), cy = Math.floor(p[a * 3 + 1] / cell), cz = Math.floor(p[a * 3 + 2] / cell);
      let best = 2.2, bi = -1;
      for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
        const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (!list) continue;
        for (const j of list) {
          if (j === a || j === b) continue;
          const da = Math.hypot(p[j * 3] - p[a * 3], p[j * 3 + 1] - p[a * 3 + 1], p[j * 3 + 2] - p[a * 3 + 2]);
          const db = Math.hypot(p[j * 3] - p[b * 3], p[j * 3 + 1] - p[b * 3 + 1], p[j * 3 + 2] - p[b * 3 + 2]);
          if (da < 0.08 || db < 0.08 || da > best) continue;
          best = da; bi = j;
        }
      }
      if (bi >= 0) extra.push(a, b, bi);
    }
    if (!extra.length) break;
    fused = weld({ positions: p, indices: Uint32Array.from([...fused.indices, ...extra]) }, 1e-4);
  }
  if (signedVolume(fused) < 0) fused = flip(fused);
  const left = openEdgeList(fused);
  let maxL = 0;
  for (const [a, b] of left) {
    maxL = Math.max(maxL, Math.hypot(fused.positions[a * 3] - fused.positions[b * 3], fused.positions[a * 3 + 1] - fused.positions[b * 3 + 1], fused.positions[a * 3 + 2] - fused.positions[b * 3 + 2]));
  }
  console.log(`  srcFaces ${mesh.indices.length / 3} keptFaces ${kept.indices.length / 3} openMax ${maxL.toFixed(2)}`);
  return fused;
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

function rippleOf(mesh: Mesh) {
  const p = mesh.positions;
  const count = p.length / 3;
  const ix = mesh.indices;
  const nx = new Float32Array(count), ny = new Float32Array(count), nz = new Float32Array(count);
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
  const keep = Math.max(1, Math.floor(count / 35000));
  for (let v = 0; v < count; v += keep) {
    const key = `${Math.floor(p[v * 3] / cell)},${Math.floor(p[v * 3 + 1] / cell)},${Math.floor(p[v * 3 + 2] / cell)}`;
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
    const h = (x - sx / wsum) * nx[v] / nl + (y - sy / wsum) * ny[v] / nl + (z - sz / wsum) * nz[v] / nl;
    samples.push({ x, y, z, h });
  }
  if (samples.length < 20) return 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const s of samples) {
    if (s.x < minX) minX = s.x; if (s.y < minY) minY = s.y; if (s.z < minZ) minZ = s.z;
    if (s.x > maxX) maxX = s.x; if (s.y > maxY) maxY = s.y; if (s.z > maxZ) maxZ = s.z;
  }
  let tCell = 0.5;
  let tox = 0, toy = 0, toz = 0, tnx = 2, tny = 2, tnz = 2;
  for (let guard = 0; guard < 6; guard += 1) {
    tox = minX - tCell; toy = minY - tCell; toz = minZ - tCell;
    tnx = Math.max(2, Math.ceil((maxX - tox + tCell) / tCell));
    tny = Math.max(2, Math.ceil((maxY - toy + tCell) / tCell));
    tnz = Math.max(2, Math.ceil((maxZ - toz + tCell) / tCell));
    if (tnx * tny * tnz <= 8e6) break;
    tCell *= 1.6;
  }
  const tAt = (x: number, y: number, z: number) => x + tnx * (y + tny * z);
  const heightSum = new Float64Array(tnx * tny * tnz);
  const heightW = new Float64Array(tnx * tny * tnz);
  for (const s of samples) {
    const gx = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const gy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const gz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const slot = tAt(gx, gy, gz);
    heightSum[slot] += s.h; heightW[slot] += 1;
  }
  const kernel = gaussianKernel(0.75 / tCell);
  const k0 = (kernel.length - 1) >> 1;
  const blur = (src: Float64Array) => {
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
          const lo = Math.max(0, t - k0), hi = Math.min(n - 1, t + k0);
          for (let k = lo; k <= hi; k += 1) {
            const wk = kernel[k - t + k0];
            acc += line[k] * wk; w += wk;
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
  const trendSum = blur(heightSum);
  const trendW = blur(heightW);
  let sum = 0;
  for (const s of samples) {
    const gx = Math.max(0, Math.min(tnx - 1, Math.round((s.x - tox) / tCell)));
    const gy = Math.max(0, Math.min(tny - 1, Math.round((s.y - toy) / tCell)));
    const gz = Math.max(0, Math.min(tnz - 1, Math.round((s.z - toz) / tCell)));
    const w = trendW[tAt(gx, gy, gz)];
    const trend = w > 1e-4 ? trendSum[tAt(gx, gy, gz)] / w : 0;
    const residual = s.h - trend;
    sum += residual * residual;
  }
  return Math.sqrt(sum / samples.length);
}

async function main() {
  const started = Date.now();
  const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
  const source = readObj(join(dir, "stage-3-smooth-c5.obj"));
  const parts0 = componentsOf(source);
  if (parts0.length !== ids.length) throw new Error(`Expected ${ids.length} components, found ${parts0.length}`);
  const { loadPosedCluster } = await import("../lib/interpretation/lab/walls-test-2/load-clusters");
  const posed = ids.map((id) => center(loadPosedCluster(id)));
  const labels = parts0.map((part) => {
    const c = center(part);
    let best = 0, dist = Infinity;
    posed.forEach((point, index) => {
      const d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z);
      if (d < dist) { dist = d; best = index; }
    });
    return ids[best];
  });
  if (new Set(labels).size !== ids.length) throw new Error("labels collided");
  const byId = new Map<string, Mesh>();
  const centroids = new Map<string, { x: number; y: number; z: number }>();
  parts0.forEach((part, index) => {
    byId.set(labels[index], part);
    centroids.set(labels[index], center(part));
  });
  const lines = readFileSync(join(dir, "..", "connect-sheet", "pairs.csv"), "utf8").trim().split(/\r?\n/);
  const header = lines[0].split(",");
  const col = (name: string) => header.indexOf(name);
  const joints: Joint[] = [];
  for (const line of lines.slice(1)) {
    const cell = line.split(",");
    const pair = cell[col("pair")];
    const n = Number(pair.slice(1));
    if (!((n >= 1 && n <= 16) || BRIDGES.has(pair))) continue;
    const a = cell[col("clusterA")], b = cell[col("clusterB")];
    const hit = nearestSamples(byId.get(a)!, byId.get(b)!);
    let hash = 0;
    for (const ch of pair) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0;
    joints.push({
      pair, a, b,
      ax: hit.ax, ay: hit.ay, az: hit.az, bx: hit.bx, by: hit.by, bz: hit.bz,
      gap: Math.round(hit.gap * 100) / 100,
      x: Math.round((hit.ax + hit.bx) / 2 * 100) / 100,
      y: Math.round((hit.ay + hit.by) / 2 * 100) / 100,
      z: Math.round((hit.az + hit.bz) / 2 * 100) / 100,
      width: 0, height: 0,
      bridge: BRIDGES.has(pair),
      bow: 1.3 + (hash % 9) * 0.18,
    });
  }
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const p = parent.get(id) ?? id;
    if (p === id) return id;
    const root = find(p);
    parent.set(id, root);
    return root;
  };
  for (const joint of joints) {
    const ra = find(joint.a), rb = find(joint.b);
    if (ra !== rb) parent.set(rb, ra);
  }
  const partOf = new Map<string, Mesh>();
  for (const id of ids) partOf.set(id, byId.get(id)!);
  let order = [...joints.filter((joint) => !joint.bridge), ...joints.filter((joint) => joint.bridge)];
  if (process.env.ONLY) order = order.filter((joint) => joint.pair === process.env.ONLY);
  let worstOpen = 0;
  for (const joint of order) {
    const t0 = Date.now();
    const pa = partOf.get(joint.a)!;
    const pb = partOf.get(joint.b)!;
    const sourceMesh = pa === pb ? pa : mergeMeshes([pa, pb]);
    const members = ids.filter((id) => partOf.get(id) === pa || partOf.get(id) === pb);
    const fused = fuseJoint(sourceMesh, joint, centroids);
    const open = edgeCensus(fused);
    const parts = componentsOf(fused).length;
    worstOpen = Math.max(worstOpen, open);
    for (const id of members) partOf.set(id, fused);
    console.log(`${joint.pair} ${joint.a.split("--")[1]}-${joint.b.split("--")[1]} gap ${joint.gap} bridge ${joint.bridge} w ${joint.width} h ${joint.height} open ${open} parts ${parts} vol ${Math.round(meshVolume(sourceMesh))}->${Math.round(meshVolume(fused))} ${Math.round((Date.now() - t0) / 100) / 10}s`);
  }
  if (process.env.ONLY) {
    const joint = order[0];
    const fused = partOf.get(joint.a)!;
    const before = mergeMeshes([byId.get(joint.a)!, byId.get(joint.b)!]);
    console.log(`only ripple ${Math.round(rippleOf(before) * 1000) / 1000} -> ${Math.round(rippleOf(fused) * 1000) / 1000}`);
    return;
  }
  const seen = new Set<Mesh>();
  const rows: { clusters: string; components: number; openEdges: number; volumeBefore: number; volumeAfter: number; rippleC5: number; ripple: number }[] = [];
  const out: Mesh[] = [];
  for (const id of ids) {
    const mesh = partOf.get(id)!;
    if (seen.has(mesh)) continue;
    seen.add(mesh);
    const members = ids.filter((item) => partOf.get(item) === mesh);
    const before = mergeMeshes(members.map((item) => byId.get(item)!));
    const open = edgeCensus(mesh);
    const components = componentsOf(weld(mesh, 1e-4)).length;
    const rippleC5 = Math.round(rippleOf(before) * 1000) / 1000;
    const ripple = Math.round(rippleOf(mesh) * 1000) / 1000;
    rows.push({
      clusters: members.map((item) => item.split("--")[1]).join(" "),
      components,
      openEdges: open,
      volumeBefore: Math.round(meshVolume(before)),
      volumeAfter: Math.round(meshVolume(mesh)),
      rippleC5,
      ripple,
    });
    out.push(mesh);
    console.log(`group ${rows[rows.length - 1].clusters} parts ${components} open ${open} vol ${rows[rows.length - 1].volumeBefore}->${rows[rows.length - 1].volumeAfter} ripple ${rippleC5}->${ripple}`);
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const failed = rows.filter((row) => row.openEdges !== 0 || row.components !== 1 || row.ripple > 0.06);
  writeFileSync(join(dir, "connect-joints.json"), JSON.stringify({
    pairs: joints.map((joint) => ({
      pair: joint.pair, clusterA: joint.a, clusterB: joint.b,
      x: joint.x, y: joint.y, z: joint.z,
      widthFt: joint.width, heightFt: joint.height, gapFt: joint.gap, bridge: joint.bridge,
    })),
  }, null, 2));
  writeFileSync(join(dir, "connect-c2-report.json"), JSON.stringify({ seconds, worstOpen, rows, failed: failed.map((row) => row.clusters) }, null, 2));
  if (failed.length) {
    console.log("GATES", failed.map((row) => `${row.clusters} open ${row.openEdges} parts ${row.components} ripple ${row.ripple}`).join(" | "));
    process.exitCode = 1;
    return;
  }
  writeObj(join(dir, "stage-3b-connect-c2.obj"), mergeMeshes(out));
  console.log(`wrote stage-3b-connect-c2.obj in ${seconds}s`);
}

void main();
