/**
 * Larger Primary Enclosure apertures, conformed onto the smooth print shell.
 * Does not modify the existing enclosure mesh or the smooth STL.
 *
 * node scripts/export-aperture-network.mjs
 */
import { copyFileSync, createReadStream, createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { pathToFileURL } from "node:url";
import siteFile from "../data/skill5/herald-site.json" with { type: "json" };

const MM = 25.4 / 96;
const ROOT = process.cwd();
const DETAIL = path.join(ROOT, "exports", "envelope-rhino", "envelope-a07-1-96.obj");
const SMOOTH_BED = path.join(ROOT, "exports", "envelope-site-massing", "envelope-hollow-smooth-1-96.stl");
const SMOOTH_SITE = path.join(ROOT, "exports", "envelope-site-massing", "envelope-hollow-smooth-1-96-site.stl");
const OUT = path.join(ROOT, "exports", "envelope-rhino", "aperture-network");
const MIN_SPAN_FT = 15;
const MIN_AREA_FT2 = 80;

const log = (message) => console.log(`[apertures] ${message}`);

function parcelShift() {
  let minX = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of siteFile.site.ring) {
    if (x < minX) minX = x;
    if (z > maxZ) maxZ = z;
  }
  return [5 - minX * MM, 5 + maxZ * MM];
}

function readStlBounds(file) {
  const fd = createReadStream(file);
  return new Promise((resolve, reject) => {
    const chunks = [];
    fd.on("data", (chunk) => chunks.push(chunk));
    fd.on("error", reject);
    fd.on("end", () => {
      const buffer = Buffer.concat(chunks);
      const count = buffer.readUInt32LE(80);
      let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      const positions = new Float32Array(count * 9);
      const normals = new Float32Array(count * 3);
      for (let t = 0; t < count; t += 1) {
        const base = 84 + t * 50;
        const nx = buffer.readFloatLE(base);
        const ny = buffer.readFloatLE(base + 4);
        const nz = buffer.readFloatLE(base + 8);
        const len = Math.hypot(nx, ny, nz) || 1;
        normals[t * 3] = nx / len;
        normals[t * 3 + 1] = ny / len;
        normals[t * 3 + 2] = nz / len;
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
      resolve({ count, positions, normals, minX, minY, minZ, maxX, maxY, maxZ });
    });
  });
}

function readStlBoundsOnly(file) {
  const fd = createReadStream(file);
  return new Promise((resolve, reject) => {
    const chunks = [];
    fd.on("data", (chunk) => chunks.push(chunk));
    fd.on("error", reject);
    fd.on("end", () => {
      const buffer = Buffer.concat(chunks);
      const count = buffer.readUInt32LE(80);
      let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let t = 0; t < count; t += 1) {
        const base = 84 + t * 50 + 12;
        for (let v = 0; v < 3; v += 1) {
          const o = base + v * 12;
          const x = buffer.readFloatLE(o);
          const y = buffer.readFloatLE(o + 4);
          const z = buffer.readFloatLE(o + 8);
          if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
          if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
        }
      }
      resolve({ count, minX, minY, minZ, maxX, maxY, maxZ });
    });
  });
}

async function readDetail(vertexCount, faceCount) {
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(faceCount * 3);
  let v = 0;
  let f = 0;
  const lines = createInterface({ input: createReadStream(DETAIL), crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.charCodeAt(0) !== 118 && line.charCodeAt(0) !== 102) continue;
    if (line.startsWith("v ")) {
      const parts = line.split(/\s+/);
      const o = v * 3;
      positions[o] = Number(parts[1]);
      positions[o + 1] = Number(parts[2]);
      positions[o + 2] = Number(parts[3]);
      v += 1;
    } else if (line.startsWith("f ")) {
      const parts = line.split(/\s+/);
      const o = f * 3;
      indices[o] = Number(parts[1]) - 1;
      indices[o + 1] = Number(parts[2]) - 1;
      indices[o + 2] = Number(parts[3]) - 1;
      f += 1;
    }
  }
  if (v !== vertexCount || f !== faceCount) throw new Error(`OBJ counts ${v} vertices, ${f} faces`);
  return { positions, indices };
}

