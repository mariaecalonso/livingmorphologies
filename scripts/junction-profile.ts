import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isoMeshToBooleanMesh } from "@/lib/skill4/boolean-adapter";
import { booleanUnion } from "@/lib/skill4/boolean-adapter";
import { loadRefinedMeshes } from "@/lib/interpretation/reformation/components";
import { capFaces, extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { baseBlendRadii, clipBelow, extendFieldDown, filletJunction, floorFromOutline, junctionRadii, polynomialSmoothUnionVarying, slabField, type ChunkFloor } from "@/lib/interpretation/reformation/floor";
import { readChunk, type ReformParameters } from "@/lib/interpretation/reformation/parameters";
import { blurField, gridFor, maskFromField, rasterizeSolids, signedDistance, type OccupancyGrid } from "@/lib/interpretation/reformation/volume";

type Mesh = { positions: Float32Array; indices: Uint32Array };

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");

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

function sectionThickness(mesh: Mesh) {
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
  const voxel = 0.5;
  const originX = Math.floor(minX / voxel) * voxel;
  const originZ = Math.floor(minZ / voxel) * voxel;
  const nx = Math.max(1, Math.ceil((maxX - originX) / voxel));
  const nz = Math.max(1, Math.ceil((maxZ - originZ) / voxel));
  const grid: OccupancyGrid = { originX, originY: 2 - voxel / 2, originZ, voxel, nx, ny: 1, nz, cells: new Uint8Array(nx * nz), oddColumns: 0 };
  rasterizeSolids(grid, [{ id: "s", faces: 0, minX, minY: 2, minZ, maxX, maxY: 2, maxZ, ...mesh }]);
  const field = signedDistance(grid.cells, nx, 1, nz, voxel);
  const samples: number[] = [];
  for (let index = 0; index < grid.cells.length; index += 1) {
    if (!grid.cells[index]) continue;
    samples.push(Math.max(0, (field[index] - 0.25) * 2));
  }
  samples.sort((a, b) => a - b);
  const at = (fraction: number) => samples[Math.min(samples.length - 1, Math.floor(samples.length * fraction))] ?? 0;
  const thin = samples.filter((value) => value < 2.5).length;
  return { p10: at(0.1), median: at(0.5), thinShare: samples.length ? thin / samples.length : 0, cells: samples.length };
}

function bandGrid(bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, voxel: number, pad: number, top = 6): OccupancyGrid {
  const originX = Math.floor((bounds.minX - pad) / voxel) * voxel;
  const originZ = Math.floor((bounds.minZ - pad) / voxel) * voxel;
  const originY = Math.floor(-2 / voxel) * voxel;
  const nx = Math.max(1, Math.ceil((bounds.maxX + pad - originX) / voxel));
  const nz = Math.max(1, Math.ceil((bounds.maxZ + pad - originZ) / voxel));
  const ny = Math.max(1, Math.ceil((top - originY) / voxel));
  return { originX, originY, originZ, voxel, nx, ny, nz, cells: new Uint8Array(nx * ny * nz), oddColumns: 0 };
}

function cropY(field: Float32Array, grid: OccupancyGrid, maxWorldY: number) {
  const ny = Math.max(1, Math.min(grid.ny, Math.ceil((maxWorldY - grid.originY) / grid.voxel)));
  if (ny >= grid.ny) return { field, grid };
  const cropped = new Float32Array(grid.nx * ny * grid.nz);
  for (let z = 0; z < grid.nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      const from = grid.nx * (y + grid.ny * z);
      cropped.set(field.subarray(from, from + grid.nx), grid.nx * (y + ny * z));
    }
  }
  return { field: cropped, grid: { ...grid, ny, cells: new Uint8Array(0) } };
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

function sample(field: Float32Array, grid: OccupancyGrid, x: number, y: number, z: number) {
  const ix = Math.round((x - grid.originX) / grid.voxel - 0.5);
  const iy = Math.round((y - grid.originY) / grid.voxel - 0.5);
  const iz = Math.round((z - grid.originZ) / grid.voxel - 0.5);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) return null;
  return field[ix + grid.nx * (iy + grid.ny * iz)];
}

function valueAt(fine: Float32Array, fineGrid: OccupancyGrid, coarse: Float32Array, coarseGrid: OccupancyGrid, x: number, y: number, z: number) {
  if (y <= 5.5) return sample(fine, fineGrid, x, y, z);
  return sample(coarse, coarseGrid, x, y, z);
}

