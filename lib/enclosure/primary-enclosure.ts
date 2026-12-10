/** Locked Primary Enclosure. Do not edit. Derived work belongs in derived-enclosure.ts. */
import { enclosureOpenness, roofWeight } from "./program-openness";
import type { GrowthState } from "./growth";
import type { ExteriorSurface } from "./substrate";

/** A vertex inside this falloff is a hole once the slime has settled. */
export const PORE_OPEN = 0.32;
/** Only the cores of the pores open. The shoulders stay, so the sheet remains one network. */
const VISUAL_OPEN = 0.72;

/** Segments along each coarse cell. The crawl stays on the coarse grid; the mesh is this much finer. */
const SHEET_SEGMENTS = 4;
export const ENVELOPE_STRIDE = (SHEET_SEGMENTS + 1) * (SHEET_SEGMENTS + 1);

export type ClusterVeilAudit = {
  /** Vertices on the cluster side of the sheet. */
  clusterVertices: number;
  /** Feet outside the original cluster surface. Negative would be an intersection. */
  minClearanceFt: number;
  medianClearanceFt: number;
  maxClearanceFt: number;
  /** Cluster vertices that sank inside the original surface. */
  sunk: number;
  /** Smallest distance from a moved cluster vertex to its original face plane. */
  planeClearanceFt: number;
  /** Cluster face samples that still cut the original face. */
  planeSunk: number;
  /** 90th percentile fold between neighboring cluster triangles, in degrees. */
  creaseDegrees: number;
  /** Smallest true distance from a moved cluster vertex to the original surface. */
  fieldClearanceFt: number;
  /** Median true distance from moved cluster vertices to the original surface. */
  fieldMedianFt: number;
  /** Closed-field value on the original cluster vertices. A wide gap between p10 and p90 means pockets filled and peaks stayed. */
  isoMedianFt: number;
  isoP10Ft: number;
  isoP90Ft: number;
  /** 90th percentile travel from the original vertex onto the abstracted surface. */
  travelP90Ft: number;
  /** Cluster triangles whose facing reversed while moving onto the abstraction. */
  flippedTriangles: number;
  /** Long cluster triangles that collapsed to a sliver. */
  sliverTriangles: number;
  /** Open edges where the cluster sheet meets the void sheet. Zero means those faces share vertices. */
  clusterVoidSeams: number;
  /** Open edges inside the cluster span. These are silhouette and entrance openings, not a second skin. */
  clusterOpenings: number;
  /** Cluster faces left open at a lobby seed. Void entrances stay on the membrane. */
  entranceSqFt: number;
};

export type PorousEnvelope = {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  pore: Float32Array;
  span: Float32Array;
  /** 1 on the wall that gives a pore its thickness. Hidden until the slime opens. */
  rim: Float32Array;
  /** Samples per exterior face on the high-resolution sheet. -1 when that face is not in the sheet. */
  faceVerts: Int32Array;
  vertexCount: number;
  baseCount: number;
  /** Final vertex → base sheet vertex, so the crawl can reveal the thickened shell. */
  basis: Int32Array;
  /** Pore on the base sheet, before the shell is thickened. */
  basePore: Float32Array;
  /** How far the one slime body has reached on each exterior face. */
  shown: Float32Array;
  /** Clearance and weld check for the cluster veil. Void pockets are not part of it. */
  veilAudit: ClusterVeilAudit;
  shownAt: Int32Array;
  scratchCover: Float32Array;
  scratchWeight: Float32Array;
  scratchShown: Float32Array;
  scratchAge: Float32Array;
};

/**
 * One sheet over the void. The crawl reveals it. Open programs cut larger pockets.
 * Closed programs and the solid edge stay continuous so the sheet remains one envelope.
 */
