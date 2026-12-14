import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const outDir = "C:/Users/renat/AppData/Local/Temp/site-crop-c-west";
mkdirSync(outDir, { recursive: true });
const round = (value) => Math.round(value * 10) / 10;
const ringOf = (ring) => ring.map(([x, z]) => [round(x), round(z)]);
const data = {
  parcel: ringOf(site.site.ring),
  coast: ringOf(site.coastline.path.filter((point) => point[0] > 120 && point[0] < 700)),
  buildings: site.buildings.map((building) => ({
    id: building.id,
    name: building.name || "",
    height: building.heightFeet,
    tagged: building.heightSource === "osm-height" || building.heightSource === "osm-levels",
    source: building.heightSource,
    ring: ringOf(building.ring),
  })),
  roads: site.roads.map((road) => ({
    name: road.name || "",
    major: road.kind === "causeway" || road.kind === "expressway",
    path: ringOf(road.path),
  })),
};

const tile64 = (230 / 25.4) * 64;
const saved = JSON.parse(readFileSync(`${outDir}/crop-selection.json`, "utf8"));
const sixMinX = saved.minX;
const sixMinZ = saved.minZ;
const options = [
  { id: "four64", title: "4 plates · 1/64", note: "Drag this crop on its own.", draggable: true, denom: 64, cols: 2, rows: 2, width: tile64 * 2, depth: tile64 * 2, minX: 255.89 + 64 - tile64 * 2, minZ: -720, inches: "18.11 × 18.11 in", height: "45 ft = 0.70 in", feet: "1,159 × 1,159 ft" },
  { id: "four96", title: "4 plates · 1/96", note: "Same ground as the nine plates.", draggable: false, denom: 96, cols: 2, rows: 2, width: tile64 * 3, depth: tile64 * 3, minX: sixMinX - tile64, minZ: sixMinZ, inches: "18.11 × 18.11 in", height: "45 ft = 0.47 in", feet: "1,739 × 1,739 ft" },
  { id: "six", title: "6 plates · 1/64", note: "Drag this crop. Your saved position is the start.", draggable: true, denom: 64, cols: 2, rows: 3, width: tile64 * 2, depth: tile64 * 3, minX: sixMinX, minZ: sixMinZ, inches: "18.11 × 27.17 in", height: "45 ft = 0.70 in", feet: "1,159 × 1,739 ft" },
  { id: "nine", title: "9 plates · 1/64", note: "The six plates stay put. Three plates are added on the west.", draggable: false, denom: 64, cols: 3, rows: 3, width: tile64 * 3, depth: tile64 * 3, minX: sixMinX - tile64, minZ: sixMinZ, inches: "27.17 × 27.17 in", height: "45 ft = 0.70 in", feet: "1,739 × 1,739 ft" },
];

