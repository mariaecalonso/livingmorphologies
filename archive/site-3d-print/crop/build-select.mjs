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
    name: building.name || "",
    height: building.heightFeet,
    tagged: building.heightSource === "osm-height",
    ring: ringOf(building.ring),
  })),
  roads: site.roads.map((road) => ({
    major: road.kind === "causeway" || road.kind === "expressway",
    path: ringOf(road.path),
  })),
};

const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Crop selection</title>
<style>
  html,body{margin:0;background:#000;color:#e8e8e8;font-family:Arial,sans-serif;height:100%}
  body{display:grid;grid-template-rows:auto 1fr}
  header{display:flex;gap:28px;align-items:flex-end;padding:14px 18px 10px;border-bottom:1px solid #2a2a2a}
  h1{font-size:18px;font-weight:500;letter-spacing:.08em;text-transform:uppercase;margin:0}
  p{margin:4px 0 0;font-size:12px;letter-spacing:.04em;color:#9a9a9a}
  .readout{display:flex;gap:18px;align-items:flex-end;margin-left:auto}
  .readout span{display:block;font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#8d8d8d}
  .readout strong{font-size:16px;font-weight:500}
  button{background:#000;color:#49d7de;border:1px solid #49d7de;letter-spacing:.12em;text-transform:uppercase;font-size:12px;padding:8px 12px;cursor:pointer}
  button:disabled{color:#666;border-color:#333}
  label.toggle{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#c77e5f;display:flex;gap:8px;align-items:center}
  #status{min-width:170px}
  #status.out{color:#c77e5f}
  main{display:grid;grid-template-columns:1.35fr .8fr;min-height:0}
  figure{margin:0;position:relative;min-height:0}
  svg{width:100%;height:100%;display:block;background:#000}
  figcaption{position:absolute;left:10px;bottom:8px;font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:#9a9a9a}
</style>
</head>
<body>
<header>
  <div>
    <h1>Crop selection</h1>
    <p>Drag the white rectangle anywhere. Size, scale, and the six plate lines stay locked. The orange outline is three more plates on the west.</p>
  </div>
  <div class="readout">
    <label class="toggle"><input id="nine" type="checkbox"> Show 9-plate west extension</label>
    <div><span>Print</span><strong id="size">18.11 × 27.17 in</strong></div>
    <div><span>Min X</span><strong id="minx">—</strong></div>
    <div><span>Max X</span><strong id="maxx">—</strong></div>
    <div><span>Min Z</span><strong id="minz">—</strong></div>
    <div><span>Max Z</span><strong id="maxz">—</strong></div>
    <div><span>Parcel</span><strong id="status">—</strong></div>
    <button id="save" type="button">Save crop selection</button>
  </div>
</header>
<main>
  <figure><svg id="plan" viewBox="-2300 -1500 3400 3200"></svg><figcaption>Top. Drag the white rectangle.</figcaption></figure>
  <figure><svg id="axon" viewBox="0 0 640 900"></svg><figcaption>Axon of the selected crop. Cyan block is 45 ft.</figcaption></figure>
</main>
<script>
const DATA = ${JSON.stringify(data)};
const TILE_FT = (230 / 25.4) * 64;
const WIDTH = TILE_FT * 2;
const DEPTH = TILE_FT * 3;
let minX = -840.11;
let minZ = -1075;
let showNine = false;
const plan = document.getElementById("plan");
const axon = document.getElementById("axon");
const view = { minX: -2300, maxX: 1100, minZ: -1700, maxZ: 1500 };

function sx(x) { return ((x - view.minX) / (view.maxX - view.minX)) * 3400 - 2300; }
function sy(z) { return ((view.maxZ - z) / (view.maxZ - view.minZ)) * 3200 - 1500; }
function pathOf(ring, close) {
  return ring.map((point, index) => (index ? "L" : "M") + sx(point[0]).toFixed(1) + " " + sy(point[1]).toFixed(1)).join(" ") + (close ? " Z" : "");
}
function cropMarkup() {
  const maxZ = minZ + DEPTH;
  const x0 = sx(minX);
  const x1 = sx(minX + WIDTH);
  const y0 = sy(maxZ);
  const y1 = sy(minZ);
  const seamX = sx(minX + TILE_FT);
  const seamsZ = [1, 2].map((step) => sy(minZ + TILE_FT * step));
  const plates = '<line x1="' + seamX.toFixed(1) + '" y1="' + y0.toFixed(1) + '" x2="' + seamX.toFixed(1) + '" y2="' + y1.toFixed(1) + '"/>' + seamsZ.map((y) => '<line x1="' + x0.toFixed(1) + '" y1="' + y.toFixed(1) + '" x2="' + x1.toFixed(1) + '" y2="' + y.toFixed(1) + '"/>').join("");
  const west = showNine
    ? '<rect x="' + sx(minX - TILE_FT).toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + (x0 - sx(minX - TILE_FT)).toFixed(1) + '" height="' + (y1 - y0).toFixed(1) + '" fill="#c77e5f" fill-opacity="0.08" stroke="#c77e5f" stroke-width="1.6" stroke-dasharray="7 4"/>'
      + seamsZ.map((y) => '<line x1="' + sx(minX - TILE_FT).toFixed(1) + '" y1="' + y.toFixed(1) + '" x2="' + x0.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="#c77e5f" stroke-width="1.1" stroke-dasharray="7 4"/>').join("")
    : "";
  return west
    + '<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + (x1 - x0).toFixed(1) + '" height="' + (y1 - y0).toFixed(1) + '" fill="#49d7de" fill-opacity="0.08" stroke="#f4f4f4" stroke-width="2"/>'
    + '<g stroke="#49d7de" stroke-width="1.2" stroke-dasharray="8 5" style="pointer-events:none">' + plates + "</g>";
}
function drawPlan() {
  const roads = DATA.roads.map((road) => '<path d="' + pathOf(road.path, false) + '" fill="none" stroke="' + (road.major ? "#d2d2d2" : "#5e5e5e") + '" stroke-width="' + (road.major ? 2.2 : 0.8) + '"/>').join("");
  const buildings = DATA.buildings.map((building) => '<path d="' + pathOf(building.ring, true) + '" fill="' + (building.tagged ? "#c77e5f" : "#6a5348") + '" stroke="#111" stroke-width="0.4"/>').join("");
  const coast = '<path d="' + pathOf(DATA.coast, false) + '" fill="none" stroke="#49d7de" stroke-width="1.4"/>';
  const water = '<rect x="' + sx(250) + '" y="' + sy(view.maxZ) + '" width="' + (sx(view.maxX) - sx(250)) + '" height="' + (sy(view.minZ) - sy(view.maxZ)) + '" fill="#14383c"/>';
  plan.innerHTML = water + coast + roads + buildings
    + '<path d="' + pathOf(DATA.parcel, true) + '" fill="none" stroke="#49d7de" stroke-width="2"/>'
    + '<g id="crop" style="cursor:grab">' + cropMarkup() + "</g>";
}
function clip(poly, frame) {
  const edges = [
    [(p) => p[0] >= frame.minX, (a, b) => { const t = (frame.minX - a[0]) / (b[0] - a[0] || 1e-9); return [frame.minX, a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[0] <= frame.maxX, (a, b) => { const t = (frame.maxX - a[0]) / (b[0] - a[0] || 1e-9); return [frame.maxX, a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[1] >= frame.minZ, (a, b) => { const t = (frame.minZ - a[1]) / (b[1] - a[1] || 1e-9); return [a[0] + t * (b[0] - a[0]), frame.minZ]; }],
    [(p) => p[1] <= frame.maxZ, (a, b) => { const t = (frame.maxZ - a[1]) / (b[1] - a[1] || 1e-9); return [a[0] + t * (b[0] - a[0]), frame.maxZ]; }],
  ];
  return edges.reduce((current, [inside, cut]) => {
    if (!current.length) return [];
    const out = [];
    for (let i = 0; i < current.length; i += 1) {
      const a = current[i];
      const b = current[(i + 1) % current.length];
      const ain = inside(a);
      const bin = inside(b);
      if (ain && bin) out.push(b);
      else if (ain && !bin) out.push(cut(a, b));
      else if (!ain && bin) { out.push(cut(a, b)); out.push(b); }
    }
    return out;
  }, poly.map((point) => [point[0], point[1]]));
}
function drawAxon() {
  const six = { minX, maxX: minX + WIDTH, minZ, maxZ: minZ + DEPTH };
  const frame = showNine ? { minX: minX - TILE_FT, maxX: six.maxX, minZ, maxZ: six.maxZ } : six;
  const denom = 64;
  const cos = Math.cos(Math.PI / 6);
  const sin = Math.sin(Math.PI / 6);
  const project = (x, z, y = 0) => [((x - z) / denom) * cos, ((x + z) / denom) * sin - y / denom];
  const corners = [[frame.minX, frame.minZ], [frame.maxX, frame.minZ], [frame.maxX, frame.maxZ], [frame.minX, frame.maxZ]];
  const head = 8 * denom;
  let loX = Infinity, hiX = -Infinity, loY = Infinity, hiY = -Infinity;
  for (const [x, z] of corners) for (const y of [0, head]) {
    const p = project(x, z, y);
    loX = Math.min(loX, p[0]); hiX = Math.max(hiX, p[0]);
    loY = Math.min(loY, p[1]); hiY = Math.max(hiY, p[1]);
  }
  const scale = Math.min(600 / (hiX - loX), 860 / (hiY - loY));
  const pt = (x, z, y = 0) => {
    const p = project(x, z, y);
    return [20 + (p[0] - loX) * scale, 880 - (p[1] - loY) * scale];
  };
  const ringPath = (ring, y) => ring.map((point, index) => {
    const p = pt(point[0], point[1], y);
    return (index ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1);
  }).join(" ") + " Z";
  const solids = DATA.buildings.flatMap((building) => {
    if (building.height == null) return [];
    const pieces = [{ ring: clip(building.ring, six), west: false }];
    if (showNine) pieces.push({ ring: clip(building.ring, { minX: frame.minX, maxX: six.minX, minZ, maxZ: six.maxZ }), west: true });
    return pieces.filter((piece) => piece.ring.length >= 3).map((piece) => ({ ring: piece.ring, height: building.height, tagged: building.tagged, west: piece.west }));
  });
  const faces = solids.flatMap((solid) => {
    const sides = solid.ring.map((start, index) => {
      const end = solid.ring[(index + 1) % solid.ring.length];
      return { kind: "side", solid, start, end, depth: start[0] + end[0] + start[1] + end[1] };
    });
    return sides.concat([{ kind: "top", solid, depth: solid.ring.reduce((sum, point) => sum + point[0] + point[1], 0) }]);
  }).sort((a, b) => b.depth - a.depth);
  const markup = faces.map((face) => {
    const topFill = face.solid.west ? "#8a5a42" : (face.solid.tagged ? "#c77e5f" : "#6a5348");
    const sideFill = face.solid.west ? "#5c4036" : (face.solid.tagged ? "#8d5b49" : "#4a3b34");
    if (face.kind === "top") return '<path d="' + ringPath(face.solid.ring, face.solid.height) + '" fill="' + topFill + '" stroke="#111" stroke-width="0.3"/>';
    const a = pt(face.start[0], face.start[1], 0);
    const b = pt(face.end[0], face.end[1], 0);
    const c = pt(face.end[0], face.end[1], face.solid.height);
    const d = pt(face.start[0], face.start[1], face.solid.height);
    return '<path d="M' + a[0].toFixed(1) + " " + a[1].toFixed(1) + " L" + b[0].toFixed(1) + " " + b[1].toFixed(1) + " L" + c[0].toFixed(1) + " " + c[1].toFixed(1) + " L" + d[0].toFixed(1) + " " + d[1].toFixed(1) + ' Z" fill="' + sideFill + '" stroke="#111" stroke-width="0.2"/>';
  }).join("");
  const seam = (x1, z1, x2, z2) => {
    const a = pt(x1, z1, 1);
    const b = pt(x2, z2, 1);
    return '<line x1="' + a[0].toFixed(1) + '" y1="' + a[1].toFixed(1) + '" x2="' + b[0].toFixed(1) + '" y2="' + b[1].toFixed(1) + '" stroke="#49d7de" stroke-width="1" stroke-dasharray="5 3"/>';
  };
  const z1 = minZ + TILE_FT;
  const z2 = minZ + TILE_FT * 2;
  const markerZ = minZ + 120;
  const marker = ringPath([[six.maxX - 48, markerZ], [six.maxX - 16, markerZ], [six.maxX - 16, markerZ + 32], [six.maxX - 48, markerZ + 32]], 45);
  const seams = [
    seam(minX + TILE_FT, frame.minZ, minX + TILE_FT, frame.maxZ),
    showNine ? seam(minX, frame.minZ, minX, frame.maxZ) : "",
    seam(frame.minX, z1, frame.maxX, z1),
    seam(frame.minX, z2, frame.maxX, z2),
  ].join("");
  axon.innerHTML = '<path d="' + ringPath(corners, 0) + '" fill="#101010" stroke="#333"/>' + markup
    + '<path d="' + ringPath(DATA.parcel, 2) + '" fill="none" stroke="#49d7de" stroke-width="1.3"/>'
    + seams
    + '<path d="' + marker + '" fill="#49d7de"/>';
}
function refresh() {
  const maxX = minX + WIDTH;
  const maxZ = minZ + DEPTH;
  const inside = DATA.parcel.every((point) => point[0] >= minX && point[0] <= maxX && point[1] >= minZ && point[1] <= maxZ);
  document.getElementById("minx").textContent = minX.toFixed(1);
  document.getElementById("maxx").textContent = maxX.toFixed(1);
  document.getElementById("minz").textContent = minZ.toFixed(1);
  document.getElementById("maxz").textContent = maxZ.toFixed(1);
  document.getElementById("size").textContent = showNine ? "27.17 × 27.17 in" : "18.11 × 27.17 in";
  const status = document.getElementById("status");
  status.textContent = inside ? "Inside" : "Outside";
  status.className = inside ? "" : "out";
  document.getElementById("crop").innerHTML = cropMarkup();
  drawAxon();
}
function feetAt(event) {
  const point = plan.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const mapped = point.matrixTransform(plan.getScreenCTM().inverse());
  return { x: mapped.x, z: -mapped.y };
}
let drag = null;
plan.addEventListener("pointerdown", (event) => {
  const crop = document.getElementById("crop");
  if (!crop || !crop.contains(event.target)) return;
  plan.setPointerCapture(event.pointerId);
  drag = { id: event.pointerId, start: feetAt(event), originX: minX, originZ: minZ };
});
plan.addEventListener("pointermove", (event) => {
  if (!drag || event.pointerId !== drag.id) return;
  const now = feetAt(event);
  minX = drag.originX + (now.x - drag.start.x);
  minZ = drag.originZ + (now.z - drag.start.z);
  refresh();
});
plan.addEventListener("pointerup", (event) => {
  if (drag && event.pointerId === drag.id) drag = null;
});
plan.addEventListener("pointercancel", () => { drag = null; });
document.getElementById("save").addEventListener("click", async () => {
  const button = document.getElementById("save");
  const maxX = minX + WIDTH;
  const maxZ = minZ + DEPTH;
  const parcelInside = DATA.parcel.every((point) => point[0] >= minX && point[0] <= maxX && point[1] >= minZ && point[1] <= maxZ);
  button.disabled = true;
  const response = await fetch("/save-crop", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      scale: "1/64 in = 1 ft-0 in",
      tileMillimeters: 230,
      six: { columns: 2, rows: 3, minX, maxX, minZ, maxZ, widthFeet: WIDTH, depthFeet: DEPTH },
      nine: { columns: 3, rows: 3, minX: minX - TILE_FT, maxX, minZ, maxZ, widthFeet: WIDTH + TILE_FT, depthFeet: DEPTH },
      parcelInside,
    }),
  });
  button.textContent = response.ok ? "Saved" : "Save failed";
  button.disabled = false;
  setTimeout(() => { button.textContent = "Save crop selection"; }, 1600);
});
document.getElementById("nine").addEventListener("change", (event) => {
  showNine = event.target.checked;
  refresh();
});
drawPlan();
refresh();
</script>
</body>
</html>`;

writeFileSync(`${outDir}/select.html`, html);
console.log("bytes", html.length);
