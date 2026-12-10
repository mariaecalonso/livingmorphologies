/** Shared display calm for Primary Enclosure — same passes as the live Enclosure viewport. */

/**
 * Display-only continuity: flatten bumps without Taubin inflate (that made it bumpier).
 * Topology / vertex count stay intact for solidifyDualMembrane.
 */
/** First paint — light fairing so growth can reveal without a multi-second stall. */
export function prepareDisplayedEnclosureQuick(built: {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  span: Float32Array;
}) {
  const positions = new Float32Array(built.positions);
  flattenMesh(positions, built.indices, 2, 0.24);
  flattenClusterSkin(positions, built.indices, built.span, 2, 0.3);
  const normals = new Float32Array(built.normals.length);
  writeShellNormals(positions, built.indices, normals);
  return { positions, normals };
}

export function prepareDisplayedEnclosure(built: {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  span: Float32Array;
}) {
  const positions = new Float32Array(built.positions);
  /** Strong continuity — one smooth connected network, not faceted branches. */
  calmDisplayedShell(positions, built.indices, built.span);
  evenClusterEnclosure(positions, built.indices, built.span);
  unifyContinuity(positions, built.indices, built.span);
  flattenClusterSkin(positions, built.indices, built.span, 10, 0.4);
  flattenMesh(positions, built.indices, 6, 0.3);
  fairNetworkSpans(positions, built.indices, built.span, 5, 0.44);
  weldClusterNetworkJunction(positions, built.indices, built.span, 3, 0.68);
  const normals = new Float32Array(built.normals.length);
  writeShellNormals(positions, built.indices, normals);
  return { positions, normals };
}

/** Full calm in yielded chunks so Play / orbit stay live. */
export async function prepareDisplayedEnclosureChunked(
  built: {
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
    span: Float32Array;
  },
  yieldFrame: () => Promise<void>,
) {
  const positions = new Float32Array(built.positions);
  calmDisplayedShell(positions, built.indices, built.span);
  await yieldFrame();
  evenClusterEnclosure(positions, built.indices, built.span);
  await yieldFrame();
  unifyContinuity(positions, built.indices, built.span);
  await yieldFrame();
  flattenClusterSkin(positions, built.indices, built.span, 6, 0.38);
  await yieldFrame();
  flattenMesh(positions, built.indices, 4, 0.28);
  await yieldFrame();
  await fairNetworkSpansChunked(positions, built.indices, built.span, 5, 0.44, yieldFrame);
  await weldClusterNetworkJunctionChunked(positions, built.indices, built.span, 3, 0.68, yieldFrame);
  const normals = new Float32Array(built.normals.length);
  writeShellNormals(positions, built.indices, normals);
  return { positions, normals };
}

/**
 * One smoothing pass that:
 * - calms cluster coat + network into one smooth cohesive skin
 * - seats network roots onto clusters
 * - thickens void branches (tapered at roots)
 */
export function polishDisplayedEnclosure(
  positions: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
  normals: Float32Array,
) {
  flattenClusterSkin(positions, indices, span, 10, 0.42);
  flattenMesh(positions, indices, 8, 0.34);
  weldClusterNetworkJunction(positions, indices, span, 5, 0.78);
  fairNetworkSpans(positions, indices, span, 8, 0.44);
  unifyContinuity(positions, indices, span);
  flattenMesh(positions, indices, 6, 0.3);
  writeShellNormals(positions, indices, normals);
  roundNetworkBranches(positions, normals, indices, span);
  inflateNetworkBranches(positions, normals, span, 0.45);
  weldClusterNetworkJunction(positions, indices, span, 5, 0.76);
  fairNetworkSpans(positions, indices, span, 6, 0.4);
  unifyContinuity(positions, indices, span);
  flattenClusterSkin(positions, indices, span, 6, 0.36);
  flattenMesh(positions, indices, 6, 0.28);
  weldClusterNetworkJunction(positions, indices, span, 3, 0.68);
  flattenMesh(positions, indices, 4, 0.24);
  writeShellNormals(positions, indices, normals);
}

/**
 * Same cohesive smoothing, yielded so the viewport stays live.
 */
export async function polishDisplayedEnclosureChunked(
  positions: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
  normals: Float32Array,
  yieldFrame: () => Promise<void>,
) {
  /** Same finished calm as `polishDisplayedEnclosure`, yielded between passes. */
  flattenClusterSkin(positions, indices, span, 10, 0.42);
  await yieldFrame();
  flattenMesh(positions, indices, 8, 0.34);
  await yieldFrame();
  weldClusterNetworkJunction(positions, indices, span, 5, 0.78);
  await yieldFrame();
  fairNetworkSpans(positions, indices, span, 8, 0.44);
  await yieldFrame();
  unifyContinuity(positions, indices, span);
  await yieldFrame();
  flattenMesh(positions, indices, 6, 0.3);
  await yieldFrame();
  writeShellNormals(positions, indices, normals);
  roundNetworkBranches(positions, normals, indices, span);
  await yieldFrame();
  inflateNetworkBranches(positions, normals, span, 0.45);
  await yieldFrame();
  weldClusterNetworkJunction(positions, indices, span, 5, 0.76);
  await yieldFrame();
  fairNetworkSpans(positions, indices, span, 6, 0.4);
  await yieldFrame();
  unifyContinuity(positions, indices, span);
  await yieldFrame();
  flattenClusterSkin(positions, indices, span, 6, 0.36);
  await yieldFrame();
  flattenMesh(positions, indices, 6, 0.28);
  await yieldFrame();
  weldClusterNetworkJunction(positions, indices, span, 3, 0.68);
  await yieldFrame();
  flattenMesh(positions, indices, 4, 0.24);
  await yieldFrame();
  writeShellNormals(positions, indices, normals);
  await yieldFrame();
}

export type EnclosureSealZone = {
  min: [number, number, number];
  max: [number, number, number];
  /** 0 open … 1 fully sealed pore field in this volume. */
  seal: number;
};

/**
 * Display-only enclosure pass (authorized void-span thickness reading):
 * bulk up the big network branches. Pore shrink for workspace is applied separately
 * from a stored base so Enclosure Degree can drive pocket size.
 */
export function encloseDisplayedNetwork(
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  pore: Float32Array,
  span: Float32Array,
  zones: readonly EnclosureSealZone[] = [],
) {
  bulkUpNetworkBranches(positions, normals, indices, span);
  sealDisplayedPores(positions, pore, span, zones);
}

/** Bulk + seat with yields so finish polish does not freeze Play. */
export async function encloseDisplayedNetworkChunked(
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  pore: Float32Array,
  span: Float32Array,
  yieldFrame: () => Promise<void>,
  zones: readonly EnclosureSealZone[] = [],
) {
  inflateNetworkBranches(positions, normals, span, 0.22);
  writeShellNormals(positions, indices, normals);
  sealDisplayedPores(positions, pore, span, zones);
  await yieldFrame();
}

/** Fuller void-span members — same branch layout, bigger round reading. */
export function bulkUpNetworkBranches(
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
) {
  inflateNetworkBranches(positions, normals, span, 0.4);
  flattenMesh(positions, indices, 3, 0.24);
  fairNetworkSpans(positions, indices, span, 4, 0.36);
  weldClusterNetworkJunction(positions, indices, span, 4, 0.72);
  writeShellNormals(positions, indices, normals);
}

