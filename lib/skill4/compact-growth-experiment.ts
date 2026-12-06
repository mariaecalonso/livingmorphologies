/**
 * Compact Growth sample. Does not read or write the frozen production catalog.
 * Bias is chosen by the runner. There is no designer control.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tileBounds } from "./connections";
import { FINAL_CLUSTER_PAIRS, type FinalClusterGrowthCharacter, type FinalClusterPair } from "./final-cluster-pairs";
import { growDirectCluster } from "./final-clusters";
import { readGrowth } from "./growth-reading";
import type { TileInstance } from "./tiles";

type Bias = FinalClusterGrowthCharacter | "compact";

const BIASES: Bias[] = ["linear", "angular", "branching", "vertical", "compact"];
const SIZES = [4, 5, 6, 7, 8];
const SEEDS = [11, 29, 47];
const PAIRS = FINAL_CLUSTER_PAIRS.filter((pair) =>
  pair.id === "workspace-workspace"
  || pair.id === "lobby-lobby"
  || pair.id === "gathering-gathering"
  || pair.id === "mixed",
);

function unionSpan(tiles: readonly TileInstance[]) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const tile of tiles) {
    const box = tileBounds(tile);
    minX = Math.min(minX, box.min.x);
    minY = Math.min(minY, box.min.y);
    minZ = Math.min(minZ, box.min.z);
    maxX = Math.max(maxX, box.max.x);
    maxY = Math.max(maxY, box.max.y);
    maxZ = Math.max(maxZ, box.max.z);
  }
  const x = maxX - minX;
  const y = maxY - minY;
  const z = maxZ - minZ;
  const axes = [x, y, z];
  const mean = (x + y + z) / 3;
  const deviation = Math.sqrt(axes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 3);
  const longest = Math.max(x, y, z);
  const shortest = Math.min(x, y, z);
  const volume = x * y * z;
  return {
    x: round(x),
    y: round(y),
    z: round(z),
    volume: round(volume),
    balance: round(longest > 0 ? shortest / longest : 0),
    dispersion: round(deviation),
    compactness: round(volume > 0 ? tiles.length / volume : 0),
  };
}

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

function mean(values: number[]) {
  if (!values.length) return 0;
  return round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

const samples: {
  bias: Bias;
  pair: string;
  size: number;
  seed: number;
  names: string[];
  reading: ReturnType<typeof readGrowth>;
  measure: ReturnType<typeof unionSpan>;
  tiles: { id: string; archetype: string; x: number; y: number; z: number }[];
}[] = [];

for (const pair of PAIRS) {
  for (const size of SIZES) {
    for (const seed of SEEDS) {
      for (const bias of BIASES) {
        const grown = bias === "compact"
          ? growDirectCluster(pair as FinalClusterPair, size, seed * 1000 + size, "linear", new Map(), "compact")
          : growDirectCluster(pair as FinalClusterPair, size, seed * 1000 + size, bias);
        if (!grown) continue;
        const reading = readGrowth(grown.tiles, grown.connections);
        samples.push({
          bias,
          pair: pair.id,
          size,
          seed,
          names: grown.names,
          reading,
          measure: unionSpan(grown.tiles),
          tiles: grown.tiles.map((tile) => ({
            id: tile.instanceId,
            archetype: tile.archetypeId,
            x: round(tile.transform.x),
            y: round(tile.transform.y),
            z: round(tile.transform.z),
          })),
        });
      }
    }
  }
}

const summary = BIASES.map((bias) => {
  const rows = samples.filter((sample) => sample.bias === bias);
  const primaries: Record<string, number> = {};
  const secondaries: Record<string, number> = {};
  for (const row of rows) {
    primaries[row.reading.primary] = (primaries[row.reading.primary] ?? 0) + 1;
    for (const secondary of row.reading.secondary) {
      secondaries[secondary] = (secondaries[secondary] ?? 0) + 1;
    }
  }
  return {
    bias,
    seated: rows.length,
    attempted: PAIRS.length * SIZES.length * SEEDS.length,
    primary: primaries,
    secondary: secondaries,
    balance: mean(rows.map((row) => row.measure.balance)),
    dispersion: mean(rows.map((row) => row.measure.dispersion)),
    compactness: mean(rows.map((row) => row.measure.compactness)),
    volume: mean(rows.map((row) => row.measure.volume)),
    extent: {
      x: mean(rows.map((row) => row.measure.x)),
      y: mean(rows.map((row) => row.measure.y)),
      z: mean(rows.map((row) => row.measure.z)),
    },
  };
});

const exemplars = BIASES.map((bias) => {
  const rows = samples.filter((sample) => sample.bias === bias && sample.size >= 4 && sample.size <= 8);
  const ranked = [...rows].sort((a, b) => b.measure.balance - a.measure.balance || a.measure.volume - b.measure.volume);
  return ranked.slice(0, 2).map((row) => ({
    bias,
    pair: row.pair,
    size: row.size,
    seed: row.seed,
    names: row.names,
    primary: row.reading.primary,
    secondary: row.reading.secondary,
    measure: row.measure,
    tiles: row.tiles,
  }));
});

const outDir = join(process.cwd(), "data", "skill4", "experiments", "compact-growth");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "report.json"), JSON.stringify({
  note: "Experimental sample. Not a catalog slot. Existing topology reading is unchanged.",
  summary,
  exemplars,
}, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`seated ${samples.length}`);
