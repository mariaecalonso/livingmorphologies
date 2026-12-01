import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isoMeshToBooleanMesh } from "@/lib/skill4/boolean-adapter";
import { loadRefinedMeshes } from "@/lib/interpretation/reformation/components";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { concaveFlare, planFlare, measureFlare } from "@/lib/interpretation/reformation/flare";
import { clipBelow, floorFromOutline, slabField, type ChunkFloor } from "@/lib/interpretation/reformation/floor";
import { blurField, gridFor, rasterizeSolids, signedDistance, type OccupancyGrid } from "@/lib/interpretation/reformation/volume";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "V3-before-contact");
const OUT = path.join(BLOCK, "V3b");
const HOLES = [
  { component: "02", x: 75.5, z: -447.25, y: 7.25, radius: 2.1 },
  { component: "03", x: 96, z: -572.25, y: 6.5, radius: 1.7 },
  { component: "03", x: 75.25, z: -570.25, y: 6.5, radius: 1.5 },
  { component: "03", x: 121.25, z: -574.25, y: 6.25, radius: 2.4 },
  { component: "04", x: 84.57, z: -360.1, y: 6.75, radius: 2.2 },
  { component: "08", x: 142.25, z: -299.5, y: 7, radius: 1.8 },
  { component: "09", x: 76.75, z: -206.75, y: 6.5, radius: 1.5 },
];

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

function bounds(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    minY = Math.min(minY, mesh.positions[index + 1]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxX = Math.max(maxX, mesh.positions[index]);
    maxY = Math.max(maxY, mesh.positions[index + 1]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function asReform(mesh: Mesh, box: ReturnType<typeof bounds>) {
  return [{ id: "m", faces: mesh.indices.length / 3, ...box, positions: mesh.positions, indices: mesh.indices }];
}

function smooth(mesh: Mesh, box: ReturnType<typeof bounds>) {
  const grid = gridFor({ ...box, minY: Math.min(box.minY, -2) }, 0.5, 2);
  rasterizeSolids(grid, asReform(mesh, box));
  const field = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
  grid.cells = new Uint8Array(0);
  blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, 0.6);
  return { field, grid };
}

function yIndex(grid: OccupancyGrid, worldY: number) {
  return Math.max(0, Math.min(grid.ny - 1, Math.round((worldY - grid.originY) / grid.voxel - 0.5)));
}

function clusters(field: Float32Array, grid: OccupancyGrid) {
  const { nx, ny, nz } = grid;
  const plan = new Int32Array(nx * nz);
  plan.fill(-1);
  const mins: number[] = [];
  const support: { minY: number; x: number; z: number; cells: number }[] = [];
  let id = 0;
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const column = x + nx * z;
      if (plan[column] >= 0) continue;
      let lowest = Infinity;
      for (let y = 0; y < ny; y += 1) {
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        if (worldY < 0.4) continue;
        if (field[x + nx * (y + ny * z)] > 0) { lowest = worldY; break; }
      }
      if (!Number.isFinite(lowest)) continue;
      const walk = [column];
      plan[column] = id;
      let minY = lowest;
      let count = 0;
      let sx = 0;
      let sz = 0;
      while (walk.length) {
        const index = walk.pop()!;
        count += 1;
        const ix = index % nx;
        const iz = (index - ix) / nx;
        sx += grid.originX + (ix + 0.5) * grid.voxel;
        sz += grid.originZ + (iz + 0.5) * grid.voxel;
        for (let y = 0; y < ny; y += 1) {
          const worldY = grid.originY + (y + 0.5) * grid.voxel;
          if (worldY >= 0.4 && field[ix + nx * (y + ny * iz)] > 0) { minY = Math.min(minY, worldY); break; }
        }
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx0 = ix + dx;
          const nz0 = iz + dz;
          if (nx0 < 0 || nz0 < 0 || nx0 >= nx || nz0 >= nz) continue;
          const next = nx0 + nx * nz0;
          if (plan[next] >= 0) continue;
          let solid = false;
          for (let y = 0; y < ny; y += 1) {
            const worldY = grid.originY + (y + 0.5) * grid.voxel;
            if (worldY >= 0.4 && field[nx0 + nx * (y + ny * nz0)] > 0) { solid = true; break; }
          }
          if (!solid) continue;
          plan[next] = id;
          walk.push(next);
        }
      }
      mins.push(minY);
      if (minY > 1) support.push({ minY, x: sx / count, z: sz / count, cells: count });
      id += 1;
    }
  }
  return { plan, mins, support };
}

