import type { ExteriorSurface, GrowthSeed, GrowthSeedId, SurfacePoint } from "./substrate";

type Mesh = { positions: Float32Array; indices: Uint32Array };

export type ExteriorDiagnostics = {
  cell: number;
  solidCubicFeet: number;
  voidCubicFeet: number;
  closeRadius: number;
  rawFaces: number;
  keptComponents: number;
  significantComponents: number;
};

type Grid = {
  originX: number;
  originY: number;
  originZ: number;
  cell: number;
  nx: number;
  ny: number;
  nz: number;
};

const NEIGHBOR_SLOTS = 4;

/**
 * Outermost surface of one body: cluster solids and the habitable void, with the
 * void counted as solid. Internal cluster faces and the void's inner skin are
 * not part of the result. A thin clearance between the two is closed so the
 * crack is not treated as exterior.
 */
export function extractOutermostSurface(
  solids: readonly Mesh[],
  voidMesh: Mesh,
  cell: number,
  log: (message: string) => void = () => undefined,
): { surface: ExteriorSurface; diagnostics: ExteriorDiagnostics } {
  const bounds = boundsOf(solids, voidMesh);
  const grid = gridFor(bounds, cell);
  log(`exterior grid ${grid.nx}×${grid.ny}×${grid.nz} at ${cell} ft`);
  const solid = fillSolids(solids, grid, log);
  const voidVolume = fillVoidMesh(voidMesh, grid, log);
  const solidCells = countMask(solid);
  const voidCells = countMask(voidVolume);
  log(`solid ${solidCells} cells · void ${voidCells} cells`);
  const voxel = cell * cell * cell;
  let chosen: { body: Uint8Array; radius: number; significant: number } | null = null;
  for (const radius of [1, 2, 3]) {
    const body = closeMask(unionMask(solid, voidVolume), grid, radius);
    const significant = significantComponentCount(body, grid);
    log(`close radius ${radius}: ${significant} body component${significant === 1 ? "" : "s"}`);
    chosen = { body, radius, significant };
    if (significant <= 1) break;
  }
  if (!chosen) throw new Error("The combined exterior body could not be closed.");
  const air = floodAir(chosen.body, grid);
  const extracted = facesTouchingAir(chosen.body, air, grid);
  const linked = linkFaces(extracted);
  const components = componentAreas(linked);
  const significant = components.areas.filter((area) => area > components.largest * 0.12).length;
  const keep = keepFaces(linked, components, significant > 1);
  const surface = compact(linked, keep);
  if (surface.faceCount < 8) throw new Error("The outermost exterior has no usable surface.");
  log(`exterior faces ${surface.faceCount} from ${extracted.count} boundary faces`);
  return {
    surface,
    diagnostics: {
      cell,
      solidCubicFeet: solidCells * voxel,
      voidCubicFeet: voidCells * voxel,
      closeRadius: chosen.radius,
      rawFaces: extracted.count,
      keptComponents: significant > 1 ? significant : 1,
      significantComponents: chosen.significant,
    },
  };
}

export function chooseExteriorCell(spanX: number, spanY: number, spanZ: number) {
  let cell = 2.5;
  const volume = (span: number) => span / cell + 8;
  while (volume(spanX) * volume(spanY) * volume(spanZ) > 1_600_000 && cell < 6) cell += 0.5;
  return cell;
}

export function projectSeed(
  surface: ExteriorSurface,
  id: GrowthSeedId,
  label: string,
  source: SurfacePoint,
): GrowthSeed {
  let bestFace = -1;
  let bestDistance = Infinity;
  let best = source;
  for (let face = 0; face < surface.faceCount; face += 1) {
    const corner = face * 12;
    const hit = closestOfQuad(source, surface.corners, corner);
    if (hit.distance < bestDistance) {
      bestDistance = hit.distance;
      bestFace = face;
      best = hit.point;
    }
  }
  if (bestFace < 0) throw new Error(`${label} could not be projected onto the exterior.`);
  return { id, label, source, point: best, face: bestFace, distanceFt: bestDistance };
}

