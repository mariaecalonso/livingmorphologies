/**
 * Brings fused chunk walls down to the slab with a closed connector and a Boolean union.
 * One wall is tested first. The slab is never an operand that gets written.
 * Openings, courtyards, and the walkable floor stay as they are.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { partitionSurfaceRoles, ROLE_CODE } from "@/lib/interpretation/engine/region-resolve";
import { readEnclosureReferenceMesh } from "@/lib/interpretation/enclosure-reference";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { openSkyZones, pointInsideRing } from "@/lib/interpretation/pipeline/constraint-geometry";
import { booleanIntersection, booleanUnion, booleanVolume } from "@/lib/skill4/boolean-adapter";
import { closeConnectorLoft } from "@/lib/skill4/boolean-conditioning";
import { calmSurface } from "@/lib/skill4/cluster-void";

const RECORD = "data/interpretation/three-room-trial-geometry.json";
const SLAB_Y = 0.45;
const RING = 8;

type Point = [number, number, number];
type Sample = { point: Point; outward: Point; roll: number };
type StoredElement = { id?: string; positions?: string; indices?: string; note?: string; occupancyId?: string; zoneId?: string };

function decode(value: string, floats: boolean) {
  const bytes = Buffer.from(value, "base64");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return floats ? new Float32Array(copy.buffer) : new Uint32Array(copy.buffer);
}

function corner(positions: Float32Array, vertex: number): Point {
  const index = vertex * 3;
  return [positions[index], positions[index + 1], positions[index + 2]];
}

function sub(left: Point, right: Point): Point {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

function dot(left: Point, right: Point) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function cellKey(x: number, z: number, size: number) {
  return `${Math.floor(x / size)}:${Math.floor(z / size)}`;
}

function indexTriangles(positions: Float32Array, indices: Uint32Array, size: number, accept: (triangle: number) => boolean, maxSpan = size * 6) {
  const cells = new Map<string, number[]>();
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    if (!accept(triangle)) continue;
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (let cornerIndex = 0; cornerIndex < 3; cornerIndex += 1) {
      const vertex = indices[triangle + cornerIndex] * 3;
      minX = Math.min(minX, positions[vertex]);
      maxX = Math.max(maxX, positions[vertex]);
      minZ = Math.min(minZ, positions[vertex + 2]);
      maxZ = Math.max(maxZ, positions[vertex + 2]);
    }
    if (maxX - minX > maxSpan || maxZ - minZ > maxSpan) continue;
    const x0 = Math.floor(minX / size);
    const x1 = Math.floor(maxX / size);
    const z0 = Math.floor(minZ / size);
    const z1 = Math.floor(maxZ / size);
    for (let x = x0; x <= x1; x += 1) {
      for (let z = z0; z <= z1; z += 1) {
        const key = `${x}:${z}`;
        const list = cells.get(key);
        if (list) list.push(triangle);
        else cells.set(key, [triangle]);
      }
    }
  }
  return { positions, indices, cells, size };
}

function onSlab(index: ReturnType<typeof indexTriangles>, x: number, z: number) {
  const list = index.cells.get(cellKey(x, z, index.size));
  if (!list) return false;
  for (const triangle of list) {
    const a = corner(index.positions, index.indices[triangle]);
    const b = corner(index.positions, index.indices[triangle + 1]);
    const c = corner(index.positions, index.indices[triangle + 2]);
    const area = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]);
    if (Math.abs(area) < 1e-6) continue;
    const ab = (b[0] - a[0]) * (z - a[2]) - (b[2] - a[2]) * (x - a[0]);
    const bc = (c[0] - b[0]) * (z - b[2]) - (c[2] - b[2]) * (x - b[0]);
    const ca = (a[0] - c[0]) * (z - c[2]) - (a[2] - c[2]) * (x - c[0]);
    if ((ab >= -1e-4 && bc >= -1e-4 && ca >= -1e-4) || (ab <= 1e-4 && bc <= 1e-4 && ca <= 1e-4)) return true;
  }
  return false;
}

function nearest(index: ReturnType<typeof indexTriangles>, point: Point, limit: number) {
  const reach = Math.ceil(limit / index.size);
  const x = Math.floor(point[0] / index.size);
  const z = Math.floor(point[2] / index.size);
  let best = limit;
  for (let ix = x - reach; ix <= x + reach; ix += 1) {
    for (let iz = z - reach; iz <= z + reach; iz += 1) {
      const list = index.cells.get(`${ix}:${iz}`);
      if (!list) continue;
      for (const triangle of list) {
        const a = corner(index.positions, index.indices[triangle]);
        const b = corner(index.positions, index.indices[triangle + 1]);
        const c = corner(index.positions, index.indices[triangle + 2]);
        const distance = Math.hypot((a[0] + b[0] + c[0]) / 3 - point[0], (a[1] + b[1] + c[1]) / 3 - point[1], (a[2] + b[2] + c[2]) / 3 - point[2]);
        if (distance < best) best = distance;
      }
    }
  }
  return best < limit ? best : null;
}

function inCourtyard(x: number, z: number) {
  return openSkyZones().some((zone) => pointInsideRing(zone.polygon, x, z));
}

function openingIndex() {
  const mesh = readEnclosureReferenceMesh("openings");
  const cells = new Map<string, Point[]>();
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const point: Point = [0, 0, 0];
    for (let cornerIndex = 0; cornerIndex < 3; cornerIndex += 1) {
      const vertex = mesh.indices[triangle + cornerIndex] * 3;
      point[0] += mesh.positions[vertex];
      point[1] += mesh.positions[vertex + 1];
      point[2] += mesh.positions[vertex + 2];
    }
    point[0] /= 3;
    point[1] /= 3;
    point[2] /= 3;
    if (point[1] < 0 || point[1] > 8) continue;
    const key = `${Math.floor(point[0] / 6)}:${Math.floor(point[2] / 6)}`;
    const list = cells.get(key);
    if (list) list.push(point);
    else cells.set(key, [point]);
  }
  return cells;
}

function nearOpening(index: ReturnType<typeof openingIndex>, point: Point) {
  const x = Math.floor(point[0] / 6);
  const z = Math.floor(point[2] / 6);
  for (let ix = x - 1; ix <= x + 1; ix += 1) {
    for (let iz = z - 1; iz <= z + 1; iz += 1) {
      const list = index.get(`${ix}:${iz}`);
      if (!list) continue;
      for (const sample of list) {
        if (Math.hypot(sample[0] - point[0], sample[1] - point[1], sample[2] - point[2]) <= 2.5) return true;
      }
    }
  }
  return false;
}

function horizontalUnit(normal: Point): Point {
  const length = Math.hypot(normal[0], normal[2]);
  if (length < 1e-4) return [0, 0, 0];
  return [normal[0] / length, 0, normal[2] / length];
}

function wallChains(positions: Float32Array, indices: Uint32Array) {
  const partition = partitionSurfaceRoles(positions, indices);
  const wallLike = (triangle: number) => {
    if (partition.labels[triangle] === ROLE_CODE.wall) return true;
    if (partition.labels[triangle] !== ROLE_CODE.support) return false;
    const a = corner(positions, indices[triangle * 3]);
    const b = corner(positions, indices[triangle * 3 + 1]);
    const c = corner(positions, indices[triangle * 3 + 2]);
    const face = normalOf(a, b, c);
    const length = Math.hypot(face[0], face[1], face[2]) || 1;
    return Math.abs(face[1] / length) < 0.55;
  };
  const edges = new Map<string, { a: number; b: number; triangle: number; count: number }>();
  for (let triangle = 0; triangle < partition.labels.length; triangle += 1) {
    if (!wallLike(triangle)) continue;
    const verts = [indices[triangle * 3], indices[triangle * 3 + 1], indices[triangle * 3 + 2]];
    for (let cornerIndex = 0; cornerIndex < 3; cornerIndex += 1) {
      const a = verts[cornerIndex];
      const b = verts[(cornerIndex + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const existing = edges.get(key);
      if (existing) existing.count += 1;
      else edges.set(key, { a, b, triangle, count: 1 });
    }
  }
  const lower: { a: number; b: number; face: Point }[] = [];
  for (const edge of edges.values()) {
    if (edge.count !== 1) continue;
    const third = [indices[edge.triangle * 3], indices[edge.triangle * 3 + 1], indices[edge.triangle * 3 + 2]].find((vertex) => vertex !== edge.a && vertex !== edge.b);
    if (third === undefined) continue;
    const a = corner(positions, edge.a);
    const b = corner(positions, edge.b);
    const c = corner(positions, third);
    const midY = (a[1] + b[1]) / 2;
    const span = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (midY < SLAB_Y + 0.35 || midY > SLAB_Y + 8 || Math.abs(a[1] - b[1]) > 2.4 || c[1] < midY + 0.04 || span < 0.12 || span > 10) continue;
    const face = normalOf(a, b, c);
    const faceLength = Math.hypot(face[0], face[1], face[2]) || 1;
    if (Math.abs(face[1] / faceLength) > 0.55) continue;
    lower.push({ a: edge.a, b: edge.b, face });
  }
  return boundaryChains(lower).map((chain) => chain.vertices.map((vertex) => {
    const incident = lower.filter((edge) => edge.a === vertex || edge.b === vertex);
    const face = incident.reduce<Point>((sum, edge) => [sum[0] + edge.face[0], sum[1] + edge.face[1], sum[2] + edge.face[2]], [0, 0, 0]);
    return { point: corner(positions, vertex), outward: horizontalUnit(face) };
  }));
}

function normalOf(a: Point, b: Point, c: Point): Point {
  const ab = sub(b, a);
  const ac = sub(c, a);
  return [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
}

function boundaryChains(edges: { a: number; b: number; face: Point }[]) {
  const incident = new Map<number, number[]>();
  for (let index = 0; index < edges.length; index += 1) {
    for (const vertex of [edges[index].a, edges[index].b]) {
      const list = incident.get(vertex) ?? [];
      list.push(index);
      incident.set(vertex, list);
    }
  }
  const used = new Set<number>();
  const chains: { vertices: number[]; loop: boolean }[] = [];
  const walk = (start: number, firstEdge: number) => {
    const vertices = [start];
    let edge = firstEdge;
    let vertex = start;
    while (!used.has(edge)) {
      used.add(edge);
      const current = edges[edge];
      vertex = current.a === vertex ? current.b : current.a;
      vertices.push(vertex);
      const options = (incident.get(vertex) ?? []).filter((candidate) => !used.has(candidate));
      if (options.length !== 1) break;
      edge = options[0];
    }
    return vertices;
  };
  for (let index = 0; index < edges.length; index += 1) {
    if (used.has(index)) continue;
    const edge = edges[index];
    const degree = (vertex: number) => incident.get(vertex)?.length ?? 0;
    const start = degree(edge.a) !== 2 ? edge.a : edge.b;
    const vertices = walk(start, index);
    const loop = vertices.length > 3 && vertices[0] === vertices[vertices.length - 1];
    if (loop) vertices.pop();
    if (vertices.length >= 2) chains.push({ vertices, loop });
  }
  return chains;
}

function resample(chain: { point: Point; outward: Point }[]) {
  if (chain.length < 2) return [];
  const samples: { point: Point; outward: Point }[] = [];
  for (let index = 0; index < chain.length - 1; index += 1) {
    const from = chain[index];
    const to = chain[index + 1];
    const span = Math.hypot(to.point[0] - from.point[0], to.point[1] - from.point[1], to.point[2] - from.point[2]);
    const steps = Math.max(1, Math.ceil(span / 0.9));
    for (let step = 0; step < steps; step += 1) {
      const t = step / steps;
      let outward: Point = [
        from.outward[0] * (1 - t) + to.outward[0] * t,
        0,
        from.outward[2] * (1 - t) + to.outward[2] * t,
      ];
      if (from.outward[0] * to.outward[0] + from.outward[2] * to.outward[2] < 0) {
        outward = [from.outward[0] * (1 - t) - to.outward[0] * t, 0, from.outward[2] * (1 - t) - to.outward[2] * t];
      }
      const length = Math.hypot(outward[0], outward[2]) || 1;
      samples.push({
        point: [
          from.point[0] * (1 - t) + to.point[0] * t,
          from.point[1] * (1 - t) + to.point[1] * t,
          from.point[2] * (1 - t) + to.point[2] * t,
        ],
        outward: [outward[0] / length, 0, outward[2] / length],
      });
    }
  }
  const last = chain[chain.length - 1];
  samples.push({ point: last.point, outward: last.outward });
  return samples;
}

function rollFor(point: Point, outward: Point, shell: ReturnType<typeof indexTriangles>, slab: ReturnType<typeof indexTriangles>, openings: ReturnType<typeof openingIndex>) {
  const drop = point[1] - SLAB_Y;
  if (drop < 0.35 || drop > 8) return 0;
  let outwardWay = outward;
  let roll = Math.min(1.7, Math.max(0.45, drop * 0.42));
  const seats = (direction: Point, radius: number) => {
    const toe: Point = [point[0] + direction[0] * (0.18 + radius), SLAB_Y, point[2] + direction[2] * (0.18 + radius)];
    if (inCourtyard(toe[0], toe[2]) || !onSlab(slab, toe[0], toe[2]) || nearOpening(openings, point) || nearOpening(openings, toe)) return false;
    return nearest(shell, toe, 0.4) === null;
  };
  if (!seats(outwardWay, Math.min(roll, drop * 0.8))) outwardWay = [-outwardWay[0], 0, -outwardWay[2]];
  while (roll > 0.45 && !seats(outwardWay, roll)) roll *= 0.82;
  if (!seats(outwardWay, roll)) return 0;
  return { outward: outwardWay, roll };
}

function runsOf(chain: { point: Point; outward: Point }[], shell: ReturnType<typeof indexTriangles>, slab: ReturnType<typeof indexTriangles>, openings: ReturnType<typeof openingIndex>) {
  const samples = resample(chain);
  const runs: Sample[][] = [];
  let run: Sample[] = [];
  for (const sample of samples) {
    const fit = rollFor(sample.point, sample.outward, shell, slab, openings);
    if (!fit) {
      if (run.length >= 6) runs.push(run);
      run = [];
      continue;
    }
    run.push({ point: sample.point, outward: fit.outward, roll: fit.roll });
  }
  if (run.length >= 6) runs.push(run);
  for (const run of runs) {
    for (let pass = 0; pass < 2; pass += 1) {
      const next = run.map((sample) => sample.roll);
      for (let index = 1; index < run.length - 1; index += 1) next[index] = run[index].roll * 0.5 + (run[index - 1].roll + run[index + 1].roll) * 0.25;
      run.forEach((sample, index) => {
        sample.roll = next[index];
      });
    }
  }
  return runs;
}

function ringAt(sample: Sample): Point[] {
  const roll = sample.roll;
  const outward = sample.outward;
  const point = sample.point;
  const at = (ox: number, y: number): Point => [point[0] + outward[0] * ox, y, point[2] + outward[2] * ox];
  const arc = (t: number): Point => {
    const theta = Math.PI + t * (Math.PI / 2);
    return at(0.18 + roll + roll * Math.cos(theta), SLAB_Y + roll + roll * Math.sin(theta));
  };
  return [
    at(-0.28, point[1] + 0.32),
    at(0.16, point[1] + 0.1),
    at(0.18, SLAB_Y + roll),
    arc(0.35),
    arc(0.7),
    arc(1),
    at(0.18 + roll * 0.72, SLAB_Y - 0.12),
    at(-0.28, SLAB_Y - 0.12),
  ];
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

function allowedOutward(sample: Sample, y: number) {
  if (y >= SLAB_Y + sample.roll) return 0.32;
  const dy = y - (SLAB_Y + sample.roll);
  return 0.18 + sample.roll - Math.sqrt(Math.max(0, sample.roll * sample.roll - dy * dy));
}

function floorBumps(mesh: IsoMesh, samples: Sample[]) {
  let bumps = 0;
  const positions = mesh.positions;
  for (let index = 0; index < positions.length; index += 3) {
    const y = positions[index + 1];
    if (y <= SLAB_Y + 0.04) continue;
    let best = Infinity;
    let chosen = samples[0];
    let outward = 0;
    for (const sample of samples) {
      const dx = positions[index] - sample.point[0];
      const dz = positions[index + 2] - sample.point[2];
      const distance = dx * dx + dz * dz;
      if (distance < best) {
        best = distance;
        chosen = sample;
        outward = dx * sample.outward[0] + dz * sample.outward[2];
      }
    }
    if (y > chosen.point[1] + 0.6 || outward > allowedOutward(chosen, y) + 0.12) bumps += 1;
  }
  return bumps;
}

function connectorFor(samples: Sample[], trace = false) {
  const step = Math.max(1, Math.ceil(samples.length / 36));
  const stations = samples.filter((_, index) => index % step === 0);
  if (stations[stations.length - 1] !== samples[samples.length - 1]) stations.push(samples[samples.length - 1]);
  if (stations.length < 2) return null;
  const open = openLoft(stations.map((sample) => ringAt(sample)));
  const closed = closeConnectorLoft(open, RING, stations.length);
  if (closed.status !== "ready" || !closed.mesh) {
    if (trace) console.log(JSON.stringify({ reject: closed.reason || closed.status }));
    return null;
  }
  const calmed = calmSurface(closed.mesh);
  const bumps = floorBumps(calmed, stations);
  const rawBumps = floorBumps(closed.mesh, stations);
  if (trace) console.log(JSON.stringify({ bumps, rawBumps, stations: stations.length, roll: stations[0].roll }));
  if (bumps > 0) return rawBumps > 0 ? null : closed.mesh;
  return calmed;
}

function asIso(positions: Float32Array, indices: Uint32Array): IsoMesh {
  return { positions, normals: new Float32Array(positions.length), indices, triangles: indices.length / 3 };
}

async function overlapVolume(parent: IsoMesh, piece: IsoMesh) {
  const hit = await booleanIntersection(parent, piece);
  if (!hit.mesh) return 0;
  return Math.abs(await booleanVolume(hit.mesh) ?? 0);
}

async function unite(parent: IsoMesh, pieces: IsoMesh[]) {
  let tool: IsoMesh | null = null;
  let added = 0;
  for (const piece of pieces) {
    if (!tool) {
      tool = piece;
      added = 1;
      continue;
    }
    const merged = await booleanUnion(tool, piece);
    if (merged.status !== "ready" || !merged.mesh) continue;
    tool = merged.mesh;
    added += 1;
  }
  if (!tool) return { mesh: parent, added: 0 };
  const merged = await booleanUnion(parent, tool);
  if (merged.status !== "ready" || !merged.mesh) return { mesh: parent, added: 0 };
  return { mesh: merged.mesh, added };
}

async function main() {
  const stored = JSON.parse(readFileSync(RECORD, "utf8")) as { elements?: StoredElement[] };
  const elements = stored.elements ?? [];
  const slab = elements.find((element) => element.id === "building-floor:slab");
  if (!slab?.positions || !slab.indices) throw new Error("The slab is missing.");
  const slabPositions = slab.positions;
  const slabIndices = slab.indices;
  const slabMesh = asIso(decode(slab.positions, true) as Float32Array, decode(slab.indices, false) as Uint32Array);
  const slabIndex = indexTriangles(slabMesh.positions, slabMesh.indices, 8, () => true, 400);
  const exterior = readEnclosureReferenceMesh("exterior");
  const shell = indexTriangles(exterior.positions, exterior.indices, 4, (triangle) => {
    let y = 0;
    for (let cornerIndex = 0; cornerIndex < 3; cornerIndex += 1) y += exterior.positions[exterior.indices[triangle + cornerIndex] * 3 + 1];
    return y / 3 < 10;
  });
  const openings = openingIndex();
  const unions = elements.filter((element) => String(element.id ?? "").startsWith("cluster-union:") && element.positions && element.indices);
  const prepare = (element: StoredElement) => {
    const positions = decode(element.positions ?? "", true) as Float32Array;
    const indices = decode(element.indices ?? "", false) as Uint32Array;
    const runs = wallChains(positions, indices).flatMap((chain) => runsOf(chain, shell, slabIndex, openings));
    return { element, positions, indices, runs };
  };
  const ordered = [...unions].sort((a, b) => (a.indices?.length ?? 0) - (b.indices?.length ?? 0));
  const host = prepare(ordered[0]);
  const run = [...host.runs].sort((a, b) => b.length - a.length)[0];
  console.log(JSON.stringify({ test: host.element.id, runs: host.runs.length, longest: run?.length ?? 0 }));
  if (!run) throw new Error("No local wall was available to test.");
  const trialPiece = connectorFor(run, true);
  if (!trialPiece) throw new Error("The local connector was rejected.");
  const wallOverlap = await overlapVolume(asIso(host.positions, host.indices), trialPiece);
  const trial = await booleanUnion(asIso(host.positions, host.indices), trialPiece);
  const slabUntouched = slab.positions === slabPositions && slab.indices === slabIndices;
  const local = {
    id: host.element.id,
    stations: run.length,
    wallOverlap: Number(wallOverlap.toFixed(3)),
    union: trial.status,
    triangles: trial.mesh?.triangles ?? 0,
    slabUntouched,
  };
  console.log(JSON.stringify({ local }));
  if (!slabUntouched || wallOverlap < 0.05 || trial.status !== "ready" || !trial.mesh) {
    throw new Error("The local wall-to-slab union was rejected. The chunk was not changed.");
  }
  const report: { id: string; connectors: number; triangles: number }[] = [];
  for (const element of ordered) {
    const item = element === host.element ? host : prepare(element);
    const pieces: IsoMesh[] = [];
    for (const samples of item.runs) {
      const piece = connectorFor(samples);
      if (piece) pieces.push(piece);
    }
    const united = await unite(asIso(item.positions, item.indices), pieces);
    if (slab.positions !== slabPositions || slab.indices !== slabIndices) throw new Error("The slab changed. The write was stopped.");
    const encoded = encodeMesh(united.mesh.positions, united.mesh.indices);
    item.element.positions = encoded.positions;
    item.element.indices = encoded.indices;
    item.element.note = "Fused clusters stay one solid. Continuous walls are brought to the slab by a closed connector. The slab is unchanged.";
    report.push({ id: String(item.element.id), connectors: united.added, triangles: united.mesh.triangles });
    console.log(JSON.stringify(report[report.length - 1]));
  }
  if (slab.positions !== slabPositions || slab.indices !== slabIndices) throw new Error("The slab changed. The write was stopped.");
  const body = {
    contract: "three-room-trial-geometry-v1",
    status: "provisional",
    approved: false,
    acceptedModel: false,
    exteriorRoof: "excluded",
    replacesSharedFloor: false,
    note: "Cluster fusion is kept. Continuous walls meet the slab through a closed connector and a Boolean union. Openings stay open and the slab is unchanged. Provisional geometry only.",
    elements,
  };
  writeFileSync(RECORD, JSON.stringify(body));
  console.log(JSON.stringify({ wrote: true, report }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
