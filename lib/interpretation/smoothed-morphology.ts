import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { INTERPRETATION_STATIC_PREFIX, readTextOrStatic } from "@/lib/production-files";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh } from "@/lib/skill5/placed-cluster";

export const SMOOTHED_MORPHOLOGY_CONTRACT = "interpretation-smoothed-morphology-v1" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "smoothed-morphology.json");
const PARTS = path.join(process.cwd(), "data", "interpretation", "smoothed-parts");
const ROOMS = path.join(process.cwd(), "data", "interpretation", "room-locations.json");
const FACTOR = 0.55;
const PASSES = 150;
const PIN_FT = 1.2;

type Point = { x: number; z: number };
type Mesh = { positions: Float32Array; indices: Uint32Array };
type Part = { id: string; positions?: string; indices?: string; fusedInto?: string };
type Operation = {
  id: string;
  kind: "smooth";
  name: string;
  parameters: Record<string, number | string>;
  note: string;
};

export type SmoothedMorphology = {
  contract: typeof SMOOTHED_MORPHOLOGY_CONTRACT;
  status: "provisional" | "rejected";
  approved: false;
  assemblyId: string;
  chunkId: "site";
  roomId: "site";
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
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("Smoothed copies need the selected assembly A07.");
  const record = assembly.occupancy.find((item) => item.occupancyId === occupancyId);
  if (!record) throw new Error(`${occupancyId} is not on A07.`);
  const source = readMesh(record.programId, record.finishedClusterId);
  return { positions: poseFinishedMesh(source.positions, record.transform), indices: source.indices };
}

function neighborsOf(indices: Uint32Array, count: number) {
  const neighbors: number[][] = Array.from({ length: count }, () => []);
  const link = (a: number, b: number) => {
    const list = neighbors[a];
    for (let index = 0; index < list.length; index += 1) if (list[index] === b) return;
    list.push(b);
  };
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    link(a, b); link(b, a);
    link(b, c); link(c, b);
    link(c, a); link(a, c);
  }
  return neighbors;
}

function neighborCSR(indices: Uint32Array, count: number) {
  const degree = new Uint32Array(count);
  for (let index = 0; index < indices.length; index += 3) {
    degree[indices[index]] += 2;
    degree[indices[index + 1]] += 2;
    degree[indices[index + 2]] += 2;
  }
  const offsets = new Uint32Array(count + 1);
  for (let index = 0; index < count; index += 1) offsets[index + 1] = offsets[index] + degree[index];
  const packed = new Uint32Array(offsets[count]);
  const cursor = offsets.slice();
  const add = (a: number, b: number) => { packed[cursor[a]++] = b; };
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    add(a, b); add(b, a);
    add(b, c); add(c, b);
    add(c, a); add(a, c);
  }
  const neighbors = new Uint32Array(offsets[count]);
  const compact = new Uint32Array(count + 1);
  let write = 0;
  for (let index = 0; index < count; index += 1) {
    const row = packed.subarray(offsets[index], offsets[index + 1]);
    row.sort();
    compact[index] = write;
    let previous = 0xffffffff;
    for (let edge = 0; edge < row.length; edge += 1) {
      const neighbor = row[edge];
      if (neighbor === previous) continue;
      previous = neighbor;
      neighbors[write++] = neighbor;
    }
  }
  compact[count] = write;
  return { offsets: compact, neighbors };
}

/**
 * Uniform Laplacian on a copy. Taubin stops at the one-edge chatter, and these
 * ridges are wider than that. The mesh is already about 0.3 ft per edge, so
 * this does not remesh. Supports within 1.2 ft of the base stay put.
 */
