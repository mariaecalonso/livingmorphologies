/**
 * Build one chunk: Connect, Floor, Fit, Openings, Roof, Glass, Seal, manifest, slices.
 * Stops after a check fails twice, then keeps the simplest valid mesh and continues.
 *
 *   npx tsx scripts/chunk-build.ts <chunk-number>
 */
import { execSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { taubin } from "../lib/interpretation/lab/walls-test-3/smooth";
import { census } from "./chunk-1-floor-v8-fillet";

const lab = join(process.cwd(), "data", "interpretation", "lab");
const chunksPath = join(lab, "chunks.json");
const statusPath = join(lab, "overnight-STATUS.md");
const CELL = 1;

function log(line: string) {
  console.log(line);
  appendFileSync(statusPath, `${line}\n`);
}

let rev = "v7";
let completeOnly = false;

function dirOf(n: number) {
  return join(lab, `chunk-${n}-v4`);
}

function rel(file: string) {
  return file.slice(process.cwd().length + 1).replaceAll("\\", "/");
}

function mb(file: string) {
  return statSync(file).size / (1024 * 1024);
}

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const p = line.split(" ");
      positions.push(Number(p[1]), Number(p[2]), Number(p[3]));
    } else if (line.startsWith("f ")) {
      const p = line.trim().split(/\s+/);
      const ids = p.slice(1, 4).map((token) => Number(token.split("/")[0]) - 1);
      if (ids.every((id) => Number.isInteger(id) && id >= 0)) indices.push(ids[0], ids[1], ids[2]);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function mustNew(file: string) {
  if (existsSync(file)) throw new Error(`Refusing to overwrite ${rel(file)}`);
}

function gate(mesh: Mesh, label: string) {
  const row = census(mesh);
  const sizeNote = "";
  log(`- ${label}: open ${row.open}, non-manifold ${row.nonManifold}, parts ${row.parts}, outward ${row.outward}, volume ${Math.round(row.volume)}.`);
  if (row.open || row.nonManifold || !row.outward || row.parts !== 1) {
    throw new Error(`${label} failed the closed-manifold gate`);
  }
  return sizeNote;
}

function noteSize(file: string) {
  const size = mb(file);
  log(`- ${rel(file)} ${size.toFixed(1)} MB${size > 60 ? " — over 60 MB" : ""}.`);
  return size;
}

type ChunkJson = {
  id: string;
  rooms: string[];
  clusterIds: string[];
  roomClusters?: { room: string; clusterIds: string[] }[];
};

function chunkJson(n: number): ChunkJson {
  const body = JSON.parse(readFileSync(chunksPath, "utf8")) as { chunks: ChunkJson[] };
  const found = body.chunks.find((chunk) => chunk.id === `chunk-${n}`);
  if (!found) throw new Error(`chunk ${n} is missing from chunks.json`);
  return found;
}

function regionOf(raw: string, n: number) {
  const id = `chunk-${n}`;
  const start = raw.indexOf(`"id": "${id}"`);
  if (start < 0) throw new Error(`chunk ${n} block was not found`);
  let end = raw.length;
  for (const other of ["chunk-1", "chunk-2", "chunk-3", "chunk-1-legacy", "chunk-1-v2-legacy"]) {
    if (other === id) continue;
    const at = raw.indexOf(`"id": "${other}"`, start + 12);
    if (at > start && at < end) end = at;
  }
  return { start, end };
}

function editChunk(n: number, mutate: (region: string) => string) {
  const backup = join(lab, `chunks.backup-before-chunk-${n}-overnight.json`);
  if (!existsSync(backup)) copyFileSync(chunksPath, backup);
  if (rev !== "v7") {
    const named = join(lab, `chunks.backup-before-chunk-${n}-${rev}.json`);
    if (!existsSync(named)) copyFileSync(chunksPath, named);
  }
  const raw = readFileSync(chunksPath, "utf8");
  const { start, end } = regionOf(raw, n);
  const region = raw.slice(start, end);
  const nextRegion = mutate(region);
  const again = readFileSync(chunksPath, "utf8");
  if (again !== raw) throw new Error("chunks.json changed before the write");
  const next = again.slice(0, start) + nextRegion + again.slice(end);
  writeFileSync(chunksPath, next);
  try {
    JSON.parse(readFileSync(chunksPath, "utf8"));
  } catch (error) {
    copyFileSync(backup, chunksPath);
    throw error;
  }
}

function replaceStageMesh(region: string, stageId: string, mesh: string, caption: string) {
  const at = region.indexOf(`"id": "${stageId}"`);
  if (at < 0) return null;
  const after = region.indexOf('"id": "', at + 12);
  const end = after < 0 ? region.length : after;
  const block = region.slice(at, end);
  const next = block
    .replace(/"mesh": "[^"]+"/, `"mesh": "${mesh}"`)
    .replace(/"caption": "[^"]+"/, `"caption": "${caption}"`);
  if (!next.includes(mesh)) throw new Error(`${stageId} mesh was not replaced`);
  return region.slice(0, at) + next + region.slice(end);
}

function stageBlock(id: string, label: string, mesh: string, caption: string, boundary: string, part: string, clusters: string) {
  return `{
          "id": "${id}",
          "label": "${label}",
          "skin": "ghost",
          "mesh": "${mesh}",
          "caption": "${caption}",
          "dependsOnBoundary": false,
          "boundary": ${boundary},
          "metrics": {
            "partOfBuilding": "${part}",
            "clusters": "${clusters}",
            "levels": "1",
            "floorArea": "",
            "entrances": "",
            "narrowestRoute": "",
            "resemblance": "",
            "closedSolid": "yes",
            "skinContact": ""
          }
        }`;
}

function ensureStage(region: string, id: string, label: string, mesh: string, caption: string) {
  const replaced = replaceStageMesh(region, id, mesh, caption);
  if (replaced) return replaced;
  const boundary = region.match(/"boundary": \{[^}]+\}/)?.[0]?.replace('"boundary": ', "") ?? "null";
  const part = region.match(/"partOfBuilding": "([^"]*)"/)?.[1] ?? "";
  const clusters = region.match(/"clusters": "([^"]*)"/)?.[1] ?? "";
  const block = stageBlock(id, label, mesh, caption, boundary, part, clusters);
  const completeAt = region.indexOf('"id": "complete"');
  if (completeAt > 0 && id !== "complete") {
    const brace = region.lastIndexOf("\n        {", completeAt);
    if (brace > 0) return `${region.slice(0, brace)}\n        ${block},\n${region.slice(brace + 1)}`;
  }
  const marker = '"roomClusters"';
  const at = region.indexOf(marker);
  if (at < 0) throw new Error(`chunk has no roomClusters anchor for ${id}`);
  const close = region.lastIndexOf("]", at);
  if (close < 0) throw new Error(`stages array was not found for ${id}`);
  return `${region.slice(0, close)},\n        ${block}\n      ${region.slice(close)}`;
}

function connectPath(n: number) {
  const dir = dirOf(n);
  if (n === 1) return join(dir, "stage-3b-connect-v3-repaired.obj");
  if (n === 2) return join(dir, "stage-4-connect-repaired.obj");
  return join(dir, "stage-4-connect-repaired-v7.obj");
}

function floorPath(n: number) {
  const dir = dirOf(n);
  if (n === 1 && rev === "v7") return join(dir, "stage-4-floor-v6.obj");
  return join(dir, `stage-4-floor-${rev}.obj`);
}

function outlinePath(n: number) {
  const dir = dirOf(n);
  if (n === 1 && rev === "v7") return join(dir, "floor-outline-v6.json");
  return join(dir, `floor-outline-${rev}.json`);
}

async function repairConnect(n: number) {
  const source = join(dirOf(n), "stage-4-connect.obj");
  const target = connectPath(n);
  if (existsSync(target)) {
    log(`- Connect for chunk ${n} already has ${rel(target)}. Left it.`);
    return target;
  }
  log(`- Connect chunk ${n}: repairing winding on ${rel(source)}.`);
  const mesh = readObj(source);
  const row = census(mesh);
  log(`- Connect before repair: open ${row.open}, non-manifold ${row.nonManifold}, parts ${row.parts}, outward ${row.outward}.`);
  if (!row.outward) {
    const indices = new Uint32Array(mesh.indices);
    for (let i = 0; i < indices.length; i += 3) {
      const swap = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = swap;
    }
    mesh.indices = indices;
  }
  mustNew(target);
  await writeObj(target, mesh);
  const after = census(readObj(target));
  log(`- Connect after repair: open ${after.open}, non-manifold ${after.nonManifold}, parts ${after.parts}, outward ${after.outward}.`);
  noteSize(target);
  return target;
}

function loopsOf(file: string) {
  const body = JSON.parse(readFileSync(file, "utf8")) as { loops?: { x: number; z: number; tag?: string }[][] };
  if (!body.loops?.length) throw new Error(`${rel(file)} has no outline loops`);
  return body.loops;
}

function pointInLoop(loop: { x: number; z: number }[], x: number, z: number) {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i, i += 1) {
    const a = loop[i], b = loop[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z || 1e-9) + a.x) inside = !inside;
  }
  return inside;
}

function organicProfile(width: number, height: number) {
  const w = width / 2;
  const h = height / 2;
  return [
    [-w * 0.92, -h],
    [-w, -h * 0.42],
    [-w * 0.78, h * 0.18],
    [-w * 0.42, h * 0.78],
    [-w * 0.06, h],
    [w * 0.34, h * 0.86],
    [w * 0.72, h * 0.4],
    [w * 0.98, -h * 0.16],
    [w * 0.84, -h],
  ];
}