export function buildPorousEnvelope(
  surface: ExteriorSurface,
  openness: Float32Array,
  span: Float32Array,
  entrances: readonly { x: number; y: number; z: number }[] = [],
): PorousEnvelope | null {
  const pockets = sheetFaces(surface, span);
  if (!pockets.some(Boolean)) return null;
  const pores = pocketField(surface, openness, span, pockets);
  const include = new Uint8Array(pockets);
  const entrance = new Uint8Array(surface.faceCount);
  let entranceSqFt = 0;
  for (const seed of entrances) {
    for (let face = 0; face < surface.faceCount; face += 1) {
      if (entrance[face] || (span[face] ?? 1) >= 0.5) continue;
      const dx = surface.centers[face * 3] - seed.x;
      const dy = surface.centers[face * 3 + 1] - seed.y;
      const dz = surface.centers[face * 3 + 2] - seed.z;
      if (Math.hypot(dx, dz) > 14 || dy < -4 || dy > 18) continue;
      entrance[face] = 1;
      entranceSqFt += surface.areas[face] ?? 0;
    }
  }
  for (let face = 0; face < surface.faceCount; face += 1) {
    if ((span[face] ?? 1) < 0.5) include[face] = entrance[face] ? 0 : 1;
  }
  const welded = new Map<string, number>();
  const coords: number[] = [];
  const weld = (x: number, y: number, z: number) => {
    const key = `${Math.round(x * 50) / 50}:${Math.round(y * 50) / 50}:${Math.round(z * 50) / 50}`;
    const found = welded.get(key);
    if (found != null) return found;
    const id = coords.length / 3;
    coords.push(x, y, z);
    welded.set(key, id);
    return id;
  };
  const cornerOf = new Int32Array(surface.faceCount * 4);
  cornerOf.fill(-1);
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face]) continue;
    const base = face * 12;
    for (let corner = 0; corner < 4; corner += 1) {
      const at = base + corner * 3;
      cornerOf[face * 4 + corner] = weld(surface.corners[at], surface.corners[at + 1], surface.corners[at + 2]);
    }
  }
  const indices: number[] = [];
  const faceVerts = new Int32Array(surface.faceCount * ENVELOPE_STRIDE);
  faceVerts.fill(-1);
  const cornerCount = coords.length / 3;
  const cornerPore = new Float32Array(cornerCount);
  const cornerSpan = new Float32Array(cornerCount);
  const cornerBoost = new Float32Array(cornerCount);
  const cornerWeight = new Float32Array(cornerCount);
  const strand = strandBoost(surface, include, pores);
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face]) continue;
    for (let corner = 0; corner < 4; corner += 1) {
      const id = cornerOf[face * 4 + corner];
      cornerPore[id] += pores[face] ?? 0;
      cornerSpan[id] += span[face] ?? 0;
      cornerBoost[id] += strand[face] ?? 1;
      cornerWeight[id] += 1;
    }
  }
  for (let id = 0; id < cornerCount; id += 1) {
    const scale = cornerWeight[id] || 1;
    cornerPore[id] /= scale;
    cornerSpan[id] /= scale;
    cornerBoost[id] /= scale;
  }
  abstractClusterCorners(coords, cornerOf, cornerSpan, include, surface);
  const cap = surface.faceCount * ENVELOPE_STRIDE;
  const poreAcc = new Float32Array(cap);
  const spanAcc = new Float32Array(cap);
  const boostAcc = new Float32Array(cap);
  const accWeight = new Float32Array(cap);
  const edges = new Map<string, number>();
  const add = (x: number, y: number, z: number) => {
    const id = coords.length / 3;
    coords.push(x, y, z);
    return id;
  };
  const contribute = (id: number, poreValue: number, spanValue: number, boostValue: number) => {
    poreAcc[id] += poreValue;
    spanAcc[id] += spanValue;
    boostAcc[id] += boostValue;
    accWeight[id] += 1;
  };
  const weldEdge = (c0: number, c1: number, steps: number, x: number, y: number, z: number) => {
    let lo = c0;
    let hi = c1;
    let along = steps;
    if (hi < lo) {
      lo = c1;
      hi = c0;
      along = SHEET_SEGMENTS - steps;
    }
    const key = `${lo}:${hi}:${along}`;
    const found = edges.get(key);
    if (found != null) return found;
    const id = add(x, y, z);
    edges.set(key, id);
    return id;
  };
  const push = (a: number, b: number, c: number) => {
    if (a < 0 || b < 0 || c < 0 || a === b || b === c || c === a) return;
    indices.push(a, b, c);
  };
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face]) continue;
    const a = cornerOf[face * 4];
    const b = cornerOf[face * 4 + 1];
    const c = cornerOf[face * 4 + 2];
    const d = cornerOf[face * 4 + 3];
    const grid = new Int32Array(ENVELOPE_STRIDE);
    const facePore = pores[face] ?? 0;
    const faceSpan = span[face] ?? 0;
    const faceBoost = strand[face] ?? 1;
    for (let j = 0; j <= SHEET_SEGMENTS; j += 1) {
      for (let i = 0; i <= SHEET_SEGMENTS; i += 1) {
        const u = i / SHEET_SEGMENTS;
        const v = j / SHEET_SEGMENTS;
        const x = bilerp(coords[a * 3], coords[b * 3], coords[c * 3], coords[d * 3], u, v);
        const y = bilerp(coords[a * 3 + 1], coords[b * 3 + 1], coords[c * 3 + 1], coords[d * 3 + 1], u, v);
        const z = bilerp(coords[a * 3 + 2], coords[b * 3 + 2], coords[c * 3 + 2], coords[d * 3 + 2], u, v);
        let id = -1;
        if (i === 0 && j === 0) id = a;
        else if (i === SHEET_SEGMENTS && j === 0) id = b;
        else if (i === SHEET_SEGMENTS && j === SHEET_SEGMENTS) id = c;
        else if (i === 0 && j === SHEET_SEGMENTS) id = d;
        else if (j === 0) id = weldEdge(a, b, i, x, y, z);
        else if (i === SHEET_SEGMENTS) id = weldEdge(b, c, j, x, y, z);
        else if (j === SHEET_SEGMENTS) id = weldEdge(d, c, i, x, y, z);
        else if (i === 0) id = weldEdge(a, d, j, x, y, z);
        else id = add(x, y, z);
        const center = Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
        const fieldPore = bilerp(cornerPore[a], cornerPore[b], cornerPore[c], cornerPore[d], u, v);
        const fieldSpan = bilerp(cornerSpan[a], cornerSpan[b], cornerSpan[c], cornerSpan[d], u, v);
        const fieldBoost = bilerp(cornerBoost[a], cornerBoost[b], cornerBoost[c], cornerBoost[d], u, v);
        const blend = center * 0.72;
        contribute(id, fieldPore * (1 - blend) + facePore * blend, fieldSpan * (1 - blend) + faceSpan * blend, fieldBoost * (1 - blend) + faceBoost * blend);
        grid[j * (SHEET_SEGMENTS + 1) + i] = id;
      }
    }
    const slot = face * ENVELOPE_STRIDE;
    for (let sample = 0; sample < ENVELOPE_STRIDE; sample += 1) faceVerts[slot + sample] = grid[sample];
    for (let j = 0; j < SHEET_SEGMENTS; j += 1) {
      for (let i = 0; i < SHEET_SEGMENTS; i += 1) {
        const p00 = grid[j * (SHEET_SEGMENTS + 1) + i];
        const p10 = grid[j * (SHEET_SEGMENTS + 1) + i + 1];
        const p11 = grid[(j + 1) * (SHEET_SEGMENTS + 1) + i + 1];
        const p01 = grid[(j + 1) * (SHEET_SEGMENTS + 1) + i];
        push(p00, p10, p11);
        push(p00, p11, p01);
      }
    }
  }
  const vertexCount = coords.length / 3;
  const positions = Float32Array.from(coords);
  const pore = new Float32Array(vertexCount);
  const spanAt = new Float32Array(vertexCount);
  const boostAt = new Float32Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const scale = accWeight[vertex] || 1;
    pore[vertex] = poreAcc[vertex] / scale;
    spanAt[vertex] = spanAcc[vertex] / scale;
    boostAt[vertex] = boostAcc[vertex] / scale;
  }
  const spanRaw = Float32Array.from(spanAt);
  blurValues(pore, indices, 1);
  blurValues(spanAt, indices, 5);
  blurValues(boostAt, indices, 4);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    if (spanRaw[vertex] >= 0.5) spanAt[vertex] = Math.max(spanAt[vertex], spanRaw[vertex]);
  }
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const across = spanRaw[vertex] ?? 1;
    if (across >= 0.5) continue;
    const open = across <= 0.32 ? 0 : (across - 0.32) / 0.18;
    pore[vertex] *= open;
  }
  const drift = new Float32Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    drift[vertex] = smooth(0.62, 0.84, spanAt[vertex] ?? 1) * 2.8;
  }
  soften(positions, indices, 20, drift);
  fairClusterSheet(positions, indices, spanRaw);
  const veilAudit = closeClusterVeil(positions, indices, spanAt, surface);
  veilAudit.entranceSqFt = entranceSqFt;
  const normals = meshNormals(positions, indices);
  smoothNormals(normals, indices, 4);
  const thick = thicken(positions, normals, pore, spanAt, boostAt, indices);
  roundShell(thick.positions, thick.indices, thick.rim, 28, 2.4, 6.5, thick.span);
  thick.normals = meshNormals(thick.positions, thick.indices);
  smoothNormals(thick.normals, thick.indices, 22);
  return {
    positions: thick.positions,
    normals: thick.normals,
    indices: thick.indices,
    pore: thick.pore,
    span: thick.span,
    rim: thick.rim,
    faceVerts,
    vertexCount: thick.vertexCount,
    baseCount: vertexCount,
    basis: thick.basis,
    basePore: pore,
    shown: new Float32Array(surface.faceCount),
    shownAt: new Int32Array(surface.faceCount).fill(-1),
    scratchCover: new Float32Array(vertexCount),
    scratchWeight: new Float32Array(vertexCount),
    scratchShown: new Float32Array(surface.faceCount),
    scratchAge: new Float32Array(vertexCount),
    veilAudit,
  };
}

/**
 * The slime stays one body: a face can appear only by touching the body that is already there.
 * The front creeps, so the sheet is seen spreading. Once a face is fully covered it stays covered.
 * Openings wait until that lock, then age on their own.
 */
export function advanceSlime(envelope: PorousEnvelope, growth: GrowthState) {
  const shown = envelope.shown;
  const next = envelope.scratchShown;
  if (growth.step === 0) {
    shown.fill(0);
    envelope.shownAt.fill(-1);
    for (const seed of growth.seeds) shown[seed.face] = 0.42;
  }
  next.set(shown);
  const { neighbors } = growth.surface;
  const covered = growth.covered;
  /** Only faces the crawl has claimed (plus already glowing) — skip empty mesh. */
  for (let face = 0; face < growth.surface.faceCount; face += 1) {
    const glow = shown[face];
    if (glow >= 1) {
      next[face] = 1;
      continue;
    }
    if (!covered[face] && glow <= 0) continue;
    let touch = glow > 0;
    if (!touch) {
      const base = face * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const neighbor = neighbors[base + slot];
        if (neighbor >= 0 && shown[neighbor] > 0.16) {
          touch = true;
          break;
        }
      }
    }
    if (!touch) continue;
    const value = glow <= 0
      ? 0.18 + hash(face * 17 + 3) * 0.1
      : Math.min(1, glow + 0.09 + hash(face * 17 + 3) * 0.04);
    next[face] = value;
    if (value >= 1 && envelope.shownAt[face] < 0) envelope.shownAt[face] = growth.step;
  }
  shown.set(next);
}

