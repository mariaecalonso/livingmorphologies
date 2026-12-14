/**
 * Repair partner-v1 (provisional) without editing the original OBJ.
 * Writes the unclipped and parcel-clipped copies under chunk-1-v3-partner-v1.
 */
import { createReadStream, createWriteStream, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { buildSdf, surfaceNets } from "../lib/interpretation/lab/walls-test-3/field-smooth";

const src = join(process.cwd(), "data", "envelope", "handoff", "envelope-inner-skin-v1.obj");
const outDir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3-partner-v1");
const site = JSON.parse(readFileSync(join(process.cwd(), "data", "skill5", "herald-site.json"), "utf8")) as {
  site: { ring: [number, number][] };
};
const ring = site.site.ring;

type Mesh = { positions: Float32Array; indices: Uint32Array };

function inside(x: number, z: number) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / ((zj - zi) || 1e-12) + xi) hit = !hit;
  }
  return hit;
}

function nearestBoundary(x: number, z: number) {
  let best = Infinity;
  let px = x, pz = z;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const ax = ring[j][0], az = ring[j][1], bx = ring[i][0], bz = ring[i][1];
    const dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / ((dx * dx + dz * dz) || 1)));
    const qx = ax + dx * t, qz = az + dz * t;
    const d = Math.hypot(x - qx, z - qz);
    if (d < best) { best = d; px = qx; pz = qz; }
  }
  return { distance: best, x: px, z: pz };
}

async function readObj(file: string): Promise<Mesh> {
  const positions: number[] = [];
  const indices: number[] = [];
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.charCodeAt(0) !== 118 && line.charCodeAt(0) !== 102) continue;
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

