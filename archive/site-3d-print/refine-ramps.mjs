import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import Module from "manifold-3d";

const site = JSON.parse(readFileSync("C:/Users/renat/livingmorphologies-main/data/skill5/herald-site.json", "utf8"));
const saved = JSON.parse(readFileSync("C:/Users/renat/AppData/Local/Temp/site-crop-c-west/crop-comparison.json", "utf8"));
const frame = saved.options.four96;
const wasm = await Module();
wasm.setup();
const { Manifold, CrossSection, Mesh } = wasm;
const MM = 25.4 / 96;
const BASE = 4;
let loftOrigin = { minX: frame.minX, minZ: frame.minZ };
let loftMM = MM;
let scaleDenom = 96;

export function setLoft(bounds, mmPerFoot) {
  loftOrigin = { minX: bounds.minX, minZ: bounds.minZ };
  loftMM = mmPerFoot;
  scaleDenom = 25.4 / mmPerFoot;
}
const folder = "B-ramp-closeup";
mkdirSync(folder, { recursive: true });
if (!existsSync(`${folder}/previous-refined.stl`)) copyFileSync(`${folder}/refined-ramp.stl`, `${folder}/previous-refined.stl`);

function fillDeck(road) {
  const raw = road.deckFeet || [];
  const known = [];
  for (let index = 0; index < road.path.length; index += 1) if (typeof raw[index] === "number") known.push(index);
  const along = [0];
  for (let index = 1; index < road.path.length; index += 1) {
    along.push(along[index - 1] + Math.hypot(road.path[index][0] - road.path[index - 1][0], road.path[index][1] - road.path[index - 1][1]));
  }
  const deck = road.path.map((_, index) => {
    if (typeof raw[index] === "number") return raw[index];
    const previous = known.filter((item) => item < index).at(-1);
    const next = known.find((item) => item > index);
    if (previous == null) return raw[next];
    if (next == null) return raw[previous];
    const span = along[next] - along[previous] || 1;
    const mix = (along[index] - along[previous]) / span;
    return raw[previous] * (1 - mix) + raw[next] * mix;
  });
  return { raw, known, along, deck };
}

function smoothIsolatedDeck(road, filled) {
  const measured = new Map();
  const notes = [];
  for (let cursor = 1; cursor < filled.known.length - 1; cursor += 1) {
    const index = filled.known[cursor];
    const previous = filled.known[cursor - 1];
    const next = filled.known[cursor + 1];
    const span = filled.along[next] - filled.along[previous] || 1;
    const mix = (filled.along[index] - filled.along[previous]) / span;
    const expected = filled.raw[previous] * (1 - mix) + filled.raw[next] * mix;
    const delta = filled.raw[index] - expected;
    const into = filled.raw[index] - filled.raw[previous];
    const out = filled.raw[next] - filled.raw[index];
    const prior = cursor > 1 ? filled.raw[previous] - filled.raw[filled.known[cursor - 2]] : 0;
    const notch = into * out < 0 && Math.abs(delta) >= 6;
    const crestOfClimb = Math.sign(into) === Math.sign(prior) && Math.abs(into) > 8;
    if (notch && !crestOfClimb) {
      measured.set(index, expected);
      notes.push(`${road.name || "Unnamed"} at ${road.path[index][0].toFixed(0)}, ${road.path[index][1].toFixed(0)}: ${filled.raw[index].toFixed(1)} ft set to ${expected.toFixed(1)} ft`);
    }
  }
  const deck = road.path.map((_, index) => {
    if (measured.has(index)) return measured.get(index);
    if (typeof filled.raw[index] === "number") return filled.raw[index];
    const known = filled.known.filter((item) => !measured.has(item) || true);
    const previous = [...filled.known].reverse().find((item) => item < index);
    const next = filled.known.find((item) => item > index);
    const value = (item) => measured.get(item) ?? filled.raw[item];
    if (previous == null) return value(next);
    if (next == null) return value(previous);
    const span = filled.along[next] - filled.along[previous] || 1;
    const mix = (filled.along[index] - filled.along[previous]) / span;
    return value(previous) * (1 - mix) + value(next) * mix;
  });
  return { deck, notes };
}

