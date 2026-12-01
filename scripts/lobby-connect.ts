/**
 * Provisional CONNECT for the Private Staff Lobby.
 * Facing regions of the refined meshes are joined with Skill 4's sectional loft.
 * The first void enclosure is only the domain. Nothing upstream is modified.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loftSectionRings } from "@/lib/skill4/hybrid-spine";
import type { Vec3 } from "@/lib/skill4/contract";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";

const GUIDE = "C:/Users/renat/AppData/Local/Temp/lobby-void/arch.bin";
const POCKET_FILE = "C:/Users/renat/AppData/Local/Temp/lobby-resolution/pockets.json";
const RECORD = "data/interpretation/lobby-connect-provisional.json";
const PREVIEW = "C:/Users/renat/AppData/Local/Temp/lobby-connect";
const LOBBY = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"];
const SPACES = ["P3", "P4", "P9"];
const CELL = 8;
const SAMPLES = 16;

type Ring = { ring: number[][] };
type Tri = {
  id: string;
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  ia: number; ib: number; ic: number;
};

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function key(ix: number, iy: number, iz: number) {
  return `${ix},${iy},${iz}`;
}
function v(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}
function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}
function scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}
function dot(a: Vec3, b: Vec3) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}
function length(a: Vec3) {
  return Math.hypot(a.x, a.y, a.z);
}
function unit(a: Vec3): Vec3 {
  const span = length(a) || 1;
  return scale(a, 1 / span);
}
function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return add(scale(a, 1 - t), scale(b, t));
}

function pointInRing(x: number, z: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi) inside = !inside;
  }
  return inside;
}
function nearPocket(x: number, z: number, pockets: Ring[]) {
  return pockets.some((pocket) => {
    if (pointInRing(x, z, pocket.ring)) return true;
    let best = Infinity;
    for (let i = 0, j = pocket.ring.length - 1; i < pocket.ring.length; j = i, i += 1) {
      const ax = pocket.ring[j][0];
      const az = pocket.ring[j][1];
      const bx = pocket.ring[i][0];
      const bz = pocket.ring[i][1];
      const abx = bx - ax;
      const abz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / (abx * abx + abz * abz + 1e-12)));
      best = Math.min(best, Math.hypot(x - (ax + abx * t), z - (az + abz * t)));
    }
    return best <= 14;
  });
}

function readGuide() {
  const bin = readFileSync(GUIDE);
  let cursor = 4;
  const count = bin.readUInt32LE(0);
  let positions = new Float32Array();
  let indices = new Uint32Array();
  for (let mesh = 0; mesh < count; mesh += 1) {
    const nameLen = bin.readUInt32LE(cursor);
    const vertCount = bin.readUInt32LE(cursor + 4);
    const indexCount = bin.readUInt32LE(cursor + 8);
    cursor += 16 + nameLen + (4 - (nameLen % 4)) % 4;
    positions = new Float32Array(vertCount * 3);
    new Uint8Array(positions.buffer).set(bin.subarray(cursor, cursor + vertCount * 12));
    cursor += vertCount * 12;
    indices = new Uint32Array(indexCount);
    new Uint8Array(indices.buffer).set(bin.subarray(cursor, cursor + indexCount * 4));
    cursor += indexCount * 4;
  }
  const hash = new Map<string, number[]>();
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const a = indices[triangle] * 3;
    const b = indices[triangle + 1] * 3;
    const c = indices[triangle + 2] * 3;
    const x = (positions[a] + positions[b] + positions[c]) / 3;
    const y = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
    const z = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
    const bucket = key(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
    const list = hash.get(bucket);
    if (list) list.push(triangle);
    else hash.set(bucket, [triangle]);
  }
  return {
    near(x: number, y: number, z: number, reach: number) {
      const ix = Math.floor(x / CELL);
      const iy = Math.floor(y / CELL);
      const iz = Math.floor(z / CELL);
      const rings = Math.ceil(reach / CELL);
      for (let dx = -rings; dx <= rings; dx += 1) {
        for (let dy = -rings; dy <= rings; dy += 1) {
          for (let dz = -rings; dz <= rings; dz += 1) {
            const list = hash.get(key(ix + dx, iy + dy, iz + dz));
            if (!list) continue;
            for (const triangle of list) {
              const ax = positions[indices[triangle] * 3];
              const ay = positions[indices[triangle] * 3 + 1];
              const az = positions[indices[triangle] * 3 + 2];
              const bx = positions[indices[triangle + 1] * 3];
              const by = positions[indices[triangle + 1] * 3 + 1];
              const bz = positions[indices[triangle + 1] * 3 + 2];
              const cx = positions[indices[triangle + 2] * 3];
              const cy = positions[indices[triangle + 2] * 3 + 1];
              const cz = positions[indices[triangle + 2] * 3 + 2];
              if (Math.hypot((ax + bx + cx) / 3 - x, (ay + by + cy) / 3 - y, (az + bz + cz) / 3 - z) <= reach) return true;
            }
          }
        }
      }
      return false;
    },
  };
}

function hull(points: { u: number; v: number; index: number }[]) {
  const sorted = [...points].sort((a, b) => a.u - b.u || a.v - b.v);
  const cross2 = (o: typeof sorted[0], a: typeof sorted[0], b: typeof sorted[0]) => (a.u - o.u) * (b.v - o.v) - (a.v - o.v) * (b.u - o.u);
  const lower: typeof sorted = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper: typeof sorted = [];
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const point = sorted[index];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function resample(points: Vec3[], count: number) {
  const lengths = [0];
  for (let index = 0; index < points.length; index += 1) {
    const next = points[(index + 1) % points.length];
    lengths.push(lengths[lengths.length - 1] + length(sub(next, points[index])));
  }
  const total = lengths[lengths.length - 1] || 1;
  const ring: Vec3[] = [];
  for (let sample = 0; sample < count; sample += 1) {
    const target = (sample / count) * total;
    let index = 0;
    while (index < points.length - 1 && lengths[index + 1] < target) index += 1;
    const span = lengths[index + 1] - lengths[index] || 1;
    const t = (target - lengths[index]) / span;
    ring.push(lerp(points[index], points[(index + 1) % points.length], t));
  }
  return ring;
}

function hermite(p0: Vec3, m0: Vec3, p1: Vec3, m1: Vec3, t: number) {
  const t2 = t * t;
  const t3 = t2 * t;
  return add(
    add(scale(p0, 2 * t3 - 3 * t2 + 1), scale(m0, t3 - 2 * t2 + t)),
    add(scale(p1, -2 * t3 + 3 * t2), scale(m1, t3 - t2)),
  );
}

function writeMeshes(file: string, meshes: { name: string; positions: Float32Array; indices: Uint32Array }[]) {
  let bytes = 4;
  for (const mesh of meshes) {
    const nameBytes = Buffer.byteLength(mesh.name);
    bytes += 16 + nameBytes + (4 - (nameBytes % 4)) % 4 + mesh.positions.byteLength + mesh.indices.byteLength;
  }
  const out = Buffer.alloc(bytes);
  out.writeUInt32LE(meshes.length, 0);
  let cursor = 4;
  for (const mesh of meshes) {
    const name = Buffer.from(mesh.name);
    out.writeUInt32LE(name.length, cursor);
    out.writeUInt32LE(mesh.positions.length / 3, cursor + 4);
    out.writeUInt32LE(mesh.indices.length, cursor + 8);
    out.writeUInt32LE(0, cursor + 12);
    cursor += 16;
    name.copy(out, cursor);
    cursor += name.length + (4 - (name.length % 4)) % 4;
    Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength).copy(out, cursor);
    cursor += mesh.positions.byteLength;
    Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength).copy(out, cursor);
    cursor += mesh.indices.byteLength;
  }
  writeFileSync(file, out);
}

async function main() {
  const pockets = (JSON.parse(readFileSync(POCKET_FILE, "utf8")) as { pockets: Ring[] }).pockets.filter((pocket) => SPACES.includes(pocket.id));
  const guide = readGuide();
  const meshes = LOBBY.map((id) => {
    const part = readSmoothedPart(id);
    return { id, positions: floats(part.positions), indices: indicesOf(part.indices), moved: new Float32Array() };
  });
  for (const mesh of meshes) mesh.moved = new Float32Array(mesh.positions);
  const tris: Tri[] = [];
  const hash = new Map<string, number[]>();
  for (const mesh of meshes) {
    for (let triangle = 0; triangle < mesh.indices.length; triangle += 48) {
      const ia = mesh.indices[triangle];
      const ib = mesh.indices[triangle + 1];
      const ic = mesh.indices[triangle + 2];
      const ax = mesh.positions[ia * 3]; const ay = mesh.positions[ia * 3 + 1]; const az = mesh.positions[ia * 3 + 2];
      const bx = mesh.positions[ib * 3]; const by = mesh.positions[ib * 3 + 1]; const bz = mesh.positions[ib * 3 + 2];
      const cx = mesh.positions[ic * 3]; const cy = mesh.positions[ic * 3 + 1]; const cz = mesh.positions[ic * 3 + 2];
      const x = (ax + bx + cx) / 3;
      const y = (ay + by + cy) / 3;
      const z = (az + bz + cz) / 3;
      if (y < 9 || y > 24 || !nearPocket(x, z, pockets)) continue;
      let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const span = Math.hypot(nx, ny, nz);
      if (span < 1e-6) continue;
      nx /= span; ny /= span; nz /= span;
      const index = tris.length;
      tris.push({ id: mesh.id, x, y, z, nx, ny, nz, ia, ib, ic });
      const bucket = key(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
      const list = hash.get(bucket);
      if (list) list.push(index);
      else hash.set(bucket, [index]);
    }
  }
  function nearestOther(tri: Tri, other: string, reach: number) {
    let best = reach;
    let found: Tri | null = null;
    const ix = Math.floor(tri.x / CELL);
    const iy = Math.floor(tri.y / CELL);
    const iz = Math.floor(tri.z / CELL);
    for (let dx = -2; dx <= 2; dx += 1) {
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dz = -2; dz <= 2; dz += 1) {
          const list = hash.get(key(ix + dx, iy + dy, iz + dz));
          if (!list) continue;
          for (const index of list) {
            const candidate = tris[index];
            if (candidate.id !== other) continue;
            const gap = Math.hypot(candidate.x - tri.x, candidate.y - tri.y, candidate.z - tri.z);
            if (gap < best) {
              best = gap;
              found = candidate;
            }
          }
        }
      }
    }
    return found;
  }

  type Hit = { a: Tri; b: Tri; gap: number };
  const hits: Hit[] = [];
  for (let left = 0; left < LOBBY.length; left += 1) {
    for (let right = left + 1; right < LOBBY.length; right += 1) {
      for (const tri of tris) {
        if (tri.id !== LOBBY[left]) continue;
        const other = nearestOther(tri, LOBBY[right], 18);
        if (!other) continue;
        const toward = unit(v(other.x - tri.x, other.y - tri.y, other.z - tri.z));
        const facing = tri.nx * toward.x + tri.ny * toward.y + tri.nz * toward.z;
        const opposed = tri.nx * other.nx + tri.ny * other.ny + tri.nz * other.nz;
        if (facing < 0.25 || opposed > -0.05) continue;
        const gap = Math.hypot(other.x - tri.x, other.y - tri.y, other.z - tri.z);
        const mid = v((tri.x + other.x) / 2, (tri.y + other.y) / 2, (tri.z + other.z) / 2);
        if (mid.y < 10) continue;
        if (!guide.near(mid.x, mid.y, mid.z, 8)) continue;
        hits.push({ a: tri, b: other, gap });
      }
    }
  }
  console.log("facing samples", hits.length);

  const seen = new Uint8Array(hits.length);
  const groups: Hit[][] = [];
  for (let start = 0; start < hits.length; start += 1) {
    if (seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    const group: Hit[] = [];
    while (stack.length) {
      const index = stack.pop()!;
      group.push(hits[index]);
      for (let other = 0; other < hits.length; other += 1) {
        if (seen[other]) continue;
        if (hits[other].a.id !== hits[index].a.id || hits[other].b.id !== hits[index].b.id) continue;
        const distance = Math.hypot(hits[other].a.x - hits[index].a.x, hits[other].a.y - hits[index].a.y, hits[other].a.z - hits[index].a.z);
        if (distance > 5.2) continue;
        seen[other] = 1;
        stack.push(other);
      }
    }
    if (group.length >= 10) groups.push(group);
  }
  groups.sort((a, b) => b.length - a.length);
  console.log("facing regions", groups.map((group) => `${group[0].a.id}:${group[0].b.id}:${group.length}`).join(" "));

  const positions: number[] = [];
  const indices: number[] = [];
  const connections: { pair: string; samples: number; gap: number; triangles: number }[] = [];
  const moved = new Set<string>();
  let maxMove = 0;
  for (const group of groups.slice(0, 8)) {
    const rings = pairRings(group);
    if (!rings) {
      console.log("skip ring", group.length, group[0].a.id, group[0].b.id);
      continue;
    }
    const { ringA, ringB, span } = rings;
    if (span < 4.5 || span > 18) {
      console.log("skip span", span.toFixed(1), group[0].a.id, group[0].b.id, group.length);
      continue;
    }
    const normalA = unit(sub(average(ringB), average(ringA)));
    const normalB = scale(normalA, -1);
    const stations = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => ringA.map((point, index) => {
      const end = ringB[index];
      const pointOn = hermite(point, scale(normalA, span * 0.55), end, scale(normalB, span * 0.55), t);
      const floor = point.y * (1 - t) + end.y * t - 0.35;
      if (pointOn.y < floor) pointOn.y = floor;
      return pointOn;
    }));
    const loft = loftSectionRings(stations);
    const count = SAMPLES;
    const last = (stations.length - 1) * count;
    let added = 0;
    const base = positions.length / 3;
    for (let vertex = 0; vertex < loft.positions.length; vertex += 3) {
      positions.push(loft.positions[vertex], loft.positions[vertex + 1], loft.positions[vertex + 2]);
    }
    for (let triangle = 0; triangle < loft.indices.length; triangle += 3) {
      const a = loft.indices[triangle];
      const b = loft.indices[triangle + 1];
      const c = loft.indices[triangle + 2];
      const capA = a < count && b < count && c < count;
      const capB = a >= last && b >= last && c >= last;
      if (capA || capB) continue;
      indices.push(base + a, base + b, base + c);
      added += 1;
    }
    if (added < 20) {
      console.log("skip thin", added);
      continue;
    }
    swell(group[0].a.id, average(ringA), normalA);
    swell(group[0].b.id, average(ringB), scale(normalA, -1));
    connections.push({
      pair: `${group[0].a.id} ${group[0].b.id}`,
      samples: group.length,
      gap: Number((group.reduce((sum, hit) => sum + hit.gap, 0) / group.length).toFixed(2)),
      triangles: added,
    });
    console.log("connection", connections[connections.length - 1]);
  }

  mkdirSync(PREVIEW, { recursive: true });
  writeMeshes(`${PREVIEW}/scene.bin`, meshes.map((mesh) => ({ name: mesh.id, positions: mesh.moved, indices: mesh.indices })));
  writeMeshes(`${PREVIEW}/arch.bin`, [{ name: "connection", positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }]);
  writeFileSync(RECORD, JSON.stringify({
    contract: "lobby-connect-provisional-v1",
    status: "provisional",
    approved: false,
    acceptedModel: false,
    reference: "data/interpretation/lobby-void-enclosure-provisional.json",
    kernel: "lib/skill4/hybrid-spine.ts loftSectionRings. Caps removed. Skill 6 blendPatch was not applied: its smooth-min meets two surfaces only when the radius is about twice the gap, which would fill the lobby pockets.",
    source: "data/interpretation/smoothed-parts",
    sourceIds: LOBBY,
    voidStanding: "pose-unverified",
    connections,
    measurement: {
      facingSamples: hits.length,
      regions: groups.length,
      connections: connections.length,
      modifiedVertices: moved.size,
      maxAttachmentMoveFt: Number(maxMove.toFixed(2)),
      generatedTriangles: indices.length / 3,
    },
    assumptions: [
      "Connections are limited to facing refined regions inside the first void-enclosure guide, at least 9.2 ft above the floor.",
      "Only vertices of those facing triangles, and their immediate neighbors, move. The rest of each refined mesh is exact.",
      "The first enclosure and the emergence variation are unchanged.",
    ],
  }, null, 2));
  console.log("wrote", RECORD, "triangles", indices.length / 3, "moved", moved.size, "max", maxMove.toFixed(2));

  function average(points: Vec3[]) {
    return scale(points.reduce((sum, point) => add(sum, point), v(0, 0, 0)), 1 / points.length);
  }
  function pairRings(group: Hit[]) {
    const side = (samples: Tri[]) => v(
      samples.reduce((sum, sample) => sum + sample.x, 0) / samples.length,
      samples.reduce((sum, sample) => sum + sample.y, 0) / samples.length,
      samples.reduce((sum, sample) => sum + sample.z, 0) / samples.length,
    );
    const centerA = side(group.map((hit) => hit.a));
    const centerB = side(group.map((hit) => hit.b));
    const direction = unit(sub(centerB, centerA));
    const span = length(sub(centerB, centerA));
    const arbitrary = Math.abs(direction.y) < 0.85 ? v(0, 1, 0) : v(1, 0, 0);
    const tangent = unit(cross(arbitrary, direction));
    const bitangent = unit(cross(direction, tangent));
    const ringOf = (samples: Tri[], center: Vec3) => {
      const flat = samples.map((sample, index) => ({
        u: dot(sub(v(sample.x, sample.y, sample.z), center), tangent),
        v: dot(sub(v(sample.x, sample.y, sample.z), center), bitangent),
        index,
      }));
      const loop = hull(flat);
      if (loop.length < 5) return null;
      const world = loop.map((point) => add(center, add(scale(tangent, point.u), scale(bitangent, point.v))));
      const ring = resample(world, SAMPLES);
      const start = ring.reduce((best, point, index) => {
        const coordinate = dot(sub(point, center), tangent);
        return coordinate > best.coordinate ? { index, coordinate } : best;
      }, { index: 0, coordinate: -Infinity }).index;
      return ring.slice(start).concat(ring.slice(0, start));
    };
    const ringA = ringOf(group.map((hit) => hit.a), centerA);
    const ringB = ringOf(group.map((hit) => hit.b), centerB);
    if (!ringA || !ringB) return null;
    return { ringA, ringB, span };
  }
  function sectionRing(samples: Tri[]) {
    const center = v(
      samples.reduce((sum, sample) => sum + sample.x, 0) / samples.length,
      samples.reduce((sum, sample) => sum + sample.y, 0) / samples.length,
      samples.reduce((sum, sample) => sum + sample.z, 0) / samples.length,
    );
    const normal = unit(v(
      samples.reduce((sum, sample) => sum + sample.nx, 0),
      samples.reduce((sum, sample) => sum + sample.ny, 0),
      samples.reduce((sum, sample) => sum + sample.nz, 0),
    ));
    const arbitrary = Math.abs(normal.y) < 0.9 ? v(0, 1, 0) : v(1, 0, 0);
    const tangent = unit(cross(arbitrary, normal));
    const bitangent = unit(cross(normal, tangent));
    const flat = samples.map((sample, index) => ({
      u: (sample.x - center.x) * tangent.x + (sample.y - center.y) * tangent.y + (sample.z - center.z) * tangent.z,
      v: (sample.x - center.x) * bitangent.x + (sample.y - center.y) * bitangent.y + (sample.z - center.z) * bitangent.z,
      index,
    }));
    const loop = hull(flat);
    if (loop.length < 6) return null;
    const world = loop.map((point) => add(center, add(scale(tangent, point.u), scale(bitangent, point.v))));
    const ring = resample(world, SAMPLES);
    const start = ring.reduce((best, point, index) => {
      const coordinate = dot(sub(point, center), tangent);
      return coordinate > best.coordinate ? { index, coordinate } : best;
    }, { index: 0, coordinate: -Infinity }).index;
    return ring.slice(start).concat(ring.slice(0, start));
  }
  function swell(id: string, center: Vec3, direction: Vec3) {
    const mesh = meshes.find((item) => item.id === id)!;
    for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += 1) {
      const x = mesh.positions[vertex * 3];
      const y = mesh.positions[vertex * 3 + 1];
      const z = mesh.positions[vertex * 3 + 2];
      if (y < 8.5) continue;
      const offset = sub(v(x, y, z), center);
      const axial = dot(offset, direction);
      if (axial < -1.2 || axial > 2.2) continue;
      const lateral = Math.hypot(offset.x - direction.x * axial, offset.y - direction.y * axial, offset.z - direction.z * axial);
      if (lateral > 7.5) continue;
      const amp = 0.85 * (1 - lateral / 7.5);
      const token = `${id}:${vertex}`;
      if (moved.has(token)) continue;
      mesh.moved[vertex * 3] += direction.x * amp;
      mesh.moved[vertex * 3 + 1] += direction.y * amp;
      mesh.moved[vertex * 3 + 2] += direction.z * amp;
      moved.add(token);
      maxMove = Math.max(maxMove, amp);
    }
  }
  function develop(group: Hit[]) {
    for (const hit of group) {
      for (const sample of [hit.a, hit.b]) {
        const mesh = meshes.find((item) => item.id === sample.id)!;
        for (const vertex of [sample.ia, sample.ib, sample.ic]) {
          const token = `${sample.id}:${vertex}`;
          if (moved.has(token)) continue;
          const y = mesh.positions[vertex * 3 + 1];
          if (y < 8) continue;
          const amp = sample.ny > 0.55 ? 0.55 : 1.05;
          mesh.moved[vertex * 3] += sample.nx * amp;
          mesh.moved[vertex * 3 + 1] += sample.ny * amp;
          mesh.moved[vertex * 3 + 2] += sample.nz * amp;
          moved.add(token);
          maxMove = Math.max(maxMove, amp);
        }
      }
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
