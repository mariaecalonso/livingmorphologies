import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { booleanUnion, booleanVolume, isoMeshToBooleanMesh } from "@/lib/skill4/boolean-adapter";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { loadRefinedMeshes } from "@/lib/interpretation/reformation/components";
import { capFaces, extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { baseBlendRadii, clipBelow, extendFieldDown, floorFromOutline, polynomialSmoothUnionVarying, slabField, type ChunkFloor } from "@/lib/interpretation/reformation/floor";
import { readChunk, type ReformParameters } from "@/lib/interpretation/reformation/parameters";
import { blurField, gridFor, maskFromField, openField, rasterizeSolids, signedDistance, type OccupancyGrid } from "@/lib/interpretation/reformation/volume";

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Score = { share: number; p95: number; curvature: number; edges: number };

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const Y_WALL = 1;

function option(name: string) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value.`);
  return Number(value);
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

function weld(mesh: Mesh, tol = 0.02): Mesh {
  const map = new Map<string, number>();
  const positions: number[] = [];
  const indices = new Uint32Array(mesh.indices.length);
  for (let index = 0; index < mesh.indices.length; index += 1) {
    const vertex = mesh.indices[index] * 3;
    const x = mesh.positions[vertex];
    const y = mesh.positions[vertex + 1];
    const z = mesh.positions[vertex + 2];
    const key = `${Math.round(x / tol)}:${Math.round(y / tol)}:${Math.round(z / tol)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      map.set(key, id);
      positions.push(x, y, z);
    }
    indices[index] = id;
  }
  return { positions: Float32Array.from(positions), indices };
}

function concat(meshes: Mesh[]): Mesh {
  let positionCount = 0;
  let indexCount = 0;
  for (const mesh of meshes) {
    positionCount += mesh.positions.length;
    indexCount += mesh.indices.length;
  }
  const positions = new Float32Array(positionCount);
  const indices = new Uint32Array(indexCount);
  let positionCursor = 0;
  let indexCursor = 0;
  let offset = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, positionCursor);
    for (let index = 0; index < mesh.indices.length; index += 1) indices[indexCursor + index] = mesh.indices[index] + offset;
    positionCursor += mesh.positions.length;
    indexCursor += mesh.indices.length;
    offset += mesh.positions.length / 3;
  }
  return { positions, indices };
}

function angularity(mesh: Mesh, yMin = Y_WALL): Score {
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
    const abx = positions[ib] - positions[ia];
    const aby = positions[ib + 1] - positions[ia + 1];
    const abz = positions[ib + 2] - positions[ia + 2];
    const acx = positions[ic] - positions[ia];
    const acy = positions[ic + 1] - positions[ia + 1];
    const acz = positions[ic + 2] - positions[ia + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[face * 3] = nx / length;
    normals[face * 3 + 1] = ny / length;
    normals[face * 3 + 2] = nz / length;
    area[face] = length * 0.5;
    const cy = (positions[ia + 1] + positions[ib + 1] + positions[ic + 1]) / 3;
    if (cy > yMin) {
      use[face] = 1;
      surface += area[face];
    }
  }
  const edges = new Map<string, number[]>();
  const add = (a: number, b: number, face: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const list = edges.get(key);
    if (list) list.push(face);
    else edges.set(key, [face]);
  };
  for (let face = 0; face < faces; face += 1) {
    if (!use[face]) continue;
    add(indices[face * 3], indices[face * 3 + 1], face);
    add(indices[face * 3 + 1], indices[face * 3 + 2], face);
    add(indices[face * 3 + 2], indices[face * 3], face);
  }
  const samples: { angle: number; length: number }[] = [];
  let total = 0;
  let sharp = 0;
  let turn = 0;
  for (const [key, facesAt] of edges) {
    if (facesAt.length !== 2 || !use[facesAt[0]] || !use[facesAt[1]]) continue;
    const [a, b] = key.split(":").map(Number);
    const length = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
    const dot = normals[facesAt[0] * 3] * normals[facesAt[1] * 3] + normals[facesAt[0] * 3 + 1] * normals[facesAt[1] * 3 + 1] + normals[facesAt[0] * 3 + 2] * normals[facesAt[1] * 3 + 2];
    const angle = Math.acos(Math.min(1, Math.max(-1, dot))) * 180 / Math.PI;
    total += length;
    if (angle > 30) sharp += length;
    turn += angle * Math.PI / 180 * length;
    samples.push({ angle, length });
  }
  samples.sort((left, right) => left.angle - right.angle);
  let walked = 0;
  let p95 = 0;
  for (const sample of samples) {
    walked += sample.length;
    p95 = sample.angle;
    if (walked >= total * 0.95) break;
  }
  return { share: total > 0 ? sharp / total : 0, p95, curvature: surface > 0 ? turn / surface : 0, edges: samples.length };
}