/**
 * Mid-branch bulk on void-span only — roots stay tapered so pockets stay open.
 */
function inflateNetworkBranches(
  positions: Float32Array,
  normals: Float32Array,
  span: Float32Array,
  amount = 1,
) {
  const count = positions.length / 3;
  for (let vertex = 0; vertex < count; vertex += 1) {
    const across = span[vertex] ?? 1;
    if (across < 0.58) continue;
    const root = smoothUnit(0.58, 0.82, across);
    const bulk = root * smoothUnit(0.58, 0.94, across) * (0.45 + across * 0.3) * amount;
    const at = vertex * 3;
    positions[at] += normals[at] * bulk;
    positions[at + 1] += normals[at + 1] * bulk;
    positions[at + 2] += normals[at + 2] * bulk;
  }
}

/**
 * Close network pockets in sealed volumes.
 * seal ≥ 1 → fully closed membrane (no openings). Optional base restores
 * before each Degree update so the shrink never compounds.
 */
export function sealDisplayedPores(
  positions: Float32Array,
  pore: Float32Array,
  span: Float32Array,
  zones: readonly EnclosureSealZone[] = [],
  base: Float32Array | null = null,
) {
  const count = positions.length / 3;
  if (base && base.length === pore.length) pore.set(base);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const at = vertex * 3;
    const x = positions[at];
    const y = positions[at + 1];
    const z = positions[at + 2];
    let seal = 0;
    for (const zone of zones) {
      if (x < zone.min[0] || y < zone.min[1] || z < zone.min[2]) continue;
      if (x > zone.max[0] || y > zone.max[1] || z > zone.max[2]) continue;
      if (zone.seal > seal) seal = zone.seal;
    }
    if (seal < 0.02) continue;
    /** Full seal wipes the pore field so the shader keeps every fragment. */
    if (seal >= 0.995) {
      pore[vertex] = 0;
      continue;
    }
    const keep = Math.max(0, (1 - seal) * (1 - seal));
    pore[vertex] *= keep;
    const cap = Math.max(0, 0.28 * (1 - seal));
    if (pore[vertex] > cap) pore[vertex] = cap;
  }
}

/**
 * DO NOT use for “closed polysurface.”
 * Closed polysurface = one connected welded mesh object.
 * It still keeps network openings / pockets. This helper only wipes the pore
 * field and erases that structure — leave it unused on the live path.
 */
export function closeEnclosureAsPolysurface(pore: Float32Array, rim: Float32Array) {
  for (let i = 0; i < pore.length; i += 1) pore[i] = 0;
  for (let i = 0; i < rim.length; i += 1) rim[i] = 0;
}

function smoothUnit(edge0: number, edge1: number, x: number) {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export type UnifiedEnclosureMesh = {
  /** Pre-extend combined mesh — animation starts here. */
  rest: Float32Array;
  /** Extended + flattened target — animation ends here. */
  target: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  pore: Float32Array;
  rim: Float32Array;
  span: Float32Array;
  /** 0 on primary, tube station along on secondary verts. */
  along: Float32Array;
  primaryCount: number;
  summary: string;
};

/**
 * Build rest→target poses so the viewport can grow tubes into the network
 * instead of swapping a finished mesh on screen.
 */
export function unifyEnclosureWithTubes(
  primary: {
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
    pore: Float32Array;
    rim: Float32Array;
    span: Float32Array;
    vertexCount: number;
  },
  tubes: {
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
    along?: Float32Array;
    home?: Int32Array;
  },
): UnifiedEnclosureMesh {
  const primaryCount = primary.positions.length / 3;
  const tubeCount = tubes.positions.length / 3;
  const tubeAlong = tubes.along ?? new Float32Array(tubeCount).fill(0.5);

  /** Rest = primary + tubes exactly as pocket-posed (midspan frozen in the morph). */
  const rest = new Float32Array(primary.positions.length + tubes.positions.length);
  rest.set(primary.positions, 0);
  rest.set(tubes.positions, primary.positions.length);

  const tubePos = new Float32Array(tubes.positions);
  /**
   * Keep the tube body where it is. Branch only the ends out to the network
   * so tips meet the web, then morph the join into one skin.
   */
  branchTubeEndsToNetwork(tubePos, tubeAlong, tubes.home ?? null, primary.positions, primary.span);

  const target = new Float32Array(rest.length);
  target.set(primary.positions, 0);
  target.set(tubePos, primary.positions.length);

  const indices = new Uint32Array(primary.indices.length + tubes.indices.length);
  indices.set(primary.indices, 0);
  for (let i = 0; i < tubes.indices.length; i += 1) {
    indices[primary.indices.length + i] = tubes.indices[i] + primaryCount;
  }

  /**
   * Tip fuse only — full-mesh Laplacian on primary+tubes allocated neighbor
   * tables big enough to OOM-crash the tab mid-generation.
   */
  fuseTubesIntoNetwork(target, tubeAlong, primaryCount, tubeCount, tubes.home ?? null, primary.span);
  const normals = new Float32Array(target.length);
  writeShellNormals(target, indices, normals);

  const pore = new Float32Array(primaryCount + tubeCount);
  const rim = new Float32Array(primaryCount + tubeCount);
  const span = new Float32Array(primaryCount + tubeCount);
  const along = new Float32Array(primaryCount + tubeCount);
  pore.set(primary.pore);
  rim.set(primary.rim);
  span.set(primary.span);
  /** Tubes stay solid; primary keeps open pockets so the network structure reads. */
  for (let i = primaryCount; i < primaryCount + tubeCount; i += 1) {
    pore[i] = 0;
    rim[i] = 0;
    span[i] = 0.85;
    along[i] = tubeAlong[i - primaryCount] ?? 0.5;
  }

  return {
    rest,
    target,
    normals,
    indices,
    pore,
    rim,
    span,
    along,
    primaryCount,
    summary: "One connected enclosure mesh — openings and pockets stay.",
  };
}

/** Positive Laplacian only — flattens bumps, never inflates them. */
function flattenMesh(
  positions: Float32Array,
  indices: Uint32Array,
  passes: number,
  strength: number,
) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const at = vertex * 3;
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end === start) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      for (let index = start; index < end; index += 1) {
        const nAt = neighbors[index] * 3;
        x += positions[nAt];
        y += positions[nAt + 1];
        z += positions[nAt + 2];
      }
      const w = end - start;
      next[at] = positions[at] + (x / w - positions[at]) * strength;
      next[at + 1] = positions[at + 1] + (y / w - positions[at + 1]) * strength;
      next[at + 2] = positions[at + 2] + (z / w - positions[at + 2]) * strength;
    }
    positions.set(next);
  }
}

/**
 * Heavy flatten on the offset cluster skin (low span). Void-network spans stay
 * mostly as-is so pockets do not collapse into a sheet.
 */