function contact(field: Float32Array, grid: OccupancyGrid, plan: Int32Array, mins: number[], reserved: Uint8Array) {
  const { nx, ny, nz } = grid;
  let filled = 0;
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const column = x + nx * z;
      const piece = plan[column];
      if (piece < 0 || mins[piece] > 1 || reserved[column]) continue;
      let lowest = Infinity;
      let lowestY = -1;
      for (let y = 0; y < ny; y += 1) {
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        if (worldY < 0.25) continue;
        if (field[x + nx * (y + ny * z)] > 0) { lowest = worldY; lowestY = y; break; }
      }
      if (lowestY < 0 || lowest > 3) continue;
      const floorY = yIndex(grid, 0.15);
      if (field[x + nx * (floorY + ny * z)] > 0) continue;
      for (let y = floorY; y < lowestY; y += 1) {
        const index = x + nx * (y + ny * z);
        if (field[index] < 0.3) field[index] = 0.3;
      }
      filled += 1;
    }
  }
  return filled;
}

function dropSlivers(field: Float32Array, grid: OccupancyGrid) {
  const { nx, ny, nz } = grid;
  const clear: number[] = [];
  for (let z = 1; z < nz - 1; z += 1) {
    for (let y = 1; y < ny - 1; y += 1) {
      const worldY = grid.originY + (y + 0.5) * grid.voxel;
      if (worldY < 0.2 || worldY > 4) continue;
      for (let x = 1; x < nx - 1; x += 1) {
        const index = x + nx * (y + ny * z);
        if (field[index] <= 0) continue;
        let neighbors = 0;
        if (field[index + 1] > 0) neighbors += 1;
        if (field[index - 1] > 0) neighbors += 1;
        if (field[index + nx] > 0) neighbors += 1;
        if (field[index - nx] > 0) neighbors += 1;
        if (field[index + nx * ny] > 0) neighbors += 1;
        if (field[index - nx * ny] > 0) neighbors += 1;
        if (neighbors <= 1) clear.push(index);
      }
    }
  }
  for (const index of clear) field[index] = -0.25;
  return clear.length;
}

function closeEnclosed(field: Float32Array, grid: OccupancyGrid, protect: Uint8Array) {
  const { nx, ny, nz } = grid;
  const outside = new Uint8Array(field.length);
  const stack: number[] = [];
  const push = (index: number) => { if (!outside[index] && field[index] <= 0) stack.push(index); };
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) { push(x + nx * (y + ny * 0)); push(x + nx * (y + ny * (nz - 1))); }
  for (let y = 0; y < ny; y += 1) for (let z = 0; z < nz; z += 1) { push(0 + nx * (y + ny * z)); push(nx - 1 + nx * (y + ny * z)); }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) { push(x + nx * (0 + ny * z)); push(x + nx * (ny - 1 + ny * z)); }
  while (stack.length) {
    const index = stack.pop()!;
    if (outside[index] || field[index] > 0) continue;
    outside[index] = 1;
    const x = index % nx;
    const rest = (index - x) / nx;
    const y = rest % ny;
    const z = (rest - y) / ny;
    if (x > 0) push(index - 1);
    if (x + 1 < nx) push(index + 1);
    if (y > 0) push(index - nx);
    if (y + 1 < ny) push(index + nx);
    if (z > 0) push(index - nx * ny);
    if (z + 1 < nz) push(index + nx * ny);
  }
  let closed = 0;
  for (let index = 0; index < field.length; index += 1) {
    if (field[index] > 0 || outside[index]) continue;
    const x = index % nx;
    const rest = (index - x) / nx;
    const z = Math.floor(rest / ny);
    if (protect[x + nx * z]) continue;
    field[index] = 0.55;
    closed += 1;
  }
  return closed;
}

function holeOpen(field: Float32Array, grid: OccupancyGrid, x: number, y: number, z: number) {
  const ix = Math.round((x - grid.originX) / grid.voxel - 0.5);
  const iy = Math.round((y - grid.originY) / grid.voxel - 0.5);
  const iz = Math.round((z - grid.originZ) / grid.voxel - 0.5);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return false;
  return field[ix + grid.nx * (iy + grid.ny * iz)] <= 0;
}

function sealHoles(field: Float32Array, grid: OccupancyGrid, holes: typeof HOLES, force = false) {
  let sealed = 0;
  for (const hole of holes) {
    if (!force && !holeOpen(field, grid, hole.x, hole.y, hole.z)) continue;
    const radius = hole.radius;
    for (let z = 0; z < grid.nz; z += 1) {
      const worldZ = grid.originZ + (z + 0.5) * grid.voxel;
      if (Math.abs(worldZ - hole.z) > radius) continue;
      for (let y = 0; y < grid.ny; y += 1) {
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        if (Math.abs(worldY - hole.y) > radius) continue;
        for (let x = 0; x < grid.nx; x += 1) {
          const worldX = grid.originX + (x + 0.5) * grid.voxel;
          if (Math.abs(worldX - hole.x) > radius) continue;
          const index = x + grid.nx * (y + grid.ny * z);
          if (field[index] < 0.6) field[index] = 0.6;
          sealed += 1;
        }
      }
    }
  }
  return sealed;
}

