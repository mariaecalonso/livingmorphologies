/**
 * Close wall pairs on S2g-fuse-interior-v3, written as J-lofts in site coordinates.
 * Usage: npx tsx scripts/find-joins.ts
 * Sections use world X in x1/x2 and world Z in z, the same frame as U01.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { gridFor, rasterizeSolids } from "../lib/interpretation/reformation/volume";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
function flagValue(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const SOURCE = flagValue("--source") ? path.resolve(flagValue("--source")!) : path.join(BLOCK, "S2g-fuse-interior-v3");
const UNIONS = flagValue("--unions") ? path.resolve(flagValue("--unions")!) : path.join(ROOT, "data", "interpretation", "unions.json");
const PATHS = path.join(ROOT, "data", "interpretation", "circulation-paths.json");
const PLAN = path.join(ROOT, "data", "interpretation", "circulation-plan.json");
const REVIEW = flagValue("--review") ? path.resolve(flagValue("--review")!) : path.join(BLOCK, "review");
const NO_CIRCULATION = process.argv.includes("--no-circulation");
const CIRCLE = { x: 38, z: -446 };
const VOXEL = 1;
const SEARCH = 15;
const OVERLAP = Number(flagValue("--overlap") ?? 0.15);

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Col = { piece: string; comp: string; x: number; z: number; minY: number; maxY: number };
type Hit = {
  axis: "x" | "z";
  along: number;
  acrossA: number;
  acrossB: number;
  gap: number;
  top: number;
  overlap: number;
  thickA: number;
  thickB: number;
  pieceA: string;
  pieceB: string;
  compA: string;
  compB: string;
};
type Section = { z: number; x1: number; x2: number; top: number };
type Group = {
  hits: Hit[];
  gap: number;
  x: number;
  z: number;
  axis: "x" | "z";
  pieceA: string;
  pieceB: string;
  compA: string;
  compB: string;
  thicker: number;
  span: number;
  niche: boolean;
};

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function boundsOf(mesh: Mesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]); minY = Math.min(minY, p[i + 1]); minZ = Math.min(minZ, p[i + 2]);
    maxX = Math.max(maxX, p[i]); maxY = Math.max(maxY, p[i + 1]); maxZ = Math.max(maxZ, p[i + 2]);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function ringOf(section: Section, radius: number, overlap: number) {
  const x1 = section.x1 - overlap;
  const x2 = section.x2 + overlap;
  const top = section.top;
  if (radius < 0.05) return [[x1, 0], [x1, top], [x2, top], [x2, 0]] as [number, number][];
  const left = (theta: number): [number, number] => [x1 - radius + radius * Math.cos(theta), radius + radius * Math.sin(theta)];
  const right = (theta: number): [number, number] => [x2 + radius + radius * Math.cos(theta), radius + radius * Math.sin(theta)];
  return [left(-Math.PI / 2), left(-Math.PI / 3), left(-Math.PI / 6), left(0), [x1, top], [x2, top], right(Math.PI), right(Math.PI * 7 / 6), right(Math.PI * 4 / 3), right(Math.PI * 3 / 2)] as [number, number][];
}

function loftMesh(sections: Section[], radius: number, overlap: number) {
  const rings = sections.map((section) => ringOf(section, radius, overlap));
  const count = rings[0].length;
  const positions: number[] = [];
  const indices: number[] = [];
  rings.forEach((ring, sectionIndex) => ring.forEach(([x, y]) => positions.push(x, y, sections[sectionIndex].z)));
  const at = (sectionIndex: number, point: number) => sectionIndex * count + point;
  for (let sectionIndex = 0; sectionIndex < rings.length - 1; sectionIndex += 1) {
    for (let point = 0; point < count; point += 1) {
      const next = (point + 1) % count;
      const a = at(sectionIndex, point), b = at(sectionIndex, next), c = at(sectionIndex + 1, next), d = at(sectionIndex + 1, point);
      indices.push(a, b, c, a, c, d);
    }
  }
  for (let point = 1; point < count - 1; point += 1) indices.push(0, point + 1, point);
  const last = (rings.length - 1) * count;
  for (let point = 1; point < count - 1; point += 1) indices.push(last, last + point, last + point + 1);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function centroid(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    x += mesh.positions[i]; y += mesh.positions[i + 1]; z += mesh.positions[i + 2]; n += 1;
  }
  return { x: x / n, y: y / n, z: z / n };
}

function volumeOf(mesh: Mesh) {
  let sum = 0;
  const p = mesh.positions, ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    sum += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]);
    sum += p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]);
    sum += p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return Math.abs(sum) / 6;
}

function columnsOf(label: string, mesh: Mesh) {
  const box = boundsOf(mesh);
  const grid = gridFor(box, VOXEL, 1);
  rasterizeSolids(grid, [{ ...mesh, id: label, faces: mesh.indices.length / 3, ...box } as never]);
  const { nx, ny, nz, originX, originY, originZ } = grid;
  const labels = new Int32Array(grid.cells.length);
  labels.fill(-1);
  const cols: Col[] = [];
  let nextId = 0;
  for (let start = 0; start < grid.cells.length; start += 1) {
    if (!grid.cells[start] || labels[start] >= 0) continue;
    const id = nextId;
    nextId += 1;
    const piece = `${label}:${id}`;
    const span = new Map<number, { minY: number; maxY: number; x: number; z: number }>();
    const queue = [start];
    labels[start] = id;
    for (let head = 0; head < queue.length; head += 1) {
      const at = queue[head];
      const x = at % nx;
      const y = Math.floor(at / nx) % ny;
      const z = Math.floor(at / (nx * ny));
      const feet = originY + (y + 0.5) * VOXEL;
      if (feet >= 0) {
        const key = x + nx * z;
        const column = span.get(key);
        const worldX = originX + (x + 0.5) * VOXEL;
        const worldZ = originZ + (z + 0.5) * VOXEL;
        if (!column) span.set(key, { minY: feet, maxY: feet, x: worldX, z: worldZ });
        else { column.minY = Math.min(column.minY, feet); column.maxY = Math.max(column.maxY, feet); }
      }
      const next = [x > 0 ? at - 1 : -1, x + 1 < nx ? at + 1 : -1, y > 0 ? at - nx : -1, y + 1 < ny ? at + nx : -1, z > 0 ? at - nx * ny : -1, z + 1 < nz ? at + nx * ny : -1];
      for (const neighbor of next) {
        if (neighbor < 0 || labels[neighbor] >= 0 || !grid.cells[neighbor]) continue;
        labels[neighbor] = id;
        queue.push(neighbor);
      }
    }
    for (const column of span.values()) {
      if (column.maxY - column.minY < 8 || column.minY > 1.5) continue;
      cols.push({ piece, comp: label, x: column.x, z: column.z, minY: column.minY, maxY: column.maxY });
    }
  }
  return cols;
}

function keyOf(x: number, z: number) {
  return `${Math.round(x)},${Math.round(z)}`;
}

function onFloor(floor: Set<string>, x: number, z: number) {
  return floor.has(keyOf(x, z)) || floor.has(keyOf(x + 1, z)) || floor.has(keyOf(x, z + 1));
}

function findGroups(cell: Map<string, Col>, floor: Set<string>) {
  const hits: Hit[] = [];
  const near: { gap: number; x: number; z: number; reason: string; pieces: string }[] = [];
  const noteNear = (x: number, z: number, gap: number, reason: string, pieces: string) => {
    if (Math.hypot(x - CIRCLE.x, z - CIRCLE.z) <= 30) near.push({ gap: Number(gap.toFixed(2)), x: Number(x.toFixed(1)), z: Number(z.toFixed(1)), reason, pieces });
  };
  const depth = (column: Col, dirX: number, dirZ: number) => {
    let thick = VOXEL;
    for (let step = 1; step <= 12; step += 1) {
      const next = cell.get(keyOf(column.x + dirX * step, column.z + dirZ * step));
      if (!next || next.piece !== column.piece) break;
      thick += VOXEL;
    }
    return thick;
  };
  for (const column of cell.values()) {
    for (let angle = 0; angle < 16; angle += 1) {
      const dx = Math.cos(angle * Math.PI / 8);
      const dz = Math.sin(angle * Math.PI / 8);
      let emptyAt = 0;
      for (let dist = 1; dist <= SEARCH + 1; dist += 0.5) {
        const other = cell.get(keyOf(column.x + dx * dist, column.z + dz * dist));
        if (!other) {
          if (!emptyAt) emptyAt = dist;
          continue;
        }
        if (other.piece === column.piece && !emptyAt) continue;
        if (!emptyAt) break;
        const gap = dist - emptyAt;
        const x = (column.x + other.x) / 2;
        const z = (column.z + other.z) / 2;
        const y0 = Math.max(column.minY, other.minY);
        const y1 = Math.min(column.maxY, other.maxY);
        const px = -dz;
        const pz = dx;
        const midX = column.x + dx * (emptyAt + gap / 2);
        const midZ = column.z + dz * (emptyAt + gap / 2);
        const sideEmpty = !cell.get(keyOf(midX + px * 1.5, midZ + pz * 1.5)) && !cell.get(keyOf(midX - px * 1.5, midZ - pz * 1.5));
        const inside = onFloor(floor, midX, midZ);
        const wallExtends = [2, 4].some((step) => {
          const left = cell.get(keyOf(column.x + px * step, column.z + pz * step));
          const right = cell.get(keyOf(column.x - px * step, column.z - pz * step));
          return left?.piece === column.piece || right?.piece === column.piece;
        });
        let reason = "";
        if (gap < 1.5) reason = "already touching";
        else if (gap > SEARCH) reason = "gap over 15 ft";
        else if (!inside) reason = "outside the floor";
        else if (!sideEmpty) reason = "not a facing gap";
        else if (!wallExtends) reason = "not a facing surface";
        else if (y1 - y0 < 6) reason = "vertical overlap under 6 ft";
        else if (column.maxY - column.minY < 8 || other.maxY - other.minY < 8) reason = "shorter than 8 ft";
        if (reason) {
          noteNear(x, z, gap, reason, `${column.piece} ${other.piece}`);
          break;
        }
        const axis: "x" | "z" = Math.abs(other.x - column.x) >= Math.abs(other.z - column.z) ? "x" : "z";
        const sign = axis === "x" ? Math.sign(other.x - column.x) || 1 : Math.sign(other.z - column.z) || 1;
        const acrossA = axis === "x" ? column.x : column.z;
        const acrossB = axis === "x" ? other.x : other.z;
        if ((axis === "x" ? sign : sign) === 0) break;
        const ordered = (axis === "x" ? other.x - column.x : other.z - column.z) >= 0;
        hits.push({
          axis,
          along: axis === "x" ? (column.z + other.z) / 2 : (column.x + other.x) / 2,
          acrossA: (ordered ? acrossA : acrossB) + (ordered ? 1 : -1) * 0,
          acrossB: (ordered ? acrossB : acrossA),
          gap,
          top: y1,
          overlap: y1 - y0,
          thickA: depth(column, axis === "x" ? -sign : 0, axis === "z" ? -sign : 0),
          thickB: depth(other, axis === "x" ? sign : 0, axis === "z" ? sign : 0),
          pieceA: ordered ? column.piece : other.piece,
          pieceB: ordered ? other.piece : column.piece,
          compA: ordered ? column.comp : other.comp,
          compB: ordered ? other.comp : column.comp,
        });
        break;
      }
    }
  }
  hits.sort((a, b) => {
    const pair = (hit: Hit) => [hit.pieceA, hit.pieceB].sort().join("|");
    const ka = `${a.axis}|${pair(a)}|${Math.round((a.acrossA + a.acrossB) / 6)}`;
    const kb = `${b.axis}|${pair(b)}|${Math.round((b.acrossA + b.acrossB) / 6)}`;
    return ka < kb ? -1 : ka > kb ? 1 : a.along - b.along;
  });
  const groups: Hit[][] = [];
  for (const hit of hits) {
    const prev = groups[groups.length - 1]?.[groups[groups.length - 1].length - 1];
    const pair = (hit: Hit) => [hit.pieceA, hit.pieceB].sort().join("|");
    const same = prev && prev.axis === hit.axis && pair(prev) === pair(hit) && Math.abs((prev.acrossA + prev.acrossB) - (hit.acrossA + hit.acrossB)) < 4 && hit.along - prev.along <= 5 && Math.abs(prev.gap - hit.gap) < 3;
    if (same) groups[groups.length - 1].push(hit);
    else groups.push([hit]);
  }
  const tall = (x: number, z: number) => {
    const occupant = cell.get(keyOf(x, z));
    return Boolean(occupant && occupant.maxY - occupant.minY >= 8);
  };
  const made: Group[] = groups.map((group) => {
    const gap = Math.min(...group.map((hit) => hit.gap));
    const mid = group[Math.floor(group.length / 2)];
    const lo = Math.min(mid.acrossA, mid.acrossB);
    const hi = Math.max(mid.acrossA, mid.acrossB);
    const along = group.reduce((sum, hit) => sum + hit.along, 0) / group.length;
    const x = mid.axis === "x" ? (lo + hi) / 2 : along;
    const z = mid.axis === "x" ? along : (lo + hi) / 2;
    const span = Math.max(2, group[group.length - 1].along - group[0].along);
    const start = group[0];
    const end = group[group.length - 1];
    const dir = span < 0.5 ? 0 : 1;
    const before = start.axis === "x" ? { x: (Math.min(start.acrossA, start.acrossB) + Math.max(start.acrossA, start.acrossB)) / 2, z: start.along - 3 * dir } : { x: start.along - 3, z: (Math.min(start.acrossA, start.acrossB) + Math.max(start.acrossA, start.acrossB)) / 2 };
    const after = end.axis === "x" ? { x: (Math.min(end.acrossA, end.acrossB) + Math.max(end.acrossA, end.acrossB)) / 2, z: end.along + 3 } : { x: end.along + 3, z: (Math.min(end.acrossA, end.acrossB) + Math.max(end.acrossA, end.acrossB)) / 2 };
    const niche = group.length >= 2 && tall(before.x, before.z) && tall(after.x, after.z);
    return {
      hits: group, gap, x, z, axis: mid.axis, pieceA: mid.pieceA, pieceB: mid.pieceB, compA: mid.compA, compB: mid.compB,
      thicker: Math.max(...group.map((hit) => Math.max(hit.thickA, hit.thickB))), span, niche,
    };
  });
  return { groups: made, near };
}

function loftFor(group: Group) {
  const narrow = group.hits.reduce((best, hit) => (hit.gap < best.gap ? hit : best));
  const faceLo = Math.min(narrow.acrossA, narrow.acrossB);
  const faceHi = Math.max(narrow.acrossA, narrow.acrossB);
  const top = Math.min(...group.hits.map((hit) => hit.top), 24);
  const requested = Math.min(10, Math.max(3, group.thicker * 3));
  const gapSpan = Math.max(0.5, faceHi - faceLo);
  const fillet = Math.max(0, Math.min(requested, group.thicker, top - 1, gapSpan * 0.45));
  const alongThick = Math.min(Math.max(group.span, 2), Math.max(group.thicker, 2));
  const half = alongThick / 2;
  if (narrow.axis === "x") {
    const sections: Section[] = [
      { z: Number((narrow.along - half).toFixed(2)), x1: Number(faceLo.toFixed(2)), x2: Number(faceHi.toFixed(2)), top: Number(top.toFixed(2)) },
      { z: Number((narrow.along + half).toFixed(2)), x1: Number(faceLo.toFixed(2)), x2: Number(faceHi.toFixed(2)), top: Number(top.toFixed(2)) },
    ];
    return { sections, fillet: Number(fillet.toFixed(2)), overlap: OVERLAP, faceLo, faceHi, thick: alongThick };
  }
  const body = Math.max(1.5, alongThick - 2 * Math.min(fillet, alongThick * 0.25));
  const used = Math.min(fillet, Math.max(0, (alongThick - body) / 2));
  const sections: Section[] = [
    { z: Number((faceLo - OVERLAP).toFixed(2)), x1: Number((narrow.along - body / 2).toFixed(2)), x2: Number((narrow.along + body / 2).toFixed(2)), top: Number(top.toFixed(2)) },
    { z: Number((faceHi + OVERLAP).toFixed(2)), x1: Number((narrow.along - body / 2).toFixed(2)), x2: Number((narrow.along + body / 2).toFixed(2)), top: Number(top.toFixed(2)) },
  ];
  return { sections, fillet: Number(used.toFixed(2)), overlap: OVERLAP, faceLo, faceHi, thick: alongThick };
}

function verify(group: Group, mesh: Mesh, cell: Map<string, Col>, faceLo: number, faceHi: number) {
  const center = centroid(mesh);
  const across = group.axis === "x" ? center.x : center.z;
  const inGap = across > faceLo + 0.2 && across < faceHi - 0.2;
  const occupant = cell.get(keyOf(center.x, center.z));
  const empty = !occupant || occupant.maxY < 4;
  const touch = (piece: string, x: number, z: number) => {
    for (const dx of [-1.5, -0.5, 0.5, 1.5]) {
      for (const dz of [-1.5, -0.5, 0.5, 1.5]) {
        const found = cell.get(keyOf(x + dx, z + dz));
        if (found?.piece === piece) return true;
      }
    }
    return false;
  };
  const endA = group.axis === "x" ? { x: faceLo - 0.5, z: center.z } : { x: center.x, z: faceLo - 0.5 };
  const endB = group.axis === "x" ? { x: faceHi + 0.5, z: center.z } : { x: center.x, z: faceHi + 0.5 };
  const touches = touch(group.pieceA, endA.x, endA.z) && touch(group.pieceB, endB.x, endB.z);
  const reasons = [inGap ? "" : "centroid outside the gap", empty ? "" : "centroid inside a solid", touches ? "" : "does not touch both pieces"].filter(Boolean);
  return { ok: reasons.length === 0, reasons, center };
}

type Pt = { x: number; z: number };
type Route = { id: string; kind?: string; points: Pt[] };

function distTo(points: Pt[], x: number, z: number) {
  let best = Infinity;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1], b = points[i];
    const dx = b.x - a.x, dz = b.z - a.z, len = dx * dx + dz * dz;
    const t = len < 1e-8 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len));
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  return best;
}

function rectOf(sections: Section[]) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const section of sections) {
    minX = Math.min(minX, section.x1); maxX = Math.max(maxX, section.x2);
    minZ = Math.min(minZ, section.z); maxZ = Math.max(maxZ, section.z);
  }
  return { minX, maxX, minZ, maxZ };
}

function covers(rect: { minX: number; maxX: number; minZ: number; maxZ: number }, route: Route) {
  if (route.kind === "entrance") return false;
  const half = route.kind === "main" ? 5 : 4;
  const samples = [
    { x: rect.minX, z: rect.minZ }, { x: rect.maxX, z: rect.minZ }, { x: rect.minX, z: rect.maxZ }, { x: rect.maxX, z: rect.maxZ },
    { x: (rect.minX + rect.maxX) / 2, z: (rect.minZ + rect.maxZ) / 2 },
  ];
  return samples.every((sample) => distTo(route.points, sample.x, sample.z) <= half + 0.5);
}

function inside(rect: { minX: number; maxX: number; minZ: number; maxZ: number }, point: Pt) {
  return point.x >= rect.minX && point.x <= rect.maxX && point.z >= rect.minZ && point.z <= rect.maxZ;
}

function reroute(route: Route, rect: { minX: number; maxX: number; minZ: number; maxZ: number }, door: Pt | null) {
  const hit = route.points.some((point) => inside(rect, point)) || covers(rect, route);
  if (!hit) return route.points;
  if (door) {
    const kept = route.points.filter((point) => !inside(rect, point));
    const before = kept.filter((point) => point.z < door.z || point.x < door.x);
    return [...before, door, ...kept.filter((point) => !before.includes(point))];
  }
  const outside = route.points.map((point, index) => ({ point, index, in: inside(rect, point) }));
  const first = outside.findIndex((item) => item.in);
  if (first < 0) {
    const center = { x: (rect.minX + rect.maxX) / 2, z: (rect.minZ + rect.maxZ) / 2 };
    let cut = 0;
    let best = Infinity;
    for (let i = 0; i < route.points.length; i += 1) {
      const d = Math.hypot(route.points[i].x - center.x, route.points[i].z - center.z);
      if (d < best) { best = d; cut = i; }
    }
    const end = route.points[cut];
    const face = {
      x: Math.min(rect.maxX, Math.max(rect.minX, end.x)),
      z: end.z < rect.minZ ? rect.minZ : end.z > rect.maxZ ? rect.maxZ : end.z,
    };
    return cut >= route.points.length / 2 ? [...route.points.slice(0, cut), face] : [face, ...route.points.slice(cut + 1)];
  }
  const face = route.points[Math.max(0, first - 1)];
  return route.points.slice(0, first).concat([face]);
}

async function draw(orange: { id: string; x: number; z: number; x1: number; z1: number; x2: number; z2: number }[], blue: { x: number; z: number; gap: number }[], dots: [number, number][]) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of dots) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  minX -= 20; maxX += 20; minZ -= 20; maxZ += 20;
  const width = 1600, height = 1000;
  const sx = (x: number) => (x - minX) / (maxX - minX) * (width - 80) + 40;
  const sz = (z: number) => (maxZ - z) / (maxZ - minZ) * (height - 80) + 40;
  const dust = dots.map(([x, z]) => `<circle cx="${sx(x).toFixed(1)}" cy="${sz(z).toFixed(1)}" r="0.7" fill="#2a2a2a"/>`).join("");
  const blues = blue.map((item) => `<circle cx="${sx(item.x).toFixed(1)}" cy="${sz(item.z).toFixed(1)}" r="5" fill="#49d7de"/>`).join("");
  const marks = orange.map((item, index) => `<g><line x1="${sx(item.x1).toFixed(1)}" y1="${sz(item.z1).toFixed(1)}" x2="${sx(item.x2).toFixed(1)}" y2="${sz(item.z2).toFixed(1)}" stroke="#c77e5f" stroke-width="4"/><circle cx="${sx(item.x).toFixed(1)}" cy="${sz(item.z).toFixed(1)}" r="8" fill="#c77e5f"/><text x="${(sx(item.x) + 10).toFixed(1)}" y="${(sz(item.z) - 6).toFixed(1)}" fill="#c77e5f" font-size="16" font-family="Arial">${index + 1}</text></g>`).join("");
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#000"/>${dust}${blues}${marks}</svg>`;
  const folder = REVIEW;
  mkdirSync(folder, { recursive: true });
  const png = path.join(folder, "joins-top.png");
  await sharp(Buffer.from(svg)).png().toFile(png);
  return png;
}

function main() {
  const files = readdirSync(SOURCE).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  const columns: Col[] = [];
  const dots: [number, number][] = [];
  for (const file of files) {
    const label = file.match(/(\d+)/)?.[1] ?? file;
    const mesh = readObj(path.join(SOURCE, file));
    for (let i = 0; i < mesh.positions.length; i += 180) dots.push([mesh.positions[i], mesh.positions[i + 2]]);
    const found = columnsOf(label, mesh);
    columns.push(...found);
    console.log(`${label} columns ${found.length}`);
  }
  const cell = new Map<string, Col>();
  for (const column of columns) {
    const key = keyOf(column.x, column.z);
    const previous = cell.get(key);
    if (!previous || column.maxY > previous.maxY) cell.set(key, column);
  }
  const floor = new Set<string>();
  const slab = readObj(path.join(SOURCE, "floor.obj"));
  for (let index = 0; index < slab.indices.length; index += 3) {
    const ia = slab.indices[index] * 3, ib = slab.indices[index + 1] * 3, ic = slab.indices[index + 2] * 3;
    const ax = slab.positions[ia], az = slab.positions[ia + 2];
    const bx = slab.positions[ib], bz = slab.positions[ib + 2];
    const cx = slab.positions[ic], cz = slab.positions[ic + 2];
    const minX = Math.floor(Math.min(ax, bx, cx));
    const maxX = Math.ceil(Math.max(ax, bx, cx));
    const minZ = Math.floor(Math.min(az, bz, cz));
    const maxZ = Math.ceil(Math.max(az, bz, cz));
    for (let x = minX; x <= maxX; x += 1) {
      for (let z = minZ; z <= maxZ; z += 1) floor.add(keyOf(x, z));
    }
  }
  const found = findGroups(cell, floor);
  const nearCircle = [...cell.values()].filter((column) => Math.hypot(column.x - CIRCLE.x, column.z - CIRCLE.z) <= 18);
  let probed: { a: Col; b: Col; gap: number; rule: string; score: number } | null = null;
  for (const a of nearCircle) {
    for (const b of nearCircle) {
      if (a === b) continue;
      const dx = b.x - a.x, dz = b.z - a.z;
      const length = Math.hypot(dx, dz);
      if (length < 2 || length > SEARCH + 2) continue;
      const t = Math.max(0, Math.min(1, ((CIRCLE.x - a.x) * dx + (CIRCLE.z - a.z) * dz) / (length * length)));
      const px = a.x + dx * t, pz = a.z + dz * t;
      if (t < 0.2 || t > 0.8 || Math.hypot(px - CIRCLE.x, pz - CIRCLE.z) > 4) continue;
      const midOcc = cell.get(keyOf(px, pz));
      if (midOcc && midOcc.maxY >= 8) continue;
      let blocked = false;
      const steps = Math.ceil(length);
      for (let step = 1; step < steps; step += 1) {
        const sx = a.x + dx * step / steps, sz = a.z + dz * step / steps;
        const occupant = cell.get(keyOf(sx, sz));
        if (occupant && occupant.piece !== a.piece && occupant.piece !== b.piece) blocked = true;
      }
      if (blocked) continue;
      const overlap = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
      let rule = "";
      if (!onFloor(floor, px, pz)) rule = "outside the floor";
      else if (overlap < 6) rule = "vertical overlap under 6 ft";
      else if (a.maxY - a.minY < 8 || b.maxY - b.minY < 8) rule = "shorter than 8 ft";
      const gap = Math.max(0, length - VOXEL);
      const score = Math.hypot(px - CIRCLE.x, pz - CIRCLE.z);
      if (!probed || score < probed.score - 0.25 || (Math.abs(score - probed.score) <= 0.25 && gap < probed.gap)) probed = { a, b, gap, rule, score };
    }
  }
  const circled = [...found.groups].sort((a, b) => Math.hypot(a.x - CIRCLE.x, a.z - CIRCLE.z) - Math.hypot(b.x - CIRCLE.x, b.z - CIRCLE.z))[0];
  const circledDistance = probed ? Math.hypot((probed.a.x + probed.b.x) / 2 - CIRCLE.x, (probed.a.z + probed.b.z) / 2 - CIRCLE.z) : circled ? Math.hypot(circled.x - CIRCLE.x, circled.z - CIRCLE.z) : Infinity;
  const circledGap = probed ? probed.gap : circled && circledDistance <= 40 ? circled.gap : 10;
  const limit = Math.max(10, circledGap);
  const open: Group[] = [];
  for (const group of found.groups.filter((item) => !item.niche).sort((a, b) => a.gap - b.gap)) {
    const pair = [group.pieceA, group.pieceB].sort().join("|");
    const near = open.some((other) => [other.pieceA, other.pieceB].sort().join("|") === pair && Math.hypot(other.x - group.x, other.z - group.z) < 8);
    if (!near) open.push(group);
  }
  const circledExcluded = probed?.rule || (circled && circledDistance <= 40 && circled.niche ? "niche: both ends of the gap are closed by a wall" : "");
  const pool = open.filter((group) => group.gap <= limit).sort((a, b) => a.gap - b.gap);
  if (circled && circledDistance <= 40 && circled.niche && !pool.includes(circled)) pool.unshift(circled);
  const chosen = pool.slice(0, 60);
  if (probed && !probed.rule && !chosen.some((group) => Math.hypot(group.x - CIRCLE.x, group.z - CIRCLE.z) < 8)) {
    const axis: "x" | "z" = Math.abs(probed.b.x - probed.a.x) >= Math.abs(probed.b.z - probed.a.z) ? "x" : "z";
    const ordered = (axis === "x" ? probed.b.x - probed.a.x : probed.b.z - probed.a.z) >= 0;
    const left = ordered ? probed.a : probed.b;
    const right = ordered ? probed.b : probed.a;
    const hit: Hit = {
      axis,
      along: axis === "x" ? (left.z + right.z) / 2 : (left.x + right.x) / 2,
      acrossA: axis === "x" ? left.x : left.z,
      acrossB: axis === "x" ? right.x : right.z,
      gap: probed.gap,
      top: Math.min(left.maxY, right.maxY),
      overlap: Math.min(left.maxY, right.maxY) - Math.max(left.minY, right.minY),
      thickA: 3,
      thickB: 3,
      pieceA: left.piece,
      pieceB: right.piece,
      compA: left.comp,
      compB: right.comp,
    };
    chosen.unshift({
      hits: [hit, { ...hit, along: hit.along + 2 }],
      gap: probed.gap,
      x: (left.x + right.x) / 2,
      z: (left.z + right.z) / 2,
      axis,
      pieceA: left.piece,
      pieceB: right.piece,
      compA: left.comp,
      compB: right.comp,
      thicker: 4,
      span: 4,
      niche: false,
    });
  }
  const blue = open.filter((group) => group.gap > limit && group.gap <= SEARCH);
  const built: Record<string, unknown>[] = [];
  const dropped: { pieces: string[]; gap: number; x: number; z: number; reasons: string[] }[] = [];
  const table: { id: string; pieces: string[]; gap: number; x: number; z: number; volume: number }[] = [];
  const orange: { id: string; x: number; z: number; x1: number; z1: number; x2: number; z2: number }[] = [];
  const foot: { id: string; rect: ReturnType<typeof rectOf> }[] = [];
  for (const group of chosen) {
    const loft = loftFor(group);
    const mesh = loftMesh(loft.sections, loft.fillet, loft.overlap);
    const check = verify(group, mesh, cell, loft.faceLo, loft.faceHi);
    const pieces = [group.pieceA, group.pieceB];
    if (!check.ok) {
      dropped.push({ pieces, gap: Number(group.gap.toFixed(2)), x: Number(group.x.toFixed(1)), z: Number(group.z.toFixed(1)), reasons: check.reasons });
      continue;
    }
    const id = `J${String(built.length + 1).padStart(2, "0")}`;
    const volume = volumeOf(mesh);
    const components = group.compA === group.compB ? [group.compA] : [group.compA, group.compB];
    built.push({
      id,
      components,
      pieces,
      site: { x: Number(check.center.x.toFixed(2)), z: Number(check.center.z.toFixed(2)) },
      gap: Number(group.gap.toFixed(2)),
      axis: group.axis,
      coordinates: "site",
      thickerWall: Number(group.thicker.toFixed(2)),
      lofts: [{
        id: `${id}-loft`,
        filletRadius: loft.fillet,
        requestedRadius: Math.min(10, Math.max(3, group.thicker * 3)),
        thickerWall: Number(group.thicker.toFixed(2)),
        overlap: loft.overlap,
        sections: loft.sections,
      }],
    });
    table.push({ id, pieces, gap: Number(group.gap.toFixed(2)), x: Number(check.center.x.toFixed(1)), z: Number(check.center.z.toFixed(1)), volume: Number(volume.toFixed(1)) });
    const rect = rectOf(loft.sections);
    orange.push({ id, x: check.center.x, z: check.center.z, x1: rect.minX, z1: rect.minZ, x2: rect.maxX, z2: rect.maxZ });
    foot.push({ id, rect });
  }
  const pathsBook = JSON.parse(readFileSync(PATHS, "utf8")) as { paths: Route[] };
  const plan = JSON.parse(readFileSync(PLAN, "utf8")) as { routes: Route[]; doors: { id: string; kind?: string; position: Pt }[] };
  const doors = plan.doors.filter((door) => door.kind === "existing").map((door) => ({ id: door.id, ...door.position }));
  const reroutes: { path: string; bridge: string; through: string }[] = [];
  for (const bridge of foot) {
    for (const route of pathsBook.paths) {
      if (!covers(bridge.rect, route)) continue;
      const door = doors.find((item) => Math.hypot(item.x - (bridge.rect.minX + bridge.rect.maxX) / 2, item.z - (bridge.rect.minZ + bridge.rect.maxZ) / 2) <= 12);
      const next = reroute(route, bridge.rect, door ? { x: door.x, z: door.z } : null);
      route.points = next;
      const planRoute = plan.routes.find((item) => item.id === route.id);
      if (planRoute) planRoute.points = next.map((point) => ({ x: point.x, z: point.z }));
      reroutes.push({ path: route.id, bridge: bridge.id, through: door ? door.id : "ended at the wall" });
    }
  }
  if (reroutes.length && !NO_CIRCULATION) {
    writeFileSync(PATHS, `${JSON.stringify(pathsBook, null, 2)}\n`);
    writeFileSync(PLAN, `${JSON.stringify(plan, null, 2)}\n`);
  }
  const book = JSON.parse(readFileSync(UNIONS, "utf8")) as { unions: Record<string, unknown>[] };
  for (const union of book.unions) {
    if (typeof union.id === "string" && /^A0[1-6]$/.test(union.id)) {
      union.deprecated = true;
      union.deprecatedReason = "Sections stored the along-axis in z and the gap in x, so apply-unions placed the bridge off the walls.";
    }
  }
  book.unions = book.unions.filter((union) => !(typeof union.id === "string" && union.id.startsWith("J")));
  book.unions.push(...built);
  writeFileSync(UNIONS, `${JSON.stringify(book, null, 2)}\n`);
  const report = {
    circle: CIRCLE,
    circled: probed ? {
      pieces: [probed.a.piece, probed.b.piece],
      gap: Number(probed.gap.toFixed(2)),
      x: Number(((probed.a.x + probed.b.x) / 2).toFixed(1)),
      z: Number(((probed.a.z + probed.b.z) / 2).toFixed(1)),
      distance: Number(circledDistance.toFixed(1)),
      excludedBy: circledExcluded || null,
      included: !probed.rule,
    } : { found: false, nearestRejections: found.near.slice(0, 8) },
    limit,
    built: table,
    dropped,
    widerThanLimit: blue.map((group) => ({ pieces: [group.pieceA, group.pieceB], gap: Number(group.gap.toFixed(2)), x: Number(group.x.toFixed(1)), z: Number(group.z.toFixed(1)) })),
    reroutes,
    niches: found.groups.filter((group) => group.niche).length,
  };
  mkdirSync(REVIEW, { recursive: true });
  writeFileSync(path.join(REVIEW, "joins-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return { report, orange, blue: blue.map((group) => ({ x: group.x, z: group.z, gap: group.gap })), dots };
}

const ready = main();
draw(ready.orange, ready.blue, ready.dots).then((png) => {
  console.log(JSON.stringify({ png, circled: ready.report.circled, limit: ready.report.limit, built: ready.report.built.length, dropped: ready.report.dropped.length, blue: ready.report.widerThanLimit.length, reroutes: ready.report.reroutes }, null, 2));
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