function fair(source: Float32Array, indices: Uint32Array) {
  const count = source.length / 3;
  const { offsets, neighbors } = neighborCSR(indices, count);
  const base = bounds(source).minY + PIN_FT;
  const held = new Uint8Array(count);
  for (let index = 0; index < count; index += 1) {
    if (source[index * 3 + 1] <= base) held[index] = 1;
  }
  let read = source.slice();
  let write = new Float32Array(source.length);
  for (let pass = 0; pass < PASSES; pass += 1) {
    for (let index = 0; index < count; index += 1) {
      const at = index * 3;
      if (held[index]) {
        write[at] = source[at];
        write[at + 1] = source[at + 1];
        write[at + 2] = source[at + 2];
        continue;
      }
      const start = offsets[index];
      const end = offsets[index + 1];
      if (start === end) {
        write[at] = read[at];
        write[at + 1] = read[at + 1];
        write[at + 2] = read[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      for (let edge = start; edge < end; edge += 1) {
        const neighbor = neighbors[edge] * 3;
        x += read[neighbor];
        y += read[neighbor + 1];
        z += read[neighbor + 2];
      }
      const scale = 1 / (end - start);
      write[at] = read[at] + FACTOR * (x * scale - read[at]);
      write[at + 1] = read[at + 1] + FACTOR * (y * scale - read[at + 1]);
      write[at + 2] = read[at + 2] + FACTOR * (z * scale - read[at + 2]);
    }
    const swap = read;
    read = write;
    write = swap;
  }
  const moves = new Float64Array(count);
  let total = 0;
  let maxFt = 0;
  for (let index = 0; index < count; index += 1) {
    const at = index * 3;
    const move = Math.hypot(read[at] - source[at], read[at + 1] - source[at + 1], read[at + 2] - source[at + 2]);
    moves[index] = move;
    total += move;
    if (move > maxFt) maxFt = move;
  }
  const ordered = Array.from(moves);
  ordered.sort((a, b) => a - b);
  return {
    positions: read,
    meanFt: total / Math.max(1, count),
    p95Ft: ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * 0.95))] ?? 0,
    maxFt,
  };
}

function crease(positions: Float32Array, indices: Uint32Array) {
  const normals: number[] = [];
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a];
    const vy = positions[c + 1] - positions[a + 1];
    const vz = positions[c + 2] - positions[a + 2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    normals.push(nx / len, ny / len, nz / len);
  }
  const edges = new Map<string, number[]>();
  for (let face = 0; face < indices.length / 3; face += 1) {
    const tri = [indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = tri[edge];
      const b = tri[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const list = edges.get(key);
      if (list) list.push(face);
      else edges.set(key, [face]);
    }
  }
  const angles: number[] = [];
  for (const faces of edges.values()) {
    if (faces.length !== 2) continue;
    const a = faces[0] * 3;
    const b = faces[1] * 3;
    const dot = Math.min(1, Math.max(-1, normals[a] * normals[b] + normals[a + 1] * normals[b + 1] + normals[a + 2] * normals[b + 2]));
    angles.push(Math.acos(dot) * 180 / Math.PI);
  }
  angles.sort((a, b) => a - b);
  return {
    p50: angles[Math.floor(angles.length * 0.5)] ?? 0,
    p90: angles[Math.floor(angles.length * 0.9)] ?? 0,
  };
}

function roughness(positions: Float32Array, indices: Uint32Array) {
  const neighbors = neighborsOf(indices, positions.length / 3);
  let total = 0;
  let used = 0;
  for (let index = 0; index < neighbors.length; index += 1) {
    const list = neighbors[index];
    if (list.length === 0) continue;
    let x = 0;
    let y = 0;
    let z = 0;
    for (const neighbor of list) {
      x += positions[neighbor * 3];
      y += positions[neighbor * 3 + 1];
      z += positions[neighbor * 3 + 2];
    }
    const scale = 1 / list.length;
    const at = index * 3;
    total += Math.hypot(positions[at] - x * scale, positions[at + 1] - y * scale, positions[at + 2] - z * scale);
    used += 1;
  }
  return total / Math.max(1, used);
}

function bounds(positions: Float32Array) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function inside(points: readonly Point[], x: number, z: number) {
  let hit = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const yi = points[index].z;
    const yj = points[previous].z;
    if ((yi > z) !== (yj > z)) {
      const xi = points[index].x;
      const xj = points[previous].x;
      if (x < ((xj - xi) * (z - yi)) / (yj - yi + 0.0000001) + xi) hit = !hit;
    }
  }
  return hit;
}

