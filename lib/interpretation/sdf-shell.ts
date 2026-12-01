import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import nodePath from "node:path";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh } from "@/lib/skill5/placed-cluster";
import { EXTERIOR_ROOF_STOPPED } from "@/lib/interpretation/pipeline/scope";

export const SDF_SHELL_CONTRACT = "interpretation-sdf-shell-v1" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "sdf-shell.json");

const FROM_ID = "occ-z15--3";
const TO_ID = "occ-z15--5";
const SIDE_ID = "occ-z15--1 / occ-z15--1h";
const SLAB = 0.45;
const THICK = 1.8;
const HEADROOM = 8;
const EDGE = 0.65;
const SHOULDER_REACH = 15;
const DIRECTED_PAIR = ["occ-z15--3", "occ-z15--5"] as const;
type Vec = [number, number, number];
type Operation = {
  id: string;
  kind: "inherited" | "available" | "shell";
  name: string;
  parameters: Record<string, number | string>;
  note: string;
};
type Part = { id: string; positions: string; indices: string };
type Mesh = { positions: Float32Array; indices: Uint32Array };

export type SdfShell = {
  contract: typeof SDF_SHELL_CONTRACT;
  status: "provisional" | "rejected";
  approved: false;
  assemblyId: string;
  chunkId: "working";
  roomId: "private-staff-lobby";
  operations: Operation[];
  parts: Part[];
  finding: string;
  message: string;
  metrics?: Record<string, number | string>;
};

function unpack(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}

function readMesh(programId: string, clusterId: string): Mesh {
  const finalCluster = finalClusterMeshPath(programId, clusterId);
  const finished = path.join(process.cwd(), "data", "skill4", "finished", programId, `${clusterId.replaceAll(":", "__")}.json`);
  const file = existsSync(finalCluster) ? finalCluster : finished;
  const body = JSON.parse(readFileSync(file, "utf8")) as { mesh?: { positions?: string; indices?: string } };
  if (!body.mesh?.positions || !body.mesh.indices) throw new Error(`The mesh for ${clusterId} has no triangles.`);
  const indexBytes = Buffer.from(body.mesh.indices, "base64");
  return {
    positions: unpack(body.mesh.positions),
    indices: new Uint32Array(indexBytes.buffer, indexBytes.byteOffset, Math.floor(indexBytes.byteLength / 4)),
  };
}

function poseOf(occupancyId: string) {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The shell proof needs the selected assembly A07.");
  const record = assembly.occupancy.find((item) => item.occupancyId === occupancyId);
  if (!record) throw new Error(`${occupancyId} is not on A07.`);
  const source = readMesh(record.programId, record.finishedClusterId);
  return { positions: poseFinishedMesh(source.positions, record.transform), indices: source.indices };
}

function facing(from: Mesh, to: Mesh) {
  let best = Infinity;
  let a: Vec = [0, 0, 0];
  let b: Vec = [0, 0, 0];
  const step = 9;
  for (let i = 0; i < from.positions.length; i += 3 * step) {
    const y = from.positions[i + 1];
    if (y < 8 || y > 16) continue;
    for (let j = 0; j < to.positions.length; j += 3 * step) {
      const oy = to.positions[j + 1];
      if (oy < 8 || oy > 16) continue;
      const dx = from.positions[i] - to.positions[j];
      const dz = from.positions[i + 2] - to.positions[j + 2];
      const distance = Math.hypot(dx, dz);
      if (distance < best) {
        best = distance;
        a = [from.positions[i], y, from.positions[i + 2]];
        b = [to.positions[j], oy, to.positions[j + 2]];
      }
    }
  }
  return { distance: best, a, b };
}

function percentile(values: number[], rank: number) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(rank * (sorted.length - 1)))];
}

function fillGaps(values: number[], fallback: number) {
  for (let index = 0; index < values.length; index += 1) {
    if (Number.isFinite(values[index])) continue;
    let previous = index - 1;
    while (previous >= 0 && !Number.isFinite(values[previous])) previous -= 1;
    let next = index + 1;
    while (next < values.length && !Number.isFinite(values[next])) next += 1;
    if (previous >= 0 && next < values.length) {
      const t = (index - previous) / (next - previous);
      values[index] = values[previous] * (1 - t) + values[next] * t;
    } else if (previous >= 0) values[index] = values[previous];
    else if (next < values.length) values[index] = values[next];
    else values[index] = fallback;
  }
}

