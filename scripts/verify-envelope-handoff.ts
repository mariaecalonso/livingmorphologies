/**
 * Check the latest envelope handoff and write the result into its manifest.
 * Exits with an error if any check fails.
 *
 * npx tsx scripts/verify-envelope-handoff.ts
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  ENVELOPE_HANDOFF_FRAME,
  ENVELOPE_HANDOFF_MANIFEST,
  envelopeHandoffDir,
  listEnvelopeHandoffVersions,
  readEnvelopeHandoffManifest,
  type EnvelopeHandoffCheck,
  type EnvelopeHandoffChecks,
  type EnvelopeHandoffManifest,
} from "@/lib/enclosure/envelope-handoff";

const SITE_FILE = path.join("data", "skill5", "herald-site.json");
const EPS = 1e-4;

type Mesh = { positions: Float32Array; indices: Uint32Array };

const log = (message: string) => console.log(`[envelope-handoff] ${message}`);

function check(pass: boolean, detail: string): EnvelopeHandoffCheck {
  return { pass, detail };
}

function hashFile(file: string) {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function readObj(file: string): Promise<Mesh> {
  return new Promise((resolve, reject) => {
    const positions: number[] = [];
    const indices: number[] = [];
    let pending = "";
    const stream = createReadStream(file, { encoding: "utf8" });
    const take = (line: string) => {
      if (line.startsWith("v ")) {
        const parts = line.slice(2).trim().split(/\s+/);
        positions.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
      } else if (line.startsWith("f ")) {
        const parts = line.slice(2).trim().split(/\s+/);
        indices.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
      }
    };
    stream.on("data", (chunk) => {
      pending += chunk;
      let breakAt = pending.indexOf("\n");
      while (breakAt >= 0) {
        const line = pending.slice(0, breakAt).replace(/\r$/, "");
        pending = pending.slice(breakAt + 1);
        if (line) take(line);
        breakAt = pending.indexOf("\n");
      }
    });
    stream.on("error", reject);
    stream.on("end", () => {
      if (pending.trim()) take(pending.trim());
      resolve({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
    });
  });
}

function orient2(ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function segmentsCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) {
  const o1 = orient2(ax, ay, bx, by, cx, cy);
  const o2 = orient2(ax, ay, bx, by, dx, dy);
  const o3 = orient2(cx, cy, dx, dy, ax, ay);
  const o4 = orient2(cx, cy, dx, dy, bx, by);
  if (Math.abs(o1) <= EPS || Math.abs(o2) <= EPS || Math.abs(o3) <= EPS || Math.abs(o4) <= EPS) return false;
  return o1 > 0 !== o2 > 0 && o3 > 0 !== o4 > 0;
}

function pointInsideTri(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  const o1 = orient2(ax, ay, bx, by, px, py);
  const o2 = orient2(bx, by, cx, cy, px, py);
  const o3 = orient2(cx, cy, ax, ay, px, py);
  if (Math.abs(o1) <= EPS || Math.abs(o2) <= EPS || Math.abs(o3) <= EPS) return false;
  const positive = o1 > 0;
  return o2 > 0 === positive && o3 > 0 === positive;
}

function coplanarOverlap(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
  ex: number, ey: number, ez: number,
  fx: number, fy: number, fz: number,
  nx: number, ny: number, nz: number,
) {
  const dropX = Math.abs(nx) >= Math.abs(ny) && Math.abs(nx) >= Math.abs(nz);
  const dropY = !dropX && Math.abs(ny) >= Math.abs(nz);
  const flat = (x: number, y: number, z: number) => dropX ? [y, z] : dropY ? [x, z] : [x, y];
  const A = flat(ax, ay, az);
  const B = flat(bx, by, bz);
  const C = flat(cx, cy, cz);
  const D = flat(dx, dy, dz);
  const E = flat(ex, ey, ez);
  const F = flat(fx, fy, fz);
  const edges: [number[], number[]][] = [[A, B], [B, C], [C, A], [D, E], [E, F], [F, D]];
  for (let i = 0; i < 3; i += 1) {
    for (let j = 3; j < 6; j += 1) {
      const p = edges[i][0];
      const q = edges[i][1];
      const r = edges[j][0];
      const s = edges[j][1];
      if (segmentsCross(p[0], p[1], q[0], q[1], r[0], r[1], s[0], s[1])) return true;
    }
  }
  const corners = [D, E, F, A, B, C];
  const hosts = [A, B, C, D, E, F];
  for (let index = 0; index < 3; index += 1) {
    const p = corners[index];
    if (pointInsideTri(p[0], p[1], hosts[0][0], hosts[0][1], hosts[1][0], hosts[1][1], hosts[2][0], hosts[2][1])) return true;
    const q = corners[index + 3];
    if (pointInsideTri(q[0], q[1], hosts[3][0], hosts[3][1], hosts[4][0], hosts[4][1], hosts[5][0], hosts[5][1])) return true;
  }
  return false;
}

function intervalOnPlane(p0: number, p1: number, p2: number, d0: number, d1: number, d2: number) {
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  const take = (value: number) => {
    count += 1;
    if (value < min) min = value;
    if (value > max) max = value;
  };
  const edge = (pa: number, pb: number, da: number, db: number) => {
    const aFar = Math.abs(da) > EPS;
    const bFar = Math.abs(db) > EPS;
    if (aFar && bFar && da > 0 === db > 0) return;
    if (!aFar && !bFar) {
      take(pa);
      take(pb);
      return;
    }
    if (!aFar) {
      take(pa);
      return;
    }
    if (!bFar) {
      take(pb);
      return;
    }
    const t = da / (da - db);
    take(pa + (pb - pa) * t);
  };
  edge(p0, p1, d0, d1);
  edge(p1, p2, d1, d2);
  edge(p2, p0, d2, d0);
  if (count < 2) return null;
  return [min, max] as const;
}

/** Proper intersection. Shared edges and vertex-only touches are not intersections. */
function trianglesIntersect(
  positions: Float32Array,
  ia: number, ib: number, ic: number,
  id: number, ie: number, ig: number,
) {
  let shared = 0;
  if (ia === id || ia === ie || ia === ig) shared += 1;
  if (ib === id || ib === ie || ib === ig) shared += 1;
  if (ic === id || ic === ie || ic === ig) shared += 1;
  if (shared >= 2) return false;
  const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2];
  const bx = positions[ib * 3], by = positions[ib * 3 + 1], bz = positions[ib * 3 + 2];
  const cx = positions[ic * 3], cy = positions[ic * 3 + 1], cz = positions[ic * 3 + 2];
  const dx = positions[id * 3], dy = positions[id * 3 + 1], dz = positions[id * 3 + 2];
  const ex = positions[ie * 3], ey = positions[ie * 3 + 1], ez = positions[ie * 3 + 2];
  const fx = positions[ig * 3], fy = positions[ig * 3 + 1], fz = positions[ig * 3 + 2];
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  const nlen = Math.hypot(nx, ny, nz);
  if (nlen < 1e-8) return false;
  nx /= nlen; ny /= nlen; nz /= nlen;
  const d0 = nx * (dx - ax) + ny * (dy - ay) + nz * (dz - az);
  const d1 = nx * (ex - ax) + ny * (ey - ay) + nz * (ez - az);
  const d2 = nx * (fx - ax) + ny * (fy - ay) + nz * (fz - az);
  if ((d0 > EPS && d1 > EPS && d2 > EPS) || (d0 < -EPS && d1 < -EPS && d2 < -EPS)) return false;
  const dex = ex - dx, dey = ey - dy, dez = ez - dz;
  const dfx = fx - dx, dfy = fy - dy, dfz = fz - dz;
  let mx = dey * dfz - dez * dfy;
  let my = dez * dfx - dex * dfz;
  let mz = dex * dfy - dey * dfx;
  const mlen = Math.hypot(mx, my, mz);
  if (mlen < 1e-8) return false;
  mx /= mlen; my /= mlen; mz /= mlen;
  const e0 = mx * (ax - dx) + my * (ay - dy) + mz * (az - dz);
  const e1 = mx * (bx - dx) + my * (by - dy) + mz * (bz - dz);
  const e2 = mx * (cx - dx) + my * (cy - dy) + mz * (cz - dz);
  if ((e0 > EPS && e1 > EPS && e2 > EPS) || (e0 < -EPS && e1 < -EPS && e2 < -EPS)) return false;
  if (Math.abs(d0) <= EPS && Math.abs(d1) <= EPS && Math.abs(d2) <= EPS) {
    return coplanarOverlap(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, ex, ey, ez, fx, fy, fz, nx, ny, nz);
  }
  const lx = ny * mz - nz * my;
  const ly = nz * mx - nx * mz;
  const lz = nx * my - ny * mx;
  const useX = Math.abs(lx) >= Math.abs(ly) && Math.abs(lx) >= Math.abs(lz);
  const useY = !useX && Math.abs(ly) >= Math.abs(lz);
  const project = (x: number, y: number, z: number) => useX ? x : useY ? y : z;
  const first = intervalOnPlane(project(ax, ay, az), project(bx, by, bz), project(cx, cy, cz), e0, e1, e2);
  const second = intervalOnPlane(project(dx, dy, dz), project(ex, ey, ez), project(fx, fy, fz), d0, d1, d2);
  if (!first || !second) return false;
  const overlap = Math.min(first[1], second[1]) - Math.max(first[0], second[0]);
  return overlap > EPS;
}

