/**
 * Continues the same wall runs in the five-room chunk down to the slab as a solid.
 * The fillet radius follows the local wall thickness, and the walkable floor stays flat.
 * Openings, courtyards, and uncertain gaps are left open.
 * Does not rewrite refined parts, the enclosure, or the shared floor.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { partitionSurfaceRoles, ROLE_CODE } from "@/lib/interpretation/engine/region-resolve";
import { readEnclosureReferenceMesh } from "@/lib/interpretation/enclosure-reference";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { openSkyZones, pointInsideRing } from "@/lib/interpretation/pipeline/constraint-geometry";
import { THREE_ROOM_TRIAL_GEOMETRY_CONTRACT } from "@/lib/interpretation/three-room-trial";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

const RECORD = "data/interpretation/three-room-trial-geometry.json";
const SLAB_Y = 0.45;
const ROOMS = [
  "private-staff-lobby",
  "architecture-design-studio",
  "product-design-studio",
  "biological-research-lab",
  "interdisciplinary-collaboration-hub",
];

type Point = [number, number, number];

function decode(value: string, floats: boolean) {
  const bytes = Buffer.from(value, "base64");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return floats ? new Float32Array(copy.buffer) : new Uint32Array(copy.buffer);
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
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = indices[triangle + corner] * 3;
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
        const distance = pointTriangle(point, index.positions, index.indices, triangle);
        if (distance < best) best = distance;
      }
    }
  }
  return best < limit ? best : null;
}

function pointTriangle(point: Point, positions: Float32Array, indices: Uint32Array, triangle: number) {
  const a = corner(positions, indices[triangle]);
  const b = corner(positions, indices[triangle + 1]);
  const c = corner(positions, indices[triangle + 2]);
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(point, a);
  const d00 = dot(ab, ab);
  const d01 = dot(ab, ac);
  const d11 = dot(ac, ac);
  const d20 = dot(ap, ab);
  const d21 = dot(ap, ac);
  const denom = d00 * d11 - d01 * d01 || 1;
  let v = (d11 * d20 - d01 * d21) / denom;
  let w = (d00 * d21 - d01 * d20) / denom;
  let u = 1 - v - w;
  if (u < 0 || v < 0 || w < 0) {
    u = Math.max(0, u);
    v = Math.max(0, v);
    w = Math.max(0, w);
    const sum = u + v + w || 1;
    u /= sum;
    v /= sum;
    w /= sum;
  }
  const hit: Point = [
    a[0] * u + b[0] * v + c[0] * w,
    a[1] * u + b[1] * v + c[1] * w,
    a[2] * u + b[2] * v + c[2] * w,
  ];
  return Math.hypot(hit[0] - point[0], hit[1] - point[1], hit[2] - point[2]);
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

function onSlab(index: ReturnType<typeof indexTriangles>, x: number, z: number) {
  const list = index.cells.get(cellKey(x, z, index.size));
  if (!list) return false;
  for (const triangle of list) {
    const a = corner(index.positions, index.indices[triangle]);
    const b = corner(index.positions, index.indices[triangle + 1]);
    const c = corner(index.positions, index.indices[triangle + 2]);
    const area = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]);
    if (Math.abs(area) < 1e-6) continue;
    const w0 = ((b[0] - a[0]) * (z - a[2]) - (x - a[0]) * (b[2] - a[2])) / area;
    const w1 = ((c[0] - b[0]) * (z - b[2]) - (x - b[0]) * (c[2] - b[2])) / ((c[0] - b[0]) * (a[2] - b[2]) - (a[0] - b[0]) * (c[2] - b[2]) || area);
    const ab = (b[0] - a[0]) * (z - a[2]) - (b[2] - a[2]) * (x - a[0]);
    const bc = (c[0] - b[0]) * (z - b[2]) - (c[2] - b[2]) * (x - b[0]);
    const ca = (a[0] - c[0]) * (z - c[2]) - (a[2] - c[2]) * (x - c[0]);
    if ((ab >= -1e-4 && bc >= -1e-4 && ca >= -1e-4) || (ab <= 1e-4 && bc <= 1e-4 && ca <= 1e-4)) return true;
    void w0;
    void w1;
  }
  return false;
}

function inCourtyard(x: number, z: number) {
  return openSkyZones().some((zone) => pointInsideRing(zone.polygon, x, z));
}

function growSolid(positions: Float32Array, indices: Uint32Array, slab: ReturnType<typeof indexTriangles>, openings: ReturnType<typeof indexTriangles>, shell: ReturnType<typeof indexTriangles>) {
  const partition = partitionSurfaceRoles(positions, indices);
  const wallLike = (triangle: number) => {
    if (partition.labels[triangle] === ROLE_CODE.wall) return true;
    if (partition.labels[triangle] !== ROLE_CODE.support) return false;
    const face = normalOf(corner(positions, indices[triangle * 3]), corner(positions, indices[triangle * 3 + 1]), corner(positions, indices[triangle * 3 + 2]));
    const length = Math.hypot(...face) || 1;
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
  const normalSum = new Map<number, Point>();
  const lower: { a: number; b: number; face: Point }[] = [];
  let considered = 0;
  let opened = 0;
  let offSlab = 0;
  let uncertain = 0;
  for (const edge of edges.values()) {
    if (edge.count !== 1) continue;
    considered += 1;
    const third = [indices[edge.triangle * 3], indices[edge.triangle * 3 + 1], indices[edge.triangle * 3 + 2]].find((vertex) => vertex !== edge.a && vertex !== edge.b);
    if (third === undefined) continue;
    const a = corner(positions, edge.a);
    const b = corner(positions, edge.b);
    const c = corner(positions, third);
    const midY = (a[1] + b[1]) / 2;
    const span = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (midY < SLAB_Y + 0.2 || midY > SLAB_Y + 8 || Math.abs(a[1] - b[1]) > 2.4 || c[1] < midY + 0.04 || span < 0.12 || span > 10) {
      uncertain += 1;
      continue;
    }
    const face = normalOf(a, b, c);
    const faceLength = Math.hypot(...face) || 1;
    if (Math.abs(face[1] / faceLength) > 0.55) {
      uncertain += 1;
      continue;
    }
    const mid: Point = [(a[0] + b[0]) / 2, midY, (a[2] + b[2]) / 2];
    if (midY <= 8 && nearest(openings, mid, 2.5) !== null) {
      opened += 1;
      continue;
    }
    lower.push({ a: edge.a, b: edge.b, face });
    for (const vertex of [edge.a, edge.b]) {
      const sum = normalSum.get(vertex) ?? [0, 0, 0];
      normalSum.set(vertex, [sum[0] + face[0], sum[1] + face[1], sum[2] + face[2]]);
    }
  }
  const outwardOf = new Map<number, Point>();
  for (const [vertex, normal] of normalSum) {
    const outward = horizontalUnit(normal);
    if (!canSeat(corner(positions, vertex), outward, slab, openings, shell)) {
      offSlab += 1;
      continue;
    }
    outwardOf.set(vertex, outward);
  }
  const seated = lower.filter((edge) => outwardOf.has(edge.a) && outwardOf.has(edge.b));
  const knit = remeshTransitions(seated, outwardOf, positions, slab, shell);
  return {
    positions: knit.positions,
    indices: knit.indices,
    considered,
    opened,
    offSlab,
    uncertain,
    grown: seated.length,
    radius: knit.radius,
  };
}

function normalOf(a: Point, b: Point, c: Point): Point {
  const ab = sub(b, a);
  const ac = sub(c, a);
  return [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0],
  ];
}

const OUTER_N = 14;
const INNER_N = 4;
const FILLET_MIN = 1.15;

function horizontalUnit(normal: Point): Point {
  const length = Math.hypot(normal[0], normal[2]);
  if (length < 1e-4) return [0, 0, 0];
  return [normal[0] / length, 0, normal[2] / length];
}

function canSeat(point: Point, outward: Point, slab: ReturnType<typeof indexTriangles>, openings: ReturnType<typeof indexTriangles>, shell: ReturnType<typeof indexTriangles>) {
  const drop = point[1] - SLAB_Y;
  if (drop < 0.2 || drop > 8) return false;
  if (inCourtyard(point[0], point[2]) || !onSlab(slab, point[0], point[2])) return false;
  if (point[1] <= 8 && nearest(openings, point, 2.5) !== null) return false;
  return seatRadius(point, outward, slab, shell) !== null;
}

function seatRadius(point: Point, outward: Point, slab: ReturnType<typeof indexTriangles>, shell: ReturnType<typeof indexTriangles>) {
  const drop = point[1] - SLAB_Y;
  if (drop < 0.7 || inCourtyard(point[0], point[2]) || !onSlab(slab, point[0], point[2])) return null;
  let radius = Math.min(2.4, Math.max(FILLET_MIN, drop * 0.72));
  radius = Math.min(radius, drop * 0.86);
  const clear = (scale: number) => nearest(shell, [point[0] + outward[0] * scale, SLAB_Y, point[2] + outward[2] * scale], 0.3) === null;
  while (radius > FILLET_MIN && !clear(radius)) radius *= 0.82;
  return radius;
}

function measureThickness(point: Point, outward: Point, peers: Map<string, Point[]>) {
  if (Math.hypot(outward[0], outward[2]) < 0.2) return 0.62;
  let best = 0.72;
  for (let distance = 0.34; distance <= 1.8; distance += 0.16) {
    const x = point[0] - outward[0] * distance;
    const z = point[2] - outward[2] * distance;
    const list = peers.get(`${Math.floor(x / 0.8)}:${Math.floor(z / 0.8)}`);
    if (!list) continue;
    for (const peer of list) {
      const span = Math.hypot(peer[0] - x, peer[2] - z);
      const rise = Math.abs(peer[1] - point[1]);
      if (span < 0.45 && rise < 1.4) return Math.min(1.25, Math.max(0.4, distance));
    }
  }
  return best;
}

function peerIndex(vertices: Map<number, Point>, positions: Float32Array) {
  const peers = new Map<string, Point[]>();
  for (const vertex of vertices.keys()) {
    const point = corner(positions, vertex);
    const key = `${Math.floor(point[0] / 0.8)}:${Math.floor(point[2] / 0.8)}`;
    const list = peers.get(key);
    if (list) list.push(point);
    else peers.set(key, [point]);
  }
  return peers;
}

function adaptedRadius(point: Point, outward: Point, thickness: number, slab: ReturnType<typeof indexTriangles>, shell: ReturnType<typeof indexTriangles>) {
  const drop = point[1] - SLAB_Y;
  if (drop < 0.7 || inCourtyard(point[0], point[2]) || !onSlab(slab, point[0], point[2])) return 0;
  let radius = Math.min(2.4, Math.max(FILLET_MIN, thickness * 1.15, drop * 0.7));
  radius = Math.min(radius, drop * 0.86);
  const clear = (scale: number) => nearest(shell, [point[0] + outward[0] * scale, SLAB_Y, point[2] + outward[2] * scale], 0.35) === null;
  while (radius > FILLET_MIN && !clear(radius)) radius *= 0.82;
  void slab;
  return radius;
}

function fittedThickness(point: Point, outward: Point, thickness: number, slab: ReturnType<typeof indexTriangles>) {
  let span = Math.min(Math.max(thickness, 0.4), 1.25);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const x = point[0] - outward[0] * span;
    const z = point[2] - outward[2] * span;
    if (!inCourtyard(x, z) && onSlab(slab, x, z)) return span;
    span *= 0.7;
  }
  return 0.4;
}

function solidSection(point: Point, outward: Point, thickness: number, radius: number): Point[] {
  const drop = point[1] - SLAB_Y;
  const span = Math.min(Math.max(thickness, 0.4), 1.25);
  const roll = Math.min(Math.max(radius, 0), Math.max(0, drop));
  const lead = Math.max(0, drop - roll);
  const arc = roll * Math.PI * 0.5;
  const total = lead + arc || 1;
  const section: Point[] = [];
  for (let row = 0; row <= OUTER_N; row += 1) {
    const distance = total * (row / OUTER_N);
    if (distance <= lead || roll < 1e-3) section.push([point[0], point[1] - Math.min(distance, drop), point[2]]);
    else {
      const angle = (distance - lead) / roll;
      section.push([
        point[0] + outward[0] * roll * Math.sin(angle),
        SLAB_Y + roll * Math.cos(angle),
        point[2] + outward[2] * roll * Math.sin(angle),
      ]);
    }
  }
  section[0] = [point[0], point[1], point[2]];
  section[OUTER_N][0] = point[0] + outward[0] * roll;
  section[OUTER_N][1] = SLAB_Y;
  section[OUTER_N][2] = point[2] + outward[2] * roll;
  const innerTop: Point = [
    point[0] - outward[0] * span,
    Math.max(SLAB_Y + 0.2, point[1] - 0.15),
    point[2] - outward[2] * span,
  ];
  const innerFoot: Point = [innerTop[0], 0, innerTop[2]];
  for (let row = 0; row <= INNER_N; row += 1) {
    const t = row / INNER_N;
    section.push([
      innerFoot[0] + (innerTop[0] - innerFoot[0]) * t,
      innerFoot[1] + (innerTop[1] - innerFoot[1]) * t,
      innerFoot[2] + (innerTop[2] - innerFoot[2]) * t,
    ]);
  }
  return section;
}

function remeshTransitions(
  edges: { a: number; b: number; face: Point }[],
  outwardOf: Map<number, Point>,
  positions: Float32Array,
  slab: ReturnType<typeof indexTriangles>,
  shell: ReturnType<typeof indexTriangles>,
) {
  const extraPositions: number[] = [];
  const extraIndices: number[] = [];
  const add = (point: Point) => {
    const index = extraPositions.length / 3;
    extraPositions.push(point[0], point[1], point[2]);
    return index;
  };
  let radiusSum = 0;
  let radiusCount = 0;
  const peers = peerIndex(outwardOf, positions);
  for (const chain of boundaryChains(edges)) {
    const samples = resampleChain(chain, outwardOf, positions);
    if (samples.length < 2) continue;
    smoothField(samples);
    const shaped = samples.map((sample) => {
      const thickness = fittedThickness(sample.point, sample.outward, measureThickness(sample.point, sample.outward, peers), slab);
      const radius = adaptedRadius(sample.point, sample.outward, thickness, slab, shell);
      return { ...sample, thickness, radius, limit: radius };
    });
    smoothScalars(shaped);
    for (const sample of shaped) {
      radiusSum += sample.radius;
      radiusCount += 1;
    }
    const grid = shaped.map((sample) => solidSection(sample.point, sample.outward, sample.thickness, sample.radius));
    relaxOuter(grid);
    const ids = grid.map((column) => column.map((point) => add(point)));
    const rows = grid[0].length;
    const loop = chain.loop;
    const outward = shaped[0].outward;
    const probe = normalOf(grid[0][0], grid[Math.min(1, grid.length - 1)][0], grid[Math.min(1, grid.length - 1)][1]);
    const flip = dot(probe, outward) < 0;
    for (let column = 0; column < grid.length - (loop ? 0 : 1); column += 1) {
      const next = (column + 1) % grid.length;
      for (let row = 0; row < rows - 1; row += 1) {
        const a0 = ids[column][row];
        const b0 = ids[next][row];
        const a1 = ids[column][row + 1];
        const b1 = ids[next][row + 1];
        if (flip) extraIndices.push(a0, b1, b0, a0, a1, b1);
        else extraIndices.push(a0, b0, b1, a0, b1, a1);
      }
      const a0 = ids[column][rows - 1];
      const b0 = ids[next][rows - 1];
      const a1 = ids[column][0];
      const b1 = ids[next][0];
      if (flip) extraIndices.push(a0, b1, b0, a0, a1, b1);
      else extraIndices.push(a0, b0, b1, a0, b1, a1);
    }
    if (!loop) {
      const direction = sub(shaped[1].point, shaped[0].point);
      capSection(grid[0], ids[0], [-direction[0], -direction[1], -direction[2]], add, extraIndices);
      const last = grid.length - 1;
      capSection(grid[last], ids[last], sub(shaped[last].point, shaped[last - 1].point), add, extraIndices);
    }
  }
  return {
    positions: new Float32Array(extraPositions),
    indices: new Uint32Array(extraIndices),
    radius: radiusCount ? radiusSum / radiusCount : 0,
  };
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

function resampleChain(chain: { vertices: number[]; loop: boolean }, outwardOf: Map<number, Point>, positions: Float32Array) {
  const source = chain.vertices.map((vertex) => ({
    point: corner(positions, vertex),
    outward: outwardOf.get(vertex) ?? [0, 0, 0] as Point,
  }));
  const samples: { point: Point; outward: Point }[] = [];
  const count = source.length;
  const segments = chain.loop ? count : count - 1;
  for (let segment = 0; segment < segments; segment += 1) {
    const from = source[segment];
    const to = source[(segment + 1) % count];
    const span = Math.hypot(to.point[0] - from.point[0], to.point[1] - from.point[1], to.point[2] - from.point[2]);
    const steps = Math.max(1, Math.ceil(span / 0.42));
    for (let step = 0; step < steps; step += 1) {
      const t = step / steps;
      samples.push(mixSample(from, to, t));
    }
  }
  if (!chain.loop) samples.push(source[count - 1]);
  return samples;
}

function mixSample(from: { point: Point; outward: Point }, to: { point: Point; outward: Point }, t: number) {
  let outward: Point = [
    from.outward[0] * (1 - t) + to.outward[0] * t,
    0,
    from.outward[2] * (1 - t) + to.outward[2] * t,
  ];
  if (dot(from.outward, to.outward) < 0) {
    outward = [
      from.outward[0] * (1 - t) - to.outward[0] * t,
      0,
      from.outward[2] * (1 - t) - to.outward[2] * t,
    ];
  }
  const length = Math.hypot(outward[0], outward[2]);
  if (length > 1e-4) outward = [outward[0] / length, 0, outward[2] / length];
  return {
    point: [
      from.point[0] * (1 - t) + to.point[0] * t,
      from.point[1] * (1 - t) + to.point[1] * t,
      from.point[2] * (1 - t) + to.point[2] * t,
    ] as Point,
    outward,
  };
}

function smoothField(samples: { point: Point; outward: Point }[]) {
  for (let pass = 0; pass < 2; pass += 1) {
    const next = samples.map((sample) => ({ point: [...sample.point] as Point, outward: [...sample.outward] as Point }));
    for (let index = 1; index < samples.length - 1; index += 1) {
      const left = samples[index - 1].outward;
      const right = samples[index + 1].outward;
      const blended: Point = [
        samples[index].outward[0] * 0.5 + (left[0] + right[0]) * 0.25,
        0,
        samples[index].outward[2] * 0.5 + (left[2] + right[2]) * 0.25,
      ];
      const length = Math.hypot(blended[0], blended[2]);
      if (length > 1e-4) next[index].outward = [blended[0] / length, 0, blended[2] / length];
    }
    samples.splice(0, samples.length, ...next);
  }
}

function smoothScalars(samples: { point: Point; outward: Point; thickness: number; radius: number; limit: number }[]) {
  for (let pass = 0; pass < 2; pass += 1) {
    const next = samples.map((sample) => sample.radius);
    const thickness = samples.map((sample) => sample.thickness);
    for (let index = 1; index < samples.length - 1; index += 1) {
      thickness[index] = samples[index].thickness * 0.5 + (samples[index - 1].thickness + samples[index + 1].thickness) * 0.25;
      next[index] = Math.min(samples[index].limit, samples[index].radius * 0.5 + (samples[index - 1].radius + samples[index + 1].radius) * 0.25);
    }
    for (let index = 0; index < samples.length; index += 1) {
      samples[index].thickness = thickness[index];
      samples[index].radius = next[index];
    }
  }
}

function relaxOuter(grid: Point[][]) {
  for (let pass = 0; pass < 2; pass += 1) {
    const next = grid.map((column) => column.map((point) => [...point] as Point));
    for (let column = 1; column < grid.length - 1; column += 1) {
      for (let row = 1; row < OUTER_N; row += 1) {
        const current = grid[column][row];
        const neighbors = [grid[column - 1][row], grid[column + 1][row], grid[column][row - 1], grid[column][row + 1]];
        const average: Point = [0, 0, 0];
        for (const neighbor of neighbors) {
          average[0] += neighbor[0];
          average[1] += neighbor[1];
          average[2] += neighbor[2];
        }
        next[column][row] = [
          current[0] * 0.72 + average[0] * 0.07,
          Math.max(SLAB_Y, current[1] * 0.72 + average[1] * 0.07),
          current[2] * 0.72 + average[2] * 0.07,
        ];
      }
    }
    for (let column = 0; column < grid.length; column += 1) grid[column] = next[column];
  }
}

function capSection(points: Point[], ids: number[], direction: Point, add: (point: Point) => number, indices: number[]) {
  const center: Point = [0, 0, 0];
  for (const point of points) {
    center[0] += point[0];
    center[1] += point[1];
    center[2] += point[2];
  }
  center[0] /= points.length;
  center[1] /= points.length;
  center[2] /= points.length;
  const hub = add(center);
  const facing = normalOf(points[0], points[1], center);
  const flip = dot(facing, direction) < 0;
  for (let index = 0; index < ids.length; index += 1) {
    const a = ids[index];
    const b = ids[(index + 1) % ids.length];
    if (flip) indices.push(hub, b, a);
    else indices.push(hub, a, b);
  }
}

async function main() {
  const assembly = selectedClusterAssembly();
  if (!assembly) throw new Error("No selected assembly.");
  const zoneByRoom = new Map<string, string[]>();
  const locations = JSON.parse(readFileSync("data/interpretation/room-locations.json", "utf8")) as { rooms: { roomId: string; zoneIds: string[] }[] };
  for (const roomId of ROOMS) zoneByRoom.set(roomId, locations.rooms.find((room) => room.roomId === roomId)?.zoneIds ?? []);
  const zones = new Set([...zoneByRoom.values()].flat());
  const owned = assembly.occupancy.filter((record) => zones.has(record.zoneId));
  const stored = JSON.parse(readFileSync(RECORD, "utf8")) as { elements?: { id?: string; positions?: string; indices?: string; triangles?: number }[] };
  const slabElement = stored.elements?.find((element) => element.id === "building-floor:slab");
  if (!slabElement?.positions || !slabElement.indices) throw new Error("The slab element is missing.");
  const slab = indexTriangles(decode(slabElement.positions, true) as Float32Array, decode(slabElement.indices, false) as Uint32Array, 8, () => true, 400);
  const openingMesh = readEnclosureReferenceMesh("openings");
  const openings = indexTriangles(openingMesh.positions, openingMesh.indices, 6, (triangle) => {
    const y = (openingMesh.positions[openingMesh.indices[triangle] * 3 + 1] + openingMesh.positions[openingMesh.indices[triangle + 1] * 3 + 1] + openingMesh.positions[openingMesh.indices[triangle + 2] * 3 + 1]) / 3;
    return y >= 0 && y <= 8;
  });
  const shellMesh = readEnclosureReferenceMesh("exterior");
  const shell = indexTriangles(shellMesh.positions, shellMesh.indices, 8, (triangle) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let cornerIndex = 0; cornerIndex < 3; cornerIndex += 1) {
      const vertex = shellMesh.indices[triangle + cornerIndex] * 3;
      minX = Math.min(minX, shellMesh.positions[vertex]);
      maxX = Math.max(maxX, shellMesh.positions[vertex]);
      minZ = Math.min(minZ, shellMesh.positions[vertex + 2]);
      maxZ = Math.max(maxZ, shellMesh.positions[vertex + 2]);
    }
    return maxX >= -60 && minX <= 260 && maxZ >= -600 && minZ <= -270;
  });
  const fillets: { id: string; zoneId: string; positions: Float32Array; indices: Uint32Array }[] = [];
  const report: { id: string; zoneId: string; grown: number; opened: number; offSlab: number; uncertain: number; radius: number }[] = [];
  for (const record of owned) {
    const part = readSmoothedPart(record.occupancyId);
    const positions = decode(part.positions, true) as Float32Array;
    const indices = decode(part.indices, false) as Uint32Array;
    const grown = growSolid(positions, indices, slab, openings, shell);
    report.push({ id: record.occupancyId, zoneId: record.zoneId, grown: grown.grown, opened: grown.opened, offSlab: grown.offSlab, uncertain: grown.uncertain, radius: Number(grown.radius.toFixed(2)) });
    if (grown.grown === 0) continue;
    fillets.push({ id: record.occupancyId, zoneId: record.zoneId, positions: grown.positions, indices: grown.indices });
  }
  const preliminary = {
    contract: THREE_ROOM_TRIAL_GEOMETRY_CONTRACT,
    status: "provisional",
    approved: false,
    acceptedModel: false,
    exteriorRoof: "excluded",
    replacesSharedFloor: false,
    note: "Curved wall fillets before the slab union.",
    elements: [
      slabElement,
      ...fillets.map((piece) => ({
        id: `wall-growth:${piece.id}`,
        occupancyId: piece.id,
        zoneId: piece.zoneId,
        note: "Quarter-round fillet from the wall base onto the slab.",
        ...encodeMesh(piece.positions, piece.indices),
      })),
    ],
  };
  writeFileSync(RECORD, JSON.stringify(preliminary));
  const fused = await uniteWithSlab(
    decode(slabElement.positions!, true) as Float32Array,
    decode(slabElement.indices!, false) as Uint32Array,
    fillets,
  );
  const slabMesh = encodeMesh(fused.positions, fused.indices);
  const body = {
    contract: THREE_ROOM_TRIAL_GEOMETRY_CONTRACT,
    status: "provisional",
    approved: false,
    acceptedModel: false,
    exteriorRoof: "excluded",
    replacesSharedFloor: false,
    note: "Wall runs meet the slab in a boolean union. The joint is a curve, and the walkable floor stays flat.",
    elements: [
      {
        id: "building-floor:slab",
        note: "Ground slab united with the wall fillets. The transition is a curve. The top of the open floor stays flat.",
        ...slabMesh,
      },
      ...fused.missed.map((piece) => ({
        id: `wall-growth:${piece.id}`,
        occupancyId: piece.id,
        note: "Fillet kept separate because it could not join the union.",
        ...encodeMesh(piece.positions, piece.indices),
      })),
    ],
  };
  writeFileSync(RECORD, JSON.stringify(body));
  const grownEdges = report.reduce((sum, item) => sum + item.grown, 0);
  const withGrowth = report.filter((item) => item.grown > 0).length;
  console.log(JSON.stringify({ clusters: owned.length, withGrowth, grownEdges, united: fused.united, skipped: fused.skipped, triangles: slabMesh.triangles, report }, null, 2));
}

function orientTriangles(indices: Uint32Array) {
  const faceCount = indices.length / 3;
  const incident = new Map<string, number[]>();
  const key = (a: number, b: number) => a < b ? `${a}:${b}` : `${b}:${a}`;
  for (let face = 0; face < faceCount; face += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const a = indices[face * 3 + corner];
      const b = indices[face * 3 + (corner + 1) % 3];
      const bucket = key(a, b);
      const list = incident.get(bucket) ?? [];
      list.push(face);
      incident.set(bucket, list);
    }
  }
  const seen = new Uint8Array(faceCount);
  const out = new Uint32Array(indices);
  const flip = (face: number) => {
    const base = face * 3;
    const swap = out[base + 1];
    out[base + 1] = out[base + 2];
    out[base + 2] = swap;
  };
  const direction = (face: number, a: number, b: number) => {
    const base = face * 3;
    for (let corner = 0; corner < 3; corner += 1) {
      if (out[base + corner] === a && out[base + (corner + 1) % 3] === b) return 1;
      if (out[base + corner] === b && out[base + (corner + 1) % 3] === a) return -1;
    }
    return 0;
  };
  for (let start = 0; start < faceCount; start += 1) {
    if (seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const face = stack.pop() ?? start;
      const base = face * 3;
      for (let corner = 0; corner < 3; corner += 1) {
        const a = out[base + corner];
        const b = out[base + (corner + 1) % 3];
        for (const other of incident.get(key(a, b)) ?? []) {
          if (seen[other]) continue;
          seen[other] = 1;
          if (direction(other, a, b) === direction(face, a, b)) flip(other);
          stack.push(other);
        }
      }
    }
  }
  return out;
}

function topRings(positions: Float32Array, indices: Uint32Array) {
  const edges = new Map<string, [number, number]>();
  const add = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (edges.has(key)) edges.delete(key);
    else edges.set(key, [a, b]);
  };
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const ids = [indices[triangle], indices[triangle + 1], indices[triangle + 2]];
    const points = ids.map((id) => [positions[id * 3], positions[id * 3 + 1], positions[id * 3 + 2]]);
    if (points.some((point) => point[1] < 0.2)) continue;
    add(ids[0], ids[1]);
    add(ids[1], ids[2]);
    add(ids[2], ids[0]);
  }
  const next = new Map<number, number>();
  for (const [a, b] of edges.values()) next.set(a, b);
  const used = new Set<number>();
  const rings: [number, number][][] = [];
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const ring: [number, number][] = [];
    let current = start;
    while (!used.has(current) && next.has(current)) {
      used.add(current);
      ring.push([positions[current * 3], positions[current * 3 + 2]]);
      current = next.get(current) ?? current;
    }
    if (ring.length > 8) rings.push(ring);
  }
  return rings;
}

async function uniteWithSlab(
  slabPositions: Float32Array,
  slabIndices: Uint32Array,
  growth: { id: string; zoneId: string; positions: Float32Array; indices: Uint32Array }[],
) {
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const { Manifold, Mesh } = wasm;
  const rings = topRings(slabPositions, slabIndices);
  let body = Manifold.extrude(rings, SLAB_Y).rotate(-90, 0, 0).scale([1, 1, -1]);
  const make = (positions: Float32Array, indices: Uint32Array) => new Manifold(new Mesh({
    numProp: 3,
    vertProperties: positions,
    triVerts: orientTriangles(indices),
    tolerance: 0.05,
  }));
  let united = 0;
  let skipped = 0;
  const missed: typeof growth = [];
  for (const piece of growth) {
    let solid: InstanceType<typeof Manifold> | null = null;
    try {
      solid = make(piece.positions, piece.indices);
      if (solid.volume() < 0) {
        const flipped = orientTriangles(piece.indices);
        for (let index = 0; index < flipped.length; index += 3) {
          const swap = flipped[index + 1];
          flipped[index + 1] = flipped[index + 2];
          flipped[index + 2] = swap;
        }
        solid.delete();
        solid = make(piece.positions, flipped);
      }
      const next = Manifold.union(body, solid);
      body.delete();
      solid.delete();
      body = next;
      united += 1;
    } catch (caught) {
      solid?.delete();
      skipped += 1;
      missed.push(piece);
      console.log("union skipped", piece.id, caught instanceof Error ? caught.message : caught);
    }
  }
  const mesh = body.getMesh();
  body.delete();
  const positions = new Float32Array(mesh.numVert * 3);
  for (let vertex = 0; vertex < mesh.numVert; vertex += 1) {
    positions[vertex * 3] = mesh.vertProperties[vertex * mesh.numProp];
    positions[vertex * 3 + 1] = mesh.vertProperties[vertex * mesh.numProp + 1];
    positions[vertex * 3 + 2] = mesh.vertProperties[vertex * mesh.numProp + 2];
  }
  return { positions, indices: mesh.triVerts, united, skipped, missed };
}

main();