function flattenClusterSkin(
  positions: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
  passes: number,
  strength: number,
) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const at = vertex * 3;
      const across = span[vertex] ?? 1;
      /** Full strength on cluster coat; taper through the transition; light on spans. */
      const local =
        across <= 0.38 ? strength
          : across >= 0.72 ? strength * 0.12
            : strength * (1 - (across - 0.38) / 0.34);
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end === start || local < 0.02) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      let weight = 0;
      for (let index = start; index < end; index += 1) {
        const other = neighbors[index];
        const otherSpan = span[other] ?? 1;
        /** Prefer neighbors on the same cluster coat so ridges do not pull from void spans. */
        const w = otherSpan < 0.62 ? 1.55 : 0.28;
        const nAt = other * 3;
        x += positions[nAt] * w;
        y += positions[nAt + 1] * w;
        z += positions[nAt + 2] * w;
        weight += w;
      }
      x /= weight;
      y /= weight;
      z /= weight;
      next[at] = positions[at] + (x - positions[at]) * local;
      next[at + 1] = positions[at + 1] + (y - positions[at + 1]) * local;
      next[at + 2] = positions[at + 2] + (z - positions[at + 2]) * local;
    }
    positions.set(next);
  }
}

/**
 * Keep each tube body where it already sits. Only the ends branch out to the
 * nearest network landing (void-span preferred), preserving tip-ring radius.
 */
function branchTubeEndsToNetwork(
  positions: Float32Array,
  along: Float32Array,
  home: Int32Array | null,
  primary: Float32Array,
  span: Float32Array | null,
) {
  if (primary.length < 3) return;
  const count = positions.length / 3;
  for (const [start, end] of tubeRanges(along, count)) {
    branchOneTubeEnds(positions, along, home, primary, span, start, end);
  }
}

function branchOneTubeEnds(
  positions: Float32Array,
  along: Float32Array,
  home: Int32Array | null,
  primary: Float32Array,
  span: Float32Array | null,
  start: number,
  end: number,
) {
  const stations = new Map<number, number[]>();
  for (let v = start; v < end; v += 1) {
    const key = Math.round((along[v] ?? 0.5) * 48);
    const list = stations.get(key);
    if (list) list.push(v);
    else stations.set(key, [v]);
  }
  if (stations.size < 3) return;
  const keys = [...stations.keys()].sort((a, b) => a - b);
  const lowKey = keys[0];
  const highKey = keys[keys.length - 1];
  const landings: { x: number; y: number; z: number }[] = [];

  const landEnd = (tipKey: number, lowEnd: boolean) => {
    const tipIds = stations.get(tipKey);
    if (!tipIds || tipIds.length < 3) return;
    const tipC = stationCentroidLocal(positions, tipIds);
    let homeId = -1;
    for (const v of tipIds) {
      const id = home?.[v] ?? -1;
      if (id >= 0 && id * 3 + 2 < primary.length) {
        homeId = id;
        break;
      }
    }
    const nearId = nearestNetworkPrimary(primary, span, tipC[0], tipC[1], tipC[2], 52);
    if (nearId >= 0) {
      const hx = homeId >= 0 ? primary[homeId * 3] : tipC[0];
      const hy = homeId >= 0 ? primary[homeId * 3 + 1] : tipC[1];
      const hz = homeId >= 0 ? primary[homeId * 3 + 2] : tipC[2];
      const homeGap = Math.hypot(hx - tipC[0], hy - tipC[1], hz - tipC[2]);
      const nearGap = Math.hypot(
        primary[nearId * 3] - tipC[0],
        primary[nearId * 3 + 1] - tipC[1],
        primary[nearId * 3 + 2] - tipC[2],
      );
      const homeSpan = homeId >= 0 && span ? (span[homeId] ?? 0) : 0;
      const nearSpan = span ? (span[nearId] ?? 0) : 1;
      if (
        homeId < 0
        || nearGap + 1.4 < homeGap
        || (nearSpan >= 0.55 && homeSpan < 0.45 && nearGap < homeGap + 8)
      ) {
        homeId = nearId;
      }
    }
    if (!lowEnd && landings.length && homeId >= 0) {
      const other = farthestNetworkPrimary(
        primary,
        span,
        landings[0].x,
        landings[0].y,
        landings[0].z,
        tipC[0],
        tipC[1],
        tipC[2],
        56,
      );
      if (other >= 0) homeId = other;
    }
    if (homeId < 0) {
      homeId = nearestPrimary(primary, tipC[0], tipC[1], tipC[2]);
    }
    if (homeId < 0) return;
    const tx = primary[homeId * 3];
    const ty = primary[homeId * 3 + 1];
    const tz = primary[homeId * 3 + 2];
    landings.push({ x: tx, y: ty, z: tz });
    const gap = Math.hypot(tx - tipC[0], ty - tipC[1], tz - tipC[2]);
    if (gap < 1e-5 || gap > 64) return;

    /**
     * Branch only from mid → tip. Midspan stations stay put; tip ring translates
     * rigidly onto the landing so radius is unchanged.
     */
    for (const key of keys) {
      const ids = stations.get(key)!;
      const t = (along[ids[0]] ?? 0.5);
      const onLow = lowEnd && t < 0.5;
      const onHigh = !lowEnd && t > 0.5;
      if (!onLow && !onHigh) continue;
      /** Frozen mid band — do not move the tube body. */
      if (t > 0.32 && t < 0.68) continue;
      const reach = lowEnd
        ? Math.min(1, Math.max(0, (0.32 - t) / 0.32))
        : Math.min(1, Math.max(0, (t - 0.68) / 0.32));
      if (reach < 0.02) continue;
      const c = stationCentroidLocal(positions, ids);
      const wantX = tipC[0] + (tx - tipC[0]) * reach;
      const wantY = tipC[1] + (ty - tipC[1]) * reach;
      const wantZ = tipC[2] + (tz - tipC[2]) * reach;
      /** Tip locks fully onto the network; taper stations lerp toward that branch. */
      const pull = reach >= 0.92 ? 1 : 0.55 + 0.45 * reach * reach;
      const dx = (wantX - c[0]) * pull;
      const dy = (wantY - c[1]) * pull;
      const dz = (wantZ - c[2]) * pull;
      for (const v of ids) {
        positions[v * 3] += dx;
        positions[v * 3 + 1] += dy;
        positions[v * 3 + 2] += dz;
      }
    }

    /** Nudge tip ring centroid exactly onto the landing (keep offsets). */
    const seated = stationCentroidLocal(positions, tipIds);
    const fixX = tx - seated[0];
    const fixY = ty - seated[1];
    const fixZ = tz - seated[2];
    if (Math.hypot(fixX, fixY, fixZ) > 1e-5) {
      for (const v of tipIds) {
        positions[v * 3] += fixX;
        positions[v * 3 + 1] += fixY;
        positions[v * 3 + 2] += fixZ;
      }
    }
  };

  landEnd(lowKey, true);
  landEnd(highKey, false);
}

function stationCentroidLocal(positions: Float32Array, ids: readonly number[]) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const i of ids) {
    x += positions[i * 3];
    y += positions[i * 3 + 1];
    z += positions[i * 3 + 2];
  }
  const n = ids.length || 1;
  return [x / n, y / n, z / n] as [number, number, number];
}

/**
 * Stretch every tube so its stations run the full chord between tip landings.
 * Preserves ring radius (offsets from station centroid).
 */