function smoothSeries(values: number[]) {
  const next = values.slice();
  for (let pass = 0; pass < 3; pass += 1) {
    for (let index = 1; index < values.length - 1; index += 1) {
      next[index] = values[index - 1] * 0.25 + values[index] * 0.5 + values[index + 1] * 0.25;
    }
    values.splice(0, values.length, ...next);
  }
}

type Station = { x: number; z: number; crown: number; half: number; bridge: boolean };

/** Low-frequency crest of one facing shoulder. The raw cluster is not edited. */
function shoulderCrest(positions: Float32Array, otherX: number, otherZ: number): Station[] {
  let best = Infinity;
  let tipX = 0;
  let tipZ = 0;
  for (let index = 0; index < positions.length; index += 9) {
    const y = positions[index + 1];
    if (y < 8 || y > 20) continue;
    const distance = Math.hypot(positions[index] - otherX, positions[index + 2] - otherZ);
    if (distance < best) {
      best = distance;
      tipX = positions[index];
      tipZ = positions[index + 2];
    }
  }
  const raw: { x: number; y: number; z: number }[] = [];
  for (let index = 0; index < positions.length; index += 3) {
    const y = positions[index + 1];
    if (y < 8 || y > 24) continue;
    if (Math.hypot(positions[index] - tipX, positions[index + 2] - tipZ) > SHOULDER_REACH) continue;
    raw.push({ x: positions[index], y, z: positions[index + 2] });
  }
  if (raw.length < 40) return [];
  const heights = raw.map((point) => point.y).sort((a, b) => a - b);
  const cut = heights[Math.floor(heights.length * 0.55)] ?? 12;
  const high = raw.filter((point) => point.y >= cut);
  let meanX = 0;
  let meanZ = 0;
  for (const point of high) {
    meanX += point.x;
    meanZ += point.z;
  }
  meanX /= high.length;
  meanZ /= high.length;
  let xx = 0;
  let xz = 0;
  let zz = 0;
  for (const point of high) {
    const dx = point.x - meanX;
    const dz = point.z - meanZ;
    xx += dx * dx;
    xz += dx * dz;
    zz += dz * dz;
  }
  const trace = xx + zz;
  const root = Math.sqrt(Math.max(0, trace * trace / 4 - (xx * zz - xz * xz)));
  let axisX = xz;
  let axisZ = trace / 2 + root - xx;
  const axisLength = Math.hypot(axisX, axisZ) || 1;
  axisX /= axisLength;
  axisZ /= axisLength;
  if ((tipX - meanX) * axisX + (tipZ - meanZ) * axisZ < 0) {
    axisX = -axisX;
    axisZ = -axisZ;
  }
  const sideX = -axisZ;
  const sideZ = axisX;
  let minU = Infinity;
  let maxU = -Infinity;
  const framed = high.map((point) => {
    const u = (point.x - meanX) * axisX + (point.z - meanZ) * axisZ;
    const v = (point.x - meanX) * sideX + (point.z - meanZ) * sideZ;
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    return { u, v, y: point.y };
  });
  const bins = 6;
  const grouped = Array.from({ length: bins }, () => ({ u: [] as number[], v: [] as number[], y: [] as number[] }));
  for (const point of framed) {
    const index = Math.max(0, Math.min(bins - 1, Math.floor(((point.u - minU) / (maxU - minU || 1)) * bins)));
    grouped[index].u.push(point.u);
    grouped[index].v.push(point.v);
    grouped[index].y.push(point.y);
  }
  const stationU = grouped.map((bin) => (bin.u.length ? bin.u.reduce((sum, value) => sum + value, 0) / bin.u.length : Number.NaN));
  const center = grouped.map((bin) => percentile(bin.v, 0.5) ?? Number.NaN);
  const half = grouped.map((bin) => {
    const low = percentile(bin.v, 0.15);
    const highSide = percentile(bin.v, 0.85);
    return low === null || highSide === null ? Number.NaN : (highSide - low) / 2;
  });
  const crown = grouped.map((bin) => percentile(bin.y, 0.72) ?? Number.NaN);
  fillGaps(stationU, 0);
  fillGaps(center, 0);
  fillGaps(half, 2.5);
  fillGaps(crown, 14);
  smoothSeries(stationU);
  smoothSeries(center);
  smoothSeries(half);
  smoothSeries(crown);
  return stationU.map((u, index) => ({
    x: meanX + u * axisX + center[index] * sideX,
    z: meanZ + u * axisZ + center[index] * sideZ,
    crown: Math.max(HEADROOM, crown[index]),
    half: Math.max(1.6, Math.min(6, half[index])),
    bridge: false,
  }));
}