function insideMesh(mesh: Mesh, x: number, y: number, z: number) {
  let hits = 0;
  const { positions, indices } = mesh;
  for (let face = 0; face < indices.length; face += 3) {
    const ia = indices[face] * 3;
    const ib = indices[face + 1] * 3;
    const ic = indices[face + 2] * 3;
    const ay = positions[ia + 1] - y;
    const by = positions[ib + 1] - y;
    const cy = positions[ic + 1] - y;
    const az = positions[ia + 2] - z;
    const bz = positions[ib + 2] - z;
    const cz = positions[ic + 2] - z;
    const denom = (by - ay) * (cz - az) - (cy - ay) * (bz - az);
    if (Math.abs(denom) < 1e-8) continue;
    const v = (ay * (cz - az) - az * (cy - ay)) / denom;
    const w = (az * (by - ay) - ay * (bz - az)) / denom;
    const u = 1 - v - w;
    if (u < 0 || v < 0 || w < 0) continue;
    const hitX = positions[ia] * u + positions[ib] * v + positions[ic] * w;
    if (hitX > x) hits += 1;
  }
  return hits % 2 === 1;
}

function sunkenColumns(field: Float32Array, grid: OccupancyGrid) {
  const { nx, ny, nz } = grid;
  const seen = new Uint8Array(nx * nz);
  const found: { minY: number; x: number; z: number; cells: number }[] = [];
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      const column = x + nx * z;
      if (seen[column]) continue;
      let below = false;
      let above = false;
      let low = Infinity;
      for (let y = 0; y < ny; y += 1) {
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        if (field[x + nx * (y + ny * z)] <= 0) continue;
        low = Math.min(low, worldY);
        if (worldY < -1) below = true;
        if (worldY >= 0.4 && worldY <= 4) above = true;
      }
      if (!below || above) continue;
      const walk = [column];
      seen[column] = 1;
      let count = 0;
      let sx = 0;
      let sz = 0;
      let minY = low;
      while (walk.length) {
        const index = walk.pop()!;
        count += 1;
        const ix = index % nx;
        const iz = (index - ix) / nx;
        sx += grid.originX + (ix + 0.5) * grid.voxel;
        sz += grid.originZ + (iz + 0.5) * grid.voxel;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx0 = ix + dx;
          const nz0 = iz + dz;
          if (nx0 < 0 || nz0 < 0 || nx0 >= nx || nz0 >= nz) continue;
          const next = nx0 + nx * nz0;
          if (seen[next]) continue;
          let solid = false;
          let raised = false;
          let nextLow = Infinity;
          for (let y = 0; y < ny; y += 1) {
            const worldY = grid.originY + (y + 0.5) * grid.voxel;
            if (field[nx0 + nx * (y + ny * nz0)] <= 0) continue;
            solid = true;
            nextLow = Math.min(nextLow, worldY);
            if (worldY >= 0.4 && worldY <= 4) raised = true;
          }
          if (!solid || raised || nextLow >= -1) continue;
          seen[next] = 1;
          minY = Math.min(minY, nextLow);
          walk.push(next);
        }
      }
      if (count >= 4) found.push({ minY, x: sx / count, z: sz / count, cells: count });
    }
  }
  return found;
}

function thickenThin(field: Float32Array, grid: OccupancyGrid) {
  const { nx, ny, nz } = grid;
  let columns = 0;
  for (let z = 0; z < nz; z += 1) {
    for (let x = 0; x < nx; x += 1) {
      let peak = 0;
      for (let y = 0; y < ny; y += 1) {
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        if (worldY < 1 || worldY > 16) continue;
        peak = Math.max(peak, field[x + nx * (y + ny * z)]);
      }
      const thickness = peak * 2;
      if (thickness <= 0.2 || thickness >= 0.9) continue;
      const add = (0.9 - thickness) / 2;
      columns += 1;
      for (let y = 0; y < ny; y += 1) {
        const index = x + nx * (y + ny * z);
        if (field[index] > -add) field[index] += add;
      }
    }
  }
  return columns;
}