function rateLimit(stations, key, perFoot) {
  if (stations.length < 3) return;
  const original = stations.map((station) => station[key]);
  const forward = original.slice();
  const back = original.slice();
  const span = (from, to) => Math.hypot(stations[to].x - stations[from].x, stations[to].z - stations[from].z) || 1;
  for (let index = 1; index < stations.length; index += 1) {
    const cap = perFoot * span(index - 1, index);
    forward[index] = Math.max(forward[index - 1] - cap, Math.min(forward[index - 1] + cap, original[index]));
  }
  for (let index = stations.length - 2; index >= 0; index -= 1) {
    const cap = perFoot * span(index, index + 1);
    back[index] = Math.max(back[index + 1] - cap, Math.min(back[index + 1] + cap, original[index]));
  }
  for (let index = 0; index < stations.length; index += 1) stations[index][key] = (forward[index] + back[index]) / 2;
}

function stationsOf(road) {
  const filled = fillDeck(road);
  const smoothed = smoothIsolatedDeck(road, filled);
  const half = road.halfWidthFeet?.length ? road.halfWidthFeet : road.path.map(() => road.displayHalfWidthFeet || 12);
  const shift = road.centerShiftFeet || [];
  const stations = road.path.map((point, index) => ({
    x: point[0],
    z: point[1],
    half: half[Math.min(index, half.length - 1)] || road.displayHalfWidthFeet || 12,
    shift: shift[index] || 0,
    deck: smoothed.deck[index],
  })).filter((station) => typeof station.deck === "number");
  rateLimit(stations, "half", 0.09);
  rateLimit(stations, "shift", 0.07);
  return { road, filled, stations, fairNotes: smoothed.notes };
}

function outward(stations, end) {
  const index = end === 0 ? 0 : stations.length - 1;
  const other = end === 0 ? 1 : stations.length - 2;
  const dx = stations[index].x - stations[other].x;
  const dz = stations[index].z - stations[other].z;
  const length = Math.hypot(dx, dz) || 1;
  return [dx / length, dz / length];
}

function weld(items) {
  const chains = items.map((item) => item.stations.map((station) => ({ ...station, name: item.road.name, kind: item.road.kind })));
  let guard = 0;
  while (guard < 40) {
    guard += 1;
    let best = null;
    for (let left = 0; left < chains.length; left += 1) {
      if (chains[left].length < 2) continue;
      for (let right = left + 1; right < chains.length; right += 1) {
        if (chains[right].length < 2) continue;
        for (const leftEnd of [0, 1]) {
          for (const rightEnd of [0, 1]) {
            const a = chains[left][leftEnd === 0 ? 0 : chains[left].length - 1];
            const b = chains[right][rightEnd === 0 ? 0 : chains[right].length - 1];
            const gap = Math.hypot(a.x - b.x, a.z - b.z);
            if (gap > 3) continue;
            const face = outward(chains[left], leftEnd)[0] * outward(chains[right], rightEnd)[0] + outward(chains[left], leftEnd)[1] * outward(chains[right], rightEnd)[1];
            if (gap > 1 && face < 0.35) continue;
            if (!best || gap < best.gap) best = { gap, left, leftEnd, right, rightEnd };
          }
        }
      }
    }
    if (!best) break;
    const head = best.leftEnd === 0 ? [...chains[best.left]].reverse() : [...chains[best.left]];
    const tail = best.rightEnd === 0 ? [...chains[best.right]] : [...chains[best.right]].reverse();
    if (Math.hypot(head.at(-1).x - tail[0].x, head.at(-1).z - tail[0].z) < 1.5) head.pop();
    chains[best.left] = [...head, ...tail];
    chains.splice(best.right, 1);
  }
  return chains;
}

function densify(chain) {
  const out = [chain[0]];
  for (let index = 1; index < chain.length; index += 1) {
    const a = chain[index - 1];
    const b = chain[index];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.round(length / 18));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      out.push({
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
        half: a.half + (b.half - a.half) * t,
        shift: a.shift + (b.shift - a.shift) * t,
        deck: a.deck + (b.deck - a.deck) * t,
        name: b.name,
        kind: b.kind,
      });
    }
  }
  return out;
}

