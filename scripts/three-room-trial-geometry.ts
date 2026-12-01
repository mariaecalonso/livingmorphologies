/**
 * Provisional floor, wall, and room-connection geometry for the three rooms.
 * Reads refined solids, the zoning plate, the zones, and the enclosure reference.
 * Does not write the shared floor, the refined parts, the void cache, or a roof.
 */
import { writeFileSync } from "node:fs";
import { closestOnTriangle } from "@/lib/skill6/geometry";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { readEnclosureReferenceMesh } from "@/lib/interpretation/enclosure-reference";
import { THREE_ROOM_TRIAL_GEOMETRY_CONTRACT } from "@/lib/interpretation/three-room-trial";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { zoneEnvelope } from "@/lib/interpretation/pipeline/constraint-geometry";
import { readDisplayedFloorPlate } from "@/lib/interpretation/pipeline/provisional-model";

const RECORD = "data/interpretation/three-room-trial-geometry.json";
const ZONES = ["z13", "z15", "z14", "z46", "z16", "z17"];
const LOBBY = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"];
const BIOLOGY = [
  "occ-z16--1q", "occ-z16--1r", "occ-z16--1u", "occ-z16--1y", "occ-z16--1z", "occ-z16--21", "occ-z16--22", "occ-z16--23",
  "occ-z17--26", "occ-z17--27", "occ-z17--29", "occ-z17--2b", "occ-z17--2c", "occ-z17--2e", "occ-z17--2f", "occ-z17--2g", "occ-z17--2h", "occ-z17--2i", "occ-z17--2j", "occ-z17--2k",
];

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function inside(ring: { x: number; z: number }[], x: number, z: number) {
  let hit = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[index];
    const b = ring[previous];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z + 1e-12) + a.x) hit = !hit;
  }
  return hit;
}

