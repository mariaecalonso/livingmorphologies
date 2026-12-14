import { existsSync } from "node:fs";
import { join } from "node:path";

export function semanticCatalogRoot() {
  return join(process.cwd(), "data", "semantic-catalogs");
}

/** Preview PNG published beside a semantic catalogue. Not a pose-run archive image. */
export function semanticPreviewPath(archetypeId: string, id: string) {
  if (!/^[a-z0-9-]+$/.test(archetypeId) || !/^\d+$/.test(id)) return null;
  const file = join(semanticCatalogRoot(), archetypeId, "previews", `${id}.png`);
  return existsSync(file) ? file : null;
}
