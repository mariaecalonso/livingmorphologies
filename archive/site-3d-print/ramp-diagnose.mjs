import { readFileSync } from "node:fs";
const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const saved = JSON.parse(readFileSync("C:/Users/renat/AppData/Local/Temp/site-crop-c-west/crop-comparison.json", "utf8"));
const frame = saved.options.four96;
const roads = site.roads.filter((road) => road.elevated && road.path.length >= 2);

function fill(road) {
  const raw = road.deckFeet || [];
  const known = [];
  for (let i = 0; i < road.path.length; i += 1) if (typeof raw[i] === "number") known.push(i);
  const along = [0];
  for (let i = 1; i < road.path.length; i += 1) along.push(along[i - 1] + Math.hypot(road.path[i][0] - road.path[i - 1][0], road.path[i][1] - road.path[i - 1][1]));
  const deck = road.path.map((_, index) => {
    if (typeof raw[index] === "number") return raw[index];
    const previous = known.filter((item) => item < index).at(-1);
    const next = known.find((item) => item > index);
    if (previous == null) return raw[next];
    if (next == null) return raw[previous];
    const span = along[next] - along[previous] || 1;
    return raw[previous] * (1 - (along[index] - along[previous]) / span) + raw[next] * ((along[index] - along[previous]) / span);
  });
  return { along, deck, known, raw };
}

function inside(point) {
  return point[0] > frame.minX - 30 && point[0] < frame.maxX + 30 && point[1] > frame.minZ - 30 && point[1] < -420 && point[1] < frame.maxZ + 30;
}

const kept = [];
roads.forEach((road, id) => {
  if (!road.path.some(inside)) return;
  const info = fill(road);
  const finite = info.deck.filter((value) => typeof value === "number");
  if (!finite.length || Math.max(...finite) - Math.min(...finite) < 6 && road.kind !== "ramp") return;
  kept.push({ id, road, ...info });
});

for (const item of kept) {
  const road = item.road;
  const angles = [];
  for (let i = 1; i < road.path.length - 1; i += 1) {
    const a = road.path[i - 1];
    const b = road.path[i];
    const c = road.path[i + 1];
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const bc = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
    const dot = ((b[0] - a[0]) / ab) * ((c[0] - b[0]) / bc) + ((b[1] - a[1]) / ab) * ((c[1] - b[1]) / bc);
    const turn = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
    if (turn > 25) angles.push(`${i}:${turn.toFixed(0)}°`);
  }
  const half = road.halfWidthFeet || [];
  const jumps = [];
  for (let i = 1; i < half.length; i += 1) if (Math.abs(half[i] - half[i - 1]) > 3) jumps.push(`${i - 1}→${i} ${half[i - 1].toFixed(1)}→${half[i].toFixed(1)}`);
  const flags = [];
  for (let k = 1; k < item.known.length - 1; k += 1) {
    const index = item.known[k];
    const previous = item.known[k - 1];
    const next = item.known[k + 1];
    const span = item.along[next] - item.along[previous] || 1;
    const mix = (item.along[index] - item.along[previous]) / span;
    const expected = item.raw[previous] * (1 - mix) + item.raw[next] * mix;
    const delta = item.raw[index] - expected;
    if (Math.abs(delta) >= 6) flags.push(`i${index} ${item.raw[index].toFixed(1)} vs ${expected.toFixed(1)} (${delta.toFixed(1)} ft) at ${road.path[index][0].toFixed(0)},${road.path[index][1].toFixed(0)}`);
  }
  const start = road.path[0];
  const end = road.path.at(-1);
  console.log(`\n#${item.id} ${road.name} ${road.kind} half ${road.displayHalfWidthFeet} pts ${road.path.length}`);
  console.log(`  start ${start[0].toFixed(1)},${start[1].toFixed(1)} deck ${item.deck[0]?.toFixed?.(1)} end ${end[0].toFixed(1)},${end[1].toFixed(1)} deck ${item.deck.at(-1)?.toFixed?.(1)}`);
  if (angles.length) console.log("  sharp", angles.join(" "));
  if (jumps.length) console.log("  width", jumps.join(" "));
  if (flags.length) console.log("  FLAG", flags.join(" | "));
}

console.log("\n-- gaps --");
for (const left of kept) {
  for (const endIndex of [0, left.road.path.length - 1]) {
    const point = left.road.path[endIndex];
    if (!inside(point)) continue;
    const other = endIndex === 0 ? 1 : left.road.path.length - 2;
    const outward = [point[0] - left.road.path[other][0], point[1] - left.road.path[other][1]];
    const olen = Math.hypot(...outward) || 1;
    let best = null;
    for (const right of kept) {
      if (right === left) continue;
      for (let i = 1; i < right.road.path.length; i += 1) {
        const a = right.road.path[i - 1];
        const b = right.road.path[i];
        const abx = b[0] - a[0];
        const abz = b[1] - a[1];
        const span = abx * abx + abz * abz || 1;
        let t = ((point[0] - a[0]) * abx + (point[1] - a[1]) * abz) / span;
        t = Math.max(0, Math.min(1, t));
        const qx = a[0] + abx * t;
        const qz = a[1] + abz * t;
        const distance = Math.hypot(qx - point[0], qz - point[1]);
        if (distance > 90) continue;
        const ahead = ((qx - point[0]) * outward[0] + (qz - point[1]) * outward[1]) / (distance * olen || 1);
        if (!best || distance < best.distance) best = { distance, ahead, name: right.road.name, kind: right.road.kind, t };
      }
    }
    if (best) console.log(`#${left.id} ${endIndex === 0 ? "start" : "end"} → ${best.name} ${best.kind} ${best.distance.toFixed(1)} ft ahead ${best.ahead.toFixed(2)}`);
  }
}
