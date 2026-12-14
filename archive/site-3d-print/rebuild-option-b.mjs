import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fairedChainsFor, loftChain, manifoldApi } from "./refine-ramps.mjs";

const { Manifold, CrossSection } = manifoldApi();
const site = JSON.parse(await import("node:fs").then((fs) => fs.readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8")));
const saved = JSON.parse(await import("node:fs").then((fs) => fs.readFileSync("C:/Users/renat/AppData/Local/Temp/site-crop-c-west/crop-comparison.json", "utf8")));
const crop = saved.options.four96;
const PLATE = 230;
const BASE = 4;
const folder = "B-4-plates-1-96";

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
      else if (!ain && bin) next.push(cut(a, b), b);
    }
    return next;
  }, poly.map((point) => [point[0], point[1]]));
}
function clean(poly) {
  const out = [];
  for (const point of poly) {
    const previous = out.at(-1);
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
    if (Math.abs(p) < 1e-12) { if (q < 0) return null; }
    else {
      const t = q / p;
      if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; }
      else { if (t < t0) return null; if (t < t1) t1 = t; }
    }
  }
  if (t1 - t0 < 1e-8) return null;
  return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]];
}
function ribbon(path, half, shift = []) {
  const left = [];
  const right = [];
  for (let i = 0; i < path.length; i += 1) {
    const previous = path[Math.max(0, i - 1)];
    const next = path[Math.min(path.length - 1, i + 1)];
    let dx = next[0] - previous[0];
    let dy = next[1] - previous[1];
    const length = Math.hypot(dx, dy) || 1;
    dx /= length; dy /= length;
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
  let best = null;
  const path = site.coastline.path;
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
  const ring = ccw(clean(clipPoly(poly, { minX: 0, minY: 0, maxX: PLATE, maxY: PLATE })));
  return ring.length >= 3 && Math.abs(area(ring)) > 4 ? [ring] : [];
}

function extrude(rings, height, z0) {
  const usable = rings.filter((ring) => ring.length >= 3 && Math.abs(area(ring)) > 1);
  if (!usable.length || height <= 0) return null;
  try {
    const solid = new CrossSection(usable).extrude(height);
    return z0 ? solid.translate(0, 0, z0) : solid;
  } catch { return null; }
}
function keysFor(col, row) {
  const slots = [];
  const tabs = [];
  for (const at of [68, 158]) {
    if (row > 0) slots.push([at - 7.2, -0.05, 0.5, 14.4, 3.25, 2.05]);
    if (col > 0) slots.push([-0.05, at - 7.2, 0.5, 3.25, 14.4, 2.05]);
    if (row < 1) tabs.push([at - 7, PLATE - 1.4, 0.6, 14, 4.4, 1.8]);
    if (col < 1) tabs.push([PLATE - 1.4, at - 7, 0.6, 4.4, 14, 1.8]);
  }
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
export function writeStl(mesh, file) {
  const stride = mesh.numProp;
  const count = mesh.triVerts.length / 3;
  const buffer = Buffer.alloc(84 + count * 50);
  buffer.write("Option B site tile", 0);
  buffer.writeUInt32LE(count, 80);
  let offset = 84;
  const at = (index) => {
    const start = index * stride;
    return [mesh.vertProperties[start], mesh.vertProperties[start + 1], mesh.vertProperties[start + 2]];
  };
  for (let triangle = 0; triangle < count; triangle += 1) {
    const a = at(mesh.triVerts[triangle * 3]);
    const b = at(mesh.triVerts[triangle * 3 + 1]);
    const c = at(mesh.triVerts[triangle * 3 + 2]);
    let nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    let ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    let nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const length = Math.hypot(nx, ny, nz) || 1;
    buffer.writeFloatLE(nx / length, offset);
    buffer.writeFloatLE(ny / length, offset + 4);
    buffer.writeFloatLE(nz / length, offset + 8);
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

const MM = 25.4 / 96;
const bounds = { minX: crop.minX, maxX: crop.maxX, minZ: crop.minZ, maxZ: crop.maxZ };
const prepared = fairedChainsFor(bounds);
console.log("chains", prepared.chains.length, prepared.chains.map((chain) => `${chain[0].name || "Unnamed"}:${chain.length}`).join(" | "));
const solids = [];
const badSolids = [];
for (const chain of prepared.chains) {
  let solid;
  try { solid = loftChain(chain); }
  catch (error) { badSolids.push(`${chain[0].name}: ${error.message}`); continue; }
  if (solid.status() !== "NoError" || !(solid.volume() > 0)) {
    badSolids.push(`${chain[0].name}: ${solid.status()}`);
    solid.delete();
    continue;
  }
  solids.push({ solid, name: chain[0].name || "Unnamed", chain });
}

function pointInside(solid, x, y, z) {
  const probe = Manifold.cube([0.8, 0.8, 0.8]).translate(x - 0.4, y - 0.4, z - 0.4);
  const hit = solid.intersect(probe);
  const volume = hit.volume();
  hit.delete();
  probe.delete();
  return volume > 0.01;
}

const seatChecks = [];
for (const item of solids) {
  for (const frame of [item.chain[0], item.chain.at(-1)]) {
    if (!frame?.landed) continue;
    const x = (frame.cx - crop.minX) * MM;
    const y = (frame.cz - crop.minZ) * MM;
    const z = BASE + frame.deck * MM - 0.6;
    const covered = solids.some((other) => other !== item && pointInside(other.solid, x, y, z));
    seatChecks.push({ name: item.name, covered, x: frame.cx.toFixed(0), z: frame.cz.toFixed(0), deck: frame.deck.toFixed(1) });
  }
}
const openSeats = seatChecks.filter((check) => !check.covered);
console.log(`ramps ${solids.length} bad ${badSolids.length} seats ${seatChecks.length} open ${openSeats.length}`);
for (const check of seatChecks) console.log(`${check.covered ? "meet" : "GAP"} ${check.name} at ${check.x}, ${check.z} deck ${check.deck}`);
for (const line of badSolids) console.log("bad", line);
for (const line of prepared.landNotes) console.log(line);

const seamGaps = [];
for (const seam of [{ axis: 0, at: PLATE }, { axis: 1, at: PLATE }]) {
  for (const item of solids) {
    const box = item.solid.boundingBox();
    if (box.min[seam.axis] >= seam.at - 0.3 || box.max[seam.axis] <= seam.at + 0.3) continue;
    const size = [crop.maxX - crop.minX, crop.maxZ - crop.minZ].map((feet) => feet * MM + 2);
    const below = [size[0], size[1], 400];
    below[seam.axis] = seam.at + 0.05;
    const aboveOrigin = [0, 0, -1];
    aboveOrigin[seam.axis] = seam.at - 0.05;
    const aboveSize = [...size, 400];
    aboveSize[seam.axis] = size[seam.axis] - seam.at + 1;
    const low = item.solid.intersect(Manifold.cube(below).translate(0, 0, -1));
    const high = item.solid.intersect(Manifold.cube(aboveSize).translate(aboveOrigin[0], aboveOrigin[1], -1));
    if (low.volume() < 1 || high.volume() < 1) seamGaps.push(`${item.name} breaks at ${seam.axis === 0 ? "east" : "north"} seam`);
    low.delete();
    high.delete();
  }
}
console.log("seam gaps", seamGaps.length);
for (const line of seamGaps) console.log(line);

if (badSolids.length || openSeats.length || seamGaps.length) {
  console.log("verification failed; tiles were not written");
  process.exit(1);
}

export function tileParts(col, row, options = {}) {
  const tileFeetX = (crop.maxX - crop.minX) / 2;
  const tileFeetZ = (crop.maxZ - crop.minZ) / 2;
  const frame = {
    minX: crop.minX + tileFeetX * col,
    maxX: crop.minX + tileFeetX * (col + 1),
    minZ: crop.minZ + tileFeetZ * row,
    maxZ: crop.minZ + tileFeetZ * (row + 1),
  };
  const mmPerFoot = PLATE / tileFeetX;
  const toLocal = (x, z) => [(x - frame.minX) * mmPerFoot, (z - frame.minZ) * mmPerFoot];
  const plate = { minX: 0, minY: 0, maxX: PLATE, maxY: PLATE };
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
  const parts = [];
  const grade = [];
  for (const road of site.roads) {
    if (road.elevated && (road.deckFeet || []).some((value) => typeof value === "number")) continue;
    if (road.path.length < 2) continue;
    const half = (road.halfWidthFeet?.length ? road.halfWidthFeet : road.path.map(() => road.displayHalfWidthFeet || 18)).map((value) => value * mmPerFoot);
    const shift = (road.centerShiftFeet || []).map((value) => value * mmPerFoot);
    const local = road.path.map((point) => toLocal(point[0], point[1]));
    for (let index = 1; index < local.length; index += 1) {
      const shape = ribbon([local[index - 1], local[index]], [half[index - 1] || 8, half[index] || 8], [shift[index - 1] || 0, shift[index] || 0]);
      const clipped = ccw(clean(clipPoly(shape, plate)));
      if (clipped.length >= 3 && Math.abs(area(clipped)) > 1) grade.push(clipped);
    }
  }
  if (grade.length && options.recessMm > 0) {
    let section = new CrossSection([grade[0]]);
    for (const ring of grade.slice(1)) section = section.add([ring]);
    const cut = section.extrude(options.recessMm + 0.2).translate(0, 0, BASE - options.recessMm);
    const next = base.subtract(cut);
    base.delete();
    cut.delete();
    base = next;
  } else if (grade.length) {
    const roads = extrude(grade, BASE + 0.45 - 3, 3);
    if (roads) parts.push(roads);
  }
  for (const building of site.buildings) {
    if (!building.heightFeet || building.ring.length < 3) continue;
    const local = building.ring.map((point) => toLocal(point[0], point[1]));
    const ring = ccw(clean(clipPoly(local, plate)));
    if (ring.length < 3 || Math.abs(area(ring)) < 1.5) continue;
    const solid = extrude([ring], building.heightFeet * mmPerFoot + BASE - 3, 3);
    if (solid) parts.push(solid);
  }
  const parcel = [];
  const ring = site.site.ring;
  for (let index = 1; index <= ring.length; index += 1) {
    const segment = clipLine(toLocal(ring[index - 1][0], ring[index - 1][1]), toLocal(ring[index % ring.length][0], ring[index % ring.length][1]), plate);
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
  const cutter = Manifold.cube([PLATE, PLATE, 420]).translate(col * PLATE, row * PLATE, -2);
  for (const item of solids) {
    const piece = item.solid.intersect(cutter);
    if (piece.volume() < 2) { piece.delete(); continue; }
    parts.push(piece.translate(-col * PLATE, -row * PLATE, 0));
    piece.delete();
  }
  cutter.delete();
  const { slots, tabs } = keysFor(col, row);
  for (const [x, y, z, sx, sy, sz] of slots) {
    const slot = Manifold.cube([sx, sy, sz]).translate(x, y, z);
    const next = base.subtract(slot);
    base.delete();
    slot.delete();
    base = next;
  }
  for (const [x, y, z, sx, sy, sz] of tabs) parts.push(Manifold.cube([sx, sy, sz]).translate(x, y, z));
  parts.unshift(base);
  let solid = Manifold.union(parts);
  for (const part of parts) part.delete();
  solid = anchor(solid);
  return { solid, frame };
}

const writeTiles = process.argv[1]?.replaceAll("\\", "/").endsWith("/rebuild-option-b.mjs") && process.argv.includes("--write-tiles");
if (writeTiles) {
const RECESS = 0.5;
const built = [];
for (const col of [0, 1]) {
  for (const row of [0, 1]) {
    const item = tileParts(col, row, { recessMm: RECESS });
    const pieces = item.solid.decompose();
    const box = item.solid.boundingBox();
    const record = {
      file: `tile-r${row}-c${col}.stl`,
      place: ["Southwest", "Northwest", "Southeast", "Northeast"][col * 2 + row],
      status: item.solid.status(),
      pieces: pieces.length,
      sizeMm: [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2]].map((value) => Number(value.toFixed(2))),
      bedFit: box.max[0] - box.min[0] <= 256 && box.max[1] - box.min[1] <= 256 && box.max[2] <= 250 && box.min[0] >= -1 && box.min[1] >= -1 && box.min[2] >= -0.05,
      recessMm: RECESS,
    };
    for (const piece of pieces) piece.delete();
    console.log(record.file, record.place, record.status, "pieces", record.pieces, "mm", record.sizeMm.join(" x "), record.bedFit ? "fits" : "OVER");
    built.push({ col, row, solid: item.solid, record });
  }
}
function roadOpen(solid, x, y) {
  const probe = Manifold.cube([0.35, 0.35, 0.18]).translate(x - 0.175, y - 0.175, BASE - RECESS + 0.1);
  const hit = solid.intersect(probe);
  const volume = hit.volume();
  hit.delete();
  probe.delete();
  return volume < 0.004;
}
const roadSeams = [];
for (const row of [0, 1]) {
  const west = built.find((item) => item.col === 0 && item.row === row);
  const east = built.find((item) => item.col === 1 && item.row === row);
  for (let y = 6; y <= 224; y += 4) {
    if (roadOpen(west.solid, 229.85, y) !== roadOpen(east.solid, 0.15, y)) roadSeams.push(`east seam row ${row} at ${y} mm`);
  }
}
for (const col of [0, 1]) {
  const south = built.find((item) => item.col === col && item.row === 0);
  const north = built.find((item) => item.col === col && item.row === 1);
  for (let x = 6; x <= 224; x += 4) {
    if (roadOpen(south.solid, x, 229.85) !== roadOpen(north.solid, x, 0.15)) roadSeams.push(`north seam col ${col} at ${x} mm`);
  }
}
console.log("road seam mismatches", roadSeams.length);
for (const line of roadSeams.slice(0, 24)) console.log(line);
const failed = built.some((item) => item.record.status !== "NoError" || item.record.pieces !== 1 || !item.record.bedFit);
if (failed || roadSeams.length) {
  console.log("verification failed; tiles were not written");
  process.exit(1);
}
mkdirSync(folder, { recursive: true });
for (const item of built) {
  writeStl(item.solid.getMesh(), `${folder}/${item.record.file}`);
  item.solid.delete();
}
writeFileSync(`${folder}/option-b-report.json`, JSON.stringify({
  recessMm: RECESS,
  seats: seatChecks,
  landNotes: prepared.landNotes,
  roadSeamMismatches: roadSeams,
  rampSeamGaps: seamGaps,
  tiles: built.map((item) => item.record),
}, null, 2));
console.log("tiles written");
}
