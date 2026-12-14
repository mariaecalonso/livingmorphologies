import { readFileSync } from "node:fs";
const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const roads = site.roads.filter((road) => road.elevated && road.path.length >= 2);
const ids = [7, 17, 30, 31, 35, 32];
for (const id of ids) {
  const road = roads[id];
  console.log(`\n#${id} ${road.name} ${road.kind} display ${road.displayHalfWidthFeet}`);
  road.path.forEach((point, index) => {
    const half = road.halfWidthFeet?.[index];
    const shift = road.centerShiftFeet?.[index];
    const deck = road.deckFeet?.[index];
    console.log(`${String(index).padStart(2)} ${point[0].toFixed(0).padStart(6)},${point[1].toFixed(0).padStart(7)}  half ${half == null ? "-" : half.toFixed(1).padStart(5)}  shift ${shift == null ? "-" : shift.toFixed(1).padStart(6)}  deck ${deck == null ? "null" : deck.toFixed(1)}`);
  });
}