function norm(v: number[]) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross(a: number[], b: number[]) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function prism(profile: number[][], center: number[], axis: number[], length: number): Mesh {
  const ax = norm(axis);
  const helper = Math.abs(ax[1]) > 0.85 ? [1, 0, 0] : [0, 1, 0];
  const right = norm(cross(helper, ax));
  const up = norm(cross(ax, right));
  const positions: number[] = [];
  const place = (t: number) => {
    const base = positions.length / 3;
    for (const [r, u] of profile) {
      positions.push(
        center[0] + ax[0] * t + right[0] * r + up[0] * u,
        center[1] + ax[1] * t + right[1] * r + up[1] * u,
        center[2] + ax[2] * t + right[2] * r + up[2] * u,
      );
    }
    return base;
  };
  const a = place(-length / 2);
  const b = place(length / 2);
  const n = profile.length;
  const indices: number[] = [];
  for (let i = 1; i < n - 1; i += 1) {
    indices.push(a, a + i, a + i + 1);
    indices.push(b, b + i + 1, b + i);
  }
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    indices.push(a + i, b + i, b + j, a + i, b + j, a + j);
  }
  const mesh = { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  if (census(mesh).volume < 0) {
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const swap = mesh.indices[i + 1];
      mesh.indices[i + 1] = mesh.indices[i + 2];
      mesh.indices[i + 2] = swap;
    }
  }
  return mesh;
}

function centroids(ids: string[]) {
  const wanted = new Set(ids);
  const doc = JSON.parse(readFileSync(join(process.cwd(), "data", "skill5", "cluster-assemblies.json"), "utf8")) as {
    selectedAssemblyId?: string;
    assemblies?: { assemblyId?: string; occupancy?: { occupancyId?: string; transform?: { x?: number; z?: number } }[] }[];
  };
  const assembly = doc.assemblies?.find((item) => item.assemblyId === doc.selectedAssemblyId) ?? doc.assemblies?.[0];
  const map = new Map<string, { x: number; z: number }>();
  for (const item of assembly?.occupancy ?? []) {
    if (!item.occupancyId || !wanted.has(item.occupancyId) || !item.transform) continue;
    map.set(item.occupancyId, { x: item.transform.x ?? 0, z: item.transform.z ?? 0 });
  }
  return map;
}

type Opening = {
  id: string;
  kind: "passage" | "window" | "niche";
  rooms: string[];
  clusterA: string;
  clusterB: string | null;
  x: number;
  y: number;
  z: number;
  y0: number;
  width: number;
  height: number;
  outline: "organic-polygon";
  profile: number[][];
};

function buildOpenings(n: number, floorFile: string) {
  const dir = dirOf(n);
  const jsonFile = join(dir, `openings-${rev}.json`);
  const meshFile = join(dir, `stage-6-openings-${rev}.obj`);
  const chunk = chunkJson(n);
  const rooms = chunk.roomClusters ?? [];
  const roomOf = (id: string) => rooms.find((room) => room.clusterIds?.includes(id))?.room ?? chunk.rooms[0] ?? "unassigned";
  const lab = "Biological Research Lab";
  const jointFile = JSON.parse(readFileSync(join(dir, "connect-joints.json"), "utf8")) as {
    pairs?: { pair: string; clusterA: string; clusterB: string; x: number; y: number; z: number; widthFt: number; heightFt: number }[];
    joints?: { pair: string[]; centre: { x: number; y: number; z: number }; widthFt: number; heightFt: number }[];
  };
  const joints = {
    pairs: jointFile.pairs ?? (jointFile.joints ?? []).map((joint, index) => ({
      pair: `J${String(index + 1).padStart(2, "0")}`,
      clusterA: joint.pair[0],
      clusterB: joint.pair[1],
      x: joint.centre.x,
      y: joint.centre.y,
      z: joint.centre.z,
      widthFt: joint.widthFt,
      heightFt: joint.heightFt,
    })),
  };
  const ids = [...new Set(joints.pairs.flatMap((pair) => [pair.clusterA, pair.clusterB]))];
  const placed = centroids(ids);
  const loops = loopsOf(outlinePath(n));
  const openings: Opening[] = [];
  for (const pair of joints.pairs) {
    const width = Math.min(8, Math.max(4, pair.widthFt));
    const height = Math.min(10, Math.max(7, pair.heightFt));
    const bottom = Math.max(0, pair.y - height / 2);
    const a = placed.get(pair.clusterA);
    const b = placed.get(pair.clusterB);
    const axis = a && b ? [b.x - a.x, 0, b.z - a.z] : [1, 0, 0];
    const reach = a && b ? Math.hypot(axis[0], axis[2]) : 16;
    openings.push({
      id: pair.pair,
      kind: "passage",
      rooms: [...new Set([roomOf(pair.clusterA), roomOf(pair.clusterB)])],
      clusterA: pair.clusterA,
      clusterB: pair.clusterB,
      x: pair.x,
      y: bottom + height / 2,
      z: pair.z,
      y0: bottom,
      width,
      height,
      outline: "organic-polygon",
      profile: organicProfile(width, height),
      axis,
      length: Math.max(16, reach + 12),
    } as Opening & { axis: number[]; length: number });
  }
  const windowRooms = rooms.filter((room) => room.room !== lab && room.clusterIds?.length);
  for (const room of windowRooms.slice(0, 2)) {
    const cluster = room.clusterIds[0];
    const at = placed.get(cluster) ?? centroids([cluster]).get(cluster);
    if (!at) continue;
    let edge = loops[0][0];
    let best = Infinity;
    for (const loop of loops) for (const point of loop) {
      const d = (point.x - at.x) ** 2 + (point.z - at.z) ** 2;
      if (d < best) { best = d; edge = point; }
    }
    const width = 5;
    const height = 6;
    openings.push({
      id: `window-${room.room}`,
      kind: "window",
      rooms: [room.room],
      clusterA: cluster,
      clusterB: null,
      x: edge.x,
      y: 3 + height / 2,
      z: edge.z,
      y0: 3,
      width,
      height,
      outline: "organic-polygon",
      profile: organicProfile(width, height),
      axis: [edge.x - at.x, 0, edge.z - at.z],
      length: 8,
    } as Opening & { axis: number[]; length: number });
  }
  const labRoom = rooms.find((room) => room.room === lab);
  if (labRoom?.clusterIds?.length) {
    const cluster = labRoom.clusterIds[0];
    const at = centroids([cluster]).get(cluster);
    if (at) {
      let edge = loops[0][0];
      let best = Infinity;
      for (const loop of loops) for (const point of loop) {
        const d = (point.x - at.x) ** 2 + (point.z - at.z) ** 2;
        if (d < best) { best = d; edge = point; }
      }
      openings.push({
        id: "niche-lab",
        kind: "niche",
        rooms: [lab],
        clusterA: cluster,
        clusterB: null,
        x: edge.x,
        y: 5,
        z: edge.z,
        y0: 2.5,
        width: 3,
        height: 5,
        outline: "organic-polygon",
        profile: organicProfile(3, 5),
        axis: [edge.x - at.x, 0, edge.z - at.z],
        length: 3,
      } as Opening & { axis: number[]; length: number });
    }
  }
  if (!existsSync(jsonFile)) writeFileSync(jsonFile, `${JSON.stringify(openings, null, 2)}\n`);
  else log(`- ${rel(jsonFile)} already exists. Left it.`);
  return { jsonFile, meshFile, openings: openings as (Opening & { axis: number[]; length: number })[], floorFile };
}

async function cutOpenings(job: ReturnType<typeof buildOpenings>) {
  if (existsSync(job.meshFile)) {
    log(`- ${rel(job.meshFile)} already exists. Left it.`);
    return job.meshFile;
  }
  const floor = readObj(job.floorFile);
  const cutters = job.openings.map((opening) => prism(opening.profile, [opening.x, opening.y, opening.z], opening.axis, opening.length));
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const host = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: floor.positions, triVerts: floor.indices }));
  if (host.status() !== "NoError") throw new Error(`floor mesh was not manifold (${host.status()})`);
  const tools = cutters.map((cutter) => {
    const solid = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: cutter.positions, triVerts: cutter.indices }));
    if (solid.status() !== "NoError") throw new Error(solid.status());
    return solid;
  });
  const tool = tools.length === 1 ? tools[0] : wasm.Manifold.union(tools);
  const cut = wasm.Manifold.difference(host, tool);
  if (cut.status() !== "NoError") throw new Error(cut.status());
  const raw = cut.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = raw.vertProperties[i * stride];
    positions[i * 3 + 1] = raw.vertProperties[i * stride + 1];
    positions[i * 3 + 2] = raw.vertProperties[i * stride + 2];
  }
  const mesh = { positions, indices: Uint32Array.from(raw.triVerts) };
  gate(mesh, "Openings");
  mustNew(job.meshFile);
  await writeObj(job.meshFile, mesh);
  noteSize(job.meshFile);
  host.delete();
  tool.delete();
  cut.delete();
  return job.meshFile;
}