function unit(from, to) {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const length = Math.hypot(dx, dz) || 1;
  return [dx / length, dz / length];
}

function framesOf(chain) {
  const frames = [];
  for (let index = 0; index < chain.length; index += 1) {
    const incoming = index === 0 ? unit(chain[0], chain[1]) : unit(chain[index - 1], chain[index]);
    const outgoing = index === chain.length - 1 ? unit(chain[index - 1], chain[index]) : unit(chain[index], chain[index + 1]);
    const leftIn = [-incoming[1], incoming[0]];
    const leftOut = [-outgoing[1], outgoing[0]];
    const dot = leftIn[0] * leftOut[0] + leftIn[1] * leftOut[1];
    const station = chain[index];
    const push = (nx, nz, half) => {
      const cx = station.x + nx * station.shift;
      const cz = station.z + nz * station.shift;
      frames.push({
        cx, cz, nx, nz, half,
        left: [cx + nx * half, cz + nz * half],
        right: [cx - nx * half, cz - nz * half],
        deck: station.deck,
        name: station.name,
      });
    };
    if (index > 0 && index < chain.length - 1 && dot < 0.25) {
      push(leftIn[0], leftIn[1], station.half);
      push(leftOut[0], leftOut[1], station.half);
    } else {
      const mixed = [leftIn[0] + leftOut[0], leftIn[1] + leftOut[1]];
      const length = Math.hypot(mixed[0], mixed[1]) || 1;
      const miter = station.half / Math.max(0.4, Math.sqrt((1 + dot) / 2));
      push(mixed[0] / length, mixed[1] / length, Math.min(station.half * 1.75, miter));
    }
  }
  return frames;
}

function project(frames, x, z) {
  let best = null;
  for (let index = 1; index < frames.length; index += 1) {
    const a = frames[index - 1];
    const b = frames[index];
    const dx = b.cx - a.cx;
    const dz = b.cz - a.cz;
    const length2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.cx) * dx + (z - a.cz) * dz) / length2));
    const px = a.cx + dx * t;
    const pz = a.cz + dz * t;
    const distance = Math.hypot(x - px, z - pz);
    if (!best || distance < best.distance) {
      const leftDist = Math.hypot(a.left[0] - a.cx, a.left[1] - a.cz);
      const rightDist = Math.hypot(a.right[0] - a.cx, a.right[1] - a.cz);
      const toward = (x - px) * a.nx + (z - pz) * a.nz;
      best = {
        distance,
        x: px,
        z: pz,
        deck: a.deck + (b.deck - a.deck) * t,
        half: toward > 0 ? leftDist : rightDist,
        tx: dx / Math.sqrt(length2),
        tz: dz / Math.sqrt(length2),
      };
    }
  }
  return best;
}

function landEnds(all) {
  const notes = [];
  for (let index = 0; index < all.length; index += 1) {
    for (const which of ["start", "end"]) {
      const end = which === "start" ? 0 : all[index].length - 1;
      const station = all[index][end];
      const back = all[index][end === 0 ? 1 : all[index].length - 2];
      const direction = unit(back, station);
      let best = null;
      for (let other = 0; other < all.length; other += 1) {
        if (other === index) continue;
        const hit = project(all[other], station.cx, station.cz);
        if (!hit || hit.distance > hit.half + 4) continue;
        if (Math.abs(hit.deck - station.deck) > 8) continue;
        const parallel = Math.abs(direction[0] * hit.tx + direction[1] * hit.tz);
        if (parallel > 0.82) continue;
        if (!best || hit.distance < best.distance) best = { ...hit, other };
      }
      if (!best) continue;
      const overlapFeet = (1.2 * scaleDenom) / 25.4;
      const place = Math.max(2, best.half - overlapFeet);
      let cursor = end === 0 ? 0 : all[index].length - 1;
      const step = end === 0 ? 1 : -1;
      let seat = cursor;
      while (cursor >= 0 && cursor < all[index].length) {
        const here = project(all[best.other], all[index][cursor].cx, all[index][cursor].cz);
        if (!here || here.distance > here.half) {
          seat = cursor;
          break;
        }
        cursor += step;
      }
      const next = all[index][seat];
      const dx = station.cx - best.x;
      const dz = station.cz - best.z;
      const away = Math.hypot(dx, dz);
      const landed = away < 1
        ? { x: station.cx - direction[0] * place, z: station.cz - direction[1] * place }
        : { x: best.x + (dx / away) * place, z: best.z + (dz / away) * place };
      if (Math.hypot(landed.x - next.cx, landed.z - next.cz) < 6) continue;
      const replacement = {
        ...station,
        cx: landed.x,
        cz: landed.z,
        deck: best.deck,
        landed: true,
      };
      const nx = station.nx;
      const nz = station.nz;
      replacement.left = [landed.x + nx * station.half, landed.z + nz * station.half];
      replacement.right = [landed.x - nx * station.half, landed.z - nz * station.half];
      if (end === 0) all[index] = [replacement, ...all[index].slice(seat)];
      else all[index] = [...all[index].slice(0, seat + 1), replacement];
      notes.push(`${station.name || "Unnamed"} end seated on the pavement edge it meets, deck ${best.deck.toFixed(1)} ft`);
    }
  }
  return notes;
}

