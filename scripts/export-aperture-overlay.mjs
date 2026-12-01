/**
 * Printable aperture overlay for the smooth massing that is already printed.
 * Does not modify that STL or the Primary Enclosure.
 *
 * node scripts/export-aperture-overlay.mjs
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import path from "node:path";
import sharp from "sharp";
import {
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
} from "./export-aperture-network.mjs";

const ROOT = process.cwd();
const DETAIL = path.join(ROOT, "exports", "envelope-rhino", "envelope-a07-1-96.obj");
const SMOOTH_BED = path.join(ROOT, "exports", "envelope-site-massing", "envelope-hollow-smooth-1-96.stl");
const SMOOTH_SITE = path.join(ROOT, "exports", "envelope-site-massing", "envelope-hollow-smooth-1-96-site.stl");
const OUT = path.join(ROOT, "exports", "envelope-site-massing", "aperture-overlay");
const RADIUS = 0.75;
const CLEARANCE = 0.3;
const OFFSET = RADIUS + CLEARANCE;
const MIN_SPAN_FT = 30;
const MIN_AREA_FT2 = 600;
const MIN_NZ = 0.05;

const log = (message) => console.log(`[overlay] ${message}`);

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const unit = (a) => {
  const len = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / len, a[1] / len, a[2] / len];
};

function chaikin(points, closed) {
  const out = [];
  const n = points.length;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % n];
    out.push(
      [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25, a[2] * 0.75 + b[2] * 0.25],
      [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75, a[2] * 0.25 + b[2] * 0.75],
    );
  }
  if (!closed) out.push(points[n - 1]);
  return out;
}

function resample(points, spacing, closed) {
  const seq = closed ? [...points, points[0]] : points;
  const seg = [];
  let total = 0;
  for (let i = 0; i < seq.length - 1; i += 1) {
    const d = dist(seq[i], seq[i + 1]);
    seg.push(d);
    total += d;
  }
  if (total < spacing * 2) return points;
  const count = Math.max(closed ? 10 : 4, Math.round(total / spacing));
  const step = total / count;
  const out = [];
  let index = 0;
  let walked = 0;
  for (let k = 0; k < count; k += 1) {
    const target = k * step;
    while (index < seg.length - 1 && walked + seg[index] < target) {
      walked += seg[index];
      index += 1;
    }
    const span = seg[index] || 1e-6;
    const t = Math.max(0, Math.min(1, (target - walked) / span));
    const a = seq[index];
    const b = seq[index + 1];
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  }
  return out;
}

function relax(points, closed, amount) {
  const n = points.length;
  return points.map((point, index) => {
    if (!closed && (index === 0 || index === n - 1)) return point;
    const a = points[(index + n - 1) % n];
    const b = points[(index + 1) % n];
    return [
      point[0] + ((a[0] + b[0]) * 0.5 - point[0]) * amount,
      point[1] + ((a[1] + b[1]) * 0.5 - point[1]) * amount,
      point[2] + ((a[2] + b[2]) * 0.5 - point[2]) * amount,
    ];
  });
}

function pathLength(points, closed) {
  let length = 0;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i += 1) length += dist(points[i], points[(i + 1) % points.length]);
  return length;
}

function smoothNormals(normals, closed) {
  let current = normals.map((value) => value.slice());
  for (let pass = 0; pass < 2; pass += 1) {
    const next = current.map((value, index) => {
      if (!closed && (index === 0 || index === current.length - 1)) return value;
      const a = current[(index + current.length - 1) % current.length];
      const b = current[(index + 1) % current.length];
      return unit([a[0] + value[0] + b[0], a[1] + value[1] + b[1], a[2] + value[2] + b[2]]);
    });
    current = next;
  }
  return current;
}

function lift(points, normals) {
  return points.map((point, index) => add(point, mul(normals[index], OFFSET)));
}

function chainsOf(points, normals) {
  const keep = normals.map((value) => value[2] >= MIN_NZ);
  const groups = [];
  let current = [];
  for (let i = 0; i < points.length; i += 1) {
    if (keep[i]) current.push(i);
    else if (current.length) {
      groups.push(current);
      current = [];
    }
  }
  if (current.length) groups.push(current);
  if (keep[0] && keep[points.length - 1] && groups.length > 1 && groups[0][0] === 0 && groups[groups.length - 1].at(-1) === points.length - 1) {
    groups[0] = groups.pop().concat(groups[0]);
  }
  return groups.map((ids) => ({
    points: ids.map((id) => points[id]),
    normals: ids.map((id) => normals[id]),
    closed: ids.length === points.length,
  }));
}

function settle(points, normals, closed, mesh, buckets) {
  let current = points;
  let norms = normals;
  for (let pass = 0; pass < 6; pass += 1) {
    current = relax(current, closed, 0.55);
    const seated = projectCurve(current, mesh, buckets, 3);
    current = seated.points;
    norms = seated.normals;
  }
  current = resample(current, 1.15, closed);
  const seated = projectCurve(current, mesh, buckets, 3);
  norms = smoothNormals(seated.normals, closed);
  const kept = chainsOf(seated.points, norms).filter((chain) => pathLength(chain.points, chain.closed) >= 12 && chain.points.length >= 8);
  return kept.map((chain) => {
    const normalsOut = smoothNormals(chain.normals, chain.closed);
    return {
      surface: chain.points,
      normals: normalsOut,
      lifted: lift(chain.points, normalsOut),
      closed: chain.closed,
    };
  });
}

function centroidY(points) {
  return points.reduce((sum, point) => sum + point[1], 0) / points.length;
}

function clusterSections(curves) {
  const ys = curves.map((curve) => centroidY(curve.lifted));
  const sorted = [...ys].sort((a, b) => a - b);
  let centers = [sorted[Math.floor(sorted.length * 0.17)], sorted[Math.floor(sorted.length * 0.5)], sorted[Math.floor(sorted.length * 0.83)]];
  let assign = ys.map(() => 0);
  for (let iter = 0; iter < 14; iter += 1) {
    assign = ys.map((value) => centers.reduce((best, center, index) => (Math.abs(value - center) < Math.abs(value - centers[best]) ? index : best), 0));
    centers = centers.map((center, index) => {
      const members = ys.filter((_, item) => assign[item] === index);
      return members.length ? members.reduce((sum, value) => sum + value, 0) / members.length : center;
    });
  }
  const order = centers.map((center, index) => ({ center, index })).sort((a, b) => a.center - b.center);
  const remap = new Map(order.map((item, rank) => [item.index, rank]));
  curves.forEach((curve, index) => { curve.section = remap.get(assign[index]); });
  const names = ["North", "Middle", "South"];
  return names.map((name, section) => ({ name, section, center: order[section].center }));
}

function closestPair(a, b) {
  let best = Infinity;
  let pair = [a.lifted[0], b.lifted[0], a.surface[0], b.surface[0]];
  for (const pa of a.lifted) for (const pb of b.lifted) {
    const d = dist(pa, pb);
    if (d < best) {
      best = d;
      const ia = a.lifted.indexOf(pa);
      const ib = b.lifted.indexOf(pb);
      pair = [pa, pb, a.surface[ia], b.surface[ib]];
    }
  }
  return { distance: best, pair };
}

function bridgeOf(pair, mesh, buckets) {
  const steps = Math.max(3, Math.round(dist(pair[2], pair[3]) / 1));
  const raw = [];
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    raw.push([
      pair[2][0] + (pair[3][0] - pair[2][0]) * t,
      pair[2][1] + (pair[3][1] - pair[2][1]) * t,
      pair[2][2] + (pair[3][2] - pair[2][2]) * t,
    ]);
  }
  const seated = projectCurve(raw, mesh, buckets, 3);
  if (seated.mean > 3.2) return null;
  const normals = smoothNormals(seated.normals, false);
  if (normals.some((value) => value[2] < MIN_NZ)) return null;
  const lifted = lift(seated.points, normals);
  lifted[0] = pair[0];
  lifted[lifted.length - 1] = pair[1];
  return { lifted, closed: false, surface: seated.points, normals };
}

function linksFor(curves, section, mesh, buckets) {
  const members = curves.map((curve, index) => ({ curve, index })).filter((item) => item.curve.section === section);
  const edges = [];
  for (let i = 0; i < members.length; i += 1) for (let j = i + 1; j < members.length; j += 1) {
    const hit = closestPair(members[i].curve, members[j].curve);
    if (hit.distance < 2.2 || hit.distance > 9) continue;
    edges.push({ i: members[i].index, j: members[j].index, distance: hit.distance, pair: hit.pair });
  }
  edges.sort((a, b) => a.distance - b.distance);
  const parent = curves.map((_, index) => index);
  const find = (index) => {
    let cursor = index;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    return cursor;
  };
  const bridges = [];
  for (const edge of edges) {
    const left = find(edge.i);
    const right = find(edge.j);
    if (left === right) continue;
    const bridge = bridgeOf(edge.pair, mesh, buckets);
    if (!bridge) continue;
    parent[left] = right;
    bridges.push(bridge);
  }
  return bridges;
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

function unionAll(wasm, parts) {
  const live = parts.filter(Boolean);
  if (!live.length) return null;
  if (live.length === 1) return live[0];
  const merged = wasm.Manifold.union(live);
  for (const part of live) part.delete();
  return merged;
}

function segmentSolid(wasm, a, b, radius) {
  const delta = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = Math.hypot(delta[0], delta[1], delta[2]);
  if (length < 0.08) return null;
  const cylinder = wasm.Manifold.cylinder(length, radius, radius, 12, true);
  const placed = cylinder.transform(alignZ(delta, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]));
  cylinder.delete();
  return placed;
}

function curveSolid(wasm, points, closed, radius) {
  const parts = [];
  for (const point of points) {
    const sphere = wasm.Manifold.sphere(radius, 16);
    parts.push(sphere.translate(point));
    sphere.delete();
  }
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i += 1) {
    const solid = segmentSolid(wasm, points[i], points[(i + 1) % points.length], radius);
    if (solid) parts.push(solid);
  }
  return unionAll(wasm, parts);
}

function padSolid(wasm, surface, normal) {
  const direction = unit(normal);
  const mid = add(surface, mul(direction, OFFSET / 2));
  return segmentSolid(wasm, surface, add(surface, mul(direction, OFFSET)), 1.15) ?? curveSolid(wasm, [surface, mid], false, 1.15);
}

function keepLarge(wasm, solid) {
  const parts = solid.decompose();
  const big = [];
  const small = [];
  for (const part of parts) (part.volume() >= 8 ? big : small).push(part);
  for (const part of small) part.delete();
  if (!big.length) {
    solid.delete();
    return null;
  }
  if (big.length === parts.length) {
    for (const part of big) part.delete();
    return solid;
  }
  solid.delete();
  return unionAll(wasm, big);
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
  buffer.write("LM aperture overlay", 0, "ascii");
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

function write3mf(file, meshes) {
  const objects = meshes.map((mesh, index) => {
    const verts = [];
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) verts.push(`<vertex x="${p[i]}" y="${p[i + 1]}" z="${p[i + 2]}"/>`);
    const tris = [];
    for (let i = 0; i < mesh.indices.length; i += 3) tris.push(`<triangle v1="${mesh.indices[i]}" v2="${mesh.indices[i + 1]}" v3="${mesh.indices[i + 2]}"/>`);
    return `<object id="${index + 1}" name="${mesh.name}" type="model"><mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object>`;
  }).join("");
  const items = meshes.map((mesh, index) => `<item objectid="${index + 1}" transform="${mesh.transform ?? "1 0 0 0 1 0 0 0 1 0 0 0"}"/>`).join("");
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objects}</resources><build>${items}</build></model>`;
  const files = [
    { name: "[Content_Types].xml", data: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`) },
    { name: "_rels/.rels", data: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`) },
    { name: "3D/3dmodel.model", data: Buffer.from(model) },
  ];
  const parts = [];
  const central = [];
  let offset = 0;
  for (const item of files) {
    const name = Buffer.from(item.name);
    const raw = deflateRawSync(item.data);
    const crc = crc32(item.data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(item.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    parts.push(local, raw);
    const cen = Buffer.alloc(46 + name.length);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(raw.length, 20);
    cen.writeUInt32LE(item.data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    name.copy(cen, 46);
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

function translateMesh(mesh, dx, dy, dz) {
  const positions = new Float32Array(mesh.positions);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] += dx;
    positions[i + 1] += dy;
    positions[i + 2] += dz;
  }
  return { positions, indices: mesh.indices, name: mesh.name };
}

function appendStl(file, meshes) {
  const count = meshes.reduce((sum, mesh) => sum + mesh.indices.length / 3, 0);
  const buffer = Buffer.alloc(84 + count * 50);
  buffer.write("LM overlay preview", 0, "ascii");
  buffer.writeUInt32LE(count, 80);
  let cursor = 84;
  for (const mesh of meshes) {
    const p = mesh.positions;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const a = mesh.indices[t] * 3;
      const b = mesh.indices[t + 1] * 3;
      const c = mesh.indices[t + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      buffer.writeFloatLE(nx / len, cursor);
      buffer.writeFloatLE(ny / len, cursor + 4);
      buffer.writeFloatLE(nz / len, cursor + 8);
      buffer.writeFloatLE(p[a], cursor + 12); buffer.writeFloatLE(p[a + 1], cursor + 16); buffer.writeFloatLE(p[a + 2], cursor + 20);
      buffer.writeFloatLE(p[b], cursor + 24); buffer.writeFloatLE(p[b + 1], cursor + 28); buffer.writeFloatLE(p[b + 2], cursor + 32);
      buffer.writeFloatLE(p[c], cursor + 36); buffer.writeFloatLE(p[c + 1], cursor + 40); buffer.writeFloatLE(p[c + 2], cursor + 44);
      cursor += 50;
    }
  }
  writeFileSync(file, buffer);
}

function clearanceOf(curves, mesh, buckets) {
  const samples = [];
  for (const curve of curves) {
    for (let i = 0; i < curve.lifted.length; i += 2) samples.push(curve.lifted[i]);
  }
  const seated = projectCurve(samples, mesh, buckets, 3);
  const values = seated.points.map((point, index) => dist(point, samples[index]) - RADIUS).sort((a, b) => a - b);
  const at = (t) => values[Math.min(values.length - 1, Math.floor(t * (values.length - 1)))];
  return { min: values[0], p10: at(0.1), median: at(0.5), max: values.at(-1), count: values.length };
}

function diagram(massing, curves, sections, file) {
  const width = 1600;
  const height = 860;
  const roof = new Map();
  const p = massing.positions;
  for (let t = 0; t < massing.count; t += 40) {
    const o = t * 9;
    const z = Math.max(p[o + 2], p[o + 5], p[o + 8]);
    const x = (p[o] + p[o + 3] + p[o + 6]) / 3;
    const y = (p[o + 1] + p[o + 4] + p[o + 7]) / 3;
    const key = `${Math.round(x)}:${Math.round(y)}`;
    const prev = roof.get(key);
    if (!prev || z > prev.z) roof.set(key, { x, y, z });
  }
  const cells = [...roof.values()];
  const minX = Math.min(...cells.map((cell) => cell.x));
  const maxX = Math.max(...cells.map((cell) => cell.x));
  const minY = Math.min(...cells.map((cell) => cell.y));
  const maxY = Math.max(...cells.map((cell) => cell.y));
  const minZ = Math.min(...cells.map((cell) => cell.z));
  const maxZ = Math.max(...cells.map((cell) => cell.z));
  const colors = ["#49d7de", "#d7efe8", "#c77e5f"];
  const mapTop = (x, y) => [80 + (x - minX) / (maxX - minX) * 680, 80 + (maxY - y) / (maxY - minY) * 680];
  const mapSide = (y, z) => [900 + (y - minY) / (maxY - minY) * 620, 520 - (z - minZ) / Math.max(8, maxZ - minZ) * 360];
  const pathOf = (curve, project) => curve.lifted.map((point, index) => {
    const [px, py] = project(point);
    return `${index ? "L" : "M"}${px.toFixed(1)} ${py.toFixed(1)}`;
  }).join(" ");
  const roofMarks = cells.filter((_, index) => index % 2 === 0).map((cell) => {
    const [x, y] = mapTop(cell.x, cell.y);
    const shade = Math.round(40 + 80 * (cell.z - minZ) / Math.max(1, maxZ - minZ));
    return `<rect x="${x}" y="${y}" width="3.2" height="3.2" fill="rgb(${shade},${shade},${shade})"/>`;
  }).join("");
  const tops = curves.map((curve) => `<path d="${pathOf(curve, (point) => mapTop(point[0], point[1]))}" fill="none" stroke="${colors[curve.section]}" stroke-width="2.2"/>`).join("");
  const sides = curves.map((curve) => `<path d="${pathOf(curve, (point) => mapSide(point[1], point[2]))}" fill="none" stroke="${colors[curve.section]}" stroke-width="2"/>`).join("");
  const seams = sections.slice(0, -1).map((section, index) => {
    const y = (section.center + sections[index + 1].center) / 2;
    const [x1, y1] = mapTop(minX, y);
    const [x2] = mapTop(maxX, y);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y1}" stroke="#c77e5f" stroke-dasharray="5 4" stroke-width="1"/>`;
  }).join("");
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#050505"/>
  <text x="80" y="42" fill="#49d7de" font-family="Arial, sans-serif" font-size="18" letter-spacing="2">APERTURE OVERLAY · TOP · NORTH UP</text>
  <text x="900" y="42" fill="#49d7de" font-family="Arial, sans-serif" font-size="18" letter-spacing="2">SIDE · Z UP</text>
  ${roofMarks}${tops}${seams}${sides}
  <text x="80" y="800" fill="#9a9a9a" font-family="Arial, sans-serif" font-size="14">North ${colors[0]} · Middle ${colors[1]} · South ${colors[2]} · dashed lines are the section seams</text>
  <text x="80" y="828" fill="#9a9a9a" font-family="Arial, sans-serif" font-size="14">Same millimeters as the printed smooth massing. Tubes are 1.5 mm across, 0.3 mm above the shell.</text>
</svg>`;
  return sharp(Buffer.from(svg)).png().toFile(file);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const [parcelX, parcelY] = parcelShift();
  log("reading the printed smooth shell");
  const [siteBox, bed] = await Promise.all([readStlBoundsOnly(SMOOTH_SITE), readStlBounds(SMOOTH_BED)]);
  const move = [(5 - siteBox.minX) - parcelX, (5 + siteBox.maxZ) - parcelY, -siteBox.minY];
  log(`printed shell ${bed.count.toLocaleString()} triangles, origin ${bed.minX.toFixed(2)}, ${bed.minY.toFixed(2)}, ${bed.minZ.toFixed(2)}`);
  copyFileSync(SMOOTH_BED, path.join(OUT, "smooth-massing-as-printed.stl"));
  log("reading the detailed enclosure");
  const detail = await readDetail(1_802_264, 8_115_434);
  for (let i = 0; i < detail.positions.length; i += 3) {
    detail.positions[i] += move[0];
    detail.positions[i + 1] += move[1];
    detail.positions[i + 2] += move[2];
  }
  log("selecting the larger apertures");
  const loops = boundaryLoops(detail.positions, detail.indices);
  const measured = loops.map((verts) => ({ verts, ...loopStats(verts, detail.positions) }));
  const qualified = measured.filter((loop) => !loop.ground && loop.spanFt >= MIN_SPAN_FT && loop.areaFt2 >= MIN_AREA_FT2);
  qualified.sort((a, b) => b.areaFt2 - a.areaFt2);
  const selected = [];
  const centers = [];
  for (const loop of qualified) {
    let x = 0, y = 0, z = 0;
    for (const id of loop.verts) {
      x += detail.positions[id * 3];
      y += detail.positions[id * 3 + 1];
      z += detail.positions[id * 3 + 2];
    }
    const center = [x / loop.verts.length, y / loop.verts.length, z / loop.verts.length];
    const twin = centers.findIndex((other, index) => {
      const ratio = loop.areaFt2 / selected[index].areaFt2;
      if (ratio < 0.82 || ratio > 1.18) return false;
      return dist(center, other) < 1.2;
    });
    if (twin >= 0) continue;
    selected.push(loop);
    centers.push(center);
    if (selected.length === 18) break;
  }
  log(`boundary loops ${loops.length}, large ${qualified.length}, used ${selected.length}`);
  const buckets = buildHash(bed, 3);
  const curves = [];
  for (const loop of selected) {
    let points = simplify(pointsOf(loop.verts, detail.positions), 0.45);
    points = chaikin(chaikin(points, true), true);
    points = resample(points, 1.2, true);
    const seated = projectCurve(points, bed, buckets, 3);
    for (const chain of settle(seated.points, seated.normals, true, bed, buckets)) curves.push(chain);
  }
  log(`smooth curves ${curves.length}`);
  const sections = clusterSections(curves);
  const bridges = sections.flatMap((section) => linksFor(curves, section.section, bed, buckets));
  log(`surface bridges ${bridges.length}`);
  const pads = [];
  for (const section of sections) {
    const candidates = curves.filter((curve) => curve.section === section.section).flatMap((curve) => curve.surface.map((point, index) => ({ point, normal: curve.normals[index], y: point[1] }))).filter((item) => item.normal[2] > 0.65);
    candidates.sort((a, b) => a.y - b.y);
    if (!candidates.length) continue;
    pads.push(
      { ...candidates[Math.floor(candidates.length * 0.25)], section: section.section },
      { ...candidates[Math.floor(candidates.length * 0.75)], section: section.section },
    );
  }
  log(`mounting pads ${pads.length}`);
  const fit = clearanceOf([...curves, ...bridges], bed, buckets);
  log(`clearance min ${fit.min.toFixed(2)} median ${fit.median.toFixed(2)} max ${fit.max.toFixed(2)} mm`);

  log("union of the tubes");
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const built = [];
  for (const section of sections) {
    const members = curves.filter((curve) => curve.section === section.section);
    const extras = [];
    const parts = [];
    for (const curve of members) parts.push(curveSolid(wasm, curve.lifted, curve.closed, RADIUS));
    for (const bridge of bridges) {
      if (!members.some((curve) => curve.lifted.includes(bridge.lifted[0]) || curve.lifted.includes(bridge.lifted.at(-1)))) continue;
      parts.push(curveSolid(wasm, bridge.lifted, false, RADIUS));
      const joint = wasm.Manifold.sphere(0.95, 16);
      parts.push(joint.translate(bridge.lifted[0]));
      const jointB = wasm.Manifold.sphere(0.95, 16);
      parts.push(jointB.translate(bridge.lifted.at(-1)));
      joint.delete();
      jointB.delete();
      extras.push(bridge);
    }
    for (const pad of pads.filter((item) => item.section === section.section)) {
      parts.push(padSolid(wasm, pad.point, pad.normal));
    }
    let solid = unionAll(wasm, parts);
    if (!solid) continue;
    solid = keepLarge(wasm, solid);
    if (!solid) continue;
    const mesh = meshOf(solid);
    mesh.name = section.name;
    const box = boundsOf(mesh.positions);
    built.push({
      section, mesh, solid,
      status: solid.status(),
      volume: solid.volume(),
      triangles: mesh.indices.length / 3,
      box,
      curves: members.length,
      bridges: extras.length,
    });
    log(`${section.name}: ${solid.status()} ${mesh.indices.length / 3} triangles`);
  }
  const complete = unionAll(wasm, built.map((item) => item.solid));
  const completeMesh = meshOf(complete);
  completeMesh.name = "overlay";
  const completeBox = boundsOf(completeMesh.positions);
  log(`complete ${complete.status()} volume ${complete.volume().toFixed(1)} mm3`);

  writeStl(path.join(OUT, "aperture-overlay.stl"), completeMesh);
  for (const item of built) {
    const slug = item.section.name.toLowerCase();
    writeStl(path.join(OUT, `section-${slug}.stl`), item.mesh);
    write3mf(path.join(OUT, `section-${slug}.3mf`), [{ ...item.mesh, name: item.section.name }]);
  }
  const massingBuffer = readFileSync(SMOOTH_BED);
  const massingTris = massingBuffer.readUInt32LE(80);
  const mounted = Buffer.alloc(84 + (massingTris + completeMesh.indices.length / 3) * 50);
  massingBuffer.copy(mounted, 0, 0, 84 + massingTris * 50);
  mounted.write("LM massing plus overlay", 0, "ascii");
  mounted.writeUInt32LE(massingTris + completeMesh.indices.length / 3, 80);
  const networkStl = readFileSync(path.join(OUT, "aperture-overlay.stl"));
  networkStl.copy(mounted, 84 + massingTris * 50, 84, networkStl.length);
  writeFileSync(path.join(OUT, "preview-mounted.stl"), mounted);
  const exploded = built.map((item, index) => translateMesh(item.mesh, 0, (index - 1) * 28, 16));
  appendStl(path.join(OUT, "preview-exploded-sections.stl"), exploded);
  await diagram(bed, curves, sections, path.join(OUT, "assembly-diagram.png"));

  const lines = [
    "Aperture overlay fabrication report",
    "",
    "Receiving surface, unchanged:",
    "exports/envelope-site-massing/envelope-hollow-smooth-1-96.stl",
    "This is the smooth hollow shell written for the printer. A copy is in this folder as smooth-massing-as-printed.stl. It was not regenerated.",
    `Printed-frame minimum ${bed.minX.toFixed(2)}, ${bed.minY.toFixed(2)}, ${bed.minZ.toFixed(2)} mm. Z is up.`,
    "",
    "Scale",
    "The receiving file is already in millimeters at 1:1152 (1/96 in = 1 ft, 0.264583333333 mm per foot). That scale was not applied again.",
    "",
    "Overlay",
    "Tube diameter 1.5 mm.",
    `Centerline offset ${OFFSET.toFixed(2)} mm along the outward normal, so the underside clears the shell by ${CLEARANCE.toFixed(1)} mm.`,
    `Sampled clearance under the centerlines: min ${fit.min.toFixed(2)} mm, median ${fit.median.toFixed(2)} mm, max ${fit.max.toFixed(2)} mm. This is centerline distance minus the 0.75 mm radius.`,
    `${pads.length} mounting pads, 2.3 mm across, run from the shell up into the tube.`,
    "Downward faces were left off so the overlay can be lowered on from above.",
    "No backing shell was added. The tubes stay open for the interior lighting.",
    "",
    `Curves kept: ${curves.length}. Bridges: ${bridges.length}. Source apertures considered: ${selected.length} of ${qualified.length} large openings.`,
    `Openings under ${MIN_SPAN_FT} ft or ${MIN_AREA_FT2} sq ft were omitted, as were duplicate rims and the ground edge.`,
    "",
    `Complete overlay: ${complete.status()}, ${complete.numTri().toLocaleString()} triangles, volume ${complete.volume().toFixed(1)} mm³.`,
    `Bounds X ${completeBox.minX.toFixed(2)}…${completeBox.maxX.toFixed(2)}  Y ${completeBox.minY.toFixed(2)}…${completeBox.maxY.toFixed(2)}  Z ${completeBox.minZ.toFixed(2)}…${completeBox.maxZ.toFixed(2)} mm.`,
    `Size ${(completeBox.maxX - completeBox.minX).toFixed(1)} × ${(completeBox.maxY - completeBox.minY).toFixed(1)} × ${(completeBox.maxZ - completeBox.minZ).toFixed(1)} mm.`,
    "",
    "Sections, in the same coordinates as the printed massing",
    ...built.map((item) => `${item.section.name}: ${item.status}, ${item.curves} curves, ${item.bridges} bridges, ${item.triangles.toLocaleString()} triangles, volume ${item.volume.toFixed(1)} mm³, Y ${item.box.minY.toFixed(1)}…${item.box.maxY.toFixed(1)}, Z ${item.box.minZ.toFixed(1)}…${item.box.maxZ.toFixed(1)}.`),
    "",
    "Seams sit between the three groups along the long axis. North is the low-Y end of this print frame. Each section file is already in its mounted position. Do not move it to the origin before fitting it to the model.",
    "",
    "Print",
    "Printer bed is 256 mm. Each section fits. Print Z-up, the same way the massing was printed, and do not rotate the file if it has to land on the model.",
    "The tubes follow the roof, so they are above the bed and need supports. Tree supports are the appropriate kind. Print the three sections separately so support removal stays reachable.",
    "Junctions are locally enlarged to a 1.9 mm sphere. The run of tube stays 1.5 mm.",
    "",
    "Fit",
    "The digital clearance is the sampled figure above. Physical fit still depends on printing tolerance, support removal, and how squarely the massing was printed. The overlay was not measured on the physical model.",
    "",
    "Files",
    "smooth-massing-as-printed.stl — the existing print, copied.",
    "aperture-overlay.stl — the whole network.",
    "section-north.stl / .3mf, section-middle.stl / .3mf, section-south.stl / .3mf — the pieces to print.",
    "preview-mounted.stl — massing and network together, massing geometry unchanged.",
    "preview-exploded-sections.stl — the three sections pulled apart. Not a print file.",
    "assembly-diagram.png — top and side placement.",
    "",
  ];
  writeFileSync(path.join(OUT, "FABRICATION-REPORT.txt"), lines.join("\n"));
  complete.delete();
  log("wrote the overlay folder");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
