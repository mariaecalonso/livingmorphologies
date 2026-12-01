import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { booleanUnion, isoMeshToBooleanMesh } from "@/lib/skill4/boolean-adapter";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { capFaces, writeObj } from "@/lib/interpretation/reformation/extract";
import { loadRefinedMeshes } from "@/lib/interpretation/reformation/components";
import { gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";

const ROOT = process.cwd();
const DIR = path.join(ROOT, "data", "interpretation", "reformed", "studio-block", "S2c");
const S2 = path.join(ROOT, "data", "interpretation", "reformed", "studio-block", "S2", "components.json");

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

function dropSpikes(mesh: Mesh) {
  const { positions, indices } = mesh;
  const faces = indices.length / 3;
  const parent = new Int32Array(faces);
  parent.forEach((_, index) => { parent[index] = index; });
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    let again = index;
    while (parent[again] !== cursor) {
      const next = parent[again];
      parent[again] = cursor;
      again = next;
    }
    return cursor;
  };
  const edges = new Map<string, number>();
  const add = (a: number, b: number, face: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const other = edges.get(key);
    if (other === undefined) edges.set(key, face);
    else {
      const left = find(face);
      const right = find(other);
      if (left !== right) parent[right] = left;
    }
  };
  for (let face = 0; face < faces; face += 1) {
    add(indices[face * 3], indices[face * 3 + 1], face);
    add(indices[face * 3 + 1], indices[face * 3 + 2], face);
    add(indices[face * 3 + 2], indices[face * 3], face);
  }
  const groups = new Map<number, number[]>();
  for (let face = 0; face < faces; face += 1) {
    const root = find(face);
    const list = groups.get(root);
    if (list) list.push(face);
    else groups.set(root, [face]);
  }
  const drop = new Uint8Array(faces);
  let removed = 0;
  for (const group of groups.values()) {
    let minY = Infinity;
    let maxY = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const seen = new Set<number>();
    for (const face of group) {
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = indices[face * 3 + corner];
        if (seen.has(vertex)) continue;
        seen.add(vertex);
        const y = positions[vertex * 3 + 1];
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        minX = Math.min(minX, positions[vertex * 3]);
        maxX = Math.max(maxX, positions[vertex * 3]);
        minZ = Math.min(minZ, positions[vertex * 3 + 2]);
        maxZ = Math.max(maxZ, positions[vertex * 3 + 2]);
      }
    }
    const footprint = Math.max(0, maxX - minX) * Math.max(0, maxZ - minZ);
    if (maxY < 3 && maxY - minY < 3 && footprint < 4) {
      for (const face of group) drop[face] = 1;
      removed += 1;
    }
  }
  if (removed === 0) return { mesh, removed };
  const next: number[] = [];
  for (let face = 0; face < faces; face += 1) {
    if (drop[face]) continue;
    next.push(indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]);
  }
  return { mesh: { positions, indices: Uint32Array.from(next) }, removed };
}

function piecesOf(mesh: Mesh) {
  const faces = mesh.indices.length / 3;
  const parent = new Int32Array(faces);
  for (let index = 0; index < faces; index += 1) parent[index] = index;
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    return cursor;
  };
  const edges = new Map<string, number>();
  for (let face = 0; face < faces; face += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const a = mesh.indices[face * 3 + corner];
      const b = mesh.indices[face * 3 + ((corner + 1) % 3)];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const other = edges.get(key);
      if (other === undefined) edges.set(key, face);
      else {
        const left = find(face);
        const right = find(other);
        if (left !== right) parent[right] = left;
      }
    }
  }
  const roots = new Set<number>();
  for (let face = 0; face < faces; face += 1) roots.add(find(face));
  return roots.size;
}

function angularity(mesh: Mesh) {
  const { positions, indices } = mesh;
  const faces = indices.length / 3;
  const normals = new Float32Array(faces * 3);
  const area = new Float32Array(faces);
  const use = new Uint8Array(faces);
  let surface = 0;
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
    area[face] = length * 0.5;
    const cy = (positions[ia + 1] + positions[ib + 1] + positions[ic + 1]) / 3;
    if (cy > 1) {
      use[face] = 1;
      surface += area[face];
    }
  }
  const edges = new Map<string, number[]>();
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

function concat(meshes: Mesh[]) {
  let vertices = 0;
  let count = 0;
  for (const mesh of meshes) {
    vertices += mesh.positions.length;
    count += mesh.indices.length;
  }
  const positions = new Float32Array(vertices);
  const indices = new Uint32Array(count);
  let vertex = 0;
  let cursor = 0;
  let base = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, vertex);
    for (let index = 0; index < mesh.indices.length; index += 1) indices[cursor + index] = mesh.indices[index] + base;
    vertex += mesh.positions.length;
    cursor += mesh.indices.length;
    base += mesh.positions.length / 3;
  }
  return { positions, indices };
}