function fairEdges(frames) {
  for (let pass = 0; pass < 1; pass += 1) {
    const left = frames.map((frame) => [...frame.left]);
    const right = frames.map((frame) => [...frame.right]);
    for (let index = 1; index < frames.length - 1; index += 1) {
      frames[index].left = [
        left[index - 1][0] * 0.2 + left[index][0] * 0.6 + left[index + 1][0] * 0.2,
        left[index - 1][1] * 0.2 + left[index][1] * 0.6 + left[index + 1][1] * 0.2,
      ];
      frames[index].right = [
        right[index - 1][0] * 0.2 + right[index][0] * 0.6 + right[index + 1][0] * 0.2,
        right[index - 1][1] * 0.2 + right[index][1] * 0.6 + right[index + 1][1] * 0.2,
      ];
    }
  }
}
function separateParallel(all) {
  for (let left = 0; left < all.length; left += 1) {
    for (let right = left + 1; right < all.length; right += 1) {
      const pull = (from, toward) => {
        for (const frame of from) {
          const hit = project(toward, frame.cx, frame.cz);
          if (!hit) continue;
          const parallel = Math.abs(frame.nx * -hit.tz + frame.nz * hit.tx);
          if (parallel < 0.7) continue;
          if (Math.abs(hit.deck - frame.deck) > 16) continue;
          const side = frame.nx * (hit.x - frame.cx) + frame.nz * (hit.z - frame.cz);
          const overlap = frame.half + hit.half - hit.distance;
          if (overlap < 1 || overlap > frame.half) continue;
          const meet = Math.max(frame.half * 0.45, hit.distance / 2);
          if (side > 0) frame.leftHalf = Math.min(frame.half, meet);
          else frame.rightHalf = Math.min(frame.half, meet);
        }
      };
      pull(all[left], all[right]);
      pull(all[right], all[left]);
    }
  }
  for (const frames of all) {
    for (const frame of frames) {
      const left = frame.leftHalf ?? frame.half;
      const right = frame.rightHalf ?? frame.half;
      frame.left = [frame.cx + frame.nx * left, frame.cz + frame.nz * left];
      frame.right = [frame.cx - frame.nx * right, frame.cz - frame.nz * right];
    }
  }
}

function clipFrames(frames, box) {
  const kept = [];
  let current = null;
  const inside = (frame) => frame.cx >= box.minX && frame.cx <= box.maxX && frame.cz >= box.minZ && frame.cz <= box.maxZ;
  for (const frame of frames) {
    if (!inside(frame)) {
      current = null;
      continue;
    }
    if (!current) {
      current = [];
      kept.push(current);
    }
    current.push(frame);
  }
  return kept.filter((chain) => chain.length >= 2);
}