function boundaryLoops(positions, indices) {
  const edgeCount = indices.length;
  const edges = new BigUint64Array(edgeCount);
  const vertexCount = BigInt(positions.length / 3);
  let n = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const ids = [indices[i], indices[i + 1], indices[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = ids[e];
      const b = ids[(e + 1) % 3];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      edges[n] = BigInt(lo) * vertexCount + BigInt(hi);
      n += 1;
    }
  }
  log("sorting boundary edges");
  edges.sort();
  const boundary = [];
  let run = 1;
  for (let i = 1; i <= edges.length; i += 1) {
    if (i < edges.length && edges[i] === edges[i - 1]) {
      run += 1;
      continue;
    }
    if (run === 1) {
      const key = edges[i - 1];
      const hi = Number(key % vertexCount);
      const lo = Number(key / vertexCount);
      boundary.push(lo, hi);
    }
    run = 1;
  }
  log(`boundary edges ${boundary.length / 2}`);
  const next = new Map();
  for (let i = 0; i < boundary.length; i += 2) {
    const a = boundary[i];
    const b = boundary[i + 1];
    const left = next.get(a);
    if (left) left.push(b);
    else next.set(a, [b]);
    const right = next.get(b);
    if (right) right.push(a);
    else next.set(b, [a]);
  }
  const used = new Set();
  const keyOf = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const loops = [];
  for (const [start, neighbors] of next) {
    for (const first of neighbors) {
      const mark = keyOf(start, first);
      if (used.has(mark)) continue;
      const verts = [start];
      let prev = start;
      let current = first;
      used.add(mark);
      let guard = 0;
      while (current !== start && guard < boundary.length) {
        verts.push(current);
        const options = next.get(current) ?? [];
        let follow = null;
        for (const item of options) {
          if (item === prev) continue;
          if (!used.has(keyOf(current, item))) {
            follow = item;
            break;
          }
        }
        if (follow == null) {
          for (const item of options) if (item !== prev) { follow = item; break; }
        }
        if (follow == null) break;
        used.add(keyOf(current, follow));
        prev = current;
        current = follow;
        guard += 1;
      }
      if (verts.length >= 8) loops.push(verts);
    }
  }
  return loops;
}

function loopStats(verts, positions) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let low = 0;
  const nx = [0, 0, 0];
  for (let i = 0; i < verts.length; i += 1) {
    const o = verts[i] * 3;
    const x = positions[o], y = positions[o + 1], z = positions[o + 2];
    if (z < 1) low += 1;
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    const n = verts[(i + 1) % verts.length] * 3;
    const x2 = positions[n], y2 = positions[n + 1], z2 = positions[n + 2];
    nx[0] += (y - y2) * (z + z2);
    nx[1] += (z - z2) * (x + x2);
    nx[2] += (x - x2) * (y + y2);
  }
  const areaMm2 = 0.5 * Math.hypot(nx[0], nx[1], nx[2]);
  const spanMm = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  return {
    spanFt: spanMm / MM,
    areaFt2: areaMm2 / (MM * MM),
    ground: low / verts.length > 0.6,
    minZ,
  };
}

function simplify(points, tolerance) {
  if (points.length < 5) return points;
  const open = points.slice();
  const keep = new Uint8Array(open.length);
  keep[0] = 1;
  keep[open.length - 1] = 1;
  const stack = [[0, open.length - 1]];
  const dist = (p, a, b) => {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];
    const ab2 = abx * abx + aby * aby + abz * abz || 1e-12;
    let t = (apx * abx + apy * aby + apz * abz) / ab2;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    return Math.hypot(p[0] - (a[0] + abx * t), p[1] - (a[1] + aby * t), p[2] - (a[2] + abz * t));
  };
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = a;
    let best = 0;
    for (let i = a + 1; i < b; i += 1) {
      const d = dist(open[i], open[a], open[b]);
      if (d > best) { best = d; far = i; }
    }
    if (best > tolerance) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  const out = [];
  for (let i = 0; i < open.length; i += 1) if (keep[i]) out.push(open[i]);
  return out.length >= 4 ? out : points;
}