function boundsOf(solids: readonly Mesh[], voidMesh: Mesh) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const take = (positions: Float32Array) => {
    for (let index = 0; index < positions.length; index += 3) {
      minX = Math.min(minX, positions[index]);
      minY = Math.min(minY, positions[index + 1]);
      minZ = Math.min(minZ, positions[index + 2]);
      maxX = Math.max(maxX, positions[index]);
      maxY = Math.max(maxY, positions[index + 1]);
      maxZ = Math.max(maxZ, positions[index + 2]);
    }
  };
  solids.forEach((solid) => take(solid.positions));
  take(voidMesh.positions);
  if (!Number.isFinite(minX)) throw new Error("The exterior body has no geometry.");
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function gridFor(bounds: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }, cell: number): Grid {
  const pad = cell * 3;
  const originX = bounds.minX - pad;
  const originY = bounds.minY - pad;
  const originZ = bounds.minZ - pad;
  return {
    originX,
    originY,
    originZ,
    cell,
    nx: Math.ceil((bounds.maxX + pad - originX) / cell) + 1,
    ny: Math.ceil((bounds.maxY + pad - originY) / cell) + 1,
    nz: Math.ceil((bounds.maxZ + pad - originZ) / cell) + 1,
  };
}

function fillSolids(solids: readonly Mesh[], grid: Grid, log: (message: string) => void) {
  const count = grid.nx * grid.ny * grid.nz;
  const surface = new Uint16Array(count);
  const occupied = new Uint8Array(count);
  solids.forEach((solid, index) => {
    rasterize(solid, surface, index + 1, grid);
    if (index % 8 === 7 || index === solids.length - 1) log(`rasterized ${index + 1}/${solids.length} cluster solids`);
  });
  fillInteriors(surface, occupied, grid);
  return occupied;
}

function fillVoidMesh(mesh: Mesh, grid: Grid, log: (message: string) => void) {
  const shell = new Uint16Array(grid.nx * grid.ny * grid.nz);
  rasterize(mesh, shell, 1, grid);
  const shellMask = new Uint8Array(shell.length);
  let shellCount = 0;
  for (let index = 0; index < shell.length; index += 1) {
    if (shell[index]) {
      shellMask[index] = 1;
      shellCount += 1;
    }
  }
  log(`habitable void shell ${shellCount} cells`);
  for (let radius = 0; radius <= 3; radius += 1) {
    const block = radius === 0 ? shellMask : dilate(shellMask, grid, radius);
    const air = floodAir(block, grid);
    const volume = new Uint8Array(shell.length);
    let interior = 0;
    for (let index = 0; index < shell.length; index += 1) {
      if (air[index]) continue;
      volume[index] = 1;
      if (!block[index]) interior += 1;
    }
    log(`void fill radius ${radius}: interior ${interior} cells`);
    // A closed void is a bulk of cells the outside flood cannot reach.
    // Surface cells can outnumber the interior when the gel is folded.
    if (interior > 2000) return radius === 0 ? volume : erode(volume, grid, radius);
  }
  throw new Error("The habitable void mesh did not enclose a volume, so the exterior body could not be formed.");
}

function rasterize(mesh: Mesh, surface: Uint16Array, id: number, grid: Grid) {
  const { positions, indices } = mesh;
  const reach = grid.cell * 0.9;
  const reachSq = reach * reach;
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
    const minX = Math.max(0, Math.floor((Math.min(ax, bx, cx) - grid.originX) / grid.cell) - 1);
    const maxX = Math.min(grid.nx - 1, Math.ceil((Math.max(ax, bx, cx) - grid.originX) / grid.cell) + 1);
    const minY = Math.max(0, Math.floor((Math.min(ay, by, cy) - grid.originY) / grid.cell) - 1);
    const maxY = Math.min(grid.ny - 1, Math.ceil((Math.max(ay, by, cy) - grid.originY) / grid.cell) + 1);
    const minZ = Math.max(0, Math.floor((Math.min(az, bz, cz) - grid.originZ) / grid.cell) - 1);
    const maxZ = Math.min(grid.nz - 1, Math.ceil((Math.max(az, bz, cz) - grid.originZ) / grid.cell) + 1);
    for (let z = minZ; z <= maxZ; z += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        const row = (z * grid.ny + y) * grid.nx;
        const py = grid.originY + (y + 0.5) * grid.cell;
        for (let x = minX; x <= maxX; x += 1) {
          const px = grid.originX + (x + 0.5) * grid.cell;
          const pz = grid.originZ + (z + 0.5) * grid.cell;
          if (pointTriangleDistanceSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) > reachSq) continue;
          const index = row + x;
          if (surface[index] === 0) surface[index] = id;
        }
      }
    }
  }
}

