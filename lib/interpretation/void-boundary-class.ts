/**
 * Read-only classification of the stored void boundary against the refined morphology.
 * The void mesh and the cluster meshes are not written.
 */

export const VOID_BOUNDARY_CLASS_CONTRACT = "interpretation-void-boundary-class-v1" as const;

export const BOUNDARY_CLASSES = [
  "enclosure",
  "missing-overhead",
  "exposed-lateral",
  "opening",
  "outdoor",
  "unresolved",
] as const;

export type BoundaryClass = (typeof BOUNDARY_CLASSES)[number];

export type ZoneSample = {
  id: string;
  ring: readonly { x: number; z: number }[];
  outdoor: boolean;
  conflict: boolean;
};

export type BoundaryLayer = {
  positions: Float32Array;
  indices: Uint32Array;
};

export type VoidBoundaryClassification = {
  contract: typeof VOID_BOUNDARY_CLASS_CONTRACT;
  areaSf: Record<BoundaryClass | "floor", number>;
  lobbyAreaSf: Record<BoundaryClass | "floor", number>;
  unresolved: string[];
  layers: Record<BoundaryClass, BoundaryLayer>;
};

const CELL = 4;
const ENCLOSURE_FT = 5;
const OPENING_FT = 14;

function emptyAreas(): Record<BoundaryClass | "floor", number> {
  return {
    enclosure: 0,
    "missing-overhead": 0,
    "exposed-lateral": 0,
    opening: 0,
    outdoor: 0,
    unresolved: 0,
    floor: 0,
  };
}

function insideRing(ring: readonly { x: number; z: number }[], x: number, z: number) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[index];
    const b = ring[previous];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z + 1e-12) + a.x) inside = !inside;
  }
  return inside;
}

function zoneGrid(zones: readonly ZoneSample[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const zone of zones) {
    for (const point of zone.ring) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z);
      maxZ = Math.max(maxZ, point.z);
    }
  }
  const originX = minX - CELL;
  const originZ = minZ - CELL;
  const columns = Math.max(1, Math.ceil((maxX - minX) / CELL) + 3);
  const rows = Math.max(1, Math.ceil((maxZ - minZ) / CELL) + 3);
  const indoor = new Uint8Array(columns * rows);
  const outdoor = new Uint8Array(columns * rows);
  const conflict = new Uint8Array(columns * rows);
  const at = (x: number, z: number) => {
    const ix = Math.floor((x - originX) / CELL);
    const iz = Math.floor((z - originZ) / CELL);
    if (ix < 0 || iz < 0 || ix >= columns || iz >= rows) return -1;
    return iz * columns + ix;
  };
  for (const zone of zones) {
    let z0 = Infinity;
    let z1 = -Infinity;
    let x0 = Infinity;
    let x1 = -Infinity;
    for (const point of zone.ring) {
      z0 = Math.min(z0, point.z);
      z1 = Math.max(z1, point.z);
      x0 = Math.min(x0, point.x);
      x1 = Math.max(x1, point.x);
    }
    for (let z = z0 + CELL * 0.5; z <= z1; z += CELL) {
      for (let x = x0 + CELL * 0.5; x <= x1; x += CELL) {
        if (!insideRing(zone.ring, x, z)) continue;
        const index = at(x, z);
        if (index < 0) continue;
        if (zone.outdoor) outdoor[index] = 1;
        else indoor[index] = 1;
        if (zone.conflict) conflict[index] = 1;
      }
    }
  }
  return {
    read(x: number, z: number) {
      const index = at(x, z);
      if (index < 0) return { indoor: false, outdoor: false, conflict: false };
      return { indoor: indoor[index] === 1, outdoor: outdoor[index] === 1, conflict: conflict[index] === 1 };
    },
  };
}

function nearestDistance(samples: ReadonlyMap<string, number[]>, x: number, y: number, z: number) {
  const ix = Math.floor(x / CELL);
  const iy = Math.floor(y / CELL);
  const iz = Math.floor(z / CELL);
  let best = Infinity;
  const visit = (radius: number) => {
    for (let dz = -radius; dz <= radius; dz += 1) {
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== radius && radius !== 0) continue;
          const bin = samples.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
          if (!bin) continue;
          for (let index = 0; index < bin.length; index += 3) {
            const distance = Math.hypot(x - bin[index], y - bin[index + 1], z - bin[index + 2]);
            if (distance < best) best = distance;
          }
        }
      }
    }
  };
  for (let radius = 0; radius <= 4 && best > ENCLOSURE_FT; radius += 1) visit(radius);
  return best;
}

function pushTriangle(target: number[], ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  target.push(ax, ay, az, bx, by, bz, cx, cy, cz);
}

