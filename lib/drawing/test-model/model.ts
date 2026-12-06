import type { Bounds, MorphElement, PreviewModel, ZoneVolume } from "@/lib/slicing/types";

export const TEST_ASSEMBLY_ID = "drawing-lab-test";
export const TEST_MODEL_LABEL = "Drawing Lab Test Model";
export type TestRevision = "v1" | "v2";
export const TEST_REVISION_IDS: Record<TestRevision, string> = {
  v1: "preview:drawing-lab-test:2026-11-30T00:00:00.000Z:synthetic:v1",
  v2: "preview:drawing-lab-test:2026-11-30T00:00:01.000Z:synthetic:v2",
};
export const TEST_STAMPS: Record<TestRevision, string> = {
  v1: "2026-11-30T00:00:00.000Z",
  v2: "2026-11-30T00:00:01.000Z",
};
/** Live test geometry. v1 remains readable so earlier drawing artifacts stay valid. */
export const TEST_SOURCE_REVISION = TEST_REVISION_IDS.v2;
export const TEST_STAMP = TEST_STAMPS.v2;
const DOOR_HALF: Record<TestRevision, number> = { v1: 2.4, v2: 3.1 };

export type OccupiedVoid = {
  id: string;
  use: string;
  element: MorphElement;
};

export type CurvedSurface = {
  id: string;
  depth: "near" | "far";
  element: MorphElement;
};

export type TestArchitecturalModel = {
  preview: PreviewModel;
  enclosure: MorphElement;
  occupied: OccupiedVoid[];
  surfaces: CurvedSurface[];
  openings: { id: string; kind: "door" | "window"; note: string }[];
};

type Mesh = { positions: number[]; indices: number[] };

const SEGMENTS = 20;
const BANDS = 8;

function addQuad(mesh: Mesh, a: number, b: number, c: number, d: number) {
  mesh.indices.push(a, b, c, a, c, d);
}

function elementOf(id: string, zoneId: string, programLabel: string, solidKind: MorphElement["solidKind"], mesh: Mesh, plan?: MorphElement["plan"]): MorphElement {
  const positions = Float32Array.from(mesh.positions);
  return { id, zoneId, programLabel, solidKind, positions, indices: Uint32Array.from(mesh.indices), bounds: boundsOf(positions), plan };
}

function boundsOf(positions: Float32Array): Bounds {
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let index = 0; index < positions.length; index += 3) {
    bounds.minX = Math.min(bounds.minX, positions[index]);
    bounds.maxX = Math.max(bounds.maxX, positions[index]);
    bounds.minY = Math.min(bounds.minY, positions[index + 1]);
    bounds.maxY = Math.max(bounds.maxY, positions[index + 1]);
    bounds.minZ = Math.min(bounds.minZ, positions[index + 2]);
    bounds.maxZ = Math.max(bounds.maxZ, positions[index + 2]);
  }
  return bounds;
}

function lobe(angle: number) {
  return 1 + 0.16 * Math.sin(3 * angle) + 0.07 * Math.sin(5 * angle + 0.6);
}

function planPoint(angle: number, rx: number, rz: number) {
  const scale = lobe(angle);
  return { x: Math.cos(angle) * rx * scale, z: Math.sin(angle) * rz * scale };
}

function insideOrganic(x: number, z: number, rx: number, rz: number) {
  const angle = Math.atan2(z, x);
  const edge = planPoint(angle, rx, rz);
  const reach = Math.hypot(edge.x, edge.z);
  return Math.hypot(x, z) <= reach + 1e-6;
}

/** Closed organic shell. The inner surface is the occupied void of the same solid. */
function organicShell(cx: number, cz: number, rx: number, rz: number, y0: number, y1: number, inner: number): Mesh {
  const mesh: Mesh = { positions: [], indices: [] };
  const rings: number[][] = [];
  for (let band = 0; band <= BANDS; band += 1) {
    const t = band / BANDS;
    const y = y0 + (y1 - y0) * t;
    const bulge = 0.72 + 0.28 * Math.sin(Math.PI * t);
    const ring: number[] = [];
    for (let step = 0; step < SEGMENTS; step += 1) {
      const point = planPoint((step / SEGMENTS) * Math.PI * 2, rx * bulge, rz * bulge);
      const outer = mesh.positions.length / 3;
      mesh.positions.push(cx + point.x, y, cz + point.z);
      const innerIndex = mesh.positions.length / 3;
      mesh.positions.push(cx + point.x * inner, y, cz + point.z * inner);
      ring.push(outer, innerIndex);
    }
    rings.push(ring);
  }
  for (let band = 0; band < BANDS; band += 1) {
    for (let step = 0; step < SEGMENTS; step += 1) {
      const next = (step + 1) % SEGMENTS;
      const a = rings[band][step * 2];
      const b = rings[band][next * 2];
      const c = rings[band + 1][next * 2];
      const d = rings[band + 1][step * 2];
      addQuad(mesh, a, b, c, d);
      const ai = rings[band][step * 2 + 1];
      const bi = rings[band][next * 2 + 1];
      const ci = rings[band + 1][next * 2 + 1];
      const di = rings[band + 1][step * 2 + 1];
      addQuad(mesh, ai, di, ci, bi);
    }
  }
  cap(mesh, rings[0], y0, true);
  cap(mesh, rings[BANDS], y1, false);
  return mesh;
}

