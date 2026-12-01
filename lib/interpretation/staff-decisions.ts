import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { programAreaRange } from "@/lib/skill4/program-area";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh } from "@/lib/skill5/placed-cluster";

export const STAFF_DECISIONS_CONTRACT = "interpretation-staff-decisions-v1" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "staff-decisions.json");
const ROOMS = path.join(process.cwd(), "data", "interpretation", "room-locations.json");
const PROGRAM = path.join(process.cwd(), "data", "skill5", "client-activities.json");
const SCOPE = path.join(process.cwd(), "data", "interpretation", "working-chunk.json");

const CLEARANCE = 8;
const SLAB = 0.7;
/** Approved void-to-solid keep-off. The cached void skin is not read. */
const SOLID_GAP = 2.5;
const SPACES = path.join(process.cwd(), "data", "interpretation", "spaces-draft.json");

type Point = { x: number; z: number };
type Rating = { id: string; value: number; weight: number };
type Operation = {
  id: string;
  kind: "entrance" | "route" | "roof" | "enclosure" | "preparation" | "conflict";
  name: string;
  parameters: Record<string, number | string>;
  evidence: string;
  justification: string;
  assumption: string;
};
type Part = { id: string; positions: string; indices: string; color: string };

export type StaffDecisions = {
  contract: typeof STAFF_DECISIONS_CONTRACT;
  status: "provisional" | "rejected";
  approved: false;
  assemblyId: string;
  roomId: "private-staff-lobby";
  operations: Operation[];
  parts: Part[];
  finding: string;
  message: string;
};

function unpack(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}

function inside(points: readonly Point[], x: number, z: number) {
  let hit = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const a = points[previous];
    const b = points[index];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) hit = !hit;
  }
  return hit;
}

function simplify(points: readonly Point[], tolerance = 4) {
  const kept: Point[] = [];
  for (const point of points) {
    const last = kept[kept.length - 1];
    if (!last || Math.hypot(point.x - last.x, point.z - last.z) >= tolerance) kept.push(point);
  }
  if (kept.length > 2 && Math.hypot(kept[0].x - kept[kept.length - 1].x, kept[0].z - kept[kept.length - 1].z) < tolerance) kept.pop();
  return kept;
}

function centroid(points: readonly Point[]) {
  let x = 0;
  let z = 0;
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % points.length];
    const cross = a.x * b.z - b.x * a.z;
    area += cross;
    x += (a.x + b.x) * cross;
    z += (a.z + b.z) * cross;
  }
  if (Math.abs(area) < 1e-6) {
    const average = points.reduce((sum, point) => ({ x: sum.x + point.x, z: sum.z + point.z }), { x: 0, z: 0 });
    return { x: average.x / points.length, z: average.z / points.length, ccw: true };
  }
  return { x: x / (3 * area), z: z / (3 * area), ccw: area > 0 };
}

function poseMesh(occupancyId: string) {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The staff decisions need the selected assembly A07.");
  const record = assembly.occupancy.find((item) => item.occupancyId === occupancyId);
  if (!record) throw new Error(`${occupancyId} is not on A07.`);
  const finalCluster = finalClusterMeshPath(record.programId, record.finishedClusterId);
  const finished = path.join(process.cwd(), "data", "skill4", "finished", record.programId, `${record.finishedClusterId.replaceAll(":", "__")}.json`);
  const file = existsSync(finalCluster) ? finalCluster : finished;
  const body = JSON.parse(readFileSync(file, "utf8")) as { mesh?: { positions?: string } };
  if (!body.mesh?.positions) throw new Error(`The mesh for ${occupancyId} is missing.`);
  return poseFinishedMesh(unpack(body.mesh.positions), record.transform);
}

function closestPair(from: Float32Array, to: Float32Array) {
  let best = Infinity;
  let a = { x: 0, y: 0, z: 0 };
  let b = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < from.length; i += 36) {
    const y = from[i + 1];
    if (y < 1 || y > 16) continue;
    for (let j = 0; j < to.length; j += 36) {
      const oy = to[j + 1];
      if (oy < 1 || oy > 16) continue;
      const distance = Math.hypot(from[i] - to[j], y - oy, from[i + 2] - to[j + 2]);
      if (distance < best) {
        best = distance;
        a = { x: from[i], y, z: from[i + 2] };
        b = { x: to[j], y: oy, z: to[j + 2] };
      }
    }
  }
  return { distance: best, a, b };
}

function pack(positions: Float32Array, indices: Uint32Array) {
  return {
    positions: Buffer.from(positions.buffer).toString("base64"),
    indices: Buffer.from(indices.buffer).toString("base64"),
  };
}

