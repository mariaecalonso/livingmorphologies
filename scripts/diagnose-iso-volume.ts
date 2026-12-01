import { readFileSync } from "node:fs";
import { decodeSolidifiedMesh } from "../lib/skill3/solidified-mesh";
import { placeTileMesh } from "../lib/skill4/cluster-void";
import { blurDistanceLattice, buildDistanceLattice, extractDistanceLattice } from "../lib/skill4/film-wrap";
import { loadSkill3HandoffRecord } from "../lib/skill4/skill3-handoff";
import type { IsoMesh } from "../lib/scan/isomesh";
import type { TileInstance } from "../lib/skill4/tiles";

function unpack(packed: { positions: string; indices: string } | null) {
  if (!packed?.positions || !packed.indices) return null;
  const positions = Buffer.from(packed.positions, "base64");
  const indices = Buffer.from(packed.indices, "base64");
  return {
    positions: new Float32Array(positions.buffer, positions.byteOffset, positions.byteLength / 4),
    indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.byteLength / 4),
  };
}

function meshesOf(pairId: string, id: string) {
  const pair = JSON.parse(readFileSync(`data/skill4/final-clusters-pairs/${pairId}.json`, "utf8")) as {
    clusters: { id: string; tiles: TileInstance[] }[];
  };
  const cluster = pair.clusters.find((item) => item.id === id);
  if (!cluster) throw new Error(id);
  const stored = JSON.parse(readFileSync(`data/skill4/final-clusters/${pairId}/${id.replaceAll(":", "__")}.json`, "utf8")) as {
    connections: { validatedHybrid: { positions: string; indices: string } | null }[];
  };
  const parents = cluster.tiles.map((tile) => {
    const record = loadSkill3HandoffRecord(tile.archetypeId);
    if (!record) throw new Error(tile.archetypeId);
    return placeTileMesh(tile, decodeSolidifiedMesh(record.geometry));
  });
  return [
    ...parents,
    ...stored.connections.flatMap((connection) => {
      const mesh = unpack(connection.validatedHybrid);
      return mesh ? [mesh] : [];
    }),
  ];
}

function signed(mesh: IsoMesh) {
  let volume = 0;
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const a = mesh.indices[index] * 3;
    const b = mesh.indices[index + 1] * 3;
    const c = mesh.indices[index + 2] * 3;
    volume += mesh.positions[a] * (mesh.positions[b + 1] * mesh.positions[c + 2] - mesh.positions[b + 2] * mesh.positions[c + 1]);
    volume += mesh.positions[b] * (mesh.positions[c + 1] * mesh.positions[a + 2] - mesh.positions[c + 2] * mesh.positions[a + 1]);
    volume += mesh.positions[c] * (mesh.positions[a + 1] * mesh.positions[b + 2] - mesh.positions[a + 2] * mesh.positions[b + 1]);
  }
  return volume / 6;
}

function components(mesh: IsoMesh) {
  const count = mesh.indices.length / 3;
  const parent = new Int32Array(count);
  for (let index = 0; index < count; index += 1) parent[index] = index;
  const find = (index: number) => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const edges = new Map<string, number>();
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const id = triangle / 3;
    for (let edge = 0; edge < 3; edge += 1) {
      const a = mesh.indices[triangle + edge];
      const b = mesh.indices[triangle + ((edge + 1) % 3)];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const other = edges.get(key);
      if (other == null) edges.set(key, id);
      else {
        const left = find(id);
        const right = find(other);
        if (left !== right) parent[right] = left;
      }
    }
  }
  const sizes = new Map<number, { triangles: number; volume: number }>();
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const root = find(triangle / 3);
    const a = mesh.indices[triangle] * 3;
    const b = mesh.indices[triangle + 1] * 3;
    const c = mesh.indices[triangle + 2] * 3;
    const piece = mesh.positions[a] * (mesh.positions[b + 1] * mesh.positions[c + 2] - mesh.positions[b + 2] * mesh.positions[c + 1])
      + mesh.positions[b] * (mesh.positions[c + 1] * mesh.positions[a + 2] - mesh.positions[c + 2] * mesh.positions[a + 1])
      + mesh.positions[c] * (mesh.positions[a + 1] * mesh.positions[b + 2] - mesh.positions[a + 2] * mesh.positions[b + 1]);
    const item = sizes.get(root) ?? { triangles: 0, volume: 0 };
    item.triangles += 1;
    item.volume += piece / 6;
    sizes.set(root, item);
  }
  return [...sizes.values()].sort((left, right) => right.triangles - left.triangles).slice(0, 5).map((item) => ({
    triangles: item.triangles,
    signed: Number(item.volume.toFixed(1)),
  }));
}