function leaveTangent(stations: readonly Station[], toward: Station) {
  const tip = stations[stations.length - 1];
  const previous = stations[Math.max(0, stations.length - 2)];
  let crestX = tip.x - previous.x;
  let crestZ = tip.z - previous.z;
  const crest = Math.hypot(crestX, crestZ) || 1;
  crestX /= crest;
  crestZ /= crest;
  let gapX = toward.x - tip.x;
  let gapZ = toward.z - tip.z;
  const gap = Math.hypot(gapX, gapZ) || 1;
  gapX /= gap;
  gapZ /= gap;
  const align = crestX * gapX + crestZ * gapZ;
  const directionX = align > 0.35 ? crestX : gapX;
  const directionZ = align > 0.35 ? crestZ : gapZ;
  const scale = gap * 0.5;
  return { x: directionX * scale, z: directionZ * scale };
}

function bridgeStations(from: Station, to: Station, start: { x: number; z: number }, end: { x: number; z: number }, camber: number): Station[] {
  const steps = 5;
  const stations: Station[] = [];
  for (let step = 1; step < steps; step += 1) {
    const t = step / steps;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    stations.push({
      x: h00 * from.x + h10 * start.x + h01 * to.x + h11 * end.x,
      z: h00 * from.z + h10 * start.z + h01 * to.z + h11 * end.z,
      crown: Math.max(HEADROOM, from.crown * (1 - t) + to.crown * t + camber * Math.sin(Math.PI * t)),
      half: from.half * (1 - t) + to.half * t,
      bridge: true,
    });
  }
  return stations;
}

function projectPath(x: number, z: number, stations: readonly Station[]) {
  let best = Infinity;
  let lateral = Infinity;
  let crown = 0;
  let half = 0;
  let bridge = false;
  let overrun = 0;
  for (let index = 0; index < stations.length - 1; index += 1) {
    const start = stations[index];
    const end = stations[index + 1];
    const dx = end.x - start.x;
    const dz = end.z - start.z;
    const length2 = dx * dx + dz * dz;
    if (length2 < 1e-6) continue;
    const length = Math.sqrt(length2);
    const t = ((x - start.x) * dx + (z - start.z) * dz) / length2;
    const clamped = Math.max(0, Math.min(1, t));
    const px = start.x + dx * clamped;
    const pz = start.z + dz * clamped;
    const distance = Math.hypot(x - px, z - pz);
    if (distance >= best) continue;
    best = distance;
    const tx = dx / length;
    const tz = dz / length;
    lateral = Math.abs((x - px) * -tz + (z - pz) * tx);
    crown = start.crown * (1 - clamped) + end.crown * clamped;
    half = start.half * (1 - clamped) + end.half * clamped;
    bridge = start.bridge || end.bridge;
    overrun = index === 0 && t < 0 ? -t * length : index === stations.length - 2 && t > 1 ? (t - 1) * length : 0;
  }
  return { lateral, crown, half, bridge, overrun };
}

