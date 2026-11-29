import type { VoidTube } from "./growth";

const CELL = 3.4;
const ISO = 1;
const REACH = 22;
const THICK = 1.15;

/**
 * One thin shell over the crawl.
 * A lone branch stays narrow. Branches within reach fuse into a sheet.
 * Wider gaps stay open, so the shell reads as a veil with holes.
 */
export function buildEnclosureVeil(paths: readonly VoidTube[], preview = false) {
  const samples = collect(paths, preview ? 9 : 4.8);
  if (samples.length < 8) return null;
  const hash = bucket(samples);
  const corners = new Map<number, number>();
  const vertices = new Map<number, number>();
  const positions: number[] = [];
  const active: number[] = [];
  const seen = new Set<number>();
  for (const sample of samples) mark(sample, seen, preview);
  for (const id of seen) {
    if (!crosses(id, corners, samples, hash)) continue;
    const vertex = surfaceVertex(id, corners, samples, hash);
    if (!vertex) continue;
    vertices.set(id, positions.length / 3);
    positions.push(vertex[0], vertex[1], vertex[2]);
    active.push(id);
  }
  if (positions.length < 9) return null;
  const indices = linkQuads(active, vertices, positions, corners, samples, hash);
  if (indices.length < 3) return null;
  const normals = skinNormals(positions, indices);
  return {
    positions: Float32Array.from(positions),
    normals,
    indices: Uint32Array.from(indices),
  };
}

type Sample = { x: number; y: number; z: number; nx: number; ny: number; nz: number };

function collect(paths: readonly VoidTube[], spacing: number) {
  const out: Sample[] = [];
  for (const path of paths) {
    const points = path.points;
    const normals = path.normals ?? [];
    if (points.length < 6) continue;
    let carried = 99;
    for (let index = 0; index + 2 < points.length; index += 3) {
      if (index > 0) {
        carried += Math.hypot(points[index] - points[index - 3], points[index + 1] - points[index - 2], points[index + 2] - points[index - 1]);
      }
      if (index > 0 && carried < spacing) continue;
      carried = 0;
      const nx = normals[index] ?? 0;
      const ny = normals[index + 1] ?? 1;
      const nz = normals[index + 2] ?? 0;
      const length = Math.hypot(nx, ny, nz) || 1;
      out.push({
        x: points[index],
        y: points[index + 1],
        z: points[index + 2],
        nx: nx / length,
        ny: ny / length,
        nz: nz / length,
      });
    }
  }
  return out;
}

function bucket(samples: readonly Sample[]) {
  const cells = new Map<number, number[]>();
  samples.forEach((sample, index) => {
    const id = key(Math.floor(sample.x / 12), Math.floor(sample.y / 12), Math.floor(sample.z / 12));
    const list = cells.get(id);
    if (list) list.push(index);
    else cells.set(id, [index]);
  });
  return { samples, cells };
}

function mark(sample: Sample, seen: Set<number>, preview: boolean) {
  const span = Math.ceil(REACH / CELL);
  const stride = preview ? 2 : 1;
  const ox = Math.floor(sample.x / CELL);
  const oy = Math.floor(sample.y / CELL);
  const oz = Math.floor(sample.z / CELL);
  for (let ix = -span; ix <= span; ix += stride) {
    for (let iy = -span; iy <= span; iy += stride) {
      for (let iz = -span; iz <= span; iz += stride) {
        const dx = ix * CELL;
        const dy = iy * CELL;
        const dz = iz * CELL;
        const normal = dx * sample.nx + dy * sample.ny + dz * sample.nz;
        if (Math.abs(normal) > THICK + 1.2) continue;
        const tangent = Math.hypot(dx, dy, dz);
        if (tangent > REACH + CELL) continue;
        seen.add(key(ox + ix, oy + iy, oz + iz));
      }
    }
  }
}

