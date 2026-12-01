import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { writeObj } from "@/lib/interpretation/reformation/extract";
import type { IsoMesh } from "@/lib/scan/isomesh";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "S2a");
const LOCKED = new Set(["S1", "S2", "S2a", "S2c", "S2d", "S2e", "S2a-supports", "J-A", "J-B", "J-C", "J-D"]);
const ANGLE_LIMIT = 20;
const DISTANCE_LIMIT = 0.6;
const LABELS = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"];

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Proxy = { nx: number; ny: number; nz: number; d: number; cx: number; cy: number; cz: number };

class CostHeap {
  private cost = new Float64Array(1024);
  private face = new Int32Array(1024);
  private region = new Int32Array(1024);
  private count = 0;
  get size() { return this.count; }
  push(cost: number, face: number, region: number) {
    if (this.count === this.cost.length) {
      const next = this.count * 2;
      const cost = new Float64Array(next);
      const face = new Int32Array(next);
      const region = new Int32Array(next);
      cost.set(this.cost);
      face.set(this.face);
      region.set(this.region);
      this.cost = cost;
      this.face = face;
      this.region = region;
    }
    let index = this.count++;
    this.cost[index] = cost;
    this.face[index] = face;
    this.region[index] = region;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.cost[index] >= this.cost[parent]) break;
      this.swap(index, parent);
      index = parent;
    }
  }
  pop() {
    const cost = this.cost[0];
    const face = this.face[0];
    const region = this.region[0];
    this.count -= 1;
    if (this.count > 0) {
      this.cost[0] = this.cost[this.count];
      this.face[0] = this.face[this.count];
      this.region[0] = this.region[this.count];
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
    return { cost, face, region };
  }
  private swap(left: number, right: number) {
    const cost = this.cost[left];
    this.cost[left] = this.cost[right];
    this.cost[right] = cost;
    const face = this.face[left];
    this.face[left] = this.face[right];
    this.face[right] = face;
    const region = this.region[left];
    this.region[left] = this.region[right];
    this.region[right] = region;
  }
}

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

function asIso(mesh: Mesh): IsoMesh {
  const normals = new Float32Array(mesh.positions.length);
  for (let index = 1; index < normals.length; index += 3) normals[index] = 1;
  return { positions: mesh.positions, indices: mesh.indices, normals, triangles: mesh.indices.length / 3 };
}

function prepare(mesh: Mesh) {
  const { positions, indices } = mesh;
  const faces = indices.length / 3;
  const vertices = positions.length / 3;
  const centroid = new Float32Array(faces * 3);
  const normal = new Float32Array(faces * 3);
  const area = new Float32Array(faces);
  for (let face = 0; face < faces; face += 1) {
    const a = indices[face * 3] * 3;
    const b = indices[face * 3 + 1] * 3;
    const c = indices[face * 3 + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz);
    area[face] = length * 0.5;
    if (length > 1e-12) {
      nx /= length;
      ny /= length;
      nz /= length;
    }
    normal[face * 3] = nx;
    normal[face * 3 + 1] = ny;
    normal[face * 3 + 2] = nz;
    centroid[face * 3] = (positions[a] + positions[b] + positions[c]) / 3;
    centroid[face * 3 + 1] = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
    centroid[face * 3 + 2] = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
  }
  const neighbor = new Int32Array(faces * 3);
  neighbor.fill(-1);
  const edges = new Map<number, number>();
  const keyOf = (left: number, right: number) => left < right ? left + right * vertices : right + left * vertices;
  for (let face = 0; face < faces; face += 1) {
    for (let slot = 0; slot < 3; slot += 1) {
      const left = indices[face * 3 + slot];
      const right = indices[face * 3 + (slot + 1) % 3];
      const key = keyOf(left, right);
      const prior = edges.get(key);
      if (prior === undefined) {
        edges.set(key, face * 3 + slot);
        continue;
      }
      const other = Math.floor(prior / 3);
      const otherSlot = prior % 3;
      if (neighbor[face * 3 + slot] < 0 && neighbor[other * 3 + otherSlot] < 0) {
        neighbor[face * 3 + slot] = other;
        neighbor[other * 3 + otherSlot] = face;
      }
    }
  }
  edges.clear();
  return { positions, indices, faces, vertices, centroid, normal, area, neighbor };
}

