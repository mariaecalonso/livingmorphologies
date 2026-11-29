import type { PorousEnvelope } from "./primary-enclosure";
import type { FinalClusterKind } from "@/lib/skill4/final-cluster-pairs";
import type { ProgramSample } from "./program-zoning";

/**
 * Secondary enclosure. A separate sheet grown from the locked primary pockets.
 * It does not rewrite primary-enclosure.ts.
 */

const POCKET_PORE = 0.72;
const POCKET_SPAN = 0.5;
const STUDIO_IDS = new Set(["architecture-design-studio", "product-design-studio"]);
const LAB_IDS = new Set(["biological-research-lab"]);

type Kind = FinalClusterKind | "unassigned";
type Treatment = "trace" | "web" | "branch" | "close" | "hold";

type Sample = ProgramSample & { activityId?: string };

export type SecondaryEnclosure = {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  summary: string;
};

type Pocket = {
  ids: number[];
  local: Map<number, number>;
  neighbors: number[][];
  boundary: number[];
  x: number;
  y: number;
  z: number;
};

type MeshOut = { pos: number[]; nrm: number[]; idx: number[] };

export function buildSecondaryEnclosure(
  envelope: PorousEnvelope,
  samples: readonly Sample[],
  entrances: readonly { x: number; y: number; z: number }[] = [],
): SecondaryEnclosure {
  const counts = { trace: 0, web: 0, branch: 0, close: 0, hold: 0 };
  const out: MeshOut = { pos: [], nrm: [], idx: [] };
  const pockets = largePockets(envelope, entrances);
  for (const pocket of pockets) {
    const groups = new Map<Kind, number[]>();
    for (const id of pocket.ids) {
      const kind = kindAt(envelope.positions, id, samples);
      let list = groups.get(kind);
      if (!list) {
        list = [];
        groups.set(kind, list);
      }
      list.push(id);
    }
    for (const [kind, ids] of groups) {
      if (ids.length < 40) continue;
      const activity = activityAt(envelope.positions, ids[0], samples);
      const treatment = treatmentFor(kind, activity, pocket);
      counts[treatment] += 1;
      if (treatment === "hold") continue;
      const region = regionOf(pocket, ids);
      if (region.boundary.length < 2) continue;
      if (treatment === "close") appendMembrane(envelope, region, out);
      else appendGrowth(envelope, region, treatment, out);
    }
  }
  const summary = [
    counts.trace ? `${counts.trace} open` : "",
    counts.web ? `${counts.web} partly subdivided` : "",
    counts.branch ? `${counts.branch} finer branches` : "",
    counts.close ? `${counts.close} closed membranes` : "",
    counts.hold ? `${counts.hold} left on the primary shell` : "",
  ].filter(Boolean).join(" · ");
  const held = "Architecture studios, product studios, and research labs are not placed on this assembly, so generic workspace pockets stay open on the primary shell.";
  return {
    positions: Float32Array.from(out.pos),
    normals: Float32Array.from(out.nrm),
    indices: Uint32Array.from(out.idx),
    summary: summary ? `${summary}. ${held}` : held,
  };
}

function treatmentFor(kind: Kind, activityId: string | null, pocket: Pocket): Treatment {
  if (activityId && LAB_IDS.has(activityId)) return "close";
  if (activityId && STUDIO_IDS.has(activityId)) return "branch";
  if (kind === "lobby") return "trace";
  if (kind === "gathering") {
    const mix = Math.abs(Math.floor(pocket.x / 48) + Math.floor(pocket.z / 48) + Math.floor(pocket.y / 16)) % 3;
    if (mix === 0) return "trace";
    if (mix === 1) return "web";
    return "branch";
  }
  return "hold";
}

