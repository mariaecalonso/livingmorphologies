import { pointInRing } from "@/lib/skill5/placement";
import type { ClusterSitePose, PlacedCluster } from "@/lib/skill5/placed-cluster";
import type { ZonePoint, ZoningRegion } from "@/lib/skill5/zoning";

/**
 * Seeded reconstruction of a Cluster Placement session.
 * The last frames are the saved assembly. Nothing here is a recording of the manual session.
 */
export type ReconstructionTuning = {
  seed: number;
  durationMs: number;
  holdMs: number;
  /** 0–1. Higher keeps more rejected catalog trials in the opening. */
  exploration: number;
  /** 0–1. Higher settles each cluster onto its saved pose sooner. */
  convergence: number;
  /** 1 plays the sequence in about 20 seconds. */
  speed: number;
};

export const RECONSTRUCTION_TUNING: ReconstructionTuning = {
  seed: 20261126,
  durationMs: 30_000,
  holdMs: 3_000,
  exploration: 0.4,
  convergence: 0.85,
  speed: 1,
};

/** Look target in site feet. The placement viewports ease toward this while the reconstruction plays. */
export type ReconstructionCamera = {
  view: "plan" | "perspective";
  x: number;
  y: number;
  z: number;
  /** 0 keeps the whole site. 1 sits on the cluster being adjusted. */
  closeness: number;
  /** 1 is the fitted site zoom. Higher moves closer. */
  zoom: number;
  /** Degrees added to the fitted perspective orbit. */
  yaw: number;
  /** Degrees added to the fitted perspective pitch. */
  pitch: number;
};

export type ReconstructionCatalogItem = {
  programId: string;
  clusterId: string;
};

export type ReconstructionFrame = {
  occupancy: PlacedCluster[];
  selectedId: string | null;
  zoneId: string | null;
  programId: string | null;
  clusterId: string | null;
  caption: string;
  camera: ReconstructionCamera;
};

type Move = {
  t: number;
  caption: string;
  zoneId: string | null;
  programId: string | null;
  clusterId: string | null;
  selectedId: string | null;
  put?: PlacedCluster;
  pose?: { id: string; transform: ClusterSitePose };
  drop?: string;
};

type CameraBeat = ReconstructionCamera & { t: number };

export type ReconstructionScript = {
  tuning: ReconstructionTuning;
  moves: Move[];
  cameras: CameraBeat[];
  /** Last occupancy change. The present that follows does not replace the model. */
  settledMs: number;
  target: PlacedCluster[];
  meshKeys: { programId: string; finishedClusterId: string }[];
  foreignClusterIds: string[];
};

const HOLD_CAPTION = "Reconstruction of the design exploration. Not a recording of the manual session.";

function clamp01(value: number) {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function readReconstructionTuning(search: string): ReconstructionTuning {
  const params = new URLSearchParams(search);
  const num = (key: string, fallback: number) => {
    const value = Number(params.get(key));
    return Number.isFinite(value) ? value : fallback;
  };
  return {
    seed: Math.round(num("reconSeed", RECONSTRUCTION_TUNING.seed)),
    durationMs: RECONSTRUCTION_TUNING.durationMs,
    holdMs: RECONSTRUCTION_TUNING.holdMs,
    exploration: clamp01(num("reconExplore", RECONSTRUCTION_TUNING.exploration)),
    convergence: clamp01(num("reconConverge", RECONSTRUCTION_TUNING.convergence)),
    speed: Math.min(3, Math.max(0.25, num("reconSpeed", RECONSTRUCTION_TUNING.speed))),
  };
}

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let next = state;
    next = Math.imul(next ^ (next >>> 15), next | 1);
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61);
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function centroid(points: readonly ZonePoint[]) {
  if (points.length === 0) return { x: 0, z: 0 };
  let x = 0;
  let z = 0;
  for (const point of points) {
    x += point.x;
    z += point.z;
  }
  return { x: x / points.length, z: z / points.length };
}