function spanTubesEndToEnd(
  positions: Float32Array,
  along: Float32Array,
  primaryCount: number,
  tubeCount: number,
) {
  for (const [start, end] of tubeRanges(along, tubeCount)) {
    const stations = new Map<number, number[]>();
    for (let i = start; i < end; i += 1) {
      const key = Math.round((along[i] ?? 0.5) * 64);
      const list = stations.get(key);
      if (list) list.push(i);
      else stations.set(key, [i]);
    }
    if (stations.size < 3) continue;
    const keys = [...stations.keys()].sort((a, b) => a - b);
    const lowKey = keys[0];
    const highKey = keys[keys.length - 1];
    const lowC = stationCentroid(positions, stations.get(lowKey)!, primaryCount);
    const highC = stationCentroid(positions, stations.get(highKey)!, primaryCount);
    const spanLen = Math.hypot(highC[0] - lowC[0], highC[1] - lowC[1], highC[2] - lowC[2]);
    if (spanLen < 0.4) continue;
    for (const key of keys) {
      const ids = stations.get(key)!;
      const t = (key - lowKey) / Math.max(1, highKey - lowKey);
      const c = stationCentroid(positions, ids, primaryCount);
      const wantX = lowC[0] + (highC[0] - lowC[0]) * t;
      const wantY = lowC[1] + (highC[1] - lowC[1]) * t;
      const wantZ = lowC[2] + (highC[2] - lowC[2]) * t;
      const dx = wantX - c[0];
      const dy = wantY - c[1];
      const dz = wantZ - c[2];
      /** Tips lock hard; midspan follows the full end-to-end chord. */
      const pull = key === lowKey || key === highKey ? 1 : 0.94;
      for (const i of ids) {
        const at = (primaryCount + i) * 3;
        positions[at] += dx * pull;
        positions[at + 1] += dy * pull;
        positions[at + 2] += dz * pull;
      }
    }
  }
}

function stationCentroid(positions: Float32Array, ids: readonly number[], primaryCount: number) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const i of ids) {
    const at = (primaryCount + i) * 3;
    x += positions[at];
    y += positions[at + 1];
    z += positions[at + 2];
  }
  const n = ids.length || 1;
  return [x / n, y / n, z / n] as [number, number, number];
}

/**
 * Fair primary + tube tips; leave mid-tube almost alone so rods stay straight.
 */
function flattenJoinedEnclosure(
  positions: Float32Array,
  indices: Uint32Array,
  tubeAlong: Float32Array,
  primaryCount: number,
  passes: number,
  strength: number,
) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const at = vertex * 3;
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end === start) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let local = strength;
      if (vertex >= primaryCount) {
        const t = tubeAlong[vertex - primaryCount] ?? 0.5;
        const tip = t <= 0.22 ? (0.22 - t) / 0.22 : t >= 0.78 ? (t - 0.78) / 0.22 : 0;
        /** Morph tips into the network; leave the tube body almost untouched. */
        local = tip > 0 ? strength * (0.75 + 0.4 * tip) : strength * 0.06;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      for (let index = start; index < end; index += 1) {
        const nAt = neighbors[index] * 3;
        x += positions[nAt];
        y += positions[nAt + 1];
        z += positions[nAt + 2];
      }
      const w = end - start;
      x /= w;
      y /= w;
      z /= w;
      next[at] = positions[at] + (x - positions[at]) * local;
      next[at + 1] = positions[at + 1] + (y - positions[at + 1]) * local;
      next[at + 2] = positions[at + 2] + (z - positions[at + 2]) * local;
    }
    positions.set(next);
  }
}

/** Split concatenated round-tube verts where along resets 1 → 0. */
function tubeRanges(along: Float32Array, count: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let start = 0;
  for (let v = 1; v < count; v += 1) {
    if ((along[v] ?? 0) + 0.08 < (along[v - 1] ?? 0)) {
      ranges.push([start, v]);
      start = v;
    }
  }
  ranges.push([start, count]);
  return ranges;
}

function extendOneTube(
  positions: Float32Array,
  along: Float32Array,
  home: Int32Array | null,
  primary: Float32Array,
  span: Float32Array | null,
  start: number,
  end: number,
) {
  const tipLow: number[] = [];
  const tipHigh: number[] = [];
  const mid: number[] = [];
  for (let v = start; v < end; v += 1) {
    const t = along[v] ?? 0.5;
    if (t <= 0.12) tipLow.push(v);
    else if (t >= 0.88) tipHigh.push(v);
    else if (t > 0.4 && t < 0.6) mid.push(v);
  }

  let mx = 0;
  let my = 0;
  let mz = 0;
  if (mid.length) {
    for (const v of mid) {
      mx += positions[v * 3];
      my += positions[v * 3 + 1];
      mz += positions[v * 3 + 2];
    }
    mx /= mid.length;
    my /= mid.length;
    mz /= mid.length;
  }

  const landings: { x: number; y: number; z: number }[] = [];

  /** Seat both ends hard onto the network membrane, preferring opposite landings. */
  const applyEnd = (tips: number[], lowEnd: boolean) => {
    if (tips.length < 3) return;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const v of tips) {
      cx += positions[v * 3];
      cy += positions[v * 3 + 1];
      cz += positions[v * 3 + 2];
    }
    cx /= tips.length;
    cy /= tips.length;
    cz /= tips.length;

    if (!mid.length) {
      mx = cx;
      my = cy;
      mz = cz;
    }

    let homeId = -1;
    const sample = tips[Math.floor(tips.length / 2)];
    if (home && (home[sample] ?? -1) >= 0) homeId = home[sample];
    if (homeId < 0 || homeId * 3 + 2 >= primary.length) {
      homeId = nearestPrimary(primary, cx, cy, cz);
    }
    /** Prefer void-span network skin over cluster coat for the landing. */
    const nearId = nearestNetworkPrimary(primary, span, cx, cy, cz, 40);
    if (nearId >= 0) {
      const hx = homeId >= 0 ? primary[homeId * 3] : cx;
      const hy = homeId >= 0 ? primary[homeId * 3 + 1] : cy;
      const hz = homeId >= 0 ? primary[homeId * 3 + 2] : cz;
      const homeGap = Math.hypot(hx - cx, hy - cy, hz - cz);
      const nearGap = Math.hypot(
        primary[nearId * 3] - cx,
        primary[nearId * 3 + 1] - cy,
        primary[nearId * 3 + 2] - cz,
      );
      const homeSpan = homeId >= 0 && span ? (span[homeId] ?? 0) : 0;
      const nearSpan = span ? (span[nearId] ?? 0) : 1;
      if (homeId < 0 || nearGap + 1.2 < homeGap || (nearSpan >= 0.55 && homeSpan < 0.45 && nearGap < homeGap + 6)) {
        homeId = nearId;
      }
    }
    /** Second end: push landing away from the first tip so the tube spans the pocket. */
    if (!lowEnd && landings.length && homeId >= 0) {
      const other = farthestNetworkPrimary(
        primary,
        span,
        landings[0].x,
        landings[0].y,
        landings[0].z,
        cx,
        cy,
        cz,
        48,
      );
      if (other >= 0) homeId = other;
    }
    if (homeId < 0) return;
    const tx = primary[homeId * 3];
    const ty = primary[homeId * 3 + 1];
    const tz = primary[homeId * 3 + 2];
    landings.push({ x: tx, y: ty, z: tz });

    const gap = Math.hypot(tx - cx, ty - cy, tz - cz);
    if (gap > 56) return;

    /** Pull tip rings onto the landing; ramp most of that half toward the join. */
    for (let v = start; v < end; v += 1) {
      const t = along[v] ?? 0.5;
      const onLow = lowEnd && t < 0.72;
      const onHigh = !lowEnd && t > 0.28;
      if (!onLow && !onHigh) continue;
      const w = onLow ? (0.72 - t) / 0.72 : (t - 0.28) / 0.72;
      const tip = w >= 0.72;
      const weight = tip ? 1 : w * w * (0.82 + 0.18 * w);
      if (tip) {
        positions[v * 3] = tx;
        positions[v * 3 + 1] = ty;
        positions[v * 3 + 2] = tz;
      } else {
        positions[v * 3] += (tx - positions[v * 3]) * weight;
        positions[v * 3 + 1] += (ty - positions[v * 3 + 1]) * weight;
        positions[v * 3 + 2] += (tz - positions[v * 3 + 2]) * weight;
      }
    }
  };

  applyEnd(tipLow, true);
  applyEnd(tipHigh, false);
}

