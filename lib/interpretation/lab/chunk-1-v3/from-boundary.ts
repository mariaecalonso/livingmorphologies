import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadBoundary, readBoundaryIdentity, type BoundarySkin } from "../load-boundary";
import { openChains, writeObj } from "../walls-test-2/field";
import { blit, groundGrid, lookCamera, writePng } from "../walls-test-2/draw";
import { loadPosedCluster, mergeMeshes, type Mesh } from "../walls-test-2/load-clusters";
import { renderShaded } from "../walls-test-3/shade";
import { blurSeparable, buildSdf, surfaceNets, type Field } from "../walls-test-3/field-smooth";
import { meshVolume, readObj, safeDecimate } from "../walls-test-3/smooth";

let outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3");
let useDesignerZones = true;

export function useRebuildOutput(dir: string) {
  outDir = dir;
}

export function setDesignerZones(enabled: boolean) {
  useDesignerZones = enabled;
}
const ids = [
  "occ-z15--3", "occ-z17--2b", "occ-z15--1h", "occ-z17--27", "occ-z17--26", "occ-z15--5",
  "occ-z15--1", "occ-z17--2g", "occ-z17--2f", "occ-z16--1r", "occ-z16--1q", "occ-z17--2i",
  "occ-z17--2h", "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23",
];
const rooms = ["Private Staff Lobby", "Interdisciplinary Collaboration Hub", "Biological Research Lab", "Architecture Design Studio"];

type Opening = {
  cluster: string;
  rooms: string[];
  klass: "passage" | "niche" | "window" | "closed";
  width: number;
  height: number;
  wallTop: number;
  y0: number;
  route: string;
  reason: string;
  x: number;
  z: number;
};

type Mask = { ox: number; oz: number; nx: number; nz: number; cells: Uint8Array };

export function log(message: string) {
  const line = `${message}\n`;
  process.stdout.write(line);
  appendFileSync(join(outDir, "build.log"), line);
}

function boundsOf(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function pointInPoly(x: number, z: number, poly: { x: number; z: number }[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = poly[i].x, zi = poly[i].z, xj = poly[j].x, zj = poly[j].z;
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi) inside = !inside;
  }
  return inside;
}

function readBin(file: string): Mesh {
  const bytes = readFileSync(file);
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  Buffer.from(positions.buffer).set(bytes.subarray(8, 8 + vertices * 12));
  Buffer.from(indices.buffer).set(bytes.subarray(8 + vertices * 12, 8 + vertices * 12 + indexCount * 4));
  return { positions, indices };
}

function designerZonePolygons() {
  const file = JSON.parse(readFileSync(join(process.cwd(), "data", "skill5", "designer-zoning.json"), "utf8")) as {
    regions: { id: string; name?: string; points?: { x: number; z: number }[] }[];
  };
  const zones = new Map<string, { name: string; points: { x: number; z: number }[] }>();
  for (const region of file.regions) {
    if (region.points && region.points.length >= 3) zones.set(region.id, { name: region.name ?? region.id, points: region.points });
  }
  return zones;
}

export function roomPolygons() {
  const catalogue = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "lab", "chunks.json"), "utf8")) as {
    chunks: { zones?: { id: string; points: { x: number; z: number }[] }[] }[];
  };
  const zones = new Map<string, { x: number; z: number }[]>();
  for (const chunk of catalogue.chunks) for (const zone of chunk.zones ?? []) if (!zones.has(zone.id)) zones.set(zone.id, zone.points);
  const designed = designerZonePolygons();
  const roomFile = JSON.parse(readFileSync(join(process.cwd(), "data", "interpretation", "room-locations.json"), "utf8")) as {
    rooms: { roomId: string; zoneIds: string[]; status?: string; boundary?: unknown }[];
  };
  const names: Record<string, string> = {
    "private-staff-lobby": "Private Staff Lobby",
    "interdisciplinary-collaboration-hub": "Interdisciplinary Collaboration Hub",
    "biological-research-lab": "Biological Research Lab",
    "architecture-design-studio": "Architecture Design Studio",
  };
  const polys: { name: string; points: { x: number; z: number }[]; zoneId: string; source: string }[] = [];
  const missing: string[] = [];
  const studio = roomFile.rooms.find((room) => room.roomId === "architecture-design-studio");
  for (const room of roomFile.rooms) {
    if (!names[room.roomId]) continue;
    for (const zoneId of room.zoneIds) {
      const fromCatalogue = zones.get(zoneId);
      if (fromCatalogue && fromCatalogue.length >= 3) {
        polys.push({ name: names[room.roomId], points: fromCatalogue, zoneId, source: "chunks.json" });
        continue;
      }
      const fromDesigner = useDesignerZones ? designed.get(zoneId) : undefined;
      if (fromDesigner) {
        polys.push({ name: names[room.roomId], points: fromDesigner.points, zoneId, source: "data/skill5/designer-zoning.json" });
        continue;
      }
      missing.push(`${names[room.roomId]} ${zoneId}`);
    }
  }
  return {
    polys,
    missing,
    studioEnclosed: false,
    studioStatus: studio?.status ?? "missing",
    studioBoundary: studio?.boundary ?? null,
  };
}

function dilateMask(src: Uint8Array, nx: number, nz: number, radius: number) {
  const next = new Uint8Array(src.length);
  const r2 = radius * radius;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!src[x + nx * z]) continue;
    for (let dz = -radius; dz <= radius; dz += 1) for (let dx = -radius; dx <= radius; dx += 1) {
      if (dx * dx + dz * dz > r2) continue;
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      next[xx + nx * zz] = 1;
    }
  }
  return next;
}

function blurMask(src: Uint8Array, nx: number, nz: number, radius: number) {
  const temp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const kernel = radius * 2 + 1;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    let sum = 0;
    for (let dx = -radius; dx <= radius; dx += 1) {
      const xx = Math.min(nx - 1, Math.max(0, x + dx));
      sum += src[xx + nx * z];
    }
    temp[x + nx * z] = sum / kernel;
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    let sum = 0;
    for (let dz = -radius; dz <= radius; dz += 1) {
      const zz = Math.min(nz - 1, Math.max(0, z + dz));
      sum += temp[x + nx * zz];
    }
    out[x + nx * z] = sum / kernel;
  }
  return out;
}

