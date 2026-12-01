/**
 * Bounded growth-only pilot for 7- and 8-tile assemblies.
 * Does not write the production catalog.
 */
import { FINAL_CLUSTER_GROWTH_CHARACTERS, FINAL_CLUSTER_PAIRS } from "./final-cluster-pairs";
import { growDirectCluster } from "./final-clusters";

const started = Date.now();
for (const pair of FINAL_CLUSTER_PAIRS) {
  for (const size of [7, 8] as const) {
    let hit: string | null = null;
    for (let seed = 1; seed <= 24 && !hit; seed += 1) {
      for (const character of FINAL_CLUSTER_GROWTH_CHARACTERS) {
        const grown = growDirectCluster(pair, size, seed * 97 + size, character);
        if (grown && grown.tiles.length === size && grown.connections.length === size - 1) {
          hit = `${character} seed ${seed} tiles ${grown.tiles.map((tile) => tile.archetypeId).join("+")}`;
          break;
        }
      }
    }
    console.log(`${pair.id} ${size} ${hit ?? "NO GROWTH"}`);
  }
}
console.log(`pilot ${(Date.now() - started) / 1000}s`);
