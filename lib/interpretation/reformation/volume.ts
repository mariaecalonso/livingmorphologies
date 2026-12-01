import type { ReformMesh } from "./components";

const INF = 1e20;

export type OccupancyGrid = {
  originX: number;
  originY: number;
  originZ: number;
  voxel: number;
  nx: number;
  ny: number;
  nz: number;
  cells: Uint8Array;
  oddColumns: number;
};

export function gridFor(bounds: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }, voxel: number, pad: number): OccupancyGrid {
  const originX = Math.floor((bounds.minX - pad) / voxel) * voxel;
  const originY = Math.floor((bounds.minY - pad) / voxel) * voxel;
  const originZ = Math.floor((bounds.minZ - pad) / voxel) * voxel;
  const nx = Math.max(1, Math.round((Math.ceil((bounds.maxX + pad) / voxel) * voxel - originX) / voxel));
  const ny = Math.max(1, Math.round((Math.ceil((bounds.maxY + pad) / voxel) * voxel - originY) / voxel));
  const nz = Math.max(1, Math.round((Math.ceil((bounds.maxZ + pad) / voxel) * voxel - originZ) / voxel));
  return { originX, originY, originZ, voxel, nx, ny, nz, cells: new Uint8Array(nx * ny * nz), oddColumns: 0 };
}

function columnIndex(grid: OccupancyGrid, x: number, z: number) {
  return x + grid.nx * z;
}

/** Marks a watertight mesh solid by vertical column parity. Each mesh is united, not even-odd merged. */
export function rasterizeSolids(grid: OccupancyGrid, meshes: readonly ReformMesh[]) {
  const { nx, ny, nz, voxel, originX, originY, originZ } = grid;
  const columns = nx * nz;
  let oddColumns = 0;
  for (const mesh of meshes) {
    const counts = new Uint16Array(columns);
    const { positions, indices } = mesh;
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const ia = indices[triangle] * 3;
      const ib = indices[triangle + 1] * 3;
      const ic = indices[triangle + 2] * 3;
      const ax = positions[ia];
      const ay = positions[ia + 1];
      const az = positions[ia + 2];
      const bx = positions[ib];
      const by = positions[ib + 1];
      const bz = positions[ib + 2];
      const cx = positions[ic];
      const cy = positions[ic + 1];
      const cz = positions[ic + 2];
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      if (Math.abs(area) < 1e-8) continue;
      const minX = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / voxel));
      const maxX = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / voxel));
      const minZ = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / voxel));
      const maxZ = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / voxel));
      for (let z = minZ; z <= maxZ; z += 1) {
        const pz = originZ + (z + 0.5) * voxel;
        for (let x = minX; x <= maxX; x += 1) {
          const px = originX + (x + 0.5) * voxel;
          const w0 = (bx - px) * (cz - pz) - (cx - px) * (bz - pz);
          const w1 = (cx - px) * (az - pz) - (ax - px) * (cz - pz);
          const w2 = (ax - px) * (bz - pz) - (bx - px) * (az - pz);
          const inside = area > 0 ? w0 >= 0 && w1 > 0 && w2 > 0 : w0 <= 0 && w1 < 0 && w2 < 0;
          if (!inside) continue;
          counts[columnIndex(grid, x, z)] += 1;
        }
      }
    }
    let hits = 0;
    for (let index = 0; index < counts.length; index += 1) hits += counts[index];
    const ys = new Float32Array(hits);
    const offset = new Uint32Array(columns + 1);
    for (let index = 0; index < columns; index += 1) offset[index + 1] = offset[index] + counts[index];
    counts.fill(0);
    for (let triangle = 0; triangle < indices.length; triangle += 3) {
      const ia = indices[triangle] * 3;
      const ib = indices[triangle + 1] * 3;
      const ic = indices[triangle + 2] * 3;
      const ax = positions[ia];
      const ay = positions[ia + 1];
      const az = positions[ia + 2];
      const bx = positions[ib];
      const by = positions[ib + 1];
      const bz = positions[ib + 2];
      const cx = positions[ic];
      const cy = positions[ic + 1];
      const cz = positions[ic + 2];
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      if (Math.abs(area) < 1e-8) continue;
      const minX = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / voxel));
      const maxX = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - originX) / voxel));
      const minZ = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / voxel));
      const maxZ = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - originZ) / voxel));
      for (let z = minZ; z <= maxZ; z += 1) {
        const pz = originZ + (z + 0.5) * voxel;
        for (let x = minX; x <= maxX; x += 1) {
          const px = originX + (x + 0.5) * voxel;
          const w0 = (bx - px) * (cz - pz) - (cx - px) * (bz - pz);
          const w1 = (cx - px) * (az - pz) - (ax - px) * (cz - pz);
          const w2 = (ax - px) * (bz - pz) - (bx - px) * (az - pz);
          const inside = area > 0 ? w0 >= 0 && w1 > 0 && w2 > 0 : w0 <= 0 && w1 < 0 && w2 < 0;
          if (!inside) continue;
          const column = columnIndex(grid, x, z);
          const slot = offset[column] + counts[column];
          counts[column] += 1;
          const denom = w0 + w1 + w2;
          ys[slot] = (w0 * ay + w1 * by + w2 * cy) / denom;
        }
      }
    }
    for (let z = 0; z < nz; z += 1) {
      for (let x = 0; x < nx; x += 1) {
        const column = columnIndex(grid, x, z);
        const start = offset[column];
        const count = counts[column];
        if (count === 0) continue;
        const slice = ys.subarray(start, start + count);
        slice.sort();
        let kept = 0;
        for (let index = 0; index < count; index += 1) {
          if (kept === 0 || slice[index] - slice[kept - 1] > 1e-3) {
            slice[kept] = slice[index];
            kept += 1;
          }
        }
        if (kept % 2 === 1) oddColumns += 1;
        const pairs = kept - (kept % 2);
        for (let pair = 0; pair < pairs; pair += 2) {
          const y0 = Math.max(0, Math.ceil((slice[pair] - originY) / voxel - 0.5));
          const y1 = Math.min(ny - 1, Math.floor((slice[pair + 1] - originY) / voxel - 0.5));
          for (let y = y0; y <= y1; y += 1) grid.cells[x + nx * (y + ny * z)] = 1;
        }
      }
    }
  }
  grid.oddColumns = oddColumns;
}

