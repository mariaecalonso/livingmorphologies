/**
 * Isolated room carve. Every adjustable value is read from carve-settings.json.
 * Writes only into this folder.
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

function val(node) {
  if (node && typeof node === "object" && !Array.isArray(node) && Object.prototype.hasOwnProperty.call(node, "value")) {
    return node.value;
  }
  return node;
}

const cfg = {
  inputs: settings.inputs,
  voxel: settings.grid.voxelFt,
  padPlan: settings.grid.planPaddingFt,
  yMin: settings.grid.yMinFt,
  yMax: settings.grid.yMaxFt,
  round: settings.softness.roundingRadiusFt,
  fillet: settings.softness.wallBaseFilletFt,
  smoothIters: settings.softness.meshSmoothIterations,
  smoothFactor: settings.softness.meshSmoothFactor,
  massShare: val(settings.massKeptShare),
  minWall: settings.massKeptShare.minWallFt,
  maxWall: settings.massKeptShare.maxWallFt,
  fidelity: val(settings.fidelityLimitFt),
  clearWidth: val(settings.circulationClearWidthFt),
  floors: settings.floors.levels,
  boundary: val(settings.boundaryWallFt),
  opening: settings.opening,
  routes: settings.routes,
  rooms: settings.rooms,
  measure: settings.measure,
};

const abs = (rel) => path.join(root, rel);
const notes = [];
function note(message) {
  notes.push(message);
  console.log(message);
}

function unpackF32(value) {
  const bytes = Buffer.from(value, "base64");
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}
function unpackU32(value) {
  const bytes = Buffer.from(value, "base64");
  return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i].z;
    const yj = ring[j].z;
    if (yi > z !== yj > z && x < ((ring[j].x - ring[i].x) * (z - yi)) / (yj - yi || 1e-9) + ring[i].x) inside = !inside;
  }
  return inside;
}
function inRings(x, z, rings) {
  for (const ring of rings) if (pointInRing(x, z, ring)) return true;
  return false;
}
function ringBounds(rings) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const ring of rings) {
    for (const p of ring) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
  }
  return { minX, maxX, minZ, maxZ };
}
function centroid(rings) {
  let x = 0;
  let z = 0;
  let n = 0;
  for (const ring of rings) {
    for (const p of ring) {
      x += p.x;
      z += p.z;
      n += 1;
    }
  }
  return n ? { x: x / n, z: z / n } : { x: 0, z: 0 };
}

function uniqueSorted(ys) {
  if (ys.length < 2) return ys;
  ys.sort((a, b) => a - b);
  const out = [ys[0]];
  for (let i = 1; i < ys.length; i += 1) if (ys[i] - out[out.length - 1] > 1e-3) out.push(ys[i]);
  return out;
}
function pairHits(ys) {
  const sorted = uniqueSorted(ys);
  const spans = [];
  for (let i = 0; i + 1 < sorted.length; i += 2) spans.push([sorted[i], sorted[i + 1]]);
  return { spans, odd: sorted.length % 2 === 1 };
}
function unionSpans(spans) {
  if (spans.length < 2) return spans;
  spans.sort((a, b) => a[0] - b[0]);
  const out = [[spans[0][0], spans[0][1]]];
  for (let i = 1; i < spans.length; i += 1) {
    const last = out[out.length - 1];
    if (spans[i][0] <= last[1] + 1e-2) last[1] = Math.max(last[1], spans[i][1]);
    else out.push([spans[i][0], spans[i][1]]);
  }
  return out;
}
function intersectSpans(a, b) {
  const out = [];
  for (const left of a) {
    for (const right of b) {
      const lo = Math.max(left[0], right[0]);
      const hi = Math.min(left[1], right[1]);
      if (hi > lo) out.push([lo, hi]);
    }
  }
  return out;
}
function covers(spans, y) {
  for (const span of spans) if (y >= span[0] && y <= span[1]) return true;
  return false;
}

function rasterColumns(positions, indices, originX, originZ, cell, nx, nz) {
  const hits = Array.from({ length: nx * nz }, () => []);
  const tris = indices.length / 3;
  let used = 0;
  for (let t = 0; t < tris; t += 1) {
    const a = indices[t * 3] * 3;
    const b = indices[t * 3 + 1] * 3;
    const c = indices[t * 3 + 2] * 3;
    const ax = positions[a];
    const ay = positions[a + 1];
    const az = positions[a + 2];
    const bx = positions[b];
    const by = positions[b + 1];
    const bz = positions[b + 2];
    const cx = positions[c];
    const cy = positions[c + 1];
    const cz = positions[c + 2];
    const minX = Math.min(ax, bx, cx);
    const maxX = Math.max(ax, bx, cx);
    const minZ = Math.min(az, bz, cz);
    const maxZ = Math.max(az, bz, cz);
    let i0 = Math.floor((minX - originX) / cell);
    let i1 = Math.floor((maxX - originX) / cell);
    let k0 = Math.floor((minZ - originZ) / cell);
    let k1 = Math.floor((maxZ - originZ) / cell);
    if (i1 < 0 || k1 < 0 || i0 >= nx || k0 >= nz) continue;
    if (i0 < 0) i0 = 0;
    if (k0 < 0) k0 = 0;
    if (i1 >= nx) i1 = nx - 1;
    if (k1 >= nz) k1 = nz - 1;
    const denom = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(denom) < 1e-8) continue;
    used += 1;
    for (let i = i0; i <= i1; i += 1) {
      for (let k = k0; k <= k1; k += 1) {
        const x = originX + (i + 0.5) * cell;
        const z = originZ + (k + 0.5) * cell;
        const w0 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / denom;
        const w1 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-5 || w1 < -1e-5 || w2 < -1e-5) continue;
        hits[i + k * nx].push(w0 * ay + w1 * by + w2 * cy);
      }
    }
  }
  let odd = 0;
  const roof = new Float32Array(nx * nz);
  roof.fill(NaN);
  const outer = new Array(nx * nz).fill(null);
  const spans = hits.map((ys, col) => {
    if (ys.length) {
      let high = -Infinity;
      let low = Infinity;
      for (const y of ys) {
        if (y > high) high = y;
        if (y < low) low = y;
      }
      roof[col] = high;
      if (high > low) outer[col] = [low, high];
    }
    const paired = pairHits(ys);
    if (paired.odd) odd += 1;
    return paired.spans;
  });
  return { spans, roof, outer, odd, used, tris };
}

function centerLocal(positions) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const local = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    local[i] = positions[i] - cx;
    local[i + 1] = positions[i + 1] - minY;
    local[i + 2] = positions[i + 2] - cz;
  }
  return local;
}
function posePositions(local, transform) {
  const rx = ((transform.rotationX ?? 0) * Math.PI) / 180;
  const ry = (-transform.rotationY * Math.PI) / 180;
  const rz = ((transform.rotationZ ?? 0) * Math.PI) / 180;
  const mx = transform.mirror === "x" ? -1 : 1;
  const mz = transform.mirror === "z" ? -1 : 1;
  const cxr = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  const out = new Float32Array(local.length);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < local.length; i += 3) {
    const x = local[i] * mx;
    const y = local[i + 1];
    const z = local[i + 2] * mz;
    const x1 = x * cz - y * sz;
    const y1 = x * sz + y * cz;
    const y2 = y1 * cxr - z * sx;
    const z2 = y1 * sx + z * cxr;
    const x3 = transform.x + (x1 * cy + z2 * sy);
    const y3 = transform.y + y2;
    const z3 = transform.z + (-x1 * sy + z2 * cy);
    out[i] = x3;
    out[i + 1] = y3;
    out[i + 2] = z3;
    if (x3 < minX) minX = x3;
    if (y3 < minY) minY = y3;
    if (z3 < minZ) minZ = z3;
    if (x3 > maxX) maxX = x3;
    if (y3 > maxY) maxY = y3;
    if (z3 > maxZ) maxZ = z3;
  }
  return { positions: out, bounds: { minX, maxX, minY, maxY, minZ, maxZ } };
}

function readOutline(file) {
  const bytes = readFileSync(file);
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  const expected = 8 + vertices * 12 + indexCount * 4;
  if (expected !== bytes.length) throw new Error(`Enclosure outline header does not match the file length (${expected} vs ${bytes.length}).`);
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return {
    positions: new Float32Array(copy, 8, vertices * 3),
    indices: new Uint32Array(copy, 8 + vertices * 12, indexCount),
  };
}
function readVoid(file) {
  const body = JSON.parse(readFileSync(file, "utf8"));
  if (!body.positions || !body.indices) throw new Error("Habitable void mesh has no packed positions.");
  return { positions: unpackF32(body.positions), indices: unpackU32(body.indices), triangles: body.triangles ?? 0, key: body.key ?? "" };
}

function loadZones(ids) {
  const zoning = JSON.parse(readFileSync(abs(cfg.inputs.zoning), "utf8"));
  const regions = zoning.regions ?? zoning.zones ?? [];
  const assemblies = JSON.parse(readFileSync(abs(cfg.inputs.assemblies), "utf8"));
  const assembly = assemblies.assemblies.find((item) => item.assemblyId === cfg.inputs.assemblyId);
  if (!assembly) throw new Error(`Assembly ${cfg.inputs.assemblyId} is not in the assemblies file.`);
  const byId = new Map();
  for (const id of ids) {
    const drawn = regions.find((region) => region.id === id);
    const saved = assembly.zones.find((zone) => zone.id === id);
    const points = drawn?.points?.length >= 3 ? drawn.points : saved?.points;
    if (!points || points.length < 3) {
      note(`Zone ${id} has no polygon in the designer zoning or on ${cfg.inputs.assemblyId}.`);
      continue;
    }
    if (drawn?.points && saved?.points && drawn.points.length !== saved.points.length) {
      note(`Zone ${id} polygon length differs: designer zoning ${drawn.points.length}, assembly ${saved.points.length}. The designer polygon is used.`);
    }
    byId.set(id, points);
  }
  return { assembly, zones: byId };
}

function loadMesh(programId, clusterId) {
  const file = path.join(abs(cfg.inputs.clustersDir), programId, `${clusterId.replaceAll(":", "__")}.json`);
  const body = JSON.parse(readFileSync(file, "utf8"));
  return { local: centerLocal(unpackF32(body.mesh.positions)), indices: unpackU32(body.mesh.indices), triangles: body.mesh.triangles };
}

function bfs(seedWhere, limitTo) {
  const { nx, ny, nz } = seedWhere;
  const n = nx * ny * nz;
  const dist = new Uint16Array(n);
  dist.fill(65535);
  const q = new Int32Array(n);
  let qh = 0;
  let qt = 0;
  const id = (i, j, k) => i + nx * (k + nz * j);
  for (let j = 0; j < ny; j += 1) {
    for (let k = 0; k < nz; k += 1) {
      for (let i = 0; i < nx; i += 1) {
        const index = id(i, j, k);
        if (!limitTo(index)) continue;
        const surface =
          i === 0 || !limitTo(id(i - 1, j, k)) ||
          i === nx - 1 || !limitTo(id(i + 1, j, k)) ||
          j === 0 || !limitTo(id(i, j - 1, k)) ||
          j === ny - 1 || !limitTo(id(i, j + 1, k)) ||
          k === 0 || !limitTo(id(i, j, k - 1)) ||
          k === nz - 1 || !limitTo(id(i, j, k + 1));
        if (surface) {
          dist[index] = 0;
          q[qt++] = index;
        }
      }
    }
  }
  const neighbors = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  while (qh < qt) {
    const index = q[qh++];
    const i = index % nx;
    const rest = (index / nx) | 0;
    const k = rest % nz;
    const j = (rest / nz) | 0;
    const next = dist[index] + 1;
    for (const [di, dj, dk] of neighbors) {
      const ni = i + di;
      const nj = j + dj;
      const nk = k + dk;
      if (ni < 0 || nj < 0 || nk < 0 || ni >= nx || nj >= ny || nk >= nz) continue;
      const neighbor = id(ni, nj, nk);
      if (!limitTo(neighbor) || dist[neighbor] <= next) continue;
      dist[neighbor] = next;
      q[qt++] = neighbor;
    }
  }
  return dist;
}

function chooseThickness(dist, inside, target, minFt, maxFt, cell) {
  let count = 0;
  let maxD = 0;
  for (let i = 0; i < inside.length; i += 1) {
    if (!inside[i]) continue;
    count += 1;
    if (dist[i] !== 65535 && dist[i] > maxD) maxD = dist[i];
  }
  const minT = Math.max(0, Math.ceil(minFt / cell) - 1);
  const maxT = Math.max(minT, Math.floor(maxFt / cell) - 1);
  let bestT = minT;
  let bestShare = count ? 0 : 1;
  let bestGap = Infinity;
  for (let t = minT; t <= maxT; t += 1) {
    let kept = 0;
    for (let i = 0; i < inside.length; i += 1) if (inside[i] && dist[i] <= t) kept += 1;
    const share = count ? kept / count : 1;
    const gap = Math.abs(share - target);
    if (gap < bestGap - 1e-6) {
      bestGap = gap;
      bestT = t;
      bestShare = share;
    }
  }
  return { thicknessCells: bestT, thicknessFt: (bestT + 1) * cell, share: bestShare, clusterCells: count, maxDepthFt: (maxD + 1) * cell };
}

function extractSurface(solid, grid) {
  const { nx, ny, nz, minX, minY, minZ, cell } = grid;
  const id = (i, j, k) => i + nx * (k + nz * j);
  const on = (i, j, k) => i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && solid[id(i, j, k)] === 1;
  const map = new Map();
  const positions = [];
  const indices = [];
  function vertex(i, j, k) {
    const key = `${i},${j},${k}`;
    const found = map.get(key);
    if (found !== undefined) return found;
    const index = positions.length / 3;
    positions.push(minX + i * cell, minY + j * cell, minZ + k * cell);
    map.set(key, index);
    return index;
  }
  function quad(a, b, c, d) {
    indices.push(a, b, c, a, c, d);
  }
  for (let j = 0; j < ny; j += 1) {
    for (let k = 0; k < nz; k += 1) {
      for (let i = 0; i < nx; i += 1) {
        if (!on(i, j, k)) continue;
        if (!on(i - 1, j, k)) quad(vertex(i, j, k), vertex(i, j, k + 1), vertex(i, j + 1, k + 1), vertex(i, j + 1, k));
        if (!on(i + 1, j, k)) quad(vertex(i + 1, j, k), vertex(i + 1, j + 1, k), vertex(i + 1, j + 1, k + 1), vertex(i + 1, j, k + 1));
        if (!on(i, j - 1, k)) quad(vertex(i, j, k), vertex(i + 1, j, k), vertex(i + 1, j, k + 1), vertex(i, j, k + 1));
        if (!on(i, j + 1, k)) quad(vertex(i, j + 1, k), vertex(i, j + 1, k + 1), vertex(i + 1, j + 1, k + 1), vertex(i + 1, j + 1, k));
        if (!on(i, j, k - 1)) quad(vertex(i, j, k), vertex(i, j + 1, k), vertex(i + 1, j + 1, k), vertex(i + 1, j, k));
        if (!on(i, j, k + 1)) quad(vertex(i, j, k + 1), vertex(i + 1, j, k + 1), vertex(i + 1, j + 1, k + 1), vertex(i, j + 1, k + 1));
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function smoothMesh(mesh, iterations, factor, limit) {
  const { positions, indices } = mesh;
  const count = positions.length / 3;
  const original = Float32Array.from(positions);
  const acc = new Float64Array(positions.length);
  const deg = new Uint32Array(count);
  for (let iter = 0; iter < iterations; iter += 1) {
    acc.fill(0);
    deg.fill(0);
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t];
      const b = indices[t + 1];
      const c = indices[t + 2];
      const tri = [a, b, c];
      for (let s = 0; s < 3; s += 1) {
        const v = tri[s];
        const n0 = tri[(s + 1) % 3];
        const n1 = tri[(s + 2) % 3];
        acc[v * 3] += positions[n0 * 3] + positions[n1 * 3];
        acc[v * 3 + 1] += positions[n0 * 3 + 1] + positions[n1 * 3 + 1];
        acc[v * 3 + 2] += positions[n0 * 3 + 2] + positions[n1 * 3 + 2];
        deg[v] += 2;
      }
    }
    for (let v = 0; v < count; v += 1) {
      if (!deg[v]) continue;
      const ax = acc[v * 3] / deg[v];
      const ay = acc[v * 3 + 1] / deg[v];
      const az = acc[v * 3 + 2] / deg[v];
      let x = positions[v * 3] + factor * (ax - positions[v * 3]);
      let y = positions[v * 3 + 1] + factor * (ay - positions[v * 3 + 1]);
      let z = positions[v * 3 + 2] + factor * (az - positions[v * 3 + 2]);
      let dx = x - original[v * 3];
      let dy = y - original[v * 3 + 1];
      let dz = z - original[v * 3 + 2];
      const d = Math.hypot(dx, dy, dz);
      if (d > limit && d > 0) {
        const scale = limit / d;
        x = original[v * 3] + dx * scale;
        y = original[v * 3 + 1] + dy * scale;
        z = original[v * 3 + 2] + dz * scale;
      }
      positions[v * 3] = x;
      positions[v * 3 + 1] = y;
      positions[v * 3 + 2] = z;
    }
  }
  return mesh;
}

function sliceAt(mesh, y) {
  const { positions, indices } = mesh;
  const segs = [];
  for (let t = 0; t < indices.length; t += 3) {
    const ids = [indices[t], indices[t + 1], indices[t + 2]];
    const pts = [];
    for (let e = 0; e < 3; e += 1) {
      const ia = ids[e] * 3;
      const ib = ids[(e + 1) % 3] * 3;
      const ya = positions[ia + 1];
      const yb = positions[ib + 1];
      const da = ya - y;
      const db = yb - y;
      if (da === 0 && db === 0) continue;
      if (da === 0) pts.push([positions[ia], positions[ia + 2]]);
      else if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
        const u = da / (da - db);
        pts.push([positions[ia] + (positions[ib] - positions[ia]) * u, positions[ia + 2] + (positions[ib + 2] - positions[ia + 2]) * u]);
      }
    }
    const unique = [];
    for (const p of pts) {
      if (!unique.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-4)) unique.push(p);
    }
    if (unique.length >= 2) segs.push([unique[0], unique[1]]);
  }
  return segs;
}

function chainReport(segs) {
  const tol = 0.05;
  const keyOf = (p) => `${Math.round(p[0] / tol)}:${Math.round(p[1] / tol)}`;
  const verts = new Map();
  function vertex(p) {
    const key = keyOf(p);
    let found = verts.get(key);
    if (!found) {
      found = { key, degree: 0 };
      verts.set(key, found);
    }
    return found;
  }
  const edges = [];
  for (const [a, b] of segs) {
    const va = vertex(a);
    const vb = vertex(b);
    if (va.key === vb.key) continue;
    va.degree += 1;
    vb.degree += 1;
    edges.push([va.key, vb.key]);
  }
  const adj = new Map();
  for (const [a, b] of edges) {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b);
    adj.get(b).push(a);
  }
  const seen = new Set();
  let openChains = 0;
  let closedLoops = 0;
  let junctions = 0;
  let degreeOne = 0;
  for (const vert of verts.values()) if (vert.degree === 1) degreeOne += 1;
  for (const start of verts.keys()) {
    if (seen.has(start)) continue;
    const stack = [start];
    seen.add(start);
    let ones = 0;
    let other = 0;
    let size = 0;
    while (stack.length) {
      const key = stack.pop();
      size += 1;
      const degree = verts.get(key).degree;
      if (degree === 1) ones += 1;
      else if (degree !== 2) other += 1;
      for (const next of adj.get(key) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        stack.push(next);
      }
    }
    if (size < 2) continue;
    if (ones > 0) openChains += 1;
    else if (other > 0) junctions += 1;
    else closedLoops += 1;
  }
  return { segments: segs.length, openChains, closedLoops, junctions, degreeOneVertices: degreeOne };
}

function segSeg(ax, az, bx, bz, cx, cz, dx, dz) {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((cx - ax) * sz - (cz - az) * sx) / den;
  const u = ((cx - ax) * rz - (cz - az) * rx) / den;
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null;
  return { x: ax + rx * t, z: az + rz * t, t, dirX: rx, dirZ: rz };
}
function crossingsOf(points, rings) {
  const hits = [];
  for (let s = 0; s + 1 < points.length; s += 1) {
    const a = points[s];
    const b = points[s + 1];
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const hit = segSeg(a.x, a.z, b.x, b.z, ring[j].x, ring[j].z, ring[i].x, ring[i].z);
        if (hit) hits.push(hit);
      }
    }
  }
  return hits;
}

class Heap {
  constructor() {
    this.a = [];
  }
  push(cost, index) {
    const a = this.a;
    a.push({ cost, index });
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].cost <= a[i].cost) break;
      const tmp = a[p];
      a[p] = a[i];
      a[i] = tmp;
      i = p;
    }
  }
  pop() {
    const a = this.a;
    if (!a.length) return null;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].cost < a[m].cost) m = l;
        if (r < a.length && a[r].cost < a[m].cost) m = r;
        if (m === i) break;
        const tmp = a[m];
        a[m] = a[i];
        a[i] = tmp;
        i = m;
      }
    }
    return top;
  }
}

function dijkstra(walk, nx, nz, sources, costOf) {
  const n = walk.length;
  const dist = new Float64Array(n);
  dist.fill(Infinity);
  const prev = new Int32Array(n);
  prev.fill(-1);
  const heap = new Heap();
  for (const index of sources) {
    dist[index] = 0;
    heap.push(0, index);
  }
  while (true) {
    const item = heap.pop();
    if (!item) break;
    if (item.cost !== dist[item.index]) continue;
    const i = item.index % nx;
    const k = (item.index / nx) | 0;
    const nexts = [];
    if (i > 0) nexts.push(item.index - 1);
    if (i + 1 < nx) nexts.push(item.index + 1);
    if (k > 0) nexts.push(item.index - nx);
    if (k + 1 < nz) nexts.push(item.index + nx);
    for (const next of nexts) {
      if (!walk[next]) continue;
      const step = costOf(item.index, next);
      const nd = item.cost + step;
      if (nd < dist[next]) {
        dist[next] = nd;
        prev[next] = item.index;
        heap.push(nd, next);
      }
    }
  }
  return { dist, prev };
}
function trace(prev, start) {
  const path = [];
  let cursor = start;
  const guard = new Set();
  while (cursor >= 0 && !guard.has(cursor)) {
    guard.add(cursor);
    path.push(cursor);
    if (prev[cursor] < 0) break;
    cursor = prev[cursor];
  }
  return path.reverse();
}

function distPointSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len = dx * dx + dz * dz;
  if (len < 1e-8) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / len;
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

const FONT = {
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "01010", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "10101", "01010"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "=": ["00000", "00000", "11111", "00000", "11111", "00000", "00000"],
};

function drawText(buf, w, h, text, x, y, scale, rgb) {
  let cx = x;
  for (const char of text.toUpperCase()) {
    const glyph = FONT[char] ?? FONT[" "];
    for (let row = 0; row < glyph.length; row += 1) {
      for (let col = 0; col < glyph[row].length; col += 1) {
        if (glyph[row][col] !== "1") continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const px = cx + col * scale + sx;
            const py = y + row * scale + sy;
            if (px < 0 || py < 0 || px >= w || py >= h) continue;
            const o = (py * w + px) * 3;
            buf[o] = rgb[0];
            buf[o + 1] = rgb[1];
            buf[o + 2] = rgb[2];
          }
        }
      }
    }
    cx += 6 * scale;
  }
}
function plot(buf, w, h, x, y, rgb) {
  if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) return;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const o = ((y + dy) * w + (x + dx)) * 3;
      buf[o] = rgb[0];
      buf[o + 1] = rgb[1];
      buf[o + 2] = rgb[2];
    }
  }
}
function drawLine(buf, w, h, x0, y0, x1, y1, rgb) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  for (let s = 0; s <= steps; s += 1) {
    const u = s / steps;
    plot(buf, w, h, Math.round(x0 + (x1 - x0) * u), Math.round(y0 + (y1 - y0) * u), rgb);
  }
}

async function writePng(file, buf, w, h) {
  await sharp(Buffer.from(buf), { raw: { width: w, height: h, channels: 3 } }).png().toFile(file);
}

function frame(buf, w, h) {
  const rgb = [40, 44, 48];
  for (let x = 8; x < w - 8; x += 1) {
    plot(buf, w, h, x, 8, rgb);
    plot(buf, w, h, x, h - 9, rgb);
  }
  for (let y = 8; y < h - 8; y += 1) {
    plot(buf, w, h, 8, y, rgb);
    plot(buf, w, h, w - 9, y, rgb);
  }
}

async function main() {
  const started = Date.now();
  const roomsDoc = JSON.parse(readFileSync(abs(cfg.inputs.roomLocations), "utf8"));
  const subject = roomsDoc.rooms.find((room) => room.roomId === cfg.inputs.subjectRoomId);
  if (!subject) throw new Error(`Room ${cfg.inputs.subjectRoomId} is not in the room map.`);
  const avoid = new Set(cfg.inputs.avoidZoneIds ?? []);
  const subjectZones = subject.zoneIds.filter((id) => !avoid.has(id));
  note(`Subject room ${subject.roomId}, zones ${subjectZones.join(", ")}.`);

  const allZoneIds = [...new Set(roomsDoc.rooms.flatMap((room) => room.zoneIds))];
  const { assembly, zones } = loadZones(allZoneIds);
  const subjectRings = subjectZones.map((id) => zones.get(id)).filter(Boolean);
  if (!subjectRings.length) throw new Error("The subject room has no polygons.");
  const roomOfZone = new Map();
  for (const room of roomsDoc.rooms) for (const id of room.zoneIds) roomOfZone.set(id, room.roomId);

  const occupancy = assembly.occupancy.filter((item) => subjectZones.includes(item.zoneId));
  if (!occupancy.length) throw new Error("The subject room has no placed clusters.");
  note(`Placed clusters on the room: ${occupancy.length}.`);

  const plan = ringBounds(subjectRings);
  const meshCache = new Map();
  const posed = [];
  for (const occ of occupancy) {
    const key = `${occ.programId}|${occ.finishedClusterId}`;
    if (!meshCache.has(key)) {
      note(`Loading ${key}`);
      meshCache.set(key, loadMesh(occ.programId, occ.finishedClusterId));
    }
    const mesh = meshCache.get(key);
    const placed = posePositions(mesh.local, occ.transform);
    const overlaps =
      placed.bounds.maxX >= plan.minX &&
      placed.bounds.minX <= plan.maxX &&
      placed.bounds.maxZ >= plan.minZ &&
      placed.bounds.minZ <= plan.maxZ;
    posed.push({ occ, indices: mesh.indices, triangles: mesh.triangles, ...placed, overlaps });
    note(
      `${occ.occupancyId} ${overlaps ? "meets" : "misses"} the footprint  y ${placed.bounds.minY.toFixed(1)}..${placed.bounds.maxY.toFixed(1)}`,
    );
  }
  const guides = posed.filter((item) => item.overlaps);
  if (!guides.length) note("No placed cluster overlaps the room footprint. The block will still be built, with nothing to keep as cluster mass.");

  const cell = cfg.voxel;
  const grid = {
    cell,
    minX: plan.minX - cfg.padPlan,
    minY: cfg.yMin,
    minZ: plan.minZ - cfg.padPlan,
  };
  grid.nx = Math.ceil((plan.maxX + cfg.padPlan - grid.minX) / cell);
  grid.ny = Math.ceil((cfg.yMax - grid.minY) / cell);
  grid.nz = Math.ceil((plan.maxZ + cfg.padPlan - grid.minZ) / cell);
  grid.maxX = grid.minX + grid.nx * cell;
  grid.maxY = grid.minY + grid.ny * cell;
  grid.maxZ = grid.minZ + grid.nz * cell;
  const cells = grid.nx * grid.ny * grid.nz;
  note(`Grid ${grid.nx} x ${grid.ny} x ${grid.nz} (${cells} cells) at ${cell} ft.`);
  if (cells > 2_500_000) throw new Error("The grid is larger than this test is willing to allocate. Raise voxelFt in the settings.");

  note("Reading habitable void and enclosure outline.");
  const voidMesh = readVoid(abs(cfg.inputs.voidMesh));
  const outline = readOutline(abs(cfg.inputs.enclosureOutline));
  note(`Void triangles ${voidMesh.triangles || voidMesh.indices.length / 3}. Outline triangles ${outline.indices.length / 3}. Key ${voidMesh.key}`);

  note("Rasterizing void and enclosure outline over the room.");
  const voidCols = rasterColumns(voidMesh.positions, voidMesh.indices, grid.minX, grid.minZ, cell, grid.nx, grid.nz);
  const outlineCols = rasterColumns(outline.positions, outline.indices, grid.minX, grid.minZ, cell, grid.nx, grid.nz);
  note(`Void odd columns ${voidCols.odd}. Outline odd columns ${outlineCols.odd}.`);
  const reach = Math.max(1, Math.round(cfg.inputs.voidEnvelopeReachFt / cell));
  const voidOuter = new Array(grid.nx * grid.nz).fill(null);
  for (let k = 0; k < grid.nz; k += 1) {
    for (let i = 0; i < grid.nx; i += 1) {
      let low = Infinity;
      let high = -Infinity;
      const i0 = Math.max(0, i - reach);
      const i1 = Math.min(grid.nx - 1, i + reach);
      const k0 = Math.max(0, k - reach);
      const k1 = Math.min(grid.nz - 1, k + reach);
      for (let kk = k0; kk <= k1; kk += 1) {
        for (let ii = i0; ii <= i1; ii += 1) {
          if ((ii - i) * (ii - i) + (kk - k) * (kk - k) > reach * reach) continue;
          const span = voidCols.outer[ii + kk * grid.nx];
          if (!span) continue;
          if (span[0] < low) low = span[0];
          if (span[1] > high) high = span[1];
        }
      }
      if (high > low) voidOuter[i + k * grid.nx] = [low, high];
    }
  }

  const idOf = (i, j, k) => i + grid.nx * (k + grid.nz * j);
  const block = new Uint8Array(cells);
  const cluster = new Uint8Array(cells);
  let blockCells = 0;
  const columnIn = new Uint8Array(grid.nx * grid.nz);
  for (let k = 0; k < grid.nz; k += 1) {
    for (let i = 0; i < grid.nx; i += 1) {
      const x = grid.minX + (i + 0.5) * cell;
      const z = grid.minZ + (k + 0.5) * cell;
      const col = i + k * grid.nx;
      if (!inRings(x, z, subjectRings)) continue;
      columnIn[col] = 1;
      const outer = voidOuter[col];
      const roof = outlineCols.roof[col];
      if (!outer) continue;
      if (cfg.inputs.outlineBound === "below-highest-hit" && !Number.isFinite(roof)) continue;
      const a0 = outer[0];
      const b0 = Number.isFinite(roof) ? Math.min(outer[1], roof) : outer[1];
      const spans = b0 > a0 ? [[a0, b0]] : [];
      for (const [a, b] of spans) {
        let j0 = Math.floor((a - grid.minY) / cell);
        let j1 = Math.floor((b - grid.minY) / cell);
        if (j1 < 0 || j0 >= grid.ny) continue;
        if (j0 < 0) j0 = 0;
        if (j1 >= grid.ny) j1 = grid.ny - 1;
        for (let j = j0; j <= j1; j += 1) {
          const y = grid.minY + (j + 0.5) * cell;
          if (y < a || y > b) continue;
          block[idOf(i, j, k)] = 1;
          blockCells += 1;
        }
      }
    }
  }
  note(`Block cells ${blockCells}.`);
  if (!blockCells) throw new Error("The room footprint does not meet the void and the enclosure outline inside the grid.");

  note("Rasterizing cluster guides.");
  const clusterHits = Array.from({ length: grid.nx * grid.nz }, () => []);
  for (const guide of guides) {
    const local = rasterColumns(guide.positions, guide.indices, grid.minX, grid.minZ, cell, grid.nx, grid.nz);
    note(`${guide.occ.occupancyId} odd columns ${local.odd}, triangles used ${local.used}/${local.tris}`);
    for (let col = 0; col < local.spans.length; col += 1) {
      for (const span of local.spans[col]) clusterHits[col].push(span);
    }
  }
  let clusterCells = 0;
  for (let col = 0; col < clusterHits.length; col += 1) {
    const spans = unionSpans(clusterHits[col]);
    clusterHits[col] = spans;
    const i = col % grid.nx;
    const k = (col / grid.nx) | 0;
    for (const [a, b] of spans) {
      let j0 = Math.floor((a - grid.minY) / cell);
      let j1 = Math.floor((b - grid.minY) / cell);
      if (j1 < 0 || j0 >= grid.ny) continue;
      if (j0 < 0) j0 = 0;
      if (j1 >= grid.ny) j1 = grid.ny - 1;
      for (let j = j0; j <= j1; j += 1) {
        const y = grid.minY + (j + 0.5) * cell;
        if (y < a || y > b) continue;
        const index = idOf(i, j, k);
        if (!cluster[index]) {
          cluster[index] = 1;
          clusterCells += 1;
        }
      }
    }
  }
  note(`Cluster cells ${clusterCells}, of which inside the block ${countBoth(cluster, block)}.`);
  {
    let cminX = Infinity, cmaxX = -Infinity, cminY = Infinity, cmaxY = -Infinity, cminZ = Infinity, cmaxZ = -Infinity, inCol = 0;
    let bminX = Infinity, bmaxX = -Infinity, bminY = Infinity, bmaxY = -Infinity, bminZ = Infinity, bmaxZ = -Infinity;
    for (let j = 0; j < grid.ny; j += 1) for (let k = 0; k < grid.nz; k += 1) for (let i = 0; i < grid.nx; i += 1) {
      const index = idOf(i, j, k);
      if (cluster[index]) {
        const x = grid.minX + (i + 0.5) * cell, y = grid.minY + (j + 0.5) * cell, z = grid.minZ + (k + 0.5) * cell;
        cminX = Math.min(cminX, x); cmaxX = Math.max(cmaxX, x);
        cminY = Math.min(cminY, y); cmaxY = Math.max(cmaxY, y);
        cminZ = Math.min(cminZ, z); cmaxZ = Math.max(cmaxZ, z);
        if (columnIn[i + k * grid.nx]) inCol += 1;
      }
      if (block[index]) {
        const x = grid.minX + (i + 0.5) * cell, y = grid.minY + (j + 0.5) * cell, z = grid.minZ + (k + 0.5) * cell;
        bminX = Math.min(bminX, x); bmaxX = Math.max(bmaxX, x);
        bminY = Math.min(bminY, y); bmaxY = Math.max(bmaxY, y);
        bminZ = Math.min(bminZ, z); bmaxZ = Math.max(bmaxZ, z);
      }
    }
    note(`Cluster voxel box x ${cminX.toFixed(0)}..${cmaxX.toFixed(0)} y ${cminY.toFixed(1)}..${cmaxY.toFixed(1)} z ${cminZ.toFixed(0)}..${cmaxZ.toFixed(0)} in footprint columns ${inCol}`);
    note(`Block box x ${bminX.toFixed(0)}..${bmaxX.toFixed(0)} y ${bminY.toFixed(1)}..${bmaxY.toFixed(1)} z ${bminZ.toFixed(0)}..${bmaxZ.toFixed(0)}`);
  }

  const clusterInside = new Uint8Array(cells);
  for (let i = 0; i < cells; i += 1) if (cluster[i] && block[i]) clusterInside[i] = 1;
  note("Measuring cluster wall thickness.");
  const clusterDist = bfs(grid, (index) => clusterInside[index] === 1);
  const shell = chooseThickness(clusterDist, clusterInside, cfg.massShare, cfg.minWall, cfg.maxWall, cell);
  note(`Kept share ${shell.share.toFixed(3)} at wall ${shell.thicknessFt.toFixed(2)} ft (asked ${cfg.massShare}). Cluster depth reaches ${shell.maxDepthFt.toFixed(1)} ft.`);

  const boundaryCells = Math.max(0, Math.ceil(cfg.boundary / cell) - 1);
  note("Measuring the outer wall.");
  const blockDist = bfs(grid, (index) => block[index] === 1);

  const solid = new Uint8Array(cells);
  const floorId = new Uint8Array(cells);
  for (let i = 0; i < cells; i += 1) {
    if (!block[i]) continue;
    if (blockDist[i] <= boundaryCells) solid[i] = 1;
    if (clusterInside[i] && clusterDist[i] <= shell.thicknessCells) solid[i] = 1;
  }

  const floorStats = [];
  for (let level = 0; level < cfg.floors.length; level += 1) {
    const floor = cfg.floors[level];
    const y0 = floor.walkFt - floor.slabFt;
    const y1 = floor.walkFt;
    let placed = 0;
    for (let k = 0; k < grid.nz; k += 1) {
      for (let i = 0; i < grid.nx; i += 1) {
        const col = i + k * grid.nx;
        if (!columnIn[col]) continue;
        if (floor.extent === "under-overhead") {
          const reach = floor.overheadReachFt ?? 12;
          let carried = false;
          for (const span of clusterHits[col]) {
            if (span[1] > floor.walkFt && span[0] < floor.walkFt + reach) carried = true;
          }
          if (!carried) continue;
        }
        for (let j = 0; j < grid.ny; j += 1) {
          const cellLo = grid.minY + j * cell;
          const cellHi = cellLo + cell;
          if (cellHi <= y0 || cellLo >= y1) continue;
          const index = idOf(i, j, k);
          if (!block[index]) continue;
          solid[index] = 1;
          floorId[index] = level + 1;
          placed += 1;
        }
      }
    }
    floorStats.push({ id: floor.id, walkFt: floor.walkFt, cells: placed });
    note(`Floor ${floor.id} at ${floor.walkFt} ft, slab cells ${placed}.`);
  }

  const filletCells = Math.max(1, Math.round(cfg.fillet / cell));
  let fillets = 0;
  for (let j = 1; j < grid.ny - 1; j += 1) {
    for (let k = 1; k < grid.nz - 1; k += 1) {
      for (let i = 1; i < grid.nx - 1; i += 1) {
        const index = idOf(i, j, k);
        if (solid[index] || !block[index]) continue;
        let nearFloor = false;
        let nearWall = false;
        for (let dj = -filletCells; dj <= filletCells && !(nearFloor && nearWall); dj += 1) {
          for (let dk = -filletCells; dk <= filletCells && !(nearFloor && nearWall); dk += 1) {
            for (let di = -filletCells; di <= filletCells; di += 1) {
              if (di * di + dj * dj + dk * dk > filletCells * filletCells) continue;
              const other = idOf(i + di, j + dj, k + dk);
              if (!solid[other]) continue;
              if (floorId[other]) nearFloor = true;
              else nearWall = true;
            }
          }
        }
        if (nearFloor && nearWall) {
          solid[index] = 1;
          fillets += 1;
        }
      }
    }
  }
  note(`Wall-base fillet cells ${fillets}.`);

  const roundCells = Math.max(0, Math.round(cfg.round / cell));
  if (roundCells > 0) {
    const before = Uint8Array.from(solid);
    let closed = 0;
    for (let j = roundCells; j < grid.ny - roundCells; j += 1) {
      for (let k = roundCells; k < grid.nz - roundCells; k += 1) {
        for (let i = roundCells; i < grid.nx - roundCells; i += 1) {
          const index = idOf(i, j, k);
          if (before[index] || !block[index]) continue;
          let filled = false;
          for (let axis = 0; axis < 3 && !filled; axis += 1) {
            const a = axis === 0 ? 1 : 0;
            const b = axis === 1 ? 1 : 0;
            const c = axis === 2 ? 1 : 0;
            if (before[idOf(i - a * roundCells, j - b * roundCells, k - c * roundCells)] && before[idOf(i + a * roundCells, j + b * roundCells, k + c * roundCells)]) {
              filled = true;
            }
          }
          if (filled) {
            solid[index] = 1;
            closed += 1;
          }
        }
      }
    }
    note(`Rounding closed ${closed} narrow gaps.`);
  }

  note("Routing through the void.");
  const routed = buildRoutes(subjectRings, zones, roomsDoc);
  const openings = [];
  for (const route of routed.routes) {
    if (!route.points?.length) continue;
    for (const hit of crossingsOf(route.points, subjectRings)) {
      const dir = Math.hypot(hit.dirX, hit.dirZ) || 1;
      openings.push({
        x: hit.x,
        z: hit.z,
        dx: hit.dirX / dir,
        dz: hit.dirZ / dir,
        routeId: route.id,
      });
    }
  }
  const uniqueOpenings = [];
  for (const opening of openings) {
    if (uniqueOpenings.some((kept) => Math.hypot(kept.x - opening.x, kept.z - opening.z) < cfg.opening.widthFt * 0.6)) continue;
    uniqueOpenings.push(opening);
  }
  note(`Openings ${uniqueOpenings.length} from ${openings.length} boundary crossings.`);

  const ground = cfg.floors[0];
  let carved = 0;
  const halfW = cfg.opening.widthFt / 2;
  const halfP = cfg.opening.passageFt / 2;
  const rise = cfg.opening.riseFt;
  for (let j = 0; j < grid.ny; j += 1) {
    const y = grid.minY + (j + 0.5) * cell;
    const v = y - ground.walkFt;
    if (v < 0 || v > rise) continue;
    for (let k = 0; k < grid.nz; k += 1) {
      for (let i = 0; i < grid.nx; i += 1) {
        const index = idOf(i, j, k);
        if (!solid[index]) continue;
        const x = grid.minX + (i + 0.5) * cell;
        const z = grid.minZ + (k + 0.5) * cell;
        for (const opening of uniqueOpenings) {
          const s = (x - opening.x) * opening.dx + (z - opening.z) * opening.dz;
          const u = (x - opening.x) * -opening.dz + (z - opening.z) * opening.dx;
          const arch = (s / halfP) ** 2 + (u / halfW) ** 2 + (v / rise) ** 2;
          if (arch <= 1) {
            solid[index] = 0;
            carved += 1;
            break;
          }
        }
      }
    }
  }
  note(`Arch cells removed ${carved}.`);

  for (let j = 0; j < grid.ny; j += 1) {
    for (let k = 0; k < grid.nz; k += 1) {
      for (let i = 0; i < grid.nx; i += 1) {
        if (i === 0 || j === 0 || k === 0 || i === grid.nx - 1 || j === grid.ny - 1 || k === grid.nz - 1) solid[idOf(i, j, k)] = 0;
      }
    }
  }

  {
    let solids = 0;
    let airInBlock = 0;
    for (let i = 0; i < cells; i += 1) {
      if (solid[i]) solids += 1;
      else if (block[i]) airInBlock += 1;
    }
    note(`Solid cells ${solids}. Air inside the block ${airInBlock}.`);
  }
  note("Extracting one surface.");
  let mesh = extractSurface(solid, grid);
  note(`Surface vertices ${mesh.positions.length / 3}, triangles ${mesh.indices.length / 3}.`);
  if (mesh.indices.length < 3) throw new Error("The carve produced an empty surface.");
  smoothMesh(mesh, cfg.smoothIters, cfg.smoothFactor, cfg.fidelity);

  const objPath = path.join(here, "biological-research-lab.obj");
  await writeObj(objPath, mesh);
  note(`Wrote ${objPath}`);

  const sliceReports = [];
  const sliceFiles = [];
  for (const height of cfg.measure.sliceHeightsFt) {
    const segs = sliceAt(mesh, height + 0.01);
    const report = chainReport(segs);
    report.heightFt = height;
    report.planeFt = height + 0.01;
    sliceReports.push(report);
    const file = path.join(here, `slice-y${height}.png`);
    await drawSlice(file, segs, grid, height, report, uniqueOpenings, routed.routes, cluster, solid);
    sliceFiles.push(file);
    note(`Slice y=${height} open chains ${report.openChains}, closed loops ${report.closedLoops}, junctions ${report.junctions}.`);
  }
  const perspectivePath = path.join(here, "perspective.png");
  await drawPerspective(perspectivePath, mesh, centroid(subjectRings));
  note(`Wrote ${perspectivePath}`);
  note(`IMAGES READY ${[objPath, ...sliceFiles, perspectivePath].join(" | ")}`);

  note("Measuring.");
  const fidelity = measureFidelity(mesh, guides, grid, clusterInside, clusterDist);
  const floorsMeasured = measureFloors(solid, floorId, block, grid);
  const widths = measureWidths(routed.routes, solid, grid, routed.mask, routed.maskGrid);
  const comparison = compareCirculation(routed.routes, uniqueOpenings, subjectRings);

  const result = {
    roomId: subject.roomId,
    zones: subjectZones,
    clustersAssigned: posed.map((item) => ({
      occupancyId: item.occ.occupancyId,
      clusterId: item.occ.finishedClusterId,
      overlapsFootprint: item.overlaps,
      minY: item.bounds.minY,
      maxY: item.bounds.maxY,
    })),
    guidesUsed: guides.length,
    blockCells,
    shell,
    floorStats,
    fillets,
    openings: uniqueOpenings.length,
    routes: routed.routes.map((route) => ({
      id: route.id,
      from: route.from,
      to: route.to,
      reachable: route.reachable,
      lengthFt: route.lengthFt,
      onNetworkShare: route.onNetworkShare,
    })),
    routeMask: routed.maskNote,
    entrances: routed.entrances,
    slices: sliceReports,
    fidelity,
    floors: floorsMeasured,
    clearWidths: widths,
    circulationComparison: comparison,
    failures: notes.filter((line) => /fail|empty|misses|differ|odd columns [1-9]|unreachable/i.test(line)),
    elapsedSec: (Date.now() - started) / 1000,
  };
  const measurePath = path.join(here, "measurements.json");
  writeFileSync(measurePath, JSON.stringify(result, null, 2));
  note(`Wrote ${measurePath}`);
  note(`Done in ${result.elapsedSec.toFixed(1)}s`);
}

function countBoth(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] && b[i]) n += 1;
  return n;
}

function writeObj(file, mesh) {
  return new Promise((resolve, reject) => {
    const out = createWriteStream(file);
    out.on("error", reject);
    out.write("# carve-test biological research lab\n");
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) out.write(`v ${p[i]} ${p[i + 1]} ${p[i + 2]}\n`);
    const idx = mesh.indices;
    for (let i = 0; i < idx.length; i += 3) out.write(`f ${idx[i] + 1} ${idx[i + 1] + 1} ${idx[i + 2] + 1}\n`);
    out.end(resolve);
  });
}

function ringsFor(roomId, roomsDoc, zones) {
  const room = roomsDoc.rooms.find((item) => item.roomId === roomId);
  if (!room) return [];
  return room.zoneIds.map((id) => zones.get(id)).filter(Boolean);
}

function buildRoutes(subjectRings, zones, roomsDoc) {
  const arrival = JSON.parse(readFileSync(abs(cfg.inputs.arrival), "utf8"));
  const iteration = arrival.iterations.find((item) => item.id === arrival.massingNetworkId);
  if (!iteration) throw new Error("The selected network is not in the arrival archive.");
  const branches = iteration.branches ?? [];
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const edge of branches) {
    minX = Math.min(minX, edge.x0, edge.x1);
    maxX = Math.max(maxX, edge.x0, edge.x1);
    minZ = Math.min(minZ, edge.z0, edge.z1);
    maxZ = Math.max(maxZ, edge.z0, edge.z1);
  }
  const plan = ringBounds(subjectRings);
  minX = Math.min(minX, plan.minX) - 16;
  maxX = Math.max(maxX, plan.maxX) + 16;
  minZ = Math.min(minZ, plan.minZ) - 16;
  maxZ = Math.max(maxZ, plan.maxZ) + 16;
  const cell = cfg.routes.cellFt;
  const nx = Math.ceil((maxX - minX) / cell);
  const nz = Math.ceil((maxZ - minZ) / cell);
  note(`Route grid ${nx} x ${nz}.`);
  const voidMesh = readVoid(abs(cfg.inputs.voidMesh));
  const outline = readOutline(abs(cfg.inputs.enclosureOutline));
  note("Rasterizing void and outline for routes.");
  const voidCols = rasterColumns(voidMesh.positions, voidMesh.indices, minX, minZ, cell, nx, nz);
  const outlineCols = rasterColumns(outline.positions, outline.indices, minX, minZ, cell, nx, nz);

  const heights = [cfg.routes.sampleHeightFt, ...(cfg.routes.fallbackHeightsFt ?? [])];
  let chosen = null;
  for (const height of heights) {
    const walk = new Uint8Array(nx * nz);
    const walkVoid = new Uint8Array(nx * nz);
    let both = 0;
    let voids = 0;
    for (let k = 0; k < nz; k += 1) {
      for (let i = 0; i < nx; i += 1) {
        const col = i + k * nx;
        const inVoid = covers(voidCols.spans[col], height);
        const roof = outlineCols.roof[col];
        const inOutline = Number.isFinite(roof) && height <= roof;
        if (inVoid) {
          walkVoid[col] = 1;
          voids += 1;
        }
        if (inVoid && inOutline) {
          walk[col] = 1;
          both += 1;
        }
      }
    }
    const roomCells = [];
    for (let index = 0; index < walk.length; index += 1) {
      if (!walk[index]) continue;
      const x = minX + ((index % nx) + 0.5) * cell;
      const z = minZ + (((index / nx) | 0) + 0.5) * cell;
      if (inRings(x, z, subjectRings)) roomCells.push(index);
    }
    note(`Route height ${height} ft: void cells ${voids}, inside both ${both}, room cells ${roomCells.length}.`);
    if (roomCells.length) {
      chosen = { height, walk, roomCells, both };
      break;
    }
    if (!chosen && voids) chosen = { height, walk: walkVoid, roomCells: [], both: 0, voidOnly: true };
  }
  if (!chosen || !chosen.roomCells?.length) {
    const fallback = chosen?.voidOnly
      ? (() => {
          const roomCells = [];
          for (let index = 0; index < chosen.walk.length; index += 1) {
            if (!chosen.walk[index]) continue;
            const x = minX + ((index % nx) + 0.5) * cell;
            const z = minZ + (((index / nx) | 0) + 0.5) * cell;
            if (inRings(x, z, subjectRings)) roomCells.push(index);
          }
          return { ...chosen, roomCells, maskNote: `No height put the room inside both the void and the enclosure outline. Routes use the void alone at y=${chosen.height} ft.` };
        })()
      : null;
    if (!fallback?.roomCells?.length) {
      note("Route search failed: the room footprint is not inside the void at the sampled heights.");
      return { routes: [], entrances: [], mask: new Uint8Array(0), maskGrid: null, maskNote: "Route search failed." };
    }
    chosen = fallback;
    note(chosen.maskNote);
  }
  const maskNote = chosen.maskNote ?? `Routes stay inside the void and the enclosure outline at y=${chosen.height} ft.`;
  const onNet = new Uint8Array(chosen.walk.length);
  for (let k = 0; k < nz; k += 1) {
    for (let i = 0; i < nx; i += 1) {
      const x = minX + (i + 0.5) * cell;
      const z = minZ + (k + 0.5) * cell;
      let near = false;
      for (const edge of branches) {
        if (distPointSeg(x, z, edge.x0, edge.z0, edge.x1, edge.z1) <= cfg.routes.networkFollowFt) {
          near = true;
          break;
        }
      }
      if (near) onNet[i + k * nx] = 1;
    }
  }
  const entrances = findEntrances(iteration, outlineCols, minX, minZ, cell, nx, nz, chosen.height);
  note(`Entrance seeds ${entrances.length}.`);
  let bridged = 0;
  const baseWalk = Uint8Array.from(chosen.walk);
  for (let k = 1; k < nz - 1; k += 1) {
    for (let i = 1; i < nx - 1; i += 1) {
      const index = i + k * nx;
      if (chosen.walk[index] || !onNet[index]) continue;
      const roof = outlineCols.roof[index];
      if (!Number.isFinite(roof) || chosen.height > roof) continue;
      const nearVoid =
        baseWalk[index - 1] || baseWalk[index + 1] || baseWalk[index - nx] || baseWalk[index + nx];
      if (!nearVoid) continue;
      chosen.walk[index] = 1;
      bridged += 1;
    }
  }
  note(`Network bridges added where the void raster left a one-cell gap: ${bridged}.`);
  const { dist, prev } = dijkstra(chosen.walk, nx, nz, chosen.roomCells, (from, to) => {
    const penalty = onNet[to] ? 1 : cfg.routes.offNetworkPenalty;
    return cell * penalty;
  });
  let reached = 0;
  let walkCount = 0;
  for (let index = 0; index < chosen.walk.length; index += 1) {
    if (!chosen.walk[index]) continue;
    walkCount += 1;
    if (Number.isFinite(dist[index])) reached += 1;
  }
  note(`Void cells reached from the room: ${reached} of ${walkCount}.`);

  const routes = [];
  const seenStart = new Set();
  for (const entrance of entrances) {
    const snapped = nearestWalk(entrance, chosen.walk, minX, minZ, cell, nx, nz, 48);
    if (snapped < 0 || seenStart.has(snapped)) {
      if (snapped < 0) note(`Entrance ${entrance.id} is unreachable: no void cell within 48 ft.`);
      continue;
    }
    seenStart.add(snapped);
    const reachable = Number.isFinite(dist[snapped]);
    const indexPath = reachable ? trace(prev, snapped) : [];
    const points = indexPath.map((index) => ({
      x: minX + ((index % nx) + 0.5) * cell,
      z: minZ + (((index / nx) | 0) + 0.5) * cell,
      onNetwork: onNet[index] === 1,
    }));
    const lengthFt = reachable ? dist[snapped] : null;
    const onNetworkShare = points.length ? points.filter((p) => p.onNetwork).length / points.length : 0;
    if (!reachable) note(`Entrance ${entrance.id} is unreachable inside the void.`);
    routes.push({
      id: `entrance-${entrance.id}`,
      from: entrance.id,
      to: cfg.inputs.subjectRoomId,
      kind: "entrance",
      reachable,
      points,
      lengthFt,
      onNetworkShare,
      entrance,
    });
  }

  const links = cfg.rooms.connections.filter((pair) => pair.includes(cfg.inputs.subjectRoomId));
  for (const pair of links) {
    const other = pair[0] === cfg.inputs.subjectRoomId ? pair[1] : pair[0];
    const rings = ringsFor(other, roomsDoc, zones);
    const targets = [];
    for (let index = 0; index < chosen.walk.length; index += 1) {
      if (!chosen.walk[index]) continue;
      const x = minX + ((index % nx) + 0.5) * cell;
      const z = minZ + (((index / nx) | 0) + 0.5) * cell;
      if (inRings(x, z, rings)) targets.push(index);
    }
    if (!targets.length) {
      note(`No void cell inside ${other}. The route to it failed.`);
      routes.push({ id: `room-${other}`, from: cfg.inputs.subjectRoomId, to: other, kind: "room", reachable: false, points: [], lengthFt: null, onNetworkShare: 0 });
      continue;
    }
    const search = dijkstra(chosen.walk, nx, nz, targets, (from, to) => cell * (onNet[to] ? 1 : cfg.routes.offNetworkPenalty));
    let best = -1;
    let bestCost = Infinity;
    for (const index of chosen.roomCells) {
      if (search.dist[index] < bestCost) {
        bestCost = search.dist[index];
        best = index;
      }
    }
    const reachable = best >= 0 && Number.isFinite(bestCost);
    const indexPath = reachable ? trace(search.prev, best) : [];
    const points = indexPath.map((index) => ({
      x: minX + ((index % nx) + 0.5) * cell,
      z: minZ + (((index / nx) | 0) + 0.5) * cell,
      onNetwork: onNet[index] === 1,
    }));
    if (!reachable) note(`Route from the room to ${other} is unreachable.`);
    routes.push({
      id: `room-${other}`,
      from: cfg.inputs.subjectRoomId,
      to: other,
      kind: "room",
      reachable,
      points,
      lengthFt: reachable ? bestCost : null,
      onNetworkShare: points.length ? points.filter((p) => p.onNetwork).length / points.length : 0,
    });
  }

  return {
    routes,
    entrances,
    mask: chosen.walk,
    maskGrid: { minX, minZ, cell, nx, nz, height: chosen.height },
    maskNote,
  };
}

function nearestWalk(entrance, walk, minX, minZ, cell, nx, nz, maxFt) {
  let best = -1;
  let bestD = maxFt;
  const i0 = Math.max(0, Math.floor((entrance.x - minX) / cell) - Math.ceil(maxFt / cell));
  const i1 = Math.min(nx - 1, Math.floor((entrance.x - minX) / cell) + Math.ceil(maxFt / cell));
  const k0 = Math.max(0, Math.floor((entrance.z - minZ) / cell) - Math.ceil(maxFt / cell));
  const k1 = Math.min(nz - 1, Math.floor((entrance.z - minZ) / cell) + Math.ceil(maxFt / cell));
  for (let k = k0; k <= k1; k += 1) {
    for (let i = i0; i <= i1; i += 1) {
      const index = i + k * nx;
      if (!walk[index]) continue;
      const x = minX + (i + 0.5) * cell;
      const z = minZ + (k + 0.5) * cell;
      const d = Math.hypot(x - entrance.x, z - entrance.z);
      if (d < bestD) {
        bestD = d;
        best = index;
      }
    }
  }
  return best;
}

function findEntrances(iteration, outlineCols, minX, minZ, cell, nx, nz, height) {
  const seeds = [];
  function insideOutline(x, z) {
    const i = Math.floor((x - minX) / cell);
    const k = Math.floor((z - minZ) / cell);
    if (i < 0 || k < 0 || i >= nx || k >= nz) return false;
    const roof = outlineCols.roof[i + k * nx];
    return Number.isFinite(roof) && height <= roof;
  }
  for (const node of iteration.nodes ?? []) {
    const origin = node.strategy?.origin ?? "";
    const siteEdge = node.kind === "source" || origin === "city-edge";
    if (siteEdge) seeds.push({ id: node.id, x: node.x, z: node.z, why: node.kind === "source" ? "site-edge source" : "city edge" });
  }
  for (const edge of iteration.branches ?? []) {
    const len = Math.hypot(edge.x1 - edge.x0, edge.z1 - edge.z0);
    const steps = Math.max(1, Math.ceil(len / 4));
    let prev = null;
    for (let s = 0; s <= steps; s += 1) {
      const u = s / steps;
      const x = edge.x0 + (edge.x1 - edge.x0) * u;
      const z = edge.z0 + (edge.z1 - edge.z0) * u;
      const inside = insideOutline(x, z);
      if (prev && prev.inside !== inside) {
        seeds.push({ id: `outline-${seeds.length}`, x: (x + prev.x) / 2, z: (z + prev.z) / 2, why: "network crosses the enclosure outline" });
      }
      prev = { x, z, inside };
    }
  }
  const kept = [];
  for (const seed of seeds) {
    if (kept.some((item) => Math.hypot(item.x - seed.x, item.z - seed.z) < cfg.routes.entranceClusterFt)) continue;
    kept.push(seed);
  }
  return kept;
}

async function drawSlice(file, segs, grid, height, report, openings, routes, cluster, solid) {
  const w = 1600;
  const h = 1000;
  const buf = Buffer.alloc(w * h * 3);
  frame(buf, w, h);
  const x0 = 70;
  const y0 = 70;
  const x1 = w - 70;
  const y1 = h - 80;
  const spanX = grid.maxX - grid.minX;
  const spanZ = grid.maxZ - grid.minZ;
  const scale = Math.min((x1 - x0) / spanX, (y1 - y0) / spanZ);
  const toX = (x) => x0 + (x - grid.minX) * scale;
  const toY = (z) => y1 - (z - grid.minZ) * scale;
  const { nx, ny, nz, cell, minX, minY, minZ } = grid;
  const j = Math.floor((height - minY) / cell);
  if (j >= 0 && j < ny) {
    for (let k = 0; k < nz; k += 1) {
      for (let i = 0; i < nx; i += 1) {
        const index = i + nx * (k + nz * j);
        if (!cluster[index]) continue;
        const neighbor = i + 1 < nx && cluster[i + 1 + nx * (k + nz * j)];
        if (neighbor) continue;
        const xa = toX(minX + i * cell);
        const xb = toX(minX + (i + 1) * cell);
        const ya = toY(minZ + (k + 1) * cell);
        const yb = toY(minZ + k * cell);
        drawLine(buf, w, h, xa, ya, xb, ya, [90, 58, 48]);
        drawLine(buf, w, h, xb, ya, xb, yb, [90, 58, 48]);
      }
    }
  }
  for (const route of routes) {
    const pts = route.points ?? [];
    for (let i = 0; i + 1 < pts.length; i += 1) {
      drawLine(buf, w, h, toX(pts[i].x), toY(pts[i].z), toX(pts[i + 1].x), toY(pts[i + 1].z), [30, 90, 96]);
    }
  }
  for (const [a, b] of segs) drawLine(buf, w, h, toX(a[0]), toY(a[1]), toX(b[0]), toY(b[1]), [73, 215, 222]);
  for (const opening of openings) {
    const cx = Math.round(toX(opening.x));
    const cy = Math.round(toY(opening.z));
    for (let a = 0; a < 24; a += 1) {
      const t0 = (a / 24) * Math.PI * 2;
      const t1 = ((a + 1) / 24) * Math.PI * 2;
      drawLine(buf, w, h, cx + Math.cos(t0) * 7, cy + Math.sin(t0) * 7, cx + Math.cos(t1) * 7, cy + Math.sin(t1) * 7, [199, 126, 95]);
    }
  }
  drawText(buf, w, h, `Y = ${height} FT`, 28, 24, 3, [232, 232, 228]);
  drawText(buf, w, h, `OPEN CHAINS ${report.openChains}`, 28, 52, 2, [73, 215, 222]);
  drawText(buf, w, h, `LOOPS ${report.closedLoops}`, 360, 52, 2, [232, 232, 228]);
  await writePng(file, buf, w, h);
}

async function drawPerspective(file, mesh, center) {
  const w = 1280;
  const h = 720;
  const buf = Buffer.alloc(w * h * 3);
  const depth = new Float32Array(w * h);
  depth.fill(1e9);
  const eye = { x: center.x + 130, y: 58, z: center.z + 110 };
  const target = { x: center.x, y: 8, z: center.z };
  let fx = target.x - eye.x;
  let fy = target.y - eye.y;
  let fz = target.z - eye.z;
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  let rx = fy * 0 - fz * 1;
  let ry = fz * 0 - fx * 0;
  let rz = fx * 1 - fy * 0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl;
  ry /= rl;
  rz /= rl;
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;
  const p = mesh.positions;
  const idx = mesh.indices;
  const light = normalize({ x: 0.35, y: 0.85, z: 0.25 });
  const focal = 1.35;
  function project(index) {
    const x = p[index * 3] - eye.x;
    const y = p[index * 3 + 1] - eye.y;
    const z = p[index * 3 + 2] - eye.z;
    const cx = x * rx + y * ry + z * rz;
    const cy = x * ux + y * uy + z * uz;
    const cz = x * fx + y * fy + z * fz;
    return { cx, cy, cz, sx: cz > 0.2 ? w / 2 + ((focal * cx) / cz) * (h / 2) : 0, sy: cz > 0.2 ? h / 2 - ((focal * cy) / cz) * (h / 2) : 0 };
  }
  for (let t = 0; t < idx.length; t += 3) {
    const a = project(idx[t]);
    const b = project(idx[t + 1]);
    const c = project(idx[t + 2]);
    if (a.cz < 0.3 || b.cz < 0.3 || c.cz < 0.3) continue;
    const minx = Math.max(0, Math.floor(Math.min(a.sx, b.sx, c.sx)));
    const maxx = Math.min(w - 1, Math.ceil(Math.max(a.sx, b.sx, c.sx)));
    const miny = Math.max(0, Math.floor(Math.min(a.sy, b.sy, c.sy)));
    const maxy = Math.min(h - 1, Math.ceil(Math.max(a.sy, b.sy, c.sy)));
    const denom = (b.sy - c.sy) * (a.sx - c.sx) + (c.sx - b.sx) * (a.sy - c.sy);
    if (Math.abs(denom) < 1e-4) continue;
    const wx = p[idx[t] * 3] - p[idx[t + 2] * 3];
    const wy = p[idx[t] * 3 + 1] - p[idx[t + 2] * 3 + 1];
    const wz = p[idx[t] * 3 + 2] - p[idx[t + 2] * 3 + 2];
    const vx = p[idx[t + 1] * 3] - p[idx[t + 2] * 3];
    const vy = p[idx[t + 1] * 3 + 1] - p[idx[t + 2] * 3 + 1];
    const vz = p[idx[t + 1] * 3 + 2] - p[idx[t + 2] * 3 + 2];
    let wnx = wy * vz - wz * vy;
    let wny = wz * vx - wx * vz;
    let wnz = wx * vy - wy * vx;
    const wnl = Math.hypot(wnx, wny, wnz) || 1;
    wnx /= wnl;
    wny /= wnl;
    wnz /= wnl;
    const shade = 0.22 + 0.78 * Math.abs(wnx * light.x + wny * light.y + wnz * light.z);
    const floorish = Math.abs(wny) > 0.72;
    const cr = (floorish ? 214 : 199) * shade;
    const cg = (floorish ? 176 : 126) * shade;
    const cb = (floorish ? 150 : 95) * shade;
    for (let y = miny; y <= maxy; y += 1) {
      for (let x = minx; x <= maxx; x += 1) {
        const wa = ((b.sy - c.sy) * (x - c.sx) + (c.sx - b.sx) * (y - c.sy)) / denom;
        const wb = ((c.sy - a.sy) * (x - c.sx) + (a.sx - c.sx) * (y - c.sy)) / denom;
        const wc = 1 - wa - wb;
        if (wa < 0 || wb < 0 || wc < 0) continue;
        const z = wa * a.cz + wb * b.cz + wc * c.cz;
        const pixel = y * w + x;
        if (z >= depth[pixel]) continue;
        depth[pixel] = z;
        const o = pixel * 3;
        buf[o] = cr;
        buf[o + 1] = cg;
        buf[o + 2] = cb;
      }
    }
  }
  frame(buf, w, h);
  drawText(buf, w, h, "BIOLOGICAL RESEARCH LAB", 28, 24, 3, [232, 232, 228]);
  drawText(buf, w, h, "CARVED SOLID", 28, 52, 2, [73, 215, 222]);
  await writePng(file, buf, w, h);
}
function normalize(v) {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}

function measureFidelity(mesh, guides, grid, clusterInside, clusterDist) {
  const cell = grid.cell;
  let surface = 0;
  let nearResult = 0;
  const samples = [];
  for (const guide of guides) {
    const p = guide.positions;
    const step = Math.max(3, Math.floor(p.length / 3 / 2500) * 3);
    for (let i = 0; i < p.length; i += step) {
      const x = p[i];
      const y = p[i + 1];
      const z = p[i + 2];
      const ix = Math.floor((x - grid.minX) / cell);
      const iy = Math.floor((y - grid.minY) / cell);
      const iz = Math.floor((z - grid.minZ) / cell);
      if (ix < 1 || iy < 1 || iz < 1 || ix >= grid.nx - 1 || iy >= grid.ny - 1 || iz >= grid.nz - 1) continue;
      surface += 1;
      samples.push([x, y, z]);
    }
  }
  const { positions } = mesh;
  const resultPts = [];
  const stride = Math.max(1, Math.floor(positions.length / 3 / 8000));
  for (let v = 0; v < positions.length / 3; v += stride) resultPts.push([positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]);

  function nearest(points, x, y, z, limit) {
    const limit2 = limit * limit;
    let best = limit2;
    for (const p of points) {
      const d = (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }
  const band = cfg.measure.bandFt;
  for (const s of samples) if (nearest(resultPts, s[0], s[1], s[2], band + 1) <= band) nearResult += 1;
  let resultNear = 0;
  for (const s of resultPts) if (nearest(samples, s[0], s[1], s[2], band + 1) <= band) resultNear += 1;
  return {
    bandFt: band,
    clusterSamples: samples.length,
    clusterSurfaceWithinBand: surface ? nearResult / surface : null,
    resultSamples: resultPts.length,
    resultWithinBandOfClusters: resultPts.length ? resultNear / resultPts.length : null,
    gridUncertaintyFt: cell * 0.5,
    note: "Samples are vertices of the posed cluster meshes and vertices of the carved surface. The search radius stops just past the band, so a miss is anything farther than the band.",
  };
}

function measureFloors(solid, floorId, block, grid) {
  const levels = [];
  for (let level = 0; level < cfg.floors.length; level += 1) {
    let cells = 0;
    const { nx, ny, nz, cell, minY } = grid;
    const walkableCols = new Set();
    for (let j = 0; j < ny; j += 1) {
      for (let k = 0; k < nz; k += 1) {
        for (let i = 0; i < nx; i += 1) {
          const index = i + nx * (k + nz * j);
          if (floorId[index] !== level + 1 || !solid[index]) continue;
          cells += 1;
          const y = minY + (j + 0.5) * cell;
          if (y > cfg.floors[level].walkFt + 1) continue;
          let clear = false;
          for (let jj = j + 1; jj < ny; jj += 1) {
            const hy = minY + (jj + 0.5) * cell;
            if (hy > cfg.floors[level].walkFt + 7) break;
            const above = i + nx * (k + nz * jj);
            if (block[above] && !solid[above]) clear = true;
          }
          if (clear) walkableCols.add(`${i}:${k}`);
        }
      }
    }
    levels.push({
      id: cfg.floors[level].id,
      walkFt: cfg.floors[level].walkFt,
      slabAreaSqFt: cells * cell * cell,
      walkableAreaSqFt: walkableCols.size * cell * cell,
    });
  }
  return levels;
}

function measureWidths(routes, solid, grid, mask, maskGrid) {
  const out = [];
  const head = cfg.measure.headroomFt;
  const ground = cfg.floors[0].walkFt;
  for (const route of routes) {
    if (!route.reachable || route.points.length < 2) {
      out.push({ id: route.id, clearWidthFt: null, samples: 0, narrowest: null });
      continue;
    }
    let length = 0;
    const samples = [];
    for (let i = 0; i + 1 < route.points.length; i += 1) {
      const a = route.points[i];
      const b = route.points[i + 1];
      const seg = Math.hypot(b.x - a.x, b.z - a.z);
      const steps = Math.max(1, Math.round(seg / cfg.measure.walkSampleFt));
      for (let s = 0; s < steps; s += 1) {
        const u = s / steps;
        samples.push({
          x: a.x + (b.x - a.x) * u,
          z: a.z + (b.z - a.z) * u,
          dx: (b.x - a.x) / (seg || 1),
          dz: (b.z - a.z) / (seg || 1),
        });
      }
      length += seg;
    }
    let minWidth = Infinity;
    let narrowest = null;
    let counted = 0;
    for (const sample of samples) {
      const width = clearAt(sample, ground + head, solid, grid, mask, maskGrid);
      if (width == null) continue;
      counted += 1;
      if (width < minWidth) {
        minWidth = width;
        narrowest = { x: sample.x, z: sample.z, width };
      }
    }
    out.push({
      id: route.id,
      from: route.from,
      to: route.to,
      lengthFt: length,
      samples: counted,
      clearWidthFt: Number.isFinite(minWidth) ? minWidth : null,
      narrowest,
      meetsTarget: Number.isFinite(minWidth) ? minWidth + 0.01 >= cfg.clearWidth : false,
    });
  }
  return out;
}

function clearAt(sample, y, solid, grid, mask, maskGrid) {
  const px = -sample.dz;
  const pz = sample.dx;
  const left = rayClear(sample.x, sample.z, y, px, pz, solid, grid, mask, maskGrid);
  const right = rayClear(sample.x, sample.z, y, -px, -pz, solid, grid, mask, maskGrid);
  if (left == null || right == null) return null;
  return left + right;
}
function rayClear(x, z, y, dx, dz, solid, grid, mask, maskGrid) {
  const { cell, minX, minY, minZ, nx, ny, nz } = grid;
  const j = Math.floor((y - minY) / cell);
  for (let step = 1; step <= 40; step += 1) {
    const dist = step * (cell * 0.5);
    const sx = x + dx * dist;
    const sz = z + dz * dist;
    const i = Math.floor((sx - minX) / cell);
    const k = Math.floor((sz - minZ) / cell);
    if (j >= 0 && j < ny && i >= 0 && k >= 0 && i < nx && k < nz) {
      if (solid[i + nx * (k + nz * j)]) return dist;
      continue;
    }
    if (!maskGrid || !mask.length) return dist;
    const mi = Math.floor((sx - maskGrid.minX) / maskGrid.cell);
    const mk = Math.floor((sz - maskGrid.minZ) / maskGrid.cell);
    if (mi < 0 || mk < 0 || mi >= maskGrid.nx || mk >= maskGrid.nz) return dist;
    if (!mask[mi + mk * maskGrid.nx]) return dist;
  }
  return 20;
}

function compareCirculation(routes, openings, subjectRings) {
  let body;
  try {
    body = JSON.parse(readFileSync(abs(cfg.inputs.circulationPaths), "utf8"));
  } catch (error) {
    return { read: false, error: String(error.message ?? error) };
  }
  const polylines = [];
  const doors = [];
  walkCirculation(body, "", polylines, doors);
  const stored = polylines.filter((line) => line.length >= 2);
  const our = routes.filter((route) => route.reachable && route.points.length >= 2);
  const routeCompare = our.map((route) => {
    let sum = 0;
    let n = 0;
    let far = 0;
    for (const p of route.points) {
      const d = nearestPolyline(p.x, p.z, stored);
      if (d == null) continue;
      sum += d;
      n += 1;
      if (d > 20) far += 1;
    }
    return { id: route.id, from: route.from, to: route.to, meanDistanceFt: n ? sum / n : null, samplesFartherThan20Ft: far, samples: n };
  });
  const openingCompare = openings.map((opening) => ({
    x: opening.x,
    z: opening.z,
    routeId: opening.routeId,
    nearestStoredDoorFt: nearestPoint(opening.x, opening.z, doors),
    nearestStoredPathFt: nearestPolyline(opening.x, opening.z, stored),
  }));
  const bounds = ringBounds(subjectRings);
  const pad = 40;
  const storedNearRoom = stored.filter((line) =>
    line.some((p) => p.x >= bounds.minX - pad && p.x <= bounds.maxX + pad && p.z >= bounds.minZ - pad && p.z <= bounds.maxZ + pad),
  );
  return {
    read: true,
    storedPolylines: stored.length,
    storedDoors: doors.length,
    storedPolylinesNearRoom: storedNearRoom.length,
    routes: routeCompare,
    openings: openingCompare,
  };
}
function walkCirculation(value, trail, polylines, doors) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    if (value.length >= 2 && value.every((p) => p && typeof p === "object" && typeof p.x === "number" && typeof (p.z ?? p.y) === "number" && (p.z !== undefined || p.y !== undefined))) {
      const line = value
        .map((p) => ({ x: p.x, z: typeof p.z === "number" ? p.z : p.y }))
        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z));
      if (line.length >= 2 && line.some((p) => Math.abs(p.x) > 2 || Math.abs(p.z) > 2)) polylines.push(line);
    }
    for (const item of value) walkCirculation(item, trail, polylines, doors);
    return;
  }
  const doorish = /door|opening|entrance/i.test(trail);
  if (doorish && typeof value.x === "number" && typeof (value.z ?? value.y) === "number") {
    doors.push({ x: value.x, z: typeof value.z === "number" ? value.z : value.y });
  }
  for (const [key, child] of Object.entries(value)) walkCirculation(child, `${trail}.${key}`, polylines, doors);
}
function nearestPolyline(x, z, lines) {
  let best = null;
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i += 1) {
      const d = distPointSeg(x, z, line[i].x, line[i].z, line[i + 1].x, line[i + 1].z);
      if (best == null || d < best) best = d;
    }
  }
  return best;
}
function nearestPoint(x, z, points) {
  let best = null;
  for (const p of points) {
    const d = Math.hypot(x - p.x, z - p.z);
    if (best == null || d < best) best = d;
  }
  return best;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