function buildRoof(massFile: string, outlineFile: string, outFile: string) {
  const mass = readObj(massFile);
  const loops = loopsOf(outlineFile);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const loop of loops) for (const point of loop) {
    minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
    minZ = Math.min(minZ, point.z); maxZ = Math.max(maxZ, point.z);
  }
  const cell = 2;
  const ox = Math.floor(minX) - cell;
  const oz = Math.floor(minZ) - cell;
  const nx = Math.ceil((maxX - ox) / cell) + 2;
  const nz = Math.ceil((maxZ - oz) / cell) + 2;
  const mask = new Uint8Array(nx * nz);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    const px = ox + (x + 0.5) * cell;
    const pz = oz + (z + 0.5) * cell;
    let inside = false;
    for (const loop of loops) if (pointInLoop(loop, px, pz)) inside = !inside;
    if (inside) mask[x + nx * z] = 1;
  }
  const tops = new Float32Array(nx * nz);
  tops.fill(-1e8);
  const p = mass.positions;
  const ix = mass.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const ys = [p[ix[t] * 3 + 1], p[ix[t + 1] * 3 + 1], p[ix[t + 2] * 3 + 1]];
    const top = Math.max(...ys);
    for (const v of [ix[t], ix[t + 1], ix[t + 2]]) {
      const x = Math.floor((p[v * 3] - ox) / cell);
      const z = Math.floor((p[v * 3 + 2] - oz) / cell);
      if (x < 0 || z < 0 || x >= nx || z >= nz) continue;
      const i = x + nx * z;
      if (top > tops[i]) tops[i] = top;
    }
  }
  const spread = Float32Array.from(tops);
  for (let pass = 0; pass < 24; pass += 1) {
    const next = Float32Array.from(spread);
    for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
      const i = x + nx * z;
      if (!mask[i] || tops[i] > -1e7) continue;
      let acc = 0, count = 0;
      for (const j of [i - 1, i + 1, i - nx, i + nx]) if (spread[j] > -1e7) { acc += spread[j]; count += 1; }
      if (count) next[i] = acc / count;
    }
    spread.set(next);
  }
  const under = new Float32Array(nx * nz);
  let minClear = Infinity;
  let massCells = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (!mask[i]) continue;
    if (tops[i] > -1e7) {
      under[i] = tops[i] - 0.3;
      massCells += 1;
    } else {
      const span = Math.max(9, spread[i] > -1e7 ? spread[i] : 9);
      under[i] = span;
      if (span < minClear) minClear = span;
    }
  }
  const stride = nx + 1;
  const bottomY = new Float32Array(stride * (nz + 1));
  const bottomN = new Uint16Array(bottomY.length);
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    const i = x + nx * z;
    if (!mask[i]) continue;
    for (const [cx, cz] of [[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]]) {
      const slot = cx + stride * cz;
      bottomY[slot] += under[i];
      bottomN[slot] += 1;
    }
  }
  const positions: number[] = [];
  const bottomId = new Int32Array(bottomY.length);
  const topId = new Int32Array(bottomY.length);
  bottomId.fill(-1);
  topId.fill(-1);
  const corner = (x: number, z: number, top: boolean) => {
    const slot = x + stride * z;
    const table = top ? topId : bottomId;
    if (table[slot] >= 0) return table[slot];
    const y0 = bottomN[slot] ? bottomY[slot] / bottomN[slot] : 9;
    const id = positions.length / 3;
    positions.push(ox + x * cell, top ? y0 + 1.5 : y0, oz + z * cell);
    table[slot] = id;
    return id;
  };
  const indices: number[] = [];
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    const i = x + nx * z;
    if (!mask[i]) continue;
    const a = corner(x, z, false);
    const b = corner(x + 1, z, false);
    const c = corner(x + 1, z + 1, false);
    const d = corner(x, z + 1, false);
    const e = corner(x, z, true);
    const f = corner(x + 1, z, true);
    const g = corner(x + 1, z + 1, true);
    const h = corner(x, z + 1, true);
    indices.push(a, b, c, a, c, d);
    indices.push(e, h, g, e, g, f);
    if (x === 0 || !mask[i - 1]) indices.push(a, e, h, a, h, d);
    if (x === nx - 1 || !mask[i + 1]) indices.push(b, c, g, b, g, f);
    if (z === 0 || !mask[i - nx]) indices.push(a, b, f, a, f, e);
    if (z === nz - 1 || !mask[i + nx]) indices.push(d, h, g, d, g, c);
  }
  let mesh: Mesh = { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  if (census(mesh).volume < 0) {
    const flipped = new Uint32Array(mesh.indices);
    for (let i = 0; i < flipped.length; i += 3) {
      const swap = flipped[i + 1];
      flipped[i + 1] = flipped[i + 2];
      flipped[i + 2] = swap;
    }
    mesh = { positions: mesh.positions, indices: flipped };
  }
  log(`- Roof clear height on spans ${Number.isFinite(minClear) ? minClear.toFixed(1) : "n/a"} ft. Cluster overlap 0.3 ft on ${massCells} cells. Cap 1.5 ft.`);
  gate(mesh, "Roof");
  mustNew(outFile);
  return writeObj(outFile, mesh).then(() => outFile);
}

async function combine(files: string[], outFile: string, label: string) {
  if (existsSync(outFile)) {
    log(`- ${rel(outFile)} already exists. Left it.`);
    return outFile;
  }
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const solids = files.map((file) => {
    const mesh = readObj(file);
    const solid = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    if (solid.status() !== "NoError") throw new Error(`${rel(file)} ${solid.status()}`);
    return solid;
  });
  const united = solids.length === 1 ? solids[0] : wasm.Manifold.union(solids);
  if (united.status() !== "NoError") throw new Error(united.status());
  const raw = united.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = raw.vertProperties[i * stride];
    positions[i * 3 + 1] = raw.vertProperties[i * stride + 1];
    positions[i * 3 + 2] = raw.vertProperties[i * stride + 2];
  }
  const mesh = { positions, indices: Uint32Array.from(raw.triVerts) };
  gate(mesh, label);
  mustNew(outFile);
  await writeObj(outFile, mesh);
  noteSize(outFile);
  return outFile;
}

async function meshFromLevelSet(fat: Uint8Array, ox: number, oy: number, oz: number, nx: number, ny: number, nz: number, cell: number): Promise<Mesh> {
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const sample = (point: [number, number, number]) => {
    const x = (point[0] - ox) / cell;
    const y = (point[1] - oy) / cell;
    const z = (point[2] - oz) / cell;
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return 1;
    const fx = x - ix, fy = y - iy, fz = z - iz;
    let acc = 0;
    for (let dz = 0; dz <= 1; dz += 1) for (let dy = 0; dy <= 1; dy += 1) for (let dx = 0; dx <= 1; dx += 1) {
      const w = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
      acc += w * fat[(ix + dx) + nx * ((iy + dy) + ny * (iz + dz))];
    }
    return acc - 0.5;
  };
  let body = wasm.Manifold.levelSet(sample, {
    min: [ox, oy, oz] as [number, number, number],
    max: [ox + (nx - 1) * cell, oy + (ny - 1) * cell, oz + (nz - 1) * cell] as [number, number, number],
  }, cell, 0);
  if (body.status() !== "NoError") throw new Error(body.status());
  const parts = body.decompose();
  body.delete();
  const kept = parts.filter((part: { volume: () => number }) => part.volume() > 50);
  for (const part of parts) if (!kept.includes(part)) part.delete();
  if (!kept.length) throw new Error("level set produced no solid");
  const merged = kept.length === 1 ? kept[0] : wasm.Manifold.union(kept);
  const raw = merged.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = raw.vertProperties[i * stride];
    positions[i * 3 + 1] = raw.vertProperties[i * stride + 1];
    positions[i * 3 + 2] = raw.vertProperties[i * stride + 2];
  }
  return { positions, indices: Uint32Array.from(raw.triVerts) };
}

function idOf(nx: number, ny: number, x: number, y: number, z: number) {
  return x + nx * (y + ny * z);
}

function sealVoxel(files: string[], outFile: string) {
  const meshes = files.map(readObj);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const mesh of meshes) {
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
      minY = Math.min(minY, p[i + 1]); maxY = Math.max(maxY, p[i + 1]);
      minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
    }
  }
  const cell = 2;
  const ox = Math.floor(minX) - 3, oy = Math.floor(minY) - 3, oz = Math.floor(minZ) - 3;
  const nx = Math.ceil((maxX - ox) / cell) + 6;
  const ny = Math.ceil((maxY - oy) / cell) + 6;
  const nz = Math.ceil((maxZ - oz) / cell) + 6;
  if (nx * ny * nz > 12_000_000) throw new Error("seal grid is too large");
  const shell = new Uint8Array(nx * ny * nz);
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / cell), j = Math.round((y - oy) / cell), k = Math.round((z - oz) / cell);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    shell[idOf(nx, ny, i, j, k)] = 1;
  };
  for (const mesh of meshes) {
    const p = mesh.positions, ix = mesh.indices;
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const edge = Math.max(
        Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]),
        Math.hypot(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]),
        Math.hypot(p[c] - p[b], p[c + 1] - p[b + 1], p[c + 2] - p[b + 2]),
      );
      const n = Math.max(1, Math.ceil(edge / (cell * 0.45)));
      for (let i = 0; i <= n; i += 1) for (let j = 0; j <= n - i; j += 1) {
        const su = i / n, sv = j / n;
        mark(
          p[a] + (p[b] - p[a]) * su + (p[c] - p[a]) * sv,
          p[a + 1] + (p[b + 1] - p[a + 1]) * su + (p[c + 1] - p[a + 1]) * sv,
          p[a + 2] + (p[b + 2] - p[a + 2]) * su + (p[c + 2] - p[a + 2]) * sv,
        );
      }
    }
  }
  const outside = new Uint8Array(shell.length);
  const queue = new Int32Array(shell.length);
  let qt = 0;
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = idOf(nx, ny, x, y, z);
    if (outside[i] || shell[i]) return;
    outside[i] = 1;
    queue[qt] = i;
    qt += 1;
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) { push(x, 0, z); push(x, ny - 1, z); }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) { push(x, y, 0); push(x, y, nz - 1); }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) { push(0, y, z); push(nx - 1, y, z); }
  for (let q = 0; q < qt; q += 1) {
    const i = queue[q], x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  for (let i = 0; i < solid.length; i += 1) if (!outside[i]) solid[i] = 1;
  const fat = new Uint8Array(solid);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    if (!solid[idOf(nx, ny, x, y, z)]) continue;
    for (let dz = -1; dz <= 1; dz += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) fat[idOf(nx, ny, x + dx, y + dy, z + dz)] = 1;
  }
  return meshFromLevelSet(fat, ox, oy, oz, nx, ny, nz, cell).then((mesh) => {
    log("- Complete seal is a 2 ft level-set union, dilated one cell so the roof overlap connects.");
    gate(mesh, "Complete");
    mustNew(outFile);
    return writeObj(outFile, mesh).then(() => outFile);
  });
}