export function fillEnvelopeReveal(
  envelope: PorousEnvelope,
  step: number,
  cover: Float32Array,
  age: Float32Array,
) {
  const baseCover = envelope.scratchCover;
  const baseAge = envelope.scratchAge;
  const weight = envelope.scratchWeight;
  baseCover.fill(0);
  baseAge.fill(0);
  weight.fill(0);
  const faces = envelope.faceVerts.length / ENVELOPE_STRIDE;
  for (let face = 0; face < faces; face += 1) {
    const amount = envelope.shown[face] ?? 0;
    if (amount < 0.04) continue;
    const born = envelope.shownAt[face] ?? -1;
    const lived = born >= 0 ? Math.min(1, Math.max(0, (step - born) / 46)) : 0;
    const slot = face * ENVELOPE_STRIDE;
    for (let corner = 0; corner < ENVELOPE_STRIDE; corner += 1) {
      const vertex = envelope.faceVerts[slot + corner];
      if (vertex < 0) continue;
      baseCover[vertex] += amount;
      baseAge[vertex] += lived;
      weight[vertex] += 1;
    }
  }
  cover.fill(0);
  age.fill(0);
  for (let vertex = 0; vertex < envelope.vertexCount; vertex += 1) {
    const source = envelope.basis[vertex];
    const scale = weight[source] || 0;
    if (scale > 0) {
      cover[vertex] = baseCover[source] / scale;
      age[vertex] = baseAge[source] / scale;
    }
    const across = envelope.span[vertex] ?? 1;
    const settled = across >= 0.66 ? 0 : across <= 0.48 ? 1 : 1 - (across - 0.48) / 0.18;
    if (settled > cover[vertex]) cover[vertex] = settled;
    if (settled > age[vertex]) age[vertex] = settled;
  }
}

const VEIL_CLEAR_FT = 0.3;
const VEIL_STEP_FT = 1.35;
const VEIL_FILLET_FT = 0.6;
const VEIL_MAX_FT = 3.4;

/**
 * Bridge a local step and round a sharp corner.
 * The move is the middle of the immediate neighbors, and it is capped,
 * so the sheet softens a step without climbing to a farther peak.
 */
function abstractClusterCorners(
  coords: number[],
  cornerOf: Int32Array,
  cornerSpan: Float32Array,
  include: Uint8Array,
  surface: ExteriorSurface,
) {
  const count = cornerSpan.length;
  const links: number[][] = [];
  for (let corner = 0; corner < count; corner += 1) links.push([]);
  const link = (a: number, b: number) => {
    if (a < 0 || b < 0 || a === b) return;
    links[a].push(b);
    links[b].push(a);
  };
  for (let face = 0; face < include.length; face += 1) {
    if (!include[face]) continue;
    const a = cornerOf[face * 4];
    const b = cornerOf[face * 4 + 1];
    const c = cornerOf[face * 4 + 2];
    const d = cornerOf[face * 4 + 3];
    link(a, b);
    link(b, c);
    link(c, d);
    link(d, a);
  }
  for (let corner = 0; corner < count; corner += 1) {
    const list = links[corner];
    list.sort((p, q) => p - q);
    let write = 0;
    for (let read = 0; read < list.length; read += 1) {
      if (write > 0 && list[read] === list[write - 1]) continue;
      list[write] = list[read];
      write += 1;
    }
    list.length = write;
  }
  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const nz = new Float32Array(count);
  for (let face = 0; face < include.length; face += 1) {
    if (!include[face]) continue;
    const a = cornerOf[face * 4];
    const b = cornerOf[face * 4 + 1];
    const c = cornerOf[face * 4 + 2];
    const abx = coords[b * 3] - coords[a * 3];
    const aby = coords[b * 3 + 1] - coords[a * 3 + 1];
    const abz = coords[b * 3 + 2] - coords[a * 3 + 2];
    const acx = coords[c * 3] - coords[a * 3];
    const acy = coords[c * 3 + 1] - coords[a * 3 + 1];
    const acz = coords[c * 3 + 2] - coords[a * 3 + 2];
    let fx = aby * acz - abz * acy;
    let fy = abz * acx - abx * acz;
    let fz = abx * acy - aby * acx;
    const length = Math.hypot(fx, fy, fz);
    if (length < 1e-8) continue;
    fx /= length;
    fy /= length;
    fz /= length;
    const align =
      fx * (surface.normals[face * 3] ?? 0) +
      fy * (surface.normals[face * 3 + 1] ?? 0) +
      fz * (surface.normals[face * 3 + 2] ?? 0);
    if (align < 0) {
      fx = -fx;
      fy = -fy;
      fz = -fz;
    }
    const ids = [a, b, c, cornerOf[face * 4 + 3]];
    for (let slot = 0; slot < ids.length; slot += 1) {
      nx[ids[slot]] += fx;
      ny[ids[slot]] += fy;
      nz[ids[slot]] += fz;
    }
  }
  for (let corner = 0; corner < count; corner += 1) {
    const length = Math.hypot(nx[corner], ny[corner], nz[corner]);
    if (length < 1e-8) {
      ny[corner] = 1;
      continue;
    }
    nx[corner] /= length;
    ny[corner] /= length;
    nz[corner] /= length;
  }
  const ax = new Float32Array(count);
  const ay = new Float32Array(count);
  const az = new Float32Array(count);
  for (let pass = 0; pass < 4; pass += 1) {
    for (let corner = 0; corner < count; corner += 1) {
      let x = nx[corner];
      let y = ny[corner];
      let z = nz[corner];
      let weight = 1;
      const list = links[corner];
      for (let slot = 0; slot < list.length; slot += 1) {
        const other = list[slot];
        x += nx[other];
        y += ny[other];
        z += nz[other];
        weight += 1;
      }
      const length = Math.hypot(x, y, z) || 1;
      ax[corner] = x / length;
      ay[corner] = y / length;
      az[corner] = z / length;
    }
    nx.set(ax);
    ny.set(ay);
    nz.set(az);
  }
  const base = Float32Array.from(coords);
  for (let corner = 0; corner < count; corner += 1) {
    const weight = 1 - smooth(0.32, 0.5, cornerSpan[corner] ?? 1);
    if (weight <= 0) continue;
    const ox = base[corner * 3];
    const oy = base[corner * 3 + 1];
    const oz = base[corner * 3 + 2];
    const ux = nx[corner];
    const uy = ny[corner];
    const uz = nz[corner];
    const samples: number[] = [];
    const near = links[corner];
    for (let slot = 0; slot < near.length; slot += 1) {
      const other = near[slot];
      const facing = nx[other] * ux + ny[other] * uy + nz[other] * uz;
      if (facing < 0.2) continue;
      samples.push(
        (base[other * 3] - ox) * ux +
          (base[other * 3 + 1] - oy) * uy +
          (base[other * 3 + 2] - oz) * uz,
      );
    }
    samples.sort((a, b) => a - b);
    let delta = samples.length ? samples[Math.floor(samples.length / 2)] : 0;
    if (delta > VEIL_STEP_FT) delta = VEIL_STEP_FT;
    if (delta < -VEIL_FILLET_FT) delta = -VEIL_FILLET_FT;
    let lift = VEIL_CLEAR_FT + delta;
    if (lift < 0.16) lift = 0.16;
    if (lift > VEIL_MAX_FT) lift = VEIL_MAX_FT;
    coords[corner * 3] = ox + ux * lift * weight;
    coords[corner * 3 + 1] = oy + uy * lift * weight;
    coords[corner * 3 + 2] = oz + uz * lift * weight;
  }
}

/**
 * Absorb small departures from the local tangent of the cluster veil.
 * A neighbor that sits far off that tangent is a bulge or a valley and keeps its weight low.
 * The vertex moves only along its normal, and only a short distance.
 */