function median(values: number[]) {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function profileOf(fine: Float32Array, fineGrid: OccupancyGrid, coarse: Float32Array, coarseGrid: OccupancyGrid, cap: number) {
  const yRef = Math.min(16, cap + 2);
  const voxel = coarseGrid.voxel;
  const shaft = new Uint8Array(coarseGrid.nx * coarseGrid.nz);
  let cx = 0;
  let cz = 0;
  let count = 0;
  for (let z = 0; z < coarseGrid.nz; z += 1) {
    const worldZ = coarseGrid.originZ + (z + 0.5) * voxel;
    for (let x = 0; x < coarseGrid.nx; x += 1) {
      const worldX = coarseGrid.originX + (x + 0.5) * voxel;
      const value = valueAt(fine, fineGrid, coarse, coarseGrid, worldX, yRef, worldZ);
      if (value === null || value <= 0) continue;
      shaft[x + coarseGrid.nx * z] = 1;
      cx += worldX;
      cz += worldZ;
      count += 1;
    }
  }
  if (count === 0) return { riseMedian: 0, riseMax: 0, reachMedian: 0, reachMax: 0, ratio: 0, samples: 0 };
  cx /= count;
  cz /= count;
  const rises: number[] = [];
  const reaches: number[] = [];
  const ratios: number[] = [];
  const heightAt = (x: number, z: number) => {
    let low = 0;
    let high = cap + 2;
    if ((valueAt(fine, fineGrid, coarse, coarseGrid, x, 0.2, z) ?? -1) <= 0) return 0;
    for (let step = 0; step < 12; step += 1) {
      const mid = (low + high) / 2;
      if ((valueAt(fine, fineGrid, coarse, coarseGrid, x, mid, z) ?? -1) > 0) low = mid;
      else high = mid;
    }
    return low;
  };
  for (let z = 1; z < coarseGrid.nz - 1; z += 1) {
    for (let x = 1; x < coarseGrid.nx - 1; x += 1) {
      const index = x + coarseGrid.nx * z;
      if (!shaft[index]) continue;
      const outside = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => !shaft[x + dx + coarseGrid.nx * (z + dz)]);
      if (outside.length === 0) continue;
      const worldX = coarseGrid.originX + (x + 0.5) * voxel;
      const worldZ = coarseGrid.originZ + (z + 0.5) * voxel;
      let bestDx = outside[0][0];
      let bestDz = outside[0][1];
      let best = -Infinity;
      for (const [dx, dz] of outside) {
        const outward = (worldX - cx) * dx + (worldZ - cz) * dz;
        if (outward > best) {
          best = outward;
          bestDx = dx;
          bestDz = dz;
        }
      }
      const faceX = worldX + bestDx * voxel * 0.55;
      const faceZ = worldZ + bestDz * voxel * 0.55;
      const rise = heightAt(faceX, faceZ);
      let reach = 0;
      for (let step = 1; step <= 30; step += 1) {
        const distance = step * voxel;
        const height = heightAt(worldX + bestDx * distance, worldZ + bestDz * distance);
        if (height < 0.25) break;
        reach = distance;
      }
      if (rise < 0.3 && reach < 0.3) continue;
      rises.push(rise);
      reaches.push(reach);
      if (reach > 0.2) ratios.push(rise / reach);
    }
  }
  return {
    riseMedian: median(rises),
    riseMax: rises.reduce((max, value) => Math.max(max, value), 0),
    reachMedian: median(reaches),
    reachMax: reaches.reduce((max, value) => Math.max(max, value), 0),
    ratio: median(ratios),
    samples: rises.length,
  };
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

function fieldAt(field: Float32Array, grid: OccupancyGrid, x: number, y: number, z: number) {
  const fx = (x - grid.originX) / grid.voxel - 0.5;
  const fy = (y - grid.originY) / grid.voxel - 0.5;
  const fz = (z - grid.originZ) / grid.voxel - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const z0 = Math.floor(fz);
  if (x0 < 0 || y0 < 0 || z0 < 0 || x0 + 1 >= grid.nx || y0 + 1 >= grid.ny || z0 + 1 >= grid.nz) return null;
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

/** Tangent height and floor reach of the quarter-circle that matches the surface 0.5 ft off the wall and the floor. */
function measureFillet(mesh: Mesh, maxRadius: number) {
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
  let maxY = -Infinity;
  for (let index = 1; index < mesh.positions.length; index += 3) maxY = Math.max(maxY, mesh.positions[index]);
  const grid = gridFor({ minX, minY: -1, minZ, maxX, maxY: Math.min(17, maxY + 1), maxZ }, 0.25, 2);
  rasterizeSolids(grid, [{ id: "m", faces: mesh.indices.length / 3, minX, minY: -1, minZ, maxX, maxY: 17, maxZ, ...mesh }]);
  const field = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
  const heights = [1, 2, 4, 6, 8, 12, 16];
  const counts = heights.map((height) => {
    let count = 0;
    for (let z = 0; z < grid.nz; z += 1) {
      const worldZ = grid.originZ + (z + 0.5) * grid.voxel;
      for (let x = 0; x < grid.nx; x += 1) {
        const worldX = grid.originX + (x + 0.5) * grid.voxel;
        if ((fieldAt(field, grid, worldX, height, worldZ) ?? -1) > 0) count += 1;
      }
    }
    return count;
  });
  const pool = heights.map((height, index) => ({ height, count: counts[index] })).filter((item) => item.height >= 8 && item.count >= 40);
  const shaft = pool.sort((a, b) => b.height - a.height)[0];
  if (!shaft) return { riseMedian: 0, riseMax: 0, reachMedian: 0, reachMax: 0, ratio: 0, samples: 0, yShaft: 0, maxY, counts: counts.join(","), grid: `${grid.nx}x${grid.ny}x${grid.nz}` };
  const yShaft = shaft.height;
  const solid = new Uint8Array(grid.nx * grid.nz);
  let cx = 0;
  let cz = 0;
  let count = 0;
  for (let z = 0; z < grid.nz; z += 1) {
    const worldZ = grid.originZ + (z + 0.5) * grid.voxel;
    for (let x = 0; x < grid.nx; x += 1) {
      const worldX = grid.originX + (x + 0.5) * grid.voxel;
      if ((fieldAt(field, grid, worldX, yShaft, worldZ) ?? -1) <= 0.25) continue;
      solid[x + grid.nx * z] = 1;
      cx += worldX;
      cz += worldZ;
      count += 1;
    }
  }
  cx /= count;
  cz /= count;
  const rises: number[] = [];
  const reaches: number[] = [];
  const ratios: number[] = [];
  const rejected = { beside: 0, low: 0, floor: 0, blocked: 0 };
  const heightAt = (x: number, z: number) => {
    if ((fieldAt(field, grid, x, 0.2, z) ?? -1) <= 0) return 0;
    let low = 0;
    let high = 16;
    for (let step = 0; step < 14; step += 1) {
      const mid = (low + high) / 2;
      if ((fieldAt(field, grid, x, mid, z) ?? -1) > 0) low = mid;
      else high = mid;
    }
    return low;
  };
  for (let z = 1; z < grid.nz - 1; z += 2) {
    for (let x = 1; x < grid.nx - 1; x += 2) {
      if (!solid[x + grid.nx * z]) continue;
      const outside = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => !solid[x + dx + grid.nx * (z + dz)]);
      if (outside.length === 0) continue;
      const worldX = grid.originX + (x + 0.5) * grid.voxel;
      const worldZ = grid.originZ + (z + 0.5) * grid.voxel;
      let bestDx = outside[0][0];
      let bestDz = outside[0][1];
      let best = -Infinity;
      for (const [dx, dz] of outside) {
        const outward = (worldX - cx) * dx + (worldZ - cz) * dz;
        if (outward > best) {
          best = outward;
          bestDx = dx;
          bestDz = dz;
        }
      }
      let inside = 0;
      let left = -1;
      for (let step = 0; step < 16; step += 1) {
        const distance = step * 0.25;
        const value = fieldAt(field, grid, worldX + bestDx * distance, yShaft, worldZ + bestDz * distance) ?? -1;
        if (value > 0) inside = distance;
        else { left = distance; break; }
      }
      if (left < 0) continue;
      let blocked = false;
      for (let step = 1; step <= 8; step += 1) {
        const value = fieldAt(field, grid, worldX + bestDx * (left + step * 0.25), yShaft, worldZ + bestDz * (left + step * 0.25)) ?? -1;
        if (value > 0.25) blocked = true;
      }
      if (blocked) { rejected.blocked += 1; continue; }
      const face = (inside + left) / 2;
      const faceX = worldX + bestDx * face;
      const faceZ = worldZ + bestDz * face;
      const offset = 0.5;
      if ((fieldAt(field, grid, faceX + bestDx * offset, yShaft, faceZ + bestDz * offset) ?? -1) > 0.25) { rejected.beside += 1; continue; }
      const riseHeight = heightAt(faceX + bestDx * offset, faceZ + bestDz * offset);
      if (riseHeight < 0.4 || riseHeight > maxRadius + 0.25) { rejected.low += 1; continue; }
      const rise = riseHeight + offset + Math.sqrt(2 * riseHeight * offset);
      let floorDistance = 0;
      for (let step = 1; step <= 64; step += 1) {
        const distance = step * 0.25;
        if (heightAt(faceX + bestDx * distance, faceZ + bestDz * distance) < offset) break;
        floorDistance = distance;
      }
      if (floorDistance < 0.4 || floorDistance > maxRadius + 1) { rejected.floor += 1; continue; }
      const reach = floorDistance + offset + Math.sqrt(floorDistance * offset * 2);
      if (rise > maxRadius * 1.15 || reach > maxRadius * 1.15) continue;
      rises.push(rise);
      reaches.push(reach);
      ratios.push(rise / reach);
    }
  }
  return {
    riseMedian: median(rises),
    riseMax: rises.reduce((max, value) => Math.max(max, value), 0),
    reachMedian: median(reaches),
    reachMax: reaches.reduce((max, value) => Math.max(max, value), 0),
    ratio: median(ratios),
    samples: rises.length,
    yShaft,
    maxY,
    counts: counts.join(","),
    rejected,
    grid: `${grid.nx}x${grid.ny}x${grid.nz}`,
  };
}

function measureWritten() {
  const report = readFileSync(path.join(BLOCK, "junction-report.json"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { variant: string; component: string; faces: number; manifold: string; capMin: number; capMax: number; baseColumns: number });
  const lines = [];
  for (const row of report) {
    const started = performance.now();
    const mesh = readObj(path.join(BLOCK, row.variant, `component-${row.component}.obj`));
    const maxRadius = row.variant === "J-B" ? 8 : row.variant === "J-C" ? 10 : row.variant === "J-D" ? 12 : 14;
    const measured = measureFillet(mesh, maxRadius);
    const next = { ...row, ...measured, seconds: (performance.now() - started) / 1000 };
    console.log(JSON.stringify(next));
    lines.push(JSON.stringify(next));
  }
  writeFileSync(path.join(BLOCK, "junction-measure.json"), `${lines.join("\n")}\n`);
  console.log(`peak ${(process.memoryUsage().rss / (1024 * 1024)).toFixed(0)} MB`);
}

async function main() {
  if (process.argv.includes("--measure")) {
    measureWritten();
    return;
  }
  const onlyFlag = process.argv.indexOf("--only");
  const only = onlyFlag >= 0 ? new Set(process.argv[onlyFlag + 1].split(",")) : null;
  const reportPath = path.join(BLOCK, "junction-report.json");
  if (only) {
    const kept = readFileSync(reportPath, "utf8").trim().split("\n").filter((line) => line && !only.has((JSON.parse(line) as { variant: string }).variant));
    writeFileSync(reportPath, kept.length ? `${kept.join("\n")}\n` : "");
  } else rmSync(reportPath, { force: true });
  const chunk = readChunk("studio-block");
  const parameters = chunk.parameters;
  const record = JSON.parse(readFileSync(path.join(BLOCK, "S2", "components.json"), "utf8")) as { components: { number: number; occupancyIds: string[] }[] };
  const saved = only ? JSON.parse(readFileSync(path.join(BLOCK, "junction.json"), "utf8")) as { clay: string[] } : null;
  const ranked = record.components.map((component) => {
    const label = String(component.number).padStart(2, "0");
    const stats = sectionThickness(readObj(path.join(BLOCK, "S2", `component-${label}.obj`)));
    console.log(`${label} thickness p10 ${stats.p10.toFixed(2)} median ${stats.median.toFixed(2)} thin ${Math.round(stats.thinShare * 100)}%`);
    return { label, ids: component.occupancyIds, ...stats };
  });
  const thin = ranked.slice().sort((a, b) => a.p10 - b.p10 || b.thinShare - a.thinShare).slice(0, 2);
  const thick = ranked.filter((item) => !thin.includes(item)).sort((a, b) => b.median - a.median)[0];
  const chosen = saved ? ranked.filter((item) => saved.clay.includes(item.label)) : thin.concat(thick);
  console.log(`thin legs ${thin.map((item) => item.label).join(", ")}; thick mass ${thick.label}`);
  if (!saved) writeFileSync(path.join(BLOCK, "junction.json"), `${JSON.stringify({ clay: chosen.map((item) => item.label), thin: thin.map((item) => item.label), thick: thick.label }, null, 2)}\n`);
  const originals = new Map(loadRefinedMeshes(chosen.flatMap((item) => item.ids)).map((mesh) => [mesh.id, mesh]));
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
  const specs: { name: string; profile: "cubic" | "fillet"; scale: number; min: number; max: number }[] = [
    { name: "J-A", profile: "cubic", scale: parameters.junctionScale, min: parameters.junctionMin, max: parameters.junctionMax },
    { name: "J-B", profile: "fillet", scale: 1, min: 2, max: 8 },
    { name: "J-C", profile: "fillet", scale: 1.5, min: 3, max: 10 },
    { name: "J-D", profile: "fillet", scale: 2, min: 3, max: 12 },
  ];
  for (const component of chosen) {
    const meshes = component.ids.map((id) => originals.get(id)!);
    const box = meshes.reduce((bounds, mesh) => ({
      minX: Math.min(bounds.minX, mesh.minX), maxX: Math.max(bounds.maxX, mesh.maxX),
      minY: Math.min(bounds.minY, mesh.minY, -parameters.floorThickness), maxY: Math.max(bounds.maxY, mesh.maxY),
      minZ: Math.min(bounds.minZ, mesh.minZ), maxZ: Math.max(bounds.maxZ, mesh.maxZ),
    }), { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity });
    const pad = Math.max(parameters.closeRadius + parameters.thickenRadius + 4, parameters.floorThickness + parameters.junctionMax + 4);
    const grid = gridFor(box, parameters.voxelSize, pad);
    rasterizeSolids(grid, meshes);
    const thick = thicken(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel, parameters.closeRadius, parameters.thickenRadius);
    const rebuilding = specs.filter((spec) => !only || only.has(spec.name));
    const bandTop = 6 + Math.max(...rebuilding.map((spec) => spec.profile === "fillet" ? spec.max + 2 : 0), 0);
    const fineGrid = bandGrid(box, 0.25, parameters.junctionMax, bandTop);
    console.log(`${component.label} fine ${fineGrid.nx}x${fineGrid.ny}x${fineGrid.nz}`);
    rasterizeSolids(fineGrid, meshes);
    const fineThick = thicken(fineGrid.cells, fineGrid.nx, fineGrid.ny, fineGrid.nz, fineGrid.voxel, parameters.closeRadius, parameters.thickenRadius);
    for (const spec of rebuilding) {
      const started = performance.now();
      const local = { ...parameters, junctionProfile: spec.profile, junctionScale: spec.scale, junctionMin: spec.min, junctionMax: spec.max };
      const finish = (source: Float32Array, target: OccupancyGrid, plan: ChunkFloor) => {
        const field = source.slice();
        extendFieldDown(field, target, 0.5);
        const slab = slabField(target, plan, local.floorThickness);
        const caps = spec.profile === "fillet"
          ? filletJunction(field, slab, target, spec.scale, spec.min, spec.max)
          : junctionRadii(field, target, spec.scale, spec.min, spec.max);
        if (spec.profile === "cubic") {
          const blend = baseBlendRadii(field, target, spec.scale, spec.min, spec.max);
          polynomialSmoothUnionVarying(field, slab, blend.radii);
        }
        clipBelow(field, target, -local.floorThickness);
        blurField(field, target.nx, target.ny, target.nz, target.voxel, local.regularSigma);
        return { field, caps };
      };
      const coarse = finish(thick, grid, floor);
      const fine = finish(fineThick, fineGrid, floor);
      feather(fine.field, fineGrid, coarse.field, grid);
      const measured = profileOf(fine.field, fineGrid, coarse.field, grid, spec.max);
      const band = spec.profile === "fillet" ? cropY(fine.field, fineGrid, 6.5) : { field: fine.field, grid: fineGrid };
      const extracted = await extractBoth(band.field, band.grid, coarse.field, grid);
      const checked = await isoMeshToBooleanMesh(extracted.mesh);
      const status = checked.status === "ready" ? "manifold" : checked.status;
      checked.mesh?.release();
      const directory = path.join(BLOCK, spec.name);
      mkdirSync(directory, { recursive: true });
      if (extracted.mesh.indices.length > 0) await writeObj(path.join(directory, `component-${component.label}.obj`), extracted.mesh);
      const row = {
        variant: spec.name,
        component: component.label,
        faces: extracted.mesh.indices.length / 3,
        manifold: status,
        riseMedian: measured.riseMedian,
        riseMax: measured.riseMax,
        reachMedian: measured.reachMedian,
        reachMax: measured.reachMax,
        ratio: measured.ratio,
        samples: measured.samples,
        capMin: fine.caps.capMin,
        capMax: fine.caps.capMax,
        baseColumns: fine.caps.baseColumns,
        seconds: (performance.now() - started) / 1000,
      };
      console.log(JSON.stringify(row));
      writeFileSync(path.join(BLOCK, "junction-report.json"), `${JSON.stringify(row)}\n`, { flag: "a" });
    }
  }
  console.log(`peak ${(process.memoryUsage().rss / (1024 * 1024)).toFixed(0)} MB`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
