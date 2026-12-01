/**
 * One continuous outside-only fabric veil over the cluster assembly.
 * Soft field → single shell → subdivide → cloth fair / project (hybrid-style
 * smoothing spirit, without the connector validation pipeline). Interiors stay untouched.
 */

export type ShrinkwrapMesh = {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
};

export type ShrinkCluster = {
  positions: Float32Array;
  indices: Uint32Array;
};

/** Thin stand-off — veil sits on the outside skin (ft). */
const CLEARANCE = 0.15;
/** Start only slightly outside the mass, then snap flush. */
const LOOSE_PAD = 1.4;
const MAX_AXIS = 80;
/** Light seal — enough to block interiors, not balloon the whole domain. */
const SEAL_RADIUS = 1;
const SHRINK_PASSES = 8;
const DRAPE_ROUNDS = 3;
const FABRIC_WAVE = 0.04;
/** Hard cap: veil may not leave the cluster AABB by more than this (ft). */
const BOUNDS_PAD = 2.5;

/**
 * Drape one flexible outside-only veil over all clusters as a single sheet.
 */
export function buildClusterShrinkwrap(solids: readonly ShrinkCluster[]): ShrinkwrapMesh | null {
  if (!solids.length) return null;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const solid of solids) {
    const p = solid.positions;
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]);
      minY = Math.min(minY, p[i + 1]);
      minZ = Math.min(minZ, p[i + 2]);
      maxX = Math.max(maxX, p[i]);
      maxY = Math.max(maxY, p[i + 1]);
      maxZ = Math.max(maxZ, p[i + 2]);
    }
  }
  if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite)) return null;

  const solidBounds = {
    minX, minY, minZ, maxX, maxY, maxZ,
    loX: minX - BOUNDS_PAD,
    loY: minY - BOUNDS_PAD,
    loZ: minZ - BOUNDS_PAD,
    hiX: maxX + BOUNDS_PAD,
    hiY: maxY + BOUNDS_PAD,
    hiZ: maxZ + BOUNDS_PAD,
  };

  const pad = LOOSE_PAD + BOUNDS_PAD;
  const spanX = maxX - minX + pad * 2;
  const spanY = maxY - minY + pad * 2;
  const spanZ = maxZ - minZ + pad * 2;
  const cell = Math.max(2.2, Math.max(spanX, spanY, spanZ) / MAX_AXIS);
  const sx = Math.min(MAX_AXIS, Math.max(16, Math.ceil(spanX / cell)));
  const sy = Math.min(Math.ceil(MAX_AXIS * 0.78), Math.max(14, Math.ceil(spanY / cell)));
  const sz = Math.min(MAX_AXIS, Math.max(16, Math.ceil(spanZ / cell)));
  const ox = minX - pad;
  const oy = minY - pad;
  const oz = minZ - pad;
  const n = sx * sy * sz;

  const surface = new Uint8Array(n);
  for (const mesh of solids) {
    stampSurface(surface, sx, sy, sz, ox, oy, oz, cell, mesh.positions, mesh.indices);
  }
  const thickened = morphDilate(surface, sx, sy, sz, 1);
  const sealed = morphClose(thickened, sx, sy, sz, SEAL_RADIUS);
  const exterior = floodExterior(sealed, sx, sy, sz);
  const body = new Uint8Array(n);
  let bodyCount = 0;
  for (let i = 0; i < n; i += 1) {
    if (!exterior[i]) {
      body[i] = 1;
      bodyCount += 1;
    }
  }
  if (bodyCount < 8) return null;

  /**
   * Tight outer shell of the sealed mass — extract near the skin, not a
   * blurred far iso that balloons toward the domain walls.
   */
  const dilateR = Math.max(1, Math.round(LOOSE_PAD / cell));
  const blanket = morphDilate(body, sx, sy, sz, dilateR);
  const field = new Float32Array(n);
  for (let i = 0; i < n; i += 1) field[i] = blanket[i] ? 1 : -1;
  blurField(field, sx, sy, sz, 1);
  const mesh = extractIso(field, sx, sy, sz, ox, oy, oz, cell, 0);
  if (mesh.positions.length < 9) return null;

  const skin = exteriorSkin(body, exterior, sx, sy, sz);
  const dist = exteriorDistance(skin, exterior, sx, sy, sz, cell);

  const pin = () => {
    shrinkToClearance(mesh.positions, dist, exterior, sx, sy, sz, ox, oy, oz, cell);
    clampToExterior(mesh.positions, exterior, sx, sy, sz, ox, oy, oz, cell);
    clampToBounds(mesh.positions, solidBounds);
  };

  subdivideOnce(mesh);
  pin();
  /** Mild cloth soften — never enough fairing to inflate off the building. */
  for (let round = 0; round < DRAPE_ROUNDS; round += 1) {
    taubinFair(mesh.positions, mesh.indices, 2, 0.33, -0.31);
    pin();
  }
  fabricRipple(mesh.positions, mesh.indices);
  pin();
  taubinFair(mesh.positions, mesh.indices, 1, 0.28, -0.26);
  pin();

  cullDeepInterior(mesh, exterior, sx, sy, sz, ox, oy, oz, cell);
  keepLargestComponent(mesh);
  if (mesh.indices.length < 3) return null;
  clampToBounds(mesh.positions, solidBounds);

  const normals = computeNormals(mesh.positions, mesh.indices);
  orientNormalsOutward(mesh.positions, normals, exterior, sx, sy, sz, ox, oy, oz, cell);
  return { positions: mesh.positions, normals, indices: mesh.indices };
}