function angleOf(normal: Float32Array, face: number, proxy: Proxy) {
  const dot = normal[face * 3] * proxy.nx + normal[face * 3 + 1] * proxy.ny + normal[face * 3 + 2] * proxy.nz;
  return Math.acos(Math.min(1, Math.max(-1, dot))) * 180 / Math.PI;
}

function vertexOffset(positions: Float32Array, index: number, proxy: Proxy) {
  return Math.abs(positions[index * 3] * proxy.nx + positions[index * 3 + 1] * proxy.ny + positions[index * 3 + 2] * proxy.nz - proxy.d);
}

function accepts(data: ReturnType<typeof prepare>, face: number, proxy: Proxy, radius: number) {
  if (!(data.area[face] > 1e-10)) return true;
  if (angleOf(data.normal, face, proxy) > ANGLE_LIMIT) return false;
  const indices = data.indices;
  for (let slot = 0; slot < 3; slot += 1) {
    if (vertexOffset(data.positions, indices[face * 3 + slot], proxy) > DISTANCE_LIMIT) return false;
  }
  const dx = data.centroid[face * 3] - proxy.cx;
  const dy = data.centroid[face * 3 + 1] - proxy.cy;
  const dz = data.centroid[face * 3 + 2] - proxy.cz;
  return dx * dx + dy * dy + dz * dz <= radius * radius;
}

function costOf(data: ReturnType<typeof prepare>, face: number, proxy: Proxy, radius: number) {
  const angle = data.area[face] > 1e-10 ? angleOf(data.normal, face, proxy) / ANGLE_LIMIT : 0;
  let distance = 0;
  for (let slot = 0; slot < 3; slot += 1) distance = Math.max(distance, vertexOffset(data.positions, data.indices[face * 3 + slot], proxy));
  const dx = data.centroid[face * 3] - proxy.cx;
  const dy = data.centroid[face * 3 + 1] - proxy.cy;
  const dz = data.centroid[face * 3 + 2] - proxy.cz;
  const reach = Math.sqrt(dx * dx + dy * dy + dz * dz) / radius;
  return angle * angle + (distance / DISTANCE_LIMIT) ** 2 + 0.2 * reach * reach;
}

function planeFromFace(data: ReturnType<typeof prepare>, face: number): Proxy {
  return {
    nx: data.normal[face * 3],
    ny: data.normal[face * 3 + 1],
    nz: data.normal[face * 3 + 2],
    d: data.normal[face * 3] * data.centroid[face * 3] + data.normal[face * 3 + 1] * data.centroid[face * 3 + 1] + data.normal[face * 3 + 2] * data.centroid[face * 3 + 2],
    cx: data.centroid[face * 3],
    cy: data.centroid[face * 3 + 1],
    cz: data.centroid[face * 3 + 2],
  };
}