function bandGrid(bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, voxel: number, pad: number): OccupancyGrid {
  const originX = Math.floor((bounds.minX - pad) / voxel) * voxel;
  const originZ = Math.floor((bounds.minZ - pad) / voxel) * voxel;
  const originY = Math.floor(-2 / voxel) * voxel;
  const nx = Math.max(1, Math.ceil((bounds.maxX + pad - originX) / voxel));
  const nz = Math.max(1, Math.ceil((bounds.maxZ + pad - originZ) / voxel));
  const ny = Math.max(1, Math.ceil((6 - originY) / voxel));
  return { originX, originY, originZ, voxel, nx, ny, nz, cells: new Uint8Array(nx * ny * nz), oddColumns: 0 };
}

function thicken(cells: Uint8Array, nx: number, ny: number, nz: number, voxel: number, closeRadius: number, thickenRadius: number) {
  let field = signedDistance(cells, nx, ny, nz, voxel);
  let mask = maskFromField(field, -closeRadius);
  field = signedDistance(mask, nx, ny, nz, voxel);
  mask = maskFromField(field, closeRadius);
  field = signedDistance(mask, nx, ny, nz, voxel);
  mask = maskFromField(field, -thickenRadius);
  return signedDistance(mask, nx, ny, nz, voxel);
}

function finish(thick: Float32Array, grid: OccupancyGrid, floor: ChunkFloor, sigma: number, parameters: ReformParameters) {
  const field = openField(thick.slice(), grid.nx, grid.ny, grid.nz, grid.voxel, 0);
  extendFieldDown(field, grid, 0.5);
  const blend = baseBlendRadii(field, grid, parameters.junctionScale, parameters.junctionMin, parameters.junctionMax);
  const slab = slabField(grid, floor, parameters.floorThickness);
  polynomialSmoothUnionVarying(field, slab, blend.radii);
  clipBelow(field, grid, -parameters.floorThickness);
  blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, sigma);
  return field;
}

function sampleAt(field: Float32Array, grid: OccupancyGrid, x: number, y: number, z: number) {
  const fx = (x - grid.originX) / grid.voxel - 0.5;
  const fy = (y - grid.originY) / grid.voxel - 0.5;
  const fz = (z - grid.originZ) / grid.voxel - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const z0 = Math.floor(fz);
  const tx = fx - x0;
  const ty = fy - y0;
  const tz = fz - z0;
  const at = (ix: number, iy: number, iz: number) => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return null;
    return field[ix + grid.nx * (iy + grid.ny * iz)];
  };
  const c000 = at(x0, y0, z0);
  const c100 = at(x0 + 1, y0, z0);
  const c010 = at(x0, y0 + 1, z0);
  const c110 = at(x0 + 1, y0 + 1, z0);
  const c001 = at(x0, y0, z0 + 1);
  const c101 = at(x0 + 1, y0, z0 + 1);
  const c011 = at(x0, y0 + 1, z0 + 1);
  const c111 = at(x0 + 1, y0 + 1, z0 + 1);
  if (c000 === null || c100 === null || c010 === null || c110 === null || c001 === null || c101 === null || c011 === null || c111 === null) return null;
  const c00 = c000 * (1 - tx) + c100 * tx;
  const c10 = c010 * (1 - tx) + c110 * tx;
  const c01 = c001 * (1 - tx) + c101 * tx;
  const c11 = c011 * (1 - tx) + c111 * tx;
  return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
}

