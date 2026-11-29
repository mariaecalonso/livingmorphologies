import type { FaceFrame } from "@/lib/skill4/contract";
import { sectionLoops, type SectionLoop } from "./profile";
import { tracePlanRings } from "./slab";
import type { Contour, Membership, MorphElement } from "./types";

function area(points: { u: number; v: number }[]) {
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const next = points[(index + 1) % points.length];
    sum += points[index].u * next.v - next.u * points[index].v;
  }
  return Math.abs(sum) * 0.5;
}

function contains(loop: { u: number; v: number }[], u: number, v: number) {
  let inside = false;
  for (let index = 0, previous = loop.length - 1; index < loop.length; previous = index, index += 1) {
    const a = loop[previous];
    const b = loop[index];
    if ((a.v > v) === (b.v > v)) continue;
    if (u < a.u + ((b.u - a.u) * (v - a.v)) / (b.v - a.v)) inside = !inside;
  }
  return inside;
}

const loopsByElement = new Map<string, SectionLoop[]>();
let loopsKey = "";

function planeKey(frame: FaceFrame) {
  const n = (value: number) => value.toFixed(5);
  return [n(frame.origin.x), n(frame.origin.y), n(frame.origin.z), n(frame.normal.x), n(frame.normal.y), n(frame.normal.z), n(frame.u.x), n(frame.v.z)].join("|");
}

/** One plane of section loops. A new plane drops the previous cut. Repeating the same plane does not recut the meshes. */
function loopsOf(element: MorphElement, frame: FaceFrame): SectionLoop[] {
  const key = planeKey(frame);
  if (key !== loopsKey) {
    loopsKey = key;
    loopsByElement.clear();
  }
  const cached = loopsByElement.get(element.id);
  if (cached) return cached;
  const loops = planLoops(element, frame) ?? sectionLoops(element, frame);
  loopsByElement.set(element.id, loops);
  return loops;
}

/** Section loops keep full mesh resolution. Holes are the odd nesting depth inside one element. */
function planLoops(element: MorphElement, frame: FaceFrame): SectionLoop[] | null {
  const plan = element.plan;
  if (!plan || Math.abs(frame.normal.y) < 0.9) return null;
  const height = frame.origin.y;
  if (height < plan.y0 - 1e-4 || height > plan.y1 + 1e-4) return [];
  return tracePlanRings(plan.cells, plan.cellFt).map((ring) => ({
    closed: true,
    points: ring.map((point) => ({
      x: point.x,
      y: height,
      z: point.z,
      u: (point.x - frame.origin.x) * frame.u.x + (point.z - frame.origin.z) * frame.u.z,
      v: (point.x - frame.origin.x) * frame.v.x + (point.z - frame.origin.z) * frame.v.z,
    })),
  }));
}

export function contoursOf(element: MorphElement, frame: FaceFrame, membership: Membership): Contour[] {
  const loops = loopsOf(element, frame);
  const closed = loops.filter((loop) => loop.closed && loop.points.length >= 3);
  const areas = closed.map((loop) => area(loop.points));
  return loops.flatMap((loop) => {
    if (loop.points.length < 2) return [];
    const isClosed = loop.closed && loop.points.length >= 3;
    let depth = 0;
    if (isClosed) {
      let u = 0;
      let v = 0;
      for (const point of loop.points) {
        u += point.u;
        v += point.v;
      }
      u /= loop.points.length;
      v /= loop.points.length;
      const mine = area(loop.points);
      depth = closed.filter((other, index) => other !== loop && areas[index] > mine && contains(other.points, u, v)).length;
    }
    return [{
      elementId: element.id,
      sources: [element.id],
      role: membership.role,
      reason: membership.reason,
      closed: isClosed,
      hole: isClosed && depth % 2 === 1,
      points: loop.points.map((point) => ({ x: point.x, y: point.y, z: point.z, u: point.u, v: point.v })),
    }];
  });
}
