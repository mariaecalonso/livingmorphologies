/**
 * Lightweight Final Cluster catalog statistics (stdout JSON).
 * Run: npx tsx lib/skill4/analyze-final-clusters.ts [before-v4-path]
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { FINAL_CLUSTER_PAIRS, FINAL_CLUSTER_GENERATOR } from "./final-cluster-pairs";
import { readGrowth, type GrowthCharacter } from "./growth-reading";

type Conn = {
  connectionKind?: string;
  selectedMockId?: string;
  separation?: number;
  connectorsEvaluated?: string[];
  tileAId: string;
  tileBId: string;
};
type Cluster = {
  id: string;
  pairId: string;
  tileCount: number;
  character?: string;
  intent?: string;
  tiles: { instanceId: string; archetypeId: string; transform: { x: number; y: number; z: number } }[];
  connections?: Conn[];
  generator?: string;
  structure?: string;
  validated?: boolean;
};

function loadPairs(root: string) {
  const out: Cluster[] = [];
  for (const pair of FINAL_CLUSTER_PAIRS) {
    const file = path.join(root, "final-clusters-pairs", `${pair.id}.json`);
    if (!existsSync(file)) continue;
    const body = JSON.parse(readFileSync(file, "utf8")) as { clusters?: Cluster[] };
    out.push(...(body.clusters ?? []));
  }
  return out;
}

function geometryKey(cluster: Cluster) {
  const tiles = cluster.tiles
    .map((tile) => `${tile.archetypeId}@${Math.round(tile.transform.x)}:${Math.round(tile.transform.y)}:${Math.round(tile.transform.z)}`)
    .sort()
    .join("|");
  const edges = (cluster.connections ?? [])
    .map((edge) => [edge.tileAId, edge.tileBId].sort().join("~"))
    .sort()
    .join("|");
  return `${tiles}::${edges}`;
}

function nearKey(cluster: Cluster, primary: GrowthCharacter) {
  const modules = cluster.tiles.map((tile) => tile.archetypeId).sort().join("+");
  const reading = readGrowth(cluster.tiles, cluster.connections ?? []);
  const bin = (value: number) => Math.round(value / 8);
  return `${modules}|${primary}|d${reading.maxDegree}|x${bin(reading.extent.x)}|y${bin(reading.extent.y)}|z${bin(reading.extent.z)}`;
}

function report(clusters: Cluster[], label: string) {
  const byPair = new Map<string, Cluster[]>();
  const archetypes = new Map<string, number>();
  const sizes = new Map<number, number>();
  const chars = new Map<string, number>();
  const realized = new Map<string, number>();
  const matrix = new Map<string, number>();
  const connectors = new Map<string, number>();
  const evaluated = new Map<string, number>();
  const distances: number[] = [];
  const exact = new Map<string, string[]>();
  const near = new Map<string, string[]>();
  let edges = 0;
  let validated = 0;
  let horizontal = 0;
  let vertical = 0;
  const kept = clusters.filter((cluster) => !cluster.generator || cluster.generator === FINAL_CLUSTER_GENERATOR);
  for (const cluster of kept) {
    const list = byPair.get(cluster.pairId) ?? [];
    list.push(cluster);
    byPair.set(cluster.pairId, list);
    sizes.set(cluster.tileCount, (sizes.get(cluster.tileCount) ?? 0) + 1);
    const ch = cluster.character ?? cluster.intent ?? "unknown";
    chars.set(ch, (chars.get(ch) ?? 0) + 1);
    const reading = readGrowth(cluster.tiles, cluster.connections ?? []);
    realized.set(reading.primary, (realized.get(reading.primary) ?? 0) + 1);
    const cell = `${ch}→${reading.primary}`;
    matrix.set(cell, (matrix.get(cell) ?? 0) + 1);
    horizontal += reading.horizontalEdges;
    vertical += reading.verticalEdges;
    if (cluster.validated !== false) validated += 1;
    for (const tile of cluster.tiles) archetypes.set(tile.archetypeId, (archetypes.get(tile.archetypeId) ?? 0) + 1);
    const exactId = geometryKey(cluster);
    exact.set(exactId, [...(exact.get(exactId) ?? []), cluster.id]);
    const nearId = nearKey(cluster, reading.primary);
    near.set(nearId, [...(near.get(nearId) ?? []), cluster.id]);
    for (const edge of cluster.connections ?? []) {
      edges += 1;
      const id = edge.selectedMockId || "none";
      connectors.set(id, (connectors.get(id) ?? 0) + 1);
      for (const candidate of edge.connectorsEvaluated ?? []) {
        evaluated.set(candidate, (evaluated.get(candidate) ?? 0) + 1);
      }
      if (edge.separation) distances.push(edge.separation);
    }
  }
  const count = kept.length;
  const percent = (map: Map<string, number>) => Object.fromEntries(
    [...map].map(([key, value]) => [key, { count: value, percent: count ? Math.round((value / count) * 1000) / 10 : 0 }]),
  );
  return {
    label,
    clusterCount: count,
    validated,
    byPair: Object.fromEntries([...byPair].map(([id, list]) => [id, list.length])),
    sizes: Object.fromEntries(sizes),
    intendedCharacter: percent(chars),
    realizedGrowth: percent(realized),
    intendedVersusRealized: Object.fromEntries(matrix),
    horizontalEdges: horizontal,
    verticalEdges: vertical,
    archetypeCoverage: archetypes.size,
    archetypeFrequency: Object.fromEntries(archetypes),
    connectorRetained: Object.fromEntries(connectors),
    connectorsEvaluated: Object.fromEntries(evaluated),
    edgeCount: edges,
    exactDuplicateGroups: [...exact.values()].filter((ids) => ids.length > 1),
    nearDuplicateGroups: [...near.values()].filter((ids) => ids.length > 1).length,
    distance: distances.length
      ? {
          measurement: "registration-center distance in model units (1 model unit = 1 foot). Surface span is this distance minus the 20-unit registration width.",
          min: Math.min(...distances),
          max: Math.max(...distances),
          mean: distances.reduce((a, b) => a + b, 0) / distances.length,
        }
      : null,
  };
}

const root = path.join(process.cwd(), "data", "skill4");
const current = loadPairs(root);
const beforeArg = process.argv[2];
const before = beforeArg ? loadPairs(path.resolve(beforeArg)) : loadPairs(path.join(root, "archive", "final-clusters-v4"));

const v5 = current.filter((cluster) => !cluster.generator || cluster.generator === FINAL_CLUSTER_GENERATOR);
const original = v5.filter((cluster) => {
  const index = Number(cluster.id.split(":")[1]);
  return Number.isFinite(index) && index < 15;
});
const added = v5.filter((cluster) => {
  const index = Number(cluster.id.split(":")[1]);
  return Number.isFinite(index) && index >= 15;
});
const afterReport = report(v5, "current-v5");
const perCategory = Object.fromEntries(
  FINAL_CLUSTER_PAIRS.map((pair) => [pair.id, report(v5.filter((cluster) => cluster.pairId === pair.id), pair.label)]),
);

console.log(JSON.stringify({
  before: report(before, "v4-archive-or-prior"),
  original105: report(original, "protected-v5-105"),
  additions: report(added, "seven-and-eight-tile-additions"),
  after: afterReport,
  perCategory,
}, null, 2));