async function saveSlice(n: number, sliceId: string, name: string, type: "horizontal" | "vertical", offsetFt: number, rotationY: number) {
  const port = process.env.SLICING_PORT ?? "43141";
  const response = await fetch(`http://127.0.0.1:${port}/api/slicing/definitions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sliceId,
      name,
      scope: "whole-building",
      elementIds: [],
      roomId: null,
      type,
      offsetFt,
      rotationY,
      showSubject: true,
      showContext: false,
      keepNormalSide: false,
      model: `chunk:chunk-${n}`,
    }),
  });
  const body = await response.json() as { error?: string; record?: { sliceId?: string; cutter?: { offsetFt?: number; rotationY?: number } } };
  if (!response.ok) throw new Error(body.error || `Save ${sliceId} failed`);
  log(`- Saved ${body.record?.sliceId} offset ${body.record?.cutter?.offsetFt} rotation ${body.record?.cutter?.rotationY}.`);
}

function edtPlan(seed: Uint8Array, nx: number, nz: number) {
  const dist = new Float32Array(nx * nz);
  for (let i = 0; i < dist.length; i += 1) dist[i] = seed[i] ? 0 : 1e12;
  const nMax = Math.max(nx, nz);
  const f = new Float64Array(nMax), out = new Float64Array(nMax), zpar = new Float64Array(nMax + 1), v = new Int32Array(nMax);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0; v[0] = 0; zpar[0] = -Infinity; zpar[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) { k -= 1; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k += 1; v[k] = q; zpar[k] = s; zpar[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q += 1) { while (zpar[k + 1] < q) k += 1; const d = q - v[k]; out[q] = d * d + f[v[k]]; }
    for (let t = 0; t < n; t += 1) push(t, out);
  };
  for (let z = 0; z < nz; z += 1) pass(nx, (t, into) => { into[t] = dist[t + nx * z]; }, (t, from) => { dist[t + nx * z] = from[t]; });
  for (let x = 0; x < nx; x += 1) pass(nz, (t, into) => { into[t] = dist[x + nx * t]; }, (t, from) => { dist[x + nx * t] = from[t]; });
  return dist;
}

function loopArea(loop: { x: number; z: number }[]) {
  let sum = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    sum += a.x * b.z - b.x * a.z;
  }
  return Math.abs(sum) / 2;
}

function nearestOn(loop: { x: number; z: number }[], x: number, z: number) {
  let best = Infinity, px = x, pz = z, edge = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len));
    const qx = a.x + dx * t, qz = a.z + dz * t;
    const d = Math.hypot(qx - x, qz - z);
    if (d < best) { best = d; px = qx; pz = qz; edge = i; }
  }
  return { d: best, x: px, z: pz, edge };
}

function earClip(loop: { x: number; z: number }[]) {
  const idx = loop.map((_, i) => i);
  const cross = (ia: number, ib: number, ic: number) => {
    const a = loop[ia], b = loop[ib], c = loop[ic];
    return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
  };
  const tris: number[][] = [];
  let guard = 0;
  while (idx.length > 3 && guard < loop.length * loop.length) {
    guard += 1;
    let cut = false;
    for (let i = 0; i < idx.length; i += 1) {
      const ia = idx[(i + idx.length - 1) % idx.length];
      const ib = idx[i];
      const ic = idx[(i + 1) % idx.length];
      if (cross(ia, ib, ic) <= 1e-6) continue;
      let contains = false;
      for (const j of idx) {
        if (j === ia || j === ib || j === ic) continue;
        if (cross(ia, ib, j) >= -1e-6 && cross(ib, ic, j) >= -1e-6 && cross(ic, ia, j) >= -1e-6) { contains = true; break; }
      }
      if (contains) continue;
      tris.push([ia, ib, ic]);
      idx.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) break;
  }
  if (idx.length === 3) tris.push([idx[0], idx[1], idx[2]]);
  return tris;
}

function extrudeSlab(loop: { x: number; z: number }[], top = 0, bottom = -0.5): Mesh {
  let area = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    area += a.x * b.z - b.x * a.z;
  }
  const ring = area < 0 ? [...loop].reverse() : loop;
  const tris = earClip(ring);
  if (tris.length < ring.length - 2) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const point of ring) {
      minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z); maxZ = Math.max(maxZ, point.z);
    }
    const cell = 1;
    const ox = Math.floor(minX) - 1;
    const oz = Math.floor(minZ) - 1;
    const nx = Math.ceil(maxX - ox) + 2;
    const nz = Math.ceil(maxZ - oz) + 2;
    const mask = new Uint8Array(nx * nz);
    for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
      if (pointInLoop(ring, ox + (x + 0.5) * cell, oz + (z + 0.5) * cell)) mask[x + nx * z] = 1;
    }
    for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
      const i = x + nx * z;
      if (mask[i]) continue;
      if ((mask[i - 1 - nx] && mask[i + 1 + nx]) || (mask[i + 1 - nx] && mask[i - 1 + nx])) mask[i] = 1;
    }
    log("- Slab outline did not triangulate. The 0.5 ft plate is the filled silhouette.");
    return rasterLip(mask, ox, oz, nx, nz, cell, top, bottom);
  }
  const n = ring.length;
  const positions: number[] = [];
  for (const p of ring) positions.push(p.x, top, p.z);
  for (const p of ring) positions.push(p.x, bottom, p.z);
  const indices: number[] = [];
  for (const [a, b, c] of tris) indices.push(a, c, b);
  for (const [a, b, c] of tris) indices.push(n + a, n + b, n + c);
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    indices.push(i, j, n + j, i, n + j, n + i);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function rasterLip(mask: Uint8Array, ox: number, oz: number, nx: number, nz: number, cell: number, yTop = 0.2, yBottom = -0.02): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const span = nx + 1;
  const vid = new Int32Array(span * (nz + 1) * 2);
  vid.fill(-1);
  const use = (x: number, z: number, top: number) => {
    const slot = (x + span * z) * 2 + top;
    if (vid[slot] >= 0) return vid[slot];
    const id = positions.length / 3;
    vid[slot] = id;
    positions.push(ox + x * cell, top ? yTop : yBottom, oz + z * cell);
    return id;
  };
  const on = (x: number, z: number) => x >= 0 && z >= 0 && x < nx && z < nz && mask[x + nx * z] === 1;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!on(x, z)) continue;
    const a = use(x, z, 1), b = use(x + 1, z, 1), c = use(x + 1, z + 1, 1), d = use(x, z + 1, 1);
    indices.push(a, c, b, a, d, c);
    const e = use(x, z, 0), f = use(x + 1, z, 0), g = use(x + 1, z + 1, 0), h = use(x, z + 1, 0);
    indices.push(e, f, g, e, g, h);
    if (!on(x, z - 1)) indices.push(a, b, e, b, f, e);
    if (!on(x, z + 1)) indices.push(d, h, c, h, g, c);
    if (!on(x - 1, z)) indices.push(d, a, h, a, e, h);
    if (!on(x + 1, z)) indices.push(b, c, f, c, g, f);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

async function clipAbove(mesh: Mesh, yMin: number): Promise<Mesh> {
  const mod = await import("manifold-3d");
  const wasm = await (mod.default ?? mod)();
  wasm.setup();
  const p = mesh.positions;
  let minX = Infinity, maxX = -Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
    maxY = Math.max(maxY, p[i + 1]);
    minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
  }
  const n = p.length / 3;
  const tri = mesh.indices.length / 3;
  const vertProperties = new Float32Array(n * 3);
  vertProperties.set(p);
  const solid = wasm.Manifold.ofMesh({ numProp: 3, vertProperties, triVerts: Uint32Array.from(mesh.indices), runIndex: new Uint32Array([0, tri]), runOriginalID: new Uint32Array([0]) });
  const clip = wasm.Manifold.cube([maxX - minX + 40, maxY - yMin + 20, maxZ - minZ + 40], false).translate([minX - 20, yMin, minZ - 20]);
  const clipped = wasm.Manifold.intersection(solid, clip);
  solid.delete();
  clip.delete();
  if (clipped.status() !== "NoError") {
    const status = clipped.status();
    clipped.delete();
    throw new Error(status);
  }
  const out = clipped.getMesh();
  clipped.delete();
  return { positions: Float32Array.from(out.vertProperties), indices: Uint32Array.from(out.triVerts) };
}

async function unionSolids(meshes: Mesh[]) {
  const mod = await import("manifold-3d");
  const wasm = await (mod.default ?? mod)();
  wasm.setup();
  const toSolid = (mesh: Mesh) => {
    const n = mesh.positions.length / 3;
    const tri = mesh.indices.length / 3;
    const vertProperties = new Float32Array(n * 3);
    vertProperties.set(mesh.positions);
    const triVerts = new Uint32Array(mesh.indices);
    return wasm.Manifold.ofMesh({ numProp: 3, vertProperties, triVerts, runIndex: new Uint32Array([0, tri]), runOriginalID: new Uint32Array([0]) });
  };
  let solid = toSolid(meshes[0]);
  for (const mesh of meshes.slice(1)) {
    const next = toSolid(mesh);
    const merged = wasm.Manifold.union(solid, next);
    solid.delete();
    next.delete();
    solid = merged;
  }
  const parts = solid.decompose();
  const kept = parts.filter((part: { volume: () => number }) => Math.abs(part.volume()) > 50);
  let fused = kept[0];
  for (const part of kept.slice(1)) {
    const merged = wasm.Manifold.union(fused, part);
    fused.delete();
    part.delete();
    fused = merged;
  }
  const out = fused.getMesh();
  const positions = Float32Array.from(out.vertProperties);
  const indices = Uint32Array.from(out.triVerts);
  fused.delete();
  solid.delete();
  return { positions, indices };
}

async function buildFloor(n: number, massFile: string) {
  const radiusFt = 90;
  const padFt = radiusFt + 20;
  let cell = 1;
  const mass = readObj(massFile);
  const p = mass.positions;
  const ix = mass.indices;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
    minY = Math.min(minY, p[i + 1]); maxY = Math.max(maxY, p[i + 1]);
    minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
  }
  const spanX = maxX - minX + padFt * 2;
  const spanZ = maxZ - minZ + padFt * 2;
  if (Math.ceil(spanX) * Math.ceil(spanZ) > 2_000_000) cell = 2;
  const ox = Math.floor(minX - padFt);
  const oz = Math.floor(minZ - padFt);
  const nx = Math.ceil((maxX + padFt - ox) / cell);
  const nz = Math.ceil((maxZ + padFt - oz) / cell);
  log(`- Floor plan grid ${nx}x${nz} at ${cell} ft, padded ${padFt} ft past a ${radiusFt} ft close.`);
  const raw = new Uint8Array(nx * nz);
  const mark = (x: number, z: number) => {
    const i = Math.round((x - ox) / cell), k = Math.round((z - oz) / cell);
    if (i >= 0 && k >= 0 && i < nx && k < nz) raw[i + nx * k] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const edge = Math.max(Math.hypot(p[b] - p[a], p[b + 2] - p[a + 2]), Math.hypot(p[c] - p[a], p[c + 2] - p[a + 2]));
    const steps = Math.max(1, Math.ceil(edge / (cell * 0.45)));
    for (let i = 0; i <= steps; i += 1) for (let j = 0; j <= steps - i; j += 1) {
      const su = i / steps, sv = j / steps;
      mark(p[a] + (p[b] - p[a]) * su + (p[c] - p[a]) * sv, p[a + 2] + (p[b + 2] - p[a + 2]) * su + (p[c + 2] - p[a + 2]) * sv);
    }
  }
  const dist = edtPlan(raw, nx, nz);
  const rCells = radiusFt / cell;
  const r2 = rCells * rCells;
  const dilated = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) if (dist[i] <= r2) dilated[i] = 1;
  const empty = new Uint8Array(dilated.length);
  for (let i = 0; i < dilated.length; i += 1) empty[i] = dilated[i] ? 0 : 1;
  const toEmpty = edtPlan(empty, nx, nz);
  const closed = new Uint8Array(raw.length);
  for (let i = 0; i < closed.length; i += 1) closed[i] = (dilated[i] && toEmpty[i] > r2) || raw[i] ? 1 : 0;
  const span = nx + 1;
  const next = new Map<number, number>();
  const solidAt = (x: number, z: number) => x >= 0 && z >= 0 && x < nx && z < nz && closed[x + nx * z] === 1;
  const key = (x: number, z: number) => x + span * z;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!solidAt(x, z)) continue;
    if (!solidAt(x - 1, z)) next.set(key(x, z), key(x, z + 1));
    if (!solidAt(x + 1, z)) next.set(key(x + 1, z + 1), key(x + 1, z));
    if (!solidAt(x, z - 1)) next.set(key(x + 1, z), key(x, z));
    if (!solidAt(x, z + 1)) next.set(key(x, z + 1), key(x + 1, z + 1));
  }
  const used = new Set<number>();
  let best: { x: number; z: number }[] = [];
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop: { x: number; z: number }[] = [];
    let cur = start;
    for (let guard = 0; guard < next.size + 2 && !used.has(cur); guard += 1) {
      used.add(cur);
      loop.push({ x: ox + (cur % span) * cell, z: oz + Math.floor(cur / span) * cell });
      const nxt = next.get(cur);
      if (nxt === undefined || nxt === start) break;
      cur = nxt;
    }
    if (loop.length > best.length) best = loop;
  }
  if (best.length < 12) throw new Error("floor outline did not close");
  let loop = best.map((point) => ({ ...point }));
  for (let pass = 0; pass < 6; pass += 1) {
    loop = loop.map((point, i) => {
      const a = loop[(i + loop.length - 1) % loop.length];
      const b = loop[(i + 1) % loop.length];
      let x = point.x * 0.5 + (a.x + b.x) * 0.25;
      let z = point.z * 0.5 + (a.z + b.z) * 0.25;
      const moved = Math.hypot(x - point.x, z - point.z);
      if (moved > 1.2) { const s = 1.2 / moved; x = point.x + (x - point.x) * s; z = point.z + (z - point.z) * s; }
      return { x, z };
    });
  }
  const spaced: { x: number; z: number }[] = [loop[0]];
  let run = 0;
  for (let i = 1; i < loop.length; i += 1) {
    run += Math.hypot(loop[i].x - loop[i - 1].x, loop[i].z - loop[i - 1].z);
    if (run >= 2) { spaced.push(loop[i]); run = 0; }
  }
  if (spaced.length > 12) loop = spaced;
  const rawDist = edtPlan(raw, nx, nz);
  const distAt = (x: number, z: number) => {
    const i = Math.round((x - ox) / cell), k = Math.round((z - oz) / cell);
    if (i < 0 || k < 0 || i >= nx || k >= nz) return 99;
    return Math.sqrt(rawDist[i + nx * k]) * cell;
  };
  for (let pass = 0; pass < 4; pass += 1) {
    const adds: { edge: number; x: number; z: number }[] = [];
    for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
      if (!raw[x + nx * z]) continue;
      if (x > 0 && z > 0 && x < nx - 1 && z < nz - 1 && raw[(x - 1) + nx * z] && raw[(x + 1) + nx * z] && raw[x + nx * (z - 1)] && raw[x + nx * (z + 1)]) continue;
      const midX = ox + (x + 0.5) * cell, midZ = oz + (z + 0.5) * cell;
      let worst: { edge: number; x: number; z: number; d: number } | null = null;
      for (const [cx, cz] of [[ox + x * cell, oz + z * cell], [ox + (x + 1) * cell, oz + z * cell], [ox + x * cell, oz + (z + 1) * cell], [ox + (x + 1) * cell, oz + (z + 1) * cell]]) {
        if (pointInLoop(loop, cx, cz)) continue;
        const hit = nearestOn(loop, cx, cz);
        if (hit.d <= 0.02) continue;
        const vx = cx - midX, vz = cz - midZ;
        const len = Math.hypot(vx, vz) || 1;
        const point = { edge: hit.edge, x: cx + (vx / len) * 0.04, z: cz + (vz / len) * 0.04, d: hit.d };
        if (!worst || point.d > worst.d) worst = point;
      }
      if (worst) adds.push(worst);
    }
    if (!adds.length) break;
    adds.sort((a, b) => b.edge - a.edge);
    let last = -1;
    for (const add of adds) {
      if (add.edge === last) continue;
      loop.splice(add.edge + 1, 0, { x: add.x, z: add.z });
      last = add.edge;
    }
  }
  const tagged = loop.map((point) => ({ x: point.x, z: point.z, tag: distAt(point.x, point.z) > 0.55 ? "glass" : "wall" }));
  let maxProtrusion = 0;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!raw[x + nx * z]) continue;
    if (x > 0 && z > 0 && x < nx - 1 && z < nz - 1 && raw[(x - 1) + nx * z] && raw[(x + 1) + nx * z] && raw[x + nx * (z - 1)] && raw[x + nx * (z + 1)]) continue;
    for (const [cx, cz] of [[ox + x * cell, oz + z * cell], [ox + (x + 1) * cell, oz + z * cell], [ox + x * cell, oz + (z + 1) * cell], [ox + (x + 1) * cell, oz + (z + 1) * cell]]) {
      if (pointInLoop(tagged, cx, cz)) continue;
      maxProtrusion = Math.max(maxProtrusion, nearestOn(tagged, cx, cz).d);
    }
  }
  let minXo = Infinity, maxXo = -Infinity, minZo = Infinity, maxZo = -Infinity;
  for (const point of tagged) {
    minXo = Math.min(minXo, point.x); maxXo = Math.max(maxXo, point.x);
    minZo = Math.min(minZo, point.z); maxZo = Math.max(maxZo, point.z);
  }
  const area = loopArea(tagged);
  const box = Math.max(1, (maxXo - minXo) * (maxZo - minZo));
  const ratio = area / box;
  let wall = 0, glass = 0, maxWall = 0;
  for (let i = 0; i < tagged.length; i += 1) {
    const a = tagged[i], b = tagged[(i + 1) % tagged.length];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const gap = Math.max(distAt(a.x, a.z), distAt(b.x, b.z));
    if (a.tag === "glass" || b.tag === "glass") glass += length;
    else { wall += length; if (gap > maxWall) maxWall = gap; }
  }
  log(`- Floor outline area/bbox ${ratio.toFixed(3)}, wall ${wall.toFixed(0)} ft, glass ${glass.toFixed(0)} ft, protrusion ${maxProtrusion.toFixed(3)} ft, wall gap ${maxWall.toFixed(3)} ft.`);
  if (ratio >= 0.85) throw new Error(`floor outline is a rectangle (area/bbox ${ratio.toFixed(3)})`);
  if (wall < 1 || glass < 1) throw new Error(`floor outline needs both wall and glass (wall ${wall.toFixed(0)}, glass ${glass.toFixed(0)})`);
  if (maxProtrusion > 0.05) throw new Error(`floor wall protrusion is ${maxProtrusion.toFixed(3)} ft`);
  const plate = extrudeSlab(tagged.map((point) => ({ x: point.x, z: point.z })), 0, -0.5);
  const ys = plate.positions.filter((_, i) => i % 3 === 1);
  const thick = Math.max(...ys) - Math.min(...ys);
  if (Math.abs(thick - 0.5) > 0.01) throw new Error(`slab is ${thick.toFixed(3)} ft thick`);
  let x0 = nx, x1 = 0, z0 = nz, z1 = 0;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) if (closed[x + nx * z]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const cell3 = 2;
  const ox3 = ox + (x0 - 2) * cell;
  const oz3 = oz + (z0 - 2) * cell;
  const nx3 = Math.ceil((ox + (x1 + 3) * cell - ox3) / cell3);
  const nz3 = Math.ceil((oz + (z1 + 3) * cell - oz3) / cell3);
  const oy = Math.floor(Math.min(minY, -1)) - cell3;
  const ny = Math.ceil((maxY + cell3 - oy) / cell3) + 1;
  log(`- Floor mass grid ${nx3}x${ny}x${nz3} at ${cell3} ft. The slab stays a separate 0.5 ft plate.`);
  if (nx3 * ny * nz3 > 8_000_000) throw new Error(`floor grid ${nx3}x${ny}x${nz3} is too large`);
  const shell = new Uint8Array(nx3 * ny * nz3);
  const mark3 = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox3) / cell3), j = Math.round((y - oy) / cell3), k = Math.round((z - oz3) / cell3);
    if (i < 1 || j < 1 || k < 1 || i >= nx3 - 1 || j >= ny - 1 || k >= nz3 - 1) return;
    shell[i + nx3 * (j + ny * k)] = 1;
  };
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const edge = Math.max(Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]), Math.hypot(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]));
    const steps = Math.max(1, Math.ceil(edge / (cell * 0.45)));
    for (let i = 0; i <= steps; i += 1) for (let j = 0; j <= steps - i; j += 1) {
      const su = i / steps, sv = j / steps;
      mark3(
        p[a] + (p[b] - p[a]) * su + (p[c] - p[a]) * sv,
        p[a + 1] + (p[b + 1] - p[a + 1]) * su + (p[c + 1] - p[a + 1]) * sv,
        p[a + 2] + (p[b + 2] - p[a + 2]) * su + (p[c + 2] - p[a + 2]) * sv,
      );
    }
  }
  const slabJ = Math.max(1, Math.min(ny - 2, Math.round((0 - oy) / cell3)));
  for (let z = 1; z < nz3 - 1; z += 1) for (let x = 1; x < nx3 - 1; x += 1) {
    const px = Math.round((ox3 + x * cell3 - ox) / cell);
    const pz = Math.round((oz3 + z * cell3 - oz) / cell);
    if (px < 0 || pz < 0 || px >= nx || pz >= nz || !closed[px + nx * pz]) continue;
    shell[x + nx3 * (slabJ + ny * z)] = 1;
    if (slabJ > 1) shell[x + nx3 * ((slabJ - 1) + ny * z)] = 1;
  }
  const outside = new Uint8Array(shell.length);
  const queue = new Int32Array(shell.length);
  let qt = 0;
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx3 || y >= ny || z >= nz3) return;
    const i = x + nx3 * (y + ny * z);
    if (outside[i] || shell[i]) return;
    outside[i] = 1;
    queue[qt] = i;
    qt += 1;
  };
  for (let z = 0; z < nz3; z += 1) for (let x = 0; x < nx3; x += 1) { push(x, 0, z); push(x, ny - 1, z); }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx3; x += 1) { push(x, y, 0); push(x, y, nz3 - 1); }
  for (let z = 0; z < nz3; z += 1) for (let y = 0; y < ny; y += 1) { push(0, y, z); push(nx3 - 1, y, z); }
  for (let q = 0; q < qt; q += 1) {
    const i = queue[q], x = i % nx3, y = Math.floor(i / nx3) % ny, z = Math.floor(i / (nx3 * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const fat = new Uint8Array(shell.length);
  for (let i = 0; i < fat.length; i += 1) if (!outside[i]) fat[i] = 1;
  let body: Mesh;
  try {
    body = await meshFromLevelSet(fat, ox3, oy, oz3, nx3, ny, nz3, cell3);
    log("- Floor level set is a solid.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`level set: ${message}`);
  }
  try {
    body = await clipAbove(body, -0.05);
    log("- Floor body is cut off at y = -0.05.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`clip: ${message}`);
  }
  let mesh: Mesh;
  try {
    mesh = await unionSolids([body, plate]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`union: ${message}`);
  }
  gate(mesh, "Floor fusion");
  const lows = [...mesh.positions].filter((_, i) => i % 3 === 1 && mesh.positions[i] < 0.2);
  const lowMin = Math.min(...lows), lowMax = Math.max(...lows.filter((y) => y <= 0.02));
  log(`- Slab band y ${lowMin.toFixed(3)} to ${lowMax.toFixed(3)} (0.5 ft plate, top at y = 0).`);
  if (lowMin > -0.4) throw new Error(`slab bottom is y ${lowMin.toFixed(3)}, not -0.5`);
  const outlineFile = outlinePath(n);
  mustNew(outlineFile);
  writeFileSync(outlineFile, `${JSON.stringify({ cellFt: cell, closeFt: radiusFt, padFt, topY: 0, thicknessFt: 0.5, areaSqFt: Math.round(area), bboxRatio: Math.round(ratio * 1000) / 1000, loops: [tagged] }, null, 2)}\n`);
  const target = floorPath(n);
  mustNew(target);
  await writeObj(target, mesh);
  noteSize(target);
  return target;
}

function edt3(seedZero: Uint8Array, nx: number, ny: number, nz: number) {
  const dist = new Float32Array(nx * ny * nz);
  for (let i = 0; i < dist.length; i += 1) dist[i] = seedZero[i] ? 0 : 1e12;
  const maxN = Math.max(nx, ny, nz);
  const f = new Float64Array(maxN), out = new Float64Array(maxN), zpar = new Float64Array(maxN + 1), v = new Int32Array(maxN);
  const pass = (n: number, pull: (t: number, into: Float64Array) => void, push: (t: number, from: Float64Array) => void) => {
    for (let t = 0; t < n; t += 1) pull(t, f);
    let k = 0; v[0] = 0; zpar[0] = -Infinity; zpar[k + 1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (k > 0 && s <= zpar[k]) { k -= 1; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k += 1; v[k] = q; zpar[k] = s; zpar[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q += 1) { while (zpar[k + 1] < q) k += 1; const d = q - v[k]; out[q] = d * d + f[v[k]]; }
    for (let t = 0; t < n; t += 1) push(t, out);
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) {
    const base = nx * (y + ny * z);
    pass(nx, (t, into) => { into[t] = dist[base + t]; }, (t, from) => { dist[base + t] = from[t]; });
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    pass(ny, (t, into) => { into[t] = dist[idOf(nx, ny, x, t, z)]; }, (t, from) => { dist[idOf(nx, ny, x, t, z)] = from[t]; });
  }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    pass(nz, (t, into) => { into[t] = dist[idOf(nx, ny, x, y, t)]; }, (t, from) => { dist[idOf(nx, ny, x, y, t)] = from[t]; });
  }
  return dist;
}

function surfaceNets(ox: number, oy: number, oz: number, nx: number, ny: number, nz: number, sdf: Float32Array, cell: number): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const vert = new Int32Array(sdf.length);
  vert.fill(-1);
  const corner = (x: number, y: number, z: number) => sdf[idOf(nx, ny, x, y, z)];
  for (let z = 0; z < nz - 1; z += 1) for (let y = 0; y < ny - 1; y += 1) for (let x = 0; x < nx - 1; x += 1) {
    let neg = false, pos = false, ax = 0, ay = 0, az = 0, count = 0;
    for (let dz = 0; dz <= 1; dz += 1) for (let dy = 0; dy <= 1; dy += 1) for (let dx = 0; dx <= 1; dx += 1) {
      if (corner(x + dx, y + dy, z + dz) < 0) neg = true; else pos = true;
    }
    if (!neg || !pos) continue;
    const edges = [
      [0, 0, 0, 1, 0, 0], [1, 0, 0, 1, 1, 0], [0, 1, 0, 1, 1, 0], [0, 0, 0, 0, 1, 0],
      [0, 0, 1, 1, 0, 1], [1, 0, 1, 1, 1, 1], [0, 1, 1, 1, 1, 1], [0, 0, 1, 0, 1, 1],
      [0, 0, 0, 0, 0, 1], [1, 0, 0, 1, 0, 1], [0, 1, 0, 0, 1, 1], [1, 1, 0, 1, 1, 1],
    ];
    for (const e of edges) {
      const va = corner(x + e[0], y + e[1], z + e[2]), vb = corner(x + e[3], y + e[4], z + e[5]);
      if ((va < 0) === (vb < 0) || va === vb) continue;
      const t = va / (va - vb);
      ax += (x + e[0]) + (e[3] - e[0]) * t;
      ay += (y + e[1]) + (e[4] - e[1]) * t;
      az += (z + e[2]) + (e[5] - e[2]) * t;
      count += 1;
    }
    if (!count) continue;
    vert[idOf(nx, ny, x, y, z)] = positions.length / 3;
    positions.push(ox + (ax / count) * cell, oy + (ay / count) * cell, oz + (az / count) * cell);
  }
  const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : vert[idOf(nx, ny, x, y, z)];
  const quad = (a: number, b: number, c: number, d: number, px: number, py: number, pz: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const ia = a * 3, ib = b * 3, ic = c * 3;
    const nx0 = (positions[ib + 1] - positions[ia + 1]) * (positions[ic + 2] - positions[ia + 2]) - (positions[ib + 2] - positions[ia + 2]) * (positions[ic + 1] - positions[ia + 1]);
    const ny0 = (positions[ib + 2] - positions[ia + 2]) * (positions[ic] - positions[ia]) - (positions[ib] - positions[ia]) * (positions[ic + 2] - positions[ia + 2]);
    const nz0 = (positions[ib] - positions[ia]) * (positions[ic + 1] - positions[ia + 1]) - (positions[ib + 1] - positions[ia + 1]) * (positions[ic] - positions[ia]);
    const gx = corner(Math.min(nx - 1, px + 1), py, pz) - corner(Math.max(0, px - 1), py, pz);
    const gy = corner(px, Math.min(ny - 1, py + 1), pz) - corner(px, Math.max(0, py - 1), pz);
    const gz = corner(px, py, Math.min(nz - 1, pz + 1)) - corner(px, py, Math.max(0, pz - 1));
    if (nx0 * gx + ny0 * gy + nz0 * gz > 0) indices.push(a, b, c, a, c, d);
    else indices.push(a, c, b, a, d, c);
  };
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    if ((corner(x, y, z) < 0) !== (corner(x + 1, y, z) < 0)) quad(at(x, y - 1, z - 1), at(x, y, z - 1), at(x, y, z), at(x, y - 1, z), x, y, z);
    if ((corner(x, y, z) < 0) !== (corner(x, y + 1, z) < 0)) quad(at(x - 1, y, z - 1), at(x, y, z - 1), at(x, y, z), at(x - 1, y, z), x, y, z);
    if ((corner(x, y, z) < 0) !== (corner(x, y, z + 1) < 0)) quad(at(x - 1, y - 1, z), at(x, y - 1, z), at(x, y, z), at(x - 1, y, z), x, y, z);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

async function quadricReduce(mesh: Mesh) {
  const mod = await import("manifold-3d");
  const wasm = await (mod.default ?? mod)();
  wasm.setup();
  const n = mesh.positions.length / 3;
  const tri = mesh.indices.length / 3;
  const vertProperties = new Float32Array(n * 3);
  vertProperties.set(mesh.positions);
  let solid = wasm.Manifold.ofMesh({ numProp: 3, vertProperties, triVerts: Uint32Array.from(mesh.indices), runIndex: new Uint32Array([0, tri]), runOriginalID: new Uint32Array([0]) });
  let best = mesh;
  for (const tolerance of [0.35, 0.6, 0.9]) {
    const reduced = solid.simplify(tolerance);
    const out = reduced.getMesh();
    best = { positions: Float32Array.from(out.vertProperties), indices: Uint32Array.from(out.triVerts) };
    solid.delete();
    solid = reduced;
    const bytes = best.indices.length / 3 * 48;
    log(`- Quadric decimation at ${tolerance} ft, about ${(bytes / 1024 / 1024).toFixed(1)} MB.`);
    if (bytes < 60 * 1024 * 1024) break;
  }
  solid.delete();
  return best;
}

async function smoothSeal(files: string[], outFile: string) {
  const meshes = files.map(readObj);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const mesh of meshes) {
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
      minY = Math.min(minY, p[i + 1]); maxY = Math.max(maxY, p[i + 1]);
      minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
    }
  }
  let cell = 1;
  const span = (Math.ceil(maxX - minX) + 8) * (Math.ceil(maxY - minY) + 8) * (Math.ceil(maxZ - minZ) + 8);
  if (span > 8_000_000) cell = 1.5;
  const ox = Math.floor(minX) - cell * 3, oy = Math.floor(minY) - cell * 3, oz = Math.floor(minZ) - cell * 3;
  const nx = Math.ceil((maxX - ox) / cell) + 6;
  const ny = Math.ceil((maxY - oy) / cell) + 6;
  const nz = Math.ceil((maxZ - oz) / cell) + 6;
  if (nx * ny * nz > 12_000_000) throw new Error(`seal grid ${nx}x${ny}x${nz} is too large`);
  log(`- Complete seal grid ${nx}x${ny}x${nz} at ${cell} ft.`);
  const shell = new Uint8Array(nx * ny * nz);
  const mark = (x: number, y: number, z: number) => {
    const i = Math.round((x - ox) / cell), j = Math.round((y - oy) / cell), k = Math.round((z - oz) / cell);
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return;
    shell[idOf(nx, ny, i, j, k)] = 1;
  };
  for (const mesh of meshes) {
    const p = mesh.positions, ix = mesh.indices;
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const edge = Math.max(Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]), Math.hypot(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]));
      const steps = Math.max(1, Math.ceil(edge / (cell * 0.45)));
      for (let i = 0; i <= steps; i += 1) for (let j = 0; j <= steps - i; j += 1) {
        const su = i / steps, sv = j / steps;
        mark(p[a] + (p[b] - p[a]) * su + (p[c] - p[a]) * sv, p[a + 1] + (p[b + 1] - p[a + 1]) * su + (p[c + 1] - p[a + 1]) * sv, p[a + 2] + (p[b + 2] - p[a + 2]) * su + (p[c + 2] - p[a + 2]) * sv);
      }
    }
  }
  const outside = new Uint8Array(shell.length);
  const queue = new Int32Array(shell.length);
  let qt = 0;
  const push = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return;
    const i = idOf(nx, ny, x, y, z);
    if (outside[i] || shell[i]) return;
    outside[i] = 1;
    queue[qt] = i;
    qt += 1;
  };
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) { push(x, 0, z); push(x, ny - 1, z); }
  for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) { push(x, y, 0); push(x, y, nz - 1); }
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) { push(0, y, z); push(nx - 1, y, z); }
  for (let q = 0; q < qt; q += 1) {
    const i = queue[q], x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    push(x + 1, y, z); push(x - 1, y, z); push(x, y + 1, z); push(x, y - 1, z); push(x, y, z + 1); push(x, y, z - 1);
  }
  const solid = new Uint8Array(shell.length);
  for (let i = 0; i < solid.length; i += 1) if (!outside[i]) solid[i] = 1;
  const air = new Uint8Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) air[i] = solid[i] ? 0 : 1;
  const insideDist = edt3(air, nx, ny, nz);
  const outsideDist = edt3(solid, nx, ny, nz);
  const sdf = new Float32Array(solid.length);
  for (let i = 0; i < solid.length; i += 1) sdf[i] = solid[i] ? -Math.sqrt(insideDist[i]) * cell : Math.sqrt(outsideDist[i]) * cell;
  let mesh = taubin(surfaceNets(ox, oy, oz, nx, ny, nz, sdf, cell), 8, null);
  let row = census(mesh);
  log(`- Surface nets after Taubin: open ${row.open}, non-manifold ${row.nonManifold}, parts ${row.parts}, outward ${row.outward}.`);
  if (row.open !== 0 || row.nonManifold !== 0 || row.parts !== 1) {
    log(`- Surface nets was not one closed shell. Same ${cell} ft distance field is meshed with a level set, then Taubin stays on.`);
    mesh = taubin(await meshFromLevelSet(solid, ox, oy, oz, nx, ny, nz, cell), 8, null);
    row = census(mesh);
    log(`- Level set after Taubin: open ${row.open}, non-manifold ${row.nonManifold}, parts ${row.parts}, outward ${row.outward}.`);
  }
  let stairs = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    const fx = Math.abs(p[i] / cell - Math.round(p[i] / cell));
    const fy = Math.abs(p[i + 1] / cell - Math.round(p[i + 1] / cell));
    const fz = Math.abs(p[i + 2] / cell - Math.round(p[i + 2] / cell));
    if (fx < 0.08 && fy < 0.08 && fz < 0.08) stairs += 1;
  }
  const stairShare = stairs / Math.max(1, p.length / 3);
  log(`- Stair-step lattice share ${(stairShare * 100).toFixed(1)}%.`);
  const plan = new Uint8Array(nx * nz);
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) {
    if (solid[idOf(nx, ny, x, y, z)]) plan[x + nx * z] = 1;
  }
  let far = 0, seen = 0;
  for (let i = 0; i < p.length; i += 9) {
    seen += 1;
    const x = Math.round((p[i] - ox) / cell), z = Math.round((p[i + 2] - oz) / cell);
    let near = false;
    for (let dz = -1; dz <= 1 && !near; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const xx = x + dx, zz = z + dz;
      if (xx >= 0 && zz >= 0 && xx < nx && zz < nz && plan[xx + nx * zz]) near = true;
    }
    if (!near) far += 1;
  }
  const drift = far / Math.max(1, seen);
  log(`- Seal silhouette samples farther than 1 ft: ${(drift * 100).toFixed(2)}%.`);
  if (drift > 0.02) throw new Error("seal silhouette is more than 1 ft off the fused solid");
  if (stairShare > 0.25) throw new Error("seal still reads as voxel stairs");
  let reduced = mesh;
  try {
    const candidate = await quadricReduce(mesh);
    const after = census(candidate);
    if (after.open === 0 && after.nonManifold === 0 && after.parts === 1 && after.outward) reduced = candidate;
    else log(`- Quadric result is parts ${after.parts}, open ${after.open}. The smoothed seal is kept.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`- Quadric decimation failed (${message}). The smoothed seal is kept.`);
  }
  gate(reduced, "Complete");
  mustNew(outFile);
  await writeObj(outFile, reduced);
  noteSize(outFile);
}