function clampToBounds(
  positions: Float32Array,
  bounds: {
    loX: number; loY: number; loZ: number;
    hiX: number; hiY: number; hiZ: number;
  },
) {
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = Math.min(bounds.hiX, Math.max(bounds.loX, positions[i]));
    positions[i + 1] = Math.min(bounds.hiY, Math.max(bounds.loY, positions[i + 1]));
    positions[i + 2] = Math.min(bounds.hiZ, Math.max(bounds.loZ, positions[i + 2]));
  }
}

function blurField(field: Float32Array, sx: number, sy: number, sz: number, passes: number) {
  const next = new Float32Array(field.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let iz = 0; iz < sz; iz += 1) {
      for (let iy = 0; iy < sy; iy += 1) {
        for (let ix = 0; ix < sx; ix += 1) {
          let sum = 0;
          let w = 0;
          for (let dz = -1; dz <= 1; dz += 1) {
            const zz = iz + dz;
            if (zz < 0 || zz >= sz) continue;
            for (let dy = -1; dy <= 1; dy += 1) {
              const yy = iy + dy;
              if (yy < 0 || yy >= sy) continue;
              for (let dx = -1; dx <= 1; dx += 1) {
                const xx = ix + dx;
                if (xx < 0 || xx >= sx) continue;
                const weight = dx || dy || dz ? 1 : 2;
                sum += field[xx + sx * (yy + sy * zz)] * weight;
                w += weight;
              }
            }
          }
          next[ix + sx * (iy + sy * iz)] = sum / (w || 1);
        }
      }
    }
    field.set(next);
  }
}

function exteriorSkin(body: Uint8Array, exterior: Uint8Array, sx: number, sy: number, sz: number) {
  const skin = new Uint8Array(body.length);
  for (let iz = 0; iz < sz; iz += 1) {
    for (let iy = 0; iy < sy; iy += 1) {
      for (let ix = 0; ix < sx; ix += 1) {
        const at = ix + sx * (iy + sy * iz);
        if (!body[at]) continue;
        let rim = false;
        for (let dz = -1; dz <= 1 && !rim; dz += 1) {
          for (let dy = -1; dy <= 1 && !rim; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              if (!dx && !dy && !dz) continue;
              const xx = ix + dx;
              const yy = iy + dy;
              const zz = iz + dz;
              if (xx < 0 || yy < 0 || zz < 0 || xx >= sx || yy >= sy || zz >= sz) {
                rim = true;
                break;
              }
              const jt = xx + sx * (yy + sy * zz);
              if (exterior[jt] || !body[jt]) {
                rim = true;
                break;
              }
            }
          }
        }
        if (rim) skin[at] = 1;
      }
    }
  }
  return skin;
}