function fitFaces(data: ReturnType<typeof prepare>, members: number[]): Proxy {
  if (members.length === 1) return planeFromFace(data, members[0]);
  let weight = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let ax = 0;
  let ay = 0;
  let az = 0;
  for (const face of members) {
    const mass = Math.max(data.area[face], 1e-8);
    weight += mass;
    cx += mass * data.centroid[face * 3];
    cy += mass * data.centroid[face * 3 + 1];
    cz += mass * data.centroid[face * 3 + 2];
    ax += mass * data.normal[face * 3];
    ay += mass * data.normal[face * 3 + 1];
    az += mass * data.normal[face * 3 + 2];
  }
  cx /= weight;
  cy /= weight;
  cz /= weight;
  let c00 = 0;
  let c01 = 0;
  let c02 = 0;
  let c11 = 0;
  let c12 = 0;
  let c22 = 0;
  const { positions, indices } = data;
  for (const face of members) {
    const mass = Math.max(data.area[face], 1e-8) / 3;
    for (let slot = 0; slot < 3; slot += 1) {
      const vertex = indices[face * 3 + slot] * 3;
      const x = positions[vertex] - cx;
      const y = positions[vertex + 1] - cy;
      const z = positions[vertex + 2] - cz;
      c00 += mass * x * x;
      c01 += mass * x * y;
      c02 += mass * x * z;
      c11 += mass * y * y;
      c12 += mass * y * z;
      c22 += mass * z * z;
    }
  }
  const trace = c00 + c11 + c22;
  let x = ax;
  let y = ay;
  let z = az;
  let length = Math.hypot(x, y, z);
  if (length < 1e-8) {
    x = 0;
    y = 1;
    z = 0;
    length = 1;
  }
  x /= length;
  y /= length;
  z /= length;
  for (let step = 0; step < 10; step += 1) {
    const nx = (trace - c00) * x - c01 * y - c02 * z;
    const ny = -c01 * x + (trace - c11) * y - c12 * z;
    const nz = -c02 * x - c12 * y + (trace - c22) * z;
    const next = Math.hypot(nx, ny, nz) || 1;
    x = nx / next;
    y = ny / next;
    z = nz / next;
  }
  const align = x * ax + y * ay + z * az;
  if (align < 0) {
    x = -x;
    y = -y;
    z = -z;
  }
  const average = Math.hypot(ax, ay, az) || 1;
  if ((x * ax + y * ay + z * az) / average < 0.85) {
    x = ax / average;
    y = ay / average;
    z = az / average;
  }
  return { nx: x, ny: y, nz: z, d: x * cx + y * cy + z * cz, cx, cy, cz };
}

function grow(data: ReturnType<typeof prepare>, proxies: Proxy[], seeds: number[], radius: number) {
  const region = new Int32Array(data.faces);
  region.fill(-1);
  const heap = new CostHeap();
  for (let index = 0; index < seeds.length; index += 1) {
    if (seeds[index] >= 0) heap.push(0, seeds[index], index);
  }
  while (heap.size) {
    const item = heap.pop();
    if (region[item.face] >= 0) continue;
    if (!accepts(data, item.face, proxies[item.region], radius)) continue;
    region[item.face] = item.region;
    for (let slot = 0; slot < 3; slot += 1) {
      const next = data.neighbor[item.face * 3 + slot];
      if (next < 0 || region[next] >= 0) continue;
      heap.push(costOf(data, next, proxies[item.region], radius), next, item.region);
    }
  }
  return region;
}

function absorb(data: ReturnType<typeof prepare>, region: Int32Array, proxies: Proxy[], radius: number) {
  const pending: number[] = [];
  for (let face = 0; face < data.faces; face += 1) if (region[face] < 0) pending.push(face);
  let head = 0;
  while (head < pending.length) {
    const seed = pending[head++];
    if (region[seed] >= 0) continue;
    const proxy = planeFromFace(data, seed);
    const index = proxies.length;
    proxies.push(proxy);
    region[seed] = index;
    const queue = [seed];
    while (queue.length) {
      const face = queue.pop()!;
      for (let slot = 0; slot < 3; slot += 1) {
        const next = data.neighbor[face * 3 + slot];
        if (next < 0 || region[next] >= 0) continue;
        if (!accepts(data, next, proxy, radius)) continue;
        region[next] = index;
        queue.push(next);
      }
    }
  }
}

function listsOf(region: Int32Array, count: number) {
  const lists: number[][] = Array.from({ length: count }, () => []);
  for (let face = 0; face < region.length; face += 1) if (region[face] >= 0) lists[region[face]].push(face);
  return lists;
}

