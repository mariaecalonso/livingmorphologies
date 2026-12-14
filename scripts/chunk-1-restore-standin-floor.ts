/** Catalogue-only floor for the stand-in restore. Does not read the partner skin. */
import { join } from "node:path";
import { buildFloor, roomPolygons, setDesignerZones, useRebuildOutput } from "../lib/interpretation/lab/chunk-1-v3/from-boundary";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const out = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v3");
async function main() {
  setDesignerZones(false);
  useRebuildOutput(out);
  const rooms = roomPolygons();
  console.log(`polygons ${rooms.polys.length}; missing ${rooms.missing.join(", ") || "none"}`);
  const floor = await buildFloor(readObj(join(out, "stage-3-smooth.obj")), rooms.polys);
  console.log(`untrimmed floor ${floor.area} sq ft`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
