import type { PorousEnvelope } from "./primary-enclosure";
import { defaultCoverage, defaultOpenness, tealCoverageColor } from "./program-assignment";
import { type ProgramSample } from "./program-zoning";
import { buildRoundTubeMesh } from "./tube-mesh";

/**
 * Secondary enclosure. Round tubes spanning each primary pocket, pinned to the
 * pocket frame — like venation in an open membrane. It does not rewrite
 * primary-enclosure.ts.
 */

/** Matches the finished primary shader, which opens the surface where pore exceeds this. */
const POCKET_PORE = 0.58;
const POCKET_SPAN = 0.5;

export type RoomVolume = {
  key: string;
  min: [number, number, number];
  max: [number, number, number];
};

export type SecondaryEnclosure = {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  /** 0 at the tube start → 1 at the tip, for crawl reveal. */
  along: Float32Array;
  /** Nearest primary envelope vertex, so the tube waits for that pocket skin. */
  home: Int32Array;
  indices: Uint32Array;
  summary: string;
};

type Sample = ProgramSample;

type Pocket = {
  ids: number[];
  boundary: number[];
};

type MeshOut = { pos: number[]; nrm: number[]; col: number[]; along: number[]; home: number[]; idx: number[] };

type Sheet = {
  px: number[];
  py: number[];
  pz: number[];
  nx: number[];
  ny: number[];
  nz: number[];
  tris: number[];
  cover: number[];
};

type Member = { ids: number[]; gauge: number };

type TriRefs = { offsets: Int32Array; refs: Int32Array };

type VeinSample = {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  radius: number;
  rise: number;
};

type VeinSpan = {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  anx: number;
  any: number;
  anz: number;
  bnx: number;
  bny: number;
  bnz: number;
  radiusA: number;
  radiusB: number;
  riseA: number;
  riseB: number;
};

type RaisedPoint = { key: string; x: number; y: number; z: number };

type Bead = { x: number; y: number; z: number; radius: number; gauge: number };

export function buildSecondaryEnclosure(
  envelope: PorousEnvelope,
  samples: readonly Sample[],
  entrances: readonly { x: number; y: number; z: number }[] = [],
  volumes: readonly RoomVolume[] = [],
  openness: Readonly<Record<string, number>> = {},
  onlyKey: string | null = null,
): SecondaryEnclosure {
  const out: MeshOut = { pos: [], nrm: [], col: [], along: [], home: [], idx: [] };
  const pockets = outerPockets(envelope, entrances);
  const adjacent = adjacency(envelope, pockets);
  const triRefs = triangleRefs(envelope);
  const used = new Map<string, number>();
  for (const pocket of pockets) {
    const groups = new Map<string, number[]>();
    for (const id of pocket.ids) {
      const key = roomKey(envelope.positions, id, volumes, samples);
      if (key === "unassigned") continue;
      if (onlyKey && key !== onlyKey) continue;
      let list = groups.get(key);
      if (!list) {
        list = [];
        groups.set(key, list);
      }
      list.push(id);
    }
    for (const [key, ids] of groups) {
      if (ids.length < 70) continue;
      // coverage = 1 − open-area target. Darker / denser secondary from higher coverage.
      const openTarget = openness[key] ?? defaultOpenness(key);
      const cover = Object.prototype.hasOwnProperty.call(openness, key)
        ? (openTarget <= 0 ? 1 : 1 - clamp(openTarget, 0, 0.98))
        : defaultCoverage(key);
      appendInfill(envelope, pocket, ids, adjacent, triRefs, cover, tealCoverageColor(cover), out);
      used.set(key, (used.get(key) ?? 0) + 1);
    }
  }
  const regions = [...used.values()].reduce((sum, count) => sum + count, 0);
  const summary = used.size
    ? `${used.size} ${used.size === 1 ? "program" : "programs"} · ${regions} pocket regions · teal coverage field. Entrances stay open.`
    : "No pocket sits against a placed room.";
  return {
    positions: Float32Array.from(out.pos),
    normals: Float32Array.from(out.nrm),
    colors: Float32Array.from(out.col),
    along: Float32Array.from(out.along),
    home: Int32Array.from(out.home),
    indices: Uint32Array.from(out.idx),
    summary,
  };
}

function outerMask(envelope: PorousEnvelope, entrances: readonly { x: number; y: number; z: number }[]) {
  const count = envelope.vertexCount;
  const mask = new Uint8Array(count);
  const mate = new Int32Array(envelope.baseCount).fill(-1);
  const pos = envelope.positions;
  const nrm = envelope.normals;
  for (let vertex = 0; vertex < count; vertex += 1) {
    if ((envelope.rim[vertex] ?? 0) > 0) continue;
    if ((envelope.span[vertex] ?? 0) < POCKET_SPAN) continue;
    if ((envelope.pore[vertex] ?? 0) <= POCKET_PORE) continue;
    if (isEntrance(pos, vertex, entrances)) continue;
    const base = envelope.basis[vertex] ?? -1;
    if (base < 0 || base >= mate.length) {
      mask[vertex] = 1;
      continue;
    }
    const other = mate[base];
    if (other < 0) {
      mate[base] = vertex;
      continue;
    }
    const dx = pos[vertex * 3] - pos[other * 3];
    const dy = pos[vertex * 3 + 1] - pos[other * 3 + 1];
    const dz = pos[vertex * 3 + 2] - pos[other * 3 + 2];
    const outward = dx * nrm[other * 3] + dy * nrm[other * 3 + 1] + dz * nrm[other * 3 + 2];
    mask[outward >= 0 ? vertex : other] = 1;
    mask[outward >= 0 ? other : vertex] = 0;
    mate[base] = -2;
  }
  for (let base = 0; base < mate.length; base += 1) {
    if (mate[base] >= 0) mask[mate[base]] = 1;
  }
  return mask;
}

function outerPockets(envelope: PorousEnvelope, entrances: readonly { x: number; y: number; z: number }[]) {
  const mask = outerMask(envelope, entrances);
  const count = envelope.vertexCount;
  const parent = new Int32Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) parent[vertex] = vertex;
  const find = (vertex: number) => {
    let at = vertex;
    while (parent[at] !== at) at = parent[at];
    while (parent[vertex] !== at) {
      const next = parent[vertex];
      parent[vertex] = at;
      vertex = next;
    }
    return at;
  };
  const indices = envelope.indices;
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    if (!mask[a] || !mask[b] || !mask[c]) continue;
    parent[find(b)] = find(a);
    parent[find(c)] = find(a);
  }
  const groups = new Map<number, number[]>();
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (!mask[vertex]) continue;
    const root = find(vertex);
    let list = groups.get(root);
    if (!list) {
      list = [];
      groups.set(root, list);
    }
    list.push(vertex);
  }
  const boundary = new Map<number, Set<number>>();
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const tri = [indices[index], indices[index + 1], indices[index + 2]];
    const inside = tri.filter((id) => mask[id]);
    if (inside.length === 0 || inside.length === 3) continue;
    for (const id of inside) {
      const root = find(id);
      let set = boundary.get(root);
      if (!set) {
        set = new Set();
        boundary.set(root, set);
      }
      set.add(id);
    }
  }
  const pockets: Pocket[] = [];
  for (const [root, ids] of groups) {
    if (ids.length < 200) continue;
    pockets.push({ ids, boundary: [...(boundary.get(root) ?? [])] });
  }
  return pockets;
}

function adjacency(envelope: PorousEnvelope, pockets: Pocket[]) {
  const allow = new Set<number>();
  for (const pocket of pockets) for (const id of pocket.ids) allow.add(id);
  const map = new Map<number, number[]>();
  for (const id of allow) map.set(id, []);
  const indices = envelope.indices;
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    if (!allow.has(a) || !allow.has(b) || !allow.has(c)) continue;
    map.get(a)?.push(b, c);
    map.get(b)?.push(a, c);
    map.get(c)?.push(a, b);
  }
  return map;
}

function appendInfill(
  envelope: PorousEnvelope,
  pocket: Pocket,
  ids: number[],
  adjacent: Map<number, number[]>,
  triRefs: TriRefs,
  cover: number,
  color: [number, number, number],
  out: MeshOut,
) {
  const allow = new Set(ids);
  const boundary = new Set(pocket.boundary.filter((id) => allow.has(id)));
  for (const id of ids) {
    for (const next of adjacent.get(id) ?? []) {
      if (!allow.has(next)) boundary.add(id);
    }
  }
  const hop = new Map<number, number>();
  const queue = [...boundary];
  for (const id of boundary) hop.set(id, 0);
  let head = 0;
  let maxHop = 1;
  while (head < queue.length) {
    const at = queue[head];
    head += 1;
    const step = (hop.get(at) ?? 0) + 1;
    for (const next of adjacent.get(at) ?? []) {
      if (!allow.has(next) || hop.has(next)) continue;
      hop.set(next, step);
      if (step > maxHop) maxHop = step;
      queue.push(next);
    }
  }
  for (const id of ids) if (!hop.has(id)) hop.set(id, maxHop);
  const members = growMembers(envelope, ids, boundary, adjacent, hop, cover);
  // Always pipe ribbons. Closed rooms thicken the pipes; they do not become flat color sheets.
  appendRibbons(envelope, ids, adjacent, members, triRefs, cover, color, out);
}

function appendRibbons(
  envelope: PorousEnvelope,
  ids: number[],
  _adjacent: Map<number, number[]>,
  _members: Member[],
  triRefs: TriRefs,
  cover: number,
  color: [number, number, number],
  out: MeshOut,
) {
  const area = regionArea(envelope, ids);
  const sheet = subdivide(sheetFromRefs(envelope, ids, frameRing(envelope, ids, triRefs), triRefs));
  calmCarrier(sheet);
  // Long, mostly straight frame-to-frame spans with shared junctions — not twisty traces.
  const curves = planPocketTubes(sheet, cover);
  if (curves.length === 0) return;
  let raw = 0;
  for (const curve of curves) raw += knotLength(curve.knots) * baseWidth(curve.gauge);
  const scale = raw > 1 ? clamp((Math.max(0.12, cover) * 0.58 * area) / raw, 0.42, 1.12) : 1;
  /** High-coverage (workspace) pockets get slightly thicker secondary rods. */
  const coverBulk = cover >= 0.75 ? 1.12 : cover >= 0.55 ? 1.06 : 1;
  const tubes: { points: number[]; radius: number }[] = [];
  for (const curve of curves) {
    const knots = curve.knots;
    if (knots.length < 3) continue;
    const profile = stripProfile(curve.gauge, 0.5);
    const radius = Math.max(0.55, profile.radius * scale * coverBulk);
    // Midspan stands clear as a round rod; both ends sit on the pocket sheet so
    // display seating can weld them into the primary network.
    const points: number[] = [];
    const last = knots.length - 1;
    const ramp = Math.max(5, Math.floor(last * 0.28));
    for (let index = 0; index <= last; index += 1) {
      const knot = knots[index];
      const seat = clamp(Math.min(index, last - index) / ramp, 0, 1);
      const rise = seat * seat * (3 - 2 * seat);
      const stand = radius * (1.08 * rise);
      points.push(knot.x + knot.nx * stand, knot.y + knot.ny * stand, knot.z + knot.nz * stand);
    }
    if (points.length >= 6) tubes.push({ points, radius });
  }
  const mesh = buildRoundTubeMesh(tubes, { straighten: true });
  if (!mesh) return;
  const base = out.pos.length / 3;
  const count = mesh.positions.length / 3;
  const index = pocketIndex(envelope, ids);
  // One home lookup per tube station — ring verts share the same along value.
  let lastAlong = Number.NaN;
  let lastHome = ids[0] ?? 0;
  for (let sample = 0; sample < count; sample += 1) {
    const at = sample * 3;
    const vertex = pushVertex(
      out,
      mesh.positions[at],
      mesh.positions[at + 1],
      mesh.positions[at + 2],
      mesh.normals[at],
      mesh.normals[at + 1],
      mesh.normals[at + 2],
      0,
      color,
    );
    const along = mesh.along[sample] ?? 0;
    out.along[vertex] = along;
    if (along !== lastAlong) {
      lastAlong = along;
      lastHome = nearestPocketVertex(index, mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]);
    }
    out.home[vertex] = lastHome;
  }
  for (let sample = 0; sample < mesh.indices.length; sample += 1) out.idx.push(base + mesh.indices[sample]);
}

