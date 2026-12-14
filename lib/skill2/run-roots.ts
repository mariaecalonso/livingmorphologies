import { join } from "node:path";

/** Directory helpers only. Drawing catalogs stay in evolution-index. */
export function evolutionDir() {
  return join(process.cwd(), "data", "evolution");
}

export function semanticRunDir() {
  return join(process.cwd(), "data", "semantic-runs");
}
