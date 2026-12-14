/**
 * Iteration 2 carve. Reads carve-settings.json. Writes only in this folder.
 * Outer limit: inner surface of the locked primary sheet. The sheet is not modified.
 */
import { createRequire } from "node:module";
import { createWriteStream, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.cwd();
const settings = JSON.parse(readFileSync(path.join(here, "carve-settings.json"), "utf8"));
const input = settings.inputs;
const abs = (rel) => path.join(root, rel);
const notes = [];
const note = (m) => { notes.push(m); console.log(m); };

function unpackF32(v) { const b = Buffer.from(v, "base64"); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); }
function unpackU32(v) { const b = Buffer.from(v, "base64"); return new Uint32Array(b.buffer, b.byteOffset, b.length / 4); }

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i].z, yj = ring[j].z;
    if (yi > z !== yj > z && x < ((ring[j].x - ring[i].x) * (z - yi)) / ((yj - yi) || 1e-9) + ring[i].x) inside = !inside;
  }
  return inside;
}

function centerLocal(positions) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  const local = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    local[i] = positions[i] - cx; local[i + 1] = positions[i + 1] - minY; local[i + 2] = positions[i + 2] - cz;
  }
  return local;
}
function pose(local, t) {
  const rx = ((t.rotationX ?? 0) * Math.PI) / 180, ry = (-t.rotationY * Math.PI) / 180, rz = ((t.rotationZ ?? 0) * Math.PI) / 180;
  const mx = t.mirror === "x" ? -1 : 1, mz = t.mirror === "z" ? -1 : 1;
  const cxr = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  const out = new Float32Array(local.length);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < local.length; i += 3) {
    const x = local[i] * mx, y = local[i + 1], z = local[i + 2] * mz;
    const x1 = x * cz - y * sz, y1 = x * sz + y * cz;
    const y2 = y1 * cxr - z * sx, z2 = y1 * sx + z * cxr;
    const x3 = t.x + (x1 * cy + z2 * sy), y3 = t.y + y2, z3 = t.z + (-x1 * sy + z2 * cy);
    out[i] = x3; out[i + 1] = y3; out[i + 2] = z3;
    if (x3 < minX) minX = x3; if (y3 < minY) minY = y3; if (z3 < minZ) minZ = z3;
    if (x3 > maxX) maxX = x3; if (y3 > maxY) maxY = y3; if (z3 > maxZ) maxZ = z3;
  }
  return { positions: out, bounds: { minX, maxX, minY, maxY, minZ, maxZ } };
}

function rasterSolid(positions, indices, grid, mask, idMask, idValue) {
  const { nx, ny, nz, minX, minY, minZ, cell } = grid;
  const hits = Array.from({ length: nx * nz }, () => []);
  const tris = indices.length / 3;
  for (let t = 0; t < tris; t++) {
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
    let i0 = Math.floor((Math.min(ax, bx, cx) - minX) / cell);
    let i1 = Math.floor((Math.max(ax, bx, cx) - minX) / cell);
    let k0 = Math.floor((Math.min(az, bz, cz) - minZ) / cell);
    let k1 = Math.floor((Math.max(az, bz, cz) - minZ) / cell);
    if (i1 < 0 || k1 < 0 || i0 >= nx || k0 >= nz) continue;
    i0 = Math.max(0, i0); k0 = Math.max(0, k0); i1 = Math.min(nx - 1, i1); k1 = Math.min(nz - 1, k1);
    const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(den) < 1e-8) continue;
    for (let i = i0; i <= i1; i++) for (let k = k0; k <= k1; k++) {
      const x = minX + (i + 0.5) * cell, z = minZ + (k + 0.5) * cell;
      const w0 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / den;
      const w1 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / den;
      const w2 = 1 - w0 - w1;
      if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
      hits[i + k * nx].push(w0 * ay + w1 * by + w2 * cy);
    }
  }
  let cells = 0;
  for (let col = 0; col < hits.length; col++) {
    const ys = hits[col];
    if (ys.length < 2) continue;
    ys.sort((p, q) => p - q);
    const u = [];
    for (const y of ys) if (!u.length || y - u[u.length - 1] > 1e-3) u.push(y);
    const i = col % nx, k = (col / nx) | 0;
    for (let s = 0; s + 1 < u.length; s += 2) {
      let j0 = Math.floor((u[s] - minY) / cell), j1 = Math.floor((u[s + 1] - minY) / cell);
      if (j1 < 0 || j0 >= ny) continue;
      j0 = Math.max(0, j0); j1 = Math.min(ny - 1, j1);
      for (let j = j0; j <= j1; j++) {
        const y = minY + (j + 0.5) * cell;
        if (y < u[s] || y > u[s + 1]) continue;
        const id = i + nx * (k + nz * j);
        if (!mask[id]) { mask[id] = 1; cells++; }
        if (idMask && !idMask[id]) idMask[id] = idValue;
      }
    }
  }
  return cells;
}

function bfsDist(limit, grid) {
  const { nx, ny, nz } = grid;
  const n = nx * ny * nz;
  const dist = new Uint16Array(n); dist.fill(65535);
  const q = new Int32Array(n); let h = 0, t = 0;
  const id = (i, j, k) => i + nx * (k + nz * j);
  for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const index = id(i, j, k);
    if (!limit[index]) continue;
    const surface = i === 0 || !limit[id(i - 1, j, k)] || i === nx - 1 || !limit[id(i + 1, j, k)]
      || j === 0 || !limit[id(i, j - 1, k)] || j === ny - 1 || !limit[id(i, j + 1, k)]
      || k === 0 || !limit[id(i, j, k - 1)] || k === nz - 1 || !limit[id(i, j, k + 1)];
    if (surface) { dist[index] = 0; q[t++] = index; }
  }
  const nbr = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  while (h < t) {
    const index = q[h++];
    const i = index % nx, rest = (index / nx) | 0, k = rest % nz, j = (rest / nz) | 0, next = dist[index] + 1;
    for (const [di, dj, dk] of nbr) {
      const ni = i + di, nj = j + dj, nk = k + dk;
      if (ni < 0 || nj < 0 || nk < 0 || ni >= nx || nj >= ny || nk >= nz) continue;
      const nb = id(ni, nj, nk);
      if (!limit[nb] || dist[nb] <= next) continue;
      dist[nb] = next; q[t++] = nb;
    }
  }
  return dist;
}

function closestOnTri(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [ax, ay, az];
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [bx, by, bz];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3 || 1); return [ax + abx * v, ay + aby * v, az + abz * v]; }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [cx, cy, cz];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6 || 1); return [ax + acx * w, ay + acy * w, az + acz * w]; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6) || 1);
    return [bx + (cx - bx) * w, by + (cy - by) * w, bz + (cz - bz) * w];
  }
  const den = 1 / (va + vb + vc || 1), v = vb * den, w = vc * den;
  return [ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w];
}

function readPrimary(file) {
  const bytes = readFileSync(file);
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return {
    positions: new Float32Array(copy, 8, vertices * 3),
    indices: new Uint32Array(copy, 8 + vertices * 12, indexCount),
  };
}

function blurSeparable(field, nx, ny, nz, radius, passes) {
  const tmp = new Float32Array(field.length);
  const id = (i, j, k) => i + nx * (k + nz * j);
  const axes = ["x", "y", "z"];
  for (let pass = 0; pass < passes; pass++) {
    for (const axis of axes) {
      if (axis === "x") {
        for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
          let acc = 0, count = 0;
          for (let di = -radius; di <= radius; di++) {
            const ii = i + di; if (ii < 0 || ii >= nx) continue;
            acc += field[id(ii, j, k)]; count++;
          }
          tmp[id(i, j, k)] = acc / count;
        }
      } else if (axis === "y") {
        for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
          let acc = 0, count = 0;
          for (let dj = -radius; dj <= radius; dj++) {
            const jj = j + dj; if (jj < 0 || jj >= ny) continue;
            acc += field[id(i, jj, k)]; count++;
          }
          tmp[id(i, j, k)] = acc / count;
        }
      } else {
        for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
          let acc = 0, count = 0;
          for (let dk = -radius; dk <= radius; dk++) {
            const kk = k + dk; if (kk < 0 || kk >= nz) continue;
            acc += field[id(i, j, kk)]; count++;
          }
          tmp[id(i, j, k)] = acc / count;
        }
      }
      field.set(tmp);
    }
  }
}

