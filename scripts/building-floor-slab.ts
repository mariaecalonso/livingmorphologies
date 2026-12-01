/**
 * One ground slab for the whole building.
 * The perimeter is the wall contact curve: a horizontal section through the
 * developed fillets, and through each other morphological solid just above its base.
 * The enclosure section is kept only where no wall run is near.
 * Courtyard rings stay open. Entrance gaps close on a straight threshold.
 * No raster and no global offset. The walkable top stays flat.
 * The shared floor file and the developed wall solids are not rewritten.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readEnclosureReferenceMesh } from "@/lib/interpretation/enclosure-reference";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { openSkyZones, pointInsideRing } from "@/lib/interpretation/pipeline/constraint-geometry";
import { THREE_ROOM_TRIAL_GEOMETRY_CONTRACT } from "@/lib/interpretation/three-room-trial";

const RECORD = "data/interpretation/three-room-trial-geometry.json";
const SLAB_Y = 0.45;
const THICK = 0.45;
const SNAP = 12;
const PARTS = path.join(process.cwd(), "data", "interpretation", "smoothed-parts");

type Pt = [number, number];
type Ring = Pt[];

function decode(value: string, floats: boolean) {
  const bytes = Buffer.from(value, "base64");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return floats ? new Float32Array(copy.buffer) : new Uint32Array(copy.buffer);
}

function signed(loop: Ring) {
  let area = 0;
  for (let index = 0; index < loop.length; index += 1) {
    const next = loop[(index + 1) % loop.length];
    area += loop[index][0] * next[1] - next[0] * loop[index][1];
  }
  return area / 2;
}

function dist(a: Pt, b: Pt) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function dedupe(loop: Ring, tolerance: number) {
  const out: Ring = [];
  for (const point of loop) {
    const last = out[out.length - 1];
    if (!last || dist(last, point) > tolerance) out.push(point);
  }
  if (out.length > 2 && dist(out[0], out[out.length - 1]) <= tolerance) out.pop();
  return out;
}

function decimate(loop: Ring, tolerance: number) {
  let current = loop;
  for (let pass = 0; pass < 2; pass += 1) {
    if (current.length < 12) break;
    const next = current.filter((point, index) => {
      const prev = current[(index + current.length - 1) % current.length];
      const following = current[(index + 1) % current.length];
      const dx = following[0] - prev[0];
      const dz = following[1] - prev[1];
      const length = Math.hypot(dx, dz) || 1;
      const distance = Math.abs((point[0] - prev[0]) * dz - (point[1] - prev[1]) * dx) / length;
      return distance > tolerance;
    });
    current = next.length > 8 ? next : current;
  }
  return current;
}

function sectionSegments(positions: Float32Array, indices: Uint32Array, y: number): [Pt, Pt][] {
  const segments: [Pt, Pt][] = [];
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const ids = [indices[triangle], indices[triangle + 1], indices[triangle + 2]];
    const hits: Pt[] = [];
    for (let corner = 0; corner < 3; corner += 1) {
      const a = ids[corner];
      const b = ids[(corner + 1) % 3];
      const ay = positions[a * 3 + 1];
      const by = positions[b * 3 + 1];
      const span = by - ay;
      if (Math.abs(span) < 1e-6) continue;
      const t = (y - ay) / span;
      if (t < -1e-4 || t > 1 + 1e-4) continue;
      const clamped = Math.min(1, Math.max(0, t));
      hits.push([
        positions[a * 3] + (positions[b * 3] - positions[a * 3]) * clamped,
        positions[a * 3 + 2] + (positions[b * 3 + 2] - positions[a * 3 + 2]) * clamped,
      ]);
    }
    if (hits.length < 2 || dist(hits[0], hits[1]) < 1e-3) continue;
    segments.push([hits[0], hits[1]]);
  }
  return segments;
}

function chainSegments(segments: [Pt, Pt][], tolerance: number): Ring[] {
  const alive = segments.map(() => true);
  const cell = Math.max(tolerance, 0.05);
  const grid = new Map<string, number[]>();
  const key = (point: Pt) => `${Math.floor(point[0] / cell)}:${Math.floor(point[1] / cell)}`;
  segments.forEach((segment, index) => {
    for (const point of segment) {
      const bucket = key(point);
      const list = grid.get(bucket) ?? [];
      list.push(index);
      grid.set(bucket, list);
    }
  });
  const nearest = (point: Pt) => {
    const ix = Math.floor(point[0] / cell);
    const iz = Math.floor(point[1] / cell);
    let best = -1;
    let bestEnd = 0;
    let bestDistance = tolerance;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        const list = grid.get(`${ix + dx}:${iz + dz}`);
        if (!list) continue;
        for (const index of list) {
          if (!alive[index]) continue;
          for (const end of [0, 1]) {
            const distance = dist(point, segments[index][end]);
            if (distance < bestDistance) {
              bestDistance = distance;
              best = index;
              bestEnd = end;
            }
          }
        }
      }
    }
    return { best, bestEnd };
  };
  const loops: Ring[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    if (!alive[index]) continue;
    alive[index] = false;
    const points: Ring = [segments[index][0], segments[index][1]];
    const extend = (forward: boolean) => {
      for (let guard = 0; guard < segments.length; guard += 1) {
        const tip = forward ? points[points.length - 1] : points[0];
        const hit = nearest(tip);
        if (hit.best < 0) break;
        alive[hit.best] = false;
        const segment = segments[hit.best];
        const other = hit.bestEnd === 0 ? segment[1] : segment[0];
        if (forward) points.push(other);
        else points.unshift(other);
      }
    };
    extend(true);
    extend(false);
    const loop = dedupe(points, 0.04);
    if (loop.length > 8) loops.push(loop);
  }
  return loops;
}

function buildIndex(points: Pt[], cell: number) {
  const grid = new Map<string, Pt[]>();
  for (const point of points) {
    const key = `${Math.floor(point[0] / cell)}:${Math.floor(point[1] / cell)}`;
    const list = grid.get(key) ?? [];
    list.push(point);
    grid.set(key, list);
  }
  return {
    nearest(point: Pt, limit: number) {
      const reach = Math.ceil(limit / cell);
      const ix = Math.floor(point[0] / cell);
      const iz = Math.floor(point[1] / cell);
      let best: Pt | null = null;
      let bestDistance = limit;
      for (let dx = -reach; dx <= reach; dx += 1) {
        for (let dz = -reach; dz <= reach; dz += 1) {
          const list = grid.get(`${ix + dx}:${iz + dz}`);
          if (!list) continue;
          for (const other of list) {
            const distance = dist(point, other);
            if (distance < bestDistance) {
              bestDistance = distance;
              best = other;
            }
          }
        }
      }
      return best;
    },
  };
}

function crossesCourt(a: Pt, b: Pt, rings: Ring[]) {
  for (let step = 1; step <= 4; step += 1) {
    const t = step / 5;
    const x = a[0] + (b[0] - a[0]) * t;
    const z = a[1] + (b[1] - a[1]) * t;
    if (rings.some((ring) => pointInsideRing(ring.map(([px, pz]) => ({ x: px, z: pz })), x, z))) return true;
  }
  return false;
}

function ringDistance(point: Pt, ring: Ring) {
  let best = Infinity;
  for (let index = 0; index < ring.length; index += 1) {
    const a = ring[index];
    const b = ring[(index + 1) % ring.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const length = dx * dx + dz * dz || 1;
    const t = Math.min(1, Math.max(0, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / length));
    best = Math.min(best, Math.hypot(point[0] - a[0] - dx * t, point[1] - a[1] - dz * t));
  }
  return best;
}

function pullToWalls(loop: Ring, walls: ReturnType<typeof buildIndex>, openings: ReturnType<typeof buildIndex>, courts: Ring[], limit: number, courtWalls?: ReturnType<typeof buildIndex>) {
  const out: Ring = [];
  for (let index = 0; index < loop.length; index += 1) {
    const at = loop[index];
    const besideCourt = courtWalls ? courts.some((ring) => ringDistance(at, ring) < 9) : false;
    const wall = besideCourt ? courtWalls!.nearest(at, 8) ?? walls.nearest(at, limit) : walls.nearest(at, limit);
    const opening = openings.nearest(at, 2.8);
    let chosen: Pt | null = at;
    const blocked = wall ? crossesCourt(at, wall, courts) : false;
    if (wall && !blocked && !(opening && dist(at, wall) > 2.4)) chosen = wall;
    else if (opening && !besideCourt) chosen = null;
    if (!chosen) continue;
    const previous = out[out.length - 1];
    if (previous && dist(previous, chosen) > dist(previous, at) + 6) chosen = at;
    out.push(chosen);
  }
  return decimate(dedupe(out, 0.2), 0.25);
}

function yRange(positions: Float32Array) {
  let minY = Infinity;
  let maxY = -Infinity;
  for (let index = 1; index < positions.length; index += 3) {
    minY = Math.min(minY, positions[index]);
    maxY = Math.max(maxY, positions[index]);
  }
  return { minY, maxY };
}

async function main() {
  const stored = JSON.parse(readFileSync(RECORD, "utf8")) as {
    elements?: { id?: string; positions?: string; indices?: string; triangles?: number; note?: string; occupancyId?: string; zoneId?: string }[];
    note?: string;
    [key: string]: unknown;
  };
  const grown = new Set((stored.elements ?? []).flatMap((element) => {
    if (!element.id?.startsWith("wall-growth:")) return [];
    return [element.id.slice("wall-growth:".length)];
  }));
  const wallPoints: Pt[] = [];
  const courtWallPoints: Pt[] = [];
  const courts = openSkyZones().map((zone) => zone.polygon.map((point) => [point.x, point.z] as Pt));
  const inCourt = (point: Pt) => courts.some((ring) => pointInsideRing(ring.map(([x, z]) => ({ x, z })), point[0], point[1]));

  for (const element of stored.elements ?? []) {
    if (!element.id?.startsWith("wall-growth:") || !element.positions || !element.indices) continue;
    const positions = decode(element.positions, true) as Float32Array;
    const indices = decode(element.indices, false) as Uint32Array;
    for (const [a, b] of sectionSegments(positions, indices, SLAB_Y + 0.02)) {
      const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (inCourt(mid)) courtWallPoints.push(mid);
      else wallPoints.push(mid);
    }
  }

  let morphology = 0;
  for (const name of readdirSync(PARTS)) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (grown.has(id)) continue;
    const body = JSON.parse(readFileSync(path.join(PARTS, name), "utf8")) as { positions?: string; indices?: string };
    if (!body.positions || !body.indices) continue;
    const positions = decode(body.positions, true) as Float32Array;
    const indices = decode(body.indices, false) as Uint32Array;
    const { minY, maxY } = yRange(positions);
    const cut = Math.min(Math.max(minY + 0.45, SLAB_Y + 0.05), minY + 1.6);
    if (!(minY < cut && maxY > cut)) continue;
    morphology += 1;
    for (const [a, b] of sectionSegments(positions, indices, cut)) {
      const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (inCourt(mid)) courtWallPoints.push(mid);
      else wallPoints.push(mid);
    }
  }

  const exterior = readEnclosureReferenceMesh("exterior");
  const shellLoops = chainSegments(sectionSegments(exterior.positions, exterior.indices, SLAB_Y), 0.35)
    .map((loop) => dedupe(loop, 0.08))
    .filter((loop) => Math.abs(signed(loop)) > 400);
  const openingsMesh = readEnclosureReferenceMesh("openings");
  const openingPoints: Pt[] = [];
  for (let triangle = 0; triangle < openingsMesh.indices.length; triangle += 3) {
    let y = 0;
    const centroid: Pt = [0, 0];
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = openingsMesh.indices[triangle + corner] * 3;
      centroid[0] += openingsMesh.positions[vertex];
      centroid[1] += openingsMesh.positions[vertex + 2];
      y += openingsMesh.positions[vertex + 1];
    }
    y /= 3;
    if (y < 0 || y > 8) continue;
    openingPoints.push([centroid[0] / 3, centroid[1] / 3]);
  }

  const walls = buildIndex(wallPoints, 4);
  const courtWalls = buildIndex([...courtWallPoints, ...wallPoints], 4);
  const openings = buildIndex(openingPoints, 4);
  const shellDistances: number[] = [];
  for (const loop of shellLoops) {
    for (let index = 0; index < loop.length; index += 8) {
      const hit = walls.nearest(loop[index], SNAP);
      shellDistances.push(hit ? dist(loop[index], hit) : SNAP);
    }
  }
  shellDistances.sort((a, b) => a - b);
  const at = (fraction: number) => shellDistances[Math.floor(shellDistances.length * fraction)] ?? null;

  const pulled = shellLoops.flatMap((loop) => {
    const ring = pullToWalls(loop, walls, openings, courts, SNAP, courtWalls);
    if (ring.length < 8 || Math.abs(signed(ring)) < 300) return [];
    if (signed(ring) < 0) ring.reverse();
    return [ring];
  });
  const courtRings = courts.map((loop) => {
    const ring = pullToWalls(loop, courtWalls, openings, [], 8);
    const original = Math.abs(signed(loop));
    const next = Math.abs(signed(ring));
    const stable = ring.length >= 8 && original > 20 && next > original * 0.8 && next < original * 1.2;
    const chosen = stable ? ring : loop;
    if (signed(chosen) < 0) chosen.reverse();
    return chosen;
  });

  const { default: load } = await import("manifold-3d");
  const wasm = await load();
  wasm.setup();
  const { CrossSection } = wasm;
  let shape = new CrossSection(pulled, "Positive").simplify(0.35);
  if (courtRings.length) {
    const court = new CrossSection(courtRings, "Positive");
    const cut = shape.subtract(court);
    shape.delete();
    court.delete();
    shape = cut.simplify(0.3);
  }
  const kept = (shape.toPolygons() as Ring[]).filter((loop) => signed(loop) < -40 || signed(loop) > 300);
  const largest = kept.filter((loop) => signed(loop) > 0).sort((a, b) => signed(b) - signed(a))[0];
  const plate = kept.filter((loop) => signed(loop) < 0 || loop === largest);
  shape.delete();

  const corners = plate.flat();
  const faces = wasm.triangulate(plate, 0.2, false) as [number, number, number][];
  const positions = new Float32Array(corners.length * 6);
  corners.forEach(([x, z], index) => {
    positions[index * 3] = x;
    positions[index * 3 + 1] = THICK;
    positions[index * 3 + 2] = z;
    const bottom = (corners.length + index) * 3;
    positions[bottom] = x;
    positions[bottom + 1] = 0;
    positions[bottom + 2] = z;
  });
  const indices = new Uint32Array(faces.length * 6 + plate.reduce((sum, loop) => sum + loop.length, 0) * 6);
  let cursor = 0;
  const count = corners.length;
  for (const [a, b, c] of faces) {
    indices[cursor++] = a;
    indices[cursor++] = b;
    indices[cursor++] = c;
    indices[cursor++] = count + a;
    indices[cursor++] = count + c;
    indices[cursor++] = count + b;
  }
  let base = 0;
  for (const loop of plate) {
    for (let index = 0; index < loop.length; index += 1) {
      const next = (index + 1) % loop.length;
      const topA = base + index;
      const topB = base + next;
      indices[cursor++] = topA;
      indices[cursor++] = count + topB;
      indices[cursor++] = count + topA;
      indices[cursor++] = topA;
      indices[cursor++] = topB;
      indices[cursor++] = count + topB;
    }
    base += loop.length;
  }
  const mesh = encodeMesh(positions, indices.subarray(0, cursor));
  const elements = stored.elements ?? [];
  const slab = {
    id: "building-floor:slab",
    note: "Ground slab perimeter follows wall contact sections. Enclosure fills only the runs without a wall. Courtyards stay open and entrances close on a threshold. The top is flat.",
    ...mesh,
  };
  const nextElements = elements.some((element) => element.id === "building-floor:slab")
    ? elements.map((element) => element.id === "building-floor:slab" ? slab : element)
    : [slab, ...elements];
  writeFileSync(RECORD, JSON.stringify({
    ...stored,
    contract: THREE_ROOM_TRIAL_GEOMETRY_CONTRACT,
    status: "provisional",
    approved: false,
    acceptedModel: false,
    exteriorRoof: "excluded",
    replacesSharedFloor: false,
    elements: nextElements,
  }));
  const onPlate = (x: number, z: number) => {
    let wind = 0;
    for (const loop of plate) {
      let hit = false;
      for (let index = 0, previous = loop.length - 1; index < loop.length; previous = index, index += 1) {
        const a = loop[index];
        const b = loop[previous];
        if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1] + 1e-12) + a[0]) hit = !hit;
      }
      if (hit) wind += Math.sign(signed(loop));
    }
    return wind > 0;
  };
  const filletSamples: Pt[] = [];
  for (const element of stored.elements ?? []) {
    if (!element.id?.startsWith("wall-growth:") || !element.positions || !element.indices) continue;
    const decoded = decode(element.positions, true) as Float32Array;
    const decodedIndex = decode(element.indices, false) as Uint32Array;
    const segments = sectionSegments(decoded, decodedIndex, SLAB_Y + 0.02);
    for (let index = 0; index < segments.length; index += 12) filletSamples.push(segments[index][0]);
  }
  const filletInside = filletSamples.filter((point) => onPlate(point[0], point[1])).length;
  const courtCenters = courtRings.filter((ring) => {
    const x = ring.reduce((sum, point) => sum + point[0], 0) / ring.length;
    const z = ring.reduce((sum, point) => sum + point[1], 0) / ring.length;
    return onPlate(x, z);
  }).length;
  const areaSf = Math.round(plate.reduce((sum, loop) => sum + signed(loop), 0));
  console.log({
    grown: grown.size,
    morphology,
    wallPoints: wallPoints.length,
    courtWallPoints: courtWallPoints.length,
    shellLoops: shellLoops.map((loop) => Math.round(signed(loop))).sort((a, b) => b - a).slice(0, 8),
    shellToWall: { d10: at(0.1), d50: at(0.5), d90: at(0.9) },
    pulled: pulled.length,
    courts: courtRings.length,
    courtCentersInside: courtCenters,
    courtAreas: courtRings.map((ring) => Math.round(signed(ring))),
    filletInside,
    filletSamples: filletSamples.length,
    areaSf,
    outers: plate.filter((loop) => signed(loop) > 0).length,
    holes: plate.filter((loop) => signed(loop) < 0).length,
    triangles: mesh.triangles,
    pieces: plate.map((loop) => Math.round(signed(loop))).sort((a, b) => b - a).slice(0, 8),
  });
}

main();
