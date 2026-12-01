/**
 * Fuses chunk clusters that touch, or that sit a short distance apart on one wall.
 * The blend is Hybrid Cluster's closed connector, then booleanUnion.
 * calmSurface fairs the join. Wider gaps, openings, and courtyards stay open.
 * The slab, the enclosure, and the smoothed parts are read and not rewritten.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { readEnclosureReferenceMesh } from "@/lib/interpretation/enclosure-reference";
import { openSkyZones, pointInsideRing } from "@/lib/interpretation/pipeline/constraint-geometry";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { booleanIntersection, booleanUnion, booleanVolume } from "@/lib/skill4/boolean-adapter";
import { closeConnectorLoft } from "@/lib/skill4/boolean-conditioning";
import { calmSurface } from "@/lib/skill4/cluster-void";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

const RECORD = "data/interpretation/three-room-trial-geometry.json";
const ROOMS = [
  "private-staff-lobby",
  "architecture-design-studio",
  "product-design-studio",
  "biological-research-lab",
  "interdisciplinary-collaboration-hub",
];
const TOUCH = 0.22;
const CRACK = 1.1;

type Point = [number, number, number];
type Solid = {
  id: string;
  zoneId: string;
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array;
  min: Point;
  max: Point;
};

function decode(value: string, floats: boolean) {
  const bytes = Buffer.from(value, "base64");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return floats ? new Float32Array(copy.buffer) : new Uint32Array(copy.buffer);
}

function bounds(positions: Float32Array): { min: Point; max: Point } {
  const min: Point = [Infinity, Infinity, Infinity];
  const max: Point = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[index + axis]);
      max[axis] = Math.max(max[axis], positions[index + axis]);
    }
  }
  return { min, max };
}

function vertexNormals(positions: Float32Array, indices: Uint32Array) {
  const normals = new Float32Array(positions.length);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    for (const vertex of [a, b, c]) {
      normals[vertex] += nx;
      normals[vertex + 1] += ny;
      normals[vertex + 2] += nz;
    }
  }
  return normals;
}

function gridOf(positions: Float32Array, size: number) {
  const cells = new Map<string, number[]>();
  for (let vertex = 0; vertex < positions.length; vertex += 3) {
    const key = `${Math.floor(positions[vertex] / size)}:${Math.floor(positions[vertex + 1] / size)}:${Math.floor(positions[vertex + 2] / size)}`;
    const list = cells.get(key);
    if (list) list.push(vertex / 3);
    else cells.set(key, [vertex / 3]);
  }
  return cells;
}

function separated(a: Solid, b: Solid, gap: number) {
  return a.max[0] < b.min[0] - gap || b.max[0] < a.min[0] - gap
    || a.max[1] < b.min[1] - gap || b.max[1] < a.min[1] - gap
    || a.max[2] < b.min[2] - gap || b.max[2] < a.min[2] - gap;
}

function approach(a: Solid, b: Solid) {
  const size = 1;
  const cells = gridOf(b.positions, size);
  let best = CRACK;
  let count = 0;
  const close: Point[] = [];
  let bestA = 0;
  let bestB = 0;
  for (let vertex = 0; vertex < a.positions.length; vertex += 6) {
    const x = Math.floor(a.positions[vertex] / size);
    const y = Math.floor(a.positions[vertex + 1] / size);
    const z = Math.floor(a.positions[vertex + 2] / size);
    for (let ix = x - 2; ix <= x + 2; ix += 1) {
      for (let iy = y - 2; iy <= y + 2; iy += 1) {
        for (let iz = z - 2; iz <= z + 2; iz += 1) {
          const list = cells.get(`${ix}:${iy}:${iz}`);
          if (!list) continue;
          for (const other of list) {
            const ox = other * 3;
            const dx = a.positions[vertex] - b.positions[ox];
            const dy = a.positions[vertex + 1] - b.positions[ox + 1];
            const dz = a.positions[vertex + 2] - b.positions[ox + 2];
            const distance = Math.hypot(dx, dy, dz);
            if (distance < best) {
              best = distance;
              bestA = vertex / 3;
              bestB = other;
            }
            if (distance <= CRACK && close.length < 2400) {
              count += 1;
              if (count % 3 === 0) {
                close.push(
                  [a.positions[vertex], a.positions[vertex + 1], a.positions[vertex + 2]],
                  [b.positions[ox], b.positions[ox + 1], b.positions[ox + 2]],
                );
              }
            }
          }
        }
      }
    }
  }
  return { best, count, close, bestA, bestB };
}

function unit(normals: Float32Array, vertex: number): Point {
  const index = vertex * 3;
  const length = Math.hypot(normals[index], normals[index + 1], normals[index + 2]) || 1;
  return [normals[index] / length, normals[index + 1] / length, normals[index + 2] / length];
}

function inCourtyard(point: Point) {
  return openSkyZones().some((zone) => pointInsideRing(zone.polygon, point[0], point[2]));
}

function nearOpening(index: ReturnType<typeof openingIndex>, point: Point) {
  const reach = 1;
  const x = Math.floor(point[0] / 6);
  const z = Math.floor(point[2] / 6);
  for (let ix = x - reach; ix <= x + reach; ix += 1) {
    for (let iz = z - reach; iz <= z + reach; iz += 1) {
      const list = index.get(`${ix}:${iz}`);
      if (!list) continue;
      for (const sample of list) {
        if (Math.hypot(sample[0] - point[0], sample[1] - point[1], sample[2] - point[2]) <= 2.5) return true;
      }
    }
  }
  return false;
}

function openingIndex() {
  const mesh = readEnclosureReferenceMesh("openings");
  const cells = new Map<string, Point[]>();
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    let y = 0;
    const point: Point = [0, 0, 0];
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = mesh.indices[triangle + corner] * 3;
      point[0] += mesh.positions[vertex];
      point[1] += mesh.positions[vertex + 1];
      point[2] += mesh.positions[vertex + 2];
      y += mesh.positions[vertex + 1];
    }
    if (y / 3 < 0 || y / 3 > 8) continue;
    point[0] /= 3;
    point[1] /= 3;
    point[2] /= 3;
    const key = `${Math.floor(point[0] / 6)}:${Math.floor(point[2] / 6)}`;
    const list = cells.get(key);
    if (list) list.push(point);
    else cells.set(key, [point]);
  }
  return cells;
}

const SAMPLES = 8;
const PENETRATE = 0.28;
const OVERLAP = 0.05;

function add(a: Point, b: Point): Point {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function mul(a: Point, scale: number): Point {
  return [a[0] * scale, a[1] * scale, a[2] * scale];
}

function dot(a: Point, b: Point) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Point, b: Point): Point {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a: Point): Point {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
}

function patches(points: Point[]) {
  const pairs: { a: Point; b: Point; mid: Point }[] = [];
  for (let index = 0; index < points.length; index += 2) {
    const a = points[index];
    const b = points[index + 1];
    pairs.push({
      a,
      b,
      mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
    });
  }
  const used = new Set<number>();
  const groups: { a: Point; b: Point; mid: Point }[][] = [];
  for (let index = 0; index < pairs.length; index += 1) {
    if (used.has(index)) continue;
    const group = [pairs[index]];
    used.add(index);
    for (let cursor = 0; cursor < group.length; cursor += 1) {
      const origin = group[cursor].mid;
      for (let other = 0; other < pairs.length; other += 1) {
        if (used.has(other)) continue;
        const mid = pairs[other].mid;
        if (Math.hypot(mid[0] - origin[0], mid[1] - origin[1], mid[2] - origin[2]) > 1.8) continue;
        used.add(other);
        group.push(pairs[other]);
      }
    }
    if (group.length >= 4) groups.push(group);
  }
  return groups;
}

function openLoft(rings: Point[][]): IsoMesh {
  const count = rings[0].length;
  const positions = new Float32Array(rings.length * count * 3);
  rings.forEach((ring, station) => {
    ring.forEach((point, sample) => {
      const offset = (station * count + sample) * 3;
      positions[offset] = point[0];
      positions[offset + 1] = point[1];
      positions[offset + 2] = point[2];
    });
  });
  const indices: number[] = [];
  for (let station = 0; station < rings.length - 1; station += 1) {
    for (let sample = 0; sample < count; sample += 1) {
      const next = (sample + 1) % count;
      const a = station * count + sample;
      const b = station * count + next;
      const c = (station + 1) * count + next;
      const d = (station + 1) * count + sample;
      indices.push(a, b, c, a, c, d);
    }
  }
  const indexBuffer = Uint32Array.from(indices);
  return { positions, normals: new Float32Array(positions.length), indices: indexBuffer, triangles: indexBuffer.length / 3 };
}

function closedConnector(group: { a: Point; b: Point; mid: Point }[], openings: ReturnType<typeof openingIndex>) {
  const center: Point = [0, 0, 0];
  let gap: Point = [0, 0, 0];
  let gapLength = 0;
  for (const pair of group) {
    center[0] += pair.mid[0];
    center[1] += pair.mid[1];
    center[2] += pair.mid[2];
    const delta = sub(pair.b, pair.a);
    gap = add(gap, delta);
    gapLength += Math.hypot(delta[0], delta[1], delta[2]);
  }
  center[0] /= group.length;
  center[1] /= group.length;
  center[2] /= group.length;
  const axis = normalize(gap);
  let tangent: Point = [0, 0, 0];
  const offsets = group.map((pair) => {
    const delta = sub(pair.mid, center);
    return sub(delta, mul(axis, dot(delta, axis)));
  });
  let xx = 0;
  let yy = 0;
  let zz = 0;
  let xy = 0;
  let xz = 0;
  let yz = 0;
  for (const point of offsets) {
    xx += point[0] * point[0];
    yy += point[1] * point[1];
    zz += point[2] * point[2];
    xy += point[0] * point[1];
    xz += point[0] * point[2];
    yz += point[1] * point[2];
  }
  let vector = offsets.find((point) => Math.hypot(point[0], point[1], point[2]) > 1e-4) ?? [0, 1, 0];
  for (let pass = 0; pass < 12; pass += 1) {
    vector = normalize([
      xx * vector[0] + xy * vector[1] + xz * vector[2],
      xy * vector[0] + yy * vector[1] + yz * vector[2],
      xz * vector[0] + yz * vector[1] + zz * vector[2],
    ]);
  }
  tangent = normalize(sub(vector, mul(axis, dot(vector, axis))));
  if (Math.hypot(tangent[0], tangent[1], tangent[2]) < 0.5) {
    tangent = Math.abs(axis[1]) < 0.9 ? normalize(cross(axis, [0, 1, 0])) : normalize(cross(axis, [1, 0, 0]));
  }
  const bitangent = normalize(cross(axis, tangent));
  let length = 0;
  for (const point of offsets) length = Math.max(length, Math.abs(dot(point, tangent)) * 2);
  const halfGap = gapLength / group.length / 2 + PENETRATE;
  const steps = Math.max(2, Math.min(16, Math.round(Math.max(length, 0.2) / 0.55) + 1));
  const rings: Point[][] = [];
  for (let station = 0; station < steps; station += 1) {
    const u = station / (steps - 1);
    const bulge = Math.sin(Math.PI * u);
    const origin = add(center, mul(tangent, (u - 0.5) * Math.max(length, 0.2)));
    const ring: Point[] = [];
    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const angle = (Math.PI * 2 * sample) / SAMPLES;
      ring.push(add(origin, add(
        mul(axis, Math.cos(angle) * halfGap),
        mul(bitangent, Math.sin(angle) * 0.36 * (1 + 0.45 * bulge)),
      )));
    }
    rings.push(ring);
  }
  for (const ring of rings) {
    for (const point of ring) {
      if (inCourtyard(point) || nearOpening(openings, point)) return null;
    }
  }
  const open = openLoft(rings);
  const closed = closeConnectorLoft(open, SAMPLES, steps);
  if (closed.status !== "ready" || !closed.mesh) return null;
  return calmSurface(closed.mesh);
}

function asIso(solid: Solid): IsoMesh {
  return {
    positions: solid.positions,
    normals: solid.normals,
    indices: solid.indices,
    triangles: solid.indices.length / 3,
  };
}

async function overlapVolume(parent: IsoMesh, piece: IsoMesh) {
  const hit = await booleanIntersection(parent, piece);
  if (!hit.mesh) return 0;
  return Math.abs(await booleanVolume(hit.mesh) ?? 0);
}

async function main() {
  const assembly = selectedClusterAssembly();
  if (!assembly) throw new Error("No selected assembly.");
  const locations = JSON.parse(readFileSync("data/interpretation/room-locations.json", "utf8")) as { rooms: { roomId: string; zoneIds: string[] }[] };
  const zones = new Set(ROOMS.flatMap((roomId) => locations.rooms.find((room) => room.roomId === roomId)?.zoneIds ?? []));
  const owned = assembly.occupancy.filter((record) => zones.has(record.zoneId));
  const solids: Solid[] = owned.map((record) => {
    const part = readSmoothedPart(record.occupancyId);
    const positions = decode(part.positions, true) as Float32Array;
    const indices = decode(part.indices, false) as Uint32Array;
    const box = bounds(positions);
    return {
      id: record.occupancyId,
      zoneId: record.zoneId,
      positions,
      indices,
      normals: vertexNormals(positions, indices),
      min: box.min,
      max: box.max,
    };
  });
  console.log(JSON.stringify(solids.map((solid) => ({ id: solid.id, triangles: solid.indices.length / 3 }))));
  const openings = openingIndex();
  const parent = solids.map((_, index) => index);
  const find = (index: number): number => parent[index] === index ? index : (parent[index] = find(parent[index]));
  const blends: { a: number; b: number; groups: { a: Point; b: Point; mid: Point }[][] }[] = [];
  const links: { a: string; b: string; distance: number; blend: boolean }[] = [];
  for (let left = 0; left < solids.length; left += 1) {
    for (let right = left + 1; right < solids.length; right += 1) {
      if (separated(solids[left], solids[right], CRACK)) continue;
      const gap = approach(solids[left], solids[right]);
      if (gap.best > CRACK) continue;
      const touch = gap.best <= TOUCH;
      const normalA = unit(solids[left].normals, gap.bestA);
      const normalB = unit(solids[right].normals, gap.bestB);
      const facing = normalA[0] * normalB[0] + normalA[1] * normalB[1] + normalA[2] * normalB[2] < -0.15
        && Math.abs(normalA[1]) < 0.72
        && Math.abs(normalB[1]) < 0.72;
      const mid: Point = [
        (solids[left].positions[gap.bestA * 3] + solids[right].positions[gap.bestB * 3]) / 2,
        (solids[left].positions[gap.bestA * 3 + 1] + solids[right].positions[gap.bestB * 3 + 1]) / 2,
        (solids[left].positions[gap.bestA * 3 + 2] + solids[right].positions[gap.bestB * 3 + 2]) / 2,
      ];
      const blocked = inCourtyard(mid) || nearOpening(openings, mid);
      const blend = !touch && facing && !blocked && gap.count >= 12;
      if (!touch && !blend) continue;
      parent[find(right)] = find(left);
      links.push({ a: solids[left].id, b: solids[right].id, distance: Number(gap.best.toFixed(2)), blend });
      if (blend) blends.push({ a: left, b: right, groups: patches(gap.close) });
    }
  }
  console.log(JSON.stringify({ links, connectors: blends.reduce((sum, blend) => sum + blend.groups.length, 0) }, null, 2));
  const groups = new Map<number, number[]>();
  solids.forEach((_, index) => {
    const root = find(index);
    const list = groups.get(root) ?? [];
    list.push(index);
    groups.set(root, list);
  });
  const stored = JSON.parse(readFileSync(RECORD, "utf8")) as { elements?: Record<string, unknown>[] };
  const elements = (stored.elements ?? []).filter((element) => !String(element.id ?? "").startsWith("cluster-union:"));
  const report: { id: string; members: string[]; triangles: number; connectors: number }[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    let acc = asIso(solids[members[0]]);
    const ready = [members[0]];
    let failed = false;
    for (const index of members.slice(1)) {
      const merged = await booleanUnion(acc, asIso(solids[index]));
      if (merged.status !== "ready" || !merged.mesh) {
        console.log(JSON.stringify({ rejected: solids[index].id, reason: merged.reason }));
        failed = true;
        break;
      }
      acc = merged.mesh;
      ready.push(index);
      console.log(JSON.stringify({ united: solids[index].id, triangles: acc.triangles }));
    }
    if (failed || ready.length < 2) continue;
    let connectors = 0;
    for (const blend of blends) {
      if (!ready.includes(blend.a) || !ready.includes(blend.b)) continue;
      const parentA = asIso(solids[blend.a]);
      const parentB = asIso(solids[blend.b]);
      for (const group of blend.groups) {
        const connector = closedConnector(group, openings);
        if (!connector) continue;
        const volumeA = await overlapVolume(parentA, connector);
        const volumeB = await overlapVolume(parentB, connector);
        if (volumeA < OVERLAP || volumeB < OVERLAP) {
          console.log(JSON.stringify({ skip: "overlap", a: solids[blend.a].id, b: solids[blend.b].id, volumeA, volumeB }));
          continue;
        }
        const merged = await booleanUnion(acc, connector);
        if (merged.status !== "ready" || !merged.mesh) {
          console.log(JSON.stringify({ skip: "connector", a: solids[blend.a].id, b: solids[blend.b].id, reason: merged.reason }));
          continue;
        }
        acc = merged.mesh;
        connectors += 1;
      }
    }
    console.log(JSON.stringify({ calming: ready.map((index) => solids[index].id), triangles: acc.triangles }));
    const smoothed = calmSurface(acc);
    const ids = ready.map((index) => solids[index].id);
    elements.push({
      id: `cluster-union:${ids.join("|")}`,
      occupancyId: ids[0],
      zoneId: solids[ready[0]].zoneId,
      note: "Touching clusters are one solid. A closed connector fills a narrow shared wall. Wider gaps stay open.",
      ...encodeMesh(smoothed.positions, smoothed.indices),
    });
    report.push({ id: ids.join("|"), members: ids, triangles: smoothed.triangles, connectors });
  }
  const body = {
    contract: "three-room-trial-geometry-v1",
    status: "provisional",
    approved: false,
    acceptedModel: false,
    exteriorRoof: "excluded",
    replacesSharedFloor: false,
    note: "Touching and closely spaced wall clusters in the five-room chunk are one solid. The join is a closed connector, a Boolean union, and a calmed surface. Openings, courtyards, and wider gaps stay open. The slab and enclosure are unchanged. Provisional geometry only.",
    elements,
  };
  writeFileSync(RECORD, JSON.stringify(body));
  console.log(JSON.stringify({ unions: report.length, report }, null, 2));
}

main();