function thickness(mesh: Mesh) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    maxX = Math.max(maxX, mesh.positions[index]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
  }
  const grid = gridFor({ minX, minY: -1, minZ, maxX, maxY: 12, maxZ }, 0.5, 1);
  rasterizeSolids(grid, [{ id: "m", faces: mesh.indices.length / 3, minX, minY: 1, minZ, maxX, maxY: 12, maxZ, positions: mesh.positions, indices: mesh.indices }]);
  const field = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
  const samples: number[] = [];
  let contact = 0;
  let columns = 0;
  for (let z = 0; z < grid.nz; z += 1) {
    for (let x = 0; x < grid.nx; x += 1) {
      let peak = 0;
      let band = false;
      let floor = false;
      for (let y = 0; y < grid.ny; y += 1) {
        const value = field[x + grid.nx * (y + grid.ny * z)];
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        if (value <= 0) continue;
        if (worldY >= 1 && worldY <= 12) {
          band = true;
          peak = Math.max(peak, value);
        }
        if (worldY <= 0.5) floor = true;
      }
      if (!band) continue;
      columns += 1;
      if (floor) contact += 1;
      samples.push(peak * 2);
    }
  }
  samples.sort((a, b) => a - b);
  return {
    median: samples[Math.floor(samples.length * 0.5)] ?? 0,
    p10: samples[Math.floor(samples.length * 0.1)] ?? 0,
    contact: columns ? contact / columns : 0,
    columns,
  };
}

async function main() {
  const s2 = JSON.parse(readFileSync(S2, "utf8")) as { components: { number: number; occupancyIds: string[]; parameters: Record<string, unknown> }[] };
  const catalogPath = path.join(DIR, "components.json");
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as { components: { number: number; occupancyIds: string[]; parameters: Record<string, unknown> }[] };
  const byNumber = new Map(catalog.components.map((item) => [item.number, item]));
  const parameters = {
    ...s2.components[0].parameters,
    junctionProfile: "fillet",
    junctionScale: 1.5,
    junctionMin: 3,
    junctionMax: 10,
  };
  const walls: IsoMesh[] = [];
  const rows = [];
  let spikePieces = 0;
  for (const source of s2.components) {
    const label = String(source.number).padStart(2, "0");
    const file = path.join(DIR, `component-${label}.obj`);
    const cleaned = dropSpikes(readObj(file));
    spikePieces += cleaned.removed;
    if (cleaned.removed > 0) await writeObj(file, asIso(cleaned.mesh));
    const mesh = cleaned.mesh;
    const iso = asIso(mesh);
    const checked = await isoMeshToBooleanMesh(iso);
    const status = checked.status === "ready" ? "manifold" : checked.status;
    checked.mesh?.release();
    walls.push(iso);
    const originals = loadRefinedMeshes(source.occupancyIds);
    const original = angularity(concat(originals.map((item) => ({ positions: item.positions, indices: item.indices }))));
    const metric = angularity(mesh);
    const raised = originals.filter((item) => item.minY > 1).map((item) => ({ id: item.id, minY: item.minY }));
    const row = {
      component: label,
      source: byNumber.has(source.number) ? "reform-chunk" : "J-C",
      faces: mesh.indices.length / 3,
      manifold: status,
      pieces: piecesOf(mesh),
      spikesRemoved: cleaned.removed,
      curvatureRatio: original.curvature > 0 ? metric.curvature / original.curvature : null,
      sharp: metric.sharp,
      thickness: thickness(mesh),
      raised,
    };
    console.log(JSON.stringify(row));
    rows.push(row);
    if (!byNumber.has(source.number)) {
      catalog.components.push({
        number: source.number,
        occupancyIds: source.occupancyIds,
        file: `component-${label}.obj`,
        faces: row.faces,
        parameters,
        source: "J-C",
      } as never);
    }
  }
  catalog.components.sort((a, b) => a.number - b.number);
  const floor = asIso(readObj(path.join(DIR, "floor.obj")));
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
  if (chunkStatus === "manifold") await writeObj(path.join(DIR, "chunk.obj"), capped.mesh);
  const body = {
    ...catalog,
    chunkFile: chunkStatus === "manifold" ? "chunk.obj" : "",
    chunkFaces: capped.mesh.triangles,
    chunkManifold: chunkStatus,
    reused: ["05", "07", "10"],
    spikePieces,
    rows,
  };
  writeFileSync(catalogPath, `${JSON.stringify(body, null, 2)}\n`);
  console.log(`chunk ${chunkStatus} ${capped.mesh.triangles} spikes ${spikePieces}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
