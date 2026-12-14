import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Module from "manifold-3d";
import JSZip from "jszip";

const root = dirname(fileURLToPath(import.meta.url));
const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const saved = JSON.parse(readFileSync("C:/Users/renat/AppData/Local/Temp/site-crop-c-west/crop-comparison.json", "utf8"));
const wasm = await Module();
wasm.setup();
const { Manifold, CrossSection } = wasm;

const PLATE = 230;
const BASE = 4;
const configs = [
  { id: "A", folder: "A-4-plates-1-64", label: "4 plates, 1/64", key: "four64", cols: 2, rows: 2, denom: 64, phantomWest: false },
  { id: "B", folder: "B-4-plates-1-96", label: "4 plates, 1/96", key: "four96", cols: 2, rows: 2, denom: 96, phantomWest: false },
  { id: "C", folder: "C-6-plates-1-64", label: "6 plates, 1/64", key: "six", cols: 2, rows: 3, denom: 64, phantomWest: true },
  { id: "D", folder: "D-9-plates-1-64", label: "9 plates, 1/64", key: "nine", cols: 3, rows: 3, denom: 64, phantomWest: false, copySixFrom: "C" },
];

function clipPoly(poly, box) {
  const edges = [
    [(p) => p[0] >= box.minX, (a, b) => { const t = (box.minX - a[0]) / (b[0] - a[0] || 1e-12); return [box.minX, a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[0] <= box.maxX, (a, b) => { const t = (box.maxX - a[0]) / (b[0] - a[0] || 1e-12); return [box.maxX, a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[1] >= box.minY, (a, b) => { const t = (box.minY - a[1]) / (b[1] - a[1] || 1e-12); return [a[0] + t * (b[0] - a[0]), box.minY]; }],
    [(p) => p[1] <= box.maxY, (a, b) => { const t = (box.maxY - a[1]) / (b[1] - a[1] || 1e-12); return [a[0] + t * (b[0] - a[0]), box.maxY]; }],
  ];
  return edges.reduce((current, [inside, cut]) => {
    if (current.length < 3) return [];
    const next = [];
    for (let i = 0; i < current.length; i += 1) {
      const a = current[i];
      const b = current[(i + 1) % current.length];
      const ain = inside(a);
      const bin = inside(b);
      if (ain && bin) next.push(b);
      else if (ain && !bin) next.push(cut(a, b));
      else if (!ain && bin) { next.push(cut(a, b)); next.push(b); }
    }
    return next;
  }, poly.map((point) => [point[0], point[1]]));
}

function clean(poly) {
  const out = [];
  for (const point of poly) {
    const previous = out[out.length - 1];
    if (!previous || Math.hypot(point[0] - previous[0], point[1] - previous[1]) > 0.02) out.push(point);
  }
  if (out.length > 2 && Math.hypot(out[0][0] - out.at(-1)[0], out[0][1] - out.at(-1)[1]) < 0.02) out.pop();
  for (const point of out) {
    if (Math.abs(point[0]) < 0.01) point[0] = 0;
    if (Math.abs(point[0] - PLATE) < 0.01) point[0] = PLATE;
    if (Math.abs(point[1]) < 0.01) point[1] = 0;
    if (Math.abs(point[1] - PLATE) < 0.01) point[1] = PLATE;
  }
  return out;
}

function area(poly) {
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

function ccw(poly) {
  const copy = poly.map((point) => [point[0], point[1]]);
  if (area(copy) < 0) copy.reverse();
  return copy;
}

function clipLine(a, b, box) {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const checks = [[-dx, a[0] - box.minX], [dx, box.maxX - a[0]], [-dy, a[1] - box.minY], [dy, box.maxY - a[1]]];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  if (t1 - t0 < 1e-8) return null;
  return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]];
}

function ribbon(path, half, shift = []) {
  if (path.length < 2) return null;
  const left = [];
  const right = [];
  for (let i = 0; i < path.length; i += 1) {
    const previous = path[Math.max(0, i - 1)];
    const next = path[Math.min(path.length - 1, i + 1)];
    let dx = next[0] - previous[0];
    let dy = next[1] - previous[1];
    const length = Math.hypot(dx, dy) || 1;
    dx /= length;
    dy /= length;
    const nx = -dy;
    const ny = dx;
    const width = half[Math.min(i, half.length - 1)] || 8;
    const offset = shift[Math.min(i, shift.length - 1)] || 0;
    const cx = path[i][0] + nx * offset;
    const cy = path[i][1] + ny * offset;
    left.push([cx + nx * width, cy + ny * width]);
    right.push([cx - nx * width, cy - ny * width]);
  }
  return left.concat(right.reverse());
}

function coastX(z) {
  const path = site.coastline.path;
  let best = null;
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1];
    const b = path[i];
    if ((z - a[1]) * (z - b[1]) > 0) continue;
    const span = b[1] - a[1];
    if (Math.abs(span) < 1e-9) continue;
    const x = a[0] + ((z - a[1]) / span) * (b[0] - a[0]);
    if (best == null || x < best) best = x;
  }
  return best;
}

function waterPoly(frame, toLocal) {
  const samples = [frame.minZ];
  for (const point of site.coastline.path) {
    if (point[1] > frame.minZ && point[1] < frame.maxZ) samples.push(point[1]);
  }
  samples.push(frame.maxZ);
  samples.sort((a, b) => a - b);
  const chain = [];
  for (const z of samples) {
    const x = coastX(z);
    if (x == null) continue;
    const local = toLocal(x, z);
    chain.push([Math.min(PLATE, Math.max(0, local[0])), local[1]]);
  }
  if (chain.length < 2) return [];
  const east = chain.some((point) => point[0] < PLATE - 0.5);
  if (!east && chain.every((point) => point[0] <= 0)) return [[[0, 0], [PLATE, 0], [PLATE, PLATE], [0, PLATE]]];
  if (chain.every((point) => point[0] >= PLATE - 0.2)) return [];
  const poly = chain.concat([[PLATE, chain.at(-1)[1]], [PLATE, chain[0][1]]]);
  return [ccw(clean(clipPoly(poly, { minX: 0, minY: 0, maxX: PLATE, maxY: PLATE })))].filter((ring) => ring.length >= 3 && Math.abs(area(ring)) > 4);
}

function extrude(rings, height, z0) {
  const usable = rings.filter((ring) => ring.length >= 3 && Math.abs(area(ring)) > 1);
  if (!usable.length || height <= 0) return null;
  try {
    const solid = new CrossSection(usable).extrude(height);
    return z0 ? solid.translate(0, 0, z0) : solid;
  } catch {
    return null;
  }
}

function keep(solid) {
  return solid || null;
}

function writeStl(mesh, file) {
  const stride = mesh.numProp;
  const count = mesh.triVerts.length / 3;
  const buffer = Buffer.alloc(84 + count * 50);
  buffer.write("Living Morphologies site tile", 0);
  buffer.writeUInt32LE(count, 80);
  let offset = 84;
  const position = (index) => {
    const start = index * stride;
    return [mesh.vertProperties[start], mesh.vertProperties[start + 1], mesh.vertProperties[start + 2]];
  };
  for (let triangle = 0; triangle < count; triangle += 1) {
    const a = position(mesh.triVerts[triangle * 3]);
    const b = position(mesh.triVerts[triangle * 3 + 1]);
    const c = position(mesh.triVerts[triangle * 3 + 2]);
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    buffer.writeFloatLE(nx, offset);
    buffer.writeFloatLE(ny, offset + 4);
    buffer.writeFloatLE(nz, offset + 8);
    for (const vertex of [a, b, c]) {
      offset += 12;
      buffer.writeFloatLE(vertex[0], offset);
      buffer.writeFloatLE(vertex[1], offset + 4);
      buffer.writeFloatLE(vertex[2], offset + 8);
    }
    offset += 14;
  }
  writeFileSync(file, buffer);
}

function meshXml(mesh, id, name) {
  const stride = mesh.numProp;
  const vertices = [];
  const count = mesh.vertProperties.length / stride;
  for (let index = 0; index < count; index += 1) {
    const start = index * stride;
    vertices.push(`<vertex x="${mesh.vertProperties[start]}" y="${mesh.vertProperties[start + 1]}" z="${mesh.vertProperties[start + 2]}"/>`);
  }
  const triangles = [];
  for (let index = 0; index < mesh.triVerts.length; index += 3) {
    triangles.push(`<triangle v1="${mesh.triVerts[index]}" v2="${mesh.triVerts[index + 1]}" v3="${mesh.triVerts[index + 2]}"/>`);
  }
  return `<object id="${id}" type="model" name="${name}"><mesh><vertices>${vertices.join("")}</vertices><triangles>${triangles.join("")}</triangles></mesh></object>`;
}

function keysFor(col, row, cols, rows, phantomWest) {
  const slots = [];
  const tabs = [];
  const along = [68, 158];
  const addSlot = (axis) => {
    for (const at of along) {
      if (axis === "west") slots.push([ -0.05, at - 7.2, 0.5, 3.25, 14.4, 2.05 ]);
      if (axis === "south") slots.push([ at - 7.2, -0.05, 0.5, 14.4, 3.25, 2.05 ]);
    }
  };
  const addTab = (axis) => {
    for (const at of along) {
      if (axis === "east") tabs.push([ PLATE - 1.4, at - 7, 0.6, 4.4, 14, 1.8 ]);
      if (axis === "north") tabs.push([ at - 7, PLATE - 1.4, 0.6, 14, 4.4, 1.8 ]);
    }
  };
  if (row > 0) addSlot("south");
  if (col > 0 || (phantomWest && col === 0)) addSlot("west");
  if (row < rows - 1) addTab("north");
  if (col < cols - 1) addTab("east");
  return { slots, tabs };
}

function anchor(solid, depth = 0) {
  const pieces = solid.decompose();
  if (pieces.length <= 1 || depth > 4) {
    for (const piece of pieces) piece.delete();
    return solid;
  }
  const ties = [];
  for (const piece of pieces) {
    const box = piece.boundingBox();
    piece.delete();
    if (box.min[2] <= 0.15) continue;
    let x = Math.min(box.min[0], PLATE - 3);
    let y = Math.min(box.min[1], PLATE - 3);
    let w = Math.max(3, box.max[0] - x);
    let h = Math.max(3, box.max[1] - y);
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    w = Math.min(w, PLATE - x);
    h = Math.min(h, PLATE - y);
    if (w < 0.4 || h < 0.4) continue;
    ties.push(Manifold.cube([w, h, Math.max(0.4, box.max[2] - 3)]).translate(x, y, 3));
  }
  if (!ties.length) return solid;
  const next = Manifold.union([solid, ...ties]);
  solid.delete();
  for (const tie of ties) tie.delete();
  return anchor(next, depth + 1);
}

function buildTile(frame, mmPerFoot, neighbors) {
  const toLocal = (x, z) => [(x - frame.minX) * mmPerFoot, (z - frame.minZ) * mmPerFoot];
  const plate = { minX: 0, minY: 0, maxX: PLATE, maxY: PLATE };
  const parts = [];
  const notes = [];
  let base = Manifold.cube([PLATE, PLATE, BASE]);
  const water = waterPoly(frame, toLocal);
  if (water.length) {
    const cut = extrude(water, 1.15, BASE - 0.8);
    if (cut) {
      const next = base.subtract(cut);
      base.delete();
      cut.delete();
      base = next;
    }
  }
  const grade = [];
  const decks = [];
  for (const road of site.roads) {
    const path = road.path;
    let hit = false;
    for (const point of path) {
      if (point[0] > frame.minX - 80 && point[0] < frame.maxX + 80 && point[1] > frame.minZ - 80 && point[1] < frame.maxZ + 80) hit = true;
    }
    if (!hit) continue;
    const half = (road.halfWidthFeet && road.halfWidthFeet.length ? road.halfWidthFeet : path.map(() => road.displayHalfWidthFeet || 18)).map((value) => value * mmPerFoot);
    const shift = (road.centerShiftFeet || []).map((value) => value * mmPerFoot);
    const local = path.map((point) => toLocal(point[0], point[1]));
    for (let index = 1; index < local.length; index += 1) {
      const deckA = road.deckFeet?.[index - 1] || 0;
      const deckB = road.deckFeet?.[index] || 0;
      const deckFeet = (deckA + deckB) / 2;
      const shape = ribbon([local[index - 1], local[index]], [half[index - 1] || half.at(-1), half[index] || half.at(-1)], [shift[index - 1] || 0, shift[index] || 0]);
      if (!shape) continue;
      const clipped = ccw(clean(clipPoly(shape, plate)));
      if (clipped.length < 3 || Math.abs(area(clipped)) < 1) continue;
      if (deckFeet * mmPerFoot > 2.2) {
        const top = BASE + deckFeet * mmPerFoot;
        decks.push({ ring: clipped, bottom: Math.max(BASE, top - 2), top });
        const mid = [(local[index - 1][0] + local[index][0]) / 2, (local[index - 1][1] + local[index][1]) / 2];
        if (mid[0] > 2 && mid[0] < PLATE - 2 && mid[1] > 2 && mid[1] < PLATE - 2 && top > BASE + 2.4) {
          decks.push({ pier: true, x: mid[0] - 1.3, y: mid[1] - 1.3, height: top - BASE });
        }
      } else grade.push(clipped);
    }
  }
  if (grade.length) {
    const roads = extrude(grade, BASE + 0.45 - 3, 3);
    if (roads) parts.push(roads);
  }
  for (const deck of decks) {
    if (deck.pier) {
      parts.push(Manifold.cube([2.6, 2.6, deck.height]).translate(deck.x, deck.y, BASE));
    } else {
      const slab = extrude([deck.ring], deck.top - deck.bottom, deck.bottom - 0.05);
      if (slab) parts.push(slab);
    }
  }
  let tallest = { feet: 0, name: "", mm: BASE };
  let splitBuildings = 0;
  for (const building of site.buildings) {
    if (!building.heightFeet) continue;
    const local = building.ring.map((point) => toLocal(point[0], point[1]));
    const bounds = local.reduce((box, point) => ({
      minX: Math.min(box.minX, point[0]), maxX: Math.max(box.maxX, point[0]),
      minY: Math.min(box.minY, point[1]), maxY: Math.max(box.maxY, point[1]),
    }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
    if (bounds.maxX < 0 || bounds.minX > PLATE || bounds.maxY < 0 || bounds.minY > PLATE) continue;
    const crosses = bounds.minX < -0.2 || bounds.maxX > PLATE + 0.2 || bounds.minY < -0.2 || bounds.maxY > PLATE + 0.2;
    const ring = ccw(clean(clipPoly(local, plate)));
    if (ring.length < 3 || Math.abs(area(ring)) < 1.5) continue;
    if (crosses) splitBuildings += 1;
    const height = building.heightFeet * mmPerFoot;
    const solid = extrude([ring], height + BASE - 3, 3);
    if (solid) parts.push(solid);
    if (building.heightFeet > tallest.feet) tallest = { feet: building.heightFeet, name: building.name || String(building.id), mm: BASE + height };
  }
  const parcel = [];
  const ring = site.site.ring;
  for (let index = 1; index <= ring.length; index += 1) {
    const a = toLocal(ring[index - 1][0], ring[index - 1][1]);
    const b = toLocal(ring[index % ring.length][0], ring[index % ring.length][1]);
    const segment = clipLine(a, b, plate);
    if (!segment) continue;
    const dx = segment[1][0] - segment[0][0];
    const dy = segment[1][1] - segment[0][1];
    const length = Math.hypot(dx, dy);
    if (length < 0.4) continue;
    const nx = -dy / length * 0.45;
    const ny = dx / length * 0.45;
    parcel.push(ccw([[segment[0][0] + nx, segment[0][1] + ny], [segment[1][0] + nx, segment[1][1] + ny], [segment[1][0] - nx, segment[1][1] - ny], [segment[0][0] - nx, segment[0][1] - ny]]));
  }
  if (parcel.length) {
    const outline = extrude(parcel.map((line) => clean(clipPoly(line, plate))).filter((line) => line.length >= 3), BASE + 0.55 - 3, 3);
    if (outline) parts.push(outline);
  }
  const { slots, tabs } = keysFor(neighbors.col, neighbors.row, neighbors.cols, neighbors.rows, neighbors.phantomWest);
  for (const [x, y, z, sx, sy, sz] of slots) {
    const cutter = Manifold.cube([sx, sy, sz]).translate(x, y, z);
    const next = base.subtract(cutter);
    base.delete();
    cutter.delete();
    base = next;
  }
  for (const [x, y, z, sx, sy, sz] of tabs) parts.push(Manifold.cube([sx, sy, sz]).translate(x, y, z));
  parts.unshift(base);
  const usable = parts.filter(Boolean);
  let solid = usable.length === 1 ? usable[0] : Manifold.union(usable);
  for (const part of usable) if (part !== solid) part.delete();
  solid = anchor(solid);
  const status = solid.status();
  const pieces = solid.decompose();
  const box = solid.boundingBox();
  const mesh = solid.getMesh();
  const record = {
    status,
    pieces: pieces.length,
    volumeMm3: Number(solid.volume().toFixed(1)),
    triangles: mesh.triVerts.length / 3,
    sizeMm: {
      x: Number((box.max[0] - box.min[0]).toFixed(2)),
      y: Number((box.max[1] - box.min[1]).toFixed(2)),
      z: Number((box.max[2] - box.min[2]).toFixed(2)),
    },
    bbox: { min: box.min.map((value) => Number(value.toFixed(2))), max: box.max.map((value) => Number(value.toFixed(2))) },
    tallest,
    splitBuildings,
    bedFit: box.max[0] - box.min[0] <= 256 && box.max[1] - box.min[1] <= 256 && box.max[2] <= 256 && box.min[0] >= -1 && box.min[1] >= -1,
    notes,
  };
  for (const piece of pieces) piece.delete();
  solid.delete();
  return { mesh, record };
}

function svgFor(config, frame) {
  const width = frame.maxX - frame.minX;
  const depth = frame.maxZ - frame.minZ;
  const project = (x, z, y = 0) => {
    const dx = (x - frame.minX) / config.denom;
    const dz = (z - frame.minZ) / config.denom;
    return [(dx - dz) * 0.866, (dx + dz) * 0.5 - y / config.denom];
  };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const x of [frame.minX, frame.maxX]) for (const z of [frame.minZ, frame.maxZ]) for (const y of [0, 8 * config.denom]) {
    const point = project(x, z, y);
    minX = Math.min(minX, point[0]);
    maxX = Math.max(maxX, point[0]);
    minY = Math.min(minY, point[1]);
    maxY = Math.max(maxY, point[1]);
  }
  const scale = Math.min(760 / (maxX - minX), 520 / (maxY - minY));
  const map = (x, z, y = 0) => {
    const point = project(x, z, y);
    return [40 + (point[0] - minX) * scale, 560 - (point[1] - minY) * scale];
  };
  const path = (ring, y) => ring.map((point, index) => {
    const mapped = map(point[0], point[1], y);
    return `${index ? "L" : "M"}${mapped[0].toFixed(1)} ${mapped[1].toFixed(1)}`;
  }).join(" ") + "Z";
  const buildings = site.buildings.filter((building) => building.heightFeet).map((building) => {
    const ring = clipPoly(building.ring, { minX: frame.minX, minY: frame.minZ, maxX: frame.maxX, maxY: frame.maxZ });
    return ring.length >= 3 ? `<path d="${path(ring, building.heightFeet)}" fill="${building.heightSource === "estimated" ? "#6a5348" : "#c77e5f"}" stroke="#111" stroke-width="0.4"/>` : "";
  }).join("");
  let seams = "";
  for (let col = 1; col < config.cols; col += 1) {
    const x = frame.minX + width * col / config.cols;
    const a = map(x, frame.minZ, 1);
    const b = map(x, frame.maxZ, 1);
    seams += `<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke="${config.id === "D" && col === 1 ? "#c77e5f" : "#49d7de"}" stroke-dasharray="5 3"/>`;
  }
  for (let row = 1; row < config.rows; row += 1) {
    const z = frame.minZ + depth * row / config.rows;
    const a = map(frame.minX, z, 1);
    const b = map(frame.maxX, z, 1);
    seams += `<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke="#49d7de" stroke-dasharray="5 3"/>`;
  }
  const marker = path([[frame.maxX - 48, frame.minZ + 70], [frame.maxX - 16, frame.minZ + 70], [frame.maxX - 16, frame.minZ + 102], [frame.maxX - 48, frame.minZ + 102]], 45);
  return `<svg viewBox="0 0 860 600"><rect width="860" height="600" fill="#000"/><path d="${path([[frame.minX, frame.minZ], [frame.maxX, frame.minZ], [frame.maxX, frame.maxZ], [frame.minX, frame.maxZ]], 0)}" fill="#101010" stroke="#333"/>${buildings}<path d="${path(site.site.ring, 2)}" fill="none" stroke="#49d7de"/>${seams}<path d="${marker}" fill="#49d7de"/><text x="24" y="28" fill="#49d7de" font-family="Arial" font-size="16">${config.label}</text><text x="24" y="50" fill="#cfcfcf" font-family="Arial" font-size="13">45 ft = ${(45 / config.denom).toFixed(2)} in</text></svg>`;
}

const report = { source: "C:/Users/renat/AppData/Local/Temp/site-crop-c-west/crop-comparison.json", savedAt: saved.savedAt, crops: saved.options, configs: [] };
const meshesFor3mf = {};

for (const config of configs) {
  const crop = saved.options[config.key];
  const frame = { minX: crop.minX, maxX: crop.maxX, minZ: crop.minZ, maxZ: crop.maxZ };
  const tileFeetX = (frame.maxX - frame.minX) / config.cols;
  const tileFeetZ = (frame.maxZ - frame.minZ) / config.rows;
  const mmPerFoot = PLATE / tileFeetX;
  const folder = join(root, config.folder);
  mkdirSync(folder, { recursive: true });
  const tiles = [];
  const generatedCols = config.copySixFrom ? [0] : [...Array(config.cols).keys()];
  for (const col of generatedCols) {
    for (let row = 0; row < config.rows; row += 1) {
      const tileFrame = {
        minX: frame.minX + tileFeetX * col,
        maxX: frame.minX + tileFeetX * (col + 1),
        minZ: frame.minZ + tileFeetZ * row,
        maxZ: frame.minZ + tileFeetZ * (row + 1),
      };
      const name = `tile-r${row}-c${col}.stl`;
      process.stdout.write(`${config.id} ${name}\n`);
      const built = buildTile(tileFrame, mmPerFoot, { col, row, cols: config.cols, rows: config.rows, phantomWest: config.phantomWest });
      const file = join(folder, name);
      writeStl(built.mesh, file);
      meshesFor3mf[`${config.id}:${name}`] = built.mesh;
      tiles.push({ file: name, col, row, copiedFrom: null, frameFeet: tileFrame, ...built.record });
    }
  }
  if (config.copySixFrom) {
    for (let col = 0; col < 2; col += 1) {
      for (let row = 0; row < 3; row += 1) {
        const source = join(root, "C-6-plates-1-64", `tile-r${row}-c${col}.stl`);
        const name = `tile-r${row}-c${col + 1}.stl`;
        copyFileSync(source, join(folder, name));
        tiles.push({ file: name, col: col + 1, row, copiedFrom: `C-6-plates-1-64/tile-r${row}-c${col}.stl`, identicalToSource: true });
      }
    }
  }
  writeFileSync(join(folder, "assembly-preview.svg"), svgFor(config, frame));
  report.configs.push({
    id: config.id,
    folder,
    scale: `1/${config.denom} in = 1 ft-0 in`,
    plates: `${config.cols} x ${config.rows}`,
    cropFeet: frame,
    plateBodyMm: PLATE,
    mmPerFoot: Number(mmPerFoot.toFixed(6)),
    height45FtInches: Number((45 / config.denom).toFixed(3)),
    tiles,
  });
}

for (const config of report.configs) {
  for (const tile of config.tiles) {
    if (!tile.copiedFrom) continue;
    const local = readFileSync(join(config.folder, tile.file));
    const source = readFileSync(join(root, tile.copiedFrom));
    tile.sha256 = createHash("sha256").update(local).digest("hex");
    tile.sourceSha256 = createHash("sha256").update(source).digest("hex");
    tile.bytesIdentical = tile.sha256 === tile.sourceSha256;
  }
}

async function write3mf(config) {
  const zip = new JSZip();
  const objects = [];
  const items = [];
  let id = 1;
  for (const tile of config.tiles) {
    const sourceName = tile.copiedFrom ? tile.copiedFrom.split("/").pop() : tile.file;
    const sourceKey = tile.copiedFrom ? `C:${sourceName}` : `${config.id}:${tile.file}`;
    const used = meshesFor3mf[sourceKey];
    if (!used) continue;
    objects.push(meshXml(used, id, tile.file.replace(".stl", "")));
    items.push(`<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${tile.col * PLATE} ${tile.row * PLATE} 0"/>`);
    id += 1;
  }
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">${config.id} site model</metadata><resources>${objects.join("")}</resources><build>${items.join("")}</build></model>`;
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`);
  zip.folder("3D").file("3dmodel.model", model);
  const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  writeFileSync(join(config.folder, `${config.id}-assembly.3mf`), bytes);
}

for (const config of report.configs) await write3mf(config);
for (const mesh of Object.values(meshesFor3mf)) {
  /* meshes are plain data, nothing to free */
}
writeFileSync(join(root, "fabrication-report.json"), JSON.stringify(report, null, 2));
const pages = report.configs.map((config) => `<section><img src="${config.id === "A" ? "A-4-plates-1-64" : config.id === "B" ? "B-4-plates-1-96" : config.id === "C" ? "C-6-plates-1-64" : "D-9-plates-1-64"}/assembly-preview.svg" alt="${config.id}"></section>`).join("");
writeFileSync(join(root, "previews.html"), `<!doctype html><html><head><meta charset="utf-8"><title>Site model assemblies</title><style>body{margin:0;background:#000;color:#e8e8e8;font-family:Arial}main{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:12px}img{width:100%;background:#000}</style></head><body><main>${pages}</main></body></html>`);
console.log("done", report.configs.map((config) => config.id + ":" + config.tiles.length).join(" "));