function loft(chain) {
  const positions = [];
  const indices = [];
  const xOf = (feet) => (feet - loftOrigin.minX) * loftMM;
  const yOf = (feet) => (feet - loftOrigin.minZ) * loftMM;
  const topOf = (deck) => BASE + Math.max(deck, 0.35) * loftMM;
  chain.forEach((station) => {
    const top = topOf(station.deck);
    positions.push(xOf(station.left[0]), yOf(station.left[1]), top);
    positions.push(xOf(station.right[0]), yOf(station.right[1]), top);
    positions.push(xOf(station.left[0]), yOf(station.left[1]), 3);
    positions.push(xOf(station.right[0]), yOf(station.right[1]), 3);
  });
  const tri = (...verts) => indices.push(...verts);
  for (let index = 0; index < chain.length - 1; index += 1) {
    const a = index * 4;
    const b = (index + 1) * 4;
    tri(a, b, b + 1, a, b + 1, a + 1);
    tri(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
    tri(a + 2, b, a, a + 2, b + 2, b);
    tri(a + 1, b + 1, a + 3, a + 3, b + 1, b + 3);
  }
  const last = (chain.length - 1) * 4;
  tri(0, 1, 3, 0, 3, 2);
  tri(last, last + 2, last + 3, last, last + 3, last + 1);
  const mesh = new Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts: new Uint32Array(indices) });
  let solid = new Manifold(mesh);
  if (solid.volume() < 0) {
    solid.delete();
    for (let index = 0; index < indices.length; index += 3) {
      const swap = indices[index + 1];
      indices[index + 1] = indices[index + 2];
      indices[index + 2] = swap;
    }
    solid = new Manifold(new Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts: new Uint32Array(indices) }));
  }
  return solid;
}

function writeStl(mesh, file) {
  const stride = mesh.numProp;
  const count = mesh.triVerts.length / 3;
  const buffer = Buffer.alloc(84 + count * 50);
  buffer.write("Option B refined ramps", 0);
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

export function manifoldApi() {
  return { Manifold, CrossSection, Mesh };
}

export function fairedChainsFor(bounds) {
  const roads = site.roads.filter((road) => road.elevated && road.path.length >= 2).map(stationsOf);
  const framed = weld(roads).map(densify).map(framesOf);
  separateParallel(framed);
  framed.forEach(fairEdges);
  const landNotes = landEnds(framed);
  return {
    landNotes,
    chains: framed.flatMap((item) => clipFrames(item, bounds)).filter((chain) => chain.length >= 2),
  };
}

export function loftChain(chain) {
  return loft(chain);
}

async function main() {
const elevated = site.roads.filter((road) => road.elevated && road.path.length >= 2).map(stationsOf);
const flags = [];
for (const item of elevated) {
  const { raw, known, along } = item.filled;
  const road = item.road;
  for (let cursor = 1; cursor < known.length - 1; cursor += 1) {
    const index = known[cursor];
    const previous = known[cursor - 1];
    const next = known[cursor + 1];
    const span = along[next] - along[previous] || 1;
    const mix = (along[index] - along[previous]) / span;
    const expected = raw[previous] * (1 - mix) + raw[next] * mix;
    const delta = raw[index] - expected;
    if (Math.abs(delta) < 6) continue;
    flags.push({
      name: road.name || "Unnamed",
      kind: road.kind,
      x: road.path[index][0],
      z: road.path[index][1],
      measured: raw[index],
      expected: Number(expected.toFixed(1)),
      delta: Number(delta.toFixed(1)),
    });
  }
}

const widthNotes = [];
for (const item of elevated) {
  const half = item.road.halfWidthFeet || [];
  const shift = item.road.centerShiftFeet || [];
  for (let index = 1; index < item.stations.length; index += 1) {
    const halfJump = Math.abs((half[index] ?? half[index - 1] ?? 0) - (half[index - 1] ?? 0));
    const shiftJump = Math.abs((shift[index] || 0) - (shift[index - 1] || 0));
    if (halfJump < 12 && shiftJump < 12) continue;
    const point = item.road.path[index];
    widthNotes.push(`${item.road.name || "Unnamed"} ${item.road.kind} at ${point[0].toFixed(0)}, ${point[1].toFixed(0)}: pavement half ${halfJump.toFixed(1)} ft jump, center shift ${shiftJump.toFixed(1)} ft jump. Kept.`);
  }
}

let chains = weld(elevated).map(densify).filter((chain) => Math.max(...chain.map((station) => station.deck)) - Math.min(...chain.map((station) => station.deck)) >= 8);
let framed = chains.map(framesOf);
separateParallel(framed);
framed.forEach(fairEdges);
const landNotes = landEnds(framed);

const focus = [];
for (const chain of framed) {
  for (let index = 1; index < chain.length; index += 1) {
    const previous = chain[index - 1];
    const station = chain[index];
    if (Math.abs(station.deck - previous.deck) < 1.5) continue;
    if (station.cx < frame.minX || station.cx > frame.maxX || station.cz < frame.minZ || station.cz > -450) continue;
    if (previous.cx < frame.minX || previous.cx > frame.maxX || previous.cz < frame.minZ || previous.cz > -450) continue;
    focus.push(previous, station);
  }
}
const pad = 45;
const box = {
  minX: Math.max(frame.minX, Math.min(...focus.map((station) => station.cx)) - pad),
  maxX: Math.min(frame.maxX, Math.max(...focus.map((station) => station.cx)) + pad),
  minZ: Math.max(frame.minZ, Math.min(...focus.map((station) => station.cz)) - pad),
  maxZ: Math.min(frame.maxZ, Math.max(...focus.map((station) => station.cz)) + pad),
};

const shells = [];
const positions = [];
const indices = [];
const slope = [];
for (const chain of framed.flatMap((item) => clipFrames(item, box))) {
  const low = Math.min(...chain.map((station) => station.deck));
  const high = Math.max(...chain.map((station) => station.deck));
  if (high - low < 8) continue;
  let solid;
  try {
    solid = loft(chain);
  } catch (error) {
    console.log("loft failed", chain[0].name, error.message);
    continue;
  }
  if (solid.status() !== "NoError" || solid.volume() <= 0) {
    solid.delete();
    continue;
  }
  const mesh = solid.getMesh();
  const base = positions.length / 3;
  for (let index = 0; index < mesh.vertProperties.length; index += mesh.numProp) {
    positions.push(mesh.vertProperties[index], mesh.vertProperties[index + 1], mesh.vertProperties[index + 2]);
  }
  for (const vertex of mesh.triVerts) indices.push(base + vertex);
  shells.push(`${chain[0].name || "Unnamed"}: ${low.toFixed(1)}–${high.toFixed(1)} ft`);
  for (let index = 1; index < chain.length; index += 1) {
    if (Math.abs(chain[index].deck - chain[index - 1].deck) > 1.5) slope.push(chain[index - 1], chain[index]);
  }
  solid.delete();
}
const rampMesh = new Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts: new Uint32Array(indices) });
writeStl(rampMesh, `${folder}/refined-ramp.stl`);