function restoreDetail(mesh: IsoMesh, field: Float32Array, grid: OccupancyGrid, weight: number, range: number) {
  const positions = new Float32Array(mesh.positions);
  const step = grid.voxel;
  const restored = new Uint8Array(positions.length / 3);
  for (let vertex = 0; vertex < positions.length; vertex += 3) {
    const x = positions[vertex];
    const y = positions[vertex + 1];
    const z = positions[vertex + 2];
    const distance = sampleAt(field, grid, x, y, z);
    if (distance === null || Math.abs(distance) >= range) continue;
    const dx = (sampleAt(field, grid, x + step, y, z) ?? distance) - (sampleAt(field, grid, x - step, y, z) ?? distance);
    const dy = (sampleAt(field, grid, x, y + step, z) ?? distance) - (sampleAt(field, grid, x, y - step, z) ?? distance);
    const dz = (sampleAt(field, grid, x, y, z + step) ?? distance) - (sampleAt(field, grid, x, y, z - step) ?? distance);
    const length = Math.hypot(dx, dy, dz);
    if (length < 1e-4) continue;
    positions[vertex] -= weight * distance * dx / length;
    positions[vertex + 1] -= weight * distance * dy / length;
    positions[vertex + 2] -= weight * distance * dz / length;
    restored[vertex / 3] = 1;
  }
  const neighbors = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    const list = neighbors.get(a);
    if (list) list.push(b);
    else neighbors.set(a, [b]);
  };
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const a = mesh.indices[index];
    const b = mesh.indices[index + 1];
    const c = mesh.indices[index + 2];
    link(a, b); link(b, a); link(b, c); link(c, b); link(c, a); link(a, c);
  }
  const smoothed = new Float32Array(positions);
  for (const [vertex, list] of neighbors) {
    if (restored[vertex]) continue;
    let x = 0;
    let y = 0;
    let z = 0;
    for (const neighbor of list) {
      x += positions[neighbor * 3];
      y += positions[neighbor * 3 + 1];
      z += positions[neighbor * 3 + 2];
    }
    const count = list.length || 1;
    smoothed[vertex * 3] = positions[vertex * 3] * 0.65 + x / count * 0.35;
    smoothed[vertex * 3 + 1] = positions[vertex * 3 + 1] * 0.65 + y / count * 0.35;
    smoothed[vertex * 3 + 2] = positions[vertex * 3 + 2] * 0.65 + z / count * 0.35;
  }
  return { positions: smoothed, normals: new Float32Array(smoothed.length), indices: mesh.indices, triangles: mesh.triangles };
}

function bilateral(mesh: IsoMesh, angleDegrees: number, iterations: number): IsoMesh {
  let positions = new Float32Array(mesh.positions);
  const faces = mesh.indices.length / 3;
  const neighbors: number[][] = Array.from({ length: positions.length / 3 }, () => []);
  const edgeFaces = new Map<string, number[]>();
  const add = (a: number, b: number, face: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const list = edgeFaces.get(key);
    if (list) list.push(face);
    else edgeFaces.set(key, [face]);
    neighbors[a].push(b);
  };
  for (let face = 0; face < faces; face += 1) {
    const a = mesh.indices[face * 3];
    const b = mesh.indices[face * 3 + 1];
    const c = mesh.indices[face * 3 + 2];
    add(a, b, face); add(b, c, face); add(c, a, face);
  }
  const limit = Math.cos(angleDegrees * Math.PI / 180);
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const normals = new Float32Array(faces * 3);
    const vertexNormal = new Float32Array(positions.length);
    for (let face = 0; face < faces; face += 1) {
      const ia = mesh.indices[face * 3] * 3;
      const ib = mesh.indices[face * 3 + 1] * 3;
      const ic = mesh.indices[face * 3 + 2] * 3;
      const nx = (positions[ib + 1] - positions[ia + 1]) * (positions[ic + 2] - positions[ia + 2]) - (positions[ib + 2] - positions[ia + 2]) * (positions[ic + 1] - positions[ia + 1]);
      const ny = (positions[ib + 2] - positions[ia + 2]) * (positions[ic] - positions[ia]) - (positions[ib] - positions[ia]) * (positions[ic + 2] - positions[ia + 2]);
      const nz = (positions[ib] - positions[ia]) * (positions[ic + 1] - positions[ia + 1]) - (positions[ib + 1] - positions[ia + 1]) * (positions[ic] - positions[ia]);
      const length = Math.hypot(nx, ny, nz) || 1;
      normals[face * 3] = nx / length;
      normals[face * 3 + 1] = ny / length;
      normals[face * 3 + 2] = nz / length;
      vertexNormal[ia] += nx;
      vertexNormal[ia + 1] += ny;
      vertexNormal[ia + 2] += nz;
      vertexNormal[ib] += nx;
      vertexNormal[ib + 1] += ny;
      vertexNormal[ib + 2] += nz;
      vertexNormal[ic] += nx;
      vertexNormal[ic + 1] += ny;
      vertexNormal[ic + 2] += nz;
    }
    const next = new Float32Array(positions);
    for (let vertex = 0; vertex < neighbors.length; vertex += 1) {
      const nx = vertexNormal[vertex * 3];
      const ny = vertexNormal[vertex * 3 + 1];
      const nz = vertexNormal[vertex * 3 + 2];
      const length = Math.hypot(nx, ny, nz) || 1;
      let offset = 0;
      let sum = 0;
      const x = positions[vertex * 3];
      const y = positions[vertex * 3 + 1];
      const z = positions[vertex * 3 + 2];
      for (const neighbor of neighbors[vertex]) {
        const key = vertex < neighbor ? `${vertex}:${neighbor}` : `${neighbor}:${vertex}`;
        const pair = edgeFaces.get(key);
        if (!pair || pair.length < 2) continue;
        const dot = normals[pair[0] * 3] * normals[pair[1] * 3] + normals[pair[0] * 3 + 1] * normals[pair[1] * 3 + 1] + normals[pair[0] * 3 + 2] * normals[pair[1] * 3 + 2];
        if (dot < limit) continue;
        const dx = positions[neighbor * 3] - x;
        const dy = positions[neighbor * 3 + 1] - y;
        const dz = positions[neighbor * 3 + 2] - z;
        const distance = Math.hypot(dx, dy, dz);
        const weight = Math.exp(-distance * distance / 2);
        offset += weight * ((nx * dx + ny * dy + nz * dz) / length);
        sum += weight;
      }
      if (sum === 0) continue;
      const shift = offset / sum;
      next[vertex * 3] = x + nx / length * shift;
      next[vertex * 3 + 1] = y + ny / length * shift;
      next[vertex * 3 + 2] = z + nz / length * shift;
    }
    positions = next;
  }
  return { positions, normals: new Float32Array(positions.length), indices: mesh.indices, triangles: mesh.triangles };
}

