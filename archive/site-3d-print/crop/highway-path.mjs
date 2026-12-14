import { readFileSync } from "node:fs";
const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
for (const name of ["MacArthur Causeway", "I 395"]) {
  console.log("\n" + name);
  for (const road of site.roads.filter((r) => r.name === name)) {
    const pts = road.path.filter((p) => p[0] < 900 && p[0] > -1200 && p[1] > -1300 && p[1] < -400);
    if (!pts.length) continue;
    const text = pts.map((p) => `${p[0].toFixed(0)},${p[1].toFixed(0)}`).join(" ");
    console.log(`half ${road.halfWidthFeet || road.displayHalfWidthFeet} ${text}`);
  }
}
