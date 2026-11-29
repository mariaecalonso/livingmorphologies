import { closeApproaches, countyLinks, mappedLinks, type PedestrianStudy, type WalkLink } from "@/lib/skill5/pedestrian";
import { pointInRing } from "@/lib/skill5/placement";
import { clipPath, inStudy, STUDY_LIMIT } from "./site-geometry";
import type { SiteBuilding, SiteRoad, XZ } from "@/lib/skill5/site-model";

export type WalkView = "movement" | "access";

type Side = "north" | "south" | "east" | "west";
type Rating = "Low" | "Moderate" | "High";

export type FlowLine = {
  rank: "primary" | "secondary";
  dashed: boolean;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  /** Set on an arrow head. The segment is the base, and this is the tip. */
  tipX?: number;
  tipZ?: number;
};

export type AccessMark = { x: number; z: number; rank: "primary" | "secondary" };

export type PedestrianIndicator = {
  id: "accessibility" | "activity" | "connectivity";
  label: string;
  score: number;
  rating: Rating;
};

export type PedestrianReading = {
  indicators: PedestrianIndicator[];
  takeaways: string[];
  flows: FlowLine[];
  access: AccessMark[];
};

const JOIN = 72;

function rating(score: number): Rating {
  if (score >= 0.66) return "High";
  if (score >= 0.33) return "Moderate";
  return "Low";
}

function highwayName(name: string) {
  return /causeway|expressway|ramp|i-395|i-95|macarthur/i.test(name);
}

type Box = { minX: number; maxX: number; minZ: number; maxZ: number; ring: readonly XZ[] };

function boxesOf(buildings: readonly SiteBuilding[]): Box[] {
  const boxes: Box[] = [];
  for (const building of buildings) {
    if (building.ring.length < 3) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of building.ring) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    if (maxX < STUDY_LIMIT.minX || minX > STUDY_LIMIT.maxX || maxZ < STUDY_LIMIT.minZ || minZ > STUDY_LIMIT.maxZ) continue;
    boxes.push({ minX, maxX, minZ, maxZ, ring: building.ring });
  }
  return boxes;
}

function blocked(x: number, z: number, parcel: readonly XZ[], water: readonly XZ[], buildings: readonly Box[]) {
  if (!inStudy(x, z)) return true;
  if (pointInRing(x, z, parcel)) return true;
  if (water.length >= 3 && pointInRing(x, z, water)) return true;
  for (const box of buildings) {
    if (x < box.minX || x > box.maxX || z < box.minZ || z > box.maxZ) continue;
    if (pointInRing(x, z, box.ring)) return true;
  }
  return false;
}

function clearSpan(a: XZ, b: XZ, parcel: readonly XZ[], water: readonly XZ[], buildings: readonly Box[]) {
  for (let step = 0; step <= 4; step += 1) {
    const t = step / 4;
    if (blocked(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, parcel, water, buildings)) return false;
  }
  return true;
}

function clearRuns(path: readonly XZ[], parcel: readonly XZ[], water: readonly XZ[], buildings: readonly Box[]) {
  const runs: XZ[][] = [];
  let run: XZ[] = [];
  const emit = () => {
    if (run.length >= 2) runs.push(run);
    run = [];
  };
  for (let index = 1; index < path.length; index += 1) {
    const from = path[index - 1];
    const to = path[index];
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 6 || !clearSpan(from, to, parcel, water, buildings)) {
      emit();
      continue;
    }
    if (run.length === 0) run.push(from);
    run.push(to);
  }
  emit();
  return runs;
}

function ringDistance(x: number, z: number, ring: readonly XZ[]) {
  let best = Number.POSITIVE_INFINITY;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const a = ring[index];
    const b = ring[index + 1];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const span = dx * dx + dz * dz;
    const t = span < 1e-8 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / span));
    best = Math.min(best, Math.hypot(x - (a[0] + dx * t), z - (a[1] + dz * t)));
  }
  return best;
}

function nearLine(point: XZ, path: readonly XZ[], limit: number) {
  for (let index = 1; index < path.length; index += 1) {
    if (ringDistance(point[0], point[1], [path[index - 1], path[index], path[index - 1]]) <= limit) return true;
  }
  return false;
}

