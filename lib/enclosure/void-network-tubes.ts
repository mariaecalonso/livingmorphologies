import type { NetworkBranch } from "@/lib/skill5/pockets";
import { buildRoundTubeMesh } from "./tube-mesh";

/**
 * Enclosure display only: rebuild the first void network as solid round tubes.
 * Paths and corridor widths stay the same; the flat ribbon cross-section becomes
 * a filled circular rod. Does not rewrite the Cluster Integration void cache or shaders.
 */

type VoidMesh = { positions: Float32Array; indices: Uint32Array };

const SAMPLE_FT = 3.4;
const SEARCH_FT = 14;
const MIN_RADIUS = 2.0;
const MAX_RADIUS = 10.5;
const NODE_FT = 1.25;

export function buildSolidVoidNetworkTubes(voidMesh: VoidMesh, branches: readonly NetworkBranch[]) {
  if (!voidMesh.positions.length || branches.length === 0) return null;
  const grid = indexVoid(voidMesh.positions);
  const chains = chainBranches(branches);
  const tubes: { points: number[]; radius: number }[] = [];
  for (const chain of chains) {
    const built = tubeForChain(chain, grid, voidMesh.positions);
    if (built) tubes.push(built);
  }
  if (tubes.length === 0) return null;
  const mesh = buildRoundTubeMesh(tubes);
  if (!mesh) return null;
  return {
    positions: mesh.positions,
    indices: mesh.indices,
    normals: mesh.normals,
  };
}

/** Join colinear-ish branch segments into long polylines so end caps do not litter every stub. */
function chainBranches(branches: readonly NetworkBranch[]) {
  type Edge = { a: string; b: string; ax: number; az: number; bx: number; bz: number; conductivity: number };
  const keyOf = (x: number, z: number) => `${Math.round(x / NODE_FT)}:${Math.round(z / NODE_FT)}`;
  const edges: Edge[] = [];
  const atNode = new Map<string, number[]>();
  for (const branch of branches) {
    const length = Math.hypot(branch.x1 - branch.x0, branch.z1 - branch.z0);
    if (length < 2.5) continue;
    const a = keyOf(branch.x0, branch.z0);
    const b = keyOf(branch.x1, branch.z1);
    if (a === b) continue;
    const id = edges.length;
    edges.push({
      a,
      b,
      ax: branch.x0,
      az: branch.z0,
      bx: branch.x1,
      bz: branch.z1,
      conductivity: branch.conductivity || 1,
    });
    const la = atNode.get(a);
    if (la) la.push(id);
    else atNode.set(a, [id]);
    const lb = atNode.get(b);
    if (lb) lb.push(id);
    else atNode.set(b, [id]);
  }
  const used = new Uint8Array(edges.length);
  const chains: { x: number; z: number; conductivity: number }[][] = [];
  const degree = (node: string) => atNode.get(node)?.length ?? 0;
  const other = (edge: Edge, node: string) => (edge.a === node ? edge.b : edge.a);
  const pointAt = (edge: Edge, node: string) => (edge.a === node ? { x: edge.ax, z: edge.az } : { x: edge.bx, z: edge.bz });
  const pointAway = (edge: Edge, node: string) => (edge.a === node ? { x: edge.bx, z: edge.bz } : { x: edge.ax, z: edge.az });

  const walk = (startEdge: number, fromNode: string) => {
    const chain: { x: number; z: number; conductivity: number }[] = [];
    let edgeId = startEdge;
    let node = fromNode;
    while (edgeId >= 0 && !used[edgeId]) {
      used[edgeId] = 1;
      const edge = edges[edgeId];
      const here = pointAt(edge, node);
      const next = pointAway(edge, node);
      if (chain.length === 0) chain.push({ x: here.x, z: here.z, conductivity: edge.conductivity });
      chain.push({ x: next.x, z: next.z, conductivity: edge.conductivity });
      const nextNode = other(edge, node);
      if (degree(nextNode) !== 2) break;
      const neighbors = atNode.get(nextNode) ?? [];
      const cont = neighbors.find((id) => !used[id]);
      if (cont == null) break;
      edgeId = cont;
      node = nextNode;
    }
    return chain;
  };

  // Prefer starting walks at endpoints / junctions so chains stay long and continuous.
  for (let index = 0; index < edges.length; index += 1) {
    if (used[index]) continue;
    const edge = edges[index];
    const start = degree(edge.a) !== 2 ? edge.a : degree(edge.b) !== 2 ? edge.b : edge.a;
    const chain = walk(index, start);
    if (chain.length >= 2) chains.push(chain);
  }
  return chains;
}