function componentsOf(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) { unite(ix[i], ix[i + 1]); unite(ix[i], ix[i + 2]); }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    const list = groups.get(root);
    if (list) list.push(ix[i], ix[i + 1], ix[i + 2]);
    else groups.set(root, [ix[i], ix[i + 1], ix[i + 2]]);
  }
  const parts: Mesh[] = [];
  for (const faces of groups.values()) {
    if (faces.length < 30) continue;
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let id = map.get(vertex);
      if (id === undefined) {
        id = positions.length / 3;
        map.set(vertex, id);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(id);
    }
    parts.push({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
  }
  return parts;
}

function namedParts(parts: Mesh[]) {
  const posed = ids.map((id) => ({ id, mesh: loadPosedCluster(id) }));
  const boxes = posed.map((item) => ({ ...item, box: boundsOf(item.mesh) }));
  return parts.map((mesh) => {
    const box = boundsOf(mesh);
    const cx = (box.minX + box.maxX) / 2;
    const cz = (box.minZ + box.maxZ) / 2;
    const ranked = boxes.map((item) => {
      const icx = (item.box.minX + item.box.maxX) / 2;
      const icz = (item.box.minZ + item.box.maxZ) / 2;
      return { id: item.id, distance: Math.hypot(icx - cx, icz - cz) };
    }).sort((a, b) => a.distance - b.distance);
    const hits = boxes.filter((item) => {
      const icx = (item.box.minX + item.box.maxX) / 2;
      const icz = (item.box.minZ + item.box.maxZ) / 2;
      return icx >= box.minX - 2 && icx <= box.maxX + 2 && icz >= box.minZ - 2 && icz <= box.maxZ + 2;
    }).map((item) => item.id);
    return { name: (hits.length ? hits : [ranked[0].id]).join("+"), mesh };
  });
}

function clipToField(mesh: Mesh, field: Float32Array, ox: number, oz: number, nx: number, nz: number): Mesh {
  const sample = (x: number, z: number) => {
    const fx = x - ox, fz = z - oz;
    const x0 = Math.floor(fx), z0 = Math.floor(fz);
    if (x0 < 0 || z0 < 0 || x0 >= nx - 1 || z0 >= nz - 1) return 0;
    const tx = fx - x0, tz = fz - z0;
    const i = x0 + nx * z0;
    return field[i] * (1 - tx) * (1 - tz) + field[i + 1] * tx * (1 - tz) + field[i + nx] * (1 - tx) * tz + field[i + nx + 1] * tx * tz;
  };
  const positions: number[] = [];
  const indices: number[] = [];
  const weld = new Map<string, number>();
  const p = mesh.positions;
  const add = (x: number, y: number, z: number) => {
    const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
    const found = weld.get(key);
    if (found !== undefined) return found;
    const id = positions.length / 3;
    weld.set(key, id);
    positions.push(x, y, z);
    return id;
  };
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const vs = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
    const s = vs.map((v) => sample(p[v * 3], p[v * 3 + 2]));
    const inside = vs.map((_, i) => s[i] >= 0.5);
    const keep = inside.reduce((sum, on) => sum + (on ? 1 : 0), 0);
    if (keep === 0) continue;
    if (keep === 3) {
      const a = add(p[vs[0] * 3], p[vs[0] * 3 + 1], p[vs[0] * 3 + 2]);
      const b = add(p[vs[1] * 3], p[vs[1] * 3 + 1], p[vs[1] * 3 + 2]);
      const c = add(p[vs[2] * 3], p[vs[2] * 3 + 1], p[vs[2] * 3 + 2]);
      indices.push(a, b, c);
      continue;
    }
    const poly: number[] = [];
    for (let e = 0; e < 3; e += 1) {
      const a = e, b = (e + 1) % 3;
      if (inside[a]) poly.push(add(p[vs[a] * 3], p[vs[a] * 3 + 1], p[vs[a] * 3 + 2]));
      if (inside[a] !== inside[b]) {
        const denom = s[b] - s[a] || 1e-6;
        const u = (0.5 - s[a]) / denom;
        const va = vs[a] * 3, vb = vs[b] * 3;
        poly.push(add(p[va] + (p[vb] - p[va]) * u, p[va + 1] + (p[vb + 1] - p[va + 1]) * u, p[va + 2] + (p[vb + 2] - p[va + 2]) * u));
      }
    }
    for (let i = 1; i < poly.length - 1; i += 1) indices.push(poly[0], poly[i], poly[i + 1]);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function shellLoops(mesh: Mesh) {
  const count = new Map<string, number>();
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const tri = [ix[i], ix[i + 1], ix[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  let boundary = 0;
  for (const value of count.values()) if (value === 1) boundary += 1;
  return { boundaryEdges: boundary, openShell: boundary > 0 };
}

function decimate(mesh: Mesh, cell: number): Mesh {
  const bins = new Map<string, number>();
  const p = mesh.positions;
  const ix = mesh.indices;
  const acc: number[][] = [];
  const map = new Int32Array(p.length / 3);
  map.fill(-1);
  for (let i = 0; i < ix.length; i += 3) {
    for (const v of [ix[i], ix[i + 1], ix[i + 2]]) {
      if (map[v] >= 0) continue;
      const key = `${Math.round(p[v * 3] / cell)},${Math.round(p[v * 3 + 1] / cell)},${Math.round(p[v * 3 + 2] / cell)}`;
      let id = bins.get(key);
      if (id === undefined) { id = acc.length; bins.set(key, id); acc.push([0, 0, 0, 0]); }
      acc[id][0] += p[v * 3]; acc[id][1] += p[v * 3 + 1]; acc[id][2] += p[v * 3 + 2]; acc[id][3] += 1;
      map[v] = id;
    }
  }
  const positions = new Float32Array(acc.length * 3);
  for (let i = 0; i < acc.length; i += 1) {
    positions[i * 3] = acc[i][0] / acc[i][3];
    positions[i * 3 + 1] = acc[i][1] / acc[i][3];
    positions[i * 3 + 2] = acc[i][2] / acc[i][3];
  }
  const faces: number[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < ix.length; i += 3) {
    const a = map[ix[i]], b = map[ix[i + 1]], c = map[ix[i + 2]];
    if (a === b || b === c || c === a) continue;
    const key = [a, b, c].sort((x, y) => x - y).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    faces.push(a, b, c);
  }
  return { positions, indices: Uint32Array.from(faces) };
}

function footprintField(cluster: Mesh, polys: { points: { x: number; z: number }[] }[]) {
  const box = boundsOf(cluster);
  for (const poly of polys) for (const point of poly.points) {
    box.minX = Math.min(box.minX, point.x); box.maxX = Math.max(box.maxX, point.x);
    box.minZ = Math.min(box.minZ, point.z); box.maxZ = Math.max(box.maxZ, point.z);
  }
  const ox = Math.floor(box.minX - 28);
  const oz = Math.floor(box.minZ - 28);
  const nx = Math.ceil(box.maxX + 28) - ox + 2;
  const nz = Math.ceil(box.maxZ + 28) - oz + 2;
  const hard = new Uint8Array(nx * nz);
  const p = cluster.positions;
  for (let i = 0; i < p.length; i += 3) {
    const x = Math.round(p[i] - ox), z = Math.round(p[i + 2] - oz);
    if (x > 0 && z > 0 && x < nx - 1 && z < nz - 1) hard[x + nx * z] = 1;
  }
  for (const poly of polys) {
    for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
      if (pointInPoly(ox + x, oz + z, poly.points)) hard[x + nx * z] = 1;
    }
  }
  const grown = dilateMask(hard, nx, nz, 20);
  const field = blurMask(grown, nx, nz, 3);
  return { ox, oz, nx, nz, field };
}

export async function buildEnclosure(
  cluster: Mesh,
  polys: { points: { x: number; z: number }[] }[],
  source?: { positions: Float32Array; indices: Uint32Array; version: string; status: string; hash: string },
) {
  const configured = source ? null : loadBoundary();
  const skin = source ?? configured;
  if (!skin) throw new Error("No boundary skin.");
  const field = footprintField(cluster, polys);
  log(`enclosure clip grid ${field.nx}x${field.nz}`);
  const inner = clipToField(skin, field.field, field.ox, field.oz, field.nx, field.nz);
  const configPath = source ? "" : readBoundaryIdentity().path.replace(/\\/g, "/");
  const sibling = source ? "" : join(process.cwd(), configPath, "..", "exterior.bin");
  let outer: Mesh | null = null;
  if (!source && existsSync(sibling) && sibling.replace(/\\/g, "/").endsWith("exterior.bin")) {
    outer = clipToField(readBin(sibling), field.field, field.ox, field.oz, field.nx, field.nz);
    log(`outer skin clipped from the sibling exterior.bin, ${outer.indices.length / 3} triangles`);
  } else log("no outer skin beside the configured boundary");
  const shell = outer && outer.indices.length ? mergeMeshes([inner, outer]) : inner;
  await writeObj(join(outDir, "stage-1-enclosure.obj"), shell);
  let ghost = shell;
  for (const cell of [3, 4, 6, 8]) {
    ghost = decimate(shell, cell);
    const probe = `v ${ghost.positions.length}\nf ${ghost.indices.length}\n`;
    const bytes = ghost.positions.length * 18 + ghost.indices.length * 8;
    log(`skin ghost cell ${cell} ft, about ${(bytes / 1048576).toFixed(2)} MB`);
    if (bytes < 900_000) break;
  }
  await writeObj(join(outDir, "skin-ghost.obj"), ghost);
  let ghostBytes = readFileSync(join(outDir, "skin-ghost.obj")).length;
  if (ghostBytes > 1_000_000) {
    ghost = decimate(shell, 8);
    await writeObj(join(outDir, "skin-ghost.obj"), ghost);
    ghostBytes = readFileSync(join(outDir, "skin-ghost.obj")).length;
  }
  log(`skin ghost file ${(ghostBytes / 1048576).toFixed(2)} MB`);
  const loops = shellLoops(shell);
  const ghostLoops = shellLoops(ghost);
  log(`enclosure boundary edges ${loops.boundaryEdges}; ghost boundary edges ${ghostLoops.boundaryEdges}`);
  return { shell, ghost, loops, ghostLoops, usedOuter: Boolean(outer && outer.indices.length), identity: { version: skin.version, status: skin.status, hash: skin.hash } };
}

function saveMask(mask: Mask, roomCells: number, marginCells: number, pieces: number) {
  writeFileSync(join(outDir, "floor-mask.json"), JSON.stringify({
    ox: mask.ox, oz: mask.oz, nx: mask.nx, nz: mask.nz,
    cells: Buffer.from(mask.cells).toString("base64"),
    roomCells, marginCells, pieces,
  }));
}

function loadMask(): Mask & { roomCells: number; marginCells: number; pieces: number } {
  const body = JSON.parse(readFileSync(join(outDir, "floor-mask.json"), "utf8")) as {
    ox: number; oz: number; nx: number; nz: number; cells: string; roomCells: number; marginCells: number; pieces: number;
  };
  return { ...body, cells: new Uint8Array(Buffer.from(body.cells, "base64")) };
}

function plateMesh(mask: Mask): Mesh {
  const { ox, oz, nx, nz, cells } = mask;
  const positions: number[] = [];
  const indices: number[] = [];
  const vid = new Int32Array(nx * nz * 2);
  vid.fill(-1);
  const use = (x: number, z: number, top: number) => {
    const slot = (x + nx * z) * 2 + top;
    if (vid[slot] >= 0) return vid[slot];
    const id = positions.length / 3;
    vid[slot] = id;
    positions.push(ox + x, top ? 0 : -2.5, oz + z);
    return id;
  };
  for (let z = 0; z < nz - 1; z += 1) for (let x = 0; x < nx - 1; x += 1) {
    if (!cells[x + nx * z] || !cells[x + 1 + nx * z] || !cells[x + nx * (z + 1)] || !cells[x + 1 + nx * (z + 1)]) continue;
    const a = use(x, z, 1), b = use(x + 1, z, 1), c = use(x + 1, z + 1, 1), d = use(x, z + 1, 1);
    indices.push(a, d, b, b, d, c);
    const e = use(x, z, 0), f = use(x + 1, z, 0), g = use(x + 1, z + 1, 0), h = use(x, z + 1, 0);
    indices.push(e, f, h, f, g, h);
  }
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!cells[x + nx * z]) continue;
    const side = (x1: number, z1: number, outward: number) => {
      if (x1 < 0 || z1 < 0 || x1 >= nx || z1 >= nz || cells[x1 + nx * z1]) return;
      const t0 = use(x, z, 1), t1 = use(x1, z1, 1), b0 = use(x, z, 0), b1 = use(x1, z1, 0);
      if (outward > 0) indices.push(t0, b0, t1, t1, b0, b1);
      else indices.push(t1, b0, t0, t1, b1, b0);
    };
    side(x + 1, z, 1); side(x - 1, z, -1); side(x, z + 1, -1); side(x, z - 1, 1);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function componentsCount(cells: Uint8Array, nx: number, nz: number) {
  const seen = new Uint8Array(cells.length);
  let pieces = 0;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    const start = x + nx * z;
    if (!cells[start] || seen[start]) continue;
    pieces += 1;
    const queue = [start];
    seen[start] = 1;
    for (let q = 0; q < queue.length; q += 1) {
      const i = queue[q];
      const cx = i % nx, cz = Math.floor(i / nx);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const xx = cx + dx, zz = cz + dz;
        if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
        const j = xx + nx * zz;
        if (!cells[j] || seen[j]) continue;
        seen[j] = 1; queue.push(j);
      }
    }
  }
  return pieces;
}

export async function buildFloor(walls: Mesh, polys: { points: { x: number; z: number }[] }[]) {
  const box = boundsOf(walls);
  const ox = Math.floor(box.minX - 20), oz = Math.floor(box.minZ - 20);
  const nx = Math.ceil(box.maxX + 20) - ox + 2, nz = Math.ceil(box.maxZ + 20) - oz + 2;
  const seed = new Uint8Array(nx * nz);
  const p = walls.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 1] > 8) continue;
    const x = Math.round(p[i] - ox), z = Math.round(p[i + 2] - oz);
    if (x > 1 && z > 1 && x < nx - 2 && z < nz - 2) seed[x + nx * z] = 1;
  }
  let plate = dilateMask(seed, nx, nz, 12);
  const erode = (src: Uint8Array, radius: number) => {
    const next = new Uint8Array(src.length);
    for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
      if (!src[x + nx * z]) continue;
      let on = 1;
      for (let dz = -radius; dz <= radius && on; dz += 1) for (let dx = -radius; dx <= radius; dx += 1) {
        if (dx * dx + dz * dz > radius * radius) continue;
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= nx || zz >= nz || !src[xx + nx * zz]) on = 0;
      }
      next[x + nx * z] = on;
    }
    return next;
  };
  plate = dilateMask(erode(plate, 3), nx, nz, 3);
  let roomCells = 0;
  for (const poly of polys) {
    for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
      if (!pointInPoly(ox + x, oz + z, poly.points)) continue;
      if (!plate[x + nx * z]) roomCells += 1;
      plate[x + nx * z] = 1;
    }
  }
  let pieces = componentsCount(plate, nx, nz);
  let bridge = 0;
  while (pieces > 1 && bridge < 24) {
    plate = dilateMask(plate, nx, nz, 1);
    plate = dilateMask(erode(plate, 1), nx, nz, 1);
    bridge += 1;
    pieces = componentsCount(plate, nx, nz);
  }
  let marginCells = 0;
  roomCells = 0;
  for (let z = 0; z < nz; z += 1) for (let x = 0; x < nx; x += 1) {
    if (!plate[x + nx * z]) continue;
    const inside = polys.some((poly) => pointInPoly(ox + x, oz + z, poly.points));
    if (inside) roomCells += 1;
    else marginCells += 1;
  }
  const mask = { ox, oz, nx, nz, cells: plate };
  saveMask(mask, roomCells, marginCells, pieces);
  const mesh = plateMesh(mask);
  await writeObj(join(outDir, "stage-4-floor.obj"), mesh);
  log(`floor ${roomCells + marginCells} sq ft, room polygons ${roomCells}, margin ${marginCells}, pieces ${pieces}, bridge ${bridge} ft`);
  return { mesh, roomCells, marginCells, pieces, bridge, area: roomCells + marginCells };
}