function walkable(link: WalkLink) {
  if (link.name.toLowerCase().includes("baywalk")) return false;
  if (highwayName(link.name)) return false;
  return link.kind === "sidewalk" || link.kind === "crossing" || link.kind === "pedestrian" || link.kind === "path";
}

type Route = { name: string; points: XZ[]; primary: boolean };

function streetRoutes(roads: readonly SiteRoad[], parcel: readonly XZ[], water: readonly XZ[], buildings: readonly Box[], limit: typeof STUDY_LIMIT): Route[] {
  const routes: Route[] = [];
  for (const road of roads) {
    if (road.kind !== "local" || road.elevated || highwayName(road.name) || road.path.length < 2) continue;
    for (const path of clipPath(road.path, limit)) {
      for (const run of clearRuns(path, parcel, water, buildings)) {
        if (lengthOf(run) < 28) continue;
        routes.push({ name: road.name, points: run, primary: false });
      }
    }
  }
  return routes;
}

function towardParcel(points: readonly XZ[], centroid: XZ): XZ[] {
  const start = points[0];
  const end = points[points.length - 1];
  const startFeet = Math.hypot(start[0] - centroid[0], start[1] - centroid[1]);
  const endFeet = Math.hypot(end[0] - centroid[0], end[1] - centroid[1]);
  return endFeet <= startFeet ? points.slice() : points.slice().reverse();
}

function resample(points: readonly XZ[], step: number): XZ[] {
  if (points.length < 2) return points.slice();
  const out: XZ[] = [points[0]];
  let carry = 0;
  for (let index = 1; index < points.length; index += 1) {
    let ax = points[index - 1][0];
    let az = points[index - 1][1];
    const bx = points[index][0];
    const bz = points[index][1];
    let span = Math.hypot(bx - ax, bz - az);
    if (span < 0.5) continue;
    let remain = span;
    let dist = step - carry;
    while (dist <= remain) {
      const t = dist / span;
      const point: XZ = [ax + (bx - ax) * t, az + (bz - az) * t];
      out.push(point);
      ax = point[0];
      az = point[1];
      span = Math.hypot(bx - ax, bz - az);
      remain = span;
      dist = step;
      carry = 0;
    }
    carry += remain;
  }
  const end = points[points.length - 1];
  const last = out[out.length - 1];
  if (Math.hypot(end[0] - last[0], end[1] - last[1]) > 10) out.push(end);
  return out;
}

function smoothPath(points: readonly XZ[]): XZ[] {
  if (points.length < 3) return points.slice();
  const next: XZ[] = [points[0]];
  for (let index = 1; index < points.length - 1; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    const following = points[index + 1];
    next.push([
      current[0] * 0.5 + (previous[0] + following[0]) * 0.25,
      current[1] * 0.5 + (previous[1] + following[1]) * 0.25,
    ]);
  }
  next.push(points[points.length - 1]);
  return next;
}

function flowPath(points: readonly XZ[]): XZ[] {
  if (lengthOf(points) < 48) return points.slice();
  return smoothPath(resample(points, 32));
}

function nearestCourse(point: XZ, path: readonly XZ[]) {
  let feet = Number.POSITIVE_INFINITY;
  let dx = 1;
  let dz = 0;
  for (let index = 1; index < path.length; index += 1) {
    const from = path[index - 1];
    const to = path[index];
    const vx = to[0] - from[0];
    const vz = to[1] - from[1];
    const span = vx * vx + vz * vz;
    const t = span < 1e-8 ? 0 : Math.max(0, Math.min(1, ((point[0] - from[0]) * vx + (point[1] - from[1]) * vz) / span));
    const distance = Math.hypot(point[0] - (from[0] + vx * t), point[1] - (from[1] + vz * t));
    if (distance >= feet) continue;
    feet = distance;
    const length = Math.hypot(vx, vz) || 1;
    dx = vx / length;
    dz = vz / length;
  }
  return { feet, dx, dz };
}