function extractSurface(solid, grid, smooth) {
  const { nx, ny, nz, minX, minY, minZ, cell } = grid;
  const cx = nx + 1, cy = ny + 1, cz = nz + 1;
  const corners = cx * cy * cz;
  const field = new Float32Array(corners);
  const cid = (i, j, k) => i + cx * (k + cz * j);
  for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    if (!solid[i + nx * (k + nz * j)]) continue;
    for (let dj = 0; dj <= 1; dj++) for (let dk = 0; dk <= 1; dk++) for (let di = 0; di <= 1; di++) field[cid(i + di, j + dj, k + dk)] = 1;
  }
  const radius = Math.max(1, Math.round(smooth.blurRadiusFt / cell));
  blurSeparable(field, cx, cy, cz, radius, smooth.blurPasses);
  const iso = smooth.iso;
  const cubesX = nx, cubesY = ny, cubesZ = nz;
  const vid = new Int32Array(cubesX * cubesY * cubesZ); vid.fill(-1);
  const positions = [];
  const cv = (i, j, k) => field[cid(i, j, k)];
  const cubeId = (i, j, k) => i + cubesX * (k + cubesZ * j);
  for (let j = 0; j < cubesY; j++) for (let k = 0; k < cubesZ; k++) for (let i = 0; i < cubesX; i++) {
    const c000 = cv(i, j, k), c100 = cv(i + 1, j, k), c010 = cv(i, j + 1, k), c110 = cv(i + 1, j + 1, k);
    const c001 = cv(i, j, k + 1), c101 = cv(i + 1, j, k + 1), c011 = cv(i, j + 1, k + 1), c111 = cv(i + 1, j + 1, k + 1);
    const inside = (c000 >= iso) + (c100 >= iso) + (c010 >= iso) + (c110 >= iso) + (c001 >= iso) + (c101 >= iso) + (c011 >= iso) + (c111 >= iso);
    if (inside === 0 || inside === 8) continue;
    const samples = [[0, 0, 0, c000], [1, 0, 0, c100], [0, 1, 0, c010], [1, 1, 0, c110], [0, 0, 1, c001], [1, 0, 1, c101], [0, 1, 1, c011], [1, 1, 1, c111]];
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (let a = 0; a < samples.length; a++) for (let b = a + 1; b < samples.length; b++) {
      const A = samples[a], B = samples[b];
      const manhattan = Math.abs(A[0] - B[0]) + Math.abs(A[1] - B[1]) + Math.abs(A[2] - B[2]);
      if (manhattan !== 1) continue;
      if ((A[3] >= iso) === (B[3] >= iso)) continue;
      const t = (iso - A[3]) / ((B[3] - A[3]) || 1e-6);
      sx += i + A[0] + (B[0] - A[0]) * t; sy += j + A[1] + (B[1] - A[1]) * t; sz += k + A[2] + (B[2] - A[2]) * t; n++;
    }
    if (!n) continue;
    const index = positions.length / 3;
    positions.push(minX + (sx / n) * cell, minY + (sy / n) * cell, minZ + (sz / n) * cell);
    vid[cubeId(i, j, k)] = index;
  }
  const indices = [];
  const pushQuad = (a, b, c, d, ax, ay, az, bx, by, bz) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const px = positions[a * 3], py = positions[a * 3 + 1], pz = positions[a * 3 + 2];
    const ux = positions[b * 3] - px, uy = positions[b * 3 + 1] - py, uz = positions[b * 3 + 2] - pz;
    const vx = positions[d * 3] - px, vy = positions[d * 3 + 1] - py, vz = positions[d * 3 + 2] - pz;
    const nxn = uy * vz - uz * vy, nyn = uz * vx - ux * vz, nzn = ux * vy - uy * vx;
    if (nxn * ax + nyn * ay + nzn * az < 0) indices.push(a, d, c, a, c, b);
    else indices.push(a, b, c, a, c, d);
  };
  for (let j = 0; j < cy; j++) for (let k = 0; k < cz; k++) for (let i = 0; i < cx - 1; i++) {
    if ((cv(i, j, k) >= iso) === (cv(i + 1, j, k) >= iso)) continue;
    if (j === 0 || k === 0 || j >= cubesY || k >= cubesZ) continue;
    const toward = cv(i + 1, j, k) >= iso ? 1 : -1;
    pushQuad(
      vid[cubeId(i, j - 1, k - 1)], vid[cubeId(i, j - 1, k)], vid[cubeId(i, j, k)], vid[cubeId(i, j, k - 1)],
      toward, 0, 0,
    );
  }
  for (let j = 0; j < cy - 1; j++) for (let k = 0; k < cz; k++) for (let i = 0; i < cx; i++) {
    if ((cv(i, j, k) >= iso) === (cv(i, j + 1, k) >= iso)) continue;
    if (i === 0 || k === 0 || i >= cubesX || k >= cubesZ) continue;
    const toward = cv(i, j + 1, k) >= iso ? 1 : -1;
    pushQuad(
      vid[cubeId(i - 1, j, k - 1)], vid[cubeId(i, j, k - 1)], vid[cubeId(i, j, k)], vid[cubeId(i - 1, j, k)],
      0, toward, 0,
    );
  }
  for (let j = 0; j < cy; j++) for (let k = 0; k < cz - 1; k++) for (let i = 0; i < cx; i++) {
    if ((cv(i, j, k) >= iso) === (cv(i, j, k + 1) >= iso)) continue;
    if (i === 0 || j === 0 || i >= cubesX || j >= cubesY) continue;
    const toward = cv(i, j, k + 1) >= iso ? 1 : -1;
    pushQuad(
      vid[cubeId(i - 1, j - 1, k)], vid[cubeId(i, j - 1, k)], vid[cubeId(i, j, k)], vid[cubeId(i - 1, j, k)],
      0, 0, toward,
    );
  }
  const mesh = { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  relax(mesh, smooth.laplacianIterations, smooth.laplacianFactor, smooth.holdFt);
  return mesh;
}

function relax(mesh, iterations, factor, hold) {
  const { positions, indices } = mesh;
  const count = positions.length / 3;
  const origin = Float32Array.from(positions);
  const acc = new Float64Array(positions.length);
  const deg = new Uint32Array(count);
  for (let iter = 0; iter < iterations; iter++) {
    acc.fill(0); deg.fill(0);
    for (let t = 0; t < indices.length; t += 3) {
      const tri = [indices[t], indices[t + 1], indices[t + 2]];
      for (let s = 0; s < 3; s++) {
        const v = tri[s], n0 = tri[(s + 1) % 3], n1 = tri[(s + 2) % 3];
        acc[v * 3] += positions[n0 * 3] + positions[n1 * 3];
        acc[v * 3 + 1] += positions[n0 * 3 + 1] + positions[n1 * 3 + 1];
        acc[v * 3 + 2] += positions[n0 * 3 + 2] + positions[n1 * 3 + 2];
        deg[v] += 2;
      }
    }
    for (let v = 0; v < count; v++) {
      if (!deg[v]) continue;
      let x = positions[v * 3] + factor * (acc[v * 3] / deg[v] - positions[v * 3]);
      let y = positions[v * 3 + 1] + factor * (acc[v * 3 + 1] / deg[v] - positions[v * 3 + 1]);
      let z = positions[v * 3 + 2] + factor * (acc[v * 3 + 2] / deg[v] - positions[v * 3 + 2]);
      let dx = x - origin[v * 3], dy = y - origin[v * 3 + 1], dz = z - origin[v * 3 + 2];
      const d = Math.hypot(dx, dy, dz);
      if (d > hold) { const s = hold / d; x = origin[v * 3] + dx * s; y = origin[v * 3 + 1] + dy * s; z = origin[v * 3 + 2] + dz * s; }
      positions[v * 3] = x; positions[v * 3 + 1] = y; positions[v * 3 + 2] = z;
    }
  }
}

function sliceAt(mesh, y) {
  const { positions, indices } = mesh;
  const segs = [];
  for (let t = 0; t < indices.length; t += 3) {
    const ids = [indices[t], indices[t + 1], indices[t + 2]];
    const pts = [];
    for (let e = 0; e < 3; e++) {
      const ia = ids[e] * 3, ib = ids[(e + 1) % 3] * 3;
      const ya = positions[ia + 1], yb = positions[ib + 1];
      const da = ya - y, db = yb - y;
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
        const u = da / (da - db);
        pts.push([positions[ia] + (positions[ib] - positions[ia]) * u, positions[ia + 2] + (positions[ib + 2] - positions[ia + 2]) * u]);
      }
    }
    if (pts.length >= 2) segs.push([pts[0], pts[1]]);
  }
  return segs;
}
function chainReport(segs) {
  const tol = 0.08, keyOf = (p) => `${Math.round(p[0] / tol)}:${Math.round(p[1] / tol)}`;
  const verts = new Map(), edges = [];
  const vertex = (p) => { const key = keyOf(p); let f = verts.get(key); if (!f) { f = { key, degree: 0 }; verts.set(key, f); } return f; };
  for (const [a, b] of segs) {
    const va = vertex(a), vb = vertex(b); if (va.key === vb.key) continue;
    va.degree++; vb.degree++; edges.push([va.key, vb.key]);
  }
  const adj = new Map();
  for (const [a, b] of edges) { if (!adj.has(a)) adj.set(a, []); if (!adj.has(b)) adj.set(b, []); adj.get(a).push(b); adj.get(b).push(a); }
  const seen = new Set(); let openChains = 0, closedLoops = 0;
  for (const start of verts.keys()) {
    if (seen.has(start)) continue;
    const stack = [start]; seen.add(start); let ones = 0, other = 0, size = 0;
    while (stack.length) {
      const key = stack.pop(); size++;
      const degree = verts.get(key).degree;
      if (degree === 1) ones++; else if (degree !== 2) other++;
      for (const next of adj.get(key) ?? []) if (!seen.has(next)) { seen.add(next); stack.push(next); }
    }
    if (size < 2) continue;
    if (ones > 0) openChains++; else if (!other) closedLoops++;
  }
  return { segments: segs.length, openChains, closedLoops };
}