function feather(field: Float32Array, grid: OccupancyGrid, coarse: Float32Array, coarseGrid: OccupancyGrid) {
  for (let z = 0; z < grid.nz; z += 1) {
    for (let y = 0; y < grid.ny; y += 1) {
      const worldY = grid.originY + (y + 0.5) * grid.voxel;
      if (worldY < 5) continue;
      const weight = Math.min(1, worldY - 5);
      for (let x = 0; x < grid.nx; x += 1) {
        const index = x + grid.nx * (y + grid.ny * z);
        const ix = Math.min(coarseGrid.nx - 1, Math.max(0, Math.round((grid.originX + (x + 0.5) * grid.voxel - coarseGrid.originX) / coarseGrid.voxel - 0.5)));
        const iy = Math.min(coarseGrid.ny - 1, Math.max(0, Math.round((worldY - coarseGrid.originY) / coarseGrid.voxel - 0.5)));
        const iz = Math.min(coarseGrid.nz - 1, Math.max(0, Math.round((grid.originZ + (z + 0.5) * grid.voxel - coarseGrid.originZ) / coarseGrid.voxel - 0.5)));
        field[index] = field[index] * (1 - weight) + coarse[ix + coarseGrid.nx * (iy + coarseGrid.ny * iz)] * weight;
      }
    }
  }
}

async function extractBoth(fine: Float32Array, fineGrid: OccupancyGrid, coarse: Float32Array, coarseGrid: OccupancyGrid) {
  const fineMesh = await extractSurface({ values: fine, originX: fineGrid.originX, originY: fineGrid.originY, originZ: fineGrid.originZ, voxel: fineGrid.voxel, nx: fineGrid.nx, ny: fineGrid.ny, nz: fineGrid.nz });
  const upper = await extractSurface({ values: coarse, originX: coarseGrid.originX, originY: coarseGrid.originY, originZ: coarseGrid.originZ, voxel: coarseGrid.voxel, nx: coarseGrid.nx, ny: coarseGrid.ny, nz: coarseGrid.nz }, 150_000, { minY: 5.5 });
  if (fineMesh.status !== "manifold" || fineMesh.faces === 0) return fineMesh;
  const joined = await booleanUnion(fineMesh.mesh, upper.mesh);
  if (joined.status !== "ready" || !joined.mesh) return upper;
  const capped = capFaces(joined.mesh, 150_000, 0.5);
  const checked = await isoMeshToBooleanMesh(capped.mesh);
  checked.mesh?.release();
  return { mesh: capped.mesh, status: checked.status === "ready" ? "manifold" : checked.status, faces: capped.mesh.triangles, rawFaces: capped.mesh.triangles, simplified: true };
}

