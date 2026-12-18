import { join } from "node:path";
import { loadPosedCluster } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const ids = ["occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r", "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f", "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h"];
const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
const old: Record<string, string> = {
  "occ-z16--1u": "reused-smooth/occ-z16--1u+occ-z16--21.obj",
  "occ-z16--21": "reused-smooth/occ-z16--1u+occ-z16--21.obj",
  "occ-z16--22": "reused-smooth/occ-z16--22+occ-z16--23.obj",
  "occ-z16--23": "reused-smooth/occ-z16--22+occ-z16--23.obj",
  "occ-z17--29": "occ-z17--29-smooth.obj",
  "occ-z17--2e": "occ-z17--2e-smooth.obj",
  "occ-z17--2c": "occ-z17--2c-smooth.obj",
};
for (const id of ids) {
  const posed = Math.round(meshVolume(loadPosedCluster(id)));
  const file = old[id] ?? `reused-smooth/${id}.obj`;
  const prev = Math.round(meshVolume(readObj(join(dir, file))));
  console.log(`${id} posed ${posed} oldSmooth ${prev}`);
}
