import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readEnclosureReferenceMesh } from "@/lib/interpretation/enclosure-reference";
import { openSkyZones, pointInsideRing, zoneEnvelope } from "@/lib/interpretation/pipeline/constraint-geometry";
import { extrudeFloor, type ChunkFloor } from "@/lib/interpretation/reformation/floor";
import { writeObj } from "@/lib/interpretation/reformation/extract";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const VOXEL = 1;
const LEDGE_FT = 3;
const FEATHER_FT = 5;

const decisions = readFileSync(path.join(ROOT, "data", "interpretation", "studio-block-decisions.md"), "utf8");
if (!decisions.includes("a ledge of at most 3 ft") || !decisions.includes("keep the cut at the enclosure outline")) {
  throw new Error("studio-block-decisions.md does not contain the stage 4 floor rules.");
}

type Grid = { originX: number; originZ: number; nx: number; nz: number };

function indexOf(grid: Grid, x: number, z: number) {
  const ix = Math.floor((x - grid.originX) / VOXEL);
  const iz = Math.floor((z - grid.originZ) / VOXEL);
  if (ix < 0 || iz < 0 || ix >= grid.nx || iz >= grid.nz) return -1;
  return ix + grid.nx * iz;
}

function dilate(source: Uint8Array, grid: Grid, feet: number) {
  const steps = Math.round(feet / VOXEL);
  const dist = new Int16Array(source.length).fill(-1);
  const queue: number[] = [];
  for (let index = 0; index < source.length; index += 1) {
    if (!source[index]) continue;
    dist[index] = 0;
    queue.push(index);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    if (dist[current] >= steps) continue;
    const x = current % grid.nx;
    const z = Math.floor(current / grid.nx);
    const neighbors = [x > 0 ? current - 1 : -1, x + 1 < grid.nx ? current + 1 : -1, z > 0 ? current - grid.nx : -1, z + 1 < grid.nz ? current + grid.nx : -1];
    for (const next of neighbors) {
      if (next < 0 || dist[next] >= 0) continue;
      dist[next] = dist[current] + 1;
      queue.push(next);
    }
  }
  const out = new Uint8Array(source.length);
  for (let index = 0; index < source.length; index += 1) if (dist[index] >= 0) out[index] = 1;
  return out;
}

function flood(domain: Uint8Array, seeds: Uint8Array, grid: Grid) {
  const reached = new Uint8Array(domain.length);
  const queue: number[] = [];
  for (let index = 0; index < seeds.length; index += 1) {
    if (!seeds[index] || !domain[index]) continue;
    reached[index] = 1;
    queue.push(index);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    const x = current % grid.nx;
    const z = Math.floor(current / grid.nx);
    const neighbors = [x > 0 ? current - 1 : -1, x + 1 < grid.nx ? current + 1 : -1, z > 0 ? current - grid.nx : -1, z + 1 < grid.nz ? current + grid.nx : -1];
    for (const next of neighbors) {
      if (next < 0 || reached[next] || !domain[next]) continue;
      reached[next] = 1;
      queue.push(next);
    }
  }
  return reached;
}

function growLedge(walls: Uint8Array, blocked: Uint8Array, grid: Grid) {
  const ledge = new Uint8Array(walls.length);
  const dist = new Int16Array(walls.length).fill(-1);
  const queue: number[] = [];
  for (let index = 0; index < walls.length; index += 1) {
    if (!walls[index]) continue;
    dist[index] = 0;
    queue.push(index);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    if (dist[current] >= LEDGE_FT) continue;
    const x = current % grid.nx;
    const z = Math.floor(current / grid.nx);
    const neighbors = [x > 0 ? current - 1 : -1, x + 1 < grid.nx ? current + 1 : -1, z > 0 ? current - grid.nx : -1, z + 1 < grid.nz ? current + grid.nx : -1];
    for (const next of neighbors) {
      if (next < 0 || dist[next] >= 0 || blocked[next]) continue;
      dist[next] = dist[current] + 1;
      if (dist[next] > 0) ledge[next] = 1;
      queue.push(next);
    }
  }
  return ledge;
}