function segment(data: ReturnType<typeof prepare>, facetSize: number) {
  const grid = facetSize;
  const radius = facetSize * 0.75;
  const buckets = new Map<string, { face: number; distance: number }>();
  for (let face = 0; face < data.faces; face += 1) {
    if (!(data.area[face] > 1e-10)) continue;
    const x = data.centroid[face * 3];
    const y = data.centroid[face * 3 + 1];
    const z = data.centroid[face * 3 + 2];
    const ix = Math.floor(x / grid);
    const iy = Math.floor(y / grid);
    const iz = Math.floor(z / grid);
    const dx = x - (ix + 0.5) * grid;
    const dy = y - (iy + 0.5) * grid;
    const dz = z - (iz + 0.5) * grid;
    const distance = dx * dx + dy * dy + dz * dz;
    const key = `${ix}:${iy}:${iz}`;
    const prior = buckets.get(key);
    if (!prior || distance < prior.distance) buckets.set(key, { face, distance });
  }
  const seeds = [...buckets.values()].map((bucket) => bucket.face);
  let proxies = seeds.map((face) => planeFromFace(data, face));
  let region = grow(data, proxies, seeds, radius);
  absorb(data, region, proxies, radius);
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const lists = listsOf(region, proxies.length);
    const nextProxies: Proxy[] = [];
    const nextSeeds: number[] = [];
    for (let index = 0; index < lists.length; index += 1) {
      if (!lists[index].length) continue;
      const fitted = fitFaces(data, lists[index]);
      let seed = lists[index][0];
      let best = Infinity;
      for (const face of lists[index]) {
        const dx = data.centroid[face * 3] - fitted.cx;
        const dy = data.centroid[face * 3 + 1] - fitted.cy;
        const dz = data.centroid[face * 3 + 2] - fitted.cz;
        const distance = dx * dx + dy * dy + dz * dz;
        if (distance < best) {
          best = distance;
          seed = face;
        }
      }
      fitted.cx = data.centroid[seed * 3];
      fitted.cy = data.centroid[seed * 3 + 1];
      fitted.cz = data.centroid[seed * 3 + 2];
      nextProxies.push(fitted);
      nextSeeds.push(seed);
    }
    proxies = nextProxies;
    region = grow(data, proxies, nextSeeds, radius);
    absorb(data, region, proxies, radius);
  }
  for (let cleanup = 0; cleanup < 3; cleanup += 1) {
    const lists = listsOf(region, proxies.length);
    let evicted = 0;
    for (let index = 0; index < lists.length; index += 1) {
      if (lists[index].length < 2) continue;
      proxies[index] = fitFaces(data, lists[index]);
    }
    for (let face = 0; face < region.length; face += 1) {
      const index = region[face];
      if (index < 0) continue;
      if (accepts(data, face, proxies[index], radius * 1.15)) continue;
      region[face] = -1;
      evicted += 1;
    }
    if (!evicted) break;
    absorb(data, region, proxies, radius);
  }
  for (let face = 0; face < data.faces; face += 1) {
    if (data.area[face] > 1e-10 || region[face] >= 0) continue;
    for (let slot = 0; slot < 3; slot += 1) {
      const next = data.neighbor[face * 3 + slot];
      if (next >= 0 && region[next] >= 0) {
        region[face] = region[next];
        break;
      }
    }
  }
  for (let pass = 0; pass < 3; pass += 1) {
    const lists = listsOf(region, proxies.length);
    const areas = new Float64Array(proxies.length);
    for (let index = 0; index < lists.length; index += 1) {
      for (const face of lists[index]) areas[index] += data.area[face];
    }
    const adjacent: Map<number, number>[] = lists.map(() => new Map());
    for (let face = 0; face < data.faces; face += 1) {
      const source = region[face];
      if (source < 0) continue;
      for (let slot = 0; slot < 3; slot += 1) {
        const next = data.neighbor[face * 3 + slot];
        if (next < 0) continue;
        const target = region[next];
        if (target < 0 || target === source) continue;
        adjacent[source].set(target, (adjacent[source].get(target) ?? 0) + 1);
      }
    }
    const small = lists.map((_, index) => index).filter((index) => areas[index] > 0 && areas[index] <= facetSize * facetSize * 0.4);
    small.sort((left, right) => areas[left] - areas[right]);
    for (const source of small) {
      if (!(areas[source] > 0)) continue;
      let target = -1;
      let shared = 0;
      for (const [other, count] of adjacent[source]) {
        if (!(areas[other] > 0) || count <= shared) continue;
        shared = count;
        target = other;
      }
      if (target < 0 || areas[source] + areas[target] > facetSize * facetSize * 1.35) continue;
      if (lists[source].some((face) => region[face] !== source || !accepts(data, face, proxies[target], radius * 1.2))) continue;
      for (const face of lists[source]) region[face] = target;
      areas[target] += areas[source];
      areas[source] = 0;
    }
  }
  const keep = new Int32Array(proxies.length);
  keep.fill(-1);
  const compact: Proxy[] = [];
  for (let face = 0; face < region.length; face += 1) {
    const index = region[face];
    if (index < 0) continue;
    if (keep[index] < 0) {
      keep[index] = compact.length;
      compact.push(proxies[index]);
    }
    region[face] = keep[index];
  }
  return { region, proxies: compact };
}