/** Network landing far from an opposite tip, still near this tip's approach. */
function farthestNetworkPrimary(
  primary: Float32Array,
  span: Float32Array | null,
  ox: number,
  oy: number,
  oz: number,
  cx: number,
  cy: number,
  cz: number,
  maxDist: number,
) {
  const count = primary.length / 3;
  const maxSq = maxDist * maxDist;
  let best = -1;
  let bestScore = -Infinity;
  const step = Math.max(1, Math.floor(count / 6000));
  for (let id = 0; id < count; id += step) {
    const across = span ? (span[id] ?? 0.5) : 0.7;
    if (across < 0.45) continue;
    const px = primary[id * 3];
    const py = primary[id * 3 + 1];
    const pz = primary[id * 3 + 2];
    const near = (px - cx) * (px - cx) + (py - cy) * (py - cy) + (pz - cz) * (pz - cz);
    if (near > maxSq) continue;
    const far = Math.hypot(px - ox, py - oy, pz - oz);
    const score = far * (0.55 + across) - Math.sqrt(near) * 0.35;
    if (score > bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

/**
 * Pull tube skin onto the primary membrane near the tips so the join reads continuous.
 */
function fuseTubesIntoNetwork(
  positions: Float32Array,
  along: Float32Array,
  primaryCount: number,
  tubeCount: number,
  home: Int32Array | null,
  span: Float32Array | null = null,
) {
  const lookup = primaryLookup(positions, primaryCount);
  const primaryPull = new Float32Array(primaryCount * 3);
  const primaryWeight = new Float32Array(primaryCount);

  for (let i = 0; i < tubeCount; i += 1) {
    const t = along[i] ?? 0.5;
    const tip = t <= 0.5 ? (0.5 - t) / 0.5 : t >= 0.5 ? (t - 0.5) / 0.5 : 0;
    const tipStrength = t <= 0.22 || t >= 0.78 ? tip : tip * 0.35;
    const v = primaryCount + i;
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];

    /** Prefer the pocket home; only fall back to a nearby primary within a short radius. */
    let seat = -1;
    if (home && (home[i] ?? -1) >= 0 && home[i] < primaryCount) seat = home[i];
    let id = seat;
    if (id < 0) {
      const hit = nearestInLookup(lookup, positions, x, y, z, tipStrength > 0.2 ? 6 : 2.4, 1);
      if (hit.id < 0) continue;
      id = hit.id;
    } else if (tipStrength > 0.55) {
      const hit = nearestInLookup(lookup, positions, x, y, z, 4, 1);
      if (hit.id >= 0) {
        const sx = positions[seat * 3];
        const sy = positions[seat * 3 + 1];
        const sz = positions[seat * 3 + 2];
        const homeGap = Math.hypot(sx - x, sy - y, sz - z);
        if (Math.sqrt(hit.distSq) + 0.6 < homeGap) id = hit.id;
      }
    }
    const px = positions[id * 3];
    const py = positions[id * 3 + 1];
    const pz = positions[id * 3 + 2];
    const dist = Math.hypot(px - x, py - y, pz - z);
    if (dist < 1e-5) continue;

    /** Soft tip settle into the network skin — ring stays open, mid-tube stays put. */
    const midKiss = tipStrength <= 0.05 && dist < 3.2 ? (1 - dist / 3.2) * 0.22 : 0;
    const tipLock = t <= 0.14 || t >= 0.86 ? 0.94 : tipStrength * tipStrength * 0.88;
    const blend = Math.min(0.94, tipLock + midKiss);
    if (blend < 0.02) continue;

    positions[v * 3] = x + (px - x) * blend;
    positions[v * 3 + 1] = y + (py - y) * blend;
    positions[v * 3 + 2] = z + (pz - z) * blend;

    if (tipStrength > 0.18) {
      const answer = tipStrength * 0.58;
      primaryPull[id * 3] += (positions[v * 3] - px) * answer;
      primaryPull[id * 3 + 1] += (positions[v * 3 + 1] - py) * answer;
      primaryPull[id * 3 + 2] += (positions[v * 3 + 2] - pz) * answer;
      primaryWeight[id] += answer;
    }
  }

  for (let id = 0; id < primaryCount; id += 1) {
    const w = primaryWeight[id];
    if (w < 1e-5) continue;
    positions[id * 3] += primaryPull[id * 3] / w;
    positions[id * 3 + 1] += primaryPull[id * 3 + 1] / w;
    positions[id * 3 + 2] += primaryPull[id * 3 + 2] / w;
  }
}

/**
 * Point tip-ring faces at primary verts so Laplacian fairing crosses the junction
 * like one closed polysurface instead of two coincident shells.
 */
function remapTipRingsOntoPrimary(
  positions: Float32Array,
  indices: Uint32Array,
  along: Float32Array,
  primaryCount: number,
  tubeCount: number,
  span: Float32Array | null = null,
) {
  const lookup = primaryLookup(positions, primaryCount);
  const remap = new Int32Array(tubeCount);
  remap.fill(-1);
  for (let i = 0; i < tubeCount; i += 1) {
    const t = along[i] ?? 0.5;
    if (t > 0.18 && t < 0.82) continue;
    const v = primaryCount + i;
    let hit = nearestInLookup(
      lookup,
      positions,
      positions[v * 3],
      positions[v * 3 + 1],
      positions[v * 3 + 2],
      18,
      3,
    );
    if (hit.id < 0) {
      const dense = nearestNetworkPrimary(
        positions,
        span,
        positions[v * 3],
        positions[v * 3 + 1],
        positions[v * 3 + 2],
        36,
        primaryCount,
      );
      if (dense >= 0) hit = { id: dense, distSq: 0 };
    }
    if (hit.id < 0) continue;
    let id = hit.id;
    if (span && (span[id] ?? 0) < 0.42) {
      const denser = nearestNetworkPrimary(
        positions,
        span,
        positions[v * 3],
        positions[v * 3 + 1],
        positions[v * 3 + 2],
        18,
        primaryCount,
      );
      if (denser >= 0) id = denser;
    }
    positions[v * 3] = positions[id * 3];
    positions[v * 3 + 1] = positions[id * 3 + 1];
    positions[v * 3 + 2] = positions[id * 3 + 2];
    remap[i] = id;
  }
  const kept: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    let a = indices[i];
    let b = indices[i + 1];
    let c = indices[i + 2];
    if (a >= primaryCount && remap[a - primaryCount] >= 0) a = remap[a - primaryCount];
    if (b >= primaryCount && remap[b - primaryCount] >= 0) b = remap[b - primaryCount];
    if (c >= primaryCount && remap[c - primaryCount] >= 0) c = remap[c - primaryCount];
    if (a === b || b === c || c === a) continue;
    kept.push(a, b, c);
  }
  return Uint32Array.from(kept);
}

type PrimaryLookup = {
  cell: number;
  buckets: Map<string, number[]>;
};

function primaryLookup(positions: Float32Array, primaryCount: number): PrimaryLookup {
  const cell = 3.2;
  const buckets = new Map<string, number[]>();
  for (let id = 0; id < primaryCount; id += 1) {
    const key = `${Math.floor(positions[id * 3] / cell)}:${Math.floor(positions[id * 3 + 1] / cell)}:${Math.floor(positions[id * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(id);
    else buckets.set(key, [id]);
  }
  return { cell, buckets };
}

function nearestInLookup(
  lookup: PrimaryLookup,
  positions: Float32Array,
  x: number,
  y: number,
  z: number,
  maxDist: number,
  ring = 1,
) {
  const { cell, buckets } = lookup;
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  const cz = Math.floor(z / cell);
  let best = -1;
  let bestD = maxDist * maxDist;
  const reach = Math.max(1, ring);
  for (let ox = -reach; ox <= reach; ox += 1) {
    for (let oy = -reach; oy <= reach; oy += 1) {
      for (let oz = -reach; oz <= reach; oz += 1) {
        const list = buckets.get(`${cx + ox}:${cy + oy}:${cz + oz}`);
        if (!list) continue;
        for (const id of list) {
          const dx = positions[id * 3] - x;
          const dy = positions[id * 3 + 1] - y;
          const dz = positions[id * 3 + 2] - z;
          const d = dx * dx + dy * dy + dz * dz;
          if (d < bestD) {
            bestD = d;
            best = id;
          }
        }
      }
    }
  }
  return { id: best, distSq: bestD };
}

function nearestPrimary(primary: Float32Array, x: number, y: number, z: number) {
  let best = -1;
  let bestD = Infinity;
  const step = Math.max(1, Math.floor(primary.length / 3 / 2500));
  for (let id = 0; id < primary.length / 3; id += step) {
    const dx = primary[id * 3] - x;
    const dy = primary[id * 3 + 1] - y;
    const dz = primary[id * 3 + 2] - z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestD) {
      bestD = d;
      best = id;
    }
  }
  return best;
}

/**
 * Prefer void-span network verts so tube tips seat on the web, not the cluster coat.
 * `limit` caps how many primary verts are searched when positions is a combined mesh.
 */
function nearestNetworkPrimary(
  primary: Float32Array,
  span: Float32Array | null,
  x: number,
  y: number,
  z: number,
  maxDist: number,
  limit = Infinity,
) {
  const count = Math.min(primary.length / 3, limit);
  const maxSq = maxDist * maxDist;
  let best = -1;
  let bestScore = Infinity;
  const step = Math.max(1, Math.floor(count / 9000));
  for (let id = 0; id < count; id += step) {
    const dx = primary[id * 3] - x;
    const dy = primary[id * 3 + 1] - y;
    const dz = primary[id * 3 + 2] - z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d > maxSq) continue;
    const across = span ? (span[id] ?? 0.5) : 0.7;
    /** Lower score wins — reward network span, punish cluster coat. */
    const score = d / (0.35 + across * across);
    if (score < bestScore) {
      bestScore = score;
      best = id;
    }
  }
  if (best < 0 || step === 1) return best;
  const lo = Math.max(0, best - step * 3);
  const hi = Math.min(count, best + step * 3);
  for (let id = lo; id < hi; id += 1) {
    const dx = primary[id * 3] - x;
    const dy = primary[id * 3 + 1] - y;
    const dz = primary[id * 3 + 2] - z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d > maxSq) continue;
    const across = span ? (span[id] ?? 0.5) : 0.7;
    const score = d / (0.35 + across * across);
    if (score < bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

/** Extra Laplacian that unifies nearby sheet so the organism reads as one membrane. */
function unifyContinuity(positions: Float32Array, indices: Uint32Array, span: Float32Array) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < 8; pass += 1) {
    runUnifyPass(positions, span, count, offset, neighbors, next);
  }
}

async function unifyContinuityChunked(
  positions: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
  yieldFrame: () => Promise<void>,
) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < 8; pass += 1) {
    runUnifyPass(positions, span, count, offset, neighbors, next);
    await yieldFrame();
  }
}

function runUnifyPass(
  positions: Float32Array,
  span: Float32Array,
  count: number,
  offset: Int32Array,
  neighbors: Int32Array,
  next: Float32Array,
) {
  for (let vertex = 0; vertex < count; vertex += 1) {
    const at = vertex * 3;
    const start = offset[vertex];
    const end = offset[vertex + 1];
    if (end === start) {
      next[at] = positions[at];
      next[at + 1] = positions[at + 1];
      next[at + 2] = positions[at + 2];
      continue;
    }
    let x = 0;
    let y = 0;
    let z = 0;
    for (let index = start; index < end; index += 1) {
      const nAt = neighbors[index] * 3;
      x += positions[nAt];
      y += positions[nAt + 1];
      z += positions[nAt + 2];
    }
    const w = end - start;
    x /= w;
    y /= w;
    z /= w;
    const across = span[vertex] ?? 1;
    /** Stronger cohesive skin — removes coarse bumps without Taubin inflate. */
    const blend = across >= 0.55 ? 0.58 : across <= 0.38 ? 0.46 : 0.52;
    next[at] = positions[at] + (x - positions[at]) * blend;
    next[at + 1] = positions[at + 1] + (y - positions[at + 1]) * blend;
    next[at + 2] = positions[at + 2] + (z - positions[at + 2]) * blend;
  }
  positions.set(next);
}

/** Soft round on void-span members — midspan only so the network figure stays. */
function roundNetworkBranches(
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
) {
  const count = positions.length / 3;
  for (let vertex = 0; vertex < count; vertex += 1) {
    const across = span[vertex] ?? 1;
    if (across < 0.55) continue;
    const root = smoothUnit(0.55, 0.8, across);
    const round = root * smoothUnit(0.55, 0.94, across) * (0.28 + across * 0.2);
    const at = vertex * 3;
    positions[at] += normals[at] * round;
    positions[at + 1] += normals[at + 1] * round;
    positions[at + 2] += normals[at + 2] * round;
  }
  fairNetworkSpans(positions, indices, span, 4, 0.34);
}

/**
 * Physically join network roots to the cluster coat into one closed polysurface.
 * Mesh-neighbor weld alone fails when fairing has already offset the web — also
 * project roots onto the nearest coat verts via a spatial lookup.
 */
function weldClusterNetworkJunction(
  positions: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
  passes: number,
  strength: number,
) {
  const state = beginWeld(positions, indices, span);
  for (let pass = 0; pass < passes; pass += 1) {
    runWeldPass(positions, span, strength, state, pass);
  }
}

/** Same weld, yielding every pass so growth / Play stay responsive. */
async function weldClusterNetworkJunctionChunked(
  positions: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
  passes: number,
  strength: number,
  yieldFrame: () => Promise<void>,
) {
  const state = beginWeld(positions, indices, span);
  for (let pass = 0; pass < passes; pass += 1) {
    runWeldPass(positions, span, strength, state, pass);
    await yieldFrame();
  }
}

type WeldState = {
  count: number;
  offset: Int32Array;
  neighbors: Int32Array;
  coatLookup: PrimaryLookup;
  next: Float32Array;
  hasCoat: boolean;
};

function beginWeld(
  positions: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
): WeldState {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const coatIds: number[] = [];
  for (let vertex = 0; vertex < count; vertex += 1) {
    if ((span[vertex] ?? 1) < 0.48) coatIds.push(vertex);
  }
  return {
    count,
    offset,
    neighbors,
    coatLookup: coatSpatialLookup(positions, coatIds),
    next: new Float32Array(positions.length),
    hasCoat: coatIds.length > 0,
  };
}

function runWeldPass(
  positions: Float32Array,
  span: Float32Array,
  strength: number,
  state: WeldState,
  pass: number,
) {
  const { count, offset, neighbors, coatLookup, next, hasCoat } = state;
  /** Spatial seat on alternate passes — neighbor weld carries the rest. */
  const useSpatial = hasCoat && pass % 2 === 0;
  for (let vertex = 0; vertex < count; vertex += 1) {
    const at = vertex * 3;
    const across = span[vertex] ?? 1;
    /** Pure mid-network / deep coat with no junction work — skip. */
    if (across > 0.9 || across < 0.22) {
      next[at] = positions[at];
      next[at + 1] = positions[at + 1];
      next[at + 2] = positions[at + 2];
      continue;
    }
    const start = offset[vertex];
    const end = offset[vertex + 1];
    let clusterX = 0;
    let clusterY = 0;
    let clusterZ = 0;
    let clusterW = 0;
    let networkX = 0;
    let networkY = 0;
    let networkZ = 0;
    let networkW = 0;
    if (end !== start) {
      for (let index = start; index < end; index += 1) {
        const other = neighbors[index];
        const otherSpan = span[other] ?? 1;
        const nAt = other * 3;
        if (otherSpan < 0.52) {
          const w = 1.55 + (0.52 - otherSpan) * 2.2;
          clusterX += positions[nAt] * w;
          clusterY += positions[nAt + 1] * w;
          clusterZ += positions[nAt + 2] * w;
          clusterW += w;
        } else {
          const w = 0.85 + otherSpan * 0.45;
          networkX += positions[nAt] * w;
          networkY += positions[nAt + 1] * w;
          networkZ += positions[nAt + 2] * w;
          networkW += w;
        }
      }
    }
    let seatX = 0;
    let seatY = 0;
    let seatZ = 0;
    let seatW = 0;
    /** Spatial only for transition roots that lack a coat neighbor. */
    if (useSpatial && across >= 0.32 && across <= 0.78 && (clusterW < 0.1 || across >= 0.55)) {
      const hit = nearestInLookup(
        coatLookup,
        positions,
        positions[at],
        positions[at + 1],
        positions[at + 2],
        across <= 0.58 ? 12 : 8,
        1,
      );
      if (hit.id >= 0) {
        const cAt = hit.id * 3;
        seatX = positions[cAt];
        seatY = positions[cAt + 1];
        seatZ = positions[cAt + 2];
        seatW = across <= 0.55 ? 1.35 : 1.05;
      }
    }
    let blend = 0;
    let tx = positions[at];
    let ty = positions[at + 1];
    let tz = positions[at + 2];
    if ((clusterW > 0 || seatW > 0) && across >= 0.28 && across <= 0.86) {
      const root = across <= 0.55 ? 1 : across <= 0.72 ? 0.88 : 0.62 * (1 - (across - 0.72) / 0.14);
      blend = strength * root;
      let wx = 0;
      let wy = 0;
      let wz = 0;
      let ww = 0;
      if (clusterW > 0) {
        wx += clusterX;
        wy += clusterY;
        wz += clusterZ;
        ww += clusterW;
      }
      if (seatW > 0) {
        const sw = seatW * (clusterW > 0 ? 1.65 : 2.4);
        wx += seatX * sw;
        wy += seatY * sw;
        wz += seatZ * sw;
        ww += sw;
      }
      tx = wx / ww;
      ty = wy / ww;
      tz = wz / ww;
    } else if (clusterW > 0 && across > 0.86) {
      blend = strength * 0.32;
      tx = clusterX / clusterW;
      ty = clusterY / clusterW;
      tz = clusterZ / clusterW;
    } else if (networkW > 0 && across < 0.5) {
      blend = strength * 0.45;
      tx = networkX / networkW;
      ty = networkY / networkW;
      tz = networkZ / networkW;
    }
    if (blend < 0.02) {
      next[at] = positions[at];
      next[at + 1] = positions[at + 1];
      next[at + 2] = positions[at + 2];
      continue;
    }
    next[at] = positions[at] + (tx - positions[at]) * blend;
    next[at + 1] = positions[at + 1] + (ty - positions[at + 1]) * blend;
    next[at + 2] = positions[at + 2] + (tz - positions[at + 2]) * blend;
  }
  positions.set(next);
}

/** Spatial hash of cluster-coat verts for junction seating. */
function coatSpatialLookup(positions: Float32Array, coatIds: readonly number[]): PrimaryLookup {
  const cell = 2.8;
  const buckets = new Map<string, number[]>();
  for (const id of coatIds) {
    const key = `${Math.floor(positions[id * 3] / cell)}:${Math.floor(positions[id * 3 + 1] / cell)}:${Math.floor(positions[id * 3 + 2] / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(id);
    else buckets.set(key, [id]);
  }
  return { cell, buckets };
}

/**
 * Fair the void-span network hard — same topology, smoother connected branches.
 * Near the cluster coat, keep a real pull toward coat neighbors so roots stay welded.
 */
function fairNetworkSpans(
  positions: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
  passes: number,
  strength: number,
) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < passes; pass += 1) {
    runFairPass(positions, span, strength, count, offset, neighbors, next);
  }
}

async function fairNetworkSpansChunked(
  positions: Float32Array,
  indices: Uint32Array,
  span: Float32Array,
  passes: number,
  strength: number,
  yieldFrame: () => Promise<void>,
) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < passes; pass += 1) {
    runFairPass(positions, span, strength, count, offset, neighbors, next);
    await yieldFrame();
  }
}