function shrinkToClearance(
  positions: Float32Array,
  dist: Float32Array,
  exterior: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
) {
  for (let pass = 0; pass < SHRINK_PASSES; pass += 1) {
    const t = Math.min(0.92, 0.5 + 0.05 * pass);
    for (let vertex = 0; vertex < positions.length / 3; vertex += 1) {
      const x = positions[vertex * 3];
      const y = positions[vertex * 3 + 1];
      const z = positions[vertex * 3 + 2];
      const d = sample(dist, sx, sy, sz, ox, oy, oz, cell, x, y, z);
      const g = gradient(dist, sx, sy, sz, ox, oy, oz, cell, x, y, z);
      const err = d - CLEARANCE;
      let nx = x - g.x * err * t;
      let ny = y - g.y * err * t;
      let nz = z - g.z * err * t;
      /** Never step into sealed interior while contracting. */
      if (!isExteriorPoint(exterior, sx, sy, sz, ox, oy, oz, cell, nx, ny, nz)) {
        nx = x;
        ny = y;
        nz = z;
      }
      positions[vertex * 3] = nx;
      positions[vertex * 3 + 1] = ny;
      positions[vertex * 3 + 2] = nz;
    }
  }
}

function clampToExterior(
  positions: Float32Array,
  exterior: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
) {
  for (let vertex = 0; vertex < positions.length / 3; vertex += 1) {
    let x = positions[vertex * 3];
    let y = positions[vertex * 3 + 1];
    let z = positions[vertex * 3 + 2];
    if (isExteriorPoint(exterior, sx, sy, sz, ox, oy, oz, cell, x, y, z)) continue;
    /** Push back into open air along the body→exterior gradient. */
    for (let step = 0; step < 8; step += 1) {
      const g = bodyGradient(exterior, sx, sy, sz, ox, oy, oz, cell, x, y, z);
      x += g.x * cell * 0.45;
      y += g.y * cell * 0.45;
      z += g.z * cell * 0.45;
      if (isExteriorPoint(exterior, sx, sy, sz, ox, oy, oz, cell, x, y, z)) break;
    }
    positions[vertex * 3] = x;
    positions[vertex * 3 + 1] = y;
    positions[vertex * 3 + 2] = z;
  }
}

function isExteriorPoint(
  exterior: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
  x: number,
  y: number,
  z: number,
) {
  const ix = Math.min(sx - 1, Math.max(0, Math.floor((x - ox) / cell)));
  const iy = Math.min(sy - 1, Math.max(0, Math.floor((y - oy) / cell)));
  const iz = Math.min(sz - 1, Math.max(0, Math.floor((z - oz) / cell)));
  return exterior[ix + sx * (iy + sy * iz)] === 1;
}

function bodyGradient(
  exterior: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
  x: number,
  y: number,
  z: number,
) {
  const e = cell * 0.7;
  const occ = (px: number, py: number, pz: number) => (
    isExteriorPoint(exterior, sx, sy, sz, ox, oy, oz, cell, px, py, pz) ? 0 : 1
  );
  const gx = occ(x + e, y, z) - occ(x - e, y, z);
  const gy = occ(x, y + e, z) - occ(x, y - e, z);
  const gz = occ(x, y, z + e) - occ(x, y, z - e);
  /** Point downhill of occupancy = toward exterior. */
  const len = Math.hypot(gx, gy, gz) || 1;
  return { x: -gx / len, y: -gy / len, z: -gz / len };
}

function fabricRipple(positions: Float32Array, indices: Uint32Array) {
  const normals = computeNormals(positions, indices);
  for (let vertex = 0; vertex < positions.length / 3; vertex += 1) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    const wave = Math.sin(x * 0.09 + z * 0.07) * Math.cos(y * 0.13 + x * 0.04 + z * 0.05);
    const lift = FABRIC_WAVE * wave;
    positions[vertex * 3] += normals[vertex * 3] * lift;
    positions[vertex * 3 + 1] += normals[vertex * 3 + 1] * lift;
    positions[vertex * 3 + 2] += normals[vertex * 3 + 2] * lift;
  }
}

