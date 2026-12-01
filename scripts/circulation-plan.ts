/**
 * Circulation plan v1. Reads the Atlas and the S2g floor, writes the plan,
 * and does not modify S2g.
 *
 * Usage: npx tsx scripts/circulation-plan.ts
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block", "S2g");
const PLAN_JSON = path.join(ROOT, "data", "interpretation", "circulation-plan.json");
const PLAN_MD = path.join(ROOT, "data", "interpretation", "circulation-plan.md");
const PLAN_PNG = path.join(ROOT, "data", "interpretation", "circulation-plan.png");
const VOXEL = 0.5;
const ERODE = 2;

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Zone = { id: string; name: string; points: { x: number; z: number }[] };
type Room = { id: string; name: string; zones: string[] };
type Pt = { x: number; z: number };

export type Door = {
  id: string;
  status: "proposed" | "approved" | "removed" | "merged";
  mergedInto?: string;
  from: string;
  to: string;
  position: { x: number; y: number; z: number };
  direction: { x: number; z: number };
  width: number;
  height: number;
  overrideWidth?: number;
  overrideHeight?: number;
  wallHeight?: number;
  arch?: "round" | "pointed";
  cutterDepth?: number;
  cutterStart?: { x: number; z: number };
  kind: "main" | "secondary" | "existing";
  component: string;
  route: string;
  fromZone: string;
  toZone: string;
};

type Field = {
  originX: number;
  originZ: number;
  nx: number;
  nz: number;
  floor: Uint8Array;
  wall: Uint8Array;
  eroded: Uint8Array;
  component: Uint8Array;
};

const ASSUMPTIONS = [
  "Private Staff Lobby, Interdisciplinary Collaboration Hub, and Biological Research + Cultivation Lab are the three named rooms. None of the Atlas potential connections is approved.",
  "A zone is in the chunk when an S2g wall footprint cell between y = 0.5 and 7 ft falls inside its polygon. A zone is around the chunk when it does not, but it shares an Atlas potential connection with a room that has a zone in the chunk.",
  "Required connections are the Atlas potentialConnections in which at least one room has a zone in the chunk. That set already contains Private Staff Lobby to the Hub and Private Staff Lobby to the Biological Research Lab. Those two are main doors. Every other crossing is secondary.",
  "z18 and z19 are claimed by both Product Design and Prototyping. A cell in a shared zone counts for every room that lists it.",
  "An existing route is a 4-connected path on the F5a floor, clear of wall footprints from y = 0.5 to 7 ft, and at least 2 ft from a wall or a floor edge, so the clear width is at least 4 ft.",
  "Where no such route exists, the search may cross walls. An open step costs its 0.5 ft length. A step inside a wall costs that length plus the same length again as thickness crossed.",
  "The route is searched first inside a window 80 ft beyond the two rooms. It falls back to the whole floor only if that window does not connect.",
  "A door sits at the middle of each run of wall cells, flush with the slab at y = 0. The rounded top is a semicircle of radius half the width, and the stated height includes that arch.",
  "The carve cuts wall components only. The cutter starts at y = 0.05 so the boolean does not meet the floor plate. The 0.5 ft jamb blend is a fillet of that radius where each jamb meets the threshold.",
];

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function inside(points: readonly { x: number; z: number }[], x: number, z: number) {
  let hit = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const a = points[index];
    const b = points[previous];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) hit = !hit;
  }
  return hit;
}

function stamp(mask: Uint8Array, field: Field, ax: number, az: number, bx: number, bz: number, cx: number, cz: number, component = 0) {
  const { originX, originZ, nx, nz } = field;
  const x0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / VOXEL));
  const x1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / VOXEL));
  const z0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / VOXEL));
  const z1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / VOXEL));
  if (x1 < x0 || z1 < z0) return;
  for (let z = z0; z <= z1; z += 1) {
    const wz = originZ + (z + 0.5) * VOXEL;
    for (let x = x0; x <= x1; x += 1) {
      const wx = originX + (x + 0.5) * VOXEL;
      const w0 = (bx - wx) * (cz - wz) - (cx - wx) * (bz - wz);
      const w1 = (cx - wx) * (az - wz) - (ax - wx) * (cz - wz);
      const w2 = (ax - wx) * (bz - wz) - (bx - wx) * (az - wz);
      if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) {
        const id = x + nx * z;
        mask[id] = 1;
        if (component) field.component[id] = component;
      }
    }
  }
}

function loadRooms() {
  const atlas = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "decision-atlas.json"), "utf8")) as unknown;
  const rooms: Room[] = [];
  let links: { from: string; to: string; zones: string; closestSampledGapFt: number }[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      if (node.length && node.every((item) => item && typeof item === "object" && "roomId" in item && "name" in item)) {
        for (const item of node as { roomId: string; name: string }[]) {
          const zones = new Set<string>();
          const collect = (value: unknown) => {
            if (!value || typeof value !== "object") return;
            if (Array.isArray((value as { zoneIds?: unknown }).zoneIds)) {
              for (const id of (value as { zoneIds: unknown[] }).zoneIds) if (typeof id === "string") zones.add(id);
            }
            for (const child of Object.values(value)) collect(child);
          };
          collect(item);
          rooms.push({ id: item.roomId, name: item.name, zones: [...zones] });
        }
      }
      if (node.length && node.every((item) => item && typeof item === "object" && "closestSampledGapFt" in item && "from" in item)) {
        links = node as typeof links;
      }
      for (const item of node) walk(item);
      return;
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(atlas);
  return { rooms, links };
}

function loadZones(): Zone[] {
  const body = JSON.parse(readFileSync(path.join(ROOT, "data", "skill5", "designer-zoning.json"), "utf8")) as { regions: Zone[] };
  return body.regions.map((region) => ({ id: region.id, name: region.name, points: region.points }));
}

export function buildField(source = BLOCK): Field {
  const floorMesh = readObj(path.join(source, "floor.obj"));
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let index = 1; index < floorMesh.positions.length; index += 3) {
    if (Math.abs(floorMesh.positions[index]) > 0.05) continue;
    minX = Math.min(minX, floorMesh.positions[index - 1]);
    maxX = Math.max(maxX, floorMesh.positions[index - 1]);
    minZ = Math.min(minZ, floorMesh.positions[index + 1]);
    maxZ = Math.max(maxZ, floorMesh.positions[index + 1]);
  }
  const originX = Math.floor((minX - 2) / VOXEL) * VOXEL;
  const originZ = Math.floor((minZ - 2) / VOXEL) * VOXEL;
  const nx = Math.ceil((maxX + 2 - originX) / VOXEL);
  const nz = Math.ceil((maxZ + 2 - originZ) / VOXEL);
  const field: Field = {
    originX, originZ, nx, nz,
    floor: new Uint8Array(nx * nz),
    wall: new Uint8Array(nx * nz),
    eroded: new Uint8Array(nx * nz),
    component: new Uint8Array(nx * nz),
  };
  const tops = floorMesh.indices;
  const p = floorMesh.positions;
  for (let face = 0; face < tops.length; face += 3) {
    const a = tops[face] * 3;
    const b = tops[face + 1] * 3;
    const c = tops[face + 2] * 3;
    if (Math.abs(p[a + 1]) > 0.05 || Math.abs(p[b + 1]) > 0.05 || Math.abs(p[c + 1]) > 0.05) continue;
    stamp(field.floor, field, p[a], p[a + 2], p[b], p[b + 2], p[c], p[c + 2]);
  }
  const files = readdirSync(source).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  files.forEach((file, index) => {
    const mesh = readObj(path.join(source, file));
    const id = index + 1;
    const idx = mesh.indices;
    const pos = mesh.positions;
    for (let face = 0; face < idx.length; face += 3) {
      const a = idx[face] * 3;
      const b = idx[face + 1] * 3;
      const c = idx[face + 2] * 3;
      const minY = Math.min(pos[a + 1], pos[b + 1], pos[c + 1]);
      const maxY = Math.max(pos[a + 1], pos[b + 1], pos[c + 1]);
      if (maxY < 0.5 || minY > 7) continue;
      stamp(field.wall, field, pos[a], pos[a + 2], pos[b], pos[b + 2], pos[c], pos[c + 2], id);
    }
    console.log(`  footprint ${file}`);
  });
  const dist = new Float32Array(field.floor.length);
  dist.fill(99);
  const queue = new Int32Array(field.floor.length);
  let head = 0;
  let tail = 0;
  for (let index = 0; index < field.floor.length; index += 1) {
    if (!field.floor[index] || field.wall[index]) {
      dist[index] = 0;
      queue[tail] = index;
      tail += 1;
    }
  }
  const step = VOXEL;
  while (head < tail) {
    const current = queue[head];
    head += 1;
    if (dist[current] >= ERODE) continue;
    const x = current % nx;
    const z = Math.floor(current / nx);
    for (const [dx, dz, cost] of [[1, 0, step], [-1, 0, step], [0, 1, step], [0, -1, step], [1, 1, step * Math.SQRT2], [1, -1, step * Math.SQRT2], [-1, 1, step * Math.SQRT2], [-1, -1, step * Math.SQRT2]] as const) {
      const nx0 = x + dx;
      const nz0 = z + dz;
      if (nx0 < 0 || nz0 < 0 || nx0 >= nx || nz0 >= nz) continue;
      const next = nx0 + nx * nz0;
      const nextDist = dist[current] + cost;
      if (nextDist >= dist[next] || nextDist > ERODE) continue;
      dist[next] = nextDist;
      queue[tail] = next;
      tail += 1;
    }
  }
  for (let index = 0; index < field.floor.length; index += 1) {
    if (field.floor[index] && !field.wall[index] && dist[index] >= ERODE) field.eroded[index] = 1;
  }
  return field;
}

function cellOf(field: Field, x: number, z: number) {
  const cx = Math.floor((x - field.originX) / VOXEL);
  const cz = Math.floor((z - field.originZ) / VOXEL);
  if (cx < 0 || cz < 0 || cx >= field.nx || cz >= field.nz) return -1;
  return cx + field.nx * cz;
}

function worldOf(field: Field, index: number): Pt {
  return {
    x: field.originX + (index % field.nx + 0.5) * VOXEL,
    z: field.originZ + (Math.floor(index / field.nx) + 0.5) * VOXEL,
  };
}

class Heap {
  private cost = new Float64Array(1024);
  private node = new Int32Array(1024);
  private count = 0;
  push(cost: number, node: number) {
    if (this.count === this.cost.length) {
      const next = this.count * 2;
      const costCopy = new Float64Array(next);
      const nodeCopy = new Int32Array(next);
      costCopy.set(this.cost);
      nodeCopy.set(this.node);
      this.cost = costCopy;
      this.node = nodeCopy;
    }
    let index = this.count++;
    this.cost[index] = cost;
    this.node[index] = node;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.cost[index] >= this.cost[parent]) break;
      this.swap(index, parent);
      index = parent;
    }
  }
  pop() {
    const cost = this.cost[0];
    const node = this.node[0];
    this.count -= 1;
    if (this.count > 0) {
      this.cost[0] = this.cost[this.count];
      this.node[0] = this.node[this.count];
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < this.count && this.cost[left] < this.cost[smallest]) smallest = left;
        if (right < this.count && this.cost[right] < this.cost[smallest]) smallest = right;
        if (smallest === index) break;
        this.swap(index, smallest);
        index = smallest;
      }
    }
    return { cost, node };
  }
  get size() { return this.count; }
  private swap(left: number, right: number) {
    const cost = this.cost[left];
    this.cost[left] = this.cost[right];
    this.cost[right] = cost;
    const node = this.node[left];
    this.node[left] = this.node[right];
    this.node[right] = node;
  }
}

function search(field: Field, sources: number[], goals: Uint8Array, wallCost: boolean, window: Uint8Array | null) {
  const total = field.floor.length;
  const best = new Float32Array(total);
  best.fill(1e20);
  const parent = new Int32Array(total);
  parent.fill(-1);
  const heap = new Heap();
  for (const source of sources) {
    best[source] = 0;
    heap.push(0, source);
  }
  let hit = -1;
  while (heap.size) {
    const current = heap.pop();
    if (current.cost > best[current.node] + 1e-6) continue;
    if (goals[current.node]) {
      hit = current.node;
      break;
    }
    const x = current.node % field.nx;
    const z = Math.floor(current.node / field.nx);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx0 = x + dx;
      const nz0 = z + dz;
      if (nx0 < 0 || nz0 < 0 || nx0 >= field.nx || nz0 >= field.nz) continue;
      const next = nx0 + field.nx * nz0;
      if (window && !window[next] && !goals[next]) continue;
      if (!field.floor[next]) continue;
      if (!wallCost && !field.eroded[next]) continue;
      const step = field.wall[next] ? 1 : VOXEL;
      const cost = current.cost + step;
      if (cost >= best[next]) continue;
      best[next] = cost;
      parent[next] = current.node;
      heap.push(cost, next);
    }
  }
  if (hit < 0) return null;
  const cells: number[] = [];
  for (let cursor = hit; cursor >= 0; cursor = parent[cursor]) cells.push(cursor);
  cells.reverse();
  return { cells, cost: best[hit] };
}

function centroidOf(zones: Zone[]): Pt {
  let x = 0;
  let z = 0;
  let count = 0;
  for (const zone of zones) for (const point of zone.points) {
    x += point.x;
    z += point.z;
    count += 1;
  }
  return { x: x / Math.max(1, count), z: z / Math.max(1, count) };
}

function nearestCell(field: Field, zones: Zone[], avoid: Zone[], mask: Uint8Array) {
  const target = centroidOf(zones);
  let best = -1;
  let bestDist = Infinity;
  let fallback = -1;
  let fallbackDist = Infinity;
  for (const zone of zones) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const point of zone.points) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z);
      maxZ = Math.max(maxZ, point.z);
    }
    const x0 = Math.max(0, Math.floor((minX - field.originX) / VOXEL));
    const x1 = Math.min(field.nx - 1, Math.floor((maxX - field.originX) / VOXEL));
    const z0 = Math.max(0, Math.floor((minZ - field.originZ) / VOXEL));
    const z1 = Math.min(field.nz - 1, Math.floor((maxZ - field.originZ) / VOXEL));
    for (let z = z0; z <= z1; z += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const index = x + field.nx * z;
        if (!mask[index]) continue;
        const point = worldOf(field, index);
        if (!inside(zone.points, point.x, point.z)) continue;
        const dist = (point.x - target.x) ** 2 + (point.z - target.z) ** 2;
        if (dist < fallbackDist) {
          fallbackDist = dist;
          fallback = index;
        }
        if (avoid.some((other) => inside(other.points, point.x, point.z))) continue;
        if (dist < bestDist) {
          bestDist = dist;
          best = index;
        }
      }
    }
  }
  return best >= 0 ? best : fallback;
}

function simplify(points: Pt[]) {
  const keep = (from: number, to: number, out: number[]) => {
    let far = from;
    let distance = 0;
    const a = points[from];
    const b = points[to];
    const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    for (let index = from + 1; index < to; index += 1) {
      const point = points[index];
      const span = Math.abs((point.x - a.x) * (a.z - b.z) + (point.z - a.z) * (b.x - a.x)) / length;
      if (span > distance) {
        distance = span;
        far = index;
      }
    }
    if (distance > 1 && far !== from && far !== to) {
      keep(from, far, out);
      keep(far, to, out);
    } else out.push(to);
  };
  if (points.length < 3) return points;
  const out = [0];
  keep(0, points.length - 1, out);
  return [...new Set(out)].sort((a, b) => a - b).map((index) => points[index]);
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function doorsOf(field: Field, cells: number[], from: string, to: string, kind: "main" | "secondary", route: string): Door[] {
  const doors: Door[] = [];
  let run: number[] = [];
  const flush = () => {
    if (!run.length) return;
    let x = 0;
    let z = 0;
    const counts = new Map<number, number>();
    for (const cell of run) {
      const point = worldOf(field, cell);
      x += point.x;
      z += point.z;
      const component = field.component[cell];
      counts.set(component, (counts.get(component) ?? 0) + 1);
    }
    const first = worldOf(field, run[0]);
    const last = worldOf(field, run[run.length - 1]);
    let dx = last.x - first.x;
    let dz = last.z - first.z;
    if (Math.hypot(dx, dz) < 0.2 && run.length) {
      const before = worldOf(field, Math.max(0, run[0] - 1));
      dx = last.x - before.x;
      dz = last.z - before.z;
    }
    const length = Math.hypot(dx, dz) || 1;
    let component = 0;
    let best = 0;
    for (const [id, count] of counts) if (count > best) {
      best = count;
      component = id;
    }
    doors.push({
      id: "",
      status: "proposed",
      from,
      to,
      position: { x: round(x / run.length), y: 0, z: round(z / run.length) },
      direction: { x: round(dx / length), z: round(dz / length) },
      width: kind === "main" ? 8 : 5,
      height: kind === "main" ? 10 : 8,
      kind,
      component: component ? String(component).padStart(2, "0") : "",
      route,
      fromZone: "",
      toZone: "",
    });
    run = [];
  };
  for (const cell of cells) {
    if (field.wall[cell]) run.push(cell);
    else flush();
  }
  flush();
  return doors;
}

function windowOf(field: Field, zones: Zone[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const zone of zones) for (const point of zone.points) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minZ = Math.min(minZ, point.z);
    maxZ = Math.max(maxZ, point.z);
  }
  minX -= 80;
  maxX += 80;
  minZ -= 80;
  maxZ += 80;
  const mask = new Uint8Array(field.floor.length);
  for (let z = 0; z < field.nz; z += 1) {
    const wz = field.originZ + (z + 0.5) * VOXEL;
    if (wz < minZ || wz > maxZ) continue;
    for (let x = 0; x < field.nx; x += 1) {
      const wx = field.originX + (x + 0.5) * VOXEL;
      if (wx < minX || wx > maxX) continue;
      mask[x + field.nx * z] = 1;
    }
  }
  return mask;
}

export function erode(field: Field) {
  const dist = new Float32Array(field.floor.length);
  dist.fill(99);
  const queue = new Int32Array(field.floor.length);
  let tail = 0;
  for (let index = 0; index < field.floor.length; index += 1) {
    if (!field.floor[index] || field.wall[index]) {
      dist[index] = 0;
      queue[tail] = index;
      tail += 1;
    }
  }
  let head = 0;
  while (head < tail) {
    const current = queue[head];
    head += 1;
    if (dist[current] >= ERODE) continue;
    const x = current % field.nx;
    const z = Math.floor(current / field.nx);
    for (const [dx, dz, cost] of [[1, 0, VOXEL], [-1, 0, VOXEL], [0, 1, VOXEL], [0, -1, VOXEL]] as const) {
      const nx0 = x + dx;
      const nz0 = z + dz;
      if (nx0 < 0 || nz0 < 0 || nx0 >= field.nx || nz0 >= field.nz) continue;
      const next = nx0 + field.nx * nz0;
      const nextDist = dist[current] + cost;
      if (nextDist >= dist[next] || nextDist > ERODE) continue;
      dist[next] = nextDist;
      queue[tail] = next;
      tail += 1;
    }
  }
  field.eroded.fill(0);
  for (let index = 0; index < field.floor.length; index += 1) {
    if (field.floor[index] && !field.wall[index] && dist[index] >= ERODE) field.eroded[index] = 1;
  }
}

export function clearDoor(field: Field, door: Door) {
  const acrossX = -door.direction.z;
  const acrossZ = door.direction.x;
  const depth = door.cutterDepth ?? 8;
  const originX = door.cutterStart?.x ?? door.position.x - door.direction.x * depth / 2;
  const originZ = door.cutterStart?.z ?? door.position.z - door.direction.z * depth / 2;
  for (let along = 0; along <= depth; along += VOXEL) {
    for (let side = -door.width / 2; side <= door.width / 2; side += VOXEL) {
      const x = originX + door.direction.x * along + acrossX * side;
      const z = originZ + door.direction.z * along + acrossZ * side;
      const cell = cellOf(field, x, z);
      if (cell >= 0) field.wall[cell] = 0;
    }
  }
}

function programOf(rooms: string[]) {
  const named = rooms.filter((room) => room !== "Studio block");
  return named.length ? named.join(", ") : "no assigned program";
}

function escapeXml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

function zoneCaption(zone: { id: string; name: string; rooms: string[] }) {
  return `${zone.name} · ${programOf(zone.rooms)}`;
}

function zoneAt(zones: { id: string; name: string; rooms: string[]; points: Pt[] }[], x: number, z: number) {
  return zones.find((zone) => inside(zone.points, x, z)) ?? null;
}

function nearestRoomZone(room: string, x: number, z: number, zones: { id: string; name: string; rooms: string[]; points: Pt[] }[]) {
  let best: (typeof zones)[number] | null = null;
  let bestDist = Infinity;
  for (const zone of zones) {
    if (!zone.rooms.includes(room)) continue;
    if (inside(zone.points, x, z)) return zone;
    let cx = 0;
    let cz = 0;
    for (const point of zone.points) {
      cx += point.x;
      cz += point.z;
    }
    cx /= zone.points.length;
    cz /= zone.points.length;
    const dist = (cx - x) ** 2 + (cz - z) ** 2;
    if (dist < bestDist) {
      bestDist = dist;
      best = zone;
    }
  }
  return best;
}

function assignDoorZones(doors: Door[], zones: { id: string; name: string; rooms: string[]; points: Pt[] }[]) {
  for (const door of doors) {
    const from = nearestRoomZone(door.from, door.position.x, door.position.z, zones);
    const to = nearestRoomZone(door.to, door.position.x, door.position.z, zones);
    door.fromZone = from ? zoneCaption(from) : door.from;
    door.toZone = to ? zoneCaption(to) : door.to;
  }
}

export type Merge = { keep: string; absorb: string[]; kind: "main" | "secondary"; distanceFt: number; position: { x: number; z: number }; component: string };

export function proposedMerges(doors: Door[]): Merge[] {
  const parent = doors.map((_, index) => index);
  const find = (index: number): number => parent[index] === index ? index : (parent[index] = find(parent[index]));
  for (let left = 0; left < doors.length; left += 1) {
    for (let right = left + 1; right < doors.length; right += 1) {
      if (doors[left].component !== doors[right].component) continue;
      const dot = Math.abs(doors[left].direction.x * doors[right].direction.x + doors[left].direction.z * doors[right].direction.z);
      if (dot < 0.5) continue;
      const distance = Math.hypot(doors[left].position.x - doors[right].position.x, doors[left].position.z - doors[right].position.z);
      if (distance > 8) continue;
      parent[find(right)] = find(left);
    }
  }
  const groups = new Map<number, Door[]>();
  doors.forEach((door, index) => {
    const root = find(index);
    const list = groups.get(root) ?? [];
    list.push(door);
    groups.set(root, list);
  });
  const merges: Merge[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const keep = [...group].sort((a, b) => (a.kind === b.kind ? a.id.localeCompare(b.id) : a.kind === "main" ? -1 : 1))[0];
    let distance = 0;
    for (const door of group) distance = Math.max(distance, Math.hypot(door.position.x - keep.position.x, door.position.z - keep.position.z));
    merges.push({
      keep: keep.id,
      absorb: group.filter((door) => door.id !== keep.id).map((door) => door.id),
      kind: keep.kind,
      distanceFt: Math.round(distance * 10) / 10,
      position: { x: keep.position.x, z: keep.position.z },
      component: keep.component,
    });
  }
  return merges;
}

export function markdownFromPlan(plan: {
  assumptions: string[];
  zones: { id: string; name: string; rooms: string[]; relation: string }[];
  routes: { id: string; from: string; to: string; status: string; length: number; wallThickness: number; kind: string }[];
  doors: Door[];
  proposedMerges: Merge[];
}) {
  const byRoute = new Map<string, Door[]>();
  for (const door of plan.doors) {
    const list = byRoute.get(door.route) ?? [];
    list.push(door);
    byRoute.set(door.route, list);
  }
  const groups = [...byRoute.entries()].map(([routeId, doors]) => {
    const route = plan.routes.find((item) => item.id === routeId);
    return { routeId, doors, route };
  });
  return [
    "# Circulation plan v1.1",
    "",
    "Source floor: S2g. S2g is not carved. Proposed merges are listed and not applied.",
    "",
    "## Assumptions",
    "",
    ...plan.assumptions.map((item) => `- ${item}`),
    "",
    "## Zones in and around the chunk",
    "",
    "| Zone | Name | Program | Relation |",
    "|---|---|---|---|",
    ...plan.zones.map((zone) => `| ${zone.id} | ${zone.name} | ${programOf(zone.rooms)} | ${zone.relation} |`),
    "",
    "## Routes",
    "",
    "| Route | From | To | Status | Length ft | Wall thickness ft | Kind |",
    "|---|---|---|---|---|---|---|",
    ...plan.routes.map((route) => `| ${route.id} | ${route.from} | ${route.to} | ${route.status} | ${route.length} | ${route.wallThickness} | ${route.kind} |`),
    "",
    "## Doors by link",
    "",
    ...groups.flatMap(({ routeId, doors, route }) => [
      `### ${routeId} · ${route?.from ?? doors[0].from} → ${route?.to ?? doors[0].to}`,
      "",
      "| Id | Kind | From zone | To zone | Component | Position | Status |",
      "|---|---|---|---|---|---|---|",
      ...doors.map((door) => `| ${door.id} | ${door.kind} | ${door.fromZone} | ${door.toZone} | ${door.component || "none"} | ${door.position.x}, ${door.position.y}, ${door.position.z} | ${door.status} |`),
      "",
    ]),
    "## Proposed merges",
    "",
    "Not applied. The door that remains is the larger kind.",
    "",
    "| Keep | Absorb | Kind kept | Component | Span ft | Position |",
    "|---|---|---|---|---|---|",
    ...plan.proposedMerges.map((merge) => `| ${merge.keep} | ${merge.absorb.join(", ")} | ${merge.kind} | ${merge.component} | ${merge.distanceFt} | ${merge.position.x}, ${merge.position.z} |`),
    "",
    "Plan image: circulation-plan.png",
    "",
  ].join("\n");
}

async function draw(field: Field, zones: { id: string; name: string; rooms: string[]; points: Pt[]; relation: string }[], routes: { points: Pt[]; kind: string }[], doors: Door[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const grow = (x: number, z: number) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  };
  for (let index = 0; index < field.wall.length; index += 1) if (field.wall[index]) {
    const point = worldOf(field, index);
    grow(point.x, point.z);
  }
  for (const zone of zones) if (zone.relation === "in" || zone.relation === "around") for (const point of zone.points) grow(point.x, point.z);
  minX -= 20;
  maxX += 20;
  minZ -= 20;
  maxZ += 20;
  const scale = 2;
  const width = Math.ceil((maxX - minX) * scale);
  const height = Math.ceil((maxZ - minZ) * scale);
  const pixels = Buffer.alloc(width * height * 4);
  const plot = (x: number, z: number, r: number, g: number, b: number) => {
    const px = Math.floor((x - minX) * scale);
    const py = Math.floor((maxZ - z) * scale);
    if (px < 0 || py < 0 || px >= width || py >= height) return;
    const offset = (py * width + px) * 4;
    pixels[offset] = r;
    pixels[offset + 1] = g;
    pixels[offset + 2] = b;
    pixels[offset + 3] = 255;
  };
  for (let index = 0; index < field.floor.length; index += 1) {
    if (!field.floor[index]) continue;
    const point = worldOf(field, index);
    plot(point.x, point.z, field.wall[index] ? 70 : 18, field.wall[index] ? 70 : 18, field.wall[index] ? 70 : 18);
  }
  const project = (x: number, z: number) => `${((x - minX) * scale).toFixed(1)},${((maxZ - z) * scale).toFixed(1)}`;
  const colors = ["#49d7de", "#c77e5f"];
  const routeMarkup = routes.map((route, index) => {
    const points = route.points.map((point) => project(point.x, point.z)).join(" ");
    return `<polyline points="${points}" fill="none" stroke="${colors[index % 2]}" stroke-width="2"/>`;
  }).join("");
  const zoneMarkup = zones.filter((zone) => zone.relation !== "outside").map((zone) => {
    const points = zone.points.map((point) => project(point.x, point.z)).join(" ");
    let x = 0;
    let z = 0;
    for (const point of zone.points) {
      x += point.x;
      z += point.z;
    }
    const label = project(x / zone.points.length, z / zone.points.length);
    const [lx, ly] = label.split(",");
    const program = programOf(zone.rooms);
    return `<polygon points="${points}" fill="none" stroke="#49d7de" stroke-opacity="0.45" stroke-width="1"/><text x="${lx}" y="${ly}" fill="#f2f2f2" font-size="8" font-family="sans-serif" text-anchor="middle">${escapeXml(zone.name)}</text><text x="${lx}" y="${Number(ly) + 10}" fill="#49d7de" font-size="7" font-family="sans-serif" text-anchor="middle">${escapeXml(program)}</text>`;
  }).join("");
  const doorMarkup = doors.map((door, index) => {
    const [px, py] = project(door.position.x, door.position.z).split(",");
    return `<circle cx="${px}" cy="${py}" r="7" fill="#c77e5f"/><text x="${px}" y="${Number(py) + 3}" fill="#111" font-size="9" font-family="sans-serif" text-anchor="middle">${index + 1}</text>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${zoneMarkup}${routeMarkup}${doorMarkup}</svg>`;
  await sharp(pixels, { raw: { width, height, channels: 4 } })
    .composite([{ input: Buffer.from(svg) }])
    .png()
    .toFile(PLAN_PNG);
}

async function main() {
  console.log("field");
  const field = buildField();
  const zones = loadZones();
  const { rooms, links } = loadRooms();
  const roomById = new Map(rooms.map((room) => [room.id, room]));
  const zoneById = new Map(zones.map((zone) => [zone.id, zone]));
  const inChunk = new Set<string>();
  for (let index = 0; index < field.wall.length; index += 1) {
    if (!field.wall[index]) continue;
    const point = worldOf(field, index);
    for (const zone of zones) if (!inChunk.has(zone.id) && inside(zone.points, point.x, point.z)) inChunk.add(zone.id);
  }
  const chunkRooms = new Set(rooms.filter((room) => room.zones.some((id) => inChunk.has(id))).map((room) => room.id));
  const around = new Set<string>();
  for (const link of links) {
    const from = roomById.get(link.from);
    const to = roomById.get(link.to);
    if (!from || !to) continue;
    if (!from.zones.some((id) => inChunk.has(id)) && !to.zones.some((id) => inChunk.has(id))) continue;
    for (const id of [...from.zones, ...to.zones]) if (!inChunk.has(id)) around.add(id);
  }
  const required = links.filter((link) => {
    const from = roomById.get(link.from);
    const to = roomById.get(link.to);
    if (!from || !to) return false;
    return from.zones.some((id) => inChunk.has(id)) || to.zones.some((id) => inChunk.has(id));
  });
  const zoneRows = zones.filter((zone) => inChunk.has(zone.id) || around.has(zone.id)).map((zone) => {
    const owners = rooms.filter((room) => room.zones.includes(zone.id)).map((room) => room.name);
    return { id: zone.id, name: zone.name, rooms: owners, relation: inChunk.has(zone.id) ? "in" : "around", points: zone.points };
  });
  console.log(`zones in ${inChunk.size}, around ${around.size}, connections ${required.length}`);
  const routes = [];
  const doors: Door[] = [];
  for (const [index, link] of required.entries()) {
    const from = roomById.get(link.from)!;
    const to = roomById.get(link.to)!;
    const fromZones = from.zones.map((id) => zoneById.get(id)).filter((zone): zone is Zone => Boolean(zone));
    const toZones = to.zones.map((id) => zoneById.get(id)).filter((zone): zone is Zone => Boolean(zone));
    const kind = (from.id === "private-staff-lobby" && (to.id === "interdisciplinary-collaboration-hub" || to.id === "biological-research-lab"))
      || (to.id === "private-staff-lobby" && (from.id === "interdisciplinary-collaboration-hub" || from.id === "biological-research-lab"))
      ? "main" as const : "secondary" as const;
    const id = `R${String(index + 1).padStart(2, "0")}`;
    const openFrom = nearestCell(field, fromZones, toZones, field.eroded);
    const openTo = nearestCell(field, toZones, fromZones, field.eroded);
    const goal = new Uint8Array(field.floor.length);
    if (openTo >= 0) goal[openTo] = 1;
    const window = windowOf(field, [...fromZones, ...toZones]);
    let found = openFrom >= 0 && openTo >= 0 && openFrom !== openTo ? search(field, [openFrom], goal, false, window) : null;
    if (!found && openFrom >= 0 && openTo >= 0 && openFrom !== openTo) found = search(field, [openFrom], goal, false, null);
    let status: "existing" | "proposed" | "unreachable" = found ? "existing" : "unreachable";
    if (!found) {
      const floorFrom = nearestCell(field, fromZones, toZones, field.floor);
      const floorTo = nearestCell(field, toZones, fromZones, field.floor);
      goal.fill(0);
      if (floorTo >= 0) goal[floorTo] = 1;
      found = floorFrom >= 0 && floorTo >= 0 && floorFrom !== floorTo ? search(field, [floorFrom], goal, true, window) : null;
      if (!found && floorFrom >= 0 && floorTo >= 0 && floorFrom !== floorTo) found = search(field, [floorFrom], goal, true, null);
      status = found ? "proposed" : "unreachable";
    }
    const points = found ? simplify(found.cells.map((cell) => worldOf(field, cell))).map((point) => ({ x: round(point.x), z: round(point.z) })) : [];
    let length = 0;
    let thickness = 0;
    if (found) {
      for (let cursor = 1; cursor < found.cells.length; cursor += 1) {
        length += VOXEL;
        if (field.wall[found.cells[cursor]]) thickness += VOXEL;
      }
    }
    routes.push({
      id,
      from: from.name,
      to: to.name,
      fromId: from.id,
      toId: to.id,
      status,
      kind,
      points,
      length: round(length),
      wallThickness: round(thickness),
      cost: found ? round(found.cost) : null,
      atlasZones: link.zones,
      closestSampledGapFt: link.closestSampledGapFt,
    });
    if (found && status === "proposed") doors.push(...doorsOf(field, found.cells, from.name, to.name, kind, id));
    console.log(`  ${id} ${from.name} -> ${to.name}: ${status}, ${points.length} points`);
  }
  doors.forEach((door, index) => {
    door.id = `D${String(index + 1).padStart(2, "0")}`;
  });
  assignDoorZones(doors, zoneRows);
  const merges = proposedMerges(doors);
  const plan = {
    contract: "circulation-plan-v1.1",
    source: "S2g",
    supersedes: "S2h",
    assumptions: ASSUMPTIONS,
    zones: zoneRows.map(({ points: _points, ...zone }) => zone),
    routes: routes.map(({ fromId: _fromId, toId: _toId, ...route }) => route),
    doors,
    proposedMerges: merges,
  };
  writeFileSync(PLAN_JSON, `${JSON.stringify(plan, null, 2)}\n`);
  writeFileSync(PLAN_MD, markdownFromPlan(plan));
  await draw(field, zoneRows, routes.filter((route) => route.points.length > 1), doors);
  console.log(JSON.stringify({ routes: routes.length, doors: doors.length, existing: routes.filter((route) => route.status === "existing").length, proposed: routes.filter((route) => route.status === "proposed").length, unreachable: routes.filter((route) => route.status === "unreachable").length }));
}

const calledDirectly = process.argv[1] && path.resolve(process.argv[1]).includes("circulation-plan");
if (calledDirectly) main().catch((error) => {
  console.error(error);
  process.exit(1);
});
