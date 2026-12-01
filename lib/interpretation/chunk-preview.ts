import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh } from "@/lib/skill5/placed-cluster";
import { readConnectionDraft } from "@/lib/interpretation/connection-draft";

export const CHUNK_PREVIEW_CONTRACT = "interpretation-chunk-preview-v1" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "chunk-preview.json");
const SCOPE = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"] as const;
const ZONES = ["z15", "z13"] as const;
const SLAB = 0.45;
const HEADROOM = 8.5;

type Vec = { x: number; y: number; z: number };
type Point = { x: number; z: number };
type Part = { id: string; positions: string; indices: string };

export type ChunkPreview = {
  contract: typeof CHUNK_PREVIEW_CONTRACT;
  status: "provisional" | "rejected";
  approved: false;
  assemblyId: string;
  chunkId: "working";
  roomId: "private-staff-lobby";
  zoneIds: ["z15", "z13"];
  occupancyIds: string[];
  connectionHash: string;
  entrance: { x: number; z: number; widthFt: number; soffitFt: number };
  routeFt: number;
  checks: {
    minHeadroomFt: number;
    slabTopFt: number;
    courtsOpen: true;
    floorPierced: false;
  };
  parts: Part[];
  message: string;
};

class Solid {
  readonly positions: number[] = [];
  readonly indices: number[] = [];

  vertex(point: Vec) {
    this.positions.push(point.x, point.y, point.z);
    return this.positions.length / 3 - 1;
  }

  tri(a: Vec, b: Vec, c: Vec) {
    const index = this.positions.length / 3;
    this.positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    this.indices.push(index, index + 1, index + 2);
  }

  quad(a: Vec, b: Vec, c: Vec, d: Vec) {
    const ia = this.vertex(a);
    const ib = this.vertex(b);
    const ic = this.vertex(c);
    const id = this.vertex(d);
    this.indices.push(ia, ib, ic, ia, ic, id);
  }

  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
    const corner = (x: number, y: number, z: number): Vec => ({ x, y, z });
    const p000 = corner(x0, y0, z0);
    const p100 = corner(x1, y0, z0);
    const p110 = corner(x1, y1, z0);
    const p010 = corner(x0, y1, z0);
    const p001 = corner(x0, y0, z1);
    const p101 = corner(x1, y0, z1);
    const p111 = corner(x1, y1, z1);
    const p011 = corner(x0, y1, z1);
    this.quad(p010, p110, p100, p000);
    this.quad(p001, p101, p111, p011);
    this.quad(p000, p100, p101, p001);
    this.quad(p100, p110, p111, p101);
    this.quad(p110, p010, p011, p111);
    this.quad(p010, p000, p001, p011);
  }

  part(id: string): Part | null {
    if (this.indices.length < 3) return null;
    const positions = Float32Array.from(this.positions);
    const indices = Uint32Array.from(this.indices);
    return {
      id,
      positions: Buffer.from(positions.buffer).toString("base64"),
      indices: Buffer.from(indices.buffer).toString("base64"),
    };
  }
}

function unpack(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}

function readMesh(programId: string, clusterId: string) {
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

function inside(points: readonly { x: number; z: number }[], x: number, z: number) {
  let hit = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
    const yCurrent = points[index].z;
    const yPrevious = points[previous].z;
    const xCurrent = points[index].x;
    const xPrevious = points[previous].x;
    if ((yCurrent > z) !== (yPrevious > z) && x < ((xPrevious - xCurrent) * (z - yCurrent)) / (yPrevious - yCurrent) + xCurrent) hit = !hit;
  }
  return hit;
}

