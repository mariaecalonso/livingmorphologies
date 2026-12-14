import { mkdirSync, writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import Module from "manifold-3d";

const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const saved = JSON.parse(readFileSync("C:/Users/renat/AppData/Local/Temp/site-crop-c-west/crop-comparison.json", "utf8"));
const frame = saved.options.four96;
const wasm = await Module();
wasm.setup();
const { Manifold, CrossSection, Mesh } = wasm;

const MM = 25.4 / 96;
const BASE = 4;
const GRADE = 0.45;

function fillDeck(road) {
  const raw = road.deckFeet || [];
  const known = [];
  for (let index = 0; index < road.path.length; index += 1) {
    if (typeof raw[index] === "number") known.push(index);
  }
  if (!known.length) return road.path.map(() => null);
  const along = [0];
  for (let index = 1; index < road.path.length; index += 1) {
    along.push(along[index - 1] + Math.hypot(road.path[index][0] - road.path[index - 1][0], road.path[index][1] - road.path[index - 1][1]));
  }
  return road.path.map((_, index) => {
    if (typeof raw[index] === "number") return raw[index];
    const previous = known.filter((item) => item < index).at(-1);
    const next = known.find((item) => item > index);
    if (previous == null) return raw[next];
    if (next == null) return raw[previous];
    const span = along[next] - along[previous] || 1;
    const mix = (along[index] - along[previous]) / span;
    return raw[previous] * (1 - mix) + raw[next] * mix;
  });
}

function stationsOf(road) {
  const deck = fillDeck(road);
  const half = road.halfWidthFeet?.length ? road.halfWidthFeet : road.path.map(() => road.displayHalfWidthFeet || 12);
  const shift = road.centerShiftFeet || [];
  return road.path.map((point, index) => ({
    x: point[0],
    z: point[1],
    half: half[Math.min(index, half.length - 1)] || road.displayHalfWidthFeet || 12,
    shift: shift[index] || 0,
    deck: deck[index],
  })).filter((station) => typeof station.deck === "number");
}

function clipSegment(a, b, box) {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const limits = [
    [-dx, a.x - box.minX],
    [dx, box.maxX - a.x],
    [-dz, a.z - box.minZ],
    [dz, box.maxZ - a.z],
  ];
  for (const [p, q] of limits) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  if (t1 - t0 < 1e-6) return null;
  const at = (t) => ({
    x: a.x + t * dx,
    z: a.z + t * dz,
    half: a.half + t * (b.half - a.half),
    shift: a.shift + t * (b.shift - a.shift),
    deck: a.deck + t * (b.deck - a.deck),
  });
  return [at(t0), at(t1)];
}

function chainsInside(stations, box) {
  const chains = [];
  let current = null;
  for (let index = 1; index < stations.length; index += 1) {
    const clipped = clipSegment(stations[index - 1], stations[index], box);
    if (!clipped) {
      current = null;
      continue;
    }
    if (!current) {
      current = [clipped[0], clipped[1]];
      chains.push(current);
    } else {
      current.push(clipped[1]);
    }
  }
  return chains.filter((chain) => chain.length >= 2);
}

function rails(chain) {
  return chain.map((station, index) => {
    const previous = chain[Math.max(0, index - 1)];
    const next = chain[Math.min(chain.length - 1, index + 1)];
    let dx = next.x - previous.x;
    let dz = next.z - previous.z;
    const length = Math.hypot(dx, dz) || 1;
    dx /= length;
    dz /= length;
    const nx = -dz;
    const nz = dx;
    const cx = station.x + nx * station.shift;
    const cz = station.z + nz * station.shift;
    return {
      left: [cx + nx * station.half, cz + nz * station.half],
      right: [cx - nx * station.half, cz - nz * station.half],
      deck: station.deck,
    };
  });
}

function toMesh(positions, indices) {
  return new Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts: new Uint32Array(indices) });
}

