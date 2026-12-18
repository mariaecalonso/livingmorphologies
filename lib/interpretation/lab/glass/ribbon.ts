import { auditSolid, flipFaces, type Mesh, type SolidAudit } from "./mesh";
import type { PlanPoint } from "./outline";

export const GLASS_THICKNESS_FT = 0.25;
export const WALL_OVERLAP_FT = 0.5;
export const MIN_RUN_FT = 3;

export type Station = {
  x: number;
  z: number;
  yb: number;
  yt: number;
  nx: number;
  nz: number;
  miter: number;
  skinMiss: boolean;
};

export type GlassRun = {
  id: number;
  lengthFt: number;
  closed: boolean;
  stations: Station[];
  skinMisses: number;
  audit: SolidAudit;
  mesh: Mesh;
};

type Framed = { x: number; z: number; nx: number; nz: number; miter: number };

function dist(a: PlanPoint, b: PlanPoint) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

export function frameCenterline(points: PlanPoint[], closed: boolean): Framed[] {
  const n = points.length;
  return points.map((point, index) => {
    const prev = points[closed ? (index - 1 + n) % n : Math.max(0, index - 1)];
    const next = points[closed ? (index + 1) % n : Math.min(n - 1, index + 1)];
    const edge = (from: PlanPoint, to: PlanPoint) => {
      const dx = to.x - from.x;
      const dz = to.z - from.z;
      const len = Math.hypot(dx, dz);
      if (len < 1e-8) return { nx: 0, nz: 0 };
      return { nx: dz / len, nz: -dx / len };
    };
    let incoming = edge(prev, point);
    let outgoing = edge(point, next);
    if (!closed && index === 0) incoming = outgoing;
    if (!closed && index === n - 1) outgoing = incoming;
    let bx = incoming.nx + outgoing.nx;
    let bz = incoming.nz + outgoing.nz;
    const bl = Math.hypot(bx, bz);
    if (bl < 1e-8) return { x: point.x, z: point.z, nx: outgoing.nx, nz: outgoing.nz, miter: 1 };
    bx /= bl;
    bz /= bl;
    const dot = bx * outgoing.nx + bz * outgoing.nz;
    const miter = dot > 0.4 ? Math.min(2.5, 1 / dot) : 1;
    return { x: point.x, z: point.z, nx: bx, nz: bz, miter };
  });
}

function triNormal(positions: number[], a: number, b: number, c: number) {
  const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
  const bx = positions[b * 3] - ax, by = positions[b * 3 + 1] - ay, bz = positions[b * 3 + 2] - az;
  const cx = positions[c * 3] - ax, cy = positions[c * 3 + 1] - ay, cz = positions[c * 3 + 2] - az;
  return [by * cz - bz * cy, bz * cx - bx * cz, bx * cy - by * cx];
}

function emitQuad(positions: number[], indices: number[], a: number, b: number, c: number, d: number, want: (nx: number, ny: number, nz: number) => boolean) {
  const n1 = triNormal(positions, a, b, c);
  const n2 = triNormal(positions, a, c, d);
  const nx = n1[0] + n2[0], ny = n1[1] + n2[1], nz = n1[2] + n2[2];
  if (nx * nx + ny * ny + nz * nz < 1e-12) return;
  if (want(nx, ny, nz)) indices.push(a, b, c, a, c, d);
  else indices.push(a, c, b, a, d, c);
}

export function ribbonSolid(stations: Station[], closed: boolean): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const half = GLASS_THICKNESS_FT / 2;
  const add = (x: number, y: number, z: number) => {
    const index = positions.length / 3;
    positions.push(x, y, z);
    return index;
  };
  const corners = stations.map((station) => {
    const reach = half * station.miter;
    const ox = station.x + station.nx * reach;
    const oz = station.z + station.nz * reach;
    const ix = station.x - station.nx * reach;
    const iz = station.z - station.nz * reach;
    return {
      ob: add(ox, station.yb, oz),
      ot: add(ox, station.yt, oz),
      it: add(ix, station.yt, iz),
      ib: add(ix, station.yb, iz),
    };
  });
  const n = stations.length;
  const segments = closed ? n : n - 1;
  for (let i = 0; i < segments; i += 1) {
    const j = (i + 1) % n;
    const a = corners[i];
    const b = corners[j];
    const ox = stations[i].nx + stations[j].nx;
    const oz = stations[i].nz + stations[j].nz;
    emitQuad(positions, indices, a.ob, b.ob, b.ot, a.ot, (nx, _ny, nz) => nx * ox + nz * oz > 0);
    emitQuad(positions, indices, a.ib, a.it, b.it, b.ib, (nx, _ny, nz) => nx * ox + nz * oz < 0);
    emitQuad(positions, indices, a.ot, b.ot, b.it, a.it, (_nx, ny) => ny > 0);
    emitQuad(positions, indices, a.ob, a.ib, b.ib, b.ob, (_nx, ny) => ny < 0);
  }
  if (!closed && n >= 2) {
    const start = corners[0];
    const end = corners[n - 1];
    const tx0 = stations[1].x - stations[0].x;
    const tz0 = stations[1].z - stations[0].z;
    const tx1 = stations[n - 1].x - stations[n - 2].x;
    const tz1 = stations[n - 1].z - stations[n - 2].z;
    emitQuad(positions, indices, start.ob, start.ib, start.it, start.ot, (nx, _ny, nz) => nx * tx0 + nz * tz0 < 0);
    emitQuad(positions, indices, end.ob, end.ot, end.it, end.ib, (nx, _ny, nz) => nx * tx1 + nz * tz1 > 0);
  }
  const mesh: Mesh = { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  const audit = auditSolid(mesh.positions, mesh.indices);
  if (audit.closed && !audit.outward) flipFaces(mesh.indices);
  return mesh;
}