const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Four site-model configurations</title>
<style>
  html,body{margin:0;background:#000;color:#e8e8e8;font-family:Arial,sans-serif}
  header{padding:14px 18px 8px;border-bottom:1px solid #2a2a2a;display:flex;gap:24px;align-items:flex-end}
  h1{font-size:18px;font-weight:500;letter-spacing:.08em;text-transform:uppercase;margin:0}
  header p{margin:4px 0 0;font-size:12px;color:#9a9a9a;max-width:920px;line-height:1.35}
  button{background:#000;color:#49d7de;border:1px solid #49d7de;letter-spacing:.12em;text-transform:uppercase;font-size:12px;padding:8px 12px;cursor:pointer;margin-left:auto}
  main{display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:10px}
  section{border:1px solid #2a2a2a;min-width:0;display:grid;grid-template-rows:auto 460px 380px 220px}
  .kicker{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#49d7de;margin:0}
  h2{font-size:16px;font-weight:500;letter-spacing:.04em;text-transform:uppercase;margin:2px 0 4px}
  .meta{font-size:12px;color:#cfcfcf;line-height:1.35;padding:8px 10px 0}
  .coords{font-size:12px;letter-spacing:.04em;color:#49d7de}
  svg{width:100%;height:100%;display:block;background:#000}
  ul{list-style:none;margin:0;padding:8px 10px 12px;overflow:auto;font-size:11px;line-height:1.35;color:#cfcfcf}
  li.cut{color:#c77e5f}
  li.out{color:#6e6e6e}
</style>
</head>
<body>
<header>
  <div>
    <h1>Four configurations</h1>
    <p>Drag the 4-plate 1/64 crop and the 6-plate crop. The 9-plate window keeps those six plates and adds one column on the west. The 4-plate 1/96 window uses that same ground. A 45 ft mass is 0.70 in at 1/64 and 0.47 in at 1/96. The six-plate start is the crop already saved.</p>
  </div>
  <button id="save" type="button">Save these positions</button>
</header>
<main id="board"></main>
<script>
const DATA = ${JSON.stringify(data)};
const OPTIONS = ${JSON.stringify(options)};
const TILE = ${tile64};
const watchRoads = ["MacArthur Causeway", "I 395", "Herald Plaza", "Northeast 15th Street", "North Bayshore Drive", "Venetian Way", "Northeast 14th Street"];

function pathOf(ring, close) {
  return ring.map((point, index) => (index ? "L" : "M") + point[0].toFixed(1) + " " + (-point[1]).toFixed(1)).join(" ") + (close ? " Z" : "");
}
function viewFor(option) {
  const frame = frameOf(option);
  return { minX: frame.minX - 380, maxX: frame.maxX + 380, minZ: frame.minZ - 260, maxZ: frame.maxZ + 260 };
}
function bounds(ring) {
  const box = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const [x, z] of ring) {
    box.minX = Math.min(box.minX, x); box.maxX = Math.max(box.maxX, x);
    box.minZ = Math.min(box.minZ, z); box.maxZ = Math.max(box.maxZ, z);
  }
  return box;
}
function overlaps(box, frame) {
  return !(box.maxX < frame.minX || box.minX > frame.maxX || box.maxZ < frame.minZ || box.minZ > frame.maxZ);
}
function inside(box, frame) {
  return box.minX >= frame.minX && box.maxX <= frame.maxX && box.minZ >= frame.minZ && box.maxZ <= frame.maxZ;
}
function frameOf(option) {
  return { minX: option.minX, maxX: option.minX + option.width, minZ: option.minZ, maxZ: option.minZ + option.depth };
}
function clip(poly, frame) {
  const edges = [
    [(p) => p[0] >= frame.minX, (a, b) => { const t = (frame.minX - a[0]) / (b[0] - a[0] || 1e-9); return [frame.minX, a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[0] <= frame.maxX, (a, b) => { const t = (frame.maxX - a[0]) / (b[0] - a[0] || 1e-9); return [frame.maxX, a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[1] >= frame.minZ, (a, b) => { const t = (frame.minZ - a[1]) / (b[1] - a[1] || 1e-9); return [a[0] + t * (b[0] - a[0]), frame.minZ]; }],
    [(p) => p[1] <= frame.maxZ, (a, b) => { const t = (frame.maxZ - a[1]) / (b[1] - a[1] || 1e-9); return [a[0] + t * (b[0] - a[0]), frame.maxZ]; }],
  ];
  return edges.reduce((current, [test, cut]) => {
    if (!current.length) return [];
    const out = [];
    for (let i = 0; i < current.length; i += 1) {
      const a = current[i];
      const b = current[(i + 1) % current.length];
      const ain = test(a);
      const bin = test(b);
      if (ain && bin) out.push(b);
      else if (ain && !bin) out.push(cut(a, b));
      else if (!ain && bin) { out.push(cut(a, b)); out.push(b); }
    }
    return out;
  }, poly.map((point) => [point[0], point[1]]));
}
function roadHits(path, frame) {
  for (let i = 0; i < path.length; i += 1) {
    const [x, z] = path[i];
    if (x >= frame.minX && x <= frame.maxX && z >= frame.minZ && z <= frame.maxZ) return true;
    if (!i) continue;
    const [x0, z0] = path[i - 1];
    if (Math.max(x0, x) < frame.minX || Math.min(x0, x) > frame.maxX || Math.max(z0, z) < frame.minZ || Math.min(z0, z) > frame.maxZ) continue;
    return true;
  }
  return false;
}
function baseMap(view) {
  const roads = DATA.roads.map((road) => '<path d="' + pathOf(road.path, false) + '" fill="none" stroke="' + (road.major ? "#d2d2d2" : "#5e5e5e") + '" stroke-width="' + (road.major ? 16 : 6) + '"/>').join("");
  const buildings = DATA.buildings.map((building) => '<path d="' + pathOf(building.ring, true) + '" fill="' + (building.tagged ? "#c77e5f" : "#6a5348") + '" stroke="#111" stroke-width="2"/>').join("");
  const water = '<rect x="250" y="' + (-view.maxZ).toFixed(1) + '" width="' + (view.maxX - 250).toFixed(1) + '" height="' + (view.maxZ - view.minZ).toFixed(1) + '" fill="#14383c"/>';
  const coast = '<path d="' + pathOf(DATA.coast, false) + '" fill="none" stroke="#49d7de" stroke-width="8"/>';
  return water + coast + roads + buildings + '<path d="' + pathOf(DATA.parcel, true) + '" fill="none" stroke="#49d7de" stroke-width="8"/>';
}
function cropMarkup(option) {
  const frame = frameOf(option);
  const x0 = frame.minX;
  const x1 = frame.maxX;
  const y0 = -frame.maxZ;
  const y1 = -frame.minZ;
  const lines = [];
  for (let col = 1; col < option.cols; col += 1) {
    const x = frame.minX + (option.width * col) / option.cols;
    lines.push('<line x1="' + x.toFixed(1) + '" y1="' + y0.toFixed(1) + '" x2="' + x.toFixed(1) + '" y2="' + y1.toFixed(1) + '"/>');
  }
  for (let row = 1; row < option.rows; row += 1) {
    const y = -(frame.minZ + (option.depth * row) / option.rows);
    lines.push('<line x1="' + x0.toFixed(1) + '" y1="' + y.toFixed(1) + '" x2="' + x1.toFixed(1) + '" y2="' + y.toFixed(1) + '"/>');
  }
  let west = "";
  if (option.id === "nine") {
    const split = x0 + (x1 - x0) / 3;
    west = '<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + (split - x0).toFixed(1) + '" height="' + (y1 - y0).toFixed(1) + '" fill="#c77e5f" fill-opacity="0.18" stroke="#c77e5f" stroke-width="8" style="pointer-events:none"/>';
  }
  const cursor = option.draggable ? "grab" : "default";
  return '<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + (x1 - x0).toFixed(1) + '" height="' + (y1 - y0).toFixed(1) + '" fill="#49d7de" fill-opacity="0.08" stroke="#f4f4f4" stroke-width="10" style="cursor:' + cursor + '"/>'
    + west
    + '<g stroke="#49d7de" stroke-width="6" stroke-dasharray="28 16" style="pointer-events:none">' + lines.join("") + "</g>";
}
const AXON_COS = Math.cos(Math.PI / 6);
const AXON_SIN = Math.sin(Math.PI / 6);
const AXON_FIT = (() => {
  const width = (TILE * 3) / 64;
  const depth = (TILE * 3) / 64;
  const head = 8;
  let loX = Infinity, hiX = -Infinity, loY = Infinity, hiY = -Infinity;
  for (const x of [0, width]) for (const z of [0, depth]) for (const y of [0, head]) {
    const px = (x - z) * AXON_COS;
    const py = (x + z) * AXON_SIN - y;
    loX = Math.min(loX, px); hiX = Math.max(hiX, px);
    loY = Math.min(loY, py); hiY = Math.max(hiY, py);
  }
  return { loX, loY, scale: Math.min(540 / (hiX - loX), 720 / (hiY - loY)) };
})();
function drawAxon(option, svg) {
  const frame = frameOf(option);
  const denom = option.denom;
  const project = (x, z, y = 0) => [(((x - frame.minX) - (z - frame.minZ)) / denom) * AXON_COS, (((x - frame.minX) + (z - frame.minZ)) / denom) * AXON_SIN - y / denom];
  const corners = [[frame.minX, frame.minZ], [frame.maxX, frame.minZ], [frame.maxX, frame.maxZ], [frame.minX, frame.maxZ]];
  const pt = (x, z, y = 0) => {
    const p = project(x, z, y);
    return [24 + (p[0] - AXON_FIT.loX) * AXON_FIT.scale, 790 - (p[1] - AXON_FIT.loY) * AXON_FIT.scale];
  };
  const ringPath = (ring, y) => ring.map((point, index) => {
    const p = pt(point[0], point[1], y);
    return (index ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1);
  }).join(" ") + " Z";
  const solids = DATA.buildings.flatMap((building) => {
    if (building.height == null) return [];
    const ring = clip(building.ring, frame);
    return ring.length >= 3 ? [{ ring, height: building.height, tagged: building.tagged }] : [];
  });
  const faces = solids.flatMap((solid) => {
    const sides = solid.ring.map((start, index) => {
      const end = solid.ring[(index + 1) % solid.ring.length];
      return { kind: "side", solid, start, end, depth: start[0] + end[0] + start[1] + end[1] };
    });
    return sides.concat([{ kind: "top", solid, depth: solid.ring.reduce((sum, point) => sum + point[0] + point[1], 0) }]);
  }).sort((a, b) => b.depth - a.depth);
  const markup = faces.map((face) => {
    if (face.kind === "top") return '<path d="' + ringPath(face.solid.ring, face.solid.height) + '" fill="' + (face.solid.tagged ? "#c77e5f" : "#6a5348") + '" stroke="#111" stroke-width="0.3"/>';
    const a = pt(face.start[0], face.start[1], 0);
    const b = pt(face.end[0], face.end[1], 0);
    const c = pt(face.end[0], face.end[1], face.solid.height);
    const d = pt(face.start[0], face.start[1], face.solid.height);
    return '<path d="M' + [a, b, c, d].map((p) => p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" L") + ' Z" fill="' + (face.solid.tagged ? "#8d5b49" : "#4a3b34") + '" stroke="#111" stroke-width="0.2"/>';
  }).join("");
  const seam = (x1, z1, x2, z2, color) => {
    const a = pt(x1, z1, 1);
    const b = pt(x2, z2, 1);
    return '<line x1="' + a[0].toFixed(1) + '" y1="' + a[1].toFixed(1) + '" x2="' + b[0].toFixed(1) + '" y2="' + b[1].toFixed(1) + '" stroke="' + color + '" stroke-width="1.4" stroke-dasharray="5 3"/>';
  };
  let seams = "";
  for (let col = 1; col < option.cols; col += 1) {
    const x = frame.minX + (option.width * col) / option.cols;
    seams += seam(x, frame.minZ, x, frame.maxZ, option.id === "nine" && col === 1 ? "#c77e5f" : "#49d7de");
  }
  for (let row = 1; row < option.rows; row += 1) {
    const z = frame.minZ + (option.depth * row) / option.rows;
    seams += seam(frame.minX, z, frame.maxX, z, "#49d7de");
  }
  const markerZ = frame.minZ + 80;
  const marker = ringPath([[frame.maxX - 48, markerZ], [frame.maxX - 16, markerZ], [frame.maxX - 16, markerZ + 32], [frame.maxX - 48, markerZ + 32]], 45);
  svg.innerHTML = '<path d="' + ringPath(corners, 0) + '" fill="#101010" stroke="#333"/>' + markup
    + '<path d="' + ringPath(DATA.parcel, 2) + '" fill="none" stroke="#49d7de" stroke-width="1.4"/>'
    + seams + '<path d="' + marker + '" fill="#49d7de"/>';
}
function report(option, list) {
  const frame = frameOf(option);
  const parcelInside = DATA.parcel.every((point) => point[0] >= frame.minX && point[0] <= frame.maxX && point[1] >= frame.minZ && point[1] <= frame.maxZ);
  const lines = ['<li>' + (parcelInside ? "Parcel inside" : "Parcel outside") + "</li>"];
  const notable = DATA.buildings.filter((building) => building.name || building.height >= 90 || building.id === 8630120);
  const whole = [];
  const cut = [];
  const excluded = [];
  for (const building of notable) {
    const box = bounds(building.ring);
    const label = (building.name || "Unnamed tower") + ", " + building.height + " ft " + (building.tagged ? "tagged" : "estimated");
    if (inside(box, frame)) whole.push(label);
    else if (overlaps(box, frame)) cut.push(label);
    else if (building.name || building.id === 8630120) excluded.push(building.name || "Unnamed tower");
  }
  for (const label of whole) lines.push("<li>Whole · " + label + "</li>");
  for (const label of cut) lines.push('<li class="cut">Cut · ' + label + "</li>");
  if (excluded.length) lines.push('<li class="out">Excluded · ' + excluded.join("; ") + "</li>");
  for (const name of watchRoads) {
    const hit = DATA.roads.some((road) => road.name === name && roadHits(road.path, frame));
    lines.push('<li class="' + (hit ? "" : "out") + '">' + (hit ? "In model" : "Outside") + " · " + name + "</li>");
  }
  list.innerHTML = lines.join("");
}
function refresh(option, reframe) {
  const frame = frameOf(option);
  option.coords.textContent = "x " + frame.minX.toFixed(1) + " to " + frame.maxX.toFixed(1) + "    z " + frame.minZ.toFixed(1) + " to " + frame.maxZ.toFixed(1);
  if (reframe !== false) {
    const view = viewFor(option);
    option.plan.setAttribute("viewBox", view.minX.toFixed(1) + " " + (-view.maxZ).toFixed(1) + " " + (view.maxX - view.minX).toFixed(1) + " " + (view.maxZ - view.minZ).toFixed(1));
    option.ground.innerHTML = baseMap(view);
  }
  option.crop.innerHTML = cropMarkup(option);
  drawAxon(option, option.axon);
  report(option, option.list);
}
const board = document.getElementById("board");
for (const option of OPTIONS) {
  const section = document.createElement("section");
  section.innerHTML = '<div class="meta"><p class="kicker">' + option.feet + '</p><h2>' + option.title + '</h2><div>' + option.inches + ' · ' + option.height + '</div><div>' + option.note + '</div><div class="coords"></div></div>'
    + '<svg class="plan" viewBox="-2000 -1500 4000 3000"></svg>'
    + '<svg class="axon" viewBox="0 0 600 860"></svg>'
    + "<ul></ul>";
  board.appendChild(section);
  option.plan = section.querySelector(".plan");
  option.axon = section.querySelector(".axon");
  option.list = section.querySelector("ul");
  option.coords = section.querySelector(".coords");
  option.plan.innerHTML = '<g class="ground"></g><g class="crop"></g>';
  option.ground = option.plan.querySelector(".ground");
  option.crop = option.plan.querySelector(".crop");
  if (option.draggable) {
    option.plan.addEventListener("pointerdown", (event) => {
      if (!option.crop.contains(event.target)) return;
      option.plan.setPointerCapture(event.pointerId);
      const point = option.plan.createSVGPoint();
      point.x = event.clientX;
      point.y = event.clientY;
      const mapped = point.matrixTransform(option.plan.getScreenCTM().inverse());
      option.drag = { id: event.pointerId, x: mapped.x, z: -mapped.y, minX: option.minX, minZ: option.minZ };
    });
    option.plan.addEventListener("pointermove", (event) => {
      if (!option.drag || option.drag.id !== event.pointerId) return;
      const point = option.plan.createSVGPoint();
      point.x = event.clientX;
      point.y = event.clientY;
      const mapped = point.matrixTransform(option.plan.getScreenCTM().inverse());
      option.minX = option.drag.minX + (mapped.x - option.drag.x);
      option.minZ = option.drag.minZ + ((-mapped.y) - option.drag.z);
      if (option.id === "six") syncFollowers();
      refresh(option, false);
      if (option.id === "six") {
        refresh(byId("nine"), true);
        refresh(byId("four96"), true);
      }
    });
    option.plan.addEventListener("pointerup", () => {
      option.drag = null;
      if (option.id === "six") syncFollowers();
      refresh(option);
      if (option.id === "six") {
        refresh(byId("nine"));
        refresh(byId("four96"));
      }
    });
  }
  refresh(option);
}
function byId(id) { return OPTIONS.find((option) => option.id === id); }
function syncFollowers() {
  const six = byId("six");
  const nine = byId("nine");
  const four96 = byId("four96");
  nine.minX = six.minX - TILE;
  nine.minZ = six.minZ;
  four96.minX = nine.minX;
  four96.minZ = nine.minZ;
}
document.getElementById("save").addEventListener("click", async () => {
  const button = document.getElementById("save");
  const payload = { kind: "comparison", options: {} };
  for (const option of OPTIONS) {
    const frame = frameOf(option);
    payload.options[option.id] = {
      scale: "1/" + option.denom + " in = 1 ft-0 in",
      plates: option.cols + " x " + option.rows,
      ...frame,
      parcelInside: DATA.parcel.every((point) => point[0] >= frame.minX && point[0] <= frame.maxX && point[1] >= frame.minZ && point[1] <= frame.maxZ),
    };
  }
  button.disabled = true;
  const response = await fetch("/save-crop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  button.textContent = response.ok ? "Saved" : "Save failed";
  button.disabled = false;
  setTimeout(() => { button.textContent = "Save these positions"; }, 1600);
});
</script>
</body>
</html>`;

writeFileSync(`${outDir}/compare.html`, html);
console.log("bytes", html.length);
for (const option of options) {
  console.log(option.id, option.width.toFixed(1), option.depth.toFixed(1), "origin", option.minX.toFixed(1), option.minZ.toFixed(1));
}