/** Midpoint subdivision — denser flexible sheet, still one manifold. */
function subdivideOnce(mesh: { positions: Float32Array; indices: Uint32Array }) {
  const pos = mesh.positions;
  const src = mesh.indices;
  const verts: number[] = Array.from(pos);
  const edgeMid = new Map<string, number>();
  const mid = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const hit = edgeMid.get(key);
    if (hit != null) return hit;
    const id = verts.length / 3;
    verts.push(
      (pos[a * 3] + pos[b * 3]) * 0.5,
      (pos[a * 3 + 1] + pos[b * 3 + 1]) * 0.5,
      (pos[a * 3 + 2] + pos[b * 3 + 2]) * 0.5,
    );
    edgeMid.set(key, id);
    return id;
  };
  const next: number[] = [];
  for (let i = 0; i < src.length; i += 3) {
    const a = src[i];
    const b = src[i + 1];
    const c = src[i + 2];
    const ab = mid(a, b);
    const bc = mid(b, c);
    const ca = mid(c, a);
    next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }
  mesh.positions = Float32Array.from(verts);
  mesh.indices = Uint32Array.from(next);
}

/** Taubin fair: smooth without shrinking into a tight knot — continuous cloth soften. */
function taubinFair(
  positions: Float32Array,
  indices: Uint32Array,
  passes: number,
  lambda: number,
  mu: number,
) {
  for (let pass = 0; pass < passes; pass += 1) {
    fair(positions, indices, 1, lambda);
    fair(positions, indices, 1, mu);
  }
}

/** Drop only faces buried deep inside the sealed mass — keep the veil whole. */
function cullDeepInterior(
  mesh: { positions: Float32Array; indices: Uint32Array },
  exterior: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
) {
  const pos = mesh.positions;
  const src = mesh.indices;
  const kept: number[] = [];
  for (let i = 0; i < src.length; i += 3) {
    const a = src[i];
    const b = src[i + 1];
    const c = src[i + 2];
    const x = (pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3;
    const y = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1]) / 3;
    const z = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3;
    const ix = Math.min(sx - 1, Math.max(0, Math.floor((x - ox) / cell)));
    const iy = Math.min(sy - 1, Math.max(0, Math.floor((y - oy) / cell)));
    const iz = Math.min(sz - 1, Math.max(0, Math.floor((z - oz) / cell)));
    if (exterior[ix + sx * (iy + sy * iz)]) {
      kept.push(a, b, c);
      continue;
    }
    let nearOut = false;
    for (let r = 1; r <= 2 && !nearOut; r += 1) {
      for (let dz = -r; dz <= r && !nearOut; dz += 1) {
        for (let dy = -r; dy <= r && !nearOut; dy += 1) {
          for (let dx = -r; dx <= r; dx += 1) {
            const xx = ix + dx;
            const yy = iy + dy;
            const zz = iz + dz;
            if (xx < 0 || yy < 0 || zz < 0 || xx >= sx || yy >= sy || zz >= sz) continue;
            if (exterior[xx + sx * (yy + sy * zz)]) {
              nearOut = true;
              break;
            }
          }
        }
      }
    }
    if (nearOut) kept.push(a, b, c);
  }
  mesh.indices = Uint32Array.from(kept);
}

/** One veil — keep the largest connected sheet, drop stray scraps. */
function keepLargestComponent(mesh: { positions: Float32Array; indices: Uint32Array }) {
  const triCount = mesh.indices.length / 3;
  if (triCount < 2) return;
  const parent = new Int32Array(triCount);
  for (let i = 0; i < triCount; i += 1) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (cur !== r) {
      const next = parent[cur];
      parent[cur] = r;
      cur = next;
    }
    return r;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const edgeTri = new Map<string, number>();
  for (let t = 0; t < triCount; t += 1) {
    const a = mesh.indices[t * 3];
    const b = mesh.indices[t * 3 + 1];
    const c = mesh.indices[t * 3 + 2];
    const edges: Array<[number, number]> = [[a, b], [b, c], [c, a]];
    for (const [u, v] of edges) {
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      const other = edgeTri.get(key);
      if (other != null) unite(t, other);
      else edgeTri.set(key, t);
    }
  }
  const sizes = new Map<number, number>();
  for (let t = 0; t < triCount; t += 1) {
    const root = find(t);
    sizes.set(root, (sizes.get(root) ?? 0) + 1);
  }
  let best = -1;
  let bestSize = -1;
  for (const [root, size] of sizes) {
    if (size > bestSize) {
      best = root;
      bestSize = size;
    }
  }
  if (best < 0 || bestSize === triCount) {
    compactMesh(mesh);
    return;
  }
  const kept: number[] = [];
  for (let t = 0; t < triCount; t += 1) {
    if (find(t) !== best) continue;
    kept.push(mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]);
  }
  mesh.indices = Uint32Array.from(kept);
  compactMesh(mesh);
}

