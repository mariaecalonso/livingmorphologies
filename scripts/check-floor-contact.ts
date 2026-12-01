/**
 * Floor-contact checker. Reads a studio-block variant and writes a report.
 * It does not modify meshes.
 *
 * Usage: npx tsx scripts/check-floor-contact.ts <variant>
 *
 * A wall cut is connected when its lowest point is at or below y = 0.5
 * (the slab top is y = 0), or it touches a cut that does. A separate piece
 * above a door or passage is still listed: clear height at least 7 ft,
 * span at least 3 ft, and floor within 6 ft on both sides.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

const SLAB_TOP = 0;
const REACH = 0.5;
const DOOR_HEIGHT = 7;
const DOOR_SPAN = 3;
const DOOR_FLOOR = 6;
const MIN_AREA = 0.25;
const CELL = 0.25;

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Plane = { axis: "x" | "z"; value: number };
type Piece = {
  plane: "x" | "z";
  at: number;
  x: number;
  z: number;
  u: number;
  minY: number;
  heightAboveSlab: number;
  area: number;
  aboveDoor: boolean;
  clearHeight: number;
  span: number;
};
type Run = { u0: number; u1: number; y0: number; y1: number; connected: boolean };
type FloorTri = { ax: number; az: number; bx: number; bz: number; cx: number; cz: number; minX: number; maxX: number; minZ: number; maxZ: number };

function resolveVariant(arg: string) {
  const direct = path.resolve(arg);
  const nested = path.join(process.cwd(), "data", "interpretation", "reformed", "studio-block", arg);
  const dir = existsSync(path.join(direct, "component-01.obj")) ? direct : nested;
  if (!existsSync(dir)) throw new Error(`variant not found: ${arg}`);
  const walls = readdirSync(dir).filter((name) => /^component-\d+\.obj$/.test(name)).sort();
  if (!walls.length) throw new Error(`no component meshes in ${dir}`);
  return { name: path.basename(dir), dir, walls };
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

function boundsOf(meshes: Mesh[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxY = 0;
  for (const mesh of meshes) {
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]);
      maxX = Math.max(maxX, p[i]);
      minZ = Math.min(minZ, p[i + 2]);
      maxZ = Math.max(maxZ, p[i + 2]);
      maxY = Math.max(maxY, p[i + 1]);
    }
  }
  return { minX, maxX, minZ, maxZ, maxY };
}

function planesAcross(box: ReturnType<typeof boundsOf>): Plane[] {
  const planes: Plane[] = [];
  for (let step = 0; step < 10; step += 1) {
    const t = (step + 0.5) / 10;
    planes.push({ axis: "x", value: box.minX + (box.maxX - box.minX) * t });
    planes.push({ axis: "z", value: box.minZ + (box.maxZ - box.minZ) * t });
  }
  return planes;
}

function cutSegments(meshes: Mesh[], plane: Plane) {
  const segments: [number, number, number, number][] = [];
  const cut = plane.axis === "x" ? 0 : 2;
  const horizontal = plane.axis === "x" ? 2 : 0;
  for (const mesh of meshes) {
    const p = mesh.positions;
    const idx = mesh.indices;
    for (let face = 0; face < idx.length; face += 3) {
      const ia = idx[face] * 3;
      const ib = idx[face + 1] * 3;
      const ic = idx[face + 2] * 3;
      const h0 = p[ia + cut];
      const h1 = p[ib + cut];
      const h2 = p[ic + cut];
      const low = Math.min(h0, h1, h2);
      const high = Math.max(h0, h1, h2);
      if (high < plane.value - 1e-6 || low > plane.value + 1e-6) continue;
      const ids = [ia, ib, ic];
      const hits: { u: number; y: number }[] = [];
      for (let edge = 0; edge < 3; edge += 1) {
        const a = ids[edge];
        const b = ids[(edge + 1) % 3];
        const ah = p[a + cut];
        const bh = p[b + cut];
        if (Math.abs(ah - plane.value) <= 1e-6 && Math.abs(bh - plane.value) <= 1e-6) continue;
        if ((ah - plane.value) * (bh - plane.value) > 0) continue;
        const denom = ah - bh;
        const t = Math.abs(denom) < 1e-9 ? 0 : (plane.value - bh) / denom;
        if (t < -1e-5 || t > 1 + 1e-5) continue;
        hits.push({
          u: p[b + horizontal] + (p[a + horizontal] - p[b + horizontal]) * t,
          y: p[b + 1] + (p[a + 1] - p[b + 1]) * t,
        });
      }
      const unique: { u: number; y: number }[] = [];
      for (const hit of hits) {
        if (!unique.some((item) => Math.hypot(item.u - hit.u, item.y - hit.y) < 1e-4)) unique.push(hit);
      }
      if (unique.length === 2) segments.push([unique[0].u, unique[0].y, unique[1].u, unique[1].y]);
    }
  }
  return segments;
}

function floorTriangles(mesh: Mesh): FloorTri[] {
  const tris: FloorTri[] = [];
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let face = 0; face < idx.length; face += 3) {
    const a = idx[face] * 3;
    const b = idx[face + 1] * 3;
    const c = idx[face + 2] * 3;
    if (Math.max(p[a + 1], p[b + 1], p[c + 1]) < -0.25) continue;
    const ax = p[a];
    const az = p[a + 2];
    const bx = p[b];
    const bz = p[b + 2];
    const cx = p[c];
    const cz = p[c + 2];
    tris.push({
      ax, az, bx, bz, cx, cz,
      minX: Math.min(ax, bx, cx),
      maxX: Math.max(ax, bx, cx),
      minZ: Math.min(az, bz, cz),
      maxZ: Math.max(az, bz, cz),
    });
  }
  return tris;
}

function onFloor(tris: FloorTri[], x: number, z: number) {
  for (const tri of tris) {
    if (x < tri.minX || x > tri.maxX || z < tri.minZ || z > tri.maxZ) continue;
    const c1 = (tri.bx - tri.ax) * (z - tri.az) - (tri.bz - tri.az) * (x - tri.ax);
    const c2 = (tri.cx - tri.bx) * (z - tri.bz) - (tri.cz - tri.bz) * (x - tri.bx);
    const c3 = (tri.ax - tri.cx) * (z - tri.cz) - (tri.az - tri.cz) * (x - tri.cx);
    if ((c1 < -1e-6 || c2 < -1e-6 || c3 < -1e-6) && (c1 > 1e-6 || c2 > 1e-6 || c3 > 1e-6)) continue;
    return true;
  }
  return false;
}

function world(plane: Plane, u: number) {
  return plane.axis === "x" ? { x: plane.value, z: u } : { x: u, z: plane.value };
}

function sectionPieces(meshes: Mesh[], plane: Plane, floor: FloorTri[]) {
  const segments = cutSegments(meshes, plane);
  if (!segments.length) return { connectedArea: 0, totalArea: 0, loose: [] as Piece[], draw: [] as Run[] };
  let minU = Infinity;
  let maxU = -Infinity;
  let maxY = 0;
  for (const [u0, y0, u1, y1] of segments) {
    minU = Math.min(minU, u0, u1);
    maxU = Math.max(maxU, u0, u1);
    maxY = Math.max(maxY, y0, y1);
  }
  const origin = Math.floor(minU / CELL) * CELL;
  const nu = Math.max(1, Math.ceil((maxU - origin) / CELL));
  const ny = Math.max(1, Math.ceil(Math.max(maxY, CELL) / CELL));
  const solid = new Uint8Array(nu * ny);
  for (let row = 0; row < ny; row += 1) {
    const y = (row + 0.5) * CELL;
    if (y < SLAB_TOP) continue;
    const crossings: number[] = [];
    for (const [a, ay, b, by] of segments) {
      if ((ay < y && by >= y) || (by < y && ay >= y)) crossings.push(a + (b - a) * ((y - ay) / (by - ay)));
    }
    crossings.sort((left, right) => left - right);
    const unique: number[] = [];
    for (const crossing of crossings) {
      if (!unique.length || crossing - unique[unique.length - 1] > 0.04) unique.push(crossing);
    }
    for (let pair = 0; pair + 1 < unique.length; pair += 2) {
      const from = Math.max(0, Math.floor((unique[pair] - origin) / CELL));
      const to = Math.min(nu - 1, Math.ceil((unique[pair + 1] - origin) / CELL) - 1);
      for (let column = from; column <= to; column += 1) solid[column + nu * row] = 1;
    }
  }
  const seen = new Uint8Array(solid.length);
  const keep = new Uint8Array(solid.length);
  const onSlab = new Uint8Array(solid.length);
  let connectedArea = 0;
  let totalArea = 0;
  const loose: Piece[] = [];
  const neighbors = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  for (let index = 0; index < solid.length; index += 1) {
    if (!solid[index] || seen[index]) continue;
    const stack = [index];
    const member: number[] = [];
    seen[index] = 1;
    let touches = false;
    let minRow = Infinity;
    let minColumn = Infinity;
    let maxColumn = -Infinity;
    let uSum = 0;
    while (stack.length) {
      const current = stack.pop()!;
      member.push(current);
      const column = current % nu;
      const row = Math.floor(current / nu);
      const y = (row + 0.5) * CELL;
      if (y <= SLAB_TOP + REACH) touches = true;
      minRow = Math.min(minRow, row);
      minColumn = Math.min(minColumn, column);
      maxColumn = Math.max(maxColumn, column);
      uSum += origin + (column + 0.5) * CELL;
      for (const [du, dy] of neighbors) {
        const nextColumn = column + du;
        const nextRow = row + dy;
        if (nextColumn < 0 || nextRow < 0 || nextColumn >= nu || nextRow >= ny) continue;
        const next = nextColumn + nu * nextRow;
        if (!solid[next] || seen[next]) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    const area = member.length * CELL * CELL;
    if (area < MIN_AREA) continue;
    totalArea += area;
    for (const cell of member) keep[cell] = 1;
    if (touches) {
      connectedArea += area;
      for (const cell of member) onSlab[cell] = 1;
      continue;
    }
    const minY = (minRow + 0.5) * CELL;
    const u0 = origin + minColumn * CELL;
    const u1 = origin + (maxColumn + 1) * CELL;
    let run = 0;
    let best = 0;
    let bestEnd = u0;
    for (let column = minColumn; column <= maxColumn; column += 1) {
      let clear = true;
      for (let row = 0; row < minRow; row += 1) {
        const y = (row + 0.5) * CELL;
        if (y < 0.4) continue;
        if (solid[column + nu * row]) {
          clear = false;
          break;
        }
      }
      if (clear) {
        run += CELL;
        if (run > best) {
          best = run;
          bestEnd = origin + (column + 1) * CELL;
        }
      } else run = 0;
    }
    const clearHeight = minY - SLAB_TOP;
    const span = best;
    const openingStart = bestEnd - span;
    const side = (from: number, toward: number) => {
      const step = toward >= from ? 1 : -1;
      for (let distance = 1; distance <= DOOR_FLOOR; distance += 1) {
        const at = world(plane, from + step * distance);
        if (onFloor(floor, at.x, at.z)) return true;
      }
      return false;
    };
    const aboveDoor = clearHeight >= DOOR_HEIGHT && span >= DOOR_SPAN && side(openingStart, openingStart - 1) && side(openingStart + span, openingStart + span + 1);
    const u = uSum / member.length;
    const place = world(plane, u);
    loose.push({
      plane: plane.axis,
      at: Number(plane.value.toFixed(2)),
      x: Number(place.x.toFixed(2)),
      z: Number(place.z.toFixed(2)),
      u: Number(u.toFixed(2)),
      minY: Number(minY.toFixed(2)),
      heightAboveSlab: Number(Math.max(0, minY - SLAB_TOP).toFixed(2)),
      area: Number(area.toFixed(2)),
      aboveDoor,
      clearHeight: Number(clearHeight.toFixed(2)),
      span: Number(span.toFixed(2)),
    });
  }
  const draw: Run[] = [];
  for (let row = 0; row < ny; row += 1) {
    let column = 0;
    while (column < nu) {
      const index = column + nu * row;
      if (!keep[index]) {
        column += 1;
        continue;
      }
      const connected = onSlab[index] === 1;
      const start = column;
      while (column < nu && keep[column + nu * row] && (onSlab[column + nu * row] === 1) === connected) column += 1;
      draw.push({
        u0: origin + start * CELL,
        u1: origin + column * CELL,
        y0: row * CELL,
        y1: (row + 1) * CELL,
        connected,
      });
    }
  }
  return { connectedArea, totalArea, loose, draw };
}

function sheet(name: string, share: number, panels: { plane: Plane; share: number | null; draw: Run[] }[]) {
  const width = 1920;
  const height = 1180;
  const columns = 5;
  const rows = 4;
  const gap = 14;
  const left = 28;
  const top = 64;
  const cellW = (width - left * 2 - gap * (columns - 1)) / columns;
  const cellH = (height - top - 28 - gap * (rows - 1)) / rows;
  const body: string[] = [];
  body.push(`<rect width="${width}" height="${height}" fill="#000"/>`);
  body.push(`<text x="28" y="36" fill="#49d7de" font-family="Arial, sans-serif" font-size="16" letter-spacing="1.5">${name.toUpperCase()} FLOOR CONTACT  ${Math.round(share * 1000) / 10}%</text>`);
  body.push(`<text x="1488" y="36" fill="#c77e5f" font-family="Arial, sans-serif" font-size="12" letter-spacing="1">ORANGE  LOOSE    CYAN  ON SLAB</text>`);
  panels.forEach((panel, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = left + column * (cellW + gap);
    const y = top + row * (cellH + gap);
    body.push(`<rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" fill="#000" stroke="#2a2a2a"/>`);
    const label = `${panel.plane.axis.toUpperCase()} ${panel.plane.value.toFixed(1)}   ${panel.share === null ? "EMPTY" : `${Math.round(panel.share * 100)}%`}`;
    body.push(`<text x="${x + 8}" y="${y + 16}" fill="#49d7de" font-family="Arial, sans-serif" font-size="11" letter-spacing="0.8">${label}</text>`);
    if (!panel.draw.length) return;
    let minU = Infinity;
    let maxU = -Infinity;
    let minY = 0;
    let maxY = 1;
    for (const run of panel.draw) {
      minU = Math.min(minU, run.u0);
      maxU = Math.max(maxU, run.u1);
      minY = Math.min(minY, run.y0);
      maxY = Math.max(maxY, run.y1);
    }
    const padU = Math.max(2, (maxU - minU) * 0.04);
    const padY = Math.max(1, (maxY - minY) * 0.06);
    minU -= padU;
    maxU += padU;
    maxY += padY;
    const plotX = x + 8;
    const plotY = y + 24;
    const plotW = cellW - 16;
    const plotH = cellH - 32;
    const mapX = (u: number) => plotX + ((u - minU) / (maxU - minU || 1)) * plotW;
    const mapY = (value: number) => plotY + (1 - (value - minY) / (maxY - minY || 1)) * plotH;
    const ground = mapY(0);
    body.push(`<line x1="${plotX}" y1="${ground}" x2="${plotX + plotW}" y2="${ground}" stroke="#ffffff" stroke-opacity="0.35" stroke-width="1"/>`);
    for (const run of panel.draw) {
      const fill = run.connected ? "#49d7de" : "#c77e5f";
      const rx = mapX(run.u0);
      const ry = mapY(run.y1);
      const rw = Math.max(0.4, mapX(run.u1) - rx);
      const rh = Math.max(0.4, mapY(run.y0) - ry);
      body.push(`<rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" fill="${fill}"/>`);
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body.join("")}</svg>`;
}

async function main() {
  const arg = process.argv[2];
  if (!arg) throw new Error("usage: npx tsx scripts/check-floor-contact.ts <variant>");
  const variant = resolveVariant(arg);
  const meshes = variant.walls.map((file) => readObj(path.join(variant.dir, file)));
  const floorFile = path.join(variant.dir, "floor.obj");
  const floor = existsSync(floorFile) ? floorTriangles(readObj(floorFile)) : [];
  const box = boundsOf(meshes);
  const planes = planesAcross(box);
  let connectedArea = 0;
  let totalArea = 0;
  const pieces: Piece[] = [];
  const panels: { plane: Plane; share: number | null; draw: Run[] }[] = [];
  for (const plane of planes) {
    const cut = sectionPieces(meshes, plane, floor);
    connectedArea += cut.connectedArea;
    totalArea += cut.totalArea;
    pieces.push(...cut.loose);
    const share = cut.totalArea > 0 ? cut.connectedArea / cut.totalArea : null;
    panels.push({ plane, share, draw: cut.draw });
    console.log(`${plane.axis}=${plane.value.toFixed(1)}  ${share === null ? "empty" : `${Math.round(share * 1000) / 10}%`}  loose ${cut.loose.length}`);
  }
  const share = totalArea > 0 ? connectedArea / totalArea : 1;
  const review = path.join(variant.dir, "review");
  mkdirSync(review, { recursive: true });
  const report = {
    variant: variant.name,
    rule: "Wall material in section reaches the slab (lowest point at or below y = 0.5) or touches a cut that does. A door or passage is a separate piece with clear height at least 7 ft, span at least 3 ft, and floor within 6 ft on both sides.",
    slabTop: SLAB_TOP,
    reach: REACH,
    cell: CELL,
    planes: planes.map((plane) => ({ axis: plane.axis, at: Number(plane.value.toFixed(2)) })),
    connectedArea: Number(connectedArea.toFixed(1)),
    totalArea: Number(totalArea.toFixed(1)),
    connectedShare: Number(share.toFixed(4)),
    unconnected: pieces.length,
    aboveDoor: pieces.filter((piece) => piece.aboveDoor).length,
    pieces: pieces.sort((a, b) => b.area - a.area),
  };
  writeFileSync(path.join(review, "contact-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await sharp(Buffer.from(sheet(variant.name, share, panels))).png().toFile(path.join(review, "contact-sections.png"));
  console.log(JSON.stringify({ variant: variant.name, connectedShare: report.connectedShare, connectedArea: report.connectedArea, totalArea: report.totalArea, unconnected: pieces.length, aboveDoor: report.aboveDoor, review }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