function pointsOf(verts, positions) {
  const list = [];
  for (const id of verts) {
    const o = id * 3;
    list.push([positions[o], positions[o + 1], positions[o + 2]]);
  }
  if (list.length > 1) {
    const a = list[0];
    const b = list[list.length - 1];
    if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) list.pop();
  }
  return list;
}

function buildHash(mesh, cell) {
  const buckets = new Map();
  const { positions } = mesh;
  for (let t = 0; t < mesh.count; t += 1) {
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let v = 0; v < 3; v += 1) {
      const p = t * 9 + v * 3;
      const x = positions[p], y = positions[p + 1], z = positions[p + 2];
      if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    }
    const x0 = Math.floor(minX / cell), x1 = Math.floor(maxX / cell);
    const y0 = Math.floor(minY / cell), y1 = Math.floor(maxY / cell);
    const z0 = Math.floor(minZ / cell), z1 = Math.floor(maxZ / cell);
    for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) for (let z = z0; z <= z1; z += 1) {
      const key = `${x},${y},${z}`;
      const list = buckets.get(key);
      if (list) list.push(t);
      else buckets.set(key, [t]);
    }
  }
  return buckets;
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
    const qx = ax + abx * v, qy = ay + aby * v, qz = az + abz * v;
    return [qx, qy, qz, (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2];
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [cx, cy, cz, cpx * cpx + cpy * cpy + cpz * cpz];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const qx = ax + acx * w, qy = ay + acy * w, qz = az + acz * w;
    return [qx, qy, qz, (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const qx = bx + (cx - bx) * w, qy = by + (cy - by) * w, qz = bz + (cz - bz) * w;
    return [qx, qy, qz, (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2];
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const qx = ax + abx * v + acx * w;
  const qy = ay + aby * v + acy * w;
  const qz = az + abz * v + acz * w;
  return [qx, qy, qz, (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2];
}

function projectCurve(points, mesh, buckets, cell) {
  const { positions, normals } = mesh;
  const out = [];
  const norms = [];
  let travel = 0;
  for (const [px, py, pz] of points) {
    const ix = Math.floor(px / cell);
    const iy = Math.floor(py / cell);
    const iz = Math.floor(pz / cell);
    let best = Infinity;
    let hit = null;
    let hitNormal = null;
    let bestAny = Infinity;
    let any = null;
    let anyNormal = null;
    for (let ring = 1; ring <= 4 && hit == null; ring += 1) {
      for (let x = ix - ring; x <= ix + ring; x += 1) {
        for (let y = iy - ring; y <= iy + ring; y += 1) {
          for (let z = iz - ring; z <= iz + ring; z += 1) {
            if (ring > 1 && Math.abs(x - ix) < ring && Math.abs(y - iy) < ring && Math.abs(z - iz) < ring) continue;
            const list = buckets.get(`${x},${y},${z}`);
            if (!list) continue;
            for (const t of list) {
              const p = t * 9;
              const q = closestOnTriangle(
                px, py, pz,
                positions[p], positions[p + 1], positions[p + 2],
                positions[p + 3], positions[p + 4], positions[p + 5],
                positions[p + 6], positions[p + 7], positions[p + 8],
              );
              const outside = (px - q[0]) * normals[t * 3] + (py - q[1]) * normals[t * 3 + 1] + (pz - q[2]) * normals[t * 3 + 2];
              const normal = [normals[t * 3], normals[t * 3 + 1], normals[t * 3 + 2]];
              if (q[3] < bestAny) { bestAny = q[3]; any = q; anyNormal = normal; }
              if (outside >= -0.05 && q[3] < best) { best = q[3]; hit = q; hitNormal = normal; }
            }
          }
        }
      }
    }
    const chosen = hit ?? any;
    const chosenNormal = hit ? hitNormal : anyNormal;
    if (!chosen || chosen[3] > 64) {
      out.push([px, py, pz]);
      norms.push(chosenNormal ?? [0, 0, 1]);
    } else {
      travel += Math.sqrt(chosen[3]);
      out.push([chosen[0], chosen[1], chosen[2]]);
      norms.push(chosenNormal ?? [0, 0, 1]);
    }
  }
  return { points: out, normals: norms, mean: travel / Math.max(1, points.length) };
}

function writeDxf(file, curves, layer) {
  const lines = [
    "0", "SECTION", "2", "HEADER",
    "9", "$INSUNITS", "70", "4",
    "9", "$MEASUREMENT", "70", "1",
    "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES",
  ];
  for (const curve of curves) {
    lines.push("0", "POLYLINE", "8", layer, "66", "1", "70", "9", "62", "1");
    for (const [x, y, z] of curve) {
      lines.push(
        "0", "VERTEX", "8", layer, "70", "32",
        "10", x.toFixed(4), "20", y.toFixed(4), "30", z.toFixed(4),
      );
    }
    lines.push("0", "SEQEND", "8", layer);
  }
  lines.push("0", "ENDSEC", "0", "EOF");
  writeFileSync(file, lines.join("\n"));
}

function writeDetailStl(file, positions, indices) {
  return new Promise((resolve, reject) => {
    const stream = createWriteStream(file);
    stream.on("error", reject);
    stream.on("finish", resolve);
    const header = Buffer.alloc(84);
    header.write("LM primary enclosure detail mm", 0, "ascii");
    header.writeUInt32LE(indices.length / 3, 80);
    stream.write(header);
    const batch = Buffer.alloc(50 * 4096);
    let filled = 0;
    const flush = () => {
      if (!filled) return;
      stream.write(batch.subarray(0, filled * 50));
      filled = 0;
    };
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
      const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
      const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
      const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      const o = filled * 50;
      batch.writeFloatLE(nx, o);
      batch.writeFloatLE(ny, o + 4);
      batch.writeFloatLE(nz, o + 8);
      batch.writeFloatLE(ax, o + 12); batch.writeFloatLE(ay, o + 16); batch.writeFloatLE(az, o + 20);
      batch.writeFloatLE(bx, o + 24); batch.writeFloatLE(by, o + 28); batch.writeFloatLE(bz, o + 32);
      batch.writeFloatLE(cx, o + 36); batch.writeFloatLE(cy, o + 40); batch.writeFloatLE(cz, o + 44);
      batch.writeUInt16LE(0, o + 48);
      filled += 1;
      if (filled === 4096) flush();
    }
    flush();
    stream.end();
  });
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const [parcelX, parcelY] = parcelShift();
  log("reading the smooth print shell");
  const [siteBox, bed] = await Promise.all([readStlBoundsOnly(SMOOTH_SITE), readStlBounds(SMOOTH_BED)]);
  const smoothShift = [5 - siteBox.minX, 5 + siteBox.maxZ, -siteBox.minY];
  const move = [smoothShift[0] - parcelX, smoothShift[1] - parcelY, smoothShift[2]];
  log(`smooth bed ${siteBox.count.toLocaleString()} triangles, print min ${bed.minX.toFixed(2)} ${bed.minY.toFixed(2)} ${bed.minZ.toFixed(2)}`);
  log(`shared shift mm ${move.map((value) => value.toFixed(3)).join(" ")}`);
  log("reading the detailed enclosure");
  const detail = await readDetail(1_802_264, 8_115_434);
  const { positions } = detail;
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] += move[0];
    positions[i + 1] += move[1];
    positions[i + 2] += move[2];
  }
  log("writing the detailed mesh in the print frame");
  await writeDetailStl(path.join(OUT, "primary-enclosure-detail-1-96.stl"), positions, detail.indices);
  copyFileSync(SMOOTH_BED, path.join(OUT, "smooth-massing-1-96.stl"));
  log("finding aperture loops");
  const raw = boundaryLoops(positions, detail.indices);
  const measured = raw.map((verts) => ({ verts, ...loopStats(verts, positions) }));
  const qualified = measured.filter((loop) => !loop.ground && loop.spanFt >= MIN_SPAN_FT && loop.areaFt2 >= MIN_AREA_FT2);
  qualified.sort((a, b) => b.areaFt2 - a.areaFt2);
  const centroid = (loop) => {
    let x = 0, y = 0, z = 0;
    for (const id of loop.verts) {
      x += positions[id * 3]; y += positions[id * 3 + 1]; z += positions[id * 3 + 2];
    }
    const n = loop.verts.length;
    return [x / n, y / n, z / n];
  };
  const selected = [];
  const centers = [];
  for (const loop of qualified) {
    const center = centroid(loop);
    const twin = centers.findIndex((other, index) => {
      const mate = selected[index];
      const areaRatio = loop.areaFt2 / mate.areaFt2;
      if (areaRatio < 0.82 || areaRatio > 1.18) return false;
      const dx = center[0] - other[0], dy = center[1] - other[1], dz = center[2] - other[2];
      return dx * dx + dy * dy + dz * dz < 1.2 * 1.2;
    });
    if (twin >= 0) continue;
    selected.push(loop);
    centers.push(center);
  }
  log(`loops ${measured.length}, qualified ${qualified.length}, one rim each ${selected.length}`);
  const buckets = buildHash(bed, 3);
  const sourceCurves = [];
  const conformed = [];
  const rows = [];
  let mean = 0;
  for (const loop of selected) {
    const simplified = simplify(pointsOf(loop.verts, positions), 0.2);
    const seated = projectCurve(simplified, bed, buckets, 3);
    sourceCurves.push(simplified);
    conformed.push(seated.points);
    mean += seated.mean;
    rows.push(`${rows.length + 1}\t${loop.spanFt.toFixed(1)} ft\t${loop.areaFt2.toFixed(0)} sq ft\t${simplified.length} pts\tseat ${seated.mean.toFixed(2)} mm`);
  }
  writeDxf(path.join(OUT, "aperture-perimeters.dxf"), sourceCurves, "APERTURES");
  writeDxf(path.join(OUT, "aperture-network-on-massing.dxf"), conformed, "APERTURE_NETWORK");
  const note = [
    "Primary Enclosure apertures for a pipe network on the smooth print.",
    "",
    "Units: millimeters. Import every file into the same Rhino model, units millimeters.",
    "Scale: 1/96 in = 1 ft-0 in (1:1152). 1 ft = 25.4/96 mm, once on every axis.",
    "Coordinates match envelope-hollow-smooth-1-96.stl. Z is up. Ground of that shell is Z = 0.",
    "",
    "smooth-massing-1-96.stl",
    "  Exact copy of the smooth hollow shell selected for printing. Not rewritten.",
    "primary-enclosure-detail-1-96.stl",
    "  The current detailed Primary Enclosure, moved into that same print frame.",
    "aperture-perimeters.dxf",
    `  ${selected.length} larger aperture rims from the detailed mesh. Closed 3D polylines.`,
    `  Small perforations are omitted: span under ${MIN_SPAN_FT} ft or area under ${MIN_AREA_FT2} sq ft, and the ground opening.`,
    "  The thick rim has two edges. One curve is kept for each opening.",
    "aperture-network-on-massing.dxf",
    "  Those rims projected onto the exterior of the smooth shell. Closed 3D polylines for Rhino Pipe.",
    "  The centerline lies on the outside face. Pipe outward by the pipe radius so the tube sits on the print.",
    "",
    `Mean projection distance ${(mean / Math.max(1, selected.length)).toFixed(2)} mm.`,
    "",
    "Curves",
    ...rows,
    "",
  ].join("\n");
  writeFileSync(path.join(OUT, "README.txt"), note);
  log(`wrote ${selected.length} curves, mean seat ${(mean / Math.max(1, selected.length)).toFixed(2)} mm`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

export {
  parcelShift,
  readStlBounds,
  readStlBoundsOnly,
  readDetail,
  boundaryLoops,
  loopStats,
  pointsOf,
  simplify,
  buildHash,
  projectCurve,
};