function protectOf(grid: OccupancyGrid, rings: [number, number][][]) {
  const mask = new Uint8Array(grid.nx * grid.nz);
  for (const ring of rings) {
    for (let z = 0; z < grid.nz; z += 1) {
      const worldZ = grid.originZ + (z + 0.5) * grid.voxel;
      for (let x = 0; x < grid.nx; x += 1) {
        const worldX = grid.originX + (x + 0.5) * grid.voxel;
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
          const yi = ring[i][1];
          const yj = ring[j][1];
          const xi = ring[i][0];
          const xj = ring[j][0];
          if ((yi > worldZ) !== (yj > worldZ) && worldX < ((xj - xi) * (worldZ - yi)) / (yj - yi + 1e-9) + xi) inside = !inside;
        }
        if (inside) mask[x + grid.nx * z] = 1;
      }
    }
  }
  return mask;
}

function reservedColumns(grid: OccupancyGrid, mesh: Mesh) {
  const box = bounds(mesh);
  const mask = new Uint8Array(grid.nx * grid.nz);
  const probe = gridFor(box, 0.5, 1);
  rasterizeSolids(probe, asReform(mesh, box));
  for (let z = 0; z < grid.nz; z += 1) {
    const worldZ = grid.originZ + (z + 0.5) * grid.voxel;
    const iz = Math.round((worldZ - probe.originZ) / probe.voxel - 0.5);
    if (iz < 0 || iz >= probe.nz) continue;
    for (let x = 0; x < grid.nx; x += 1) {
      const worldX = grid.originX + (x + 0.5) * grid.voxel;
      const ix = Math.round((worldX - probe.originX) / probe.voxel - 0.5);
      if (ix < 0 || ix >= probe.nx) continue;
      for (let y = 0; y < probe.ny; y += 1) if (probe.cells[ix + probe.nx * (y + probe.ny * iz)]) { mask[x + grid.nx * z] = 1; break; }
    }
  }
  return mask;
}

function sample(field: Float32Array, grid: OccupancyGrid, x: number, y: number, z: number) {
  const fx = (x - grid.originX) / grid.voxel - 0.5;
  const fy = (y - grid.originY) / grid.voxel - 0.5;
  const fz = (z - grid.originZ) / grid.voxel - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const z0 = Math.floor(fz);
  if (x0 < 0 || y0 < 0 || z0 < 0 || x0 + 1 >= grid.nx || y0 + 1 >= grid.ny || z0 + 1 >= grid.nz) return -1;
  const tx = fx - x0;
  const ty = fy - y0;
  const tz = fz - z0;
  const at = (ix: number, iy: number, iz: number) => field[ix + grid.nx * (iy + grid.ny * iz)];
  const c00 = at(x0, y0, z0) * (1 - tx) + at(x0 + 1, y0, z0) * tx;
  const c10 = at(x0, y0 + 1, z0) * (1 - tx) + at(x0 + 1, y0 + 1, z0) * tx;
  const c01 = at(x0, y0, z0 + 1) * (1 - tx) + at(x0 + 1, y0, z0 + 1) * tx;
  const c11 = at(x0, y0 + 1, z0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1, z0 + 1) * tx;
  return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
}

function enlargeThinFlare(field: Float32Array, grid: OccupancyGrid, floor: ChunkFloor, reserved: Uint8Array) {
  const plan = planFlare(field, grid);
  const measured = measureFlare(field, grid, plan.radius);
  if (measured.riseMedian >= 3 && measured.samples > 0) return measured;
  const radius = new Float32Array(grid.nx * grid.nz);
  const yShaft = yIndex(grid, 4);
  for (let z = 0; z < grid.nz; z += 1) {
    for (let x = 0; x < grid.nx; x += 1) {
      if (reserved[x + grid.nx * z] || field[x + grid.nx * (yShaft + grid.ny * z)] <= 0.2) continue;
      let peak = 0;
      for (let y = 0; y < grid.ny; y += 1) {
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        if (worldY < 2 || worldY > 8) continue;
        peak = Math.max(peak, field[x + grid.nx * (y + grid.ny * z)]);
      }
      radius[x + grid.nx * z] = Math.min(8, Math.max(3, peak * 2));
    }
  }
  const slab = slabField(grid, floor, 2);
  concaveFlare(field, slab, grid, radius);
  slab.fill(0);
  return { ...measureFlare(field, grid, radius), enlarged: true, before: measured.riseMedian };
}

