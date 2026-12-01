/**
 * Derives top-view footprints for the exhibition layout experiment.
 * Reads the approved selection and the stored meshes. Writes only under data/experiments.
 * Does not modify meshes, the selection file, or production catalogs.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const SCALE_MM = 2.25;
const CELL_MM = 1.25;
const SIMPLIFY_MM = 1.4;

type Selection = {
  contract: string;
  status: string;
  approvedAt: string;
  categories: {
    id: string;
    mark: string;
    clusters: { id: string; a07Count: number; source: string; mesh: string }[];
  }[];
};

function floatsFrom(encoded: string) {
  const buf = Buffer.from(encoded, "base64");
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

function intsFrom(encoded: string) {
  const buf = Buffer.from(encoded, "base64");
  return new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

function fillTriangle(
  grid: Uint8Array,
  cols: number,
  rows: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
) {
  const minC = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
  const maxC = Math.min(cols - 1, Math.ceil(Math.max(ax, bx, cx)));
  const minR = Math.max(0, Math.floor(Math.min(az, bz, cz)));
  const maxR = Math.min(rows - 1, Math.ceil(Math.max(az, bz, cz)));
  const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
  if (Math.abs(area) < 1e-8) return;
  for (let r = minR; r <= maxR; r += 1) {
    for (let c = minC; c <= maxC; c += 1) {
      const px = c + 0.5;
      const pz = r + 0.5;
      const w0 = (bx - ax) * (pz - az) - (px - ax) * (bz - az);
      const w1 = (cx - bx) * (pz - bz) - (px - bx) * (cz - bz);
      const w2 = (ax - cx) * (pz - cz) - (px - cx) * (az - cz);
      const inside = area > 0 ? w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 : w0 <= 1e-4 && w1 <= 1e-4 && w2 <= 1e-4;
      if (inside) grid[r * cols + c] = 1;
    }
  }
}

type Point = [number, number];

function traceLoops(grid: Uint8Array, cols: number, rows: number): Point[][] {
  const segments: Array<[Point, Point]> = [];
  const at = (c: number, r: number) => (c < 0 || r < 0 || c >= cols || r >= rows ? 0 : grid[r * cols + c]);
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (!grid[r * cols + c]) continue;
      if (!at(c, r - 1)) segments.push([[c, r], [c + 1, r]]);
      if (!at(c + 1, r)) segments.push([[c + 1, r], [c + 1, r + 1]]);
      if (!at(c, r + 1)) segments.push([[c + 1, r + 1], [c, r + 1]]);
      if (!at(c - 1, r)) segments.push([[c, r + 1], [c, r]]);
    }
  }
  const key = (p: Point) => `${p[0]},${p[1]}`;
  const next = new Map<string, Point[]>();
  for (const [a, b] of segments) {
    const list = next.get(key(a)) ?? [];
    list.push(b);
    next.set(key(a), list);
  }
  const used = new Set<string>();
  const loops: Point[][] = [];
  for (const [a, b] of segments) {
    const startKey = `${key(a)}>${key(b)}`;
    if (used.has(startKey)) continue;
    const loop: Point[] = [a];
    let current = a;
    let toward = b;
    let guard = 0;
    while (guard < segments.length + 2) {
      guard += 1;
      used.add(`${key(current)}>${key(toward)}`);
      loop.push(toward);
      if (toward[0] === a[0] && toward[1] === a[1]) break;
      const options = next.get(key(toward)) ?? [];
      const step = options.find((point) => !used.has(`${key(toward)}>${key(point)}`)) ?? options[0];
      if (!step) break;
      current = toward;
      toward = step;
    }
    if (loop.length > 3) loops.push(loop);
  }
  return loops;
}

function signedArea(loop: Point[]) {
  let sum = 0;
  for (let i = 0; i < loop.length - 1; i += 1) sum += loop[i][0] * loop[i + 1][1] - loop[i + 1][0] * loop[i][1];
  return sum / 2;
}

function douglas(points: Point[], epsilon: number): Point[] {
  if (points.length < 3) return points;
  const first = points[0];
  const last = points[points.length - 1];
  let max = 0;
  let index = 0;
  const dx = last[0] - first[0];
  const dy = last[1] - first[1];
  const length = Math.hypot(dx, dy);
  if (length < 1e-6) return [first];
  for (let i = 1; i < points.length - 1; i += 1) {
    const dist = Math.abs((points[i][0] - first[0]) * dy - (points[i][1] - first[1]) * dx) / length;
    if (dist > max) {
      max = dist;
      index = i;
    }
  }
  if (max <= epsilon) return [first, last];
  const left = douglas(points.slice(0, index + 1), epsilon);
  const right = douglas(points.slice(index), epsilon);
  return [...left.slice(0, -1), ...right];
}

function simplifyClosed(loop: Point[], epsilon: number): Point[] {
  const open = loop.length > 1 && loop[0][0] === loop[loop.length - 1][0] && loop[0][1] === loop[loop.length - 1][1]
    ? loop.slice(0, -1)
    : loop.slice();
  if (open.length < 4) return open;
  let far = 1;
  let dist = 0;
  for (let i = 1; i < open.length; i += 1) {
    const d = Math.hypot(open[i][0] - open[0][0], open[i][1] - open[0][1]);
    if (d > dist) {
      dist = d;
      far = i;
    }
  }
  const a = douglas([open[0], ...open.slice(1, far + 1)], epsilon);
  const b = douglas([open[far], ...open.slice(far + 1), open[0]], epsilon);
  const merged = [...a.slice(0, -1), ...b.slice(0, -1)];
  return merged.length >= 3 ? merged : open;
}

function main() {
  const selection = JSON.parse(readFileSync("data/skill5/cluster-exhibition-selection.json", "utf8")) as Selection;
  const clusters = [];
  for (const category of selection.categories) {
    for (const cluster of category.clusters) {
      const raw = JSON.parse(readFileSync(cluster.mesh, "utf8")) as {
        mesh: { triangles: number; positions: string; indices?: string };
      };
      const positions = floatsFrom(raw.mesh.positions);
      const indices = raw.mesh.indices ? intsFrom(raw.mesh.indices) : null;
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i];
        const y = positions[i + 1];
        const z = positions[i + 2];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      const originX = minX * SCALE_MM;
      const originZ = minZ * SCALE_MM;
      const cols = Math.max(1, Math.ceil(((maxX - minX) * SCALE_MM) / CELL_MM) + 1);
      const rows = Math.max(1, Math.ceil(((maxZ - minZ) * SCALE_MM) / CELL_MM) + 1);
      const grid = new Uint8Array(cols * rows);
      const triCount = indices ? indices.length / 3 : positions.length / 9;
      for (let t = 0; t < triCount; t += 1) {
        const ia = indices ? indices[t * 3] : t * 3;
        const ib = indices ? indices[t * 3 + 1] : t * 3 + 1;
        const ic = indices ? indices[t * 3 + 2] : t * 3 + 2;
        const ax = (positions[ia * 3] * SCALE_MM - originX) / CELL_MM;
        const az = (positions[ia * 3 + 2] * SCALE_MM - originZ) / CELL_MM;
        const bx = (positions[ib * 3] * SCALE_MM - originX) / CELL_MM;
        const bz = (positions[ib * 3 + 2] * SCALE_MM - originZ) / CELL_MM;
        const cx = (positions[ic * 3] * SCALE_MM - originX) / CELL_MM;
        const cz = (positions[ic * 3 + 2] * SCALE_MM - originZ) / CELL_MM;
        fillTriangle(grid, cols, rows, ax, az, bx, bz, cx, cz);
      }
      let occupied = 0;
      let c0 = cols;
      let c1 = 0;
      let r0 = rows;
      let r1 = 0;
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          if (!grid[r * cols + c]) continue;
          occupied += 1;
          if (c < c0) c0 = c;
          if (c > c1) c1 = c;
          if (r < r0) r0 = r;
          if (r > r1) r1 = r;
        }
      }
      const loops = traceLoops(grid, cols, rows)
        .map((loop) => ({ loop, area: signedArea(loop) }))
        .filter((entry) => Math.abs(entry.area) > 4)
        .sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
      const rings = loops.slice(0, 8).map((entry) => {
        const closed = entry.loop[0][0] === entry.loop[entry.loop.length - 1][0]
          && entry.loop[0][1] === entry.loop[entry.loop.length - 1][1]
          ? entry.loop
          : [...entry.loop, entry.loop[0]];
        const simplified = simplifyClosed(closed, SIMPLIFY_MM / CELL_MM);
        const ring = simplified.map((point) => [
          Math.round((point[0] * CELL_MM) * 10) / 10,
          Math.round((point[1] * CELL_MM) * 10) / 10,
        ]);
        return ring;
      });
      const areaMm2 = Math.round(occupied * CELL_MM * CELL_MM);
      clusters.push({
        id: cluster.id,
        categoryId: category.id,
        mark: category.mark,
        a07Count: cluster.a07Count,
        source: cluster.source,
        mesh: cluster.mesh,
        scaleMmPerUnit: SCALE_MM,
        heightMm: Math.round((maxY - minY) * SCALE_MM * 10) / 10,
        boundsSource: {
          minX, minY, minZ, maxX, maxY, maxZ,
        },
        footprintMm: {
          origin: [Math.round(originX * 10) / 10, Math.round(originZ * 10) / 10],
          width: Math.round((c1 - c0 + 1) * CELL_MM * 10) / 10,
          depth: Math.round((r1 - r0 + 1) * CELL_MM * 10) / 10,
          areaMm2,
          rings,
        },
      });
      console.log(
        cluster.id.padEnd(28),
        "plan",
        clusters[clusters.length - 1].footprintMm.width.toFixed(1),
        "x",
        clusters[clusters.length - 1].footprintMm.depth.toFixed(1),
        "mm",
        "h",
        clusters[clusters.length - 1].heightMm,
        "rings",
        rings.map((ring) => ring.length).join("+"),
        "area",
        areaMm2,
      );
    }
  }
  const outDir = path.join("data", "experiments", "cluster-exhibition-layout");
  mkdirSync(outDir, { recursive: true });
  const payload = {
    contract: "cluster-exhibition-layout-footprints-v1",
    derivedFrom: "data/skill5/cluster-exhibition-selection.json",
    selectionContract: selection.contract,
    selectionStatus: selection.status,
    approvedAt: selection.approvedAt,
    scaleMmPerUnit: SCALE_MM,
    previousExportMmPerUnit: 1.5,
    cellMm: CELL_MM,
    note: "Experimental top-view footprints. Source meshes and the approved selection are unchanged.",
    generatedAt: new Date().toISOString(),
    clusters,
  };
  const file = path.join(outDir, "footprints.json");
  writeFileSync(file, JSON.stringify(payload));
  console.log("wrote", file, "bytes", Buffer.byteLength(JSON.stringify(payload)));
}

main();