function largePockets(envelope: PorousEnvelope, entrances: readonly { x: number; y: number; z: number }[]): Pocket[] {
  const count = envelope.vertexCount;
  const open = new Uint8Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    if ((envelope.span[vertex] ?? 0) < POCKET_SPAN) continue;
    if ((envelope.pore[vertex] ?? 0) < POCKET_PORE) continue;
    if (isEntrance(envelope.positions, vertex, entrances)) continue;
    open[vertex] = 1;
  }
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
    if (open[a] && open[b]) parent[find(b)] = find(a);
    if (open[b] && open[c]) parent[find(c)] = find(b);
    if (open[c] && open[a]) parent[find(a)] = find(c);
  }
  const groups = new Map<number, number[]>();
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (!open[vertex]) continue;
    const root = find(vertex);
    let list = groups.get(root);
    if (!list) {
      list = [];
      groups.set(root, list);
    }
    list.push(vertex);
  }
  const ranked = [...groups.values()].filter((list) => list.length >= 120).sort((a, b) => b.length - a.length).slice(0, 12);
  const pockets: Pocket[] = [];
  for (const ids of ranked) {
    const local = new Map<number, number>();
    ids.forEach((id, index) => local.set(id, index));
    const neighbors = ids.map(() => [] as number[]);
    const boundarySet = new Set<number>();
    for (let index = 0; index + 2 < indices.length; index += 3) {
      const a = indices[index];
      const b = indices[index + 1];
      const c = indices[index + 2];
      const la = local.get(a);
      const lb = local.get(b);
      const lc = local.get(c);
      const inside = (la != null ? 1 : 0) + (lb != null ? 1 : 0) + (lc != null ? 1 : 0);
      if (inside === 0) continue;
      if (inside < 3) {
        if (la != null) boundarySet.add(a);
        if (lb != null) boundarySet.add(b);
        if (lc != null) boundarySet.add(c);
        continue;
      }
      if (la == null || lb == null || lc == null) continue;
      neighbors[la].push(lb, lc);
      neighbors[lb].push(la, lc);
      neighbors[lc].push(la, lb);
    }
    let x = 0;
    let y = 0;
    let z = 0;
    for (const id of ids) {
      x += envelope.positions[id * 3];
      y += envelope.positions[id * 3 + 1];
      z += envelope.positions[id * 3 + 2];
    }
    const scale = ids.length || 1;
    pockets.push({
      ids,
      local,
      neighbors,
      boundary: [...boundarySet],
      x: x / scale,
      y: y / scale,
      z: z / scale,
    });
  }
  return pockets;
}

function regionOf(pocket: Pocket, ids: number[]) {
  const allow = new Set(ids);
  const localIds = ids.filter((id) => pocket.local.has(id));
  const boundary = pocket.boundary.filter((id) => allow.has(id));
  for (const id of localIds) {
    const at = pocket.local.get(id);
    if (at == null) continue;
    for (const next of pocket.neighbors[at]) {
      const global = pocket.ids[next];
      if (!allow.has(global)) boundary.push(id);
    }
  }
  return { ids: localIds, boundary: [...new Set(boundary)] };
}

function appendGrowth(envelope: PorousEnvelope, region: { ids: number[]; boundary: number[] }, treatment: Treatment, out: MeshOut) {
  const density = treatment === "trace" ? 2 : treatment === "web" ? 4 : 8;
  const rim = treatment === "trace" ? 1.15 : treatment === "web" ? 1.7 : 2.15;
  const mid = treatment === "trace" ? 0.28 : treatment === "web" ? 0.55 : 0.72;
  const anchors = spaced(envelope.positions, region.boundary, density);
  const neighbors = neighborMap(region.ids, envelope);
  const boundary = new Set(region.boundary);
  for (let index = 0; index + 1 < anchors.length; index += 2) {
    const path = walk(anchors[index], anchors[index + 1], neighbors, boundary);
    if (!path || path.length < 4) continue;
    const smooth = smoothPath(envelope, path);
    addTube(smooth, radii(smooth.length, rim, mid, false), out);
    if (treatment === "trace") continue;
    const spurAt = path[Math.floor(path.length / 2)];
    const target = anchors[(index + 2) % anchors.length];
    if (target == null || target === spurAt) continue;
    const spur = walk(spurAt, target, neighbors, boundary);
    if (!spur || spur.length < 4) continue;
    addTube(smoothPath(envelope, spur), radii(spur.length, rim * 0.62, mid * 0.55, true), out);
  }
}

