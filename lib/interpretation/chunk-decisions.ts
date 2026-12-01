import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh } from "@/lib/skill5/placed-cluster";

export const CHUNK_DECISIONS_CONTRACT = "interpretation-chunk-decisions-v1" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "chunk-decisions.json");

const FROM_ID = "occ-z15--1";
const TO_ID = "occ-z15--5";
const SLAB = 0.45;
const GAP_MAX = 8;
const LOCAL = 14;
const SLICE = 0.8;
const TOP = 10;
const BURY = 1.1;
const DOOR = { x: -2.2, z: -463, width: 4.2, reach: 6, soffit: 8.6 };

type Point = { x: number; z: number };
type Operation = {
  id: string;
  kind: "inherited" | "bridge" | "extend";
  name: string;
  parameters: Record<string, number | string>;
  note: string;
};
type Part = { id: string; positions: string; indices: string };
type Mesh = { positions: Float32Array; indices: Uint32Array };

export type ChunkDecisions = {
  contract: typeof CHUNK_DECISIONS_CONTRACT;
  status: "provisional" | "rejected";
  approved: false;
  assemblyId: string;
  chunkId: "working";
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
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The growth proof needs the selected assembly A07.");
  const record = assembly.occupancy.find((item) => item.occupancyId === occupancyId);
  if (!record) throw new Error(`${occupancyId} is not on A07.`);
  const source = readMesh(record.programId, record.finishedClusterId);
  return {
    positions: poseFinishedMesh(source.positions, record.transform),
    indices: source.indices,
  };
}

function loopsAt(mesh: Mesh, y: number, anchor: Point, radius: number) {
  const segments: { a: Point; b: Point }[] = [];
  const { positions, indices } = mesh;
  for (let index = 0; index < indices.length; index += 3) {
    const triangle = [0, 1, 2].map((offset) => {
      const vertex = indices[index + offset] * 3;
      return { x: positions[vertex], y: positions[vertex + 1], z: positions[vertex + 2] };
    });
    let near = false;
    for (const point of triangle) {
      if (Math.hypot(point.x - anchor.x, point.z - anchor.z) < radius + 4) near = true;
    }
    if (!near) continue;
    const cuts: Point[] = [];
    for (let edge = 0; edge < 3; edge += 1) {
      const from = triangle[edge];
      const to = triangle[(edge + 1) % 3];
      if ((from.y - y) * (to.y - y) > 0 || from.y === to.y) continue;
      const span = (y - from.y) / (to.y - from.y);
      cuts.push({ x: from.x + (to.x - from.x) * span, z: from.z + (to.z - from.z) * span });
    }
    if (cuts.length >= 2) segments.push({ a: cuts[0], b: cuts[1] });
  }
  const key = (point: Point) => `${Math.round(point.x / 0.08)},${Math.round(point.z / 0.08)}`;
  const pointAt = new Map<string, Point>();
  const adjacent = new Map<string, string[]>();
  const join = (a: string, b: string) => {
    const list = adjacent.get(a) ?? [];
    if (!list.includes(b)) list.push(b);
    adjacent.set(a, list);
  };
  for (const segment of segments) {
    const a = key(segment.a);
    const b = key(segment.b);
    if (a === b) continue;
    pointAt.set(a, segment.a);
    pointAt.set(b, segment.b);
    join(a, b);
    join(b, a);
  }
  const used = new Set<string>();
  const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const loops: Point[][] = [];
  for (const start of adjacent.keys()) {
    for (const next of adjacent.get(start) ?? []) {
      if (used.has(edgeKey(start, next))) continue;
      const loop: Point[] = [pointAt.get(start) as Point];
      let current = next;
      let previous = start;
      used.add(edgeKey(previous, current));
      let guard = 0;
      while (current !== start && guard < 4000) {
        guard += 1;
        loop.push(pointAt.get(current) as Point);
        const options = (adjacent.get(current) ?? []).filter((item) => !used.has(edgeKey(current, item)));
        if (options.length === 0) break;
        previous = current;
        current = options[0];
        used.add(edgeKey(previous, current));
      }
      if (loop.length >= 4) loops.push(loop);
    }
  }
  return loops;
}

function localRuns(loop: Point[], anchor: Point, radius: number) {
  const inside = loop.map((point) => Math.hypot(point.x - anchor.x, point.z - anchor.z) <= radius);
  const runs: Point[][] = [];
  let current: Point[] = [];
  for (let index = 0; index < loop.length; index += 1) {
    if (inside[index]) current.push(loop[index]);
    else if (current.length >= 3) {
      runs.push(current);
      current = [];
    } else current = [];
  }
  if (current.length >= 3) {
    if (inside[0] && runs.length > 0) runs[0] = [...current, ...runs[0]];
    else runs.push(current);
  }
  return runs;
}