function runFairPass(
  positions: Float32Array,
  span: Float32Array,
  strength: number,
  count: number,
  offset: Int32Array,
  neighbors: Int32Array,
  next: Float32Array,
) {
  for (let vertex = 0; vertex < count; vertex += 1) {
    const at = vertex * 3;
    const across = span[vertex] ?? 1;
    const local =
      across >= 0.5 ? strength
        : across <= 0.32 ? strength * 0.22
          : strength * (0.22 + 0.78 * ((across - 0.32) / 0.18));
    const start = offset[vertex];
    const end = offset[vertex + 1];
    if (end === start || local < 0.02) {
      next[at] = positions[at];
      next[at + 1] = positions[at + 1];
      next[at + 2] = positions[at + 2];
      continue;
    }
    let x = 0;
    let y = 0;
    let z = 0;
    let weight = 0;
    for (let index = start; index < end; index += 1) {
      const other = neighbors[index];
      const otherSpan = span[other] ?? 1;
      /** Mid-span prefers network; roots stay welded hard to the cluster coat. */
      const w = otherSpan >= 0.5
        ? (across >= 0.74 ? 1.85 : across >= 0.58 ? 1.15 : 0.55)
        : (across <= 0.72 ? 2.15 : 0.35);
      const nAt = other * 3;
      x += positions[nAt] * w;
      y += positions[nAt + 1] * w;
      z += positions[nAt + 2] * w;
      weight += w;
    }
    x /= weight;
    y /= weight;
    z /= weight;
    next[at] = positions[at] + (x - positions[at]) * local;
    next[at + 1] = positions[at + 1] + (y - positions[at + 1]) * local;
    next[at + 2] = positions[at + 2] + (z - positions[at + 2]) * local;
  }
  positions.set(next);
}

