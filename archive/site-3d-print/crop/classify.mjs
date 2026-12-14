import { readFileSync } from "node:fs";
const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const tile64 = (230 / 25.4) * 64;
const tile56 = (230 / 25.4) * 56;
const options = {
  A: { minX: 255.89 + 64 - tile64 * 2, minZ: -720, w: tile64 * 2, d: tile64 * 2 },
  B: { minX: 255.89 + 64 - tile56 * 2, minZ: -710, w: tile56 * 2, d: tile56 * 2 },
  C: { minX: -840.11, minZ: -1075, w: tile64 * 2, d: tile64 * 3 },
};
function box(ring) {
  const b = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const [x, z] of ring) {
    b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x);
    b.minZ = Math.min(b.minZ, z); b.maxZ = Math.max(b.maxZ, z);
  }
  return b;
}
function frameOf(o) { return { minX: o.minX, maxX: o.minX + o.w, minZ: o.minZ, maxZ: o.minZ + o.d }; }
function hit(b, f) { return !(b.maxX < f.minX || b.minX > f.maxX || b.maxZ < f.minZ || b.minZ > f.maxZ); }
function inside(b, f) { return b.minX >= f.minX && b.maxX <= f.maxX && b.minZ >= f.minZ && b.maxZ <= f.maxZ; }
const parcel = box(site.site.ring);
const names = ["MacArthur Causeway", "I 395", "Herald Plaza", "Northeast 15th Street", "North Bayshore Drive", "Venetian Way"];
for (const [id, option] of Object.entries(options)) {
  const frame = frameOf(option);
  console.log("\n" + id, "parcel", inside(parcel, frame), frame.minX.toFixed(1), frame.maxX.toFixed(1), frame.minZ.toFixed(1), frame.maxZ.toFixed(1));
  for (const building of site.buildings) {
    if (!building.name && building.heightFeet < 90 && building.id !== 8630120) continue;
    const b = box(building.ring);
    const state = inside(b, frame) ? "IN" : hit(b, frame) ? "CUT" : "OUT";
    if (state !== "OUT") console.log(state, building.name || "tower", building.heightFeet, building.heightSource);
  }
  for (const name of names) {
    const pts = site.roads.filter((r) => r.name === name).flatMap((r) => r.path);
    const n = pts.filter((p) => p[0] >= frame.minX && p[0] <= frame.maxX && p[1] >= frame.minZ && p[1] <= frame.maxZ).length;
    console.log(n ? "ROAD" : "no", name, n);
  }
}