function field(x: number, y: number, z: number, hash: { samples: readonly Sample[]; cells: Map<number, number[]> }) {
  const cx = Math.floor(x / 12);
  const cy = Math.floor(y / 12);
  const cz = Math.floor(z / 12);
  let value = 0;
  for (let ix = -2; ix <= 2; ix += 1) {
    for (let iy = -2; iy <= 2; iy += 1) {
      for (let iz = -2; iz <= 2; iz += 1) {
        const list = hash.cells.get(key(cx + ix, cy + iy, cz + iz));
        if (!list) continue;
        for (const index of list) {
          const sample = hash.samples[index];
          const dx = x - sample.x;
          const dy = y - sample.y;
          const dz = z - sample.z;
          const distance = dx * dx + dy * dy + dz * dz;
          if (distance > REACH * REACH) continue;
          const normal = Math.abs(dx * sample.nx + dy * sample.ny + dz * sample.nz);
          if (normal > THICK) continue;
          const tangent = Math.sqrt(Math.max(0, distance - normal * normal));
          const sheet = 1 - normal / THICK;
          let kernel = 0;
          if (tangent < 2.15) kernel += (1 - tangent / 2.15) ** 2 * 0.72;
          kernel += (1 - tangent / REACH) ** 2 * 0.9;
          value += kernel * sheet;
        }
      }
    }
  }
  return value;
}

function corner(id: number, ox: number, oy: number, oz: number, corners: Map<number, number>, samples: readonly Sample[], hash: { samples: readonly Sample[]; cells: Map<number, number[]> }) {
  const [ix, iy, iz] = unpack(id);
  const cornerId = key(ix + ox, iy + oy, iz + oz);
  const cached = corners.get(cornerId);
  if (cached !== undefined) return cached;
  const value = field((ix + ox) * CELL, (iy + oy) * CELL, (iz + oz) * CELL, { samples, cells: hash.cells });
  corners.set(cornerId, value);
  return value;
}

function crosses(id: number, corners: Map<number, number>, samples: readonly Sample[], hash: { samples: readonly Sample[]; cells: Map<number, number[]> }) {
  const first = corner(id, 0, 0, 0, corners, samples, hash) >= ISO;
  for (let ox = 0; ox <= 1; ox += 1) {
    for (let oy = 0; oy <= 1; oy += 1) {
      for (let oz = 0; oz <= 1; oz += 1) {
        if ((corner(id, ox, oy, oz, corners, samples, hash) >= ISO) !== first) return true;
      }
    }
  }
  return false;
}

function surfaceVertex(id: number, corners: Map<number, number>, samples: readonly Sample[], hash: { samples: readonly Sample[]; cells: Map<number, number[]> }) {
  const [ix, iy, iz] = unpack(id);
  const hits: number[] = [];
  const edges: [number, number, number, number, number, number][] = [
    [0, 0, 0, 1, 0, 0],
    [1, 0, 0, 1, 1, 0],
    [0, 1, 0, 1, 1, 0],
    [0, 0, 0, 0, 1, 0],
    [0, 0, 1, 1, 0, 1],
    [1, 0, 1, 1, 1, 1],
    [0, 1, 1, 1, 1, 1],
    [0, 0, 1, 0, 1, 1],
    [0, 0, 0, 0, 0, 1],
    [1, 0, 0, 1, 0, 1],
    [1, 1, 0, 1, 1, 1],
    [0, 1, 0, 0, 1, 1],
  ];
  for (const edge of edges) {
    const a = corner(id, edge[0], edge[1], edge[2], corners, samples, hash);
    const b = corner(id, edge[3], edge[4], edge[5], corners, samples, hash);
    if ((a >= ISO) === (b >= ISO)) continue;
    const span = a - b;
    const t = Math.abs(span) < 1e-5 ? 0.5 : (a - ISO) / span;
    const clamped = Math.min(1, Math.max(0, t));
    hits.push(
      (ix + edge[0] + (edge[3] - edge[0]) * clamped) * CELL,
      (iy + edge[1] + (edge[4] - edge[1]) * clamped) * CELL,
      (iz + edge[2] + (edge[5] - edge[2]) * clamped) * CELL,
    );
  }
  if (hits.length < 3) return null;
  let x = 0;
  let y = 0;
  let z = 0;
  const count = hits.length / 3;
  for (let index = 0; index < hits.length; index += 3) {
    x += hits[index];
    y += hits[index + 1];
    z += hits[index + 2];
  }
  return [x / count, y / count, z / count];
}

function linkQuads(
  active: number[],
  vertices: Map<number, number>,
  positions: number[],
  corners: Map<number, number>,
  samples: readonly Sample[],
  hash: { samples: readonly Sample[]; cells: Map<number, number[]> },
) {
  const indices: number[] = [];
  const present = new Set(active);
  for (const id of active) {
    const [ix, iy, iz] = unpack(id);
    consider(indices, vertices, positions, present, corners, samples, hash, ix, iy, iz, 1, 0, 0);
    consider(indices, vertices, positions, present, corners, samples, hash, ix, iy, iz, 0, 1, 0);
    consider(indices, vertices, positions, present, corners, samples, hash, ix, iy, iz, 0, 0, 1);
  }
  return indices;
}