type PocketIndex = {
  pos: Float32Array;
  ids: number[];
  cell: number;
  buckets: Map<string, number[]>;
};

function pocketIndex(envelope: PorousEnvelope, ids: number[]): PocketIndex {
  const cell = 6;
  const buckets = new Map<string, number[]>();
  const pos = envelope.positions;
  for (const id of ids) {
    const key = `${Math.floor(pos[id * 3] / cell)}:${Math.floor(pos[id * 3 + 1] / cell)}:${Math.floor(pos[id * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(id);
    else buckets.set(key, [id]);
  }
  return { pos, ids, cell, buckets };
}

function nearestPocketVertex(index: PocketIndex, x: number, y: number, z: number) {
  const { pos, ids, cell, buckets } = index;
  const ix = Math.floor(x / cell);
  const iy = Math.floor(y / cell);
  const iz = Math.floor(z / cell);
  let best = ids[0] ?? 0;
  let bestDist = Infinity;
  let found = false;
  for (let dz = -1; dz <= 1; dz += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const list = buckets.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
        if (!list) continue;
        found = true;
        for (const id of list) {
          const px = pos[id * 3] - x;
          const py = pos[id * 3 + 1] - y;
          const pz = pos[id * 3 + 2] - z;
          const dist = px * px + py * py + pz * pz;
          if (dist < bestDist) {
            bestDist = dist;
            best = id;
          }
        }
      }
    }
  }
  if (found) return best;
  // Sparse fallback if the sample sits outside the hashed cells.
  const stride = Math.max(1, Math.floor(ids.length / 48));
  for (let slot = 0; slot < ids.length; slot += stride) {
    const id = ids[slot];
    const px = pos[id * 3] - x;
    const py = pos[id * 3 + 1] - y;
    const pz = pos[id * 3 + 2] - z;
    const dist = px * px + py * py + pz * pz;
    if (dist < bestDist) {
      bestDist = dist;
      best = id;
    }
  }
  return best;
}

function appendOpenedMembrane(
  envelope: PorousEnvelope,
  ids: number[],
  _boundary: Set<number>,
  members: Member[],
  triRefs: TriRefs,
  cover: number,
  color: [number, number, number],
  out: MeshOut,
) {
  const holes = holeBeads(envelope, members, ids, cover);
  const sheet = subdivide(sheetFromRefs(envelope, ids, frameRing(envelope, ids, triRefs), triRefs));
  evenSheet(sheet);
  const field = new Float32Array(sheet.px.length);
  for (let index = 0; index < field.length; index += 1) {
    const coverAt = sheet.cover[index] ?? 1;
    let open = 0;
    if (coverAt > 0.82) {
      for (const hole of holes) {
        open = Math.max(open, 1 - smooth(0.72, 1.05, ellipse(hole, sheet.px[index], sheet.py[index], sheet.pz[index])));
      }
    }
    field[index] = 0.05 * coverAt * (1 - open);
  }
  emitSheet(sheet, field, 0.008, color, out);
}

function appendMembrane(envelope: PorousEnvelope, ids: number[], triRefs: TriRefs, out: MeshOut, color: [number, number, number]) {
  const sheet = subdivide(sheetFromRefs(envelope, ids, frameRing(envelope, ids, triRefs), triRefs));
  evenSheet(sheet);
  const field = new Float32Array(sheet.px.length);
  for (let index = 0; index < field.length; index += 1) field[index] = 0.045 * (sheet.cover[index] ?? 1);
  emitSheet(sheet, field, 0.006, color, out);
}

function triangleRefs(envelope: PorousEnvelope): TriRefs {
  const count = envelope.vertexCount;
  const indices = envelope.indices;
  const degree = new Int32Array(count);
  const triCount = Math.floor(indices.length / 3);
  for (let tri = 0; tri < triCount; tri += 1) {
    degree[indices[tri * 3]] += 1;
    degree[indices[tri * 3 + 1]] += 1;
    degree[indices[tri * 3 + 2]] += 1;
  }
  const offsets = new Int32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offsets[vertex + 1] = offsets[vertex] + degree[vertex];
  const cursor = offsets.slice();
  const refs = new Int32Array(offsets[count]);
  for (let tri = 0; tri < triCount; tri += 1) {
    for (let slot = 0; slot < 3; slot += 1) {
      const vertex = indices[tri * 3 + slot];
      refs[cursor[vertex]] = tri;
      cursor[vertex] += 1;
    }
  }
  return { offsets, refs };
}

function stripProfile(gauge: number, t: number) {
  // Secondary stays thinner than the field-extracted primary; flare only at ends to merge.
  const half = baseWidth(gauge) * 0.36;
  const end = Math.min(t, 1 - t);
  const flare = 1 - smooth(0.04, 0.22, end);
  const radius = half * (1 + flare * 0.4);
  const rise = radius * (0.92 + flare * 0.12);
  return { radius, rise };
}

/** Keep only fully connected paths and pin both ends onto the pocket frame. */
function refineMember(
  envelope: PorousEnvelope,
  member: Member,
  adjacent: Map<number, number[]>,
  allow: Set<number>,
  boundary: Set<number>,
): Member | null {
  let path = member.ids.filter((id, index, list) => index === 0 || id !== list[index - 1]);
  if (path.length < 5) return null;
  path = pinToBoundary(path, adjacent, allow, boundary, true);
  path = pinToBoundary(path, adjacent, allow, boundary, false);
  if (path.length < 5) return null;
  if (!boundary.has(path[0]) || !boundary.has(path[path.length - 1])) return null;
  // Drop mid-air stubs and odd zigzags.
  path = straightenPath(envelope, path);
  if (pathLength(envelope, path) < 5.5) return null;
  if (pathTurns(envelope, path) > 9) return null;
  return { ids: path, gauge: member.gauge };
}

function pinToBoundary(
  path: number[],
  adjacent: Map<number, number[]>,
  allow: Set<number>,
  boundary: Set<number>,
  atStart: boolean,
) {
  const tip = atStart ? path[0] : path[path.length - 1];
  if (boundary.has(tip)) return path;
  const link = walkToBoundary(tip, adjacent, allow, boundary);
  if (!link || link.length < 2) return path;
  const joined = atStart ? [...link.slice().reverse().slice(0, -1), ...path] : [...path, ...link.slice(1)];
  return joined;
}

function walkToBoundary(start: number, adjacent: Map<number, number[]>, allow: Set<number>, boundary: Set<number>) {
  if (boundary.has(start)) return [start];
  const prev = new Map<number, number>();
  const seen = new Set<number>([start]);
  const queue = [start];
  let head = 0;
  let goal = -1;
  while (head < queue.length && head < 4000) {
    const at = queue[head];
    head += 1;
    if (boundary.has(at) && at !== start) {
      goal = at;
      break;
    }
    for (const next of adjacent.get(at) ?? []) {
      if (!allow.has(next) || seen.has(next)) continue;
      seen.add(next);
      prev.set(next, at);
      queue.push(next);
    }
  }
  if (goal < 0) return null;
  const path = [goal];
  let at = goal;
  while (at !== start) {
    const before = prev.get(at);
    if (before == null) return null;
    at = before;
    path.push(at);
    if (path.length > 120) return null;
  }
  path.reverse();
  return path;
}

function straightenPath(envelope: PorousEnvelope, path: number[]) {
  if (path.length < 4) return path;
  const keep = [path[0]];
  for (let index = 1; index < path.length - 1; index += 1) {
    const prev = keep[keep.length - 1];
    const at = path[index];
    const next = path[index + 1];
    const ax = envelope.positions[at * 3] - envelope.positions[prev * 3];
    const ay = envelope.positions[at * 3 + 1] - envelope.positions[prev * 3 + 1];
    const az = envelope.positions[at * 3 + 2] - envelope.positions[prev * 3 + 2];
    const bx = envelope.positions[next * 3] - envelope.positions[at * 3];
    const by = envelope.positions[next * 3 + 1] - envelope.positions[at * 3 + 1];
    const bz = envelope.positions[next * 3 + 2] - envelope.positions[at * 3 + 2];
    const al = Math.hypot(ax, ay, az) || 1;
    const bl = Math.hypot(bx, by, bz) || 1;
    const dot = (ax * bx + ay * by + az * bz) / (al * bl);
    // Cull sharp kinks; keep gentle organic bends.
    if (dot < 0.12) continue;
    keep.push(at);
  }
  keep.push(path[path.length - 1]);
  return keep;
}

function pathLength(envelope: PorousEnvelope, path: number[]) {
  let length = 0;
  for (let index = 1; index < path.length; index += 1) length += Math.sqrt(distance2(envelope.positions, path[index - 1], path[index]));
  return length;
}

function pathTurns(envelope: PorousEnvelope, path: number[]) {
  let turns = 0;
  for (let index = 1; index < path.length - 1; index += 1) {
    const ax = envelope.positions[path[index] * 3] - envelope.positions[path[index - 1] * 3];
    const ay = envelope.positions[path[index] * 3 + 1] - envelope.positions[path[index - 1] * 3 + 1];
    const az = envelope.positions[path[index] * 3 + 2] - envelope.positions[path[index - 1] * 3 + 2];
    const bx = envelope.positions[path[index + 1] * 3] - envelope.positions[path[index] * 3];
    const by = envelope.positions[path[index + 1] * 3 + 1] - envelope.positions[path[index] * 3 + 1];
    const bz = envelope.positions[path[index + 1] * 3 + 2] - envelope.positions[path[index] * 3 + 2];
    const al = Math.hypot(ax, ay, az) || 1;
    const bl = Math.hypot(bx, by, bz) || 1;
    if ((ax * bx + ay * by + az * bz) / (al * bl) < 0.35) turns += 1;
  }
  return turns;
}

/** Smooth continuous pipe centerline seated on the pocket sheet. */
function pipeArc(knots: Knot[], frame: PocketFrame | null) {
  if (knots.length < 2) return knots;
  const cleaned = straighten(smoothKnots(resample(knots, 1.35), 2));
  const seated: Knot[] = [];
  for (const knot of cleaned) {
    if (!frame) {
      seated.push(knot);
      continue;
    }
    const u = (knot.x - frame.cx) * frame.ux + (knot.y - frame.cy) * frame.uy + (knot.z - frame.cz) * frame.uz;
    const v = (knot.x - frame.cx) * frame.vx + (knot.y - frame.cy) * frame.vy + (knot.z - frame.cz) * frame.vz;
    const lifted = liftFrame(frame, u, v);
    if (!lifted) {
      // Break instead of floating mid-air.
      if (seated.length > 4) break;
      seated.length = 0;
      continue;
    }
    seated.push(lifted);
  }
  if (seated.length < 5) return [];
  return resample(straighten(smoothKnots(seated, 3)), 1.15);
}

function roundPipeField(sheet: Sheet, field: Float32Array) {
  const rings: number[][] = Array.from({ length: field.length }, () => []);
  for (let index = 0; index + 2 < sheet.tris.length; index += 3) {
    const tri = [sheet.tris[index], sheet.tris[index + 1], sheet.tris[index + 2]];
    for (let slot = 0; slot < 3; slot += 1) {
      const ring = rings[tri[slot]];
      const left = tri[(slot + 1) % 3];
      const right = tri[(slot + 2) % 3];
      if (!ring.includes(left)) ring.push(left);
      if (!ring.includes(right)) ring.push(right);
    }
  }
  for (let pass = 0; pass < 3; pass += 1) {
    const next = new Float32Array(field.length);
    for (let vertex = 0; vertex < field.length; vertex += 1) {
      const ring = rings[vertex];
      if (ring.length === 0 || field[vertex] <= 0) {
        next[vertex] = field[vertex];
        continue;
      }
      let sum = field[vertex] * 2.4;
      let weight = 2.4;
      for (const other of ring) {
        sum += field[other];
        weight += 1;
      }
      next[vertex] = sum / weight;
    }
    field.set(next);
  }
}

function calmCarrier(sheet: Sheet) {
  smoothSheet(sheet, 16, 3.4);
  refreshNormals(sheet);
}

function smoothSheet(sheet: Sheet, passes: number, limit: number) {
  const count = sheet.px.length;
  const rings: number[][] = Array.from({ length: count }, () => []);
  for (let index = 0; index + 2 < sheet.tris.length; index += 3) {
    const tri = [sheet.tris[index], sheet.tris[index + 1], sheet.tris[index + 2]];
    for (let slot = 0; slot < 3; slot += 1) {
      const ring = rings[tri[slot]];
      const left = tri[(slot + 1) % 3];
      const right = tri[(slot + 2) % 3];
      if (!ring.includes(left)) ring.push(left);
      if (!ring.includes(right)) ring.push(right);
    }
  }
  const originX = sheet.px.slice();
  const originY = sheet.py.slice();
  const originZ = sheet.pz.slice();
  for (let pass = 0; pass < passes; pass += 1) {
    const nextX = sheet.px.slice();
    const nextY = sheet.py.slice();
    const nextZ = sheet.pz.slice();
    for (let vertex = 0; vertex < count; vertex += 1) {
      const ring = rings[vertex];
      if (ring.length === 0) continue;
      let x = 0;
      let y = 0;
      let z = 0;
      for (const other of ring) {
        x += sheet.px[other];
        y += sheet.py[other];
        z += sheet.pz[other];
      }
      const weight = ring.length;
      let dx = (x / weight - sheet.px[vertex]) * 0.65;
      let dy = (y / weight - sheet.py[vertex]) * 0.65;
      let dz = (z / weight - sheet.pz[vertex]) * 0.65;
      const movedX = sheet.px[vertex] + dx - originX[vertex];
      const movedY = sheet.py[vertex] + dy - originY[vertex];
      const movedZ = sheet.pz[vertex] + dz - originZ[vertex];
      const drift = Math.hypot(movedX, movedY, movedZ);
      if (drift > limit) {
        const scale = limit / drift;
        dx = originX[vertex] + movedX * scale - sheet.px[vertex];
        dy = originY[vertex] + movedY * scale - sheet.py[vertex];
        dz = originZ[vertex] + movedZ * scale - sheet.pz[vertex];
      }
      nextX[vertex] = sheet.px[vertex] + dx;
      nextY[vertex] = sheet.py[vertex] + dy;
      nextZ[vertex] = sheet.pz[vertex] + dz;
    }
    sheet.px = nextX;
    sheet.py = nextY;
    sheet.pz = nextZ;
  }
}

function refreshNormals(sheet: Sheet) {
  const nx = new Array(sheet.px.length).fill(0);
  const ny = new Array(sheet.px.length).fill(0);
  const nz = new Array(sheet.px.length).fill(0);
  for (let index = 0; index + 2 < sheet.tris.length; index += 3) {
    const a = sheet.tris[index];
    const b = sheet.tris[index + 1];
    const c = sheet.tris[index + 2];
    const abx = sheet.px[b] - sheet.px[a];
    const aby = sheet.py[b] - sheet.py[a];
    const abz = sheet.pz[b] - sheet.pz[a];
    const acx = sheet.px[c] - sheet.px[a];
    const acy = sheet.py[c] - sheet.py[a];
    const acz = sheet.pz[c] - sheet.pz[a];
    const x = aby * acz - abz * acy;
    const y = abz * acx - abx * acz;
    const z = abx * acy - aby * acx;
    nx[a] += x; ny[a] += y; nz[a] += z;
    nx[b] += x; ny[b] += y; nz[b] += z;
    nx[c] += x; ny[c] += y; nz[c] += z;
  }
  for (let index = 0; index < sheet.px.length; index += 1) {
    const length = Math.hypot(nx[index], ny[index], nz[index]) || 1;
    sheet.nx[index] = nx[index] / length;
    sheet.ny[index] = ny[index] / length;
    sheet.nz[index] = nz[index] / length;
  }
}

function arcOf(knots: Knot[], frame: PocketFrame | null) {
  if (knots.length < 2) return knots;
  const start = knots[0];
  const end = knots[knots.length - 1];
  const mid = knots[Math.floor(knots.length / 2)];
  const chord = mixKnot(start, end, 0.5);
  const control = mixKnot(mid, chord, 0.82);
  const length = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
  const steps = Math.max(8, Math.round(Math.max(length, knotLength(knots) * 0.45) / 1.4));
  const out: Knot[] = [];
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const u = 1 - t;
    const x = u * u * start.x + 2 * u * t * control.x + t * t * end.x;
    const y = u * u * start.y + 2 * u * t * control.y + t * t * end.y;
    const z = u * u * start.z + 2 * u * t * control.z + t * t * end.z;
    let nx = u * u * start.nx + 2 * u * t * control.nx + t * t * end.nx;
    let ny = u * u * start.ny + 2 * u * t * control.ny + t * t * end.ny;
    let nz = u * u * start.nz + 2 * u * t * control.nz + t * t * end.nz;
    const span = Math.hypot(nx, ny, nz) || 1;
    nx /= span;
    ny /= span;
    nz /= span;
    if (frame) {
      const du = (x - frame.cx) * frame.ux + (y - frame.cy) * frame.uy + (z - frame.cz) * frame.uz;
      const dv = (x - frame.cx) * frame.vx + (y - frame.cy) * frame.vy + (z - frame.cz) * frame.vz;
      const lifted = liftFrame(frame, du, dv);
      if (lifted) {
        out.push(lifted);
        continue;
      }
    }
    out.push({ x, y, z, nx, ny, nz });
  }
  return out;
}

/** Pocket venation: coverage drives density — sparse when open, nearly continuous when enclosed. */
function planPocketTubes(sheet: Sheet, cover: number) {
  const frame = pocketFrame(sheet);
  if (!frame) return [] as { gauge: number; knots: Knot[] }[];
  const spanU = frame.maxU - frame.minU;
  const spanV = frame.maxV - frame.minV;
  if (spanU < 9 || spanV < 7) return [];
  const long = spanU >= spanV;
  const along = long ? spanU : spanV;
  const across = long ? spanV : spanU;
  const curves: { gauge: number; knots: Knot[] }[] = [];
  // Low coverage → one light main. High / full coverage → denser parallel mains.
  const mains = cover >= 0.85 ? (across > 28 ? 3 : 2) : across > 42 && cover > 0.35 ? 2 : 1;
  for (let index = 0; index < mains; index += 1) {
    const lane = mains === 1 ? 0 : (index - (mains - 1) * 0.5) * (across * (0.32 / Math.max(1, mains - 1)));
    const bow = across * 0.02 * (index % 2 === 0 ? 1 : -1) * (1 - cover * 0.35);
    /** Full frame-to-frame span — inset was leaving tubes short of the pocket edges. */
    const knots = long
      ? smoothSpan(frame, frame.minU + spanU * 0.002, frame.maxU - spanU * 0.002, lane, bow, true)
      : smoothSpan(frame, frame.minV + spanV * 0.002, frame.maxV - spanV * 0.002, lane, bow, false);
    if (knots.length > 4 && knotLength(knots) > 6) curves.push({ gauge: cover >= 0.75 ? 1.12 : 1, knots });
  }
  const main = curves[0];
  if (!main) return curves;
  // Cross branches grow with coverage; labs nearly fill the pocket frame.
  const spacing = cover >= 0.85 ? 12 : cover >= 0.55 ? 18 : cover >= 0.3 ? 26 : 34;
  const branchCap = cover >= 0.85 ? 12 : cover >= 0.55 ? 7 : cover >= 0.25 ? 4 : 2;
  const branchCount = Math.max(cover < 0.12 ? 1 : 2, Math.min(branchCap, Math.round(along / spacing)));
  for (let index = 0; index < branchCount; index += 1) {
    const t = (index + 1) / (branchCount + 1);
    const hub = main.knots[Math.min(main.knots.length - 1, Math.round(t * (main.knots.length - 1)))];
    const u = (hub.x - frame.cx) * frame.ux + (hub.y - frame.cy) * frame.uy + (hub.z - frame.cz) * frame.uz;
    const v = (hub.x - frame.cx) * frame.vx + (hub.y - frame.cy) * frame.vy + (hub.z - frame.cz) * frame.vz;
    const side = index % 2 === 0 ? 1 : -1;
    const bow = across * 0.02 * side;
    let branch: Knot[];
    if (long) {
      const edge = side > 0 ? frame.maxV - spanV * 0.002 : frame.minV + spanV * 0.002;
      branch = smoothSpan(frame, v, edge, u, bow, false);
    } else {
      const edge = side > 0 ? frame.maxU - spanU * 0.002 : frame.minU + spanU * 0.002;
      branch = smoothSpan(frame, u, edge, v, bow, true);
    }
    if (branch.length < 3) continue;
    // Force the first knot onto the main so the tubes meet at a real junction.
    branch[0] = { ...hub };
    if (knotLength(branch) < 4.5) continue;
    curves.push({ gauge: 0.62, knots: branch });
  }
  // Short links between nearby branch tips on the same frame edge, so the pocket web stays connected.
  linkFrameTips(curves, frame, long);
  // Second main gets connectors back to the first main at shared junctions.
  if (curves.length > 1 && curves[1].gauge >= 0.95) {
    joinParallelMains(curves, 0, 1, frame, long);
  }
  return curves.filter((curve) => curve.knots.length > 3 && knotLength(curve.knots) > 4.2);
}

function linkFrameTips(curves: { gauge: number; knots: Knot[] }[], frame: PocketFrame, long: boolean) {
  const tips: { knot: Knot; key: number }[] = [];
  for (let index = 0; index < curves.length; index += 1) {
    if (curves[index].gauge >= 0.95) continue;
    const tip = curves[index].knots[curves[index].knots.length - 1];
    const key = long
      ? (tip.x - frame.cx) * frame.ux + (tip.y - frame.cy) * frame.uy + (tip.z - frame.cz) * frame.uz
      : (tip.x - frame.cx) * frame.vx + (tip.y - frame.cy) * frame.vy + (tip.z - frame.cz) * frame.vz;
    tips.push({ knot: tip, key });
  }
  tips.sort((left, right) => left.key - right.key);
  let links = 0;
  for (let index = 0; index < tips.length - 1 && links < 4; index += 1) {
    const a = tips[index];
    const b = tips[index + 1];
    const gap = Math.abs(b.key - a.key);
    if (gap < 5 || gap > 20) continue;
    const from = a.key;
    const to = b.key;
    const offset = long
      ? (a.knot.x - frame.cx) * frame.vx + (a.knot.y - frame.cy) * frame.vy + (a.knot.z - frame.cz) * frame.vz
      : (a.knot.x - frame.cx) * frame.ux + (a.knot.y - frame.cy) * frame.uy + (a.knot.z - frame.cz) * frame.uz;
    const link = smoothSpan(frame, from, to, offset, 0, long);
    if (link.length < 3) continue;
    link[0] = { ...a.knot };
    link[link.length - 1] = { ...b.knot };
    curves.push({ gauge: 0.4, knots: link });
    links += 1;
  }
}

function joinParallelMains(
  curves: { gauge: number; knots: Knot[] }[],
  primaryIndex: number,
  secondaryIndex: number,
  frame: PocketFrame,
  long: boolean,
) {
  const primary = curves[primaryIndex];
  const secondary = curves[secondaryIndex];
  for (const t of [0.35, 0.65]) {
    const a = primary.knots[Math.min(primary.knots.length - 1, Math.round(t * (primary.knots.length - 1)))];
    const b = secondary.knots[Math.min(secondary.knots.length - 1, Math.round(t * (secondary.knots.length - 1)))];
    const from = long
      ? (a.x - frame.cx) * frame.vx + (a.y - frame.cy) * frame.vy + (a.z - frame.cz) * frame.vz
      : (a.x - frame.cx) * frame.ux + (a.y - frame.cy) * frame.uy + (a.z - frame.cz) * frame.uz;
    const to = long
      ? (b.x - frame.cx) * frame.vx + (b.y - frame.cy) * frame.vy + (b.z - frame.cz) * frame.vz
      : (b.x - frame.cx) * frame.ux + (b.y - frame.cy) * frame.uy + (b.z - frame.cz) * frame.uz;
    const offset = long
      ? (a.x - frame.cx) * frame.ux + (a.y - frame.cy) * frame.uy + (a.z - frame.cz) * frame.uz
      : (a.x - frame.cx) * frame.vx + (a.y - frame.cy) * frame.vy + (a.z - frame.cz) * frame.vz;
    const link = smoothSpan(frame, from, to, offset, 0, !long);
    if (link.length < 3) continue;
    link[0] = { ...a };
    link[link.length - 1] = { ...b };
    curves.push({ gauge: 0.55, knots: link });
  }
}

function smoothSpan(frame: PocketFrame, from: number, to: number, offset: number, bow: number, alongU: boolean) {
  const length = Math.abs(to - from);
  const steps = Math.max(5, Math.round(length / 1.55));
  const knots: Knot[] = [];
  let started = false;
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const head = from + (to - from) * t;
    const side = offset + bow * Math.sin(t * Math.PI);
    const u = alongU ? head : side;
    const v = alongU ? side : head;
    const knot = liftFrame(frame, u, v);
    if (!knot) {
      if (started) break;
      continue;
    }
    started = true;
    knots.push(knot);
  }
  return knots;
}

type PocketFrame = {
  cx: number;
  cy: number;
  cz: number;
  ux: number;
  uy: number;
  uz: number;
  vx: number;
  vy: number;
  vz: number;
  nx: number;
  ny: number;
  nz: number;
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  grid: Map<string, number[]>;
  sheet: Sheet;
};

function pocketFrame(sheet: Sheet): PocketFrame | null {
  const inside: number[] = [];
  for (let index = 0; index < sheet.px.length; index += 1) if ((sheet.cover[index] ?? 0) > 0.82) inside.push(index);
  if (inside.length < 12) return null;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (const index of inside) {
    cx += sheet.px[index];
    cy += sheet.py[index];
    cz += sheet.pz[index];
    nx += sheet.nx[index];
    ny += sheet.ny[index];
    nz += sheet.nz[index];
  }
  cx /= inside.length;
  cy /= inside.length;
  cz /= inside.length;
  const normal = Math.hypot(nx, ny, nz) || 1;
  nx /= normal;
  ny /= normal;
  nz /= normal;
  let xx = 0;
  let xy = 0;
  let xz = 0;
  let yy = 0;
  let yz = 0;
  let zz = 0;
  for (const index of inside) {
    const x = sheet.px[index] - cx;
    const y = sheet.py[index] - cy;
    const z = sheet.pz[index] - cz;
    xx += x * x;
    xy += x * y;
    xz += x * z;
    yy += y * y;
    yz += y * z;
    zz += z * z;
  }
  let ux = 1;
  let uy = 0.2;
  let uz = 0.1;
  for (let step = 0; step < 14; step += 1) {
    const x = xx * ux + xy * uy + xz * uz;
    const y = xy * ux + yy * uy + yz * uz;
    const z = xz * ux + yz * uy + zz * uz;
    const length = Math.hypot(x, y, z) || 1;
    ux = x / length;
    uy = y / length;
    uz = z / length;
  }
  const drop = ux * nx + uy * ny + uz * nz;
  ux -= nx * drop;
  uy -= ny * drop;
  uz -= nz * drop;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  let vx = ny * uz - nz * uy;
  let vy = nz * ux - nx * uz;
  let vz = nx * uy - ny * ux;
  const vl = Math.hypot(vx, vy, vz) || 1;
  vx /= vl;
  vy /= vl;
  vz /= vl;
  const grid = new Map<string, number[]>();
  const cell = 3;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let index = 0; index < sheet.px.length; index += 1) {
    const x = sheet.px[index] - cx;
    const y = sheet.py[index] - cy;
    const z = sheet.pz[index] - cz;
    const u = x * ux + y * uy + z * uz;
    const v = x * vx + y * vy + z * vz;
    if ((sheet.cover[index] ?? 0) > 0.82) {
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const key = `${Math.floor(u / cell)},${Math.floor(v / cell)}`;
    let list = grid.get(key);
    if (!list) {
      list = [];
      grid.set(key, list);
    }
    list.push(index);
  }
  return { cx, cy, cz, ux, uy, uz, vx, vy, vz, nx, ny, nz, minU, maxU, minV, maxV, grid, sheet };
}

function liftFrame(frame: PocketFrame, u: number, v: number): Knot | null {
  const cell = 3;
  const gx = Math.floor(u / cell);
  const gy = Math.floor(v / cell);
  let best = -1;
  let bestDistance = 7.5 * 7.5;
  for (let ix = gx - 1; ix <= gx + 1; ix += 1) {
    for (let iy = gy - 1; iy <= gy + 1; iy += 1) {
      const list = frame.grid.get(`${ix},${iy}`);
      if (!list) continue;
      for (const index of list) {
        const x = frame.sheet.px[index] - frame.cx;
        const y = frame.sheet.py[index] - frame.cy;
        const z = frame.sheet.pz[index] - frame.cz;
        const du = x * frame.ux + y * frame.uy + z * frame.uz - u;
        const dv = x * frame.vx + y * frame.vy + z * frame.vz - v;
        const distance = du * du + dv * dv;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = index;
        }
      }
    }
  }
  if (best < 0 || (frame.sheet.cover[best] ?? 0) < 0.55) return null;
  const px = frame.cx + frame.ux * u + frame.vx * v;
  const py = frame.cy + frame.uy * u + frame.vy * v;
  const pz = frame.cz + frame.uz * u + frame.vz * v;
  const nx = frame.sheet.nx[best];
  const ny = frame.sheet.ny[best];
  const nz = frame.sheet.nz[best];
  const drop = (px - frame.sheet.px[best]) * nx + (py - frame.sheet.py[best]) * ny + (pz - frame.sheet.pz[best]) * nz;
  return { x: px - nx * drop, y: py - ny * drop, z: pz - nz * drop, nx, ny, nz };
}

function veinProfile(gauge: number, t: number) {
  return stripProfile(gauge, t);
}

function frameRing(envelope: PorousEnvelope, ids: number[], triRefs: TriRefs) {
  const allow = new Set(ids);
  const extra = new Set<number>();
  const seen = new Set<number>();
  for (const id of ids) {
    for (let slot = triRefs.offsets[id]; slot < triRefs.offsets[id + 1]; slot += 1) {
      const tri = triRefs.refs[slot];
      if (seen.has(tri)) continue;
      seen.add(tri);
      const triIds = [envelope.indices[tri * 3], envelope.indices[tri * 3 + 1], envelope.indices[tri * 3 + 2]];
      const inside = triIds.filter((vertex) => allow.has(vertex)).length;
      if (inside === 0 || inside === 3) continue;
      for (const vertex of triIds) {
        if (allow.has(vertex)) continue;
        if ((envelope.rim[vertex] ?? 0) > 0) continue;
        if ((envelope.pore[vertex] ?? 1) > POCKET_PORE) continue;
        extra.add(vertex);
      }
    }
  }
  return [...extra];
}

function sheetFromRefs(envelope: PorousEnvelope, ids: number[], extra: number[], triRefs: TriRefs) {
  const pocket = new Set(ids);
  const accept = new Set(ids);
  for (const id of extra) accept.add(id);
  const map = new Map<number, number>();
  const sheet: Sheet = { px: [], py: [], pz: [], nx: [], ny: [], nz: [], tris: [], cover: [] };
  const add = (id: number) => {
    const found = map.get(id);
    if (found != null) return found;
    const at = sheet.px.length;
    map.set(id, at);
    sheet.px.push(envelope.positions[id * 3]);
    sheet.py.push(envelope.positions[id * 3 + 1]);
    sheet.pz.push(envelope.positions[id * 3 + 2]);
    let nx = envelope.normals[id * 3] || 0;
    let ny = envelope.normals[id * 3 + 1] || 0;
    let nz = envelope.normals[id * 3 + 2] || 1;
    const span = Math.hypot(nx, ny, nz) || 1;
    sheet.nx.push(nx / span);
    sheet.ny.push(ny / span);
    sheet.nz.push(nz / span);
    sheet.cover.push(pocket.has(id) ? 1 : 0);
    return at;
  };
  const seen = new Set<number>();
  for (const id of accept) {
    for (let slot = triRefs.offsets[id]; slot < triRefs.offsets[id + 1]; slot += 1) {
      const tri = triRefs.refs[slot];
      if (seen.has(tri)) continue;
      seen.add(tri);
      const triIds = [envelope.indices[tri * 3], envelope.indices[tri * 3 + 1], envelope.indices[tri * 3 + 2]];
      if (!triIds.every((vertex) => accept.has(vertex))) continue;
      if (!triIds.some((vertex) => pocket.has(vertex))) continue;
      sheet.tris.push(add(triIds[0]), add(triIds[1]), add(triIds[2]));
    }
  }
  return sheet;
}

function paintDistance(sheet: Sheet, spans: VeinSpan[]) {
  const cell = 5;
  const buckets = new Map<string, number[]>();
  const add = (key: string, index: number) => {
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(index);
  };
  spans.forEach((span, index) => {
    const reach = Math.max(span.radiusA, span.radiusB);
    const pad = Math.max(1, Math.ceil(reach / cell));
    const minX = Math.floor(Math.min(span.ax, span.bx) / cell) - pad;
    const maxX = Math.floor(Math.max(span.ax, span.bx) / cell) + pad;
    const minY = Math.floor(Math.min(span.ay, span.by) / cell) - pad;
    const maxY = Math.floor(Math.max(span.ay, span.by) / cell) + pad;
    const minZ = Math.floor(Math.min(span.az, span.bz) / cell) - pad;
    const maxZ = Math.floor(Math.max(span.az, span.bz) / cell) + pad;
    for (let ix = minX; ix <= maxX; ix += 1) {
      for (let iy = minY; iy <= maxY; iy += 1) {
        for (let iz = minZ; iz <= maxZ; iz += 1) add(`${ix},${iy},${iz}`, index);
      }
    }
  });
  const field = new Float32Array(sheet.px.length);
  for (let index = 0; index < sheet.px.length; index += 1) {
    const near = buckets.get(`${Math.floor(sheet.px[index] / cell)},${Math.floor(sheet.py[index] / cell)},${Math.floor(sheet.pz[index] / cell)}`);
    if (!near) continue;
    let best = 0;
    let second = 0;
    for (const spanIndex of near) {
      const height = spanHeight(sheet, index, spans[spanIndex]);
      if (height >= best) {
        second = best;
        best = height;
      } else if (height > second) second = height;
    }
    field[index] = smoothMax(best, second, 0.11);
  }
  return field;
}

function spanHeight(sheet: Sheet, index: number, span: VeinSpan) {
  const abx = span.bx - span.ax;
  const aby = span.by - span.ay;
  const abz = span.bz - span.az;
  const length = abx * abx + aby * aby + abz * abz;
  const x = sheet.px[index];
  const y = sheet.py[index];
  const z = sheet.pz[index];
  let t = 0;
  if (length > 1e-8) t = clamp(((x - span.ax) * abx + (y - span.ay) * aby + (z - span.az) * abz) / length, 0, 1);
  const cx = span.ax + abx * t;
  const cy = span.ay + aby * t;
  const cz = span.az + abz * t;
  let nx = span.anx + (span.bnx - span.anx) * t;
  let ny = span.any + (span.bny - span.any) * t;
  let nz = span.anz + (span.bnz - span.anz) * t;
  const spanLength = Math.hypot(nx, ny, nz) || 1;
  nx /= spanLength;
  ny /= spanLength;
  nz /= spanLength;
  if (sheet.nx[index] * nx + sheet.ny[index] * ny + sheet.nz[index] * nz < -0.65) return 0;
  const dx = x - cx;
  const dy = y - cy;
  const dz = z - cz;
  const drop = dx * nx + dy * ny + dz * nz;
  const tangent = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - drop * drop));
  const radius = span.radiusA + (span.radiusB - span.radiusA) * t;
  const reach = 1 - tangent / radius;
  if (reach <= 0) return 0;
  const rise = span.riseA + (span.riseB - span.riseA) * t;
  // Soft circular pipe section instead of a sharp ridge.
  const round = Math.sqrt(Math.max(0, reach));
  const body = round * round * (3 - 2 * round);
  return body * rise;
}

function emitSheet(sheet: Sheet, field: Float32Array, threshold: number, color: [number, number, number], out: MeshOut) {
  const local: number[] = [];
  const pointAt = new Map<string, number>();
  const triangles: number[] = [];
  const faceNormal: number[] = [];
  const place = (key: string, x: number, y: number, z: number) => {
    const found = pointAt.get(key);
    if (found != null) return found;
    const at = local.length / 3;
    local.push(x, y, z);
    pointAt.set(key, at);
    return at;
  };
  const point = (index: number) => {
    const lift = field[index];
    return {
      key: `s${index}`,
      x: sheet.px[index] + sheet.nx[index] * lift,
      y: sheet.py[index] + sheet.ny[index] * lift,
      z: sheet.pz[index] + sheet.nz[index] * lift,
      nx: sheet.nx[index],
      ny: sheet.ny[index],
      nz: sheet.nz[index],
    };
  };
  const addFace = (poly: RaisedPoint[], nx: number, ny: number, nz: number) => {
    if (poly.length < 3) return;
    const idsAt = poly.map((item) => place(item.key, item.x, item.y, item.z));
    for (let slot = 1; slot < idsAt.length - 1; slot += 1) {
      triangles.push(idsAt[0], idsAt[slot], idsAt[slot + 1]);
      faceNormal.push(nx, ny, nz);
    }
  };
  for (let index = 0; index + 2 < sheet.tris.length; index += 3) {
    const ids = [sheet.tris[index], sheet.tris[index + 1], sheet.tris[index + 2]];
    const levels = ids.map((id) => field[id]);
    if (levels[0] < threshold && levels[1] < threshold && levels[2] < threshold) continue;
    const points = ids.map((id) => point(id));
    if (levels[0] >= threshold && levels[1] >= threshold && levels[2] >= threshold) {
      const direction = faceDirection(points[0], points[1], points[2], points);
      addFace(points, direction[0], direction[1], direction[2]);
      continue;
    }
    const poly: RaisedPoint[] = [];
    for (let slot = 0; slot < 3; slot += 1) {
      const next = (slot + 1) % 3;
      if (levels[slot] >= threshold) poly.push(points[slot]);
      if ((levels[slot] >= threshold) === (levels[next] >= threshold)) continue;
      const span = levels[slot] - levels[next];
      const mix = Math.abs(span) < 1e-6 ? 0 : (levels[slot] - threshold) / span;
      const low = ids[slot] < ids[next] ? ids[slot] : ids[next];
      const high = ids[slot] < ids[next] ? ids[next] : ids[slot];
      const forward = ids[slot] < ids[next] ? mix : 1 - mix;
      poly.push({
        key: `c${low}:${high}@${forward.toFixed(3)}`,
        x: points[slot].x + (points[next].x - points[slot].x) * mix,
        y: points[slot].y + (points[next].y - points[slot].y) * mix,
        z: points[slot].z + (points[next].z - points[slot].z) * mix,
      });
    }
    if (poly.length < 3) continue;
    const direction = faceDirection(poly[0], poly[1], poly[2], points);
    addFace(poly, direction[0], direction[1], direction[2]);
  }
  const accumulated = new Float64Array(local.length);
  dropSpecks(local, triangles, faceNormal);
  for (let index = 0; index + 2 < triangles.length; index += 3) {
    const nx = faceNormal[index];
    const ny = faceNormal[index + 1];
    const nz = faceNormal[index + 2];
    for (const vertex of [triangles[index], triangles[index + 1], triangles[index + 2]]) {
      accumulated[vertex * 3] += nx;
      accumulated[vertex * 3 + 1] += ny;
      accumulated[vertex * 3 + 2] += nz;
    }
  }
  const base = out.pos.length / 3;
  for (let index = 0; index < local.length; index += 3) {
    let nx = accumulated[index];
    let ny = accumulated[index + 1];
    let nz = accumulated[index + 2];
    const span = Math.hypot(nx, ny, nz) || 1;
    pushVertex(out, local[index], local[index + 1], local[index + 2], nx / span, ny / span, nz / span, 0, color);
  }
  for (const index of triangles) out.idx.push(base + index);
}

function dropSpecks(local: number[], triangles: number[], faceNormal: number[]) {
  const count = local.length / 3;
  const parent = new Int32Array(count);
  for (let index = 0; index < count; index += 1) parent[index] = index;
  const find = (vertex: number) => {
    let at = vertex;
    while (parent[at] !== at) {
      parent[at] = parent[parent[at]];
      at = parent[at];
    }
    return at;
  };
  const unite = (left: number, right: number) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent[b] = a;
  };
  for (let index = 0; index + 2 < triangles.length; index += 3) {
    unite(triangles[index], triangles[index + 1]);
    unite(triangles[index], triangles[index + 2]);
  }
  const area = new Map<number, number>();
  for (let index = 0; index + 2 < triangles.length; index += 3) {
    const a = triangles[index] * 3;
    const b = triangles[index + 1] * 3;
    const c = triangles[index + 2] * 3;
    const abx = local[b] - local[a];
    const aby = local[b + 1] - local[a + 1];
    const abz = local[b + 2] - local[a + 2];
    const acx = local[c] - local[a];
    const acy = local[c + 1] - local[a + 1];
    const acz = local[c + 2] - local[a + 2];
    const cross = Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) * 0.5;
    const root = find(triangles[index]);
    area.set(root, (area.get(root) ?? 0) + cross);
  }
  let write = 0;
  for (let index = 0; index + 2 < triangles.length; index += 3) {
    if ((area.get(find(triangles[index])) ?? 0) < 2.2) continue;
    triangles[write] = triangles[index];
    triangles[write + 1] = triangles[index + 1];
    triangles[write + 2] = triangles[index + 2];
    faceNormal[write] = faceNormal[index];
    faceNormal[write + 1] = faceNormal[index + 1];
    faceNormal[write + 2] = faceNormal[index + 2];
    write += 3;
  }
  triangles.length = write;
  faceNormal.length = write;
}

function paintVeins(envelope: PorousEnvelope, ids: number[], samples: VeinSample[]) {
  const cell = 4;
  const buckets = new Map<string, VeinSample[]>();
  const add = (key: string, sample: VeinSample) => {
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(sample);
  };
  for (const sample of samples) {
    const reach = Math.max(1, Math.ceil(sample.radius / cell));
    const cx = Math.floor(sample.x / cell);
    const cy = Math.floor(sample.y / cell);
    const cz = Math.floor(sample.z / cell);
    for (let ix = -reach; ix <= reach; ix += 1) {
      for (let iy = -reach; iy <= reach; iy += 1) {
        for (let iz = -reach; iz <= reach; iz += 1) add(`${cx + ix},${cy + iy},${cz + iz}`, sample);
      }
    }
  }
  const height = new Map<number, number>();
  const positions = envelope.positions;
  const normals = envelope.normals;
  for (const id of ids) {
    const x = positions[id * 3];
    const y = positions[id * 3 + 1];
    const z = positions[id * 3 + 2];
    const nx = normals[id * 3] || 0;
    const ny = normals[id * 3 + 1] || 0;
    const nz = normals[id * 3 + 2] || 1;
    const near = buckets.get(`${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`);
    let raised = 0;
    if (near) {
      for (const sample of near) {
        const facing = nx * sample.nx + ny * sample.ny + nz * sample.nz;
        if (facing < 0.25) continue;
        const dx = x - sample.x;
        const dy = y - sample.y;
        const dz = z - sample.z;
        const drop = dx * sample.nx + dy * sample.ny + dz * sample.nz;
        if (Math.abs(drop) > 1.35) continue;
        const tangent = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - drop * drop));
        const reach = 1 - tangent / sample.radius;
        if (reach <= 0) continue;
        const shaped = reach * reach * (3 - 2 * reach);
        raised = smoothMax(raised, shaped * sample.rise, 0.09);
      }
    }
    height.set(id, raised);
  }
  return height;
}

function relaxHeight(ids: number[], adjacent: Map<number, number[]>, height: Map<number, number>) {
  const next = new Map<number, number>();
  for (const id of ids) {
    let sum = 0;
    let count = 0;
    for (const other of adjacent.get(id) ?? []) {
      const value = height.get(other);
      if (value == null) continue;
      sum += value;
      count += 1;
    }
    const self = height.get(id) ?? 0;
    next.set(id, count > 0 ? self * 0.8 + (sum / count) * 0.2 : self);
  }
  return next;
}

function emitRaised(
  envelope: PorousEnvelope,
  ids: number[],
  height: Map<number, number>,
  triRefs: TriRefs,
  out: MeshOut,
  color: [number, number, number],
  threshold: number,
  weldAll: boolean,
) {
  const allow = new Set(ids);
  const seen = new Set<number>();
  const positions = envelope.positions;
  const normals = envelope.normals;
  const local: number[] = [];
  const pointAt = new Map<string, number>();
  const place = (key: string, x: number, y: number, z: number) => {
    const found = pointAt.get(key);
    if (found != null) return found;
    const at = local.length / 3;
    local.push(x, y, z);
    pointAt.set(key, at);
    return at;
  };
  const raisedPoint = (id: number) => {
    const lift = height.get(id) ?? 0;
    let nx = normals[id * 3] || 0;
    let ny = normals[id * 3 + 1] || 0;
    let nz = normals[id * 3 + 2] || 1;
    const span = Math.hypot(nx, ny, nz) || 1;
    nx /= span;
    ny /= span;
    nz /= span;
    return {
      key: `v${id}`,
      x: positions[id * 3] + nx * lift,
      y: positions[id * 3 + 1] + ny * lift,
      z: positions[id * 3 + 2] + nz * lift,
      nx,
      ny,
      nz,
    };
  };
  const triangles: number[] = [];
  const faceNormal: number[] = [];
  const addFace = (poly: RaisedPoint[], nx: number, ny: number, nz: number) => {
    if (poly.length < 3) return;
    const idsAt = poly.map((point) => place(point.key, point.x, point.y, point.z));
    const base = idsAt[0];
    for (let slot = 1; slot < idsAt.length - 1; slot += 1) {
      triangles.push(base, idsAt[slot], idsAt[slot + 1]);
      faceNormal.push(nx, ny, nz);
    }
  };
  for (const id of ids) {
    for (let slot = triRefs.offsets[id]; slot < triRefs.offsets[id + 1]; slot += 1) {
      const tri = triRefs.refs[slot];
      if (seen.has(tri)) continue;
      seen.add(tri);
      const base = tri * 3;
      const triIds = [envelope.indices[base], envelope.indices[base + 1], envelope.indices[base + 2]];
      const inside = triIds.map((vertex) => allow.has(vertex));
      const count = (inside[0] ? 1 : 0) + (inside[1] ? 1 : 0) + (inside[2] ? 1 : 0);
      if (count === 0) continue;
      if (count < 3) {
        const outsideOk = triIds.every((vertex, index) => inside[index] || ((envelope.rim[vertex] ?? 0) <= 0 && (envelope.pore[vertex] ?? 0) <= POCKET_PORE));
        if (!outsideOk) continue;
        const reached = triIds.some((vertex, index) => inside[index] && (height.get(vertex) ?? 0) >= (weldAll ? threshold : Math.max(threshold, 0.03)));
        if (!reached) continue;
        const poly = triIds.map((vertex) => {
          const point = raisedPoint(vertex);
          return { key: point.key, x: point.x, y: point.y, z: point.z };
        });
        const direction = faceDirection(poly[0], poly[1], poly[2], triIds.map((vertex) => raisedPoint(vertex)));
        addFace(poly, direction[0], direction[1], direction[2]);
        continue;
      }
      const points = triIds.map((vertex) => raisedPoint(vertex));
      const levels = triIds.map((vertex) => height.get(vertex) ?? 0);
      if (levels[0] >= threshold && levels[1] >= threshold && levels[2] >= threshold) {
        const direction = faceDirection(points[0], points[1], points[2], points);
        addFace(points, direction[0], direction[1], direction[2]);
        continue;
      }
      if (levels[0] < threshold && levels[1] < threshold && levels[2] < threshold) continue;
      const poly: RaisedPoint[] = [];
      for (let slotIndex = 0; slotIndex < 3; slotIndex += 1) {
        const next = (slotIndex + 1) % 3;
        const from = points[slotIndex];
        const to = points[next];
        if (levels[slotIndex] >= threshold) poly.push(from);
        if ((levels[slotIndex] >= threshold) === (levels[next] >= threshold)) continue;
        const span = levels[slotIndex] - levels[next];
        const mix = Math.abs(span) < 1e-6 ? 0 : (levels[slotIndex] - threshold) / span;
        const low = triIds[slotIndex] < triIds[next] ? triIds[slotIndex] : triIds[next];
        const high = triIds[slotIndex] < triIds[next] ? triIds[next] : triIds[slotIndex];
        const forward = triIds[slotIndex] < triIds[next] ? mix : 1 - mix;
        poly.push({
          key: `e${low}:${high}@${forward.toFixed(3)}`,
          x: from.x + (to.x - from.x) * mix,
          y: from.y + (to.y - from.y) * mix,
          z: from.z + (to.z - from.z) * mix,
        });
      }
      if (poly.length < 3) continue;
      const direction = faceDirection(poly[0], poly[1], poly[2], points);
      addFace(poly, direction[0], direction[1], direction[2]);
    }
  }
  const accumulated = new Float64Array(local.length);
  for (let index = 0; index + 2 < triangles.length; index += 3) {
    const a = triangles[index];
    const b = triangles[index + 1];
    const c = triangles[index + 2];
    const nx = faceNormal[index];
    const ny = faceNormal[index + 1];
    const nz = faceNormal[index + 2];
    accumulated[a * 3] += nx;
    accumulated[a * 3 + 1] += ny;
    accumulated[a * 3 + 2] += nz;
    accumulated[b * 3] += nx;
    accumulated[b * 3 + 1] += ny;
    accumulated[b * 3 + 2] += nz;
    accumulated[c * 3] += nx;
    accumulated[c * 3 + 1] += ny;
    accumulated[c * 3 + 2] += nz;
  }
  const base = out.pos.length / 3;
  for (let index = 0; index < local.length; index += 3) {
    let nx = accumulated[index];
    let ny = accumulated[index + 1];
    let nz = accumulated[index + 2];
    const span = Math.hypot(nx, ny, nz);
    if (span < 1e-8) {
      nx = 0;
      ny = 1;
      nz = 0;
    } else {
      nx /= span;
      ny /= span;
      nz /= span;
    }
    pushVertex(out, local[index], local[index + 1], local[index + 2], nx, ny, nz, 0, color);
  }
  for (const index of triangles) out.idx.push(base + index);
}

function faceDirection(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
  c: { x: number; y: number; z: number },
  guide: { nx: number; ny: number; nz: number }[],
) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const acx = c.x - a.x;
  const acy = c.y - a.y;
  const acz = c.z - a.z;
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  let gx = 0;
  let gy = 0;
  let gz = 0;
  for (const point of guide) {
    gx += point.nx;
    gy += point.ny;
    gz += point.nz;
  }
  if (nx * gx + ny * gy + nz * gz < 0) {
    nx *= -1;
    ny *= -1;
    nz *= -1;
  }
  const span = Math.hypot(nx, ny, nz) || 1;
  return [nx / span, ny / span, nz / span];
}

function smoothMax(left: number, right: number, blend: number) {
  if (blend <= 1e-5) return Math.max(left, right);
  const mix = clamp(0.5 + 0.5 * (right - left) / blend, 0, 1);
  return left * (1 - mix) + right * mix + blend * mix * (1 - mix);
}

function sheetFrom(envelope: PorousEnvelope, ids: number[]) {
  const allow = new Set(ids);
  const map = new Map<number, number>();
  const sheet: Sheet = { px: [], py: [], pz: [], nx: [], ny: [], nz: [], tris: [], cover: [] };
  const add = (id: number) => {
    const found = map.get(id);
    if (found != null) return found;
    const at = sheet.px.length;
    map.set(id, at);
    sheet.px.push(envelope.positions[id * 3]);
    sheet.py.push(envelope.positions[id * 3 + 1]);
    sheet.pz.push(envelope.positions[id * 3 + 2]);
    const nx = envelope.normals[id * 3] || 0;
    const ny = envelope.normals[id * 3 + 1] || 0;
    const nz = envelope.normals[id * 3 + 2] || 1;
    const length = Math.hypot(nx, ny, nz) || 1;
    sheet.nx.push(nx / length);
    sheet.ny.push(ny / length);
    sheet.nz.push(nz / length);
    sheet.cover.push(1);
    return at;
  };
  const seen = new Set<string>();
  const indices = envelope.indices;
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    if (!allow.has(a) || !allow.has(b) || !allow.has(c)) continue;
    const key = [a, b, c].sort((left, right) => left - right).join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    sheet.tris.push(add(a), add(b), add(c));
  }
  return sheet;
}

function refineBand(sheet: Sheet, field: Float32Array, maxEdge: number) {
  const next: Sheet = {
    px: sheet.px.slice(),
    py: sheet.py.slice(),
    pz: sheet.pz.slice(),
    nx: sheet.nx.slice(),
    ny: sheet.ny.slice(),
    nz: sheet.nz.slice(),
    tris: [],
    cover: sheet.cover.slice(),
  };
  const mid = new Map<string, number>();
  const point = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const found = mid.get(key);
    if (found != null) return found;
    const at = next.px.length;
    next.px.push((sheet.px[a] + sheet.px[b]) / 2);
    next.py.push((sheet.py[a] + sheet.py[b]) / 2);
    next.pz.push((sheet.pz[a] + sheet.pz[b]) / 2);
    let nx = sheet.nx[a] + sheet.nx[b];
    let ny = sheet.ny[a] + sheet.ny[b];
    let nz = sheet.nz[a] + sheet.nz[b];
    const length = Math.hypot(nx, ny, nz) || 1;
    next.nx.push(nx / length);
    next.ny.push(ny / length);
    next.nz.push(nz / length);
    next.cover.push(((sheet.cover[a] ?? 1) + (sheet.cover[b] ?? 1)) * 0.5);
    mid.set(key, at);
    return at;
  };
  const edge = (a: number, b: number) => Math.hypot(sheet.px[a] - sheet.px[b], sheet.py[a] - sheet.py[b], sheet.pz[a] - sheet.pz[b]);
  let split = 0;
  for (let index = 0; index + 2 < sheet.tris.length; index += 3) {
    const a = sheet.tris[index];
    const b = sheet.tris[index + 1];
    const c = sheet.tris[index + 2];
    const live = field[a] > 0.004 || field[b] > 0.004 || field[c] > 0.004;
    if (live && Math.max(edge(a, b), edge(b, c), edge(c, a)) > maxEdge) {
      const ab = point(a, b);
      const bc = point(b, c);
      const ca = point(c, a);
      next.tris.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
      split += 1;
    } else next.tris.push(a, b, c);
  }
  return split > 0 ? next : sheet;
}

function subdivide(sheet: Sheet) {
  const next: Sheet = {
    px: sheet.px.slice(),
    py: sheet.py.slice(),
    pz: sheet.pz.slice(),
    nx: sheet.nx.slice(),
    ny: sheet.ny.slice(),
    nz: sheet.nz.slice(),
    tris: [],
    cover: sheet.cover.slice(),
  };
  const mid = new Map<string, number>();
  const point = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const found = mid.get(key);
    if (found != null) return found;
    const at = next.px.length;
    next.px.push((sheet.px[a] + sheet.px[b]) / 2);
    next.py.push((sheet.py[a] + sheet.py[b]) / 2);
    next.pz.push((sheet.pz[a] + sheet.pz[b]) / 2);
    let nx = sheet.nx[a] + sheet.nx[b];
    let ny = sheet.ny[a] + sheet.ny[b];
    let nz = sheet.nz[a] + sheet.nz[b];
    const length = Math.hypot(nx, ny, nz) || 1;
    next.nx.push(nx / length);
    next.ny.push(ny / length);
    next.nz.push(nz / length);
    next.cover.push((sheet.cover[a] + sheet.cover[b]) * 0.5);
    mid.set(key, at);
    return at;
  };
  for (let index = 0; index + 2 < sheet.tris.length; index += 3) {
    const a = sheet.tris[index];
    const b = sheet.tris[index + 1];
    const c = sheet.tris[index + 2];
    const ab = point(a, b);
    const bc = point(b, c);
    const ca = point(c, a);
    next.tris.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
  }
  return next;
}

function growMembers(
  envelope: PorousEnvelope,
  ids: number[],
  boundary: Set<number>,
  adjacent: Map<number, number[]>,
  hop: Map<number, number>,
  cover: number,
) {
  const allow = new Set(ids);
  const source = boundary.size > 0 ? [...boundary] : ids;
  const count = Math.max(4, Math.min(7, Math.round(source.length / (cover > 0.65 ? 36 : 52))));
  const seeds = spaced(envelope.positions, source, count);
  const members: Member[] = [];
  for (const seed of seeds) {
    const path = trace(seed, adjacent, hop, allow, boundary, false, 72);
    if (path.length < 6) continue;
    members.push({ ids: path, gauge: 1 });
    const spurAt = path[Math.floor(path.length * 0.48)];
    const spur = trace(spurAt, adjacent, hop, allow, boundary, true, 24);
    if (spur.length > 6) members.push({ ids: spur, gauge: 0.62 });
    if (path.length > 22) {
      const later = path[Math.floor(path.length * 0.7)];
      const fine = trace(later, adjacent, hop, allow, boundary, true, 14);
      if (fine.length > 6) members.push({ ids: fine, gauge: 0.4 });
    }
  }
  let links = 0;
  const linkCap = cover > 0.45 ? 6 : 4;
  for (let index = 0; index < members.length && links < linkCap; index += 1) {
    if (members[index].gauge < 0.9) continue;
    const path = members[index].ids;
    const at = path[Math.floor(path.length * 0.55)];
    let goal = -1;
    let best = 30 * 30;
    for (let other = index + 1; other < members.length; other += 1) {
      if (members[other].gauge < 0.9) continue;
      const candidate = members[other].ids[Math.floor(members[other].ids.length * 0.5)];
      const distance = distance2(envelope.positions, at, candidate);
      if (distance < 5 * 5 || distance > best) continue;
      best = distance;
      goal = candidate;
    }
    if (goal < 0) continue;
    const link = walk(at, goal, adjacent, allow, boundary);
    if (!link || link.length < 4) continue;
    members.push({ ids: link, gauge: 0.62 });
    links += 1;
  }
  return members;
}

function fitMembers(
  envelope: PorousEnvelope,
  members: Member[],
  sheet: Sheet,
  cover: number,
  field: Float32Array,
  gauge: Float32Array,
) {
  const ratio = (scale: number) => {
    paintMembers(envelope, members, sheet, scale, cover, field, gauge);
    let kept = 0;
    let total = 0;
    for (let index = 0; index + 2 < sheet.tris.length; index += 3) {
      const a = sheet.tris[index];
      const b = sheet.tris[index + 1];
      const c = sheet.tris[index + 2];
      const area = sheetArea(sheet, a, b, c);
      total += area;
      if ((field[a] + field[b] + field[c]) / 3 >= 0.02) kept += area;
    }
    return total > 0 ? kept / total : 0;
  };
  let low = 0.2;
  let high = 2.6;
  if (ratio(high) < cover) return high;
  for (let step = 0; step < 4; step += 1) {
    const mid = (low + high) / 2;
    if (ratio(mid) < cover) low = mid;
    else high = mid;
  }
  return high;
}

function paintMembers(
  envelope: PorousEnvelope,
  members: Member[],
  sheet: Sheet,
  scale: number,
  cover: number,
  field: Float32Array,
  gauge: Float32Array,
) {
  const beads: Bead[] = [];
  for (const member of members) beads.push(...beadsOf(envelope, member, scale, cover));
  let maxRadius = 4;
  for (const bead of beads) if (bead.radius > maxRadius) maxRadius = bead.radius;
  const cell = Math.max(4, maxRadius);
  const buckets = new Map<string, Bead[]>();
  for (const bead of beads) {
    const key = `${Math.floor(bead.x / cell)}:${Math.floor(bead.y / cell)}:${Math.floor(bead.z / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(bead);
  }
  field.fill(0);
  gauge.fill(0);
  for (let vertex = 0; vertex < sheet.px.length; vertex += 1) {
    const x = sheet.px[vertex];
    const y = sheet.py[vertex];
    const z = sheet.pz[vertex];
    const gx = Math.floor(x / cell);
    const gy = Math.floor(y / cell);
    const gz = Math.floor(z / cell);
    let best = 0;
    let won = 0;
    for (let ix = gx - 1; ix <= gx + 1; ix += 1) {
      for (let iy = gy - 1; iy <= gy + 1; iy += 1) {
        for (let iz = gz - 1; iz <= gz + 1; iz += 1) {
          const list = buckets.get(`${ix}:${iy}:${iz}`);
          if (!list) continue;
          for (let index = 0; index < list.length; index += 1) {
            const bead = list[index];
            if (bead.radius <= 0.05) continue;
            const distance = Math.hypot(bead.x - x, bead.y - y, bead.z - z);
            const ridge = 1 - distance / bead.radius;
            if (ridge > best) {
              best = ridge;
              won = bead.gauge;
            }
          }
        }
      }
    }
    field[vertex] = best;
    gauge[vertex] = won;
  }
  blurSheet(sheet, field, gauge);
}

function beadsOf(envelope: PorousEnvelope, member: Member, scale: number, cover: number) {
  const beads: Bead[] = [];
  const last = member.ids.length - 1;
  const stride = 2;
  for (let index = 0; index <= last; index += stride) {
    beads.push(beadAt(envelope, member, index, last, scale, cover));
  }
  if (last % stride !== 0) beads.push(beadAt(envelope, member, last, last, scale, cover));
  return beads;
}

function beadAt(envelope: PorousEnvelope, member: Member, index: number, last: number, scale: number, cover: number): Bead {
  const id = member.ids[index];
  const t = last <= 0 ? 0 : index / last;
  const base = (1.7 + cover * 2.6) * scale;
  const width = member.gauge > 0.85 ? 1 : member.gauge > 0.5 ? 0.58 : 0.36;
  let profile = 1;
  if (member.gauge < 0.5) {
    const tip = smooth(0.05, 0.75, t);
    profile = 1.25 * (1 - tip) + 0.42 * tip;
  } else {
    const end = Math.min(t, 1 - t);
    const fuse = 1 - smooth(0, 0.14, end);
    profile = 0.78 + fuse * 0.85;
  }
  return {
    x: envelope.positions[id * 3],
    y: envelope.positions[id * 3 + 1],
    z: envelope.positions[id * 3 + 2],
    radius: base * width * profile,
    gauge: member.gauge,
  };
}

function blurSheet(sheet: Sheet, field: Float32Array, gauge: Float32Array) {
  const rings: number[][] = Array.from({ length: field.length }, () => []);
  for (let index = 0; index + 2 < sheet.tris.length; index += 3) {
    const tri = [sheet.tris[index], sheet.tris[index + 1], sheet.tris[index + 2]];
    for (let slot = 0; slot < 3; slot += 1) {
      const ring = rings[tri[slot]];
      const left = tri[(slot + 1) % 3];
      const right = tri[(slot + 2) % 3];
      if (!ring.includes(left)) ring.push(left);
      if (!ring.includes(right)) ring.push(right);
    }
  }
  const next = new Float32Array(field.length);
  const thick = new Float32Array(gauge.length);
  for (let vertex = 0; vertex < field.length; vertex += 1) {
    let sum = field[vertex] * 2;
    let weight = 2;
    let won = gauge[vertex];
    for (const neighbor of rings[vertex]) {
      sum += field[neighbor];
      weight += 1;
      if (field[neighbor] > 0.2) won = Math.max(won, gauge[neighbor]);
    }
    next[vertex] = sum / weight;
    thick[vertex] = won;
  }
  field.set(next);
  gauge.set(thick);
}

function extractShell(sheet: Sheet, field: Float32Array, gauge: Float32Array, threshold: number, color: [number, number, number], out: MeshOut) {
  const placed = new Map<string, { crown: number; belly: number }>();
  const edges = new Map<string, { a: number; b: number; c: number; d: number; n: number }>();
  const place = (edgeKey: string, t: number, from: number, to: number) => {
    const found = placed.get(edgeKey);
    if (found) return found;
    const mix = (a: number, b: number) => a + (b - a) * t;
    const x = mix(sheet.px[from], sheet.px[to]);
    const y = mix(sheet.py[from], sheet.py[to]);
    const z = mix(sheet.pz[from], sheet.pz[to]);
    let nx = mix(sheet.nx[from], sheet.nx[to]);
    let ny = mix(sheet.ny[from], sheet.ny[to]);
    let nz = mix(sheet.nz[from], sheet.nz[to]);
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    const value = mix(field[from], field[to]);
    const thick = Math.max(gauge[from], gauge[to]);
    const body = (0.18 + thick * 0.72) * Math.max(0, value);
    const crown = pushVertex(out, x, y, z, nx, ny, nz, 0.1 + body, color);
    const belly = pushVertex(out, x, y, z, -nx, -ny, -nz, 0.16 + body * 0.32, color);
    const rec = { crown, belly };
    placed.set(edgeKey, rec);
    return rec;
  };
  const skin = (index: number) => place(`v${index}`, 0, index, index);
  for (let index = 0; index + 2 < sheet.tris.length; index += 3) {
    const ids = [sheet.tris[index], sheet.tris[index + 1], sheet.tris[index + 2]];
    const polygon: { key: string; skin: { crown: number; belly: number } }[] = [];
    for (let slot = 0; slot < 3; slot += 1) {
      const from = ids[slot];
      const to = ids[(slot + 1) % 3];
      const fromIn = field[from] >= threshold;
      const toIn = field[to] >= threshold;
      if (fromIn) polygon.push({ key: `v${from}`, skin: skin(from) });
      if (fromIn === toIn) continue;
      const span = field[to] - field[from] || 1;
      const t = clamp((threshold - field[from]) / span, 0, 1);
      const forward = from < to;
      const key = `${forward ? from : to}:${forward ? to : from}@${(forward ? t : 1 - t).toFixed(4)}`;
      polygon.push({ key, skin: place(key, t, from, to) });
    }
    if (polygon.length < 3) continue;
    for (let slot = 1; slot < polygon.length - 1; slot += 1) {
      out.idx.push(polygon[0].skin.crown, polygon[slot].skin.crown, polygon[slot + 1].skin.crown);
      out.idx.push(polygon[0].skin.belly, polygon[slot + 1].skin.belly, polygon[slot].skin.belly);
    }
    for (let slot = 0; slot < polygon.length; slot += 1) {
      const next = polygon[(slot + 1) % polygon.length];
      const current = polygon[slot];
      noteEdge(edges, current.key, next.key, current.skin, next.skin);
    }
  }
  closeWalls(edges, out);
}

function noteEdge(
  edges: Map<string, { a: number; b: number; c: number; d: number; n: number }>,
  left: number | string,
  right: number | string,
  from: { crown: number; belly: number },
  to: { crown: number; belly: number },
) {
  const key = String(left) < String(right) ? `${left}|${right}` : `${right}|${left}`;
  const row = edges.get(key);
  if (row) row.n += 1;
  else edges.set(key, { a: from.crown, b: to.crown, c: to.belly, d: from.belly, n: 1 });
}

function closeWalls(edges: Map<string, { a: number; b: number; c: number; d: number; n: number }>, out: MeshOut) {
  for (const edge of edges.values()) {
    if (edge.n !== 1) continue;
    out.idx.push(edge.a, edge.b, edge.c, edge.a, edge.c, edge.d);
  }
}

function pushVertex(out: MeshOut, x: number, y: number, z: number, nx: number, ny: number, nz: number, lift: number, color: [number, number, number]) {
  const at = out.pos.length / 3;
  out.pos.push(x + nx * lift, y + ny * lift, z + nz * lift);
  out.nrm.push(nx, ny, nz);
  out.col.push(color[0], color[1], color[2]);
  out.along.push(1);
  out.home.push(-1);
  return at;
}

function trace(
  start: number,
  adjacent: Map<number, number[]>,
  hop: Map<number, number>,
  allow: Set<number>,
  boundary: Set<number>,
  tertiary: boolean,
  steps: number,
) {
  const path = [start];
  let at = start;
  let peak = 0;
  for (let step = 0; step < steps; step += 1) {
    let pick = -1;
    let best = -1e9;
    for (const next of adjacent.get(at) ?? []) {
      if (!allow.has(next) || next === path[path.length - 2]) continue;
      const inward = (hop.get(next) ?? 0) - (hop.get(at) ?? 0);
      // Mild bias only — keep veins organic but not wiggly.
      const wander = (hash(next * 13 + step * 9 + (tertiary ? 5 : 0)) - 0.5) * 0.22;
      const towardRim = peak > 6 && boundary.has(next) ? 1.8 : 0;
      const prefer = peak < 7
        ? inward * 1.6 + wander
        : tertiary
          ? -Math.abs(inward) * 0.15 + wander + towardRim
          : inward * 0.5 + wander + towardRim;
      if (prefer > best) {
        best = prefer;
        pick = next;
      }
    }
    if (pick < 0 || pick === at) break;
    path.push(pick);
    at = pick;
    peak = Math.max(peak, hop.get(at) ?? 0);
    if (peak > 7 && boundary.has(at) && path.length > 12 && at !== start) break;
  }
  return path;
}

function walk(start: number, goal: number, adjacent: Map<number, number[]>, allow: Set<number>, boundary: Set<number>) {
  if (start === goal) return null;
  const prev = new Map<number, number>();
  const seen = new Set<number>([start]);
  const queue = [start];
  let head = 0;
  let found = false;
  while (head < queue.length && head < 8000) {
    const at = queue[head];
    head += 1;
    if (at === goal) {
      found = true;
      break;
    }
    for (const next of adjacent.get(at) ?? []) {
      if (!allow.has(next) || seen.has(next)) continue;
      if (boundary.has(at) && boundary.has(next) && next !== goal) continue;
      seen.add(next);
      prev.set(next, at);
      queue.push(next);
    }
  }
  if (!found) return null;
  const path = [goal];
  let at = goal;
  while (at !== start) {
    const before = prev.get(at);
    if (before == null) return null;
    at = before;
    path.push(at);
    if (path.length > 2000) return null;
  }
  path.reverse();
  return path;
}

function sheetArea(sheet: Sheet, a: number, b: number, c: number) {
  const abx = sheet.px[b] - sheet.px[a];
  const aby = sheet.py[b] - sheet.py[a];
  const abz = sheet.pz[b] - sheet.pz[a];
  const acx = sheet.px[c] - sheet.px[a];
  const acy = sheet.py[c] - sheet.py[a];
  const acz = sheet.pz[c] - sheet.pz[a];
  const cx = aby * acz - abz * acy;
  const cy = abz * acx - abx * acz;
  const cz = abx * acy - aby * acx;
  return Math.hypot(cx, cy, cz) * 0.5;
}


type Knot = { x: number; y: number; z: number; nx: number; ny: number; nz: number };

function knotsOf(envelope: PorousEnvelope, ids: number[]) {
  return ids.map((id) => {
    const nx = envelope.normals[id * 3] || 0;
    const ny = envelope.normals[id * 3 + 1] || 0;
    const nz = envelope.normals[id * 3 + 2] || 1;
    const length = Math.hypot(nx, ny, nz) || 1;
    return {
      x: envelope.positions[id * 3],
      y: envelope.positions[id * 3 + 1],
      z: envelope.positions[id * 3 + 2],
      nx: nx / length,
      ny: ny / length,
      nz: nz / length,
    };
  });
}

function smoothKnots(knots: Knot[], passes: number) {
  let current = knots;
  for (let pass = 0; pass < passes; pass += 1) {
    if (current.length < 3) break;
    const next = [current[0]];
    for (let index = 0; index < current.length - 1; index += 1) {
      next.push(mixKnot(current[index], current[index + 1], 0.25));
      next.push(mixKnot(current[index], current[index + 1], 0.75));
    }
    next.push(current[current.length - 1]);
    current = next;
  }
  return current;
}

function straighten(knots: Knot[]) {
  if (knots.length < 3) return knots;
  let current = knots;
  for (let pass = 0; pass < 10; pass += 1) {
    const next = [current[0]];
    for (let index = 1; index < current.length - 1; index += 1) {
      const mid = mixKnot(current[index - 1], current[index + 1], 0.5);
      next.push(mixKnot(current[index], mid, 0.72));
    }
    next.push(current[current.length - 1]);
    current = next;
  }
  return current;
}

function evenSheet(sheet: Sheet) {
  const count = sheet.px.length;
  const rings: number[][] = Array.from({ length: count }, () => []);
  for (let index = 0; index + 2 < sheet.tris.length; index += 3) {
    const tri = [sheet.tris[index], sheet.tris[index + 1], sheet.tris[index + 2]];
    for (let slot = 0; slot < 3; slot += 1) {
      const ring = rings[tri[slot]];
      const left = tri[(slot + 1) % 3];
      const right = tri[(slot + 2) % 3];
      if (!ring.includes(left)) ring.push(left);
      if (!ring.includes(right)) ring.push(right);
    }
  }
  const originX = sheet.px.slice();
  const originY = sheet.py.slice();
  const originZ = sheet.pz.slice();
  for (let pass = 0; pass < 4; pass += 1) {
    const nextX = sheet.px.slice();
    const nextY = sheet.py.slice();
    const nextZ = sheet.pz.slice();
    for (let vertex = 0; vertex < count; vertex += 1) {
      const ring = rings[vertex];
      if (ring.length === 0) continue;
      let x = 0;
      let y = 0;
      let z = 0;
      for (const other of ring) {
        x += sheet.px[other];
        y += sheet.py[other];
        z += sheet.pz[other];
      }
      x /= ring.length;
      y /= ring.length;
      z /= ring.length;
      let dx = (x - sheet.px[vertex]) * 0.45;
      let dy = (y - sheet.py[vertex]) * 0.45;
      let dz = (z - sheet.pz[vertex]) * 0.45;
      const movedX = sheet.px[vertex] + dx - originX[vertex];
      const movedY = sheet.py[vertex] + dy - originY[vertex];
      const movedZ = sheet.pz[vertex] + dz - originZ[vertex];
      const drift = Math.hypot(movedX, movedY, movedZ);
      if (drift > 0.4) {
        const scale = 0.4 / drift;
        dx = originX[vertex] + movedX * scale - sheet.px[vertex];
        dy = originY[vertex] + movedY * scale - sheet.py[vertex];
        dz = originZ[vertex] + movedZ * scale - sheet.pz[vertex];
      }
      nextX[vertex] = sheet.px[vertex] + dx;
      nextY[vertex] = sheet.py[vertex] + dy;
      nextZ[vertex] = sheet.pz[vertex] + dz;
    }
    sheet.px = nextX;
    sheet.py = nextY;
    sheet.pz = nextZ;
  }
}

function mixKnot(a: Knot, b: Knot, t: number): Knot {
  const mix = (left: number, right: number) => left + (right - left) * t;
  let nx = mix(a.nx, b.nx);
  let ny = mix(a.ny, b.ny);
  let nz = mix(a.nz, b.nz);
  const length = Math.hypot(nx, ny, nz) || 1;
  return { x: mix(a.x, b.x), y: mix(a.y, b.y), z: mix(a.z, b.z), nx: nx / length, ny: ny / length, nz: nz / length };
}

function resample(knots: Knot[], spacing: number) {
  if (knots.length < 2) return knots;
  const out = [knots[0]];
  let cursor = knots[0];
  let index = 1;
  let remain = 0;
  while (index < knots.length) {
    const next = knots[index];
    const distance = Math.hypot(next.x - cursor.x, next.y - cursor.y, next.z - cursor.z);
    if (distance < 1e-4) {
      index += 1;
      continue;
    }
    if (remain + distance < spacing) {
      remain += distance;
      cursor = next;
      index += 1;
      continue;
    }
    cursor = mixKnot(cursor, next, (spacing - remain) / distance);
    out.push(cursor);
    remain = 0;
  }
  const last = knots[knots.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last.x - tail.x, last.y - tail.y, last.z - tail.z) > spacing * 0.35) out.push(last);
  else out[out.length - 1] = last;
  return out;
}

function knotLength(knots: Knot[]) {
  let length = 0;
  for (let index = 1; index < knots.length; index += 1) {
    length += Math.hypot(knots[index].x - knots[index - 1].x, knots[index].y - knots[index - 1].y, knots[index].z - knots[index - 1].z);
  }
  return length;
}

function baseWidth(gauge: number) {
  // Even hierarchy: thick mains, mid branches, fine veins — all pipe-like.
  if (gauge > 0.85) return 5.8;
  if (gauge > 0.5) return 3.2;
  return 1.9;
}


function regionArea(envelope: PorousEnvelope, ids: number[]) {
  const allow = new Set(ids);
  const seen = new Set<string>();
  let area = 0;
  const indices = envelope.indices;
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    if (!allow.has(a) || !allow.has(b) || !allow.has(c)) continue;
    const key = [a, b, c].sort((left, right) => left - right).join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    area += triArea(envelope.positions, a, b, c);
  }
  return area;
}

function holeBeads(envelope: PorousEnvelope, members: Member[], ids: number[], cover: number) {
  const open = Math.max(0.04, 1 - cover);
  const area = regionArea(envelope, ids);
  const target = area * open;
  const seeds = members.filter((member) => member.gauge > 0.85).map((member) => member.ids[Math.floor(member.ids.length * 0.5)]).filter((id) => id != null);
  const picked = seeds.length > 0 ? seeds.slice(0, 8) : ids.filter((_, index) => index % 40 === 0).slice(0, 6);
  const each = target / Math.max(1, picked.length);
  const radius = Math.sqrt(each / Math.PI);
  return picked.map((id, index) => ({
    x: envelope.positions[id * 3],
    y: envelope.positions[id * 3 + 1],
    z: envelope.positions[id * 3 + 2],
    nx: envelope.normals[id * 3] || 0,
    ny: envelope.normals[id * 3 + 1] || 0,
    nz: envelope.normals[id * 3 + 2] || 1,
    rx: radius * (0.75 + hash(id) * 0.7),
    ry: radius * (0.55 + hash(id + 4) * 0.5),
    yaw: hash(index + 2) * Math.PI,
  }));
}

function insideHole(envelope: PorousEnvelope, id: number, holes: ReturnType<typeof holeBeads>) {
  const x = envelope.positions[id * 3];
  const y = envelope.positions[id * 3 + 1];
  const z = envelope.positions[id * 3 + 2];
  for (const hole of holes) {
    if (ellipse(hole, x, y, z) <= 1) return true;
  }
  return false;
}

function holeEdge(envelope: PorousEnvelope, from: number, to: number, holes: ReturnType<typeof holeBeads>) {
  let low = 0;
  let high = 1;
  const ax = envelope.positions[from * 3];
  const ay = envelope.positions[from * 3 + 1];
  const az = envelope.positions[from * 3 + 2];
  const bx = envelope.positions[to * 3];
  const by = envelope.positions[to * 3 + 1];
  const bz = envelope.positions[to * 3 + 2];
  const at = (t: number) => {
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    const z = az + (bz - az) * t;
    let best = 99;
    for (const hole of holes) best = Math.min(best, ellipse(hole, x, y, z));
    return best;
  };
  for (let step = 0; step < 8; step += 1) {
    const mid = (low + high) / 2;
    if (at(mid) <= 1) high = mid;
    else low = mid;
  }
  return (low + high) / 2;
}

function ellipse(hole: { x: number; y: number; z: number; nx: number; ny: number; nz: number; rx: number; ry: number; yaw: number }, x: number, y: number, z: number) {
  let dx = x - hole.x;
  let dy = y - hole.y;
  let dz = z - hole.z;
  const drop = dx * hole.nx + dy * hole.ny + dz * hole.nz;
  dx -= hole.nx * drop;
  dy -= hole.ny * drop;
  dz -= hole.nz * drop;
  const tangent = Math.hypot(hole.ny, hole.nz) > 0.2 ? { x: 0, y: hole.nz, z: -hole.ny } : { x: hole.nz, y: 0, z: -hole.nx };
  const span = Math.hypot(tangent.x, tangent.y, tangent.z) || 1;
  const tx = tangent.x / span;
  const ty = tangent.y / span;
  const tz = tangent.z / span;
  const cosine = Math.cos(hole.yaw);
  const sine = Math.sin(hole.yaw);
  const along = dx * tx + dy * ty + dz * tz;
  const bx = hole.ny * tz - hole.nz * ty;
  const by = hole.nz * tx - hole.nx * tz;
  const bz = hole.nx * ty - hole.ny * tx;
  const across = dx * bx + dy * by + dz * bz;
  const u = along * cosine - across * sine;
  const v = along * sine + across * cosine;
  return (u * u) / (hole.rx * hole.rx) + (v * v) / (hole.ry * hole.ry);
}

export function roomKey(positions: Float32Array, vertex: number, volumes: readonly RoomVolume[], samples: readonly Sample[]) {
  const x = positions[vertex * 3];
  const y = positions[vertex * 3 + 1];
  const z = positions[vertex * 3 + 2];
  let best = 34 * 34;
  let bestSize = Infinity;
  let key = "";
  for (let index = 0; index < volumes.length; index += 1) {
    const volume = volumes[index];
    const dx = x < volume.min[0] ? volume.min[0] - x : x > volume.max[0] ? x - volume.max[0] : 0;
    const dy = y < volume.min[1] ? volume.min[1] - y : y > volume.max[1] ? y - volume.max[1] : 0;
    const dz = z < volume.min[2] ? volume.min[2] - z : z > volume.max[2] ? z - volume.max[2] : 0;
    const distance = dx * dx + dy * dy + dz * dz;
    const size = Math.max(0, volume.max[0] - volume.min[0]) * Math.max(0, volume.max[1] - volume.min[1]) * Math.max(0, volume.max[2] - volume.min[2]);
    if (distance > best || (distance === best && size >= bestSize)) continue;
    best = distance;
    bestSize = size;
    key = volume.key;
  }
  if (key) return key;
  let sampleBest = 42 * 42;
  let kind = "";
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    const distance = (sample.x - x) ** 2 + (sample.y - y) ** 2 + (sample.z - z) ** 2;
    if (distance >= sampleBest) continue;
    sampleBest = distance;
    kind = sample.kind;
  }
  return kind || "unassigned";
}