function stampPolygon(mask: Uint8Array, grid: Grid, polygon: { x: number; z: number }[]) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const point of polygon) {
    minX = Math.min(minX, point.x);
    minZ = Math.min(minZ, point.z);
    maxX = Math.max(maxX, point.x);
    maxZ = Math.max(maxZ, point.z);
  }
  const x0 = Math.max(0, Math.floor((minX - grid.originX) / VOXEL));
  const x1 = Math.min(grid.nx - 1, Math.floor((maxX - grid.originX) / VOXEL));
  const z0 = Math.max(0, Math.floor((minZ - grid.originZ) / VOXEL));
  const z1 = Math.min(grid.nz - 1, Math.floor((maxZ - grid.originZ) / VOXEL));
  for (let z = z0; z <= z1; z += 1) {
    const worldZ = grid.originZ + (z + 0.5) * VOXEL;
    for (let x = x0; x <= x1; x += 1) {
      if (pointInsideRing(polygon, grid.originX + (x + 0.5) * VOXEL, worldZ)) mask[x + grid.nx * z] = 1;
    }
  }
}

function evenOdd(rings: [number, number][][], x: number, z: number) {
  let inside = false;
  for (const ring of rings) {
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
      const current = ring[index];
      const prior = ring[previous];
      if ((current[1] > z) !== (prior[1] > z) && x < ((prior[0] - current[0]) * (z - current[1])) / (prior[1] - current[1] + 1e-9) + current[0]) inside = !inside;
    }
  }
  return inside;
}

function stampTriangle(mask: Uint8Array, grid: Grid, ax: number, az: number, bx: number, bz: number, cx: number, cz: number) {
  const minX = Math.min(ax, bx, cx);
  const maxX = Math.max(ax, bx, cx);
  const minZ = Math.min(az, bz, cz);
  const maxZ = Math.max(az, bz, cz);
  const x0 = Math.max(0, Math.floor((minX - grid.originX) / VOXEL));
  const x1 = Math.min(grid.nx - 1, Math.floor((maxX - grid.originX) / VOXEL));
  const z0 = Math.max(0, Math.floor((minZ - grid.originZ) / VOXEL));
  const z1 = Math.min(grid.nz - 1, Math.floor((maxZ - grid.originZ) / VOXEL));
  const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
  if (Math.abs(area) < 1e-4) return;
  for (let z = z0; z <= z1; z += 1) {
    const worldZ = grid.originZ + (z + 0.5) * VOXEL;
    for (let x = x0; x <= x1; x += 1) {
      const worldX = grid.originX + (x + 0.5) * VOXEL;
      const w0 = ((bx - worldX) * (cz - worldZ) - (cx - worldX) * (bz - worldZ)) / area;
      const w1 = ((cx - worldX) * (az - worldZ) - (ax - worldX) * (cz - worldZ)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 >= -0.01 && w1 >= -0.01 && w2 >= -0.01) mask[x + grid.nx * z] = 1;
    }
  }
}