function minGap(left: readonly { x: number; z: number }[], right: readonly { x: number; z: number }[]) {
  let best = Infinity;
  for (const a of left) {
    for (const b of right) best = Math.min(best, Math.hypot(a.x - b.x, a.z - b.z));
  }
  return best;
}

function writeDocument(document: SmoothedMorphology) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(document)}\n`, "utf8");
  rmSync(FILE, { force: true });
  renameSync(temporary, FILE);
  return document;
}

function isDocument(value: unknown): value is SmoothedMorphology {
  if (!value || typeof value !== "object") return false;
  const body = value as SmoothedMorphology;
  return body.contract === SMOOTHED_MORPHOLOGY_CONTRACT
    && body.approved === false
    && Array.isArray(body.parts)
    && body.parts.every((part) => typeof part?.id === "string" && (part.fusedInto === undefined || typeof part.fusedInto === "string"));
}

export function readSmoothedMorphology(): SmoothedMorphology | null {
  let text: string;
  try {
    text = existsSync(FILE) ? readFileSync(FILE, "utf8") : readTextOrStatic(FILE, INTERPRETATION_STATIC_PREFIX);
  } catch {
    return null;
  }
  const parsed = JSON.parse(text) as unknown;
  if (!isDocument(parsed)) throw new Error("The smoothed morphology is not a provisional draft.");
  return parsed;
}

function partFile(id: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(id)) throw new Error(`${id} is not a placed cluster id.`);
  const file = path.resolve(PARTS, `${id}.json`);
  if (path.dirname(file) !== path.resolve(PARTS)) throw new Error("The refined copy path is outside the derived layer.");
  return file;
}

export function readSmoothedPart(id: string) {
  const document = readSmoothedMorphology();
  if (!document?.parts.some((part) => part.id === id)) throw new Error(`${id} is not in the refined layer.`);
  const file = partFile(id);
  let text: string;
  try {
    text = existsSync(file) ? readFileSync(file, "utf8") : readTextOrStatic(file, INTERPRETATION_STATIC_PREFIX);
  } catch {
    throw new Error(`The refined copy for ${id} is not written.`);
  }
  const body = JSON.parse(text) as { positions?: string; indices?: string };
  if (!body.positions || !body.indices) throw new Error(`The refined copy for ${id} has no triangles.`);
  return { id, positions: body.positions, indices: body.indices };
}

function writePart(id: string, positions: Float32Array, indices: Uint32Array) {
  mkdirSync(PARTS, { recursive: true });
  writeFileSync(partFile(id), JSON.stringify({
    positions: Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).toString("base64"),
    indices: Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).toString("base64"),
  }));
}

function clearParts() {
  mkdirSync(PARTS, { recursive: true });
  for (const name of readdirSync(PARTS)) {
    if (name.endsWith(".json")) rmSync(path.join(PARTS, name), { force: true });
  }
}

function drift(before: ReturnType<typeof bounds>, after: ReturnType<typeof bounds>) {
  return Math.max(
    Math.abs(after.maxX - before.maxX),
    Math.abs(after.minX - before.minX),
    Math.abs(after.maxY - before.maxY),
    Math.abs(after.minY - before.minY),
    Math.abs(after.maxZ - before.maxZ),
    Math.abs(after.minZ - before.minZ),
  );
}

export function createSmoothedMorphology(force = false) {
  if (!force && existsSync(FILE)) {
    const existing = readSmoothedMorphology();
    if (existing?.status === "provisional") return existing;
  }
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("Smoothed copies need the selected assembly A07.");
  const ids = assembly.occupancy.map((record) => record.occupancyId);
  const locations = existsSync(ROOMS)
    ? JSON.parse(readFileSync(ROOMS, "utf8")) as { exterior?: { zoneIds?: string[] }[] }
    : {};
  const courtIds = new Set((locations.exterior ?? []).flatMap((place) => place.zoneIds ?? []));
  const courts = assembly.zones.filter((zone) => courtIds.has(zone.id)).map((zone) => zone.points);
  const footprint = assembly.zones.map((zone) => zone.points);
  const inAny = (polygons: readonly Point[][], x: number, z: number) => polygons.some((points) => inside(points, x, z));
  clearParts();
  const round = (value: number) => Math.round(value * 100) / 100;
  const parts: Part[] = [];
  const operations: Operation[] = [];
  const planBefore: { x: number; z: number }[][] = [];
  const planAfter: { x: number; z: number }[][] = [];
  let vertexCount = 0;
  let moveSum = 0;
  let maxMove = 0;
  let roughBefore = 0;
  let roughAfter = 0;
  let creaseBefore = 0;
  let creaseAfter = 0;
  let silhouette = 0;
  let silhouetteSum = 0;
  let enteredCourt = 0;
  let courtMove = 0;
  let leftFootprint = 0;
  let headroomCrossings = 0;
  let headroomMajor = 0;
  let headroomWorst = 0;
  ids.forEach((id, ordinal) => {
    const started = Date.now();
    const posed = poseOf(id);
    const beforeRough = roughness(posed.positions, posed.indices);
    const beforeCrease = crease(posed.positions, posed.indices);
    const beforeBounds = bounds(posed.positions);
    const faired = fair(posed.positions, posed.indices);
    const afterRough = roughness(faired.positions, posed.indices);
    const afterCrease = crease(faired.positions, posed.indices);
    const afterBounds = bounds(faired.positions);
    const silhouetteFt = drift(beforeBounds, afterBounds);
    const count = posed.positions.length / 3;
    vertexCount += count;
    moveSum += faired.meanFt * count;
    maxMove = Math.max(maxMove, faired.maxFt);
    roughBefore += beforeRough;
    roughAfter += afterRough;
    creaseBefore += beforeCrease.p90;
    creaseAfter += afterCrease.p90;
    silhouette = Math.max(silhouette, silhouetteFt);
    silhouetteSum += silhouetteFt;
    const stride = Math.max(1, Math.floor(count / 900));
    const plan: { x: number; z: number }[] = [];
    const planNext: { x: number; z: number }[] = [];
    for (let index = 0; index < count; index += stride) {
      const at = index * 3;
      const x = posed.positions[at];
      const y = posed.positions[at + 1];
      const z = posed.positions[at + 2];
      const nx = faired.positions[at];
      const ny = faired.positions[at + 1];
      const nz = faired.positions[at + 2];
      if (plan.length < 36) {
        plan.push({ x, z });
        planNext.push({ x: nx, z: nz });
      }
      if (!inAny(courts, x, z) && inAny(courts, nx, nz)) {
        enteredCourt += 1;
        courtMove = Math.max(courtMove, Math.hypot(nx - x, nz - z));
      }
      if (inAny(footprint, x, z) && !inAny(footprint, nx, nz)) leftFootprint += 1;
      if (y >= 8 && ny < 8) {
        headroomCrossings += 1;
        const drop = y - ny;
        headroomWorst = Math.max(headroomWorst, drop);
        if (drop >= 1) headroomMajor += 1;
      }
    }
    planBefore.push(plan);
    planAfter.push(planNext);
    writePart(id, faired.positions, posed.indices);
    parts.push({ id });
    operations.push({
      id,
      kind: "smooth",
      name: id,
      parameters: {
        meanMoveFt: round(faired.meanFt),
        p95MoveFt: round(faired.p95Ft),
        maxMoveFt: round(faired.maxFt),
        roughnessBeforeFt: round(beforeRough),
        roughnessAfterFt: round(afterRough),
        creaseBeforeDeg: round(beforeCrease.p90),
        creaseAfterDeg: round(afterCrease.p90),
        silhouetteFt: round(silhouetteFt),
      },
      note: "A posed copy, faired in place. The source mesh, pose, and id are unchanged.",
    });
    console.log(`refined ${ordinal + 1}/${ids.length} ${id} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  });

  let gapLoss = 0;
  let tightestBefore = Infinity;
  let tightestAfter = Infinity;
  for (let left = 0; left < planBefore.length; left += 1) {
    for (let right = left + 1; right < planBefore.length; right += 1) {
      const before = minGap(planBefore[left], planBefore[right]);
      const after = minGap(planAfter[left], planAfter[right]);
      tightestBefore = Math.min(tightestBefore, before);
      tightestAfter = Math.min(tightestAfter, after);
      gapLoss = Math.max(gapLoss, before - after);
    }
  }
  const meanMove = moveSum / Math.max(1, vertexCount);
  const clusters = Math.max(1, ids.length);
  roughBefore /= clusters;
  roughAfter /= clusters;
  creaseBefore /= clusters;
  creaseAfter /= clusters;
  const silhouetteMean = silhouetteSum / clusters;
  const finding = `Refined copies of all ${ids.length} placed A07 clusters. ${PASSES} Laplacian passes, factor ${FACTOR}, on the posed copies. The base within ${PIN_FT} ft is held. Mean move ${meanMove.toFixed(2)} ft, largest ${maxMove.toFixed(2)} ft. Crease angle fell from ${creaseBefore.toFixed(1)}° to ${creaseAfter.toFixed(1)}°. Neighbor deviation fell from ${roughBefore.toFixed(2)} ft to ${roughAfter.toFixed(2)} ft. Silhouette drift averages ${silhouetteMean.toFixed(2)} ft and reaches ${silhouette.toFixed(2)} ft. Court entries ${enteredCourt} (farthest ${courtMove.toFixed(2)} ft). Samples that left the zoning footprint ${leftFootprint}. New samples under 8 ft ${headroomCrossings}, of which ${headroomMajor} dropped by 1 ft or more; the largest drop is ${headroomWorst.toFixed(2)} ft. A07 is unchanged.`;
  const document: SmoothedMorphology = {
    contract: SMOOTHED_MORPHOLOGY_CONTRACT,
    status: "provisional",
    approved: false,
    assemblyId: assembly.assemblyId,
    chunkId: "site",
    roomId: "site",
    operations,
    parts,
    finding,
    message: "Provisional refined copies of every placed A07 cluster. Not approved. A07 is unchanged. The roof is not part of this comparison.",
    metrics: {
      clusters: ids.length,
      passes: PASSES,
      factor: FACTOR,
      pinFt: PIN_FT,
      method: "laplacian",
      creaseBeforeDeg: round(creaseBefore),
      creaseAfterDeg: round(creaseAfter),
      meanMoveFt: round(meanMove),
      maxRecordedMoveFt: round(maxMove),
      roughnessBeforeFt: round(roughBefore),
      roughnessAfterFt: round(roughAfter),
      silhouetteFt: round(silhouette),
      silhouetteMeanFt: round(silhouetteMean),
      gapBeforeFt: round(Number.isFinite(tightestBefore) ? tightestBefore : 0),
      gapAfterFt: round(Number.isFinite(tightestAfter) ? tightestAfter : 0),
      gapLossFt: round(gapLoss),
      enteredCourt,
      courtMoveFt: round(courtMove),
      leftFootprint,
      headroomCrossings,
      headroomMajor,
      headroomWorstFt: round(headroomWorst),
    },
  };
  const hash = createHash("sha1").update(ids.join("|")).update(String(round(meanMove))).update(String(round(maxMove))).digest("hex");
  document.message = `${document.message} Ref ${hash.slice(0, 10)}.`;
  return writeDocument(document);
}

export function updateSmoothedMorphology(input: { action?: unknown }) {
  const document = readSmoothedMorphology();
  if (!document) throw new Error("No smoothed morphology is saved.");
  if (input.action === "reject") document.status = "rejected";
  else if (input.action === "restore") document.status = "provisional";
  else throw new Error("The smoothed copies can only be rejected or restored.");
  document.approved = false;
  return writeDocument(document);
}
