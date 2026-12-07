/**
 * Release 0. Copies saved wall meshes into data/interpretation/final/building-v0
 * and builds one new floor slab. Does not write into FROZEN or any existing chunk folder.
 *
 *   npx tsx scripts/assemble-building-v0.ts
 */
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { evaluateSlice } from "@/lib/slicing/evaluate";
import type { Bounds, MorphElement, PreviewModel } from "@/lib/slicing/types";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "data", "interpretation", "final", "building-v0");
const CELL = 1;
const CLOSE_FT = 2;
const COURTYARDS = ["z34", "z36", "z37", "z38", "z39"];

const SETS: { id: string; files: string[]; clustersFile: string }[] = [
  {
    id: "FROZEN-v2",
    files: ["data/interpretation/final/studio-block-FROZEN-v2/component-01.obj"],
    clustersFile: "data/interpretation/reformed/studio-block/S2g-fuse-interior-v3-joined/components.json",
  },
  {
    id: "zone-z20-z22-z25-z27",
    files: ["01", "02", "03", "04"].map((id) => `data/interpretation/reformed/zone-z20-z22-z25-z27/component-${id}.obj`),
    clustersFile: "data/interpretation/reformed/zone-z20-z22-z25-z27/base/components.json",
  },
  {
    id: "public-lobby-01",
    files: ["data/interpretation/reformed/public-lobby-01/component-01.obj"],
    clustersFile: "data/interpretation/reformed/public-lobby-01/base/components.json",
  },
  {
    id: "public-lobby-02",
    files: ["data/interpretation/reformed/public-lobby-02/component-01.obj"],
    clustersFile: "data/interpretation/reformed/public-lobby-02/base/components.json",
  },
  {
    id: "public-lobby-03",
    files: ["data/interpretation/reformed/public-lobby-03/component-01.obj"],
    clustersFile: "data/interpretation/reformed/public-lobby-03/base/components.json",
  },
  {
    id: "zone-z38",
    files: ["data/interpretation/reformed/zone-z38/component-01.obj"],
    clustersFile: "data/interpretation/reformed/zone-z38/base/components.json",
  },
  {
    id: "occ-z33--d",
    files: ["data/interpretation/reformed/occ-z33--d/B/component-01.obj"],
    clustersFile: "data/interpretation/reformed/occ-z33--d/B/components.json",
  },
];

function clustersOf(file: string) {
  const body = JSON.parse(readFileSync(path.join(ROOT, file), "utf8")) as { id?: string; components?: { occupancyIds?: string[] }[] };
  if (Array.isArray(body.components)) return [...new Set(body.components.flatMap((item) => item.occupancyIds ?? []))];
  return typeof body.id === "string" ? [body.id] : [];
}

function appendObj(files: string[], dest: string) {
  return new Promise<{ vertices: number; faces: number }>((resolve, reject) => {
    const out = createWriteStream(dest);
    let offset = 0;
    let faces = 0;
    const next = (index: number) => {
      if (index >= files.length) {
        out.end(() => resolve({ vertices: offset, faces }));
        return;
      }
      let local = 0;
      const lines = readline.createInterface({ input: createReadStream(files[index]), crlfDelay: Infinity });
      lines.on("line", (line) => {
        if (line.startsWith("v ")) {
          out.write(`${line}\n`);
          local += 1;
        } else if (line.startsWith("f ")) {
          const ids = line.trim().split(/\s+/).slice(1).map((part) => Number(part.split("/")[0]) + offset);
          out.write(`f ${ids.join(" ")}\n`);
          faces += 1;
        }
      });
      lines.on("close", () => {
        offset += local;
        next(index + 1);
      });
      lines.on("error", reject);
    };
    out.on("error", reject);
    next(0);
  });
}

function readPrimary() {
  const bytes = readFileSync(path.join(ROOT, "data/interpretation/enclosure-reference/v1/primary.bin"));
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  return {
    positions: new Float32Array(bytes.buffer, bytes.byteOffset + 8, vertices * 3),
    indices: new Uint32Array(bytes.buffer, bytes.byteOffset + 8 + vertices * 12, indexCount),
  };
}