function fairClusterSheet(positions: Float32Array, indices: ArrayLike<number>, spanAt: Float32Array) {
  const count = positions.length / 3;
  const degree = new Int32Array(count);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offset = new Int32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[count]);
  const cursor = Int32Array.from(offset);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    neighbors[cursor[a]++] = b;
    neighbors[cursor[a]++] = c;
    neighbors[cursor[b]++] = c;
    neighbors[cursor[b]++] = a;
    neighbors[cursor[c]++] = a;
    neighbors[cursor[c]++] = b;
  }
  const stamp = new Int32Array(count);
  let token = 1;
  const queue: number[] = [];
  const next = new Float32Array(positions.length);
  const spatial = 2.5;
  const range = 0.7;
  const spatialDen = 2 * spatial * spatial;
  const rangeDen = 2 * range * range;
  for (let pass = 0; pass < 4; pass += 1) {
    const normals = meshNormals(positions, indices);
    smoothNormals(normals, indices, 2);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const ox = positions[vertex * 3];
      const oy = positions[vertex * 3 + 1];
      const oz = positions[vertex * 3 + 2];
      const across = spanAt[vertex] ?? 1;
      const veil = across >= 0.5 ? 0 : across <= 0.32 ? 1 : 1 - (across - 0.32) / 0.18;
      if (veil <= 0) {
        next[vertex * 3] = ox;
        next[vertex * 3 + 1] = oy;
        next[vertex * 3 + 2] = oz;
        continue;
      }
      const nx = normals[vertex * 3];
      const ny = normals[vertex * 3 + 1];
      const nz = normals[vertex * 3 + 2];
      if (token > 2_000_000_000) {
        stamp.fill(0);
        token = 1;
      }
      const mark = token;
      token += 1;
      queue.length = 0;
      queue.push(vertex);
      stamp[vertex] = mark;
      let sum = 0;
      let weight = 0;
      for (let head = 0; head < queue.length; head += 1) {
        const at = queue[head];
        if (at !== vertex) {
          const dx = positions[at * 3] - ox;
          const dy = positions[at * 3 + 1] - oy;
          const dz = positions[at * 3 + 2] - oz;
          const dist2 = dx * dx + dy * dy + dz * dz;
          if (dist2 < spatial * spatial * 1.3) {
            const height = dx * nx + dy * ny + dz * nz;
            const influence = Math.exp(-dist2 / spatialDen) * Math.exp(-(height * height) / rangeDen);
            sum += influence * height;
            weight += influence;
          }
        }
        if (queue.length > 40) continue;
        const start = offset[at];
        const end = offset[at + 1];
        for (let link = start; link < end; link += 1) {
          const other = neighbors[link];
          if (stamp[other] === mark) continue;
          stamp[other] = mark;
          queue.push(other);
        }
      }
      let shift = weight > 1e-5 ? (sum / weight) * veil : 0;
      if (shift < -0.1) shift = -0.1;
      if (shift > 0.85) shift = 0.85;
      next[vertex * 3] = ox + nx * shift;
      next[vertex * 3 + 1] = oy + ny * shift;
      next[vertex * 3 + 2] = oz + nz * shift;
    }
    positions.set(next);
  }
}

/** The coarse corners already carry the abstraction. This only measures the finished sheet. */
function closeClusterVeil(
  positions: Float32Array,
  indices: ArrayLike<number>,
  spanAt: Float32Array,
  _surface: ExteriorSurface,
): ClusterVeilAudit {
  const normals = meshNormals(positions, indices);
  const original = Float32Array.from(positions);
  return auditClusterSheet(positions, original, normals, indices, spanAt);
}

function triangleCross(positions: Float32Array, a: number, b: number, c: number) {
  const abx = positions[b * 3] - positions[a * 3];
  const aby = positions[b * 3 + 1] - positions[a * 3 + 1];
  const abz = positions[b * 3 + 2] - positions[a * 3 + 2];
  const acx = positions[c * 3] - positions[a * 3];
  const acy = positions[c * 3 + 1] - positions[a * 3 + 1];
  const acz = positions[c * 3 + 2] - positions[a * 3 + 2];
  return {
    x: aby * acz - abz * acy,
    y: abz * acx - abx * acz,
    z: abx * acy - aby * acx,
  };
}

function auditClusterSheet(
  positions: Float32Array,
  original: Float32Array,
  normals: Float32Array,
  indices: ArrayLike<number>,
  spanAt: Float32Array,
): ClusterVeilAudit {
  const count = positions.length / 3;
  const samples: number[] = [];
  let sunk = 0;
  for (let vertex = 0; vertex < count; vertex += 1) {
    if ((spanAt[vertex] ?? 1) >= 0.48) continue;
    const clearance =
      (positions[vertex * 3] - original[vertex * 3]) * normals[vertex * 3] +
      (positions[vertex * 3 + 1] - original[vertex * 3 + 1]) * normals[vertex * 3 + 1] +
      (positions[vertex * 3 + 2] - original[vertex * 3 + 2]) * normals[vertex * 3 + 2];
    samples.push(clearance);
    if (clearance < 0.2) sunk += 1;
  }
  samples.sort((a, b) => a - b);
  let planeClearanceFt = Number.POSITIVE_INFINITY;
  let planeSunk = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    if ((spanAt[a] ?? 1) >= 0.48 && (spanAt[b] ?? 1) >= 0.48 && (spanAt[c] ?? 1) >= 0.48) continue;
    const abx = original[b * 3] - original[a * 3];
    const aby = original[b * 3 + 1] - original[a * 3 + 1];
    const abz = original[b * 3 + 2] - original[a * 3 + 2];
    const acx = original[c * 3] - original[a * 3];
    const acy = original[c * 3 + 1] - original[a * 3 + 1];
    const acz = original[c * 3 + 2] - original[a * 3 + 2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-8) continue;
    nx /= length;
    ny /= length;
    nz /= length;
    for (const vertex of [a, b, c]) {
      if ((spanAt[vertex] ?? 1) >= 0.48) continue;
      const align = normals[vertex * 3] * nx + normals[vertex * 3 + 1] * ny + normals[vertex * 3 + 2] * nz;
      if (align <= 0.25) continue;
      const dist =
        (positions[vertex * 3] - original[a * 3]) * nx +
        (positions[vertex * 3 + 1] - original[a * 3 + 1]) * ny +
        (positions[vertex * 3 + 2] - original[a * 3 + 2]) * nz;
      if (dist < planeClearanceFt) planeClearanceFt = dist;
      if (dist < 0.12) planeSunk += 1;
    }
  }
  const edges = new Map<string, number>();
  const touch = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  for (let index = 0; index < indices.length; index += 3) {
    touch(indices[index], indices[index + 1]);
    touch(indices[index + 1], indices[index + 2]);
    touch(indices[index + 2], indices[index]);
  }
  let clusterVoidSeams = 0;
  let clusterOpenings = 0;
  for (const [key, shared] of edges) {
    if (shared !== 1) continue;
    const [aText, bText] = key.split(":");
    const a = Number(aText);
    const b = Number(bText);
    const low = Math.min(spanAt[a] ?? 1, spanAt[b] ?? 1);
    const high = Math.max(spanAt[a] ?? 1, spanAt[b] ?? 1);
    if (low < 0.48 && high > 0.72) clusterVoidSeams += 1;
    else if (high < 0.48) clusterOpenings += 1;
  }
  const folds: number[] = [];
  const firstNormal = new Map<string, { x: number; y: number; z: number }>();
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    const cross = triangleCross(positions, a, b, c);
    const length = Math.hypot(cross.x, cross.y, cross.z) || 1;
    const normal = { x: cross.x / length, y: cross.y / length, z: cross.z / length };
    const edges: [number, number][] = [[a, b], [b, c], [c, a]];
    for (let edge = 0; edge < edges.length; edge += 1) {
      const lo = Math.min(edges[edge][0], edges[edge][1]);
      const hi = Math.max(edges[edge][0], edges[edge][1]);
      const key = `${lo}:${hi}`;
      const other = firstNormal.get(key);
      if (!other) {
        firstNormal.set(key, normal);
        continue;
      }
      if ((spanAt[lo] ?? 1) >= 0.45 || (spanAt[hi] ?? 1) >= 0.45) continue;
      const dot = Math.min(1, Math.max(-1, other.x * normal.x + other.y * normal.y + other.z * normal.z));
      folds.push(Math.acos(dot) * 180 / Math.PI);
    }
  }
  folds.sort((a, b) => a - b);
  let flippedTriangles = 0;
  let sliverTriangles = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    if ((spanAt[a] ?? 1) >= 0.45 && (spanAt[b] ?? 1) >= 0.45 && (spanAt[c] ?? 1) >= 0.45) continue;
    const before = triangleCross(original, a, b, c);
    const after = triangleCross(positions, a, b, c);
    const beforeLength = Math.hypot(before.x, before.y, before.z);
    const afterLength = Math.hypot(after.x, after.y, after.z);
    const ab = Math.hypot(positions[b * 3] - positions[a * 3], positions[b * 3 + 1] - positions[a * 3 + 1], positions[b * 3 + 2] - positions[a * 3 + 2]);
    const bc = Math.hypot(positions[c * 3] - positions[b * 3], positions[c * 3 + 1] - positions[b * 3 + 1], positions[c * 3 + 2] - positions[b * 3 + 2]);
    const ca = Math.hypot(positions[a * 3] - positions[c * 3], positions[a * 3 + 1] - positions[c * 3 + 1], positions[a * 3 + 2] - positions[c * 3 + 2]);
    const longest = Math.max(ab, bc, ca);
    if (longest > 1.25 && afterLength < 0.1) sliverTriangles += 1;
    if (beforeLength < 1e-4 || afterLength < 1e-4) continue;
    const dot = (before.x * after.x + before.y * after.y + before.z * after.z) / (beforeLength * afterLength);
    if (dot < 0) flippedTriangles += 1;
  }
  return {
    clusterVertices: samples.length,
    minClearanceFt: samples[0] ?? 0,
    medianClearanceFt: samples[Math.floor(samples.length / 2)] ?? 0,
    maxClearanceFt: samples[samples.length - 1] ?? 0,
    sunk,
    planeClearanceFt: Number.isFinite(planeClearanceFt) ? planeClearanceFt : 0,
    planeSunk,
    creaseDegrees: folds[Math.min(folds.length - 1, Math.floor(folds.length * 0.9))] ?? 0,
    fieldClearanceFt: 0,
    fieldMedianFt: 0,
    isoMedianFt: 0,
    isoP10Ft: 0,
    isoP90Ft: 0,
    travelP90Ft: 0,
    flippedTriangles,
    sliverTriangles,
    clusterVoidSeams,
    clusterOpenings,
    entranceSqFt: 0,
  };
}

