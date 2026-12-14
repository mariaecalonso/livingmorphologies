import { readFileSync } from "node:fs";

const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const saved = JSON.parse(readFileSync("C:/Users/renat/AppData/Local/Temp/site-crop-c-west/crop-comparison.json", "utf8"));
const crop = saved.options.four96;
const PLATE = 230;
const tileFeetX = (crop.maxX - crop.minX) / 2;
const tileFeetZ = (crop.maxZ - crop.minZ) / 2;
const frame = { minX: crop.minX, maxX: crop.minX + tileFeetX, minZ: crop.minZ, maxZ: crop.minZ + tileFeetZ };
const mm = PLATE / tileFeetX;

const roads = [];
for (const road of site.roads) {
  if (road.elevated && (road.deckFeet || []).some((value) => typeof value === "number")) continue;
  const local = road.path.map((point) => [(point[0] - frame.minX) * mm, (point[1] - frame.minZ) * mm]);
  const inside = local.some((point, index) => {
    const next = local[index + 1];
    if (!next) return point[0] > 0 && point[0] < PLATE && point[1] > 0 && point[1] < PLATE;
    return point[0] < PLATE && next[0] > 0 && point[1] < PLATE && next[1] > 0;
  });
  if (!inside) continue;
  const half = road.halfWidthFeet?.length ? road.halfWidthFeet : road.path.map(() => road.displayHalfWidthFeet || 18);
  const full = half.map((value) => value * 2);
  roads.push({
    name: road.name || "Unnamed",
    kind: road.kind,
    points: local.length,
    fullFt: [Math.min(...full).toFixed(1), Math.max(...full).toFixed(1)],
    fullMm: [(Math.min(...full) * mm).toFixed(2), (Math.max(...full) * mm).toFixed(2)],
  });
}
roads.sort((a, b) => a.name.localeCompare(b.name));
console.log("grade roads touching southwest tile", roads.length);
for (const road of roads) console.log(`${road.name} ${road.kind || ""} ${road.points} pts full ${road.fullFt[0]}-${road.fullFt[1]} ft / ${road.fullMm[0]}-${road.fullMm[1]} mm`);

function readStl(file) {
  const data = readFileSync(file);
  const count = data.readUInt32LE(80);
  const verts = [];
  for (let i = 0; i < count; i += 1) {
    const at = 84 + i * 50 + 12;
    for (let v = 0; v < 3; v += 1) {
      const p = at + v * 12;
      verts.push([data.readFloatLE(p), data.readFloatLE(p + 4), data.readFloatLE(p + 8)]);
    }
  }
  return verts;
}

const folder = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models/B-4-plates-1-96";
for (const [col, row] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
  const verts = readStl(`${folder}/tile-r${row}-c${col}.stl`);
  const odd = [];
  for (const [x, y, z] of verts) {
    const outside = x < -0.2 || y < -0.2 || x > PLATE + 0.2 || y > PLATE + 0.2;
    const tab = (x > PLATE - 1.5 && x < PLATE + 3.2 && z < 2.6) || (y > PLATE - 1.5 && y < PLATE + 3.2 && z < 2.6);
    const socket = (x < 0.2 && z < 2.7) || (y < 0.2 && z < 2.7);
    if (outside && !tab && !socket) odd.push([x, y, z]);
    if (!outside && (x < 1.2 || y < 1.2 || x > PLATE - 1.2 || y > PLATE - 1.2) && z > 4.2 && z < 12) odd.push([x, y, z]);
  }
  const clusters = new Map();
  for (const [x, y, z] of odd) {
    const key = `${Math.round(x / 4)}:${Math.round(y / 4)}`;
    const item = clusters.get(key) || { n: 0, x: 0, y: 0, z: 0 };
    item.n += 1;
    item.x += x;
    item.y += y;
    item.z = Math.max(item.z, z);
    clusters.set(key, item);
  }
  console.log(`\ntile r${row}c${col} edge anomalies ${odd.length}`);
  for (const item of [...clusters.values()].sort((a, b) => b.n - a.n).slice(0, 8)) {
    console.log(`  n=${item.n} at ${(item.x / item.n).toFixed(1)}, ${(item.y / item.n).toFixed(1)} z<=${item.z.toFixed(2)}`);
  }
}
