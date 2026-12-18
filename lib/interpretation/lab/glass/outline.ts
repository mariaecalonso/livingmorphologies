import type { Mesh } from "./mesh";

export type PlanPoint = { x: number; z: number };

export type OutlineLoop = {
  points: PlanPoint[];
  closed: boolean;
  lengthFt: number;
};

const TOP_BAND_FT = 0.05;

function xzArea(ax: number, az: number, bx: number, bz: number, cx: number, cz: number) {
  return (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
}

function dist(a: PlanPoint, b: PlanPoint) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

/** Boundary of the floor's top faces, the plan outline the glass stands on. */
export function floorOutline(mesh: Mesh, floorTopY: number): OutlineLoop[] {
  const p = mesh.positions;
  const ix = mesh.indices;
  const count = p.length / 3;
  const edges = new Map<number, { n: number; a: number; b: number }>();
  const add = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? a * count + b : b * count + a;
    const found = edges.get(key);
    if (found) found.n += 1;
    else edges.set(key, { n: 1, a, b });
  };
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const ay = p[a * 3 + 1], by = p[b * 3 + 1], cy = p[c * 3 + 1];
    if (Math.abs(ay - floorTopY) > TOP_BAND_FT || Math.abs(by - floorTopY) > TOP_BAND_FT || Math.abs(cy - floorTopY) > TOP_BAND_FT) continue;
    const area = xzArea(p[a * 3], p[a * 3 + 2], p[b * 3], p[b * 3 + 2], p[c * 3], p[c * 3 + 2]);
    if (Math.abs(area) < 1e-8) continue;
    if (area > 0) {
      add(a, b); add(b, c); add(c, a);
    } else {
      add(a, c); add(c, b); add(b, a);
    }
  }
  const next = new Map<number, number[]>();
  for (const edge of edges.values()) {
    if (edge.n !== 1) continue;
    const list = next.get(edge.a);
    if (list) list.push(edge.b);
    else next.set(edge.a, [edge.b]);
  }
  const used = new Set<number>();
  const edgeKey = (a: number, b: number) => a * count + b;
  const loops: OutlineLoop[] = [];
  for (const start of next.keys()) {
    const first = (next.get(start) ?? []).find((to) => !used.has(edgeKey(start, to)));
    if (first === undefined) continue;
    const index: number[] = [start];
    let cur = start;
    let to = first;
    let closed = false;
    for (let guard = 0; guard < count + 2; guard += 1) {
      used.add(edgeKey(cur, to));
      if (to === start) {
        closed = true;
        break;
      }
      index.push(to);
      const options = next.get(to) ?? [];
      const follow = options.find((cand) => !used.has(edgeKey(to, cand)));
      if (follow === undefined) break;
      cur = to;
      to = follow;
    }
    if (index.length < 3) continue;
    const raw: PlanPoint[] = [];
    for (const vertex of index) raw.push({ x: p[vertex * 3], z: p[vertex * 3 + 2] });
    const points = dedupe(raw);
    if (points.length < 3) continue;
    loops.push({ points, closed, lengthFt: lengthOf(points, closed) });
  }
  loops.sort((a, b) => b.lengthFt - a.lengthFt);
  return loops;
}

function dedupe(points: PlanPoint[]) {
  const out: PlanPoint[] = [];
  for (const point of points) {
    const prev = out[out.length - 1];
    if (prev && dist(prev, point) < 1e-4) continue;
    out.push(point);
  }
  if (out.length > 2 && dist(out[0], out[out.length - 1]) < 1e-4) out.pop();
  return out;
}

export function lengthOf(points: PlanPoint[], closed: boolean) {
  let total = 0;
  const span = closed ? points.length : points.length - 1;
  for (let i = 0; i < span; i += 1) total += dist(points[i], points[(i + 1) % points.length]);
  return total;
}

/** Even samples about `spacing` feet apart. A closed loop stays closed. */
export function resample(points: PlanPoint[], closed: boolean, spacing: number): PlanPoint[] {
  const span = closed ? points.length : Math.max(0, points.length - 1);
  const seg: number[] = [];
  let total = 0;
  for (let i = 0; i < span; i += 1) {
    const len = dist(points[i], points[(i + 1) % points.length]);
    seg.push(len);
    total += len;
  }
  if (total < spacing * 0.5 || seg.length === 0) return points.slice();
  const steps = Math.max(closed ? 3 : 2, Math.round(total / spacing));
  const step = total / steps;
  const out: PlanPoint[] = [];
  let acc = 0;
  let index = 0;
  for (let s = 0; s < (closed ? steps : steps + 1); s += 1) {
    const target = Math.min(total, s * step);
    while (index < seg.length - 1 && acc + seg[index] < target - 1e-8) {
      acc += seg[index];
      index += 1;
    }
    const len = seg[index] || 1;
    const t = Math.max(0, Math.min(1, (target - acc) / len));
    const a = points[index];
    const b = points[(index + 1) % points.length];
    out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    if (!closed && target >= total - 1e-8) break;
  }
  return out;
}

/** Pull high-frequency zig-zags out of the outline without leaving it. */
export function smoothLoop(points: PlanPoint[], passes: number, maxDrift: number, closed: boolean): PlanPoint[] {
  const origin = points.map((point) => ({ x: point.x, z: point.z }));
  let cur = origin.map((point) => ({ x: point.x, z: point.z }));
  const n = cur.length;
  if (n < 3) return cur;
  for (let pass = 0; pass < passes; pass += 1) {
    const next = cur.map((point, index) => {
      const prev = cur[(index - 1 + n) % n];
      const follow = cur[(index + 1) % n];
      if (!closed && (index === 0 || index === n - 1)) return { x: point.x, z: point.z };
      return {
        x: point.x * 0.5 + prev.x * 0.25 + follow.x * 0.25,
        z: point.z * 0.5 + prev.z * 0.25 + follow.z * 0.25,
      };
    });
    for (let index = 0; index < n; index += 1) {
      const dx = next[index].x - origin[index].x;
      const dz = next[index].z - origin[index].z;
      const moved = Math.hypot(dx, dz);
      if (moved > maxDrift) {
        const scale = maxDrift / moved;
        next[index] = { x: origin[index].x + dx * scale, z: origin[index].z + dz * scale };
      }
    }
    cur = next;
  }
  return cur;
}
