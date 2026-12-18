/**
 * Chunk 2 through Connect.
 * Clusters: posed A07 meshes, outward winding, same method as chunk 1 stage-2-clusters-outward.
 * Smooth: each cluster alone, no skirt and no fusing. Close 1.5 ft, open 0.75 ft, then C5 polish.
 * Connect: smooth-union of pairs whose gap is at most 0.5 ft, blend 2.5 ft at the contact only.
 * Does not read or write any chunk-1 path except the shared chunks.json record for chunk 2.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPosedCluster } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { writeObj } from "../lib/interpretation/lab/walls-test-2/field";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";
import { chunk2Boundary, ensureChunkBackup, updateChunk2 } from "./chunk-2-v4-register";
import {
  approach,
  armColumns,
  anchorScale,
  blurGaussian,
  bounds,
  boxGap,
  buildAccel,
  chooseIso,
  clampToLimit,
  closestPoint,
  componentsOf,
  contactSize,
  edt,
  edgeCensus,
  falloff,
  flip,
  gridForBox,
  gridForMesh,
  keepLargest,
  mergeMeshes,
  meshVolume,
  morphCloseOpen,
  negativeCount,
  orientOutward,
  pinBottom,
  rasterShell,
  sdfFromSolid,
  sampleSdf,
  sealSolid,
  signedVolume,
  smoothMin,
  surfaceNets,
  taubinPasses,
  unionBox,
  weld,
  windOutward,
  type ContactPoint,
  type GridSpec,
  type Mesh,
} from "./chunk-2-v4-field";

const CELL = 0.25;
const PAD = 12;
const CLOSE_FT = 1.5;
const OPEN_FT = 0.75;
const SIGMA_FT = 2.75;
const ARM_SIGMA_FT = 0.9;
const LIMIT_BODY = 0.8;
const LIMIT_ARM = 0.4;
const TOUCH_FT = 0.5;
const BLEND_FT = 2.5;
const GATE_FT = 3;
const METHOD = "chunk-2-v4-close-1.5-open-0.75-c5-arms";

const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-2-v4");
const partDir = join(outDir, "smooth-parts");
const only = process.env.ONLY ?? "";

type DefinitionCluster = {
  id: string;
  zoneId: string;
  roomId: string;
  room: string;
};

type Definition = {
  id: string;
  name: string;
  rooms: string[];
  clusters: DefinitionCluster[];
};

type Joint = {
  pair: [string, string];
  centre: { x: number; y: number; z: number };
  widthFt: number;
  heightFt: number;
  gapFt: number;
  contacts: ContactPoint[];
};

function seconds(since: number) {
  return Math.round((Date.now() - since) / 100) / 10;
}

function round(value: number, digits = 2) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function loadDefinition() {
  const definition = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "lab", "chunk-2-definition.json"), "utf8")) as Definition;
  if (definition.id !== "chunk-2") throw new Error("chunk-2-definition.json is not chunk 2");
  return definition;
}

function zonesFor(ids: string[]) {
  const zoning = JSON.parse(readFileSync(join(process.cwd(), "data", "skill5", "designer-zoning.json"), "utf8")) as {
    regions: { id: string; points: { x: number; z: number }[]; baseFt?: number; heightFt?: number }[];
  };
  const want = new Set(ids);
  const found = new Map<string, { id: string; points: { x: number; z: number }[]; baseFt?: number; heightFt?: number }>();
  for (const region of zoning.regions) {
    if (!want.has(region.id) || found.has(region.id) || !Array.isArray(region.points)) continue;
    found.set(region.id, {
      id: region.id,
      points: region.points.map((point) => ({ x: point.x, z: point.z })),
      ...(typeof region.baseFt === "number" ? { baseFt: region.baseFt } : {}),
      ...(typeof region.heightFt === "number" ? { heightFt: region.heightFt } : {}),
    });
  }
  return ids.flatMap((id) => {
    const zone = found.get(id);
    return zone && zone.points.length >= 3 ? [zone] : [];
  });
}

function stage(id: string, label: string, mesh: string | null, caption: string, boundary: unknown, part: string, count: number, closed: "yes" | "no" | "") {
  return {
    id,
    label,
    skin: "ghost",
    mesh,
    caption,
    dependsOnBoundary: false,
    boundary,
    metrics: {
      partOfBuilding: part,
      clusters: String(count),
      levels: "",
      floorArea: "",
      entrances: "",
      narrowestRoute: "",
      resemblance: "",
      closedSolid: closed,
      skinContact: "",
    },
  };
}

function recordFor(definition: Definition, boundary: unknown, meshes: { clusters: string | null; smooth: string | null; connect: string | null }, closed: { clusters: "yes" | "no" | ""; smooth: "yes" | "no" | ""; connect: "yes" | "no" | "" }) {
  const clusterIds = definition.clusters.map((cluster) => cluster.id);
  const zoneIds: string[] = [];
  for (const cluster of definition.clusters) if (!zoneIds.includes(cluster.zoneId)) zoneIds.push(cluster.zoneId);
  const roomClusters = definition.rooms.map((room) => {
    const rows = definition.clusters.filter((cluster) => cluster.room === room);
    return {
      room,
      roomId: rows[0]?.roomId ?? "",
      zoneIds: [...new Set(rows.map((cluster) => cluster.zoneId))],
      clusterIds: rows.map((cluster) => cluster.id),
    };
  });
  const part = definition.name;
  return {
    id: "chunk-2",
    label: part,
    rooms: definition.rooms,
    zoneIds,
    clusterIds,
    zones: zonesFor(zoneIds),
    stages: [
      stage("clusters", "Clusters", meshes.clusters, "Posed A07 clusters from chunk-2-definition.json, wound outward by the same component method as chunk 1 stage-2-clusters-outward.", boundary, part, clusterIds.length, closed.clusters),
      stage("smooth", "Smooth", meshes.smooth, "Each cluster on its own: close 1.5 ft, open 0.75 ft, then the C5 polish. No skirt and no fusing.", boundary, part, clusterIds.length, closed.smooth),
      stage("connect", "Connect", meshes.connect, "Pairs with a gap of at most 0.5 ft are fused by a smooth-union of radius 2.5 ft at the contact. Clusters that touch nothing stay as smoothed.", boundary, part, clusterIds.length, closed.connect),
    ],
    roomClusters,
    notes: "Registered from data/interpretation/lab/chunk-2-definition.json. Smooth does not fuse clusters. Connect writes connect-joints.json.",
  };
}

function publish(definition: Definition, meshes: { clusters: string | null; smooth: string | null; connect: string | null }, closed: { clusters: "yes" | "no" | ""; smooth: "yes" | "no" | ""; connect: "yes" | "no" | "" }) {
  const boundary = chunk2Boundary();
  updateChunk2(() => recordFor(definition, boundary, meshes, closed));
}

async function smoothCluster(id: string, source: Mesh) {
  const started = Date.now();
  const sourceVolume = meshVolume(source);
  const spec = gridForMesh(source, CELL, PAD);
  const cells = spec.nx * spec.ny * spec.nz;
  if (cells > 42_000_000) throw new Error(`${id} grid ${spec.nx}x${spec.ny}x${spec.nz} is too large`);
  console.log(`${id} grid ${spec.nx}x${spec.ny}x${spec.nz} (${(cells / 1e6).toFixed(1)}M)`);
  let mark = Date.now();
  const shell = rasterShell(source, spec);
  const sealed = sealSolid(shell, spec);
  console.log(`  seal interior ${sealed.interior} ${seconds(mark)}s`);
  mark = Date.now();
  const morphed = morphCloseOpen(sealed.solid, spec, CLOSE_FT, OPEN_FT);
  console.log(`  morph voxels ${morphed.closed}->${morphed.opened} collapsed ${morphed.collapsed} ${seconds(mark)}s`);
  mark = Date.now();
  const sharp = sdfFromSolid(morphed.solid, spec);
  const targetCount = negativeCount(sharp);
  let base = orientOutward(weld(surfaceNets(spec, sharp, 0)));
  const baseParts = keepLargest(base);
  base = orientOutward(baseParts.mesh);
  const target = meshVolume(base);
  console.log(`  close/open volume ${Math.round(target)} parts ${baseParts.kept}/${baseParts.components} ${seconds(mark)}s`);
  mark = Date.now();
  const arms = armColumns(morphed.solid, spec);
  let blurred = blurGaussian(sharp, spec, SIGMA_FT);
  if (arms.arms > 0) {
    const mild = blurGaussian(sharp, spec, ARM_SIGMA_FT);
    const { nx, ny } = spec;
    const mixed = new Float32Array(blurred.length);
    for (let i = 0; i < blurred.length; i += 1) {
      const x = i % nx;
      const z = Math.floor(i / (nx * ny));
      const reach = arms.reach[x + nx * z];
      if (reach <= 0) mixed[i] = mild[i];
      else if (reach < 8) mixed[i] = mild[i] * (1 - reach / 8) + blurred[i] * (reach / 8);
      else mixed[i] = blurred[i];
    }
    blurred = mixed;
  }
  console.log(`  blur arms ${arms.arms} ${seconds(mark)}s`);
  const limitAt = (x: number, z: number) => {
    if (!arms.arms) return LIMIT_BODY;
    const ix = Math.round((x - spec.ox) / CELL);
    const iz = Math.round((z - spec.oz) / CELL);
    if (ix < 0 || iz < 0 || ix >= spec.nx || iz >= spec.nz) return LIMIT_BODY;
    const column = arms.reach[ix + spec.nx * iz];
    if (column <= 0) return LIMIT_ARM;
    if (column < 8) return LIMIT_ARM + (LIMIT_BODY - LIMIT_ARM) * (column / 8);
    return LIMIT_BODY;
  };
  let iso = chooseIso(blurred, targetCount);
  mark = Date.now();
  let mesh = orientOutward(keepLargest(orientOutward(weld(surfaceNets(spec, blurred, iso)))).mesh);
  let volume = meshVolume(mesh);
  let gap = target > 0 ? Math.abs(volume - target) / target : 0;
  if (gap > 0.03) {
    iso -= ((volume - target) / target) * 0.45;
    mesh = orientOutward(keepLargest(orientOutward(weld(surfaceNets(spec, blurred, iso)))).mesh);
    volume = meshVolume(mesh);
    gap = target > 0 ? Math.abs(volume - target) / target : 0;
  }
  console.log(`  nets iso ${iso.toFixed(3)} volume ${Math.round(volume)} gap ${(gap * 100).toFixed(1)}% ${seconds(mark)}s`);
  mesh = taubinPasses(mesh, 24, pinBottom(mesh));
  if (signedVolume(mesh) < 0) mesh = flip(mesh);
  const moved = clampToLimit(mesh, spec, sharp, limitAt);
  anchorScale(mesh, target);
  clampToLimit(mesh, spec, sharp, limitAt);
  const box = bounds(mesh);
  const baseBox = bounds(base);
  const floorLimit = baseBox.minY - 0.4;
  const ceilLimit = baseBox.minY + 0.4;
  const dy = box.minY < floorLimit ? floorLimit - box.minY : box.minY > ceilLimit ? ceilLimit - box.minY : 0;
  if (dy !== 0 && Math.abs(dy) <= 0.5) {
    const positions = mesh.positions;
    for (let i = 1; i < positions.length; i += 3) positions[i] += dy;
  }
  if (signedVolume(mesh) < 0) mesh = flip(mesh);
  anchorScale(mesh, target);
  const census = edgeCensus(mesh);
  const kept = keepLargest(mesh);
  mesh = orientOutward(kept.mesh);
  volume = meshVolume(mesh);
  gap = target > 0 ? Math.abs(volume - target) / target : 0;
  const report = {
    id,
    method: METHOD,
    sourceVolume: Math.round(sourceVolume),
    closeOpenVolume: Math.round(target),
    volume: Math.round(meshVolume(mesh)),
    volumeGap: round(gap, 3),
    collapsedOpen: morphed.collapsed,
    arms: arms.arms,
    clamped: moved,
    components: kept.kept,
    openEdges: edgeCensus(mesh).open,
    nonManifold: census.nonManifold,
    outward: signedVolume(mesh) > 0,
    seconds: seconds(started),
  };
  console.log(`${id} vol ${report.sourceVolume}->${report.volume} gap ${report.volumeGap} open ${report.openEdges} parts ${report.components} out ${report.outward} ${report.seconds}s`);
  return { mesh, report };
}

function contactField(a: Float32Array, b: Float32Array, spec: GridSpec, samples: ContactPoint[]) {
  const seeds = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] < 0.6 && b[i] < 0.6 && a[i] > -1.25 && b[i] > -1.25) seeds[i] = 1;
  }
  const { nx, ny, nz, ox, oy, oz, cell } = spec;
  const radius = Math.max(1, Math.round(0.6 / cell));
  const limit = radius * radius;
  for (const sample of samples) {
    const x = Math.round((sample.x - ox) / cell);
    const y = Math.round((sample.y - oy) / cell);
    const z = Math.round((sample.z - oz) / cell);
    for (let dz = -radius; dz <= radius; dz += 1) for (let dy = -radius; dy <= radius; dy += 1) for (let dx = -radius; dx <= radius; dx += 1) {
      if (dx * dx + dy * dy + dz * dz > limit) continue;
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) continue;
      seeds[xx + nx * (yy + ny * zz)] = 1;
    }
  }
  const squared = edt(seeds, nx, ny, nz);
  const distance = new Float32Array(seeds.length);
  for (let i = 0; i < seeds.length; i += 1) distance[i] = seeds[i] ? 0 : Math.sqrt(Math.max(0, squared[i])) * cell;
  return distance;
}

async function fuseGroup(members: { id: string; mesh: Mesh }[], joints: Joint[]) {
  const started = Date.now();
  const boxes = members.map((member) => bounds(member.mesh));
  let cell = 0.5;
  let spec = gridForBox(unionBox(boxes, 4), cell);
  while (spec.nx * spec.ny * spec.nz > 18_000_000 && cell < 0.75) {
    cell += 0.25;
    spec = gridForBox(unionBox(boxes, 4), cell);
  }
  const cells = spec.nx * spec.ny * spec.nz;
  if (cells > 22_000_000) throw new Error(`connect grid ${spec.nx}x${spec.ny}x${spec.nz} is too large`);
  console.log(`fuse ${members.map((member) => member.id).join(" + ")} cell ${cell} grid ${(cells / 1e6).toFixed(1)}M`);
  const sdfs: Float32Array[] = [];
  for (const member of members) {
    const mark = Date.now();
    const sealed = sealSolid(rasterShell(member.mesh, spec), spec);
    sdfs.push(sdfFromSolid(sealed.solid, spec));
    console.log(`  sdf ${member.id} interior ${sealed.interior} ${seconds(mark)}s`);
  }
  const field = Float32Array.from(sdfs[0]);
  for (let i = 0; i < field.length; i += 1) {
    let value = sdfs[0][i];
    for (let k = 1; k < sdfs.length; k += 1) if (sdfs[k][i] < value) value = sdfs[k][i];
    field[i] = value;
  }
  const weight = new Float32Array(field.length);
  const indexOf = new Map(members.map((member, index) => [member.id, index]));
  for (const joint of joints) {
    const ia = indexOf.get(joint.pair[0]);
    const ib = indexOf.get(joint.pair[1]);
    if (ia === undefined || ib === undefined) continue;
    const distance = contactField(sdfs[ia], sdfs[ib], spec, joint.contacts);
    for (let i = 0; i < field.length; i += 1) {
      const blend = falloff(distance[i], GATE_FT);
      if (blend <= 0) continue;
      let others = Infinity;
      for (let k = 0; k < sdfs.length; k += 1) if (k !== ia && k !== ib && sdfs[k][i] < others) others = sdfs[k][i];
      const blended = Math.min(smoothMin(sdfs[ia][i], sdfs[ib][i], BLEND_FT), others);
      field[i] = field[i] * (1 - blend) + blended * blend;
      if (blend > weight[i]) weight[i] = blend;
    }
  }
  let mesh = windOutward(keepLargest(weld(surfaceNets(spec, field, 0), 0.05 * Math.max(1, cell / 0.25))).mesh).mesh;
  const accels = members.map((member) => buildAccel(member.mesh, 2));
  const positions = mesh.positions;
  for (let vertex = 0; vertex < positions.length; vertex += 3) {
    const x = positions[vertex], y = positions[vertex + 1], z = positions[vertex + 2];
    const blend = sampleSdf(spec, weight, x, y, z);
    if (blend >= 0.4) continue;
    let owner = 0;
    let ownerSdf = Infinity;
    for (let k = 0; k < sdfs.length; k += 1) {
      const value = sampleSdf(spec, sdfs[k], x, y, z);
      if (value < ownerSdf) { ownerSdf = value; owner = k; }
    }
    const hit = closestPoint(accels[owner], x, y, z, 8);
    if (hit.d > 1.5) continue;
    const t = Math.max(0, blend) / 0.4;
    positions[vertex] = hit.x * (1 - t) + x * t;
    positions[vertex + 1] = hit.y * (1 - t) + y * t;
    positions[vertex + 2] = hit.z * (1 - t) + z * t;
  }
  const count = positions.length / 3;
  const pin = new Float32Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const blend = sampleSdf(spec, weight, positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
    pin[vertex] = blend > 0.6 ? 0 : blend > 0.25 ? (0.6 - blend) / 0.35 : 1;
  }
  mesh = taubinPasses(mesh, 4, pin);
  if (signedVolume(mesh) < 0) mesh = flip(mesh);
  const census = edgeCensus(mesh);
  console.log(`  fused volume ${Math.round(meshVolume(mesh))} open ${census.open} ${seconds(started)}s`);
  return mesh;
}

async function main() {
  ensureChunkBackup();
  mkdirSync(partDir, { recursive: true });
  const definition = loadDefinition();
  const ids = definition.clusters.map((cluster) => cluster.id);
  const started = Date.now();
  console.log(`chunk 2 clusters ${ids.length}`);
  const posed: Mesh[] = [];
  let clusterClosed = true;
  for (const id of ids) {
    const wound = windOutward(loadPosedCluster(id));
    const census = edgeCensus(wound.mesh);
    if (census.open > 0 || signedVolume(wound.mesh) <= 0) clusterClosed = false;
    console.log(`${id} components ${wound.components} flipped ${wound.flipped} open ${census.open} volume ${Math.round(meshVolume(wound.mesh))}`);
    posed.push(wound.mesh);
  }
  const clustersPath = join(outDir, "stage-2-clusters-outward.obj");
  await writeObj(clustersPath, mergeMeshes(posed));
  publish(definition, {
    clusters: "data/interpretation/lab/chunk-2-v4/stage-2-clusters-outward.obj",
    smooth: null,
    connect: null,
  }, { clusters: clusterClosed ? "yes" : "no", smooth: "", connect: "" });
  console.log(`clusters ${seconds(started)}s, catalogue updated`);

  const smoothStarted = Date.now();
  const reports = [];
  const smoothMeshes: Mesh[] = [];
  let smoothClosed = true;
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index];
    if (only && id !== only) continue;
    const sidecar = join(partDir, `${id}.json`);
    const partFile = join(partDir, `${id}.obj`);
    if (!only && existsSync(sidecar) && existsSync(partFile)) {
      const saved = JSON.parse(readFileSync(sidecar, "utf8")) as { method?: string; volumeGap?: number };
      if (saved.method === METHOD && !(Number(saved.volumeGap) > 0.03)) {
        const mesh = readObj(partFile);
        smoothMeshes.push(mesh);
        reports.push(saved);
        const savedRow = saved as { openEdges?: number; components?: number; outward?: boolean };
        if (savedRow.openEdges || savedRow.components !== 1 || savedRow.outward === false) smoothClosed = false;
        console.log(`${id} reused`);
        continue;
      }
    }
    const result = await smoothCluster(id, posed[index]);
    await writeObj(partFile, result.mesh);
    writeFileSync(sidecar, JSON.stringify(result.report, null, 2));
    smoothMeshes.push(result.mesh);
    reports.push(result.report);
    if (result.report.openEdges || result.report.components !== 1 || !result.report.outward) smoothClosed = false;
  }
  const smoothSeconds = seconds(smoothStarted);
  if (only) {
    console.log(`probe done in ${smoothSeconds}s`);
    return;
  }
  if (smoothMeshes.length !== ids.length) throw new Error(`smoothed ${smoothMeshes.length} of ${ids.length}`);
  const smoothPath = join(outDir, "stage-3-smooth.obj");
  await writeObj(smoothPath, mergeMeshes(smoothMeshes));
  writeFileSync(join(outDir, "smooth-report.json"), JSON.stringify({ method: METHOD, seconds: smoothSeconds, rows: reports }, null, 2));
  publish(definition, {
    clusters: "data/interpretation/lab/chunk-2-v4/stage-2-clusters-outward.obj",
    smooth: "data/interpretation/lab/chunk-2-v4/stage-3-smooth.obj",
    connect: null,
  }, { clusters: clusterClosed ? "yes" : "no", smooth: smoothClosed ? "yes" : "no", connect: "" });
  console.log(`smooth ${smoothSeconds}s`);

  const connectStarted = Date.now();
  const items = ids.map((id, index) => ({
    id,
    mesh: smoothMeshes[index],
    box: bounds(smoothMeshes[index]),
    accel: buildAccel(smoothMeshes[index], 2),
  }));
  const joints: Joint[] = [];
  for (let i = 0; i < items.length; i += 1) for (let j = i + 1; j < items.length; j += 1) {
    const gapBoxes = boxGap(items[i].box, items[j].box);
    if (gapBoxes > TOUCH_FT) continue;
    const mark = Date.now();
    const forward = approach(items[i].mesh, items[j].accel, TOUCH_FT);
    const back = approach(items[j].mesh, items[i].accel, TOUCH_FT);
    const gapFt = Math.min(forward.min, back.min);
    const inside = forward.inside + back.inside;
    console.log(`gap ${items[i].id} ${items[j].id} ${gapFt.toFixed(2)} inside ${inside} ${seconds(mark)}s`);
    if (gapFt > TOUCH_FT && inside < 12) continue;
    const contacts = forward.contacts.concat(back.contacts);
    const centreA = bounds(items[i].mesh);
    const centreB = bounds(items[j].mesh);
    const size = contactSize(
      contacts.length ? contacts : [{ x: (centreA.minX + centreA.maxX) / 2, y: (centreA.minY + centreA.maxY) / 2, z: (centreA.minZ + centreA.maxZ) / 2 }],
      (centreA.minX + centreA.maxX) / 2, (centreA.minY + centreA.maxY) / 2, (centreA.minZ + centreA.maxZ) / 2,
      (centreB.minX + centreB.maxX) / 2, (centreB.minY + centreB.maxY) / 2, (centreB.minZ + centreB.maxZ) / 2,
    );
    const pair = [items[i].id, items[j].id].sort() as [string, string];
    joints.push({ pair, centre: size.centre, widthFt: round(size.widthFt), heightFt: round(size.heightFt), gapFt: inside > 0 ? 0 : round(gapFt), contacts });
  }
  const parent = ids.map((_, index) => index);
  const find = (a: number): number => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  for (const joint of joints) {
    const ia = ids.indexOf(joint.pair[0]);
    const ib = ids.indexOf(joint.pair[1]);
    const ra = find(ia), rb = find(ib);
    if (ra !== rb) parent[rb] = ra;
  }
  const groups = new Map<number, number[]>();
  for (let index = 0; index < ids.length; index += 1) {
    const root = find(index);
    const list = groups.get(root);
    if (list) list.push(index);
    else groups.set(root, [index]);
  }
  const fusedGroups = [...groups.values()].filter((group) => group.length > 1);
  const output: Mesh[] = [];
  const used = new Set<number>();
  for (let index = 0; index < ids.length; index += 1) {
    if (used.has(index)) continue;
    const group = groups.get(find(index))!;
    for (const member of group) used.add(member);
    if (group.length === 1) {
      output.push(items[group[0]].mesh);
      continue;
    }
    const members = group.map((member) => items[member]);
    const memberIds = new Set(members.map((member) => member.id));
    const local = joints.filter((joint) => memberIds.has(joint.pair[0]) && memberIds.has(joint.pair[1]));
    output.push(await fuseGroup(members, local));
  }
  const connectPath = join(outDir, "stage-4-connect.obj");
  const connected = mergeMeshes(output);
  await writeObj(connectPath, connected);
  const census = edgeCensus(connected);
  const components = componentsOf(connected);
  const connectVolume = meshVolume(connected);
  const smoothVolume = reports.reduce((sum, row) => sum + Number((row as { volume?: number }).volume ?? 0), 0);
  const sourceVolume = reports.reduce((sum, row) => sum + Number((row as { sourceVolume?: number }).sourceVolume ?? 0), 0);
  const connectClosed = census.open === 0 && components.length === output.length && components.every((part) => signedVolume(part) > 0);
  const jointFile = joints.map((joint) => ({
    pair: joint.pair,
    centre: { x: round(joint.centre.x), y: round(joint.centre.y), z: round(joint.centre.z) },
    widthFt: joint.widthFt,
    heightFt: joint.heightFt,
  }));
  writeFileSync(join(outDir, "connect-joints.json"), JSON.stringify({ gapFt: TOUCH_FT, blendFt: BLEND_FT, pairs: jointFile }, null, 2));
  const connectSeconds = seconds(connectStarted);
  const summary = {
    clusters: ids.length,
    fusedGroups: fusedGroups.length,
    fusedGroupSizes: fusedGroups.map((group) => group.map((index) => ids[index])),
    components: output.length,
    meshComponents: components.length,
    closed: connectClosed,
    smoothClosed,
    sourceVolume,
    smoothVolume,
    connectVolume,
    smoothVolumeChange: sourceVolume ? round((smoothVolume - sourceVolume) / sourceVolume, 3) : 0,
    connectVolumeChange: smoothVolume ? round((connectVolume - smoothVolume) / smoothVolume, 3) : 0,
    openEdges: census.open,
    joints: jointFile.length,
    smoothSeconds,
    connectSeconds,
    totalSeconds: seconds(started),
  };
  writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
  publish(definition, {
    clusters: "data/interpretation/lab/chunk-2-v4/stage-2-clusters-outward.obj",
    smooth: "data/interpretation/lab/chunk-2-v4/stage-3-smooth.obj",
    connect: "data/interpretation/lab/chunk-2-v4/stage-4-connect.obj",
  }, { clusters: clusterClosed ? "yes" : "no", smooth: smoothClosed ? "yes" : "no", connect: connectClosed ? "yes" : "no" });
  console.log(JSON.stringify(summary));
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