function compactMesh(mesh: { positions: Float32Array; indices: Uint32Array }) {
  const used = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < mesh.indices.length; i += 1) {
    const old = mesh.indices[i];
    let id = used.get(old);
    if (id == null) {
      id = positions.length / 3;
      used.set(old, id);
      positions.push(mesh.positions[old * 3], mesh.positions[old * 3 + 1], mesh.positions[old * 3 + 2]);
    }
    indices.push(id);
  }
  mesh.positions = Float32Array.from(positions);
  mesh.indices = Uint32Array.from(indices);
}

function orientNormalsOutward(
  positions: Float32Array,
  normals: Float32Array,
  exterior: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
) {
  for (let v = 0; v < positions.length / 3; v += 1) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    const nx = normals[v * 3];
    const ny = normals[v * 3 + 1];
    const nz = normals[v * 3 + 2];
    const front = isExteriorPoint(
      exterior, sx, sy, sz, ox, oy, oz, cell,
      x + nx * cell, y + ny * cell, z + nz * cell,
    );
    if (front) continue;
    normals[v * 3] = -nx;
    normals[v * 3 + 1] = -ny;
    normals[v * 3 + 2] = -nz;
  }
}

/** Distance to outer skin, propagated only through exterior air. */
function exteriorDistance(
  skin: Uint8Array,
  exterior: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  cell: number,
) {
  const n = skin.length;
  const dist = new Float32Array(n);
  dist.fill(1e9);
  const queue: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (!skin[i]) continue;
    dist[i] = 0;
    queue.push(i);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head];
    const d0 = dist[at];
    const ix = at % sx;
    const iy = Math.floor(at / sx) % sy;
    const iz = Math.floor(at / (sx * sy));
    const step = (jx: number, jy: number, jz: number) => {
      if (jx < 0 || jy < 0 || jz < 0 || jx >= sx || jy >= sy || jz >= sz) return;
      const jt = jx + sx * (jy + sy * jz);
      if (!exterior[jt] && !skin[jt]) return;
      const next = d0 + cell;
      if (next >= dist[jt]) return;
      dist[jt] = next;
      queue.push(jt);
    };
    step(ix + 1, iy, iz);
    step(ix - 1, iy, iz);
    step(ix, iy + 1, iz);
    step(ix, iy - 1, iz);
    step(ix, iy, iz + 1);
    step(ix, iy, iz - 1);
  }
  return dist;
}