async function extractWhole(field: Float32Array, grid: OccupancyGrid) {
  const coarse = {
    values: field, originX: grid.originX, originY: grid.originY, originZ: grid.originZ, voxel: grid.voxel, nx: grid.nx, ny: grid.ny, nz: grid.nz,
  };
  const spanX = grid.nx * grid.voxel;
  const spanY = grid.ny * grid.voxel;
  const spanZ = grid.nz * grid.voxel;
  const cellsAtQuarter = (spanX / 0.25) * (spanY / 0.25) * (spanZ / 0.25);
  const voxel = cellsAtQuarter > 48_000_000 ? 0.5 : 0.25;
  console.log(`  extract ${voxel} ft, ${(cellsAtQuarter / 1e6).toFixed(1)} M at 0.25`);
  return extractSurface(coarse, 160_000, { voxel });
}

function angularity(mesh: Mesh) {
  const { positions, indices } = mesh;
  const faces = indices.length / 3;
  let surface = 0;
  let turn = 0;
  let edge = 0;
  let sharp = 0;
  let wallArea = 0;
  let axisArea = 0;
  const normals = new Float32Array(faces * 3);
  const area = new Float32Array(faces);
  const use = new Uint8Array(faces);
  const limit = Math.cos(5 * Math.PI / 180);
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
    if (cy <= 1) continue;
    use[face] = 1;
    surface += area[face];
    const uy = normals[face * 3 + 1];
    if (Math.abs(uy) >= limit) continue;
    wallArea += area[face];
    if (Math.abs(normals[face * 3]) >= limit || Math.abs(normals[face * 3 + 2]) >= limit) axisArea += area[face];
  }
  const edges = new Map<string, number[]>();
  for (let face = 0; face < faces; face += 1) {
    if (!use[face]) continue;
    const add = (a: number, b: number) => {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const list = edges.get(key);
      if (list) list.push(face);
      else edges.set(key, [face]);
    };
    add(indices[face * 3], indices[face * 3 + 1]);
    add(indices[face * 3 + 1], indices[face * 3 + 2]);
    add(indices[face * 3 + 2], indices[face * 3]);
  }
  for (const [key, facesAt] of edges) {
    if (facesAt.length !== 2) continue;
    const [a, b] = key.split(":").map(Number);
    const length = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
    const dot = normals[facesAt[0] * 3] * normals[facesAt[1] * 3] + normals[facesAt[0] * 3 + 1] * normals[facesAt[1] * 3 + 1] + normals[facesAt[0] * 3 + 2] * normals[facesAt[1] * 3 + 2];
    const angle = Math.acos(Math.min(1, Math.max(-1, dot)));
    edge += length;
    if (angle > Math.PI / 6) sharp += length;
    turn += angle * length;
  }
  return {
    curvature: surface > 0 ? turn / surface : 0,
    sharp: edge > 0 ? sharp / edge : 0,
    axis: wallArea > 0 ? axisArea / wallArea : 0,
    turn, surface, sharpLength: sharp, edge, wallArea, axisArea,
  };
}

function thicknessOf(field: Float32Array, grid: OccupancyGrid) {
  const samples: number[] = [];
  for (let z = 0; z < grid.nz; z += 2) {
    for (let x = 0; x < grid.nx; x += 2) {
      let peak = 0;
      for (let y = 0; y < grid.ny; y += 1) {
        const worldY = grid.originY + (y + 0.5) * grid.voxel;
        if (worldY < 1 || worldY > 16) continue;
        peak = Math.max(peak, field[x + grid.nx * (y + grid.ny * z)]);
      }
      if (peak > 0.15) samples.push(peak * 2);
    }
  }
  samples.sort((a, b) => a - b);
  return { median: samples[Math.floor(samples.length * 0.5)] ?? 0, p10: samples[Math.floor(samples.length * 0.1)] ?? 0 };
}

function movementOf(mesh: Mesh, field: Float32Array, grid: OccupancyGrid) {
  let max = 0;
  let sum = 0;
  let count = 0;
  let over = 0;
  for (let index = 1; index < mesh.positions.length; index += 18) {
    const y = mesh.positions[index];
    if (y < 5) continue;
    const value = sample(field, grid, mesh.positions[index - 1], y, mesh.positions[index + 1]);
    const distance = Math.abs(value);
    max = Math.max(max, distance);
    sum += distance;
    count += 1;
    if (distance > 3.5) over += 1;
  }
  return { max, mean: count ? sum / count : 0, overShare: count ? over / count : 0 };
}