function ring(points: readonly ZonePoint[]) {
  return points.map((point) => [point.x, point.z] as [number, number]);
}

/** A plan point inside the zone, near the middle, so a trial still reads as a placement in that pocket. */
function siteInZone(zone: ZoningRegion, random: () => number, spread: number) {
  const center = centroid(zone.points);
  const outline = ring(zone.points);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const x = center.x + (random() - 0.5) * spread;
    const z = center.z + (random() - 0.5) * spread;
    if (outline.length < 3 || pointInRing(x, z, outline)) return { x, z };
  }
  return center;
}

function snapYaw(degrees: number) {
  return ((Math.round(degrees / 15) * 15) % 360 + 360) % 360;
}

function poseNear(goal: ClusterSitePose, zone: ZoningRegion | undefined, random: () => number, step: number): ClusterSitePose {
  const place = zone ? siteInZone(zone, random, 36 + step * 10) : { x: goal.x, z: goal.z };
  const yawTurns = [-90, -45, 45, 90, 180];
  const yaw = snapYaw(goal.rotationY + yawTurns[Math.floor(random() * yawTurns.length)]!);
  const mirrors: ClusterSitePose["mirror"][] = [null, "x", "z"];
  const mirror = mirrors[Math.floor(random() * mirrors.length)] ?? null;
  const floor = zone?.baseFt ?? goal.y;
  return {
    ...goal,
    x: place.x,
    z: place.z,
    y: floor,
    rotationY: yaw,
    mirror: mirror === goal.mirror ? (mirror === "x" ? "z" : "x") : mirror,
  };
}

function poseBetween(from: ClusterSitePose, to: ClusterSitePose, amount: number): ClusterSitePose {
  const turn = ((to.rotationY - from.rotationY + 540) % 360) - 180;
  return {
    ...to,
    x: from.x + (to.x - from.x) * amount,
    y: from.y + (to.y - from.y) * amount,
    z: from.z + (to.z - from.z) * amount,
    rotationY: snapYaw(from.rotationY + turn * amount),
    rotationX: to.rotationX,
    rotationZ: to.rotationZ,
    mirror: amount < 0.65 ? from.mirror : to.mirror,
  };
}

function withPose(item: PlacedCluster, transform: ClusterSitePose): PlacedCluster {
  return { ...item, transform: { ...transform } };
}

function averageSite(items: readonly PlacedCluster[]) {
  if (items.length === 0) return { x: 0, y: 0, z: 0 };
  let x = 0;
  let y = 0;
  let z = 0;
  for (const item of items) {
    x += item.transform.x;
    y += item.transform.y;
    z += item.transform.z;
  }
  return { x: x / items.length, y: y / items.length, z: z / items.length };
}

function cameraBeat(
  t: number,
  view: ReconstructionCamera["view"],
  at: { x: number; y: number; z: number },
  zoom: number,
  yaw: number,
  pitch: number,
  closeness: number,
): CameraBeat {
  return { t, view, x: at.x, y: at.y, z: at.z, zoom, yaw, pitch, closeness };
}

function lerpAngle(from: number, to: number, amount: number) {
  const turn = ((to - from + 540) % 360) - 180;
  return from + turn * amount;
}

type CameraOp = {
  t: number;
  x: number;
  y: number;
  z: number;
  vertical: boolean;
};

