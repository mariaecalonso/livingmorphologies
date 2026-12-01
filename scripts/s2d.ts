import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { booleanUnion, booleanVolume, isoMeshToBooleanMesh, loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { capFaces, writeObj } from "@/lib/interpretation/reformation/extract";
import { gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "S2c");
const PRIOR = path.join(BLOCK, "S2");
const OUT = path.join(BLOCK, "S2d");
const SMOOTH = new Set(["06", "08", "10"]);

type Mesh = { positions: Float32Array; indices: Uint32Array };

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

function neighborsOf(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const sets = Array.from({ length: count }, () => new Set<number>());
  const { indices } = mesh;
  for (let face = 0; face < indices.length; face += 3) {
    const a = indices[face];
    const b = indices[face + 1];
    const c = indices[face + 2];
    sets[a].add(b); sets[a].add(c);
    sets[b].add(a); sets[b].add(c);
    sets[c].add(a); sets[c].add(b);
  }
  return sets.map((set) => [...set]);
}

function faceNormals(mesh: Mesh) {
  const { positions, indices } = mesh;
  const faces = indices.length / 3;
  const normals = new Float32Array(faces * 3);
  for (let face = 0; face < faces; face += 1) {
    const ia = indices[face * 3] * 3;
    const ib = indices[face * 3 + 1] * 3;
    const ic = indices[face * 3 + 2] * 3;
    const nx = (positions[ib + 1] - positions[ia + 1]) * (positions[ic + 2] - positions[ia + 2]) - (positions[ib + 2] - positions[ia + 2]) * (positions[ic + 1] - positions[ia + 1]);
    const ny = (positions[ib + 2] - positions[ia + 2]) * (positions[ic] - positions[ia]) - (positions[ib] - positions[ia]) * (positions[ic + 2] - positions[ia + 2]);
    const nz = (positions[ib] - positions[ia]) * (positions[ic + 1] - positions[ia + 1]) - (positions[ib + 1] - positions[ia + 1]) * (positions[ic] - positions[ia]);
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[face * 3] = nx / length;
    normals[face * 3 + 1] = ny / length;
    normals[face * 3 + 2] = nz / length;
  }
  return normals;
}

function fixedVertices(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const fixed = new Uint8Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (mesh.positions[vertex * 3 + 1] <= 0.3) fixed[vertex] = 1;
  }
  const normals = faceNormals(mesh);
  const edges = new Map<string, number[]>();
  const { indices } = mesh;
  for (let face = 0; face < indices.length / 3; face += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const a = indices[face * 3 + corner];
      const b = indices[face * 3 + ((corner + 1) % 3)];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const list = edges.get(key);
      if (list) list.push(face);
      else edges.set(key, [face]);
    }
  }
  const limit = Math.cos(35 * Math.PI / 180);
  for (const [key, faces] of edges) {
    if (faces.length !== 2) {
      const [a, b] = key.split(":").map(Number);
      fixed[a] = 1;
      fixed[b] = 1;
      continue;
    }
    const dot = normals[faces[0] * 3] * normals[faces[1] * 3] + normals[faces[0] * 3 + 1] * normals[faces[1] * 3 + 1] + normals[faces[0] * 3 + 2] * normals[faces[1] * 3 + 2];
    if (dot >= limit) continue;
    const [a, b] = key.split(":").map(Number);
    fixed[a] = 1;
    fixed[b] = 1;
  }
  return fixed;
}