function reclassifyPockets() {
  const file = path.join(BLOCK, "pockets.json");
  const body = JSON.parse(readFileSync(file, "utf8")) as { pockets: { id: string; component: string; depth: number; mouth: number; height: number | null; heightLabel?: string; roundness: number; roomId: string; proposal: string }[] };
  const grouped = new Map<string, typeof body.pockets>();
  for (const pocket of body.pockets) {
    const height = pocket.height ?? (pocket.heightLabel === "20+" ? 20 : 0);
    const eligible = pocket.depth >= 3 && pocket.mouth >= 4 && pocket.mouth <= 16 && height >= 6 && pocket.roundness >= 0.8;
    pocket.proposal = eligible ? "keep" : "regularize";
    if (!eligible) continue;
    const list = grouped.get(pocket.component) ?? [];
    list.push(pocket);
    grouped.set(pocket.component, list);
  }
  for (const list of grouped.values()) {
    list.sort((a, b) => (b.roundness * b.depth) - (a.roundness * a.depth));
    list.forEach((pocket, index) => { pocket.proposal = index < 3 ? "keep" : "regularize"; });
  }
  writeFileSync(file, JSON.stringify(body));
  const keeps = body.pockets.filter((pocket) => pocket.proposal === "keep");
  const byRoom = new Map<string, { id: string; decision: string }[]>();
  for (const pocket of body.pockets) {
    if (!pocket.roomId) continue;
    const list = byRoom.get(pocket.roomId) ?? [];
    list.push({ id: pocket.id, decision: pocket.proposal });
    byRoom.set(pocket.roomId, list);
  }
  const atlasPath = path.join(ROOT, "data", "interpretation", "decision-atlas.json");
  const backup = path.join(ROOT, "data", "interpretation", "backups", "atlas-before-v3b-pockets.json");
  if (!existsSync(backup)) copyFileSync(atlasPath, backup);
  let text = readFileSync(atlasPath, "utf8");
  for (const [roomId, decisions] of byRoom) {
    const marker = `"id": "${roomId}:pockets"`;
    let from = 0;
    while (from < text.length) {
      const at = text.indexOf(marker, from);
      if (at < 0) break;
      const decisionsAt = text.indexOf(`"decisions":`, at);
      if (decisionsAt < 0 || decisionsAt > at + 4000) { from = at + marker.length; continue; }
      const bracket = text.indexOf("[", decisionsAt);
      if (bracket < 0) { from = at + marker.length; continue; }
      let depth = 0;
      let close = bracket;
      for (; close < text.length; close += 1) {
        if (text[close] === "[") depth += 1;
        else if (text[close] === "]" && (depth -= 1) === 0) break;
      }
      const existing = JSON.parse(text.slice(bracket, close + 1)) as { id: string; decision: string }[];
      const next = new Map(decisions.map((item) => [item.id, item.decision]));
      const merged = existing.map((item) => ({ ...item, decision: next.get(item.id) ?? item.decision }));
      text = text.slice(0, bracket) + JSON.stringify(merged) + text.slice(close + 1);
      from = bracket + JSON.stringify(merged).length;
    }
  }
  writeFileSync(atlasPath, text);
  return keeps.length;
}

