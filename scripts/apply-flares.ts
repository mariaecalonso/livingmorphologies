/**
 * Interior wall-to-roof flares. Separate solids, unioned into the variant.
 *   npx tsx scripts/apply-flares.ts <variant> [outputFolder]
 * A flare starts R ft below a skin contact and grows into the room on a
 * quarter circle, reaching offset R at the skin. R = clamp(0.35 × rise, 3, 10).
 * The top overlaps the inner face by 0.5 ft and stays 0.3 ft inside the outer face.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadBooleanKernel } from "@/lib/skill4/boolean-adapter";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const PRIMARY = path.join(ROOT, "data", "interpretation", "enclosure-reference", "v1", "primary.bin");
const OUTLINE = path.join(ROOT, "data", "interpretation", "reformed", "building", "floor-F5a-outline.json");
const COMPONENTS = new Set(["03", "04", "05", "06", "07"]);
const RAY_FT = 60;
const SOLID_NY = -0.25;

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Skin = { minX: number; minZ: number; cell: number; nx: number; nz: number; tri: Float32Array; bins: number[][] };
type Wall = {
  id: string;
  component: string;
  extension: { min: number; median: number; max: number } | null;
  heightAfter: { median: number } | null;
  anchor: { x: number; y: number; z: number };
  medianAcrossFt: number;
  alongFt: number;
};

function findAttachments(variant: string) {
  const direct = path.resolve(variant);
  const beside = path.join(direct, "attachments.json");
  if (existsSync(beside)) return beside;
  let name = variant;
  for (let guard = 0; guard < 8; guard += 1) {
    const file = path.join(BLOCK, name, "attachments.json");
    if (existsSync(file)) return file;
    const cut = name.lastIndexOf("-");
    if (cut < 0) break;
    name = name.slice(0, cut);
  }
  throw new Error(`No attachments.json for ${variant}`);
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

function writeObj(file: string, positions: ArrayLike<number>, indices: ArrayLike<number>) {
  const lines: string[] = [];
  for (let index = 0; index < positions.length; index += 3) lines.push(`v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}`);
  for (let index = 0; index < indices.length; index += 3) lines.push(`f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function evenOdd(rings: number[][][], x: number, z: number) {
  let inside = false;
  for (const ring of rings) {
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
      const ax = ring[index][0];
      const az = ring[index][1];
      const bx = ring[previous][0];
      const bz = ring[previous][1];
      if ((az > z) !== (bz > z) && x < ((bx - ax) * (z - az)) / (bz - az + 1e-12) + ax) inside = !inside;
    }
  }
  return inside;
}

function loadSkin(minX: number, minZ: number, maxX: number, maxZ: number): Skin {
  const bytes = readFileSync(PRIMARY);
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  const positions = new Float32Array(bytes.buffer, bytes.byteOffset + 8, vertices * 3);
  const indices = new Uint32Array(bytes.buffer, bytes.byteOffset + 8 + vertices * 12, indexCount);
  const cell = 4;
  const originX = Math.floor(minX / cell) * cell;
  const originZ = Math.floor(minZ / cell) * cell;
  const nx = Math.max(1, Math.ceil((maxX - originX) / cell));
  const nz = Math.max(1, Math.ceil((maxZ - originZ) / cell));
  const kept: number[] = [];
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const ax = positions[indices[triangle] * 3];
    const az = positions[indices[triangle] * 3 + 2];
    const bx = positions[indices[triangle + 1] * 3];
    const bz = positions[indices[triangle + 1] * 3 + 2];
    const cx = positions[indices[triangle + 2] * 3];
    const cz = positions[indices[triangle + 2] * 3 + 2];
    if (Math.max(ax, bx, cx) < minX || Math.min(ax, bx, cx) > maxX || Math.max(az, bz, cz) < minZ || Math.min(az, bz, cz) > maxZ) continue;
    kept.push(triangle);
  }
  const tri = new Float32Array(kept.length * 12);
  const bins: number[][] = Array.from({ length: nx * nz }, () => []);
  for (let index = 0; index < kept.length; index += 1) {
    const triangle = kept[index];
    const ia = indices[triangle] * 3;
    const ib = indices[triangle + 1] * 3;
    const ic = indices[triangle + 2] * 3;
    const at = index * 12;
    const ax = positions[ia];
    const ay = positions[ia + 1];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const by = positions[ib + 1];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cy = positions[ic + 1];
    const cz = positions[ic + 2];
    const ex = bx - ax;
    const ey = by - ay;
    const ez = bz - az;
    const fx = cx - ax;
    const fy = cy - ay;
    const fz = cz - az;
    const nx0 = ey * fz - ez * fy;
    const ny = ez * fx - ex * fz;
    const nz0 = ex * fy - ey * fx;
    const length = Math.hypot(nx0, ny, nz0) || 1;
    tri.set([ax, ay, az, bx, by, bz, cx, cy, cz, nx0 / length, ny / length, nz0 / length], at);
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / cell));
    const x1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / cell));
    const z0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / cell));
    const z1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / cell));
    for (let z = z0; z <= z1; z += 1) for (let x = x0; x <= x1; x += 1) bins[x + nx * z].push(index);
  }
  return { minX: originX, minZ: originZ, cell, nx, nz, tri, bins };
}

function trianglesAt(skin: Skin, x: number, z: number, radius: number) {
  const x0 = Math.max(0, Math.floor((x - radius - skin.minX) / skin.cell));
  const x1 = Math.min(skin.nx - 1, Math.floor((x + radius - skin.minX) / skin.cell));
  const z0 = Math.max(0, Math.floor((z - radius - skin.minZ) / skin.cell));
  const z1 = Math.min(skin.nz - 1, Math.floor((z + radius - skin.minZ) / skin.cell));
  const seen = new Set<number>();
  const hits: number[] = [];
  for (let iz = z0; iz <= z1; iz += 1) for (let ix = x0; ix <= x1; ix += 1) {
    for (const index of skin.bins[ix + skin.nx * iz] ?? []) if (!seen.has(index)) {
      seen.add(index);
      hits.push(index);
    }
  }
  return hits;
}

function columnLayers(skin: Skin, x: number, z: number, y0: number) {
  let inner = Infinity;
  let outer = Infinity;
  for (const index of trianglesAt(skin, x, z, 0.15)) {
    const at = index * 12;
    const ax = skin.tri[at];
    const az = skin.tri[at + 2];
    const bx = skin.tri[at + 3];
    const bz = skin.tri[at + 5];
    const cx = skin.tri[at + 6];
    const cz = skin.tri[at + 8];
    const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
    if (Math.abs(area) < 1e-8) continue;
    const w0 = (bx - x) * (cz - z) - (cx - x) * (bz - z);
    const w1 = (cx - x) * (az - z) - (ax - x) * (cz - z);
    const w2 = (ax - x) * (bz - z) - (bx - x) * (az - z);
    const inside = area > 0 ? w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 : w0 <= 1e-4 && w1 <= 1e-4 && w2 <= 1e-4;
    if (!inside) continue;
    const y = (w0 * skin.tri[at + 1] + w1 * skin.tri[at + 4] + w2 * skin.tri[at + 7]) / (w0 + w1 + w2);
    const ny = skin.tri[at + 10];
    if (y < y0 - 1 || y > y0 + RAY_FT) continue;
    if (ny <= SOLID_NY && y < inner) inner = y;
    if (ny >= 0.25 && y < outer) outer = y;
  }
  if (!Number.isFinite(inner)) return null;
  if (!(outer > inner + 0.02)) {
    outer = Infinity;
    for (const index of trianglesAt(skin, x, z, 0.15)) {
      const at = index * 12;
      if (skin.tri[at + 10] < 0.25) continue;
      const ax = skin.tri[at];
      const az = skin.tri[at + 2];
      const bx = skin.tri[at + 3];
      const bz = skin.tri[at + 5];
      const cx = skin.tri[at + 6];
      const cz = skin.tri[at + 8];
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      if (Math.abs(area) < 1e-8) continue;
      const w0 = (bx - x) * (cz - z) - (cx - x) * (bz - z);
      const w1 = (cx - x) * (az - z) - (ax - x) * (cz - z);
      const w2 = (ax - x) * (bz - z) - (bx - x) * (az - z);
      const inside = area > 0 ? w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 : w0 <= 1e-4 && w1 <= 1e-4 && w2 <= 1e-4;
      if (!inside) continue;
      const y = (w0 * skin.tri[at + 1] + w1 * skin.tri[at + 4] + w2 * skin.tri[at + 7]) / (w0 + w1 + w2);
      if (y > inner + 0.02 && y < outer) outer = y;
    }
  }
  return { inner, outer: Number.isFinite(outer) ? outer : null };
}

function skinLimit(layers: { inner: number; outer: number | null }) {
  return layers.outer == null ? layers.inner + 0.5 : Math.min(layers.inner + 0.5, layers.outer - 0.3);
}

function meshVolume(positions: ArrayLike<number>, indices: ArrayLike<number>) {
  let volume = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    volume += positions[a] * (positions[b + 1] * positions[c + 2] - positions[c + 1] * positions[b + 2]);
    volume += positions[a + 1] * (positions[b + 2] * positions[c] - positions[c + 2] * positions[b]);
    volume += positions[a + 2] * (positions[b] * positions[c + 1] - positions[c] * positions[b + 1]);
  }
  return Math.abs(volume) / 6;
}

function nearVertices(mesh: Mesh, x: number, z: number, y: number, radius: number, yBand: number) {
  const found: { x: number; y: number; z: number }[] = [];
  const p = mesh.positions;
  for (let index = 0; index < p.length; index += 3) {
    if (Math.hypot(p[index] - x, p[index + 2] - z) > radius) continue;
    if (Math.abs(p[index + 1] - y) > yBand) continue;
    found.push({ x: p[index], y: p[index + 1], z: p[index + 2] });
  }
  return found;
}

function tangentOf(points: { x: number; z: number }[]) {
  let mx = 0;
  let mz = 0;
  for (const point of points) {
    mx += point.x;
    mz += point.z;
  }
  mx /= points.length;
  mz /= points.length;
  let xx = 0;
  let xz = 0;
  let zz = 0;
  for (const point of points) {
    const dx = point.x - mx;
    const dz = point.z - mz;
    xx += dx * dx;
    xz += dx * dz;
    zz += dz * dz;
  }
  const angle = 0.5 * Math.atan2(2 * xz, xx - zz);
  const tx = Math.cos(angle);
  const tz = Math.sin(angle);
  return { mx, mz, tx, tz };
}

function buildFlare(wall: Wall, mesh: Mesh, skin: Skin, rings: number[][][], contactY: number) {
  const rise = Math.max(0, wall.extension?.max ?? 0);
  const radius = Math.min(10, Math.max(3, 0.35 * rise));
  const cloud = nearVertices(mesh, wall.anchor.x, wall.anchor.z, contactY, Math.max(4, wall.alongFt * 0.7), 3);
  if (cloud.length < 4) return null;
  const tangent = tangentOf(cloud);
  let nx = -tangent.tz;
  let nz = tangent.tx;
  const plus = evenOdd(rings, tangent.mx + nx * 4, tangent.mz + nz * 4);
  const minus = evenOdd(rings, tangent.mx - nx * 4, tangent.mz - nz * 4);
  if (!plus && minus) {
    nx = -nx;
    nz = -nz;
  } else if (plus === minus) {
    const underPlus = columnLayers(skin, tangent.mx + nx * 4, tangent.mz + nz * 4, contactY - radius);
    const underMinus = columnLayers(skin, tangent.mx - nx * 4, tangent.mz - nz * 4, contactY - radius);
    if (!underPlus && underMinus) {
      nx = -nx;
      nz = -nz;
    }
  }
  const halfLen = Math.max(1.2, wall.alongFt * 0.5);
  const stations: { x: number; z: number; face: number }[] = [];
  for (let u = -halfLen; u <= halfLen + 0.2; u += 1.25) {
    const x = tangent.mx + tangent.tx * u;
    const z = tangent.mz + tangent.tz * u;
    const local = nearVertices(mesh, x, z, contactY, 2.2, 4);
    if (local.length < 3) continue;
    let maxN = -Infinity;
    for (const point of local) maxN = Math.max(maxN, (point.x - x) * nx + (point.z - z) * nz);
    const face = Number.isFinite(maxN) ? Math.max(0.2, Math.min(maxN, Math.max(0.4, wall.medianAcrossFt))) : Math.max(0.35, wall.medianAcrossFt / 2);
    stations.push({ x, z, face });
  }
  if (stations.length < 2) return null;
  const steps = 8;
  const clouds: [number, number, number][][] = [];
  let poked = false;
  for (const station of stations) {
    const layers = columnLayers(skin, station.x, station.z, contactY - radius);
    if (!layers) continue;
    const limit = skinLimit(layers);
    if (!(limit > layers.inner - radius + 0.6)) continue;
    const cloud: [number, number, number][] = [];
    for (let k = 0; k <= steps; k += 1) {
      const along = Math.min(k, steps - 1) / (steps - 1);
      const theta = along * (Math.PI / 2);
      const offset = radius * (1 - Math.cos(theta));
      const y = Math.min(k === steps ? limit : layers.inner - radius + radius * Math.sin(theta), limit);
      const inset = Math.min(0.35, station.face * 0.45);
      cloud.push([station.x + nx * (station.face - inset), y, station.z + nz * (station.face - inset)]);
      cloud.push([station.x + nx * (station.face + offset), y, station.z + nz * (station.face + offset)]);
      const outer = layers.outer;
      if (outer != null && y > outer - 0.3 + 0.02) poked = true;
    }
    clouds.push(cloud);
  }
  if (clouds.length < 2) return null;
  return { clouds, radius, rise, poked, x: tangent.mx, y: contactY, z: tangent.mz, stations: clouds.length };
}

function loftSolid(wasm: { Manifold: { hull: (points: [number, number, number][]) => { status: () => string; volume: () => number; delete: () => void; add: (other: never) => never } } }, flare: { clouds: [number, number, number][][] }) {
  let solid: ReturnType<typeof wasm.Manifold.hull> | null = null;
  for (let index = 0; index < flare.clouds.length - 1; index += 1) {
    const hull = wasm.Manifold.hull([...flare.clouds[index], ...flare.clouds[index + 1]]);
    if (hull.status() !== "NoError" || Math.abs(hull.volume()) < 0.05) {
      hull.delete();
      continue;
    }
    if (!solid) solid = hull;
    else {
      const next = solid.add(hull);
      solid.delete();
      hull.delete();
      solid = next;
    }
  }
  return solid;
}

async function main() {
  const onlyFlag = process.argv.indexOf("--only");
  const only = onlyFlag >= 0 ? process.argv[onlyFlag + 1] : undefined;
  const positional = process.argv.slice(2).filter((arg, index, all) => arg !== "--list" && arg !== "--only" && all[index - 1] !== "--only");
  const variant = positional[0];
  const outputName = positional[1] || `${variant}-flared`;
  if (!variant) throw new Error("Usage: tsx scripts/apply-flares.ts <variant> [outputFolder] [--only id] [--list]");
  const source = existsSync(path.join(path.resolve(variant), "component-01.obj")) ? path.resolve(variant) : path.join(BLOCK, variant);
  const external = !source.startsWith(BLOCK);
  const out = external ? path.resolve(outputName) : path.join(BLOCK, outputName);
  if (path.resolve(out) === path.resolve(source)) throw new Error("The flare output must be a new folder.");
  const book = JSON.parse(readFileSync(findAttachments(variant), "utf8")) as { results: { walls?: Wall[] }[] };
  const studio = source.includes(`${path.sep}studio-block${path.sep}`);
  const walls = book.results.flatMap((result) => result.walls ?? []).filter((wall) => !studio || COMPONENTS.has(wall.component));
  const files = readdirSync(source).filter((name) => /^component-\d+\.obj$/.test(name));
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const file of files) {
    const mesh = readObj(path.join(source, file));
    for (let index = 0; index < mesh.positions.length; index += 3) {
      minX = Math.min(minX, mesh.positions[index]);
      minZ = Math.min(minZ, mesh.positions[index + 2]);
      maxX = Math.max(maxX, mesh.positions[index]);
      maxZ = Math.max(maxZ, mesh.positions[index + 2]);
    }
  }
  const skin = loadSkin(minX - 30, minZ - 30, maxX + 30, maxZ + 30);
  const rings = (JSON.parse(readFileSync(OUTLINE, "utf8")) as { rings: number[][][] }).rings;
  const touching: Wall[] = [];
  for (const wall of walls) {
    const layers = columnLayers(skin, wall.anchor.x, wall.anchor.z, (wall.heightAfter?.median ?? wall.anchor.y) - 6);
    const y = wall.heightAfter?.median ?? wall.anchor.y;
    if (!layers || Math.abs(y - layers.inner) > 0.55 && Math.abs(wall.anchor.y - layers.inner) > 0.55) continue;
    touching.push(wall);
  }
  console.log(`${touching.length} extensions touch the skin within 0.5 ft`);
  if (process.argv.includes("--list")) {
    for (const wall of touching) console.log(wall.id);
    return;
  }
  mkdirSync(out, { recursive: true });
  if (existsSync(path.join(source, "floor.obj"))) copyFileSync(path.join(source, "floor.obj"), path.join(out, "floor.obj"));
  for (const file of files) copyFileSync(path.join(source, file), path.join(out, file));
  const unionReport = existsSync(path.join(source, "unions-report.json"))
    ? JSON.parse(readFileSync(path.join(source, "unions-report.json"), "utf8")) as { absorbed?: Record<string, string> }
    : {};
  const absorbed = unionReport.absorbed ?? {};
  const ownerOf = (label: string) => {
    let current = label;
    const seen = new Set<string>();
    while (absorbed[current] && !seen.has(current)) {
      seen.add(current);
      current = absorbed[current];
    }
    return current;
  };
  const wasm = await loadBooleanKernel();
  const built: {
    id: string; component: string; radius: number; rise: number; volume: number; poked: boolean;
    x: number; y: number; z: number; stations: number; manifold: string;
  }[] = [];
  const labels = files.map((name) => name.slice("component-".length, -".obj".length));
  const hostOf = (label: string) => {
    const owner = ownerOf(label);
    if (labels.includes(owner)) return owner;
    if (labels.includes(label)) return label;
    if (labels.length === 1) return labels[0];
    throw new Error(`No component mesh for wall ${label}.`);
  };
  const byComponent = new Map<string, ReturnType<typeof buildFlare>[]>();
  for (const wall of touching) {
    if (only && wall.id !== only) continue;
    const owner = hostOf(wall.component);
    const meshPath = path.join(source, `component-${owner}.obj`);
    const mesh = readObj(meshPath);
    const layers = columnLayers(skin, wall.anchor.x, wall.anchor.z, wall.anchor.y - 6);
    if (!layers) continue;
    const flare = buildFlare(wall, mesh, skin, rings, layers.inner);
    if (!flare) {
      console.log(`  ${wall.id} no flare`);
      continue;
    }
    let solid: ReturnType<typeof loftSolid> = null;
    try {
      solid = loftSolid(wasm, flare);
    } catch {
      solid?.delete();
      solid = null;
    }
    if (!solid || solid.status() !== "NoError" || Math.abs(solid.volume()) < 1) {
      console.log(`  ${wall.id} not manifold`);
      solid?.delete();
      continue;
    }
    const volume = Math.abs(solid.volume());
    solid.delete();
    const list = byComponent.get(owner) ?? [];
    list.push(flare);
    byComponent.set(owner, list);
    built.push({
      id: wall.id, component: wall.component, radius: Number(flare.radius.toFixed(2)), rise: Number(flare.rise.toFixed(2)),
      volume: Number(volume.toFixed(1)), poked: flare.poked, x: Number(flare.x.toFixed(2)), y: Number(flare.y.toFixed(2)),
      z: Number(flare.z.toFixed(2)), stations: flare.stations, manifold: "NoError",
    });
    console.log(`  ${wall.id} R ${flare.radius.toFixed(1)} ft, ${volume.toFixed(1)} cu ft${flare.poked ? ", pokes the skin" : ""}`);
  }
  let volumeAdded = 0;
  for (const [label, flares] of byComponent) {
    const file = `component-${label}.obj`;
    const host = readObj(path.join(out, file));
    let body: { status: () => string; volume?: () => number; add: (other: unknown) => typeof body; delete: () => void; getMesh: () => { numProp: number; vertProperties: ArrayLike<number>; triVerts: Uint32Array } };
    try {
      body = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: host.positions, triVerts: host.indices }));
    } catch {
      console.log(`  ${label} host is not manifold`);
      continue;
    }
    if (body.status() !== "NoError") {
      console.log(`  ${label} host ${body.status()}`);
      body.delete();
      continue;
    }
    const before = Math.abs(body.volume?.() ?? 0);
    for (const flare of flares) {
      if (!flare) continue;
      const part = loftSolid(wasm, flare);
      if (!part) continue;
      const next = body.add(part);
      part.delete();
      body.delete();
      body = next;
      if (body.status() !== "NoError") {
        console.log(`  ${label} union ${body.status()}`);
        break;
      }
    }
    if (body.status() === "NoError") {
      const raw = body.getMesh();
      const stride = raw.numProp || 3;
      const count = raw.vertProperties.length / stride;
      const positions = new Float32Array(count * 3);
      for (let index = 0; index < count; index += 1) {
        positions[index * 3] = raw.vertProperties[index * stride];
        positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
        positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
      }
      writeObj(path.join(out, file), positions, raw.triVerts);
      const after = Math.abs(body.volume?.() ?? 0);
      volumeAdded += Math.max(0, after - before);
    }
    body.delete();
  }
  const report = {
    source: variant,
    output: outputName,
    attachments: path.basename(path.dirname(findAttachments(variant))),
    flares: built.length,
    volumeAdded: Number(volumeAdded.toFixed(1)),
    flareVolume: Number(built.reduce((sum, flare) => sum + flare.volume, 0).toFixed(1)),
    poked: built.filter((flare) => flare.poked).map((flare) => flare.id),
    items: built,
  };
  writeFileSync(path.join(out, "flares-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ output: outputName, flares: report.flares, volumeAdded: report.volumeAdded, flareVolume: report.flareVolume, poked: report.poked }, null, 2));
}

void main();