function selfTestTriangles() {
  const positions = Float32Array.from([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    0, 0, 0, 1, 0, 0, 0, -1, 0,
    0.2, 0.2, -1, 0.2, 0.2, 1, 0.9, 0.9, 0,
    5, 0, 0, 6, 0, 0, 5, 1, 0,
    0.2, 0.2, 0, 1, 0.2, 0, 0.2, 1, 0,
    0, 0, 0, -1, 0, 0, 0, -1, 0,
  ]);
  const hit = (a: number, b: number, c: number, d: number, e: number, f: number) => trianglesIntersect(positions, a, b, c, d, e, f);
  const expect = (name: string, got: boolean, want: boolean) => {
    if (got !== want) throw new Error(`Triangle intersection self-test failed (${name}).`);
  };
  expect("shared edge", hit(0, 1, 2, 3, 4, 5), false);
  expect("crossing", hit(0, 1, 2, 6, 7, 8), true);
  expect("separate", hit(0, 1, 2, 9, 10, 11), false);
  expect("coplanar overlap", hit(0, 1, 2, 12, 13, 14), true);
  expect("shared vertex", hit(0, 1, 2, 15, 16, 17), false);
}

function signedVolume(mesh: Mesh) {
  const { positions, indices } = mesh;
  let volume = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const a = (indices[index] - 1) * 3;
    const b = (indices[index + 1] - 1) * 3;
    const c = (indices[index + 2] - 1) * 3;
    volume += positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1]);
    volume += positions[a + 1] * (positions[b + 2] * positions[c] - positions[b] * positions[c + 2]);
    volume += positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c]);
  }
  return volume / 6;
}