/** Light settle on cluster sheet only — network spans stay put. */
function settleDisplayedVeil(positions: Float32Array, normals: Float32Array, span: Float32Array) {
  const count = positions.length / 3;
  for (let vertex = 0; vertex < count; vertex += 1) {
    const across = span[vertex] ?? 1;
    if (across >= 0.5) continue;
    const settle = ((0.5 - across) / 0.5) * 0.16;
    const at = vertex * 3;
    positions[at] -= normals[at] * settle;
    positions[at + 1] -= normals[at + 1] * settle;
    positions[at + 2] -= normals[at + 2] * settle;
  }
}

function shellNeighborTable(indices: Uint32Array, count: number) {
  const degree = new Int32Array(count);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offset = new Int32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[count]);
  const cursor = offset.slice();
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
  return { offset, neighbors };
}

function calmDisplayedShell(positions: Float32Array, indices: Uint32Array, span: Float32Array) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const origin = positions.slice();
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < 6; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const at = vertex * 3;
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end === start) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      for (let index = start; index < end; index += 1) {
        const neighbor = neighbors[index] * 3;
        x += positions[neighbor];
        y += positions[neighbor + 1];
        z += positions[neighbor + 2];
      }
      const weight = end - start;
      x /= weight;
      y /= weight;
      z /= weight;
      let dx = (x - positions[at]) * 0.82;
      let dy = (y - positions[at + 1]) * 0.82;
      let dz = (z - positions[at + 2]) * 0.82;
      const step = Math.hypot(dx, dy, dz);
      if (step > 0.62) {
        const scale = 0.62 / step;
        dx *= scale;
        dy *= scale;
        dz *= scale;
      }
      const spanAt = span[vertex] ?? 1;
      /** Network may move farther so branches fair into each other. */
      const limit = spanAt <= 0.45 ? 2.1 : spanAt >= 0.72 ? 1.55 : 2.1 + (1.55 - 2.1) * ((spanAt - 0.45) / 0.27);
      const movedX = positions[at] + dx - origin[at];
      const movedY = positions[at + 1] + dy - origin[at + 1];
      const movedZ = positions[at + 2] + dz - origin[at + 2];
      const drift = Math.hypot(movedX, movedY, movedZ);
      if (drift > limit) {
        const scale = limit / drift;
        dx = origin[at] + movedX * scale - positions[at];
        dy = origin[at + 1] + movedY * scale - positions[at + 1];
        dz = origin[at + 2] + movedZ * scale - positions[at + 2];
      }
      next[at] = positions[at] + dx;
      next[at + 1] = positions[at + 1] + dy;
      next[at + 2] = positions[at + 2] + dz;
    }
    positions.set(next);
  }
}