function enclosureMask(grid: Grid) {
  const mesh = readEnclosureReferenceMesh("primary");
  const { positions, indices } = mesh;
  const caps = new Uint8Array(grid.nx * grid.nz);
  let capTriangles = 0;
  for (let face = 0; face < indices.length; face += 3) {
    const a = indices[face] * 3;
    const b = indices[face + 1] * 3;
    const c = indices[face + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const ny = abz * acx - abx * acz;
    const crossesGround = (positions[a + 1] - 1) * (positions[b + 1] - 1) <= 0 || (positions[b + 1] - 1) * (positions[c + 1] - 1) <= 0 || (positions[c + 1] - 1) * (positions[a + 1] - 1) <= 0;
    if (Math.abs(ny) < 0.35 && !crossesGround) continue;
    capTriangles += 1;
    stampTriangle(caps, grid, positions[a], positions[a + 2], positions[b], positions[b + 2], positions[c], positions[c + 2]);
  }
  let filled = 0;
  for (let index = 0; index < caps.length; index += 1) filled += caps[index];
  const outside = new Uint8Array(caps.length);
  const queue: number[] = [];
  const push = (index: number) => {
    if (index < 0 || caps[index] || outside[index]) return;
    outside[index] = 1;
    queue.push(index);
  };
  for (let x = 0; x < grid.nx; x += 1) {
    push(x);
    push(x + grid.nx * (grid.nz - 1));
  }
  for (let z = 0; z < grid.nz; z += 1) {
    push(grid.nx * z);
    push(grid.nx - 1 + grid.nx * z);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    const x = current % grid.nx;
    const z = Math.floor(current / grid.nx);
    if (x > 0) push(current - 1);
    if (x + 1 < grid.nx) push(current + 1);
    if (z > 0) push(current - grid.nx);
    if (z + 1 < grid.nz) push(current + grid.nx);
  }
  const interior = new Uint8Array(caps.length);
  let interiorCells = 0;
  for (let index = 0; index < caps.length; index += 1) {
    if (!outside[index]) {
      interior[index] = 1;
      interiorCells += 1;
    }
  }
  return { interior, filled, interiorCells, capTriangles, closed: interiorCells > filled };
}

function count(mask: Uint8Array) {
  let total = 0;
  for (let index = 0; index < mask.length; index += 1) total += mask[index];
  return total;
}

function wallMask(grid: Grid) {
  const walls = new Uint8Array(grid.nx * grid.nz);
  for (let number = 1; number <= 10; number += 1) {
    const label = String(number).padStart(2, "0");
    const text = readFileSync(path.join(BLOCK, "V3", `component-${label}.obj`), "utf8");
    for (const line of text.split("\n")) {
      if (!line.startsWith("v ")) continue;
      const part = line.trim().split(/\s+/);
      const y = Number(part[2]);
      if (y < -2 || y > 8) continue;
      const index = indexOf(grid, Number(part[1]), Number(part[3]));
      if (index >= 0) walls[index] = 1;
    }
    console.log(`  walls ${label}`);
  }
  return walls;
}

async function main() {
  console.log("stage 4 floor");
  const outline = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: [number, number][][] };
  const rooms = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "room-locations.json"), "utf8")) as { rooms: { roomId: string; zoneIds: string[] }[] };
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  const grow = (x: number, z: number) => {
    minX = Math.min(minX, x);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxZ = Math.max(maxZ, z);
  };
  for (const ring of outline.rings) for (const [x, z] of ring) grow(x, z);
  grow(-70, -586);
  grow(299, 224);
  const grid: Grid = {
    originX: Math.floor(minX) - 2,
    originZ: Math.floor(minZ) - 2,
    nx: Math.ceil(maxX - minX) + 6,
    nz: Math.ceil(maxZ - minZ) + 6,
  };
  console.log(`  grid ${grid.nx} x ${grid.nz}`);
  const f5a = new Uint8Array(grid.nx * grid.nz);
  for (let z = 0; z < grid.nz; z += 1) {
    const worldZ = grid.originZ + (z + 0.5) * VOXEL;
    for (let x = 0; x < grid.nx; x += 1) {
      if (evenOdd(outline.rings, grid.originX + (x + 0.5) * VOXEL, worldZ)) f5a[x + grid.nx * z] = 1;
    }
  }
  const roomsMask = new Uint8Array(grid.nx * grid.nz);
  const roomIds: string[] = [];
  for (const room of rooms.rooms) {
    let stamped = false;
    for (const zoneId of room.zoneIds) {
      const envelope = zoneEnvelope(zoneId);
      if (!envelope || envelope.polygon.length < 3) continue;
      stampPolygon(roomsMask, grid, envelope.polygon);
      stamped = true;
    }
    if (stamped) roomIds.push(room.roomId);
  }
  const feather = dilate(roomsMask, grid, FEATHER_FT);
  const courts = new Uint8Array(grid.nx * grid.nz);
  const courtIds: string[] = [];
  for (const court of openSkyZones()) {
    stampPolygon(courts, grid, court.polygon);
    courtIds.push(court.zoneId);
  }
  console.log("  enclosure");
  const shell = enclosureMask(grid);
  console.log(`  enclosure caps ${shell.capTriangles.toLocaleString()} interior ${shell.interiorCells.toLocaleString()} sf`);
  const walls = wallMask(grid);
  const wallDist = new Int16Array(walls.length).fill(-1);
  const wallQueue: number[] = [];
  for (let index = 0; index < walls.length; index += 1) {
    if (!walls[index]) continue;
    wallDist[index] = 0;
    wallQueue.push(index);
  }
  for (let head = 0; head < wallQueue.length; head += 1) {
    const current = wallQueue[head];
    const x = current % grid.nx;
    const z = Math.floor(current / grid.nx);
    const neighbors = [x > 0 ? current - 1 : -1, x + 1 < grid.nx ? current + 1 : -1, z > 0 ? current - grid.nx : -1, z + 1 < grid.nz ? current + grid.nx : -1];
    for (const next of neighbors) {
      if (next < 0 || wallDist[next] >= 0) continue;
      wallDist[next] = wallDist[current] + 1;
      wallQueue.push(next);
    }
  }
  const bands = [3, 8, 16, 24, 40, 80];
  const bandCount = bands.map(() => 0);
  let far = 0;
  for (let index = 0; index < f5a.length; index += 1) {
    if (!f5a[index]) continue;
    const distance = wallDist[index];
    let placed = false;
    for (let band = 0; band < bands.length; band += 1) {
      if (distance >= 0 && distance <= bands[band]) {
        bandCount[band] += 1;
        placed = true;
        break;
      }
    }
    if (!placed) far += 1;
  }
  console.log(`  F5a by distance from walls ft ${bands.map((band, index) => `${band}:${bandCount[index]}`).join(" ")} farther:${far}`);
  const nearWall = dilate(walls, grid, LEDGE_FT);
  const domain = new Uint8Array(grid.nx * grid.nz);
  for (let index = 0; index < domain.length; index += 1) {
    if (courts[index] || !shell.interior[index]) continue;
    if (feather[index] && (f5a[index] || nearWall[index])) domain[index] = 1;
  }
  const served = flood(domain, walls, grid);
  const blocked = new Uint8Array(domain.length);
  for (let index = 0; index < blocked.length; index += 1) {
    if (courts[index] || !shell.interior[index] || served[index]) blocked[index] = 1;
  }
  const ledge = growLedge(walls, blocked, grid);
  const floor = new Uint8Array(domain.length);
  let contactOutside = 0;
  let courtContact = 0;
  for (let index = 0; index < floor.length; index += 1) {
    const keep = served[index] || ledge[index] || walls[index];
    if (!keep) continue;
    if (walls[index] && courts[index]) courtContact += 1;
    if (walls[index] && !shell.interior[index]) contactOutside += 1;
    if (!shell.interior[index] && !walls[index]) continue;
    floor[index] = 1;
  }
  let wallCells = 0;
  let covered = 0;
  let extensionRemoved = 0;
  let courtyardRemoved = 0;
  let ledgeCells = 0;
  let before = 0;
  for (let index = 0; index < floor.length; index += 1) {
    before += f5a[index];
    if (f5a[index] && !floor[index] && !courts[index]) extensionRemoved += 1;
    if (f5a[index] && courts[index] && !floor[index]) courtyardRemoved += 1;
    if (ledge[index] && floor[index] && !f5a[index]) ledgeCells += 1;
    if (!walls[index]) continue;
    wallCells += 1;
    if (floor[index]) covered += 1;
  }
  const directory = path.join(BLOCK, "V4");
  mkdirSync(directory, { recursive: true });
  for (let number = 1; number <= 10; number += 1) {
    const label = String(number).padStart(2, "0");
    copyFileSync(path.join(BLOCK, "V3", `component-${label}.obj`), path.join(directory, `component-${label}.obj`));
  }
  const plate: ChunkFloor = {
    originX: grid.originX,
    originZ: grid.originZ,
    voxel: VOXEL,
    nx: grid.nx,
    nz: grid.nz,
    mask: floor,
    distance: new Float32Array(0),
    report: {
      footprintArea: count(floor),
      extensionMax: LEDGE_FT,
      extensionArea: ledgeCells,
      courtyardRemoved,
      zoneTrimRemoved: extensionRemoved,
      zoneIds: roomIds,
      courtIds,
    },
  };
  const mesh = await extrudeFloor(plate, 2, 0.25);
  writeObj(path.join(directory, "floor.obj"), mesh.mesh);
  const changes = [
    `F5a ${before.toLocaleString()} sf cut to ${count(floor).toLocaleString()} sf.`,
    `Extensions that do not serve a room, a wall, or the 3 ft ledge: ${extensionRemoved.toLocaleString()} sf removed.`,
    `Courtyards ${courtIds.join(", ")} kept open: ${courtyardRemoved.toLocaleString()} sf removed.`,
    `Ledge past F5a, at most ${LEDGE_FT} ft from a wall and inside the enclosure: ${ledgeCells.toLocaleString()} sf.`,
    `Room floor uses the zone polygon plus the existing ${FEATHER_FT} ft feather, and only the part that reaches a Stage 3 wall.`,
    `Primary Enclosure plan is the cut. ${contactOutside.toLocaleString()} wall cells sit outside that outline and keep their own floor cell so contact holds.`,
    courtContact > 0 ? `${courtContact.toLocaleString()} wall cells sit in a courtyard and keep a floor cell under the wall.` : "No wall cell sits in a courtyard.",
    "Stage 3 wall meshes were copied and not reformed.",
  ];
  const report = {
    stage: 4,
    floorFaces: mesh.faces,
    floorAreaSf: Math.round(mesh.area),
    wallContact: { cells: wallCells, covered, ratio: wallCells > 0 ? covered / wallCells : 1 },
    enclosure: { capTriangles: shell.capTriangles, interiorSf: shell.interiorCells, closedPlan: shell.closed },
    changes,
    unresolved: [
      "Overflow of this floor against the void depth-0 outline was not measured.",
      "The enclosure plan is the Primary Enclosure projected at the ground band and its upward caps. It is provisional.",
    ],
  };
  writeFileSync(path.join(directory, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(changes.join("\n"));
  console.log(`floor contact ${covered}/${wallCells}, faces ${mesh.faces.toLocaleString()}`);
}

void main();