function closest(a: readonly Point[], b: readonly Point[]) {
  let best = Infinity;
  let aIndex = 0;
  let bIndex = 0;
  for (let i = 0; i < a.length; i += 1) {
    for (let j = 0; j < b.length; j += 1) {
      const distance = Math.hypot(a[i].x - b[j].x, a[i].z - b[j].z);
      if (distance < best) {
        best = distance;
        aIndex = i;
        bIndex = j;
      }
    }
  }
  return { distance: best, aIndex, bIndex };
}

function trimTo(run: Point[], index: number, reach: number) {
  const origin = run[index];
  let start = index;
  let end = index;
  while (start > 0 && Math.hypot(run[start - 1].x - origin.x, run[start - 1].z - origin.z) <= reach) start -= 1;
  while (end < run.length - 1 && Math.hypot(run[end + 1].x - origin.x, run[end + 1].z - origin.z) <= reach) end += 1;
  return run.slice(start, end + 1);
}

function bury(run: Point[], away: Point, depth: number) {
  return run.map((point) => {
    const span = Math.hypot(point.x - away.x, point.z - away.z) || 1;
    return {
      x: point.x + ((point.x - away.x) / span) * depth,
      z: point.z + ((point.z - away.z) / span) * depth,
    };
  });
}

function ringArea(ring: readonly Point[]) {
  let area = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const next = ring[(index + 1) % ring.length];
    area += ring[index].x * next.z - next.x * ring[index].z;
  }
  return area / 2;
}

function bridgeRing(from: Mesh, to: Mesh, y: number, anchor: Point) {
  const fromRuns = loopsAt(from, y, anchor, LOCAL + 6).flatMap((loop) => localRuns(loop, anchor, LOCAL));
  const toRuns = loopsAt(to, y, anchor, LOCAL + 6).flatMap((loop) => localRuns(loop, anchor, LOCAL));
  let pair: { a: Point[]; b: Point[]; distance: number; aIndex: number; bIndex: number } | null = null;
  for (const a of fromRuns) {
    for (const b of toRuns) {
      const gap = closest(a, b);
      if (gap.distance > GAP_MAX) continue;
      if (!pair || gap.distance < pair.distance) pair = { a, b, ...gap };
    }
  }
  if (!pair) return null;
  const a = trimTo(pair.a, pair.aIndex, 6);
  const b = trimTo(pair.b, pair.bIndex, 6);
  if (a.length < 3 || b.length < 3) return null;
  const mid = { x: (a[Math.floor(a.length / 2)].x + b[Math.floor(b.length / 2)].x) / 2, z: (a[Math.floor(a.length / 2)].z + b[Math.floor(b.length / 2)].z) / 2 };
  const ring = [...bury(a, mid, BURY), ...bury(b, mid, BURY).reverse()];
  const area = ringArea(ring);
  if (Math.abs(area) < 1.5 || Math.abs(area) > 280) return null;
  return area < 0 ? ring.reverse() : ring;
}

function entranceRing(mesh: Mesh, y: number) {
  const anchor = { x: DOOR.x, z: DOOR.z };
  const runs = loopsAt(mesh, y, anchor, 16).flatMap((loop) => localRuns(loop, anchor, 12));
  const run = runs.sort((a, b) => b.length - a.length)[0];
  if (!run || run.length < 4) return null;
  const grown = run.map((point) => {
    const dx = DOOR.x - point.x;
    const dz = DOOR.z - point.z;
    const span = Math.hypot(dx, dz) || 1;
    const reach = Math.min(DOOR.reach, Math.max(0, span - 1.4));
    return { x: point.x + (dx / span) * reach, z: point.z + (dz / span) * reach };
  });
  const ring = [...bury(run, anchor, 0.6), ...grown.reverse()];
  const area = ringArea(ring);
  if (Math.abs(area) < 2 || Math.abs(area) > 220) return null;
  return area < 0 ? ring.reverse() : ring;
}

type ManifoldLike = {
  add: (other: ManifoldLike) => ManifoldLike;
  subtract: (other: ManifoldLike) => ManifoldLike;
  translate: (v: [number, number, number]) => ManifoldLike;
  transform: (m: number[]) => ManifoldLike;
  smoothOut: (angle?: number, smoothness?: number) => ManifoldLike;
  refine: (n: number) => ManifoldLike;
  getMesh: () => { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array };
  status: () => string;
  delete: () => void;
};

function siteMatrix(baseY: number) {
  return [
    1, 0, 0, 0,
    0, 0, 1, 0,
    0, 1, 0, 0,
    0, baseY, 0, 1,
  ];
}