function edt1d(source: Float32Array, length: number, target: Float32Array, vertices: Int32Array, crossings: Float64Array) {
  let k = 0;
  vertices[0] = 0;
  crossings[0] = -Infinity;
  crossings[1] = Infinity;
  for (let q = 1; q < length; q += 1) {
    let s = separation(source, q, vertices[k]);
    while (k > 0 && s <= crossings[k]) {
      k -= 1;
      s = separation(source, q, vertices[k]);
    }
    k += 1;
    vertices[k] = q;
    crossings[k] = s;
    crossings[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < length; q += 1) {
    while (crossings[k + 1] < q) k += 1;
    const span = q - vertices[k];
    target[q] = span * span + source[vertices[k]];
  }
}

function separation(source: Float32Array, q: number, vertex: number) {
  const left = source[q];
  const right = source[vertex];
  if (!Number.isFinite(left) && !Number.isFinite(right)) return Infinity;
  if (!Number.isFinite(left)) return Infinity;
  if (!Number.isFinite(right)) return -Infinity;
  return ((left + q * q) - (right + vertex * vertex)) / (2 * q - 2 * vertex);
}

function edtAxis(field: Float32Array, nx: number, ny: number, nz: number, axis: 0 | 1 | 2) {
  const length = axis === 0 ? nx : axis === 1 ? ny : nz;
  const line = new Float32Array(length);
  const next = new Float32Array(length);
  const vertices = new Int32Array(length);
  const crossings = new Float64Array(length + 1);
  if (axis === 0) {
    for (let z = 0; z < nz; z += 1) {
      for (let y = 0; y < ny; y += 1) {
        const base = nx * (y + ny * z);
        line.set(field.subarray(base, base + nx));
        edt1d(line, nx, next, vertices, crossings);
        field.set(next, base);
      }
    }
    return;
  }
  if (axis === 1) {
    for (let z = 0; z < nz; z += 1) {
      for (let x = 0; x < nx; x += 1) {
        const base = x + nx * ny * z;
        for (let y = 0; y < ny; y += 1) line[y] = field[base + y * nx];
        edt1d(line, ny, next, vertices, crossings);
        for (let y = 0; y < ny; y += 1) field[base + y * nx] = next[y];
      }
    }
    return;
  }
  const stride = nx * ny;
  for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      const base = x + nx * y;
      for (let z = 0; z < nz; z += 1) line[z] = field[base + z * stride];
      edt1d(line, nz, next, vertices, crossings);
      for (let z = 0; z < nz; z += 1) field[base + z * stride] = next[z];
    }
  }
}

