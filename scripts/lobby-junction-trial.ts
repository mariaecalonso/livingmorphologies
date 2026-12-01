/**
 * Provisional floor and enclosure junctions for the Private Staff Lobby.
 * One smooth hem per continuous contact. Openings and clear gaps stay open.
 * The shared floor, the refined solids, and the enclosure reference are not rewritten.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { partitionSurfaceRoles, ROLE_CODE } from "@/lib/interpretation/engine/region-resolve";
import { subdivideGrid } from "@/lib/interpretation/engine/catmull-clark";
import { readEnclosureReferenceMesh } from "@/lib/interpretation/enclosure-reference";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { THREE_ROOM_TRIAL_GEOMETRY_CONTRACT } from "@/lib/interpretation/three-room-trial";
import { closestOnTriangle } from "@/lib/skill6/geometry";
import type { Vec3 } from "@/lib/skill6/contract";

const RECORD = "data/interpretation/three-room-trial-geometry.json";
const LOBBY = ["occ-z15--1", "occ-z15--1h", "occ-z15--3", "occ-z15--5"] as const;
const SLAB_Y = 0.45;

type Loop = Vec3[];

function decode(value: string, floats: boolean) {
  const bytes = Buffer.from(value, "base64");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return floats
    ? new Float32Array(copy.buffer)
    : new Uint32Array(copy.buffer);
}

function cellIndex(positions: Float32Array, indices: Uint32Array, size: number, bounds?: { min: Vec3; max: Vec3 }, maxCells = 80) {
  const cells = new Map<string, number[]>();
  const add = (key: string, triangle: number) => {
    const list = cells.get(key);
    if (list) list.push(triangle);
    else cells.set(key, [triangle]);
  };
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let corner = 0; corner < 3; corner += 1) {
      const id = indices[triangle + corner] * 3;
      minX = Math.min(minX, positions[id]);
      maxX = Math.max(maxX, positions[id]);
      minY = Math.min(minY, positions[id + 1]);
      maxY = Math.max(maxY, positions[id + 1]);
      minZ = Math.min(minZ, positions[id + 2]);
      maxZ = Math.max(maxZ, positions[id + 2]);
    }
    if (bounds && (maxX < bounds.min[0] || minX > bounds.max[0] || maxY < bounds.min[1] || minY > bounds.max[1] || maxZ < bounds.min[2] || minZ > bounds.max[2])) continue;
    const x0 = Math.floor(minX / size);
    const x1 = Math.floor(maxX / size);
    const y0 = Math.floor(minY / size);
    const y1 = Math.floor(maxY / size);
    const z0 = Math.floor(minZ / size);
    const z1 = Math.floor(maxZ / size);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > maxCells) continue;
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        for (let z = z0; z <= z1; z += 1) add(`${x}:${y}:${z}`, triangle / 3);
      }
    }
  }
  return { cells, positions, indices, size };
}

function nearest(index: ReturnType<typeof cellIndex>, point: Vec3, reach: number) {
  const { cells, positions, indices, size } = index;
  let best = reach;
  let hit: Vec3 | null = null;
  const x0 = Math.floor((point[0] - reach) / size);
  const x1 = Math.floor((point[0] + reach) / size);
  const y0 = Math.floor((point[1] - reach) / size);
  const y1 = Math.floor((point[1] + reach) / size);
  const z0 = Math.floor((point[2] - reach) / size);
  const z1 = Math.floor((point[2] + reach) / size);
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      for (let z = z0; z <= z1; z += 1) {
        const list = cells.get(`${x}:${y}:${z}`);
        if (!list) continue;
        for (const triangle of list) {
          const ids = [0, 1, 2].map((corner) => {
            const vertex = indices[triangle * 3 + corner] * 3;
            return [positions[vertex], positions[vertex + 1], positions[vertex + 2]] as Vec3;
          });
          const place = closestOnTriangle(point, ids[0], ids[1], ids[2]);
          const distance = Math.hypot(place[0] - point[0], place[1] - point[1], place[2] - point[2]);
          if (distance < best) {
            best = distance;
            hit = place;
          }
        }
      }
    }
  }
  return hit ? { point: hit, distance: best } : null;
}

function onSlab(index: ReturnType<typeof cellIndex>, x: number, z: number) {
  const { cells, positions, indices, size } = index;
  const key = `${Math.floor(x / size)}:0:${Math.floor(z / size)}`;
  const list = cells.get(key) ?? [];
  for (const triangle of list) {
    const ids = [0, 1, 2].map((corner) => indices[triangle * 3 + corner] * 3);
    const ax = positions[ids[0]];
    const az = positions[ids[0] + 2];
    const bx = positions[ids[1]];
    const bz = positions[ids[1] + 2];
    const cx = positions[ids[2]];
    const cz = positions[ids[2] + 2];
    const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
    if (Math.abs(area) < 1e-4) continue;
    const w0 = ((bx - x) * (cz - z) - (cx - x) * (bz - z)) / area;
    const w1 = ((cx - x) * (az - z) - (ax - x) * (cz - z)) / area;
    const w2 = 1 - w0 - w1;
    if (w0 >= -0.02 && w1 >= -0.02 && w2 >= -0.02) return true;
  }
  return false;
}

function boundaryLoops(positions: Float32Array, faces: number[]): Vec3[][] {
  const count = new Map<string, number>();
  const edge = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  for (let index = 0; index < faces.length; index += 3) {
    for (const [a, b] of [[faces[index], faces[index + 1]], [faces[index + 1], faces[index + 2]], [faces[index + 2], faces[index]]] as const) {
      const key = edge(a, b);
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  const next = new Map<number, number[]>();
  for (const [key, used] of count) {
    if (used !== 1) continue;
    const [a, b] = key.split(":").map(Number);
    next.set(a, [...(next.get(a) ?? []), b]);
    next.set(b, [...(next.get(b) ?? []), a]);
  }
  const used = new Set<string>();
  const loops: Vec3[][] = [];
  for (const start of next.keys()) {
    const first = (next.get(start) ?? []).find((other) => !used.has(`${start}:${other}`));
    if (first === undefined) continue;
    const loop: Vec3[] = [];
    let previous = start;
    let current = first;
    used.add(`${start}:${first}`);
    used.add(`${first}:${start}`);
    loop.push([positions[start * 3], positions[start * 3 + 1], positions[start * 3 + 2]]);
    let guard = 0;
    while (current !== start && guard < 20000) {
      guard += 1;
      loop.push([positions[current * 3], positions[current * 3 + 1], positions[current * 3 + 2]]);
      const choices = next.get(current) ?? [];
      const following = choices.find((other) => other !== previous && !used.has(`${current}:${other}`));
      if (following === undefined) break;
      used.add(`${current}:${following}`);
      used.add(`${following}:${current}`);
      previous = current;
      current = following;
    }
    if (current === start && loop.length > 8) loops.push(loop);
  }
  return loops;
}

function lengthOf(loop: Loop) {
  let length = 0;
  for (let index = 0; index < loop.length; index += 1) {
    const next = loop[(index + 1) % loop.length];
    length += Math.hypot(next[0] - loop[index][0], next[1] - loop[index][1], next[2] - loop[index][2]);
  }
  return length;
}

function resample(loop: Loop, count: number): Loop {
  const lengths = [0];
  for (let index = 0; index < loop.length; index += 1) {
    const next = loop[(index + 1) % loop.length];
    lengths.push(lengths[index] + Math.hypot(next[0] - loop[index][0], next[1] - loop[index][1], next[2] - loop[index][2]));
  }
  const total = lengths[lengths.length - 1] || 1;
  const samples: Loop = [];
  for (let sample = 0; sample < count; sample += 1) {
    const target = (sample / count) * total;
    let index = 1;
    while (index < lengths.length - 1 && lengths[index] < target) index += 1;
    const span = lengths[index] - lengths[index - 1] || 1;
    const t = (target - lengths[index - 1]) / span;
    const a = loop[index - 1];
    const b = loop[index % loop.length];
    samples.push([
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ]);
  }
  return samples;
}

function skirt(loop: Loop, targets: Loop) {
  const count = loop.length;
  const nv = 3;
  const positions = new Float32Array((count + 1) * (nv + 1) * 3);
  for (let u = 0; u <= count; u += 1) {
    const from = loop[u % count];
    const to = targets[u % count];
    for (let v = 0; v <= nv; v += 1) {
      const t = v / nv;
      const ease = t * t * (3 - 2 * t);
      const drop = t * t;
      const index = (v * (count + 1) + u) * 3;
      positions[index] = from[0] + (to[0] - from[0]) * drop;
      positions[index + 1] = from[1] + (to[1] - from[1]) * ease;
      positions[index + 2] = from[2] + (to[2] - from[2]) * drop;
    }
  }
  return subdivideGrid({ nu: count, nv, positions }, 2);
}

function appendMesh(into: { positions: number[]; indices: number[] }, mesh: { positions: Float32Array; indices: Uint32Array }) {
  const offset = into.positions.length / 3;
  into.positions.push(...mesh.positions);
  for (const index of mesh.indices) into.indices.push(index + offset);
}

async function main() {
  const record = JSON.parse(readFileSync(RECORD, "utf8")) as {
    elements?: { id?: string; positions?: string; indices?: string; triangles?: number; note?: string }[];
  };
  const slab = record.elements?.find((element) => element.id === "building-floor:slab");
  if (!slab?.positions || !slab.indices) throw new Error("The building slab is not in the provisional model.");
  const slabPositions = decode(slab.positions, true) as Float32Array;
  const slabIndices = decode(slab.indices, false) as Uint32Array;
  const slabIndex = cellIndex(slabPositions, slabIndices, 8, undefined, 4000);
  const exterior = readEnclosureReferenceMesh("exterior");
  const openings = readEnclosureReferenceMesh("openings");
  const lobby: { min: Vec3; max: Vec3 } = { min: [-50, -2, -590], max: [60, 28, -420] };
  const shell = cellIndex(exterior.positions, exterior.indices, 8, lobby);
  const pores = cellIndex(openings.positions, openings.indices, 8, lobby);
  const elements = (record.elements ?? []).filter((element) => element.id === "building-floor:slab");
  const report: { id: string; floor: number; envelope: number }[] = [];

  for (const id of LOBBY) {
    const part = readSmoothedPart(id);
    const positions = decode(part.positions, true) as Float32Array;
    const indices = decode(part.indices, false) as Uint32Array;
    const roles = partitionSurfaceRoles(positions, indices);
    const floorFaces: number[] = [];
    const wallFaces: number[] = [];
    for (let triangle = 0; triangle < roles.labels.length; triangle += 1) {
      const role = roles.labels[triangle];
      const ids = [0, 1, 2].map((corner) => indices[triangle * 3 + corner]);
      const x = (positions[ids[0] * 3] + positions[ids[1] * 3] + positions[ids[2] * 3]) / 3;
      const y = (positions[ids[0] * 3 + 1] + positions[ids[1] * 3 + 1] + positions[ids[2] * 3 + 1]) / 3;
      const z = (positions[ids[0] * 3 + 2] + positions[ids[1] * 3 + 2] + positions[ids[2] * 3 + 2]) / 3;
      if ((role === ROLE_CODE.support || role === ROLE_CODE.underside || role === ROLE_CODE.wall) && y > 0.5 && y < 2.3 && onSlab(slabIndex, x, z)) {
        floorFaces.push(...ids);
      }
      if (role === ROLE_CODE.wall && y > 3 && y < 16) wallFaces.push(...ids);
    }
    const rawFloor = boundaryLoops(positions, floorFaces);
    const floorMesh = { positions: [] as number[], indices: [] as number[] };
    let floorLoops = 0;
    for (const loop of rawFloor) {
      const span = Math.max(...loop.map((point) => point[1])) - Math.min(...loop.map((point) => point[1]));
      const gap = loop.reduce((sum, point) => sum + point[1] - SLAB_Y, 0) / loop.length;
      if (lengthOf(loop) < 8 || lengthOf(loop) > 180 || span > 2.6 || gap < 0.2 || gap > 2.6) continue;
      const samples = resample(loop, 28);
      const targets = samples.map((point) => [point[0], SLAB_Y, point[2]] as Vec3);
      appendMesh(floorMesh, skirt(samples, targets));
      floorLoops += 1;
    }
    const envelopeMesh = { positions: [] as number[], indices: [] as number[] };
    let envelopeLoops = 0;
    const envelopeFaces: number[] = [];
    for (let index = 0; index < wallFaces.length; index += 3) {
      const ids = wallFaces.slice(index, index + 3);
      const point: Vec3 = [
        (positions[ids[0] * 3] + positions[ids[1] * 3] + positions[ids[2] * 3]) / 3,
        (positions[ids[0] * 3 + 1] + positions[ids[1] * 3 + 1] + positions[ids[2] * 3 + 1]) / 3,
        (positions[ids[0] * 3 + 2] + positions[ids[1] * 3 + 2] + positions[ids[2] * 3 + 2]) / 3,
      ];
      const shellHit = nearest(shell, point, 3.4);
      if (!shellHit || shellHit.distance < 0.6) continue;
      if (nearest(pores, point, 5)) continue;
      const outward: Vec3 = [
        shellHit.point[0] - point[0],
        shellHit.point[1] - point[1],
        shellHit.point[2] - point[2],
      ];
      const edgeA = [positions[ids[1] * 3] - positions[ids[0] * 3], positions[ids[1] * 3 + 1] - positions[ids[0] * 3 + 1], positions[ids[1] * 3 + 2] - positions[ids[0] * 3 + 2]];
      const edgeB = [positions[ids[2] * 3] - positions[ids[0] * 3], positions[ids[2] * 3 + 1] - positions[ids[0] * 3 + 1], positions[ids[2] * 3 + 2] - positions[ids[0] * 3 + 2]];
      const normal = [
        edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1],
        edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2],
        edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0],
      ];
      const scale = Math.hypot(...normal) || 1;
      const dot = (normal[0] * outward[0] + normal[1] * outward[1] + normal[2] * outward[2]) / (scale * shellHit.distance);
      if (dot < 0.35) continue;
      envelopeFaces.push(...ids);
    }
    for (const loop of boundaryLoops(positions, envelopeFaces)) {
      if (lengthOf(loop) < 14 || lengthOf(loop) > 90) continue;
      const samples = resample(loop, 24);
      const targets: Loop = [];
      let broken = false;
      for (const point of samples) {
        const hit = nearest(shell, point, 3.6);
        if (!hit || hit.distance < 0.6 || nearest(pores, point, 5)) {
          broken = true;
          break;
        }
        targets.push(hit.point);
      }
      if (broken) continue;
      let jump = 0;
      for (let index = 0; index < targets.length; index += 1) {
        const next = targets[(index + 1) % targets.length];
        jump = Math.max(jump, Math.hypot(next[0] - targets[index][0], next[1] - targets[index][1], next[2] - targets[index][2]));
      }
      if (jump > 7) continue;
      appendMesh(envelopeMesh, skirt(samples, targets));
      envelopeLoops += 1;
    }
    if (floorMesh.indices.length) {
      const mesh = encodeMesh(Float32Array.from(floorMesh.positions), Uint32Array.from(floorMesh.indices));
      elements.push({
        id: `lobby-junction:floor:${id}`,
        note: "Smooth base where this lobby solid meets the slab. Clear gaps stay open.",
        ...mesh,
      });
    }
    if (envelopeMesh.indices.length) {
      const mesh = encodeMesh(Float32Array.from(envelopeMesh.positions), Uint32Array.from(envelopeMesh.indices));
      elements.push({
        id: `lobby-junction:envelope:${id}`,
        note: "Smooth hem where this lobby wall meets the enclosure. Openings stay open.",
        ...mesh,
      });
    }
    report.push({ id, floor: floorLoops, envelope: envelopeLoops });
  }

  writeFileSync(RECORD, JSON.stringify({
    contract: THREE_ROOM_TRIAL_GEOMETRY_CONTRACT,
    status: "provisional",
    approved: false,
    acceptedModel: false,
    exteriorRoof: "excluded",
    replacesSharedFloor: false,
    elements,
  }));
  console.log(report);
}

main();
