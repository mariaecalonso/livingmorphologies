/**
 * Independent check of the newest partner inner skin.
 * Reads the OBJ. Does not write it.
 */
import { createReadStream, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";

const objPath = join(process.cwd(), "data", "envelope", "handoff", "envelope-inner-skin-v1.obj");
const site = JSON.parse(readFileSync(join(process.cwd(), "data", "skill5", "herald-site.json"), "utf8")) as {
  site: { ring: [number, number][] };
};
const ring = site.site.ring;

function inside(x: number, z: number) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-12) + xi) hit = !hit;
  }
  return hit;
}

function ringDistance(x: number, z: number) {
  let best = Infinity;
  let at: [number, number] = [0, 0];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const ax = ring[j][0], az = ring[j][1], bx = ring[i][0], bz = ring[i][1];
    const dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    const px = ax + dx * t, pz = az + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) { best = d; at = [px, pz]; }
  }
  return { distance: best, at };
}

type Mesh = { positions: Float32Array; indices: Uint32Array };

async function readObj(file: string): Promise<Mesh> {
  const positions: number[] = [];
  const indices: number[] = [];
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.startsWith("v ")) {
      const p = line.split(/\s+/);
      positions.push(Number(p[1]), Number(p[2]), Number(p[3]));
    } else if (line.startsWith("f ")) {
      const p = line.trim().split(/\s+/).slice(1).map((item) => Number(item.split("/")[0]) - 1);
      if (p.length === 3) indices.push(p[0], p[1], p[2]);
      else for (let i = 1; i < p.length - 1; i += 1) indices.push(p[0], p[i], p[i + 1]);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function weld(mesh: Mesh) {
  const map = new Map<string, number>();
  const positions: number[] = [];
  const remap = new Int32Array(mesh.positions.length / 3);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const key = `${mesh.positions[i].toFixed(4)},${mesh.positions[i + 1].toFixed(4)},${mesh.positions[i + 2].toFixed(4)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      map.set(key, id);
      positions.push(mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]);
    }
    remap[i / 3] = id;
  }
  const indices = new Uint32Array(mesh.indices.length);
  for (let i = 0; i < mesh.indices.length; i += 1) indices[i] = remap[mesh.indices[i]];
  return { positions: Float32Array.from(positions), indices };
}

function edgesOf(indices: Uint32Array) {
  const count = new Map<string, number>();
  let degenerate = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (a === b || b === c || c === a) { degenerate += 1; continue; }
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      const key = u < v ? `${u},${v}` : `${v},${u}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  let boundary = 0, manifold = 0, nonManifold = 0, four = 0;
  for (const n of count.values()) {
    if (n === 1) boundary += 1;
    else if (n === 2) manifold += 1;
    else { nonManifold += 1; if (n === 4) four += 1; }
  }
  return { boundary, manifold, nonManifold, four, degenerate, unique: count.size };
}

function signedVolume(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  let volume = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    volume += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]);
    volume += p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]);
    volume += p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return volume / 6;
}

function triArea(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
  return 0.5 * Math.hypot(nx, ny, nz);
}

function parcelReport(mesh: Mesh) {
  const p = mesh.positions;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let outsideVerts = 0;
  let maxOut = 0;
  let maxAt = { x: 0, y: 0, z: 0, onto: [0, 0] as [number, number] };
  const outside = new Uint8Array(p.length / 3);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
    if (!inside(x, z)) {
      outside[i / 3] = 1;
      outsideVerts += 1;
      const d = ringDistance(x, z);
      if (d.distance > maxOut) { maxOut = d.distance; maxAt = { x, y, z, onto: d.at }; }
    }
  }
  let ringMinX = Infinity, ringMaxX = -Infinity, ringMinZ = Infinity, ringMaxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < ringMinX) ringMinX = x;
    if (x > ringMaxX) ringMaxX = x;
    if (z < ringMinZ) ringMinZ = z;
    if (z > ringMaxZ) ringMaxZ = z;
  }
  const ix = mesh.indices;
  let outsideArea = 0, insideArea = 0, crossing = 0, fullyOut = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t], b = ix[t + 1], c = ix[t + 2];
    const n = outside[a] + outside[b] + outside[c];
    const area = triArea(p[a * 3], p[a * 3 + 1], p[a * 3 + 2], p[b * 3], p[b * 3 + 1], p[b * 3 + 2], p[c * 3], p[c * 3 + 1], p[c * 3 + 2]);
    if (n === 0) insideArea += area;
    else if (n === 3) { outsideArea += area; fullyOut += 1; }
    else { outsideArea += area * (n / 3); crossing += 1; }
  }
  return {
    box: { minX, minY, minZ, maxX, maxY, maxZ },
    ringBox: { ringMinX, ringMaxX, ringMinZ, ringMaxZ },
    outsideVerts, maxOut, maxAt, outsideArea, insideArea, crossing, fullyOut,
  };
}

