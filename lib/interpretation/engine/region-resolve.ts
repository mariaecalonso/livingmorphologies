/**
 * Resolves an architectural surface-region reference into triangles of a placed mesh.
 * Site frame is Y-up. A null region id is the whole solid. Role names and
 * component ids are geometric; they are not room names.
 */
export const SURFACE_REGION_RESOLVER_CONTRACT = "interpretation-surface-region-resolver-v1" as const;

export const SURFACE_REGION_ROLES = ["overhead", "underside", "wall", "support"] as const;
export type SurfaceRegionRole = (typeof SURFACE_REGION_ROLES)[number];

export type ResolvedMeshRegion = {
  occupancyId: string;
  regionId: string | null;
  role: "solid" | SurfaceRegionRole | "component";
  positions: Float32Array;
  indices: Uint32Array;
  triangles: number;
};

export type RegionResolution =
  | { ok: true; region: ResolvedMeshRegion }
  | { ok: false; message: string };

export const ROLE_CODE = { overhead: 1, wall: 2, support: 3, underside: 4 } as const;

export type SurfacePartition = {
  labels: Uint8Array;
  areas: Float32Array;
  minY: number;
  maxY: number;
  roleArea: Record<SurfaceRegionRole, number>;
  largestShare: Record<SurfaceRegionRole, number>;
};

const CODE_ROLE: Record<number, SurfaceRegionRole | null> = {
  1: "overhead",
  2: "wall",
  3: "support",
  4: "underside",
};

function linkNeighbor(slots: Int32Array, triangle: number, other: number) {
  const base = triangle * 3;
  if (slots[base] === other || slots[base + 1] === other || slots[base + 2] === other) return;
  if (slots[base] < 0) slots[base] = other;
  else if (slots[base + 1] < 0) slots[base + 1] = other;
  else if (slots[base + 2] < 0) slots[base + 2] = other;
}

function seedLabel(ny: number, height: number) {
  if (ny <= -0.55) return ROLE_CODE.underside;
  if (height <= 0.22 && ny < 0.65) return ROLE_CODE.support;
  if (ny >= 0.5 && height >= 0.42) return ROLE_CODE.overhead;
  if (Math.abs(ny) <= 0.45) return ROLE_CODE.wall;
  return ny > 0 ? ROLE_CODE.overhead : ROLE_CODE.wall;
}