function appendMembrane(envelope: PorousEnvelope, region: { ids: number[]; boundary: number[] }, out: MeshOut) {
  const allow = new Set(region.ids);
  const boundary = new Set(region.boundary);
  const neighbors = neighborMap(region.ids, envelope);
  const hop = new Map<number, number>();
  const queue = [...boundary];
  for (const id of boundary) hop.set(id, 0);
  let head = 0;
  let maxHop = 1;
  while (head < queue.length) {
    const at = queue[head];
    head += 1;
    const step = (hop.get(at) ?? 0) + 1;
    for (const next of neighbors.get(at) ?? []) {
      if (hop.has(next)) continue;
      hop.set(next, step);
      if (step > maxHop) maxHop = step;
      queue.push(next);
    }
  }
  const map = new Map<number, number>();
  for (const id of region.ids) {
    const t = (hop.get(id) ?? 0) / maxHop;
    const smooth = t * t * (3 - 2 * t);
    const depth = boundary.has(id) ? 0 : smooth * 0.95;
    const px = envelope.positions[id * 3];
    const py = envelope.positions[id * 3 + 1];
    const pz = envelope.positions[id * 3 + 2];
    const nx = envelope.normals[id * 3] || 0;
    const ny = envelope.normals[id * 3 + 1] || 0;
    const nz = envelope.normals[id * 3 + 2] || 1;
    map.set(id, out.pos.length / 3);
    out.pos.push(px - nx * depth, py - ny * depth, pz - nz * depth);
    out.nrm.push(nx, ny, nz);
  }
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
    const ia = map.get(a);
    const ib = map.get(b);
    const ic = map.get(c);
    if (ia == null || ib == null || ic == null) continue;
    out.idx.push(ia, ib, ic);
  }
}