function skinBins(skin: Float32Array) {
  const bins = new Map<string, number[]>();
  for (let i = 0; i < skin.length; i += 3) {
    const key = `${Math.floor(skin[i] / 4)},${Math.floor(skin[i + 1] / 4)},${Math.floor(skin[i + 2] / 4)}`;
    const list = bins.get(key);
    if (list) list.push(skin[i], skin[i + 1], skin[i + 2]);
    else bins.set(key, [skin[i], skin[i + 1], skin[i + 2]]);
  }
  return bins;
}

function nearSkin(bins: Map<string, number[]>, x: number, y: number, z: number) {
  const cx = Math.floor(x / 4), cy = Math.floor(y / 4), cz = Math.floor(z / 4);
  let best = 99;
  for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
    const list = bins.get(`${cx + dx},${cy + dy},${cz + dz}`);
    if (!list) continue;
    for (let i = 0; i < list.length; i += 3) best = Math.min(best, Math.hypot(list[i] - x, list[i + 1] - y, list[i + 2] - z));
  }
  return best;
}

export function recheckFloor(skin: Float32Array) {
  const mask = loadMask();
  const bins = skinBins(skin);
  let close = 0;
  let kept = 0;
  for (let z = 0; z < mask.nz; z += 1) for (let x = 0; x < mask.nx; x += 1) {
    if (!mask.cells[x + mask.nx * z]) continue;
    kept += 1;
    if (nearSkin(bins, mask.ox + x, 0, mask.oz + z) < 3) close += 1;
  }
  log(`stage 4 footprint recheck: ${close} of ${kept} sq ft sit under 3 ft from the current inner skin. The floor mesh was not rewritten.`);
  return { close, kept };
}

