import { readFileSync } from "node:fs";

const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const crop = JSON.parse(readFileSync("C:/Users/renat/AppData/Local/Temp/site-crop-c-west/crop-comparison.json", "utf8"));
const frame = crop.options.four96;
const roads = site.roads.filter((road) => {
  const elevated = road.elevated || (road.deckFeet || []).some((value) => value > 8);
  if (!elevated) return false;
  return road.path.some((point) => point[0] > frame.minX - 40 && point[0] < frame.maxX + 40 && point[1] > frame.minZ - 40 && point[1] < frame.maxZ + 40);
});
for (const road of roads) {
  const decks = road.deckFeet || [];
  const inside = road.path.filter((point) => point[0] >= frame.minX && point[0] <= frame.maxX && point[1] >= frame.minZ && point[1] <= frame.maxZ);
  const values = decks.filter((value) => Number.isFinite(value));
  const min = values.length ? Math.min(...values) : null;
  const max = values.length ? Math.max(...values) : null;
  const zeros = values.filter((value) => value <= 1).length;
  console.log([
    road.name || "(unnamed)",
    road.kind || "",
    `pts ${road.path.length}`,
    `inside ${inside.length}`,
    `deck ${decks.length}`,
    `h ${min?.toFixed?.(1)}–${max?.toFixed?.(1)}`,
    `gradeSamples ${zeros}`,
    `half ${road.displayHalfWidthFeet}`,
    `elevated ${Boolean(road.elevated)}`,
  ].join(" | "));
}
console.log("---profiles---");
for (const road of roads) {
  const values = (road.deckFeet || []).filter((value) => Number.isFinite(value));
  if (!values.length || Math.max(...values) - Math.min(...values) < 8) continue;
  console.log("\n" + (road.name || "Unnamed") + " " + road.kind + " half " + road.displayHalfWidthFeet);
  road.path.forEach((point, index) => {
    const inside = point[0] >= frame.minX && point[0] <= frame.maxX && point[1] >= frame.minZ && point[1] <= frame.maxZ;
    console.log(`${index} ${point[0].toFixed(1)}, ${point[1].toFixed(1)} deck ${(road.deckFeet?.[index] ?? 0).toFixed(2)} ${inside ? "in" : "out"}`);
  });
}