function stampSurface(
  field: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
  positions: Float32Array,
  indices: Uint32Array,
) {
  const radius = cell * 0.85;
  const stamp = (x: number, y: number, z: number) => {
    const i0 = Math.max(0, Math.floor((x - radius - ox) / cell));
    const i1 = Math.min(sx - 1, Math.ceil((x + radius - ox) / cell));
    const j0 = Math.max(0, Math.floor((y - radius - oy) / cell));
    const j1 = Math.min(sy - 1, Math.ceil((y + radius - oy) / cell));
    const k0 = Math.max(0, Math.floor((z - radius - oz) / cell));
    const k1 = Math.min(sz - 1, Math.ceil((z + radius - oz) / cell));
    const r2 = radius * radius;
    for (let iz = k0; iz <= k1; iz += 1) {
      const dz = oz + (iz + 0.5) * cell - z;
      for (let iy = j0; iy <= j1; iy += 1) {
        const dy = oy + (iy + 0.5) * cell - y;
        for (let ix = i0; ix <= i1; ix += 1) {
          const dx = ox + (ix + 0.5) * cell - x;
          if (dx * dx + dy * dy + dz * dz <= r2) field[ix + sx * (iy + sy * iz)] = 1;
        }
      }
    }
  };
  /** Vertices + edge midpoints + centroids — dense enough for a fabric band, far cheaper than full triangle distance. */
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const ax = positions[a];
    const ay = positions[a + 1];
    const az = positions[a + 2];
    const bx = positions[b];
    const by = positions[b + 1];
    const bz = positions[b + 2];
    const cx = positions[c];
    const cy = positions[c + 1];
    const cz = positions[c + 2];
    stamp(ax, ay, az);
    stamp(bx, by, bz);
    stamp(cx, cy, cz);
    stamp((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    stamp((bx + cx) * 0.5, (by + cy) * 0.5, (bz + cz) * 0.5);
    stamp((cx + ax) * 0.5, (cy + ay) * 0.5, (cz + az) * 0.5);
    stamp((ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3);
  }
}

function floodExterior(blocked: Uint8Array, sx: number, sy: number, sz: number) {
  const exterior = new Uint8Array(blocked.length);
  const queue: number[] = [];
  const push = (ix: number, iy: number, iz: number) => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= sx || iy >= sy || iz >= sz) return;
    const at = ix + sx * (iy + sy * iz);
    if (exterior[at] || blocked[at]) return;
    exterior[at] = 1;
    queue.push(at);
  };
  for (let iy = 0; iy < sy; iy += 1) {
    for (let ix = 0; ix < sx; ix += 1) {
      push(ix, iy, 0);
      push(ix, iy, sz - 1);
    }
  }
  for (let iz = 0; iz < sz; iz += 1) {
    for (let ix = 0; ix < sx; ix += 1) {
      push(ix, 0, iz);
      push(ix, sy - 1, iz);
    }
    for (let iy = 0; iy < sy; iy += 1) {
      push(0, iy, iz);
      push(sx - 1, iy, iz);
    }
  }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head];
    const ix = at % sx;
    const iy = Math.floor(at / sx) % sy;
    const iz = Math.floor(at / (sx * sy));
    push(ix + 1, iy, iz);
    push(ix - 1, iy, iz);
    push(ix, iy + 1, iz);
    push(ix, iy - 1, iz);
    push(ix, iy, iz + 1);
    push(ix, iy, iz - 1);
  }
  return exterior;
}

/** Separable Chebyshev dilate — fast blanket / seal pass. */
function morphDilate(src: Uint8Array, sx: number, sy: number, sz: number, r: number) {
  if (r <= 0) return Uint8Array.from(src);
  let cur = src;
  const pass = (axis: 0 | 1 | 2) => {
    const next = new Uint8Array(cur.length);
    for (let iz = 0; iz < sz; iz += 1) {
      for (let iy = 0; iy < sy; iy += 1) {
        for (let ix = 0; ix < sx; ix += 1) {
          let hit = 0;
          for (let d = -r; d <= r; d += 1) {
            const xx = axis === 0 ? ix + d : ix;
            const yy = axis === 1 ? iy + d : iy;
            const zz = axis === 2 ? iz + d : iz;
            if (xx < 0 || yy < 0 || zz < 0 || xx >= sx || yy >= sy || zz >= sz) continue;
            if (cur[xx + sx * (yy + sy * zz)]) {
              hit = 1;
              break;
            }
          }
          next[ix + sx * (iy + sy * iz)] = hit;
        }
      }
    }
    cur = next;
  };
  pass(0);
  pass(1);
  pass(2);
  return cur;
}

function morphErode(src: Uint8Array, sx: number, sy: number, sz: number, r: number) {
  if (r <= 0) return Uint8Array.from(src);
  let cur = src;
  const pass = (axis: 0 | 1 | 2) => {
    const next = new Uint8Array(cur.length);
    for (let iz = 0; iz < sz; iz += 1) {
      for (let iy = 0; iy < sy; iy += 1) {
        for (let ix = 0; ix < sx; ix += 1) {
          let keep = 1;
          for (let d = -r; d <= r; d += 1) {
            const xx = axis === 0 ? ix + d : ix;
            const yy = axis === 1 ? iy + d : iy;
            const zz = axis === 2 ? iz + d : iz;
            if (xx < 0 || yy < 0 || zz < 0 || xx >= sx || yy >= sy || zz >= sz) {
              keep = 0;
              break;
            }
            if (!cur[xx + sx * (yy + sy * zz)]) {
              keep = 0;
              break;
            }
          }
          next[ix + sx * (iy + sy * iz)] = keep;
        }
      }
    }
    cur = next;
  };
  pass(0);
  pass(1);
  pass(2);
  return cur;
}