function topology(mesh: Mesh) {
  const { positions, indices } = mesh;
  const vertices = positions.length / 3;
  const triangles = indices.length / 3;
  let nonFinite = 0;
  let degenerate = 0;
  let badIndex = 0;
  for (let index = 0; index < positions.length; index += 1) {
    if (!Number.isFinite(positions[index])) nonFinite += 1;
  }
  const directed = new Map<number, number>();
  for (let index = 0; index < indices.length; index += 3) {
    const ids = [indices[index], indices[index + 1], indices[index + 2]];
    if (ids.some((id) => id < 1 || id > vertices)) {
      badIndex += 1;
      continue;
    }
    const a = (ids[0] - 1) * 3;
    const b = (ids[1] - 1) * 3;
    const c = (ids[2] - 1) * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const area = (aby * acz - abz * acy) ** 2 + (abz * acx - abx * acz) ** 2 + (abx * acy - aby * acx) ** 2;
    if (area < 1e-16) degenerate += 1;
    for (let edge = 0; edge < 3; edge += 1) {
      const from = ids[edge] - 1;
      const to = ids[(edge + 1) % 3] - 1;
      const key = from * vertices + to;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  let inconsistent = 0;
  let nonManifold = 0;
  const seen = new Set<number>();
  for (const [key, count] of directed) {
    const from = Math.floor(key / vertices);
    const to = key - from * vertices;
    const reverseKey = to * vertices + from;
    if (seen.has(reverseKey)) continue;
    seen.add(key);
    const reverse = directed.get(reverseKey) ?? 0;
    const uses = count + reverse;
    if (uses === 1) open += 1;
    else if (uses > 2) nonManifold += 1;
    else if (count !== 1 || reverse !== 1) inconsistent += 1;
  }
  return { vertices, triangles, nonFinite, degenerate, badIndex, open, inconsistent, nonManifold };
}

function meshBounds(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const { positions } = mesh;
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index], y = positions[index + 1], z = positions[index + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function pointInRing(ring: readonly (readonly [number, number])[], x: number, z: number) {
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const ax = ring[previous][0], az = ring[previous][1];
    const bx = ring[index][0], bz = ring[index][1];
    const dx = bx - ax, dz = bz - az;
    const length = Math.hypot(dx, dz);
    if (length < 1e-8) continue;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (length * length)));
    const distance = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
    if (distance <= 0.05) return true;
  }
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const ax = ring[index][0], az = ring[index][1];
    const bx = ring[previous][0], bz = ring[previous][1];
    if ((az > z) !== (bz > z) && x < ((bx - ax) * (z - az)) / (bz - az || 1e-12) + ax) inside = !inside;
  }
  return inside;
}

