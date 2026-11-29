import type { FinalClusterKind } from "@/lib/skill4/final-cluster-pairs";
import type { ClusterSitePose } from "@/lib/skill5/placed-cluster";
import { CLIENT_ACTIVITY_SEED } from "@/lib/skill5/client-compatibility";
import { TYPOLOGIES } from "@/lib/catalog";

/** Same inks as the site model program colors in the cluster field. */
export const PROGRAM_COLOR: Record<FinalClusterKind | "unassigned", readonly [number, number, number]> = {
  lobby: [160 / 255, 122 / 255, 104 / 255],
  workspace: [127 / 255, 150 / 255, 168 / 255],
  gathering: [93 / 255, 124 / 255, 121 / 255],
  unassigned: [183 / 255, 178 / 255, 170 / 255],
};

/** Visible pore cores on the primary membrane. Matches the locked enclosure opening. */
const POCKET_PORE = 0.72;
const POCKET_SPAN = 0.5;

const ARCHETYPE_KIND = new Map<string, FinalClusterKind>();
for (const typology of TYPOLOGIES) {
  if (typology.id !== "lobby" && typology.id !== "workspace" && typology.id !== "gathering") continue;
  for (const archetype of typology.archetypes) ARCHETYPE_KIND.set(archetype.id, typology.id);
}

export type ProgramSample = {
  x: number;
  y: number;
  z: number;
  kind: FinalClusterKind;
  occupancyId: string;
};

export type PocketSeed = {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  yMin: number;
  yMax: number;
  vertices: number;
};

export type PocketProgram = {
  x: number;
  y: number;
  z: number;
  yMin: number;
  yMax: number;
  programs: FinalClusterKind[];
  occupancyIds: string[];
  unassigned: boolean;
};

/** Named client rooms. None of these ids are the program id of a placed cluster. */
export function unassignedRooms() {
  return CLIENT_ACTIVITY_SEED.activities.map((activity) => ({
    id: activity.id,
    name: activity.name,
    kind: activity.contexts[0] ?? "workspace",
  }));
}

export function kindOfArchetype(archetypeId: string): FinalClusterKind | null {
  return ARCHETYPE_KIND.get(archetypeId) ?? null;
}

/** Site position of one tile. The mesh is centered before the site pose, so the tile uses that same center. */
export function tileSitePoint(
  localX: number,
  localY: number,
  localZ: number,
  center: { cx: number; minY: number; cz: number },
  pose: ClusterSitePose,
) {
  let x = (localX - center.cx) * (pose.mirror === "x" ? -1 : 1);
  let y = localY - center.minY;
  let z = (localZ - center.cz) * (pose.mirror === "z" ? -1 : 1);
  const rx = (pose.rotationX ?? 0) * Math.PI / 180;
  const ry = -pose.rotationY * Math.PI / 180;
  const rz = (pose.rotationZ ?? 0) * Math.PI / 180;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  const x1 = x * cz - y * sz;
  const y1 = x * sz + y * cz;
  const z1 = z;
  const y2 = y1 * cx - z1 * sx;
  const z2 = y1 * sx + z1 * cx;
  const x2 = x1;
  const x3 = x2 * cy + z2 * sy;
  const y3 = y2;
  const z3 = -x2 * sy + z2 * cy;
  return { x: pose.x + x3, y: pose.y + y3, z: pose.z + z3 };
}

export function meshCenter(positions: Float32Array) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index];
    const y = positions[index + 1];
    const z = positions[index + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return { cx: (minX + maxX) / 2, minY, cz: (minZ + maxZ) / 2 };
}