function sheetFaces(surface: ExteriorSurface, span: Float32Array) {
  const include = new Uint8Array(surface.faceCount);
  for (let face = 0; face < surface.faceCount; face += 1) {
    const across = span[face] ?? 0;
    if (across >= 0.5) {
      include[face] = 1;
      continue;
    }
    if (across < 0.4) continue;
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const next = surface.neighbors[base + slot];
      if (next >= 0 && (span[next] ?? 0) >= 0.62) {
        include[face] = 1;
        break;
      }
    }
  }
  return include;
}

function pocketField(
  surface: ExteriorSurface,
  openness: Float32Array,
  span: Float32Array,
  include: Uint8Array,
) {
  const pores = new Float32Array(surface.faceCount);
  const ranked: { face: number; appetite: number; radius: number; gap: number }[] = [];
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face] || (span[face] ?? 0) < 0.56) continue;
    const open = enclosureOpenness(openness[face] ?? 0.45, surface.normals[face * 3 + 1] ?? 0);
    const roof = roofWeight(surface.normals[face * 3 + 1] ?? 0);
    const across = smooth(0.55, 0.9, span[face] ?? 0);
    const appetite = Math.max(open, across * 0.48) * (1 - roof * 0.55);
    if (appetite < 0.14) continue;
    const radius = (12 + 18 * appetite) * (1 - roof * 0.3);
    ranked.push({ face, appetite, radius, gap: 22 });
  }
  ranked.sort((a, b) => b.appetite - a.appetite || (hash(a.face) - hash(b.face)));
  const seeds: PoreSeed[] = [];
  const cell = 12;
  const buckets = new Map<string, number[]>();
  for (const item of ranked) {
    if (hash(item.face + 19) > 0.94 && item.appetite < 0.55) continue;
    const x = surface.centers[item.face * 3];
    const y = surface.centers[item.face * 3 + 1];
    const z = surface.centers[item.face * 3 + 2];
    const grain = surfaceGrain(
      surface.normals[item.face * 3] ?? 0,
      surface.normals[item.face * 3 + 1] ?? 1,
      surface.normals[item.face * 3 + 2] ?? 0,
      (hash(item.face + 41) - 0.5) * 0.7,
    );
    const seed = {
      x,
      y,
      z,
      radius: item.radius,
      elongate: 1.05 + hash(item.face + 7) * 0.35,
      phase: hash(item.face + 13) * 6.28318,
      ...grain,
    };
    if (nearSeed(buckets, seeds, seed, item.gap, cell)) continue;
    const index = seeds.length;
    seeds.push(seed);
    const key = bucketKey(x, y, z, cell);
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(index);
  }
  // The boundary between neighboring cells is a vein. Every vein meets the next, so the sheet is one network.
  const sites = new Map<string, number[]>();
  const siteCell = 18;
  for (let index = 0; index < seeds.length; index += 1) {
    const seed = seeds[index];
    const key = bucketKey(seed.x, seed.y, seed.z, siteCell);
    let list = sites.get(key);
    if (!list) {
      list = [];
      sites.set(key, list);
    }
    list.push(index);
  }
  const reach = 4;
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face] || (span[face] ?? 0) < 0.5) continue;
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const ix = Math.floor(x / siteCell);
    const iy = Math.floor(y / siteCell);
    const iz = Math.floor(z / siteCell);
    let first = Infinity;
    let second = Infinity;
    let firstId = -1;
    let secondId = -1;
    for (let dx = -reach; dx <= reach; dx += 1) {
      for (let dy = -reach; dy <= reach; dy += 1) {
        for (let dz = -reach; dz <= reach; dz += 1) {
          const list = sites.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
          if (!list) continue;
          for (let index = 0; index < list.length; index += 1) {
            const id = list[index];
            const seed = seeds[id];
            const distance = Math.hypot(seed.x - x, seed.y - y, seed.z - z);
            if (distance < first) {
              second = first;
              secondId = firstId;
              first = distance;
              firstId = id;
            } else if (distance < second) {
              second = distance;
              secondId = id;
            }
          }
        }
      }
    }
    if (secondId < 0) continue;
    const pair = Math.min(firstId, secondId) * 4099 + Math.max(firstId, secondId);
    const width = 5.6 + hash(pair) * 1.4;
    pores[face] = smooth(width * 0.4, width, second - first);
  }
  blur(surface, include, pores);
  holdWeb(surface, span, include, pores);
  return pores;
}

function solidNeighbors(surface: ExteriorSurface, include: Uint8Array, pores: Float32Array, face: number) {
  let solid = 0;
  const base = face * 4;
  for (let slot = 0; slot < 4; slot += 1) {
    const neighbor = surface.neighbors[base + slot];
    if (neighbor >= 0 && include[neighbor] && pores[neighbor] < PORE_OPEN) solid += 1;
  }
  return solid;
}

function isThread(surface: ExteriorSurface, include: Uint8Array, pores: Float32Array, face: number) {
  if (!include[face] || pores[face] >= PORE_OPEN) return false;
  let open = 0;
  const base = face * 4;
  for (let slot = 0; slot < 4; slot += 1) {
    const neighbor = surface.neighbors[base + slot];
    if (neighbor >= 0 && include[neighbor] && pores[neighbor] >= PORE_OPEN) open += 1;
  }
  return open >= 1 && solidNeighbors(surface, include, pores, face) <= 3;
}

/** Thin strands grow a couple of faces wider. The middle of a larger pocket stays open. */
function thickenBroken(surface: ExteriorSurface, include: Uint8Array, pores: Float32Array) {
  const seen = new Uint8Array(surface.faceCount);
  for (let start = 0; start < surface.faceCount; start += 1) {
    if (!include[start] || pores[start] < PORE_OPEN || seen[start]) continue;
    const comp: number[] = [];
    const queue = [start];
    seen[start] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      const face = queue[head];
      comp.push(face);
      const base = face * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const neighbor = surface.neighbors[base + slot];
        if (neighbor < 0 || !include[neighbor] || seen[neighbor] || pores[neighbor] < PORE_OPEN) continue;
        seen[neighbor] = 1;
        queue.push(neighbor);
      }
    }
    if (comp.length > 14) continue;
    for (let index = 0; index < comp.length; index += 1) pores[comp[index]] = 0.06;
  }
  for (let pass = 0; pass < 1; pass += 1) {
    const claim: number[] = [];
    for (let face = 0; face < surface.faceCount; face += 1) {
      if (!include[face] || pores[face] < PORE_OPEN) continue;
      const base = face * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const neighbor = surface.neighbors[base + slot];
        if (neighbor >= 0 && isThread(surface, include, pores, neighbor)) {
          claim.push(face);
          break;
        }
      }
    }
    for (let index = 0; index < claim.length; index += 1) pores[claim[index]] = 0.06;
  }
}