function choreographCameras(
  moves: readonly Move[],
  zones: readonly ZoningRegion[],
  site: { x: number; y: number; z: number },
  presentAt: number,
): CameraBeat[] {
  const zoneById = new Map(zones.map((zone) => [zone.id, zone]));
  const known = new Map<string, { x: number; y: number; z: number }>();
  const ops: CameraOp[] = [];
  for (const move of moves) {
    const pose = move.put?.transform ?? move.pose?.transform;
    const id = move.put?.occupancyId ?? move.pose?.id ?? move.drop ?? move.selectedId;
    const prior = id ? known.get(id) : undefined;
    const zone = move.zoneId ? zoneById.get(move.zoneId) : undefined;
    const zoneCenter = zone ? { ...centroid(zone.points), y: zone.baseFt } : site;
    const at = pose ?? prior ?? zoneCenter;
    const lifted = Boolean(pose && prior && Math.abs(pose.y - prior.y) > 6);
    const caption = move.caption.toLowerCase();
    ops.push({
      t: move.t,
      x: at.x,
      y: at.y,
      z: at.z,
      vertical: lifted || caption.includes("lifting") || caption.includes("setting a cluster down"),
    });
    if (pose && id) known.set(id, { x: pose.x, y: pose.y, z: pose.z });
  }

  const groups: CameraOp[][] = [];
  for (const op of ops) {
    const group = groups[groups.length - 1];
    const anchor = group?.[0];
    const near = anchor ? Math.hypot(op.x - anchor.x, op.z - anchor.z) < 110 : false;
    const soon = anchor ? op.t - group[group.length - 1]!.t < 1_600 : false;
    if (group && near && soon) group.push(op);
    else groups.push([op]);
  }

  const beats: CameraBeat[] = [cameraBeat(0, "plan", site, 1, 0, 0, 0)];
  let previousCenter = site;
  groups.forEach((group, index) => {
    const center = averageOps(group);
    const span = Math.hypot(
      Math.max(...group.map((op) => op.x)) - Math.min(...group.map((op) => op.x)),
      Math.max(...group.map((op) => op.z)) - Math.min(...group.map((op) => op.z)),
    );
    const wide = span > 45;
    const vertical = group.some((op) => op.vertical);
    const view: ReconstructionCamera["view"] = vertical ? "perspective" : "plan";
    const zoom = wide ? 1.4 : vertical ? 1.58 : 1.72;
    const closeness = wide ? 0.42 : 0.64;
    const yaw = view === "perspective" ? 16 : 0;
    const pitch = vertical ? 14 : 0;
    const start = group[0]!.t;
    const end = Math.min(presentAt - 40, group[group.length - 1]!.t);
    const previousEnd = index === 0 ? 0 : groups[index - 1]![groups[index - 1]!.length - 1]!.t;
    const gap = Math.max(0, start - previousEnd);
    const distant = Math.hypot(center.x - previousCenter.x, center.z - previousCenter.z) > 130;
    const lead = Math.min(650, gap * 0.55);
    const arrive = start > previousEnd
      ? Math.min(start, Math.max(previousEnd + 1, start - lead))
      : start;
    if (distant && gap > 500) {
      const travel = previousEnd + gap * 0.4;
      if (travel > previousEnd + 40 && travel < arrive - 40) {
        beats.push(cameraBeat(travel, "plan", {
          x: (previousCenter.x + center.x) / 2,
          y: site.y,
          z: (previousCenter.z + center.z) / 2,
        }, 1.02, 0, 0, 0.02));
      }
    }
    while (beats.length > 1 && beats[beats.length - 1]!.t > arrive) beats.pop();
    beats.push(cameraBeat(arrive, view, center, zoom, yaw, pitch, closeness));
    if (end > arrive) beats.push(cameraBeat(end, view, center, zoom, yaw, pitch, closeness));
    previousCenter = center;
  });
  beats.push(cameraBeat(presentAt, "perspective", site, 1.08, 10, 6, 0.04));
  beats.push(cameraBeat(presentAt + 3_000, "perspective", site, 1.16, 32, 7, 0.05));
  beats.sort((a, b) => a.t - b.t);
  return beats;
}

function averageOps(ops: readonly CameraOp[]) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const op of ops) {
    x += op.x;
    y += op.y;
    z += op.z;
  }
  return { x: x / ops.length, y: y / ops.length, z: z / ops.length };
}