function stampClearance(field: Field, sdf: Float32Array, skin: Float32Array, gap: number) {
  const minX = field.ox - 1, maxX = field.ox + field.nx * 0.5 + 1;
  const minY = field.oy - 1, maxY = field.oy + field.ny * 0.5 + 1;
  const minZ = field.oz - 1, maxZ = field.oz + field.nz * 0.5 + 1;
  for (let i = 0; i < skin.length; i += 3) {
    const x = skin[i], y = skin[i + 1], z = skin[i + 2];
    if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) continue;
    const cx = Math.round((x - field.ox) / 0.5);
    const cy = Math.round((y - field.oy) / 0.5);
    const cz = Math.round((z - field.oz) / 0.5);
    const reach = Math.ceil((gap + 1) / 0.5);
    for (let dz = -reach; dz <= reach; dz += 1) for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
      const xx = cx + dx, yy = cy + dy, zz = cz + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= field.nx || yy >= field.ny || zz >= field.nz) continue;
      const d = Math.hypot(x - (field.ox + xx * 0.5), y - (field.oy + yy * 0.5), z - (field.oz + zz * 0.5));
      if (d > gap + 1) continue;
      const index = xx + field.nx * (yy + field.ny * zz);
      sdf[index] = Math.max(sdf[index], gap - d);
    }
  }
}

function dilateBand(mask: Uint8Array, field: Field, radius: number) {
  const next = new Uint8Array(mask.length);
  const { nx, ny } = field;
  for (let i = 0; i < mask.length; i += 1) {
    if (!mask[i]) continue;
    const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny));
    for (let dz = -radius; dz <= radius; dz += 1) for (let dy = -radius; dy <= radius; dy += 1) for (let dx = -radius; dx <= radius; dx += 1) {
      if (dx * dx + dy * dy + dz * dz > radius * radius) continue;
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= field.nx || yy >= field.ny || zz >= field.nz) continue;
      next[xx + nx * (yy + ny * zz)] = 1;
    }
  }
  return next;
}

export function fitMesh(mesh: Mesh, skin: Float32Array) {
  const before = meshVolume(mesh);
  const field = buildSdf(mesh);
  const cut = Float32Array.from(field.sdf);
  stampClearance(field, cut, skin, 3);
  const seed = new Uint8Array(cut.length);
  for (let i = 0; i < cut.length; i += 1) if (Math.abs(cut[i] - field.sdf[i]) > 0.05) seed[i] = 1;
  const band = dilateBand(seed, field, 6);
  const blurred = blurSeparable(cut, field.nx, field.ny, field.nz, 3);
  for (let i = 0; i < blurred.length; i += 1) if (!band[i]) blurred[i] = field.sdf[i];
  const meshOut = surfaceNets(field, blurred);
  return { mesh: meshOut, before, after: meshVolume(meshOut) };
}

function trimFloor(skin: Float32Array) {
  const mask = loadMask();
  const bins = skinBins(skin);
  const cut = new Uint8Array(mask.cells);
  for (let z = 0; z < mask.nz; z += 1) for (let x = 0; x < mask.nx; x += 1) {
    if (!cut[x + mask.nx * z]) continue;
    if (nearSkin(bins, mask.ox + x, 0, mask.oz + z) < 3) cut[x + mask.nx * z] = 0;
  }
  const changed = new Uint8Array(cut.length);
  for (let i = 0; i < cut.length; i += 1) if (mask.cells[i] && !cut[i]) changed[i] = 1;
  const band = dilateMask(changed, mask.nx, mask.nz, 3);
  const soft = blurMask(cut, mask.nx, mask.nz, 3);
  for (let i = 0; i < cut.length; i += 1) {
    if (!band[i]) cut[i] = mask.cells[i];
    else cut[i] = soft[i] >= 0.5 ? 1 : 0;
  }
  let area = 0;
  for (let i = 0; i < cut.length; i += 1) if (cut[i]) area += 1;
  return { mesh: plateMesh({ ...mask, cells: cut }), area };
}

type Gap = { cells: number[]; x: number; z: number; y0: number; y1: number; wallTop: number; width: number; height: number; circularity: number };

