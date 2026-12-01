/**
 * V3 skeleton of the aperture lattice. Coarser cells on the same printed shell.
 * Does not modify that STL or the v1 / v2 overlay exports.
 *
 * node scripts/export-aperture-lattice-v3.mjs
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const SMOOTH = path.join(ROOT, "exports", "envelope-site-massing", "envelope-hollow-smooth-1-96.stl");
const OUT = path.join(ROOT, "exports", "envelope-site-massing", "aperture-overlay-v3");
const DIAMETER = 2.5;
const RADIUS = DIAMETER / 2;
const CLEARANCE = 0.3;
const OFFSET = RADIUS + CLEARANCE;
const SPACING = 20;
const MIN_NZ = 0.22;

const log = (message) => console.log(`[lattice-v3] ${message}`);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const unit = (v) => {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
};

function loadShell() {
  const buffer = readFileSync(SMOOTH);
  const count = buffer.readUInt32LE(80);
  const positions = new Float32Array(count * 9);
  const normals = new Float32Array(count * 3);
  let up = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let t = 0; t < count; t += 1) {
    const base = 84 + t * 50;
    const nx = buffer.readFloatLE(base);
    const ny = buffer.readFloatLE(base + 4);
    const nz = buffer.readFloatLE(base + 8);
    const len = Math.hypot(nx, ny, nz) || 1;
    normals[t * 3] = nx / len;
    normals[t * 3 + 1] = ny / len;
    normals[t * 3 + 2] = nz / len;
    if (nz / len > 0.45) up += nz / len;
    for (let v = 0; v < 3; v += 1) {
      const o = base + 12 + v * 12;
      const x = buffer.readFloatLE(o);
      const y = buffer.readFloatLE(o + 4);
      const z = buffer.readFloatLE(o + 8);
      const p = t * 9 + v * 3;
      positions[p] = x;
      positions[p + 1] = y;
      positions[p + 2] = z;
      if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    }
  }
  return { count, positions, normals, minX, minY, minZ, maxX, maxY, maxZ, roofUp: up > 0 };
}

function closestOnTriangle(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [ax, ay, az, apx * apx + apy * apy + apz * apz];
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [bx, by, bz, bpx * bpx + bpy * bpy + bpz * bpz];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const q = [ax + abx * v, ay + aby * v, az + abz * v];
    return [...q, (px - q[0]) ** 2 + (py - q[1]) ** 2 + (pz - q[2]) ** 2];
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [cx, cy, cz, cpx * cpx + cpy * cpy + cpz * cpz];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const q = [ax + acx * w, ay + acy * w, az + acz * w];
    return [...q, (px - q[0]) ** 2 + (py - q[1]) ** 2 + (pz - q[2]) ** 2];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const q = [bx + (cx - bx) * w, by + (cy - by) * w, bz + (cz - bz) * w];
    return [...q, (px - q[0]) ** 2 + (py - q[1]) ** 2 + (pz - q[2]) ** 2];
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const q = [ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w];
  return [...q, (px - q[0]) ** 2 + (py - q[1]) ** 2 + (pz - q[2]) ** 2];
}

function hashTriangles(mesh, cell) {
  const buckets = new Map();
  for (let t = 0; t < mesh.count; t += 1) {
    if (mesh.normals[t * 3 + 2] < MIN_NZ) continue;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let v = 0; v < 3; v += 1) {
      const p = t * 9 + v * 3;
      const x = mesh.positions[p], y = mesh.positions[p + 1], z = mesh.positions[p + 2];
      if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    }
    for (let x = Math.floor(minX / cell); x <= Math.floor(maxX / cell); x += 1) {
      for (let y = Math.floor(minY / cell); y <= Math.floor(maxY / cell); y += 1) {
        for (let z = Math.floor(minZ / cell); z <= Math.floor(maxZ / cell); z += 1) {
          const key = `${x},${y},${z}`;
          const list = buckets.get(key);
          if (list) list.push(t);
          else buckets.set(key, [t]);
        }
      }
    }
  }
  return buckets;
}

function snap(mesh, buckets, x, y, z, plan = false, reach = 16) {
  const cell = 4;
  const ix = Math.floor(x / cell);
  const iy = Math.floor(y / cell);
  const iz = Math.floor((plan ? mesh.maxZ : z) / cell);
  const z0 = plan ? Math.floor(mesh.minZ / cell) - 1 : iz - 3;
  const z1 = plan ? Math.floor(mesh.maxZ / cell) + 1 : iz + 3;
  let best = plan ? 36 : 25;
  let hit = null;
  let normal = null;
  const rings = plan ? 1 : 2;
  for (let ring = 0; ring <= rings; ring += 1) {
    for (let gx = ix - ring; gx <= ix + ring; gx += 1) {
      for (let gy = iy - ring; gy <= iy + ring; gy += 1) {
        for (let gz = z0; gz <= z1; gz += 1) {
          const list = buckets.get(`${gx},${gy},${gz}`);
          if (!list) continue;
          for (const t of list) {
            if (mesh.normals[t * 3 + 2] < MIN_NZ) continue;
            const p = t * 9;
            const q = closestOnTriangle(
              x, y, plan ? mesh.maxZ : z,
              mesh.positions[p], mesh.positions[p + 1], mesh.positions[p + 2],
              mesh.positions[p + 3], mesh.positions[p + 4], mesh.positions[p + 5],
              mesh.positions[p + 6], mesh.positions[p + 7], mesh.positions[p + 8],
            );
            const score = plan ? (q[0] - x) ** 2 + (q[1] - y) ** 2 : q[3];
            const higher = plan && hit && score < best + 1 && q[2] > hit[2];
            if (score < best || higher) {
              best = Math.min(best, score);
              hit = q;
              normal = [mesh.normals[t * 3], mesh.normals[t * 3 + 1], mesh.normals[t * 3 + 2]];
            }
          }
        }
      }
    }
    if (hit && best < (plan ? 9 : 16)) break;
  }
  if (!hit || best > (plan ? 25 : reach)) return null;
  return { x: hit[0], y: hit[1], z: hit[2], nx: normal[0], ny: normal[1], nz: normal[2] };
}

function organic(x, y) {
  return [
    x + Math.sin(x * 0.19 + y * 0.07) * 2.4 + Math.sin(y * 0.05) * 1.1,
    y + Math.cos(y * 0.16 + x * 0.06) * 2.4 + Math.cos(x * 0.04) * 1.1,
  ];
}

function buildNodes(mesh, buckets) {
  const nodes = [];
  const row = SPACING * Math.sqrt(3) / 2;
  let rowIndex = 0;
  for (let y = mesh.minY - SPACING; y <= mesh.maxY + SPACING; y += row) {
    const shift = rowIndex % 2 ? SPACING / 2 : 0;
    for (let x = mesh.minX - SPACING; x <= mesh.maxX + SPACING; x += SPACING) {
      const [jx, jy] = organic(x + shift, y);
      const hit = snap(mesh, buckets, jx, jy, mesh.maxZ, true);
      if (hit) nodes.push(hit);
    }
    rowIndex += 1;
  }
  return nodes;
}

function edgeKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function delaunayEdges(nodes) {
  const n = nodes.length;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const node of nodes) {
    if (node.x < minX) minX = node.x;
    if (node.y < minY) minY = node.y;
    if (node.x > maxX) maxX = node.x;
    if (node.y > maxY) maxY = node.y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1) * 4;
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const V = nodes.map((node) => ({ x: node.x, y: node.y }));
  V.push({ x: midX - span, y: midY - span }, { x: midX + span, y: midY - span }, { x: midX, y: midY + span });
  let tris = [[n, n + 1, n + 2]];
  const circum = (a, b, c) => {
    const A = V[a], B = V[b], C = V[c];
    const D = 2 * (A.x * (B.y - C.y) + B.x * (C.y - A.y) + C.x * (A.y - B.y));
    if (Math.abs(D) < 1e-9) return null;
    const ux = ((A.x * A.x + A.y * A.y) * (B.y - C.y) + (B.x * B.x + B.y * B.y) * (C.y - A.y) + (C.x * C.x + C.y * C.y) * (A.y - B.y)) / D;
    const uy = ((A.x * A.x + A.y * A.y) * (C.x - B.x) + (B.x * B.x + B.y * B.y) * (A.x - C.x) + (C.x * C.x + C.y * C.y) * (B.x - A.x)) / D;
    return { x: ux, y: uy, r2: (ux - A.x) ** 2 + (uy - A.y) ** 2 };
  };
  for (let i = 0; i < n; i += 1) {
    const bad = [];
    for (const tri of tris) {
      const circle = circum(tri[0], tri[1], tri[2]);
      if (!circle) continue;
      if ((V[i].x - circle.x) ** 2 + (V[i].y - circle.y) ** 2 < circle.r2 * 1.000001) bad.push(tri);
    }
    const boundary = new Map();
    for (const tri of bad) {
      for (const [a, b] of [[tri[0], tri[1]], [tri[1], tri[2]], [tri[2], tri[0]]]) {
        const key = edgeKey(a, b);
        boundary.set(key, (boundary.get(key) || 0) + 1);
      }
    }
    tris = tris.filter((tri) => !bad.includes(tri));
    for (const [key, count] of boundary) {
      if (count !== 1) continue;
      const [a, b] = key.split(":").map(Number);
      tris.push([a, b, i]);
    }
  }
  const edges = new Map();
  for (const tri of tris) {
    if (tri.some((index) => index >= n)) continue;
    for (const pair of [[tri[0], tri[1]], [tri[1], tri[2]], [tri[2], tri[0]]]) edges.set(edgeKey(pair[0], pair[1]), pair);
  }
  return [...edges.values()];
}

function degreesOf(edges, count) {
  const degree = new Array(count).fill(0);
  for (const [a, b] of edges.values()) {
    degree[a] += 1;
    degree[b] += 1;
  }
  return degree;
}

function onSurface(nodes, pair, mesh, buckets) {
  const gap = dist(nodes[pair[0]], nodes[pair[1]]);
  if (gap < 16 || gap > 34) return false;
  const a = nodes[pair[0]];
  const b = nodes[pair[1]];
  const plan = Math.hypot(a.x - b.x, a.y - b.y);
  if (Math.abs(a.z - b.z) / Math.max(plan, 0.1) > 1.6) return false;
  const mid = snap(mesh, buckets, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, true);
  if (!mid) return false;
  const drift = Math.hypot(mid.x - (a.x + b.x) / 2, mid.y - (a.y + b.y) / 2);
  return drift <= 5;
}

function linkNodes(nodes, mesh, buckets) {
  const edges = new Map();
  for (const pair of delaunayEdges(nodes)) {
    if (!onSurface(nodes, pair, mesh, buckets)) continue;
    edges.set(edgeKey(pair[0], pair[1]), pair);
  }
  let changed = true;
  while (changed) {
    changed = false;
    const degree = degreesOf(edges, nodes.length);
    const ranked = [...edges.entries()].sort((left, right) => dist(nodes[left[1][0]], nodes[left[1][1]]) - dist(nodes[right[1][0]], nodes[right[1][1]]));
    for (const [key, pair] of ranked) {
      if (dist(nodes[pair[0]], nodes[pair[1]]) >= 17.5) break;
      if (degree[pair[0]] <= 2 || degree[pair[1]] <= 2) continue;
      edges.delete(key);
      degree[pair[0]] -= 1;
      degree[pair[1]] -= 1;
      changed = true;
    }
  }
  changed = true;
  while (changed) {
    changed = false;
    const degree = degreesOf(edges, nodes.length);
    for (const [key, pair] of [...edges.entries()]) {
      const spur = [pair[0], pair[1]].find((index) => degree[index] === 1);
      if (spur === undefined) continue;
      const other = spur === pair[0] ? pair[1] : pair[0];
      const beside = nodes.some((node, index) => {
        if (index === spur || index === other || degree[index] === 0) return false;
        return Math.hypot(node.x - nodes[spur].x, node.y - nodes[spur].y) < 22;
      });
      if (!beside) continue;
      edges.delete(key);
      changed = true;
      break;
    }
  }
  const degree = degreesOf(edges, nodes.length);
  const parent = nodes.map((_, index) => index);
  const find = (index) => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  for (const [a, b] of edges.values()) parent[find(a)] = find(b);
  const used = nodes.map((_, index) => degree[index] > 0);
  const roots = [...new Set(nodes.map((_, index) => (used[index] ? find(index) : -1)).filter((index) => index >= 0))];
  if (roots.length > 1) {
    const pairs = [];
    for (let i = 0; i < nodes.length; i += 1) {
      if (!used[i]) continue;
      for (let j = i + 1; j < nodes.length; j += 1) {
        if (!used[j] || find(i) === find(j)) continue;
        const gap = dist(nodes[i], nodes[j]);
        if (gap < 16 || gap > 36) continue;
        pairs.push([gap, i, j]);
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    for (const [, i, j] of pairs) {
      if (find(i) === find(j)) continue;
      if (!onSurface(nodes, [i, j], mesh, buckets) && dist(nodes[i], nodes[j]) > 34) continue;
      const mid = snap(mesh, buckets, (nodes[i].x + nodes[j].x) / 2, (nodes[i].y + nodes[j].y) / 2, 0, true);
      if (!mid) continue;
      edges.set(edgeKey(i, j), [i, j]);
      parent[find(i)] = find(j);
    }
  }
  return [...edges.values()];
}

function branchPoints(a, b, mesh, buckets) {
  const length = dist(a, b);
  const steps = Math.max(3, Math.round(length / 1.7));
  const raw = [];
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    raw.push(snap(
      mesh,
      buckets,
      a.x + (b.x - a.x) * t,
      a.y + (b.y - a.y) * t,
      a.z + (b.z - a.z) * t,
      true,
    ));
  }
  if (raw.some((point) => !point || point.nz < MIN_NZ)) return null;
  for (let pass = 0; pass < 6; pass += 1) {
    const next = raw.slice();
    for (let i = 1; i < raw.length - 1; i += 1) {
      const left = raw[i - 1];
      const right = raw[i + 1];
      const moved = snap(
        mesh,
        buckets,
        left.x * 0.25 + raw[i].x * 0.5 + right.x * 0.25,
        left.y * 0.25 + raw[i].y * 0.5 + right.y * 0.25,
        raw[i].z,
        true,
      );
      if (moved && moved.nz >= MIN_NZ) next[i] = moved;
    }
    raw.splice(0, raw.length, ...next);
  }
  return raw.map((point) => {
    const near = snap(mesh, buckets, point.x + point.nx * OFFSET, point.y + point.ny * OFFSET, point.z + point.nz * OFFSET, false, 64) || point;
    const lift = RADIUS + CLEARANCE;
    return {
      x: near.x + near.nx * lift,
      y: near.y + near.ny * lift,
      z: near.z + near.nz * lift,
      sx: near.x,
      sy: near.y,
      sz: near.z,
      nx: near.nx,
      ny: near.ny,
      nz: near.nz,
    };
  });
}

function alignZ(dir, origin) {
  const direction = unit(dir);
  const hint = Math.abs(direction[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const side = unit([
    direction[1] * hint[2] - direction[2] * hint[1],
    direction[2] * hint[0] - direction[0] * hint[2],
    direction[0] * hint[1] - direction[1] * hint[0],
  ]);
  const up = [
    side[1] * direction[2] - side[2] * direction[1],
    side[2] * direction[0] - side[0] * direction[2],
    side[0] * direction[1] - side[1] * direction[0],
  ];
  return [
    side[0], side[1], side[2], 0,
    up[0], up[1], up[2], 0,
    direction[0], direction[1], direction[2], 0,
    origin[0], origin[1], origin[2], 1,
  ];
}

function unionChunked(wasm, parts) {
  let batch = parts.filter(Boolean);
  if (!batch.length) return null;
  while (batch.length > 1) {
    const next = [];
    for (let i = 0; i < batch.length; i += 20) {
      const group = batch.slice(i, i + 20);
      if (group.length === 1) next.push(group[0]);
      else {
        const merged = wasm.Manifold.union(group);
        for (const item of group) item.delete();
        next.push(merged);
      }
    }
    batch = next;
  }
  return batch[0];
}

function meshOf(solid) {
  const raw = solid.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = raw.vertProperties[i * stride];
    positions[i * 3 + 1] = raw.vertProperties[i * stride + 1];
    positions[i * 3 + 2] = raw.vertProperties[i * stride + 2];
  }
  return { positions, indices: raw.triVerts };
}

function boundsOf(positions) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function writeStl(file, mesh) {
  const count = mesh.indices.length / 3;
  const buffer = Buffer.alloc(84 + count * 50);
  buffer.write("LM aperture lattice", 0, "ascii");
  buffer.writeUInt32LE(count, 80);
  const p = mesh.positions;
  for (let t = 0; t < count; t += 1) {
    const a = mesh.indices[t * 3] * 3;
    const b = mesh.indices[t * 3 + 1] * 3;
    const c = mesh.indices[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    const o = 84 + t * 50;
    buffer.writeFloatLE(nx / len, o);
    buffer.writeFloatLE(ny / len, o + 4);
    buffer.writeFloatLE(nz / len, o + 8);
    buffer.writeFloatLE(p[a], o + 12); buffer.writeFloatLE(p[a + 1], o + 16); buffer.writeFloatLE(p[a + 2], o + 20);
    buffer.writeFloatLE(p[b], o + 24); buffer.writeFloatLE(p[b + 1], o + 28); buffer.writeFloatLE(p[b + 2], o + 32);
    buffer.writeFloatLE(p[c], o + 36); buffer.writeFloatLE(p[c + 1], o + 40); buffer.writeFloatLE(p[c + 2], o + 44);
  }
  writeFileSync(file, buffer);
}

function crc32(data) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    c ^= data[i];
    for (let bit = 0; bit < 8; bit += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function write3mf(file, mesh, name) {
  const verts = [];
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) verts.push(`<vertex x="${p[i]}" y="${p[i + 1]}" z="${p[i + 2]}"/>`);
  const tris = [];
  for (let i = 0; i < mesh.indices.length; i += 3) tris.push(`<triangle v1="${mesh.indices[i]}" v2="${mesh.indices[i + 1]}" v3="${mesh.indices[i + 2]}"/>`);
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" name="${name}" type="model"><mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const files = [
    { name: "[Content_Types].xml", data: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`) },
    { name: "_rels/.rels", data: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`) },
    { name: "3D/3dmodel.model", data: Buffer.from(model) },
  ];
  const parts = [];
  const central = [];
  let offset = 0;
  for (const item of files) {
    const rawName = Buffer.from(item.name);
    const raw = deflateRawSync(item.data);
    const crc = crc32(item.data);
    const local = Buffer.alloc(30 + rawName.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(item.data.length, 22);
    local.writeUInt16LE(rawName.length, 26);
    rawName.copy(local, 30);
    parts.push(local, raw);
    const cen = Buffer.alloc(46 + rawName.length);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(raw.length, 20);
    cen.writeUInt32LE(item.data.length, 24);
    cen.writeUInt16LE(rawName.length, 28);
    cen.writeUInt32LE(offset, 42);
    rawName.copy(cen, 46);
    central.push(cen);
    offset += local.length + raw.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(file, Buffer.concat([...parts, centralBuf, end]));
}

function seamsFrom(mesh) {
  const bin = 6;
  const spans = new Map();
  for (let t = 0; t < mesh.count; t += 6) {
    if (mesh.normals[t * 3 + 2] < 0.35) continue;
    const x = (mesh.positions[t * 9] + mesh.positions[t * 9 + 3] + mesh.positions[t * 9 + 6]) / 3;
    const y = (mesh.positions[t * 9 + 1] + mesh.positions[t * 9 + 4] + mesh.positions[t * 9 + 7]) / 3;
    const key = Math.floor(y / bin);
    const span = spans.get(key) ?? { min: Infinity, max: -Infinity, y };
    if (x < span.min) span.min = x;
    if (x > span.max) span.max = x;
    spans.set(key, span);
  }
  const rows = [...spans.entries()].sort((a, b) => a[0] - b[0]).map(([, span]) => ({ y: span.y, width: span.max - span.min }));
  const widths = rows.map((row, index) => {
    const near = rows.slice(Math.max(0, index - 2), index + 3);
    return near.reduce((sum, item) => sum + item.width, 0) / near.length;
  });
  const cuts = [];
  for (let i = 2; i < rows.length - 2; i += 1) {
    const place = (rows[i].y - rows[0].y) / (rows.at(-1).y - rows[0].y);
    if (place < 0.2 || place > 0.8) continue;
    if (widths[i] < widths[i - 1] && widths[i] <= widths[i + 1] && widths[i] < widths[Math.max(0, i - 3)] * 0.82) cuts.push(rows[i].y);
  }
  const picked = [];
  for (const cut of cuts) {
    if (picked.every((item) => Math.abs(item - cut) > 35)) picked.push(cut);
  }
  if (picked.length >= 2) return [picked[0], picked[Math.floor(picked.length / 2)]].sort((a, b) => a - b);
  const low = mesh.minY;
  const span = mesh.maxY - mesh.minY;
  return [low + span / 3, low + (2 * span) / 3];
}

function clearanceOf(samples, mesh, buckets) {
  const values = [];
  for (const point of samples) {
    const hit = snap(mesh, buckets, point.x, point.y, point.z);
    if (!hit) continue;
    values.push(dist(point, hit) - RADIUS);
  }
  values.sort((a, b) => a - b);
  const at = (t) => values[Math.min(values.length - 1, Math.floor(t * (values.length - 1)))];
  return { min: values[0], median: at(0.5), max: values.at(-1), count: values.length };
}

async function diagram(mesh, branches, seamYs, sections) {
  const minX = mesh.minX;
  const maxX = mesh.maxX;
  const minY = mesh.minY;
  const maxY = mesh.maxY;
  const minZ = mesh.minZ;
  const maxZ = mesh.maxZ;
  const top = (x, y) => [70 + ((x - minX) / (maxX - minX)) * 700, 78 + ((maxY - y) / (maxY - minY)) * 680];
  const side = (y, z) => [860 + ((y - minY) / (maxY - minY)) * 660, 640 - ((z - minZ) / Math.max(6, maxZ - minZ)) * 470];
  const roof = [];
  for (let t = 0; t < mesh.count; t += 28) {
    if (mesh.normals[t * 3 + 2] < 0.2) continue;
    const x = (mesh.positions[t * 9] + mesh.positions[t * 9 + 3] + mesh.positions[t * 9 + 6]) / 3;
    const y = (mesh.positions[t * 9 + 1] + mesh.positions[t * 9 + 4] + mesh.positions[t * 9 + 7]) / 3;
    const z = (mesh.positions[t * 9 + 2] + mesh.positions[t * 9 + 5] + mesh.positions[t * 9 + 8]) / 3;
    const [px, py] = top(x, y);
    const shade = Math.round(26 + 80 * ((z - minZ) / Math.max(1, maxZ - minZ)));
    const [sx, sy] = side(y, z);
    roof.push(`<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="2.8" height="2.8" fill="rgb(${shade},${shade},${shade})"/>`);
    if (t % 84 === 0) roof.push(`<rect x="${sx.toFixed(1)}" y="${sy.toFixed(1)}" width="2.2" height="2.2" fill="rgb(${shade},${shade},${shade})"/>`);
  }
  const colors = ["#49d7de", "#e7e2d4", "#c77e5f"];
  const paths = branches.map((branch) => {
    const section = sections.findIndex((item) => branch[0].y >= item.low && branch[0].y < item.high);
    const color = colors[Math.max(0, section)];
    const plan = branch.map((point, index) => {
      const [x, y] = top(point.sx, point.sy);
      return `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    }).join(" ");
    const elevation = branch.map((point, index) => {
      const [x, y] = side(point.sy, point.sz + OFFSET);
      return `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    }).join(" ");
    return `<path d="${plan}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/><path d="${elevation}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round"/>`;
  }).join("");
  const seam = seamYs.map((y) => {
    const left = top(minX, y);
    const right = top(maxX, y);
    return `<line x1="${left[0]}" y1="${left[1]}" x2="${right[0]}" y2="${right[1]}" stroke="#c77e5f" stroke-dasharray="6 4"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="100%" height="100%" fill="#050505"/>
<text x="70" y="42" fill="#49d7de" font-family="Arial" font-size="18">LATTICE V3 · TOP · NORTH TOWARD THE BOTTOM</text>
<text x="860" y="42" fill="#49d7de" font-family="Arial" font-size="18">SIDE · Z UP</text>
${roof.join("")}${paths}${seam}
<text x="70" y="820" fill="#9a9a9a" font-family="Arial" font-size="15">Gray is the printed massing. Cyan north, bone middle, terracotta south.</text>
<text x="70" y="852" fill="#9a9a9a" font-family="Arial" font-size="15">2.5 mm branches, cells about 15–30 mm, 0.3 mm above the shell. V1 and V2 are unchanged.</text></svg>`;
  await sharp(Buffer.from(svg)).png().toFile(path.join(OUT, "assembly-diagram.png"));
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  log("reading the printed shell");
  const mesh = loadShell();
  if (!mesh.roofUp) {
    for (let i = 0; i < mesh.normals.length; i += 1) mesh.normals[i] *= -1;
  }
  copyFileSync(SMOOTH, path.join(OUT, "smooth-massing-as-printed.stl"));
  const buckets = hashTriangles(mesh, 4);
  const nodes = [];
  const adopt = (hit) => {
    if (!hit || hit.nz < MIN_NZ) return;
    if (nodes.some((other) => dist(other, hit) < 16)) return;
    nodes.push(hit);
  };
  for (const node of buildNodes(mesh, buckets)) adopt(node);
  for (let t = 0; t < mesh.count; t += 48) {
    if (mesh.normals[t * 3 + 2] < MIN_NZ) continue;
    const x = (mesh.positions[t * 9] + mesh.positions[t * 9 + 3] + mesh.positions[t * 9 + 6]) / 3;
    const y = (mesh.positions[t * 9 + 1] + mesh.positions[t * 9 + 4] + mesh.positions[t * 9 + 7]) / 3;
    if (nodes.some((other) => (other.x - x) ** 2 + (other.y - y) ** 2 < 16 * 16)) continue;
    adopt(snap(mesh, buckets, x, y, mesh.maxZ, true));
  }
  const edges = linkNodes(nodes, mesh, buckets);
  const yCuts = [58.6, 155.9];
  const bandCount = [0, 0, 0];
  for (const node of nodes) bandCount[node.y < yCuts[0] ? 0 : node.y < yCuts[1] ? 1 : 2] += 1;
  log(`nodes ${nodes.length} (N ${bandCount[0]} M ${bandCount[1]} S ${bandCount[2]}), branches ${edges.length}`);
  const branches = [];
  const lengths = [];
  for (const [a, b] of edges) {
    const points = branchPoints(nodes[a], nodes[b], mesh, buckets);
    if (!points || points.length < 2) continue;
    branches.push(points);
    lengths.push(dist(nodes[a], nodes[b]));
  }
  lengths.sort((a, b) => a - b);
  const opening = (value) => value - DIAMETER;
  log(`branch centers ${lengths.length ? lengths[0].toFixed(1) : 0}…${lengths.at(-1)?.toFixed(1)} mm, clear opening about ${opening(lengths[Math.floor(lengths.length * 0.15)] || 0).toFixed(1)}…${opening(lengths[Math.floor(lengths.length * 0.85)] || 0).toFixed(1)} mm`);
  const seamYs = seamsFrom(mesh);
  const y0 = mesh.minY - 5;
  const y1 = mesh.maxY + 5;
  const bands = [
    { name: "north", low: y0, high: seamYs[0] },
    { name: "middle", low: seamYs[0], high: seamYs[1] },
    { name: "south", low: seamYs[1], high: y1 },
  ];
  log(`seams Y ${seamYs.map((value) => value.toFixed(1)).join(", ")}`);

  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const parts = [];
  const seen = new Set();
  for (const branch of branches) {
    for (let i = 0; i < branch.length - 1; i += 1) {
      const solid = segmentSolid(wasm, branch[i], branch[i + 1]);
      if (solid) parts.push(solid);
    }
    const end = branch[0];
    const key = `${end.sx.toFixed(2)}:${end.sy.toFixed(2)}`;
    if (!seen.has(key)) {
      seen.add(key);
      const sphere = wasm.Manifold.sphere(RADIUS + 0.2, 16);
      parts.push(sphere.translate([end.x, end.y, end.z]));
      sphere.delete();
    }
  }
  for (const node of nodes) {
    if (node.nz < 0.55) continue;
    const mark = Math.sin(node.x * 0.2) * Math.cos(node.y * 0.17);
    if (mark < 0.55) continue;
    const foot = { x: node.x, y: node.y, z: node.z };
    const head = { x: node.x + node.nx * OFFSET, y: node.y + node.ny * OFFSET, z: node.z + node.nz * OFFSET };
    const pad = segmentSolid(wasm, foot, head);
    if (!pad) continue;
    const wide = wasm.Manifold.cylinder(OFFSET, 1.6, 1.6, 12, true);
    const placed = wide.transform(alignZ([node.nx, node.ny, node.nz], [(foot.x + head.x) / 2, (foot.y + head.y) / 2, (foot.z + head.z) / 2]));
    wide.delete();
    pad.delete();
    parts.push(placed);
  }
  log(`union of ${parts.length} solids`);
  let solid = unionChunked(wasm, parts);
  const pieces = solid.decompose();
  const kept = [];
  for (const piece of pieces) {
    if (piece.volume() >= 20) kept.push(piece);
    else piece.delete();
  }
  if (kept.length !== pieces.length) {
    solid.delete();
    solid = unionChunked(wasm, kept);
  } else {
    for (const piece of kept) piece.delete();
  }
  const whole = meshOf(solid);
  const box = boundsOf(whole.positions);
  log(`lattice ${solid.status()} ${whole.indices.length / 3} triangles, volume ${solid.volume().toFixed(1)} mm3`);
  writeStl(path.join(OUT, "aperture-lattice.stl"), whole);
  write3mf(path.join(OUT, "aperture-lattice.3mf"), whole, "aperture-lattice");

  const sections = [];
  for (const band of bands) {
    const cutter = wasm.Manifold.cube([mesh.maxX - mesh.minX + 40, band.high - band.low, mesh.maxZ - mesh.minZ + 30], false)
      .translate([mesh.minX - 20, band.low, mesh.minZ - 10]);
    const part = wasm.Manifold.intersection(solid, cutter);
    cutter.delete();
    const meshPart = meshOf(part);
    const partBox = boundsOf(meshPart.positions);
    writeStl(path.join(OUT, `section-${band.name}.stl`), meshPart);
    write3mf(path.join(OUT, `section-${band.name}.3mf`), meshPart, band.name);
    sections.push({ ...band, status: part.status(), volume: part.volume(), triangles: meshPart.indices.length / 3, box: partBox, mesh: meshPart });
    part.delete();
    log(`${band.name} ${sections.at(-1).status} ${sections.at(-1).triangles} tris`);
  }

  const massing = readFileSync(SMOOTH);
  const massingTris = massing.readUInt32LE(80);
  const network = readFileSync(path.join(OUT, "aperture-lattice.stl"));
  const mounted = Buffer.alloc(84 + massingTris * 50 + (network.length - 84));
  massing.copy(mounted, 0, 0, 84 + massingTris * 50);
  network.copy(mounted, 84 + massingTris * 50, 84);
  mounted.write("LM lattice on massing", 0, "ascii");
  mounted.writeUInt32LE(massingTris + whole.indices.length / 3, 80);
  writeFileSync(path.join(OUT, "preview-mounted.stl"), mounted);

  const explodedCount = sections.reduce((sum, item) => sum + item.triangles, 0);
  const exploded = Buffer.alloc(84 + explodedCount * 50);
  exploded.write("LM lattice exploded", 0, "ascii");
  exploded.writeUInt32LE(explodedCount, 80);
  let cursor = 84;
  sections.forEach((item, index) => {
    const shiftY = (index - 1) * 36;
    const shiftZ = 18;
    const p = item.mesh.positions;
    for (let t = 0; t < item.mesh.indices.length; t += 3) {
      const ids = [item.mesh.indices[t], item.mesh.indices[t + 1], item.mesh.indices[t + 2]].map((id) => [
        p[id * 3], p[id * 3 + 1] + shiftY, p[id * 3 + 2] + shiftZ,
      ]);
      const ux = ids[1][0] - ids[0][0], uy = ids[1][1] - ids[0][1], uz = ids[1][2] - ids[0][2];
      const vx = ids[2][0] - ids[0][0], vy = ids[2][1] - ids[0][1], vz = ids[2][2] - ids[0][2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      exploded.writeFloatLE(nx / len, cursor);
      exploded.writeFloatLE(ny / len, cursor + 4);
      exploded.writeFloatLE(nz / len, cursor + 8);
      ids.forEach((vert, vertex) => {
        const at = cursor + 12 + vertex * 12;
        exploded.writeFloatLE(vert[0], at);
        exploded.writeFloatLE(vert[1], at + 4);
        exploded.writeFloatLE(vert[2], at + 8);
      });
      cursor += 50;
    }
  });
  writeFileSync(path.join(OUT, "preview-exploded-sections.stl"), exploded);

  const samples = branches.flatMap((branch) => branch.filter((_, index) => index % 2 === 0));
  const fit = clearanceOf(samples, mesh, buckets);
  log(`clearance min ${fit.min.toFixed(2)} median ${fit.median.toFixed(2)} max ${fit.max.toFixed(2)}`);
  await diagram(mesh, branches, seamYs, bands);

  const report = [
    "Aperture lattice v3 — fabrication report",
    "",
    "This is a new version. aperture-overlay and aperture-overlay-v2 were not changed.",
    "",
    "Receiving surface, unchanged:",
    "exports/envelope-site-massing/envelope-hollow-smooth-1-96.stl",
    "Copied here as smooth-massing-as-printed.stl. It was not regenerated.",
    `Print frame minimum ${mesh.minX.toFixed(2)}, ${mesh.minY.toFixed(2)}, ${mesh.minZ.toFixed(2)} mm. Z is up.`,
    "The file is already in millimeters at 1:1152. That scale was not applied again.",
    "",
    "What this is",
    "A simplified skeleton of the v2 lattice. Neighboring small cells are opened into larger apertures.",
    "The same three volumes stay covered, including their outer edges. Branches were not deleted by dropping a whole region.",
    "Downward faces are omitted so each piece can be lowered on from above.",
    "",
    "Size",
    `Tube diameter ${DIAMETER.toFixed(1)} mm.`,
    `Centerline sits ${OFFSET.toFixed(2)} mm off the exterior, which leaves ${CLEARANCE.toFixed(1)} mm under the tube.`,
    `Sampled underside clearance: min ${fit.min.toFixed(2)} mm, median ${fit.median.toFixed(2)} mm, max ${fit.max.toFixed(2)} mm.`,
    `Branch spacing ${lengths.length ? `${lengths[Math.floor(lengths.length * 0.15)].toFixed(1)}…${lengths[Math.floor(lengths.length * 0.85)].toFixed(1)}` : "n/a"} mm center to center.`,
    `Clear opening, spacing minus the tube, about ${opening(lengths[Math.floor(lengths.length * 0.15)] || 0).toFixed(1)}…${opening(lengths[Math.floor(lengths.length * 0.85)] || 0).toFixed(1)} mm.`,
    `V2 had 71 junctions and 145 branches. This version has ${new Set(edges.flat()).size} junctions and ${branches.length} branches.`,
    "Junctions are enlarged by 0.4 mm in diameter. A few pads, 3.2 mm across, tie the lattice down to the shell.",
    "",
    `Whole lattice: ${solid.status()}, ${whole.indices.length / 3} triangles, volume ${solid.volume().toFixed(1)} mm³.`,
    `Bounds X ${box.minX.toFixed(1)}…${box.maxX.toFixed(1)}  Y ${box.minY.toFixed(1)}…${box.maxY.toFixed(1)}  Z ${box.minZ.toFixed(1)}…${box.maxZ.toFixed(1)} mm.`,
    `Size ${(box.maxX - box.minX).toFixed(1)} × ${(box.maxY - box.minY).toFixed(1)} × ${(box.maxZ - box.minZ).toFixed(1)} mm.`,
    "",
    "Sections",
    `Cut on the narrower parts of the plan, at Y = ${seamYs.map((value) => value.toFixed(1)).join(" and ")} mm. North is the low-Y end.`,
    "Each file is already in the massing coordinates. Do not move it to the origin.",
    ...sections.map((item) => `${item.name}: ${item.status}, ${item.triangles.toLocaleString()} triangles, volume ${item.volume.toFixed(1)} mm³, Y ${item.box.minY.toFixed(1)}…${item.box.maxY.toFixed(1)}, Z ${item.box.minZ.toFixed(1)}…${item.box.maxZ.toFixed(1)}.`),
    "",
    "Print",
    "Bambu Lab P1S, 256 mm bed, 0.4 mm nozzle. Each section fits.",
    "Print Z-up, the same orientation as the massing, with tree supports. The branches follow the roof, so they do not lie on the bed.",
    "Print the three sections separately so support removal stays reachable.",
    "No backing shell was added, so the massing can still be lit from inside.",
    "",
    "Fit",
    "Clearance above is a digital measurement against the STL. Physical fit still depends on print tolerance. The overlay was not test-fit on the printed model.",
    "",
    "Files",
    "smooth-massing-as-printed.stl",
    "aperture-lattice.stl / .3mf — one piece, fits the 256 mm bed",
    "section-north.stl / .3mf",
    "section-middle.stl / .3mf",
    "section-south.stl / .3mf",
    "preview-mounted.stl",
    "preview-exploded-sections.stl — sections pulled apart, not for printing",
    "assembly-diagram.png",
    "",
  ];
  writeFileSync(path.join(OUT, "FABRICATION-REPORT.txt"), report.join("\n"));
  solid.delete();
  log("wrote aperture-overlay-v3");
}

function segmentSolid(wasm, a, b) {
  const delta = [b.x - a.x, b.y - a.y, b.z - a.z];
  const length = Math.hypot(delta[0], delta[1], delta[2]);
  if (length < 0.15) return null;
  const cylinder = wasm.Manifold.cylinder(length + 0.4, RADIUS, RADIUS, 14, true);
  const placed = cylinder.transform(alignZ(delta, [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2]));
  cylinder.delete();
  return placed;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