function taubin(mesh: Mesh, iterations: number) {
  const neighbors = neighborsOf(mesh);
  const fixed = fixedVertices(mesh);
  const source = Float32Array.from(mesh.positions);
  const next = new Float32Array(source.length);
  const apply = (factor: number) => {
    for (let vertex = 0; vertex < neighbors.length; vertex += 1) {
      const base = vertex * 3;
      if (fixed[vertex] || neighbors[vertex].length === 0) {
        next[base] = mesh.positions[base];
        next[base + 1] = mesh.positions[base + 1];
        next[base + 2] = mesh.positions[base + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      for (const other of neighbors[vertex]) {
        x += mesh.positions[other * 3];
        y += mesh.positions[other * 3 + 1];
        z += mesh.positions[other * 3 + 2];
      }
      const scale = 1 / neighbors[vertex].length;
      next[base] = mesh.positions[base] + factor * (x * scale - mesh.positions[base]);
      next[base + 1] = mesh.positions[base + 1] + factor * (y * scale - mesh.positions[base + 1]);
      next[base + 2] = mesh.positions[base + 2] + factor * (z * scale - mesh.positions[base + 2]);
    }
    mesh.positions.set(next);
  };
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    apply(0.5);
    apply(-0.53);
  }
  let movement = 0;
  for (let index = 0; index < source.length; index += 3) {
    movement = Math.max(movement, Math.hypot(mesh.positions[index] - source[index], mesh.positions[index + 1] - source[index + 1], mesh.positions[index + 2] - source[index + 2]));
  }
  return movement;
}

function angularity(mesh: Mesh) {
  const { positions, indices } = mesh;
  const faces = indices.length / 3;
  const normals = faceNormals(mesh);
  const edges = new Map<string, number[]>();
  let surface = 0;
  const use = new Uint8Array(faces);
  for (let face = 0; face < faces; face += 1) {
    const cy = (positions[indices[face * 3] * 3 + 1] + positions[indices[face * 3 + 1] * 3 + 1] + positions[indices[face * 3 + 2] * 3 + 1]) / 3;
    if (cy <= 1) continue;
    use[face] = 1;
    const ia = indices[face * 3] * 3;
    const ib = indices[face * 3 + 1] * 3;
    const ic = indices[face * 3 + 2] * 3;
    surface += Math.hypot(normals[face * 3], normals[face * 3 + 1], normals[face * 3 + 2]) * 0;
    const abx = positions[ib] - positions[ia];
    const aby = positions[ib + 1] - positions[ia + 1];
    const abz = positions[ib + 2] - positions[ia + 2];
    const acx = positions[ic] - positions[ia];
    const acy = positions[ic + 1] - positions[ia + 1];
    const acz = positions[ic + 2] - positions[ia + 2];
    surface += Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) * 0.5;
  }
  for (let face = 0; face < faces; face += 1) {
    if (!use[face]) continue;
    for (let corner = 0; corner < 3; corner += 1) {
      const a = indices[face * 3 + corner];
      const b = indices[face * 3 + ((corner + 1) % 3)];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const list = edges.get(key);
      if (list) list.push(face);
      else edges.set(key, [face]);
    }
  }
  let total = 0;
  let sharp = 0;
  let turn = 0;
  for (const [key, facesAt] of edges) {
    if (facesAt.length !== 2) continue;
    const [a, b] = key.split(":").map(Number);
    const length = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
    const dot = normals[facesAt[0] * 3] * normals[facesAt[1] * 3] + normals[facesAt[0] * 3 + 1] * normals[facesAt[1] * 3 + 1] + normals[facesAt[0] * 3 + 2] * normals[facesAt[1] * 3 + 2];
    const angle = Math.acos(Math.min(1, Math.max(-1, dot)));
    total += length;
    if (angle > Math.PI / 6) sharp += length;
    turn += angle * length;
  }
  return { curvature: surface > 0 ? turn / surface : 0, sharp: total > 0 ? sharp / total : 0 };
}

function insideMesh(mesh: Mesh, x: number, y: number, z: number) {
  let hits = 0;
  const { positions, indices } = mesh;
  for (let face = 0; face < indices.length; face += 3) {
    const ay = positions[indices[face] * 3 + 1] - y;
    const by = positions[indices[face + 1] * 3 + 1] - y;
    const cy = positions[indices[face + 2] * 3 + 1] - y;
    const az = positions[indices[face] * 3 + 2] - z;
    const bz = positions[indices[face + 1] * 3 + 2] - z;
    const cz = positions[indices[face + 2] * 3 + 2] - z;
    const denom = (by - ay) * (cz - az) - (cy - ay) * (bz - az);
    if (Math.abs(denom) < 1e-8) continue;
    const v = (ay * (cz - az) - az * (cy - ay)) / denom;
    const w = (az * (by - ay) - ay * (bz - az)) / denom;
    if (v < 0 || w < 0 || 1 - v - w < 0) continue;
    const hitX = positions[indices[face] * 3] * (1 - v - w) + positions[indices[face + 1] * 3] * v + positions[indices[face + 2] * 3] * w;
    if (hitX > x) hits += 1;
  }
  return hits % 2 === 1;
}