const FONT = {
  " ": ["00000", "00000", "00000", "00000", "00000"],
  A: ["01110", "10001", "11111", "10001", "10001"],
  B: ["11110", "10001", "11110", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "01111"],
  E: ["11111", "10000", "11110", "10000", "11111"],
  F: ["11111", "10000", "11110", "10000", "10000"],
  G: ["01110", "10000", "10111", "10001", "01110"],
  H: ["10001", "10001", "11111", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "11111"],
  L: ["10000", "10000", "10000", "10000", "11111"],
  N: ["10001", "11001", "10101", "10011", "10001"],
  O: ["01110", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "11110", "10000", "10000"],
  R: ["11110", "10001", "11110", "10010", "10001"],
  S: ["01111", "10000", "01110", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "01010", "01010", "00100"],
  X: ["10001", "01010", "00100", "01010", "10001"],
  Y: ["10001", "01010", "00100", "00100", "00100"],
  "0": ["01110", "10011", "10101", "11001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "01110"],
  "2": ["01110", "00001", "01110", "10000", "11111"],
  "3": ["11110", "00001", "01110", "00001", "11110"],
  "4": ["00110", "01010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "11110"],
  "6": ["01110", "10000", "11110", "10001", "01110"],
  "7": ["11111", "00010", "00100", "01000", "01000"],
  "8": ["01110", "10001", "01110", "10001", "01110"],
  "9": ["01110", "10001", "01111", "00001", "01110"],
  ".": ["00000", "00000", "00000", "01100", "01100"],
  "=": ["00000", "11111", "00000", "11111", "00000"],
  "-": ["00000", "00000", "11111", "00000", "00000"],
};
function drawText(buf, w, h, text, x, y, scale, rgb) {
  let cx = x;
  for (const ch of text.toUpperCase()) {
    const g = FONT[ch] ?? FONT[" "];
    for (let row = 0; row < g.length; row++) for (let col = 0; col < g[row].length; col++) if (g[row][col] === "1") {
      for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) {
        const px = cx + col * scale + sx, py = y + row * scale + sy;
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        const o = (py * w + px) * 3; buf[o] = rgb[0]; buf[o + 1] = rgb[1]; buf[o + 2] = rgb[2];
      }
    }
    cx += 6 * scale;
  }
}
function plot(buf, w, h, x, y, rgb) {
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  const o = (y * w + x) * 3; buf[o] = rgb[0]; buf[o + 1] = rgb[1]; buf[o + 2] = rgb[2];
}
function drawLine(buf, w, h, x0, y0, x1, y1, rgb) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  for (let s = 0; s <= steps; s++) {
    const u = s / steps;
    plot(buf, w, h, Math.round(x0 + (x1 - x0) * u), Math.round(y0 + (y1 - y0) * u), rgb);
  }
}
async function writePng(file, buf, w, h) {
  await sharp(Buffer.from(buf), { raw: { width: w, height: h, channels: 3 } }).png().toFile(file);
}

function renderMesh(mesh, eye, target, file, label, focal = 1.2) {
  const w = 1100, h = 640;
  const buf = Buffer.alloc(w * h * 3);
  const depth = new Float32Array(w * h); depth.fill(1e9);
  let fx = target.x - eye.x, fy = target.y - eye.y, fz = target.z - eye.z;
  const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
  let rx = -fz, ry = 0, rz = fx; const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; ry /= rl; rz /= rl;
  const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
  const p = mesh.positions, idx = mesh.indices;
  const light = { x: 0.35, y: 0.86, z: 0.28 };
  const ll = Math.hypot(light.x, light.y, light.z);
  light.x /= ll; light.y /= ll; light.z /= ll;
  const project = (index) => {
    const x = p[index * 3] - eye.x, y = p[index * 3 + 1] - eye.y, z = p[index * 3 + 2] - eye.z;
    const cx = x * rx + y * ry + z * rz, cy = x * ux + y * uy + z * uz, cz = x * fx + y * fy + z * fz;
    return { cz, sx: cz > 0.15 ? w / 2 + ((focal * cx) / cz) * (h / 2) : 0, sy: cz > 0.15 ? h / 2 - ((focal * cy) / cz) * (h / 2) : 0 };
  };
  for (let t = 0; t < idx.length; t += 3) {
    const a = project(idx[t]), b = project(idx[t + 1]), c = project(idx[t + 2]);
    if (a.cz < 0.2 || b.cz < 0.2 || c.cz < 0.2) continue;
    const minx = Math.max(0, Math.floor(Math.min(a.sx, b.sx, c.sx)));
    const maxx = Math.min(w - 1, Math.ceil(Math.max(a.sx, b.sx, c.sx)));
    const miny = Math.max(0, Math.floor(Math.min(a.sy, b.sy, c.sy)));
    const maxy = Math.min(h - 1, Math.ceil(Math.max(a.sy, b.sy, c.sy)));
    if (maxx - minx > 800 || maxy - miny > 500) continue;
    const denom = (b.sy - c.sy) * (a.sx - c.sx) + (c.sx - b.sx) * (a.sy - c.sy);
    if (Math.abs(denom) < 1e-3) continue;
    const wx = p[idx[t] * 3] - p[idx[t + 2] * 3], wy = p[idx[t] * 3 + 1] - p[idx[t + 2] * 3 + 1], wz = p[idx[t] * 3 + 2] - p[idx[t + 2] * 3 + 2];
    const vx = p[idx[t + 1] * 3] - p[idx[t + 2] * 3], vy = p[idx[t + 1] * 3 + 1] - p[idx[t + 2] * 3 + 1], vz = p[idx[t + 1] * 3 + 2] - p[idx[t + 2] * 3 + 2];
    let nx = wy * vz - wz * vy, ny = wz * vx - wx * vz, nz = wx * vy - wy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    const shade = 0.25 + 0.75 * Math.abs(nx * light.x + ny * light.y + nz * light.z);
    const floorish = Math.abs(ny) > 0.75;
    const cr = (floorish ? 214 : 199) * shade, cg = (floorish ? 176 : 126) * shade, cb = (floorish ? 150 : 95) * shade;
    for (let y = miny; y <= maxy; y++) for (let x = minx; x <= maxx; x++) {
      const wa = ((b.sy - c.sy) * (x - c.sx) + (c.sx - b.sx) * (y - c.sy)) / denom;
      const wb = ((c.sy - a.sy) * (x - c.sx) + (a.sx - c.sx) * (y - c.sy)) / denom;
      const wc = 1 - wa - wb;
      if (wa < 0 || wb < 0 || wc < 0) continue;
      const z = wa * a.cz + wb * b.cz + wc * c.cz;
      const pixel = y * w + x;
      if (z >= depth[pixel]) continue;
      depth[pixel] = z;
      const o = pixel * 3; buf[o] = cr; buf[o + 1] = cg; buf[o + 2] = cb;
    }
  }
  drawText(buf, w, h, label, 24, 20, 3, [232, 232, 228]);
  return writePng(file, buf, w, h);
}

