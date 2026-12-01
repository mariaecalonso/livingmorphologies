/**
 * Second provisional lobby enclosure.
 * The first void thickening is only the spatial guide. New surface leaves the
 * refined rims. A07, the stored void, and the first experiment stay unchanged.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";

const GUIDE = "C:/Users/renat/AppData/Local/Temp/lobby-void/arch.bin";
const POCKET_FILE = "C:/Users/renat/AppData/Local/Temp/lobby-resolution/pockets.json";
const RECORD = "data/interpretation/lobby-void-emergence-provisional.json";
const PREVIEW = "C:/Users/renat/AppData/Local/Temp/lobby-void-2";
const LOBBY = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"];
const SPACES = ["P3", "P4", "P9"];
const CELL = 5;
const LAYERS = 5;
const STEP = 2.15;
const CLEARANCE = 8.4;

type Ring = { id: string; centroid: [number, number]; ring: number[][] };
type Front = {
  id: string;
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  neighbors: number[];
};

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function key(ix: number, iy: number, iz: number) {
  return `${ix},${iy},${iz}`;
}
function unit(x: number, y: number, z: number) {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length] as [number, number, number];
}

function pointInRing(x: number, z: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi) inside = !inside;
  }
  return inside;
}
function nearRing(x: number, z: number, ring: number[][], reach: number) {
  if (pointInRing(x, z, ring)) return true;
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const ax = ring[j][0];
    const az = ring[j][1];
    const bx = ring[i][0];
    const bz = ring[i][1];
    const abx = bx - ax;
    const abz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / (abx * abx + abz * abz + 1e-12)));
    best = Math.min(best, Math.hypot(x - (ax + abx * t), z - (az + abz * t)));
  }
  return best <= reach;
}

function closestOnTriangle(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
) {
  const abx = bx - ax; const aby = by - ay; const abz = bz - az;
  const acx = cx - ax; const acy = cy - ay; const acz = cz - az;
  const apx = px - ax; const apy = py - ay; const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [ax, ay, az] as const;
  const bpx = px - bx; const bpy = py - by; const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [bx, by, bz] as const;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [ax + abx * v, ay + aby * v, az + abz * v] as const;
  }
  const cpx = px - cx; const cpy = py - cy; const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [cx, cy, cz] as const;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [ax + acx * w, ay + acy * w, az + acz * w] as const;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return [bx + (cx - bx) * w, by + (cy - by) * w, bz + (cz - bz) * w] as const;
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return [ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w] as const;
}

function readGuide() {
  const bin = readFileSync(GUIDE);
  let cursor = 4;
  const count = bin.readUInt32LE(0);
  let positions = new Float32Array();
  let indices = new Uint32Array();
  for (let mesh = 0; mesh < count; mesh += 1) {
    const nameLen = bin.readUInt32LE(cursor);
    const vertCount = bin.readUInt32LE(cursor + 4);
    const indexCount = bin.readUInt32LE(cursor + 8);
    cursor += 16 + nameLen + (4 - (nameLen % 4)) % 4;
    positions = new Float32Array(vertCount * 3);
    new Uint8Array(positions.buffer).set(bin.subarray(cursor, cursor + vertCount * 12));
    cursor += vertCount * 12;
    indices = new Uint32Array(indexCount);
    new Uint8Array(indices.buffer).set(bin.subarray(cursor, cursor + indexCount * 4));
    cursor += indexCount * 4;
  }
  return { positions, indices };
}

function keepGuide(indices: Uint32Array) {
  const triangles = indices.length / 3;
  const owner = new Map<number, number[]>();
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = indices[triangle * 3 + corner];
      const list = owner.get(vertex);
      if (list) list.push(triangle);
      else owner.set(vertex, [triangle]);
    }
  }
  const seen = new Uint8Array(triangles);
  const keep: number[] = [];
  for (let start = 0; start < triangles; start += 1) {
    if (seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    const component: number[] = [];
    while (stack.length) {
      const triangle = stack.pop()!;
      component.push(triangle);
      for (let corner = 0; corner < 3; corner += 1) {
        const list = owner.get(indices[triangle * 3 + corner]);
        if (!list) continue;
        for (const other of list) {
          if (seen[other]) continue;
          seen[other] = 1;
          stack.push(other);
        }
      }
    }
    if (component.length < 80) continue;
    keep.push(...component);
  }
  return keep;
}

function largestComponent(indices: Uint32Array) {
  const triangles = indices.length / 3;
  const owner = new Map<number, number[]>();
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = indices[triangle * 3 + corner];
      const list = owner.get(vertex);
      if (list) list.push(triangle);
      else owner.set(vertex, [triangle]);
    }
  }
  const seen = new Uint8Array(triangles);
  let best: number[] = [];
  for (let start = 0; start < triangles; start += 1) {
    if (seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    const component: number[] = [];
    while (stack.length) {
      const triangle = stack.pop()!;
      component.push(triangle);
      for (let corner = 0; corner < 3; corner += 1) {
        const list = owner.get(indices[triangle * 3 + corner]);
        if (!list) continue;
        for (const other of list) {
          if (seen[other]) continue;
          seen[other] = 1;
          stack.push(other);
        }
      }
    }
    if (component.length > best.length) best = component;
  }
  return best;
}

function prune(positions: number[], indices: number[], minimum: number) {
  const triangles = indices.length / 3;
  const owner = new Map<number, number[]>();
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = indices[triangle * 3 + corner];
      const list = owner.get(vertex);
      if (list) list.push(triangle);
      else owner.set(vertex, [triangle]);
    }
  }
  const seen = new Uint8Array(triangles);
  const keep: number[] = [];
  let dropped = 0;
  for (let start = 0; start < triangles; start += 1) {
    if (seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    const component: number[] = [];
    while (stack.length) {
      const triangle = stack.pop()!;
      component.push(triangle);
      for (let corner = 0; corner < 3; corner += 1) {
        const list = owner.get(indices[triangle * 3 + corner]);
        if (!list) continue;
        for (const other of list) {
          if (seen[other]) continue;
          seen[other] = 1;
          stack.push(other);
        }
      }
    }
    if (component.length < minimum) {
      dropped += component.length;
      continue;
    }
    for (const triangle of component) keep.push(indices[triangle * 3], indices[triangle * 3 + 1], indices[triangle * 3 + 2]);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(keep), dropped };
}

function writeMeshes(file: string, meshes: { name: string; positions: Float32Array; indices: Uint32Array }[]) {
  let bytes = 4;
  for (const mesh of meshes) {
    const nameBytes = Buffer.byteLength(mesh.name);
    bytes += 16 + nameBytes + (4 - (nameBytes % 4)) % 4 + mesh.positions.byteLength + mesh.indices.byteLength;
  }
  const out = Buffer.alloc(bytes);
  out.writeUInt32LE(meshes.length, 0);
  let cursor = 4;
  for (const mesh of meshes) {
    const name = Buffer.from(mesh.name);
    out.writeUInt32LE(name.length, cursor);
    out.writeUInt32LE(mesh.positions.length / 3, cursor + 4);
    out.writeUInt32LE(mesh.indices.length, cursor + 8);
    out.writeUInt32LE(0, cursor + 12);
    cursor += 16;
    name.copy(out, cursor);
    cursor += name.length + (4 - (name.length % 4)) % 4;
    Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength).copy(out, cursor);
    cursor += mesh.positions.byteLength;
    Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength).copy(out, cursor);
    cursor += mesh.indices.byteLength;
  }
  writeFileSync(file, out);
}

async function main() {
  const pockets = (JSON.parse(readFileSync(POCKET_FILE, "utf8")) as { pockets: Ring[] }).pockets
    .filter((pocket) => SPACES.includes(pocket.id));
  const inLobby = (x: number, z: number) => pockets.some((pocket) => nearRing(x, z, pocket.ring, 16));
  const guide = readGuide();
  const guideTriangles = keepGuide(guide.indices).map((triangle) => triangle * 3);
  console.log("guide", guide.indices.length / 3, "kept", guideTriangles.length);
  const guideHash = new Map<string, number[]>();
  for (const triangle of guideTriangles) {
    const a = guide.indices[triangle] * 3;
    const b = guide.indices[triangle + 1] * 3;
    const c = guide.indices[triangle + 2] * 3;
    const x = (guide.positions[a] + guide.positions[b] + guide.positions[c]) / 3;
    const y = (guide.positions[a + 1] + guide.positions[b + 1] + guide.positions[c + 1]) / 3;
    const z = (guide.positions[a + 2] + guide.positions[b + 2] + guide.positions[c + 2]) / 3;
    const bucket = key(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
    const list = guideHash.get(bucket);
    if (list) list.push(triangle);
    else guideHash.set(bucket, [triangle]);
  }
  function closestGuide(px: number, py: number, pz: number, reach: number) {
    let best = Infinity;
    let point: readonly [number, number, number] | null = null;
    const rings = Math.ceil(reach / CELL);
    const ix = Math.floor(px / CELL);
    const iy = Math.floor(py / CELL);
    const iz = Math.floor(pz / CELL);
    for (let dx = -rings; dx <= rings; dx += 1) {
      for (let dy = -rings; dy <= rings; dy += 1) {
        for (let dz = -rings; dz <= rings; dz += 1) {
          const list = guideHash.get(key(ix + dx, iy + dy, iz + dz));
          if (!list) continue;
          for (const triangle of list) {
            const a = guide.indices[triangle] * 3;
            const b = guide.indices[triangle + 1] * 3;
            const c = guide.indices[triangle + 2] * 3;
            const hit = closestOnTriangle(
              px, py, pz,
              guide.positions[a], guide.positions[a + 1], guide.positions[a + 2],
              guide.positions[b], guide.positions[b + 1], guide.positions[b + 2],
              guide.positions[c], guide.positions[c + 1], guide.positions[c + 2],
            );
            const distance = Math.hypot(hit[0] - px, hit[1] - py, hit[2] - pz);
            if (distance < best) {
              best = distance;
              point = hit;
            }
          }
        }
      }
    }
    return { distance: best, point };
  }

  const meshes = LOBBY.map((id) => {
    const part = readSmoothedPart(id);
    const positions = floats(part.positions);
    const indices = indicesOf(part.indices);
    const count = positions.length / 3;
    const normal = new Float32Array(positions.length);
    const neighbors: number[][] = Array.from({ length: count }, () => []);
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const ia = indices[triangle];
      const ib = indices[triangle + 1];
      const ic = indices[triangle + 2];
      const ax = positions[ia * 3]; const ay = positions[ia * 3 + 1]; const az = positions[ia * 3 + 2];
      const bx = positions[ib * 3]; const by = positions[ib * 3 + 1]; const bz = positions[ib * 3 + 2];
      const cx = positions[ic * 3]; const cy = positions[ic * 3 + 1]; const cz = positions[ic * 3 + 2];
      const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      normal[ia * 3] += nx; normal[ia * 3 + 1] += ny; normal[ia * 3 + 2] += nz;
      normal[ib * 3] += nx; normal[ib * 3 + 1] += ny; normal[ib * 3 + 2] += nz;
      normal[ic * 3] += nx; normal[ic * 3 + 1] += ny; normal[ic * 3 + 2] += nz;
      neighbors[ia].push(ib, ic);
      neighbors[ib].push(ia, ic);
      neighbors[ic].push(ia, ib);
    }
    for (let vertex = 0; vertex < count; vertex += 1) {
      const [nx, ny, nz] = unit(normal[vertex * 3], normal[vertex * 3 + 1], normal[vertex * 3 + 2]);
      normal[vertex * 3] = nx; normal[vertex * 3 + 1] = ny; normal[vertex * 3 + 2] = nz;
    }
    return { id, positions, indices, normal, neighbors, moved: new Float32Array(positions) };
  });

  const fronts: Front[] = [];
  let movedCount = 0;
  let maxMove = 0;
  for (const mesh of meshes) {
    const count = mesh.positions.length / 3;
    const distance = new Float32Array(count);
    distance.fill(1e6);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const x = mesh.positions[vertex * 3];
      const y = mesh.positions[vertex * 3 + 1];
      const z = mesh.positions[vertex * 3 + 2];
      if (y < 4.2 || y > 26 || !inLobby(x, z)) continue;
      const hit = closestGuide(x, y, z, 8);
      if (!hit.point || hit.distance > 7) continue;
      const facing = mesh.normal[vertex * 3] * (hit.point[0] - x)
        + mesh.normal[vertex * 3 + 1] * (hit.point[1] - y)
        + mesh.normal[vertex * 3 + 2] * (hit.point[2] - z);
      if (facing < 0.15 * hit.distance) continue;
      distance[vertex] = hit.distance;
    }
    const local: number[] = [];
    const localOf = new Map<number, number>();
    for (let vertex = 0; vertex < count; vertex += 1) {
      if (distance[vertex] > 5) continue;
      let closer = false;
      let farther = false;
      const seen = new Set<number>();
      for (const neighbor of mesh.neighbors[vertex]) {
        if (seen.has(neighbor)) continue;
        seen.add(neighbor);
        if (distance[neighbor] < distance[vertex] - 0.3) closer = true;
        if (distance[neighbor] > distance[vertex] + 0.9) farther = true;
      }
      if (closer || !farther) continue;
      localOf.set(vertex, local.length);
      local.push(vertex);
    }
    const groups: number[][] = local.map(() => []);
    for (let index = 0; index < local.length; index += 1) {
      const seen = new Set<number>();
      for (const neighbor of mesh.neighbors[local[index]]) {
        const other = localOf.get(neighbor);
        if (other === undefined || seen.has(other)) continue;
        seen.add(other);
        groups[index].push(other);
      }
    }
    for (let index = 0; index < local.length; index += 1) {
      if (groups[index].length > 0) continue;
      const vertex = local[index];
      const x = mesh.positions[vertex * 3];
      const y = mesh.positions[vertex * 3 + 1];
      const z = mesh.positions[vertex * 3 + 2];
      for (let other = 0; other < local.length; other += 1) {
        if (other === index) continue;
        const dx = mesh.positions[local[other] * 3] - x;
        const dy = mesh.positions[local[other] * 3 + 1] - y;
        const dz = mesh.positions[local[other] * 3 + 2] - z;
        if (dx * dx + dy * dy + dz * dz < 10) {
          groups[index].push(other);
          if (groups[index].length === 3) break;
        }
      }
    }
    const frontStart = fronts.length;
    const frontIndex = new Map<number, number>();
    let cursor = fronts.length;
    for (let index = 0; index < local.length; index += 1) {
      if (groups[index].length === 0) continue;
      frontIndex.set(index, cursor);
      cursor += 1;
    }
    for (let index = 0; index < local.length; index += 1) {
      if (!frontIndex.has(index)) continue;
      const vertex = local[index];
      const amp = (mesh.normal[vertex * 3 + 1] > 0.55 ? 0.45 : 1.15)
        * Math.max(0.3, Math.min(1, (5 - distance[vertex]) / 3));
      mesh.moved[vertex * 3] += mesh.normal[vertex * 3] * amp;
      mesh.moved[vertex * 3 + 1] += mesh.normal[vertex * 3 + 1] * amp;
      mesh.moved[vertex * 3 + 2] += mesh.normal[vertex * 3 + 2] * amp;
      movedCount += 1;
      maxMove = Math.max(maxMove, amp);
      const seen = new Set<number>();
      for (const neighbor of mesh.neighbors[vertex]) {
        if (seen.has(neighbor) || localOf.has(neighbor)) continue;
        seen.add(neighbor);
        if (distance[neighbor] > 9) continue;
        const falloff = 0.4;
        mesh.moved[neighbor * 3] += mesh.normal[neighbor * 3] * amp * falloff;
        mesh.moved[neighbor * 3 + 1] += mesh.normal[neighbor * 3 + 1] * amp * falloff;
        mesh.moved[neighbor * 3 + 2] += mesh.normal[neighbor * 3 + 2] * amp * falloff;
        movedCount += 1;
      }
      fronts.push({
        id: mesh.id,
        x: mesh.moved[vertex * 3],
        y: mesh.moved[vertex * 3 + 1],
        z: mesh.moved[vertex * 3 + 2],
        nx: mesh.normal[vertex * 3],
        ny: mesh.normal[vertex * 3 + 1],
        nz: mesh.normal[vertex * 3 + 2],
        neighbors: groups[index].flatMap((other) => {
          const found = frontIndex.get(other);
          return found === undefined ? [] : [found];
        }),
      });
    }
    console.log(mesh.id, "front", fronts.length - frontStart, "of", local.length);
  }

  const frontHash = new Map<string, number[]>();
  fronts.forEach((front, index) => {
    const bucket = key(Math.floor(front.x / 8), Math.floor(front.y / 8), Math.floor(front.z / 8));
    const list = frontHash.get(bucket);
    if (list) list.push(index);
    else frontHash.set(bucket, [index]);
  });
  function nearestOther(x: number, y: number, z: number, id: string, reach: number) {
    let best = reach;
    let found: Front | null = null;
    const ix = Math.floor(x / 8);
    const iy = Math.floor(y / 8);
    const iz = Math.floor(z / 8);
    const rings = Math.ceil(reach / 8);
    for (let dx = -rings; dx <= rings; dx += 1) {
      for (let dy = -rings; dy <= rings; dy += 1) {
        for (let dz = -rings; dz <= rings; dz += 1) {
          const list = frontHash.get(key(ix + dx, iy + dy, iz + dz));
          if (!list) continue;
          for (const index of list) {
            const front = fronts[index];
            if (front.id === id) continue;
            const distance = Math.hypot(front.x - x, front.y - y, front.z - z);
            if (distance < best) {
              best = distance;
              found = front;
            }
          }
        }
      }
    }
    return found;
  }

  const positions: number[] = [];
  const indices: number[] = [];
  const x0 = -50;
  const z0 = -578;
  const step = 2.6;
  const nx = 42;
  const nz = 66;
  const slot = new Int32Array(nx * nz);
  slot.fill(-1);
  function blendAt(x: number, z: number) {
    let weight = 0;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let solids = 0;
    const seen = new Set<string>();
    const ix = Math.floor(x / 8);
    const iz = Math.floor(z / 8);
    for (let dx = -3; dx <= 3; dx += 1) {
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dz = -3; dz <= 3; dz += 1) {
          const list = frontHash.get(key(ix + dx, 1 + dy, iz + dz));
          if (!list) continue;
          for (const index of list) {
            const front = fronts[index];
            const dxp = x - front.x;
            const dzp = z - front.z;
            const plan = Math.hypot(dxp, dzp);
            if (plan > 24 || plan < 0.05) continue;
            const facing = (front.nx * dxp + front.nz * dzp) / plan;
            if (facing < 0.02 && plan > 7) continue;
            const t = Math.min(1, plan / 18);
            const reach = plan * (1 - t) * (1 - t);
            const ox = front.x + front.nx * reach;
            const oy = front.y + front.ny * reach;
            const oz = front.z + front.nz * reach;
            const influence = Math.max(0.05, facing) / (plan * plan + 20);
            weight += influence;
            sx += influence * ox;
            sy += influence * Math.max(oy, CLEARANCE);
            sz += influence * oz;
            if (!seen.has(front.id)) {
              seen.add(front.id);
              solids += 1;
            }
          }
        }
      }
    }
    if (weight < 1e-6 || solids < 1) return null;
    return { x: sx / weight, y: Math.max(CLEARANCE, sy / weight), z: sz / weight, solids };
  }
  for (let ix = 0; ix < nx; ix += 1) {
    for (let iz = 0; iz < nz; iz += 1) {
      const x = x0 + ix * step;
      const z = z0 + iz * step;
      if (!inLobby(x, z)) continue;
      const hit = closestGuide(x, 15, z, 8);
      if (!hit.point || hit.distance > 5.8) continue;
      const blended = blendAt(x, z);
      if (!blended || blended.y > 26) continue;
      slot[ix * nz + iz] = positions.length / 3;
      positions.push(blended.x, blended.y, blended.z);
    }
  }
  for (let index = 0; index < positions.length / 3; index += 1) {
    const near = nearestOther(positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2], "", 4.6);
    if (!near) continue;
    const distance = Math.hypot(near.x - positions[index * 3], near.y - positions[index * 3 + 1], near.z - positions[index * 3 + 2]);
    const pull = Math.max(0, 1 - distance / 4.6) * 0.82;
    positions[index * 3] += (near.x - positions[index * 3]) * pull;
    positions[index * 3 + 1] += (near.y - positions[index * 3 + 1]) * pull;
    positions[index * 3 + 2] += (near.z - positions[index * 3 + 2]) * pull;
  }
  const pin = new Uint8Array(positions.length / 3);
  for (let index = 0; index < positions.length / 3; index += 1) {
    const near = nearestOther(positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2], "", 3.2);
    if (near) pin[index] = 1;
  }
  for (let pass = 0; pass < 6; pass += 1) {
    const next = positions.slice();
    for (let ix = 1; ix < nx - 1; ix += 1) {
      for (let iz = 1; iz < nz - 1; iz += 1) {
        const id = slot[ix * nz + iz];
        if (id < 0 || pin[id]) continue;
        let x = 0; let y = 0; let z = 0; let n = 0;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const other = slot[(ix + dx) * nz + (iz + dz)];
          if (other < 0) continue;
          x += positions[other * 3]; y += positions[other * 3 + 1]; z += positions[other * 3 + 2]; n += 1;
        }
        if (n < 2) continue;
        next[id * 3] = positions[id * 3] * 0.42 + (x / n) * 0.58;
        next[id * 3 + 1] = positions[id * 3 + 1] * 0.42 + (y / n) * 0.58;
        next[id * 3 + 2] = positions[id * 3 + 2] * 0.42 + (z / n) * 0.58;
      }
    }
    for (let i = 0; i < next.length; i += 1) positions[i] = next[i];
  }
  for (let ix = 0; ix < nx - 1; ix += 1) {
    for (let iz = 0; iz < nz - 1; iz += 1) {
      const a = slot[ix * nz + iz];
      const b = slot[(ix + 1) * nz + iz];
      const c = slot[(ix + 1) * nz + (iz + 1)];
      const d = slot[ix * nz + (iz + 1)];
      if (a < 0 || b < 0 || c < 0 || d < 0) continue;
      indices.push(a, d, c, a, c, b);
    }
  }
  let welds = 0;
  for (let index = 0; index < fronts.length; index += 1) {
    const front = fronts[index];
    for (const neighbor of front.neighbors) {
      if (neighbor < index) continue;
      const other = fronts[neighbor];
      if (!other || other.id !== front.id) continue;
      const ga = nearestSlot(front.x, front.z);
      const gb = nearestSlot(other.x, other.z);
      if (ga < 0 || gb < 0 || ga === gb) continue;
      const gapA = Math.hypot(positions[ga * 3] - front.x, positions[ga * 3 + 1] - front.y, positions[ga * 3 + 2] - front.z);
      const gapB = Math.hypot(positions[gb * 3] - other.x, positions[gb * 3 + 1] - other.y, positions[gb * 3 + 2] - other.z);
      if (gapA > 2.6 || gapB > 2.6) continue;
      const a = positions.length / 3;
      positions.push(front.x, front.y, front.z);
      const b = positions.length / 3;
      positions.push(other.x, other.y, other.z);
      indices.push(a, b, gb, a, gb, ga);
      welds += 1;
    }
  }
  function nearestSlot(x: number, z: number) {
    const ix = Math.round((x - x0) / step);
    const iz = Math.round((z - z0) / step);
    let best = -1;
    let distance = 4.4;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        const sx = ix + dx;
        const sz = iz + dz;
        if (sx < 0 || sz < 0 || sx >= nx || sz >= nz) continue;
        const id = slot[sx * nz + sz];
        if (id < 0) continue;
        const gap = Math.hypot(positions[id * 3] - x, positions[id * 3 + 2] - z);
        if (gap < distance) {
          distance = gap;
          best = id;
        }
      }
    }
    return best;
  }
  const bridges = welds;
  const pruned = prune(positions, indices, 80);
  console.log("span", { vertices: pruned.positions.length / 3, triangles: pruned.indices.length / 3, dropped: pruned.dropped, fronts: fronts.length, moved: movedCount, maxMove: Number(maxMove.toFixed(2)), bridges });
  mkdirSync(PREVIEW, { recursive: true });
  writeMeshes(`${PREVIEW}/scene.bin`, meshes.map((mesh) => ({ name: mesh.id, positions: mesh.moved, indices: mesh.indices })));
  writeMeshes(`${PREVIEW}/arch.bin`, [{ name: "emergence", positions: pruned.positions, indices: pruned.indices }]);
  writeFileSync(RECORD, JSON.stringify({
    contract: "lobby-void-emergence-provisional-v1",
    status: "provisional",
    approved: false,
    acceptedModel: false,
    reference: "data/interpretation/lobby-void-enclosure-provisional.json",
    guide: "The first void thickening limits where new surface may exist. It is not copied or smoothed.",
    source: "data/interpretation/smoothed-parts",
    sourceIds: LOBBY,
    voidStanding: "pose-unverified",
    parameters: { layers: LAYERS, stepFt: STEP, clearanceFt: CLEARANCE, frontDistanceFt: 5, guideCorridorFt: 6.4 },
    measurement: {
      guideTrianglesKept: guideTriangles.length,
      frontVertices: fronts.length,
      modifiedRefinedVertices: movedCount,
      maxAttachmentMoveFt: Number(maxMove.toFixed(2)),
      generatedTriangles: pruned.indices.length / 3,
      droppedFragmentTriangles: pruned.dropped,
      bridges,
    },
    assumptions: [
      "The three largest measured open floors remain the pockets.",
      "Only the front vertices facing the guide, and their immediate neighbors, move. Every other refined vertex is copied exactly.",
      "New surface stops below 8.4 ft so the walking pockets stay open.",
      "The first experiment and the stored void are unchanged.",
    ],
  }, null, 2));
  console.log("wrote", RECORD);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