function lostContact(mesh: IsoMesh) {
  if (mesh.positions.length === 0) return 0;
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    let cursor = key;
    while (parent.get(cursor) !== cursor) cursor = parent.get(cursor)!;
    return cursor;
  };
  const minY = new Map<string, number>();
  const maxY = new Map<string, number>();
  const keyOf = (vertex: number) => `${Math.round(mesh.positions[vertex] * 20)}:${Math.round(mesh.positions[vertex + 1] * 20)}:${Math.round(mesh.positions[vertex + 2] * 20)}`;
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const keys = [0, 1, 2].map((corner) => {
      const vertex = mesh.indices[triangle + corner] * 3;
      const key = keyOf(vertex);
      if (!parent.has(key)) parent.set(key, key);
      minY.set(key, Math.min(minY.get(key) ?? Infinity, mesh.positions[vertex + 1]));
      maxY.set(key, Math.max(maxY.get(key) ?? -Infinity, mesh.positions[vertex + 1]));
      return key;
    });
    parent.set(find(keys[1]), find(keys[0]));
    parent.set(find(keys[2]), find(keys[0]));
  }
  const groups = new Map<string, { min: number; max: number }>();
  for (const key of parent.keys()) {
    const root = find(key);
    const group = groups.get(root) ?? { min: Infinity, max: -Infinity };
    group.min = Math.min(group.min, minY.get(key) ?? Infinity);
    group.max = Math.max(group.max, maxY.get(key) ?? -Infinity);
    groups.set(root, group);
  }
  return [...groups.values()].filter((group) => group.max > 2 && group.min > 0.25).length;
}

function maxMovement(moving: IsoMesh, reference: IsoMesh) {
  const cell = 8;
  const buckets = new Map<string, number[]>();
  const pos = reference.positions;
  const idx = reference.indices;
  for (let triangle = 0; triangle < idx.length; triangle += 3) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = idx[triangle + corner] * 3;
      minX = Math.min(minX, pos[vertex]);
      maxX = Math.max(maxX, pos[vertex]);
      minY = Math.min(minY, pos[vertex + 1]);
      maxY = Math.max(maxY, pos[vertex + 1]);
      minZ = Math.min(minZ, pos[vertex + 2]);
      maxZ = Math.max(maxZ, pos[vertex + 2]);
    }
    for (let x = Math.floor(minX / cell); x <= Math.floor(maxX / cell); x += 1) {
      for (let y = Math.floor(minY / cell); y <= Math.floor(maxY / cell); y += 1) {
        for (let z = Math.floor(minZ / cell); z <= Math.floor(maxZ / cell); z += 1) {
          const key = `${x}:${y}:${z}`;
          const list = buckets.get(key);
          if (list) list.push(triangle);
          else buckets.set(key, [triangle]);
        }
      }
    }
  }
  let max = 0;
  const stride = Math.max(3, Math.floor(moving.positions.length / 20000) * 3);
  for (let index = 0; index < moving.positions.length; index += stride) {
    const x = moving.positions[index];
    const y = moving.positions[index + 1];
    const z = moving.positions[index + 2];
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dz = -1; dz <= 1; dz += 1) {
      const list = buckets.get(`${Math.floor(x / cell) + dx}:${Math.floor(y / cell) + dy}:${Math.floor(z / cell) + dz}`);
      if (!list) continue;
      for (const triangle of list) {
        const ia = idx[triangle] * 3;
        const ib = idx[triangle + 1] * 3;
        const ic = idx[triangle + 2] * 3;
        const abx = pos[ib] - pos[ia];
        const aby = pos[ib + 1] - pos[ia + 1];
        const abz = pos[ib + 2] - pos[ia + 2];
        const acx = pos[ic] - pos[ia];
        const acy = pos[ic + 1] - pos[ia + 1];
        const acz = pos[ic + 2] - pos[ia + 2];
        const apx = x - pos[ia];
        const apy = y - pos[ia + 1];
        const apz = z - pos[ia + 2];
        const d1 = abx * apx + aby * apy + abz * apz;
        const d2 = acx * apx + acy * apy + acz * apz;
        const d3 = abx * abx + aby * aby + abz * abz;
        const d4 = abx * acx + aby * acy + abz * acz;
        const d5 = acx * acx + acy * acy + acz * acz;
        const den = d3 * d5 - d4 * d4 || 1e-6;
        let v = (d5 * d1 - d4 * d2) / den;
        let w = (d3 * d2 - d4 * d1) / den;
        let u = 1 - v - w;
        if (u < 0 || v < 0 || w < 0) {
          u = Math.min(1, Math.max(0, u));
          v = Math.min(1, Math.max(0, v));
          w = Math.min(1, Math.max(0, w));
          const sum = u + v + w || 1;
          u /= sum; v /= sum; w /= sum;
        }
        best = Math.min(best, Math.hypot(x - (pos[ia] * u + pos[ib] * v + pos[ic] * w), y - (pos[ia + 1] * u + pos[ib + 1] * v + pos[ic + 1] * w), z - (pos[ia + 2] * u + pos[ib + 2] * v + pos[ic + 2] * w)));
      }
    }
    if (best > max && best < 1e8) max = best;
  }
  return max;
}

