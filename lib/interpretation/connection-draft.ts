import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh } from "@/lib/skill5/placed-cluster";

export const CONNECTION_DRAFT_CONTRACT = "interpretation-connection-draft-v1" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "connection-draft.json");
const FROM_ID = "occ-z15--1";
const TO_ID = "occ-z15--5";
/** Pairs farther than this are the open courts, not the short joint. */
const MAX_GAP_FT = 8;
/** Keep the link on the nearest joint. The 28 ft and 33 ft courts sit well outside this. */
const LOCAL_FT = 16;
const CELL_FT = 1.6;

type Vec = { x: number; y: number; z: number };
type DraftStatus = "provisional" | "rejected";

export type ConnectionDraft = {
  contract: typeof CONNECTION_DRAFT_CONTRACT;
  status: DraftStatus;
  approved: false;
  assemblyId: string;
  approach: "B";
  occupancyIds: [typeof FROM_ID, typeof TO_ID];
  gapFt: number;
  anchor: { x: number; y: number; z: number };
  bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
  positions: string;
  indices: string;
  hash: string;
  message: string;
};

function unpack(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}

function readMesh(programId: string, clusterId: string) {
  const finalCluster = finalClusterMeshPath(programId, clusterId);
  const finished = path.join(process.cwd(), "data", "skill4", "finished", programId, `${clusterId.replaceAll(":", "__")}.json`);
  const file = existsSync(finalCluster) ? finalCluster : finished;
  const body = JSON.parse(readFileSync(file, "utf8")) as { mesh?: { positions?: string } };
  if (!body.mesh?.positions) throw new Error(`No finished mesh for ${programId} ${clusterId}.`);
  return unpack(body.mesh.positions);
}

function pack(values: ArrayBufferView) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString("base64");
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