function cap(mesh: Mesh, ring: number[], y: number, bottom: boolean) {
  const outerCenter = mesh.positions.length / 3;
  const innerCenter = outerCenter + 1;
  let ox = 0;
  let oz = 0;
  let ix = 0;
  let iz = 0;
  for (let step = 0; step < SEGMENTS; step += 1) {
    ox += mesh.positions[ring[step * 2] * 3];
    oz += mesh.positions[ring[step * 2] * 3 + 2];
    ix += mesh.positions[ring[step * 2 + 1] * 3];
    iz += mesh.positions[ring[step * 2 + 1] * 3 + 2];
  }
  mesh.positions.push(ox / SEGMENTS, y, oz / SEGMENTS, ix / SEGMENTS, y, iz / SEGMENTS);
  for (let step = 0; step < SEGMENTS; step += 1) {
    const next = (step + 1) % SEGMENTS;
    const a = ring[step * 2];
    const b = ring[next * 2];
    const ai = ring[step * 2 + 1];
    const bi = ring[next * 2 + 1];
    if (bottom) {
      mesh.indices.push(outerCenter, b, a, innerCenter, ai, bi);
    } else {
      mesh.indices.push(outerCenter, a, b, innerCenter, bi, ai);
    }
  }
}

function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Mesh {
  const mesh: Mesh = { positions: [], indices: [] };
  const corners = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  for (const corner of corners) mesh.positions.push(...corner);
  const faces = [
    [0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [3, 2, 6, 7], [0, 3, 7, 4], [1, 5, 6, 2],
  ];
  for (const face of faces) addQuad(mesh, face[0], face[1], face[2], face[3]);
  return mesh;
}

function door(x: number, y: number, z: number, halfWidth: number) {
  return z < -16 && Math.abs(x) < halfWidth && y > 0.4 && y < 8;
}

function window(x: number, y: number, z: number) {
  return x > 16 && Math.abs(z) < 2.6 && y > 13 && y < 17.2;
}

function enclosureMesh(doorHalf: number): Mesh {
  const mesh: Mesh = { positions: [], indices: [] };
  const rx = 22;
  const rz = 16;
  const y0 = 0;
  const y1 = 24;
  const bands = 10;
  const grid: number[][] = [];
  for (let band = 0; band <= bands; band += 1) {
    const y = y0 + ((y1 - y0) * band) / bands;
    const row: number[] = [];
    for (let step = 0; step < SEGMENTS; step += 1) {
      const point = planPoint((step / SEGMENTS) * Math.PI * 2, rx, rz);
      row.push(mesh.positions.length / 3);
      mesh.positions.push(point.x, y, point.z);
    }
    grid.push(row);
  }
  for (let band = 0; band < bands; band += 1) {
    const y = y0 + ((y1 - y0) * (band + 0.5)) / bands;
    for (let step = 0; step < SEGMENTS; step += 1) {
      const next = (step + 1) % SEGMENTS;
      const ax = mesh.positions[grid[band][step] * 3];
      const az = mesh.positions[grid[band][step] * 3 + 2];
      const bx = mesh.positions[grid[band][next] * 3];
      const bz = mesh.positions[grid[band][next] * 3 + 2];
      const x = (ax + bx) / 2;
      const z = (az + bz) / 2;
      if (door(x, y, z, doorHalf) || window(x, y, z)) continue;
      addQuad(mesh, grid[band][step], grid[band][next], grid[band + 1][next], grid[band + 1][step]);
    }
  }
  const top = grid[bands];
  const center = mesh.positions.length / 3;
  mesh.positions.push(0, y1, 0);
  for (let step = 0; step < SEGMENTS; step += 1) {
    const next = (step + 1) % SEGMENTS;
    mesh.indices.push(center, top[step], top[next]);
  }
  return mesh;
}

function curvedSurface(z0: number, z1: number, y0: number, y1: number, x0: number, x1: number): Mesh {
  const mesh: Mesh = { positions: [], indices: [] };
  const rows = 6;
  const cols = 8;
  const indexAt = (row: number, col: number) => row * (cols + 1) + col;
  for (let row = 0; row <= rows; row += 1) {
    const v = row / rows;
    const y = y0 + (y1 - y0) * v;
    for (let col = 0; col <= cols; col += 1) {
      const u = col / cols;
      const x = x0 + (x1 - x0) * u;
      const bow = Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
      const z = z0 + (z1 - z0) * bow;
      mesh.positions.push(x, y, z);
    }
  }
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      addQuad(mesh, indexAt(row, col), indexAt(row, col + 1), indexAt(row + 1, col + 1), indexAt(row + 1, col));
    }
  }
  return mesh;
}