function cross(a: number[], b: number[]) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function solvePlanes(planes: Proxy[]) {
  const size = planes.length;
  const matrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const vector = [0, 0, 0];
  for (const plane of planes) {
    const normal = [plane.nx, plane.ny, plane.nz];
    for (let row = 0; row < 3; row += 1) {
      vector[row] += normal[row] * plane.d;
      for (let column = 0; column < 3; column += 1) matrix[row][column] += normal[row] * normal[column];
    }
  }
  const rows = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < 3; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 3; row += 1) if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
    if (Math.abs(rows[pivot][column]) < 1e-7) return null;
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    const scale = rows[column][column];
    for (let entry = column; entry < 4; entry += 1) rows[column][entry] /= scale;
    for (let row = 0; row < 3; row += 1) {
      if (row === column) continue;
      const factor = rows[row][column];
      for (let entry = column; entry < 4; entry += 1) rows[row][entry] -= factor * rows[column][entry];
    }
  }
  if (size < 1) return null;
  return [rows[0][3], rows[1][3], rows[2][3]];
}

function projectLine(origin: number[], first: Proxy, second: Proxy) {
  const n1 = [first.nx, first.ny, first.nz];
  const n2 = [second.nx, second.ny, second.nz];
  const parallel = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
  const sine = 1 - parallel * parallel;
  if (sine < 0.02) return null;
  const a = (first.d - second.d * parallel) / sine;
  const b = (second.d - first.d * parallel) / sine;
  const point = [a * n1[0] + b * n2[0], a * n1[1] + b * n2[1], a * n1[2] + b * n2[2]];
  const direction = cross(n1, n2);
  const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
  direction[0] /= length;
  direction[1] /= length;
  direction[2] /= length;
  const along = (origin[0] - point[0]) * direction[0] + (origin[1] - point[1]) * direction[1] + (origin[2] - point[2]) * direction[2];
  return [point[0] + direction[0] * along, point[1] + direction[1] * along, point[2] + direction[2] * along];
}

function projectPlane(origin: number[], plane: Proxy) {
  const signed = origin[0] * plane.nx + origin[1] * plane.ny + origin[2] * plane.nz - plane.d;
  return [origin[0] - signed * plane.nx, origin[1] - signed * plane.ny, origin[2] - signed * plane.nz];
}

function span(left: number[], right: number[]) {
  return Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
}

function clampTo(origin: number[], target: number[]) {
  const length = span(origin, target);
  if (length <= DISTANCE_LIMIT || length < 1e-8) return target;
  const scale = DISTANCE_LIMIT / length;
  return [origin[0] + (target[0] - origin[0]) * scale, origin[1] + (target[1] - origin[1]) * scale, origin[2] + (target[2] - origin[2]) * scale];
}