function loft(chain) {
  const section = rails(chain);
  const positions = [];
  const indices = [];
  const xOf = (feet) => (feet - frame.minX) * MM;
  const yOf = (feet) => (feet - frame.minZ) * MM;
  const topOf = (deck) => BASE + Math.max(deck, 0.35) * MM;
  section.forEach((station) => {
    const top = topOf(station.deck);
    positions.push(xOf(station.left[0]), yOf(station.left[1]), top);
    positions.push(xOf(station.right[0]), yOf(station.right[1]), top);
    positions.push(xOf(station.left[0]), yOf(station.left[1]), 3);
    positions.push(xOf(station.right[0]), yOf(station.right[1]), 3);
  });
  const tri = (a, b, c) => indices.push(a, b, c);
  for (let index = 0; index < section.length - 1; index += 1) {
    const a = index * 4;
    const b = (index + 1) * 4;
    tri(a, b, b + 1);
    tri(a, b + 1, a + 1);
    tri(a + 2, a + 3, b + 3);
    tri(a + 2, b + 3, b + 2);
    tri(a + 2, b, a);
    tri(a + 2, b + 2, b);
    tri(a + 1, b + 1, a + 3);
    tri(a + 3, b + 1, b + 3);
  }
  const last = (section.length - 1) * 4;
  tri(0, 1, 3);
  tri(0, 3, 2);
  tri(last, last + 2, last + 3);
  tri(last, last + 3, last + 1);
  let solid = new Manifold(toMesh(positions, indices));
  if (solid.volume() < 0) {
    solid.delete();
    for (let index = 0; index < indices.length; index += 3) {
      const swap = indices[index + 1];
      indices[index + 1] = indices[index + 2];
      indices[index + 2] = swap;
    }
    solid = new Manifold(toMesh(positions, indices));
  }
  return solid;
}

function writeStl(mesh, file) {
  const stride = mesh.numProp;
  const count = mesh.triVerts.length / 3;
  const buffer = Buffer.alloc(84 + count * 50);
  buffer.write("Option B ramp massing", 0);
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
    for (let index = 0; index < current.length; index += 1) {
      const a = current[index];
      const b = current[(index + 1) % current.length];
      const ain = inside(a);
      const bin = inside(b);
      if (ain && bin) next.push(b);
      else if (ain && !bin) next.push(cut(a, b));
      else if (!ain && bin) next.push(cut(a, b), b);
    }
    return next;
  }, poly);
}

const elevated = site.roads.filter((road) => road.elevated && road.path.length >= 2);
const focus = [];
for (const road of elevated) {
  const stations = stationsOf(road).filter((station) => station.x >= frame.minX && station.x <= frame.maxX && station.z >= frame.minZ && station.z <= frame.maxZ && station.z < -450);
  if (stations.length < 2) continue;
  const heights = stations.map((station) => station.deck);
  if (Math.max(...heights) - Math.min(...heights) < 8) continue;
  focus.push(...stations);
}
const pad = 45;
const box = {
  minX: Math.max(frame.minX, Math.min(...focus.map((station) => station.x)) - pad),
  maxX: Math.min(frame.maxX, Math.max(...focus.map((station) => station.x)) + pad),
  minZ: Math.max(frame.minZ, Math.min(...focus.map((station) => station.z)) - pad),
  maxZ: Math.min(frame.maxZ, Math.max(...focus.map((station) => station.z)) + pad),
};
const plate = {
  minX: (box.minX - frame.minX) * MM,
  maxX: (box.maxX - frame.minX) * MM,
  minY: (box.minZ - frame.minZ) * MM,
  maxY: (box.maxZ - frame.minZ) * MM,
};

const rampShells = { positions: [], indices: [] };
const notes = [];
const slopeFeet = [];
function addShell(mesh) {
  const stride = mesh.numProp;
  const base = rampShells.positions.length / 3;
  for (let index = 0; index < mesh.vertProperties.length; index += stride) {
    rampShells.positions.push(mesh.vertProperties[index], mesh.vertProperties[index + 1], mesh.vertProperties[index + 2]);
  }
  for (const vertex of mesh.triVerts) rampShells.indices.push(base + vertex);
}
for (const road of elevated) {
  const stations = stationsOf(road);
  if (stations.length < 2) continue;
  const pieces = chainsInside(stations, box);
  if (!pieces.length) continue;
  for (const chain of pieces) {
    const low = Math.min(...chain.map((station) => station.deck));
    const high = Math.max(...chain.map((station) => station.deck));
    if (high < 3 || high - low < 8) continue;
    try {
      const solid = loft(chain);
      if (solid.status() !== "NoError" || solid.volume() <= 0) {
        solid.delete();
        notes.push(`skipped ${road.name} ${road.kind} status`);
        continue;
      }
      addShell(solid.getMesh());
      solid.delete();
      for (let index = 1; index < chain.length; index += 1) {
        if (Math.abs(chain[index].deck - chain[index - 1].deck) < 2) continue;
        slopeFeet.push(chain[index - 1], chain[index]);
      }
      notes.push(`${road.name || "Unnamed"} ${road.kind}: ${low.toFixed(1)}–${high.toFixed(1)} ft, ${chain.length} stations [${chain.map((station) => station.deck.toFixed(1)).join(", ")}]`);
    } catch (error) {
      notes.push(`failed ${road.name}: ${error.message}`);
    }
  }
}

