/**
 * Auto bridges between close wall pieces on S2g-fuse-interior-v3.
 * Usage: npx tsx scripts/auto-unions.ts
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gridFor, rasterizeSolids } from "../lib/interpretation/reformation/volume";
import { loadBooleanKernel } from "../lib/skill4/boolean-adapter";

const ROOT = process.cwd();
const BLOCK = path.join(ROOT, "data", "interpretation", "reformed", "studio-block");
const SOURCE = path.join(BLOCK, "S2g-fuse-interior-v3");
const OUT = path.join(BLOCK, "S2g-fuse-interior-v3-joined");
const UNIONS = path.join(ROOT, "data", "interpretation", "unions.json");
const VOXEL = 1;

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Section = { z: number; x1: number; x2: number; top: number };
type Col = { piece: string; comp: string; x: number; z: number; minY: number; maxY: number };
type Hit = {
  axis: "x" | "z";
  along: number;
  acrossA: number;
  acrossB: number;
  gap: number;
  top: number;
  thickA: number;
  thickB: number;
  pieceA: string;
  pieceB: string;
  compA: string;
  compB: string;
};

function late() {
  const now = new Date();
  return now.getHours() > 16 || (now.getHours() === 16 && now.getMinutes() >= 49);
}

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

function writeObj(file: string, positions: Float32Array, indices: Uint32Array) {
  const lines: string[] = [];
  for (let i = 0; i < positions.length; i += 3) lines.push(`v ${positions[i]} ${positions[i + 1]} ${positions[i + 2]}`);
  for (let i = 0; i < indices.length; i += 3) lines.push(`f ${indices[i] + 1} ${indices[i + 1] + 1} ${indices[i + 2] + 1}`);
  writeFileSync(file, `${lines.join("\n")}\n`);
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

function volumeOf(positions: Float32Array, indices: Uint32Array) {
  let sum = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    sum += positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1]);
    sum += positions[a + 1] * (positions[b + 2] * positions[c] - positions[b] * positions[c + 2]);
    sum += positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c]);
  }
  return Math.abs(sum) / 6;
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

function loftMesh(sections: Section[], radius: number, overlap: number, axis: "x" | "z") {
  const rings = sections.map((section) => ringOf(section, radius, overlap));
  const count = rings[0].length;
  const positions: number[] = [];
  const indices: number[] = [];
  rings.forEach((ring, sectionIndex) => {
    ring.forEach(([across, y]) => {
      const along = sections[sectionIndex].z;
      positions.push(axis === "x" ? across : along, y, axis === "x" ? along : across);
    });
  });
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

function cellKey(x: number, z: number) {
  return `${Math.round(x)},${Math.round(z)}`;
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
        const worldX = originX + (x + 0.5) * VOXEL;
        const worldZ = originZ + (z + 0.5) * VOXEL;
        const column = span.get(key);
        if (!column) span.set(key, { minY: feet, maxY: feet, x: worldX, z: worldZ });
        else {
          column.minY = Math.min(column.minY, feet);
          column.maxY = Math.max(column.maxY, feet);
        }
      }
      const next = [x > 0 ? at - 1 : -1, x + 1 < nx ? at + 1 : -1, y > 0 ? at - nx : -1, y + 1 < ny ? at + nx : -1, z > 0 ? at - nx * ny : -1, z + 1 < nz ? at + nx * ny : -1];
      for (const neighbor of next) {
        if (neighbor < 0 || labels[neighbor] >= 0 || !grid.cells[neighbor]) continue;
        labels[neighbor] = id;
        queue.push(neighbor);
      }
    }
    for (const column of span.values()) {
      if (column.maxY < 8 || column.minY > 1.5) continue;
      cols.push({ piece, comp: label, x: column.x, z: column.z, minY: column.minY, maxY: column.maxY });
    }
  }
  return cols;
}

function distToPath(x: number, z: number, paths: { id: string; width: number; points: { x: number; z: number }[] }[]) {
  let best = Infinity;
  let id = "";
  for (const route of paths) {
    const limit = 10 + route.width / 2;
    for (let i = 1; i < route.points.length; i += 1) {
      const a = route.points[i - 1], b = route.points[i];
      const dx = b.x - a.x, dz = b.z - a.z;
      const length = dx * dx + dz * dz;
      const t = length < 1e-8 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / length));
      const d = Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t));
      if (d < best) { best = d; id = route.id; }
      if (d <= limit) return { d, id, hit: true };
    }
  }
  return { d: best, id, hit: false };
}

function distToDoor(x: number, z: number, doors: { id: string; width: number; position: { x: number; z: number }; direction: { x: number; z: number } }[]) {
  for (const door of doors) {
    const half = door.width / 2;
    const ax = door.position.x - door.direction.z * half;
    const az = door.position.z + door.direction.x * half;
    const bx = door.position.x + door.direction.z * half;
    const bz = door.position.z - door.direction.x * half;
    const dx = bx - ax, dz = bz - az;
    const length = dx * dx + dz * dz;
    const t = length < 1e-8 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length));
    const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
    if (d <= 10) return door.id;
  }
  return "";
}

function findBridges() {
  const paths = (JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "circulation-paths.json"), "utf8")) as { paths: { id: string; width: number; points: { x: number; z: number }[] }[] }).paths;
  const doors = (JSON.parse(readFileSync(path.join(ROOT, "data", "interpretation", "circulation-plan.json"), "utf8")) as { doors: { id: string; width: number; position: { x: number; z: number }; direction: { x: number; z: number } }[] }).doors;
  const files = readdirSync(SOURCE).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  const columns: Col[] = [];
  const dots: [number, number][] = [];
  for (const file of files) {
    const label = file.match(/(\d+)/)?.[1] ?? file;
    const mesh = readObj(path.join(SOURCE, file));
    for (let i = 0; i < mesh.positions.length; i += 240) dots.push([mesh.positions[i], mesh.positions[i + 2]]);
    const found = columnsOf(label, mesh);
    columns.push(...found);
    console.log(`${label} columns ${found.length}`);
  }
  const cell = new Map<string, Col>();
  for (const column of columns) {
    const key = cellKey(column.x, column.z);
    const previous = cell.get(key);
    if (!previous || column.maxY > previous.maxY) cell.set(key, column);
  }
  const bins = new Map<string, Col[]>();
  const pushBin = (axis: "x" | "z", along: number, column: Col) => {
    const key = `${axis}:${Math.round(along)}`;
    const list = bins.get(key);
    if (list) list.push(column);
    else bins.set(key, [column]);
  };
  for (const column of cell.values()) {
    pushBin("x", column.z, column);
    pushBin("z", column.x, column);
  }
  const hits: Hit[] = [];
  const depth = (column: Col, dirX: number, dirZ: number) => {
    let thick = VOXEL;
    for (let step = 1; step <= 10; step += 1) {
      const next = cell.get(cellKey(column.x + dirX * step * VOXEL, column.z + dirZ * step * VOXEL));
      if (!next || next.piece !== column.piece) break;
      thick += VOXEL;
    }
    return thick;
  };
  const consider = (a: Col, b: Col) => {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const gap = Math.hypot(dx, dz) - VOXEL;
    if (gap <= 0.25 || gap > 6) return;
    if (a.comp === b.comp && gap < 1.6) return;
    const y0 = Math.max(a.minY, b.minY);
    const y1 = Math.min(a.maxY, b.maxY);
    if (y1 - y0 < 6 || a.maxY < 8 || b.maxY < 8) return;
    const axis: "x" | "z" = Math.abs(dx) >= Math.abs(dz) ? "x" : "z";
    const sign = axis === "x" ? Math.sign(dx) || 1 : Math.sign(dz) || 1;
    const acrossA = axis === "x" ? a.x : a.z;
    const acrossB = axis === "x" ? b.x : b.z;
    hits.push({
      axis,
      along: axis === "x" ? (a.z + b.z) / 2 : (a.x + b.x) / 2,
      acrossA: acrossA + sign * VOXEL * 0.5,
      acrossB: acrossB - sign * VOXEL * 0.5,
      gap,
      top: y1,
      thickA: depth(a, axis === "x" ? -sign : 0, axis === "z" ? -sign : 0),
      thickB: depth(b, axis === "x" ? sign : 0, axis === "z" ? sign : 0),
      pieceA: a.piece,
      pieceB: b.piece,
      compA: a.comp,
      compB: b.comp,
    });
  };
  for (const column of cell.values()) {
    for (let angle = 0; angle < 8; angle += 1) {
      const dx = Math.cos(angle * Math.PI / 8);
      const dz = Math.sin(angle * Math.PI / 8);
      for (let dist = 1.5; dist <= 6.5; dist += 0.5) {
        const other = cell.get(cellKey(column.x + dx * dist, column.z + dz * dist));
        if (!other || other === column) continue;
        if (other.piece === column.piece && dist < 2.5) break;
        consider(column, other);
        break;
      }
    }
  }
  console.log(`hits ${hits.length}`);
  hits.sort((a, b) => {
    const pair = (hit: Hit) => [hit.compA, hit.compB].sort().join("-");
    const ka = `${a.axis}|${pair(a)}|${Math.round((a.acrossA + a.acrossB) / 8)}`;
    const kb = `${b.axis}|${pair(b)}|${Math.round((b.acrossA + b.acrossB) / 8)}`;
    return ka < kb ? -1 : ka > kb ? 1 : a.along - b.along;
  });
  const groups: Hit[][] = [];
  for (const hit of hits) {
    const group = groups[groups.length - 1];
    const prev = group?.[group.length - 1];
    const pair = (hit: Hit) => [hit.compA, hit.compB].sort().join("-");
    const same = prev
      && prev.axis === hit.axis
      && pair(prev) === pair(hit)
      && Math.abs((prev.acrossA + prev.acrossB) - (hit.acrossA + hit.acrossB)) < 3
      && hit.along - prev.along <= 4.5
      && Math.abs(prev.gap - hit.gap) <= 1.5;
    if (same) group.push(hit);
    else groups.push([hit]);
  }
  const blocked = (axis: "x" | "z", along: number, across: number) => {
    const x = axis === "x" ? across : along;
    const z = axis === "x" ? along : across;
    const occupant = cell.get(cellKey(x, z)) ?? cell.get(cellKey(x + 1, z)) ?? cell.get(cellKey(x, z + 1));
    return Boolean(occupant && occupant.maxY >= 8);
  };
  const bridges = [];
  let skippedNiche = 0;
  let skippedCirculation = 0;
  for (const group of groups) {
    if (group.length < 2) continue;
    const span = group[group.length - 1].along - group[0].along;
    if (span < 2) continue;
    const lo = Math.min(...group.map((hit) => Math.min(hit.acrossA, hit.acrossB)));
    const hi = Math.max(...group.map((hit) => Math.max(hit.acrossA, hit.acrossB)));
    const placed = (hit: Hit) => {
      const across = (Math.min(hit.acrossA, hit.acrossB) + Math.max(hit.acrossA, hit.acrossB)) / 2;
      return hit.axis === "x" ? { x: across, z: hit.along } : { x: hit.along, z: across };
    };
    const start = placed(group[0]);
    const end = placed(group[group.length - 1]);
    let dirX = end.x - start.x;
    let dirZ = end.z - start.z;
    const dirLength = Math.hypot(dirX, dirZ) || 1;
    dirX /= dirLength;
    dirZ /= dirLength;
    const closedAt = (x: number, z: number) => {
      const occupant = cell.get(cellKey(x, z));
      return Boolean(occupant && occupant.maxY >= 8);
    };
    const closedStart = closedAt(start.x - dirX * 3, start.z - dirZ * 3);
    const closedEnd = closedAt(end.x + dirX * 3, end.z + dirZ * 3);
    const midAlong = (group[0].along + group[group.length - 1].along) / 2;
    const midAcross = (lo + hi) / 2;
    const x = group[0].axis === "x" ? midAcross : midAlong;
    const z = group[0].axis === "x" ? midAlong : midAcross;
    if (closedStart || closedEnd) {
      skippedNiche += 1;
      continue;
    }
    const samples = [group[0].along, midAlong, group[group.length - 1].along];
    let circulation = "";
    for (const along of samples) {
      const sx = group[0].axis === "x" ? midAcross : along;
      const sz = group[0].axis === "x" ? along : midAcross;
      const path = distToPath(sx, sz, paths);
      if (path.hit) circulation = path.id;
      const door = distToDoor(sx, sz, doors);
      if (door) circulation = door;
    }
    if (circulation) {
      skippedCirculation += 1;
      continue;
    }
    const gap = Math.min(...group.map((hit) => hit.gap));
    const thicker = Math.max(...group.map((hit) => Math.max(hit.thickA, hit.thickB)));
    bridges.push({ group, gap, thicker, x, z, span, axis: group[0].axis, pieceA: group[0].pieceA, pieceB: group[0].pieceB, compA: group[0].compA, compB: group[0].compB, closedStart, closedEnd });
  }
  bridges.sort((a, b) => a.gap - b.gap || b.span - a.span);
  const kept = [];
  for (const bridge of bridges) {
    const near = kept.some((other) => other.axis === bridge.axis && Math.hypot(other.x - bridge.x, other.z - bridge.z) < 3);
    if (!near) kept.push(bridge);
  }
  console.log(`groups ${groups.length} kept ${kept.length}`);
  return { bridges: kept.slice(0, 40), skippedNiche, skippedCirculation, dots, paths, doors };
}

function sectionsFor(bridge: ReturnType<typeof findBridges>["bridges"][number]): Section[] {
  const picked: Hit[] = [];
  for (const hit of bridge.group) {
    if (!picked.length || hit.along - picked[picked.length - 1].along >= 2) picked.push(hit);
  }
  const last = bridge.group[bridge.group.length - 1];
  if (picked[picked.length - 1] !== last) picked.push(last);
  return picked.map((hit) => {
    const lo = Math.min(hit.acrossA, hit.acrossB);
    const hi = Math.max(hit.acrossA, hit.acrossB);
    return { z: Number(hit.along.toFixed(2)), x1: Number(lo.toFixed(2)), x2: Number(hi.toFixed(2)), top: Number(hit.top.toFixed(2)) };
  });
}

function planHtml(rows: { id: string; pieces: string[]; gap: number; x: number; z: number; volume: number; status: string; note: string; x1: number; z1: number; x2: number; z2: number }[], dots: [number, number][], paths: { points: { x: number; z: number }[] }[]) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of dots) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const pad = 20;
  minX -= pad; maxX += pad; minZ -= pad; maxZ += pad;
  const width = 1600, height = 1000;
  const sx = (x: number) => (x - minX) / (maxX - minX) * (width - 80) + 40;
  const sz = (z: number) => (maxZ - z) / (maxZ - minZ) * (height - 80) + 40;
  const dust = dots.map(([x, z]) => `<circle cx="${sx(x).toFixed(1)}" cy="${sz(z).toFixed(1)}" r="0.7" fill="#2a2a2a"/>`).join("");
  const routes = paths.map((route) => `<polyline fill="none" stroke="#14383b" stroke-width="3" points="${route.points.map((point) => `${sx(point.x).toFixed(1)},${sz(point.z).toFixed(1)}`).join(" ")}"/>`).join("");
  const marks = rows.map((row, index) => `<g><line x1="${sx(row.x1).toFixed(1)}" y1="${sz(row.z1).toFixed(1)}" x2="${sx(row.x2).toFixed(1)}" y2="${sz(row.z2).toFixed(1)}" stroke="#c77e5f" stroke-width="4"/><circle cx="${sx(row.x).toFixed(1)}" cy="${sz(row.z).toFixed(1)}" r="8" fill="#c77e5f"/><text x="${(sx(row.x) + 10).toFixed(1)}" y="${(sz(row.z) - 8).toFixed(1)}" fill="#c77e5f" font-size="16" font-family="Arial">${index + 1}</text></g>`).join("");
  const table = rows.map((row, index) => `<tr><td>${index + 1}</td><td>${row.id}</td><td>${row.pieces.join(" · ")}</td><td>${row.gap.toFixed(2)}</td><td>${row.x.toFixed(1)}, ${row.z.toFixed(1)}</td><td>${row.volume}</td><td>${row.status}</td><td>${row.note || ""}</td></tr>`).join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Auto unions</title><style>
  body{margin:0;background:#000;color:#49d7de;font-family:Arial,sans-serif}
  h1{font-size:14px;letter-spacing:0.14em;font-weight:400;margin:28px 40px 8px}
  table{border-collapse:collapse;margin:12px 40px 48px;font-size:13px}
  td,th{border-bottom:1px solid #222;padding:6px 12px;text-align:left}
  </style></head><body>
  <h1>AUTO UNIONS · TOP</h1>
  <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#000"/>${dust}${routes}${marks}</svg>
  <table><tr><th>#</th><th>Id</th><th>Pieces</th><th>Gap ft</th><th>Position</th><th>Bridge ft³</th><th>Status</th><th>Flag</th></tr>${table}</table>
  </body></html>`;
}

async function main() {
  const found = findBridges();
  console.log(JSON.stringify({ candidates: found.bridges.length, niches: found.skippedNiche, circulation: found.skippedCirculation }));
  const book = JSON.parse(readFileSync(UNIONS, "utf8")) as { unions: Record<string, unknown>[] };
  book.unions = book.unions.filter((union) => !(typeof union.id === "string" && String(union.id).startsWith("A")));
  const autos = found.bridges.map((bridge, index) => {
    const id = `A${String(index + 1).padStart(2, "0")}`;
    const sections = sectionsFor(bridge);
    const requested = Math.min(10, Math.max(3, 1.5 * bridge.thicker * 2));
    const span = Math.min(...sections.map((section) => section.x2 - section.x1));
    const top = Math.min(...sections.map((section) => section.top));
    const fillet = Math.max(0, Math.min(requested, bridge.thicker, span / 2 - 0.2, top - 1));
    const components = bridge.compA === bridge.compB ? [bridge.compA] : [bridge.compA, bridge.compB];
    const wider = bridge.gap > bridge.thicker + 0.25;
    return {
      id,
      auto: true,
      components,
      pieces: [bridge.pieceA, bridge.pieceB],
      site: { x: Number(bridge.x.toFixed(2)), z: Number(bridge.z.toFixed(2)) },
      gap: Number(bridge.gap.toFixed(2)),
      axis: bridge.axis,
      widerThanWall: wider,
      lofts: [{ id: `${id}-loft`, filletRadius: Number(fillet.toFixed(2)), requestedRadius: Number(requested.toFixed(2)), thickerWall: Number(bridge.thicker.toFixed(2)), overlap: 0.15, sections }],
    };
  });
  book.unions.push(...autos);
  writeFileSync(UNIONS, `${JSON.stringify(book, null, 2)}\n`);
  mkdirSync(OUT, { recursive: true });
  for (const name of readdirSync(SOURCE)) {
    if (name === "floor.obj" || /^component-\d+\.obj$/.test(name) || name === "components.json" || name === "face-tags.json") copyFileSync(path.join(SOURCE, name), path.join(OUT, name));
  }
  const rows: { id: string; pieces: string[]; gap: number; x: number; z: number; volume: number; status: string; note: string; x1: number; z1: number; x2: number; z2: number }[] = [];
  const meshes = new Map<string, { positions: Float32Array; indices: Uint32Array }>();
  for (const union of autos) {
    const loft = union.lofts[0];
    const mesh = loftMesh(loft.sections, loft.filletRadius, loft.overlap, union.axis);
    meshes.set(union.id, mesh);
    writeObj(path.join(OUT, `bridge-${union.id}.obj`), mesh.positions, mesh.indices);
  }
  let volumeAdded = 0;
  let built = 0;
  const stopped = late();
  if (!stopped && autos.length) {
    const wasm = await loadBooleanKernel();
    const solids = new Map<string, { manifold: { add: Function; delete: Function; status: Function; getMesh: Function }; volume: number }>();
    const alias = new Map<string, string>();
    const resolve = (label: string) => {
      let cursor = label;
      while (alias.has(cursor)) cursor = alias.get(cursor)!;
      return cursor;
    };
    const load = (label: string) => {
      const host = resolve(label);
      if (solids.has(host)) return host;
      const mesh = readObj(path.join(OUT, `component-${host}.obj`));
      const manifold = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
      solids.set(host, { manifold, volume: volumeOf(mesh.positions, mesh.indices) });
      return host;
    };
    for (const union of autos) {
      if (late()) break;
      const mesh = meshes.get(union.id)!;
      const bridgeVolume = volumeOf(mesh.positions, mesh.indices);
      let note = union.widerThanWall ? "wider than the thicker wall" : "";
      const run = Math.abs(union.lofts[0].sections[union.lofts[0].sections.length - 1].z - union.lofts[0].sections[0].z);
      if (union.gap >= 4 && run < 8) note = note ? `${note}; possible opening` : "possible opening";
      const host = load(union.components[0]);
      for (const label of union.components.slice(1)) {
        const other = load(label);
        if (other === host) continue;
        const joined = solids.get(host)!.manifold.add(solids.get(other)!.manifold);
        solids.get(host)!.manifold.delete();
        solids.get(other)!.manifold.delete();
        solids.get(host)!.manifold = joined;
        solids.get(host)!.volume += solids.get(other)!.volume;
        solids.delete(other);
        alias.set(other, host);
      }
      const piece = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
      const joined = solids.get(host)!.manifold.add(piece);
      piece.delete();
      solids.get(host)!.manifold.delete();
      solids.get(host)!.manifold = joined;
      const status = joined.status();
      const first = union.lofts[0].sections[0];
      const last = union.lofts[0].sections[union.lofts[0].sections.length - 1];
      const world = (section: Section) => union.axis === "x"
        ? { x: (section.x1 + section.x2) / 2, z: section.z }
        : { x: section.z, z: (section.x1 + section.x2) / 2 };
      const a = world(first);
      const b = world(last);
      if (status === "NoError") {
        volumeAdded += bridgeVolume;
        built += 1;
        rows.push({ id: union.id, pieces: union.pieces, gap: union.gap, x: union.site.x, z: union.site.z, volume: Number(bridgeVolume.toFixed(1)), status: "manifold", note, x1: a.x, z1: a.z, x2: b.x, z2: b.z });
      } else {
        rows.push({ id: union.id, pieces: union.pieces, gap: union.gap, x: union.site.x, z: union.site.z, volume: Number(bridgeVolume.toFixed(1)), status: String(status), note, x1: a.x, z1: a.z, x2: b.x, z2: b.z });
      }
      console.log(union.id, status, union.gap);
    }
    for (const [label, solid] of solids) {
      if (solid.manifold.status() !== "NoError") {
        solid.manifold.delete();
        continue;
      }
      const raw = solid.manifold.getMesh();
      const stride = raw.numProp || 3;
      const count = raw.vertProperties.length / stride;
      const positions = new Float32Array(count * 3);
      for (let index = 0; index < count; index += 1) {
        positions[index * 3] = raw.vertProperties[index * stride];
        positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
        positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
      }
      writeObj(path.join(OUT, `component-${label}.obj`), positions, raw.triVerts);
      solid.manifold.delete();
    }
    for (const [from, to] of alias) {
      if (from !== to) {
        const file = path.join(OUT, `component-${from}.obj`);
        try { unlinkSync(file); } catch { /* already gone */ }
      }
    }
  } else {
    for (const union of autos) {
      const mesh = meshes.get(union.id)!;
      const first = union.lofts[0].sections[0];
      const last = union.lofts[0].sections[union.lofts[0].sections.length - 1];
      const world = (section: Section) => union.axis === "x"
        ? { x: (section.x1 + section.x2) / 2, z: section.z }
        : { x: section.z, z: (section.x1 + section.x2) / 2 };
      const a = world(first);
      const b = world(last);
      rows.push({ id: union.id, pieces: union.pieces, gap: union.gap, x: union.site.x, z: union.site.z, volume: Number(volumeOf(mesh.positions, mesh.indices).toFixed(1)), status: stopped ? "not applied, deadline" : "empty", note: union.widerThanWall ? "held to wall thickness" : "", x1: a.x, z1: a.z, x2: b.x, z2: b.z });
    }
  }
  const summary = { count: built, volumeAdded: Number(volumeAdded.toFixed(1)), nichesSkipped: found.skippedNiche, circulationSkipped: found.skippedCirculation, bridges: rows };
  writeFileSync(path.join(OUT, "auto-unions.json"), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(path.join(OUT, "auto-unions.html"), planHtml(rows, found.dots, found.paths));
  console.log(JSON.stringify({ count: built, volumeAdded: summary.volumeAdded, flagged: rows.filter((row) => row.note).map((row) => `${row.id} ${row.note}`) }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