function gapsOf(field: Field, sdf: Float32Array): Gap[] {
  const { nx, ny, nz, ox, oy, oz } = field;
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const solid = (x: number, y: number, z: number) => sdf[at(x, y, z)] < 0;
  const under = new Float32Array(nx * nz);
  const top = new Float32Array(nx * nz);
  const hole = new Uint8Array(nx * nz);
  const hole0 = new Float32Array(nx * nz);
  const hole1 = new Float32Array(nx * nz);
  for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
    let first = -1;
    let last = -1;
    for (let y = 1; y < ny - 1; y += 1) if (solid(x, y, z)) { if (first < 0) first = y; last = y; }
    if (first < 0) continue;
    const column = x + nx * z;
    top[column] = oy + last * 0.5;
    const base = oy + first * 0.5;
    if (base > 1.2) under[column] = base;
    let open = false, start = 0;
    for (let y = first + 1; y < ny - 1; y += 1) {
      const isSolid = solid(x, y, z);
      if (!isSolid && !open) { open = true; start = y; }
      if (isSolid && open) {
        const low = oy + start * 0.5, high = oy + y * 0.5;
        if (high - low >= 2 && low >= 2) { hole[column] = 1; hole0[column] = low; hole1[column] = high; }
        open = false;
      }
    }
  }
  const seen = new Uint8Array(nx * nz);
  const gaps: Gap[] = [];
  const gather = (accept: (c: number) => boolean, lowOf: (c: number) => number, highOf: (c: number) => number, cellsOf: (x: number, z: number) => number[]) => {
    for (let z = 1; z < nz - 1; z += 1) for (let x = 1; x < nx - 1; x += 1) {
      const start = x + nx * z;
      if (seen[start] || !accept(start)) continue;
      const queue = [start];
      seen[start] = 1;
      const cols: number[] = [];
      let minX = x, maxX = x, minZ = z, maxZ = z, sx = 0, sz = 0, y0 = Infinity, y1 = -Infinity, wallTop = 0;
      for (let q = 0; q < queue.length; q += 1) {
        const c = queue[q];
        const cx = c % nx, cz = Math.floor(c / nx);
        cols.push(c);
        sx += ox + cx * 0.5; sz += oz + cz * 0.5;
        y0 = Math.min(y0, lowOf(c)); y1 = Math.max(y1, highOf(c)); wallTop = Math.max(wallTop, top[c]);
        minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); minZ = Math.min(minZ, cz); maxZ = Math.max(maxZ, cz);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const n = cx + dx + nx * (cz + dz);
          if (cx + dx < 0 || cz + dz < 0 || cx + dx >= nx || cz + dz >= nz || seen[n] || !accept(n)) continue;
          seen[n] = 1; queue.push(n);
        }
      }
      if (cols.length < 6 || Math.max(maxX - minX, maxZ - minZ) * 0.5 > 80) continue;
      let perimeter = 0;
      const member = new Uint8Array(nx * nz);
      for (const c of cols) member[c] = 1;
      for (const c of cols) {
        const cx = c % nx, cz = Math.floor(c / nx);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (!member[cx + dx + nx * (cz + dz)]) perimeter += 0.5;
      }
      const area = cols.length * 0.25;
      const cells: number[] = [];
      for (const c of cols) cells.push(...cellsOf(c % nx, Math.floor(c / nx)));
      gaps.push({
        cells, x: sx / cols.length, z: sz / cols.length, y0, y1, wallTop,
        width: Math.max(Math.min(maxX - minX, maxZ - minZ) * 0.5, Math.sqrt(area)),
        height: y1 - y0,
        circularity: perimeter > 0 ? Math.min(1, (4 * Math.PI * area) / (perimeter * perimeter)) : 0,
      });
    }
  };
  gather((c) => under[c] >= 2, () => 0, (c) => under[c], (x, z) => {
    const list: number[] = [];
    for (let y = 1; y < ny - 1 && oy + y * 0.5 <= under[x + nx * z]; y += 1) if (!solid(x, y, z)) list.push(at(x, y, z));
    return list;
  });
  gather((c) => hole[c] === 1, (c) => hole0[c], (c) => hole1[c], (x, z) => {
    const list: number[] = [];
    const c = x + nx * z;
    for (let y = 1; y < ny - 1; y += 1) {
      const wy = oy + y * 0.5;
      if (wy < hole0[c] || wy > hole1[c] || solid(x, y, z)) continue;
      list.push(at(x, y, z));
    }
    return list;
  });
  return gaps;
}

function materialBehindFt(field: Field, sdf: Float32Array, cells: number[]) {
  const { nx, ny, nz } = field;
  let minRun = 99;
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
  for (let n = 0; n < cells.length; n += 8) {
    const cell = cells[n];
    const x = cell % nx, y = Math.floor(cell / nx) % ny, z = Math.floor(cell / (nx * ny));
    for (const [dx, dy, dz] of dirs) {
      let xx = x + dx, yy = y + dy, zz = z + dz, run = 0;
      if (xx < 1 || yy < 1 || zz < 1 || xx >= nx - 1 || yy >= ny - 1 || zz >= nz - 1) continue;
      if (sdf[xx + nx * (yy + ny * zz)] >= 0) continue;
      while (run < 8 && xx > 0 && yy > 0 && zz > 0 && xx < nx - 1 && yy < ny - 1 && zz < nz - 1 && sdf[xx + nx * (yy + ny * zz)] < 0) {
        run += 1; xx += dx; yy += dy; zz += dz;
      }
      if (run > 0) minRun = Math.min(minRun, run);
    }
  }
  return minRun * 0.5;
}

function looseAndSlivers(field: Field, sdf: Float32Array) {
  const { nx, ny, nz } = field;
  const seen = new Uint8Array(sdf.length);
  const notes: string[] = [];
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  for (let z = 1; z < nz - 1; z += 1) for (let y = 1; y < ny - 1; y += 1) for (let x = 1; x < nx - 1; x += 1) {
    const start = at(x, y, z);
    if (seen[start] || sdf[start] >= 0) continue;
    const queue = [start];
    seen[start] = 1;
    const cells: number[] = [];
    let minX = x, maxX = x, minZ = z, maxZ = z;
    for (let q = 0; q < queue.length; q += 1) {
      const i = queue[q];
      cells.push(i);
      const ix = i % nx, iy = Math.floor(i / nx) % ny, iz = Math.floor(i / (nx * ny));
      minX = Math.min(minX, ix); maxX = Math.max(maxX, ix); minZ = Math.min(minZ, iz); maxZ = Math.max(maxZ, iz);
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
        const xx = ix + dx, yy = iy + dy, zz = iz + dz;
        if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) continue;
        const j = at(xx, yy, zz);
        if (seen[j] || sdf[j] >= 0) continue;
        seen[j] = 1; queue.push(j);
      }
    }
    const volume = cells.length * 0.125;
    const thin = Math.min(maxX - minX, maxZ - minZ) * 0.5 < 2 && cells.length > 8 && cells.length < 8000;
    if (volume < 20 && cells.length < 4000) {
      for (const cell of cells) sdf[cell] = 0.4;
      notes.push(`removed a loose piece of ${volume.toFixed(1)} cu ft`);
    } else if (thin) {
      for (const cell of cells) {
        const ix = cell % nx, iy = Math.floor(cell / nx) % ny, iz = Math.floor(cell / (nx * ny));
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const j = at(ix + dx, iy, iz + dz);
          if (sdf[j] > 0) sdf[j] = -0.45;
        }
      }
      notes.push(`thickened a sliver ${((maxX - minX) * 0.5).toFixed(1)} by ${((maxZ - minZ) * 0.5).toFixed(1)} ft`);
    }
  }
  return notes;
}

