/**
 * Recover original A07 negative space that Geometry B filled.
 * The cutter is the occupancy difference, smoothed with the 1.25 ft Gaussian,
 * then subtracted. The surrounding mesh is not remeshed.
 *
 *   npx tsx scripts/recover-voids.ts
 *   npx tsx scripts/recover-voids.ts --cut
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { extractSurface, writeObj } from "@/lib/interpretation/reformation/extract";
import { blurField, gridFor, rasterizeSolids, signedDistance } from "@/lib/interpretation/reformation/volume";
import { readClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh, type PlacedCluster } from "@/lib/skill5/placed-cluster";

const STUDIO = [
  "occ-z15--1", "occ-z15--1h", "occ-z15--3", "occ-z15--5",
  "occ-z16--1q", "occ-z16--1r", "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1y", "occ-z16--1z",
  "occ-z17--26", "occ-z17--27", "occ-z17--29", "occ-z17--2b", "occ-z17--2c", "occ-z17--2e", "occ-z17--2f", "occ-z17--2g", "occ-z17--2h", "occ-z17--2i", "occ-z17--2j", "occ-z17--2k",
  "occ-z27--15", "occ-z27--16", "occ-z30--g", "occ-z30--i", "occ-z43--b", "occ-z43--i",
];
const BOUNDS = { minX: -48, minY: -2, minZ: -586, maxX: 250, maxY: 54, maxZ: -186 };
const VOXEL = 2;
const CLEARANCE = 1.5;
const SKIN = 0.4;
const GROW = 16;
const BLEND = 2.75;
const U01 = { minX: 50, maxX: 62, minY: 0, maxY: 14, minZ: -452, maxZ: -444 };
const SOURCE = "data/interpretation/reformed/studio-block/S2g-u01-b";
const FUSE = "data/interpretation/reformed/studio-block/S2g-fuse-interior-v3-u01";
const OUT = "data/interpretation/reformed/studio-block/S2g-u01-b-void-clean";
const COMPONENTS = ["01", "03", "04", "05", "06", "07", "08", "09", "10"];

type Mesh = { id: string; positions: Float32Array; indices: Uint32Array };

function unpack(value: string, kind: "f32" | "u32") {
  const bytes = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return kind === "f32" ? new Float32Array(copy) : new Uint32Array(copy);
}

function readObj(file: string, id: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1].split("/")[0]) - 1, Number(part[2].split("/")[0]) - 1, Number(part[3].split("/")[0]) - 1);
    }
  }
  return { id, positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function loadPosed(record: PlacedCluster): Mesh | null {
  const file = finalClusterMeshPath(record.programId, record.finishedClusterId);
  try {
    const body = JSON.parse(readFileSync(file, "utf8")) as { mesh?: { positions?: string; indices?: string } };
    if (!body.mesh?.positions || !body.mesh.indices) return null;
    return {
      id: record.occupancyId,
      positions: poseFinishedMesh(unpack(body.mesh.positions, "f32") as Float32Array, record.transform),
      indices: unpack(body.mesh.indices, "u32") as Uint32Array,
    };
  } catch {
    return null;
  }
}

type Region = {
  id: string;
  cells: number;
  volume: number;
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
  footprint: number;
  thickness: number;
  bridge: number;
  fuseFilled: number;
  owners: string[];
  clusters: string[];
  keep: boolean;
};

function main() {
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
  const assembly = readClusterAssembly("A07");
  if (!assembly) throw new Error("A07 is not in the cluster assemblies.");
  const wanted = new Set(STUDIO);
  const records = assembly.occupancy.filter((item) => wanted.has(item.occupancyId));
  const posed = records.map(loadPosed).filter((mesh): mesh is Mesh => mesh !== null);
  console.log(`posed ${posed.length} of ${STUDIO.length}, ${elapsed()} s`);
  const grid = gridFor(BOUNDS, VOXEL, 0);
  rasterizeSolids(grid, posed);
  const original = signedDistance(grid.cells, grid.nx, grid.ny, grid.nz, grid.voxel);
  const ownerOf = new Uint8Array(grid.cells.length);
  const current = new Uint8Array(grid.cells.length);
  const fuse = new Uint8Array(grid.cells.length);
  const components = COMPONENTS.map((id) => readObj(path.join(SOURCE, `component-${id}.obj`), id));
  for (let index = 0; index < components.length; index += 1) {
    const solid = gridFor(BOUNDS, VOXEL, 0);
    rasterizeSolids(solid, [components[index]]);
    for (let cell = 0; cell < solid.cells.length; cell += 1) {
      if (!solid.cells[cell]) continue;
      current[cell] = 1;
      if (!ownerOf[cell]) ownerOf[cell] = index + 1;
    }
  }
  for (const id of COMPONENTS) {
    const file = path.join(FUSE, `component-${id}.obj`);
    try {
      const solid = gridFor(BOUNDS, VOXEL, 0);
      rasterizeSolids(solid, [readObj(file, id)]);
      for (let cell = 0; cell < solid.cells.length; cell += 1) if (solid.cells[cell]) fuse[cell] = 1;
    } catch {
      // Component 02 was absorbed before this fuse folder. Skip a missing file.
    }
  }
  console.log(`rasters ${grid.nx}x${grid.ny}x${grid.nz}, ${elapsed()} s`);

  const mark = new Uint8Array(grid.cells.length);
  for (let z = 0; z < grid.nz; z += 1) {
    for (let x = 0; x < grid.nx; x += 1) {
      let under = false;
      for (let y = grid.ny - 1; y >= 0; y -= 1) {
        const index = x + grid.nx * (y + grid.ny * z);
        const worldY = grid.originY + (y + 0.5) * VOXEL;
        if (original[index] > 0) {
          under = true;
          continue;
        }
        if (worldY < 0 || worldY > 48) continue;
        const worldX = grid.originX + (x + 0.5) * VOXEL;
        const worldZ = grid.originZ + (z + 0.5) * VOXEL;
        if (worldX > U01.minX && worldX < U01.maxX && worldY < U01.maxY && worldZ > U01.minZ && worldZ < U01.maxZ) continue;
        const opened = current[index] && original[index] < -CLEARANCE;
        if (!opened) continue;
        if (!fuse[index] || under) mark[index] = 1;
      }
    }
  }

  const seen = new Uint8Array(mark.length);
  const regions: Region[] = [];
  const queue = new Int32Array(mark.length);
  for (let start = 0; start < mark.length; start += 1) {
    if (!mark[start] || seen[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let cells = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let fuseFilled = 0;
    const owners = new Set<string>();
    const columns = new Set<number>();
    let bridged = 0;
    while (head < tail) {
      const index = queue[head++];
      cells += 1;
      if (fuse[index]) fuseFilled += 1;
      const x = index % grid.nx;
      const y = Math.floor(index / grid.nx) % grid.ny;
      const z = Math.floor(index / (grid.nx * grid.ny));
      const worldX = grid.originX + (x + 0.5) * VOXEL;
      const worldY = grid.originY + (y + 0.5) * VOXEL;
      const worldZ = grid.originZ + (z + 0.5) * VOXEL;
      minX = Math.min(minX, worldX); maxX = Math.max(maxX, worldX);
      minY = Math.min(minY, worldY); maxY = Math.max(maxY, worldY);
      minZ = Math.min(minZ, worldZ); maxZ = Math.max(maxZ, worldZ);
      const owner = ownerOf[index];
      if (owner) owners.add(COMPONENTS[owner - 1]);
      const column = x + grid.nx * z;
      if (!columns.has(column)) {
        columns.add(column);
        for (let above = y + 1; above < grid.ny; above += 1) {
          const up = x + grid.nx * (above + grid.ny * z);
          if (original[up] > 0) {
            bridged += 1;
            break;
          }
          if (grid.originY + (above + 0.5) * VOXEL > worldY + 24) break;
        }
      }
      const neighbors = [index - 1, index + 1, index - grid.nx, index + grid.nx, index - grid.nx * grid.ny, index + grid.nx * grid.ny];
      for (const next of neighbors) {
        if (next < 0 || next >= mark.length || !mark[next] || seen[next]) continue;
        const nx = next % grid.nx;
        const nz = Math.floor(next / (grid.nx * grid.ny));
        if (Math.abs(nx - x) > 1 || Math.abs(nz - z) > 1) continue;
        seen[next] = 1;
        queue[tail++] = next;
      }
    }
    const volume = cells * VOXEL ** 3;
    const footprint = columns.size * VOXEL ** 2;
    const thickness = footprint > 0 ? volume / footprint : 0;
    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;
    const bridge = columns.size ? bridged / columns.size : 0;
    const height = maxY - minY;
    const narrow = Math.min(spanX, spanZ);
    const fuseRatio = fuseFilled / cells;
    const keep = fuseRatio <= 0.65 && narrow >= 8 && (
      bridge >= 0.4 && height >= 8 && (thickness >= 4 || footprint >= 700)
      || volume >= 1200 && fuseRatio <= 0.45 && narrow >= 12
    );
    const clusters = posed
      .map((mesh) => {
        let near = 0;
        const step = Math.max(1, Math.floor(mesh.positions.length / 300));
        for (let vertex = 0; vertex < mesh.positions.length; vertex += step) {
          const x = mesh.positions[vertex];
          const y = mesh.positions[vertex + 1];
          const z = mesh.positions[vertex + 2];
          if (x >= minX - 8 && x <= maxX + 8 && z >= minZ - 8 && z <= maxZ + 8 && y >= minY - 8 && y <= maxY + 16) near += 1;
        }
        return { id: mesh.id, near };
      })
      .filter((item) => item.near > 0)
      .sort((a, b) => b.near - a.near)
      .slice(0, 4)
      .map((item) => item.id);
    regions.push({
      id: "",
      cells, volume: Math.round(volume),
      minX: Math.round(minX), minY: Math.round(minY), minZ: Math.round(minZ),
      maxX: Math.round(maxX), maxY: Math.round(maxY), maxZ: Math.round(maxZ),
      footprint: Math.round(footprint), thickness: Number(thickness.toFixed(1)),
      bridge: Number(bridge.toFixed(2)), fuseFilled: Number((fuseFilled / cells).toFixed(2)),
      owners: [...owners], clusters, keep,
    });
  }
  regions.sort((a, b) => b.volume - a.volume);
  regions.forEach((region, index) => { region.id = `V${String(index + 1).padStart(2, "0")}`; });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, "regions.json"), JSON.stringify({ clearanceFt: CLEARANCE, voxelFt: VOXEL, regions }, null, 2));
  for (const region of regions.filter((item) => item.volume >= 400).slice(0, 24)) {
    console.log(`${region.id} ${region.keep ? "CUT" : "skip"} ${region.volume} cu ft  ${region.maxX - region.minX}x${region.maxY - region.minY}x${region.maxZ - region.minZ} ft  thick ${region.thickness}  bridge ${region.bridge}  fuse ${region.fuseFilled}  ${region.owners.join(",")}  ${region.clusters.join(" ")}`);
  }
  console.log(`regions ${regions.length}, kept ${regions.filter((item) => item.keep).length}, ${elapsed()} s`);
  if (!process.argv.includes("--cut")) return;
  const bays: Region[] = [
    { id: "V03", minX: 70, minY: 0, minZ: -270, maxX: 154, maxY: 32, maxZ: -180 },
    { id: "V05", minX: 136, minY: 0, minZ: -544, maxX: 212, maxY: 32, maxZ: -460 },
    { id: "V07", minX: -4, minY: 0, minZ: -274, maxX: 88, maxY: 32, maxZ: -198 },
    { id: "V08", minX: 6, minY: 0, minZ: -502, maxX: 78, maxY: 32, maxZ: -432 },
    { id: "V09", minX: -48, minY: 0, minZ: -520, maxX: 22, maxY: 32, maxZ: -448 },
    { id: "V10", minX: 94, minY: 0, minZ: -334, maxX: 162, maxY: 32, maxZ: -266 },
    { id: "V16", minX: -20, minY: 0, minZ: -264, maxX: 42, maxY: 32, maxZ: -200 },
  ].map((box) => ({
    ...box,
    cells: 0, volume: 0, footprint: 0, thickness: 0, bridge: 0, fuseFilled: 0,
    owners: COMPONENTS, clusters: [], keep: true,
  }));
  return cut(bays, posed, components, elapsed);
}

async function cut(regions: Region[], posed: Mesh[], components: Mesh[], elapsed: () => string) {
  const wasm = await loadBooleanKernel();
  const working = new Map(components.map((mesh) => [mesh.id, mesh]));
  const saved = new Map<string, number>();
  for (const region of regions) {
    const pad = 4;
    const bounds = {
      minX: region.minX - pad, minY: Math.max(-0.4, region.minY - pad), minZ: region.minZ - pad,
      maxX: region.maxX + pad, maxY: region.maxY + pad, maxZ: region.maxZ + pad,
    };
    const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, bounds.maxZ - bounds.minZ);
    const voxel = span > 120 ? 0.5 : 0.4;
    const local = gridFor(bounds, voxel, 0);
    if (local.cells.length > 12_000_000) {
      console.log(`${region.id} SKIP grid ${local.nx}x${local.ny}x${local.nz}`);
      continue;
    }
    const nearPosed = posed.filter((mesh) => overlaps(mesh, bounds));
    const owners = region.owners.filter((id) => working.has(id));
    rasterizeSolids(local, nearPosed);
    const distance = signedDistance(local.cells, local.nx, local.ny, local.nz, local.voxel);
    local.cells.fill(0);
    for (const id of owners) {
      const solid = gridFor(bounds, voxel, 0);
      rasterizeSolids(solid, [working.get(id)!]);
      for (let cell = 0; cell < solid.cells.length; cell += 1) if (solid.cells[cell]) local.cells[cell] = 1;
    }
    const removal = new Uint8Array(local.cells.length);
    let removed = 0;
    for (let z = 0; z < local.nz; z += 1) {
      for (let x = 0; x < local.nx; x += 1) {
        let under = false;
        for (let y = local.ny - 1; y >= 0; y -= 1) {
          const index = x + local.nx * (y + local.ny * z);
          if (distance[index] > 0) {
            under = true;
            continue;
          }
          const worldY = local.originY + (y + 0.5) * voxel;
          if (worldY < -0.15) continue;
          if (under && local.cells[index] && distance[index] < -SKIN) removal[index] = 1;
        }
      }
    }
    for (let z = 0; z < local.nz; z += 1) {
      for (let x = 0; x < local.nx; x += 1) {
        let soffit = -1;
        let seeded = false;
        for (let y = local.ny - 1; y >= 0; y -= 1) {
          const index = x + local.nx * (y + local.ny * z);
          if (distance[index] > 0) {
            soffit = y;
            continue;
          }
          if (removal[index]) seeded = true;
        }
        if (!seeded || soffit < 0) continue;
        for (let y = 0; y < soffit; y += 1) {
          const index = x + local.nx * (y + local.ny * z);
          const worldY = local.originY + (y + 0.5) * voxel;
          if (worldY < -0.15) continue;
          if (local.cells[index] && distance[index] < -SKIN) removal[index] = 1;
        }
      }
    }
    const seed = signedDistance(removal, local.nx, local.ny, local.nz, local.voxel);
    for (let index = 0; index < removal.length; index += 1) {
      const worldY = local.originY + ((Math.floor(index / local.nx) % local.ny) + 0.5) * voxel;
      if (worldY < -0.15) continue;
      if (local.cells[index] && distance[index] < -SKIN && seed[index] > -GROW) removal[index] = 1;
    }
    for (let index = 0; index < removal.length; index += 1) removed += removal[index];
    if (removed < 40) {
      console.log(`${region.id} SKIP thin ${removed} cells`);
      continue;
    }
    const wall = signedDistance(local.cells, local.nx, local.ny, local.nz, local.voxel);
    const opening = signedDistance(removal, local.nx, local.ny, local.nz, local.voxel);
    const carved = wall.slice();
    const weight = new Float32Array(wall.length);
    for (let index = 0; index < wall.length; index += 1) {
      const influence = opening[index] > -0.5 ? 1 : Math.max(0, 1 - (-opening[index] - 0.5) / 4);
      weight[index] = influence;
      if (influence <= 0) continue;
      const outside = -opening[index];
      const blendSpan = Math.max(BLEND - Math.abs(wall[index] - outside), 0) / BLEND;
      const opened = Math.min(wall[index], outside) - blendSpan * blendSpan * BLEND * 0.25;
      carved[index] = wall[index] * (1 - influence) + opened * influence;
    }
    const smoothed = carved.slice();
    blurField(smoothed, local.nx, local.ny, local.nz, local.voxel, 1.25);
    for (let index = 0; index < carved.length; index += 1) {
      carved[index] = weight[index] > 0.2 ? wall[index] * (1 - weight[index]) + smoothed[index] * weight[index] : wall[index];
    }
    const cutterMask = new Uint8Array(wall.length);
    for (let index = 0; index < wall.length; index += 1) {
      if (weight[index] > 0.55 && wall[index] > 0.15 && carved[index] < -0.05) cutterMask[index] = 1;
    }
    const field = signedDistance(cutterMask, local.nx, local.ny, local.nz, local.voxel);
    blurField(field, local.nx, local.ny, local.nz, local.voxel, 0.55);
    const extracted = await extractSurface({
      values: field, originX: local.originX, originY: local.originY, originZ: local.originZ,
      voxel, nx: local.nx, ny: local.ny, nz: local.nz,
    }, 80_000);
    if (extracted.status !== "manifold" || extracted.faces === 0) {
      console.log(`${region.id} REJECT extract ${extracted.status} ${extracted.faces}`);
      continue;
    }
    let applied = 0;
    for (const id of owners) {
      const mesh = working.get(id)!;
      const body = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
      const cutter = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: extracted.mesh.positions, triVerts: extracted.mesh.indices }));
      if (body.status() !== "NoError" || cutter.status() !== "NoError") {
        body.delete();
        cutter.delete();
        console.log(`${region.id} REJECT manifold ${id}`);
        continue;
      }
      const joined = body.subtract(cutter);
      body.delete();
      cutter.delete();
      if (joined.status() !== "NoError") {
        joined.delete();
        console.log(`${region.id} REJECT subtract ${id}`);
        continue;
      }
      const stitched = joined.getMesh();
      joined.delete();
      const stride = stitched.numProp || 3;
      const count = stitched.vertProperties.length / stride;
      const positions = new Float32Array(count * 3);
      for (let index = 0; index < count; index += 1) {
        positions[index * 3] = stitched.vertProperties[index * stride];
        positions[index * 3 + 1] = stitched.vertProperties[index * stride + 1];
        positions[index * 3 + 2] = stitched.vertProperties[index * stride + 2];
      }
      const next = { id, positions, indices: Uint32Array.from(stitched.triVerts) };
      if (next.indices.length / 3 === mesh.indices.length / 3) {
        console.log(`${region.id} ${id} unchanged`);
        continue;
      }
      if (next.indices.length / 3 > 700_000) {
        console.log(`${region.id} REJECT faces ${id} ${next.indices.length / 3}`);
        continue;
      }
      working.set(id, next);
      const version = (saved.get(id) ?? 0) + 1;
      saved.set(id, version);
      const file = path.join(OUT, `component-${id}-v${String(version).padStart(2, "0")}.obj`);
      await writeObj(file, { positions, normals: new Float32Array(), indices: next.indices, triangles: next.indices.length / 3 });
      applied += 1;
      console.log(`${region.id} ${id} v${version} faces ${next.indices.length / 3} cutter ${extracted.faces} cells ${removed} ${elapsed()} s`);
    }
    if (!applied) console.log(`${region.id} REJECT no component`);
  }
  const used = [...saved.entries()].map(([id, version]) => `component-${id}-v${String(version).padStart(2, "0")}.obj`);
  writeFileSync(path.join(OUT, "cut.json"), JSON.stringify({ regions: regions.map((item) => item.id), files: used }, null, 2));
  console.log(`DONE ${used.join(" ")}`);
}

function overlaps(mesh: Mesh, bounds: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const step = Math.max(1, Math.floor(mesh.positions.length / 3 / 4000)) * 3;
  for (let index = 0; index < mesh.positions.length; index += step) {
    minX = Math.min(minX, mesh.positions[index]);
    minY = Math.min(minY, mesh.positions[index + 1]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxX = Math.max(maxX, mesh.positions[index]);
    maxY = Math.max(maxY, mesh.positions[index + 1]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
  }
  return maxX >= bounds.minX && minX <= bounds.maxX && maxY >= bounds.minY && minY <= bounds.maxY && maxZ >= bounds.minZ && minZ <= bounds.maxZ;
}

main();