function fillInteriors(surface: Uint16Array, occupied: Uint8Array, grid: Grid) {
  const { nx, ny, nz } = grid;
  const boxes = new Map<number, { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }>();
  for (let index = 0; index < surface.length; index += 1) {
    const id = surface[index];
    if (!id) continue;
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / (nx * ny));
    const box = boxes.get(id) ?? { minX: x, minY: y, minZ: z, maxX: x, maxY: y, maxZ: z };
    box.minX = Math.min(box.minX, x);
    box.minY = Math.min(box.minY, y);
    box.minZ = Math.min(box.minZ, z);
    box.maxX = Math.max(box.maxX, x);
    box.maxY = Math.max(box.maxY, y);
    box.maxZ = Math.max(box.maxZ, z);
    boxes.set(id, box);
  }
  boxes.forEach((box, id) => {
    const seen = new Uint8Array(surface.length);
    const queue: number[] = [];
    const push = (x: number, y: number, z: number) => {
      if (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY || z < box.minZ || z > box.maxZ) return;
      const index = (z * ny + y) * nx + x;
      if (seen[index] || surface[index] === id) return;
      seen[index] = 1;
      queue.push(index);
    };
    for (let z = box.minZ; z <= box.maxZ; z += 1) {
      for (let y = box.minY; y <= box.maxY; y += 1) {
        push(box.minX, y, z);
        push(box.maxX, y, z);
      }
      for (let x = box.minX; x <= box.maxX; x += 1) {
        push(x, box.minY, z);
        push(x, box.maxY, z);
      }
    }
    for (let y = box.minY; y <= box.maxY; y += 1) {
      for (let x = box.minX; x <= box.maxX; x += 1) {
        push(x, y, box.minZ);
        push(x, y, box.maxZ);
      }
    }
    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      const x = index % nx;
      const y = Math.floor(index / nx) % ny;
      const z = Math.floor(index / (nx * ny));
      push(x - 1, y, z);
      push(x + 1, y, z);
      push(x, y - 1, z);
      push(x, y + 1, z);
      push(x, y, z - 1);
      push(x, y, z + 1);
    }
    for (let z = box.minZ; z <= box.maxZ; z += 1) {
      for (let y = box.minY; y <= box.maxY; y += 1) {
        const row = (z * ny + y) * nx;
        for (let x = box.minX; x <= box.maxX; x += 1) {
          const index = row + x;
          if (surface[index] === id || !seen[index]) occupied[index] = 1;
        }
      }
    }
  });
}

function unionMask(a: Uint8Array, b: Uint8Array) {
  const out = new Uint8Array(a.length);
  for (let index = 0; index < a.length; index += 1) if (a[index] || b[index]) out[index] = 1;
  return out;
}

function dilate(mask: Uint8Array, grid: Grid, radius: number) {
  const { nx, ny, nz } = grid;
  let current = mask;
  for (let pass = 0; pass < radius; pass += 1) {
    const next = new Uint8Array(current);
    for (let z = 0; z < nz; z += 1) {
      for (let y = 0; y < ny; y += 1) {
        const row = (z * ny + y) * nx;
        for (let x = 0; x < nx; x += 1) {
          const index = row + x;
          if (!current[index]) continue;
          if (x > 0) next[index - 1] = 1;
          if (x + 1 < nx) next[index + 1] = 1;
          if (y > 0) next[index - nx] = 1;
          if (y + 1 < ny) next[index + nx] = 1;
          if (z > 0) next[index - nx * ny] = 1;
          if (z + 1 < nz) next[index + nx * ny] = 1;
        }
      }
    }
    current = next;
  }
  return current;
}

function erode(mask: Uint8Array, grid: Grid, radius: number) {
  const { nx, ny, nz } = grid;
  let current = mask;
  for (let pass = 0; pass < radius; pass += 1) {
    const next = new Uint8Array(current.length);
    for (let z = 1; z < nz - 1; z += 1) {
      for (let y = 1; y < ny - 1; y += 1) {
        const row = (z * ny + y) * nx;
        for (let x = 1; x < nx - 1; x += 1) {
          const index = row + x;
          if (!current[index]) continue;
          if (!current[index - 1] || !current[index + 1]) continue;
          if (!current[index - nx] || !current[index + nx]) continue;
          if (!current[index - nx * ny] || !current[index + nx * ny]) continue;
          next[index] = 1;
        }
      }
    }
    current = next;
  }
  return current;
}