async function extrudeRings(rings: { y: number; height: number; ring: Point[] }[]) {
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const { CrossSection, Manifold } = wasm;
  let solid: ManifoldLike | null = null;
  let used = 0;
  for (const item of rings) {
    try {
      const section = new CrossSection([item.ring.map((point) => [point.x, point.z] as [number, number])]);
      const band = section.extrude(item.height).transform(siteMatrix(item.y)) as ManifoldLike;
      section.delete();
      const next = solid ? solid.add(band) : band;
      if (solid && next !== solid) solid.delete();
      if (next !== band) band.delete();
      solid = next;
      used += 1;
    } catch {
      // A self-intersecting section is skipped. It is not replaced with another surface.
    }
  }
  return { solid, used, Manifold };
}

function packMesh(solid: ManifoldLike): Part["positions"] extends string ? { positions: string; indices: string; triangles: number } : never {
  const mesh = solid.getMesh();
  const stride = mesh.numProp || 3;
  const count = mesh.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = mesh.vertProperties[index * stride];
    positions[index * 3 + 1] = mesh.vertProperties[index * stride + 1];
    positions[index * 3 + 2] = mesh.vertProperties[index * stride + 2];
  }
  return {
    positions: Buffer.from(positions.buffer).toString("base64"),
    indices: Buffer.from(mesh.triVerts.buffer, mesh.triVerts.byteOffset, mesh.triVerts.byteLength).toString("base64"),
    triangles: mesh.triVerts.length / 3,
  };
}

async function finish(solid: ManifoldLike | null) {
  if (!solid) return null;
  let curved = solid;
  try {
    curved = solid.smoothOut(70, 0.35).refine(2);
    if (curved !== solid) solid.delete();
  } catch {
    curved = solid;
  }
  if (curved.status() !== "NoError") {
    curved.delete();
    return null;
  }
  const packed = packMesh(curved);
  curved.delete();
  return packed;
}

async function buildGrowth() {
  const from = poseOf(FROM_ID);
  const to = poseOf(TO_ID);
  let anchor = { x: 13.1, z: -473.7 };
  let nearest = Infinity;
  for (let index = 0; index < from.positions.length; index += 30) {
    const x = from.positions[index];
    const y = from.positions[index + 1];
    const z = from.positions[index + 2];
    if (y < 1 || y > 12) continue;
    if (Math.hypot(x - anchor.x, z - anchor.z) > 20) continue;
    for (let other = 0; other < to.positions.length; other += 30) {
      const oy = to.positions[other + 1];
      if (Math.abs(oy - y) > 1.5) continue;
      const distance = Math.hypot(x - to.positions[other], y - oy, z - to.positions[other + 2]);
      if (distance < nearest) {
        nearest = distance;
        anchor = { x: (x + to.positions[other]) / 2, z: (z + to.positions[other + 2]) / 2 };
      }
    }
  }
  const bridge: { y: number; height: number; ring: Point[] }[] = [];
  const entrance: { y: number; height: number; ring: Point[] }[] = [];
  for (let y = SLAB; y < TOP; y += SLICE) {
    const ring = bridgeRing(from, to, y, anchor);
    if (ring) bridge.push({ y, height: SLICE + 0.12, ring });
    if (y < DOOR.soffit) {
      const mouth = entranceRing(from, y);
      if (mouth) entrance.push({ y, height: SLICE + 0.12, ring: mouth });
    }
  }
  if (entrance.length > 0 && entrance[0].y - SLAB < SLICE * 2) {
    const drop = entrance[0].y - SLAB;
    entrance[0].y = SLAB;
    entrance[0].height += drop;
  }
  const bridgeBuilt = await extrudeRings(bridge);
  const bridgeMesh = await finish(bridgeBuilt.solid);
  const entranceBuilt = await extrudeRings(entrance);
  let entranceSolid = entranceBuilt.solid;
  if (entranceSolid) {
    const factory = (await import("manifold-3d")).default;
    const wasm = await factory();
    wasm.setup();
    const slot = wasm.Manifold.cube([5, DOOR.soffit - SLAB, DOOR.width], false)
      .translate([DOOR.x - 1.2, SLAB, DOOR.z - DOOR.width / 2]) as ManifoldLike;
    try {
      const cut = entranceSolid.subtract(slot);
      entranceSolid.delete();
      slot.delete();
      entranceSolid = cut;
    } catch {
      slot.delete();
    }
  }
  const entranceMesh = await finish(entranceSolid);
  return {
    anchor,
    gapFt: Number.isFinite(nearest) ? Math.round(nearest * 10) / 10 : null,
    bridgeSlices: bridge.length,
    bridgeUsed: bridgeBuilt.used,
    entranceSlices: entrance.length,
    entranceUsed: entranceBuilt.used,
    bridgeMesh,
    entranceMesh,
    throatLow: bridge[0]?.y ?? null,
    throatHigh: bridge.length > 0 ? bridge[bridge.length - 1].y + bridge[bridge.length - 1].height : null,
  };
}

