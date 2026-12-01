/**
 * Interior-only surface pass. Reads a studio-block variant and writes
 * <variant>-interior. It does not modify the source variant.
 *
 * Usage: npx tsx scripts/interior-pass.ts <variant> <smoothIterations> [--strength mild|strong|v3]
 *
 * Exterior faces point out of the F5a footprint, toward the skin, and sit
 * within 12 ft of the outer boundary. Everything else is interior.
 * Taubin smoothing (λ 0.5, μ −0.53) moves interior vertices only.
 * Exterior faces, the interior/exterior boundary, vertices within 0.3 ft of
 * the slab stay fixed. An edge sharper than 35° stays fixed only when it
 * belongs to a connected crease run at least 1.5 ft long.
 *
 * mild keeps movement under 0.5 ft. strong allows 1.2 ft and 30 iterations,
 * stops when interior curvature would fall below 85% of the unsmoothed
 * surface, then runs a normal-guided bilateral pass on the interior.
 * v3 drops the curvature floor. It runs up to 150 Taubin steps, then 60
 * horizontal Laplacian steps inside the fills.json regions (plus 4 ft),
 * and stops on movement, volume, or a new self-intersection.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const LAMBDA = 0.5;
const MU = -0.53;
const BOUNDARY = 12;
const SLAB = 0.3;
const SHARP = 35;
const CREASE_RUN = 1.5;
const FACING = 0.35;
const VOLUME_LIMIT = 0.01;
const MOVE_MILD = 0.5;
const MOVE_STRONG = 1.2;
const CURVATURE_BAND = 0.85;
const MOVE_V3 = 1.5;
const MEAN_V3 = 0.4;
const CREASE_V3 = 3;
const FILL_MARGIN = 4;
const FILL_COLUMN = 10;
const H_STEPS = 60;
const ROUGH_SIGMA = 3;
const CHECK_EVERY = 20;

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Edge = { ax: number; az: number; bx: number; bz: number; ox: number; oz: number; minX: number; maxX: number; minZ: number; maxZ: number };

function resolveVariant(arg: string) {
  const direct = path.resolve(arg);
  const nested = path.join(process.cwd(), "data", "interpretation", "reformed", "studio-block", arg);
  const dir = existsSync(path.join(direct, "component-01.obj")) ? direct : nested;
  if (!existsSync(dir)) throw new Error(`variant not found: ${arg}`);
  const walls = readdirSync(dir).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  if (!walls.length) throw new Error(`no component meshes in ${dir}`);
  return { name: path.basename(dir), dir, walls };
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

function writeObj(file: string, mesh: Mesh) {
  const lines: string[] = [];
  const p = mesh.positions;
  for (let index = 0; index < p.length; index += 3) lines.push(`v ${p[index]} ${p[index + 1]} ${p[index + 2]}`);
  const idx = mesh.indices;
  for (let index = 0; index < idx.length; index += 3) lines.push(`f ${idx[index] + 1} ${idx[index + 1] + 1} ${idx[index + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
}

function outerRing() {
  const outline = JSON.parse(readFileSync(path.join(process.cwd(), "data", "interpretation", "reformed", "building", "floor-F5a-outline.json"), "utf8")) as { rings: [number, number][][] };
  let best = outline.rings[0];
  let bestArea = 0;
  let signed = 0;
  for (const ring of outline.rings) {
    let area = 0;
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) area += ring[previous][0] * ring[index][1] - ring[index][0] * ring[previous][1];
    if (Math.abs(area) > Math.abs(bestArea)) {
      best = ring;
      bestArea = area;
      signed = area;
    }
  }
  const winding = signed >= 0 ? 1 : -1;
  const edges: Edge[] = [];
  for (let index = 0; index < best.length; index += 1) {
    const a = best[index];
    const b = best[(index + 1) % best.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const length = Math.hypot(dx, dz) || 1;
    edges.push({
      ax: a[0], az: a[1], bx: b[0], bz: b[1],
      ox: (dz / length) * winding,
      oz: (-dx / length) * winding,
      minX: Math.min(a[0], b[0]),
      maxX: Math.max(a[0], b[0]),
      minZ: Math.min(a[1], b[1]),
      maxZ: Math.max(a[1], b[1]),
    });
  }
  return edges;
}

function edgeIndex(edges: Edge[]) {
  const cell = 16;
  const grid = new Map<string, number[]>();
  for (let index = 0; index < edges.length; index += 1) {
    const edge = edges[index];
    const x0 = Math.floor(edge.minX / cell);
    const x1 = Math.floor(edge.maxX / cell);
    const z0 = Math.floor(edge.minZ / cell);
    const z1 = Math.floor(edge.maxZ / cell);
    for (let gz = z0; gz <= z1; gz += 1) {
      for (let gx = x0; gx <= x1; gx += 1) {
        const key = `${gx}:${gz}`;
        const list = grid.get(key);
        if (list) list.push(index);
        else grid.set(key, [index]);
      }
    }
  }
  return { cell, grid, edges };
}

function nearestBoundary(index: ReturnType<typeof edgeIndex>, x: number, z: number) {
  const { cell, grid, edges } = index;
  const gx = Math.floor(x / cell);
  const gz = Math.floor(z / cell);
  let best = Infinity;
  let ox = 0;
  let oz = 0;
  for (let dz = -1; dz <= 1; dz += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const list = grid.get(`${gx + dx}:${gz + dz}`);
      if (!list) continue;
      for (const id of list) {
          const edge = edges[id];
          const abx = edge.bx - edge.ax;
          const abz = edge.bz - edge.az;
          const length = abx * abx + abz * abz || 1;
          let t = ((x - edge.ax) * abx + (z - edge.az) * abz) / length;
          t = Math.max(0, Math.min(1, t));
          const distance = Math.hypot(x - (edge.ax + abx * t), z - (edge.az + abz * t));
          if (distance < best) {
            best = distance;
            ox = edge.ox;
            oz = edge.oz;
        }
      }
    }
  }
  return { distance: best, ox, oz };
}

function classify(mesh: Mesh, index: ReturnType<typeof edgeIndex>) {
  const faces = mesh.indices.length / 3;
  const exterior = new Uint8Array(faces);
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let face = 0; face < faces; face += 1) {
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const cx = (p[a] + p[b] + p[c]) / 3;
    const cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    const abx = p[b] - p[a];
    const aby = p[b + 1] - p[a + 1];
    const abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a];
    const acy = p[c + 1] - p[a + 1];
    const acz = p[c + 2] - p[a + 2];
    const nx = aby * acz - abz * acy;
    const nz = abx * acy - aby * acx;
    const horizontal = Math.hypot(nx, nz);
    if (horizontal < 1e-8) continue;
    const boundary = nearestBoundary(index, cx, cz);
    if (boundary.distance > BOUNDARY) continue;
    const facing = (nx * boundary.ox + nz * boundary.oz) / horizontal;
    if (facing >= FACING) exterior[face] = 1;
  }
  return exterior;
}

function neighborsOf(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const sets = Array.from({ length: count }, () => new Set<number>());
  const idx = mesh.indices;
  const add = (a: number, b: number) => {
    if (a !== b) sets[a].add(b);
  };
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face];
    const b = idx[face + 1];
    const c = idx[face + 2];
    add(a, b); add(b, a); add(b, c); add(c, b); add(c, a); add(a, c);
  }
  return sets.map((set) => [...set]);
}

function fixedVertices(mesh: Mesh, exterior: Uint8Array, creaseRun = CREASE_RUN) {
  const count = mesh.positions.length / 3;
  const fixed = new Uint8Array(count);
  const onExterior = new Uint8Array(count);
  const onInterior = new Uint8Array(count);
  const idx = mesh.indices;
  const p = mesh.positions;
  for (let face = 0; face < exterior.length; face += 1) {
    const mark = exterior[face] ? onExterior : onInterior;
    mark[idx[face * 3]] = 1;
    mark[idx[face * 3 + 1]] = 1;
    mark[idx[face * 3 + 2]] = 1;
  }
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (onExterior[vertex]) fixed[vertex] = 1;
    if (onExterior[vertex] && onInterior[vertex]) fixed[vertex] = 1;
    if (p[vertex * 3 + 1] <= SLAB) fixed[vertex] = 1;
  }
  const faces = idx.length / 3;
  const normals = new Float32Array(faces * 3);
  for (let face = 0; face < faces; face += 1) {
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[face * 3] = nx / length;
    normals[face * 3 + 1] = ny / length;
    normals[face * 3 + 2] = nz / length;
  }
  const edges = new Map<string, number[]>();
  const add = (a: number, b: number, face: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const list = edges.get(key);
    if (list) list.push(face);
    else edges.set(key, [face]);
  };
  for (let face = 0; face < faces; face += 1) {
    add(idx[face * 3], idx[face * 3 + 1], face);
    add(idx[face * 3 + 1], idx[face * 3 + 2], face);
    add(idx[face * 3 + 2], idx[face * 3], face);
  }
  const limit = Math.cos(SHARP * Math.PI / 180);
  let boundaryEdges = 0;
  const sharp: { key: string; a: number; b: number; length: number }[] = [];
  for (const [key, at] of edges) {
    const [a, b] = key.split(":").map(Number);
    if (at.length !== 2) {
      fixed[a] = 1;
      fixed[b] = 1;
      continue;
    }
    const dot = normals[at[0] * 3] * normals[at[1] * 3] + normals[at[0] * 3 + 1] * normals[at[1] * 3 + 1] + normals[at[0] * 3 + 2] * normals[at[1] * 3 + 2];
    if (dot >= limit) continue;
    if (exterior[at[0]] !== exterior[at[1]]) boundaryEdges += 1;
    const length = Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
    sharp.push({ key, a, b, length });
  }
  const byVertex = new Map<number, number[]>();
  sharp.forEach((edge, index) => {
    for (const vertex of [edge.a, edge.b]) {
      const list = byVertex.get(vertex);
      if (list) list.push(index);
      else byVertex.set(vertex, [index]);
    }
  });
  const seen = new Uint8Array(sharp.length);
  for (let start = 0; start < sharp.length; start += 1) {
    if (seen[start]) continue;
    const chain = [start];
    seen[start] = 1;
    for (let head = 0; head < chain.length; head += 1) {
      const edge = sharp[chain[head]];
      for (const vertex of [edge.a, edge.b]) {
        for (const next of byVertex.get(vertex) ?? []) {
          if (seen[next]) continue;
          seen[next] = 1;
          chain.push(next);
        }
      }
    }
    let length = 0;
    for (const index of chain) length += sharp[index].length;
    if (length < creaseRun) continue;
    for (const index of chain) {
      fixed[sharp[index].a] = 1;
      fixed[sharp[index].b] = 1;
    }
  }
  return { fixed, boundaryEdges };
}

function volumeOf(mesh: Mesh) {
  const p = mesh.positions;
  const idx = mesh.indices;
  let sum = 0;
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face] * 3;
    const b = idx[face + 1] * 3;
    const c = idx[face + 2] * 3;
    sum += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]);
    sum += p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]);
    sum += p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return Math.abs(sum) / 6;
}

function manifold(mesh: Mesh) {
  const edges = new Map<string, number>();
  const idx = mesh.indices;
  const add = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  for (let face = 0; face < idx.length; face += 3) {
    add(idx[face], idx[face + 1]);
    add(idx[face + 1], idx[face + 2]);
    add(idx[face + 2], idx[face]);
  }
  for (const count of edges.values()) if (count !== 2) return false;
  return true;
}

function interiorMetric(mesh: Mesh, exterior: Uint8Array) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const faces = idx.length / 3;
  const normals = new Float32Array(faces * 3);
  const use = new Uint8Array(faces);
  let surface = 0;
  for (let face = 0; face < faces; face += 1) {
    if (exterior[face]) continue;
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const cy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
    const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[face * 3] = nx / length;
    normals[face * 3 + 1] = ny / length;
    normals[face * 3 + 2] = nz / length;
    if (cy <= 1) continue;
    use[face] = 1;
    surface += length * 0.5;
  }
  const edges = new Map<string, number[]>();
  const add = (a: number, b: number, face: number) => {
    if (!use[face]) return;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const list = edges.get(key);
    if (list) list.push(face);
    else edges.set(key, [face]);
  };
  for (let face = 0; face < faces; face += 1) {
    add(idx[face * 3], idx[face * 3 + 1], face);
    add(idx[face * 3 + 1], idx[face * 3 + 2], face);
    add(idx[face * 3 + 2], idx[face * 3], face);
  }
  let total = 0;
  let sharp = 0;
  let turn = 0;
  for (const [key, at] of edges) {
    if (at.length !== 2) continue;
    const [a, b] = key.split(":").map(Number);
    const length = Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
    const dot = normals[at[0] * 3] * normals[at[1] * 3] + normals[at[0] * 3 + 1] * normals[at[1] * 3 + 1] + normals[at[0] * 3 + 2] * normals[at[1] * 3 + 2];
    const angle = Math.acos(Math.min(1, Math.max(-1, dot)));
    total += length;
    if (angle > Math.PI / 6) sharp += length;
    turn += angle * length;
  }
  return {
    curvature: surface > 0 ? turn / surface : 0,
    over30: total > 0 ? sharp / total : 0,
  };
}

function vertexNormals(mesh: Mesh) {
  const normals = new Float32Array(mesh.positions.length);
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face] * 3;
    const b = idx[face + 1] * 3;
    const c = idx[face + 2] * 3;
    const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
    normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
    normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
  }
  for (let index = 0; index < normals.length; index += 3) {
    const length = Math.hypot(normals[index], normals[index + 1], normals[index + 2]) || 1;
    normals[index] /= length;
    normals[index + 1] /= length;
    normals[index + 2] /= length;
  }
  return normals;
}

function movementOf(current: Float32Array, source: Float32Array) {
  let movement = 0;
  for (let index = 0; index < source.length; index += 3) {
    movement = Math.max(movement, Math.hypot(current[index] - source[index], current[index + 1] - source[index + 1], current[index + 2] - source[index + 2]));
  }
  return movement;
}

function smooth(mesh: Mesh, fixed: Uint8Array, iterations: number, neighbors: number[][], moveLimit: number, curvatureOf: (() => number) | null) {
  const source = Float32Array.from(mesh.positions);
  const accepted = Float32Array.from(mesh.positions);
  const next = new Float32Array(mesh.positions.length);
  const baseVolume = volumeOf(mesh);
  const baseCurvature = curvatureOf ? curvatureOf() : 0;
  let kept = 0;
  let stop = "iterations";
  const apply = (factor: number) => {
    const p = mesh.positions;
    for (let vertex = 0; vertex < neighbors.length; vertex += 1) {
      const base = vertex * 3;
      if (fixed[vertex] || neighbors[vertex].length === 0) {
        next[base] = p[base];
        next[base + 1] = p[base + 1];
        next[base + 2] = p[base + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      for (const other of neighbors[vertex]) {
        x += p[other * 3];
        y += p[other * 3 + 1];
        z += p[other * 3 + 2];
      }
      const scale = 1 / neighbors[vertex].length;
      next[base] = p[base] + factor * (x * scale - p[base]);
      next[base + 1] = p[base + 1] + factor * (y * scale - p[base + 1]);
      next[base + 2] = p[base + 2] + factor * (z * scale - p[base + 2]);
    }
    p.set(next);
  };
  const reject = (reason: string) => {
    mesh.positions.set(accepted);
    stop = reason;
  };
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    apply(LAMBDA);
    apply(MU);
    const movement = movementOf(mesh.positions, source);
    const change = baseVolume > 0 ? Math.abs(volumeOf(mesh) - baseVolume) / baseVolume : 0;
    const curvature = curvatureOf ? curvatureOf() : baseCurvature;
    const ratio = baseCurvature > 0 ? curvature / baseCurvature : 1;
    if (movement > moveLimit) reject("movement");
    else if (change > VOLUME_LIMIT || !manifold(mesh)) reject(change > VOLUME_LIMIT ? "volume" : "manifold");
    else if (curvatureOf && ratio < CURVATURE_BAND) reject("curvature");
    else {
      accepted.set(mesh.positions);
      kept += 1;
      continue;
    }
    break;
  }
  const change = baseVolume > 0 ? (volumeOf(mesh) - baseVolume) / baseVolume : 0;
  return { iterations: kept, movement: movementOf(mesh.positions, source), volumeChange: change, manifold: manifold(mesh), stop, baseCurvature };
}

function bilateral(mesh: Mesh, fixed: Uint8Array, neighbors: number[][], moveLimit: number, source: Float32Array, curvatureOf: () => number, baseCurvature: number) {
  const accepted = Float32Array.from(mesh.positions);
  const next = new Float32Array(mesh.positions.length);
  const baseVolume = volumeOf({ positions: source, indices: mesh.indices });
  const sigmaC = 1.6;
  const sigmaS = 0.4;
  let kept = 0;
  for (let pass = 0; pass < 4; pass += 1) {
    const normals = vertexNormals(mesh);
    const p = mesh.positions;
    for (let vertex = 0; vertex < neighbors.length; vertex += 1) {
      const base = vertex * 3;
      if (fixed[vertex] || neighbors[vertex].length === 0) {
        next[base] = p[base];
        next[base + 1] = p[base + 1];
        next[base + 2] = p[base + 2];
        continue;
      }
      const nx = normals[base];
      const ny = normals[base + 1];
      const nz = normals[base + 2];
      let sum = 0;
      let weight = 0;
      for (const other of neighbors[vertex]) {
        const ox = p[other * 3] - p[base];
        const oy = p[other * 3 + 1] - p[base + 1];
        const oz = p[other * 3 + 2] - p[base + 2];
        const distance = Math.hypot(ox, oy, oz);
        const offset = nx * ox + ny * oy + nz * oz;
        const spatial = Math.exp(-(distance * distance) / (2 * sigmaC * sigmaC));
        const range = Math.exp(-(offset * offset) / (2 * sigmaS * sigmaS));
        const sample = spatial * range;
        sum += sample * offset;
        weight += sample;
      }
      const shift = weight > 0 ? sum / weight : 0;
      next[base] = p[base] + nx * shift;
      next[base + 1] = p[base + 1] + ny * shift;
      next[base + 2] = p[base + 2] + nz * shift;
    }
    p.set(next);
    const movement = movementOf(p, source);
    const change = baseVolume > 0 ? Math.abs(volumeOf(mesh) - baseVolume) / baseVolume : 0;
    const ratio = baseCurvature > 0 ? curvatureOf() / baseCurvature : 1;
    if (movement > moveLimit || change > VOLUME_LIMIT || !manifold(mesh) || ratio < CURVATURE_BAND) {
      mesh.positions.set(accepted);
      break;
    }
    accepted.set(mesh.positions);
    kept += 1;
  }
  return kept;
}

function deviationOf(current: Float32Array, source: Float32Array, fixed: Uint8Array) {
  let max = 0;
  let sum = 0;
  let count = 0;
  for (let vertex = 0; vertex < fixed.length; vertex += 1) {
    const base = vertex * 3;
    const distance = Math.hypot(current[base] - source[base], current[base + 1] - source[base + 1], current[base + 2] - source[base + 2]);
    if (distance > max) max = distance;
    if (fixed[vertex]) continue;
    sum += distance;
    count += 1;
  }
  return { max, mean: count ? sum / count : 0 };
}

function interiorOnly(mesh: Mesh, exterior: Uint8Array) {
  const count = mesh.positions.length / 3;
  const onExterior = new Uint8Array(count);
  const onInterior = new Uint8Array(count);
  const idx = mesh.indices;
  for (let face = 0; face < exterior.length; face += 1) {
    const mark = exterior[face] ? onExterior : onInterior;
    mark[idx[face * 3]] = 1;
    mark[idx[face * 3 + 1]] = 1;
    mark[idx[face * 3 + 2]] = 1;
  }
  const mask = new Uint8Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) if (onInterior[vertex] && !onExterior[vertex]) mask[vertex] = 1;
  return mask;
}

function fillZones(dir: string, component: string) {
  const own = path.join(dir, "fills.json");
  const sibling = path.join(path.dirname(dir), "S2g", "fills.json");
  const file = existsSync(own) ? own : sibling;
  if (!existsSync(file)) return [];
  const body = JSON.parse(readFileSync(file, "utf8")) as { fills?: { component: string; x: number; z: number; volume: number }[] };
  return (body.fills ?? []).filter((fill) => fill.component === component).map((fill) => ({
    x: fill.x,
    z: fill.z,
    radius: Math.sqrt(Math.max(fill.volume, 0) / (Math.PI * FILL_COLUMN)) + FILL_MARGIN,
  }));
}

function horizontalMask(mesh: Mesh, fixed: Uint8Array, zones: { x: number; z: number; radius: number }[]) {
  const mask = new Uint8Array(fixed.length);
  const p = mesh.positions;
  for (let vertex = 0; vertex < fixed.length; vertex += 1) {
    if (fixed[vertex]) continue;
    const x = p[vertex * 3];
    const z = p[vertex * 3 + 2];
    for (const zone of zones) {
      if ((x - zone.x) ** 2 + (z - zone.z) ** 2 <= zone.radius * zone.radius) {
        mask[vertex] = 1;
        break;
      }
    }
  }
  return mask;
}

function diffuse(mesh: Mesh, fixed: Uint8Array, neighbors: number[][], factor: number, horizontal: Uint8Array | null) {
  const count = fixed.length;
  const p = mesh.positions;
  const next = new Float32Array(p.length);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const base = vertex * 3;
    if (fixed[vertex] || (horizontal && !horizontal[vertex])) {
      next[base] = p[base];
      next[base + 1] = p[base + 1];
      next[base + 2] = p[base + 2];
      continue;
    }
    let sx = 0;
    let sy = 0;
    let sz = 0;
    const ring = neighbors[vertex];
    for (const other of ring) {
      sx += p[other * 3];
      sy += p[other * 3 + 1];
      sz += p[other * 3 + 2];
    }
    const n = ring.length || 1;
    next[base] = p[base] + factor * (sx / n - p[base]);
    next[base + 1] = horizontal ? p[base + 1] : p[base + 1] + factor * (sy / n - p[base + 1]);
    next[base + 2] = p[base + 2] + factor * (sz / n - p[base + 2]);
  }
  p.set(next);
}

function taubinStep(mesh: Mesh, fixed: Uint8Array, neighbors: number[][]) {
  diffuse(mesh, fixed, neighbors, LAMBDA, null);
  diffuse(mesh, fixed, neighbors, MU, null);
}

function edgeHitsTriangle(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det > -1e-7 && det < 1e-7) return false;
  const inv = 1 / det;
  const tx = ox - ax;
  const ty = oy - ay;
  const tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < 0.05 || u > 0.95) return false;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0.05 || u + v > 0.95) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  if (t <= 0.05 || t >= 0.95) return false;
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const nlen = Math.hypot(nx, ny, nz) || 1;
  const da = Math.abs((nx * (ox - ax) + ny * (oy - ay) + nz * (oz - az)) / nlen);
  const db = Math.abs((nx * (ox + dx - ax) + ny * (oy + dy - ay) + nz * (oz + dz - az)) / nlen);
  return Math.min(da, db) >= 0.05;
}

function selfIntersects(mesh: Mesh, moved: Uint8Array | null, known: Set<string> | null = null, collect: Set<string> | null = null) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const faces = idx.length / 3;
  const box = new Float32Array(faces * 6);
  const live = new Uint8Array(faces);
  const CELL = 3;
  const buckets = new Map<number, number[]>();
  for (let face = 0; face < faces; face += 1) {
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const minX = Math.min(p[a], p[b], p[c]);
    const minY = Math.min(p[a + 1], p[b + 1], p[c + 1]);
    const minZ = Math.min(p[a + 2], p[b + 2], p[c + 2]);
    const maxX = Math.max(p[a], p[b], p[c]);
    const maxY = Math.max(p[a + 1], p[b + 1], p[c + 1]);
    const maxZ = Math.max(p[a + 2], p[b + 2], p[c + 2]);
    const ux = p[b] - p[a];
    const uy = p[b + 1] - p[a + 1];
    const uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a];
    const vy = p[c + 1] - p[a + 1];
    const vz = p[c + 2] - p[a + 2];
    const cross = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (cross < 1e-4) continue;
    live[face] = 1;
    const at = face * 6;
    box[at] = minX;
    box[at + 1] = minY;
    box[at + 2] = minZ;
    box[at + 3] = maxX;
    box[at + 4] = maxY;
    box[at + 5] = maxZ;
    const x0 = Math.floor(minX / CELL);
    const y0 = Math.floor(minY / CELL);
    const z0 = Math.floor(minZ / CELL);
    const x1 = Math.floor(maxX / CELL);
    const y1 = Math.floor(maxY / CELL);
    const z1 = Math.floor(maxZ / CELL);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        for (let z = z0; z <= z1; z += 1) {
          const key = ((x + 5000) * 20001 + (y + 500)) * 20001 + (z + 5000);
          const list = buckets.get(key);
          if (list) list.push(face);
          else buckets.set(key, [face]);
        }
      }
    }
  }
  const seen = new Uint32Array(faces);
  let stamp = 1;
  const hit = (left: number, right: number) => {
    const ia = idx[left * 3];
    const ib = idx[left * 3 + 1];
    const ic = idx[left * 3 + 2];
    const ja = idx[right * 3];
    const jb = idx[right * 3 + 1];
    const jc = idx[right * 3 + 2];
    if (ia === ja || ia === jb || ia === jc || ib === ja || ib === jb || ib === jc || ic === ja || ic === jb || ic === jc) return false;
    const la = box[left * 6];
    if (box[right * 6 + 3] < la || box[left * 6 + 3] < box[right * 6]) return false;
    if (box[right * 6 + 4] < box[left * 6 + 1] || box[left * 6 + 4] < box[right * 6 + 1]) return false;
    if (box[right * 6 + 5] < box[left * 6 + 2] || box[left * 6 + 5] < box[right * 6 + 2]) return false;
    const ax = p[ia * 3];
    const ay = p[ia * 3 + 1];
    const az = p[ia * 3 + 2];
    const bx = p[ib * 3];
    const by = p[ib * 3 + 1];
    const bz = p[ib * 3 + 2];
    const cx = p[ic * 3];
    const cy = p[ic * 3 + 1];
    const cz = p[ic * 3 + 2];
    const dx = p[ja * 3];
    const dy = p[ja * 3 + 1];
    const dz = p[ja * 3 + 2];
    const ex = p[jb * 3];
    const ey = p[jb * 3 + 1];
    const ez = p[jb * 3 + 2];
    const fx = p[jc * 3];
    const fy = p[jc * 3 + 1];
    const fz = p[jc * 3 + 2];
    const crossing = edgeHitsTriangle(ax, ay, az, bx - ax, by - ay, bz - az, dx, dy, dz, ex, ey, ez, fx, fy, fz)
      || edgeHitsTriangle(bx, by, bz, cx - bx, cy - by, cz - bz, dx, dy, dz, ex, ey, ez, fx, fy, fz)
      || edgeHitsTriangle(cx, cy, cz, ax - cx, ay - cy, az - cz, dx, dy, dz, ex, ey, ez, fx, fy, fz)
      || edgeHitsTriangle(dx, dy, dz, ex - dx, ey - dy, ez - dz, ax, ay, az, bx, by, bz, cx, cy, cz)
      || edgeHitsTriangle(ex, ey, ez, fx - ex, fy - ey, fz - ez, ax, ay, az, bx, by, bz, cx, cy, cz)
      || edgeHitsTriangle(fx, fy, fz, dx - fx, dy - fy, dz - fz, ax, ay, az, bx, by, bz, cx, cy, cz);
    return crossing;
  };
  for (let face = 0; face < faces; face += 1) {
    if (!live[face]) continue;
    if (moved && !moved[face]) continue;
    const x0 = Math.floor(box[face * 6] / CELL);
    const y0 = Math.floor(box[face * 6 + 1] / CELL);
    const z0 = Math.floor(box[face * 6 + 2] / CELL);
    const x1 = Math.floor(box[face * 6 + 3] / CELL);
    const y1 = Math.floor(box[face * 6 + 4] / CELL);
    const z1 = Math.floor(box[face * 6 + 5] / CELL);
    stamp += 1;
    if (stamp === 0xffffffff) {
      seen.fill(0);
      stamp = 1;
    }
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        for (let z = z0; z <= z1; z += 1) {
          const list = buckets.get(((x + 5000) * 20001 + (y + 500)) * 20001 + (z + 5000));
          if (!list) continue;
          for (const other of list) {
            if (other === face || !live[other] || seen[other] === stamp) continue;
            if (moved ? other < face && moved[other] : other < face) continue;
            seen[other] = stamp;
            if (hit(face, other)) {
              const key = face < other ? `${face}:${other}` : `${other}:${face}`;
              if (known?.has(key)) continue;
              if (collect) {
                collect.add(key);
                continue;
              }
              return true;
            }
          }
        }
      }
    }
  }
  return false;
}

function movedFaces(mesh: Mesh, before: Float32Array, slack: number) {
  const idx = mesh.indices;
  const p = mesh.positions;
  const faces = idx.length / 3;
  const moved = new Uint8Array(faces);
  for (let face = 0; face < faces; face += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = idx[face * 3 + corner] * 3;
      if (Math.hypot(p[vertex] - before[vertex], p[vertex + 1] - before[vertex + 1], p[vertex + 2] - before[vertex + 2]) > slack) {
        moved[face] = 1;
        break;
      }
    }
  }
  return moved;
}

function roughnessOf(mesh: Mesh, interior: Uint8Array, neighbors: number[][]) {
  const p = mesh.positions;
  const count = interior.length;
  let edgeSum = 0;
  let edgeN = 0;
  for (let vertex = 0; vertex < count; vertex += 29) {
    const base = vertex * 3;
    for (const other of neighbors[vertex]) {
      edgeSum += Math.hypot(p[other * 3] - p[base], p[other * 3 + 1] - p[base + 1], p[other * 3 + 2] - p[base + 2]);
      edgeN += 1;
    }
  }
  const meanEdge = edgeN ? edgeSum / edgeN : 0.5;
  const steps = Math.min(140, Math.max(12, Math.round((ROUGH_SIGMA / meanEdge) ** 2)));
  let read = Float32Array.from(p);
  let write = new Float32Array(p.length);
  for (let step = 0; step < steps; step += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const ring = neighbors[vertex];
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (const other of ring) {
        sx += read[other * 3];
        sy += read[other * 3 + 1];
        sz += read[other * 3 + 2];
      }
      const n = ring.length || 1;
      const base = vertex * 3;
      write[base] = sx / n;
      write[base + 1] = sy / n;
      write[base + 2] = sz / n;
    }
    const swap = read;
    read = write;
    write = swap;
  }
  let sum = 0;
  let n = 0;
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (!interior[vertex]) continue;
    const dx = p[vertex * 3] - read[vertex * 3];
    const dy = p[vertex * 3 + 1] - read[vertex * 3 + 1];
    const dz = p[vertex * 3 + 2] - read[vertex * 3 + 2];
    sum += dx * dx + dy * dy + dz * dz;
    n += 1;
  }
  return n ? Math.sqrt(sum / n) : 0;
}

function guardReason(mesh: Mesh, source: Float32Array, fixed: Uint8Array, baseVolume: number) {
  const move = deviationOf(mesh.positions, source, fixed);
  if (move.max > MOVE_V3) return "movement";
  if (move.mean > MEAN_V3) return "mean";
  const change = baseVolume > 0 ? Math.abs(volumeOf(mesh) - baseVolume) / baseVolume : 0;
  if (change > VOLUME_LIMIT) return "volume";
  if (!manifold(mesh)) return "manifold";
  return null;
}

function guarded(mesh: Mesh, fixed: Uint8Array, neighbors: number[][], source: Float32Array, baseVolume: number, steps: number, horizontal: Uint8Array | null, label: string, known: Set<string>) {
  const accepted = Float32Array.from(mesh.positions);
  let kept = 0;
  let stop = "iterations";
  for (let step = 0; step < steps; step += 1) {
    const prior = Float32Array.from(mesh.positions);
    if (horizontal) diffuse(mesh, fixed, neighbors, LAMBDA, horizontal);
    else taubinStep(mesh, fixed, neighbors);
    const reason = guardReason(mesh, source, fixed, baseVolume);
    const started = Date.now();
    const crossing = reason ? false : selfIntersects(mesh, null, known);
    if ((step + 1) % 20 === 0 || reason || crossing) console.log(`${label} step ${step + 1} ${Date.now() - started}ms ${reason ?? (crossing ? "intersection" : "ok")}`);
    if (reason || crossing) {
      mesh.positions.set(prior);
      stop = reason ?? "intersection";
      break;
    }
    accepted.set(mesh.positions);
    kept += 1;
  }
  mesh.positions.set(accepted);
  return { iterations: kept, stop };
}

function sampleHits(mesh: Mesh, limit: number) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const faces = idx.length / 3;
  const found: { left: number; right: number; dot: number }[] = [];
  const CELL = 3;
  const buckets = new Map<number, number[]>();
  const box = new Float32Array(faces * 6);
  for (let face = 0; face < faces; face += 1) {
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const minX = Math.min(p[a], p[b], p[c]);
    const minY = Math.min(p[a + 1], p[b + 1], p[c + 1]);
    const minZ = Math.min(p[a + 2], p[b + 2], p[c + 2]);
    const maxX = Math.max(p[a], p[b], p[c]);
    const maxY = Math.max(p[a + 1], p[b + 1], p[c + 1]);
    const maxZ = Math.max(p[a + 2], p[b + 2], p[c + 2]);
    const at = face * 6;
    box[at] = minX;
    box[at + 1] = minY;
    box[at + 2] = minZ;
    box[at + 3] = maxX;
    box[at + 4] = maxY;
    box[at + 5] = maxZ;
    const x0 = Math.floor(minX / CELL);
    const y0 = Math.floor(minY / CELL);
    const z0 = Math.floor(minZ / CELL);
    const x1 = Math.floor(maxX / CELL);
    const y1 = Math.floor(maxY / CELL);
    const z1 = Math.floor(maxZ / CELL);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        for (let z = z0; z <= z1; z += 1) {
          const key = ((x + 5000) * 20001 + (y + 500)) * 20001 + (z + 5000);
          const list = buckets.get(key);
          if (list) list.push(face);
          else buckets.set(key, [face]);
        }
      }
    }
  }
  const seen = new Uint32Array(faces);
  let stamp = 1;
  const normal = (face: number) => {
    const a = idx[face * 3] * 3;
    const b = idx[face * 3 + 1] * 3;
    const c = idx[face * 3 + 2] * 3;
    const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
    const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    const length = Math.hypot(nx, ny, nz) || 1;
    return [nx / length, ny / length, nz / length];
  };
  for (let face = 0; face < faces && found.length < limit; face += 1) {
    const x0 = Math.floor(box[face * 6] / CELL);
    const y0 = Math.floor(box[face * 6 + 1] / CELL);
    const z0 = Math.floor(box[face * 6 + 2] / CELL);
    const x1 = Math.floor(box[face * 6 + 3] / CELL);
    const y1 = Math.floor(box[face * 6 + 4] / CELL);
    const z1 = Math.floor(box[face * 6 + 5] / CELL);
    stamp += 1;
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        for (let z = z0; z <= z1; z += 1) {
          const list = buckets.get(((x + 5000) * 20001 + (y + 500)) * 20001 + (z + 5000));
          if (!list) continue;
          for (const other of list) {
            if (other <= face || seen[other] === stamp) continue;
            seen[other] = stamp;
            const ia = idx[face * 3];
            const ib = idx[face * 3 + 1];
            const ic = idx[face * 3 + 2];
            const ja = idx[other * 3];
            const jb = idx[other * 3 + 1];
            const jc = idx[other * 3 + 2];
            if (ia === ja || ia === jb || ia === jc || ib === ja || ib === jb || ib === jc || ic === ja || ic === jb || ic === jc) continue;
            const ax = p[ia * 3];
            const ay = p[ia * 3 + 1];
            const az = p[ia * 3 + 2];
            const bx = p[ib * 3];
            const by = p[ib * 3 + 1];
            const bz = p[ib * 3 + 2];
            const cx = p[ic * 3];
            const cy = p[ic * 3 + 1];
            const cz = p[ic * 3 + 2];
            const dx = p[ja * 3];
            const dy = p[ja * 3 + 1];
            const dz = p[ja * 3 + 2];
            const ex = p[jb * 3];
            const ey = p[jb * 3 + 1];
            const ez = p[jb * 3 + 2];
            const fx = p[jc * 3];
            const fy = p[jc * 3 + 1];
            const fz = p[jc * 3 + 2];
            const crossing = edgeHitsTriangle(ax, ay, az, bx - ax, by - ay, bz - az, dx, dy, dz, ex, ey, ez, fx, fy, fz)
              || edgeHitsTriangle(bx, by, bz, cx - bx, cy - by, cz - bz, dx, dy, dz, ex, ey, ez, fx, fy, fz)
              || edgeHitsTriangle(cx, cy, cz, ax - cx, ay - cy, az - cz, dx, dy, dz, ex, ey, ez, fx, fy, fz);
            if (!crossing) continue;
            const n0 = normal(face);
            const n1 = normal(other);
            const dot = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
            found.push({ left: face, right: other, dot: Number(dot.toFixed(3)) });
            if (found.length >= limit) return found;
          }
        }
      }
    }
  }
  return found;
}

function runV3(variant: ReturnType<typeof resolveVariant>) {
  const outFlag = process.argv.indexOf("--out");
  const outDir = outFlag >= 0 ? path.resolve(process.argv[outFlag + 1]) : path.join(path.dirname(variant.dir), `${variant.name}-interior-v3`);
  mkdirSync(outDir, { recursive: true });
  if (existsSync(path.join(variant.dir, "floor.obj"))) copyFileSync(path.join(variant.dir, "floor.obj"), path.join(outDir, "floor.obj"));
  if (existsSync(path.join(variant.dir, "components.json"))) copyFileSync(path.join(variant.dir, "components.json"), path.join(outDir, "components.json"));
  const boundary = edgeIndex(outerRing());
  const tags: Record<string, { exteriorFaces: number; interiorFaces: number; tags: string }> = {};
  const rows = [];
  const probe = edgeHitsTriangle(0.2, 0.2, -1, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 1, 0);
  const clear = edgeHitsTriangle(5, 5, 5, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0);
  if (!probe || clear) throw new Error("triangle intersection self-test failed");
  for (const file of variant.walls) {
    const label = file.match(/(\d+)/)?.[1] ?? file;
    const sourceFile = path.join(variant.dir, file);
    const mesh = readObj(sourceFile);
    const exterior = classify(mesh, boundary);
    let exteriorFaces = 0;
    for (const flag of exterior) exteriorFaces += flag;
    const { fixed, boundaryEdges } = fixedVertices(mesh, exterior, CREASE_V3);
    const neighbors = neighborsOf(mesh);
    const interior = interiorOnly(mesh, exterior);
    const source = Float32Array.from(mesh.positions);
    const baseVolume = volumeOf(mesh);
    const known = new Set<string>();
    selfIntersects(mesh, null, null, known);
    if (known.size) console.log(`${label} source pairs ${known.size}`);
    const roughBefore = roughnessOf(mesh, interior, neighbors);
    console.log(`${label} roughness before ${roughBefore.toFixed(4)}`);
    const taubin = guarded(mesh, fixed, neighbors, source, baseVolume, 150, null, label, known);
    const zones = fillZones(variant.dir, label);
    const horizontalVertices = horizontalMask(mesh, fixed, zones);
    let inFill = 0;
    for (const flag of horizontalVertices) inFill += flag;
    const horizontal = guarded(mesh, fixed, neighbors, source, baseVolume, H_STEPS, horizontalVertices, `${label} xz`, known);
    const after = deviationOf(mesh.positions, source, fixed);
    const volumeChange = baseVolume > 0 ? (volumeOf(mesh) - baseVolume) / baseVolume : 0;
    const roughAfter = roughnessOf(mesh, interior, neighbors);
    const intact = manifold(mesh) && !selfIntersects(mesh, null, known);
    if (!intact) throw new Error(`${label} left the pass non-manifold or self-intersecting`);
    if (after.max === 0) copyFileSync(sourceFile, path.join(outDir, file));
    else writeObj(path.join(outDir, file), mesh);
    let tag = "";
    for (const flag of exterior) tag += flag ? "e" : "i";
    tags[label] = { exteriorFaces, interiorFaces: exterior.length - exteriorFaces, tags: tag };
    const row = {
      component: label,
      exteriorFaces,
      interiorFaces: exterior.length - exteriorFaces,
      boundaryEdges,
      fillVertices: inFill,
      taubin: taubin.iterations,
      taubinStop: taubin.stop,
      horizontal: horizontal.iterations,
      horizontalStop: horizontal.stop,
      movementMax: Number(after.max.toFixed(3)),
      movementMean: Number(after.mean.toFixed(3)),
      volumeChange: Number(volumeChange.toFixed(5)),
      manifold: true,
      selfIntersection: false,
      roughness: { before: Number(roughBefore.toFixed(4)), after: Number(roughAfter.toFixed(4)) },
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  const report = {
    variant: path.basename(outDir),
    source: variant.name,
    strength: "v3",
    taubinRequested: 150,
    horizontalRequested: H_STEPS,
    moveMax: MOVE_V3,
    moveMean: MEAN_V3,
    volumeLimit: VOLUME_LIMIT,
    creaseRunFeet: CREASE_V3,
    fillMarginFeet: FILL_MARGIN,
    fillColumnFeet: FILL_COLUMN,
    roughnessSigmaFeet: ROUGH_SIGMA,
    roughness:
      "RMS of interior-only vertices against a diffused copy of the same surface. Full neighbor averaging, step count (3 ft / mean edge length) squared, so the blur width is 3 ft.",
    lambda: LAMBDA,
    mu: MU,
    components: rows,
  };
  writeFileSync(path.join(outDir, "face-tags.json"), `${JSON.stringify({ variant: variant.name, strength: "v3", boundaryFeet: BOUNDARY, facing: FACING, components: tags })}\n`);
  writeFileSync(path.join(outDir, "interior-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ out: outDir, components: rows.length }));
}

function main() {
  const variantArg = process.argv[2];
  const iterations = Number(process.argv[3]);
  const strengthFlag = process.argv.indexOf("--strength");
  const strength = strengthFlag >= 0 ? process.argv[strengthFlag + 1] : "mild";
  if (!variantArg || !Number.isFinite(iterations) || iterations < 0 || (strength !== "mild" && strength !== "strong" && strength !== "v3")) {
    throw new Error("usage: npx tsx scripts/interior-pass.ts <variant> <smoothIterations> [--strength mild|strong|v3]");
  }
  if (strength === "v3") {
    runV3(resolveVariant(variantArg));
    return;
  }
  const strong = strength === "strong";
  const moveLimit = strong ? MOVE_STRONG : MOVE_MILD;
  const variant = resolveVariant(variantArg);
  const boundary = edgeIndex(outerRing());
  const outFlag = process.argv.indexOf("--out");
  const outName = outFlag >= 0 ? process.argv[outFlag + 1] : strong ? `${variant.name}-interior-strong` : `${variant.name}-interior`;
  const outDir = path.join(path.dirname(variant.dir), outName);
  mkdirSync(outDir, { recursive: true });
  if (existsSync(path.join(variant.dir, "floor.obj"))) copyFileSync(path.join(variant.dir, "floor.obj"), path.join(outDir, "floor.obj"));
  if (existsSync(path.join(variant.dir, "components.json"))) copyFileSync(path.join(variant.dir, "components.json"), path.join(outDir, "components.json"));
  const tags: Record<string, { exteriorFaces: number; interiorFaces: number; tags: string }> = {};
  const rows = [];
  for (const file of variant.walls) {
    const label = file.match(/(\d+)/)?.[1] ?? file;
    const sourceFile = path.join(variant.dir, file);
    const mesh = readObj(sourceFile);
    const exterior = classify(mesh, boundary);
    let exteriorFaces = 0;
    for (const flag of exterior) exteriorFaces += flag;
    const interiorFaces = exterior.length - exteriorFaces;
    const before = interiorMetric(mesh, exterior);
    const { fixed, boundaryEdges } = fixedVertices(mesh, exterior);
    const neighbors = neighborsOf(mesh);
    const curvatureOf = strong ? () => interiorMetric(mesh, exterior).curvature : null;
    const result = smooth(mesh, fixed, iterations, neighbors, moveLimit, curvatureOf);
    const bilateralPasses = strong ? bilateral(mesh, fixed, neighbors, moveLimit, readObj(sourceFile).positions, () => interiorMetric(mesh, exterior).curvature, before.curvature) : 0;
    const after = interiorMetric(mesh, exterior);
    const sourcePositions = readObj(sourceFile).positions;
    const movement = movementOf(mesh.positions, sourcePositions);
    const baseVolume = volumeOf({ positions: sourcePositions, indices: mesh.indices });
    const volumeChange = baseVolume > 0 ? (volumeOf(mesh) - baseVolume) / baseVolume : 0;
    if (movement === 0) copyFileSync(sourceFile, path.join(outDir, file));
    else writeObj(path.join(outDir, file), mesh);
    let tag = "";
    for (const flag of exterior) tag += flag ? "e" : "i";
    tags[label] = { exteriorFaces, interiorFaces, tags: tag };
    const row = {
      component: label,
      exteriorFaces,
      interiorFaces,
      boundaryEdges,
      strength,
      iterations: result.iterations,
      bilateralPasses,
      stop: result.stop,
      movement: Number(movement.toFixed(3)),
      volumeChange: Number(volumeChange.toFixed(5)),
      manifold: manifold(mesh),
      interior: {
        before: { curvature: Number(before.curvature.toFixed(4)), over30: Number(before.over30.toFixed(4)) },
        after: { curvature: Number(after.curvature.toFixed(4)), over30: Number(after.over30.toFixed(4)) },
      },
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  const report = {
    variant: path.basename(outDir),
    source: variant.name,
    strength,
    iterationsRequested: iterations,
    moveLimit,
    curvatureBand: strong ? CURVATURE_BAND : null,
    lambda: LAMBDA,
    mu: MU,
    boundaryFeet: BOUNDARY,
    components: rows,
  };
  writeFileSync(path.join(outDir, "face-tags.json"), `${JSON.stringify({ variant: variant.name, strength, boundaryFeet: BOUNDARY, facing: FACING, components: tags })}\n`);
  writeFileSync(path.join(outDir, "interior-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ out: outDir, components: rows.length }));
}

main();