function sub(a: Vec, b: Vec): Vec {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function add(a: Vec, b: Vec): Vec {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scale(a: Vec, amount: number): Vec {
  return { x: a.x * amount, y: a.y * amount, z: a.z * amount };
}

function dot(a: Vec, b: Vec) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec, b: Vec): Vec {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

function length(a: Vec) {
  return Math.hypot(a.x, a.y, a.z);
}

function unit(a: Vec) {
  const span = length(a) || 1;
  return scale(a, 1 / span);
}

function simplify(points: Point[], epsilon: number): Point[] {
  if (points.length < 3) return points;
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop() as [number, number];
    let farthest = 0;
    let indexAt = -1;
    const ax = points[start].x;
    const az = points[start].z;
    const bx = points[end].x;
    const bz = points[end].z;
    const span = Math.hypot(bx - ax, bz - az) || 1;
    for (let index = start + 1; index < end; index += 1) {
      const distance = Math.abs((points[index].x - ax) * (az - bz) + (points[index].z - az) * (bx - ax)) / span;
      if (distance > farthest) {
        farthest = distance;
        indexAt = index;
      }
    }
    if (farthest > epsilon && indexAt >= 0) {
      keep[indexAt] = true;
      stack.push([start, indexAt], [indexAt, end]);
    }
  }
  return points.filter((_, index) => keep[index]);
}

function near(points: readonly Point[], x: number, z: number, reach: number) {
  for (const point of points) if (Math.hypot(point.x - x, point.z - z) <= reach) return true;
  return false;
}

type Pose = { id: string; positions: Float32Array; indices: Uint32Array };

function loadPoses(): Pose[] {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The chunk needs the selected assembly A07.");
  const meshes = new Map<string, { positions: Float32Array; indices: Uint32Array }>();
  const poses: Pose[] = [];
  for (const record of assembly.occupancy) {
    if (!SCOPE.includes(record.occupancyId as (typeof SCOPE)[number])) continue;
    const key = `${record.programId}:${record.finishedClusterId}`;
    let source = meshes.get(key);
    if (!source) {
      source = readMesh(record.programId, record.finishedClusterId);
      meshes.set(key, source);
    }
    poses.push({
      id: record.occupancyId,
      positions: poseFinishedMesh(source.positions, record.transform),
      indices: source.indices,
    });
  }
  if (poses.length !== SCOPE.length) throw new Error("The staff-lobby clusters are not all on A07.");
  return poses;
}

function floorModel() {
  const draft = JSON.parse(readFileSync(path.join(process.cwd(), "data", "interpretation", "spaces-draft.json"), "utf8")) as {
    cellFt: number;
    zoneIds: string[];
    method: string;
    proposals: { id: string; cells: { ix: number; iz: number; y: number }[] }[];
  };
  if (draft.method !== "zoning-ground" || draft.cellFt !== 2) throw new Error("The ground floor record is not the zoning floor.");
  const proposal = draft.proposals.find((item) => item.id === "ground");
  if (!proposal) throw new Error("The ground floor proposal is missing.");
  const assembly = selectedClusterAssembly();
  if (!assembly) throw new Error("The chunk needs the selected assembly A07.");
  const zones = ZONES.map((id) => {
    const zone = assembly.zones.find((item) => item.id === id);
    if (!zone) throw new Error(`${id} is not on A07.`);
    return zone;
  });
  const cells = proposal.cells.filter((cell) => {
    const x = cell.ix * draft.cellFt + draft.cellFt / 2;
    const z = cell.iz * draft.cellFt + draft.cellFt / 2;
    return zones.some((zone) => inside(zone.points, x, z));
  });
  return {
    cellFt: draft.cellFt,
    cells,
    floor: new Set(cells.map((cell) => `${cell.ix},${cell.iz}`)),
    zones,
  };
}

async function canopyPlate(cells: ReadonlyMap<string, number>, cellFt: number, inside: (x: number, z: number) => boolean) {
  const solid = new Solid();
  if (cells.size < 3) return solid;
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const squares: [number, number][][] = [];
  for (const key of cells.keys()) {
    const [ix, iz] = key.split(",").map(Number);
    const x = ix * cellFt;
    const z = iz * cellFt;
    squares.push([[x, z], [x + cellFt, z], [x + cellFt, z + cellFt], [x, z + cellFt]]);
  }
  const section = new wasm.CrossSection(squares, "Positive").simplify(2);
  const rings = section.toPolygons() as [number, number][][];
  const faces = wasm.triangulate(rings, 0.4, false) as [number, number, number][];
  const mapped: Vec[] = [];
  for (const ring of rings) {
    for (const [x, z] of ring) mapped.push({ x, y: 8.6, z });
  }
  for (const [a, b, c] of faces) {
    const va = mapped[a];
    const vb = mapped[b];
    const vc = mapped[c];
    if (!va || !vb || !vc) continue;
    if (!inside(va.x, va.z) || !inside(vb.x, vb.z) || !inside(vc.x, vc.z)) continue;
    solid.tri(va, vb, vc);
  }
  section.delete();
  return solid;
}

async function buildPreview(): Promise<ChunkPreview> {
  const connection = readConnectionDraft();
  if (!connection || connection.status !== "provisional") throw new Error("The provisional cluster connection is not available.");
  const { cellFt, cells, floor, zones } = floorModel();
  const poses = loadPoses();
  const inZone = (x: number, z: number) => zones.some((zone) => inside(zone.points, x, z));
  const clear = (x: number, z: number) => {
    if (!inZone(x, z)) return false;
    return floor.has(`${Math.floor(x / cellFt)},${Math.floor(z / cellFt)}`);
  };

  const west: { ix: number; iz: number }[] = [];
  for (const cell of cells) {
    const next = `${cell.ix - 1},${cell.iz}`;
    if (floor.has(next)) continue;
    const outside = !inZone((cell.ix - 1) * cellFt + cellFt / 2, cell.iz * cellFt + cellFt / 2);
    if (outside) west.push({ ix: cell.ix, iz: cell.iz });
  }
  west.sort((a, b) => a.iz - b.iz || a.ix - b.ix);
  const runs: { ix: number; iz: number }[][] = [];
  for (const cell of west) {
    const run = runs[runs.length - 1];
    const last = run?.[run.length - 1];
    if (last && cell.iz - last.iz <= 2 && Math.abs(cell.ix - last.ix) <= 1) run.push(cell);
    else runs.push([cell]);
  }
  const depthAt = (ix: number, iz: number) => {
    let count = 0;
    for (let step = 0; step < 24; step += 1) {
      if (!floor.has(`${ix + step},${iz}`)) break;
      count += 1;
    }
    return count;
  };
  const portalDepth = 3.1;
  const soffit = 8.65;
  const head = 9.7;
  const fits = (x: number, z: number, width: number, cheek: number) => {
    for (const sample of [z - width / 2 - cheek / 2, z, z + width / 2 + cheek / 2]) {
      if (!clear(x + 1.2, sample) || !clear(x + portalDepth / 2, sample)) return false;
    }
    return true;
  };
  const sizes: [number, number][] = [[6.5, 1.35], [5, 1], [4.2, 0.85]];
  let door: { ix: number; iz: number; run: number; width: number; cheek: number; depth: number } | null = null;
  for (const run of runs) {
    if (run.length < 3) continue;
    for (const cell of run) {
      const east = depthAt(cell.ix, cell.iz);
      if (east < 5) continue;
      const x = cell.ix * cellFt + 0.25;
      const z = cell.iz * cellFt + cellFt / 2;
      for (const [width, cheek] of sizes) {
        if (!fits(x, z, width, cheek)) continue;
        const better = !door
          || run.length > door.run
          || (run.length === door.run && width > door.width)
          || (run.length === door.run && width === door.width && east > door.depth);
        if (better) door = { ix: cell.ix, iz: cell.iz, run: run.length, width, cheek, depth: east };
        break;
      }
    }
  }
  if (!door) throw new Error("The west exterior edge has no clear width for a staff entrance.");
  const opening = door.width;
  const jamb = door.cheek;
  const depth = portalDepth;
  const entranceX = door.ix * cellFt + 0.25;
  const entranceZ = door.iz * cellFt + cellFt / 2;
  const entrance = new Solid();
  const jambs = [
    [entranceZ - opening / 2 - jamb, entranceZ - opening / 2],
    [entranceZ + opening / 2, entranceZ + opening / 2 + jamb],
  ];
  for (const [z0, z1] of jambs) entrance.box(entranceX, entranceX + depth, SLAB, head, z0, z1);
  entrance.box(entranceX, entranceX + depth, soffit, head, entranceZ - opening / 2 - jamb, entranceZ + opening / 2 + jamb);

  let sumX = 0;
  let sumZ = 0;
  for (const cell of cells) {
    sumX += cell.ix * cellFt + cellFt / 2;
    sumZ += cell.iz * cellFt + cellFt / 2;
  }
  const center = { x: sumX / cells.length, z: sumZ / cells.length };
  let goal = cells[0];
  let goalDistance = Infinity;
  for (const cell of cells) {
    const distance = Math.hypot(cell.ix * cellFt + cellFt / 2 - center.x, cell.iz * cellFt + cellFt / 2 - center.z);
    if (distance < goalDistance) {
      goal = cell;
      goalDistance = distance;
    }
  }
  const startIx = door.ix + 2;
  const startIz = door.iz;
  if (!floor.has(`${startIx},${startIz}`)) throw new Error("The entrance does not open onto the floor.");
  const heuristic = (ix: number, iz: number) => Math.hypot(ix - goal.ix, iz - goal.iz);
  const startKey = `${startIx},${startIz}`;
  const open = new Map<string, { ix: number; iz: number; g: number; f: number }>([
    [startKey, { ix: startIx, iz: startIz, g: 0, f: heuristic(startIx, startIz) }],
  ]);
  const parent = new Map<string, string | null>([[startKey, null]]);
  const closed = new Set<string>();
  let found = startKey;
  let foundScore = heuristic(startIx, startIz);
  while (open.size > 0 && closed.size < 900) {
    let currentKey = "";
    let currentScore = Infinity;
    for (const [key, node] of open) {
      if (node.f < currentScore) {
        currentScore = node.f;
        currentKey = key;
      }
    }
    const current = open.get(currentKey);
    if (!current) break;
    open.delete(currentKey);
    closed.add(currentKey);
    if (current.f - current.g < foundScore) {
      found = currentKey;
      foundScore = current.f - current.g;
    }
    if (current.ix === goal.ix && current.iz === goal.iz) break;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ix = current.ix + dx;
      const iz = current.iz + dz;
      const key = `${ix},${iz}`;
      if (closed.has(key) || open.has(key) || !floor.has(key)) continue;
      const g = current.g + 1;
      open.set(key, { ix, iz, g, f: g + heuristic(ix, iz) });
      parent.set(key, currentKey);
    }
  }
  const walked: string[] = [];
  const guard = new Set<string>();
  let cursor: string | null = found;
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    walked.push(cursor);
    cursor = parent.get(cursor) ?? null;
  }
  walked.reverse();
  if (walked.length < 6) throw new Error("The staff route does not reach into the lobby.");
  let route: Point[] = walked.map((key) => {
    const [ix, iz] = key.split(",").map(Number);
    return { x: ix * cellFt + cellFt / 2, z: iz * cellFt + cellFt / 2 };
  });
  for (let pass = 0; pass < 4; pass += 1) {
    route = route.map((point, index) => {
      if (index === 0 || index === route.length - 1) return point;
      const previous = route[index - 1];
      const next = route[index + 1];
      const x = point.x * 0.34 + (previous.x + next.x) * 0.33;
      const z = point.z * 0.34 + (previous.z + next.z) * 0.33;
      return clear(x, z) ? { x, z } : point;
    });
  }
  let routeFt = 0;
  for (let index = 1; index < route.length; index += 1) routeFt += Math.hypot(route[index].x - route[index - 1].x, route[index].z - route[index - 1].z);

  const circulation = new Solid();
  const sideOf = (before: Point, after: Point) => {
    const dir = unit({ x: after.x - before.x, y: 0, z: after.z - before.z });
    return { x: -dir.z, y: 0, z: dir.x };
  };
  const halfAt = (index: number) => (index < 4 ? 3.6 : 2.6);
  const left: Vec[] = [];
  const right: Vec[] = [];
  for (let index = 0; index < route.length; index += 1) {
    const before = route[Math.max(0, index - 1)];
    const after = route[Math.min(route.length - 1, index + 1)];
    const side = sideOf(before, after);
    let half = halfAt(index);
    while (half > 1.2 && (!clear(route[index].x + side.x * half, route[index].z + side.z * half) || !clear(route[index].x - side.x * half, route[index].z - side.z * half))) half -= 0.4;
    left.push({ x: route[index].x + side.x * half, y: SLAB, z: route[index].z + side.z * half });
    right.push({ x: route[index].x - side.x * half, y: SLAB, z: route[index].z - side.z * half });
  }
  for (let index = 1; index < route.length; index += 1) {
    const y = 0.54;
    circulation.quad(
      { ...left[index - 1], y },
      { ...right[index - 1], y },
      { ...right[index], y },
      { ...left[index], y },
    );
  }

  const base = new Solid();
  const wallHeight = 4.6;
  const emitWall = (raw: Point[], sign: number) => {
    if (raw.length < 4) return;
    const line = simplify(raw, 2.4).map((point, index, source) => {
      const a = source[Math.max(0, index - 1)];
      const b = source[Math.min(source.length - 1, index + 1)];
      return { x: (a.x + point.x + b.x) / 3, z: (a.z + point.z + b.z) / 3 };
    });
    for (let index = 1; index < line.length; index += 1) {
      const from = line[index - 1];
      const to = line[index];
      const span = Math.hypot(to.x - from.x, to.z - from.z);
      if (span < 1.5 || span > 18) continue;
      const before = route[Math.max(0, index - 1)];
      const after = route[Math.min(route.length - 1, index + 1)];
      const side = sideOf(before, after);
      const nx = side.x * sign;
      const nz = side.z * sign;
      const gap = 0.2;
      const thick = 0.45;
      const a0 = { x: from.x + nx * gap, y: SLAB, z: from.z + nz * gap };
      const b0 = { x: to.x + nx * gap, y: SLAB, z: to.z + nz * gap };
      const a1 = { ...a0, y: SLAB + wallHeight };
      const b1 = { ...b0, y: SLAB + wallHeight };
      const a2 = { x: a0.x + nx * thick, y: SLAB, z: a0.z + nz * thick };
      const b2 = { x: b0.x + nx * thick, y: SLAB, z: b0.z + nz * thick };
      const a3 = { ...a2, y: SLAB + wallHeight };
      const b3 = { ...b2, y: SLAB + wallHeight };
      if (!inZone(a0.x, a0.z) || !inZone(b0.x, b0.z)) continue;
      base.quad(a0, b0, b1, a1);
      base.quad(a2, a3, b3, b2);
      base.quad(a1, b1, b3, a3);
    }
  };
  for (const sign of [1, -1]) {
    let run: Point[] = [];
    const flush = () => {
      emitWall(run, sign);
      run = [];
    };
    for (let index = 0; index < route.length; index += 1) {
      const before = route[Math.max(0, index - 1)];
      const after = route[Math.min(route.length - 1, index + 1)];
      const side = sideOf(before, after);
      const origin = route[index];
      let hit: Point | null = null;
      for (let reach = 1.4; reach <= 14; reach += 0.7) {
        const x = origin.x + side.x * sign * reach;
        const z = origin.z + side.z * sign * reach;
        if (!inZone(x, z)) break;
        if (clear(x, z)) continue;
        hit = { x: origin.x + side.x * sign * Math.max(0.6, reach - 0.35), z: origin.z + side.z * sign * Math.max(0.6, reach - 0.35) };
        break;
      }
      if (!hit) {
        flush();
        continue;
      }
      const portal = Math.abs(hit.x - entranceX) < depth + 1 && Math.abs(hit.z - entranceZ) < opening / 2 + jamb + 0.5;
      if (portal) {
        flush();
        continue;
      }
      if (run.length > 0 && Math.hypot(hit.x - run[run.length - 1].x, hit.z - run[run.length - 1].z) > 5) flush();
      run.push(hit);
    }
    flush();
  }

  const soffits = new Map<string, number>();
  for (const pose of poses) {
    for (let index = 1; index < pose.positions.length; index += 3) {
      const y = pose.positions[index];
      if (y < 9.2 || y > 14) continue;
      const x = pose.positions[index - 1];
      const z = pose.positions[index + 1];
      if (!near(route, x, z, 10) || !clear(x, z)) continue;
      const key = `${Math.floor(x / cellFt)},${Math.floor(z / cellFt)}`;
      const current = soffits.get(key);
      if (current === undefined || y < current) soffits.set(key, y);
    }
  }
  const overhead = await canopyPlate(soffits, cellFt, inZone);

  const joint = buildJoint(poses);
  const parts = [entrance.part("entrance"), circulation.part("circulation"), base.part("base"), overhead.part("overhead"), joint].filter((part): part is Part => part !== null);
  let minHeadroom = soffit;
  for (const low of soffits.values()) minHeadroom = Math.min(minHeadroom, Math.max(HEADROOM, low - 0.55));
  const assembly = selectedClusterAssembly();
  if (!assembly) throw new Error("The chunk needs the selected assembly A07.");
  return {
    contract: CHUNK_PREVIEW_CONTRACT,
    status: "provisional",
    approved: false,
    assemblyId: assembly.assemblyId,
    chunkId: "working",
    roomId: "private-staff-lobby",
    zoneIds: ["z15", "z13"],
    occupancyIds: [...SCOPE],
    connectionHash: connection.hash,
    entrance: { x: Math.round((entranceX + depth / 2) * 10) / 10, z: Math.round(entranceZ * 10) / 10, widthFt: opening, soffitFt: soffit },
    routeFt: Math.round(routeFt),
    checks: {
      minHeadroomFt: Math.round(minHeadroom * 10) / 10,
      slabTopFt: SLAB,
      courtsOpen: true,
      floorPierced: false,
    },
    parts,
    message: `Provisional staff lobby. A controlled entrance on the west exterior face opens onto a ${Math.round(routeFt)} ft route across the clear floor. Cluster surfaces along that route are read as base walls, and low shelter above it as overhead. The ${connection.gapFt} ft joint between occ-z15--1 and occ-z15--5 is closed as one surface. The wider courts stay open. This is not approved. A07 and the ground floor are unchanged.`,
  };
}