function snapVertices(data: ReturnType<typeof prepare>, region: Int32Array, proxies: Proxy[]) {
  const original = new Float32Array(data.positions);
  const groups: number[][] = Array.from({ length: data.vertices }, () => []);
  for (let face = 0; face < data.faces; face += 1) {
    const index = region[face];
    if (index < 0) continue;
    for (let slot = 0; slot < 3; slot += 1) {
      const vertex = data.indices[face * 3 + slot];
      const group = groups[vertex];
      if (!group.includes(index)) group.push(index);
    }
  }
  const next = new Float32Array(original);
  for (let vertex = 0; vertex < data.vertices; vertex += 1) {
    const origin = [original[vertex * 3], original[vertex * 3 + 1], original[vertex * 3 + 2]];
    if (origin[1] <= 0) continue;
    const planes = groups[vertex].map((index) => proxies[index]).filter((plane) => plane);
    if (!planes.length) continue;
    let target: number[] | null = null;
    if (planes.length === 1) target = projectPlane(origin, planes[0]);
    else if (planes.length === 2) target = projectLine(origin, planes[0], planes[1]) ?? projectPlane(origin, planes[0]);
    else target = solvePlanes(planes) ?? projectLine(origin, planes[0], planes[1]) ?? projectPlane(origin, planes[0]);
    target = clampTo(origin, target);
    for (let step = 0; step < 3; step += 1) {
      let x = 0;
      let y = 0;
      let z = 0;
      for (const plane of planes) {
        const signed = target[0] * plane.nx + target[1] * plane.ny + target[2] * plane.nz - plane.d;
        x += signed * plane.nx;
        y += signed * plane.ny;
        z += signed * plane.nz;
      }
      const candidate = [target[0] - x / planes.length, target[1] - y / planes.length, target[2] - z / planes.length];
      if (span(origin, candidate) > DISTANCE_LIMIT) break;
      target = candidate;
    }
    target = clampTo(origin, target);
    next[vertex * 3] = target[0];
    next[vertex * 3 + 1] = target[1];
    next[vertex * 3 + 2] = target[2];
  }
  repair(data, original, next);
  data.positions.set(next);
  let deviation = 0;
  for (let vertex = 0; vertex < data.vertices; vertex += 1) {
    deviation = Math.max(deviation, Math.hypot(next[vertex * 3] - original[vertex * 3], next[vertex * 3 + 1] - original[vertex * 3 + 1], next[vertex * 3 + 2] - original[vertex * 3 + 2]));
  }
  return deviation;
}

function faceNormal(positions: Float32Array, indices: Uint32Array, face: number) {
  const a = indices[face * 3] * 3;
  const b = indices[face * 3 + 1] * 3;
  const c = indices[face * 3 + 2] * 3;
  const abx = positions[b] - positions[a];
  const aby = positions[b + 1] - positions[a + 1];
  const abz = positions[b + 2] - positions[a + 2];
  const acx = positions[c] - positions[a];
  const acy = positions[c + 1] - positions[a + 1];
  const acz = positions[c + 2] - positions[a + 2];
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  const length = Math.hypot(nx, ny, nz);
  return { nx, ny, nz, length };
}

function repair(data: ReturnType<typeof prepare>, original: Float32Array, next: Float32Array) {
  for (let pass = 0; pass < 6; pass += 1) {
    const bad: number[] = [];
    for (let face = 0; face < data.faces; face += 1) {
      const before = faceNormal(original, data.indices, face);
      const after = faceNormal(next, data.indices, face);
      const dot = before.nx * after.nx + before.ny * after.ny + before.nz * after.nz;
      if (before.length < 1e-8) continue;
      if (dot <= 0 || after.length < before.length * 0.02) bad.push(face);
    }
    if (!bad.length) break;
    const revert = new Uint8Array(data.vertices);
    for (const face of bad) {
      for (let slot = 0; slot < 3; slot += 1) revert[data.indices[face * 3 + slot]] = 1;
    }
    for (let vertex = 0; vertex < data.vertices; vertex += 1) {
      if (!revert[vertex]) continue;
      if (pass === 5) {
        next[vertex * 3] = original[vertex * 3];
        next[vertex * 3 + 1] = original[vertex * 3 + 1];
        next[vertex * 3 + 2] = original[vertex * 3 + 2];
        continue;
      }
      next[vertex * 3] = original[vertex * 3] * 0.45 + next[vertex * 3] * 0.55;
      next[vertex * 3 + 1] = original[vertex * 3 + 1] * 0.45 + next[vertex * 3 + 1] * 0.55;
      next[vertex * 3 + 2] = original[vertex * 3 + 2] * 0.45 + next[vertex * 3 + 2] * 0.55;
    }
  }
}