function intersects(mesh: Mesh, a: number, b: number) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const tri = (t: number) => {
    const i = t * 3;
    return [ix[i], ix[i + 1], ix[i + 2]].map((v) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]] as [number, number, number]);
  };
  const A = tri(a), B = tri(b);
  const sub = (u: [number, number, number], v: [number, number, number]): [number, number, number] => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const cross = (u: [number, number, number], v: [number, number, number]): [number, number, number] => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const dot = (u: [number, number, number], v: [number, number, number]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const n1 = cross(sub(A[1], A[0]), sub(A[2], A[0]));
  const d1 = [dot(n1, sub(B[0], A[0])), dot(n1, sub(B[1], A[0])), dot(n1, sub(B[2], A[0]))];
  if (d1.every((d) => d > 1e-6) || d1.every((d) => d < -1e-6)) return false;
  const n2 = cross(sub(B[1], B[0]), sub(B[2], B[0]));
  const d2 = [dot(n2, sub(A[0], B[0])), dot(n2, sub(A[1], B[0])), dot(n2, sub(A[2], B[0]))];
  if (d2.every((d) => d > 1e-6) || d2.every((d) => d < -1e-6)) return false;
  const dir = cross(n1, n2);
  if (Math.hypot(dir[0], dir[1], dir[2]) < 1e-9) return false;
  const axis = Math.abs(dir[0]) > Math.abs(dir[1]) && Math.abs(dir[0]) > Math.abs(dir[2]) ? 0 : Math.abs(dir[1]) > Math.abs(dir[2]) ? 1 : 2;
  const interval = (T: [number, number, number][], d: number[]) => {
    const proj = T.map((v) => v[axis]);
    const hits: number[] = [];
    for (let e = 0; e < 3; e += 1) {
      const f = (e + 1) % 3;
      if (d[e] === 0) hits.push(proj[e]);
      if ((d[e] > 0) !== (d[f] > 0) && d[e] !== d[f]) hits.push(proj[e] + (proj[f] - proj[e]) * (d[e] / (d[e] - d[f])));
    }
    if (!hits.length) return null;
    return [Math.min(...hits), Math.max(...hits)] as [number, number];
  };
  const i1 = interval(A, d2), i2 = interval(B, d1);
  if (!i1 || !i2) return false;
  return i1[0] <= i2[1] + 1e-5 && i2[0] <= i1[1] + 1e-5;
}

function findIntersections(mesh: Mesh, limit = 8) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const cell = 12;
  const bins = new Map<string, number[]>();
  const tris = ix.length / 3;
  const add = (key: string, t: number) => {
    const list = bins.get(key);
    if (list) list.push(t);
    else bins.set(key, [t]);
  };
  for (let t = 0; t < tris; t += 1) {
    const a = ix[t * 3], b = ix[t * 3 + 1], c = ix[t * 3 + 2];
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const v of [a, b, c]) {
      minX = Math.min(minX, p[v * 3]); maxX = Math.max(maxX, p[v * 3]);
      minY = Math.min(minY, p[v * 3 + 1]); maxY = Math.max(maxY, p[v * 3 + 1]);
      minZ = Math.min(minZ, p[v * 3 + 2]); maxZ = Math.max(maxZ, p[v * 3 + 2]);
    }
    const x0 = Math.floor(minX / cell), x1 = Math.floor(maxX / cell);
    const y0 = Math.floor(minY / cell), y1 = Math.floor(maxY / cell);
    const z0 = Math.floor(minZ / cell), z1 = Math.floor(maxZ / cell);
    for (let z = z0; z <= z1; z += 1) for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) add(`${x},${y},${z}`, t);
  }
  const hits: [number, number][] = [];
  const seen = new Set<string>();
  let tested = 0;
  for (const list of bins.values()) {
    if (list.length > 4000) continue;
    for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i], b = list[j];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ia = a * 3, ib = b * 3;
      const va = [ix[ia], ix[ia + 1], ix[ia + 2]];
      const vb = [ix[ib], ix[ib + 1], ix[ib + 2]];
      if (va.some((v) => vb.includes(v))) continue;
      tested += 1;
      if (intersects(mesh, a, b)) {
        hits.push([a, b]);
        if (hits.length >= limit) return { hits, tested, skippedDense: true };
      }
    }
  }
  return { hits, tested, skippedDense: false };
}

async function main() {
  console.log("reading");
  const raw = await readObj(objPath);
  console.log(`raw vertices ${raw.positions.length / 3} triangles ${raw.indices.length / 3}`);
  const mesh = weld(raw);
  console.log(`welded vertices ${mesh.positions.length / 3}`);
  const edge = edgesOf(mesh.indices);
  console.log(`edges boundary ${edge.boundary} nonManifold ${edge.nonManifold} of which four ${edge.four} degenerate ${edge.degenerate}`);
  const volume = signedVolume(mesh);
  console.log(`signed volume ${volume.toExponential(4)}`);
  const parcel = parcelReport(mesh);
  console.log(`outside area ${parcel.outsideArea.toFixed(1)} sq ft, max ${parcel.maxOut.toFixed(2)} ft at ${parcel.maxAt.x.toFixed(1)}, ${parcel.maxAt.y.toFixed(1)}, ${parcel.maxAt.z.toFixed(1)}`);
  console.log("intersections");
  const known = intersects(mesh, 30048, 30087);
  console.log(`named pair 30048 x 30087 ${known}`);
  const found = findIntersections(mesh);
  console.log(`found ${found.hits.length} tested ${found.tested}`);
  const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3-partner-v1");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "audit.json"), JSON.stringify({
    file: "data/envelope/handoff/envelope-inner-skin-v1.obj",
    rawVertices: raw.positions.length / 3,
    triangles: raw.indices.length / 3,
    weldedVertices: mesh.positions.length / 3,
    edge, volume, parcel, knownPairIntersects: known, intersections: found,
  }, null, 2));
  console.log("audit written");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