function writeShell(document: SdfShell) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(document)}\n`, "utf8");
  rmSync(FILE, { force: true });
  renameSync(temporary, FILE);
  return document;
}

function isShell(value: unknown): value is SdfShell {
  if (!value || typeof value !== "object") return false;
  const body = value as SdfShell;
  return body.contract === SDF_SHELL_CONTRACT && body.approved === false && Array.isArray(body.operations) && Array.isArray(body.parts);
}

export function readSdfShell(): SdfShell | null {
  if (!existsSync(FILE)) return null;
  const parsed = JSON.parse(readFileSync(FILE, "utf8")) as unknown;
  if (!isShell(parsed)) throw new Error("The SDF shell is not a provisional draft.");
  return parsed;
}

export async function rebuildSdfShell(delta = 0) {
  void delta;
  throw new Error(EXTERIOR_ROOF_STOPPED);
  const existing = readSdfShell();
  const saved = Number(existing?.operations.find((item) => item.id === "span")?.parameters.camberFt ?? 0);
  const camber = Math.max(-1.5, Math.min(3, (Number.isFinite(saved) ? saved : 0) + delta));
  return createSdfShell(true, camber);
}

export async function createSdfShell(force = false, camberFt = 0) {
  if (!force && existsSync(FILE)) {
    const existing = readSdfShell();
    if (existing?.status === "provisional") return existing;
  }
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The shell proof needs the selected assembly A07.");
  const from = poseOf(FROM_ID);
  const to = poseOf(TO_ID);
  const link = facing(from, to);
  if (!Number.isFinite(link.distance)) throw new Error("The staff span between occ-z15--3 and occ-z15--5 was not found.");
  const fromCrest = shoulderCrest(from.positions, link.b[0], link.b[2]);
  const toCrest = shoulderCrest(to.positions, link.a[0], link.a[2]);
  if (fromCrest.length < 2 || toCrest.length < 2) throw new Error("The facing shoulders did not yield a crest. No roof was saved.");
  const fromTip = fromCrest[fromCrest.length - 1];
  const toTip = toCrest[toCrest.length - 1];
  const path = [
    ...fromCrest,
    ...bridgeStations(fromTip, toTip, leaveTangent(fromCrest, toTip), { x: -leaveTangent(toCrest, fromTip).x, z: -leaveTangent(toCrest, fromTip).z }, camberFt),
    ...[...toCrest].reverse(),
  ];
  const field = (x: number, y: number, z: number) => {
    const hit = projectPath(x, z, path);
    if (!Number.isFinite(hit.lateral)) return -1;
    const across = hit.half - hit.lateral;
    let solid = Math.min(1.2 - hit.overrun, across, y - hit.crown, hit.crown + THICK - y);
    if (hit.bridge && across > 0) {
      const reserved = Math.min(across - 0.4, HEADROOM - y);
      if (reserved > 0) solid = Math.min(solid, -reserved);
    }
    return solid;
  };
  const crownPeak = Math.max(...path.map((station) => station.crown));
  const started = Date.now();
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const margin = Math.max(...path.map((station) => station.half)) + 2;
  const bounds = {
    min: [Math.min(...path.map((station) => station.x)) - margin, Math.min(...path.map((station) => station.crown)) - 1, Math.min(...path.map((station) => station.z)) - margin] as Vec,
    max: [Math.max(...path.map((station) => station.x)) + margin, crownPeak + THICK + 1, Math.max(...path.map((station) => station.z)) + margin] as Vec,
  };
  const shell = wasm.Manifold.levelSet((point: Vec) => field(point[0], point[1], point[2]), bounds, EDGE);
  const seconds = (Date.now() - started) / 1000;
  const status = shell.status();
  if (status !== "NoError") {
    shell.delete();
    throw new Error(`levelSet status ${status}. No shell was saved.`);
  }
  const mesh = shell.getMesh();
  const stride = mesh.numProp || 3;
  const count = mesh.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  let minY = Infinity;
  let maxY = -Infinity;
  let buried = 0;
  let attached = 0;
  let lowWalk = 0;
  for (let index = 0; index < count; index += 1) {
    const x = mesh.vertProperties[index * stride];
    const y = mesh.vertProperties[index * stride + 1];
    const z = mesh.vertProperties[index * stride + 2];
    positions[index * 3] = x;
    positions[index * 3 + 1] = y;
    positions[index * 3 + 2] = z;
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    const placed = projectPath(x, z, path);
    if (placed.bridge && placed.lateral < placed.half && y > SLAB + 0.2 && y < HEADROOM) lowWalk += 1;
    if (!placed.bridge && placed.lateral < placed.half && Math.abs(y - placed.crown) < 0.45) attached += 1;
    if (placed.lateral < placed.half && y < placed.crown - 0.4) buried += 1;
  }
  const bridgeMid = path.find((station) => station.bridge) ?? fromTip;
  const center = field(bridgeMid.x, 4, bridgeMid.z);
  const crownField = field(bridgeMid.x, bridgeMid.crown + THICK / 2, bridgeMid.z);
  let tight = Infinity;
  let conflicts = 0;
  for (const source of [from, to]) {
    for (let index = 0; index < source.positions.length; index += 9) {
      const y = source.positions[index + 1];
      if (y >= HEADROOM) continue;
      const placed = projectPath(source.positions[index], source.positions[index + 2], path);
      if (!placed.bridge || placed.lateral > placed.half) continue;
      conflicts += 1;
      tight = Math.min(tight, HEADROOM - y);
    }
  }
  const shoulders = path.filter((station) => !station.bridge);
  const minSoffit = Math.min(...path.map((station) => station.crown));
  shell.delete();
  const trianglesOut = mesh.triVerts.length / 3;
  const part: Part = {
    id: "shell",
    positions: Buffer.from(positions.buffer).toString("base64"),
    indices: Buffer.from(mesh.triVerts.buffer, mesh.triVerts.byteOffset, mesh.triVerts.byteLength).toString("base64"),
  };
  const gapFt = Math.round(link.distance * 10) / 10;
  const crownRange = Math.max(...path.map((station) => station.crown)) - minSoffit;
  const halfRange = Math.max(...shoulders.map((station) => station.half)) - Math.min(...shoulders.map((station) => station.half));
  const chordX = toTip.x - fromTip.x;
  const chordZ = toTip.z - fromTip.z;
  const chord = Math.hypot(chordX, chordZ) || 1;
  const bow = Math.max(0, ...path.filter((station) => station.bridge).map((station) => {
    const t = Math.max(0, Math.min(1, ((station.x - fromTip.x) * chordX + (station.z - fromTip.z) * chordZ) / (chord * chord)));
    return Math.hypot(station.x - (fromTip.x + chordX * t), station.z - (fromTip.z + chordZ * t));
  }));
  const swingOf = (stations: readonly Station[]) => {
    const start = stations[0];
    const end = stations[stations.length - 1];
    const dx = end.x - start.x;
    const dz = end.z - start.z;
    const length2 = dx * dx + dz * dz || 1;
    return Math.max(...stations.map((station) => {
      const t = Math.max(0, Math.min(1, ((station.x - start.x) * dx + (station.z - start.z) * dz) / length2));
      return Math.hypot(station.x - (start.x + dx * t), station.z - (start.z + dz * t));
    }));
  };
  const crestSwing = Math.max(swingOf(fromCrest), swingOf(toCrest));
  const staffFile = nodePath.join(process.cwd(), "data", "interpretation", "staff-decisions.json");
  const staffGap = existsSync(staffFile)
    ? (JSON.parse(readFileSync(staffFile, "utf8")) as { operations?: Array<{ id: string; parameters?: Record<string, number | string> }> }).operations?.find((item) => item.id.includes(FROM_ID) && item.id.includes(TO_ID))
    : undefined;
  const recordedScore = staffGap?.parameters?.coverScore;
  const recordedClass = staffGap?.parameters?.availability ?? "unrecorded";
  const finding = lowWalk > 0
    ? `Shoulder growth on ${DIRECTED_PAIR.join(" / ")} is one sheet, but ${lowWalk} vertices enter the walk below ${HEADROOM} ft. A07 is unchanged.`
    : `Shoulder growth on ${DIRECTED_PAIR.join(" / ")}. The sheet follows the smoothed facing crests: crown varies ${crownRange.toFixed(1)} ft, shoulder width varies ${(halfRange * 2).toFixed(1)} ft, and a crest swings ${crestSwing.toFixed(1)} ft off a straight axis. The bridge bows ${bow.toFixed(1)} ft off the straight chord across ${gapFt} ft. Soffit stays at or above ${minSoffit.toFixed(1)} ft. A07 is not edited.`;
  const document: SdfShell = {
    contract: SDF_SHELL_CONTRACT,
    status: "provisional",
    approved: false,
    assemblyId: assembly.assemblyId,
    chunkId: "working",
    roomId: "private-staff-lobby",
    operations: [
      {
        id: "ground",
        kind: "inherited",
        name: "Ground floor",
        parameters: { elevationFt: 0, slabFt: SLAB, source: "zoning-union" },
        note: "The zoning floor stays. This roof does not redraw it. Clearance under 8 ft is reported, not cut out of the floor.",
      },
      {
        id: "span",
        kind: "shell",
        name: "Staff roof",
        parameters: {
          pair: `${FROM_ID} / ${TO_ID}`,
          choice: "designer",
          override: "no",
          gapFt,
          soffitFt: Math.round(minSoffit * 10) / 10,
          crownFt: Math.round(crownPeak * 10) / 10,
          crownRangeFt: Math.round(crownRange * 10) / 10,
          widthRangeFt: Math.round(halfRange * 2 * 10) / 10,
          bowFt: Math.round(bow * 10) / 10,
          crestSwingFt: Math.round(crestSwing * 10) / 10,
          camberFt: Math.round(camberFt * 10) / 10,
          thicknessFt: THICK,
          edgeFt: EDGE,
          availability: String(recordedClass),
          coverScore: typeof recordedScore === "number" ? recordedScore : "unrecorded",
        },
        note: `Decision and mesh stay separate. The designer selected ${FROM_ID} / ${TO_ID}. Solid–void class ${recordedClass}. Cover score ${recordedScore ?? "unrecorded"} is recorded and does not remove this roof. The sheet is the smoothed shoulder crest plus the bridge those ends justify. Headroom is held at ${HEADROOM} ft. The cached void skin is not an input. Raise crown and Lower crown change only the bridge camber. Reject hides the roof. A07 stays as saved.`,
      },
      {
        id: "side-gap",
        kind: "available",
        name: "West gap",
        parameters: { gapFt: 27, pair: SIDE_ID, choice: "not this roof" },
        note: "This chord is not the selected roof.",
      },
    ],
    parts: [part],
    finding,
    message: "Provisional directed roof. Not approved. A07 is unchanged.",
    metrics: {
      status,
      seconds: Math.round(seconds * 10) / 10,
      triangles: trianglesOut,
      vertices: count,
      gapFt,
      soffitFt: Math.round(minSoffit * 10) / 10,
      thicknessFt: THICK,
      camberFt: Math.round(camberFt * 10) / 10,
      crownRangeFt: Math.round(crownRange * 10) / 10,
      widthRangeFt: Math.round(halfRange * 2 * 10) / 10,
      bowFt: Math.round(bow * 10) / 10,
      crestSwingFt: Math.round(crestSwing * 10) / 10,
      minY: Math.round(minY * 100) / 100,
      maxY: Math.round(maxY * 100) / 100,
      walkIntrusions: lowWalk,
      attachedVertices: attached,
      centerField: Math.round(center * 100) / 100,
      crownField: Math.round(crownField * 100) / 100,
      clearanceConflicts: conflicts,
      missingHeadroomFt: Number.isFinite(tight) ? Math.round(tight * 10) / 10 : "none",
      buriedSamples: buried,
    },
  };
  const hash = createHash("sha1").update(part.positions).digest("hex");
  document.message = `${document.message} Ref ${hash.slice(0, 10)}.`;
  return writeShell(document);
}

export async function updateSdfShell(input: { action?: unknown }) {
  if (input.action === "raise" || input.action === "lower" || input.action === "restore") {
    throw new Error(EXTERIOR_ROOF_STOPPED);
  }
  const document = readSdfShell();
  if (!document) throw new Error("No SDF shell is saved.");
  if (input.action === "reject") document.status = "rejected";
  else throw new Error(EXTERIOR_ROOF_STOPPED);
  document.approved = false;
  document.message = EXTERIOR_ROOF_STOPPED;
  return writeShell(document);
}