function sharpShare(data: ReturnType<typeof prepare>) {
  let sharp = 0;
  let total = 0;
  for (let face = 0; face < data.faces; face += 1) {
    for (let slot = 0; slot < 3; slot += 1) {
      const other = data.neighbor[face * 3 + slot];
      if (other < face) continue;
      const a = data.indices[face * 3 + slot];
      const b = data.indices[face * 3 + (slot + 1) % 3];
      const length = Math.hypot(data.positions[a * 3] - data.positions[b * 3], data.positions[a * 3 + 1] - data.positions[b * 3 + 1], data.positions[a * 3 + 2] - data.positions[b * 3 + 2]);
      total += length;
      const afterA = faceNormal(data.positions, data.indices, face);
      const afterB = faceNormal(data.positions, data.indices, other);
      const denom = afterA.length * afterB.length;
      if (!(denom > 0)) continue;
      const dot = (afterA.nx * afterB.nx + afterA.ny * afterB.ny + afterA.nz * afterB.nz) / denom;
      const angle = Math.acos(Math.min(1, Math.max(-1, dot))) * 180 / Math.PI;
      if (angle > 10) sharp += length;
    }
  }
  return { ratio: total > 0 ? sharp / total : 0, sharp, total };
}

function planeResidual(data: ReturnType<typeof prepare>, region: Int32Array, proxies: Proxy[]) {
  let max = 0;
  for (let face = 0; face < data.faces; face += 1) {
    const index = region[face];
    if (index < 0) continue;
    for (let slot = 0; slot < 3; slot += 1) max = Math.max(max, vertexOffset(data.positions, data.indices[face * 3 + slot], proxies[index]));
  }
  return max;
}

async function manifoldStatus(wasm: Awaited<ReturnType<typeof loadBooleanKernel>>, mesh: Mesh) {
  try {
    const solid = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    const status = solid.status();
    solid.delete();
    return status === "NoError" ? "manifold" : status;
  } catch (error) {
    return error instanceof Error ? error.message : "non-manifold";
  }
}

async function facetOne(wasm: Awaited<ReturnType<typeof loadBooleanKernel>>, label: string, out: string, facetSize: number) {
  const started = Date.now();
  const source = readObj(path.join(SOURCE, `component-${label}.obj`));
  const data = prepare(source);
  const { region, proxies } = segment(data, facetSize);
  const deviation = snapVertices(data, region, proxies);
  const areas = new Float64Array(proxies.length);
  let totalArea = 0;
  let regions = 0;
  for (let face = 0; face < data.faces; face += 1) {
    if (region[face] < 0) continue;
    areas[region[face]] += data.area[face];
  }
  for (const area of areas) {
    if (area <= 0) continue;
    regions += 1;
    totalArea += area;
  }
  const mesh = { positions: data.positions, indices: data.indices };
  const status = await manifoldStatus(wasm, mesh);
  await writeObj(path.join(out, `component-${label}.obj`), asIso(mesh));
  const edges = sharpShare(data);
  const row = {
    component: label,
    regions,
    meanFacetArea: regions ? totalArea / regions : 0,
    maxDeviation: deviation,
    maxPlaneResidual: planeResidual(data, region, proxies),
    sharp: edges.ratio,
    sharpLength: edges.sharp,
    edgeLength: edges.total,
    faces: data.faces,
    manifold: status,
    sec: (Date.now() - started) / 1000,
    rss: Math.round(process.memoryUsage().rss / 1048576),
  };
  console.log(JSON.stringify(row));
  return row;
}