function courtyards() {
  const assemblies = JSON.parse(readFileSync(path.join(ROOT, "data/skill5/cluster-assemblies.json"), "utf8")) as {
    assemblies: { assemblyId: string; zones: { id: string; points: { x: number; z: number }[] }[] }[];
  };
  const assembly = assemblies.assemblies.find((item) => item.assemblyId === "A07");
  if (!assembly) throw new Error("A07 is not in the cluster assemblies.");
  return COURTYARDS.map((id) => {
    const zone = assembly.zones.find((item) => item.id === id);
    if (!zone || zone.points.length < 3) throw new Error(`${id} has no plan polygon on A07.`);
    return { id, points: zone.points };
  });
}

function inside(x: number, z: number, points: { x: number; z: number }[]) {
  let hit = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const a = points[previous];
    const b = points[index];
    if ((a.z > z) === (b.z > z)) continue;
    if (x < a.x + ((b.x - a.x) * (z - a.z)) / (b.z - a.z)) hit = !hit;
  }
  return hit;
}

function disk(radius: number) {
  const offsets: [number, number][] = [];
  for (let z = -radius; z <= radius; z += 1) {
    for (let x = -radius; x <= radius; x += 1) {
      if (x * x + z * z <= radius * radius) offsets.push([x, z]);
    }
  }
  return offsets;
}

function sectionMask(radius: number) {
  const mesh = readPrimary();
  const y = 1;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const segments: [number, number, number, number][] = [];
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let face = 0; face < idx.length; face += 3) {
    const ia = idx[face] * 3;
    const ib = idx[face + 1] * 3;
    const ic = idx[face + 2] * 3;
    const y0 = p[ia + 1];
    const y1 = p[ib + 1];
    const y2 = p[ic + 1];
    if (Math.max(y0, y1, y2) < y || Math.min(y0, y1, y2) > y) continue;
    const ids = [ia, ib, ic];
    const hits: { x: number; z: number }[] = [];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = ids[edge];
      const b = ids[(edge + 1) % 3];
      const ay = p[a + 1];
      const by = p[b + 1];
      if ((ay < y && by < y) || (ay > y && by > y) || ay === by) continue;
      const t = (y - ay) / (by - ay);
      if (t < 0 || t > 1) continue;
      hits.push({ x: p[a] + (p[b] - p[a]) * t, z: p[a + 2] + (p[b + 2] - p[a + 2]) * t });
    }
    if (hits.length < 2) continue;
    segments.push([hits[0].x, hits[0].z, hits[1].x, hits[1].z]);
    minX = Math.min(minX, hits[0].x, hits[1].x);
    maxX = Math.max(maxX, hits[0].x, hits[1].x);
    minZ = Math.min(minZ, hits[0].z, hits[1].z);
    maxZ = Math.max(maxZ, hits[0].z, hits[1].z);
  }
  const pad = radius * CELL + 4;
  const originX = Math.floor(minX - pad);
  const originZ = Math.floor(minZ - pad);
  const nx = Math.ceil((maxX + pad - originX) / CELL);
  const nz = Math.ceil((maxZ + pad - originZ) / CELL);
  const barrier = new Uint8Array(nx * nz);
  const mark = (x: number, z: number) => {
    const i = Math.round((x - originX) / CELL);
    const j = Math.round((z - originZ) / CELL);
    if (i >= 0 && j >= 0 && i < nx && j < nz) barrier[i + nx * j] = 1;
  };
  for (const [ax, az, bx, bz] of segments) {
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (CELL * 0.5)));
    for (let step = 0; step <= steps; step += 1) {
      const t = step / steps;
      mark(ax + (bx - ax) * t, az + (bz - az) * t);
    }
  }
  const grown = new Uint8Array(barrier.length);
  const offsets = disk(radius);
  for (let j = 0; j < nz; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      if (!barrier[i + nx * j]) continue;
      for (const [dx, dz] of offsets) {
        const x = i + dx;
        const z = j + dz;
        if (x >= 0 && z >= 0 && x < nx && z < nz) grown[x + nx * z] = 1;
      }
    }
  }
  const seen = new Uint8Array(grown.length);
  const stack = [0];
  seen[0] = 1;
  while (stack.length) {
    const current = stack.pop()!;
    const x = current % nx;
    const z = Math.floor(current / nx);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx0 = x + dx;
      const nz0 = z + dz;
      if (nx0 < 0 || nz0 < 0 || nx0 >= nx || nz0 >= nz) continue;
      const next = nx0 + nx * nz0;
      if (seen[next] || grown[next]) continue;
      seen[next] = 1;
      stack.push(next);
    }
  }
  const solid = new Uint8Array(grown.length);
  for (let index = 0; index < grown.length; index += 1) if (!seen[index]) solid[index] = 1;
  const eroded = new Uint8Array(solid.length);
  for (let j = 0; j < nz; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      let keep = true;
      for (const [dx, dz] of offsets) {
        const x = i + dx;
        const z = j + dz;
        if (x < 0 || z < 0 || x >= nx || z >= nz || !solid[x + nx * z]) {
          keep = false;
          break;
        }
      }
      if (keep) eroded[i + nx * j] = 1;
    }
  }
  return { originX, originZ, nx, nz, cells: eroded, segments: segments.length };
}