async function main() {
  const plate = await readDisplayedFloorPlate();
  if ("missing" in plate) throw new Error(plate.missing);
  const floorPositions = floats(plate.positions);
  const floorIndices = indicesOf(plate.indices);
  const envelopes = ZONES.flatMap((id) => {
    const envelope = zoneEnvelope(id);
    return envelope ? [envelope] : [];
  });
  const inZone = (x: number, z: number) => envelopes.some((envelope) => inside(envelope.polygon, x, z));
  const cell = 8;
  const buckets = new Map<string, number[]>();
  for (let triangle = 0; triangle < floorIndices.length; triangle += 3) {
    const ids = [floorIndices[triangle], floorIndices[triangle + 1], floorIndices[triangle + 2]];
    const xs = ids.map((id) => floorPositions[id * 3]);
    const zs = ids.map((id) => floorPositions[id * 3 + 2]);
    for (let ix = Math.floor(Math.min(...xs) / cell); ix <= Math.floor(Math.max(...xs) / cell); ix += 1) {
      for (let iz = Math.floor(Math.min(...zs) / cell); iz <= Math.floor(Math.max(...zs) / cell); iz += 1) {
        const key = `${ix}:${iz}`;
        const list = buckets.get(key) ?? [];
        list.push(triangle);
        buckets.set(key, list);
      }
    }
  }
  const nearestFloor = (x: number, z: number) => {
    let best = 1e9;
    let point = { x, y: 0.45, z };
    const ix = Math.floor(x / cell);
    const iz = Math.floor(z / cell);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        for (const triangle of buckets.get(`${ix + dx}:${iz + dz}`) ?? []) {
          const a = floorIndices[triangle];
          const b = floorIndices[triangle + 1];
          const c = floorIndices[triangle + 2];
          const hit = closestOnTriangle(
            [x, 0, z],
            [floorPositions[a * 3], 0, floorPositions[a * 3 + 2]],
            [floorPositions[b * 3], 0, floorPositions[b * 3 + 2]],
            [floorPositions[c * 3], 0, floorPositions[c * 3 + 2]],
          );
          const gap = Math.hypot(hit[0] - x, hit[2] - z);
          if (gap < best) {
            best = gap;
            point = { x: hit[0], y: floorPositions[a * 3 + 1], z: hit[2] };
          }
        }
      }
    }
    return { gap: best, point };
  };

  const exterior = readEnclosureReferenceMesh("exterior");
  const shell: { x: number; z: number; roof: boolean }[] = [];
  for (let triangle = 0; triangle < exterior.indices.length; triangle += 3) {
    const ids = [exterior.indices[triangle], exterior.indices[triangle + 1], exterior.indices[triangle + 2]];
    const p = ids.map((id) => [exterior.positions[id * 3], exterior.positions[id * 3 + 1], exterior.positions[id * 3 + 2]]);
    const cx = (p[0][0] + p[1][0] + p[2][0]) / 3;
    const cy = (p[0][1] + p[1][1] + p[2][1]) / 3;
    const cz = (p[0][2] + p[1][2] + p[2][2]) / 3;
    if (!inZone(cx, cz) || cy > 16) continue;
    const ux = p[1][0] - p[0][0];
    const uy = p[1][1] - p[0][1];
    const uz = p[1][2] - p[0][2];
    const vx = p[2][0] - p[0][0];
    const vy = p[2][1] - p[0][1];
    const vz = p[2][2] - p[0][2];
    const ny = ux * vz - uz * vx;
    const nx = uy * vz - uz * vy;
    const nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    shell.push({ x: cx, z: cz, roof: ny / length > 0.4 });
  }
  const underWall = (x: number, z: number) => {
    let wall = 1e9;
    let roof = 1e9;
    for (const sample of shell) {
      const gap = Math.hypot(sample.x - x, sample.z - z);
      if (sample.roof) roof = Math.min(roof, gap);
      else wall = Math.min(wall, gap);
    }
    return wall < 40 || roof > wall;
  };

  const positions: number[] = [];
  const indices: number[] = [];
  const push = (x: number, y: number, z: number) => {
    const index = positions.length / 3;
    positions.push(x, y, z);
    return index;
  };
  const quad = (a: number[], b: number[], c: number[], d: number[]) => {
    const ia = push(a[0], a[1], a[2]);
    const ib = push(b[0], b[1], b[2]);
    const ic = push(c[0], c[1], c[2]);
    const id = push(d[0], d[1], d[2]);
    indices.push(ia, ib, ic, ia, ic, id);
  };

  let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
  for (const envelope of envelopes) {
    for (const point of envelope.polygon) {
      minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z); maxZ = Math.max(maxZ, point.z);
    }
  }
  let floorFills = 0;
  for (let x = minX; x <= maxX && floorFills < 280; x += 8) {
    for (let z = minZ; z <= maxZ && floorFills < 280; z += 8) {
      if (!inZone(x, z)) continue;
      const found = nearestFloor(x, z);
      if (found.gap < 5 || found.gap > 24) continue;
      quad([x - 3.6, 0.45, z - 3.6], [x + 3.6, 0.45, z - 3.6], [x + 3.6, 0.45, z + 3.6], [x - 3.6, 0.45, z + 3.6]);
      floorFills += 1;
    }
  }

  const biologyGrid = new Map<string, number[]>();
  const addBiology = (x: number, y: number, z: number) => {
    const key = `${Math.floor(x / 4)}:${Math.floor(z / 4)}`;
    const list = biologyGrid.get(key) ?? [];
    if (list.length < 8) list.push(x, y, z);
    biologyGrid.set(key, list);
  };
  let wallPanels = 0;
  let connections = 0;
  const solids = [...LOBBY, ...BIOLOGY].map((id) => {
    const part = readSmoothedPart(id);
    return { id, room: LOBBY.includes(id) ? "lobby" : "biology", positions: floats(part.positions), indices: indicesOf(part.indices) };
  });
  for (const solid of solids) {
    if (solid.room !== "biology") continue;
    for (let vertex = 0; vertex < solid.positions.length; vertex += 24) {
      const y = solid.positions[vertex + 1];
      if (y < 2 || y > 12) continue;
      addBiology(solid.positions[vertex], y, solid.positions[vertex + 2]);
    }
  }
  for (const solid of solids) {
    const clusters = new Map<string, { x: number; y: number; z: number; n: number }>();
    for (let vertex = 0; vertex < solid.positions.length; vertex += 9) {
      const x = solid.positions[vertex];
      const y = solid.positions[vertex + 1];
      const z = solid.positions[vertex + 2];
      if (y < 0.5 || y > 6 || !inZone(x, z)) continue;
      const found = nearestFloor(x, z);
      if (found.gap > 2.8) continue;
      const key = `${Math.floor(x / 5)}:${Math.floor(z / 5)}`;
      const cluster = clusters.get(key) ?? { x: 0, y: 0, z: 0, n: 0 };
      cluster.x += x; cluster.y += y; cluster.z += z; cluster.n += 1;
      clusters.set(key, cluster);
    }
    for (const cluster of clusters.values()) {
      if (cluster.n < 2 || wallPanels >= 220) continue;
      const x = cluster.x / cluster.n;
      const y = Math.min(12, cluster.y / cluster.n);
      const z = cluster.z / cluster.n;
      if (y < 0.55 || y > 11) continue;
      if (y > 8 && !underWall(x, z)) continue;
      const found = nearestFloor(x, z);
      if (found.gap > 3) continue;
      quad(
        [found.point.x - 0.8, 0.45, found.point.z],
        [found.point.x + 0.8, 0.45, found.point.z],
        [x + 0.8, y, z],
        [x - 0.8, y, z],
      );
      wallPanels += 1;
    }
    if (solid.room !== "lobby") continue;
    for (let vertex = 0; vertex < solid.positions.length && connections < 48; vertex += 36) {
      const x = solid.positions[vertex];
      const y = solid.positions[vertex + 1];
      const z = solid.positions[vertex + 2];
      if (y < 2 || y > 12 || !inZone(x, z)) continue;
      const ix = Math.floor(x / 4);
      const iz = Math.floor(z / 4);
      let best = 4;
      let target: number[] | null = null;
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const list = biologyGrid.get(`${ix + dx}:${iz + dz}`) ?? [];
          for (let item = 0; item < list.length; item += 3) {
            const gap = Math.hypot(list[item] - x, list[item + 2] - z);
            const rise = Math.abs(list[item + 1] - y);
            if (gap < best && gap > 0.35 && rise < 4) {
              best = gap;
              target = [list[item], list[item + 1], list[item + 2]];
            }
          }
        }
      }
      if (!target || !inZone((x + target[0]) / 2, (z + target[2]) / 2)) continue;
      quad([x, y, z], [x, Math.max(0.45, y - 1.2), z], [target[0], Math.max(0.45, target[1] - 1.2), target[2]], [target[0], target[1], target[2]]);
      connections += 1;
    }
  }

  const mesh = encodeMesh(Float32Array.from(positions), Uint32Array.from(indices));
  writeFileSync(RECORD, JSON.stringify({
    contract: THREE_ROOM_TRIAL_GEOMETRY_CONTRACT,
    status: "provisional",
    approved: false,
    acceptedModel: false,
    exteriorRoof: "excluded",
    enclosureReference: "interpretation-enclosure-reference-v1",
    voidStanding: "pose-unverified",
    hubOccupancyIds: [],
    counts: { floorFills, wallPanels, connections, enclosureSamples: shell.length },
    notes: [
      "Floor fills cover plate gaps inside the six zones. The shared floor file is unchanged.",
      "Wall panels drop morphological feet onto that floor. They are not an exterior wall.",
      "Connections join lobby solids to biology solids where the gap is under 4 ft and below 12 ft. The Hub receives no new cluster.",
      "The enclosure exterior is the reference. Roof faces are excluded. The void shell remains unverified.",
    ],
    elements: [{
      id: "three-room-trial:floor-walls-connections",
      note: "Provisional floor continuity, wall-to-floor panels, and lobby-to-biology connections.",
      ...mesh,
    }],
  }, null, 2));
  console.log({ floorFills, wallPanels, connections, triangles: mesh.triangles, enclosureSamples: shell.length });
}

main();