function sameCorridor(left: readonly XZ[], right: readonly XZ[]) {
  if (left.length < 2 || right.length < 2) return false;
  const sample = lengthOf(left) <= lengthOf(right) ? left : right;
  const other = sample === left ? right : left;
  const sampleEnd = sample[sample.length - 1];
  const sampleStart = sample[0];
  const sampleSpan = Math.hypot(sampleEnd[0] - sampleStart[0], sampleEnd[1] - sampleStart[1]) || 1;
  const sx = (sampleEnd[0] - sampleStart[0]) / sampleSpan;
  const sz = (sampleEnd[1] - sampleStart[1]) / sampleSpan;
  let close = 0;
  let aligned = 0;
  let samples = 0;
  const step = Math.max(1, Math.floor(sample.length / 8));
  for (let index = 0; index < sample.length; index += step) {
    samples += 1;
    const near = nearestCourse(sample[index], other);
    if (near.feet > 96) continue;
    close += 1;
    if (Math.abs(sx * near.dx + sz * near.dz) > 0.7) aligned += 1;
  }
  return samples > 0 && close / samples >= 0.65 && aligned >= Math.max(1, close * 0.6);
}

function singleCorridors(routes: readonly Route[], centroid: XZ[]): Route[] {
  const used = new Set<number>();
  const kept: Route[] = [];
  for (let index = 0; index < routes.length; index += 1) {
    if (used.has(index) || routes[index].name === "approach" || routes[index].name === "intersection") continue;
    const group = [routes[index]];
    used.add(index);
    for (let other = index + 1; other < routes.length; other += 1) {
      if (used.has(other) || routes[other].name === "approach" || routes[other].name === "intersection") continue;
      if (!group.some((route) => sameCorridor(route.points, routes[other].points))) continue;
      group.push(routes[other]);
      used.add(other);
    }
    group.sort((left, right) => {
      const length = lengthOf(right.points) - lengthOf(left.points);
      if (Math.abs(length) > 48) return length;
      const leftMid = left.points[Math.floor(left.points.length / 2)];
      const rightMid = right.points[Math.floor(right.points.length / 2)];
      return Math.hypot(leftMid[0] - centroid[0], leftMid[1] - centroid[1]) - Math.hypot(rightMid[0] - centroid[0], rightMid[1] - centroid[1]);
    });
    kept.push(group[0]);
  }
  for (const route of routes) {
    if (route.name === "approach" || route.name === "intersection") kept.push(route);
  }
  return kept;
}

function emitRoute(points: readonly XZ[], rank: FlowLine["rank"], flows: FlowLine[]) {
  const dashed = rank === "secondary";
  const dash = 64;
  const gap = 22;
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    const dx = to[0] - from[0];
    const dz = to[1] - from[1];
    const span = Math.hypot(dx, dz);
    if (span < 4) continue;
    if (dashed) {
      let cursor = 0;
      while (cursor < span) {
        const end = Math.min(span, cursor + dash);
        if (end - cursor > 8) {
          const start = cursor / span;
          const stop = end / span;
          flows.push({
            rank,
            dashed: true,
            ax: from[0] + dx * start,
            az: from[1] + dz * start,
            bx: from[0] + dx * stop,
            bz: from[1] + dz * stop,
          });
        }
        cursor = end + gap;
      }
    } else {
      flows.push({ rank, dashed: false, ax: from[0], az: from[1], bx: to[0], bz: to[1] });
    }
  }
}

function bands(points: readonly XZ[], ring: readonly XZ[], near: number) {
  const parts: { points: XZ[]; primary: boolean }[] = [];
  if (points.length < 2) return parts;
  let current: XZ[] = [points[0]];
  let primary = ringDistance(points[0][0], points[0][1], ring) < near;
  const emit = () => {
    if (current.length >= 2) parts.push({ points: current, primary });
  };
  for (let index = 1; index < points.length; index += 1) {
    const close = ringDistance(points[index][0], points[index][1], ring) < near;
    if (close === primary) {
      current.push(points[index]);
      continue;
    }
    current.push(points[index]);
    emit();
    primary = close;
    current = [points[index]];
  }
  emit();
  return parts;
}