/** Close pinched gaps so the membrane stays one sheet. The middle of a real pore stays open. */
function keepOneSheet(surface: ExteriorSurface, include: Uint8Array, pores: Float32Array) {
  for (let pass = 0; pass < 3; pass += 1) {
    const next = Float32Array.from(pores);
    for (let face = 0; face < surface.faceCount; face += 1) {
      if (!include[face] || pores[face] < VISUAL_OPEN) continue;
      let web = 0;
      const base = face * 4;
      for (let slot = 0; slot < 4; slot += 1) {
        const neighbor = surface.neighbors[base + slot];
        if (neighbor >= 0 && include[neighbor] && pores[neighbor] < VISUAL_OPEN) web += 1;
      }
      if (web >= 2) next[face] = 0.62;
    }
    pores.set(next);
  }
}

function holdWeb(surface: ExteriorSurface, span: Float32Array, include: Uint8Array, pores: Float32Array) {
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face]) continue;
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const neighbor = surface.neighbors[base + slot];
      if (neighbor < 0 || !include[neighbor] || (span[neighbor] ?? 1) < 0.48) {
        pores[face] = Math.min(pores[face], 0.08);
        break;
      }
    }
  }
}

function blur(surface: ExteriorSurface, include: Uint8Array, pores: Float32Array) {
  const next = Float32Array.from(pores);
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face]) continue;
    let sum = pores[face];
    let count = 1;
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const neighbor = surface.neighbors[base + slot];
      if (neighbor < 0 || !include[neighbor]) continue;
      sum += pores[neighbor];
      count += 1;
    }
    next[face] = pores[face] * 0.62 + (sum / count) * 0.38;
  }
  pores.set(next);
}

type PoreSeed = {
  x: number;
  y: number;
  z: number;
  radius: number;
  elongate: number;
  phase: number;
  nx: number;
  ny: number;
  nz: number;
  tx: number;
  ty: number;
  tz: number;
};

function nearSeed(
  buckets: Map<string, number[]>,
  seeds: PoreSeed[],
  seed: PoreSeed,
  gap: number,
  cell: number,
) {
  const reach = Math.ceil((gap * seed.elongate + 4) / cell);
  const ix = Math.floor(seed.x / cell);
  const iy = Math.floor(seed.y / cell);
  const iz = Math.floor(seed.z / cell);
  for (let dx = -reach; dx <= reach; dx += 1) {
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dz = -reach; dz <= reach; dz += 1) {
        const list = buckets.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
        if (!list) continue;
        for (let index = 0; index < list.length; index += 1) {
          if (ellipseDistance(seeds[list[index]], seed.x, seed.y, seed.z) < gap) return true;
        }
      }
    }
  }
  return false;
}

function surfaceGrain(nx: number, ny: number, nz: number, yaw: number) {
  let tx = 0;
  let ty = 0;
  let tz = 1;
  if (Math.abs(nz) > 0.82) {
    tx = 1;
    tz = 0;
  }
  const dot = tx * nx + ty * ny + tz * nz;
  tx -= nx * dot;
  ty -= ny * dot;
  tz -= nz * dot;
  let length = Math.hypot(tx, ty, tz);
  if (length < 1e-4) {
    tx = ny;
    ty = nz;
    tz = nx;
    length = Math.hypot(tx, ty, tz) || 1;
  }
  tx /= length;
  ty /= length;
  tz /= length;
  const bx = ny * tz - nz * ty;
  const by = nz * tx - nx * tz;
  const bz = nx * ty - ny * tx;
  const cosine = Math.cos(yaw);
  const sine = Math.sin(yaw);
  return {
    nx,
    ny,
    nz,
    tx: tx * cosine + bx * sine,
    ty: ty * cosine + by * sine,
    tz: tz * cosine + bz * sine,
  };
}

function organicDistance(seed: PoreSeed, x: number, y: number, z: number) {
  let dx = x - seed.x;
  let dy = y - seed.y;
  let dz = z - seed.z;
  const normal = dx * seed.nx + dy * seed.ny + dz * seed.nz;
  dx -= seed.nx * normal;
  dy -= seed.ny * normal;
  dz -= seed.nz * normal;
  const along = dx * seed.tx + dy * seed.ty + dz * seed.tz;
  const across = Math.hypot(dx - seed.tx * along, dy - seed.ty * along, dz - seed.tz * along);
  const wobble = Math.sin(along * 0.09 + seed.phase) * seed.radius * 0.2
    + Math.sin(across * 0.15 + seed.phase * 1.7) * seed.radius * 0.11;
  const main = Math.hypot(along / seed.elongate, across + wobble);
  const lobe = Math.hypot(
    (along - seed.elongate * seed.radius * 0.46) / (seed.elongate * 0.58),
    across * 1.2 - wobble * 0.25,
  );
  return Math.min(main, lobe);
}
function ellipseDistance(seed: PoreSeed, x: number, y: number, z: number) {
  let dx = x - seed.x;
  let dy = y - seed.y;
  let dz = z - seed.z;
  const normal = dx * seed.nx + dy * seed.ny + dz * seed.nz;
  dx -= seed.nx * normal;
  dy -= seed.ny * normal;
  dz -= seed.nz * normal;
  const along = dx * seed.tx + dy * seed.ty + dz * seed.tz;
  const across = Math.hypot(dx - seed.tx * along, dy - seed.ty * along, dz - seed.tz * along);
  return Math.hypot(along / seed.elongate, across);
}

function membraneDepth(span: number) {
  const membrane = 2.2 + smooth(0.28, 0.9, span) * 1.8;
  return 0.4 + (membrane - 0.4) * smooth(0.18, 0.72, span);
}

function shellDepth(span: number, _boost = 1) {
  const current = membraneDepth(span);
  if (span >= 0.5) return current;
  const blend = smooth(0.32, 0.5, span);
  return 0.3 + (current - 0.3) * blend;
}

function innerLift(span: number) {
  const currentOuter = membraneDepth(span);
  const current = currentOuter > 0.45 ? 0.22 : 0.08;
  if (span >= 0.5) return current;
  const blend = smooth(0.32, 0.5, span);
  return 0.08 + (current - 0.08) * blend;
}

function strandBoost(surface: ExteriorSurface, include: Uint8Array, pores: Float32Array) {
  const boost = new Float32Array(surface.faceCount).fill(1);
  for (let face = 0; face < surface.faceCount; face += 1) {
    if (!include[face] || pores[face] >= PORE_OPEN) continue;
    let open = 0;
    const base = face * 4;
    for (let slot = 0; slot < 4; slot += 1) {
      const neighbor = surface.neighbors[base + slot];
      if (neighbor >= 0 && include[neighbor] && pores[neighbor] >= PORE_OPEN) open += 1;
    }
    const solid = solidNeighbors(surface, include, pores, face);
    if (solid <= 1) boost[face] = 0.4;
    else if (open >= 2 && solid <= 2) boost[face] = 1.7;
    else if (solid >= 3) boost[face] = 1.12;
  }
  return boost;
}