function morphClose(src: Uint8Array, sx: number, sy: number, sz: number, r: number) {
  return morphErode(morphDilate(src, sx, sy, sz, r), sx, sy, sz, r);
}

function extractIso(
  field: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
  iso: number,
) {
  const at = (ix: number, iy: number, iz: number) => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= sx || iy >= sy || iz >= sz) return -1;
    return field[ix + sx * (iy + sy * iz)];
  };
  const positions: number[] = [];
  const indices: number[] = [];
  const weld = new Map<string, number>();
  const vert = (x: number, y: number, z: number) => {
    const key = `${Math.round(x * 20) / 20}:${Math.round(y * 20) / 20}:${Math.round(z * 20) / 20}`;
    const hit = weld.get(key);
    if (hit != null) return hit;
    const id = positions.length / 3;
    positions.push(x, y, z);
    weld.set(key, id);
    return id;
  };
  const emit = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    x3: number, y3: number, z3: number,
    flip: boolean,
  ) => {
    const a = vert(x0, y0, z0);
    const b = vert(x1, y1, z1);
    const c = vert(x2, y2, z2);
    const d = vert(x3, y3, z3);
    if (flip) indices.push(a, c, b, a, d, c);
    else indices.push(a, b, c, a, c, d);
  };
  const dirs: Array<[number, number, number]> = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  ];
  const h = cell * 0.5;
  for (let iz = 0; iz < sz; iz += 1) {
    for (let iy = 0; iy < sy; iy += 1) {
      for (let ix = 0; ix < sx; ix += 1) {
        const v0 = at(ix, iy, iz);
        if (v0 < iso) continue;
        for (const [dx, dy, dz] of dirs) {
          const v1 = at(ix + dx, iy + dy, iz + dz);
          if (v1 >= iso) continue;
          const denom = v1 - v0;
          const t = Math.abs(denom) < 1e-8 ? 0.5 : Math.min(1, Math.max(0, (iso - v0) / denom));
          const px = ox + (ix + dx * t + 0.5) * cell;
          const py = oy + (iy + dy * t + 0.5) * cell;
          const pz = oz + (iz + dz * t + 0.5) * cell;
          if (dx !== 0) {
            emit(px, py - h, pz - h, px, py + h, pz - h, px, py + h, pz + h, px, py - h, pz + h, dx < 0);
          } else if (dy !== 0) {
            emit(px - h, py, pz - h, px + h, py, pz - h, px + h, py, pz + h, px - h, py, pz + h, dy < 0);
          } else {
            emit(px - h, py - h, pz, px + h, py - h, pz, px + h, py + h, pz, px - h, py + h, pz, dz < 0);
          }
        }
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function sample(
  field: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
  x: number,
  y: number,
  z: number,
) {
  const fx = (x - ox) / cell - 0.5;
  const fy = (y - oy) / cell - 0.5;
  const fz = (z - oz) / cell - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const z0 = Math.floor(fz);
  const tx = fx - x0;
  const ty = fy - y0;
  const tz = fz - z0;
  const at = (ix: number, iy: number, iz: number) => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= sx || iy >= sy || iz >= sz) return cell * 8;
    return field[ix + sx * (iy + sy * iz)];
  };
  const c000 = at(x0, y0, z0);
  const c100 = at(x0 + 1, y0, z0);
  const c010 = at(x0, y0 + 1, z0);
  const c110 = at(x0 + 1, y0 + 1, z0);
  const c001 = at(x0, y0, z0 + 1);
  const c101 = at(x0 + 1, y0, z0 + 1);
  const c011 = at(x0, y0 + 1, z0 + 1);
  const c111 = at(x0 + 1, y0 + 1, z0 + 1);
  const c00 = c000 * (1 - tx) + c100 * tx;
  const c10 = c010 * (1 - tx) + c110 * tx;
  const c01 = c001 * (1 - tx) + c101 * tx;
  const c11 = c011 * (1 - tx) + c111 * tx;
  const c0 = c00 * (1 - ty) + c10 * ty;
  const c1 = c01 * (1 - ty) + c11 * ty;
  return c0 * (1 - tz) + c1 * tz;
}

function gradient(
  field: Float32Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  cell: number,
  x: number,
  y: number,
  z: number,
) {
  const e = cell * 0.6;
  const gx = sample(field, sx, sy, sz, ox, oy, oz, cell, x + e, y, z)
    - sample(field, sx, sy, sz, ox, oy, oz, cell, x - e, y, z);
  const gy = sample(field, sx, sy, sz, ox, oy, oz, cell, x, y + e, z)
    - sample(field, sx, sy, sz, ox, oy, oz, cell, x, y - e, z);
  const gz = sample(field, sx, sy, sz, ox, oy, oz, cell, x, y, z + e)
    - sample(field, sx, sy, sz, ox, oy, oz, cell, x, y, z - e);
  const len = Math.hypot(gx, gy, gz) || 1;
  return { x: gx / len, y: gy / len, z: gz / len };
}

function fair(positions: Float32Array, indices: Uint32Array, passes: number, blend: number) {
  const count = positions.length / 3;
  const degree = new Int32Array(count);
  for (let i = 0; i < indices.length; i += 1) degree[indices[i]] += 2;
  const offset = new Int32Array(count + 1);
  for (let v = 0; v < count; v += 1) offset[v + 1] = offset[v] + degree[v];
  const neighbors = new Int32Array(offset[count]);
  const cursor = Int32Array.from(offset);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    neighbors[cursor[a]++] = b;
    neighbors[cursor[a]++] = c;
    neighbors[cursor[b]++] = c;
    neighbors[cursor[b]++] = a;
    neighbors[cursor[c]++] = a;
    neighbors[cursor[c]++] = b;
  }
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let v = 0; v < count; v += 1) {
      const start = offset[v];
      const end = offset[v + 1];
      if (end <= start) {
        next[v * 3] = positions[v * 3];
        next[v * 3 + 1] = positions[v * 3 + 1];
        next[v * 3 + 2] = positions[v * 3 + 2];
        continue;
      }
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let slot = start; slot < end; slot += 1) {
        const o = neighbors[slot];
        sx += positions[o * 3];
        sy += positions[o * 3 + 1];
        sz += positions[o * 3 + 2];
      }
      const inv = 1 / (end - start);
      next[v * 3] = positions[v * 3] * (1 - blend) + sx * inv * blend;
      next[v * 3 + 1] = positions[v * 3 + 1] * (1 - blend) + sy * inv * blend;
      next[v * 3 + 2] = positions[v * 3 + 2] * (1 - blend) + sz * inv * blend;
    }
    positions.set(next);
  }
}

