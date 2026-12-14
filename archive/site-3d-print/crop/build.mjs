import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const outDir = "C:/Users/renat/AppData/Local/Temp/site-crop-c-west";
mkdirSync(outDir, { recursive: true });
const parcel = site.site.ring;
const coast = site.coastline.path.filter((point) => point[0] > 150 && point[0] < 600);
const minZ = -1075;
const maxZ = 665;
const options = [
  { id: "1", title: "Minimal water", bay: "1.00 in of bay", feet: 64, recommend: true },
  { id: "2", title: "Balanced water", bay: "2.00 in of bay", feet: 128, recommend: false },
  { id: "3", title: "More water", bay: "3.00 in of bay", feet: 192, recommend: false },
].map((option) => {
  const maxX = 255.89 + option.feet;
  return { ...option, frame: { minX: maxX - 1160, maxX, minZ, maxZ } };
});

function boundsOf(ring) {
  const bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const [x, z] of ring) {
    bounds.minX = Math.min(bounds.minX, x);
    bounds.maxX = Math.max(bounds.maxX, x);
    bounds.minZ = Math.min(bounds.minZ, z);
    bounds.maxZ = Math.max(bounds.maxZ, z);
  }
  return bounds;
}
function overlaps(bounds, frame) {
  return !(bounds.maxX < frame.minX || bounds.minX > frame.maxX || bounds.maxZ < frame.minZ || bounds.minZ > frame.maxZ);
}
function inside(bounds, frame) {
  return bounds.minX >= frame.minX && bounds.maxX <= frame.maxX && bounds.minZ >= frame.minZ && bounds.maxZ <= frame.maxZ;
}
function draw(ring, map, close = false) {
  const path = ring.map((point, index) => `${index ? "L" : "M"}${map.x(point[0]).toFixed(1)} ${map.y(point[1]).toFixed(1)}`).join(" ");
  return close ? `${path} Z` : path;
}
function mapper(frame, width, height) {
  return {
    x: (value) => ((value - frame.minX) / (frame.maxX - frame.minX)) * width,
    y: (value) => ((frame.maxZ - value) / (frame.maxZ - frame.minZ)) * height,
  };
}
function clipPoly(poly, insideEdge, cut) {
  const out = [];
  for (let index = 0; index < poly.length; index += 1) {
    const current = poly[index];
    const next = poly[(index + 1) % poly.length];
    const currentIn = insideEdge(current);
    const nextIn = insideEdge(next);
    if (currentIn && nextIn) out.push(next);
    else if (currentIn && !nextIn) out.push(cut(current, next));
    else if (!currentIn && nextIn) {
      out.push(cut(current, next));
      out.push(next);
    }
  }
  return out;
}
function clipFrame(poly, frame) {
  const edges = [
    { inside: (point) => point[0] >= frame.minX, cut: (a, b) => { const t = (frame.minX - a[0]) / (b[0] - a[0] || 1e-9); return [frame.minX, a[1] + t * (b[1] - a[1])]; } },
    { inside: (point) => point[0] <= frame.maxX, cut: (a, b) => { const t = (frame.maxX - a[0]) / (b[0] - a[0] || 1e-9); return [frame.maxX, a[1] + t * (b[1] - a[1])]; } },
    { inside: (point) => point[1] >= frame.minZ, cut: (a, b) => { const t = (frame.minZ - a[1]) / (b[1] - a[1] || 1e-9); return [a[0] + t * (b[0] - a[0]), frame.minZ]; } },
    { inside: (point) => point[1] <= frame.maxZ, cut: (a, b) => { const t = (frame.maxZ - a[1]) / (b[1] - a[1] || 1e-9); return [a[0] + t * (b[0] - a[0]), frame.maxZ]; } },
  ];
  return edges.reduce((current, edge) => (current.length ? clipPoly(current, edge.inside, edge.cut) : []), poly.map((point) => [point[0], point[1]]));
}