function thicken(
  positions: Float32Array,
  normals: Float32Array,
  pore: Float32Array,
  span: Float32Array,
  boost: Float32Array,
  indices: number[],
) {
  const baseCount = positions.length / 3;
  const maxVerts = baseCount * 6 + indices.length;
  const outPos = new Float32Array(maxVerts * 3);
  const outN = new Float32Array(maxVerts * 3);
  const outPore = new Float32Array(maxVerts);
  const outSpan = new Float32Array(maxVerts);
  const outRim = new Float32Array(maxVerts);
  const basis = new Int32Array(maxVerts);
  let cursor = 0;
  const outer = new Int32Array(baseCount).fill(-1);
  const inner = new Int32Array(baseCount).fill(-1);
  const splits = new Map<string, { outer: number; inner: number }>();

  const place = (base: number, lift: number, nx: number, ny: number, nz: number, atPore: number, atSpan: number) => {
    const id = cursor;
    cursor += 1;
    outPos[id * 3] = positions[base * 3] + nx * lift;
    outPos[id * 3 + 1] = positions[base * 3 + 1] + ny * lift;
    outPos[id * 3 + 2] = positions[base * 3 + 2] + nz * lift;
    outN[id * 3] = nx;
    outN[id * 3 + 1] = ny;
    outN[id * 3 + 2] = nz;
    outPore[id] = atPore;
    outSpan[id] = atSpan;
    basis[id] = base;
    return id;
  };
  const outerOf = (base: number) => {
    if (outer[base] >= 0) return outer[base];
    const id = place(base, shellDepth(span[base], boost[base]), normals[base * 3], normals[base * 3 + 1], normals[base * 3 + 2], pore[base], span[base]);
    outer[base] = id;
    return id;
  };
  const innerOf = (base: number) => {
    if (inner[base] >= 0) return inner[base];
    const lift = innerLift(span[base]);
    const id = place(base, lift, normals[base * 3], normals[base * 3 + 1], normals[base * 3 + 2], pore[base], span[base]);
    inner[base] = id;
    return id;
  };
  const cut = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const found = splits.get(key);
    if (found) return found;
    const denom = pore[b] - pore[a] || 1;
    const t = Math.min(1, Math.max(0, (VISUAL_OPEN - pore[a]) / denom));
    const nx = normals[a * 3] + (normals[b * 3] - normals[a * 3]) * t;
    const ny = normals[a * 3 + 1] + (normals[b * 3 + 1] - normals[a * 3 + 1]) * t;
    const nz = normals[a * 3 + 2] + (normals[b * 3 + 2] - normals[a * 3 + 2]) * t;
    const length = Math.hypot(nx, ny, nz) || 1;
    const atSpan = span[a] + (span[b] - span[a]) * t;
    const atBoost = (boost[a] ?? 1) + ((boost[b] ?? 1) - (boost[a] ?? 1)) * t;
    const source = pore[a] <= VISUAL_OPEN ? a : b;
    const px = positions[a * 3] + (positions[b * 3] - positions[a * 3]) * t;
    const py = positions[a * 3 + 1] + (positions[b * 3 + 1] - positions[a * 3 + 1]) * t;
    const pz = positions[a * 3 + 2] + (positions[b * 3 + 2] - positions[a * 3 + 2]) * t;
    const unit = { x: nx / length, y: ny / length, z: nz / length };
    const make = (lift: number) => {
      const id = cursor;
      cursor += 1;
      outPos[id * 3] = px + unit.x * lift;
      outPos[id * 3 + 1] = py + unit.y * lift;
      outPos[id * 3 + 2] = pz + unit.z * lift;
      outN[id * 3] = unit.x;
      outN[id * 3 + 1] = unit.y;
      outN[id * 3 + 2] = unit.z;
      outPore[id] = VISUAL_OPEN;
      outSpan[id] = atSpan;
      outRim[id] = 1;
      basis[id] = source;
      return id;
    };
    const rec = {
      outer: make(0.08 + shellDepth(atSpan, atBoost)),
      inner: make(innerLift(atSpan)),
    };
    splits.set(key, rec);
    return rec;
  };

  const outIndex = new Uint32Array(indices.length * 14);
  let indexCursor = 0;
  const bands = new Map<number, [number, number]>();
  const tri = (a: number, b: number, c: number) => {
    if (a === b || b === c || c === a) return;
    if (indexCursor + 3 > outIndex.length) return;
    outIndex[indexCursor] = a;
    outIndex[indexCursor + 1] = b;
    outIndex[indexCursor + 2] = c;
    indexCursor += 3;
  };
  const band = (top: number, bottom: number): [number, number] => {
    const found = bands.get(top);
    if (found) return found;
    if (cursor + 2 >= maxVerts) {
      const flat: [number, number] = [top, bottom];
      bands.set(top, flat);
      return flat;
    }
    const made: number[] = [];
    for (const along of [0.34, 0.67]) {
      const id = cursor;
      cursor += 1;
      for (let axis = 0; axis < 3; axis += 1) {
        const from = outPos[top * 3 + axis];
        const to = outPos[bottom * 3 + axis];
        outPos[id * 3 + axis] = from + (to - from) * along;
        outN[id * 3 + axis] = outN[top * 3 + axis];
      }
      outPore[id] = outPore[top];
      outSpan[id] = outSpan[top];
      outRim[id] = 1;
      basis[id] = basis[top];
      made.push(id);
    }
    const rec: [number, number] = [made[0], made[1]];
    bands.set(top, rec);
    return rec;
  };
  const wall = (a: number, b: number, c: number, d: number) => {
    const left = band(a, d);
    const right = band(b, c);
    if (left[0] === a || right[0] === b) {
      tri(a, b, c);
      tri(a, c, d);
      return;
    }
    tri(a, b, right[0]);
    tri(a, right[0], left[0]);
    tri(left[0], right[0], right[1]);
    tri(left[0], right[1], left[1]);
    tri(left[1], right[1], c);
    tri(left[1], c, d);
  };
  const edges = new Map<string, number>();
  const note = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  const crosses = (a: number, b: number) => (pore[a] - VISUAL_OPEN) * (pore[b] - VISUAL_OPEN) < 0;
  for (let index = 0; index < indices.length; index += 3) {
    const ids = [indices[index], indices[index + 1], indices[index + 2]];
    const lifted = ids.some((id) => shellDepth(span[id], boost[id]) > 0.06);
    if (!lifted) continue;
    const outerIds = [outerOf(ids[0]), outerOf(ids[1]), outerOf(ids[2])];
    const innerIds = [innerOf(ids[0]), innerOf(ids[1]), innerOf(ids[2])];
    tri(outerIds[0], outerIds[1], outerIds[2]);
    tri(innerIds[0], innerIds[2], innerIds[1]);
    note(ids[0], ids[1]);
    note(ids[1], ids[2]);
    note(ids[2], ids[0]);
    const seam: { outer: number; inner: number }[] = [];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = ids[edge];
      const b = ids[(edge + 1) % 3];
      if (crosses(a, b)) seam.push(cut(a, b));
    }
    if (seam.length === 2) wall(seam[0].outer, seam[1].outer, seam[1].inner, seam[0].inner);
  }
  for (const [key, count] of edges) {
    if (count !== 1) continue;
    const [aText, bText] = key.split(":");
    const a = Number(aText);
    const b = Number(bText);
    wall(outerOf(a), outerOf(b), innerOf(b), innerOf(a));
  }
  return {
    positions: outPos.slice(0, cursor * 3),
    normals: outN.slice(0, cursor * 3),
    pore: outPore.slice(0, cursor),
    span: outSpan.slice(0, cursor),
    rim: outRim.slice(0, cursor),
    indices: outIndex.slice(0, indexCursor),
    basis: basis.slice(0, cursor),
    vertexCount: cursor,
  };
}

function bilerp(a: number, b: number, c: number, d: number, u: number, v: number) {
  const ab = a + (b - a) * u;
  const dc = d + (c - d) * u;
  return ab + (dc - ab) * v;
}

function meshNormals(positions: Float32Array, indices: ArrayLike<number>) {
  const count = positions.length / 3;
  const normals = new Float32Array(count * 3);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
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
  for (let vertex = 0; vertex < count; vertex += 1) {
    const nx = normals[vertex * 3];
    const ny = normals[vertex * 3 + 1];
    const nz = normals[vertex * 3 + 2];
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-6) {
      normals[vertex * 3 + 1] = 1;
      continue;
    }
    normals[vertex * 3] = nx / length;
    normals[vertex * 3 + 1] = ny / length;
    normals[vertex * 3 + 2] = nz / length;
  }
  return normals;
}