async function main() {
  const started = Date.now();
  const cell = settings.grid.voxelFt;
  const roomsDoc = JSON.parse(readFileSync(abs(input.roomLocations), "utf8"));
  const subject = roomsDoc.rooms.find((r) => r.roomId === input.subjectRoomId);
  const avoid = new Set(input.avoidZoneIds ?? []);
  const zoneIds = subject.zoneIds.filter((id) => !avoid.has(id));
  const assemblies = JSON.parse(readFileSync(abs(input.assemblies), "utf8"));
  const assembly = assemblies.assemblies.find((a) => a.assemblyId === input.assemblyId);
  const zoning = JSON.parse(readFileSync(abs(input.zoning), "utf8"));
  const regions = zoning.regions ?? [];
  const courtyardIds = (roomsDoc.exterior ?? []).flatMap((e) => e.zoneIds ?? []);
  const courtyards = courtyardIds.map((id) => regions.find((r) => r.id === id)?.points).filter((p) => p && p.length > 2);
  const occupancy = assembly.occupancy.filter((o) => zoneIds.includes(o.zoneId));
  note(`Clusters assigned to the lab: ${occupancy.length}.`);
  const cache = new Map();
  const posed = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const centers = [];
  for (const occ of occupancy) {
    const key = `${occ.programId}|${occ.finishedClusterId}`;
    if (!cache.has(key)) {
      const file = path.join(abs(input.clustersDir), occ.programId, `${occ.finishedClusterId.replaceAll(":", "__")}.json`);
      const body = JSON.parse(readFileSync(file, "utf8"));
      cache.set(key, { local: centerLocal(unpackF32(body.mesh.positions)), indices: unpackU32(body.mesh.indices) });
    }
    const mesh = cache.get(key);
    const placed = pose(mesh.local, occ.transform);
    posed.push({ occ, indices: mesh.indices, ...placed });
    const b = placed.bounds;
    minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); minZ = Math.min(minZ, b.minZ);
    maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY); maxZ = Math.max(maxZ, b.maxZ);
    centers.push({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, z: (b.minZ + b.maxZ) / 2 });
  }
  const margin = settings.footprint.marginFt;
  const grid = {
    cell, minX: minX - margin, minY: settings.grid.yMinFt, minZ: minZ - margin,
  };
  grid.nx = Math.ceil((maxX + margin - grid.minX) / cell);
  grid.ny = Math.ceil((Math.min(settings.grid.yMaxFt, maxY + 6) - grid.minY) / cell);
  grid.nz = Math.ceil((maxZ + margin - grid.minZ) / cell);
  grid.maxX = grid.minX + grid.nx * cell; grid.maxY = grid.minY + grid.ny * cell; grid.maxZ = grid.minZ + grid.nz * cell;
  const cells = grid.nx * grid.ny * grid.nz;
  note(`Footprint from all ${posed.length} clusters, margin ${margin} ft. Grid ${grid.nx}×${grid.ny}×${grid.nz}.`);
  if (cells > 3_000_000) throw new Error("Grid too large.");
  const { nx, ny, nz } = grid;
  const idOf = (i, j, k) => i + nx * (k + nz * j);
  const cluster = new Uint8Array(cells);
  const owner = new Uint16Array(cells);
  posed.forEach((item, index) => {
    const n = rasterSolid(item.positions, item.indices, grid, cluster, owner, index + 1);
    note(`${item.occ.occupancyId} voxels ${n}`);
  });
  const dist = bfsDist(cluster, grid);
  const wallFt = settings.clay.wallThicknessFt;
  const maxClay = settings.clay.maxClayDistanceFromClusters;
  const clay = new Uint8Array(cells);
  let clayCount = 0;
  for (let i = 0; i < cells; i++) {
    if (!cluster[i] || dist[i] === 65535) continue;
    const reach = (dist[i] + 1) * cell;
    if (reach <= wallFt + 1e-3 && reach <= maxClay + 1e-3) { clay[i] = 1; clayCount++; }
  }
  note(`Clay cells ${clayCount}, kept within ${wallFt} ft of each cluster surface and the ${maxClay} ft cap.`);

  note("Reading the locked primary sheet.");
  const primary = readPrimary(abs(input.primarySheet));
  const pp = primary.positions, pi = primary.indices;
  const inner = [];
  const plan = new Uint8Array(nx * nz);
  const planY = input.floorPlanFt;
  let seenTris = 0, innerTris = 0;
  for (let t = 0; t < pi.length; t += 3) {
    const a = pi[t] * 3, b = pi[t + 1] * 3, c = pi[t + 2] * 3;
    const ax = pp[a], ay = pp[a + 1], az = pp[a + 2];
    const bx = pp[b], by = pp[b + 1], bz = pp[b + 2];
    const cx = pp[c], cy = pp[c + 1], cz = pp[c + 2];
    const tminX = Math.min(ax, bx, cx), tmaxX = Math.max(ax, bx, cx);
    const tminY = Math.min(ay, by, cy), tmaxY = Math.max(ay, by, cy);
    const tminZ = Math.min(az, bz, cz), tmaxZ = Math.max(az, bz, cz);
    if (tmaxX < grid.minX - 4 || tminX > grid.maxX + 4 || tmaxZ < grid.minZ - 4 || tminZ > grid.maxZ + 4 || tmaxY < grid.minY || tminY > grid.maxY) continue;
    seenTris++;
    const ex = bx - ax, ey = by - ay, ez = bz - az, fx = cx - ax, fy = cy - ay, fz = cz - az;
    let nxn = ey * fz - ez * fy, nyn = ez * fx - ex * fz, nzn = ex * fy - ey * fx;
    const nl = Math.hypot(nxn, nyn, nzn);
    if (nl < 1e-8) continue;
    nxn /= nl; nyn /= nl; nzn /= nl;
    const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3;
    let best = null, bestD = Infinity;
    for (const center of centers) {
      const d = (center.x - mx) ** 2 + (center.y - my) ** 2 + (center.z - mz) ** 2;
      if (d < bestD) { bestD = d; best = center; }
    }
    const tx = best.x - mx, ty = best.y - my, tz = best.z - mz;
    const tl = Math.hypot(tx, ty, tz) || 1;
    if ((nxn * tx + nyn * ty + nzn * tz) / tl > 0.2) {
      inner.push([ax, ay, az, bx, by, bz, cx, cy, cz, nxn, nyn, nzn]);
      innerTris++;
    }
    if (tminY <= planY && tmaxY >= planY) {
      const pts = [[ax, ay, az], [bx, by, bz], [cx, cy, cz]];
      const hit = [];
      for (let e = 0; e < 3; e++) {
        const A = pts[e], B = pts[(e + 1) % 3];
        const da = A[1] - planY, db = B[1] - planY;
        if ((da > 0 && db < 0) || (da < 0 && db > 0) || da === 0) {
          const u = da === 0 ? 0 : da / (da - db);
          hit.push([A[0] + (B[0] - A[0]) * u, A[2] + (B[2] - A[2]) * u]);
        }
      }
      if (hit.length >= 2) {
        const steps = Math.max(1, Math.ceil(Math.hypot(hit[1][0] - hit[0][0], hit[1][1] - hit[0][1]) / (cell * 0.5)));
        for (let s = 0; s <= steps; s++) {
          const u = s / steps;
          const x = hit[0][0] + (hit[1][0] - hit[0][0]) * u, z = hit[0][1] + (hit[1][1] - hit[0][1]) * u;
          const i = Math.floor((x - grid.minX) / cell), k = Math.floor((z - grid.minZ) / cell);
          if (i >= 0 && k >= 0 && i < nx && k < nz) plan[i + k * nx] = 1;
        }
      }
    }
  }
  note(`Primary triangles in the footprint ${seenTris}. Inner-skin triangles ${innerTris}.`);
  let planCells = 0;
  for (const bit of plan) if (bit) planCells++;
  const maxClose = Math.max(settings.permission.planCloseFt, 18);
  const maxCloseCells = Math.max(1, Math.round(maxClose / cell));
  const membrane = Uint8Array.from(plan);
  let outside = new Uint8Array(nx * nz);
  let planClosedRadius = 0;
  let enclosedCenters = 0;
  const floodOutside = () => {
    outside = new Uint8Array(nx * nz);
    const sq = [];
    for (let i = 0; i < nx; i++) { sq.push(i, i + (nz - 1) * nx); }
    for (let k = 0; k < nz; k++) { sq.push(k * nx, nx - 1 + k * nx); }
    for (const seed of sq) if (!membrane[seed]) outside[seed] = 1;
    for (let h = 0; h < sq.length; h++) {
      const col = sq[h]; if (membrane[col] || !outside[col]) continue;
      const i = col % nx, k = (col / nx) | 0;
      for (const nb of [col - 1, col + 1, col - nx, col + nx]) {
        if (nb < 0 || nb >= nx * nz) continue;
        const ni = nb % nx;
        if (Math.abs(ni - i) + Math.abs(((nb / nx) | 0) - k) !== 1) continue;
        if (!membrane[nb] && !outside[nb]) { outside[nb] = 1; sq.push(nb); }
      }
    }
  };
  const countEnclosed = () => {
    let n = 0;
    for (const center of centers) {
      const i = Math.floor((center.x - grid.minX) / cell), k = Math.floor((center.z - grid.minZ) / cell);
      if (i < 0 || k < 0 || i >= nx || k >= nz) continue;
      const col = i + k * nx;
      if (!outside[col] && !membrane[col]) n++;
    }
    return n;
  };
  const grow = (src, steps, thicken) => {
    let cur = Uint8Array.from(src);
    for (let s = 0; s < steps; s++) {
      const next = thicken ? Uint8Array.from(cur) : new Uint8Array(cur.length);
      for (let k = 1; k < nz - 1; k++) for (let i = 1; i < nx - 1; i++) {
        const col = i + k * nx;
        if (thicken) {
          if (!cur[col] && (cur[col - 1] || cur[col + 1] || cur[col - nx] || cur[col + nx])) next[col] = 1;
        } else if (cur[col] && cur[col - 1] && cur[col + 1] && cur[col - nx] && cur[col + nx]) next[col] = 1;
      }
      cur = next;
    }
    return cur;
  };
  floodOutside();
  enclosedCenters = countEnclosed();
  let bestMembrane = Uint8Array.from(membrane);
  let bestOutside = Uint8Array.from(outside);
  let bestCount = enclosedCenters;
  for (let rad = 1; rad <= maxCloseCells; rad++) {
    const closed = grow(grow(plan, rad, true), rad, false);
    membrane.set(closed);
    floodOutside();
    const nextCount = countEnclosed();
    if (nextCount > bestCount) {
      bestCount = nextCount;
      planClosedRadius = rad * cell;
      bestMembrane = Uint8Array.from(membrane);
      bestOutside = Uint8Array.from(outside);
    }
  }
  membrane.set(bestMembrane);
  outside = bestOutside;
  enclosedCenters = bestCount;
  let insideCols = 0;
  for (let c = 0; c < outside.length; c++) if (!outside[c] && !membrane[c]) insideCols++;
  const planClosed = enclosedCenters >= Math.ceil(centers.length / 2);
  note(`Floor plan at y=${planY} ft has ${planCells} section cells. After closing gaps of ${planClosedRadius.toFixed(1)} ft it holds ${enclosedCenters} of ${centers.length} cluster centers (${insideCols} columns). ${planClosed ? "The outline closed." : "The outline did not close."}`);
  const inCourtyard = (x, z) => courtyards.some((ring) => pointInRing(x, z, ring));
  const inPlan = (i, k) => {
    const col = i + k * nx;
    if (i < 0 || k < 0 || i >= nx || k >= nz) return false;
    const x = grid.minX + (i + 0.5) * cell, z = grid.minZ + (k + 0.5) * cell;
    if (inCourtyard(x, z)) return false;
    return !outside[col] && !membrane[col];
  };

  const skinDist = new Float32Array(cells); skinDist.fill(1e9);
  const skinSide = new Float32Array(cells); skinSide.fill(1);
  const skinTri = new Int32Array(cells); skinTri.fill(-1);
  const band = Math.ceil(8 / cell);
  for (let tri = 0; tri < inner.length; tri++) {
    const f = inner[tri];
    const tminX = Math.min(f[0], f[3], f[6]), tmaxX = Math.max(f[0], f[3], f[6]);
    const tminY = Math.min(f[1], f[4], f[7]), tmaxY = Math.max(f[1], f[4], f[7]);
    const tminZ = Math.min(f[2], f[5], f[8]), tmaxZ = Math.max(f[2], f[5], f[8]);
    let i0 = Math.floor((tminX - grid.minX) / cell) - 1, i1 = Math.floor((tmaxX - grid.minX) / cell) + 1;
    let j0 = Math.floor((tminY - grid.minY) / cell) - 1, j1 = Math.floor((tmaxY - grid.minY) / cell) + 1;
    let k0 = Math.floor((tminZ - grid.minZ) / cell) - 1, k1 = Math.floor((tmaxZ - grid.minZ) / cell) + 1;
    i0 = Math.max(0, i0); j0 = Math.max(0, j0); k0 = Math.max(0, k0);
    i1 = Math.min(nx - 1, i1); j1 = Math.min(ny - 1, j1); k1 = Math.min(nz - 1, k1);
    if (i1 - i0 > band * 4 || j1 - j0 > band * 4 || k1 - k0 > band * 4) continue;
    for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
      const x = grid.minX + (i + 0.5) * cell, y = grid.minY + (j + 0.5) * cell, z = grid.minZ + (k + 0.5) * cell;
      const cp = closestOnTri(x, y, z, f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8]);
      const dx = x - cp[0], dy = y - cp[1], dz = z - cp[2];
      const d = Math.hypot(dx, dy, dz);
      const index = idOf(i, j, k);
      if (d < skinDist[index]) {
        skinDist[index] = d;
        skinSide[index] = dx * f[9] + dy * f[10] + dz * f[11];
        skinTri[index] = tri;
      }
    }
  }
  const clearance = input.skinClearanceFt;
  let trimmed = 0, penetrated = 0;
  const penetration = [];
  for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const index = idOf(i, j, k);
    if (!clay[index] || skinDist[index] > 3) continue;
    const through = skinSide[index] < -0.05;
    if (through || skinDist[index] < clearance) {
      clay[index] = 0;
      trimmed++;
      if (through) {
        penetrated++;
        if (penetration.length < 24) penetration.push({
          x: +(grid.minX + (i + 0.5) * cell).toFixed(1),
          y: +(grid.minY + (j + 0.5) * cell).toFixed(1),
          z: +(grid.minZ + (k + 0.5) * cell).toFixed(1),
        });
      }
    }
  }
  note(`Trimmed ${trimmed} clay cells short of the inner skin. ${penetrated} of them had passed through the skin.`);

  const plateCells = Math.ceil(settings.floors.minPlateFt / cell);
  const sep = settings.floors.minSeparationFt;
  const candidates = [];
  for (let j = 1; j < ny - 1; j++) {
    const y = grid.minY + (j + 0.5) * cell;
    const ownersHere = new Set();
    for (let index = idOf(0, j, 0); index < idOf(0, j + 1, 0); index++) if (owner[index]) ownersHere.add(owner[index]);
    for (const who of ownersHere) {
      const mask = new Uint8Array(nx * nz);
      for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
        if (owner[idOf(i, j, k)] !== who) continue;
        const x = grid.minX + (i + 0.5) * cell, z = grid.minZ + (k + 0.5) * cell;
        if (inCourtyard(x, z)) continue;
        mask[i + k * nx] = 1;
      }
      const integral = new Uint32Array((nx + 1) * (nz + 1));
      for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
        const id = (i + 1) + (nx + 1) * (k + 1);
        integral[id] = mask[i + k * nx] + integral[id - 1] + integral[id - (nx + 1)] - integral[id - 1 - (nx + 1)];
      }
      const windowArea = (i, k, w) => {
        const A = i + (nx + 1) * k, B = i + w + (nx + 1) * k, C = i + (nx + 1) * (k + w), D = i + w + (nx + 1) * (k + w);
        return integral[D] - integral[B] - integral[C] + integral[A];
      };
      let bestFill = 0, bestI = 0, bestK = 0, total = 0;
      for (let c = 0; c < mask.length; c++) if (mask[c]) total++;
      for (let k = 0; k + plateCells <= nz; k += 2) for (let i = 0; i + plateCells <= nx; i += 2) {
        const fill = windowArea(i, k, plateCells);
        if (fill > bestFill) { bestFill = fill; bestI = i; bestK = k; }
      }
      const square = plateCells * plateCells;
      if (bestFill >= square * 0.75 || total * cell * cell >= settings.floors.minPlateFt * settings.floors.minPlateFt) {
        candidates.push({ y, j, i: bestI, k: bestK, who, mask, fill: bestFill, meets: bestFill >= square * 0.9 });
      }
    }
  }
  const strict = candidates.filter((c) => c.meets);
  const pool = strict.length >= 2 ? strict : candidates;
  pool.sort((a, b) => a.y - b.y);
  let lower = pool[0] ?? null, upper = null;
  for (const c of pool) if (lower && c.y >= lower.y + sep && c.who !== lower.who) { upper = c; break; }
  if (!upper) for (const c of pool) if (lower && c.y >= lower.y + sep) { upper = c; break; }
  if (strict.length < 2) note("No two 15 by 15 ft plates were found. The largest cluster sections that could be found are used.");
  const floors = [];
  const floorMask = new Uint8Array(cells);
  let overflowCells = 0;
  for (const plate of [lower, upper].filter(Boolean)) {
    let slab = 0, walkable = 0, overflow = 0;
    const seen = new Uint8Array(nx * nz);
    const stack = [plate.i + plateCells / 2 | 0 + (plate.k + plateCells / 2 | 0) * nx];
    const start = plate.i + Math.floor(plateCells / 2) + (plate.k + Math.floor(plateCells / 2)) * nx;
    stack.length = 0; stack.push(start); seen[start] = 1;
    for (let h = 0; h < stack.length; h++) {
      const col = stack[h];
      const i = col % nx, k = (col / nx) | 0;
      if (!plate.mask[col]) continue;
      const x = grid.minX + (i + 0.5) * cell, z = grid.minZ + (k + 0.5) * cell;
      if (inCourtyard(x, z)) continue;
      const keep = inPlan(i, k) || planClosed === false || owner[idOf(i, plate.j, k)] === plate.who;
      if (!keep) continue;
      if (!inPlan(i, k)) { overflow++; overflowCells++; }
      const y0 = plate.y - settings.floors.slabFt;
      for (let j = 0; j < ny; j++) {
        const lo = grid.minY + j * cell, hi = lo + cell;
        if (hi <= y0 || lo >= plate.y) continue;
        const index = idOf(i, j, k);
        if (skinDist[index] < clearance && skinSide[index] >= -0.05 && skinDist[index] < 3) continue;
        clay[index] = 1; floorMask[index] = floors.length + 1;
      }
      slab++;
      let openAbove = false;
      for (let j = plate.j; j < ny && (grid.minY + j * cell) < plate.y + settings.floors.headroomFt; j++) {
        const index = idOf(i, j, k);
        if (!clay[index] && cluster[index]) { openAbove = true; break; }
      }
      if (openAbove) walkable++;
      for (const nb of [col - 1, col + 1, col - nx, col + nx]) {
        if (nb < 0 || nb >= nx * nz || seen[nb]) continue;
        const ni = nb % nx;
        if (Math.abs(ni - i) !== (nb === col - 1 || nb === col + 1 ? 1 : 0)) continue;
        if (!plate.mask[nb]) continue;
        seen[nb] = 1; stack.push(nb);
      }
    }
    floors.push({
      id: floors.length ? "upper" : "lower",
      walkFt: +plate.y.toFixed(2),
      cluster: posed[plate.who - 1]?.occ.occupancyId ?? plate.who,
      slabAreaSqFt: slab * cell * cell,
      walkableAreaSqFt: walkable * cell * cell,
      overflowAreaSqFt: overflow * cell * cell,
    });
  }
  note(`Floor plates ${floors.map((f) => `${f.id} at ${f.walkFt} ft (slab ${f.slabAreaSqFt.toFixed(0)} sq ft, walkable ${f.walkableAreaSqFt.toFixed(0)})`).join(", ") || "none"}. Overflow outside the 1 ft plan: ${overflowCells} cells.`);
  if (!planClosed) note("The 1 ft plan of the primary sheet did not close around the clusters.");
  if (floors.length < 2) note("Could not place two floor plates of 15 by 15 ft.");

  if (floors.length === 2) {
    const rise = floors[1].walkFt - floors[0].walkFt;
    const x0 = grid.minX + (lower.i + plateCells / 2) * cell, z0 = grid.minZ + (lower.k + plateCells / 2) * cell;
    const x1 = grid.minX + (upper.i + plateCells / 2) * cell, z1 = grid.minZ + (upper.k + plateCells / 2) * cell;
    const horiz = Math.hypot(x1 - x0, z1 - z0) || 1;
    const need = Math.abs(rise) / settings.supports.maxSlope;
    const run = Math.max(horiz, need);
    const ux = (x1 - x0) / horiz, uz = (z1 - z0) / horiz;
    const sx = x1 - ux * run, sz = z1 - uz * run;
    const steps = Math.ceil(run / (cell * 0.5));
    let rampCells = 0;
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const x = sx + (x1 - sx) * u, z = sz + (z1 - sz) * u, y = floors[0].walkFt + rise * Math.min(1, (u * run) / horiz);
      const half = settings.supports.widthFt / 2;
      for (let wy = -half; wy <= half; wy += cell) for (let wt = 0; wt < settings.supports.thicknessFt; wt += cell * 0.5) {
        const px = x - uz * wy, pz = z + ux * wy, py = y - wt;
        const i = Math.floor((px - grid.minX) / cell), j = Math.floor((py - grid.minY) / cell), k = Math.floor((pz - grid.minZ) / cell);
        if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) continue;
        const index = idOf(i, j, k);
        if (skinDist[index] < clearance && skinDist[index] < 8 && skinSide[index] < clearance) continue;
        const reach = cluster[index] ? (dist[index] + 1) * cell : skinDist[index];
        if (cluster[index] && reach > maxClay && !floorMask[index]) continue;
        clay[index] = 1; rampCells++;
      }
    }
    note(`Ramp cells ${rampCells}, slope capped at ${settings.supports.maxSlope}.`);
  }

  const routes = buildRoutes(grid, centers, inPlan);
  const openings = cutOpenings(clay, grid, routes, idOf);
  note(`Openings cut ${openings.length}.`);

  note(`Smoothing: ${settings.smoothing.method}. Blur ${settings.smoothing.blurRadiusFt} ft × ${settings.smoothing.blurPasses}, iso ${settings.smoothing.iso}, then ${settings.smoothing.laplacianIterations} laplacian passes held within ${settings.smoothing.holdFt} ft.`);
  let mesh = extractSurface(clay, grid, settings.smoothing);
  let pulled = 0, stillThrough = 0;
  const crossings = [];
  for (let v = 0; v < mesh.positions.length; v += 3) {
    const hit = closestInner(mesh.positions[v], mesh.positions[v + 1], mesh.positions[v + 2], inner);
    if (!hit) continue;
    if (hit.dist > 3) continue;
    if (hit.side < -0.05) {
      stillThrough++;
      if (crossings.length < 4000) crossings.push({ x: mesh.positions[v], y: mesh.positions[v + 1], z: mesh.positions[v + 2] });
      mesh.positions[v] = hit.cp[0] + hit.n[0] * clearance;
      mesh.positions[v + 1] = hit.cp[1] + hit.n[1] * clearance;
      mesh.positions[v + 2] = hit.cp[2] + hit.n[2] * clearance;
      pulled++;
    } else if (hit.dist < clearance) {
      mesh.positions[v] = hit.cp[0] + hit.n[0] * clearance;
      mesh.positions[v + 1] = hit.cp[1] + hit.n[1] * clearance;
      mesh.positions[v + 2] = hit.cp[2] + hit.n[2] * clearance;
      pulled++;
    }
  }
  note(`Final surface vertices pulled back to the ${clearance} ft gap: ${pulled}. Vertices that still crossed the skin before that pull: ${stillThrough}.`);
  const obj = path.join(here, "biological-research-lab.obj");
  await writeObj(obj, mesh);
  const files = { obj, exterior: path.join(here, "exterior.png"), interior: path.join(here, "interior-eye.png"), upper: path.join(here, "interior-upper.png"), slices: [] };
  const mid = { x: (minX + maxX) / 2, y: 8, z: (minZ + maxZ) / 2 };
  const span = Math.max(maxX - minX, maxZ - minZ);
  await renderMesh(mesh, { x: mid.x + span * 0.15, y: span * 0.28, z: mid.z + span * 0.72 }, mid, files.exterior, "EXTERIOR");
  const hollow = largestHollow(clay, cluster, grid, idOf);
  const eye = settings.eye.heightFt;
  if (hollow) {
    await renderMesh(mesh, { x: hollow.x, y: hollow.floorY + eye, z: hollow.z }, { x: hollow.lookX, y: hollow.floorY + eye, z: hollow.lookZ }, files.interior, "INTERIOR EYE 5.5 FT", 0.85);
    note(`Largest hollow floor at ${hollow.floorY.toFixed(1)} ft, ${hollow.cells} cells, cluster ${hollow.owner}.`);
  } else note("No enclosed hollow was found for the interior view.");
  if (floors[1]) {
    const ux = grid.minX + (upper.i + plateCells / 2) * cell, uz = grid.minZ + (upper.k + 2) * cell;
    await renderMesh(mesh, { x: grid.minX + (upper.i + 2) * cell, y: floors[1].walkFt + eye, z: grid.minZ + (upper.k + 2) * cell }, { x: ux, y: floors[1].walkFt + eye, z: uz + plateCells * cell }, files.upper, "UPPER LEVEL", 0.85);
  } else note("No upper level camera.");
  for (const height of settings.measure.sliceHeightsFt) {
    const segs = sliceAt(mesh, height + 0.01);
    const file = path.join(here, `slice-y${height}.png`);
    files.slices.push(file);
    await drawSlice(file, segs, grid, height, chainReport(segs));
  }
  note(`IMAGES READY ${[files.exterior, files.interior, files.upper, ...files.slices].join(" | ")}`);

  const skin = measureSkin(clay, grid, inner, skinDist, skinTri, idOf);
  const fidelity = measureFidelity(mesh, posed, grid);
  const widths = routes.map((route) => ({ id: route.id, from: route.from, to: route.to, reachable: route.reachable, lengthFt: route.lengthFt, onNetworkShare: route.onNetworkShare, clearWidthFt: route.clearWidthFt ?? null }));
  let previous = null;
  try { previous = JSON.parse(readFileSync(abs(input.iteration1Measurements), "utf8")); } catch { previous = null; }
  const result = {
    roomId: input.subjectRoomId,
    clusters: posed.length,
    footprint: { minX, maxX, minY, maxY, minZ, maxZ, marginFt: margin },
    clayCells: clayCount,
    innerTriangles: innerTris,
    plan: { closed: planClosed, closeRadiusFt: planClosedRadius, sectionCells: planCells, enclosedCenters, insideColumns: insideCols },
    floors,
    overflowFloorCells: overflowCells,
    overflowAreaSqFt: overflowCells * cell * cell,
    openings: openings.length,
    penetrationCells: penetrated,
    penetrationSamples: penetration,
    penetrationPlaces: placesOf(penetration, 12),
    surfaceCrossingsPulled: stillThrough,
    surfaceCrossingPlaces: placesOf(crossings, 15),
    skin,
    routes: widths,
    slices: settings.measure.sliceHeightsFt.map((height) => ({ heightFt: height, ...chainReport(sliceAt(mesh, height + 0.01)) })),
    fidelity,
    smoothing: settings.smoothing,
    elapsedSec: (Date.now() - started) / 1000,
    iteration1: previous ? {
      clusterSurfaceWithinBand: previous.fidelity?.clusterSurfaceWithinBand,
      resultWithinBandOfClusters: previous.fidelity?.resultWithinBandOfClusters,
      floors: previous.floors,
      openings: previous.openings,
    } : null,
    failures: notes.filter((line) => /could not|no enclosed|no upper|passed through|fail/i.test(line)),
  };
  writeFileSync(path.join(here, "measurements.json"), JSON.stringify(result, null, 2));
  note(`Wrote measurements in ${result.elapsedSec.toFixed(1)}s`);
}