function writeDraft(draft: ConnectionDraft) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(draft, null, 2)}\n`, "utf8");
  rmSync(FILE, { force: true });
  renameSync(temporary, FILE);
  return draft;
}

function isDraft(value: unknown): value is ConnectionDraft {
  if (!value || typeof value !== "object") return false;
  const body = value as ConnectionDraft;
  return body.contract === CONNECTION_DRAFT_CONTRACT
    && body.approved === false
    && (body.status === "provisional" || body.status === "rejected")
    && body.approach === "B"
    && Array.isArray(body.occupancyIds)
    && body.occupancyIds[0] === FROM_ID
    && body.occupancyIds[1] === TO_ID
    && typeof body.positions === "string"
    && typeof body.indices === "string";
}

/** Read the saved provisional link. This does not rebuild it. */
export function readConnectionDraft(): ConnectionDraft | null {
  if (!existsSync(FILE)) return null;
  const parsed = JSON.parse(readFileSync(FILE, "utf8")) as unknown;
  if (!isDraft(parsed)) throw new Error("The connection draft is not the provisional Approach B link.");
  return parsed;
}

export function updateConnectionDraft(input: { action?: unknown }): ConnectionDraft {
  const draft = readConnectionDraft();
  if (!draft) throw new Error("No provisional connection is saved.");
  if (input.action === "reject") draft.status = "rejected";
  else if (input.action === "restore") draft.status = "provisional";
  else throw new Error("The connection draft can only be rejected or restored.");
  draft.approved = false;
  return writeDraft(draft);
}

function posedSamples(occupancyId: string) {
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The connection needs the selected assembly A07.");
  const record = assembly.occupancy.find((item) => item.occupancyId === occupancyId);
  if (!record) throw new Error(`${occupancyId} is not on A07.`);
  const posed = poseFinishedMesh(readMesh(record.programId, record.finishedClusterId), record.transform);
  const points: Vec[] = [];
  for (let index = 0; index < posed.length; index += 9) {
    const point = { x: posed[index], y: posed[index + 1], z: posed[index + 2] };
    if (point.y >= 0.5 && point.y <= 16) points.push(point);
  }
  return points;
}

function buildLink() {
  const from = posedSamples(FROM_ID);
  const to = posedSamples(TO_ID);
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
  if (!Number.isFinite(seed.distance) || seed.distance > MAX_GAP_FT) {
    throw new Error("The short joint between occ-z15--1 and occ-z15--5 was not found.");
  }
  const anchor = scale(add(seed.from, seed.to), 0.5);
  const gap = unit(sub(seed.to, seed.from));
  const along = unit(cross({ x: 0, y: 1, z: 0 }, gap));
  const up = unit(cross(gap, along));
  const cells = new Map<string, { from: Vec; to: Vec; distance: number }>();
  for (const point of from) {
    const link = nearest(point);
    if (!link.at || link.distance < 0.35 || link.distance > MAX_GAP_FT) continue;
    const mid = scale(add(point, link.at), 0.5);
    if (length(sub(mid, anchor)) > LOCAL_FT) continue;
    const key = `${Math.round(dot(sub(mid, anchor), along) / CELL_FT)},${Math.round(dot(sub(mid, anchor), up) / CELL_FT)}`;
    const current = cells.get(key);
    if (!current || link.distance < current.distance) cells.set(key, { from: point, to: link.at, distance: link.distance });
  }
  if (cells.size < 4) throw new Error("The short joint does not have enough facing surface to close.");
  const positions: number[] = [];
  const indices: number[] = [];
  const half = CELL_FT * 0.95;
  const push = (point: Vec) => {
    positions.push(point.x, point.y, point.z);
    return positions.length / 3 - 1;
  };
  const quad = (a: Vec, b: Vec, c: Vec, d: Vec) => {
    const ia = push(a);
    const ib = push(b);
    const ic = push(c);
    const id = push(d);
    indices.push(ia, ib, ic, ia, ic, id);
  };
  for (const sample of cells.values()) {
    const span = unit(sub(sample.to, sample.from));
    const start = sub(sample.from, scale(span, 0.45));
    const end = add(sample.to, scale(span, 0.45));
    const u = scale(along, half);
    const v = scale(up, half);
    const corners = [
      sub(sub(start, u), v), add(sub(start, u), v), add(add(start, u), v), sub(add(start, u), v),
      sub(sub(end, u), v), add(sub(end, u), v), add(add(end, u), v), sub(add(end, u), v),
    ];
    quad(corners[0], corners[1], corners[2], corners[3]);
    quad(corners[4], corners[7], corners[6], corners[5]);
    quad(corners[0], corners[4], corners[5], corners[1]);
    quad(corners[1], corners[5], corners[6], corners[2]);
    quad(corners[2], corners[6], corners[7], corners[3]);
    quad(corners[3], corners[7], corners[4], corners[0]);
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    maxX = Math.max(maxX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    maxY = Math.max(maxY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  const positionArray = Float32Array.from(positions);
  const indexArray = Uint32Array.from(indices);
  const hash = createHash("sha1").update(Buffer.from(positionArray.buffer)).digest("hex");
  return {
    gapFt: Math.round(seed.distance * 10) / 10,
    anchor: { x: Math.round(anchor.x * 10) / 10, y: Math.round(anchor.y * 10) / 10, z: Math.round(anchor.z * 10) / 10 },
    bounds: {
      minX: Math.round(minX * 10) / 10,
      maxX: Math.round(maxX * 10) / 10,
      minY: Math.round(minY * 10) / 10,
      maxY: Math.round(maxY * 10) / 10,
      minZ: Math.round(minZ * 10) / 10,
      maxZ: Math.round(maxZ * 10) / 10,
    },
    positions: pack(positionArray),
    indices: pack(indexArray),
    hash,
    cells: cells.size,
  };
}

/** Create the provisional Approach B link once. A later read does not rebuild it. */
export function createConnectionDraft() {
  const existing = existsSync(FILE) ? readConnectionDraft() : null;
  if (existing?.status === "provisional") return existing;
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("The connection needs the selected assembly A07.");
  const link = buildLink();
  const draft: ConnectionDraft = {
    contract: CONNECTION_DRAFT_CONTRACT,
    status: "provisional",
    approved: false,
    assemblyId: assembly.assemblyId,
    approach: "B",
    occupancyIds: [FROM_ID, TO_ID],
    gapFt: link.gapFt,
    anchor: link.anchor,
    bounds: link.bounds,
    positions: link.positions,
    indices: link.indices,
    hash: link.hash,
    message: `Provisional organic closure of the ${link.gapFt} ft joint between ${FROM_ID} and ${TO_ID}. ${link.cells} local patches. The wider courts stay open. This is not approved, A07 is unchanged, and the ground floor is unchanged.`,
  };
  return writeDraft(draft);
}