/** Color each posed vertex from the nearest tile. A vertex far from every tile stays unassigned. */
export function colorByTiles(posed: Float32Array, samples: readonly ProgramSample[]) {
  const colors = new Float32Array(posed.length);
  const blank = PROGRAM_COLOR.unassigned;
  if (samples.length === 0) {
    for (let index = 0; index < colors.length; index += 3) {
      colors[index] = blank[0];
      colors[index + 1] = blank[1];
      colors[index + 2] = blank[2];
    }
    return { colors, unassigned: posed.length / 3 };
  }
  const cell = 16;
  const buckets = new Map<string, number[]>();
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    const key = `${Math.floor(sample.x / cell)}:${Math.floor(sample.y / cell)}:${Math.floor(sample.z / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(index);
  }
  let unassigned = 0;
  const reach = 28;
  for (let index = 0; index < posed.length; index += 3) {
    const x = posed[index];
    const y = posed[index + 1];
    const z = posed[index + 2];
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    let best = reach * reach;
    let kind: FinalClusterKind | "unassigned" = "unassigned";
    for (let dx = -2; dx <= 2; dx += 1) {
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dz = -2; dz <= 2; dz += 1) {
          const list = buckets.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
          if (!list) continue;
          for (let slot = 0; slot < list.length; slot += 1) {
            const sample = samples[list[slot]];
            const distance = (sample.x - x) ** 2 + (sample.y - y) ** 2 + (sample.z - z) ** 2;
            if (distance >= best) continue;
            best = distance;
            kind = sample.kind;
          }
        }
      }
    }
    const ink = PROGRAM_COLOR[kind];
    colors[index] = ink[0];
    colors[index + 1] = ink[1];
    colors[index + 2] = ink[2];
    if (kind === "unassigned") unassigned += 1;
  }
  return { colors, unassigned };
}

/** Openings in the locked membrane. The enclosure mesh is only read. */
export function pocketSeeds(envelope: {
  positions: Float32Array;
  normals: Float32Array;
  pore: Float32Array;
  span: Float32Array;
  indices: Uint32Array | Uint16Array | number[];
}): PocketSeed[] {
  const count = envelope.positions.length / 3;
  const open = new Uint8Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    if ((envelope.span[vertex] ?? 0) < POCKET_SPAN) continue;
    if ((envelope.pore[vertex] ?? 0) < POCKET_PORE) continue;
    open[vertex] = 1;
  }
  const parent = new Int32Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) parent[vertex] = vertex;
  const find = (vertex: number): number => {
    let at = vertex;
    while (parent[at] !== at) at = parent[at];
    while (parent[vertex] !== at) {
      const next = parent[vertex];
      parent[vertex] = at;
      vertex = next;
    }
    return at;
  };
  const unite = (a: number, b: number) => {
    const left = find(a);
    const right = find(b);
    if (left !== right) parent[right] = left;
  };
  const indices = envelope.indices;
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    if (open[a] && open[b]) unite(a, b);
    if (open[b] && open[c]) unite(b, c);
    if (open[c] && open[a]) unite(c, a);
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
    if (list.length < 80) list.push(vertex);
  }
  const seeds: PocketSeed[] = [];
  for (const list of groups.values()) {
    if (list.length < 24) continue;
    let x = 0;
    let y = 0;
    let z = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (let slot = 0; slot < list.length; slot += 1) {
      const vertex = list[slot];
      const px = envelope.positions[vertex * 3];
      const py = envelope.positions[vertex * 3 + 1];
      const pz = envelope.positions[vertex * 3 + 2];
      x += px;
      y += py;
      z += pz;
      nx += envelope.normals[vertex * 3] ?? 0;
      ny += envelope.normals[vertex * 3 + 1] ?? 0;
      nz += envelope.normals[vertex * 3 + 2] ?? 0;
      if (py < yMin) yMin = py;
      if (py > yMax) yMax = py;
    }
    const scale = list.length || 1;
    const length = Math.hypot(nx, ny, nz) || 1;
    seeds.push({
      x: x / scale,
      y: y / scale,
      z: z / scale,
      nx: nx / length,
      ny: ny / length,
      nz: nz / length,
      yMin,
      yMax,
      vertices: list.length,
    });
  }
  seeds.sort((a, b) => b.vertices - a.vertices);
  return seeds.slice(0, 120);
}

/** Programs inward of a pocket. Distance includes height, so a lower floor does not claim an upper opening. */
export function programsBehind(seed: PocketSeed, samples: readonly ProgramSample[]): PocketProgram {
  let nearest = Infinity;
  let nearestIndex = -1;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    const vx = sample.x - seed.x;
    const vy = sample.y - seed.y;
    const vz = sample.z - seed.z;
    const along = -(vx * seed.nx + vy * seed.ny + vz * seed.nz);
    if (along < 0.4) continue;
    const distance = vx * vx + vy * vy + vz * vz;
    if (distance > 70 * 70 || distance >= nearest) continue;
    nearest = distance;
    nearestIndex = index;
  }
  if (nearestIndex < 0) {
    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index];
      const distance = (sample.x - seed.x) ** 2 + (sample.y - seed.y) ** 2 + (sample.z - seed.z) ** 2;
      if (distance > 40 * 40 || distance >= nearest) continue;
      nearest = distance;
      nearestIndex = index;
    }
  }
  const kinds = new Set<FinalClusterKind>();
  const occupancy = new Set<string>();
  if (nearestIndex >= 0) {
    const hit = samples[nearestIndex];
    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index];
      const apart = Math.hypot(sample.x - hit.x, sample.y - hit.y, sample.z - hit.z);
      if (apart > 18) continue;
      if (Math.abs(sample.y - seed.y) > Math.abs(hit.y - seed.y) + 14) continue;
      kinds.add(sample.kind);
      occupancy.add(sample.occupancyId);
    }
  }
  const programs = [...kinds];
  return {
    x: seed.x,
    y: seed.y,
    z: seed.z,
    yMin: seed.yMin,
    yMax: seed.yMax,
    programs,
    occupancyIds: [...occupancy],
    unassigned: programs.length === 0,
  };
}