function cellsOf(rx: number, rz: number, y: number) {
  const cells: { ix: number; iz: number }[] = [];
  const reach = Math.ceil(Math.max(rx, rz) * 1.2);
  for (let ix = -reach; ix <= reach; ix += 1) {
    for (let iz = -reach; iz <= reach; iz += 1) {
      const x = (ix + 0.5) * 2;
      const z = (iz + 0.5) * 2;
      if (insideOrganic(x, z, rx, rz)) cells.push({ ix, iz });
    }
  }
  return { cells, y };
}

function slabPiece(id: string, zoneId: string, programLabel: string, cells: { ix: number; iz: number }[], y: number): MorphElement {
  const mesh: Mesh = { positions: [], indices: [] };
  const y1 = y + 0.45;
  for (const cell of cells) {
    const x0 = cell.ix * 2;
    const x1 = x0 + 2;
    const z0 = cell.iz * 2;
    const z1 = z0 + 2;
    const base = mesh.positions.length / 3;
    mesh.positions.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1, x0, y1, z0, x1, y1, z0, x1, y1, z1, x0, y1, z1);
    addQuad(mesh, base, base + 1, base + 2, base + 3);
    addQuad(mesh, base + 4, base + 7, base + 6, base + 5);
    addQuad(mesh, base, base + 4, base + 5, base + 1);
    addQuad(mesh, base + 3, base + 2, base + 6, base + 7);
    addQuad(mesh, base, base + 3, base + 7, base + 4);
    addQuad(mesh, base + 1, base + 5, base + 6, base + 2);
  }
  return elementOf(id, zoneId, programLabel, "ground-slab", mesh, { cellFt: 2, y0: y, y1, cells });
}

function zone(id: string, points: [number, number][], baseFt: number, heightFt: number): ZoneVolume {
  return { id, points: points.map(([x, z]) => ({ x, z })), baseFt, heightFt };
}

const cached = new Map<TestRevision, TestArchitecturalModel>();

