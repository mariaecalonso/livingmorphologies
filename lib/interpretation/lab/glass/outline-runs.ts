import { lengthOf, resample, type PlanPoint } from "./outline";

export type TaggedPoint = PlanPoint & { tag: "wall" | "glass" };

export type OutlineRun = {
  points: PlanPoint[];
  lengthFt: number;
  closed: boolean;
  start: PlanPoint;
  end: PlanPoint;
  touchStart: PlanPoint;
  touchEnd: PlanPoint;
};

const OVERLAP_FT = 0.3;

function dist(a: PlanPoint, b: PlanPoint) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

function walk(points: TaggedPoint[], from: number, dir: 1 | -1, distance: number): PlanPoint {
  const n = points.length;
  let remain = distance;
  let index = from;
  let cursor = points[from];
  for (let guard = 0; guard < n; guard += 1) {
    const next = (index + dir + n) % n;
    const target = points[next];
    const span = dist(cursor, target);
    if (span >= remain) {
      const t = span > 1e-8 ? remain / span : 0;
      return { x: cursor.x + (target.x - cursor.x) * t, z: cursor.z + (target.z - cursor.z) * t };
    }
    remain -= span;
    cursor = target;
    index = next;
  }
  return cursor;
}

function vertices(points: TaggedPoint[], i0: number, count: number) {
  const chain: PlanPoint[] = [];
  for (let step = 0; step <= count; step += 1) {
    const point = points[(i0 + step) % points.length];
    const prev = chain[chain.length - 1];
    if (prev && dist(prev, point) < 1e-4) continue;
    chain.push({ x: point.x, z: point.z });
  }
  return chain;
}

/** Glass runs from a closed plan outline. Each point's tag is the segment that leaves it. */
export function glassRunsFromOutline(loops: TaggedPoint[][], spacingFt = 1, overlapFt = OVERLAP_FT): OutlineRun[] {
  const runs: OutlineRun[] = [];
  for (const loop of loops) {
    if (loop.length < 3) continue;
    const n = loop.length;
    const glass = loop.map((point) => point.tag === "glass");
    if (glass.every(Boolean)) {
      const points = resample(loop.map((point) => ({ x: point.x, z: point.z })), true, spacingFt);
      const lengthFt = lengthOf(points, true);
      const start = points[0];
      runs.push({ points, lengthFt, closed: true, start, end: start, touchStart: start, touchEnd: start });
      continue;
    }
    const origin = glass.findIndex((item) => !item);
    if (origin < 0) continue;
    let cursor = 0;
    while (cursor < n) {
      if (glass[(origin + cursor) % n]) {
        let length = 0;
        while (length < n - cursor && glass[(origin + cursor + length) % n]) length += 1;
        const i0 = (origin + cursor) % n;
        const endIndex = (i0 + length) % n;
        const chain = vertices(loop, i0, length);
        const lengthFt = lengthOf(chain, false);
        if (chain.length >= 2 && lengthFt > 0.05) {
          const touchStart = walk(loop, i0, -1, overlapFt);
          const touchEnd = walk(loop, endIndex, 1, overlapFt);
          const extended = [touchStart, ...chain, touchEnd].filter((point, index, all) => index === 0 || dist(point, all[index - 1]) > 1e-4);
          const points = resample(extended, false, spacingFt);
          runs.push({
            points,
            lengthFt,
            closed: false,
            start: chain[0],
            end: chain[chain.length - 1],
            touchStart,
            touchEnd,
          });
        }
        cursor += length;
        continue;
      }
      cursor += 1;
    }
  }
  return runs;
}

export function selfCheckOutlineRuns() {
  const loop: TaggedPoint[] = [
    { x: 0, z: 0, tag: "wall" },
    { x: 5, z: 0, tag: "glass" },
    { x: 12, z: 0, tag: "wall" },
    { x: 12, z: 4, tag: "wall" },
    { x: 0, z: 4, tag: "wall" },
  ];
  const runs = glassRunsFromOutline([loop], 1, 0.3);
  const run = runs[0];
  const startOk = run && Math.abs(run.touchStart.x - 4.7) < 1e-3 && Math.abs(run.touchStart.z) < 1e-3;
  const endOk = run && Math.abs(run.touchEnd.x - 12) < 1e-3 && Math.abs(run.touchEnd.z - 0.3) < 1e-3;
  const lengthOk = run && Math.abs(run.lengthFt - 7) < 1e-3;
  if (runs.length !== 1 || !startOk || !endOk || !lengthOk || run.closed) {
    throw new Error("Outline glass run self-check failed.");
  }
}