/** Continuous wall, overhead, support, and underside regions. Small fragments join the neighboring region. */
export function partitionSurfaceRoles(positions: Float32Array, indices: Uint32Array): SurfacePartition {
  const triangleCount = indices.length / 3;
  const labels = new Uint8Array(triangleCount);
  const areas = new Float32Array(triangleCount);
  const slots = new Int32Array(triangleCount * 3);
  slots.fill(-1);
  let minY = Infinity;
  let maxY = -Infinity;
  for (let index = 1; index < positions.length; index += 3) {
    minY = Math.min(minY, positions[index]);
    maxY = Math.max(maxY, positions[index]);
  }
  const span = Math.max(1e-6, maxY - minY);
  const weld = new Map<string, number>();
  const weldOf = (vertex: number) => {
    const key = [
      Math.round(positions[vertex * 3] * 20),
      Math.round(positions[vertex * 3 + 1] * 20),
      Math.round(positions[vertex * 3 + 2] * 20),
    ].join(",");
    let id = weld.get(key);
    if (id === undefined) {
      id = weld.size;
      weld.set(key, id);
    }
    return id;
  };
  const edges = new Map<string, number>();
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const ia = indices[triangle * 3] * 3;
    const ib = indices[triangle * 3 + 1] * 3;
    const ic = indices[triangle * 3 + 2] * 3;
    const ux = positions[ib] - positions[ia];
    const uy = positions[ib + 1] - positions[ia + 1];
    const uz = positions[ib + 2] - positions[ia + 2];
    const vx = positions[ic] - positions[ia];
    const vy = positions[ic + 1] - positions[ia + 1];
    const vz = positions[ic + 2] - positions[ia + 2];
    const ny = uz * vx - ux * vz;
    const length = Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx);
    areas[triangle] = length / 2;
    const centroidY = (positions[ia + 1] + positions[ib + 1] + positions[ic + 1]) / 3;
    labels[triangle] = length < 1e-8 ? ROLE_CODE.wall : seedLabel(ny / length, (centroidY - minY) / span);
    const welded = [weldOf(indices[triangle * 3]), weldOf(indices[triangle * 3 + 1]), weldOf(indices[triangle * 3 + 2])];
    for (let corner = 0; corner < 3; corner += 1) {
      const a = welded[corner];
      const b = welded[(corner + 1) % 3];
      if (a === b) continue;
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      const other = edges.get(edge);
      if (other === undefined) edges.set(edge, triangle);
      else {
        linkNeighbor(slots, triangle, other);
        linkNeighbor(slots, other, triangle);
      }
    }
  }
  const votes = new Uint8Array(triangleCount);
  for (let pass = 0; pass < 8; pass += 1) {
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const tally = [0, 0, 0, 0, 0];
      tally[labels[triangle]] += 2;
      const base = triangle * 3;
      for (let neighbor = 0; neighbor < 3; neighbor += 1) {
        const other = slots[base + neighbor];
        if (other >= 0) tally[labels[other]] += 1;
      }
      let best = labels[triangle];
      for (let code = 1; code <= 4; code += 1) if (tally[code] > tally[best]) best = code;
      votes[triangle] = best;
    }
    labels.set(votes);
  }
  const parent = new Int32Array(triangleCount);
  for (let triangle = 0; triangle < triangleCount; triangle += 1) parent[triangle] = triangle;
  const find = (triangle: number) => {
    let cursor = triangle;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    return cursor;
  };
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const base = triangle * 3;
    for (let neighbor = 0; neighbor < 3; neighbor += 1) {
      const other = slots[base + neighbor];
      if (other < 0 || labels[other] !== labels[triangle]) continue;
      const left = find(triangle);
      const right = find(other);
      if (left !== right) parent[right] = left;
    }
  }
  const members = new Map<number, number[]>();
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const root = find(triangle);
    const list = members.get(root);
    if (list) list.push(triangle);
    else members.set(root, [triangle]);
  }
  let totalArea = 0;
  for (let triangle = 0; triangle < triangleCount; triangle += 1) totalArea += areas[triangle];
  const minimum = Math.max(8, totalArea * 0.015);
  for (const group of members.values()) {
    let area = 0;
    for (const triangle of group) area += areas[triangle];
    if (area >= minimum) continue;
    const boundary = [0, 0, 0, 0, 0];
    for (const triangle of group) {
      const base = triangle * 3;
      for (let neighbor = 0; neighbor < 3; neighbor += 1) {
        const other = slots[base + neighbor];
        if (other >= 0 && labels[other] !== labels[triangle]) boundary[labels[other]] += areas[other];
      }
    }
    let best = 0;
    for (let code = 1; code <= 4; code += 1) if (boundary[code] > boundary[best]) best = code;
    if (best === 0) continue;
    for (const triangle of group) labels[triangle] = best;
  }
  const roleArea = { overhead: 0, wall: 0, support: 0, underside: 0 };
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const role = CODE_ROLE[labels[triangle]];
    if (role) roleArea[role] += areas[triangle];
  }
  const componentArea = new Map<string, number>();
  for (let triangle = 0; triangle < triangleCount; triangle += 1) parent[triangle] = triangle;
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const base = triangle * 3;
    for (let neighbor = 0; neighbor < 3; neighbor += 1) {
      const other = slots[base + neighbor];
      if (other < 0 || labels[other] !== labels[triangle]) continue;
      const left = find(triangle);
      const right = find(other);
      if (left !== right) parent[right] = left;
    }
  }
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const role = CODE_ROLE[labels[triangle]];
    if (!role) continue;
    const key = `${role}:${find(triangle)}`;
    componentArea.set(key, (componentArea.get(key) ?? 0) + areas[triangle]);
  }
  const largestShare = { overhead: 0, wall: 0, support: 0, underside: 0 };
  for (const [key, area] of componentArea) {
    const role = key.slice(0, key.indexOf(":")) as SurfaceRegionRole;
    if (roleArea[role] > 0) largestShare[role] = Math.max(largestShare[role], area / roleArea[role]);
  }
  return { labels, areas, minY, maxY, roleArea, largestShare };
}