function lengthOf(points: readonly XZ[]) {
  let length = 0;
  for (let index = 1; index < points.length; index += 1) length += Math.hypot(points[index][0] - points[index - 1][0], points[index][1] - points[index - 1][1]);
  return length;
}

function circulation(ring: readonly XZ[], roads: readonly SiteRoad[], buildings: readonly SiteBuilding[], water: readonly XZ[], access: readonly AccessMark[]): FlowLine[] {
  const boxes = boxesOf(buildings);
  let cx = 0;
  let cz = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    cx += ring[index][0];
    cz += ring[index][1];
  }
  const limit = STUDY_LIMIT;
  const centroid: XZ = [cx / Math.max(1, ring.length - 1), cz / Math.max(1, ring.length - 1)];
  const localRoads = roads.filter((road) => road.kind === "local" && !road.elevated && !highwayName(road.name));
  const routes: Route[] = [];
  for (const link of [...countyLinks, ...mappedLinks]) {
    if (!walkable(link) || link.path.length < 2) continue;
    for (const path of clipPath(link.path, limit)) {
      for (const run of clearRuns(path, ring, water, boxes)) {
        if (link.kind === "crossing") {
          routes.push({ name: link.name, points: run, primary: false });
          continue;
        }
        let kept: XZ[] = [];
        const emit = () => {
          if (kept.length >= 2) routes.push({ name: link.name, points: kept, primary: false });
          kept = [];
        };
        for (const point of run) {
          const besideStreet = localRoads.some((road) => nearLine(point, road.path, 80));
          if (besideStreet) {
            emit();
            continue;
          }
          kept.push(point);
        }
        emit();
      }
    }
  }
  routes.push(...streetRoutes(roads, ring, water, boxes, limit));
  const corridors = singleCorridors(routes, centroid);
  const ends: { at: XZ; route: number }[] = [];
  corridors.forEach((route, index) => {
    ends.push({ at: route.points[0], route: index }, { at: route.points[route.points.length - 1], route: index });
  });
  const joined = new Set<string>();
  for (const end of ends) {
    let best: { at: XZ; feet: number } | null = null;
    for (const other of ends) {
      if (other.route === end.route) continue;
      const feet = Math.hypot(other.at[0] - end.at[0], other.at[1] - end.at[1]);
      if (feet < 8 || feet > JOIN) continue;
      if (!clearSpan(end.at, other.at, ring, water, boxes)) continue;
      if (!best || feet < best.feet) best = { at: other.at, feet };
    }
    if (!best) continue;
    const key = [end.at[0], end.at[1], best.at[0], best.at[1]].map((value) => Math.round(value)).sort().join(":");
    if (joined.has(key)) continue;
    joined.add(key);
    corridors.push({ name: "intersection", points: [end.at, best.at], primary: false });
  }
  for (const mark of access) {
    let best: { at: XZ; feet: number } | null = null;
    for (const route of corridors) {
      for (const point of route.points) {
        const feet = Math.hypot(point[0] - mark.x, point[1] - mark.z);
        if (feet > 140) continue;
        if (!clearSpan(point, [mark.x, mark.z], ring, water, boxes)) continue;
        if (!best || feet < best.feet) best = { at: point, feet };
      }
    }
    if (best) corridors.push({ name: "approach", points: [best.at, [mark.x, mark.z]], primary: true });
  }
  const flows: FlowLine[] = [];
  for (const route of corridors) {
    const frontage = /herald|15/i.test(route.name);
    const directed = towardParcel(route.points, centroid);
    const parts = route.primary || frontage ? [{ points: directed, primary: true }] : bands(directed, ring, 210);
    for (const part of parts) emitRoute(flowPath(part.points), part.primary ? "primary" : "secondary", flows);
  }
  return flows;
}

function causeway(name: string) {
  return /causeway|expressway|ramp/i.test(name);
}

function clusterAccess(ring: readonly XZ[]): AccessMark[] {
  const contacts = closeApproaches(ring, 15).filter((item) => (item.kind === "sidewalk" || item.kind === "path") && !causeway(item.name));
  const kept: AccessMark[] = [];
  for (const item of contacts) {
    if (kept.some((mark) => Math.hypot(mark.x - item.boundaryX, mark.z - item.boundaryZ) < 70)) continue;
    kept.push({ x: item.boundaryX, z: item.boundaryZ, rank: "primary" });
  }
  return kept;
}