async function unionChunk(wasm: Awaited<ReturnType<typeof loadBooleanKernel>>, out: string) {
  const files = ["floor.obj", ...LABELS.map((label) => `component-${label}.obj`)];
  let acc: InstanceType<typeof wasm.Manifold> | null = null;
  for (const file of files) {
    const mesh = readObj(path.join(out, file));
    const piece = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    if (piece.status() !== "NoError") throw new Error(`${file} is ${piece.status()}`);
    if (!acc) {
      acc = piece;
      continue;
    }
    const next = acc.add(piece);
    acc.delete();
    piece.delete();
    if (next.status() !== "NoError") throw new Error(`chunk union failed at ${file}: ${next.status()}`);
    acc = next;
  }
  if (!acc) throw new Error("empty chunk");
  const raw = acc.getMesh();
  const status = acc.status();
  acc.delete();
  const stride = raw.numProp;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let vertex = 0; vertex < count; vertex += 1) {
    positions[vertex * 3] = raw.vertProperties[vertex * stride];
    positions[vertex * 3 + 1] = raw.vertProperties[vertex * stride + 1];
    positions[vertex * 3 + 2] = raw.vertProperties[vertex * stride + 2];
  }
  const mesh = { positions, indices: raw.triVerts };
  await writeObj(path.join(out, "chunk.obj"), asIso(mesh));
  return { faces: mesh.indices.length / 3, manifold: status === "NoError" ? "manifold" : status };
}

async function main() {
  const variant = process.argv[2];
  const facetSize = Number(process.argv[3]);
  if (!variant || !Number.isFinite(facetSize) || facetSize <= 0) {
    throw new Error("Usage: tsx scripts/facet-variant.ts <variant> <facetSizeFt>");
  }
  if (LOCKED.has(variant)) throw new Error(`${variant} is an existing variant and is left unchanged.`);
  const out = path.resolve(BLOCK, variant);
  const relative = path.relative(BLOCK, out);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("The variant must be a folder of studio-block.");
  const only = process.env.FACET_ONLY;
  mkdirSync(out, { recursive: true });
  copyFileSync(path.join(SOURCE, "floor.obj"), path.join(out, "floor.obj"));
  const wasm = await loadBooleanKernel();
  const rows = [];
  for (const label of LABELS) {
    if (only && label !== only) {
      copyFileSync(path.join(SOURCE, `component-${label}.obj`), path.join(out, `component-${label}.obj`));
      continue;
    }
    rows.push(await facetOne(wasm, label, out, facetSize));
  }
  if (only) {
    console.log(JSON.stringify({ variant, facetSize, only, rows }));
    return;
  }
  const chunk = await unionChunk(wasm, out);
  const regions = rows.reduce((sum, row) => sum + row.regions, 0);
  const area = rows.reduce((sum, row) => sum + row.meanFacetArea * row.regions, 0);
  const sharpLength = rows.reduce((sum, row) => sum + row.sharpLength, 0);
  const edgeLength = rows.reduce((sum, row) => sum + row.edgeLength, 0);
  const report = {
    source: "S2a",
    variant,
    facetSize,
    angleLimit: ANGLE_LIMIT,
    distanceLimit: DISTANCE_LIMIT,
    regions,
    meanFacetArea: regions ? area / regions : 0,
    maxDeviation: Math.max(...rows.map((row) => row.maxDeviation)),
    sharp: edgeLength > 0 ? sharpLength / edgeLength : 0,
    faces: rows.reduce((sum, row) => sum + row.faces, 0),
    manifold: rows.every((row) => row.manifold === "manifold") ? "manifold" : "check",
    chunk,
    components: rows,
  };
  writeFileSync(path.join(out, "facet-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  const catalog = JSON.parse(readFileSync(path.join(SOURCE, "components.json"), "utf8")) as {
    components: { file: string; faces: number }[];
    chunkFile: string;
    chunkFaces: number;
    chunkManifold: string;
  };
  for (const component of catalog.components) {
    const row = rows.find((item) => component.file === `component-${item.component}.obj`);
    if (row) component.faces = row.faces;
  }
  catalog.chunkFile = "chunk.obj";
  catalog.chunkFaces = chunk.faces;
  catalog.chunkManifold = chunk.manifold;
  writeFileSync(path.join(out, "components.json"), `${JSON.stringify(catalog, null, 2)}\n`);
  console.log(JSON.stringify({
    variant,
    regions: report.regions,
    meanFacetArea: report.meanFacetArea,
    maxDeviation: report.maxDeviation,
    sharp: report.sharp,
    faces: report.faces,
    manifold: report.manifold,
    chunk,
  }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