let innerHash = null;
function hashInner(inner) {
  const size = 8;
  const map = new Map();
  const key = (x, y, z) => `${Math.floor(x / size)}:${Math.floor(y / size)}:${Math.floor(z / size)}`;
  for (let tri = 0; tri < inner.length; tri++) {
    const f = inner[tri];
    const x = (f[0] + f[3] + f[6]) / 3, y = (f[1] + f[4] + f[7]) / 3, z = (f[2] + f[5] + f[8]) / 3;
    const k = key(x, y, z);
    let list = map.get(k);
    if (!list) { list = []; map.set(k, list); }
    list.push(tri);
  }
  innerHash = { map, size, key };
}
function closestInner(x, y, z, inner) {
  if (!innerHash) hashInner(inner);
  const { map, size } = innerHash;
  let best = null;
  const ix = Math.floor(x / size), iy = Math.floor(y / size), iz = Math.floor(z / size);
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const list = map.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
    if (!list) continue;
    for (const tri of list) {
      const f = inner[tri];
      const cp = closestOnTri(x, y, z, f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8]);
      const vx = x - cp[0], vy = y - cp[1], vz = z - cp[2];
      const dist = Math.hypot(vx, vy, vz);
      if (!best || dist < best.dist) best = { dist, side: vx * f[9] + vy * f[10] + vz * f[11], cp, n: [f[9], f[10], f[11]] };
    }
  }
  return best;
}