const visibleFlags = flags.filter((flag) => flag.x >= box.minX && flag.x <= box.maxX && flag.z >= box.minZ && flag.z <= box.maxZ);
const slopeOrFocus = slope.length ? slope : focus;
const padMm = 18;
const focusMm = {
  min: [
    (Math.min(...slopeOrFocus.map((station) => station.cx)) - frame.minX) * MM - padMm,
    (Math.min(...slopeOrFocus.map((station) => station.cz)) - frame.minZ) * MM - padMm,
    0,
  ],
  max: [
    (Math.max(...slopeOrFocus.map((station) => station.cx)) - frame.minX) * MM + padMm,
    (Math.max(...slopeOrFocus.map((station) => station.cz)) - frame.minZ) * MM + padMm,
    BASE + Math.max(...slopeOrFocus.map((station) => station.deck)) * MM + 6,
  ],
};
writeFileSync(`${folder}/refined.json`, JSON.stringify({
  shells,
  landNotes,
  flags: visibleFlags.map((flag) => ({
    ...flag,
    mm: [(flag.x - frame.minX) * MM, (flag.z - frame.minZ) * MM, BASE + flag.measured * MM],
  })),
  fairNotes: elevated.flatMap((item) => item.fairNotes),
  widthNotes: widthNotes.filter((note) => true),
  focusMm,
}, null, 2));
console.log("shells", shells.length);
for (const line of shells) console.log(line);
for (const line of landNotes) console.log(line);
for (const note of elevated.flatMap((item) => item.fairNotes)) console.log("smoothed", note);
console.log("width notes", widthNotes.length);
}

if (process.argv[1] && process.argv[1].replaceAll("\\", "/").endsWith("/refine-ramps.mjs")) await main();