function cameraAt(beats: readonly CameraBeat[], elapsedMs: number): ReconstructionCamera {
  const first = beats[0];
  if (!first) {
    return { view: "plan", x: 0, y: 0, z: 0, closeness: 0, zoom: 1, yaw: 0, pitch: 0 };
  }
  let previous = first;
  for (const beat of beats) {
    if (beat.t > elapsedMs) {
      const span = Math.max(1, beat.t - previous.t);
      const amount = Math.min(1, Math.max(0, (elapsedMs - previous.t) / span));
      const view = amount < 0.82 ? previous.view : beat.view;
      return {
        view,
        x: previous.x + (beat.x - previous.x) * amount,
        y: previous.y + (beat.y - previous.y) * amount,
        z: previous.z + (beat.z - previous.z) * amount,
        closeness: previous.closeness + (beat.closeness - previous.closeness) * amount,
        zoom: previous.zoom + (beat.zoom - previous.zoom) * amount,
        yaw: lerpAngle(previous.yaw, beat.yaw, amount),
        pitch: previous.pitch + (beat.pitch - previous.pitch) * amount,
      };
    }
    previous = beat;
  }
  return previous;
}

export function buildPlacementReconstruction(
  target: readonly PlacedCluster[],
  zones: readonly ZoningRegion[],
  catalog: readonly ReconstructionCatalogItem[],
  tuning: ReconstructionTuning = RECONSTRUCTION_TUNING,
): ReconstructionScript {
  const random = mulberry32(tuning.seed);
  const saved = target.map((item) => clone(item));
  const zoneById = new Map(zones.map((zone) => [zone.id, zone]));
  const used = new Set(saved.map((item) => `${item.programId}:${item.finishedClusterId}`));
  const extras = catalog.filter((item) => item.clusterId && !used.has(`${item.programId}:${item.clusterId}`));
  const presentAt = tuning.durationMs - tuning.holdMs;
  const exploreEnd = 840;
  const composeEnd = 15_000;
  const developEnd = 23_000;
  const moves: Move[] = [];
  const order = [...saved].sort((a, b) => a.transform.y - b.transform.y || a.transform.x - b.transform.x || a.transform.z - b.transform.z);
  for (let index = 0; index < order.length; index += 1) {
    if (random() < 0.28) {
      const swap = Math.min(order.length - 1, index + 1);
      const left = order[index]!;
      const right = order[swap]!;
      order[index] = right;
      order[swap] = left;
    }
  }
  const primaryCount = Math.max(8, Math.round(order.length * 0.4));
  const primary = order.slice(0, primaryCount);
  const rest = order.slice(primaryCount);
  const deferred: PlacedCluster[] = [];

  const push = (move: Move) => {
    moves.push(move);
  };
  const placeExact = (item: PlacedCluster, t: number, caption: string) => {
    push({
      t,
      caption,
      zoneId: item.zoneId,
      programId: item.programId,
      clusterId: item.finishedClusterId,
      selectedId: item.occupancyId,
      put: clone(item),
    });
  };

  let trials = 0;
  const trialBurst = (start: number, host: ZoningRegion | undefined, elsewhere: boolean) => {
    if (!host || extras.length === 0 || start > presentAt - 420) return;
    const sample = saved[Math.floor(random() * saved.length)];
    const sameKind = zones.filter((zone) => zone.kind === host.kind);
    const siteHost = elsewhere && sameKind.length > 1 ? sameKind[Math.floor(random() * sameKind.length)]! : host;
    if (!sample) return;
    const pool = extras.filter((extra) => extra.programId.includes(siteHost.kind));
    const list = pool.length > 0 ? pool : extras;
    const picked = list[Math.floor(random() * list.length)];
    if (!picked) return;
    const id = `reconstruction-trial-${trials}`;
    trials += 1;
    const pose = poseNear(sample.transform, siteHost, random, 1);
    const record: PlacedCluster = {
      ...clone(sample),
      occupancyId: id,
      zoneId: siteHost.id,
      programId: picked.programId,
      finishedClusterId: picked.clusterId,
      transform: pose,
      source: { ...sample.source, programId: picked.programId, finishedClusterId: picked.clusterId },
    };
    push({
      t: start,
      caption: "Reconstruction · trying a cluster that is not in the final composition",
      zoneId: siteHost.id,
      programId: picked.programId,
      clusterId: picked.clusterId,
      selectedId: id,
      put: record,
    });
    push({
      t: start + 70,
      caption: "Reconstruction · moving, rotating, and mirroring a trial",
      zoneId: siteHost.id,
      programId: picked.programId,
      clusterId: picked.clusterId,
      selectedId: id,
      pose: { id, transform: poseNear(pose, siteHost, random, 2) },
    });
    push({
      t: start + 140,
      caption: "Reconstruction · moving, rotating, and mirroring a trial",
      zoneId: siteHost.id,
      programId: picked.programId,
      clusterId: picked.clusterId,
      selectedId: id,
      pose: { id, transform: { ...poseNear(pose, siteHost, random, 1), rotationY: snapYaw(pose.rotationY + 90), mirror: pose.mirror === "x" ? "z" : "x" } },
    });
    push({
      t: start + 210,
      caption: "Reconstruction · removing a trial",
      zoneId: siteHost.id,
      programId: picked.programId,
      clusterId: picked.clusterId,
      selectedId: null,
      drop: id,
    });
  };
  if (zones[0]) trialBurst(350, zones[Math.floor(random() * zones.length)], false);
  if (zones[0]) trialBurst(600, zones[Math.floor(random() * zones.length)], true);

  const composeSpan = (composeEnd - exploreEnd) / Math.max(1, primary.length);
  primary.forEach((item, index) => {
    const zone = zoneById.get(item.zoneId);
    const t0 = exploreEnd + composeSpan * index;
    const tryHere = index % 3 === 0;
    if (tryHere) trialBurst(t0, zone, false);
    const begin = tryHere ? t0 + 240 : t0;
    const rough = poseNear(item.transform, zone, random, 1);
    const turned = poseNear(rough, zone, random, 1);
    push({
      t: begin,
      caption: "Reconstruction · placing a cluster and testing its pose",
      zoneId: item.zoneId,
      programId: item.programId,
      clusterId: item.finishedClusterId,
      selectedId: item.occupancyId,
      put: withPose(clone(item), rough),
    });
    push({
      t: begin + Math.min(80, composeSpan * 0.2),
      caption: "Reconstruction · moving, rotating, and mirroring a trial",
      zoneId: item.zoneId,
      programId: item.programId,
      clusterId: item.finishedClusterId,
      selectedId: item.occupancyId,
      pose: { id: item.occupancyId, transform: turned },
    });
    const holdBack = index >= primary.length - 3;
    if (holdBack) deferred.push(item);
    else {
      push({
        t: begin + Math.min(150, composeSpan * 0.4),
        caption: "Reconstruction · adjusting a placed cluster toward its neighbors",
        zoneId: item.zoneId,
        programId: item.programId,
        clusterId: item.finishedClusterId,
        selectedId: item.occupancyId,
        pose: { id: item.occupancyId, transform: poseBetween(turned, item.transform, 0.55) },
      });
      placeExact(item, Math.min(composeEnd - 40, begin + Math.min(230, composeSpan * 0.62)), "Reconstruction · settling this cluster");
    }
  });

  const developSpan = (developEnd - composeEnd) / Math.max(1, rest.length);
  const deferCount = Math.min(10, Math.max(4, Math.round(rest.length * 0.3)));
  rest.forEach((item, index) => {
    const zone = zoneById.get(item.zoneId);
    const t0 = composeEnd + developSpan * index;
    if (index % 4 === 0) trialBurst(t0, zone, false);
    const begin = index % 4 === 0 ? t0 + 230 : t0;
    const elevated = item.transform.y > (zone?.baseFt ?? item.transform.y) + 6;
    const first = elevated
      ? { ...item.transform, y: zone?.baseFt ?? item.transform.y, rotationY: snapYaw(item.transform.rotationY + 15), x: item.transform.x, z: item.transform.z }
      : poseNear(item.transform, zone, random, 0.55);
    push({
      t: begin,
      caption: elevated
        ? "Reconstruction · setting a cluster down before lifting it into place"
        : "Reconstruction · developing the next relationship",
      zoneId: item.zoneId,
      programId: item.programId,
      clusterId: item.finishedClusterId,
      selectedId: item.occupancyId,
      put: withPose(clone(item), first),
    });
    push({
      t: begin + 70,
      caption: "Reconstruction · moving, rotating, and mirroring a trial",
      zoneId: item.zoneId,
      programId: item.programId,
      clusterId: item.finishedClusterId,
      selectedId: item.occupancyId,
      pose: { id: item.occupancyId, transform: poseNear(first, zone, random, 0.4) },
    });
    if (index >= rest.length - deferCount) deferred.push(item);
    else placeExact(item, Math.min(developEnd - 40, begin + 150), "Reconstruction · locking this cluster to its place");
    const neighbor = saved.find((other) => other.occupancyId !== item.occupancyId && Math.hypot(other.transform.x - item.transform.x, other.transform.z - item.transform.z) < 70);
    if (neighbor && index % 5 === 2) {
      push({
        t: begin + 40,
        caption: "Reconstruction · revisiting a placed cluster",
        zoneId: neighbor.zoneId,
        programId: neighbor.programId,
        clusterId: neighbor.finishedClusterId,
        selectedId: neighbor.occupancyId,
        pose: { id: neighbor.occupancyId, transform: poseNear(neighbor.transform, zoneById.get(neighbor.zoneId), random, 0.35) },
      });
      placeExact(neighbor, begin + 110, "Reconstruction · the cluster reaches its saved pose");
    }
  });

  const fineSpan = (presentAt - 100 - developEnd) / Math.max(1, deferred.length);
  deferred.forEach((item, index) => {
    const t0 = developEnd + fineSpan * index;
    const zone = zoneById.get(item.zoneId);
    push({
      t: t0,
      caption: "Reconstruction · completing the remaining placement",
      zoneId: item.zoneId,
      programId: item.programId,
      clusterId: item.finishedClusterId,
      selectedId: item.occupancyId,
      pose: { id: item.occupancyId, transform: poseBetween(poseNear(item.transform, zone, random, 0.35), item.transform, 0.72) },
    });
    placeExact(item, Math.min(presentAt - 80, t0 + fineSpan * 0.7), "Reconstruction · the cluster reaches its saved pose");
  });
  if (deferred[0]) trialBurst(developEnd + 40, zoneById.get(deferred[0].zoneId), false);

  moves.sort((a, b) => a.t - b.t);
  const site = averageSite(saved);
  const cameras = choreographCameras(moves, zones, site, presentAt);
  const meshKeys = new Map<string, { programId: string; finishedClusterId: string }>();
  for (const item of saved) meshKeys.set(`${item.programId}:${item.finishedClusterId}`, { programId: item.programId, finishedClusterId: item.finishedClusterId });
  for (const move of moves) {
    if (!move.put) continue;
    meshKeys.set(`${move.put.programId}:${move.put.finishedClusterId}`, {
      programId: move.put.programId,
      finishedClusterId: move.put.finishedClusterId,
    });
  }
  const foreignClusterIds = [...new Set([...meshKeys.values()]
    .map((item) => item.finishedClusterId)
    .filter((id) => !saved.some((item) => item.finishedClusterId === id)))];
  const settledMs = moves.reduce((latest, move) => Math.max(latest, move.t), 0);
  return { tuning, moves, cameras, settledMs, target: saved, meshKeys: [...meshKeys.values()], foreignClusterIds };
}

