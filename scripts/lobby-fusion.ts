/**
 * Provisional CONNECT: local smooth-min fusion of facing refined surfaces.
 * The kernel matches lib/skill6/patch.ts (smoothMin, then surface nets).
 * The uncapped loft remains the reference and is not replaced.
 * Skill 6 itself is not modified. A03 is not given a new operation.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { closestOnTriangle } from "@/lib/skill6/geometry";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { readAtlasIntent } from "@/lib/interpretation/pipeline/compile";
import { entersHabitableEnvelope } from "@/lib/interpretation/pipeline/constraint-geometry";

const PREVIEW = "C:/Users/renat/AppData/Local/Temp/lobby-fusion";
const RECORD = "data/interpretation/lobby-fusion-provisional.json";
const LOBBY = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"];
const CELL = 4;

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function bucketKey(ix: number, iy: number, iz: number) {
  return `${ix},${iy},${iz}`;
}
function smoothMin(a: number, b: number, radius: number) {
  const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (b - a) / Math.max(radius, 1e-4)));
  return a * h + b * (1 - h) - radius * h * (1 - h);
}

type Volume = { polygon?: { x: number; z: number }[] | null; minY?: number | null; maxY?: number | null };
type Face = { ax: number; ay: number; az: number; bx: number; by: number; bz: number; cx: number; cy: number; cz: number; nx: number; ny: number; nz: number };
type Mesh = { id: string; positions: Float32Array; indices: Uint32Array; moved: Float32Array; faces: Face[]; hash: Map<string, number[]> };

function build(id: string): Mesh {
  const part = readSmoothedPart(id);
  const positions = floats(part.positions);
  const indices = indicesOf(part.indices);
  const faces: Face[] = [];
  const hash = new Map<string, number[]>();
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const a = indices[triangle] * 3;
    const b = indices[triangle + 1] * 3;
    const c = indices[triangle + 2] * 3;
    const ax = positions[a]; const ay = positions[a + 1]; const az = positions[a + 2];
    const bx = positions[b]; const by = positions[b + 1]; const bz = positions[b + 2];
    const cx = positions[c]; const cy = positions[c + 1]; const cz = positions[c + 2];
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const span = Math.hypot(nx, ny, nz);
    if (span < 1e-8) continue;
    nx /= span; ny /= span; nz /= span;
    const index = faces.length;
    faces.push({ ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz });
    const bucket = bucketKey(Math.floor((ax + bx + cx) / 3 / CELL), Math.floor((ay + by + cy) / 3 / CELL), Math.floor((az + bz + cz) / 3 / CELL));
    const list = hash.get(bucket);
    if (list) list.push(index);
    else hash.set(bucket, [index]);
  }
  return { id, positions, indices, moved: new Float32Array(positions), faces, hash };
}

function nearest(mesh: Mesh, x: number, y: number, z: number, reach: number) {
  let best = reach;
  let nx = 0; let ny = 1; let nz = 0;
  let px = x; let py = y; let pz = z;
  const ix = Math.floor(x / CELL);
  const iy = Math.floor(y / CELL);
  const iz = Math.floor(z / CELL);
  const rings = Math.ceil(reach / CELL);
  for (let dx = -rings; dx <= rings; dx += 1) {
    for (let dy = -rings; dy <= rings; dy += 1) {
      for (let dz = -rings; dz <= rings; dz += 1) {
        const list = mesh.hash.get(bucketKey(ix + dx, iy + dy, iz + dz));
        if (!list) continue;
        for (const index of list) {
          const face = mesh.faces[index];
          const point = closestOnTriangle([x, y, z], [face.ax, face.ay, face.az], [face.bx, face.by, face.bz], [face.cx, face.cy, face.cz]);
          const gap = Math.hypot(point[0] - x, point[1] - y, point[2] - z);
          if (gap >= best) continue;
          best = gap;
          nx = face.nx; ny = face.ny; nz = face.nz;
          px = point[0]; py = point[1]; pz = point[2];
        }
      }
    }
  }
  return { gap: best, nx, ny, nz, x: px, y: py, z: pz };
}

function blocked(volumes: Volume[], x: number, y: number, z: number) {
  return volumes.some((volume) => entersHabitableEnvelope({ x, y, z }, volume));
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

function surfaceNets(field: Float32Array, nx: number, ny: number, nz: number, origin: number[], cell: number) {
  const at = (x: number, y: number, z: number) => field[x + nx * (y + ny * z)];
  const cellsX = nx - 1;
  const cellsY = ny - 1;
  const cellsZ = nz - 1;
  const vert = new Int32Array(cellsX * cellsY * cellsZ).fill(-1);
  const positions: number[] = [];
  const cellIndex = (x: number, y: number, z: number) => x + cellsX * (y + cellsY * z);
  const corner: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const edges: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  for (let z = 0; z < cellsZ; z += 1) {
    for (let y = 0; y < cellsY; y += 1) {
      for (let x = 0; x < cellsX; x += 1) {
        const values = corner.map(([cx, cy, cz]) => at(x + cx, y + cy, z + cz));
        if (values.every((value) => value > 0) || values.every((value) => value <= 0)) continue;
        let sx = 0; let sy = 0; let sz = 0; let crossings = 0;
        for (const [left, right] of edges) {
          const a = values[left];
          const b = values[right];
          if ((a > 0) === (b > 0)) continue;
          const t = a / (a - b);
          const p = corner[left];
          const q = corner[right];
          sx += origin[0] + (x + p[0] + (q[0] - p[0]) * t) * cell;
          sy += origin[1] + (y + p[1] + (q[1] - p[1]) * t) * cell;
          sz += origin[2] + (z + p[2] + (q[2] - p[2]) * t) * cell;
          crossings += 1;
        }
        if (crossings === 0) continue;
        vert[cellIndex(x, y, z)] = positions.length / 3;
        positions.push(sx / crossings, sy / crossings, sz / crossings);
      }
    }
  }
  const indices: number[] = [];
  const emit = (a: number, b: number, c: number, d: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    indices.push(a, b, c, a, c, d);
  };
  const id = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= cellsX || y >= cellsY || z >= cellsZ) ? -1 : vert[cellIndex(x, y, z)];
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx - 1; x += 1) {
        if ((at(x, y, z) > 0) === (at(x + 1, y, z) > 0)) continue;
        emit(id(x, y - 1, z - 1), id(x, y, z - 1), id(x, y, z), id(x, y - 1, z));
      }
    }
  }
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny - 1; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        if ((at(x, y, z) > 0) === (at(x, y + 1, z) > 0)) continue;
        emit(id(x - 1, y, z - 1), id(x - 1, y, z), id(x, y, z), id(x, y, z - 1));
      }
    }
  }
  for (let z = 0; z < nz - 1; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        if ((at(x, y, z) > 0) === (at(x, y, z + 1) > 0)) continue;
        emit(id(x - 1, y - 1, z), id(x, y - 1, z), id(x, y, z), id(x - 1, y, z));
      }
    }
  }
  if (indices.length === 0) return null;
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

type Sample = { a: string; b: string; x: number; y: number; z: number; gap: number };

async function main() {
  const intent = readAtlasIntent("private-staff-lobby:protect-volume");
  const volumes = intent.subjects.protectedVolumes.filter((volume) => volume.polygon && volume.polygon.length >= 3 && volume.minY != null && volume.maxY != null);
  console.log("protected", volumes.map((volume) => `${volume.zoneIds[0]} ${volume.minY}-${volume.maxY}`).join(" | "));
  const meshes = LOBBY.map(build);
  const samples: Sample[] = [];
  for (let left = 0; left < meshes.length; left += 1) {
    for (let right = left + 1; right < meshes.length; right += 1) {
      const mesh = meshes[left];
      for (let faceIndex = 0; faceIndex < mesh.faces.length; faceIndex += 28) {
        const face = mesh.faces[faceIndex];
        const x = (face.ax + face.bx + face.cx) / 3;
        const y = (face.ay + face.by + face.cy) / 3;
        const z = (face.az + face.bz + face.cz) / 3;
        if (y < 12.6 || y > 23) continue;
        const hit = nearest(meshes[right], x, y, z, 16);
        if (hit.gap < 6 || hit.gap > 15) continue;
        const towardX = hit.x - x;
        const towardY = hit.y - y;
        const towardZ = hit.z - z;
        if (face.nx * towardX + face.ny * towardY + face.nz * towardZ < 0.2 * hit.gap) continue;
        if (face.nx * hit.nx + face.ny * hit.ny + face.nz * hit.nz > -0.05) continue;
        const mx = (x + hit.x) / 2;
        const my = (y + hit.y) / 2;
        const mz = (z + hit.z) / 2;
        if (my < 12.4 || blocked(volumes, mx, my, mz)) continue;
        samples.push({ a: mesh.id, b: meshes[right].id, x: mx, y: my, z: mz, gap: hit.gap });
      }
    }
  }
  console.log("samples", samples.length);
  const clusters: Sample[][] = [];
  for (const sample of samples) {
    const cluster = clusters.find((group) => group[0].a === sample.a && group[0].b === sample.b && Math.hypot(group[0].x - sample.x, group[0].y - sample.y, group[0].z - sample.z) < 8);
    if (cluster) cluster.push(sample);
    else clusters.push([sample]);
  }
  const chosen = clusters.filter((group) => group.length >= 8).sort((a, b) => b.length - a.length).slice(0, 2);
  console.log("clusters", chosen.map((group) => `${group[0].a}/${group[0].b} n${group.length} gap${(group.reduce((sum, sample) => sum + sample.gap, 0) / group.length).toFixed(1)}`));

  const junctionPositions: number[] = [];
  const junctionIndices: number[] = [];
  const reports: { pair: string; samples: number; gap: number; radius: number; triangles: number }[] = [];
  const sourceIndices = meshes.map((mesh) => mesh.indices.slice());
  for (const group of chosen) {
    const gap = group.reduce((sum, sample) => sum + sample.gap, 0) / group.length;
    const radius = gap * 3.6;
    let minX = Infinity; let minY = Infinity; let minZ = Infinity;
    let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
    for (const sample of group) {
      minX = Math.min(minX, sample.x); maxX = Math.max(maxX, sample.x);
      minY = Math.min(minY, sample.y); maxY = Math.max(maxY, sample.y);
      minZ = Math.min(minZ, sample.z); maxZ = Math.max(maxZ, sample.z);
    }
    const cell = 0.85;
    const origin = [minX - 3.2, Math.max(12.15, minY - 3.4), minZ - 3.2];
    const end = [maxX + 3.2, maxY + 3.4, maxZ + 3.2];
    const nx = Math.min(36, Math.max(8, Math.ceil((end[0] - origin[0]) / cell)));
    const ny = Math.min(28, Math.max(8, Math.ceil((end[1] - origin[1]) / cell)));
    const nz = Math.min(36, Math.max(8, Math.ceil((end[2] - origin[2]) / cell)));
    const host = meshes.find((mesh) => mesh.id === group[0].a)!;
    const guest = meshes.find((mesh) => mesh.id === group[0].b)!;
    const field = new Float32Array(nx * ny * nz);
    const sdf = (mesh: Mesh, x: number, y: number, z: number) => {
      const hit = nearest(mesh, x, y, z, 8);
      if (hit.gap >= 8) return 8;
      const sign = (x - hit.x) * hit.nx + (y - hit.y) * hit.ny + (z - hit.z) * hit.nz >= 0 ? 1 : -1;
      return sign * hit.gap;
    };
    for (let z = 0; z < nz; z += 1) {
      for (let y = 0; y < ny; y += 1) {
        for (let x = 0; x < nx; x += 1) {
          const px = origin[0] + x * cell;
          const py = origin[1] + y * cell;
          const pz = origin[2] + z * cell;
          const index = x + nx * (y + ny * z);
          let nearestSample = Infinity;
          let sampleY = py;
          for (const sample of group) {
            const distance = Math.hypot(px - sample.x, py - sample.y, pz - sample.z);
            if (distance < nearestSample) {
              nearestSample = distance;
              sampleY = sample.y;
            }
          }
          if (py < 12.2 || nearestSample > 7.2 || Math.abs(py - sampleY) > 4.8 || blocked(volumes, px, py, pz)) {
            field[index] = 2;
            continue;
          }
          const fade = Math.max(0, nearestSample - 5.1);
          field[index] = smoothMin(sdf(host, px, py, pz), sdf(guest, px, py, pz), radius) + fade * 0.9;
        }
      }
    }
    const mesh = surfaceNets(field, nx, ny, nz, origin, cell);
    if (!mesh) {
      reports.push({ pair: `${group[0].a}/${group[0].b}`, samples: group.length, gap: Number(gap.toFixed(2)), radius: Number(radius.toFixed(2)), triangles: 0 });
      continue;
    }
    const base = junctionPositions.length / 3;
    for (let index = 0; index < mesh.positions.length; index += 1) junctionPositions.push(mesh.positions[index]);
    for (let index = 0; index < mesh.indices.length; index += 1) junctionIndices.push(mesh.indices[index] + base);
    reports.push({ pair: `${group[0].a}/${group[0].b}`, samples: group.length, gap: Number(gap.toFixed(2)), radius: Number(radius.toFixed(2)), triangles: mesh.indices.length / 3 });
    console.log("junction", reports[reports.length - 1]);
  }

  let attached = 0;
  let maxAttach = 0;
  let removed = 0;
  if (junctionPositions.length > 0) {
    const junctionHash = new Map<string, number[]>();
    for (let triangle = 0; triangle < junctionIndices.length; triangle += 3) {
      const a = junctionIndices[triangle] * 3;
      const b = junctionIndices[triangle + 1] * 3;
      const c = junctionIndices[triangle + 2] * 3;
      const bucket = bucketKey(
        Math.floor((junctionPositions[a] + junctionPositions[b] + junctionPositions[c]) / 3 / CELL),
        Math.floor((junctionPositions[a + 1] + junctionPositions[b + 1] + junctionPositions[c + 1]) / 3 / CELL),
        Math.floor((junctionPositions[a + 2] + junctionPositions[b + 2] + junctionPositions[c + 2]) / 3 / CELL),
      );
      const list = junctionHash.get(bucket);
      if (list) list.push(triangle);
      else junctionHash.set(bucket, [triangle]);
    }
    const distanceToJunction = (x: number, y: number, z: number, limit: number) => {
      let best = limit;
      const ix = Math.floor(x / CELL);
      const iy = Math.floor(y / CELL);
      const iz = Math.floor(z / CELL);
      let point: [number, number, number] | null = null;
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dz = -1; dz <= 1; dz += 1) {
            const list = junctionHash.get(bucketKey(ix + dx, iy + dy, iz + dz));
            if (!list) continue;
            for (const triangle of list) {
              const hit = closestOnTriangle(
                [x, y, z],
                [junctionPositions[junctionIndices[triangle] * 3], junctionPositions[junctionIndices[triangle] * 3 + 1], junctionPositions[junctionIndices[triangle] * 3 + 2]],
                [junctionPositions[junctionIndices[triangle + 1] * 3], junctionPositions[junctionIndices[triangle + 1] * 3 + 1], junctionPositions[junctionIndices[triangle + 1] * 3 + 2]],
                [junctionPositions[junctionIndices[triangle + 2] * 3], junctionPositions[junctionIndices[triangle + 2] * 3 + 1], junctionPositions[junctionIndices[triangle + 2] * 3 + 2]],
              );
              const distance = Math.hypot(hit[0] - x, hit[1] - y, hit[2] - z);
              if (distance >= best) continue;
              best = distance;
              point = [hit[0], hit[1], hit[2]];
            }
          }
        }
      }
      return { distance: best, point };
    };
    for (const mesh of meshes) {
      const kept: number[] = [];
      for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
        const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
        const x = (mesh.positions[ids[0] * 3] + mesh.positions[ids[1] * 3] + mesh.positions[ids[2] * 3]) / 3;
        const y = (mesh.positions[ids[0] * 3 + 1] + mesh.positions[ids[1] * 3 + 1] + mesh.positions[ids[2] * 3 + 1]) / 3;
        const z = (mesh.positions[ids[0] * 3 + 2] + mesh.positions[ids[1] * 3 + 2] + mesh.positions[ids[2] * 3 + 2]) / 3;
        if (y >= 12.2 && distanceToJunction(x, y, z, 1.7).distance < 1.7) {
          removed += 1;
          continue;
        }
        kept.push(ids[0], ids[1], ids[2]);
      }
      mesh.indices = Uint32Array.from(kept);
    }
    for (const mesh of meshes) {
      for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += 1) {
        const x = mesh.positions[vertex * 3];
        const y = mesh.positions[vertex * 3 + 1];
        const z = mesh.positions[vertex * 3 + 2];
        if (y < 12) continue;
        const hit = distanceToJunction(x, y, z, 1.15);
        if (!hit.point || hit.distance >= 1.15 || blocked(volumes, hit.point[0], hit.point[1], hit.point[2])) continue;
        mesh.moved[vertex * 3] = hit.point[0];
        mesh.moved[vertex * 3 + 1] = hit.point[1];
        mesh.moved[vertex * 3 + 2] = hit.point[2];
        attached += 1;
        maxAttach = Math.max(maxAttach, hit.distance);
      }
    }
  }

  mkdirSync(PREVIEW, { recursive: true });
  writeMeshes(`${PREVIEW}/original.bin`, meshes.map((mesh, index) => ({ name: mesh.id, positions: mesh.positions, indices: sourceIndices[index] })));
  writeMeshes(`${PREVIEW}/scene.bin`, meshes.map((mesh) => ({ name: mesh.id, positions: mesh.moved, indices: mesh.indices })));
  writeMeshes(`${PREVIEW}/arch.bin`, [{ name: "junction", positions: Float32Array.from(junctionPositions), indices: Uint32Array.from(junctionIndices) }]);
  writeFileSync(RECORD, JSON.stringify({
    contract: "lobby-fusion-provisional-v1",
    status: "provisional",
    approved: false,
    acceptedModel: false,
    reference: "data/interpretation/lobby-connect-provisional.json",
    operation: "CONNECT",
    kernel: "smoothMin from lib/skill6/patch.ts, reconstructed with the same file's surface nets. Radius is 3.6 times the local gap so the neck has thickness. The field is empty below 12.2 ft, which is the z15 and z13 zone height, and outside a 7.2 ft footprint.",
    integration: "Facing triangles inside the footprint are removed. The junction surface replaces them. Nearby refined vertices move onto that surface.",
    source: "data/interpretation/smoothed-parts",
    protected: volumes.map((volume) => ({ zoneIds: volume.zoneIds, minY: volume.minY, maxY: volume.maxY })),
    junctions: reports,
    measurement: { attachedVertices: attached, maxAttachmentFt: Number(maxAttach.toFixed(2)), removedTriangles: removed, triangles: junctionIndices.length / 3 },
    assumptions: [
      "Only overhead facing regions whose midpoint sits at or above 12.4 ft are fused. Lower pinches stay untouched.",
      "A02 habitable envelopes stay empty. This is not registered with A03.",
    ],
  }, null, 2));
  console.log("attached", attached, "triangles", junctionIndices.length / 3);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