function plan(option) {
  const width = 300;
  const height = 450;
  const { frame } = option;
  const map = mapper(frame, width, height);
  const buildings = site.buildings
    .filter((building) => overlaps(boundsOf(building.ring), frame))
    .map((building) => `<path d="${draw(building.ring, map, true)}" fill="${building.heightSource === "osm-height" ? "#c77e5f" : "#6a5348"}" stroke="#111" stroke-width="0.35"/>`)
    .join("");
  const roads = site.roads
    .filter((road) => overlaps(boundsOf(road.path), frame))
    .map((road) => `<path d="${draw(road.path, map)}" fill="none" stroke="${road.kind === "causeway" || road.kind === "expressway" ? "#d2d2d2" : "#6e6e6e"}" stroke-width="${road.kind === "causeway" || road.kind === "expressway" ? 1.4 : 0.6}"/>`)
    .join("");
  const shore = coast.filter((point) => point[1] > frame.minZ && point[1] < frame.maxZ);
  const shoreX = shore.length ? Math.min(...shore.map((point) => point[0])) : 250;
  const water = draw([[shoreX, frame.minZ], [frame.maxX, frame.minZ], [frame.maxX, frame.maxZ], [shoreX, frame.maxZ]], map, true);
  const seamX = frame.minX + 580;
  const seamZ = [frame.minZ + 580, frame.minZ + 1160];
  const plates = `<line x1="${map.x(seamX).toFixed(1)}" y1="0" x2="${map.x(seamX).toFixed(1)}" y2="${height}"/>${seamZ.map((z) => `<line x1="0" y1="${map.y(z).toFixed(1)}" x2="${width}" y2="${map.y(z).toFixed(1)}"/>`).join("")}`;
  return `<path d="${water}" fill="#14383c"/>${shore.length ? `<path d="${draw(shore, map)}" fill="none" stroke="#49d7de" stroke-width="1.1"/>` : ""}${roads}${buildings}<path d="${draw([[frame.minX, frame.minZ], [frame.maxX, frame.minZ], [frame.maxX, frame.maxZ], [frame.minX, frame.maxZ]], map, true)}" fill="none" stroke="#f4f4f4" stroke-width="1.3"/><path d="${draw(parcel, map, true)}" fill="none" stroke="#49d7de" stroke-width="1.5"/><g stroke="#49d7de" stroke-width="0.8" stroke-dasharray="4 3">${plates}</g>`;
}

function axon(option) {
  const width = 460;
  const height = 440;
  const { frame } = option;
  const denom = 64;
  const cos = Math.cos(Math.PI / 6);
  const sin = Math.sin(Math.PI / 6);
  const project = (x, z, y = 0) => [((x - z) / denom) * cos, ((x + z) / denom) * sin - y / denom];
  const solids = site.buildings.flatMap((building) => {
    if (building.heightFeet == null) return [];
    const ring = clipFrame(building.ring, frame);
    if (ring.length < 3) return [];
    return [{ ring, height: building.heightFeet, tagged: building.heightSource === "osm-height" }];
  });
  const head = 8 * denom;
  const corners = [[frame.minX, frame.minZ], [frame.maxX, frame.minZ], [frame.maxX, frame.maxZ], [frame.minX, frame.maxZ]];
  const samples = corners.flatMap(([x, z]) => [project(x, z, 0), project(x, z, head)]);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of samples) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const scale = Math.min((width - 20) / (maxX - minX), (height - 20) / (maxY - minY));
  const mapPoint = (x, z, y = 0) => {
    const [px, py] = project(x, z, y);
    return [10 + (px - minX) * scale, height - 10 - (py - minY) * scale];
  };
  const ringPath = (ring, y) => `${ring.map(([x, z], index) => {
    const [px, py] = mapPoint(x, z, y);
    return `${index ? "L" : "M"}${px.toFixed(1)} ${py.toFixed(1)}`;
  }).join(" ")} Z`;
  const faces = solids.flatMap((solid) => {
    const sides = solid.ring.map((start, index) => {
      const end = solid.ring[(index + 1) % solid.ring.length];
      return { kind: "side", solid, start, end, depth: (start[0] + end[0] + start[1] + end[1]) / denom };
    });
    return [...sides, { kind: "top", solid, depth: solid.ring.reduce((sum, [x, z]) => sum + x + z, 0) / denom }];
  }).sort((a, b) => b.depth - a.depth);
  const faceMarkup = faces.map((face) => {
    if (face.kind === "top") return `<path d="${ringPath(face.solid.ring, face.solid.height)}" fill="${face.solid.tagged ? "#c77e5f" : "#6a5348"}" stroke="#111" stroke-width="0.25"/>`;
    const [a, b] = [mapPoint(face.start[0], face.start[1], 0), mapPoint(face.end[0], face.end[1], 0)];
    const [c, d] = [mapPoint(face.end[0], face.end[1], face.solid.height), mapPoint(face.start[0], face.start[1], face.solid.height)];
    return `<path d="M${a[0].toFixed(1)} ${a[1].toFixed(1)} L${b[0].toFixed(1)} ${b[1].toFixed(1)} L${c[0].toFixed(1)} ${c[1].toFixed(1)} L${d[0].toFixed(1)} ${d[1].toFixed(1)} Z" fill="${face.solid.tagged ? "#8d5b49" : "#4a3b34"}" stroke="#111" stroke-width="0.2"/>`;
  }).join("");
  const seamX = frame.minX + 580;
  const seamZ = [frame.minZ + 580, frame.minZ + 1160];
  const seam = (x1, z1, x2, z2) => {
    const [a, b] = [mapPoint(x1, z1, 1), mapPoint(x2, z2, 1)];
    return `<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke="#49d7de" stroke-width="0.7" stroke-dasharray="4 3"/>`;
  };
  const markerX = frame.maxX - 52;
  const markerZ = -180;
  const marker = ringPath([[markerX, markerZ], [markerX + 36, markerZ], [markerX + 36, markerZ + 36], [markerX, markerZ + 36]], 45);
  return `<path d="${ringPath(corners, 0)}" fill="#101010" stroke="#333"/>${faceMarkup}<path d="${ringPath(parcel, 2)}" fill="none" stroke="#49d7de" stroke-width="1.1"/>${seam(seamX, frame.minZ, seamX, frame.maxZ)}${seamZ.map((z) => seam(frame.minX, z, frame.maxX, z)).join("")}<path d="${marker}" fill="#49d7de"/>`;
}