function closeMask(mask: Uint8Array, grid: Grid, radius: number) {
  return erode(dilate(mask, grid, radius), grid, radius);
}

function floodAir(block: Uint8Array, grid: Grid) {
  const { nx, ny, nz } = grid;
  const air = new Uint8Array(block.length);
  const queue = new Int32Array(block.length);
  let tail = 0;
  const push = (index: number) => {
    if (block[index] || air[index]) return;
    air[index] = 1;
    queue[tail] = index;
    tail += 1;
  };
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        if (x !== 0 && x !== nx - 1 && y !== 0 && y !== ny - 1 && z !== 0 && z !== nz - 1) continue;
        push((z * ny + y) * nx + x);
      }
    }
  }
  for (let head = 0; head < tail; head += 1) {
    const index = queue[head];
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / (nx * ny));
    if (x > 0) push(index - 1);
    if (x + 1 < nx) push(index + 1);
    if (y > 0) push(index - nx);
    if (y + 1 < ny) push(index + nx);
    if (z > 0) push(index - nx * ny);
    if (z + 1 < nz) push(index + nx * ny);
  }
  return air;
}

function significantComponentCount(body: Uint8Array, grid: Grid) {
  const { nx, ny, nz } = grid;
  const seen = new Uint8Array(body.length);
  let significant = 0;
  const queue = new Int32Array(body.length);
  for (let start = 0; start < body.length; start += 1) {
    if (!body[start] || seen[start]) continue;
    let head = 0;
    let tail = 0;
    seen[start] = 1;
    queue[tail] = start;
    tail += 1;
    while (head < tail) {
      const index = queue[head];
      head += 1;
      const x = index % nx;
      const y = Math.floor(index / nx) % ny;
      const z = Math.floor(index / (nx * ny));
      const visit = (next: number) => {
        if (next < 0 || seen[next] || !body[next]) return;
        seen[next] = 1;
        queue[tail] = next;
        tail += 1;
      };
      if (x > 0) visit(index - 1);
      if (x + 1 < nx) visit(index + 1);
      if (y > 0) visit(index - nx);
      if (y + 1 < ny) visit(index + nx);
      if (z > 0) visit(index - nx * ny);
      if (z + 1 < nz) visit(index + nx * ny);
    }
    if (tail > 40) significant += 1;
  }
  return significant;
}

type RawFaces = {
  count: number;
  corners: Float32Array;
  centers: Float32Array;
  normals: Float32Array;
  areas: Float32Array;
  neighbors: Int32Array;
};

function facesTouchingAir(body: Uint8Array, air: Uint8Array, grid: Grid): RawFaces {
  const { nx, ny, nz, cell, originX, originY, originZ } = grid;
  let minCellY = ny;
  for (let index = 0; index < body.length; index += 1) {
    if (!body[index]) continue;
    const y = Math.floor(index / nx) % ny;
    if (y < minCellY) minCellY = y;
  }
  const corners: number[] = [];
  const centers: number[] = [];
  const normals: number[] = [];
  const exposed = (index: number, x: number, y: number, z: number, dx: number, dy: number, dz: number) => {
    const nextX = x + dx;
    const nextY = y + dy;
    const nextZ = z + dz;
    if (nextX < 0 || nextY < 0 || nextZ < 0 || nextX >= nx || nextY >= ny || nextZ >= nz) return true;
    return air[index + dx + dy * nx + dz * nx * ny] === 1;
  };
  const push = (x: number, y: number, z: number, normal: [number, number, number]) => {
    if (normal[1] < 0 && y <= minCellY) return;
    const quad = faceCorners(x, y, z, normal);
    let cx = 0;
    let cy = 0;
    let cz = 0;
    quad.forEach((corner) => {
      const wx = originX + corner[0] * cell;
      const wy = originY + corner[1] * cell;
      const wz = originZ + corner[2] * cell;
      corners.push(wx, wy, wz);
      cx += wx;
      cy += wy;
      cz += wz;
    });
    centers.push(cx / 4, cy / 4, cz / 4);
    normals.push(normal[0], normal[1], normal[2]);
  };
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        const index = (z * ny + y) * nx + x;
        if (!body[index]) continue;
        if (exposed(index, x, y, z, -1, 0, 0)) push(x, y, z, [-1, 0, 0]);
        if (exposed(index, x, y, z, 1, 0, 0)) push(x, y, z, [1, 0, 0]);
        if (exposed(index, x, y, z, 0, -1, 0)) push(x, y, z, [0, -1, 0]);
        if (exposed(index, x, y, z, 0, 1, 0)) push(x, y, z, [0, 1, 0]);
        if (exposed(index, x, y, z, 0, 0, -1)) push(x, y, z, [0, 0, -1]);
        if (exposed(index, x, y, z, 0, 0, 1)) push(x, y, z, [0, 0, 1]);
      }
    }
  }
  const count = centers.length / 3;
  const areas = new Float32Array(count);
  areas.fill(cell * cell);
  return {
    count,
    corners: Float32Array.from(corners),
    centers: Float32Array.from(centers),
    normals: Float32Array.from(normals),
    areas,
    neighbors: new Int32Array(count * NEIGHBOR_SLOTS).fill(-1),
  };
}