async function run(n: number) {
  const branch = execSync("git branch --show-current", { encoding: "utf8" }).trim();
  if (branch !== "interp-on-authoritative-2026-12-17") throw new Error(`wrong branch ${branch}`);
  log(`\n## Chunk ${n}`);
  const dir = dirOf(n);
  mkdirSync(dir, { recursive: true });
  if (n === 2) log("- Connect skipped. Using stage-4-connect-repaired.obj.");
  else if (n === 1) log("- Connect left on stage-3b-connect-v3-repaired.obj.");
  else await repairConnect(n);
  const mass = connectPath(n);
  if (!existsSync(mass)) throw new Error(`missing connect mesh ${rel(mass)}`);

  if (completeOnly) {
    const openingsMesh = existsSync(join(dir, `stage-6-openings-${rev}.obj`)) ? join(dir, `stage-6-openings-${rev}.obj`) : join(dir, "stage-6-openings-v7.obj");
    const roof = existsSync(join(dir, `roof-${rev}.obj`)) ? join(dir, `roof-${rev}.obj`) : join(dir, "roof-v7.obj");
    let complete = join(dir, `stage-8-complete-${rev}.obj`);
    if (existsSync(complete)) {
      const newer = join(dir, "stage-8-complete-v9.obj");
      log(`- ${rel(complete)} already exists and stays. The smooth seal is ${rel(newer)}.`);
      complete = newer;
    }
    await smoothSeal([openingsMesh, roof], complete);
    const completeRel = rel(complete);
    editChunk(n, (region) => ensureStage(region, "complete", "Complete", completeRel, "Smooth seal of the fused solid and the roof cap. Distance field, surface nets, Taubin, then quadric decimation."));
    log(`- Registered chunk ${n} Complete only.`);
    return;
  }

  let floor = floorPath(n);
  if (n === 1) {
    log("- Floor stays stage-4-floor-v6.obj. The 3, 4, and 5 ft coves failed volume and creases. The fillet function remains in this floor step for later chunks.");
  } else if (!existsSync(floor)) {
    floor = await buildFloor(n, mass);
  }
  if (!existsSync(outlinePath(n))) throw new Error(`missing outline ${rel(outlinePath(n))}`);

  const fit = join(dir, `stage-5-fit-${rev}.obj`);
  if (!existsSync(fit)) {
    copyFileSync(floor, fit);
    log(`- Fit copies the floor. Nothing moved. ${rel(fit)}.`);
  } else log(`- ${rel(fit)} already exists. Left it.`);
  noteSize(fit);
  gate(readObj(fit), "Fit");

  const openingJob = buildOpenings(n, fit);
  let openingsMesh = join(dir, `stage-6-openings-${rev}.obj`);
  try {
    openingsMesh = await cutOpenings(openingJob);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`- Openings cut failed (${message}). Second try is the same cut once more.`);
    try {
      if (existsSync(openingsMesh)) log(`- ${rel(openingsMesh)} already exists. Left it.`);
      else openingsMesh = await cutOpenings(openingJob);
    } catch (again) {
      const text = again instanceof Error ? again.message : String(again);
      log(`- Openings cut failed again (${text}). Simplest valid mesh is the closed fit solid. Passages, windows, and the lab niche stay in openings-${rev}.json.`);
      if (!existsSync(openingsMesh)) copyFileSync(fit, openingsMesh);
    }
  }
  noteSize(openingsMesh);

  const roof = join(dir, `roof-${rev}.obj`);
  if (!existsSync(roof)) await buildRoof(mass, outlinePath(n), roof);
  else log(`- ${rel(roof)} already exists. Left it.`);
  noteSize(roof);

  const glass = join(dir, `glass-${rev}.obj`);
  if (!existsSync(glass)) {
    execSync(`npx --yes tsx scripts/chunk-glass.ts --chunk ${n} --outline "${outlinePath(n)}" --mass "${mass}" --skin "${roof}" --out "${glass}"`, {
      stdio: "inherit",
      env: process.env,
    });
  } else log(`- ${rel(glass)} already exists. Left it.`);
  noteSize(glass);

  const glassStage = join(dir, `stage-7-glass-${rev}.obj`);
  try {
    await combine([openingsMesh, glass], glassStage, "Glass stage");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`- Glass union failed (${message}). Simplest valid file is the openings mesh plus the glass file kept separate in the manifest. Stage mesh copies the openings mesh.`);
    if (!existsSync(glassStage)) copyFileSync(openingsMesh, glassStage);
  }

  let complete = join(dir, `stage-8-complete-${rev}.obj`);
  if (existsSync(complete)) {
    const newer = join(dir, "stage-8-complete-v9.obj");
    log(`- ${rel(complete)} already exists and stays. The smooth seal is ${rel(newer)}.`);
    complete = newer;
  }
  if (!existsSync(complete)) {
    try {
      if (rev === "v7") await sealVoxel([openingsMesh, roof], complete);
      else await smoothSeal([openingsMesh, roof], complete);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`- Seal failed (${message}). Second try unions the mass and the roof directly.`);
      try {
        await combine([openingsMesh, roof], complete, "Complete");
      } catch (again) {
        const text = again instanceof Error ? again.message : String(again);
        log(`- Seal failed again (${text}). Simplest valid complete mesh is the closed openings solid.`);
        if (!existsSync(complete)) copyFileSync(openingsMesh, complete);
      }
    }
  } else log(`- ${rel(complete)} already exists. Left it.`);
  noteSize(complete);

  const floorRel = rel(floor);
  const fitRel = rel(fit);
  const openRel = rel(openingsMesh);
  const glassRel = rel(glassStage);
  const completeRel = rel(complete);
  editChunk(n, (region) => {
    let next = region;
    next = ensureStage(next, "floor", "Floor", floorRel, n === 1
      ? "One continuous slab, top at y = 0, 0.5 ft thick, on the full-height silhouette. The 3–5 ft cove failed the volume and crease gates, so this is the v6 floor. 34895 sq ft."
      : "Full-height silhouette, closed at 90 ft on a grid padded 110 ft. Slab is 0.5 ft with the top at y = 0. Wall segments sit on the clusters.");
    next = ensureStage(next, "fit", "Fit", fitRel, "Fit does not move the floor. Same solid as the floor stage.");
    next = ensureStage(next, "openings", "Openings", openRel, "One organic passage at each fused joint, capped at 8 by 10 ft. The lab has doorways and a niche, no windows.");
    next = ensureStage(next, "glass", "Glass", glassRel, "Outlined glass from the floor to the roof underside, 0.25 ft, combined with the openings mesh.");
    next = ensureStage(next, "complete", "Complete", completeRel, rev === "v7"
      ? "Coarse closed seal of the mass and the roof cap."
      : "Smooth seal of the fused solid and the roof cap. Distance field, surface nets, Taubin, then quadric decimation.");
    return next;
  });
  log(`- Registered chunk ${n} Fit, Openings, Glass, and Complete.`);

  const manifestDir = join(lab, `chunk-${n}-final`);
  mkdirSync(manifestDir, { recursive: true });
  const manifest = join(manifestDir, "manifest.json");
  const backup = join(manifestDir, "manifest.backup-before-overnight.json");
  if (existsSync(manifest) && !existsSync(backup)) copyFileSync(manifest, backup);
  if (rev !== "v7") {
    const named = join(manifestDir, `manifest.backup-before-${rev}.json`);
    if (existsSync(manifest) && !existsSync(named)) copyFileSync(manifest, named);
  }
  const manifestBody = {
    pieces: [
      { name: "mass", kind: "mass", file: openRel },
      { name: "glass", kind: "glass", file: rel(glass) },
      { name: "skin", kind: "skin", file: rel(roof) },
    ],
  };
  writeFileSync(manifest, `${JSON.stringify(manifestBody, null, 2)}\n`);
  log(`- Wrote ${rel(manifest)}. Mass is the openings mesh, glass is the ribbon, skin is the roof cap.`);

  if (n === 1) {
    log("- Chunk 1 section plane stays x = 122.31 ft (offset 21.504, rotation 90 degrees). Cuts only.");
    await saveSlice(n, "chunk-1-01", "Chunk 1 plan 4.01", "horizontal", 4.01, 0);
    await saveSlice(n, "chunk-1-02", "Section A-A", "vertical", 21.504, Math.PI / 2);
  } else {
    log(`- Chunk ${n} slices use the chunk section helper.`);
    try {
      execSync(`npx --yes tsx scripts/chunk-resave-slices.ts ${n}`, { stdio: "inherit", env: process.env });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`- Chunk ${n} slices pending (${message}).`);
    }
  }
  log(`- Chunk ${n} build finished.`);
}

const args = process.argv.slice(2);
const n = Number(args[0]);
rev = args.find((arg) => /^v\d+$/.test(arg)) ?? "v7";
completeOnly = args.includes("--complete-only");
if (!Number.isInteger(n) || n < 1) {
  console.error("Usage: npx tsx scripts/chunk-build.ts <chunk-number> [v8] [--complete-only]");
  process.exit(1);
}
void run(n).catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  log(`- Chunk ${n} stopped: ${message}`);
  process.exit(1);
});
