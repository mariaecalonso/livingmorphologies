/**
 * Appends the 21 validated Compact assemblies onto the production catalog.
 * Copies stored meshes. Does not grow, connect, or validate again.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SITE_ARCHETYPES } from "../skill5/catalog";
import {
  emptyCatalog,
  kindsForPair,
  summarizeCluster,
  tilesForKinds,
  type FinalClusterRecord,
} from "./final-clusters";
import { FINAL_CLUSTER_GENERATOR, FINAL_CLUSTER_PAIRS, type FinalClusterKind, type FinalClusterPair } from "./final-cluster-pairs";

type CompactCluster = {
  id: string;
  pairId: string;
  label: string;
  seed: number;
  tileCount: number;
  names: string[];
  tiles: FinalClusterRecord["tiles"];
  structure?: string;
};

function meshName(id: string) {
  return `${id.replaceAll(":", "__")}.json`;
}

function typologyMix(tiles: FinalClusterRecord["tiles"], pair: FinalClusterPair) {
  const pool = tilesForKinds(kindsForPair(pair));
  const mix: Record<FinalClusterKind, number> = { workspace: 0, lobby: 0, gathering: 0 };
  for (const tile of tiles) {
    const hit = pool.find((item) => item.id === tile.archetypeId);
    if (hit?.typologyId === "workspace" || hit?.typologyId === "lobby" || hit?.typologyId === "gathering") mix[hit.typologyId] += 1;
  }
  return mix;
}

const compact = JSON.parse(readFileSync(path.join("data", "skill4", "experiments", "compact-catalog", "catalog.json"), "utf8")) as {
  clusters: CompactCluster[];
};
const catalogClusters: ReturnType<typeof summarizeCluster>[] = [];
let appended = 0;

for (const pair of FINAL_CLUSTER_PAIRS) {
  const file = path.join("data", "skill4", "final-clusters-pairs", `${pair.id}.json`);
  const body = JSON.parse(readFileSync(file, "utf8")) as {
    finished: number;
    failed: number;
    reason?: string;
    clusters: FinalClusterRecord[];
  };
  const before = JSON.stringify(body.clusters.slice(0, 20));
  const incoming = compact.clusters.filter((item) => item.pairId === pair.id);
  if (incoming.length !== 3) throw new Error(`${pair.id} expected 3 compact clusters, found ${incoming.length}`);
  const already = body.clusters.some((item) => item.id === `${pair.id}:20`);
  if (!already) {
    if (body.clusters.length !== 20) throw new Error(`${pair.id} has ${body.clusters.length} clusters, expected 20`);
    const hash = body.clusters.find((item) => item.provenance?.selectionHash)?.provenance?.selectionHash ?? "";
    incoming.forEach((source, index) => {
      const id = `${pair.id}:${20 + index}`;
      const meshSrc = path.join("data", "skill4", "experiments", "compact-catalog", "meshes", pair.id, meshName(source.id));
      const meshDest = path.join("data", "skill4", "final-clusters", pair.id, meshName(id));
      if (!existsSync(meshSrc)) throw new Error(`missing mesh ${meshSrc}`);
      mkdirSync(path.dirname(meshDest), { recursive: true });
      if (!existsSync(meshDest)) copyFileSync(meshSrc, meshDest);
      const packed = JSON.parse(readFileSync(meshSrc, "utf8")) as { connections?: { id: string }[] };
      const connections = (packed.connections ?? []).map((connection) => {
        const [, tileAId, tileBId] = connection.id.split(":");
        return { id: connection.id, tileAId: tileAId ?? "", tileBId: tileBId ?? "" };
      });
      body.clusters.push({
        id,
        pairId: pair.id,
        label: source.label,
        seed: source.seed,
        targetTiles: source.tileCount,
        tileCount: source.tileCount,
        tiles: source.tiles,
        connections: connections as FinalClusterRecord["connections"],
        names: source.names,
        typologyMix: typologyMix(source.tiles, pair),
        structure: source.structure,
        intent: "compact",
        character: "compact",
        provenance: {
          selectionHash: hash,
          modules: source.tiles.map((tile) => {
            const entry = SITE_ARCHETYPES.find((item) => item.archetypeId === tile.archetypeId);
            return {
              archetypeId: tile.archetypeId,
              moduleId: entry?.moduleId ?? tile.moduleId,
              candidateId: entry?.candidateId ?? null,
              continuationId: entry?.continuationId ?? null,
            };
          }),
        },
        hybridReady: true,
        validated: true,
        generator: FINAL_CLUSTER_GENERATOR,
      });
      appended += 1;
    });
    if (JSON.stringify(body.clusters.slice(0, 20)) !== before) throw new Error(`${pair.id} existing clusters changed`);
    body.finished = body.clusters.length;
    body.failed = 0;
    delete body.reason;
    writeFileSync(file, JSON.stringify(body));
  }
  const saved = JSON.parse(readFileSync(file, "utf8")) as { clusters: FinalClusterRecord[] };
  if (saved.clusters.length !== 23) throw new Error(`${pair.id} finished at ${saved.clusters.length}`);
  catalogClusters.push(...saved.clusters.map((cluster) => summarizeCluster(cluster)));
}

const perPair = FINAL_CLUSTER_PAIRS.map((pair) => catalogClusters.filter((item) => item.pairId === pair.id).length);
writeFileSync(path.join("data", "skill4", "final-clusters-catalog.json"), JSON.stringify({
  ...emptyCatalog(),
  generatedAt: new Date().toISOString(),
  perPair: perPair[0] ?? 0,
  clusters: catalogClusters,
}));
console.log(JSON.stringify({ appended, perPair, total: catalogClusters.length }));