function faceCorners(x: number, y: number, z: number, normal: [number, number, number]): [number, number, number][] {
  if (normal[0] === -1) return [[x, y, z], [x, y, z + 1], [x, y + 1, z + 1], [x, y + 1, z]];
  if (normal[0] === 1) return [[x + 1, y, z], [x + 1, y + 1, z], [x + 1, y + 1, z + 1], [x + 1, y, z + 1]];
  if (normal[1] === -1) return [[x, y, z], [x + 1, y, z], [x + 1, y, z + 1], [x, y, z + 1]];
  if (normal[1] === 1) return [[x, y + 1, z], [x, y + 1, z + 1], [x + 1, y + 1, z + 1], [x + 1, y + 1, z]];
  if (normal[2] === -1) return [[x, y, z], [x, y + 1, z], [x + 1, y + 1, z], [x + 1, y, z]];
  return [[x, y, z + 1], [x + 1, y, z + 1], [x + 1, y + 1, z + 1], [x, y + 1, z + 1]];
}

function linkFaces(faces: RawFaces) {
  const { count, corners, neighbors } = faces;
  const edges = new Map<string, number[]>();
  const keyOf = (x: number, y: number, z: number) => `${Math.round(x * 1000) / 1000}:${Math.round(y * 1000) / 1000}:${Math.round(z * 1000) / 1000}`;
  for (let face = 0; face < count; face += 1) {
    const base = face * 12;
    for (let edge = 0; edge < 4; edge += 1) {
      const a = base + edge * 3;
      const b = base + ((edge + 1) % 4) * 3;
      const ak = keyOf(corners[a], corners[a + 1], corners[a + 2]);
      const bk = keyOf(corners[b], corners[b + 1], corners[b + 2]);
      const key = ak < bk ? `${ak}|${bk}` : `${bk}|${ak}`;
      const list = edges.get(key);
      if (list) list.push(face);
      else edges.set(key, [face]);
    }
  }
  edges.forEach((list) => {
    if (list.length < 2) return;
    for (let left = 0; left < list.length; left += 1) {
      for (let right = left + 1; right < list.length; right += 1) {
        connect(neighbors, list[left], list[right]);
        connect(neighbors, list[right], list[left]);
      }
    }
  });
  return faces;
}

function connect(neighbors: Int32Array, face: number, other: number) {
  const base = face * NEIGHBOR_SLOTS;
  for (let slot = 0; slot < NEIGHBOR_SLOTS; slot += 1) {
    if (neighbors[base + slot] === other) return;
    if (neighbors[base + slot] === -1) {
      neighbors[base + slot] = other;
      return;
    }
  }
}

function componentAreas(faces: RawFaces) {
  const seen = new Uint8Array(faces.count);
  const ids = new Int32Array(faces.count).fill(-1);
  const areas: number[] = [];
  const queue = new Int32Array(faces.count);
  let largest = 0;
  for (let start = 0; start < faces.count; start += 1) {
    if (seen[start]) continue;
    const id = areas.length;
    let head = 0;
    let tail = 0;
    let area = 0;
    seen[start] = 1;
    queue[tail] = start;
    tail += 1;
    while (head < tail) {
      const face = queue[head];
      head += 1;
      ids[face] = id;
      area += faces.areas[face];
      const base = face * NEIGHBOR_SLOTS;
      for (let slot = 0; slot < NEIGHBOR_SLOTS; slot += 1) {
        const next = faces.neighbors[base + slot];
        if (next < 0 || seen[next]) continue;
        seen[next] = 1;
        queue[tail] = next;
        tail += 1;
      }
    }
    areas.push(area);
    if (area > largest) largest = area;
  }
  return { ids, areas, largest };
}

