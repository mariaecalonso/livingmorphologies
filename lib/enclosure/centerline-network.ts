/**
 * Pruned centerline graph + Tero-style flux for Murray radii.
 * Capsule preview consumes this; Play still uses the display shell.
 */

import {
  assignMurrayRadii,
  type NetworkEdge,
  type NetworkGraph,
  type NetworkNode,
} from "./network-sdf-mesh";
import { sampleClusterId, type CrawlField } from "./crawl-sdf";

export const DEFAULT_PRUNE_L_FT = 12;

export type TubeLine = { radius: number; points: number[]; seed?: number };

export type EmptyClusterGeoReport = {
  id: number;
  label: string;
  /** Geodesic (crawl) distance from nearest centerline point to the cluster, ft. */
  geoDistFromNetworkFt: number | null;
  /** True if any cluster voxel connects to the crawl solid used by the network. */
  crawlReachable: boolean;
};

export type LobbyComponentReport = {
  componentId: number;
  color: string;
  lobbyLabels: string[];
  tubeCount: number;
};

function keyOf(x: number, y: number, z: number, quant = 0.25) {
  const q = 1 / quant;
  return `${Math.round(x * q) / q}:${Math.round(y * q) / q}:${Math.round(z * q) / q}`;
}

function dist3(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  return Math.hypot(ax - bx, ay - by, az - bz);
}

/** Build an undirected graph from tube polylines (quantize endpoints). */
export function graphFromCenterlines(tubes: readonly TubeLine[]): NetworkGraph {
  const nodes: NetworkNode[] = [];
  const edges: NetworkEdge[] = [];
  let nextNode = 0;
  let nextEdge = 0;
  const map = new Map<string, number>();
  const ensure = (x: number, y: number, z: number) => {
    const key = keyOf(x, y, z);
    const hit = map.get(key);
    if (hit != null) return hit;
    const id = nextNode++;
    map.set(key, id);
    nodes.push({ id, x, y, z });
    return id;
  };
  for (const tube of tubes) {
    const pts = tube.points;
    if (pts.length < 6) continue;
    for (let i = 0; i + 5 < pts.length; i += 3) {
      const a = ensure(pts[i], pts[i + 1], pts[i + 2]);
      const b = ensure(pts[i + 3], pts[i + 4], pts[i + 5]);
      if (a === b) continue;
      edges.push({ id: nextEdge++, a, b, flux: 0 });
    }
  }
  return { nodes, edges };
}

function adjacency(graph: NetworkGraph) {
  const adj = new Map<number, { edgeId: number; other: number; length: number }[]>();
  const nodeOf = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const edge of graph.edges) {
    const a = nodeOf.get(edge.a);
    const b = nodeOf.get(edge.b);
    if (!a || !b) continue;
    const length = Math.max(1e-3, dist3(a.x, a.y, a.z, b.x, b.y, b.z));
    const listA = adj.get(edge.a) ?? [];
    listA.push({ edgeId: edge.id, other: edge.b, length });
    adj.set(edge.a, listA);
    const listB = adj.get(edge.b) ?? [];
    listB.push({ edgeId: edge.id, other: edge.a, length });
    adj.set(edge.b, listB);
  }
  return { adj, nodeOf };
}

function nodeOnCluster(field: CrawlField | null, node: NetworkNode) {
  if (!field) return false;
  return sampleClusterId(field, node.x, node.y, node.z) > 0;
}

/**
 * Remove dead-end branches shorter than pruneL that do not terminate on a
 * cluster or a junction (degree ≥ 3).
 */
export function pruneDeadEnds(
  graph: NetworkGraph,
  field: CrawlField | null,
  pruneLFt = DEFAULT_PRUNE_L_FT,
): { graph: NetworkGraph; removedEdges: number; removedNodes: number } {
  const edges = [...graph.edges];
  const nodes = [...graph.nodes];
  const edgeById = new Map(edges.map((edge) => [edge.id, edge]));
  let removedEdges = 0;
  let removedNodes = 0;
  let guard = 0;
  while (guard++ < 10_000) {
    const { adj, nodeOf } = adjacency({ nodes, edges: [...edgeById.values()] });
    let cut: number[] | null = null;
    for (const [nodeId, links] of adj) {
      if (links.length !== 1) continue;
      const node = nodeOf.get(nodeId);
      if (!node) continue;
      if (nodeOnCluster(field, node)) continue;
      /** Walk to junction / cluster / other leaf. */
      const pathEdges: number[] = [];
      const pathNodes = [nodeId];
      let length = 0;
      let prev = -1;
      let cur = nodeId;
      while (true) {
        const list = adj.get(cur) ?? [];
        const next = list.find((link) => link.other !== prev);
        if (!next) break;
        pathEdges.push(next.edgeId);
        length += next.length;
        prev = cur;
        cur = next.other;
        pathNodes.push(cur);
        const degree = (adj.get(cur) ?? []).length;
        const at = nodeOf.get(cur);
        if (degree !== 2 || (at && nodeOnCluster(field, at))) break;
      }
      const end = nodeOf.get(cur);
      const endIsJunction = ((adj.get(cur) ?? []).length) >= 3;
      const endIsCluster = end ? nodeOnCluster(field, end) : false;
      if (length < pruneLFt && !endIsCluster && !endIsJunction) {
        cut = pathEdges;
        break;
      }
      if (length < pruneLFt && !endIsCluster && endIsJunction) {
        /** Dead twig into a junction — prune the twig edges only. */
        cut = pathEdges;
        break;
      }
    }
    if (!cut) break;
    for (const edgeId of cut) {
      if (edgeById.delete(edgeId)) removedEdges += 1;
    }
  }
  const keptEdges = [...edgeById.values()];
  const used = new Set<number>();
  for (const edge of keptEdges) {
    used.add(edge.a);
    used.add(edge.b);
  }
  const keptNodes = nodes.filter((node) => used.has(node.id));
  removedNodes = nodes.length - keptNodes.length;
  return { graph: { nodes: keptNodes, edges: keptEdges }, removedEdges, removedNodes };
}