function outsideOpen(x: number, z: number, water: readonly XZ[], buildings: readonly Box[]) {
  if (water.length >= 3 && pointInRing(x, z, water)) return false;
  for (const box of buildings) {
    if (x < box.minX || x > box.maxX || z < box.minZ || z > box.maxZ) continue;
    if (pointInRing(x, z, box.ring)) return false;
  }
  return true;
}

function nearestFeature(x: number, z: number, roads: readonly SiteRoad[]) {
  let walk = { feet: Number.POSITIVE_INFINITY, sidewalk: false, crossing: false };
  let highway = Number.POSITIVE_INFINITY;
  const consider = (path: readonly XZ[], sidewalk: boolean, crossing: boolean, blockedRoad: boolean) => {
    for (let index = 1; index < path.length; index += 1) {
      const feet = ringDistance(x, z, [path[index - 1], path[index], path[index - 1]]);
      if (blockedRoad) highway = Math.min(highway, feet);
      else if (feet < walk.feet) walk = { feet, sidewalk, crossing };
    }
  };
  for (const link of [...countyLinks, ...mappedLinks]) {
    if (link.name.toLowerCase().includes("baywalk") || link.path.length < 2) continue;
    const crossing = link.kind === "crossing";
    const sidewalk = link.kind === "sidewalk" || link.kind === "pedestrian" || link.kind === "path";
    if (!crossing && !sidewalk) continue;
    consider(link.path, sidewalk && !highwayName(link.name), crossing && !highwayName(link.name), highwayName(link.name));
  }
  for (const road of roads) {
    if (road.path.length < 2) continue;
    const blockedRoad = road.kind !== "local" || road.elevated || highwayName(road.name);
    consider(road.path, false, false, blockedRoad);
  }
  return { walk, highway };
}

/** Plausible entries where the perimeter meets a walkable street. Not a survey. */
function perimeterAccess(ring: readonly XZ[], roads: readonly SiteRoad[], buildings: readonly SiteBuilding[], water: readonly XZ[]): AccessMark[] {
  const boxes = boxesOf(buildings);
  let cx = 0;
  let cz = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    cx += ring[index][0];
    cz += ring[index][1];
  }
  cx /= Math.max(1, ring.length - 1);
  cz /= Math.max(1, ring.length - 1);
  const samples: { x: number; z: number; along: number; feet: number; direct: boolean }[] = [];
  let along = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const a = ring[index];
    const b = ring[index + 1];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 28) {
      along += length;
      continue;
    }
    const ux = (b[0] - a[0]) / length;
    const uz = (b[1] - a[1]) / length;
    const midX = (a[0] + b[0]) / 2;
    const midZ = (a[1] + b[1]) / 2;
    let ox = -uz;
    let oz = ux;
    if (ox * (midX - cx) + oz * (midZ - cz) < 0) {
      ox = -ox;
      oz = -oz;
    }
    const steps = Math.max(1, Math.round(length / 55));
    for (let step = 0; step <= steps; step += 1) {
      const t = step / steps;
      const x = a[0] + (b[0] - a[0]) * t;
      const z = a[1] + (b[1] - a[1]) * t;
      const distance = along + length * t;
      if (water.length >= 3) {
        const wet = [[ox, oz], [ux, uz], [-ux, -uz]].some(([dx, dz]) => pointInRing(x + dx * 34, z + dz * 34, water));
        if (wet) continue;
      }
      const { walk, highway } = nearestFeature(x, z, roads);
      if (walk.feet > 85 || highway + 8 < walk.feet) continue;
      if (walk.feet > 14 && !outsideOpen(x + ox * Math.min(walk.feet, 50), z + oz * Math.min(walk.feet, 50), water, boxes)) continue;
      samples.push({ x, z, along: distance, feet: walk.feet, direct: false });
    }
    along += length;
  }
  for (const sample of samples) sample.direct = sample.feet <= 4;
  samples.sort((left, right) => left.along - right.along);
  const clearOf = (sample: (typeof samples)[number], taken: typeof samples, gap: number) =>
    !taken.some((mark) => Math.hypot(mark.x - sample.x, mark.z - sample.z) < gap);
  const primary: typeof samples = [];
  for (const sample of samples.filter((item) => item.direct).sort((left, right) => left.feet - right.feet || left.along - right.along)) {
    if (clearOf(sample, primary, 72)) primary.push(sample);
  }
  primary.sort((left, right) => left.along - right.along);
  const secondary: typeof samples = [];
  for (const sample of samples) {
    if (primary.includes(sample)) continue;
    if (!clearOf(sample, primary, 56) || !clearOf(sample, secondary, 100)) continue;
    secondary.push(sample);
  }
  return [
    ...primary.map((mark) => ({ x: mark.x, z: mark.z, rank: "primary" as const })),
    ...secondary.map((mark) => ({ x: mark.x, z: mark.z, rank: "secondary" as const })),
  ];
}