function neighborMap(ids: number[], envelope: PorousEnvelope) {
  const allow = new Set(ids);
  const map = new Map<number, number[]>();
  for (const id of ids) map.set(id, []);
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

function walk(start: number, goal: number, neighbors: Map<number, number[]>, boundary: Set<number>) {
  if (start === goal) return null;
  const prev = new Map<number, number>();
  const seen = new Set<number>([start]);
  const queue = [start];
  let head = 0;
  let found = false;
  while (head < queue.length && head < 12000) {
    const at = queue[head];
    head += 1;
    if (at === goal) {
      found = true;
      break;
    }
    for (const next of neighbors.get(at) ?? []) {
      if (seen.has(next)) continue;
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
    if (path.length > 5000) return null;
  }
  path.reverse();
  return path;
}

function smoothPath(envelope: PorousEnvelope, path: number[]) {
  const points = path.map((id) => ({
    x: envelope.positions[id * 3],
    y: envelope.positions[id * 3 + 1],
    z: envelope.positions[id * 3 + 2],
    nx: envelope.normals[id * 3] || 0,
    ny: envelope.normals[id * 3 + 1] || 0,
    nz: envelope.normals[id * 3 + 2] || 1,
  }));
  for (let pass = 0; pass < 3; pass += 1) {
    for (let index = 1; index < points.length - 1; index += 1) {
      const prev = points[index - 1];
      const at = points[index];
      const next = points[index + 1];
      at.x = at.x * 0.42 + (prev.x + next.x) * 0.29;
      at.y = at.y * 0.42 + (prev.y + next.y) * 0.29;
      at.z = at.z * 0.42 + (prev.z + next.z) * 0.29;
    }
  }
  return points;
}

function radii(count: number, rim: number, mid: number, tertiary: boolean) {
  const outer = tertiary ? rim * 0.7 : rim;
  const inner = tertiary ? mid * 0.65 : mid;
  const values: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const t = count <= 1 ? 0 : index / (count - 1);
    const edge = Math.min(t, 1 - t);
    const blend = edge >= 0.18 ? 0 : (0.18 - edge) / 0.18;
    const smooth = blend * blend * (3 - 2 * blend);
    const vary = 0.78 + 0.22 * Math.sin(t * Math.PI * 3);
    values.push((smooth * outer + (1 - smooth) * inner) * vary);
  }
  return values;
}

function addTube(points: { x: number; y: number; z: number; nx: number; ny: number; nz: number }[], radius: number[], out: MeshOut) {
  const sides = 7;
  const base = out.pos.length / 3;
  for (let index = 0; index < points.length; index += 1) {
    const at = points[index];
    const before = points[Math.max(0, index - 1)];
    const after = points[Math.min(points.length - 1, index + 1)];
    let tx = after.x - before.x;
    let ty = after.y - before.y;
    let tz = after.z - before.z;
    const length = Math.hypot(tx, ty, tz) || 1;
    tx /= length;
    ty /= length;
    tz /= length;
    let nx = at.nx;
    let ny = at.ny;
    let nz = at.nz;
    const along = nx * tx + ny * ty + nz * tz;
    nx -= tx * along;
    ny -= ty * along;
    nz -= tz * along;
    const normal = Math.hypot(nx, ny, nz) || 1;
    nx /= normal;
    ny /= normal;
    nz /= normal;
    let bx = ty * nz - tz * ny;
    let by = tz * nx - tx * nz;
    let bz = tx * ny - ty * nx;
    const binormal = Math.hypot(bx, by, bz) || 1;
    bx /= binormal;
    by /= binormal;
    bz /= binormal;
    const end = index === 0 || index === points.length - 1;
    const lift = end ? 0 : 0.08 + radius[index] * 0.45;
    const cx = at.x - nx * lift;
    const cy = at.y - ny * lift;
    const cz = at.z - nz * lift;
    for (let side = 0; side < sides; side += 1) {
      const angle = (side / sides) * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const r = radius[index];
      const ox = bx * cos + nx * sin;
      const oy = by * cos + ny * sin;
      const oz = bz * cos + nz * sin;
      out.pos.push(cx + ox * r, cy + oy * r, cz + oz * r);
      out.nrm.push(ox, oy, oz);
    }
  }
  for (let index = 0; index < points.length - 1; index += 1) {
    for (let side = 0; side < sides; side += 1) {
      const next = (side + 1) % sides;
      const a = base + index * sides + side;
      const b = base + index * sides + next;
      const c = base + (index + 1) * sides + side;
      const d = base + (index + 1) * sides + next;
      out.idx.push(a, c, b, b, c, d);
    }
  }
}

function spaced(positions: Float32Array, ids: number[], count: number) {
  if (ids.length === 0) return [];
  const picked = [ids[0]];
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

function kindAt(positions: Float32Array, vertex: number, samples: readonly Sample[]): Kind {
  const hit = nearestSample(positions, vertex, samples, 70);
  return hit?.kind ?? "unassigned";
}

function activityAt(positions: Float32Array, vertex: number, samples: readonly Sample[]) {
  return nearestSample(positions, vertex, samples, 70)?.activityId ?? null;
}

function nearestSample(positions: Float32Array, vertex: number, samples: readonly Sample[], reach: number) {
  const x = positions[vertex * 3];
  const y = positions[vertex * 3 + 1];
  const z = positions[vertex * 3 + 2];
  let best = reach * reach;
  let hit: Sample | null = null;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    const distance = (sample.x - x) ** 2 + (sample.y - y) ** 2 + (sample.z - z) ** 2;
    if (distance >= best) continue;
    best = distance;
    hit = sample;
  }
  return hit;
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