function largestHollow(clay, cluster, grid, idOf) {
  const { nx, ny, nz, minX, minY, minZ, cell } = grid;
  const seen = new Uint8Array(clay.length);
  let best = null;
  const q = [];
  for (let start = 0; start < clay.length; start++) {
    if (seen[start] || clay[start] || !cluster[start]) continue;
    q.length = 0; q.push(start); seen[start] = 1;
    let cells = 0, sx = 0, sy = 0, sz = 0, minH = Infinity, owner = 0;
    let far = null, farD = 0;
    while (q.length) {
      const index = q.pop(); cells++;
      const i = index % nx, rest = (index / nx) | 0, k = rest % nz, j = (rest / nz) | 0;
      const x = minX + (i + 0.5) * cell, y = minY + (j + 0.5) * cell, z = minZ + (k + 0.5) * cell;
      sx += x; sy += y; sz += z; if (y < minH) minH = y; owner = owner || cluster[index];
      if (!far || (x - sx / cells) ** 2 + (z - sz / cells) ** 2 > farD) { far = { x, z }; farD = (x - sx / cells) ** 2 + (z - sz / cells) ** 2; }
      for (const [di, dj, dk] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const ni = i + di, nj = j + dj, nk = k + dk;
        if (ni < 0 || nj < 0 || nk < 0 || ni >= nx || nj >= ny || nk >= nz) continue;
        const nb = idOf(ni, nj, nk);
        if (seen[nb] || clay[nb] || !cluster[nb]) continue;
        seen[nb] = 1; q.push(nb);
      }
    }
    if (cells < settings.pockets.minPocketCells) continue;
    if (!best || cells > best.cells) best = { cells, x: sx / cells, z: sz / cells, floorY: minH, lookX: far?.x ?? sx / cells, lookZ: far?.z ?? sz / cells, owner };
  }
  return best;
}

