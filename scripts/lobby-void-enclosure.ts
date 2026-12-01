/**
 * Provisional Private Staff Lobby enclosure.
 * Reads refined copies and the stored void. Writes a preview mesh and a record.
 * Does not modify A07, the void cache, or the accepted model.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";

const VOID_FILE = "data/skill5/.void-cache/098f48dc5827c19f42f836eccc256976d0cd0564.json";
const POCKET_FILE = "C:/Users/renat/AppData/Local/Temp/lobby-resolution/pockets.json";
const RECORD = "data/interpretation/lobby-void-enclosure-provisional.json";
const PREVIEW = "C:/Users/renat/AppData/Local/Temp/lobby-void";
const LOBBY = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"];
const NEIGHBORS = ["occ-z16--1u", "occ-z16--1y", "occ-z16--1z", "occ-z16--21", "occ-z17--2b"];
const SPACES = ["P3", "P4", "P9"];
const CELL = 6;
const STEP = 2.2;
const CLEARANCE = 8;
const REACH = 34;

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function key(ix: number, iy: number, iz: number) {
  return `${ix},${iy},${iz}`;
}

type Ring = { id: string; area: number; centroid: [number, number]; ring: number[][] };
type Source = { x: number; y: number; z: number; nx: number; ny: number; nz: number; id: string };

function loadMesh(id: string) {
  const part = readSmoothedPart(id);
  return { id, positions: floats(part.positions), indices: indicesOf(part.indices) };
}

function pointInRing(x: number, z: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi) inside = !inside;
  }
  return inside;
}

function nearRing(x: number, z: number, ring: number[][], reach: number) {
  if (pointInRing(x, z, ring)) return true;
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const ax = ring[j][0];
    const az = ring[j][1];
    const bx = ring[i][0];
    const bz = ring[i][1];
    const abx = bx - ax;
    const abz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / (abx * abx + abz * abz + 1e-12)));
    best = Math.min(best, Math.hypot(x - (ax + abx * t), z - (az + abz * t)));
  }
  return best <= reach;
}

async function main() {
  const pockets = (JSON.parse(readFileSync(POCKET_FILE, "utf8")) as { pockets: Ring[] }).pockets
    .filter((pocket) => SPACES.includes(pocket.id));
  const display: ReturnType<typeof loadMesh>[] = [];
  const sources: Source[] = [];
  const sourceHash = new Map<string, number[]>();
  for (const id of [...LOBBY, ...NEIGHBORS]) {
    let mesh: ReturnType<typeof loadMesh>;
    try {
      mesh = loadMesh(id);
    } catch {
      console.log("missing refined part", id);
      continue;
    }
    if (LOBBY.includes(id)) display.push(mesh);
    const { positions, indices } = mesh;
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const a = indices[triangle] * 3;
      const b = indices[triangle + 1] * 3;
      const c = indices[triangle + 2] * 3;
      const ax = positions[a];
      const ay = positions[a + 1];
      const az = positions[a + 2];
      const bx = positions[b];
      const by = positions[b + 1];
      const bz = positions[b + 2];
      const cx = positions[c];
      const cy = positions[c + 1];
      const cz = positions[c + 2];
      const x = (ax + bx + cx) / 3;
      const y = (ay + by + cy) / 3;
      const z = (az + bz + cz) / 3;
      if (x < -70 || x > 80 || z < -600 || z > -390 || y < 2 || y > 28) continue;
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nz);
      if (length < 1e-8) continue;
      nx /= length;
      ny /= length;
      nz /= length;
      const index = sources.length;
      sources.push({ x, y, z, nx, ny, nz, id });
      const bucket = key(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
      const list = sourceHash.get(bucket);
      if (list) list.push(index);
      else sourceHash.set(bucket, [index]);
    }
  }
  console.log("source triangles", sources.length, "display", display.map((mesh) => mesh.id).join(","));

  const body = JSON.parse(readFileSync(VOID_FILE, "utf8")) as { voidMesh: { positions: string; indices: string } };
  const voidPositions = floats(body.voidMesh.positions);
  const voidIndices = indicesOf(body.voidMesh.indices);
  const voidTris: { x: number; y: number; z: number; nx: number; ny: number; nz: number; a: number; b: number; c: number }[] = [];
  const voidHash = new Map<string, number[]>();
  for (let triangle = 0; triangle < voidIndices.length; triangle += 3) {
    const a = voidIndices[triangle] * 3;
    const b = voidIndices[triangle + 1] * 3;
    const c = voidIndices[triangle + 2] * 3;
    const ax = voidPositions[a];
    const ay = voidPositions[a + 1];
    const az = voidPositions[a + 2];
    const bx = voidPositions[b];
    const by = voidPositions[b + 1];
    const bz = voidPositions[b + 2];
    const cx = voidPositions[c];
    const cy = voidPositions[c + 1];
    const cz = voidPositions[c + 2];
    const x = (ax + bx + cx) / 3;
    const y = (ay + by + cy) / 3;
    const z = (az + bz + cz) / 3;
    if (x < -60 || x > 65 || z < -590 || z > -405 || y < -2 || y > 36) continue;
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-8) continue;
    nx /= length;
    ny /= length;
    nz /= length;
    const index = voidTris.length;
    voidTris.push({ x, y, z, nx, ny, nz, a: voidIndices[triangle], b: voidIndices[triangle + 1], c: voidIndices[triangle + 2] });
    const bucket = key(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
    const list = voidHash.get(bucket);
    if (list) list.push(index);
    else voidHash.set(bucket, [index]);
  }
  console.log("lobby void triangles", voidTris.length);

  function nearestSource(x: number, y: number, z: number, reach: number) {
    let best = Infinity;
    let found: Source | null = null;
    const ix = Math.floor(x / CELL);
    const iy = Math.floor(y / CELL);
    const iz = Math.floor(z / CELL);
    const rings = Math.ceil(reach / CELL);
    for (let dx = -rings; dx <= rings; dx += 1) {
      for (let dy = -rings; dy <= rings; dy += 1) {
        for (let dz = -rings; dz <= rings; dz += 1) {
          const list = sourceHash.get(key(ix + dx, iy + dy, iz + dz));
          if (!list) continue;
          for (const index of list) {
            const source = sources[index];
            const distance = Math.hypot(source.x - x, source.y - y, source.z - z);
            if (distance < best) {
              best = distance;
              found = source;
            }
          }
        }
      }
    }
    return { distance: best, source: found };
  }

  const distances: number[] = [];
  let openCount = 0;
  for (const tri of voidTris) {
    if (tri.y < CLEARANCE) continue;
    if (!pockets.some((pocket) => nearRing(tri.x, tri.z, pocket.ring, 14))) continue;
    const { distance } = nearestSource(tri.x, tri.y, tri.z, 18);
    if (!Number.isFinite(distance)) continue;
    distances.push(distance);
    if (distance > 6) openCount += 1;
  }
  distances.sort((a, b) => a - b);
  const quantile = (p: number) => distances.length ? distances[Math.min(distances.length - 1, Math.floor(p * (distances.length - 1)))] : 0;
  console.log("void-to-refined", { samples: distances.length, p50: quantile(0.5).toFixed(2), p90: quantile(0.9).toFixed(2), openBeyond6: openCount });

  const thicknessSamples: number[] = [];
  for (let n = 0; n < sources.length && thicknessSamples.length < 360; n += 53) {
    const source = sources[n];
    if (source.ny < 0.5 || source.y < 9) continue;
    let back = Infinity;
    for (let step = 3; step <= 12; step += 1.5) {
      const hit = nearestSource(
        source.x - source.nx * step,
        source.y - source.ny * step,
        source.z - source.nz * step,
        3,
      );
      if (!hit.source || hit.distance > 2.2) continue;
      const opposed = source.nx * hit.source.nx + source.ny * hit.source.ny + source.nz * hit.source.nz;
      if (opposed < -0.15) {
        back = step;
        break;
      }
    }
    if (back < 20) thicknessSamples.push(back);
  }
  thicknessSamples.sort((a, b) => a - b);
  const thickness = thicknessSamples.length
    ? Math.max(2.4, Math.min(6.5, thicknessSamples[Math.floor(thicknessSamples.length / 2)]))
    : 3.6;
  console.log("thickness", thickness, "samples", thicknessSamples.length);

  function planeY(x: number, z: number) {
    let weight = 0;
    let ySum = 0;
    const ixCell = Math.floor(x / CELL);
    const izCell = Math.floor(z / CELL);
    for (let dx = -4; dx <= 4; dx += 1) {
      for (let dy = -2; dy <= 3; dy += 1) {
        for (let dz = -4; dz <= 4; dz += 1) {
          const list = sourceHash.get(key(ixCell + dx, 2 + dy, izCell + dz));
          if (!list) continue;
          for (const index of list) {
            const source = sources[index];
            if (source.ny < 0.45 || source.y < 8) continue;
            const dxp = x - source.x;
            const dzp = z - source.z;
            const plan = Math.hypot(dxp, dzp);
            if (plan > 26 || plan < 0.6) continue;
            const facing = (source.nx * dxp + source.nz * dzp) / plan;
            if (facing < 0.05) continue;
            const predicted = source.y - (source.nx * dxp + source.nz * dzp) / Math.max(0.35, source.ny);
            if (Math.abs(predicted - source.y) > 6) continue;
            const influence = facing / (plan * plan + 28);
            weight += influence;
            ySum += influence * predicted;
          }
        }
      }
    }
    return weight < 1e-6 ? null : ySum / weight;
  }

  const kept: typeof voidTris = [];
  for (const tri of voidTris) {
    if (tri.y < CLEARANCE) continue;
    if (!pockets.some((pocket) => nearRing(tri.x, tri.z, pocket.ring, 12))) continue;
    const { distance } = nearestSource(tri.x, tri.y, tri.z, 24);
    if (distance < 4.2 || distance > 20) continue;
    kept.push(tri);
  }
  console.log("open void triangles", kept.length);

  const accum = new Map<number, { x: number; y: number; z: number; ox: number; oy: number; oz: number; n: number }>();
  function accumulate(index: number, x: number, y: number, z: number, ox: number, oy: number, oz: number) {
    const found = accum.get(index);
    if (found) {
      found.ox += ox; found.oy += oy; found.oz += oz; found.n += 1;
    } else accum.set(index, { x, y, z, ox, oy, oz, n: 1 });
  }
  for (const tri of kept) {
    let px = pockets[0].centroid[0];
    let pz = pockets[0].centroid[1];
    let best = Infinity;
    for (const pocket of pockets) {
      const distance = Math.hypot(pocket.centroid[0] - tri.x, pocket.centroid[1] - tri.z);
      if (distance < best) {
        best = distance;
        px = pocket.centroid[0];
        pz = pocket.centroid[1];
      }
    }
    const towardX = px - tri.x;
    const towardY = 12 - tri.y;
    const towardZ = pz - tri.z;
    const towardLength = Math.hypot(towardX, towardY, towardZ) || 1;
    const intoAir = (tri.nx * towardX + tri.ny * towardY + tri.nz * towardZ) / towardLength;
    const sign = intoAir > 0 ? -1 : 1;
    const { distance } = nearestSource(tri.x, tri.y, tri.z, 24);
    const scale = Math.max(0, Math.min(1, (distance - 4.2) / 5)) * Math.max(0, Math.min(1, (20 - distance) / 4));
    const length = thickness * Math.max(0.35, scale);
    accumulate(tri.a, voidPositions[tri.a * 3], voidPositions[tri.a * 3 + 1], voidPositions[tri.a * 3 + 2], tri.nx * sign * length, tri.ny * sign * length, tri.nz * sign * length);
    accumulate(tri.b, voidPositions[tri.b * 3], voidPositions[tri.b * 3 + 1], voidPositions[tri.b * 3 + 2], tri.nx * sign * length, tri.ny * sign * length, tri.nz * sign * length);
    accumulate(tri.c, voidPositions[tri.c * 3], voidPositions[tri.c * 3 + 1], voidPositions[tri.c * 3 + 2], tri.nx * sign * length, tri.ny * sign * length, tri.nz * sign * length);
  }
  const outer = new Map<number, [number, number, number]>();
  for (const [index, value] of accum) {
    const ox = value.x + value.ox / value.n;
    const oy = value.y + value.oy / value.n;
    const oz = value.z + value.oz / value.n;
    const predicted = planeY(ox, oz);
    const lifted = predicted == null ? oy : Math.max(CLEARANCE + 1.2, predicted * 0.55 + oy * 0.45);
    outer.set(index, [ox, Math.max(value.y + 1.2, lifted), oz]);
  }
  const positions: number[] = [];
  const indices: number[] = [];
  const innerAt = new Map<number, number>();
  const outerAt = new Map<number, number>();
  function add(x: number, y: number, z: number) {
    const index = positions.length / 3;
    positions.push(x, y, z);
    return index;
  }
  function inner(index: number) {
    const existing = innerAt.get(index);
    if (existing !== undefined) return existing;
    const value = accum.get(index)!;
    const created = add(value.x, value.y, value.z);
    innerAt.set(index, created);
    return created;
  }
  function outerIndex(index: number) {
    const existing = outerAt.get(index);
    if (existing !== undefined) return existing;
    const value = outer.get(index)!;
    const created = add(value[0], value[1], value[2]);
    outerAt.set(index, created);
    return created;
  }
  for (const tri of kept) {
    const a0 = inner(tri.a);
    const b0 = inner(tri.b);
    const c0 = inner(tri.c);
    const a1 = outerIndex(tri.a);
    const b1 = outerIndex(tri.b);
    const c1 = outerIndex(tri.c);
    indices.push(a0, c0, b0, a1, b1, c1, a0, b0, b1, a0, b1, a1, b0, c0, c1, b0, c1, b1, c0, a0, a1, c0, a1, c1);
  }
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 1; i < positions.length; i += 3) {
    minY = Math.min(minY, positions[i]);
    maxY = Math.max(maxY, positions[i]);
  }
  console.log("generated", { vertices: positions.length / 3, triangles: indices.length / 3, minY, maxY });

  mkdirSync(PREVIEW, { recursive: true });
  const generated = {
    name: "enclosure",
    positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices),
  };
  writeMeshes(`${PREVIEW}/arch.bin`, [generated]);
  writeMeshes(`${PREVIEW}/scene.bin`, display.map((mesh) => ({
    name: mesh.id,
    positions: mesh.positions,
    indices: mesh.indices,
  })));
  writeFileSync(RECORD, JSON.stringify({
    contract: "lobby-void-enclosure-provisional-v1",
    status: "provisional",
    approved: false,
    acceptedModel: false,
    source: "data/interpretation/smoothed-parts",
    sourceIds: display.map((mesh) => mesh.id),
    neighborSources: NEIGHBORS,
    voidCache: "data/skill5/.void-cache/098f48dc5827c19f42f836eccc256976d0cd0564.json",
    voidStanding: "pose-unverified",
    spaces: pockets.map((pocket) => ({ id: pocket.id, areaSf: pocket.area, centroid: pocket.centroid })),
    parameters: { stepFt: STEP, reachFt: REACH, clearanceFt: CLEARANCE, thicknessFt: thickness, cellFt: CELL },
    measurement: {
      sourceTriangles: sources.length,
      lobbyVoidTriangles: voidTris.length,
      voidToRefinedSamples: distances.length,
      voidToRefinedP50Ft: Number(quantile(0.5).toFixed(2)),
      voidToRefinedP90Ft: Number(quantile(0.9).toFixed(2)),
      openVoidTrianglesBeyond6Ft: openCount,
      thickenedVoidTriangles: kept.length,
      generatedTriangles: indices.length / 3,
      elevationFt: [Number(minY.toFixed(2)), Number(maxY.toFixed(2))],
    },
    assumptions: [
      "The three largest measured open floors are the pockets to enclose.",
      "Walking air below 8 ft inside those floors stays open.",
      "No new supports and no glazing are added.",
      "The void cache is read only and remains pose-unverified.",
    ],
  }, null, 2));
  console.log("wrote", RECORD);
}

function writeMeshes(file: string, meshes: { name: string; positions: Float32Array; indices: Uint32Array }[]) {
  let bytes = 4;
  for (const mesh of meshes) {
    const nameBytes = Buffer.byteLength(mesh.name);
    bytes += 16 + nameBytes + (4 - (nameBytes % 4)) % 4 + mesh.positions.byteLength + mesh.indices.byteLength;
  }
  const out = Buffer.alloc(bytes);
  out.writeUInt32LE(meshes.length, 0);
  let cursor = 4;
  for (const mesh of meshes) {
    const name = Buffer.from(mesh.name);
    out.writeUInt32LE(name.length, cursor);
    out.writeUInt32LE(mesh.positions.length / 3, cursor + 4);
    out.writeUInt32LE(mesh.indices.length, cursor + 8);
    out.writeUInt32LE(0, cursor + 12);
    cursor += 16;
    name.copy(out, cursor);
    cursor += name.length + (4 - (name.length % 4)) % 4;
    Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength).copy(out, cursor);
    cursor += mesh.positions.byteLength;
    Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength).copy(out, cursor);
    cursor += mesh.indices.byteLength;
  }
  writeFileSync(file, out);
  console.log(file, out.length);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