function applyCourtyards(mask: ReturnType<typeof sectionMask>, zones: { id: string; points: { x: number; z: number }[] }[]) {
  const courtyard = new Uint8Array(mask.cells.length);
  let opened = 0;
  for (let j = 0; j < mask.nz; j += 1) {
    for (let i = 0; i < mask.nx; i += 1) {
      const index = i + mask.nx * j;
      const x = mask.originX + (i + 0.5) * CELL;
      const z = mask.originZ + (j + 0.5) * CELL;
      if (!zones.some((zone) => inside(x, z, zone.points))) continue;
      courtyard[index] = 1;
      if (mask.cells[index]) {
        mask.cells[index] = 0;
        opened += 1;
      }
    }
  }
  return { opened, courtyard };
}

/** A corner where two cells touch only diagonally makes one vertical edge belong to four faces. Fill the gap outside the courtyards. */
function weldPinches(mask: ReturnType<typeof sectionMask>, courtyard: Uint8Array) {
  const { nx, nz, cells } = mask;
  const on = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < nz && cells[i + nx * j] === 1;
  let added = 0;
  for (let pass = 0; pass < 8; pass += 1) {
  let changed = 0;
  for (let j = 0; j < nz - 1; j += 1) {
    for (let i = 0; i < nx - 1; i += 1) {
      const a = on(i, j);
      const b = on(i + 1, j);
      const c = on(i, j + 1);
      const d = on(i + 1, j + 1);
      const fill = (x: number, y: number) => {
        const index = x + nx * y;
        if (x < 0 || y < 0 || x >= nx || y >= nz || courtyard[index] || cells[index] === 1) return false;
        cells[index] = 1;
        added += 1;
        changed += 1;
        return true;
      };
      if (a && d && !b && !c) fill(i + 1, j) || fill(i, j + 1);
      else if (b && c && !a && !d) fill(i, j) || fill(i + 1, j + 1);
    }
  }
  if (changed === 0) break;
  }
  return added;
}