function orientedConflicts(mesh: IsoMesh) {
  const directed = new Map<string, number>();
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const key = `${ids[edge]}:${ids[(edge + 1) % 3]}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  let conflicts = 0;
  const seen = new Set<string>();
  directed.forEach((uses, key) => {
    const [left, right] = key.split(":");
    const pair = Number(left) < Number(right) ? `${left}:${right}` : `${right}:${left}`;
    if (seen.has(pair)) return;
    seen.add(pair);
    const forward = directed.get(`${left}:${right}`) ?? 0;
    const back = directed.get(`${right}:${left}`) ?? 0;
    if (forward !== 1 || back !== 1) conflicts += 1;
  });
  return conflicts;
}

const lattice = buildDistanceLattice(meshesOf("workspace-workspace", "workspace-workspace:9"), 0.5, 64);
if (!lattice) throw new Error("lattice");
const blurred = blurDistanceLattice(lattice, 1);
const cell = 0.125;
let below = 0;
let above = 0;
let min = Infinity;
let max = -Infinity;
for (let index = 0; index < blurred.distance.length; index += 1) {
  const value = blurred.distance[index];
  if (value < min) min = value;
  if (value > max) max = value;
  if (value <= 0) below += 1;
  else above += 1;
}
let cx = 0;
let cy = 0;
let cz = 0;
let negative = 0;
for (let z = 0; z < blurred.gz; z += 1) {
  for (let y = 0; y < blurred.gy; y += 1) {
    for (let x = 0; x < blurred.gx; x += 1) {
      if (blurred.distance[x + blurred.gx * (y + blurred.gy * z)] > 0) continue;
      cx += x;
      cy += y;
      cz += z;
      negative += 1;
    }
  }
}
cx = Math.round(cx / negative);
cy = Math.round(cy / negative);
cz = Math.round(cz / negative);
const ray: number[] = [];
for (let x = cx; x < blurred.gx; x += 1) ray.push(Number(blurred.distance[x + blurred.gx * (cy + blurred.gy * cz)].toFixed(3)));
console.log(JSON.stringify({
  grid: [blurred.gx, blurred.gy, blurred.gz],
  fieldMin: Number(min.toFixed(3)),
  fieldMax: Number(max.toFixed(3)),
  nonPositiveCells: below,
  positiveCells: above,
  rayFromSolid: ray.slice(0, 24),
}));
for (const iso of [0, 0.05, 0.1, 0.2, 0.4]) {
  let sublevel = 0;
  for (let index = 0; index < blurred.distance.length; index += 1) if (blurred.distance[index] <= iso) sublevel += 1;
  const wrap = extractDistanceLattice(blurred, iso);
  if (!wrap) {
    console.log(iso, "none");
    continue;
  }
  let edge = 0;
  const { originX, originY, originZ, gx, gy, gz } = blurred;
  const maxX = originX + (gx - 1) * 0.5;
  const maxY = originY + (gy - 1) * 0.5;
  const maxZ = originZ + (gz - 1) * 0.5;
  for (let index = 0; index < wrap.mesh.positions.length; index += 3) {
    const x = wrap.mesh.positions[index];
    const y = wrap.mesh.positions[index + 1];
    const z = wrap.mesh.positions[index + 2];
    if (x < originX + 0.6 || y < originY + 0.6 || z < originZ + 0.6 || x > maxX - 0.6 || y > maxY - 0.6 || z > maxZ - 0.6) edge += 1;
  }
  let loX = Infinity;
  let hiX = -Infinity;
  let loY = Infinity;
  let hiY = -Infinity;
  let loZ = Infinity;
  let hiZ = -Infinity;
  for (let index = 0; index < wrap.mesh.positions.length; index += 3) {
    loX = Math.min(loX, wrap.mesh.positions[index]);
    hiX = Math.max(hiX, wrap.mesh.positions[index]);
    loY = Math.min(loY, wrap.mesh.positions[index + 1]);
    hiY = Math.max(hiY, wrap.mesh.positions[index + 1]);
    loZ = Math.min(loZ, wrap.mesh.positions[index + 2]);
    hiZ = Math.max(hiZ, wrap.mesh.positions[index + 2]);
  }
  console.log(JSON.stringify({
    iso,
    occupancyFt3: Number((sublevel * cell).toFixed(1)),
    meshSigned: Number(signed(wrap.mesh).toFixed(1)),
    meshAbs: Number(Math.abs(signed(wrap.mesh)).toFixed(1)),
    open: wrap.openEdges,
    span: [Number((hiX - loX).toFixed(2)), Number((hiY - loY).toFixed(2)), Number((hiZ - loZ).toFixed(2))],
    boundaryVertices: edge,
    orientedConflicts: orientedConflicts(wrap.mesh),
    components: components(wrap.mesh),
  }));
}