function holeClasses(mesh: Mesh) {
  const classes = { under2: 0, twoTo4: 0, fourTo6: 0, over6: 0 };
  if (mesh.positions.length === 0) return classes;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  let maxY = 0;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    maxX = Math.max(maxX, mesh.positions[index]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
    maxY = Math.max(maxY, mesh.positions[index + 1]);
  }
  const found: { x: number; z: number; y: number; width: number }[] = [];
  for (let y = 1; y < maxY; y += 1) {
    const voxel = 0.5;
    const originX = Math.floor(minX / voxel) * voxel;
    const originZ = Math.floor(minZ / voxel) * voxel;
    const nx = Math.max(1, Math.ceil((maxX - originX) / voxel));
    const nz = Math.max(1, Math.ceil((maxZ - originZ) / voxel));
    const grid: OccupancyGrid = { originX, originY: y - voxel / 2, originZ, voxel, nx, ny: 1, nz, cells: new Uint8Array(nx * nz), oddColumns: 0 };
    rasterizeSolids(grid, [{ id: "m", faces: 0, minX, minY: y, minZ, maxX, maxY: y, maxZ, ...mesh }]);
    const outside = new Uint8Array(grid.cells.length);
    const stack: number[] = [];
    for (let x = 0; x < nx; x += 1) stack.push(x, x + nx * (nz - 1));
    for (let z = 0; z < nz; z += 1) stack.push(z * nx, nx - 1 + z * nx);
    while (stack.length) {
      const index = stack.pop()!;
      if (outside[index] || grid.cells[index]) continue;
      outside[index] = 1;
      const x = index % nx;
      const z = (index - x) / nx;
      if (x > 0) stack.push(index - 1);
      if (x + 1 < nx) stack.push(index + 1);
      if (z > 0) stack.push(index - nx);
      if (z + 1 < nz) stack.push(index + nx);
    }
    const seen = new Uint8Array(grid.cells.length);
    for (let start = 0; start < seen.length; start += 1) {
      if (seen[start] || grid.cells[start] || outside[start]) continue;
      const cells: number[] = [];
      const walk = [start];
      seen[start] = 1;
      while (walk.length) {
        const index = walk.pop()!;
        cells.push(index);
        const x = index % nx;
        const z = (index - x) / nx;
        for (const next of [index + 1, index - 1, index + nx, index - nx]) {
          const ix = next % nx;
          const iz = Math.floor(next / nx);
          if (next < 0 || next >= seen.length || Math.abs(ix - x) > 1 || iz !== z && next !== index + nx && next !== index - nx) continue;
          if (seen[next] || grid.cells[next] || outside[next]) continue;
          seen[next] = 1;
          walk.push(next);
        }
      }
      if (cells.length < 4) continue;
      const mask = new Uint8Array(grid.cells.length);
      for (const index of cells) mask[index] = 1;
      const field = signedDistance(mask, nx, 1, nz, voxel);
      let peak = 0;
      let sx = 0;
      let sz = 0;
      for (const index of cells) {
        peak = Math.max(peak, field[index]);
        sx += originX + (index % nx + 0.5) * voxel;
        sz += originZ + (Math.floor(index / nx) + 0.5) * voxel;
      }
      if (peak * 2 < 1) continue;
      found.push({ x: sx / cells.length, z: sz / cells.length, y, width: peak * 2 });
    }
  }
  const used = new Uint8Array(found.length);
  for (let index = 0; index < found.length; index += 1) {
    if (used[index]) continue;
    const cluster = [index];
    used[index] = 1;
    let width = found[index].width;
    for (let cursor = 0; cursor < cluster.length; cursor += 1) {
      for (let other = 0; other < found.length; other += 1) {
        if (used[other]) continue;
        if (Math.hypot(found[cluster[cursor]].x - found[other].x, found[cluster[cursor]].z - found[other].z) > 4) continue;
        if (Math.abs(found[cluster[cursor]].y - found[other].y) > 4) continue;
        used[other] = 1;
        cluster.push(other);
        width = Math.min(width, found[other].width);
      }
    }
    if (width < 2) classes.under2 += 1;
    else if (width < 4) classes.twoTo4 += 1;
    else if (width < 6) classes.fourTo6 += 1;
    else classes.over6 += 1;
  }
  return classes;
}