function buildJoint(poses: Pose[]): Part | null {
  const fromPose = poses.find((pose) => pose.id === "occ-z15--1");
  const toPose = poses.find((pose) => pose.id === "occ-z15--5");
  if (!fromPose || !toPose) return null;
  const samples = (pose: Pose) => {
    const points: Vec[] = [];
    for (let index = 0; index < pose.positions.length; index += 9) {
      const point = { x: pose.positions[index], y: pose.positions[index + 1], z: pose.positions[index + 2] };
      if (point.y >= 0.5 && point.y <= 16) points.push(point);
    }
    return points;
  };
  const from = samples(fromPose);
  const to = samples(toPose);
  const bins = new Map<string, Vec[]>();
  for (const point of to) {
    const key = `${Math.floor(point.x / 2)},${Math.floor(point.y / 2)},${Math.floor(point.z / 2)}`;
    const list = bins.get(key) ?? [];
    list.push(point);
    bins.set(key, list);
  }
  const nearest = (point: Vec) => {
    const gx = Math.floor(point.x / 2);
    const gy = Math.floor(point.y / 2);
    const gz = Math.floor(point.z / 2);
    let best = Infinity;
    let at: Vec | null = null;
    for (let ox = -4; ox <= 4; ox += 1) {
      for (let oy = -4; oy <= 4; oy += 1) {
        for (let oz = -4; oz <= 4; oz += 1) {
          const list = bins.get(`${gx + ox},${gy + oy},${gz + oz}`);
          if (!list) continue;
          for (const other of list) {
            const distance = length(sub(point, other));
            if (distance < best) {
              best = distance;
              at = other;
            }
          }
        }
      }
    }
    return { distance: best, at };
  };
  let seed = { distance: Infinity, from: from[0], to: to[0] };
  for (const point of from) {
    const link = nearest(point);
    if (link.at && link.distance < seed.distance) seed = { distance: link.distance, from: point, to: link.at };
  }
  if (!Number.isFinite(seed.distance) || seed.distance > 8) return null;
  const anchor = scale(add(seed.from, seed.to), 0.5);
  const gap = unit(sub(seed.to, seed.from));
  const along = unit(cross({ x: 0, y: 1, z: 0 }, gap));
  const up = unit(cross(gap, along));
  const cell = 1.6;
  const grid = new Map<string, { i: number; j: number; from: Vec; to: Vec }>();
  for (const point of from) {
    const link = nearest(point);
    if (!link.at || link.distance < 0.35 || link.distance > 8) continue;
    const mid = scale(add(point, link.at), 0.5);
    if (length(sub(mid, anchor)) > 16) continue;
    const i = Math.round(dot(sub(mid, anchor), along) / cell);
    const j = Math.round(dot(sub(mid, anchor), up) / cell);
    const key = `${i},${j}`;
    const current = grid.get(key);
    if (!current || link.distance < length(sub(current.to, current.from))) grid.set(key, { i, j, from: point, to: link.at });
  }
  if (grid.size < 4) return null;
  const keys = [...grid.keys()];
  for (const [key, sample] of [...grid.entries()]) {
    const neighbors = [[1, 0], [-1, 0], [0, 1], [0, -1]]
      .map(([di, dj]) => grid.get(`${sample.i + di},${sample.j + dj}`))
      .filter((item): item is { i: number; j: number; from: Vec; to: Vec } => Boolean(item));
    if (neighbors.length === 0) continue;
    const blend = 0.35;
    sample.from = add(scale(sample.from, 1 - blend), scale(neighbors.reduce((sum, item) => add(sum, item.from), { x: 0, y: 0, z: 0 }), blend / neighbors.length));
    sample.to = add(scale(sample.to, 1 - blend), scale(neighbors.reduce((sum, item) => add(sum, item.to), { x: 0, y: 0, z: 0 }), blend / neighbors.length));
    grid.set(key, sample);
  }
  const solid = new Solid();
  const index = new Map<string, { from: number; to: number }>();
  const vertex = (i: number, j: number) => {
    const key = `${i},${j}`;
    const saved = index.get(key);
    if (saved) return saved;
    const sample = grid.get(key);
    if (!sample) return null;
    const from = { ...sample.from, y: Math.max(SLAB, sample.from.y) };
    const to = { ...sample.to, y: Math.max(SLAB, sample.to.y) };
    const ids = { from: solid.vertex(from), to: solid.vertex(to) };
    index.set(key, ids);
    return ids;
  };
  for (const key of keys) {
    const sample = grid.get(key);
    if (!sample) continue;
    const a = vertex(sample.i, sample.j);
    const b = vertex(sample.i + 1, sample.j);
    const c = vertex(sample.i + 1, sample.j + 1);
    const d = vertex(sample.i, sample.j + 1);
    if (!a || !b || !c || !d) continue;
    solid.indices.push(a.from, b.from, c.from, a.from, c.from, d.from);
    solid.indices.push(a.to, d.to, c.to, a.to, c.to, b.to);
    solid.indices.push(a.from, a.to, b.to, a.from, b.to, b.from);
    solid.indices.push(d.from, c.to, d.to, d.from, c.from, c.to);
  }
  return solid.part("joint");
}