/** One deterministic building. v2 widens the south door. The clusters stay the same. */
export function buildTestModel(revision: TestRevision = "v2"): TestArchitecturalModel {
  const stored = cached.get(revision);
  if (stored) return stored;
  const lobby = elementOf("test-lobby", "z-lobby", "public-lobby", "cluster", organicShell(-9, -2, 6.5, 5.2, 0.45, 10.5, 0.55));
  const studio = elementOf("test-studio", "z-studio", "design-studio", "cluster", organicShell(9, 3, 7.2, 5.4, 0.45, 10.8, 0.55));
  const gallery = elementOf("test-gallery", "z-gallery", "exhibition", "cluster", organicShell(0, -1, 5.4, 4.4, 12.45, 20.5, 0.58));
  const lower = cellsOf(18, 13, 0);
  const upper = cellsOf(10, 8, 12);
  const lowerGroups = new Map<string, { ix: number; iz: number }[]>([["z-lobby", []], ["z-studio", []], ["rest", []]]);
  for (const cell of lower.cells) {
    const x = (cell.ix + 0.5) * 2;
    const z = (cell.iz + 0.5) * 2;
    const key = x < -2 ? "z-lobby" : x > 2 ? "z-studio" : "rest";
    lowerGroups.get(key)?.push(cell);
  }
  const slabs = [
    slabPiece("test-slab-l1-lobby", "z-lobby", "public-lobby", lowerGroups.get("z-lobby") ?? [], 0),
    slabPiece("test-slab-l1-studio", "z-studio", "design-studio", lowerGroups.get("z-studio") ?? [], 0),
    slabPiece("test-slab-l1-circulation", "z-circulation", "circulation", lowerGroups.get("rest") ?? [], 0),
    slabPiece("test-slab-l2-gallery", "z-gallery", "exhibition", upper.cells, 12),
  ];
  const near = elementOf("test-surface-near", "z-depth", "depth", "cluster", curvedSurface(-1, 8, 6, 14, -4, 12));
  const far = elementOf("test-surface-far", "z-depth", "depth", "cluster", curvedSurface(5, 14, 7, 15, -6, 6));
  const elements = [lobby, studio, gallery, ...slabs, near, far];
  const bounds = elements.reduce((total, item) => ({
    minX: Math.min(total.minX, item.bounds.minX),
    maxX: Math.max(total.maxX, item.bounds.maxX),
    minY: Math.min(total.minY, item.bounds.minY),
    maxY: Math.max(total.maxY, item.bounds.maxY),
    minZ: Math.min(total.minZ, item.bounds.minZ),
    maxZ: Math.max(total.maxZ, item.bounds.maxZ),
  }), elements[0].bounds);
  const zones = [
    zone("z-lobby", [[-18, -10], [-2, -10], [-2, 6], [-18, 6]], 0, 12),
    zone("z-studio", [[2, -4], [18, -4], [18, 12], [2, 12]], 0, 12),
    zone("z-gallery", [[-8, -8], [8, -8], [8, 6], [-8, 6]], 12, 10),
    zone("z-circulation", [[-2, -4], [2, -4], [2, 8], [-2, 8]], 0, 12),
  ];
  const preview: PreviewModel = {
    sourceKind: "preview",
    assemblyId: TEST_ASSEMBLY_ID,
    assemblyUpdatedAt: TEST_STAMPS[revision],
    morphologyContract: "drawing-lab-test-model-v1",
    morphologyRef: `synthetic-${revision}`,
    sourceRevision: TEST_REVISION_IDS[revision],
    finalEnclosedModelRevisionId: null,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    elements,
    zones,
    rooms: [
      { roomId: "test-lobby", zoneIds: ["z-lobby"] },
      { roomId: "test-studio", zoneIds: ["z-studio"] },
      { roomId: "test-gallery", zoneIds: ["z-gallery"] },
    ],
    bounds,
    anchor: {
      x: (bounds.minX + bounds.maxX) / 2,
      y: (bounds.minY + bounds.maxY) / 2,
      z: (bounds.minZ + bounds.maxZ) / 2,
    },
  };
  const inner = (id: string, use: string, zoneId: string, cx: number, cz: number, rx: number, rz: number, y0: number, y1: number) => ({
    id,
    use,
    element: elementOf(id, zoneId, use, "cluster", organicShell(cx, cz, rx * 0.55, rz * 0.55, y0, y1, 0.02)),
  });
  const built: TestArchitecturalModel = {
    preview,
    enclosure: elementOf("test-enclosure", "z-enclosure", "enclosure", "cluster", enclosureMesh(DOOR_HALF[revision])),
    occupied: [
      inner("void-lobby", "public-lobby", "z-lobby", -9, -2, 6.5, 5.2, 0.45, 10.5),
      inner("void-studio", "design-studio", "z-studio", 9, 3, 7.2, 5.4, 0.45, 10.8),
      inner("void-gallery", "exhibition", "z-gallery", 0, -1, 5.4, 4.4, 12.45, 20.5),
      { id: "void-corridor", use: "circulation", element: elementOf("void-corridor", "z-circulation", "circulation", "cluster", box(-2, 0.5, -2, 8, 7.5, 4)) },
      { id: "void-stair", use: "circulation", element: elementOf("void-stair", "z-circulation", "circulation", "cluster", box(-1.5, 0.5, 5, 2.5, 12.4, 9)) },
    ],
    surfaces: [
      { id: "surface-near", depth: "near", element: near },
      { id: "surface-far", depth: "far", element: far },
    ],
    openings: [
      { id: "door-south", kind: "door", note: `South enclosure opening, level 1, ${DOOR_HALF[revision] * 2} ft wide, from 0.4 ft to 8 ft.` },
      { id: "window-east", kind: "window", note: "East enclosure opening, level 2, from 13 ft to 17.2 ft." },
    ],
  };
  cached.set(revision, built);
  return built;
}