const rampMesh = toMesh(rampShells.positions, rampShells.indices);
const rampCount = notes.length;

const width = plate.maxX - plate.minX;
const depth = plate.maxY - plate.minY;
const contextParts = [Manifold.cube([width, depth, BASE]).translate(plate.minX, plate.minY, 0)];
const localBox = { minX: plate.minX, minY: plate.minY, maxX: plate.maxX, maxY: plate.maxY };
for (const building of site.buildings) {
  if (!building.heightFeet || building.ring.length < 3) continue;
  const ring = building.ring.map((point) => [(point[0] - frame.minX) * MM, (point[1] - frame.minZ) * MM]);
  const clipped = clipPoly(ring, localBox);
  if (clipped.length < 3) continue;
  try {
    const solid = new CrossSection([clipped]).extrude(building.heightFeet * MM + BASE - 3).translate(0, 0, 3);
    contextParts.push(solid);
  } catch {
    // A clipped footprint that crosses itself is left out of this close-up only.
  }
}
for (const road of site.roads) {
  if (road.elevated || road.path.length < 2) continue;
  const half = (road.halfWidthFeet?.length ? road.halfWidthFeet : road.path.map(() => road.displayHalfWidthFeet || 18));
  for (let index = 1; index < road.path.length; index += 1) {
    const chain = [{
      x: road.path[index - 1][0], z: road.path[index - 1][1], half: half[index - 1] || 18, shift: road.centerShiftFeet?.[index - 1] || 0, deck: 0.4,
    }, {
      x: road.path[index][0], z: road.path[index][1], half: half[index] || half[index - 1] || 18, shift: road.centerShiftFeet?.[index] || 0, deck: 0.4,
    }];
    const clipped = clipSegment(chain[0], chain[1], box);
    if (!clipped) continue;
    const section = rails(clipped);
    const ring = [
      [(section[0].left[0] - frame.minX) * MM, (section[0].left[1] - frame.minZ) * MM],
      [(section[1].left[0] - frame.minX) * MM, (section[1].left[1] - frame.minZ) * MM],
      [(section[1].right[0] - frame.minX) * MM, (section[1].right[1] - frame.minZ) * MM],
      [(section[0].right[0] - frame.minX) * MM, (section[0].right[1] - frame.minZ) * MM],
    ];
    try {
      contextParts.push(new CrossSection([ring]).extrude(GRADE).translate(0, 0, BASE));
    } catch {
      // Skip a grade segment whose edges fold.
    }
  }
}
let context = Manifold.union(contextParts);
for (const part of contextParts) part.delete();

const folder = "B-ramp-closeup";
mkdirSync(folder, { recursive: true });
writeStl(rampMesh, `${folder}/ramp.stl`);
writeStl(context.getMesh(), `${folder}/context.stl`);
const padMm = 18;
const focusMm = {
  min: [
    (Math.min(...slopeFeet.map((station) => station.x)) - frame.minX) * MM - padMm,
    (Math.min(...slopeFeet.map((station) => station.z)) - frame.minZ) * MM - padMm,
    0,
  ],
  max: [
    (Math.max(...slopeFeet.map((station) => station.x)) - frame.minX) * MM + padMm,
    (Math.max(...slopeFeet.map((station) => station.z)) - frame.minZ) * MM + padMm,
    BASE + Math.max(...slopeFeet.map((station) => station.deck)) * MM + 6,
  ],
};
writeFileSync(`${folder}/frame.json`, JSON.stringify({
  label: "Option B ramp massing",
  scale: "1/96 in = 1 ft-0 in",
  feet: box,
  focusMm,
  shells: rampCount,
  notes,
}, null, 2));
console.log("shells", rampCount);
console.log("window ft", box.minX.toFixed(1), box.maxX.toFixed(1), box.minZ.toFixed(1), box.maxZ.toFixed(1));
for (const note of notes) console.log(note);
context.delete();