export function classifyVoidBoundary(input: {
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array | null;
  samples: ReadonlyMap<string, number[]>;
  zones: readonly ZoneSample[];
  lobbyZoneIds: readonly string[];
}): VoidBoundaryClassification {
  const grid = zoneGrid(input.zones);
  const lobby = input.zones.filter((zone) => input.lobbyZoneIds.includes(zone.id));
  const area = emptyAreas();
  const lobbyArea = emptyAreas();
  const buckets: Record<BoundaryClass, number[]> = {
    enclosure: [],
    "missing-overhead": [],
    "exposed-lateral": [],
    opening: [],
    outdoor: [],
    unresolved: [],
  };
  const positions = input.positions;
  const indices = input.indices;
  const normals = input.normals;
  for (let face = 0; face < indices.length; face += 3) {
    const ia = indices[face] * 3;
    const ib = indices[face + 1] * 3;
    const ic = indices[face + 2] * 3;
    const ax = positions[ia];
    const ay = positions[ia + 1];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const by = positions[ib + 1];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cy = positions[ic + 1];
    const cz = positions[ic + 2];
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const span = Math.hypot(nx, ny, nz);
    const faceArea = span * 0.5;
    if (!(faceArea > 0.4)) continue;
    let upx = nx / span;
    let upy = ny / span;
    let upz = nz / span;
    if (normals && normals.length >= ic + 3) {
      const sx = normals[ia] + normals[ib] + normals[ic];
      const sy = normals[ia + 1] + normals[ib + 1] + normals[ic + 1];
      const sz = normals[ia + 2] + normals[ib + 2] + normals[ic + 2];
      const sl = Math.hypot(sx, sy, sz);
      if (sl > 1e-6) {
        upx = sx / sl;
        upy = sy / sl;
        upz = sz / sl;
      }
    }
    const x = (ax + bx + cx) / 3;
    const y = (ay + by + cy) / 3;
    const z = (az + bz + cz) / 3;
    if (upy < -0.55) {
      area.floor += faceArea;
      if (lobby.some((zone) => insideRing(zone.ring, x, z))) lobbyArea.floor += faceArea;
      continue;
    }
    const distance = nearestDistance(input.samples, x, y, z);
    const place = grid.read(x, z);
    const beyond = grid.read(x + upx * 8, z + upz * 8);
    const seam = place.indoor && place.outdoor;
    const indoor = place.indoor && !place.outdoor;
    const outdoor = place.outdoor && !place.indoor;
    const side = Math.abs(upy) <= 0.6;
    const internalStep = side && indoor && beyond.indoor && !beyond.outdoor;
    let kind: BoundaryClass;
    if (distance < ENCLOSURE_FT) kind = "enclosure";
    else if (seam || place.conflict || (!place.indoor && !place.outdoor)) kind = "unresolved";
    else if (upy > 0.6 && outdoor) kind = "outdoor";
    else if ((upy > 0.6 || internalStep) && indoor) kind = "missing-overhead";
    else if (side && indoor && (distance < OPENING_FT || (beyond.outdoor && !beyond.indoor))) kind = "opening";
    else if (side && indoor) kind = "exposed-lateral";
    else if (outdoor) kind = "outdoor";
    else kind = "unresolved";
    area[kind] += faceArea;
    if (lobby.some((zone) => insideRing(zone.ring, x, z))) lobbyArea[kind] += faceArea;
    pushTriangle(buckets[kind], ax, ay, az, bx, by, bz, cx, cy, cz);
  }
  const layers = {} as Record<BoundaryClass, BoundaryLayer>;
  for (const kind of BOUNDARY_CLASSES) {
    const values = buckets[kind];
    const positionsOut = Float32Array.from(values);
    const indicesOut = new Uint32Array(values.length / 3);
    for (let index = 0; index < indicesOut.length; index += 1) indicesOut[index] = index;
    layers[kind] = { positions: positionsOut, indices: indicesOut };
  }
  return {
    contract: VOID_BOUNDARY_CLASS_CONTRACT,
    areaSf: area,
    lobbyAreaSf: lobbyArea,
    unresolved: [
      "z18 and z19 are claimed by two rooms and hold no cluster. Faces there stay unresolved.",
      "The courtyard zones are a provisional open-sky draft, not an approved decision to leave them uncovered.",
      "The staff and public sides touch. No threshold, screen, or opening is approved on that seam.",
      "Faces outside every zone have no room assignment.",
      "Downward void faces are the floor of the air. They are counted and omitted. The shared floor slab is still provisional.",
    ],
    layers,
  };
}

export function packLayer(layer: BoundaryLayer) {
  const bytes = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
  return {
    positions: layer.positions.length ? bytes(layer.positions) : "",
    indices: layer.indices.length ? bytes(layer.indices) : "",
  };
}