function segmentDistance(x: number, z: number, branches: { x0: number; z0: number; x1: number; z1: number }[]) {
  let best = Infinity, index = -1;
  for (let i = 0; i < branches.length; i += 1) {
    const b = branches[i];
    const dx = b.x1 - b.x0, dz = b.z1 - b.z0;
    const t = Math.max(0, Math.min(1, ((x - b.x0) * dx + (z - b.z0) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(x - (b.x0 + dx * t), z - (b.z0 + dz * t));
    if (d < best) { best = d; index = i; }
  }
  return { distance: best, index };
}

function routes() {
  const roomsHere = roomPolygons();
  const arrival = JSON.parse(readFileSync(join(process.cwd(), "data", "skill5", "herald-arrival-v1.json"), "utf8")) as {
    iterations: { id: string; branches?: { x0: number; z0: number; x1: number; z1: number }[] }[];
  };
  const found = arrival.iterations.find((item) => item.id === "batch-mwwzqgz2-tip-pocket-22010011");
  const branches = [...(found?.branches ?? [])];
  const networkCount = found?.branches?.length ?? 0;
  const centroids = new Map<string, { x: number; z: number; n: number }>();
  for (const poly of roomsHere.polys) {
    const row = centroids.get(poly.name) ?? { x: 0, z: 0, n: 0 };
    for (const point of poly.points) { row.x += point.x; row.z += point.z; row.n += 1; }
    centroids.set(poly.name, row);
  }
  const centers = [...centroids.entries()].map(([name, total]) => ({ name, x: total.x / total.n, z: total.z / total.n }));
  for (let i = 0; i < centers.length; i += 1) for (let j = i + 1; j < centers.length; j += 1) branches.push({ x0: centers[i].x, z0: centers[i].z, x1: centers[j].x, z1: centers[j].z });
  return { branches, networkCount, polys: roomsHere.polys, source: networkCount ? "network" : "fallback" };
}

function carveOpenings(name: string, mesh: Mesh, routePack: ReturnType<typeof routes>) {
  const field = buildSdf(mesh);
  const sdf = Float32Array.from(field.sdf);
  const gaps = gapsOf(field, sdf);
  const openings: Opening[] = [];
  const notes: string[] = [];
  const kept: Gap[] = [];
  for (const gap of gaps) {
    const here = routePack.polys.filter((poly) => pointInPoly(gap.x, gap.z, poly.points)).map((poly) => poly.name);
    const aside = routePack.polys.filter((poly) => pointInPoly(gap.x + 4, gap.z, poly.points) || pointInPoly(gap.x - 4, gap.z, poly.points)).map((poly) => poly.name);
    const involved = [...new Set([...here, ...aside])];
    const lab = involved.includes("Biological Research Lab");
    const route = segmentDistance(gap.x, gap.z, routePack.branches);
    const onRoute = route.distance < 15;
    const routeName = route.index < 0 ? "none" : route.index < routePack.networkCount ? `network branch ${route.index}` : `room link ${route.index - routePack.networkCount}`;
    const reaches = gap.y0 < 1.2;
    const round = gap.circularity > 0.85;
    let klass: Opening["klass"] = "closed";
    let reason = "smaller than a passage, niche, or window";
    let width = gap.width;
    let height = gap.height;
    if (round) reason = "near-circular opening closed";
    else if (reaches && onRoute && width >= 4 && height >= 7) {
      klass = "passage";
      reason = `floor opening on ${routeName}, ${route.distance.toFixed(1)} ft away`;
    } else if (reaches && onRoute && width >= 2.5 && height >= 5 && width + 1 >= 4 && height + 1 >= 7) {
      for (const cell of gap.cells) {
        const x = cell % field.nx, y = Math.floor(cell / field.nx) % field.ny, z = Math.floor(cell / (field.nx * field.ny));
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
          const xx = x + dx, yy = y + dy, zz = z + dz;
          if (xx < 0 || yy < 0 || zz < 0 || xx >= field.nx || yy >= field.ny || zz >= field.nz) continue;
          const j = xx + field.nx * (yy + field.ny * zz);
          if (sdf[j] > 0) sdf[j] = 0.15;
        }
      }
      width += 1; height += 1;
      klass = "passage";
      reason = `widened by 1 ft along ${routeName}; it was ${gap.width.toFixed(1)} by ${gap.height.toFixed(1)} ft`;
    } else if (reaches && onRoute) {
      reason = `route opening is ${width.toFixed(1)} ft by ${height.toFixed(1)} ft, too small to widen to 4 by 7, so it is closed`;
    } else if (!reaches && !lab && width > 3 && height > 2) {
      klass = "window";
      reason = "above the floor, wider than 3 ft, outside the enclosed lab";
    } else if (width >= 1.5 && height >= 1.2) {
      const behind = materialBehindFt(field, sdf, gap.cells);
      if (behind < 1.5) reason = `niche would leave ${behind.toFixed(1)} ft of material behind it, under 1.5 ft, so it is closed`;
      else {
        klass = "niche";
        reason = lab ? "Biological Research Lab allows doorways only, so this becomes a niche" : "blind pocket; it is not a passage";
      }
    }
    if (klass !== "passage" && klass !== "window") {
      for (const cell of gap.cells) {
        const y = field.oy + (Math.floor(cell / field.nx) % field.ny) * 0.5;
        const keep = klass === "niche" && y > 2.2 && y < 5.5;
        sdf[cell] = keep ? 0.2 : -0.55;
      }
    }
    if (klass === "niche") kept.push(gap);
    const lowWall = gap.wallTop < 7 ? ` Wall top is ${gap.wallTop.toFixed(1)} ft, under 7.` : "";
    openings.push({
      cluster: name, rooms: involved.length ? involved : ["unassigned"], klass, width, height, wallTop: gap.wallTop, y0: gap.y0,
      route: onRoute ? routeName : "none within 15 ft", reason: reason + lowWall, x: gap.x, z: gap.z,
    });
  }
  for (let i = 0; i < kept.length; i += 1) for (let j = i + 1; j < kept.length; j += 1) {
    const dist = Math.hypot(kept[i].x - kept[j].x, kept[i].z - kept[j].z);
    if (dist >= 3) continue;
    for (const cell of kept[j].cells) sdf[cell] = -0.55;
    notes.push(`${name}: removed a niche ${dist.toFixed(1)} ft from another`);
    const item = openings.find((opening) => opening.x === kept[j].x && opening.z === kept[j].z && opening.klass === "niche");
    if (item) { item.klass = "closed"; item.reason = `niche ${dist.toFixed(1)} ft from another, so it was closed`; }
  }
  notes.push(...looseAndSlivers(field, sdf).map((note) => `${name}: ${note}`));
  return { mesh: surfaceNets(field, sdf), openings, notes };
}

function cameras(mesh: Mesh) {
  const b = boundsOf(mesh);
  const center: [number, number, number] = [(b.minX + b.maxX) / 2, 8, (b.minZ + b.maxZ) / 2];
  const radius = Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) * 0.55;
  const perspective = lookCamera([center[0] + radius * 0.9, center[1] + radius * 0.55, center[2] + radius], center, [0, 1, 0], false, 520, 640, 420);
  const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 20);
  const plan = lookCamera([center[0], span, center[2]], center, [-1, 0, 0], true, (640 * 0.8) / span, 640, 420);
  plan.right = [-plan.right[0], -plan.right[1], -plan.right[2]];
  const walk = lookCamera([b.minX + span * 0.35, 5.5, b.minZ + span * 0.4], [center[0], 5.5, center[2]], [0, 1, 0], false, 520, 640, 420);
  return { perspective, plan, walk, bounds: b };
}