function smoothNormals(normals: Float32Array, indices: ArrayLike<number>, passes: number) {
  const count = normals.length / 3;
  const degree = new Int32Array(count);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offset = new Int32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[count]);
  const cursor = Int32Array.from(offset);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    neighbors[cursor[a]++] = b;
    neighbors[cursor[a]++] = c;
    neighbors[cursor[b]++] = c;
    neighbors[cursor[b]++] = a;
    neighbors[cursor[c]++] = a;
    neighbors[cursor[c]++] = b;
  }
  const next = new Float32Array(normals.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const start = offset[vertex];
      const end = offset[vertex + 1];
      let x = normals[vertex * 3];
      let y = normals[vertex * 3 + 1];
      let z = normals[vertex * 3 + 2];
      if (end > start) {
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (let link = start; link < end; link += 1) {
          const other = neighbors[link];
          sx += normals[other * 3];
          sy += normals[other * 3 + 1];
          sz += normals[other * 3 + 2];
        }
        const span = end - start;
        x = x * 0.35 + (sx / span) * 0.65;
        y = y * 0.35 + (sy / span) * 0.65;
        z = z * 0.35 + (sz / span) * 0.65;
      }
      const length = Math.hypot(x, y, z) || 1;
      next[vertex * 3] = x / length;
      next[vertex * 3 + 1] = y / length;
      next[vertex * 3 + 2] = z / length;
    }
    normals.set(next);
  }
}

function blurValues(values: Float32Array, indices: ArrayLike<number>, passes: number) {
  const count = values.length;
  const degree = new Int32Array(count);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offset = new Int32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[count]);
  const cursor = Int32Array.from(offset);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    neighbors[cursor[a]++] = b;
    neighbors[cursor[a]++] = c;
    neighbors[cursor[b]++] = c;
    neighbors[cursor[b]++] = a;
    neighbors[cursor[c]++] = a;
    neighbors[cursor[c]++] = b;
  }
  const next = new Float32Array(count);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end === start) {
        next[vertex] = values[vertex];
        continue;
      }
      let sum = 0;
      for (let link = start; link < end; link += 1) sum += values[neighbors[link]];
      next[vertex] = values[vertex] * 0.34 + (sum / (end - start)) * 0.66;
    }
    values.set(next);
  }
}

function roundShell(
  positions: Float32Array,
  indices: ArrayLike<number>,
  rim: Float32Array,
  passes: number,
  sheetDrift: number,
  edgeDrift: number,
  spanAt?: Float32Array,
) {
  const count = positions.length / 3;
  const original = Float32Array.from(positions);
  const degree = new Int32Array(count);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offset = new Int32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[count]);
  const cursor = Int32Array.from(offset);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    neighbors[cursor[a]++] = b;
    neighbors[cursor[a]++] = c;
    neighbors[cursor[b]++] = c;
    neighbors[cursor[b]++] = a;
    neighbors[cursor[c]++] = a;
    neighbors[cursor[c]++] = b;
  }
  const weight = new Float32Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const start = offset[vertex];
    const end = offset[vertex + 1];
    if (end === start) continue;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let link = start; link < end; link += 1) {
      const other = neighbors[link];
      x += positions[other * 3];
      y += positions[other * 3 + 1];
      z += positions[other * 3 + 2];
    }
    const span = end - start;
    const residual = Math.hypot(
      positions[vertex * 3] - x / span,
      positions[vertex * 3 + 1] - y / span,
      positions[vertex * 3 + 2] - z / span,
    );
    const corner = residual <= 0.08 ? 0 : residual >= 0.55 ? 1 : (residual - 0.08) / 0.47;
    weight[vertex] = Math.max(corner, rim[vertex] > 0.5 ? 1 : 0);
  }
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end === start) continue;
      let x = 0;
      let y = 0;
      let z = 0;
      for (let link = start; link < end; link += 1) {
        const other = neighbors[link];
        x += positions[other * 3];
        y += positions[other * 3 + 1];
        z += positions[other * 3 + 2];
      }
      const span = end - start;
      next[vertex * 3] = positions[vertex * 3] * 0.42 + (x / span) * 0.58;
      next[vertex * 3 + 1] = positions[vertex * 3 + 1] * 0.42 + (y / span) * 0.58;
      next[vertex * 3 + 2] = positions[vertex * 3 + 2] * 0.42 + (z / span) * 0.58;
    }
    for (let vertex = 0; vertex < count; vertex += 1) {
      const across = spanAt ? Math.min(1, Math.max(0, spanAt[vertex] ?? 1)) : 1;
      const presence = across <= 0.62 ? 0 : across >= 0.84 ? 1 : (across - 0.62) / 0.22;
      const limit = (sheetDrift + (edgeDrift - sheetDrift) * weight[vertex]) * presence;
      let x = next[vertex * 3] - original[vertex * 3];
      let y = next[vertex * 3 + 1] - original[vertex * 3 + 1];
      let z = next[vertex * 3 + 2] - original[vertex * 3 + 2];
      const drift = Math.hypot(x, y, z);
      if (drift > limit) {
        const scale = limit / drift;
        x *= scale;
        y *= scale;
        z *= scale;
      }
      positions[vertex * 3] = original[vertex * 3] + x;
      positions[vertex * 3 + 1] = original[vertex * 3 + 1] + y;
      positions[vertex * 3 + 2] = original[vertex * 3 + 2] + z;
    }
  }
}

function soften(positions: Float32Array, indices: ArrayLike<number>, passes: number, maxDrift: number | Float32Array, hold?: Float32Array) {
  const count = positions.length / 3;
  const original = Float32Array.from(positions);
  const degree = new Int32Array(count);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offset = new Int32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[count]);
  const cursor = Int32Array.from(offset);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    neighbors[cursor[a]++] = b;
    neighbors[cursor[a]++] = c;
    neighbors[cursor[b]++] = c;
    neighbors[cursor[b]++] = a;
    neighbors[cursor[c]++] = a;
    neighbors[cursor[c]++] = b;
  }
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end === start) continue;
      let x = 0;
      let y = 0;
      let z = 0;
      for (let link = start; link < end; link += 1) {
        const other = neighbors[link];
        x += positions[other * 3];
        y += positions[other * 3 + 1];
        z += positions[other * 3 + 2];
      }
      const span = end - start;
      next[vertex * 3] = positions[vertex * 3] * 0.45 + (x / span) * 0.55;
      next[vertex * 3 + 1] = positions[vertex * 3 + 1] * 0.45 + (y / span) * 0.55;
      next[vertex * 3 + 2] = positions[vertex * 3 + 2] * 0.45 + (z / span) * 0.55;
    }
    for (let vertex = 0; vertex < count; vertex += 1) {
      const ox = original[vertex * 3];
      const oy = original[vertex * 3 + 1];
      const oz = original[vertex * 3 + 2];
      let x = next[vertex * 3] - ox;
      let y = next[vertex * 3 + 1] - oy;
      let z = next[vertex * 3 + 2] - oz;
      if (hold) {
        const nx = hold[vertex * 3];
        const ny = hold[vertex * 3 + 1];
        const nz = hold[vertex * 3 + 2];
        const along = x * nx + y * ny + z * nz;
        x -= nx * along;
        y -= ny * along;
        z -= nz * along;
      }
      const drift = Math.hypot(x, y, z);
      const limit = typeof maxDrift === "number" ? maxDrift : maxDrift[vertex];
      if (drift > limit) {
        const scale = limit / drift;
        x *= scale;
        y *= scale;
        z *= scale;
      }
      positions[vertex * 3] = ox + x;
      positions[vertex * 3 + 1] = oy + y;
      positions[vertex * 3 + 2] = oz + z;
    }
  }
}

function bucketKey(x: number, y: number, z: number, cell: number) {
  return `${Math.floor(x / cell)}:${Math.floor(y / cell)}:${Math.floor(z / cell)}`;
}

function smooth(edge0: number, edge1: number, value: number) {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hash(value: number) {
  const n = Math.sin(value * 127.1 + 311.7) * 43758.5453;
  return n - Math.floor(n);
}