function tubeForChain(chain: { x: number; z: number; conductivity: number }[], grid: VoidGrid, positions: Float32Array) {
  if (chain.length < 2) return null;
  const points: number[] = [];
  const radii: number[] = [];
  let conduct = 0;
  for (let index = 0; index < chain.length - 1; index += 1) {
    const a = chain[index];
    const b = chain[index + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    if (length < 0.4) continue;
    const ux = dx / length;
    const uz = dz / length;
    const px = -uz;
    const pz = ux;
    const steps = Math.max(1, Math.ceil(length / SAMPLE_FT));
    for (let step = index === 0 ? 0 : 1; step <= steps; step += 1) {
      const t = step / steps;
      const x = a.x + dx * t;
      const z = a.z + dz * t;
      const sample = sampleCorridor(grid, positions, x, z, px, pz);
      if (!sample) continue;
      points.push(x, sample.y, z);
      radii.push(sample.radius);
      conduct += b.conductivity;
    }
  }
  if (points.length < 6 || radii.length === 0) return null;
  let sum = 0;
  for (const radius of radii) sum += radius;
  const measured = sum / radii.length;
  const avgConduct = conduct / Math.max(1, radii.length);
  const boost = 0.9 + 0.35 * clamp(avgConduct, 0.4, 1.6);
  const radius = clamp(measured * boost, MIN_RADIUS, MAX_RADIUS);
  return { points, radius };
}

function sampleCorridor(grid: VoidGrid, positions: Float32Array, x: number, z: number, px: number, pz: number) {
  const nearby = gather(grid, x, z);
  if (nearby.length < 4) return null;
  let minY = Infinity;
  let maxY = -Infinity;
  let minSide = Infinity;
  let maxSide = -Infinity;
  let hits = 0;
  for (const index of nearby) {
    const vx = positions[index * 3];
    const vy = positions[index * 3 + 1];
    const vz = positions[index * 3 + 2];
    const planar = Math.hypot(vx - x, vz - z);
    if (planar > SEARCH_FT) continue;
    const side = (vx - x) * px + (vz - z) * pz;
    minY = Math.min(minY, vy);
    maxY = Math.max(maxY, vy);
    minSide = Math.min(minSide, side);
    maxSide = Math.max(maxSide, side);
    hits += 1;
  }
  if (hits < 4 || !Number.isFinite(minY)) return null;
  const width = Math.max(0.5, maxSide - minSide);
  const radius = clamp(width * 0.5, MIN_RADIUS, MAX_RADIUS);
  const y = (minY + maxY) * 0.5;
  return { y, radius };
}

type VoidGrid = { cell: number; buckets: Map<string, number[]> };

function indexVoid(positions: Float32Array): VoidGrid {
  const cell = 6;
  const buckets = new Map<string, number[]>();
  const count = positions.length / 3;
  const stride = Math.max(1, Math.floor(count / 28000));
  for (let index = 0; index < count; index += stride) {
    const x = positions[index * 3];
    const z = positions[index * 3 + 2];
    const key = `${Math.floor(x / cell)}:${Math.floor(z / cell)}`;
    const list = buckets.get(key);
    if (list) list.push(index);
    else buckets.set(key, [index]);
  }
  return { cell, buckets };
}

function gather(grid: VoidGrid, x: number, z: number) {
  const gx = Math.floor(x / grid.cell);
  const gz = Math.floor(z / grid.cell);
  const out: number[] = [];
  for (let ix = -2; ix <= 2; ix += 1) {
    for (let iz = -2; iz <= 2; iz += 1) {
      const list = grid.buckets.get(`${gx + ix}:${gz + iz}`);
      if (!list) continue;
      for (const index of list) out.push(index);
    }
  }
  return out;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}