/** Positive inside, in feet. */
export function signedDistance(mask: Uint8Array, nx: number, ny: number, nz: number, voxel: number) {
  const count = mask.length;
  const toOutside = new Float32Array(count);
  const toInside = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    toOutside[index] = mask[index] ? INF : 0;
    toInside[index] = mask[index] ? 0 : INF;
  }
  for (const axis of [0, 1, 2] as const) {
    edtAxis(toOutside, nx, ny, nz, axis);
    edtAxis(toInside, nx, ny, nz, axis);
  }
  const field = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    const feet = voxel * (mask[index] ? Math.sqrt(toOutside[index]) : -Math.sqrt(toInside[index]));
    field[index] = feet - (mask[index] ? 0.5 * voxel : -0.5 * voxel);
  }
  return field;
}

/** Erode then dilate. A radius of 0 returns the same field. Protrusions narrower than twice the radius disappear. */
export function openField(field: Float32Array, nx: number, ny: number, nz: number, voxel: number, radius: number) {
  if (!(radius > 0)) return field;
  let mask = maskFromField(field, radius);
  let opened = signedDistance(mask, nx, ny, nz, voxel);
  mask = maskFromField(opened, -radius);
  opened = signedDistance(mask, nx, ny, nz, voxel);
  return opened;
}

export function maskFromField(field: Float32Array, threshold: number) {
  const mask = new Uint8Array(field.length);
  for (let index = 0; index < field.length; index += 1) if (field[index] >= threshold) mask[index] = 1;
  return mask;
}

export function blurField(field: Float32Array, nx: number, ny: number, nz: number, voxel: number, sigmaFt: number) {
  const sigma = sigmaFt / voxel;
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let total = 0;
  for (let offset = -radius; offset <= radius; offset += 1) {
    const weight = Math.exp(-0.5 * (offset / sigma) ** 2);
    kernel[offset + radius] = weight;
    total += weight;
  }
  for (let index = 0; index < kernel.length; index += 1) kernel[index] /= total;
  const next = new Float32Array(field.length);
  convolve(field, next, nx, ny, nz, kernel, radius, 0);
  convolve(next, field, nx, ny, nz, kernel, radius, 1);
  convolve(field, next, nx, ny, nz, kernel, radius, 2);
  field.set(next);
}

function convolve(source: Float32Array, target: Float32Array, nx: number, ny: number, nz: number, kernel: Float32Array, radius: number, axis: 0 | 1 | 2) {
  if (axis === 0) {
    for (let z = 0; z < nz; z += 1) {
      for (let y = 0; y < ny; y += 1) {
        const base = nx * (y + ny * z);
        for (let x = 0; x < nx; x += 1) target[base + x] = sample(source, base, x, nx, 1, kernel, radius);
      }
    }
    return;
  }
  if (axis === 1) {
    for (let z = 0; z < nz; z += 1) {
      for (let x = 0; x < nx; x += 1) {
        const base = x + nx * ny * z;
        for (let y = 0; y < ny; y += 1) target[base + y * nx] = sample(source, base, y, ny, nx, kernel, radius);
      }
    }
    return;
  }
  const stride = nx * ny;
  for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      const base = x + nx * y;
      for (let z = 0; z < nz; z += 1) target[base + z * stride] = sample(source, base, z, nz, stride, kernel, radius);
    }
  }
}

function sample(source: Float32Array, base: number, index: number, length: number, stride: number, kernel: Float32Array, radius: number) {
  let sum = 0;
  for (let offset = -radius; offset <= radius; offset += 1) {
    const at = Math.min(length - 1, Math.max(0, index + offset));
    sum += source[base + at * stride] * kernel[offset + radius];
  }
  return sum;
}

export function assertDistanceTransform() {
  const mask = new Uint8Array(27);
  mask[13] = 1;
  const field = signedDistance(mask, 3, 3, 3, 1);
  if (!(field[13] > 0) || !(field[0] < 0)) throw new Error("The distance transform failed its center-voxel check.");
}
