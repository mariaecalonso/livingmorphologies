import { mkdirSync, writeFileSync } from "node:fs";
import { tileParts, writeStl } from "./rebuild-option-b.mjs";
import { manifoldApi } from "./refine-ramps.mjs";

const { Manifold } = manifoldApi();
const RECESS = 0.5;
const built = tileParts(0, 0, { recessMm: RECESS });
const pieces = built.solid.decompose();
const box = built.solid.boundingBox();
console.log("status", built.solid.status(), "pieces", pieces.length, "mm", box.min.map((v) => v.toFixed(2)).join(","), "→", box.max.map((v) => v.toFixed(2)).join(","));
for (const piece of pieces) piece.delete();
if (built.solid.status() !== "NoError" || pieces.length !== 1) process.exit(1);

const folder = "B-road-study";
mkdirSync(folder, { recursive: true });
writeStl(built.solid.getMesh(), `${folder}/southwest-recessed.stl`);

function openAt(x, y) {
  const probe = Manifold.cube([0.6, 0.6, 0.25]).translate(x - 0.3, y - 0.3, 4 - RECESS + 0.05);
  const hit = built.solid.intersect(probe);
  const volume = hit.volume();
  hit.delete();
  probe.delete();
  return volume < 0.01;
}

const site = JSON.parse(await import("node:fs").then((fs) => fs.readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8")));
const saved = JSON.parse(await import("node:fs").then((fs) => fs.readFileSync("C:/Users/renat/AppData/Local/Temp/site-crop-c-west/crop-comparison.json", "utf8")));
const crop = saved.options.four96;
const tileFeet = (crop.maxX - crop.minX) / 2;
const mm = 230 / tileFeet;
const frame = { minX: crop.minX, maxX: crop.minX + tileFeet, minZ: crop.minZ, maxZ: crop.minZ + tileFeet };
const toLocal = (x, z) => [(x - frame.minX) * mm, (z - frame.minZ) * mm];

function segments(road) {
  const local = road.path.map((point) => toLocal(point[0], point[1]));
  const half = (road.halfWidthFeet?.length ? road.halfWidthFeet : road.path.map(() => road.displayHalfWidthFeet || 18)).map((value) => value * mm);
  const out = [];
  for (let index = 1; index < local.length; index += 1) out.push({ a: local[index - 1], b: local[index], half: (half[index - 1] + half[index]) / 2, name: road.name || "Unnamed" });
  return out;
}
const grade = site.roads.filter((road) => !(road.elevated && (road.deckFeet || []).some((value) => typeof value === "number"))).flatMap(segments);
function cross(p, q) {
  const r = [p.b[0] - p.a[0], p.b[1] - p.a[1]];
  const s = [q.b[0] - q.a[0], q.b[1] - q.a[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-8) return null;
  const t = ((q.a[0] - p.a[0]) * s[1] - (q.a[1] - p.a[1]) * s[0]) / den;
  const u = ((q.a[0] - p.a[0]) * r[1] - (q.a[1] - p.a[1]) * r[0]) / den;
  if (t < 0.08 || t > 0.92 || u < 0.08 || u > 0.92) return null;
  return [p.a[0] + r[0] * t, p.a[1] + r[1] * t];
}
const hits = [];
for (let i = 0; i < grade.length; i += 1) {
  for (let j = i + 1; j < grade.length; j += 1) {
    if (grade[i].name === grade[j].name) continue;
    const at = cross(grade[i], grade[j]);
    if (at) hits.push({ at, names: [grade[i].name, grade[j].name], kind: "cross" });
    for (const point of [grade[i].a, grade[i].b]) {
      const dx = grade[j].b[0] - grade[j].a[0];
      const dy = grade[j].b[1] - grade[j].a[1];
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((point[0] - grade[j].a[0]) * dx + (point[1] - grade[j].a[1]) * dy) / len2));
      const near = [grade[j].a[0] + dx * t, grade[j].a[1] + dy * t];
      const distance = Math.hypot(point[0] - near[0], point[1] - near[1]);
      if (distance < grade[i].half + grade[j].half + 1.5) hits.push({ at: [(point[0] + near[0]) / 2, (point[1] + near[1]) / 2], names: [grade[i].name, grade[j].name], kind: "meet", distance });
    }
  }
}
const unique = [];
for (const hit of hits) {
  if (hit.at[0] < 30 || hit.at[0] > 200 || hit.at[1] < 30 || hit.at[1] > 200) continue;
  if (unique.some((item) => Math.hypot(item.at[0] - hit.at[0], item.at[1] - hit.at[1]) < 12)) continue;
  hit.open = openAt(hit.at[0], hit.at[1]);
  unique.push(hit);
}
unique.sort((a, b) => a.at[1] - b.at[1]);
for (const hit of unique) console.log(`${hit.open ? "open" : "filled"} ${hit.kind} ${hit.names.join(" × ")} ${hit.at.map((v) => v.toFixed(1)).join(",")}`);

const edge = [20, 80, 140, 200];
let edgeOpen = 0;
let edgeChecked = 0;
for (const x of edge) {
  for (const y of [0.4, 229.6]) {
    edgeChecked += 1;
    if (openAt(x, y)) edgeOpen += 1;
  }
  for (const y of edge) {
    edgeChecked += 1;
    if (openAt(y === x ? 0.4 : x, x === y ? x : 229.6)) edgeOpen += 1;
  }
}
console.log("boundary probes", edgeChecked, "open", edgeOpen);

const focus = unique.find((hit) => hit.open && hit.at[1] < 140) || unique.find((hit) => hit.open) || unique[0];
writeFileSync(`${folder}/focus.json`, JSON.stringify({
  recessMm: RECESS,
  tile: "southwest r0 c0",
  focus: focus ? { x: focus.at[0], y: focus.at[1], names: focus.names, kind: focus.kind } : null,
  note: "Road surface is 0.5 mm below the block ground. Buildings and elevated ramps are unchanged.",
}, null, 2));
built.solid.delete();
console.log("focus", focus ? focus.names.join(" × ") : "none", focus ? focus.at.map((v) => v.toFixed(1)).join(",") : "");