function spaced(positions: Float32Array, ids: number[], count: number) {
  if (ids.length === 0) return [];
  const picked = [ids[Math.floor(ids.length / 2)] ?? ids[0]];
  const stride = Math.max(1, Math.floor(ids.length / 64));
  while (picked.length < count) {
    let best = -1;
    let bestDistance = -1;
    for (let index = 0; index < ids.length; index += stride) {
      const id = ids[index];
      let near = Infinity;
      for (const other of picked) near = Math.min(near, distance2(positions, id, other));
      if (near > bestDistance) {
        bestDistance = near;
        best = id;
      }
    }
    if (best < 0 || picked.includes(best)) break;
    picked.push(best);
  }
  return picked;
}

function triArea(positions: Float32Array, a: number, b: number, c: number) {
  const abx = positions[b * 3] - positions[a * 3];
  const aby = positions[b * 3 + 1] - positions[a * 3 + 1];
  const abz = positions[b * 3 + 2] - positions[a * 3 + 2];
  const acx = positions[c * 3] - positions[a * 3];
  const acy = positions[c * 3 + 1] - positions[a * 3 + 1];
  const acz = positions[c * 3 + 2] - positions[a * 3 + 2];
  const cx = aby * acz - abz * acy;
  const cy = abz * acx - abx * acz;
  const cz = abx * acy - aby * acx;
  return Math.hypot(cx, cy, cz) * 0.5;
}

function isEntrance(positions: Float32Array, vertex: number, entrances: readonly { x: number; y: number; z: number }[]) {
  const x = positions[vertex * 3];
  const y = positions[vertex * 3 + 1];
  const z = positions[vertex * 3 + 2];
  for (let index = 0; index < entrances.length; index += 1) {
    const seed = entrances[index];
    const dx = x - seed.x;
    const dy = y - seed.y;
    const dz = z - seed.z;
    if (dx * dx + dz * dz > 14 * 14) continue;
    if (dy < -4 || dy > 18) continue;
    return true;
  }
  return false;
}

function distance2(positions: Float32Array, a: number, b: number) {
  const dx = positions[a * 3] - positions[b * 3];
  const dy = positions[a * 3 + 1] - positions[b * 3 + 1];
  const dz = positions[a * 3 + 2] - positions[b * 3 + 2];
  return dx * dx + dy * dy + dz * dz;
}

function hash(value: number) {
  const raw = Math.sin(value * 127.1) * 43758.5453;
  return raw - Math.floor(raw);
}

function smooth(edge0: number, edge1: number, value: number) {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}
