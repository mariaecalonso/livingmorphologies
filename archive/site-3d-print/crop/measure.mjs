import { readFileSync } from "node:fs";
const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const minZ = -1075;
const maxZ = 665;
function box(ring) {
  const b = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const [x, z] of ring) {
    b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x);
    b.minZ = Math.min(b.minZ, z); b.maxZ = Math.max(b.maxZ, z);
  }
  return b;
}
const coast = site.coastline.path.filter((p) => p[1] > minZ && p[1] < maxZ && p[0] > 150 && p[0] < 500);
console.log("shore x", Math.min(...coast.map((p) => p[0])).toFixed(1), Math.max(...coast.map((p) => p[0])).toFixed(1), "n", coast.length);
const parcel = box(site.site.ring);
console.log("parcel", JSON.stringify(parcel));
const widths = [64, 128, 192];
for (const bay of widths) {
  const maxX = 255.89 + bay;
  const minX = maxX - 1160;
  console.log(`\n== bay ${bay} ft = ${(bay / 64).toFixed(2)} in  x ${minX.toFixed(1)}..${maxX.toFixed(1)} seamX ${(minX + 580).toFixed(1)}`);
  for (const building of site.buildings) {
    const b = box(building.ring);
    const hit = !(b.maxX < minX || b.minX > maxX || b.maxZ < minZ || b.minZ > maxZ);
    if (!hit) continue;
    const full = b.minX >= minX && b.maxX <= maxX && b.minZ >= minZ && b.maxZ <= maxZ;
    if (!full || building.name) console.log(full ? "IN " : "CUT", building.name || "unnamed", building.id, building.heightFeet, building.heightSource, `x ${b.minX.toFixed(0)}..${b.maxX.toFixed(0)} z ${b.minZ.toFixed(0)}..${b.maxZ.toFixed(0)}`);
  }
}