function connectedSide(marks: readonly AccessMark[]): Side {
  const counts: Record<Side, number> = { north: 0, south: 0, east: 0, west: 0 };
  for (const mark of marks) {
    if (mark.z > 120) counts.north += 1;
    else if (mark.z < -400) counts.south += 1;
    else if (mark.x < 0) counts.west += 1;
    else counts.east += 1;
  }
  return (Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "north") as Side;
}

function sentence(kind: PedestrianIndicator["id"], level: Rating, side: Side) {
  if (kind === "accessibility") {
    if (level === "High") return "High accessibility from the adjacent streets.";
    if (level === "Moderate") return "Partial accessibility from the adjacent streets.";
    return "Limited accessibility from the adjacent streets.";
  }
  if (kind === "activity") {
    if (level === "High") return "High potential for pedestrian activity along the adjacent streets.";
    if (level === "Moderate") return "Moderate potential for pedestrian activity.";
    return "Low potential for pedestrian activity beside the larger roads.";
  }
  if (level === "High") return `Strong connectivity along the site's ${side} edge and the adjacent streets.`;
  if (level === "Moderate") return `Partial connectivity along the site's ${side} edge.`;
  return "Limited connectivity from the mapped sidewalks to the parcel.";
}

/** Qualitative reading of the stored streets and sidewalk contacts. Not a count. */
export function pedestrianReading(
  ring: readonly XZ[],
  study: PedestrianStudy,
  ground: { roads: readonly SiteRoad[]; buildings: readonly SiteBuilding[]; water: readonly XZ[] },
): PedestrianReading {
  const near = closeApproaches(ring, 40);
  const sidewalks = near.filter((item) => item.kind === "sidewalk" && !causeway(item.name));
  const highway = near.some((item) => causeway(item.name));
  const gaps = [...study.cityAccess, ...study.waterfrontAccess].map((item) => item.gapFeet);
  const nearest = Math.min(...sidewalks.map((item) => item.feet), ...(gaps.length > 0 ? gaps : [80]));
  const accessibility = Math.max(0, Math.min(1, 1 - nearest / 80));
  const activity = sidewalks.length > 0 && highway ? 0.5 : sidewalks.length > 0 ? 0.84 : highway ? 0.2 : 0.16;
  const connectivity = study.parcelComponentLinks >= 3 && nearest < 20 ? 0.86 : study.parcelComponentLinks >= 1 ? 0.5 : 0.16;
  const indicators: PedestrianIndicator[] = [
    { id: "accessibility", label: "Pedestrian accessibility", score: accessibility, rating: rating(accessibility) },
    { id: "activity", label: "Potential pedestrian activity", score: activity, rating: rating(activity) },
    { id: "connectivity", label: "Pedestrian connectivity", score: connectivity, rating: rating(connectivity) },
  ];
  const gates = clusterAccess(ring);
  const access = perimeterAccess(ring, ground.roads, ground.buildings, ground.water);
  const side = connectedSide(gates.length > 0 ? gates : access);
  const flows = circulation(ring, ground.roads, ground.buildings, ground.water, gates);
  return {
    indicators,
    takeaways: indicators.map((item) => sentence(item.id, item.rating, side)),
    flows,
    access,
  };
}