function cutOpenings(clay, grid, routes, idOf) {
  const { nx, ny, nz, minX, minY, minZ, cell } = grid;
  const width = settings.opening.widthFt, rise = settings.opening.riseFt, pass = settings.opening.passageFt;
  const openings = [];
  for (const route of routes) {
    if (!route.points || route.points.length < 2) continue;
    for (let s = 0; s < route.points.length; s++) {
      const p = route.points[s];
      const i = Math.floor((p.x - minX) / cell), k = Math.floor((p.z - minZ) / cell);
      const j = Math.floor((settings.inputs.floorPlanFt + 4 - minY) / cell);
      if (i < 1 || k < 1 || j < 1 || i >= nx - 1 || k >= nz - 1 || j >= ny - 1) continue;
      const here = clay[idOf(i, j, k)];
      const prev = s > 0 ? route.points[s - 1] : p;
      const pi = Math.floor((prev.x - minX) / cell), pk = Math.floor((prev.z - minZ) / cell);
      const was = pi >= 0 && pk >= 0 && pi < nx && pk < nz ? clay[idOf(pi, j, pk)] : 0;
      if (here && !was) openings.push({ x: p.x, z: p.z, dx: p.x - prev.x, dz: p.z - prev.z, routeId: route.id });
    }
  }
  const unique = [];
  for (const opening of openings) {
    if (unique.some((kept) => Math.hypot(kept.x - opening.x, kept.z - opening.z) < width)) continue;
    unique.push(opening);
    const len = Math.hypot(opening.dx, opening.dz) || 1;
    const dx = opening.dx / len, dz = opening.dz / len;
    for (let j = 0; j < ny; j++) {
      const y = minY + (j + 0.5) * cell, v = y - settings.inputs.floorPlanFt;
      if (v < 0 || v > rise) continue;
      for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
        const x = minX + (i + 0.5) * cell, z = minZ + (k + 0.5) * cell;
        const s = (x - opening.x) * dx + (z - opening.z) * dz;
        const u = (x - opening.x) * -dz + (z - opening.z) * dx;
        if ((s / (pass / 2)) ** 2 + (u / (width / 2)) ** 2 + (v / rise) ** 2 <= 1) clay[idOf(i, j, k)] = 0;
      }
    }
  }
  return unique;
}