function findSelfIntersection(mesh: Mesh) {
  const { positions, indices } = mesh;
  const triangles = indices.length / 3;
  let reach = 0;
  const sample = Math.min(triangles, 20000);
  for (let step = 0; step < sample; step += 1) {
    const triangle = Math.floor((step * triangles) / sample) * 3;
    const ax = positions[(indices[triangle] - 1) * 3];
    const ay = positions[(indices[triangle] - 1) * 3 + 1];
    const az = positions[(indices[triangle] - 1) * 3 + 2];
    const bx = positions[(indices[triangle + 1] - 1) * 3];
    const by = positions[(indices[triangle + 1] - 1) * 3 + 1];
    const bz = positions[(indices[triangle + 1] - 1) * 3 + 2];
    const cx = positions[(indices[triangle + 2] - 1) * 3];
    const cy = positions[(indices[triangle + 2] - 1) * 3 + 1];
    const cz = positions[(indices[triangle + 2] - 1) * 3 + 2];
    reach += Math.max(Math.abs(ax - bx), Math.abs(ay - by), Math.abs(az - bz), Math.abs(ax - cx), Math.abs(ay - cy), Math.abs(az - cz));
  }
  const cell = Math.max(reach / sample, 4);
  const min = new Float32Array(triangles * 3);
  const max = new Float32Array(triangles * 3);
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    const at = triangle * 3;
    const ia = (indices[at] - 1) * 3;
    const ib = (indices[at + 1] - 1) * 3;
    const ic = (indices[at + 2] - 1) * 3;
    min[at] = Math.min(positions[ia], positions[ib], positions[ic]);
    min[at + 1] = Math.min(positions[ia + 1], positions[ib + 1], positions[ic + 1]);
    min[at + 2] = Math.min(positions[ia + 2], positions[ib + 2], positions[ic + 2]);
    max[at] = Math.max(positions[ia], positions[ib], positions[ic]);
    max[at + 1] = Math.max(positions[ia + 1], positions[ib + 1], positions[ic + 1]);
    max[at + 2] = Math.max(positions[ia + 2], positions[ib + 2], positions[ic + 2]);
  }
  const grid = new Map<number, number[]>();
  const overflow: number[] = [];
  const stamp = new Int32Array(triangles);
  const keyOf = (ix: number, iy: number, iz: number) => (ix + 100000) * 200003 + (iy + 100000) * 400019 + (iz + 100000);
  const overlaps = (a: number, b: number) => {
    const ia = a * 3;
    const ib = b * 3;
    return min[ia] <= max[ib] && min[ib] <= max[ia]
      && min[ia + 1] <= max[ib + 1] && min[ib + 1] <= max[ia + 1]
      && min[ia + 2] <= max[ib + 2] && min[ib + 2] <= max[ia + 2];
  };
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    const at = triangle * 3;
    const x0 = Math.floor(min[at] / cell);
    const y0 = Math.floor(min[at + 1] / cell);
    const z0 = Math.floor(min[at + 2] / cell);
    const x1 = Math.floor(max[at] / cell);
    const y1 = Math.floor(max[at + 1] / cell);
    const z1 = Math.floor(max[at + 2] / cell);
    const covered = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
    if (covered > 256) {
      overflow.push(triangle);
      continue;
    }
    const token = triangle + 1;
    for (let ix = x0; ix <= x1; ix += 1) {
      for (let iy = y0; iy <= y1; iy += 1) {
        for (let iz = z0; iz <= z1; iz += 1) {
          const bucket = grid.get(keyOf(ix, iy, iz));
          if (!bucket) continue;
          for (const other of bucket) {
            if (stamp[other] === token || !overlaps(triangle, other)) continue;
            stamp[other] = token;
            if (trianglesIntersect(
              positions,
              indices[at] - 1, indices[at + 1] - 1, indices[at + 2] - 1,
              indices[other * 3] - 1, indices[other * 3 + 1] - 1, indices[other * 3 + 2] - 1,
            )) {
              return { triangle, other };
            }
          }
        }
      }
    }
    for (let ix = x0; ix <= x1; ix += 1) {
      for (let iy = y0; iy <= y1; iy += 1) {
        for (let iz = z0; iz <= z1; iz += 1) {
          const key = keyOf(ix, iy, iz);
          const bucket = grid.get(key);
          if (bucket) bucket.push(triangle);
          else grid.set(key, [triangle]);
        }
      }
    }
    if (triangle > 0 && triangle % 250000 === 0) log(`self-intersection ${triangle} / ${triangles}`);
  }
  if (overflow.length) log(`checking ${overflow.length} large triangles`);
  for (const triangle of overflow) {
    const at = triangle * 3;
    for (let other = 0; other < triangles; other += 1) {
      if (other === triangle || !overlaps(triangle, other)) continue;
      if (trianglesIntersect(
        positions,
        indices[at] - 1, indices[at + 1] - 1, indices[at + 2] - 1,
        indices[other * 3] - 1, indices[other * 3 + 1] - 1, indices[other * 3 + 2] - 1,
      )) {
        return { triangle, other };
      }
    }
  }
  return null;
}

