import { readFileSync } from "node:fs";
const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const frame = { minX: -840.1, maxX: 319.9, minZ: -1075, maxZ: 665 };
function box(pts) {
  const b = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const [x, z] of pts) {
    b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x);
    b.minZ = Math.min(b.minZ, z); b.maxZ = Math.max(b.maxZ, z);
  }
  return b;
}
for (const name of ["I 395", "MacArthur Causeway", "SR A1A"]) {
  const ways = site.roads.filter((r) => r.name === name);
  console.log("\n" + name, ways.length);
  for (const road of ways) {
    const near = road.path.filter((p) => p[0] > -1100 && p[0] < 500);
    if (!near.length) continue;
    const b = box(near);
    const inside = road.path.filter((p) => p[0] >= frame.minX && p[0] <= frame.maxX && p[1] >= frame.minZ && p[1] <= frame.maxZ).length;
    console.log(`half ${road.displayHalfWidthFeet || road.halfWidthFeet} near x ${b.minX.toFixed(0)}..${b.maxX.toFixed(0)} z ${b.minZ.toFixed(0)}..${b.maxZ.toFixed(0)} pts ${near.length} inside ${inside}`);
  }
}