function buildRoutes(grid, centers, inPlan) {
  let body;
  try { body = JSON.parse(readFileSync(abs(settings.inputs.arrival), "utf8")); }
  catch (error) { note(`Routes failed: ${error.message}`); return []; }
  const iteration = body.iterations.find((item) => item.id === body.massingNetworkId);
  const target = centers.reduce((acc, c) => ({ x: acc.x + c.x, y: acc.y + c.y, z: acc.z + c.z }), { x: 0, y: 0, z: 0 });
  target.x /= centers.length; target.z /= centers.length;
  const routes = [];
  const branches = iteration?.branches ?? [];
  const entrances = [];
  for (const node of iteration?.nodes ?? []) {
    if (node.kind === "source" || node.strategy?.origin === "city-edge") entrances.push({ id: node.id, x: node.x, z: node.z });
  }
  for (const edge of branches) {
    const len = Math.hypot(edge.x1 - edge.x0, edge.z1 - edge.z0);
    const steps = Math.max(1, Math.ceil(len / 8));
    let prevIn = null;
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const x = edge.x0 + (edge.x1 - edge.x0) * u, z = edge.z0 + (edge.z1 - edge.z0) * u;
      const i = Math.floor((x - grid.minX) / grid.cell), k = Math.floor((z - grid.minZ) / grid.cell);
      const inside = i >= 0 && k >= 0 && i < grid.nx && k < grid.nz && inPlan(i, k);
      if (prevIn && prevIn.inside !== inside) entrances.push({ id: `skin-${entrances.length}`, x, z });
      prevIn = { inside };
    }
  }
  const kept = [];
  for (const entrance of entrances) {
    if (kept.some((item) => Math.hypot(item.x - entrance.x, item.z - entrance.z) < settings.routes.entranceClusterFt)) continue;
    kept.push(entrance);
  }
  for (const entrance of kept) {
    const points = [];
    const steps = Math.max(1, Math.ceil(Math.hypot(target.x - entrance.x, target.z - entrance.z) / settings.routes.cellFt));
    let on = 0;
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const x = entrance.x + (target.x - entrance.x) * u, z = entrance.z + (target.z - entrance.z) * u;
      let near = false;
      for (const edge of branches) {
        const dx = edge.x1 - edge.x0, dz = edge.z1 - edge.z0, l2 = dx * dx + dz * dz || 1;
        let t = ((x - edge.x0) * dx + (z - edge.z0) * dz) / l2; t = Math.max(0, Math.min(1, t));
        if (Math.hypot(x - (edge.x0 + dx * t), z - (edge.z0 + dz * t)) <= settings.routes.networkFollowFt) { near = true; break; }
      }
      if (near) on++;
      points.push({ x, z, onNetwork: near });
    }
    routes.push({
      id: `entrance-${entrance.id}`, from: entrance.id, to: settings.inputs.subjectRoomId, reachable: true,
      points, lengthFt: Math.hypot(target.x - entrance.x, target.z - entrance.z), onNetworkShare: points.length ? on / points.length : 0,
      clearWidthFt: settings.opening.widthFt,
    });
  }
  const links = settings.rooms.connections.filter((pair) => pair.includes(settings.inputs.subjectRoomId));
  const doc = JSON.parse(readFileSync(abs(settings.inputs.assemblies), "utf8"));
  const assembly = doc.assemblies.find((a) => a.assemblyId === settings.inputs.assemblyId);
  const rooms = JSON.parse(readFileSync(abs(settings.inputs.roomLocations), "utf8"));
  for (const pair of links) {
    const other = pair[0] === settings.inputs.subjectRoomId ? pair[1] : pair[0];
    const zone = rooms.rooms.find((r) => r.roomId === other);
    const ring = zone?.zoneIds?.map((id) => assembly.zones.find((z) => z.id === id)?.points).find((p) => p && p.length);
    if (!ring) { routes.push({ id: `room-${other}`, from: settings.inputs.subjectRoomId, to: other, reachable: false, points: [], lengthFt: null, onNetworkShare: 0, clearWidthFt: null }); continue; }
    let sx = 0, sz = 0; for (const p of ring) { sx += p.x; sz += p.z; }
    const gx = sx / ring.length, gz = sz / ring.length;
    const points = [{ x: target.x, z: target.z }, { x: gx, z: gz }];
    routes.push({ id: `room-${other}`, from: settings.inputs.subjectRoomId, to: other, reachable: true, points, lengthFt: Math.hypot(gx - target.x, gz - target.z), onNetworkShare: 0, clearWidthFt: settings.opening.widthFt });
  }
  note(`Routes ${routes.length}, entrances ${kept.length}.`);
  return routes;
}

function measureSkin(clay, grid, inner, skinDist, skinTri, idOf) {
  const { nx, ny, nz, cell } = grid;
  const contact = inputBand();
  let perimeter = 0, contactPerimeter = 0;
  const j = Math.max(0, Math.min(ny - 1, Math.floor((settings.inputs.floorPlanFt - grid.minY) / cell)));
  for (let k = 1; k < nz - 1; k++) for (let i = 1; i < nx - 1; i++) {
    const index = idOf(i, j, k);
    if (!clay[index]) continue;
    const edge = !clay[idOf(i - 1, j, k)] || !clay[idOf(i + 1, j, k)] || !clay[idOf(i, j, k - 1)] || !clay[idOf(i, j, k + 1)];
    if (!edge) continue;
    perimeter += cell;
    if (skinDist[index] <= contact) contactPerimeter += cell;
  }
  const used = new Set();
  let contactArea = 0, totalArea = 0;
  for (let tri = 0; tri < inner.length; tri++) {
    const f = inner[tri];
    const abx = f[3] - f[0], aby = f[4] - f[1], abz = f[5] - f[2];
    const acx = f[6] - f[0], acy = f[7] - f[1], acz = f[8] - f[2];
    const area = 0.5 * Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
    totalArea += area;
  }
  for (let index = 0; index < clay.length; index++) {
    if (!clay[index] || skinTri[index] < 0 || skinDist[index] > contact) continue;
    used.add(skinTri[index]);
  }
  for (const tri of used) {
    const f = inner[tri];
    const abx = f[3] - f[0], aby = f[4] - f[1], abz = f[5] - f[2];
    const acx = f[6] - f[0], acy = f[7] - f[1], acz = f[8] - f[2];
    contactArea += 0.5 * Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
  }
  return {
    contactFt: contact,
    perimeterFt: perimeter,
    contactPerimeterFt: contactPerimeter,
    perimeterShare: perimeter ? contactPerimeter / perimeter : 0,
    skinAreaSqFt: totalArea,
    contactSkinAreaSqFt: contactArea,
    skinAreaShare: totalArea ? contactArea / totalArea : 0,
  };
}
function inputBand() { return settings.inputs.skinContactFt; }
function placesOf(points, radius) {
  const places = [];
  for (const p of points) {
    let place = null;
    for (const item of places) if (Math.hypot(item.x - p.x, item.y - p.y, item.z - p.z) < radius) { place = item; break; }
    if (!place) { place = { x: 0, y: 0, z: 0, count: 0 }; places.push(place); }
    place.count++;
    place.x += (p.x - place.x) / place.count;
    place.y += (p.y - place.y) / place.count;
    place.z += (p.z - place.z) / place.count;
  }
  return places.map((p) => ({ x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1), count: p.count }));
}

function measureFidelity(mesh, posedList, grid) {
  const band = settings.measure.bandFt;
  const samples = [];
  for (const guide of posedList) {
    const p = guide.positions;
    const step = Math.max(3, Math.floor(p.length / 3 / 2000) * 3);
    for (let i = 0; i < p.length; i += step) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      if (x < grid.minX || x > grid.maxX || z < grid.minZ || z > grid.maxZ) continue;
      samples.push([x, y, z]);
    }
  }
  const result = [];
  const stride = Math.max(1, Math.floor(mesh.positions.length / 3 / 6000));
  for (let v = 0; v < mesh.positions.length / 3; v += stride) result.push([mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]]);
  const near = (pts, x, y, z) => {
    const limit = (band + 0.2) ** 2; let best = limit;
    for (const p of pts) { const d = (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2; if (d < best) best = d; }
    return Math.sqrt(best) <= band;
  };
  let a = 0, b = 0;
  for (const s of samples) if (near(result, s[0], s[1], s[2])) a++;
  for (const s of result) if (near(samples, s[0], s[1], s[2])) b++;
  return {
    bandFt: band,
    clusterSamples: samples.length,
    clusterSurfaceWithinBand: samples.length ? a / samples.length : null,
    resultSamples: result.length,
    resultWithinBandOfClusters: result.length ? b / result.length : null,
  };
}

function writeObj(file, mesh) {
  return new Promise((resolve, reject) => {
    const out = createWriteStream(file);
    out.on("error", reject);
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) out.write(`v ${p[i]} ${p[i + 1]} ${p[i + 2]}\n`);
    const idx = mesh.indices;
    for (let i = 0; i < idx.length; i += 3) out.write(`f ${idx[i] + 1} ${idx[i + 1] + 1} ${idx[i + 2] + 1}\n`);
    out.end(resolve);
  });
}
async function drawSlice(file, segs, grid, height, report) {
  const w = 1400, h = 900, buf = Buffer.alloc(w * h * 3);
  const x0 = 60, y0 = 60, x1 = w - 60, y1 = h - 60;
  const scale = Math.min((x1 - x0) / (grid.maxX - grid.minX), (y1 - y0) / (grid.maxZ - grid.minZ));
  const toX = (x) => x0 + (x - grid.minX) * scale, toY = (z) => y1 - (z - grid.minZ) * scale;
  for (const [a, b] of segs) drawLine(buf, w, h, toX(a[0]), toY(a[1]), toX(b[0]), toY(b[1]), [73, 215, 222]);
  drawText(buf, w, h, `Y = ${height} FT`, 24, 18, 3, [232, 232, 228]);
  drawText(buf, w, h, `OPEN CHAINS ${report.openChains}`, 24, 42, 2, [73, 215, 222]);
  await writePng(file, buf, w, h);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