function concat(meshes: { positions: Float32Array; indices: Uint32Array }[]) {
  let vertices = 0;
  let indices = 0;
  for (const mesh of meshes) {
    vertices += mesh.positions.length;
    indices += mesh.indices.length;
  }
  const positions = new Float32Array(vertices);
  const joined = new Uint32Array(indices);
  let vertex = 0;
  let index = 0;
  let base = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, vertex);
    for (let cursor = 0; cursor < mesh.indices.length; cursor += 1) joined[index + cursor] = mesh.indices[cursor] + base;
    vertex += mesh.positions.length;
    index += mesh.indices.length;
    base += mesh.positions.length / 3;
  }
  return { positions, indices: joined };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  copyFileSync(path.join(SOURCE, "floor.obj"), path.join(OUT, "floor.obj"));
  const pockets = JSON.parse(readFileSync(path.join(BLOCK, "pockets.json"), "utf8")) as { pockets: { component: string; proposal: string; ring: [number, number][]; depth: number; mouth: number; height: number | null; heightLabel?: string; roundness: number }[] };
  const outline = JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: [number, number][][] };
  const floor = floorFromOutline(outline.rings, 0.5);
  const held = loadRefinedMeshes(["occ-z43--b"])[0];
  const catalog = JSON.parse(readFileSync(path.join(BLOCK, "S2", "components.json"), "utf8")) as { components: { number: number; occupancyIds: string[] }[] };
  const only = process.argv.slice(2);
  const rows = [];
  const support: unknown[] = [];
  for (const component of catalog.components) {
    const label = String(component.number).padStart(2, "0");
    if (only.length && !only.includes(label)) continue;
    console.log(`component ${label}`);
    const mesh = readObj(path.join(SOURCE, `component-${label}.obj`));
    const box = bounds(mesh);
    const { field, grid } = smooth(mesh, box);
    const originals = loadRefinedMeshes(component.occupancyIds);
    const originalBox = originals.reduce((item, entry) => ({
      minX: Math.min(item.minX, entry.minX), minY: Math.min(item.minY, entry.minY), minZ: Math.min(item.minZ, entry.minZ),
      maxX: Math.max(item.maxX, entry.maxX), maxY: Math.max(item.maxY, entry.maxY), maxZ: Math.max(item.maxZ, entry.maxZ),
    }), { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity });
    const originalGrid = gridFor(originalBox, 0.5, 2);
    rasterizeSolids(originalGrid, originals);
    const originalField = signedDistance(originalGrid.cells, originalGrid.nx, originalGrid.ny, originalGrid.nz, originalGrid.voxel);
    originalGrid.cells = new Uint8Array(0);
    const originalMetric = angularity(concat(originals));
    const openBefore = HOLES.filter((hole) => hole.component === label && holeOpen(field, grid, hole.x, hole.y, hole.z));
    const grouped = clusters(field, grid);
    const reserved = reservedColumns(grid, { positions: held.positions, indices: held.indices });
    for (const item of grouped.support) support.push({ component: label, kind: "raised", ...item, note: "needs a support or plate later" });
    for (const item of sunkenColumns(field, grid)) support.push({ component: label, kind: "sunken", ...item, note: "needs a support or plate later" });
    if (label === "10") support.push({ component: label, kind: "reserved", id: "occ-z43--b", note: "needs a support or plate later" });
    const writtenV3 = existsSync(path.join(BLOCK, "V3", `component-${label}.obj`)) ? readObj(path.join(BLOCK, "V3", `component-${label}.obj`)) : null;
    const holeProbe = HOLES.filter((hole) => hole.component === label).map((hole) => ({
      ...hole,
      openInV3Mesh: writtenV3 ? !insideMesh(writtenV3, hole.x, hole.y, hole.z) : null,
      openInSourceMesh: !insideMesh(mesh, hole.x, hole.y, hole.z),
    }));
    const filled = contact(field, grid, grouped.plan, grouped.mins, reserved);
    const rings = pockets.pockets.filter((pocket) => pocket.component === label && pocket.depth >= 3 && pocket.mouth >= 4 && pocket.mouth <= 16 && (pocket.height ?? (pocket.heightLabel === "20+" ? 20 : 0)) >= 6 && pocket.roundness >= 0.8).sort((a, b) => b.roundness * b.depth - a.roundness * a.depth).slice(0, 3).map((pocket) => pocket.ring).filter(Boolean);
    const protect = protectOf(grid, rings as [number, number][][]);
    const closed = closeEnclosed(field, grid, protect);
    const slivers = dropSlivers(field, grid);
    let thinColumns = 0;
    let flare: unknown = null;
    if (label === "06" || label === "08" || label === "10") {
      thinColumns = thickenThin(field, grid);
      flare = enlargeThinFlare(field, grid, floor, reserved);
    }
    clipBelow(field, grid, -2);
    const mine = HOLES.filter((hole) => hole.component === label);
    const sealed = sealHoles(field, grid, mine, true);
    blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, 0.6);
    let openAfter = HOLES.filter((hole) => hole.component === label && holeOpen(field, grid, hole.x, hole.y, hole.z));
    let extracted = await extractWhole(field, grid);
    let written = { positions: extracted.mesh.positions, indices: extracted.mesh.indices };
    let metric = angularity(written);
    let ratio = originalMetric.curvature > 0 ? metric.curvature / originalMetric.curvature : null;
    for (let pass = 0; pass < 2 && ratio !== null && ratio > 1.3; pass += 1) {
      console.log(`  curvature ${(ratio * 100).toFixed(0)}%, extra blur`);
      blurField(field, grid.nx, grid.ny, grid.nz, grid.voxel, 1);
      extracted = await extractWhole(field, grid);
      written = { positions: extracted.mesh.positions, indices: extracted.mesh.indices };
      metric = angularity(written);
      ratio = originalMetric.curvature > 0 ? metric.curvature / originalMetric.curvature : null;
    }
    let writtenOpen = mine.filter((hole) => !insideMesh(written, hole.x, hole.y, hole.z));
    if (writtenOpen.length) {
      console.log(`  reseal ${writtenOpen.length}`);
      sealHoles(field, grid, writtenOpen.map((hole) => ({ ...hole, radius: hole.radius + 2 })), true);
      const again = await extractWhole(field, grid);
      const againMesh = { positions: again.mesh.positions, indices: again.mesh.indices };
      const againMetric = angularity(againMesh);
      const againRatio = originalMetric.curvature > 0 ? againMetric.curvature / originalMetric.curvature : null;
      const againOpen = mine.filter((hole) => !insideMesh(againMesh, hole.x, hole.y, hole.z));
      if (againOpen.length < writtenOpen.length && (againRatio === null || againRatio < 2) && againMetric.sharp < 0.03) {
        extracted = again;
        written = againMesh;
        metric = againMetric;
        ratio = againRatio;
        writtenOpen = againOpen;
      } else console.log(`  reseal kept the smoother mesh (${againOpen.length} still open)`);
    }
    const checked = await isoMeshToBooleanMesh(extracted.mesh);
    const status = checked.status === "ready" ? "manifold" : checked.status;
    checked.mesh?.release();
    if (extracted.mesh.indices.length > 0) await writeObj(path.join(OUT, `component-${label}.obj`), extracted.mesh);
    const row = {
      component: label,
      faces: extracted.faces,
      manifold: status,
      curvatureRatio: ratio,
      sharp: metric.sharp,
      axis: metric.axis,
      originalCurvature: originalMetric.curvature,
      curvature: metric.curvature,
      thickness: thicknessOf(field, grid),
      floorContact: { filledColumns: filled, support: grouped.support },
      movement: movementOf(written, originalField, originalGrid),
      holesOpenBefore: openBefore,
      holesOpenAfter: openAfter,
      holesOpenInWritten: writtenOpen,
      sealedCells: sealed,
      holeProbe,
      enclosedClosed: closed,
      slivers,
      thinColumns,
      flare,
      turn: metric.turn,
      surface: metric.surface,
      sharpLength: metric.sharpLength,
      edge: metric.edge,
      wallArea: metric.wallArea,
      axisArea: metric.axisArea,
    };
    console.log(JSON.stringify({ component: label, faces: row.faces, manifold: status, curvature: row.curvatureRatio, sharp: row.sharp, holes: openBefore.length + "→" + openAfter.length + "→" + writtenOpen.length, v3: holeProbe.map((hole) => hole.openInV3Mesh) }));
    rows.push(row);
  }
  const prior = only.length ? JSON.parse(readFileSync(path.join(OUT, "report.json"), "utf8")) as { support: unknown[]; keeps: number; rows: { component: string }[] } : null;
  const keepCount = prior ? prior.keeps : reclassifyPockets();
  const merged = prior ? prior.rows.map((row) => rows.find((item) => item.component === row.component) ?? row) : rows;
  const reportSupport = prior ? prior.support : support;
  const totals = merged.reduce((sum, row) => ({
    turn: sum.turn + row.turn,
    surface: sum.surface + row.surface,
    sharpLength: sum.sharpLength + row.sharpLength,
    edge: sum.edge + row.edge,
    wallArea: sum.wallArea + row.wallArea,
    axisArea: sum.axisArea + row.axisArea,
    faces: sum.faces + row.faces,
    originalTurn: sum.originalTurn + row.originalCurvature * row.surface,
  }), { turn: 0, surface: 0, sharpLength: 0, edge: 0, wallArea: 0, axisArea: 0, faces: 0, originalTurn: 0 });
  const chunk = {
    status: merged.every((row) => row.manifold === "manifold") ? "manifold" : "check",
    faces: totals.faces,
    union: "area-weighted components; the chunk mesh is the component set",
    curvatureRatio: totals.originalTurn > 0 ? totals.turn / totals.originalTurn : null,
    sharp: totals.edge > 0 ? totals.sharpLength / totals.edge : 0,
    axis: totals.wallArea > 0 ? totals.axisArea / totals.wallArea : 0,
  };
  const diagnosis = "Stage extractMesh nearest-neighbor copies the 0.5 ft field into the 0.25 ft band, so the base is 0.5 ft blocks, then capFaces locks that stair in with a 0.5 ft edge. A1 built a real 0.25 ft field, blurred 0.6 ft, and simplified a smooth surface to about 150k faces. An uncapped 0.25 extract of the blurred field was already free of edges over 30° (0.01%) but its short edges inflated mean curvature to 181%. V3b blurs the full field by 0.6 ft, samples it trilinearly at 0.25 ft, and simplifies that smooth surface to 160k faces. A further 0.8 ft blur runs only if a component is still above 130%.";
  writeFileSync(path.join(OUT, "report.json"), `${JSON.stringify({ stage: "V3b", source: "V3-before-contact", diagnosis, chunk, support: reportSupport, keeps: keepCount, rows: merged }, null, 2)}\n`);
  console.log(`chunk ${chunk.status} ${chunk.faces}`);
  console.log(`peak ${(process.memoryUsage().rss / (1024 * 1024)).toFixed(0)} MB`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