function consider(
  indices: number[],
  vertices: Map<number, number>,
  positions: number[],
  present: Set<number>,
  corners: Map<number, number>,
  samples: readonly Sample[],
  hash: { samples: readonly Sample[]; cells: Map<number, number[]> },
  ix: number,
  iy: number,
  iz: number,
  dx: number,
  dy: number,
  dz: number,
) {
  const a = cornerId(ix, iy, iz);
  const b = cornerId(ix + dx, iy + dy, iz + dz);
  const left = corners.get(a);
  const right = corners.get(b);
  if (left === undefined || right === undefined || (left >= ISO) === (right >= ISO)) return;
  const around = dx === 1
    ? [[0, 0, 0], [0, -1, 0], [0, 0, -1], [0, -1, -1]]
    : dy === 1
      ? [[0, 0, 0], [-1, 0, 0], [0, 0, -1], [-1, 0, -1]]
      : [[0, 0, 0], [-1, 0, 0], [0, -1, 0], [-1, -1, 0]];
  const quad: number[] = [];
  for (const offset of around) {
    const id = key(ix + offset[0], iy + offset[1], iz + offset[2]);
    if (!present.has(id)) return;
    const vertex = vertices.get(id);
    if (vertex === undefined) return;
    quad.push(vertex);
  }
  const ordered = sortQuad(quad, positions, dx, dy, dz);
  indices.push(ordered[0], ordered[1], ordered[2], ordered[0], ordered[2], ordered[3]);
}

function sortQuad(quad: number[], positions: number[], dx: number, dy: number, dz: number) {
  const cx = (positions[quad[0] * 3] + positions[quad[1] * 3] + positions[quad[2] * 3] + positions[quad[3] * 3]) / 4;
  const cy = (positions[quad[0] * 3 + 1] + positions[quad[1] * 3 + 1] + positions[quad[2] * 3 + 1] + positions[quad[3] * 3 + 1]) / 4;
  const cz = (positions[quad[0] * 3 + 2] + positions[quad[1] * 3 + 2] + positions[quad[2] * 3 + 2] + positions[quad[3] * 3 + 2]) / 4;
  const ax = dy === 0 && dz === 1 ? 1 : 0;
  const ay = dx === 1 ? 1 : 0;
  const az = dx === 0 && dy === 1 ? 1 : 0;
  const bx = dy === 1 ? 1 : 0;
  const by = dz === 1 ? 1 : 0;
  const bz = dx === 1 ? 1 : 0;
  return quad.slice().sort((left, right) => {
    const lx = positions[left * 3] - cx;
    const ly = positions[left * 3 + 1] - cy;
    const lz = positions[left * 3 + 2] - cz;
    const rx = positions[right * 3] - cx;
    const ry = positions[right * 3 + 1] - cy;
    const rz = positions[right * 3 + 2] - cz;
    const la = Math.atan2(lx * ax + ly * ay + lz * az, lx * bx + ly * by + lz * bz);
    const ra = Math.atan2(rx * ax + ry * ay + rz * az, rx * bx + ry * by + rz * bz);
    return la - ra;
  });
}

function cornerId(ix: number, iy: number, iz: number) {
  return key(ix, iy, iz);
}

function skinNormals(positions: number[], indices: number[]) {
  const normals = new Float32Array(positions.length);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    normals[a] += nx;
    normals[a + 1] += ny;
    normals[a + 2] += nz;
    normals[b] += nx;
    normals[b + 1] += ny;
    normals[b + 2] += nz;
    normals[c] += nx;
    normals[c + 1] += ny;
    normals[c + 2] += nz;
  }
  return normals;
}

function key(ix: number, iy: number, iz: number) {
  return (ix + 5000) + (iy + 5000) * 12000 + (iz + 5000) * 144000000;
}

function unpack(id: number): [number, number, number] {
  const iz = Math.floor(id / 144000000) - 5000;
  const rest = id - (iz + 5000) * 144000000;
  const iy = Math.floor(rest / 12000) - 5000;
  const ix = rest - (iy + 5000) * 12000 - 5000;
  return [ix, iy, iz];
}