/**
 * Tero / Kirchhoff flow: conductance ~ length^-1, visited-cluster terminals
 * as sources/sinks, flux = |G ΔP|.
 */
export function solveTeroFlux(
  graph: NetworkGraph,
  field: CrawlField | null,
  visitedClusterIds: readonly number[],
): NetworkGraph {
  if (!graph.edges.length || !graph.nodes.length) return graph;
  const { adj, nodeOf } = adjacency(graph);
  /** Nearest graph node per visited cluster. */
  const terminals: number[] = [];
  if (field && visitedClusterIds.length) {
    for (const clusterId of visitedClusterIds) {
      let best: number | null = null;
      let bestD = Infinity;
      for (const node of graph.nodes) {
        if (sampleClusterId(field, node.x, node.y, node.z) !== clusterId) continue;
        /** Prefer any node on that cluster; else later fall back. */
        best = node.id;
        bestD = 0;
        break;
      }
      if (best == null) {
        const label = field.clusterLabels[clusterId - 1];
        void label;
        /** Fallback: nearest node to any voxel isn't available — use centroid proxy via min |dC| node. */
        for (const node of graph.nodes) {
          const id = sampleClusterId(field, node.x, node.y, node.z);
          if (id !== clusterId) continue;
          best = node.id;
          break;
        }
      }
      if (best == null) {
        /** Last resort: skip if no node lands on the cluster. */
        continue;
      }
      if (!terminals.includes(best)) terminals.push(best);
      void bestD;
    }
  }
  if (terminals.length < 2) {
    /** Degenerate: uniform flux from radius-free length conductance. */
    const edges = graph.edges.map((edge) => {
      const a = nodeOf.get(edge.a)!;
      const b = nodeOf.get(edge.b)!;
      const length = Math.max(1e-3, dist3(a.x, a.y, a.z, b.x, b.y, b.z));
      return { ...edge, flux: 1 / length };
    });
    return assignMurrayRadii({ nodes: graph.nodes, edges });
  }

  const ids = graph.nodes.map((node) => node.id);
  const indexOf = new Map(ids.map((id, index) => [id, index]));
  const n = ids.length;
  const supply = new Float64Array(n);
  /** One sink (first terminal); remaining terminals are equal sources. */
  const sink = terminals[0];
  const sources = terminals.slice(1);
  const share = sources.length ? 1 / sources.length : 0;
  for (const id of sources) {
    const index = indexOf.get(id);
    if (index != null) supply[index] += share;
  }
  const sinkIndex = indexOf.get(sink);
  if (sinkIndex != null) supply[sinkIndex] -= 1;

  const pressure = new Float64Array(n);
  const conductance = new Map<string, number>();
  for (const edge of graph.edges) {
    const a = nodeOf.get(edge.a)!;
    const b = nodeOf.get(edge.b)!;
    const length = Math.max(1e-3, dist3(a.x, a.y, a.z, b.x, b.y, b.z));
    const g = 1 / length;
    conductance.set(`${edge.a}:${edge.b}`, g);
    conductance.set(`${edge.b}:${edge.a}`, g);
  }

  /** Jacobi iterations on grounded Laplacian (pin the sink). */
  const pin = indexOf.get(sink) ?? 0;
  for (let iter = 0; iter < 80; iter += 1) {
    const next = new Float64Array(pressure);
    for (let i = 0; i < n; i += 1) {
      if (i === pin) {
        next[i] = 0;
        continue;
      }
      const id = ids[i];
      const links = adj.get(id) ?? [];
      let diag = 0;
      let off = 0;
      for (const link of links) {
        const g = conductance.get(`${id}:${link.other}`) ?? 0;
        diag += g;
        off += g * pressure[indexOf.get(link.other)!];
      }
      if (diag < 1e-12) {
        next[i] = pressure[i];
        continue;
      }
      next[i] = (supply[i] + off) / diag;
    }
    pressure.set(next);
  }

  const edges = graph.edges.map((edge) => {
    const ia = indexOf.get(edge.a)!;
    const ib = indexOf.get(edge.b)!;
    const g = conductance.get(`${edge.a}:${edge.b}`) ?? 0;
    const flow = g * (pressure[ia] - pressure[ib]);
    return { ...edge, flux: Math.abs(flow) };
  });
  return assignMurrayRadii({ nodes: graph.nodes, edges });
}