function edgeStats(indices: Uint32Array) {
  const count = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]];
    if (tri[0] === tri[1] || tri[1] === tri[2] || tri[2] === tri[0]) continue;
    for (let e = 0; e < 3; e += 1) {
      const u = tri[e], v = tri[(e + 1) % 3];
      const key = u < v ? `${u},${v}` : `${v},${u}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  }
  let boundary = 0, nonManifold = 0;
  for (const n of count.values()) {
    if (n === 1) boundary += 1;
    else if (n !== 2) nonManifold += 1;
  }
  return { boundary, nonManifold, edges: count.size };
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

function unzip(mesh: Mesh) {
  const triCount = mesh.indices.length / 3;
  const edgeTris = new Map<string, number[]>();
  const ix = mesh.indices;
  for (let t = 0; t < triCount; t += 1) {
    const tri = [ix[t * 3], ix[t * 3 + 1], ix[t * 3 + 2]];
    for (let e = 0; e < 3; e += 1) {
      const u = tri[e], v = tri[(e + 1) % 3];
      if (u === v) continue;
      const key = u < v ? `${u},${v}` : `${v},${u}`;
      const list = edgeTris.get(key);
      if (list) list.push(t);
      else edgeTris.set(key, [t]);
    }
  }
  const neighbors: number[][] = Array.from({ length: triCount }, () => []);
  for (const list of edgeTris.values()) {
    if (list.length !== 2) continue;
    neighbors[list[0]].push(list[1]);
    neighbors[list[1]].push(list[0]);
  }
  const comp = new Int32Array(triCount);
  comp.fill(-1);
  let components = 0;
  for (let t = 0; t < triCount; t += 1) {
    if (comp[t] >= 0) continue;
    const id = components;
    components += 1;
    const queue = [t];
    comp[t] = id;
    for (let q = 0; q < queue.length; q += 1) {
      for (const next of neighbors[queue[q]]) if (comp[next] < 0) { comp[next] = id; queue.push(next); }
    }
  }
  const positions = Array.from(mesh.positions);
  const indices = new Uint32Array(ix.length);
  const owner = new Int32Array(mesh.positions.length / 3);
  owner.fill(-1);
  const copyOf = new Map<string, number>();
  for (let t = 0; t < triCount; t += 1) {
    const c = comp[t];
    for (let k = 0; k < 3; k += 1) {
      const v = ix[t * 3 + k];
      const key = `${c},${v}`;
      let id = copyOf.get(key);
      if (id === undefined) {
        if (owner[v] < 0) { owner[v] = c; id = v; }
        else {
          id = positions.length / 3;
          positions.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
        }
        copyOf.set(key, id);
      }
      indices[t * 3 + k] = id;
    }
  }
  return { mesh: { positions: Float32Array.from(positions), indices }, components };
}

function bounds(mesh: Mesh) {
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

function triPoints(mesh: Mesh, t: number): [number, number, number][] {
  const p = mesh.positions;
  const ix = mesh.indices;
  return [0, 1, 2].map((k) => {
    const v = ix[t * 3 + k] * 3;
    return [p[v], p[v + 1], p[v + 2]] as [number, number, number];
  });
}

function intersects(A: [number, number, number][], B: [number, number, number][]) {
  const sub = (u: [number, number, number], v: [number, number, number]): [number, number, number] => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const cross = (u: [number, number, number], v: [number, number, number]): [number, number, number] => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const dot = (u: [number, number, number], v: [number, number, number]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const n1 = cross(sub(A[1], A[0]), sub(A[2], A[0]));
  const d1 = B.map((v) => dot(n1, sub(v, A[0])));
  if (d1.every((d) => d > 1e-5) || d1.every((d) => d < -1e-5)) return false;
  const n2 = cross(sub(B[1], B[0]), sub(B[2], B[0]));
  const d2 = A.map((v) => dot(n2, sub(v, B[0])));
  if (d2.every((d) => d > 1e-5) || d2.every((d) => d < -1e-5)) return false;
  const dir = cross(n1, n2);
  if (Math.hypot(dir[0], dir[1], dir[2]) < 1e-8) return false;
  const axis = Math.abs(dir[0]) >= Math.abs(dir[1]) && Math.abs(dir[0]) >= Math.abs(dir[2]) ? 0 : Math.abs(dir[1]) >= Math.abs(dir[2]) ? 1 : 2;
  const interval = (T: [number, number, number][], d: number[]) => {
    const hits: number[] = [];
    for (let e = 0; e < 3; e += 1) {
      const f = (e + 1) % 3;
      if (Math.abs(d[e]) <= 1e-5) hits.push(T[e][axis]);
      if ((d[e] > 0) !== (d[f] > 0)) hits.push(T[e][axis] + (T[f][axis] - T[e][axis]) * (d[e] / (d[e] - d[f] || 1e-9)));
    }
    if (hits.length < 2) return null;
    return [Math.min(...hits), Math.max(...hits)] as [number, number];
  };
  const i1 = interval(A, d2), i2 = interval(B, d1);
  if (!i1 || !i2) return false;
  return i1[0] <= i2[1] + 1e-4 && i2[0] <= i1[1] + 1e-4;
}

function findHits(mesh: Mesh, limit = 12) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const tris = ix.length / 3;
  const cell = 8;
  const bins = new Map<number, number[]>();
  const keyOf = (x: number, y: number, z: number) => (x + 512) + (y + 64) * 2048 + (z + 2048) * 2048 * 256;
  for (let t = 0; t < tris; t += 1) {
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let k = 0; k < 3; k += 1) {
      const v = ix[t * 3 + k] * 3;
      minX = Math.min(minX, p[v]); maxX = Math.max(maxX, p[v]);
      minY = Math.min(minY, p[v + 1]); maxY = Math.max(maxY, p[v + 1]);
      minZ = Math.min(minZ, p[v + 2]); maxZ = Math.max(maxZ, p[v + 2]);
    }
    for (let z = Math.floor(minZ / cell); z <= Math.floor(maxZ / cell); z += 1) {
      for (let y = Math.floor(minY / cell); y <= Math.floor(maxY / cell); y += 1) {
        for (let x = Math.floor(minX / cell); x <= Math.floor(maxX / cell); x += 1) {
          const key = keyOf(x, y, z);
          const list = bins.get(key);
          if (list) list.push(t);
          else bins.set(key, [t]);
        }
      }
    }
  }
  const hits: [number, number][] = [];
  let tested = 0;
  let dense = 0;
  for (const list of bins.values()) {
    if (list.length > 180) { dense += 1; continue; }
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      const va = [ix[a * 3], ix[a * 3 + 1], ix[a * 3 + 2]];
      const A = triPoints(mesh, a);
      for (let j = i + 1; j < list.length; j += 1) {
        const b = list[j];
        if (b < a) continue;
        const vb = [ix[b * 3], ix[b * 3 + 1], ix[b * 3 + 2]];
        if (va.some((v) => vb.includes(v))) continue;
        tested += 1;
        if (intersects(A, triPoints(mesh, b))) {
          hits.push([a, b]);
          if (hits.length >= limit) return { hits, tested, dense, stopped: true };
        }
      }
    }
  }
  return { hits, tested, dense, stopped: false };
}

function clipToParcel(mesh: Mesh) {
  let cx = 0, cz = 0;
  for (const [x, z] of ring) { cx += x; cz += z; }
  cx /= ring.length; cz /= ring.length;
  const positions = Float32Array.from(mesh.positions);
  let moved = 0, maxMove = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], z = positions[i + 2];
    if (inside(x, z)) continue;
    const near = nearestBoundary(x, z);
    let px = near.x, pz = near.z;
    const vx = cx - px, vz = cz - pz;
    const len = Math.hypot(vx, vz) || 1;
    px += (vx / len) * 0.08;
    pz += (vz / len) * 0.08;
    if (!inside(px, pz)) { px = cx; pz = cz; }
    const dist = Math.hypot(px - x, pz - z);
    positions[i] = px;
    positions[i + 2] = pz;
    moved += 1;
    if (dist > maxMove) maxMove = dist;
  }
  return { mesh: { positions, indices: mesh.indices }, moved, maxMove };
}

function writeObj(file: string, mesh: Mesh, label: string) {
  return new Promise<void>((resolve, reject) => {
    const stream = createWriteStream(file);
    stream.on("error", reject);
    stream.write(`# ${label}\n# units feet\n# frame +X east, +Y up, +Z north, origin site model\n`);
    const p = mesh.positions;
    const ix = mesh.indices;
    let pending = "";
    const flush = () => {
      const chunk = pending;
      pending = "";
      if (!stream.write(chunk)) stream.once("drain", pump);
      else pump();
    };
    let stage: "v" | "f" | "end" = "v";
    let i = 0;
    const pump = () => {
      while (pending.length < 1_000_000 && stage !== "end") {
        if (stage === "v") {
          if (i >= p.length) { stage = "f"; i = 0; continue; }
          pending += `v ${p[i]} ${p[i + 1]} ${p[i + 2]}\n`;
          i += 3;
        } else {
          if (i >= ix.length) { stage = "end"; break; }
          pending += `f ${ix[i] + 1} ${ix[i + 1] + 1} ${ix[i + 2] + 1}\n`;
          i += 3;
        }
      }
      if (pending.length === 0) stream.end(resolve);
      else flush();
    };
    pump();
  });
}