function ribbon(path: readonly Point[], y: number, half: number) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let index = 0; index < path.length; index += 1) {
    const previous = path[Math.max(0, index - 1)];
    const next = path[Math.min(path.length - 1, index + 1)];
    const length = Math.hypot(next.x - previous.x, next.z - previous.z) || 1;
    const px = -(next.z - previous.z) / length * half;
    const pz = (next.x - previous.x) / length * half;
    const point = path[index];
    positions.push(point.x + px, y, point.z + pz, point.x - px, y, point.z - pz);
    if (index > 0) {
      const a = index * 2 - 2;
      const b = index * 2;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  return pack(new Float32Array(positions), new Uint32Array(indices));
}

function post(point: Point, y0: number, y1: number, half: number) {
  const positions = new Float32Array([
    point.x - half, y0, point.z - half,
    point.x + half, y0, point.z - half,
    point.x + half, y0, point.z + half,
    point.x - half, y0, point.z + half,
    point.x - half, y1, point.z - half,
    point.x + half, y1, point.z - half,
    point.x + half, y1, point.z + half,
    point.x - half, y1, point.z + half,
  ]);
  const indices = new Uint32Array([
    0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7, 4, 5, 6, 4, 6, 7,
  ]);
  return pack(positions, indices);
}

function writeDecisions(document: StaffDecisions) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(document)}\n`, "utf8");
  rmSync(FILE, { force: true });
  renameSync(temporary, FILE);
  return document;
}

function isDecisions(value: unknown): value is StaffDecisions {
  if (!value || typeof value !== "object") return false;
  const body = value as StaffDecisions;
  return body.contract === STAFF_DECISIONS_CONTRACT && body.approved === false && Array.isArray(body.operations);
}

export function readStaffDecisions(): StaffDecisions | null {
  if (!existsSync(FILE)) return null;
  const parsed = JSON.parse(readFileSync(FILE, "utf8")) as unknown;
  if (!isDecisions(parsed)) throw new Error("The staff decisions are not a provisional draft.");
  return parsed;
}

export function rebuildStaffDecisions() {
  return createStaffDecisions(true);
}

export function createStaffDecisions(force = false) {
  if (!force && existsSync(FILE)) {
    const existing = readStaffDecisions();
    if (existing?.status === "provisional") return existing;
  }
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The staff decisions need the selected assembly A07.");
  const scope = JSON.parse(readFileSync(SCOPE, "utf8")) as { occupancyIds?: string[]; zoneIds?: string[] };
  const zoneIds = scope.zoneIds ?? [];
  const occupancyIds = scope.occupancyIds ?? [];
  const locations = JSON.parse(readFileSync(ROOMS, "utf8")) as {
    rooms?: { roomId: string; zoneIds: string[] }[];
    exterior?: { placeId: string; zoneIds: string[] }[];
  };
  const roomOf = new Map<string, string>();
  for (const room of locations.rooms ?? []) {
    for (const zoneId of room.zoneIds) roomOf.set(zoneId, room.roomId);
  }
  const courtIds = new Set((locations.exterior ?? []).flatMap((place) => place.zoneIds));
  const program = JSON.parse(readFileSync(PROGRAM, "utf8")) as {
    activities?: { id: string; name: string; spaces: string; access: string; desires: { criterionId: string; value: number; weight: number }[] }[];
  };
  const staff = program.activities?.find((item) => item.id === "private-staff-lobby");
  if (!staff) throw new Error("Private Staff Lobby is missing from the program.");
  const rating = (id: string): Rating => {
    const desire = staff.desires.find((item) => item.criterionId === id);
    if (!desire) throw new Error(`Private Staff Lobby has no ${id} rating.`);
    return { id, value: desire.value, weight: desire.weight };
  };
  const directionality = rating("directionality");
  const connectivity = rating("connectivity");
  const visibility = rating("visibility");
  const receptivity = rating("receptivity");
  const openness = rating("openness");
  const complexity = rating("complexity");
  const immersive = rating("immersive");
  const centrality = rating("centrality");
  const proportionality = rating("proportionality");
  const level = (value: number) => value === 0 ? "Low" : value === 1 ? "Medium" : "High";
  const priority = (rating: Rating) => rating.weight * (0.55 + 0.45 * (rating.value / 2));
  const priorityText = (rating: Rating) => `${level(rating.value)} (weight ${rating.weight}, priority ${priority(rating).toFixed(2)})`;
  const visibilityPriority = priority(visibility);
  const directionPriority = priority(directionality);
  const receptivityPriority = priority(receptivity);
  const centralityPriority = priority(centrality);
  const connectivityPriority = priority(connectivity);
  const opennessPriority = priority(openness);
  const complexityPriority = priority(complexity);
  const immersivePriority = priority(immersive);
  const proportionalityPriority = priority(proportionality);
  const benchmark = programAreaRange("private-staff-lobby");
  const courtPolygons = assembly.zones.filter((zone) => courtIds.has(zone.id)).map((zone) => zone.points);
  const inProtected = (point: Point) => courtPolygons.some((points) => inside(points, point.x, point.z));
  let measuredFloorSf: number | null = null;
  let measuredClearanceFt: number | null = null;
  if (existsSync(SPACES)) {
    const spaces = JSON.parse(readFileSync(SPACES, "utf8")) as { selectedId?: string; proposals?: { id: string; areaSf?: number; clearanceFt?: number | null }[] };
    const selected = spaces.proposals?.find((item) => item.id === spaces.selectedId) ?? spaces.proposals?.[0];
    if (typeof selected?.areaSf === "number") measuredFloorSf = selected.areaSf;
    if (typeof selected?.clearanceFt === "number") measuredClearanceFt = selected.clearanceFt;
  }

  const staffZones = assembly.zones.filter((zone) => zoneIds.includes(zone.id)).map((zone) => ({ ...zone, points: simplify(zone.points) }));
  const staffPolygons = staffZones.map((zone) => zone.points);
  const inStaff = (point: Point) => staffPolygons.some((points) => inside(points, point.x, point.z));
  const centers = staffZones.map((zone) => centroid(zone.points));
  const staffCenter = {
    x: centers.reduce((sum, item) => sum + item.x, 0) / centers.length,
    z: centers.reduce((sum, item) => sum + item.z, 0) / centers.length,
  };
  const publicZones = assembly.zones.filter((zone) => {
    const room = roomOf.get(zone.id);
    return room && room !== "private-staff-lobby" && !courtIds.has(zone.id) && /public|waterfront|restaurant|gallery|gathering/i.test(room);
  });
  const workZones = assembly.zones.filter((zone) => /studio|workspace/i.test(roomOf.get(zone.id) ?? "") || zone.kind === "workspace");
  const mean = (zones: typeof assembly.zones) => {
    const points = zones.flatMap((zone) => zone.points);
    return points.reduce((sum, point) => ({ x: sum.x + point.x, z: sum.z + point.z }), { x: 0, z: 0 });
  };
  const publicMean = mean(publicZones);
  const publicCenter = { x: publicMean.x / Math.max(1, publicZones.flatMap((zone) => zone.points).length), z: publicMean.z / Math.max(1, publicZones.flatMap((zone) => zone.points).length) };
  const workMean = mean(workZones);
  const workCount = Math.max(1, workZones.flatMap((zone) => zone.points).length);
  const workCenter = { x: workMean.x / workCount, z: workMean.z / workCount };

  type Run = { points: Point[]; length: number; kind: "exterior" | "court" | "shared"; neighbor: string; outward: Point };
  const runs: Run[] = [];
  const along = (run: Run, distance: number) => {
    let left = distance;
    for (let index = 1; index < run.points.length; index += 1) {
      const a = run.points[index - 1];
      const b = run.points[index];
      const step = Math.hypot(b.x - a.x, b.z - a.z);
      if (step >= left) {
        const t = step === 0 ? 0 : left / step;
        return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
      }
      left -= step;
    }
    return run.points[run.points.length - 1];
  };
  for (const zone of staffZones) {
    const winding = centroid(zone.points).ccw;
    const local: Run[] = [];
    let current: Run | null = null;
    const commit = () => {
      if (current && current.length >= 8) local.push(current);
      current = null;
    };
    for (let index = 0; index < zone.points.length; index += 1) {
      const a = zone.points[index];
      const b = zone.points[(index + 1) % zone.points.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const length = Math.hypot(dx, dz);
      if (length < 2) {
        commit();
        continue;
      }
      const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
      if (staffPolygons.some((points, polygon) => staffZones[polygon].id !== zone.id && inside(points, mid.x, mid.z))) {
        commit();
        continue;
      }
      const scale = winding ? 1 : -1;
      const outward = { x: dz / length * scale, z: -dx / length * scale };
      const probe = { x: mid.x + outward.x * 2, z: mid.z + outward.z * 2 };
      const neighborZone = assembly.zones.find((item) => !zoneIds.includes(item.id) && inside(item.points, probe.x, probe.z));
      const kind = neighborZone ? courtIds.has(neighborZone.id) ? "court" as const : "shared" as const : "exterior" as const;
      const neighbor = neighborZone ? (roomOf.get(neighborZone.id) ?? neighborZone.id) : "outside";
      const aligned = current && current.kind === kind && current.neighbor === neighbor && (current.outward.x * outward.x + current.outward.z * outward.z) > 0.35;
      if (!aligned || !current) {
        commit();
        current = { points: [a, b], length, kind, neighbor, outward: { ...outward } };
      } else {
        current.points.push(b);
        current.length += length;
        current.outward.x += outward.x;
        current.outward.z += outward.z;
      }
    }
    commit();
    if (local.length > 1) {
      const first = local[0];
      const last = local[local.length - 1];
      const touch = Math.hypot(first.points[0].x - last.points[last.points.length - 1].x, first.points[0].z - last.points[last.points.length - 1].z) < 6;
      const aligned = first.kind === last.kind && first.neighbor === last.neighbor && (first.outward.x * last.outward.x + first.outward.z * last.outward.z) > 0.35;
      if (touch && aligned) {
        last.points.push(...first.points.slice(1));
        last.length += first.length;
        last.outward.x += first.outward.x;
        last.outward.z += first.outward.z;
        local.shift();
      }
    }
    runs.push(...local);
  }
  const exterior = runs.filter((run) => run.kind === "exterior" && run.length >= 10);
  if (exterior.length === 0) throw new Error("Private Staff Lobby has no measured exterior zoning edge.");
  const scored = exterior.flatMap((run) => {
    const span = Math.hypot(run.outward.x, run.outward.z) || 1;
    const outward = { x: run.outward.x / span, z: run.outward.z / span };
    const samples = Math.max(1, Math.round(run.length / 8));
    return Array.from({ length: samples }, (_, index) => {
      const mid = along(run, run.length * (index + 0.5) / samples);
      const away = Math.hypot(mid.x - publicCenter.x, mid.z - publicCenter.z) || 1;
      const toward = Math.hypot(workCenter.x - mid.x, workCenter.z - mid.z) || 1;
      const conceal = ((mid.x - publicCenter.x) / away * outward.x + (mid.z - publicCenter.z) / away * outward.z);
      const lead = ((workCenter.x - mid.x) / toward * -outward.x + (workCenter.z - mid.z) / toward * -outward.z);
      return { run, mid, aim: conceal * visibilityPriority + lead * directionPriority };
    });
  }).sort((a, b) => b.aim - a.aim);
  const aimBand = 0.08 * (receptivityPriority / Math.max(directionPriority, 0.5));
  const entrancePick = scored
    .filter((item) => item.aim >= scored[0].aim - aimBand)
    .sort((a, b) => b.run.length - a.run.length || b.aim - a.aim)[0];
  const entranceEdge = { mid: entrancePick.mid, length: entrancePick.run.length, neighbor: entrancePick.run.neighbor };
  const entrance = entranceEdge.mid;
  const shared = runs.filter((run) => run.kind === "shared");
  const goalScore = (run: Run) => {
    const mid = along(run, run.length / 2);
    const distance = Math.hypot(mid.x - workCenter.x, mid.z - workCenter.z);
    const proximity = 1 / (1 + distance / 80);
    const workspace = /studio|workspace/i.test(run.neighbor) ? 1 : 0;
    return proximity * (0.35 + 0.65 * directionPriority * workspace);
  };
  const goalRun = [...shared].sort((a, b) => goalScore(b) - goalScore(a))[0];
  const workspaceOnBoundary = shared.some((run) => /studio|workspace/i.test(run.neighbor));
  const goalEdge = goalRun ? { mid: along(goalRun, goalRun.length / 2), neighbor: goalRun.neighbor } : undefined;
  const goal = goalEdge?.mid ?? staffCenter;
  const straight: Point[] = [];
  for (let step = 0; step <= 24; step += 1) {
    straight.push({
      x: entrance.x + (goal.x - entrance.x) * step / 24,
      z: entrance.z + (goal.z - entrance.z) * step / 24,
    });
  }
  const straightInside = straight.filter((point) => inStaff(point)).length / straight.length;
  const bend = Math.min(1, centralityPriority * (1 - straightInside));
  const midSample = straight[Math.floor(straight.length / 2)];
  const control = {
    x: midSample.x + (staffCenter.x - midSample.x) * bend,
    z: midSample.z + (staffCenter.z - midSample.z) * bend,
  };
  const spine = bend < 0.02 ? straight : [entrance, control, goal].flatMap((point, index, points) => {
    const next = points[index + 1];
    if (!next) return [];
    return [0, 1, 2, 3, 4, 5, 6, 7, 8].map((step) => ({
      x: point.x + (next.x - point.x) * step / 8,
      z: point.z + (next.z - point.z) * step / 8,
    }));
  });

  const meshes = new Map(occupancyIds.map((id) => [id, poseMesh(id)]));
  const low: { x: number; y: number; z: number; id: string }[] = [];
  for (const [id, positions] of meshes) {
    for (let index = 0; index < positions.length; index += 24) {
      const y = positions[index + 1];
      if (y < CLEARANCE) low.push({ x: positions[index], y, z: positions[index + 2], id });
    }
  }
  const nearestLow = (point: Point) => {
    let best: { x: number; z: number; distance: number } | null = null;
    for (const vertex of low) {
      const distance = Math.hypot(vertex.x - point.x, vertex.z - point.z);
      if (!best || distance < best.distance) best = { x: vertex.x, z: vertex.z, distance };
    }
    return best;
  };
  const settle = (point: Point) => {
    let current = point;
    if (inProtected(current)) {
      const dx = staffCenter.x - current.x;
      const dz = staffCenter.z - current.z;
      const len = Math.hypot(dx, dz) || 1;
      for (let step = 1; step <= 12; step += 1) {
        const candidate = { x: current.x + (dx / len) * step * 2, z: current.z + (dz / len) * step * 2 };
        if (inStaff(candidate) && !inProtected(candidate)) {
          current = candidate;
          break;
        }
      }
    }
    const hit = nearestLow(current);
    if (!hit || hit.distance >= SOLID_GAP || hit.distance < 1e-3) return current;
    const dx = current.x - hit.x;
    const dz = current.z - hit.z;
    const len = Math.hypot(dx, dz) || 1;
    const pushed = { x: hit.x + (dx / len) * SOLID_GAP, z: hit.z + (dz / len) * SOLID_GAP };
    if (!inStaff(pushed) || inProtected(pushed)) return current;
    return pushed;
  };
  const route = spine.map(settle);
  const protectedHits = route.filter((point) => inProtected(point));
  const gapHits = route.filter((point) => {
    const hit = nearestLow(point);
    return Boolean(hit && hit.distance < SOLID_GAP);
  });
  const conflicts: { x: number; z: number; y: number; id: string }[] = [];
  for (const point of route) {
    let worst: { x: number; z: number; y: number; id: string } | null = null;
    for (const vertex of low) {
      if (Math.hypot(vertex.x - point.x, vertex.z - point.z) > 3) continue;
      if (!worst || vertex.y < worst.y) worst = vertex;
    }
    if (worst && !conflicts.some((item) => Math.hypot(item.x - point.x, item.z - point.z) < 6)) conflicts.push({ ...point, y: worst.y, id: worst.id });
  }

  const pairs = occupancyIds.flatMap((left, index) => occupancyIds.slice(index + 1).map((right) => ({ left, right, ...closestPair(meshes.get(left)!, meshes.get(right)!) })));
  const measured = pairs.filter((pair) => pair.distance >= CLEARANCE).map((pair) => {
    const samples = [0.2, 0.4, 0.5, 0.6, 0.8].map((t) => ({
      x: pair.a.x + (pair.b.x - pair.a.x) * t,
      y: pair.a.y + (pair.b.y - pair.a.y) * t,
      z: pair.a.z + (pair.b.z - pair.a.z) * t,
    }));
    let blockedBy = "";
    let blockedDistance = Infinity;
    for (const sample of samples) {
      for (const [id, positions] of meshes) {
        if (id === pair.left || id === pair.right) continue;
        for (let index = 0; index < positions.length; index += 48) {
          const distance = Math.hypot(positions[index] - sample.x, positions[index + 1] - sample.y, positions[index + 2] - sample.z);
          if (distance < blockedDistance) {
            blockedDistance = distance;
            blockedBy = id;
          }
        }
      }
    }
    const availability = samples.some((sample) => inProtected(sample))
      ? "protected" as const
      : !samples.some((sample) => inStaff(sample))
        ? "outside" as const
        : blockedDistance < CLEARANCE
          ? "occupied" as const
          : "available" as const;
    let best = Infinity;
    let at = route[0];
    for (const point of route) {
      const abx = pair.b.x - pair.a.x;
      const abz = pair.b.z - pair.a.z;
      const length = abx * abx + abz * abz || 1;
      const t = Math.max(0.15, Math.min(0.85, ((point.x - pair.a.x) * abx + (point.z - pair.a.z) * abz) / length));
      const distance = Math.hypot(point.x - (pair.a.x + abx * t), point.z - (pair.a.z + abz * t));
      if (distance < best) {
        best = distance;
        at = point;
      }
    }
    const spanEase = 1 / (1 + pair.distance / 40);
    const cross = Math.max(0, 1 - best / (CLEARANCE * 2));
    const grow = availability === "available" ? cross * connectivityPriority * (0.45 + 0.55 * spanEase) : 0;
    const keepOpen = opennessPriority * (availability === "protected" ? 1 : 1 - cross * 0.5);
    return { ...pair, routeDistance: best, at, availability, blockedBy: availability === "occupied" ? blockedBy : "", blockedDistance, spanEase, cross, grow, keepOpen };
  }).sort((a, b) => b.grow - a.grow);
  let chosenRoofs = 0;
  const gaps = measured.map((gap) => {
    const extra = chosenRoofs > 0 && gap.grow > 0 ? gap.grow * (1 - Math.min(1, complexityPriority / Math.max(connectivityPriority, 0.5))) : 0;
    const coverScore = gap.grow - gap.keepOpen - extra;
    const directed = (gap.left === "occ-z15--3" && gap.right === "occ-z15--5") || (gap.left === "occ-z15--5" && gap.right === "occ-z15--3");
    const cover = directed || coverScore > 0;
    if (cover) chosenRoofs += 1;
    return { ...gap, extra, coverScore, cover, directed };
  });
  const covered = gaps.filter((gap) => gap.cover);

  const routeLength = route.slice(1).reduce((sum, point, index) => sum + Math.hypot(point.x - route[index].x, point.z - route[index].z), 0);
  const parts: Part[] = [
    { id: "route", ...ribbon(route, SLAB, 1.8), color: "#49d7de" },
    { id: "entrance", ...post(entrance, SLAB, CLEARANCE, 1.2), color: "#c77e5f" },
      ...gaps.filter((gap) => gap.availability === "available" || gap.availability === "protected").map((gap) => ({
      id: `gap-${gap.left}-${gap.right}`,
      ...ribbon([{ x: gap.a.x, z: gap.a.z }, { x: gap.b.x, z: gap.b.z }], 9, gap.directed ? 0.55 : gap.cover ? 2.4 : 0.8),
      color: gap.directed ? "#49d7de" : gap.cover ? "#c77e5f" : "#49d7de",
    })),
    ...conflicts.slice(0, 8).map((conflict, index) => ({ id: `conflict-${index}`, ...post(conflict, SLAB, 4, 0.7), color: "#c77e5f" })),
  ];
  const gapNote = (gap: typeof gaps[number]) => {
    const name = gap.directed
      ? "Roof this span"
      : gap.availability === "occupied"
        ? "Not an open span"
        : gap.availability === "protected"
          ? "Protected opening"
          : gap.availability === "outside"
            ? "Outside the staff zones"
            : gap.cover
              ? "Roof this span"
              : "Leave this gap";
    const classText = gap.availability === "occupied"
      ? `${gap.blockedBy} comes within ${gap.blockedDistance.toFixed(1)} ft of the chord.`
      : gap.availability === "protected"
        ? "The chord enters a confirmed courtyard zone, so the opening stays protected."
        : gap.availability === "outside"
          ? "The chord leaves the staff zoning polygons."
          : "The chord stays inside the staff zones, clear of the other staff clusters and of the confirmed courtyards.";
    return {
      id: `gap-${gap.left}-${gap.right}`,
      kind: "roof" as const,
      name,
      parameters: {
        pair: `${gap.left} / ${gap.right}`,
        gapFt: Math.round(gap.distance * 10) / 10,
        routeDistanceFt: Math.round(gap.routeDistance * 10) / 10,
        availability: gap.availability,
        grow: Math.round(gap.grow * 100) / 100,
        keepOpen: Math.round(gap.keepOpen * 100) / 100,
        coverScore: Math.round(gap.coverScore * 100) / 100,
        cover: gap.cover ? "yes" : "no",
        choice: gap.directed ? "designer" : "score",
        override: "no",
      },
      evidence: `A07 measures ${Math.round(gap.distance)} ft between ${gap.left} and ${gap.right}. The route comes within ${gap.routeDistance.toFixed(1)} ft. Solid–void, from the posed clusters and the confirmed courtyard zones, marks this chord ${gap.availability}. ${classText}`,
      justification: gap.directed
        ? `Designer selected ${gap.left} / ${gap.right}. Cover score ${gap.coverScore.toFixed(2)} is recorded and does not remove the roof. Connectivity ${priorityText(connectivity)} scores growth. Openness ${priorityText(openness)} scores leaving the chord open. Complexity ${priorityText(complexity)} damps a second roof. The roof is the saved shell on this pair. A07 is unchanged.`
        : gap.cover
          ? `Cover score ${gap.coverScore.toFixed(2)}. Connectivity ${priorityText(connectivity)} raises a roof where the walk meets an available chord. Openness ${priorityText(openness)} argues to leave it uncovered. Complexity ${priorityText(complexity)} lowers every roof after the first. The span is a decision, not a built section.`
          : gap.availability === "occupied"
            ? `${gap.blockedBy} occupies the chord, so it is not available to span.`
            : gap.availability === "protected"
              ? `A confirmed courtyard protects this opening. Connectivity does not override that protection.`
              : `Cover score ${gap.coverScore.toFixed(2)}. Connectivity ${priorityText(connectivity)}, openness ${priorityText(openness)}, and complexity ${priorityText(complexity)} leave this chord uncovered.`,
      assumption: gap.directed
        ? "The mesh is a separate shoulder-growth sheet. Its width and path follow the smoothed facing crests. Original Only or Reject hides that sheet. The cover score cannot delete this selection."
        : gap.availability === "occupied"
          ? "Occupancy is the nearest other staff cluster to samples along the chord. A side opening beside this pair is not a separate chord."
          : gap.cover
            ? "Roof profile, thickness, and supports are unresolved. The cached void skin and the earlier levelSet shell are not inputs."
            : "The chord stays in its solid–void class until the route or the clusters change.",
    };
  };
  const reach = 6 + 4 * immersivePriority;
  const flanks = occupancyIds.filter((id) => {
    const positions = meshes.get(id);
    if (!positions) return false;
    let best = Infinity;
    for (let index = 0; index < positions.length; index += 36) {
      const y = positions[index + 1];
      if (y < 1 || y > 16) continue;
      for (const point of route) best = Math.min(best, Math.hypot(positions[index] - point.x, positions[index + 2] - point.z));
    }
    return best <= reach;
  });
  const areaNote = measuredFloorSf === null
    ? `No saved floor area is on record. Proportionality ${priorityText(proportionality)} does not resize the walk to the ${benchmark.min}–${benchmark.max} sf benchmark.`
    : `The saved ground floor is ${Math.round(measuredFloorSf).toLocaleString("en-US")} sf against the ${benchmark.min}–${benchmark.max} sf benchmark. Proportionality ${priorityText(proportionality)} records that difference and does not resize the walk.`;
  const operations: Operation[] = [
    {
      id: "entrance",
      kind: "entrance",
      name: "Staff entrance",
      parameters: {
        x: Math.round(entrance.x * 10) / 10,
        z: Math.round(entrance.z * 10) / 10,
        edgeFt: Math.round(entranceEdge.length),
        faces: entranceEdge.neighbor,
        visibility: visibilityPriority.toFixed(2),
        directionality: directionPriority.toFixed(2),
        receptivity: receptivityPriority.toFixed(2),
      },
      evidence: `The point sits on a ${Math.round(entranceEdge.length)} ft exterior run of the ${zoneIds.join(" and ")} boundary. It faces ${entranceEdge.neighbor}. Visibility ${priorityText(visibility)} scores concealment from the public rooms. Directionality ${priorityText(directionality)} scores a walk that leads toward workspace. Receptivity ${priorityText(receptivity)} scores the longer exterior edge. Access is ${staff.access}.`,
      justification: "The marker is the chosen point on the exterior zoning edge. Court edges stay protected openings and are not entrances. The marker is not a designed door.",
      assumption: "The opening width is not in the program. Eight feet of clearance is the walking requirement, not a measured door.",
    },
    {
      id: "route",
      kind: "route",
      name: "Staff route",
      parameters: {
        lengthFt: Math.round(routeLength),
        clearanceFt: CLEARANCE,
        solidGapFt: SOLID_GAP,
        to: goalEdge?.neighbor ?? "staff center",
        workspace: workspaceOnBoundary ? "on boundary" : "unresolved",
        bend: Math.round(bend * 100) / 100,
        proportionality: proportionalityPriority.toFixed(2),
        resize: "no",
      },
      evidence: `Directionality ${priorityText(directionality)} prefers a shared edge that meets a studio or workspace. ${workspaceOnBoundary ? `That neighbor is on the boundary, and this edge meets ${goalEdge?.neighbor ?? "the staff center"}.` : `No studio or workspace room touches this boundary. The walk uses the shared edge toward ${goalEdge?.neighbor ?? "the staff center"}.`} Centrality ${priorityText(centrality)} pulls the line ${(bend * 100).toFixed(0)}% of the way from its midpoint toward the staff center, because ${(Math.round((1 - straightInside) * 100))} percent of the direct line leaves the staff polygons.`,
      justification: `The route is that walk, then shifted off posed cluster vertices that fall inside the ${SOLID_GAP} ft solid gap and out of confirmed courtyard zones. ${areaNote}`,
      assumption: "The full zoning-union floor is not redrawn. Square footage does not trim or extend the walk.",
    },
    ...gaps.map(gapNote),
    {
      id: "enclosure",
      kind: "enclosure",
      name: "Enclosure",
      parameters: { clusters: flanks.join(", ") || "none", reachFt: Math.round(reach * 10) / 10, immersive: immersivePriority.toFixed(2) },
      evidence: `Immersive ${priorityText(immersive)} sets a ${reach.toFixed(1)} ft flank reach. ${flanks.length ? flanks.join(", ") : "No posed cluster"} ${flanks.length === 1 ? "is" : "are"} within that reach of the route.`,
      justification: "Wall candidates are those flanks, plus enclosure at the entrance and at a span this decision covers. A low immersive priority keeps the reach short, so the room is not wrapped.",
      assumption: "No new wall is built. The flank reach is a selection, not a constructed skin.",
    },
    {
      id: "preparation",
      kind: "preparation",
      name: "Selective smoothing",
      parameters: { targets: covered.length ? covered.map((gap) => `${gap.left}/${gap.right}`).join(", ") : "route flanks only" },
      evidence: "A07 surfaces carry fine chatter. A roof or wall needs the main section, not that chatter.",
      justification: covered.length
        ? "Smooth only the facing shoulders of the span this decision covers. Protected and occupied chords are not growth opportunities."
        : "No span is covered, so smoothing waits. It would apply only to the selected flanks along the route.",
      assumption: "The smoothing radius is not chosen yet. It must keep the lobes and every gap this decision leaves open.",
    },
    {
      id: "conflicts",
      kind: "conflict",
      name: "Floor conflicts",
      parameters: {
        headroom: conflicts.length,
        solidGap: gapHits.length,
        protected: protectedHits.length,
        clearanceFt: CLEARANCE,
        solidGapFt: SOLID_GAP,
        savedClearanceFt: measuredClearanceFt ?? "none",
      },
      evidence: [
        conflicts.length
          ? `${conflicts.length} places on the settled route still have a cluster below ${CLEARANCE} ft. The tightest is ${Math.min(...conflicts.map((item) => item.y)).toFixed(1)} ft on ${[...conflicts].sort((a, b) => a.y - b.y)[0].id}.`
          : `No sampled cluster vertex below ${CLEARANCE} ft lies within 3 ft of the settled route.`,
        gapHits.length
          ? `${gapHits.length} route samples remain inside the ${SOLID_GAP} ft solid gap because a push would leave the staff zones or enter a courtyard.`
          : `The settled route stays at least ${SOLID_GAP} ft from the sampled low cluster vertices.`,
        protectedHits.length
          ? `${protectedHits.length} route samples still lie in a confirmed courtyard.`
          : "The settled route does not enter a confirmed courtyard.",
        measuredClearanceFt === null ? "The saved floor draft has no clearance figure." : `The saved floor draft records ${measuredClearanceFt} ft of clearance and was not redrawn.`,
      ].join(" "),
      justification: "A low cluster, a solid-gap remainder, or a protected courtyard is a conflict to resolve later. It is not a hole in the floor and it does not delete the walk.",
      assumption: "Clearance uses the posed staff clusters and the saved floor draft. The cached void skin is not read.",
    },
  ];
  const coveredText = covered.length ? covered.map((gap) => `${Math.round(gap.distance)} ft ${gap.left}/${gap.right}`).join(", ") : "none";
  const classText = gaps.map((gap) => `${Math.round(gap.distance)} ft ${gap.left}/${gap.right} is ${gap.availability}`).join(". ");
  const finding = `The route is ${Math.round(routeLength)} ft from the exterior edge toward ${goalEdge?.neighbor ?? "the staff center"}. Roof coverage: ${coveredText}. A designer selection stays even when its cover score is negative. ${classText}.`;
  const document: StaffDecisions = {
    contract: STAFF_DECISIONS_CONTRACT,
    status: "provisional",
    approved: false,
    assemblyId: assembly.assemblyId,
    roomId: "private-staff-lobby",
    operations,
    parts,
    finding,
    message: "Provisional staff decisions. Not approved. A07 is unchanged. The cached void skin is not an input.",
  };
  const hash = createHash("sha1").update(JSON.stringify(operations.map((item) => item.parameters))).digest("hex");
  document.message = `${document.message} Ref ${hash.slice(0, 10)}.`;
  return writeDecisions(document);
}

export function updateStaffDecisions(input: { action?: unknown }) {
  const document = readStaffDecisions();
  if (!document) throw new Error("No staff decisions are saved.");
  if (input.action === "reject") document.status = "rejected";
  else if (input.action === "restore") document.status = "provisional";
  else throw new Error("The staff decisions can only be rejected or restored.");
  document.approved = false;
  return writeDecisions(document);
}