function extract(positions: Float32Array, indices: Uint32Array, triangles: number[]): { positions: Float32Array; indices: Uint32Array } {
  const map = new Map<number, number>();
  const nextPositions: number[] = [];
  const nextIndices: number[] = [];
  for (const triangle of triangles) {
    for (let corner = 0; corner < 3; corner += 1) {
      const source = indices[triangle * 3 + corner];
      let target = map.get(source);
      if (target === undefined) {
        target = map.size;
        map.set(source, target);
        nextPositions.push(positions[source * 3], positions[source * 3 + 1], positions[source * 3 + 2]);
      }
      nextIndices.push(target);
    }
  }
  return { positions: Float32Array.from(nextPositions), indices: Uint32Array.from(nextIndices) };
}

function componentTriangles(occupancyId: string, regionId: string, positions: Float32Array, indices: Uint32Array): number[] | null {
  const prefix = `${occupancyId}:region:`;
  if (!regionId.startsWith(prefix)) return null;
  const ordinal = Number(regionId.slice(prefix.length));
  if (!Number.isInteger(ordinal) || ordinal < 0) return null;
  const triangleCount = indices.length / 3;
  const parent = new Int32Array(triangleCount);
  for (let triangle = 0; triangle < triangleCount; triangle += 1) parent[triangle] = triangle;
  const find = (triangle: number): number => {
    let cursor = triangle;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    let again = triangle;
    while (parent[again] !== cursor) {
      const next = parent[again];
      parent[again] = cursor;
      again = next;
    }
    return cursor;
  };
  const keyOf = (vertex: number) => [
    Math.round(positions[vertex * 3] * 1000),
    Math.round(positions[vertex * 3 + 1] * 1000),
    Math.round(positions[vertex * 3 + 2] * 1000),
  ].join(":");
  const edges = new Map<string, number>();
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const a = keyOf(indices[triangle * 3 + corner]);
      const b = keyOf(indices[triangle * 3 + ((corner + 1) % 3)]);
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      const other = edges.get(edge);
      if (other === undefined) edges.set(edge, triangle);
      else {
        const left = find(triangle);
        const right = find(other);
        if (left !== right) parent[right] = left;
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const root = find(triangle);
    const list = groups.get(root);
    if (list) list.push(triangle);
    else groups.set(root, [triangle]);
  }
  const ordered = [...groups.values()].sort((left, right) => right.length - left.length);
  return ordered[ordinal] ?? null;
}

export function resolveSurfaceRegion(
  occupancyId: string,
  regionId: string | null,
  positions: Float32Array,
  indices: Uint32Array,
): RegionResolution {
  if (positions.length < 9 || indices.length < 3) {
    return { ok: false, message: `${occupancyId} has no triangles to resolve.` };
  }
  if (regionId === null) {
    return {
      ok: true,
      region: {
        occupancyId,
        regionId: null,
        role: "solid",
        positions,
        indices,
        triangles: indices.length / 3,
      },
    };
  }
  const partition = partitionSurfaceRoles(positions, indices);
  if ((SURFACE_REGION_ROLES as readonly string[]).includes(regionId)) {
    const role = regionId as SurfaceRegionRole;
    const code = ROLE_CODE[role];
    const triangles: number[] = [];
    for (let triangle = 0; triangle < partition.labels.length; triangle += 1) {
      if (partition.labels[triangle] === code) triangles.push(triangle);
    }
    if (triangles.length === 0) {
      return { ok: false, message: `${occupancyId} has no continuous ${role} region.` };
    }
    const mesh = extract(positions, indices, triangles);
    return {
      ok: true,
      region: { occupancyId, regionId, role, positions: mesh.positions, indices: mesh.indices, triangles: triangles.length },
    };
  }
  const component = componentTriangles(occupancyId, regionId, positions, indices);
  if (component === null) {
    return {
      ok: false,
      message: `${regionId} is not a surface region of ${occupancyId}. Use null, a role, or ${occupancyId}:region:N.`,
    };
  }
  if (component.length === 0) {
    return { ok: false, message: `${regionId} is outside the components of ${occupancyId}.` };
  }
  const mesh = extract(positions, indices, component);
  return {
    ok: true,
    region: {
      occupancyId,
      regionId,
      role: "component",
      positions: mesh.positions,
      indices: mesh.indices,
      triangles: component.length,
    },
  };
}