async function main() {
  if (process.argv.includes("--holes")) {
    const info = JSON.parse(readFileSync(path.join(BLOCK, "angularity.json"), "utf8")) as { component: string };
    for (const name of ["S2", "A1", "A2", "A3"]) {
      const mesh = readObj(path.join(BLOCK, name, `component-${info.component}.obj`));
      console.log(name, JSON.stringify(holeClasses(mesh)), "contact", lostContact({ ...mesh, normals: new Float32Array(), triangles: mesh.indices.length / 3 }));
    }
    return;
  }
  const chunk = readChunk("studio-block");
  const parameters = {
    ...chunk.parameters,
    restoreWeight: option("--restoreWeight") ?? chunk.parameters.restoreWeight,
    restoreRange: option("--restoreRange") ?? chunk.parameters.restoreRange,
    creaseAngle: option("--creaseAngle") ?? chunk.parameters.creaseAngle,
    creaseIterations: option("--creaseIterations") ?? chunk.parameters.creaseIterations,
  };
  const record = JSON.parse(readFileSync(path.join(BLOCK, "S2", "components.json"), "utf8")) as { components: { number: number; occupancyIds: string[] }[] };
  const originals = new Map(loadRefinedMeshes(record.components.flatMap((item) => item.occupancyIds)).map((mesh) => [mesh.id, mesh]));
  const ranked: { label: string; ids: string[]; original: Score; s2: Score; drop: number }[] = [];
  for (const component of record.components) {
    const label = String(component.number).padStart(2, "0");
    const source = weld(concat(component.occupancyIds.map((id) => originals.get(id)!)));
    const reformed = readObj(path.join(BLOCK, "S2", `component-${label}.obj`));
    const original = angularity(source);
    const s2 = angularity(reformed);
    ranked.push({ label, ids: component.occupancyIds, original, s2, drop: original.share - s2.share });
    console.log(`${label} creases ${(original.share * 100).toFixed(1)}% → ${(s2.share * 100).toFixed(1)}%  p95 ${original.p95.toFixed(1)} → ${s2.p95.toFixed(1)}  curvature ${original.curvature.toFixed(3)} → ${s2.curvature.toFixed(3)}`);
  }
  ranked.sort((a, b) => b.drop - a.drop || a.s2.curvature / a.original.curvature - b.s2.curvature / b.original.curvature);
  const chosen = ranked[0];
  console.log(`chosen ${chosen.label}: largest crease-share drop, ${(chosen.original.share * 100).toFixed(1)}% to ${(chosen.s2.share * 100).toFixed(1)}%`);
  writeFileSync(path.join(BLOCK, "angularity.json"), `${JSON.stringify({ component: chosen.label, ids: chosen.ids, ranked }, null, 2)}\n`);
  if (process.argv.includes("--metrics")) return;
  const sourceMeshes = chosen.ids.map((id) => originals.get(id)!);
  mkdirSync(path.join(BLOCK, "original"), { recursive: true });
  await writeObj(path.join(BLOCK, "original", `component-${chosen.label}.obj`), { ...concat(sourceMeshes), normals: new Float32Array(), triangles: 0 });
  const outline = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: [number, number][][] };
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const shape = new wasm.CrossSection(outline.rings, "Positive");
  const kept: [number, number][][] = [];
  for (const part of shape.decompose()) {
    if (part.area() >= 1000) kept.push(...(part.toPolygons() as [number, number][][]));
    part.delete();
  }
  shape.delete();
  const floor = floorFromOutline(kept, parameters.voxelSize);
  const box = sourceMeshes.reduce((bounds, mesh) => ({
    minX: Math.min(bounds.minX, mesh.minX), maxX: Math.max(bounds.maxX, mesh.maxX),
    minY: Math.min(bounds.minY, mesh.minY, -parameters.floorThickness), maxY: Math.max(bounds.maxY, mesh.maxY),
    minZ: Math.min(bounds.minZ, mesh.minZ), maxZ: Math.max(bounds.maxZ, mesh.maxZ),
  }), { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity });
  const pad = Math.max(parameters.closeRadius + parameters.thickenRadius + 4, parameters.floorThickness + parameters.junctionMax + 4);
  const grid = gridFor(box, parameters.voxelSize, pad);
  rasterizeSolids(grid, sourceMeshes);
  const baseThick = thicken(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel, parameters.closeRadius, parameters.thickenRadius);
  const a1Thick = thicken(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel, 1, 0.4);
  const fineGrid = bandGrid(box, 0.25, parameters.junctionMax);
  console.log(`fine ${fineGrid.nx}x${fineGrid.ny}x${fineGrid.nz}`);
  rasterizeSolids(fineGrid, sourceMeshes);
  const baseFine = thicken(fineGrid.cells, fineGrid.nx, fineGrid.ny, fineGrid.nz, fineGrid.voxel, parameters.closeRadius, parameters.thickenRadius);
  const a1Fine = thicken(fineGrid.cells, fineGrid.nx, fineGrid.ny, fineGrid.nz, fineGrid.voxel, 1, 0.4);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const mesh of sourceMeshes) {
    minX = Math.min(minX, mesh.minX); minY = Math.min(minY, mesh.minY); minZ = Math.min(minZ, mesh.minZ);
    maxX = Math.max(maxX, mesh.maxX); maxY = Math.max(maxY, mesh.maxY); maxZ = Math.max(maxZ, mesh.maxZ);
  }
  const distanceGrid = gridFor({ minX, minY: Math.min(minY, -2), minZ, maxX, maxY, maxZ }, 0.5, 3);
  rasterizeSolids(distanceGrid, sourceMeshes);
  const originalField = signedDistance(distanceGrid.cells, distanceGrid.nx, distanceGrid.ny, distanceGrid.nz, distanceGrid.voxel);
  distanceGrid.cells = new Uint8Array(distanceGrid.nx * distanceGrid.ny * distanceGrid.nz);
  const s2Mesh = readObj(path.join(BLOCK, "S2", `component-${chosen.label}.obj`));
  const variants = [
    { name: "A1", thick: a1Thick, fine: a1Fine, sigma: 0.6, restore: false, bilateral: false },
    { name: "A2", thick: baseThick, fine: baseFine, sigma: parameters.smoothSigma, restore: true, bilateral: false },
    { name: "A3", thick: baseThick, fine: baseFine, sigma: 0.5, restore: false, bilateral: true },
  ];
  for (const spec of variants) {
    const started = performance.now();
    const coarse = finish(spec.thick, grid, floor, spec.sigma, parameters);
    const fine = finish(spec.fine, fineGrid, floor, spec.sigma, parameters);
    feather(fine, fineGrid, coarse, grid);
    let extracted = await extractBoth(fine, fineGrid, coarse, grid);
    if (spec.restore) extracted = { ...extracted, mesh: restoreDetail(extracted.mesh, originalField, distanceGrid, parameters.restoreWeight, parameters.restoreRange) };
    if (spec.bilateral) extracted = { ...extracted, mesh: bilateral(extracted.mesh, parameters.creaseAngle, parameters.creaseIterations) };
    const checked = await isoMeshToBooleanMesh(extracted.mesh);
    const status = checked.status === "ready" ? "manifold" : checked.status;
    checked.mesh?.release();
    const directory = path.join(BLOCK, spec.name);
    mkdirSync(directory, { recursive: true });
    if (extracted.mesh.indices.length > 0) await writeObj(path.join(directory, `component-${chosen.label}.obj`), extracted.mesh);
    const metric = angularity(extracted.mesh);
    const row = {
      variant: spec.name,
      faces: extracted.mesh.indices.length / 3,
      manifold: status,
      angularity: metric,
      movement: maxMovement(extracted.mesh, { ...s2Mesh, normals: new Float32Array(), triangles: s2Mesh.indices.length / 3 }),
      holes: holeClasses(extracted.mesh),
      lostContact: lostContact(extracted.mesh),
      seconds: (performance.now() - started) / 1000,
    };
    console.log(JSON.stringify(row));
    writeFileSync(path.join(BLOCK, "angularity-report.json"), `${JSON.stringify(row)}\n`, { flag: "a" });
  }
  console.log(`peak ${(process.memoryUsage().rss / (1024 * 1024)).toFixed(0)} MB`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