export function frameAt(script: ReconstructionScript, elapsedMs: number): ReconstructionFrame {
  const presentAt = script.tuning.durationMs - script.tuning.holdMs;
  const placed = new Map<string, PlacedCluster>();
  let frame: ReconstructionFrame = {
    occupancy: [],
    selectedId: null,
    zoneId: null,
    programId: null,
    clusterId: null,
    caption: "Reconstruction · empty site",
    camera: cameraAt(script.cameras, elapsedMs),
  };
  for (const move of script.moves) {
    if (move.t > elapsedMs) break;
    if (move.drop) placed.delete(move.drop);
    if (move.put) placed.set(move.put.occupancyId, clone(move.put));
    if (move.pose) {
      const current = placed.get(move.pose.id);
      if (current) placed.set(move.pose.id, withPose(current, move.pose.transform));
    }
    frame = {
      occupancy: [...placed.values()],
      selectedId: move.selectedId,
      zoneId: move.zoneId,
      programId: move.programId,
      clusterId: move.clusterId,
      caption: elapsedMs >= presentAt ? HOLD_CAPTION : move.caption,
      camera: cameraAt(script.cameras, elapsedMs),
    };
  }
  if (elapsedMs >= presentAt) frame.caption = HOLD_CAPTION;
  frame.camera = cameraAt(script.cameras, elapsedMs);
  return frame;
}