function fileHash(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

export async function rebuildFromBoundary(options?: {
  outDir?: string;
  skin?: { positions: Float32Array; indices: Uint32Array; version: string; status: string; hash: string };
  writeCatalogue?: boolean;
  skipEnclosure?: boolean;
}) {
  if (options?.outDir) outDir = options.outDir;
  mkdirSync(outDir, { recursive: true });
  const identity = options?.skin
    ? { version: options.skin.version, status: options.skin.status, hash: options.skin.hash, path: "" }
    : readBoundaryIdentity();
  log(`boundary ${identity.version} ${identity.status} ${identity.hash}`);
  const smooth = readObj(join(outDir, "stage-3-smooth.obj"));
  const clusters = readObj(join(outDir, "stage-2-clusters.obj"));
  const roomsHere = roomPolygons();
  log(`studio status ${roomsHere.studioStatus}, boundary ${JSON.stringify(roomsHere.studioBoundary)}, enclosed flag absent`);
  if (roomsHere.missing.length) log(`room polygons missing: ${roomsHere.missing.join(", ")}`);
  const enclosure = options?.skipEnclosure
    ? { shell: clusters, loops: { boundaryEdges: -1 }, ghostLoops: { boundaryEdges: -1 }, usedOuter: false, identity: options?.skin ?? readBoundaryIdentity() }
    : await buildEnclosure(clusters, roomsHere.polys, options?.skin);
  if (options?.skipEnclosure) log("enclosure and skin ghost left unchanged");
  const skin = options?.skin ?? loadBoundary();
  recheckFloor(skin.positions);
  const parts = namedParts(componentsOf(smooth));
  log(`smooth components ${parts.length}`);
  const fitted: { name: string; mesh: Mesh }[] = [];
  const volumeNotes: { name: string; before: number; after: number; deltaPct: number }[] = [];
  for (const part of parts) {
    log(`fit ${part.name}`);
    try {
      const result = fitMesh(part.mesh, skin.positions);
      const again = meshVolume(result.mesh);
      const deltaPct = result.before ? (100 * (again - result.before)) / result.before : 0;
      volumeNotes.push({ name: part.name, before: result.before, after: again, deltaPct });
      log(`  volume ${result.before.toFixed(0)} -> ${again.toFixed(0)} (${deltaPct.toFixed(1)}%)`);
      if (again < 1 || result.mesh.indices.length < 12) {
        log(`  removed a fragment of ${result.before.toFixed(1)} cu ft`);
        continue;
      }
      fitted.push({ name: part.name, mesh: result.mesh });
      if (deltaPct < -10) {
        const box = boundsOf(part.mesh);
        const center: [number, number, number] = [(box.minX + box.maxX) / 2, 6, (box.minZ + box.maxZ) / 2];
        const radius = Math.hypot(box.maxX - box.minX, box.maxZ - box.minZ) * 0.8;
        const cam = lookCamera([center[0] + radius, 8, center[2] + radius], center, [0, 1, 0], false, 480, 640, 420);
        const ground = groundGrid(box.minX - 6, box.maxX + 6, box.minZ - 6, box.maxZ + 6);
        writePng(join(outDir, `fit-cut-${part.name.replace(/[^\w.+-]+/g, "_")}.png`), 640, 420, renderShaded(640, 420, cam, safeDecimate(result.mesh, 0.7), safeDecimate(part.mesh, 0.7), ground));
      }
    } catch (error) {
      log(`  fit kept uncut ${error instanceof Error ? error.message : error}`);
      fitted.push({ name: part.name, mesh: part.mesh });
      volumeNotes.push({ name: part.name, before: meshVolume(part.mesh), after: meshVolume(part.mesh), deltaPct: 0 });
    }
  }
  const floor = trimFloor(skin.positions);
  log(`floor after skin trim ${floor.area} sq ft`);
  const stage5 = mergeMeshes([...fitted.map((part) => part.mesh), floor.mesh]);
  await writeObj(join(outDir, "stage-5-fit.obj"), stage5);
  const routePack = routes();
  log(`routes ${routePack.source} ${routePack.networkCount} branches plus ${routePack.branches.length - routePack.networkCount} room links`);
  const openings: Opening[] = [];
  const fragmentNotes: string[] = [];
  const opened: Mesh[] = [];
  for (const part of fitted) {
    log(`openings ${part.name}`);
    try {
      const carved = carveOpenings(part.name, part.mesh, routePack);
      opened.push(carved.mesh);
      openings.push(...carved.openings);
      fragmentNotes.push(...carved.notes);
    } catch (error) {
      log(`  openings kept ${error instanceof Error ? error.message : error}`);
      opened.push(part.mesh);
    }
  }
  const interior = mergeMeshes([...opened, floor.mesh]);
  await writeObj(join(outDir, "stage-6-openings.obj"), interior);
  await writeObj(join(outDir, "stage-7-complete.obj"), interior);
  writeFileSync(join(outDir, "openings.json"), JSON.stringify(openings, null, 2));
  writeFileSync(join(outDir, "fit-volumes.json"), JSON.stringify(volumeNotes, null, 2));
  writeFileSync(join(outDir, "fragments.json"), JSON.stringify(fragmentNotes, null, 2));
  const solids = [
    ["enclosure", enclosure.shell, true],
    ["clusters", clusters, false],
    ["smooth", smooth, false],
    ["floor", readObj(join(outDir, "stage-4-floor.obj")), false],
    ["fit", stage5, false],
    ["openings", interior, false],
    ["complete", interior, false],
  ] as const;
  for (const [name, mesh, shell] of solids) {
    if (shell && options?.skipEnclosure) { log("enclosure file unchanged"); continue; }
    if (shell) log(`${name} open shell, boundary edges ${enclosure.loops.boundaryEdges}`);
    else {
      const chains = [openChains(mesh, 4.01), openChains(mesh, 12.01), openChains(mesh, 24.01)];
      log(`${name} chains ${chains.join("/")}`);
    }
  }
  if (options?.writeCatalogue !== false) writeCatalogue({
    identity: enclosure.identity,
    floorArea: loadMask().roomCells + loadMask().marginCells,
    floorTrimmed: floor.area,
    openings,
    volumeNotes,
    fragmentNotes,
    usedOuter: enclosure.usedOuter,
    studio: roomsHere,
  });
  else writeFileSync(join(outDir, "summary.json"), JSON.stringify({
    boundary: enclosure.identity,
    floorArea: loadMask().roomCells + loadMask().marginCells,
    floorTrimmed: floor.area,
    volumeNotes,
    openings: openings.length,
    fragmentNotes,
  }, null, 2));
  const hashes = {
    enclosure: fileHash(join(outDir, "stage-1-enclosure.obj")),
    fit: fileHash(join(outDir, "stage-5-fit.obj")),
    openings: fileHash(join(outDir, "stage-6-openings.obj")),
    complete: fileHash(join(outDir, "stage-7-complete.obj")),
    ghost: fileHash(join(outDir, "skin-ghost.obj")),
  };
  log(`hashes ${JSON.stringify(hashes)}`);
  return { hashes, identity, openings, volumeNotes, fragmentNotes, floorArea: floor.area, enclosure };
}

function writeCatalogue(input: {
  identity: { version: string; status: string; hash: string };
  floorArea: number;
  floorTrimmed: number;
  openings: Opening[];
  volumeNotes: { name: string; deltaPct: number }[];
  fragmentNotes: string[];
  usedOuter: boolean;
  studio: { studioStatus: string; studioBoundary: unknown; missing: string[] };
}) {
  const chunkFile = join(process.cwd(), "data", "interpretation", "lab", "chunks.json");
  const data = JSON.parse(readFileSync(chunkFile, "utf8")) as { chunks: Record<string, unknown>[] };
  const current = data.chunks.find((item) => item.id === "chunk-1");
  if (!current) throw new Error("chunk-1 missing");
  if (!data.chunks.some((item) => item.id === "chunk-1-v2-legacy")) {
    const legacy = JSON.parse(JSON.stringify(current)) as { id: string; label: string };
    legacy.id = "chunk-1-v2-legacy";
    legacy.label = `${legacy.label} (v2)`;
    data.chunks.push(legacy);
  }
  const stamp = { version: input.identity.version, hash: input.identity.hash, status: input.identity.status };
  const passages = input.openings.filter((item) => item.klass === "passage").length;
  const niches = input.openings.filter((item) => item.klass === "niche").length;
  const windows = input.openings.filter((item) => item.klass === "window").length;
  const labels = [
    ["enclosure", "Enclosure", "shell", "The chunk's piece of the stand-in skin, clipped to the clusters and room polygons with a 20 ft margin.", true],
    ["clusters", "Clusters", "ghost", "17 picked clusters, the same closed mesh as chunk 1 v2 stage 1.", false],
    ["smooth", "Smooth", "ghost", "L1 carried to the floor, then the accepted SMOOTH-6. No skin trim.", false],
    ["floor", "Floor", "ghost", `One plate, top at y = 0, 2.5 ft thick, ${input.floorArea} sq ft before the skin trim.`, false],
    ["fit", "Fit to skin", "shell", "Walls and floor cut to 3 ft inside the inner skin, then the same blur only in a 3 ft band.", true],
    ["openings", "Openings", "shell", `${passages} passages, ${niches} niches, ${windows} windows. The lab keeps doorways and has no windows.`, true],
    ["complete", "Complete chunk", "shell", "The opened interior, with the enclosure drawn as a shell around it.", true],
  ] as const;
  const files = [
    "stage-1-enclosure.obj", "stage-2-clusters.obj", "stage-3-smooth.obj", "stage-4-floor.obj",
    "stage-5-fit.obj", "stage-6-openings.obj", "stage-7-complete.obj",
  ];
  current.rooms = rooms;
  current.clusterIds = ids;
  current.skinGhost = "data/interpretation/lab/chunk-1-v3/skin-ghost.obj";
  current.stages = labels.map(([id, label, skin, caption, depends], index) => ({
    id, label, skin,
    mesh: `data/interpretation/lab/chunk-1-v3/${files[index]}`,
    caption,
    dependsOnBoundary: depends,
    boundary: stamp,
    metrics: {
      partOfBuilding: rooms.join(", "),
      clusters: "17",
      levels: "1",
      floorArea: id === "floor" ? String(input.floorArea) : id === "fit" || id === "complete" ? String(input.floorTrimmed) : "",
      entrances: index >= 5 ? `${passages} passages, ${niches} niches, ${windows} windows` : "",
      narrowestRoute: "",
      resemblance: "",
      closedSolid: id === "enclosure" ? "no" : "yes",
      skinContact: depends ? "3 ft clearance target" : "",
    },
  }));
  writeFileSync(chunkFile, JSON.stringify(data, null, 2));
  writeFileSync(join(outDir, "summary.json"), JSON.stringify({
    boundary: stamp, usedOuter: input.usedOuter, studio: input.studio,
    floorArea: input.floorArea, floorTrimmed: input.floorTrimmed,
    volumeNotes: input.volumeNotes, fragmentNotes: input.fragmentNotes,
  }, null, 2));
}

async function drawAll(enclosure: Mesh) {
  const names = ["enclosure", "clusters", "smooth", "floor", "fit", "openings", "complete"];
  const files = [
    "stage-1-enclosure.obj", "stage-2-clusters.obj", "stage-3-smooth.obj", "stage-4-floor.obj",
    "stage-5-fit.obj", "stage-6-openings.obj", "stage-7-complete.obj",
  ];
  const meshes = files.map((file) => readObj(join(outDir, file)));
  const cams = cameras(meshes[2]);
  const ground = groundGrid(cams.bounds.minX - 20, cams.bounds.maxX + 20, cams.bounds.minZ - 20, cams.bounds.maxZ + 20);
  const show = meshes.map((mesh) => safeDecimate(mesh, 1.2));
  const skin = safeDecimate(enclosure, 1.6);
  for (let i = 0; i < show.length; i += 1) {
    const ghost = i === 0 ? null : skin;
    writePng(join(outDir, `${names[i]}-perspective.png`), 640, 420, renderShaded(640, 420, cams.perspective, show[i], ghost, ground));
    writePng(join(outDir, `${names[i]}-plan.png`), 640, 420, renderShaded(640, 420, cams.plan, show[i], ghost, ground));
    writePng(join(outDir, `${names[i]}-interior.png`), 640, 420, renderShaded(640, 420, cams.walk, show[i], ghost, ground));
    log(`drew ${names[i]}`);
  }
  writePng(join(outDir, "floor-with-walls-plan.png"), 640, 420, renderShaded(640, 420, cams.plan, show[3], show[2], ground));
}

async function full() {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "build.log"), "");
  if (!existsSync(join(outDir, "stage-3-smooth.obj"))) {
    copyFileSync(join(outDir, "stage-2-smooth.obj"), join(outDir, "stage-3-smooth.obj"));
  }
  if (!existsSync(join(outDir, "stage-2-clusters.obj"))) {
    copyFileSync(join(outDir, "stage-1-clusters.obj"), join(outDir, "stage-2-clusters.obj"));
  }
  const verify = JSON.parse(readFileSync(join(outDir, "verify.json"), "utf8")) as { name: string; hausdorff: number; mean: number }[];
  for (const row of verify) log(`verified ${row.name} hausdorff ${row.hausdorff.toFixed(3)} mean ${row.mean.toFixed(3)}`);
  if (verify.some((row) => row.hausdorff > 0.25)) throw new Error("SMOOTH-6 verification is over 0.25 ft");
  const roomsHere = roomPolygons();
  const floor = await buildFloor(readObj(join(outDir, "stage-3-smooth.obj")), roomsHere.polys);
  log(`untrimmed floor ${floor.area}`);
  const built = await rebuildFromBoundary();
  await drawAll(built.enclosure.shell);
  writeFileSync(join(outDir, "rebuild-baseline.json"), JSON.stringify(built.hashes, null, 2));
  log("done");
}

const entry = process.argv[1]?.replace(/\\/g, "/") ?? "";
if (entry.endsWith("chunk-1-v3/from-boundary.ts")) {
  full().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