function keepFaces(faces: RawFaces, components: { ids: Int32Array; areas: number[]; largest: number }, keepSecondary: boolean) {
  const keep = new Uint8Array(faces.count);
  for (let face = 0; face < faces.count; face += 1) {
    const id = components.ids[face];
    if (id < 0) continue;
    const area = components.areas[id];
    if (area === components.largest || (keepSecondary && area > components.largest * 0.12)) keep[face] = 1;
  }
  return keep;
}

function compact(faces: RawFaces, keep: Uint8Array): ExteriorSurface {
  const map = new Int32Array(faces.count).fill(-1);
  let next = 0;
  for (let face = 0; face < faces.count; face += 1) {
    if (!keep[face]) continue;
    map[face] = next;
    next += 1;
  }
  const corners = new Float32Array(next * 12);
  const centers = new Float32Array(next * 3);
  const normals = new Float32Array(next * 3);
  const areas = new Float32Array(next);
  const neighbors = new Int32Array(next * NEIGHBOR_SLOTS).fill(-1);
  for (let face = 0; face < faces.count; face += 1) {
    const target = map[face];
    if (target < 0) continue;
    corners.set(faces.corners.subarray(face * 12, face * 12 + 12), target * 12);
    centers.set(faces.centers.subarray(face * 3, face * 3 + 3), target * 3);
    normals.set(faces.normals.subarray(face * 3, face * 3 + 3), target * 3);
    areas[target] = faces.areas[face];
    const from = face * NEIGHBOR_SLOTS;
    const to = target * NEIGHBOR_SLOTS;
    let slotOut = 0;
    for (let slot = 0; slot < NEIGHBOR_SLOTS; slot += 1) {
      const other = faces.neighbors[from + slot];
      if (other < 0) continue;
      const mapped = map[other];
      if (mapped < 0) continue;
      neighbors[to + slotOut] = mapped;
      slotOut += 1;
    }
  }
  return { faceCount: next, centers, normals, areas, neighbors, corners };
}

function countMask(mask: Uint8Array) {
  let count = 0;
  for (let index = 0; index < mask.length; index += 1) if (mask[index]) count += 1;
  return count;
}

function closestOfQuad(source: SurfacePoint, corners: Float32Array, base: number) {
  const first = closestOnTriangle(source, corners, base, base + 3, base + 6);
  const second = closestOnTriangle(source, corners, base, base + 6, base + 9);
  return first.distance <= second.distance ? first : second;
}

function closestOnTriangle(source: SurfacePoint, corners: Float32Array, a: number, b: number, c: number) {
  const point = closestPoint(
    source.x, source.y, source.z,
    corners[a], corners[a + 1], corners[a + 2],
    corners[b], corners[b + 1], corners[b + 2],
    corners[c], corners[c + 1], corners[c + 2],
  );
  const dx = point.x - source.x;
  const dy = point.y - source.y;
  const dz = point.z - source.z;
  return { point, distance: Math.hypot(dx, dy, dz) };
}

function closestPoint(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): SurfacePoint {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return { x: ax, y: ay, z: az };
  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return { x: bx, y: by, z: bz };
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return { x: ax + abx * v, y: ay + aby * v, z: az + abz * v };
  }
  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return { x: cx, y: cy, z: cz };
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return { x: ax + acx * w, y: ay + acy * w, z: az + acz * w };
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return { x: bx + (cx - bx) * w, y: by + (cy - by) * w, z: bz + (cz - bz) * w };
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return { x: ax + abx * v + acx * w, y: ay + aby * v + acy * w, z: az + abz * v + acz * w };
}

function pointTriangleDistanceSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
) {
  const point = closestPoint(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz);
  const dx = point.x - px;
  const dy = point.y - py;
  const dz = point.z - pz;
  return dx * dx + dy * dy + dz * dz;
}