function evenClusterEnclosure(positions: Float32Array, indices: Uint32Array, span: Float32Array) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const normals = new Float32Array(positions.length);
  const origin = positions.slice();
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < 7; pass += 1) {
    if (pass % 2 === 0) writeShellNormals(positions, indices, normals);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const at = vertex * 3;
      const across = span[vertex] ?? 1;
      if (across >= 0.62) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end === start) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      let weight = 0;
      for (let index = start; index < end; index += 1) {
        const other = neighbors[index];
        const otherSpan = span[other] ?? 1;
        const w = otherSpan < 0.62 ? 1.4 : 0.32;
        const nAt = other * 3;
        x += positions[nAt] * w;
        y += positions[nAt + 1] * w;
        z += positions[nAt + 2] * w;
        weight += w;
      }
      x /= weight;
      y /= weight;
      z /= weight;
      const nx = normals[at];
      const ny = normals[at + 1];
      const nz = normals[at + 2];
      const dx = x - positions[at];
      const dy = y - positions[at + 1];
      const dz = z - positions[at + 2];
      const along = dx * nx + dy * ny + dz * nz;
      /** Prefer tangential fill — flattens bumps without puffing the offset skin. */
      const fill = along > 0 ? along * 0.55 : along * 0.28;
      const blend = across < 0.35 ? 1 : 1 - (across - 0.35) / 0.27;
      let mx = (dx - nx * along) * 0.92 * blend + nx * fill * blend;
      let my = (dy - ny * along) * 0.92 * blend + ny * fill * blend;
      let mz = (dz - nz * along) * 0.92 * blend + nz * fill * blend;
      const step = Math.hypot(mx, my, mz);
      const maxStep = 0.72;
      if (step > maxStep) {
        const scale = maxStep / step;
        mx *= scale;
        my *= scale;
        mz *= scale;
      }
      const tentativeX = positions[at] + mx;
      const tentativeY = positions[at + 1] + my;
      const tentativeZ = positions[at + 2] + mz;
      const drift = Math.hypot(tentativeX - origin[at], tentativeY - origin[at + 1], tentativeZ - origin[at + 2]);
      const limit = across <= 0.4 ? 3.6 : 2.35;
      if (drift > limit) {
        const scale = limit / drift;
        next[at] = origin[at] + (tentativeX - origin[at]) * scale;
        next[at + 1] = origin[at + 1] + (tentativeY - origin[at + 1]) * scale;
        next[at + 2] = origin[at + 2] + (tentativeZ - origin[at + 2]) * scale;
      } else {
        next[at] = tentativeX;
        next[at + 1] = tentativeY;
        next[at + 2] = tentativeZ;
      }
    }
    positions.set(next);
  }
}

export function writeShellNormals(positions: Float32Array, indices: Uint32Array, normals: Float32Array) {
  normals.fill(0);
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
  for (let index = 0; index < normals.length; index += 3) {
    const length = Math.hypot(normals[index], normals[index + 1], normals[index + 2]) || 1;
    normals[index] /= length;
    normals[index + 1] /= length;
    normals[index + 2] /= length;
  }
}