type Cone = { x: number; y: number; z: number; height: number; across: number; vertices: number[] };

function conesOf(mesh: Mesh): Cone[] {
  const neighbors = neighborsOf(mesh);
  const count = neighbors.length;
  const cones: Cone[] = [];
  for (let vertex = 0; vertex < count; vertex += 1) {
    const tip = mesh.positions[vertex * 3 + 1];
    if (tip <= 0.4 || tip >= 4) continue;
    let maxNeighbor = -Infinity;
    for (const other of neighbors[vertex]) maxNeighbor = Math.max(maxNeighbor, mesh.positions[other * 3 + 1]);
    if (tip <= maxNeighbor + 0.08) continue;
    const seen = new Uint8Array(count);
    const stack = [vertex];
    seen[vertex] = 1;
    const gathered: number[] = [];
    let minY = tip;
    let minX = mesh.positions[vertex * 3];
    let maxX = minX;
    let minZ = mesh.positions[vertex * 3 + 2];
    let maxZ = minZ;
    const tx = minX;
    const tz = minZ;
    while (stack.length) {
      const current = stack.pop()!;
      gathered.push(current);
      const x = mesh.positions[current * 3];
      const y = mesh.positions[current * 3 + 1];
      const z = mesh.positions[current * 3 + 2];
      minY = Math.min(minY, y);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
      for (const other of neighbors[current]) {
        if (seen[other]) continue;
        const ox = mesh.positions[other * 3] - tx;
        const oz = mesh.positions[other * 3 + 2] - tz;
        if (ox * ox + oz * oz > 9) continue;
        if (mesh.positions[other * 3 + 1] > tip + 0.05) continue;
        seen[other] = 1;
        stack.push(other);
      }
    }
    const across = Math.max(maxX - minX, maxZ - minZ);
    const height = tip - Math.max(0, minY);
    if (minY > 0.3 || across >= 6 || across < 0.5 || height >= 4 || height < 0.4) continue;
    cones.push({ x: tx, y: tip, z: tz, height, across, vertices: gathered });
  }
  return cones;
}

function flattenCones(mesh: Mesh, cones: Cone[]) {
  if (cones.length === 0) return;
  const marked = new Uint8Array(mesh.positions.length / 3);
  for (const cone of cones) for (const vertex of cone.vertices) marked[vertex] = 1;
  const extra: number[] = [];
  const buckets = new Map<string, number[]>();
  const keyOf = (x: number, z: number) => `${Math.floor(x / 0.5)}:${Math.floor(z / 0.5)}`;
  for (let vertex = 0; vertex < marked.length; vertex += 1) {
    if (!marked[vertex]) continue;
    const key = keyOf(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 2]);
    const list = buckets.get(key);
    if (list) list.push(vertex);
    else buckets.set(key, [vertex]);
  }
  for (let vertex = 0; vertex < marked.length; vertex += 1) {
    if (marked[vertex] || mesh.positions[vertex * 3 + 1] > 1) continue;
    const x = mesh.positions[vertex * 3];
    const y = mesh.positions[vertex * 3 + 1];
    const z = mesh.positions[vertex * 3 + 2];
    const ix = Math.floor(x / 0.5);
    const iz = Math.floor(z / 0.5);
    let near = false;
    for (let dz = -1; dz <= 1 && !near; dz += 1) {
      for (let dx = -1; dx <= 1 && !near; dx += 1) {
        const list = buckets.get(`${ix + dx}:${iz + dz}`);
        if (!list) continue;
        for (const other of list) {
          const ox = x - mesh.positions[other * 3];
          const oy = y - mesh.positions[other * 3 + 1];
          const oz = z - mesh.positions[other * 3 + 2];
          if (ox * ox + oy * oy + oz * oz <= 0.25) {
            near = true;
            break;
          }
        }
      }
    }
    if (near) extra.push(vertex);
  }
  for (const vertex of extra) marked[vertex] = 1;
  for (let vertex = 0; vertex < marked.length; vertex += 1) {
    if (marked[vertex] && mesh.positions[vertex * 3 + 1] > 0) mesh.positions[vertex * 3 + 1] = 0;
  }
}