function slabOf(mask: ReturnType<typeof sectionMask>) {
  const { originX, originZ, nx, nz, cells } = mask;
  const component = new Int32Array(cells.length);
  let componentCount = 0;
  for (let start = 0; start < cells.length; start += 1) {
    if (cells[start] !== 1 || component[start] !== 0) continue;
    componentCount += 1;
    const stack = [start];
    component[start] = componentCount;
    while (stack.length) {
      const current = stack.pop()!;
      const x = current % nx;
      const z = Math.floor(current / nx);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx0 = x + dx;
        const nz0 = z + dz;
        if (nx0 < 0 || nz0 < 0 || nx0 >= nx || nz0 >= nz) continue;
        const next = nx0 + nx * nz0;
        if (cells[next] !== 1 || component[next] !== 0) continue;
        component[next] = componentCount;
        stack.push(next);
      }
    }
  }
  const key = new Map<string, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  const vertex = (i: number, y: number, j: number, owner: number) => {
    const name = `${i}:${y}:${j}:${owner}`;
    const found = key.get(name);
    if (found !== undefined) return found;
    const id = positions.length / 3;
    positions.push(originX + i * CELL, y, originZ + j * CELL);
    key.set(name, id);
    return id;
  };
  const tri = (a: number, b: number, c: number) => indices.push(a, b, c);
  const filled = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < nz && cells[i + nx * j] === 1;
  let count = 0;
  for (let j = 0; j < nz; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      if (!filled(i, j)) continue;
      count += 1;
      const owner = component[i + nx * j];
      const a = vertex(i, 0, j, owner);
      const b = vertex(i + 1, 0, j, owner);
      const c = vertex(i + 1, 0, j + 1, owner);
      const d = vertex(i, 0, j + 1, owner);
      tri(a, d, b);
      tri(b, d, c);
      const e = vertex(i, -2, j, owner);
      const f = vertex(i + 1, -2, j, owner);
      const g = vertex(i + 1, -2, j + 1, owner);
      const h = vertex(i, -2, j + 1, owner);
      tri(e, f, h);
      tri(f, g, h);
      const wall = (x0: number, z0: number, x1: number, z1: number, outward: boolean) => {
        const top0 = vertex(x0, 0, z0, owner);
        const top1 = vertex(x1, 0, z1, owner);
        const low0 = vertex(x0, -2, z0, owner);
        const low1 = vertex(x1, -2, z1, owner);
        if (outward) {
          tri(top0, low0, top1);
          tri(top1, low0, low1);
        } else {
          tri(top0, top1, low0);
          tri(top1, low1, low0);
        }
      };
      if (!filled(i - 1, j)) wall(i, j, i, j + 1, false);
      if (!filled(i + 1, j)) wall(i + 1, j, i + 1, j + 1, true);
      if (!filled(i, j - 1)) wall(i, j, i + 1, j, true);
      if (!filled(i, j + 1)) wall(i, j + 1, i + 1, j + 1, false);
    }
  }
  return { positions, indices, cells: count };
}