function computeNormals(positions: Float32Array, indices: Uint32Array) {
  const count = positions.length / 3;
  const normals = new Float32Array(count * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    const ax = positions[a * 3];
    const ay = positions[a * 3 + 1];
    const az = positions[a * 3 + 2];
    const bx = positions[b * 3] - ax;
    const by = positions[b * 3 + 1] - ay;
    const bz = positions[b * 3 + 2] - az;
    const cx = positions[c * 3] - ax;
    const cy = positions[c * 3 + 1] - ay;
    const cz = positions[c * 3 + 2] - az;
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;
    normals[a * 3] += nx;
    normals[a * 3 + 1] += ny;
    normals[a * 3 + 2] += nz;
    normals[b * 3] += nx;
    normals[b * 3 + 1] += ny;
    normals[b * 3 + 2] += nz;
    normals[c * 3] += nx;
    normals[c * 3 + 1] += ny;
    normals[c * 3 + 2] += nz;
  }
  for (let v = 0; v < count; v += 1) {
    const nx = normals[v * 3];
    const ny = normals[v * 3 + 1];
    const nz = normals[v * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) {
      normals[v * 3 + 1] = 1;
      continue;
    }
    normals[v * 3] = nx / len;
    normals[v * 3 + 1] = ny / len;
    normals[v * 3 + 2] = nz / len;
  }
  return normals;
}