async function dropNewFragments(mesh: Mesh, prior: Mesh) {
  const wasm = await loadBooleanKernel();
  const probe = await isoMeshToBooleanMesh(asIso(mesh));
  const held = probe.mesh as { manifold: { decompose(): { volume(): number; getMesh(): { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array }; delete(): void }[]; delete(): void } } | null;
  if (!held) return { removed: 0, mesh };
  const parts = held.manifold.decompose();
  const kept: { positions: Float32Array; indices: Uint32Array }[] = [];
  let removed = 0;
  for (const part of parts) {
    const volume = Math.abs(part.volume());
    const raw = part.getMesh();
    const stride = raw.numProp || 3;
    const vertices = raw.vertProperties.length / stride;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let vertex = 0; vertex < vertices; vertex += 1) {
      x += raw.vertProperties[vertex * stride];
      y += raw.vertProperties[vertex * stride + 1];
      z += raw.vertProperties[vertex * stride + 2];
    }
    const centroid = { x: x / vertices, y: y / vertices, z: z / vertices };
    const novel = volume < 50 && !insideMesh(prior, centroid.x, centroid.y, centroid.z);
    if (novel) {
      removed += 1;
      part.delete();
      continue;
    }
    const positions = new Float32Array(vertices * 3);
    for (let vertex = 0; vertex < vertices; vertex += 1) {
      positions[vertex * 3] = raw.vertProperties[vertex * stride];
      positions[vertex * 3 + 1] = raw.vertProperties[vertex * stride + 1];
      positions[vertex * 3 + 2] = raw.vertProperties[vertex * stride + 2];
    }
    kept.push({ positions, indices: Uint32Array.from(raw.triVerts) });
    part.delete();
  }
  held.manifold.delete();
  if (removed === 0) return { removed, mesh };
  let vertices = 0;
  let count = 0;
  for (const part of kept) {
    vertices += part.positions.length;
    count += part.indices.length;
  }
  const positions = new Float32Array(vertices);
  const indices = new Uint32Array(count);
  let vertex = 0;
  let cursor = 0;
  let base = 0;
  for (const part of kept) {
    positions.set(part.positions, vertex);
    for (let index = 0; index < part.indices.length; index += 1) indices[cursor + index] = part.indices[index] + base;
    vertex += part.positions.length;
    cursor += part.indices.length;
    base += part.positions.length / 3;
  }
  return { removed, mesh: { positions, indices } };
}