function writeObj(file: string, positions: number[], indices: number[]) {
  const lines: string[] = [];
  for (let index = 0; index < positions.length; index += 3) lines.push(`v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}`);
  for (let index = 0; index < indices.length; index += 3) lines.push(`f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function readObj(file: string) {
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
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function boundsOf(positions: Float32Array): Bounds {
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let index = 0; index < positions.length; index += 3) {
    bounds.minX = Math.min(bounds.minX, positions[index]);
    bounds.maxX = Math.max(bounds.maxX, positions[index]);
    bounds.minY = Math.min(bounds.minY, positions[index + 1]);
    bounds.maxY = Math.max(bounds.maxY, positions[index + 1]);
    bounds.minZ = Math.min(bounds.minZ, positions[index + 2]);
    bounds.maxZ = Math.max(bounds.maxZ, positions[index + 2]);
  }
  return bounds;
}

function chainsOf(files: string[]) {
  const elements: MorphElement[] = files.map((file) => {
    const mesh = readObj(file);
    return {
      id: path.basename(file, ".obj"),
      zoneId: "building-v0",
      programLabel: "building-v0",
      solidKind: file.endsWith("floor.obj") ? "ground-slab" : "cluster",
      positions: mesh.positions,
      indices: mesh.indices,
      bounds: boundsOf(mesh.positions),
    };
  });
  const bounds = elements.reduce((total, element) => ({
    minX: Math.min(total.minX, element.bounds.minX),
    maxX: Math.max(total.maxX, element.bounds.maxX),
    minY: Math.min(total.minY, element.bounds.minY),
    maxY: Math.max(total.maxY, element.bounds.maxY),
    minZ: Math.min(total.minZ, element.bounds.minZ),
    maxZ: Math.max(total.maxZ, element.bounds.maxZ),
  }), elements[0].bounds);
  const model: PreviewModel = {
    sourceKind: "preview",
    assemblyId: "building-v0",
    assemblyUpdatedAt: "building-v0",
    morphologyContract: "building-v0",
    morphologyRef: "building-v0",
    sourceRevision: "building-v0",
    finalEnclosedModelRevisionId: null,
    units: "foot",
    axes: { x: "east", y: "up", z: "north" },
    elements,
    zones: [],
    rooms: [],
    bounds,
    anchor: { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z: (bounds.minZ + bounds.maxZ) / 2 },
  };
  const at = (height: number) => evaluateSlice(model, { scope: "whole-building" }, { type: "horizontal", offsetFt: height, rotationY: 0 }, true).counts.openChains;
  return { y4: at(4), y12: at(12), y24: at(24) };
}

function contactAgainstSlab(wallFile: string, slab: Set<string>) {
  const columns = new Map<string, boolean>();
  for (const line of readFileSync(wallFile, "utf8").split("\n")) {
    if (!line.startsWith("v ")) continue;
    const part = line.trim().split(/\s+/);
    const y = Number(part[2]);
    if (y <= 1 || y >= 40) continue;
    const key = `${Math.round(Number(part[1]))}:${Math.round(Number(part[3]))}`;
    const hit = columns.get(key) ?? false;
    columns.set(key, hit || slab.has(key));
  }
  let wall = 0;
  let hit = 0;
  for (const covered of columns.values()) {
    wall += 1;
    if (covered) hit += 1;
  }
  return { columns: wall, percent: wall ? Math.round((1000 * hit) / wall) / 10 : null };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const listed = SETS.map((set) => ({ ...set, clusters: clustersOf(set.clustersFile) }));
  const owners = new Map<string, string[]>();
  for (const set of listed) {
    for (const id of set.clusters) {
      const row = owners.get(id) ?? [];
      row.push(set.id);
      owners.set(id, row);
    }
  }
  const overlap = [...owners.entries()].filter(([, sets]) => sets.length > 1).map(([cluster, sets]) => ({ cluster, sets }));
  const written = [];
  for (const set of listed) {
    for (const file of set.files) if (!existsSync(path.join(ROOT, file))) throw new Error(`Missing source ${file}`);
    const dest = path.join(OUT, `${set.id}.obj`);
    const counts = await appendObj(set.files.map((file) => path.join(ROOT, file)), dest);
    written.push({ id: set.id, file: `${set.id}.obj`, sourceFiles: set.files, clusters: set.clusters, ...counts });
    console.log(`${set.id} ${counts.faces} faces, ${set.clusters.length} clusters`);
  }
  const zones = courtyards();
  let closeFt = CLOSE_FT;
  let mask = sectionMask(closeFt);
  let filled = [...mask.cells].filter((cell) => cell === 1).length;
  if (filled < 1000) {
    closeFt = 4;
    mask = sectionMask(closeFt);
    filled = [...mask.cells].filter((cell) => cell === 1).length;
  }
  const courtyardsApplied = applyCourtyards(mask, zones);
  const pinches = weldPinches(mask, courtyardsApplied.courtyard);
  const opened = courtyardsApplied.opened;
  const slab = slabOf(mask);
  writeObj(path.join(OUT, "floor.obj"), slab.positions, slab.indices);
  console.log(`floor cells ${slab.cells}, courtyard cells opened ${opened}, pinches filled ${pinches}, close ${closeFt} ft, section segments ${mask.segments}`);
  const files = [...written.map((item) => path.join(OUT, item.file)), path.join(OUT, "floor.obj")];
  const chains = chainsOf(files);
  console.log(`chains ${chains.y4}/${chains.y12}/${chains.y24}`);
  const slabColumns = new Set<string>();
  for (let index = 0; index < slab.positions.length; index += 3) {
    if (Math.abs(slab.positions[index + 1]) > 0.01) continue;
    slabColumns.add(`${Math.round(slab.positions[index])}:${Math.round(slab.positions[index + 2])}`);
  }
  const contact = written.map((item) => ({ id: item.id, ...contactAgainstSlab(path.join(OUT, item.file), slabColumns) }));
  const manifest = {
    contract: "building-v0",
    note: "Copied wall meshes, one OBJ per Coverage-table source. The floor replaces every per-set floor fragment. finalEnclosedModelRevisionId stays null.",
    overlap,
    closeFt,
    floor: { file: "floor.obj", topY: 0, thicknessFt: 2, cells: slab.cells, faces: slab.indices.length / 3, courtyardCellsOpened: opened, courtyards: COURTYARDS },
    sets: written,
    openChains: chains,
    floorContact: contact,
  };
  writeFileSync(path.join(OUT, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify({ overlap: overlap.length, chains, contact, files: files.length }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
