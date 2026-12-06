/**
 * V5 aperture frame. V4 perimeter and arches, plus a few curved internal branches.
 * Does not modify earlier overlay exports.
 *
 * node scripts/export-aperture-frame-v5.mjs
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const SMOOTH = path.join(ROOT, "exports", "envelope-site-massing", "envelope-hollow-smooth-1-96.stl");
const OUT = path.join(ROOT, "exports", "envelope-site-massing", "aperture-overlay-v5");
const DIAMETER = 2.5;
const RADIUS = DIAMETER / 2;
const CLEARANCE = 0.3;
const OFFSET = RADIUS + CLEARANCE;
const MIN_NZ = 0.22;

const log = (message) => console.log(`[frame-v5] ${message}`);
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

function roofMask(mesh) {
  const cell = 2;
  const bins = new Set();
  for (let t = 0; t < mesh.count; t += 2) {
    if (mesh.normals[t * 3 + 2] < 0.28) continue;
    const x = (mesh.positions[t * 9] + mesh.positions[t * 9 + 3] + mesh.positions[t * 9 + 6]) / 3;
    const y = (mesh.positions[t * 9 + 1] + mesh.positions[t * 9 + 4] + mesh.positions[t * 9 + 7]) / 3;
    bins.add(`${Math.floor(x / cell)},${Math.floor(y / cell)}`);
  }
  const grow = new Set(bins);
  for (const key of bins) {
    const [x, y] = key.split(",").map(Number);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) grow.add(`${x + dx},${y + dy}`);
    }
  }
  const closed = new Set();
  for (const key of grow) {
    const [x, y] = key.split(",").map(Number);
    let keep = true;
    for (let dx = -1; dx <= 1 && keep; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        if (!grow.has(`${x + dx},${y + dy}`)) keep = false;
      }
    }
    if (keep) closed.add(key);
  }
  return { bins: closed, cell };
}

function traceOutline(bins) {
  let start = null;
  for (const key of bins) {
    const [x, y] = key.split(",").map(Number);
    if (!start || x < start[0] || (x === start[0] && y < start[1])) start = [x, y];
  }
  if (!start) return [];
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const contour = [start];
  let cx = start[0];
  let cy = start[1];
  let prevDir = 0;
  for (let step = 0; step < bins.size * 2; step += 1) {
    const begin = (prevDir + 6) % 8;
    let found = false;
    for (let turn = 0; turn < 8; turn += 1) {
      const d = (begin + turn) % 8;
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (!bins.has(`${nx},${ny}`)) continue;
      cx = nx;
      cy = ny;
      prevDir = d;
      found = true;
      break;
    }
    if (!found || (cx === start[0] && cy === start[1])) break;
    contour.push([cx, cy]);
  }
  return contour;
}

function chaikin(points) {
  const out = [];
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
    out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
  }
  return out;
}

function resampleClosed(points, spacing) {
  const out = [];
  let carry = 0;
  let cursor = points[0];
  out.push(cursor);
  for (let i = 0; i < points.length; i += 1) {
    const end = points[(i + 1) % points.length];
    let remain = Math.hypot(end[0] - cursor[0], end[1] - cursor[1]);
    while (carry + remain >= spacing && remain > 1e-6) {
      const need = spacing - carry;
      const t = need / remain;
      cursor = [cursor[0] + (end[0] - cursor[0]) * t, cursor[1] + (end[1] - cursor[1]) * t];
      out.push(cursor);
      remain = Math.hypot(end[0] - cursor[0], end[1] - cursor[1]);
      carry = 0;
    }
    carry += remain;
    cursor = end;
  }
  if (out.length > 3) out.pop();
  return out;
}

function insetOutline(points, bins, cell) {
  return points.map((point, index) => {
    const prev = points[(index + points.length - 1) % points.length];
    const next = points[(index + 1) % points.length];
    let tx = next[0] - prev[0];
    let ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty) || 1;
    tx /= len;
    ty /= len;
    const candidates = [[-ty, tx], [ty, -tx]];
    const inside = (normal, distance) => bins.has(`${Math.floor((point[0] + normal[0] * distance) / cell)},${Math.floor((point[1] + normal[1] * distance) / cell)}`);
    const normal = inside(candidates[0], 6) ? candidates[0] : candidates[1];
    let width = 30;
    for (let distance = 6; distance <= 90; distance += 2) {
      if (!inside(normal, distance)) {
        width = distance;
        break;
      }
    }
    const inset = Math.min(6.5, Math.max(3.2, width * 0.16));
    return [point[0] + normal[0] * inset, point[1] + normal[1] * inset];
  });
}

function projectLoop(points, mesh, buckets) {
  const raw = [];
  for (const [x, y] of points) {
    const hit = snap(mesh, buckets, x, y, mesh.maxZ, true);
    if (hit) raw.push(hit);
  }
  let current = raw;
  for (let pass = 0; pass < 10; pass += 1) {
    current = current.map((point, index) => {
      const prev = current[(index - 1 + current.length) % current.length];
      const next = current[(index + 1) % current.length];
      const hit = snap(
        mesh,
        buckets,
        prev.x * 0.22 + point.x * 0.56 + next.x * 0.22,
        prev.y * 0.22 + point.y * 0.56 + next.y * 0.22,
        point.z,
        true,
      );
      return hit || point;
    });
  }
  return current.map(seat);
}

function seat(point) {
  return {
    x: point.x + point.nx * OFFSET,
    y: point.y + point.ny * OFFSET,
    z: point.z + point.nz * OFFSET,
    sx: point.x,
    sy: point.y,
    sz: point.z,
    nx: point.nx,
    ny: point.ny,
    nz: point.nz,
  };
}

function crossings(loop, y) {
  const hits = [];
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    const dy = b.sy - a.sy;
    if (Math.abs(dy) < 1e-4) continue;
    const t = (y - a.sy) / dy;
    if (t < 0 || t >= 1) continue;
    hits.push({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
      sx: a.sx + (b.sx - a.sx) * t,
      sy: y,
      sz: a.sz + (b.sz - a.sz) * t,
      nx: a.nx,
      ny: a.ny,
      nz: a.nz,
    });
  }
  hits.sort((a, b) => a.sx - b.sx);
  if (hits.length < 2) return null;
  return [hits[0], hits[hits.length - 1]];
}

function buildArch(loop, y, mesh, buckets, bowSign) {
  const ends = crossings(loop, y);
  if (!ends) return null;
  const [left, right] = ends;
  const span = Math.hypot(right.sx - left.sx, right.sy - left.sy);
  if (span < 14) {
    log(`arch Y ${y.toFixed(1)} span ${span.toFixed(1)} mm, skipped`);
    return null;
  }
  const tx = (right.sx - left.sx) / span;
  const ty = (right.sy - left.sy) / span;
  const samples = Math.max(6, Math.round(span / 4));
  const raw = [];
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const bow = Math.sin(Math.PI * t) * Math.min(3.2, span * 0.06) * bowSign;
    const x = left.sx + (right.sx - left.sx) * t - ty * bow;
    const yy = left.sy + (right.sy - left.sy) * t + tx * bow;
    if (i === 0) raw.push(left);
    else if (i === samples) raw.push(right);
    else {
      const hit = snap(mesh, buckets, x, yy, mesh.maxZ, true);
      raw.push(hit || { ...left, x, y: yy });
    }
  }
  for (let pass = 0; pass < 8; pass += 1) {
    for (let i = 1; i < raw.length - 1; i += 1) {
      const hit = snap(
        mesh,
        buckets,
        raw[i - 1].sx * 0.25 + (raw[i].sx || raw[i].x) * 0.5 + raw[i + 1].sx * 0.25,
        raw[i - 1].sy * 0.25 + (raw[i].sy || raw[i].y) * 0.5 + raw[i + 1].sy * 0.25,
        raw[i].sz || raw[i].z,
        true,
      );
      if (hit) raw[i] = hit;
    }
  }
  const seated = raw.map((point, index) => {
    if (index === 0 || index === raw.length - 1) return point;
    const hit = snap(mesh, buckets, point.x + (point.nx || 0) * OFFSET, point.y + (point.ny || 0) * OFFSET, point.z + (point.nz || 0) * OFFSET, false, 64);
    return hit ? seat(hit) : seat(point);
  });
  seated[0] = left;
  seated[seated.length - 1] = right;
  return seated.map((point) => {
    const hit = snap(mesh, buckets, point.x, point.y, point.z, false, 64);
    return hit ? seat(hit) : point;
  });
}

function sampleCurve(points, t) {
  const scaled = Math.max(0, Math.min(0.9999, t)) * (points.length - 1);
  const index = Math.floor(scaled);
  const u = scaled - index;
  const a = points[index];
  const b = points[Math.min(points.length - 1, index + 1)];
  const mix = (key) => a[key] + (b[key] - a[key]) * u;
  return {
    x: mix("x"), y: mix("y"), z: mix("z"),
    sx: mix("sx"), sy: mix("sy"), sz: mix("sz"),
    nx: mix("nx"), ny: mix("ny"), nz: mix("nz"),
  };
}

function buildRib(perimeter, lower, upper, side, mesh, buckets) {
  const y0 = sampleCurve(lower, 0.5).sy;
  const y1 = sampleCurve(upper, 0.5).sy;
  const low = Math.min(y0, y1);
  const high = Math.max(y0, y1);
  if (high - low < 14) {
    log(`rib ${low.toFixed(0)}…${high.toFixed(0)} too short`);
    return null;
  }
  let spanMin = Infinity;
  for (let y = low + (high - low) * 0.2; y <= high - (high - low) * 0.2; y += 3) {
    const ends = crossings(perimeter, y);
    if (!ends) return null;
    spanMin = Math.min(spanMin, Math.hypot(ends[1].sx - ends[0].sx, ends[1].sy - ends[0].sy));
  }
  if (spanMin < 30) {
    log(`rib ${low.toFixed(0)}…${high.toFixed(0)} narrow ${spanMin.toFixed(0)}`);
    return null;
  }
  const shift = side * (0.16 + 0.03 * Math.sin(low * 0.05));
  const place = 0.5 + shift;
  const startArch = y0 <= y1 ? lower : upper;
  const endArch = y0 <= y1 ? upper : lower;
  const start = sampleCurve(startArch, place);
  const end = sampleCurve(endArch, place);
  const steps = Math.max(6, Math.round((high - low) / 4));
  const raw = [start];
  for (let i = 1; i < steps; i += 1) {
    const u = i / steps;
    const y = low + (high - low) * u;
    const ends = crossings(perimeter, y);
    if (!ends) return null;
    const bow = Math.sin(Math.PI * u) * 3.2 * side;
    const x = ends[0].sx + (ends[1].sx - ends[0].sx) * place + bow;
    const hit = snap(mesh, buckets, x, y, mesh.maxZ, true);
    if (!hit) return null;
    const across = Math.hypot(ends[1].sx - ends[0].sx, ends[1].sy - ends[0].sy) || 1;
    const fromLeft = Math.hypot(hit.x - ends[0].sx, hit.y - ends[0].sy) / across;
    if (fromLeft < 0.16 || fromLeft > 0.84) {
      log(`rib left the opening at Y ${y.toFixed(0)}`);
      return null;
    }
    raw.push(hit);
  }
  raw.push(end);
  for (let pass = 0; pass < 6; pass += 1) {
    for (let i = 1; i < raw.length - 1; i += 1) {
      const hit = snap(
        mesh,
        buckets,
        (raw[i - 1].sx || raw[i - 1].x) * 0.25 + (raw[i].sx || raw[i].x) * 0.5 + (raw[i + 1].sx || raw[i + 1].x) * 0.25,
        (raw[i - 1].sy || raw[i - 1].y) * 0.25 + (raw[i].sy || raw[i].y) * 0.5 + (raw[i + 1].sy || raw[i + 1].y) * 0.25,
        raw[i].sz || raw[i].z,
        true,
      );
      if (hit) raw[i] = hit;
    }
  }
  const seated = raw.map((point, index) => {
    if (index === 0) return start;
    if (index === raw.length - 1) return end;
    const hit = snap(mesh, buckets, point.x + (point.nx || 0) * OFFSET, point.y + (point.ny || 0) * OFFSET, point.z + (point.nz || 0) * OFFSET, false, 64);
    return hit ? seat(hit) : seat(point);
  });
  seated[0] = start;
  seated[seated.length - 1] = end;
  return seated;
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

function segmentSolid(wasm, a, b) {
  const delta = [b.x - a.x, b.y - a.y, b.z - a.z];
  const length = Math.hypot(delta[0], delta[1], delta[2]);
  if (length < 0.15) return null;
  const cylinder = wasm.Manifold.cylinder(length + 0.45, RADIUS, RADIUS, 16, true);
  const placed = cylinder.transform(alignZ(delta, [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2]));
  cylinder.delete();
  return placed;
}

function unionChunked(wasm, parts) {
  let batch = parts.filter(Boolean);
  if (!batch.length) return null;
  while (batch.length > 1) {
    const next = [];
    for (let i = 0; i < batch.length; i += 24) {
      const group = batch.slice(i, i + 24);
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
  buffer.write("LM aperture frame v4", 0, "ascii");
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
  for (let t = 0; t < mesh.count; t += 8) {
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
    if (place < 0.18 || place > 0.82) continue;
    if (widths[i] <= widths[i - 1] && widths[i] <= widths[i + 1] && widths[i] < widths[Math.max(0, i - 3)] * 0.85) cuts.push(rows[i].y);
  }
  const picked = [];
  for (const cut of cuts) {
    if (picked.every((item) => Math.abs(item - cut) > 40)) picked.push(cut);
  }
  if (picked.length >= 2) return [picked[0], picked[Math.floor(picked.length / 2)]].sort((a, b) => a - b);
  const low = rows[0].y;
  const span = rows.at(-1).y - low;
  return [low + span / 3, low + (2 * span) / 3];
}

async function diagram(mesh, curves) {
  const minX = mesh.minX, maxX = mesh.maxX, minY = mesh.minY, maxY = mesh.maxY, minZ = mesh.minZ, maxZ = mesh.maxZ;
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
    roof.push(`<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="2.6" height="2.6" fill="rgb(${shade},${shade},${shade})"/>`);
    if (t % 84 === 0) {
      const [sx, sy] = side(y, z);
      roof.push(`<rect x="${sx.toFixed(1)}" y="${sy.toFixed(1)}" width="2" height="2" fill="rgb(${shade},${shade},${shade})"/>`);
    }
  }
  const paths = curves.map((curve, index) => {
    const color = index === 0 ? "#e7e2d4" : index <= curves.archCount ? "#49d7de" : "#c77e5f";
    const plan = curve.map((point, i) => {
      const [x, y] = top(point.sx, point.sy);
      return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    }).join(" ");
    const elevation = curve.map((point, i) => {
      const [x, y] = side(point.sy, point.sz);
      return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    }).join(" ");
    const close = index === 0 ? " Z" : "";
    return `<path d="${plan}${close}" fill="none" stroke="${color}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="${elevation}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="100%" height="100%" fill="#050505"/>
<text x="70" y="42" fill="#49d7de" font-family="Arial" font-size="18">FRAME V5 · TOP · NORTH TOWARD THE BOTTOM</text>
<text x="860" y="42" fill="#49d7de" font-family="Arial" font-size="18">SIDE · Z UP</text>
${roof.join("")}${paths}
<text x="70" y="840" fill="#9a9a9a" font-family="Arial" font-size="15">Bone perimeter, cyan arches, terracotta lengthwise branches. 2.5 mm tubes, 0.3 mm above the shell.</text></svg>`;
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
  const mask = roofMask(mesh);
  let outline = traceOutline(mask.bins).map(([x, y]) => [(x + 0.5) * mask.cell, (y + 0.5) * mask.cell]);
  log(`outline samples ${outline.length}`);
  for (let pass = 0; pass < 5; pass += 1) outline = chaikin(outline);
  outline = resampleClosed(outline, 3.5);
  outline = insetOutline(outline, mask.bins, mask.cell);
  for (let pass = 0; pass < 3; pass += 1) outline = chaikin(outline);
  outline = resampleClosed(outline, 4.2);
  const pullClear = (point) => {
    const hit = snap(mesh, buckets, point.x, point.y, point.z, false, 64);
    return hit ? seat(hit) : point;
  };
  const perimeter = projectLoop(outline, mesh, buckets).map(pullClear);
  log(`perimeter points ${perimeter.length}`);
  const seams = seamsFrom(mesh);
  const ys = perimeter.map((point) => point.sy);
  const low = Math.min(...ys);
  const high = Math.max(...ys);
  const bands = [
    { name: "north", y0: low, y1: seams[0] },
    { name: "middle", y0: seams[0], y1: seams[1] },
    { name: "south", y0: seams[1], y1: high },
  ];
  const spanAt = (y) => {
    const ends = crossings(perimeter, y);
    if (!ends) return 0;
    return Math.hypot(ends[1].sx - ends[0].sx, ends[1].sy - ends[0].sy);
  };
  const arches = [];
  [22, 100, 116, 132, 180, 196].forEach((y, index) => {
    const span = spanAt(y);
    if (span < 18) {
      log(`skip arch Y ${y} span ${span.toFixed(0)}`);
      return;
    }
    const arch = buildArch(perimeter, y, mesh, buckets, 1);
    if (arch) {
      arch.span = span;
      arches.push(arch);
      log(`arch Y ${y} span ${span.toFixed(0)}`);
    }
  });
  arches.sort((a, b) => sampleCurve(a, 0.5).sy - sampleCurve(b, 0.5).sy);
  const ribs = [];
  for (let i = 0; i < arches.length - 1; i += 1) {
    const side = i % 2 === 0 ? 1 : -1;
    const rib = buildRib(perimeter, arches[i], arches[i + 1], side, mesh, buckets);
    if (rib) ribs.push(rib);
    const span = Math.min(arches[i].span || 0, arches[i + 1].span || 0);
    const length = Math.abs(sampleCurve(arches[i + 1], 0.5).sy - sampleCurve(arches[i], 0.5).sy);
    if (span >= 36 && length >= 14 && length <= 28) {
      const second = buildRib(perimeter, arches[i], arches[i + 1], -side, mesh, buckets);
      if (second) ribs.push(second);
    }
  }
  const curves = [perimeter, ...arches, ...ribs];
  curves.archCount = arches.length;
  for (const curve of curves) {
    for (let i = 0; i < curve.length; i += 1) {
      const hit = snap(mesh, buckets, curve[i].x, curve[i].y, curve[i].z, false, 64);
      if (!hit) continue;
      if (dist(curve[i], hit) - RADIUS >= 0.29) continue;
      const seated = seat(hit);
      curve[i] = { ...curve[i], x: seated.x, y: seated.y, z: seated.z, nx: seated.nx, ny: seated.ny, nz: seated.nz };
    }
  }
  log(`arches ${arches.length}, ribs ${ribs.length}, apertures ${arches.length + ribs.length + 1}`);

  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const parts = [];
  for (const curve of curves) {
    const count = curve === perimeter ? curve.length : curve.length - 1;
    for (let i = 0; i < count; i += 1) {
      const solid = segmentSolid(wasm, curve[i], curve[(i + 1) % curve.length]);
      if (solid) parts.push(solid);
    }
  }
  for (const arch of [...arches, ...ribs]) {
    for (const end of [arch[0], arch[arch.length - 1]]) {
      const sphere = wasm.Manifold.sphere(RADIUS + 0.35, 16);
      parts.push(sphere.translate([end.x, end.y, end.z]));
      sphere.delete();
    }
  }
  for (const band of bands) {
    const y = band.y0 + (band.y1 - band.y0) * 0.5;
    let best = null;
    for (const point of perimeter) {
      if (point.nz < 0.55) continue;
      const gap = Math.abs(point.sy - y);
      if (!best || gap < best.gap) best = { gap, point };
    }
    if (!best) continue;
    const foot = { x: best.point.sx, y: best.point.sy, z: best.point.sz };
    const head = best.point;
    const pad = segmentSolid(wasm, foot, head);
    if (!pad) continue;
    const wide = wasm.Manifold.cylinder(OFFSET, 1.55, 1.55, 12, true);
    const placed = wide.transform(alignZ([best.point.nx, best.point.ny, best.point.nz], [(foot.x + head.x) / 2, (foot.y + head.y) / 2, (foot.z + head.z) / 2]));
    wide.delete();
    pad.delete();
    parts.push(placed);
  }
  log(`union of ${parts.length} solids`);
  let solid = unionChunked(wasm, parts);
  const pieces = solid.decompose();
  const kept = [];
  for (const piece of pieces) {
    if (piece.volume() >= 30) kept.push(piece);
    else piece.delete();
  }
  if (kept.length && kept.length !== pieces.length) {
    solid.delete();
    solid = unionChunked(wasm, kept);
  } else {
    for (const piece of kept) piece.delete();
  }
  const whole = meshOf(solid);
  const box = boundsOf(whole.positions);
  log(`frame ${solid.status()} ${whole.indices.length / 3} tris, volume ${solid.volume().toFixed(1)} mm3`);
  writeStl(path.join(OUT, "aperture-frame.stl"), whole);
  write3mf(path.join(OUT, "aperture-frame.3mf"), whole, "aperture-frame");

  const massing = readFileSync(SMOOTH);
  const massingTris = massing.readUInt32LE(80);
  const network = readFileSync(path.join(OUT, "aperture-frame.stl"));
  const mounted = Buffer.alloc(84 + massingTris * 50 + (network.length - 84));
  massing.copy(mounted, 0, 0, 84 + massingTris * 50);
  network.copy(mounted, 84 + massingTris * 50, 84);
  mounted.write("LM frame on massing", 0, "ascii");
  mounted.writeUInt32LE(massingTris + whole.indices.length / 3, 80);
  writeFileSync(path.join(OUT, "preview-mounted.stl"), mounted);

  const samples = curves.flatMap((curve) => curve.filter((_, index) => index % 2 === 0));
  const gaps = [];
  for (const point of samples) {
    const hit = snap(mesh, buckets, point.x, point.y, point.z, false, 64);
    if (hit) gaps.push(dist(point, hit) - RADIUS);
  }
  gaps.sort((a, b) => a - b);
  const fit = { min: gaps[0], median: gaps[Math.floor(gaps.length / 2)], max: gaps.at(-1) };
  log(`clearance min ${fit.min.toFixed(2)} median ${fit.median.toFixed(2)} max ${fit.max.toFixed(2)}`);
  await diagram(mesh, curves);

  const report = [
    "Aperture frame v5 — fabrication report",
    "",
    "This is a new network. The v1, v2, v3, and v4 overlay folders were not changed.",
    "",
    "Receiving surface, unchanged:",
    "exports/envelope-site-massing/envelope-hollow-smooth-1-96.stl",
    "Copied here as smooth-massing-as-printed.stl. It was not regenerated.",
    `Print frame minimum ${mesh.minX.toFixed(2)}, ${mesh.minY.toFixed(2)}, ${mesh.minZ.toFixed(2)} mm. Z is up.`,
    "The file is already in millimeters at 1:1152. That scale was not applied again.",
    "",
    "What this is",
    "One continuous perimeter following the roof of the printed massing, set just in from the edge.",
    "The V4 perimeter and its cross arches are the base. Curved lengthwise branches, in the manner of the V3 cells, split the wider openings.",
    `${arches.length} arches and ${ribs.length} lengthwise branches form ${arches.length + ribs.length + 1} apertures across the three volumes.`,
    "Every internal branch meets the frame at both ends. Narrow waists stay as simple necks.",
    "",
    "Size",
    `Tube diameter ${DIAMETER.toFixed(1)} mm.`,
    `Centerline sits ${OFFSET.toFixed(2)} mm off the exterior, which leaves ${CLEARANCE.toFixed(1)} mm under the tube.`,
    `Sampled underside clearance: min ${fit.min.toFixed(2)} mm, median ${fit.median.toFixed(2)} mm, max ${fit.max.toFixed(2)} mm.`,
    "One pad on each volume, 3.1 mm across, ties the perimeter down to the shell.",
    "Junctions where an arch meets the perimeter are rounded.",
    "",
    `Frame: ${solid.status()}, ${whole.indices.length / 3} triangles, volume ${solid.volume().toFixed(1)} mm³.`,
    `Bounds X ${box.minX.toFixed(1)}…${box.maxX.toFixed(1)}  Y ${box.minY.toFixed(1)}…${box.maxY.toFixed(1)}  Z ${box.minZ.toFixed(1)}…${box.maxZ.toFixed(1)} mm.`,
    `Size ${(box.maxX - box.minX).toFixed(1)} × ${(box.maxY - box.minY).toFixed(1)} × ${(box.maxZ - box.minZ).toFixed(1)} mm.`,
    "",
    "Print",
    "Bambu Lab P1S, 256 mm bed, 0.4 mm nozzle. The frame fits in one print.",
    "Print Z-up with tree supports. The tubes follow the roof, so they do not lie on the bed.",
    "Drop the model onto the plate in the slicer. The file coordinates match the massing.",
    "No backing shell was added, so the massing can still be lit from inside.",
    "",
    "Fit",
    "Clearance above is a digital measurement against the STL. Physical fit still depends on print tolerance. The overlay was not test-fit on the printed model.",
    "",
    "Files",
    "aperture-frame.stl / .3mf",
    "preview-mounted.stl",
    "assembly-diagram.png",
    "smooth-massing-as-printed.stl",
    "",
  ];
  writeFileSync(path.join(OUT, "FABRICATION-REPORT.txt"), report.join("\n"));
  solid.delete();
  log("wrote aperture-overlay-v5");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