export function selfCheckRibbon() {
  const straight: Station[] = [];
  for (let i = 0; i <= 10; i += 1) straight.push({ x: i, z: 0, yb: 0, yt: 10, nx: 0, nz: -1, miter: 1, skinMiss: false });
  const box = ribbonSolid(straight, false);
  const boxAudit = auditSolid(box.positions, box.indices);
  if (!boxAudit.closed || !boxAudit.outward || Math.abs(boxAudit.signedVolume - 25) > 0.05) {
    throw new Error(`Straight glass ribbon failed (${boxAudit.openEdges} open, ${boxAudit.nonManifoldEdges} non-manifold, volume ${boxAudit.signedVolume}).`);
  }
  const cornerPts = frameCenterline([{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 4 }, { x: 8, z: 4 }], false);
  const corner = ribbonSolid(cornerPts.map((point) => ({ ...point, yb: 0, yt: 8, skinMiss: false })), false);
  const cornerAudit = auditSolid(corner.positions, corner.indices);
  if (!cornerAudit.closed || !cornerAudit.outward) {
    throw new Error(`Corner glass ribbon failed (${cornerAudit.openEdges} open, ${cornerAudit.nonManifoldEdges} non-manifold).`);
  }
}

export type Centerline = { points: PlanPoint[]; lengthFt: number; closed: boolean };

/** Glass runs along one outline. Neighbours merge. Runs under 3 ft are dropped. Ends overlap the wall by 0.5 ft. */
export function glassCenterlines(samples: PlanPoint[], solid: boolean[], closed: boolean): Centerline[] {
  const n = samples.length;
  if (n < 2) return [];
  const runs = closed ? closedRuns(solid) : openRuns(solid);
  const cum = new Float64Array(n);
  for (let i = 1; i < n; i += 1) cum[i] = cum[i - 1] + dist(samples[i - 1], samples[i]);
  const closing = closed ? dist(samples[n - 1], samples[0]) : 0;
  const total = cum[n - 1] + closing;
  const at = (distance: number): PlanPoint => {
    let d = distance;
    if (closed) {
      d = ((d % total) + total) % total;
    } else {
      d = Math.max(0, Math.min(total, d));
    }
    if (d >= cum[n - 1] - 1e-8) {
      const span = closing || 1;
      const t = closing > 1e-8 ? (d - cum[n - 1]) / span : 0;
      const a = samples[n - 1];
      const b = samples[0];
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
    }
    let index = 0;
    while (index < n - 2 && cum[index + 1] < d) index += 1;
    const span = cum[index + 1] - cum[index] || 1;
    const t = (d - cum[index]) / span;
    const a = samples[index];
    const b = samples[index + 1];
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  };
  const forward = (from: number, to: number) => (to > from ? cum[to] - cum[from] : cum[to] + total - cum[from]);
  const lines: Centerline[] = [];
  for (const run of runs) {
    if (run.full && closed) {
      if (total < MIN_RUN_FT) continue;
      lines.push({ points: samples.slice(), lengthFt: total, closed: true });
      continue;
    }
    const prev = (run.i0 - 1 + n) % n;
    const next = (run.i1 + 1) % n;
    const hasPrev = closed || run.i0 > 0;
    const hasNext = closed || run.i1 < n - 1;
    const d0 = cum[run.i0];
    const d1 = run.i1 >= run.i0 || !closed ? cum[run.i1] : cum[run.i1] + total;
    const segBefore = hasPrev ? forward(prev, run.i0) : 0;
    const segAfter = hasNext ? forward(run.i1, next) : 0;
    const dTrans0 = d0 - segBefore * 0.5;
    const dTrans1 = d1 + segAfter * 0.5;
    const lengthFt = dTrans1 - dTrans0;
    if (lengthFt < MIN_RUN_FT) continue;
    const dStart = dTrans0 - (hasPrev ? Math.min(WALL_OVERLAP_FT, segBefore * 0.5) : 0);
    const dEnd = dTrans1 + (hasNext ? Math.min(WALL_OVERLAP_FT, segAfter * 0.5) : 0);
    const span = dEnd - dStart;
    const steps = Math.max(1, Math.round(span));
    const points: PlanPoint[] = [];
    for (let s = 0; s <= steps; s += 1) points.push(at(dStart + (span * s) / steps));
    const cleaned = points.filter((point, index) => index === 0 || dist(point, points[index - 1]) > 0.05);
    if (cleaned.length < 2) continue;
    lines.push({ points: cleaned, lengthFt, closed: false });
  }
  return lines;
}

function openRuns(solid: boolean[]) {
  const runs: { i0: number; i1: number; full: boolean }[] = [];
  let index = 0;
  while (index < solid.length) {
    if (solid[index]) {
      index += 1;
      continue;
    }
    const i0 = index;
    while (index < solid.length && !solid[index]) index += 1;
    runs.push({ i0, i1: index - 1, full: false });
  }
  return runs;
}

function closedRuns(solid: boolean[]) {
  const n = solid.length;
  if (solid.every((item) => !item)) return [{ i0: 0, i1: n - 1, full: true }];
  const origin = solid.findIndex(Boolean);
  if (origin < 0) return [{ i0: 0, i1: n - 1, full: true }];
  const runs: { i0: number; i1: number; full: boolean }[] = [];
  let k = 0;
  while (k < n) {
    if (solid[(origin + k) % n]) {
      k += 1;
      continue;
    }
    let len = 0;
    while (len < n - k && !solid[(origin + k + len) % n]) len += 1;
    const i0 = (origin + k) % n;
    const i1 = (origin + k + len - 1) % n;
    runs.push({ i0, i1, full: false });
    k += len;
  }
  return runs;
}
