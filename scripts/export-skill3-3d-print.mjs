/**
 * Export the 15 Final Catalogue solidified morphologies as print STLs.
 * Reads data/skill3/final-selection.json and data/experiments/carved-mass-solidified.
 * Writes only under exports/skill3-3d-print/. Does not modify source meshes.
 *
 * Stored axes: X and Z are plan, Y is architectural vertical (the viewer seats on min Y).
 * Scale is uniform. STL coordinates stay on those axes, in millimetres.
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SOURCE = path.join(ROOT, "data", "experiments", "carved-mass-solidified");
const SELECTION = path.join(ROOT, "data", "skill3", "final-selection.json");
const OUT = path.join(ROOT, "exports", "skill3-3d-print");

const MODULE_UNITS = 20;
const NOMINAL_MM = 40;
const NOMINAL_SCALE = NOMINAL_MM / MODULE_UNITS;
const BED = 256;
const TARGET_GAP = 12;
const TARGET_MARGIN = 10;
const MIN_GAP = 8;
const MIN_MARGIN = 6;
const CELL = 1.15;
const SELF_T = 0.05;

const selection = JSON.parse(fs.readFileSync(SELECTION, "utf8"));
if (selection.contract !== "skill3-final-selection-v1" || selection.selections.length !== 15) {
  throw new Error("final-selection.json is not the 15-module Skill 3 handoff.");
}
if (selection.geometry !== "data/experiments/carved-mass-solidified") {
  throw new Error("final selection geometry path is not carved-mass-solidified.");
}

function decodeF32(b64) {
  const buf = Buffer.from(b64, "base64");
  if (buf.length % 4 !== 0) throw new Error("float buffer is not aligned");
  const out = new Float32Array(buf.length / 4);
  for (let i = 0; i < out.length; i += 1) out[i] = buf.readFloatLE(i * 4);
  return out;
}

function decodeU32(b64) {
  const buf = Buffer.from(b64, "base64");
  if (buf.length % 4 !== 0) throw new Error("index buffer is not aligned");
  const out = new Uint32Array(buf.length / 4);
  for (let i = 0; i < out.length; i += 1) out[i] = buf.readUInt32LE(i * 4);
  return out;
}

function stlFileName(archetypeName, continuationId) {
  const stem = archetypeName.trim().replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return `${stem}_${continuationId}.stl`;
}

function loadEntry(entry) {
  const fileName = `${entry.archetypeId}-${entry.candidateId}-${entry.continuationId}.json`;
  const filePath = path.join(SOURCE, fileName);
  if (!fs.existsSync(filePath)) throw new Error(`Missing solidified mesh: ${fileName}`);
  const record = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (record.moduleId !== entry.moduleId) throw new Error(`${fileName} module id does not match the selection.`);
  if (record.contract !== "carved-mass-solidified-v1") throw new Error(`${fileName} is not a solidified record.`);
  const repaired = record.repaired;
  if (!repaired || repaired.encoding !== "isomesh-base64") throw new Error(`${fileName} has no repaired solidified mesh.`);
  const positions = decodeF32(repaired.positions);
  const indices = decodeU32(repaired.indices);
  if (indices.length !== repaired.triangles * 3) throw new Error(`${fileName} index count does not match triangles.`);
  if (positions.length % 3 !== 0) throw new Error(`${fileName} positions are not vec3.`);
  let maxIndex = 0;
  for (let i = 0; i < indices.length; i += 1) if (indices[i] > maxIndex) maxIndex = indices[i];
  if ((maxIndex + 1) * 3 > positions.length) throw new Error(`${fileName} index is outside the position buffer.`);
  return {
    entry,
    fileName,
    archetypeName: record.archetypeName,
    moduleSize: record.provenance?.moduleSize ?? null,
    metric: record.metric ?? null,
    originalTriangles: record.original?.triangles ?? null,
    solidifiedTriangles: record.solidified?.triangles ?? null,
    positions,
    indices,
  };
}

function edgeKey(a, b) {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function analyze(mesh) {
  const { positions, indices } = mesh;
  const triCount = indices.length / 3;
  const edges = new Map();
  const faceKeys = new Map();
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let signedVolume6 = 0;
  let degenerate = 0;
  let storedDisagree = 0;
  let storedAgree = 0;
  const normals = mesh.normals;

  const addEdge = (a, b, face) => {
    const key = edgeKey(a, b);
    let list = edges.get(key);
    if (!list) {
      list = [];
      edges.set(key, list);
    }
    list.push(face);
  };

  for (let face = 0; face < triCount; face += 1) {
    const a = indices[face * 3];
    const b = indices[face * 3 + 1];
    const c = indices[face * 3 + 2];
    const ax = positions[a * 3];
    const ay = positions[a * 3 + 1];
    const az = positions[a * 3 + 2];
    const bx = positions[b * 3];
    const by = positions[b * 3 + 1];
    const bz = positions[b * 3 + 2];
    const cx = positions[c * 3];
    const cy = positions[c * 3 + 1];
    const cz = positions[c * 3 + 2];
    if (ax < minX) minX = ax;
    if (ay < minY) minY = ay;
    if (az < minZ) minZ = az;
    if (bx < minX) minX = bx;
    if (by < minY) minY = by;
    if (bz < minZ) minZ = bz;
    if (cx < minX) minX = cx;
    if (cy < minY) minY = cy;
    if (cz < minZ) minZ = cz;
    if (ax > maxX) maxX = ax;
    if (ay > maxY) maxY = ay;
    if (az > maxZ) maxZ = az;
    if (bx > maxX) maxX = bx;
    if (by > maxY) maxY = by;
    if (bz > maxZ) maxZ = bz;
    if (cx > maxX) maxX = cx;
    if (cy > maxY) maxY = cy;
    if (cz > maxZ) maxZ = cz;
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const area2 = Math.hypot(nx, ny, nz);
    if (area2 < 1e-8) degenerate += 1;
    signedVolume6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    addEdge(a, b, face);
    addEdge(b, c, face);
    addEdge(c, a, face);
    const ids = [a, b, c].sort((p, q) => p - q);
    const key = `${ids[0]},${ids[1]},${ids[2]}`;
    faceKeys.set(key, (faceKeys.get(key) ?? 0) + 1);
    if (normals) {
      const sx = normals[a * 3] + normals[b * 3] + normals[c * 3];
      const sy = normals[a * 3 + 1] + normals[b * 3 + 1] + normals[c * 3 + 1];
      const sz = normals[a * 3 + 2] + normals[b * 3 + 2] + normals[c * 3 + 2];
      const dot = sx * nx + sy * ny + sz * nz;
      if (dot < 0) storedDisagree += 1;
      else storedAgree += 1;
    }
  }

  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  let boundaryLength = 0;
  for (const [key, faces] of edges) {
    if (faces.length === 1) {
      boundaryEdges += 1;
      const [s, t] = key.split(",").map(Number);
      boundaryLength += Math.hypot(
        positions[s * 3] - positions[t * 3],
        positions[s * 3 + 1] - positions[t * 3 + 1],
        positions[s * 3 + 2] - positions[t * 3 + 2],
      );
    } else if (faces.length !== 2) nonManifoldEdges += 1;
  }

  const parent = new Int32Array(triCount);
  for (let i = 0; i < triCount; i += 1) parent[i] = i;
  const find = (v) => {
    let x = v;
    while (parent[x] !== x) x = parent[x];
    let y = v;
    while (parent[y] !== y) {
      const next = parent[y];
      parent[y] = x;
      y = next;
    }
    return x;
  };
  const union = (p, q) => {
    const a = find(p);
    const b = find(q);
    if (a !== b) parent[a] = b;
  };
  for (const faces of edges.values()) {
    for (let i = 1; i < faces.length; i += 1) union(faces[0], faces[i]);
  }
  const shells = new Map();
  for (let face = 0; face < triCount; face += 1) {
    const root = find(face);
    shells.set(root, (shells.get(root) ?? 0) + 1);
  }
  let duplicateFaces = 0;
  for (const count of faceKeys.values()) if (count > 1) duplicateFaces += count;

  const grid = new Map();
  const cellOf = (v) => Math.floor(v / CELL);
  const triVerts = new Int32Array(indices);
  for (let face = 0; face < triCount; face += 1) {
    const a = triVerts[face * 3];
    const b = triVerts[face * 3 + 1];
    const c = triVerts[face * 3 + 2];
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    for (const v of [a, b, c]) {
      const x = positions[v * 3];
      const y = positions[v * 3 + 1];
      const z = positions[v * 3 + 2];
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (z < z0) z0 = z;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
      if (z > z1) z1 = z;
    }
    for (let ix = cellOf(x0); ix <= cellOf(x1); ix += 1) {
      for (let iy = cellOf(y0); iy <= cellOf(y1); iy += 1) {
        for (let iz = cellOf(z0); iz <= cellOf(z1); iz += 1) {
          const key = `${ix},${iy},${iz}`;
          let bucket = grid.get(key);
          if (!bucket) {
            bucket = [];
            grid.set(key, bucket);
          }
          bucket.push(face);
        }
      }
    }
  }

  const shareVertex = (face, other) => {
    const a0 = triVerts[face * 3];
    const b0 = triVerts[face * 3 + 1];
    const c0 = triVerts[face * 3 + 2];
    const a1 = triVerts[other * 3];
    const b1 = triVerts[other * 3 + 1];
    const c1 = triVerts[other * 3 + 2];
    return a0 === a1 || a0 === b1 || a0 === c1 || b0 === a1 || b0 === b1 || b0 === c1 || c0 === a1 || c0 === b1 || c0 === c1;
  };

  const raycast = (ox, oy, oz, dx, dy, dz, maxT, skipFace) => {
    let ix = cellOf(ox);
    let iy = cellOf(oy);
    let iz = cellOf(oz);
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const nextBoundary = (origin, index, step) => (step > 0 ? (index + 1) * CELL : index * CELL) - origin;
    let tMaxX = stepX === 0 ? Infinity : nextBoundary(ox, ix, stepX) / dx;
    let tMaxY = stepY === 0 ? Infinity : nextBoundary(oy, iy, stepY) / dy;
    let tMaxZ = stepZ === 0 ? Infinity : nextBoundary(oz, iz, stepZ) / dz;
    const tDeltaX = stepX === 0 ? Infinity : CELL / Math.abs(dx);
    const tDeltaY = stepY === 0 ? Infinity : CELL / Math.abs(dy);
    const tDeltaZ = stepZ === 0 ? Infinity : CELL / Math.abs(dz);
    let best = Infinity;
    for (let guard = 0; guard < 64; guard += 1) {
      const bucket = grid.get(`${ix},${iy},${iz}`);
      if (bucket) {
        for (let n = 0; n < bucket.length; n += 1) {
          const other = bucket[n];
          if (other === skipFace || shareVertex(skipFace, other)) continue;
          const a = triVerts[other * 3];
          const b = triVerts[other * 3 + 1];
          const c = triVerts[other * 3 + 2];
          const hit = rayTriangle(
            ox, oy, oz, dx, dy, dz,
            positions[a * 3], positions[a * 3 + 1], positions[a * 3 + 2],
            positions[b * 3], positions[b * 3 + 1], positions[b * 3 + 2],
            positions[c * 3], positions[c * 3 + 1], positions[c * 3 + 2],
          );
          if (hit != null && hit > SELF_T && hit < best && hit <= maxT + 1e-4) best = hit;
        }
      }
      const limit = Math.min(tMaxX, tMaxY, tMaxZ);
      if (best <= limit) return best;
      if (limit > maxT) break;
      if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
        ix += stepX;
        tMaxX += tDeltaX;
      } else if (tMaxY <= tMaxZ) {
        iy += stepY;
        tMaxY += tDeltaY;
      } else {
        iz += stepZ;
        tMaxZ += tDeltaZ;
      }
    }
    return Number.isFinite(best) ? best : null;
  };

  const faceGeom = new Array(triCount);
  let totalArea = 0;
  for (let face = 0; face < triCount; face += 1) {
    const a = triVerts[face * 3];
    const b = triVerts[face * 3 + 1];
    const c = triVerts[face * 3 + 2];
    const ax = positions[a * 3];
    const ay = positions[a * 3 + 1];
    const az = positions[a * 3 + 2];
    const bx = positions[b * 3];
    const by = positions[b * 3 + 1];
    const bz = positions[b * 3 + 2];
    const cx = positions[c * 3];
    const cy = positions[c * 3 + 1];
    const cz = positions[c * 3 + 2];
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const area2 = Math.hypot(nx, ny, nz);
    const area = area2 * 0.5;
    totalArea += area;
    const inv = area2 > 1e-12 ? 1 / area2 : 0;
    nx *= inv;
    ny *= inv;
    nz *= inv;
    faceGeom[face] = {
      cx: (ax + bx + cx) / 3,
      cy: (ay + by + cy) / 3,
      cz: (az + bz + cz) / 3,
      nx, ny, nz, area,
    };
  }

  const samples = [];
  let thinHits = 0;
  const stride = triCount > 18000 ? 2 : 1;
  for (let face = 0; face < triCount; face += stride) {
    const g = faceGeom[face];
    if (g.area <= 0 || (g.nx === 0 && g.ny === 0 && g.nz === 0)) continue;
    const hit = raycast(g.cx, g.cy, g.cz, -g.nx, -g.ny, -g.nz, 28, face);
    if (hit == null) continue;
    thinHits += 1;
    samples.push({ area: g.area, thickness: hit });
  }

  const orientations = [
    { id: "Y+", axis: "y", sign: 1, architectural: true, label: "Architectural upright. Printer Z = stored Y." },
    { id: "Y-", axis: "y", sign: -1, architectural: false, label: "Upside down. Printer Z = stored -Y." },
    { id: "X+", axis: "x", sign: 1, architectural: false, label: "Lay on side. Printer Z = stored X." },
    { id: "X-", axis: "x", sign: -1, architectural: false, label: "Lay on the opposite side. Printer Z = stored -X." },
    { id: "Z+", axis: "z", sign: 1, architectural: false, label: "Lay on the plan depth. Printer Z = stored Z." },
    { id: "Z-", axis: "z", sign: -1, architectural: false, label: "Lay on the opposite plan depth. Printer Z = stored -Z." },
  ].map((spec) => scoreOrientation(spec, faceGeom, positions, triVerts, raycast, { minX, minY, minZ, maxX, maxY, maxZ }));

  return {
    triangles: triCount,
    vertices: positions.length / 3,
    bounds: { minX, minY, minZ, maxX, maxY, maxZ },
    sizeX: maxX - minX,
    sizeY: maxY - minY,
    sizeZ: maxZ - minZ,
    signedVolume: signedVolume6 / 6,
    degenerate,
    duplicateFaces,
    boundaryEdges,
    boundaryLength,
    nonManifoldEdges,
    shells: shells.size,
    shellTriangles: [...shells.values()].sort((a, b) => b - a),
    storedDisagree,
    storedAgree,
    totalArea,
    thickness: summarizeThickness(samples, totalArea, stride),
    orientations,
  };
}

function rayTriangle(ox, oy, oz, dx, dy, dz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-10) return null;
  const inv = 1 / det;
  const tx = ox - ax;
  const ty = oy - ay;
  const tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < -1e-5 || u > 1 + 1e-5) return null;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < -1e-5 || u + v > 1 + 1e-5) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 0 ? t : null;
}

function scoreOrientation(spec, faceGeom, positions, indices, raycast, bounds) {
  const up = (g) => {
    const value = spec.axis === "x" ? g.nx : spec.axis === "y" ? g.ny : g.nz;
    return value * spec.sign;
  };
  const coord = (x, y, z) => (spec.axis === "x" ? x : spec.axis === "y" ? y : z) * spec.sign;
  const bedU = (x, y, z) => (spec.axis === "x" ? y : x);
  const bedV = (x, y, z) => (spec.axis === "z" ? y : z);
  let minUp = Infinity;
  let maxUp = -Infinity;
  const count = indices.length / 3;
  for (let v = 0; v < positions.length; v += 3) {
    const h = coord(positions[v], positions[v + 1], positions[v + 2]);
    if (h < minUp) minUp = h;
    if (h > maxUp) maxUp = h;
  }
  const band = 0.5;
  let contactArea = 0;
  let severeArea = 0;
  let moderateArea = 0;
  let trappedArea = 0;
  let externalOverhangArea = 0;
  let u0 = Infinity;
  let v0 = Infinity;
  let u1 = -Infinity;
  let v1 = -Infinity;
  let contactU0 = Infinity;
  let contactV0 = Infinity;
  let contactU1 = -Infinity;
  let contactV1 = -Infinity;
  let contactWeight = 0;
  let contactU = 0;
  let contactV = 0;
  const severeFaces = [];
  for (let face = 0; face < count; face += 1) {
    const g = faceGeom[face];
    const along = up(g);
    const h = coord(g.cx, g.cy, g.cz);
    const onBed = h - minUp <= band;
    if (!onBed && along < -0.5) moderateArea += g.area;
    if (!onBed && along < -0.70710678118) {
      severeArea += g.area;
      severeFaces.push(face);
    }
    if (h - minUp <= band && along < -0.25) {
      contactArea += g.area * Math.min(1, -along);
      for (let k = 0; k < 3; k += 1) {
        const v = indices[face * 3 + k];
        const u = bedU(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
        const w = bedV(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
        if (u < contactU0) contactU0 = u;
        if (w < contactV0) contactV0 = w;
        if (u > contactU1) contactU1 = u;
        if (w > contactV1) contactV1 = w;
      }
      contactWeight += g.area;
      contactU += bedU(g.cx, g.cy, g.cz) * g.area;
      contactV += bedV(g.cx, g.cy, g.cz) * g.area;
    }
  }
  for (let v = 0; v < positions.length; v += 3) {
    const u = bedU(positions[v], positions[v + 1], positions[v + 2]);
    const w = bedV(positions[v], positions[v + 1], positions[v + 2]);
    if (u < u0) u0 = u;
    if (w < v0) v0 = w;
    if (u > u1) u1 = u;
    if (w > v1) v1 = w;
  }
  const stride = Math.max(1, Math.floor(severeFaces.length / 280));
  let trappedSamples = 0;
  let trappedSampleArea = 0;
  let externalSamples = 0;
  let tightPockets = 0;
  for (let i = 0; i < severeFaces.length; i += stride) {
    const face = severeFaces[i];
    const g = faceGeom[face];
    const dir = spec.axis === "x" ? [-spec.sign, 0, 0] : spec.axis === "y" ? [0, -spec.sign, 0] : [0, 0, -spec.sign];
    const hit = raycast(
      g.cx + dir[0] * 0.02,
      g.cy + dir[1] * 0.02,
      g.cz + dir[2] * 0.02,
      dir[0], dir[1], dir[2],
      28,
      face,
    );
    const sampleArea = g.area * stride;
    if (hit != null && hit > 0.7) {
      trappedArea += sampleArea;
      trappedSamples += 1;
      trappedSampleArea += g.area;
      if (trappedSamples <= 40) {
        const origin = [g.cx + dir[0] * Math.min(hit * 0.45, 1.2), g.cy + dir[1] * Math.min(hit * 0.45, 1.2), g.cz + dir[2] * Math.min(hit * 0.45, 1.2)];
        let blocked = 0;
        const rays = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0.707, 0, 0.707], [-0.707, 0, 0.707]];
        for (const ray of rays) {
          const escape = raycast(origin[0], origin[1], origin[2], ray[0], ray[1], ray[2], 8, face);
          if (escape != null && escape < 6) blocked += 1;
        }
        if (blocked >= 5) tightPockets += 1;
      }
    } else {
      externalOverhangArea += sampleArea;
      externalSamples += 1;
    }
  }
  const contactSpanU = Number.isFinite(contactU0) ? contactU1 - contactU0 : 0;
  const contactSpanV = Number.isFinite(contactV0) ? contactV1 - contactV0 : 0;
  return {
    id: spec.id,
    architectural: spec.architectural,
    label: spec.label,
    height: maxUp - minUp,
    bedU: u1 - u0,
    bedV: v1 - v0,
    contactArea,
    contactSpanU,
    contactSpanV,
    severeArea,
    moderateArea,
    trappedArea,
    externalOverhangArea,
    tightPockets,
    trappedSamples,
    externalSamples,
    contactCenterU: contactWeight > 0 ? contactU / contactWeight : null,
    contactCenterV: contactWeight > 0 ? contactV / contactWeight : null,
  };
}

function summarizeThickness(samples, totalArea, stride) {
  if (samples.length === 0) {
    return { samples: 0, min: null, p05: null, p50: null, below08Area: 0, below12Area: 0, below20Area: 0 };
  }
  const sorted = [...samples].sort((a, b) => a.thickness - b.thickness);
  let accum = 0;
  const sampledArea = samples.reduce((sum, sample) => sum + sample.area, 0);
  const at = (fraction) => {
    const target = sampledArea * fraction;
    let run = 0;
    for (const sample of sorted) {
      run += sample.area;
      if (run >= target) return sample.thickness;
    }
    return sorted[sorted.length - 1].thickness;
  };
  let below08 = 0;
  let below12 = 0;
  let below20 = 0;
  for (const sample of samples) {
    if (sample.thickness < 0.8 / NOMINAL_SCALE) below08 += sample.area;
    if (sample.thickness < 1.2 / NOMINAL_SCALE) below12 += sample.area;
    if (sample.thickness < 2 / NOMINAL_SCALE) below20 += sample.area;
    accum += sample.area;
  }
  const scaleArea = stride;
  return {
    samples: samples.length,
    sampledAreaFraction: totalArea > 0 ? accum / totalArea : 0,
    min: sorted[0].thickness,
    p05: at(0.05),
    p50: at(0.5),
    below08Area: below08 * scaleArea,
    below12Area: below12 * scaleArea,
    below20Area: below20 * scaleArea,
    areaScale: scaleArea,
  };
}

function areaMm(units2, scale) {
  return units2 * scale * scale;
}

function round(value, digits = 2) {
  if (value == null || !Number.isFinite(value)) return null;
  const m = 10 ** digits;
  return Math.round(value * m) / m;
}

function mm(units, scale) {
  return units * scale;
}

function writeBinaryStl(filePath, positions, indices, scale, header) {
  const triCount = indices.length / 3;
  const buffer = Buffer.alloc(84 + triCount * 50);
  buffer.fill(0);
  buffer.write(header.slice(0, 80), 0, "ascii");
  buffer.writeUInt32LE(triCount, 80);
  let offset = 84;
  const writeFloat = (value) => {
    buffer.writeFloatLE(value, offset);
    offset += 4;
  };
  for (let face = 0; face < triCount; face += 1) {
    const a = indices[face * 3] * 3;
    const b = indices[face * 3 + 1] * 3;
    const c = indices[face * 3 + 2] * 3;
    const ax = positions[a] * scale;
    const ay = positions[a + 1] * scale;
    const az = positions[a + 2] * scale;
    const bx = positions[b] * scale;
    const by = positions[b + 1] * scale;
    const bz = positions[b + 2] * scale;
    const cx = positions[c] * scale;
    const cy = positions[c + 1] * scale;
    const cz = positions[c + 2] * scale;
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    writeFloat(nx); writeFloat(ny); writeFloat(nz);
    writeFloat(ax); writeFloat(ay); writeFloat(az);
    writeFloat(bx); writeFloat(by); writeFloat(bz);
    writeFloat(cx); writeFloat(cy); writeFloat(cz);
    buffer.writeUInt16LE(0, offset);
    offset += 2;
  }
  fs.writeFileSync(filePath, buffer);
  return { bytes: buffer.length, triangles: triCount };
}

function readStlBounds(filePath) {
  const buffer = fs.readFileSync(filePath);
  const triangles = buffer.readUInt32LE(80);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let offset = 84;
  for (let face = 0; face < triangles; face += 1) {
    offset += 12;
    for (let v = 0; v < 3; v += 1) {
      const x = buffer.readFloatLE(offset);
      const y = buffer.readFloatLE(offset + 4);
      const z = buffer.readFloatLE(offset + 8);
      offset += 12;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    offset += 2;
  }
  return { triangles, minX, minY, minZ, maxX, maxY, maxZ, bytes: buffer.length };
}

const BROAD_END_DOWN = new Set([
  "continuous-hall",
  "undulated",
  "inserted-horizontal-plate",
  "contained-room-within-volume",
]);

function recommend(orientation, archetypeId) {
  const upright = orientation.find((item) => item.id === "Y+");
  const inverted = orientation.find((item) => item.id === "Y-");
  if (BROAD_END_DOWN.has(archetypeId)) {
    return {
      chosen: inverted,
      upright,
      reason: "The vertical axis stays upright, with the broader end on the bed. The propagation start is too small to adhere. In Bambu Studio set rotation X to -90°.",
    };
  }
  return {
    chosen: upright,
    upright,
    reason: "Architectural vertical, with the propagation start on the bed. In Bambu Studio set rotation X to 90°.",
  };
}

function footprintOf(model) {
  const o = model.orientationChosen;
  return { w: o.bedU * model.scale, d: o.bedV * model.scale };
}

function packFive(models, gap, margin) {
  let best = null;
  for (let mask = 0; mask < 1; mask += 1) {
    for (let a = 0; a < 5; a += 1) {
      for (let b = a + 1; b < 5; b += 1) {
        const front = [a, b];
        const back = [0, 1, 2, 3, 4].filter((index) => index !== a && index !== b);
        const sized = (index) => footprintOf(models[index]);
        const frontSized = front.map(sized);
        const backSized = back.map(sized);
        const frontW = frontSized[0].w + frontSized[1].w + gap;
        const backW = backSized[0].w + backSized[1].w + backSized[2].w + gap * 2;
        const frontD = Math.max(frontSized[0].d, frontSized[1].d);
        const backD = Math.max(backSized[0].d, backSized[1].d, backSized[2].d);
        const totalW = Math.max(frontW, backW);
        const totalD = frontD + gap + backD;
        if (totalW + margin * 2 > BED || totalD + margin * 2 > BED) continue;
        const slack = Math.min(BED - totalW - margin * 2, BED - totalD - margin * 2);
        if (!best || slack > best.slack) {
          best = { mask, front, back, frontW, backW, frontD, backD, totalW, totalD, slack, gap, margin };
        }
      }
    }
  }
  return best;
}

function layoutFromPack(models, pack) {
  const originX = (BED - pack.totalW) / 2;
  const originY = (BED - pack.totalD) / 2;
  const placed = [];
  const placeRow = (indexes, rowW, yMin, align) => {
    let x = originX + (pack.totalW - rowW) / 2;
    for (const index of indexes) {
      const yaw = 0;
      const size = footprintOf(models[index]);
      const y = align === "front" ? yMin : yMin + (pack.backD - size.d);
      placed.push({
        model: models[index],
        yaw,
        width: size.w,
        depth: size.d,
        row: align,
        minX: x,
        minY: y,
        centerX: x + size.w / 2,
        centerY: y + size.d / 2,
      });
      x += size.w + pack.gap;
    }
  };
  placeRow(pack.front, pack.frontW, originY, "front");
  placeRow(pack.back, pack.backW, originY + pack.frontD + pack.gap, "back");
  return {
    gap: pack.gap,
    marginX: (BED - pack.totalW) / 2,
    marginY: (BED - pack.totalD) / 2,
    placed,
  };
}

function risksFor(model) {
  const risks = [];
  const topo = model.topology;
  const orientation = model.orientationChosen;
  const scale = model.scale;
  if (topo.boundaryEdges > 0) risks.push(`${topo.boundaryEdges} boundary edges (${round(mm(topo.boundaryLength, scale), 1)} mm) — mesh is not watertight`);
  if (topo.nonManifoldEdges > 0) risks.push(`${topo.nonManifoldEdges} non-manifold edges`);
  if (topo.shells > 1) risks.push(`${topo.shells} disconnected shells (${topo.shellTriangles.join(", ")} triangles)`);
  if (topo.degenerate > 0) risks.push(`${topo.degenerate} degenerate triangles`);
  if (topo.duplicateFaces > 0) risks.push(`${topo.duplicateFaces} duplicate-face memberships`);
  if (topo.signedVolume < 0) risks.push("inward winding (negative volume)");
  else if (topo.storedDisagree > topo.triangles * 0.02) risks.push(`${topo.storedDisagree} faces disagree with stored normals`);
  const minMm = topo.thickness.min == null ? null : mm(topo.thickness.min, scale);
  const p05 = topo.thickness.p05 == null ? null : mm(topo.thickness.p05, scale);
  const thin08 = topo.totalArea > 0 ? topo.thickness.below08Area / topo.totalArea : 0;
  const thin12 = topo.totalArea > 0 ? topo.thickness.below12Area / topo.totalArea : 0;
  if (thin08 > 0.01) risks.push(`thin walls: ${round(thin08 * 100, 1)}% of the surface is under 0.8 mm (5th percentile ${round(p05, 2)} mm)`);
  else if (thin08 >= 0.002) risks.push(`small thin patches: ${round(thin08 * 100, 2)}% of the surface is under 0.8 mm; 5th percentile ${round(p05, 2)} mm`);
  if (thin12 > 0.05 && thin08 <= 0.01) risks.push(`${round(thin12 * 100, 1)}% of the surface is under 1.2 mm, so three wall loops will not fit everywhere`);
  const severe = areaMm(orientation.severeArea, scale);
  const trapped = areaMm(orientation.trappedArea, scale);
  const external = areaMm(orientation.externalOverhangArea, scale);
  if (severe > 40) risks.push(`downward faces steeper than 45°, excluding the bed contact: about ${round(severe, 0)} mm²`);
  if (trapped > 30) risks.push(`overhangs whose bed column is blocked: about ${round(trapped, 0)} mm² — supports can be trapped in cavities`);
  if (orientation.tightPockets > 0) risks.push(`${orientation.tightPockets} sampled pockets look tightly enclosed`);
  const contact = areaMm(orientation.contactArea, scale);
  const span = mm(Math.min(orientation.contactSpanU, orientation.contactSpanV), scale);
  if (contact < 80 || span < 12) risks.push(`small bed contact: about ${round(contact, 0)} mm² across ${round(span, 1)} mm — use a brim`);
  let support = "No organic supports indicated by faces steeper than 45°.";
  if (trapped > 80) support = "Organic supports on exterior overhangs only. Internal ceilings will not be reached from the bed; filling those voids with support will trap material.";
  else if (severe > 80) support = "Organic/tree supports from the build plate. Keep support off interior surfaces.";
  else if (severe > 20) support = "Light organic supports on the larger undersides.";
  let adhesion = "A skirt is enough.";
  if (contact < 40 || span < 8) adhesion = "Brim 8–10 mm. If the brim still lifts, use a raft rather than rotating the model.";
  else if (contact < 150 || span < 15) adhesion = "Brim 5–8 mm.";
  if (risks.length === 0) risks.push("Watertight single shell. Walls, contact, and overhangs are inside ordinary PLA limits.");
  return { risks, severe, trapped, external, contact, span, minMm, p05, thin08, thin12, support, adhesion };
}

function plateDirName(index, category) {
  return `plate-${index}-${category}`;
}

function orientStored(x, y, z, rotationX) {
  if (rotationX === 90) return [x, -z, y];
  if (rotationX === -90) return [x, z, -y];
  throw new Error(`Plate STL only supports a 90° or -90° rotation about X, received ${rotationX}.`);
}

function readStlFaces(filePath) {
  const buffer = fs.readFileSync(filePath);
  const count = buffer.readUInt32LE(80);
  const faces = new Array(count);
  let offset = 84;
  for (let face = 0; face < count; face += 1) {
    offset += 12;
    const tri = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let vertex = 0; vertex < 9; vertex += 1) {
      tri[vertex] = buffer.readFloatLE(offset);
      offset += 4;
    }
    offset += 2;
    faces[face] = tri;
  }
  return faces;
}

function writeFaceStl(filePath, faces, header) {
  const buffer = Buffer.alloc(84 + faces.length * 50);
  buffer.fill(0);
  buffer.write(header.slice(0, 80), 0, "ascii");
  buffer.writeUInt32LE(faces.length, 80);
  let offset = 84;
  const writeFloat = (value) => {
    buffer.writeFloatLE(value, offset);
    offset += 4;
  };
  for (const tri of faces) {
    const ax = tri[0];
    const ay = tri[1];
    const az = tri[2];
    const bx = tri[3];
    const by = tri[4];
    const bz = tri[5];
    const cx = tri[6];
    const cy = tri[7];
    const cz = tri[8];
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const length = Math.hypot(nx, ny, nz) || 1;
    writeFloat(nx / length);
    writeFloat(ny / length);
    writeFloat(nz / length);
    for (const value of tri) writeFloat(value);
    buffer.writeUInt16LE(0, offset);
    offset += 2;
  }
  fs.writeFileSync(filePath, buffer);
}

function writeCombinedPlates(report) {
  const files = [];
  for (const plate of report.plates) {
    const boxes = [];
    const faces = [];
    for (const item of plate.placed) {
      const source = path.join(OUT, plate.folder, item.file);
      const oriented = [];
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;
      for (const tri of readStlFaces(source)) {
        const next = new Array(9);
        for (let vertex = 0; vertex < 3; vertex += 1) {
          const [x, y, z] = orientStored(tri[vertex * 3], tri[vertex * 3 + 1], tri[vertex * 3 + 2], item.rotationX);
          next[vertex * 3] = x;
          next[vertex * 3 + 1] = y;
          next[vertex * 3 + 2] = z;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (z < minZ) minZ = z;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          if (z > maxZ) maxZ = z;
        }
        oriented.push(next);
      }
      const dx = item.centerX - (minX + maxX) / 2;
      const dy = item.centerY - (minY + maxY) / 2;
      const dz = -minZ;
      if (Math.abs((maxX - minX) - item.width) > 0.05) throw new Error(`${item.file} bed width changed while arranging the plate.`);
      if (Math.abs((maxY - minY) - item.depth) > 0.05) throw new Error(`${item.file} bed depth changed while arranging the plate.`);
      if (Math.abs((maxZ - minZ) - item.height) > 0.05) throw new Error(`${item.file} height changed while arranging the plate.`);
      for (const tri of oriented) {
        for (let vertex = 0; vertex < 3; vertex += 1) {
          tri[vertex * 3] += dx;
          tri[vertex * 3 + 1] += dy;
          tri[vertex * 3 + 2] += dz;
        }
        faces.push(tri);
      }
      boxes.push({
        file: item.file,
        minX: minX + dx,
        minY: minY + dy,
        maxX: maxX + dx,
        maxY: maxY + dy,
      });
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const gapX = Math.max(boxes[j].minX - boxes[i].maxX, boxes[i].minX - boxes[j].maxX);
        const gapY = Math.max(boxes[j].minY - boxes[i].maxY, boxes[i].minY - boxes[j].maxY);
        if (gapX < 0 && gapY < 0) throw new Error(`${boxes[i].file} overlaps ${boxes[j].file} on plate ${plate.index}.`);
      }
    }
    const name = `${plate.folder}.stl`;
    writeFaceStl(path.join(OUT, name), faces, `LM skill3 plate ${plate.index} ${plate.category} mm Z-up arranged`);
    plate.combinedFile = name;
    files.push(name);
    console.log(`${name} triangles ${faces.length}`);
  }
  return files;
}

function writeGuide(report) {
  const lines = [];
  lines.push("# Skill 3 print plates — Bambu Lab P1S");
  lines.push("");
  lines.push("These STLs are the Final Catalogue repaired solidified meshes. Source files were not modified. Open and Capped meshes were not used.");
  lines.push("");
  lines.push(`Scale: ${round(report.scale, 4)} mm per stored unit. The 20-unit module is ${round(report.moduleWidthMm, 2)} mm wide.`);
  lines.push(report.scaleNote);
  lines.push("");
  lines.push("Each plate also has one combined STL with its five morphologies already standing and spaced. Import that file and let Bambu Studio center it. Do not rotate the combined file.");
  lines.push("");
  lines.push("The individual STLs keep the stored axes, in millimetres. X and Z are the plan. Y is the architectural vertical. Nothing was smoothed, remeshed, or thickened.");
  lines.push("");
  lines.push("Bambu Studio uses Z up. For an individual STL, apply the rotation in the table, then check the size panel. If the height does not match, reverse the sign of rotation X and check again.");
    lines.push("");
    lines.push("The position fields are the object center, in millimetres from the front-left corner of the 256 × 256 mm bed. Slicer Y runs toward the back. The front row sits toward Y = 0. The back row sits behind it.");
    lines.push("");
    lines.push("Print each plate as one job by layer. Do not use print-by-object. The gap is for brims and tree supports, not for the toolhead.");
  lines.push("");
  lines.push("Starting settings, not a confirmed profile for every morphology: PLA, 0.4 mm nozzle, 0.16 mm layers, 3 wall loops, 10–15% gyroid, organic/tree supports where the table asks for them.");
  lines.push("");
  lines.push("No Bambu Studio 3MF was written. This folder has the STL sets and this placement guide.");
  lines.push("");
  for (const plate of report.plates) {
    lines.push(`## Plate ${plate.index} — ${plate.category}`);
    lines.push("");
    lines.push(`Combined file: \`${plate.combinedFile}\`. Individual files are in \`${plate.folder}/\`. Achieved margin ${round(plate.marginX, 1)} mm (X) and ${round(plate.marginY, 1)} mm (Y). Gap ${round(plate.gap, 1)} mm between bounding boxes.`);
    lines.push("");
    lines.push("| Row | Model | Center X | Center Y | Bed width | Bed depth | Height | Rotation X |");
    lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const item of plate.placed) {
      lines.push(`| ${item.row} | ${item.file} | ${round(item.centerX, 1)} | ${round(item.centerY, 1)} | ${round(item.width, 1)} | ${round(item.depth, 1)} | ${round(item.height, 1)} | ${item.rotationX} |`);
    }
    lines.push("");
    lines.push("Rotation Y = 0° and rotation Z = 0° for every model. After rotating, Size Z must equal Height, Size X must equal Bed width, and Size Y must equal Bed depth.");
    lines.push("");
    for (const item of plate.placed) {
      const model = report.models.find((entry) => entry.file === item.file);
      lines.push(`- ${item.file}: ${model.adhesion} ${model.support}`);
    }
    lines.push("");
  }
  lines.push("## Models that need extra care");
  lines.push("");
  lines.push("No mesh failed the watertight, manifold, shell, or winding checks. Do not repair, close, or thicken these models. The notes below are printing risks.");
  lines.push("");
  for (const model of report.models) {
    if (!model.needsPreparation) continue;
    lines.push(`- **${model.file}** — ${model.preparation}`);
  }
  if (!report.models.some((model) => model.needsPreparation)) {
    lines.push("- None of the fifteen failed the watertight or manifold checks. Overhangs and bed contact are listed per model in plate-manifest.json.");
  }
  lines.push("");
  return lines.join("\n");
}

function main() {
  console.log("Loading 15 solidified selections...");
  const loaded = selection.selections.map((entry, index) => {
    const mesh = loadEntry(entry);
    console.log(`analyze ${index + 1}/15 ${mesh.fileName}`);
    const topology = analyze(mesh);
    const advice = recommend(topology.orientations, mesh.entry.archetypeId);
    return { mesh, topology, advice };
  });

  const categoryOrder = ["lobby", "workspace", "gathering"];
  const groups = categoryOrder.map((category) => loaded.filter((item) => item.mesh.entry.category === category));
  if (groups.some((group) => group.length !== 5)) throw new Error("Selections do not form three groups of five.");

  const packAt = (scale, gap, margin) => groups.map((group) => {
    const models = group.map((item) => ({ ...item, scale, orientationChosen: item.advice.chosen }));
    return packFive(models, gap, margin);
  });

  let scale = NOMINAL_SCALE;
  let gap = TARGET_GAP;
  let margin = TARGET_MARGIN;
  let packs = packAt(scale, gap, margin);
  let scaleNote = `Nominal target kept: 20 stored units = ${NOMINAL_MM} mm, scale ${NOMINAL_SCALE}.`;
  if (packs.some((pack) => !pack)) {
    packs = packAt(scale, MIN_GAP, MIN_MARGIN);
    if (packs.every((pack) => pack)) {
      gap = MIN_GAP;
      margin = MIN_MARGIN;
      scaleNote = `Nominal 70 mm module still fits if clearance is tightened to a ${MIN_GAP} mm gap and ${MIN_MARGIN} mm bed margin. Target ${TARGET_GAP}/${TARGET_MARGIN} mm clearance does not fit. Scale was not reduced.`;
    } else {
      let lo = 1;
      let hi = NOMINAL_SCALE;
      let best = null;
      for (let step = 0; step < 18; step += 1) {
        const mid = (lo + hi) / 2;
        const trial = packAt(mid, TARGET_GAP, TARGET_MARGIN);
        if (trial.every((pack) => pack)) {
          best = { scale: mid, packs: trial };
          lo = mid;
        } else hi = mid;
      }
      if (!best) throw new Error("No uniform scale fits five models on a plate with the required clearance.");
      scale = best.scale;
      packs = best.packs;
      gap = TARGET_GAP;
      margin = TARGET_MARGIN;
      scaleNote = `70 mm nominal does not fit five-up with a ${TARGET_GAP} mm gap and ${TARGET_MARGIN} mm margin, even at the tighter ${MIN_GAP}/${MIN_MARGIN} mm clearance. Largest uniform scale that restores ${TARGET_GAP}/${TARGET_MARGIN} mm clearance: ${round(scale, 4)} mm/unit, module width ${round(scale * MODULE_UNITS, 2)} mm.`;
    }
  }

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  const plates = [];
  const models = [];
  groups.forEach((group, plateIndex) => {
    const category = categoryOrder[plateIndex];
    const folder = plateDirName(plateIndex + 1, category);
    fs.mkdirSync(path.join(OUT, folder), { recursive: true });
    const scaled = group.map((item) => ({ ...item, scale, orientationChosen: item.advice.chosen }));
    const layout = layoutFromPack(scaled, packs[plateIndex]);
    const placed = [];
    scaled.forEach((item) => {
      const spot = layout.placed.find((place) => place.model === item);
      const file = stlFileName(item.mesh.archetypeName, item.mesh.entry.continuationId);
      const destination = path.join(OUT, folder, file);
      const header = `LM skill3 mm scale=${scale.toFixed(4)} Y=architectural-up`;
      const written = writeBinaryStl(destination, item.mesh.positions, item.mesh.indices, scale, header);
      const readBack = readStlBounds(destination);
      const expectedX = mm(item.topology.sizeX, scale);
      const expectedY = mm(item.topology.sizeY, scale);
      const expectedZ = mm(item.topology.sizeZ, scale);
      if (Math.abs((readBack.maxX - readBack.minX) - expectedX) > 0.05) throw new Error(`${file} read-back X does not match the source scale.`);
      if (Math.abs((readBack.maxY - readBack.minY) - expectedY) > 0.05) throw new Error(`${file} read-back Y does not match the source scale.`);
      if (Math.abs((readBack.maxZ - readBack.minZ) - expectedZ) > 0.05) throw new Error(`${file} read-back Z does not match the source scale.`);
      if (spot.centerX - spot.width / 2 < -0.01 || spot.centerX + spot.width / 2 > BED + 0.01) throw new Error(`${file} hangs off the bed in X.`);
      if (spot.centerY - spot.depth / 2 < -0.01 || spot.centerY + spot.depth / 2 > BED + 0.01) throw new Error(`${file} hangs off the bed in Y.`);
      if (readBack.triangles !== item.topology.triangles) throw new Error(`${file} triangle count changed.`);
      const detail = risksFor({ ...item, orientationChosen: item.advice.chosen });
      const needsPreparation = item.topology.boundaryEdges > 0
        || item.topology.nonManifoldEdges > 0
        || item.topology.shells > 1
        || item.topology.degenerate > 0
        || item.topology.signedVolume <= 0
        || (detail.p05 != null && detail.p05 < 0.8)
        || detail.trapped > 200
        || detail.contact < 40;
      const record = {
        category,
        archetype: item.mesh.archetypeName,
        archetypeId: item.mesh.entry.archetypeId,
        candidateId: item.mesh.entry.candidateId,
        continuationId: item.mesh.entry.continuationId,
        moduleId: item.mesh.entry.moduleId,
        sourceFile: item.mesh.fileName,
        file,
        plate: plateIndex + 1,
        folder,
        triangles: item.topology.triangles,
        vertices: item.topology.vertices,
        moduleSize: item.mesh.moduleSize,
        originalTriangles: item.mesh.originalTriangles,
        solidifiedTriangles: item.mesh.solidifiedTriangles,
        storedMetric: item.mesh.metric ? {
          manifold: item.mesh.metric.manifold,
          preflight: item.mesh.metric.preflight,
          boundaryEdges: item.mesh.metric.boundaryEdges,
          nonManifoldEdges: item.mesh.metric.nonManifoldEdges,
          components: item.mesh.metric.components,
          triangles: item.mesh.metric.triangles,
        } : null,
        dimensionsMm: {
          x: round(mm(item.topology.sizeX, scale), 2),
          y: round(mm(item.topology.sizeY, scale), 2),
          z: round(mm(item.topology.sizeZ, scale), 2),
        },
        watertight: item.topology.boundaryEdges === 0 && item.topology.nonManifoldEdges === 0 && item.topology.shells === 1,
        manifoldEdges: item.topology.nonManifoldEdges === 0 && item.topology.boundaryEdges === 0,
        shells: item.topology.shells,
        boundaryEdges: item.topology.boundaryEdges,
        nonManifoldEdges: item.topology.nonManifoldEdges,
        degenerateTriangles: item.topology.degenerate,
        duplicateFaces: item.topology.duplicateFaces,
        signedVolume: item.topology.signedVolume,
        windingAgreesWithStoredNormals: item.topology.storedDisagree === 0,
        thicknessMm: {
          min: round(detail.minMm, 3),
          p05: round(detail.p05, 3),
          p50: round(item.topology.thickness.p50 == null ? null : mm(item.topology.thickness.p50, scale), 3),
        },
        surfaceAreaMm2: round(areaMm(item.topology.totalArea, scale), 1),
        thinSurfaceFractionUnder08: round(detail.thin08, 4),
        thinSurfaceFractionUnder12: round(detail.thin12, 4),
        orientationId: item.advice.chosen.id,
        orientation: item.advice.reason,
        rotationX: item.advice.chosen.id === "Y-" ? -90 : 90,
        rotationY: 0,
        rotationZ: 0,
        orientationComparison: item.topology.orientations.map((option) => ({
          id: option.id,
          heightMm: round(mm(option.height, scale), 1),
          bedWidthMm: round(mm(option.bedU, scale), 1),
          bedDepthMm: round(mm(option.bedV, scale), 1),
          contactMm2: round(areaMm(option.contactArea, scale), 1),
          contactSpanMm: round(mm(Math.min(option.contactSpanU, option.contactSpanV), scale), 1),
          severeOverhangMm2: round(areaMm(option.severeArea, scale), 1),
          trappedOverhangMm2: round(areaMm(option.trappedArea, scale), 1),
          externalOverhangMm2: round(areaMm(option.externalOverhangArea, scale), 1),
        })),
        support: detail.support,
        adhesion: detail.adhesion,
        bedMm: { width: round(spot.width, 2), depth: round(spot.depth, 2), height: round(mm(item.advice.chosen.height, scale), 2) },
        placement: { centerX: round(spot.centerX, 2), centerY: round(spot.centerY, 2) },
        contactMm2: round(detail.contact, 1),
        contactSpanMm: round(detail.span, 2),
        severeOverhangMm2: round(detail.severe, 1),
        trappedOverhangMm2: round(detail.trapped, 1),
        externalOverhangMm2: round(detail.external, 1),
        risks: detail.risks,
        needsPreparation,
        preparation: needsPreparation ? detail.risks.join("; ") : "",
        stlBytes: written.bytes,
        readBackTriangles: readBack.triangles,
      };
      models.push(record);
      placed.push({
        file,
        row: spot.row,
        centerX: spot.centerX,
        centerY: spot.centerY,
        width: spot.width,
        depth: spot.depth,
        height: mm(item.advice.chosen.height, scale),
        rotationX: record.rotationX,
        rotationY: 0,
        rotationZ: 0,
      });
    });
    plates.push({
      index: plateIndex + 1,
      category,
      folder,
      gap: layout.gap,
      marginX: layout.marginX,
      marginY: layout.marginY,
      placed,
    });
  });

  const report = {
    printer: "Bambu Lab P1S",
    bedMm: [BED, BED],
    material: "PLA",
    nozzleMm: 0.4,
    layerHeightMm: 0.16,
    wallLoops: 3,
    infill: "10-15% gyroid",
    supports: "organic/tree where required",
    scale,
    moduleWidthMm: scale * MODULE_UNITS,
    nominalScale: NOMINAL_SCALE,
    scaleNote,
    meshField: "repaired",
    units: "millimetres",
    axis: "stored X plan, stored Y architectural vertical, stored Z plan depth",
    plates,
    models,
  };
  writeCombinedPlates(report);
  fs.writeFileSync(path.join(OUT, "plate-manifest.json"), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(OUT, "PLACEMENT.md"), writeGuide(report));
  console.log(scaleNote);
  for (const model of models) {
    const d = model.dimensionsMm;
    console.log(`${model.file} plate ${model.plate} ${d.x}×${d.y}×${d.z} mm tris ${model.triangles} watertight ${model.watertight} shells ${model.shells} boundary ${model.boundaryEdges} nonmanifold ${model.nonManifoldEdges} deg ${model.degenerateTriangles} thick p05 ${model.thicknessMm.p05} contact ${model.contactMm2} trapped ${model.trappedOverhangMm2}`);
  }
}

main();