function poseField(pose: ClusterSitePose, key: keyof ClusterSitePose) {
  const value = pose[key];
  if (key === "mirror") return value ?? null;
  return value ?? 0;
}

/** Field-by-field check of the saved assembly. An empty list means the frame is that assembly. */
export function reconstructionMismatches(frame: readonly PlacedCluster[], target: readonly PlacedCluster[]) {
  const mismatches: string[] = [];
  if (frame.length !== target.length) mismatches.push(`count ${frame.length} != ${target.length}`);
  const byId = new Map(frame.map((item) => [item.occupancyId, item]));
  for (const saved of target) {
    const live = byId.get(saved.occupancyId);
    if (!live) {
      mismatches.push(`missing ${saved.occupancyId}`);
      continue;
    }
    if (live.finishedClusterId !== saved.finishedClusterId) mismatches.push(`${saved.occupancyId} cluster ${live.finishedClusterId}`);
    if (live.programId !== saved.programId) mismatches.push(`${saved.occupancyId} program ${live.programId}`);
    if (live.zoneId !== saved.zoneId) mismatches.push(`${saved.occupancyId} zone ${live.zoneId}`);
    const fields: (keyof ClusterSitePose)[] = ["x", "y", "z", "rotationY", "rotationX", "rotationZ", "mirror"];
    for (const field of fields) {
      const left = poseField(live.transform, field);
      const right = poseField(saved.transform, field);
      if (typeof left === "number" && typeof right === "number") {
        if (Math.abs(left - right) > 1e-6) mismatches.push(`${saved.occupancyId} ${field}`);
      } else if (left !== right) mismatches.push(`${saved.occupancyId} ${field}`);
    }
  }
  for (const live of frame) {
    if (!target.some((item) => item.occupancyId === live.occupancyId)) mismatches.push(`extra ${live.occupancyId}`);
  }
  return mismatches;
}

export function reconstructionUsesExploration(script: ReconstructionScript) {
  let sawForeign = false;
  let sawDelete = false;
  let sawShift = false;
  let previous = 0;
  const times = [...script.moves.map((move) => move.t), script.tuning.durationMs - script.tuning.holdMs - 100];
  for (const time of times) {
    const frame = frameAt(script, time);
    if (frame.occupancy.some((item) => script.foreignClusterIds.includes(item.finishedClusterId))) sawForeign = true;
    if (frame.occupancy.length < previous) sawDelete = true;
    previous = frame.occupancy.length;
    for (const item of frame.occupancy) {
      const saved = script.target.find((entry) => entry.occupancyId === item.occupancyId);
      if (!saved) continue;
      const mirrorChanged = (item.transform.mirror ?? null) !== (saved.transform.mirror ?? null);
      if (Math.abs(item.transform.y - saved.transform.y) > 0.5 || Math.abs(item.transform.rotationY - saved.transform.rotationY) > 1 || mirrorChanged) {
        sawShift = true;
      }
    }
  }
  const held = reconstructionMismatches(frameAt(script, script.tuning.durationMs - 100).occupancy, script.target);
  return { sawForeign, sawDelete, sawShift, held };
}