function readSite() {
  const site = JSON.parse(readFileSync(path.join(process.cwd(), SITE_FILE), "utf8")) as {
    contract?: string;
    axes?: { x?: string; y?: string; z?: string; unit?: string };
    site?: { ring?: [number, number][] };
  };
  if (site.contract !== "skill5-site-context-v1" || !site.axes || !site.site?.ring?.length) {
    throw new Error("The site model is missing its frame or parcel ring.");
  }
  return site;
}

function writeManifest(manifest: EnvelopeHandoffManifest) {
  const file = path.join(envelopeHandoffDir(), ENVELOPE_HANDOFF_MANIFEST);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(temporary, file);
}

async function main() {
  selfTestTriangles();
  const versions = listEnvelopeHandoffVersions();
  const manifest = readEnvelopeHandoffManifest();
  if (!manifest || versions.length === 0) throw new Error("No envelope handoff has been delivered.");
  const latest = versions[versions.length - 1];
  const objFile = path.join(envelopeHandoffDir(), manifest.file);
  if (!existsSync(objFile)) throw new Error(`Handoff mesh is missing: ${manifest.file}`);
  log(`checking ${manifest.file}`);
  const sha256 = await hashFile(objFile);
  const mesh = await readObj(objFile);
  const shape = topology(mesh);
  const bounds = meshBounds(mesh);
  const site = readSite();
  const frame = manifest.frame;
  const siteAxes = site.axes;
  const declaredFrame = frame?.x === ENVELOPE_HANDOFF_FRAME.x
    && frame?.y === ENVELOPE_HANDOFF_FRAME.y
    && frame?.z === ENVELOPE_HANDOFF_FRAME.z
    && frame?.origin === ENVELOPE_HANDOFF_FRAME.origin;
  const siteFrame = siteAxes?.x === "east" && siteAxes?.y === "up" && siteAxes?.z === "north" && (siteAxes.unit === "foot" || siteAxes.unit === "feet");
  const hashMatches = sha256 === manifest.sha256;
  const countMatches = shape.triangles === manifest.triangleCount;
  const latestMatches = manifest.version === latest;
  const box = manifest.boundingBox;
  const boxMatches = !!box
    && Math.abs(box.min[0] - bounds.minX) < 1e-3
    && Math.abs(box.min[1] - bounds.minY) < 1e-3
    && Math.abs(box.min[2] - bounds.minZ) < 1e-3
    && Math.abs(box.max[0] - bounds.maxX) < 1e-3
    && Math.abs(box.max[1] - bounds.maxY) < 1e-3
    && Math.abs(box.max[2] - bounds.maxZ) < 1e-3;
  const unitsOk = manifest.units === "feet" && declaredFrame && siteFrame && hashMatches && countMatches && latestMatches && boxMatches;

  const ring = site.site?.ring ?? [];
  let outside = 0;
  const steps = 8;
  for (let ix = 0; ix <= steps; ix += 1) {
    for (let iz = 0; iz <= steps; iz += 1) {
      const x = bounds.minX + (bounds.maxX - bounds.minX) * (ix / steps);
      const z = bounds.minZ + (bounds.maxZ - bounds.minZ) * (iz / steps);
      if (!pointInRing(ring, x, z)) outside += 1;
    }
  }
  const finiteBox = [bounds.minX, bounds.minY, bounds.minZ, bounds.maxX, bounds.maxY, bounds.maxZ].every(Number.isFinite);
  const inside = finiteBox && outside === 0 && bounds.maxX > bounds.minX && bounds.maxZ > bounds.minZ;

  const closedPass = shape.nonFinite === 0 && shape.badIndex === 0 && shape.degenerate === 0 && shape.open === 0 && shape.nonManifold === 0 && shape.triangles > 0;
  const volume = shape.triangles > 0 && shape.badIndex === 0 ? signedVolume(mesh) : 0;
  const inwardPass = shape.nonFinite === 0 && shape.badIndex === 0 && shape.inconsistent === 0 && shape.triangles > 0 && volume < 0;
  log("searching for self-intersections");
  const hit = shape.badIndex === 0 ? findSelfIntersection(mesh) : null;

  const checks: EnvelopeHandoffChecks = {
    closedMesh: check(
      closedPass,
      closedPass
        ? `${shape.triangles} triangles, no open edges`
        : `open ${shape.open}, non-manifold ${shape.nonManifold}, degenerate ${shape.degenerate}, bad index ${shape.badIndex}, non-finite ${shape.nonFinite}`,
    ),
    inwardNormals: check(
      inwardPass,
      inwardPass
        ? `consistent windings, signed volume ${volume.toExponential(3)} (inward)`
        : `inconsistent ${shape.inconsistent}, signed volume ${volume.toExponential(3)}`,
    ),
    noSelfIntersections: check(!hit, hit ? `triangles ${hit.triangle} and ${hit.other} intersect` : "no triangle intersections"),
    unitsAndFrame: check(
      unitsOk,
      unitsOk
        ? "feet, +X east, +Y up, +Z north, site model origin"
        : `units ${manifest.units}, hash ${hashMatches ? "ok" : "mismatch"}, triangles ${countMatches ? "ok" : "mismatch"}, latest ${latestMatches ? "ok" : "mismatch"}, box ${boxMatches ? "ok" : "mismatch"}, site frame ${siteFrame ? "ok" : "mismatch"}`,
    ),
    insideSite: check(
      inside,
      inside
        ? "bounding box is inside the site parcel"
        : `${outside} bounding-box samples fall outside the site parcel`,
    ),
    result: "fail",
  };
  checks.result = checks.closedMesh.pass && checks.inwardNormals.pass && checks.noSelfIntersections.pass && checks.unitsAndFrame.pass && checks.insideSite.pass
    ? "pass"
    : "fail";
  manifest.checks = checks;
  writeManifest(manifest);
  for (const name of ["closedMesh", "inwardNormals", "noSelfIntersections", "unitsAndFrame", "insideSite"] as const) {
    const item = checks[name];
    console.log(`${item.pass ? "pass" : "fail"}  ${name}  ${item.detail}`);
  }
  console.log(checks.result);
  if (checks.result !== "pass") process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