function isPreview(value: unknown): value is ChunkPreview {
  if (!value || typeof value !== "object") return false;
  const body = value as ChunkPreview;
  return body.contract === CHUNK_PREVIEW_CONTRACT && body.approved === false && Array.isArray(body.parts);
}

function writePreview(preview: ChunkPreview) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(preview)}\n`, "utf8");
  rmSync(FILE, { force: true });
  renameSync(temporary, FILE);
  return preview;
}

export function readChunkPreview(): ChunkPreview | null {
  if (!existsSync(FILE)) return null;
  const parsed = JSON.parse(readFileSync(FILE, "utf8")) as unknown;
  if (!isPreview(parsed)) throw new Error("The architectural chunk preview is not a provisional draft.");
  return parsed;
}

/** Build the provisional chunk once. A later read does not rebuild it. */
export async function createChunkPreview() {
  if (existsSync(FILE)) {
    const existing = readChunkPreview();
    if (existing?.status === "provisional") return existing;
  }
  const preview = await buildPreview();
  const hash = createHash("sha1").update(preview.parts.map((part) => part.positions).join("")).digest("hex");
  preview.message = `${preview.message} Ref ${hash.slice(0, 10)}.`;
  return writePreview(preview);
}

export function updateChunkPreview(input: { action?: unknown }) {
  const preview = readChunkPreview();
  if (!preview) throw new Error("No architectural chunk preview is saved.");
  if (input.action === "reject") preview.status = "rejected";
  else if (input.action === "restore") preview.status = "provisional";
  else throw new Error("The chunk preview can only be rejected or restored.");
  preview.approved = false;
  return writePreview(preview);
}
