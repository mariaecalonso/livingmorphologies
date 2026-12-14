import { tileParts } from "./rebuild-option-b.mjs";
import { manifoldApi } from "./refine-ramps.mjs";

const { Manifold } = manifoldApi();
const west = tileParts(0, 1, { recessMm: 0.5 });
const east = tileParts(1, 1, { recessMm: 0.5 });
function open(solid, x, y) {
  const probe = Manifold.cube([0.35, 0.35, 0.18]).translate(x - 0.175, y - 0.175, 4 - 0.5 + 0.1);
  const hit = solid.intersect(probe);
  const volume = hit.volume();
  hit.delete();
  probe.delete();
  return volume < 0.004;
}
for (let y = 70; y <= 110; y += 2) {
  const a = open(west.solid, 229.5, y);
  const b = open(east.solid, 0.5, y);
  console.log(y, a ? "west open" : "west solid", b ? "east open" : "east solid", a === b ? "" : "MISMATCH");
}
west.solid.delete();
east.solid.delete();