function medialThickness(mesh: Mesh) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    minY = Math.min(minY, mesh.positions[index + 1]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxX = Math.max(maxX, mesh.positions[index]);
    maxY = Math.max(maxY, mesh.positions[index + 1]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
  }
  const grid = gridFor({ minX, minY: Math.max(minY, 1), minZ, maxX, maxY: Math.min(maxY, 12), maxZ }, 0.5, 1);
  rasterizeSolids(grid, [{ id: "m", faces: mesh.indices.length / 3, minX, minY, minZ, maxX, maxY, maxZ, positions: mesh.positions, indices: mesh.indices }]);
  const field = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
  grid.cells = new Uint8Array(0);
  const samples: number[] = [];
  const { nx, ny, nz } = grid;
  for (let z = 1; z < nz - 1; z += 1) {
    for (let y = 1; y < ny - 1; y += 1) {
      const worldY = grid.originY + (y + 0.5) * grid.voxel;
      if (worldY < 1 || worldY > 12) continue;
      for (let x = 1; x < nx - 1; x += 1) {
        const index = x + nx * (y + ny * z);
        const value = field[index];
        if (value < 0.2) continue;
        if (value < field[index - 1] || value < field[index + 1] || value < field[index - nx] || value < field[index + nx] || value < field[index - nx * ny] || value < field[index + nx * ny]) continue;
        samples.push(value * 2);
      }
    }
  }
  samples.sort((a, b) => a - b);
  return { median: samples[Math.floor(samples.length * 0.5)] ?? 0, p10: samples[Math.floor(samples.length * 0.1)] ?? 0, samples: samples.length };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  copyFileSync(path.join(SOURCE, "floor.obj"), path.join(OUT, "floor.obj"));
  const catalog = JSON.parse(readFileSync(path.join(SOURCE, "components.json"), "utf8")) as { components: { number: number; file?: string; faces?: number }[] };
  const rows = [];
  const cones: { component: string; x: number; y: number; z: number; height: number; across: number }[] = [];
  const walls: IsoMesh[] = [];
  for (let number = 1; number <= 10; number += 1) {
    const label = String(number).padStart(2, "0");
    const mesh = readObj(path.join(SOURCE, `component-${label}.obj`));
    const prior = readObj(path.join(PRIOR, `component-${label}.obj`));
    let iterations = 0;
    let movement = 0;
    let volumeChange = 0;
    const before = angularity(mesh);
    const found = conesOf(mesh);
    if (SMOOTH.has(label)) {
      const original = Float32Array.from(mesh.positions);
      const beforeVolume = await booleanVolume(asIso(mesh));
      for (const count of [25, 20, 15]) {
        mesh.positions.set(original);
        movement = taubin(mesh, count);
        const afterVolume = await booleanVolume(asIso(mesh));
        volumeChange = beforeVolume && afterVolume ? Math.abs(afterVolume - beforeVolume) / beforeVolume : 1;
        iterations = count;
        if (movement <= 0.5 && volumeChange <= 0.01) break;
      }
      if (movement > 0.5 || volumeChange > 0.01) {
        mesh.positions.set(original);
        movement = 0;
        volumeChange = 0;
        iterations = 0;
      }
    }
    for (const cone of found) cones.push({ component: label, x: cone.x, y: cone.y, z: cone.z, height: cone.height, across: cone.across });
    flattenCones(mesh, found);
    const fragments = await dropNewFragments(mesh, prior);
    const written = fragments.mesh;
    const checked = await isoMeshToBooleanMesh(asIso(written));
    const status = checked.status === "ready" ? "manifold" : checked.status;
    checked.mesh?.release();
    await writeObj(path.join(OUT, `component-${label}.obj`), asIso(written));
    walls.push(asIso(written));
    const metric = angularity(written);
    const record = catalog.components.find((item) => item.number === number);
    if (record) {
      record.file = `component-${label}.obj`;
      record.faces = written.indices.length / 3;
    }
    const row = {
      component: label,
      faces: written.indices.length / 3,
      manifold: status,
      iterations,
      movement,
      volumeChange,
      curvature: metric.curvature,
      curvatureRatio: before.curvature > 0 ? metric.curvature / before.curvature : null,
      sharp: metric.sharp,
      cones: found.length,
      fragments: fragments.removed,
    };
    console.log(JSON.stringify(row));
    rows.push(row);
  }
  const floor = asIso(readObj(path.join(OUT, "floor.obj")));
  let combined = floor;
  for (const wall of walls) {
    const joined = await booleanUnion(combined, wall);
    if (!joined.mesh) throw new Error(joined.reason);
    combined = joined.mesh;
  }
  const capped = capFaces(combined, 600_000, 0.5);
  const checked = await isoMeshToBooleanMesh(capped.mesh);
  const chunkStatus = checked.status === "ready" ? "manifold" : checked.status;
  checked.mesh?.release();
  if (chunkStatus === "manifold") await writeObj(path.join(OUT, "chunk.obj"), capped.mesh);
  const thickness = [];
  for (let number = 1; number <= 10; number += 1) {
    const label = String(number).padStart(2, "0");
    const s2 = medialThickness(readObj(path.join(PRIOR, `component-${label}.obj`)));
    const s2d = medialThickness(readObj(path.join(OUT, `component-${label}.obj`)));
    thickness.push({ component: label, s2, s2d });
    console.log(JSON.stringify({ component: label, s2, s2d }));
  }
  writeFileSync(path.join(OUT, "components.json"), `${JSON.stringify({ ...catalog, chunkFile: "chunk.obj", chunkFaces: capped.mesh.triangles, chunkManifold: chunkStatus, cones, rows, thickness }, null, 2)}\n`);
  console.log(`chunk ${chunkStatus} ${capped.mesh.triangles} cones ${cones.length}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