/** Build pruned + Tero-fluxed graph ready for capsule meshing. */
export function buildCapsuleNetwork(
  tubes: readonly TubeLine[],
  field: CrawlField | null,
  visitedClusterIds: readonly number[],
  pruneLFt = DEFAULT_PRUNE_L_FT,
) {
  const raw = graphFromCenterlines(tubes);
  const pruned = pruneDeadEnds(raw, field, pruneLFt);
  const withFlux = solveTeroFlux(pruned.graph, field, visitedClusterIds);
  return {
    graph: withFlux,
    removedEdges: pruned.removedEdges,
    removedNodes: pruned.removedNodes,
    pruneLFt,
  };
}

/**
 * Geodesic distance from the centerline network to each empty reachable cluster,
 * plus whether the cluster sits on the crawl solid at all.
 */
export function reportEmptyClusterGeo(
  field: CrawlField,
  tubes: readonly TubeLine[],
  emptyReachable: readonly { id: number; label: string }[],
): EmptyClusterGeoReport[] {
  const { grid, dCrawl, clusterIds } = field;
  const { nx, ny, nz, cell } = grid;
  const dist = new Float32Array(dCrawl.length);
  dist.fill(1e9);
  const queue = new Int32Array(dCrawl.length);
  let head = 0;
  let tail = 0;
  const snap = (x: number, y: number, z: number) => {
    const ix = Math.round((x - grid.originX) / grid.cell - 0.5);
    const iy = Math.round((y - grid.originY) / grid.cell - 0.5);
    const iz = Math.round((z - grid.originZ) / grid.cell - 0.5);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) return -1;
    return (iz * ny + iy) * nx + ix;
  };
  for (const tube of tubes) {
    const pts = tube.points;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const index = snap(pts[i], pts[i + 1], pts[i + 2]);
      if (index < 0 || dCrawl[index] > 0) continue;
      if (dist[index] === 0) continue;
      dist[index] = 0;
      queue[tail++] = index;
    }
  }
  while (head < tail) {
    const index = queue[head++];
    const base = dist[index] + cell;
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / (nx * ny));
    const tryPush = (next: number) => {
      if (dCrawl[next] > 0) return;
      if (base + 1e-6 >= dist[next]) return;
      dist[next] = base;
      queue[tail++] = next;
    };
    if (x > 0) tryPush(index - 1);
    if (x + 1 < nx) tryPush(index + 1);
    if (y > 0) tryPush(index - nx);
    if (y + 1 < ny) tryPush(index + nx);
    if (z > 0) tryPush(index - nx * ny);
    if (z + 1 < nz) tryPush(index + nx * ny);
  }

  return emptyReachable.map((item) => {
    let best = 1e9;
    let crawlReachable = false;
    for (let index = 0; index < clusterIds.length; index += 1) {
      if (clusterIds[index] !== item.id) continue;
      crawlReachable = crawlReachable || dCrawl[index] <= 0;
      if (dist[index] < best) best = dist[index];
    }
    return {
      id: item.id,
      label: item.label,
      geoDistFromNetworkFt: best < 1e8 ? best : null,
      crawlReachable,
    };
  });
}

/** Which lobby seeds sit in each proximity centerline component. */
export function lobbyProximityComponents(
  tubes: readonly TubeLine[],
  tubeComponent: number[],
  components: readonly { id: number; color: string; tubeCount: number }[],
  seeds: readonly { label: string; point: { x: number; y: number; z: number } }[],
): LobbyComponentReport[] {
  const seedOfTube = new Map<number, Set<string>>();
  for (const seed of seeds) {
    let bestTube = -1;
    let bestD = Infinity;
    tubes.forEach((tube, tubeIndex) => {
      const pts = tube.points;
      for (let i = 0; i + 2 < pts.length; i += 3) {
        const d = dist3(seed.point.x, seed.point.y, seed.point.z, pts[i], pts[i + 1], pts[i + 2]);
        if (d < bestD) {
          bestD = d;
          bestTube = tubeIndex;
        }
      }
    });
    if (bestTube < 0) continue;
    const componentId = tubeComponent[bestTube] ?? -1;
    if (componentId < 0) continue;
    const set = seedOfTube.get(componentId) ?? new Set<string>();
    set.add(seed.label);
    seedOfTube.set(componentId, set);
  }
  return components.map((component) => ({
    componentId: component.id,
    color: component.color,
    tubeCount: component.tubeCount,
    lobbyLabels: [...(seedOfTube.get(component.id) ?? [])],
  }));
}