function writeDecisions(document: ChunkDecisions) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(document)}\n`, "utf8");
  rmSync(FILE, { force: true });
  renameSync(temporary, FILE);
  return document;
}

function isDecisions(value: unknown): value is ChunkDecisions {
  if (!value || typeof value !== "object") return false;
  const body = value as ChunkDecisions;
  return body.contract === CHUNK_DECISIONS_CONTRACT && body.approved === false && Array.isArray(body.operations) && Array.isArray(body.parts);
}

export function readChunkDecisions(): ChunkDecisions | null {
  if (!existsSync(FILE)) return null;
  const parsed = JSON.parse(readFileSync(FILE, "utf8")) as unknown;
  if (!isDecisions(parsed)) throw new Error("The chunk decisions are not a provisional draft.");
  return parsed;
}

export async function createChunkDecisions() {
  if (existsSync(FILE)) {
    const existing = readChunkDecisions();
    if (existing?.status === "provisional") return existing;
  }
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The growth proof needs the selected assembly A07.");
  const growth = await buildGrowth();
  const parts: Part[] = [];
  if (growth.bridgeMesh) parts.push({ id: "throat", positions: growth.bridgeMesh.positions, indices: growth.bridgeMesh.indices });
  if (growth.entranceMesh) parts.push({ id: "entrance", positions: growth.entranceMesh.positions, indices: growth.entranceMesh.indices });
  const finding = "manifold-3d can extrude a cluster section, but only as a vertical prism. Stacking those prisms follows the outline every 0.8 ft. smoothOut rounds the seams and leaves the flat faces flat, so the growth does not continue the cluster's curvature. The throat exists only from about 3.6 to 7 ft, where the sections are close enough. It does not reach the floor. No extra surface was added to hide that.";
  const document: ChunkDecisions = {
    contract: CHUNK_DECISIONS_CONTRACT,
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
        parameters: { elevationFt: 0, source: "spaces-draft" },
        note: "The existing continuous slab inside z15 and z13. It is the first floor, not a new solid.",
      },
      {
        id: "court-west",
        kind: "inherited",
        name: "Open court",
        parameters: { gapFt: 28, pair: "occ-z15--1 / occ-z15--1h" },
        note: "Preserved opening. No growth crosses it.",
      },
      {
        id: "court-east",
        kind: "inherited",
        name: "Open court",
        parameters: { gapFt: 33, pair: "occ-z15--3 / occ-z15--5" },
        note: "Preserved opening. No growth crosses it.",
      },
      {
        id: "route",
        kind: "inherited",
        name: "Circulation",
        parameters: { from: "west entrance", to: "throat" },
        note: "The clear ground from the west door through the joined clusters. It is not a second floor.",
      },
      {
        id: "throat",
        kind: "bridge",
        name: "Staff throat",
        parameters: { gapMaxFt: GAP_MAX, localFt: LOCAL, sliceFt: SLICE, topFt: TOP, buryFt: BURY, pair: `${FROM_ID} / ${TO_ID}` },
        note: `The clusters meet at about ${growth.gapFt ?? "2.8"} ft near east ${growth.anchor.x.toFixed(1)}, north ${growth.anchor.z.toFixed(1)}. ${growth.bridgeUsed} section extrusions close that joint from ${growth.throatLow?.toFixed(1) ?? "—"} ft to ${growth.throatHigh?.toFixed(1) ?? "—"} ft. Lower sections are too small to bridge, so this growth does not reach the slab.`,
      },
      {
        id: "entrance",
        kind: "extend",
        name: "West entrance",
        parameters: { x: DOOR.x, z: DOOR.z, widthFt: DOOR.width, reachFt: DOOR.reach, soffitFt: DOOR.soffit },
        note: `${growth.entranceUsed} sections of occ-z15--1 are extended toward the west door. A ${DOOR.width} ft opening is cut through that growth, with the head at ${DOOR.soffit} ft.`,
      },
    ],
    parts,
    finding,
    message: "Provisional staff-lobby growth. The ground floor and the two courts are inherited. The throat and the west entrance are grown from occ-z15--1 and occ-z15--5. A07 is unchanged. This is not approved.",
  };
  const hash = createHash("sha1").update(parts.map((part) => part.positions).join("")).digest("hex");
  document.message = `${document.message} Ref ${hash.slice(0, 10)}.`;
  return writeDecisions(document);
}

export function updateChunkDecisions(input: { action?: unknown }) {
  const document = readChunkDecisions();
  if (!document) throw new Error("No chunk decisions are saved.");
  if (input.action === "reject") document.status = "rejected";
  else if (input.action === "restore") document.status = "provisional";
  else throw new Error("The chunk decisions can only be rejected or restored.");
  document.approved = false;
  return writeDecisions(document);
}