function outsideBox(mesh: Mesh) {
  const box = bounds(mesh);
  const corners: [number, number][] = [
    [box.minX, box.minZ], [box.minX, box.maxZ], [box.maxX, box.minZ], [box.maxX, box.maxZ],
  ];
  let outside = 0, max = 0;
  for (const [x, z] of corners) {
    if (inside(x, z)) continue;
    outside += 1;
    max = Math.max(max, nearestBoundary(x, z).distance);
  }
  let vertOut = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) if (!inside(p[i], p[i + 2])) vertOut += 1;
  return { box, outsideCorners: outside, maxCorner: max, vertOut };
}

function orientInward(mesh: Mesh) {
  if (signedVolume(mesh) > 0) {
    const ix = mesh.indices;
    for (let i = 0; i < ix.length; i += 3) {
      const b = ix[i + 1];
      ix[i + 1] = ix[i + 2];
      ix[i + 2] = b;
    }
  }
  return mesh;
}

function deviation(from: Mesh, to: Mesh) {
  const cell = 6;
  const bins = new Map<string, number[]>();
  const tp = to.positions;
  for (let i = 0; i < tp.length; i += 3) {
    const key = `${Math.floor(tp[i] / cell)},${Math.floor(tp[i + 1] / cell)},${Math.floor(tp[i + 2] / cell)}`;
    const list = bins.get(key);
    if (list) list.push(i);
    else bins.set(key, [i]);
  }
  const fp = from.positions;
  const step = Math.max(1, Math.floor(fp.length / 3 / 6000));
  let max = 0, sum = 0, n = 0;
  for (let i = 0; i < fp.length; i += step * 3) {
    if (!inside(fp[i], fp[i + 2])) continue;
    const cx = Math.floor(fp[i] / cell), cy = Math.floor(fp[i + 1] / cell), cz = Math.floor(fp[i + 2] / cell);
    let best = 80;
    for (let r = 0; r <= 4; r += 1) {
      for (let dz = -r; dz <= r; dz += 1) for (let dy = -r; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== r) continue;
        const list = bins.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (!list) continue;
        for (const j of list) best = Math.min(best, Math.hypot(fp[i] - tp[j], fp[i + 1] - tp[j + 1], fp[i + 2] - tp[j + 2]));
      }
      if (best <= r * cell) break;
    }
    max = Math.max(max, best);
    sum += best;
    n += 1;
  }
  return { max, mean: n ? sum / n : 0, samples: n };
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  console.log("reading partner-v1 (provisional)");
  const raw = await readObj(src);
  console.log(`triangles ${raw.indices.length / 3}`);
  console.log("sdf 1 ft");
  const field = buildSdf(raw, 1, 2);
  console.log(`field ${field.nx}x${field.ny}x${field.nz}`);
  const unclipped = orientInward(surfaceNets(field, field.sdf));
  const cut = Float32Array.from(field.sdf);
  const step = field.cell ?? 2;
  for (let z = 0; z < field.nz; z += 1) for (let y = 0; y < field.ny; y += 1) for (let x = 0; x < field.nx; x += 1) {
    const wx = field.ox + x * step, wz = field.oz + z * step;
    if (inside(wx, wz)) continue;
    const i = x + field.nx * (y + field.ny * z);
    if (cut[i] < 0.5) cut[i] = 0.5;
  }
  const clipped = orientInward(surfaceNets(field, cut));
  const unclippedStats = edgeStats(unclipped.indices);
  const clippedStats = edgeStats(clipped.indices);
  const unclippedVolume = signedVolume(unclipped);
  const clippedVolume = signedVolume(clipped);
  const away = deviation(raw, unclipped);
  const back = deviation(unclipped, raw);
  const place = outsideBox(clipped);
  console.log(`unclipped boundary ${unclippedStats.boundary} nonManifold ${unclippedStats.nonManifold} volume ${unclippedVolume.toExponential(4)} deviation ${away.max.toFixed(2)} / ${back.max.toFixed(2)}`);
  console.log(`clipped boundary ${clippedStats.boundary} nonManifold ${clippedStats.nonManifold} volume ${clippedVolume.toExponential(4)} outsideVerts ${place.vertOut}`);
  const label = "partner-v1 (provisional, repaired by us)";
  await writeObj(join(outDir, "envelope-repaired-unclipped.obj"), unclipped, `${label} unclipped sdf`);
  await writeObj(join(outDir, "envelope-repaired.obj"), clipped, `${label} clipped to the parcel`);
  const hits = findHits(clipped);
  console.log(`clipped intersection hits ${hits.hits.length} denseSkipped ${hits.dense} stopped ${hits.stopped}`);
  writeFileSync(join(outDir, "repair-report.json"), JSON.stringify({
    label,
    method: "2 ft signed-distance rebuild. Vertex duplication could not separate the 560 four-face edges without opening the mesh, because they sit in one connected sheet.",
    source: "data/envelope/handoff/envelope-inner-skin-v1.obj",
    unclipped: { ...unclippedStats, volume: unclippedVolume, triangles: unclipped.indices.length / 3, deviationFromOriginalInsideParcel: away, deviationBack: back },
    clipped: { ...clippedStats, volume: clippedVolume, triangles: clipped.indices.length / 3, outside: place, intersections: hits },
  }, null, 2));
  console.log("repair written");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