for (const option of options) {
  console.log(`\n${option.id} x ${option.frame.minX.toFixed(1)}..${option.frame.maxX.toFixed(1)} parcel ${inside(boundsOf(parcel), option.frame)}`);
  for (const building of site.buildings) {
    const bounds = boundsOf(building.ring);
    if (!overlaps(bounds, option.frame)) continue;
    console.log(inside(bounds, option.frame) ? "IN " : "CUT", building.name || "unnamed", building.id, building.heightFeet, building.heightSource);
  }
}

const css = `
  html,body{margin:0;background:#000;color:#e8e8e8;font-family:Arial,sans-serif}
  .board{width:1920px;height:560px;box-sizing:border-box;padding:14px 18px 10px;display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px}
  .col{display:grid;grid-template-rows:96px 1fr;min-width:0}
  .kicker{font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#49d7de;margin:0}
  h1{font-size:20px;font-weight:500;letter-spacing:.03em;text-transform:uppercase;margin:2px 0 4px}
  .rank{display:inline-block;border:1px solid #c77e5f;color:#c77e5f;font-size:10px;letter-spacing:.12em;text-transform:uppercase;padding:2px 6px;margin-left:8px}
  p{font-size:13px;line-height:1.28;margin:0;color:#cfcfcf}
  .frame{border:1px solid #2a2a2a;position:relative;min-height:0}
  svg{width:100%;height:100%;display:block;background:#000}
  .tag{position:absolute;left:8px;bottom:6px;font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:#9a9a9a}
`;
function column(option, body, caption, view) {
  return `<div class="col"><div><p class="kicker">Crop C · ${option.id}${option.recommend ? "<span class=\"rank\">Recommended</span>" : ""}</p><h1>${option.title}</h1><p>1/64 in = 1 ft-0 in. Same north and south as Crop C. ${option.bay}, measured east of the parcel.</p></div><div class="frame"><svg viewBox="0 0 ${view.width} ${view.height}" role="img">${body}</svg><div class="tag">${caption}</div></div></div>`;
}
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Crop C water shifts</title><style>${css}</style></head><body>
<section class="board" id="board-top">${options.map((option) => column(option, plan(option), "Top. Six plates. Cyan outline is the parcel.", { width: 300, height: 450 })).join("")}</section>
<section class="board" id="board-axon">${options.map((option) => column(option, axon(option), "Axon. Same camera. Cyan block is 45 ft.", { width: 460, height: 440 })).join("")}</section>
</body></html>`;
writeFileSync(`${outDir}/index.html`, html);
console.log("bytes", html.length);
