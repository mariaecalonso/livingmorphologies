/**
 * Three constrained Laplacian intensities of one refined cluster.
 * The comparison page reads the result. Cumulative is not written.
 */
import { writeFileSync } from "node:fs";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";

const CLUSTER = "occ-z16--1y";
const RECORD = "data/interpretation/laplacian-reformation.json";

const LEVEL = { id: "reformed", passes: 28, step: 0.82, restore: -0.22, rings: 24, pocket: 0.82 } as const;

function decode(value: string, floats: boolean) {
  const bytes = Buffer.from(value, "base64");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return floats ? new Float32Array(copy.buffer) : new Uint32Array(copy.buffer);
}

function encode(view: ArrayBufferView) {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
}

function links(indices: Uint32Array, count: number) {
  const degree = new Uint32Array(count);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offsets = new Uint32Array(count + 1);
  for (let index = 0; index < count; index += 1) offsets[index + 1] = offsets[index] + degree[index];
  const packed = new Uint32Array(offsets[count]);
  const cursor = offsets.slice();
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    packed[cursor[a]++] = b;
    packed[cursor[a]++] = c;
    packed[cursor[b]++] = c;
    packed[cursor[b]++] = a;
    packed[cursor[c]++] = a;
    packed[cursor[c]++] = b;
  }
  const neighbors = new Uint32Array(offsets[count]);
  const compact = new Uint32Array(count + 1);
  let write = 0;
  for (let index = 0; index < count; index += 1) {
    const row = packed.subarray(offsets[index], offsets[index + 1]);
    row.sort();
    compact[index] = write;
    let previous = 0xffffffff;
    for (let edge = 0; edge < row.length; edge += 1) {
      if (row[edge] === previous) continue;
      previous = row[edge];
      neighbors[write++] = previous;
    }
  }
  compact[count] = write;
  return { offsets: compact, neighbors };
}

function boundary(indices: Uint32Array, count: number) {
  const edges = new Map<string, number>();
  const mark = new Uint8Array(count);
  for (let index = 0; index < indices.length; index += 3) {
    const tri = [indices[index], indices[index + 1], indices[index + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = tri[edge];
      const b = tri[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const [key, countEdge] of edges) {
    if (countEdge !== 1) continue;
    open += 1;
    const [a, b] = key.split(":").map(Number);
    mark[a] = 1;
    mark[b] = 1;
  }
  return { open, mark };
}

function components(indices: Uint32Array) {
  const faces = indices.length / 3;
  const parent = new Uint32Array(faces);
  for (let face = 0; face < faces; face += 1) parent[face] = face;
  const find = (face: number): number => {
    let cursor = face;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    return cursor;
  };
  const join = (a: number, b: number) => {
    const left = find(a);
    const right = find(b);
    if (left !== right) parent[right] = left;
  };
  const owner = new Map<string, number>();
  for (let face = 0; face < faces; face += 1) {
    const tri = [indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = tri[edge];
      const b = tri[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const other = owner.get(key);
      if (other === undefined) owner.set(key, face);
      else join(face, other);
    }
  }
  const roots = new Set<number>();
  for (let face = 0; face < faces; face += 1) roots.add(find(face));
  return roots.size;
}

function measure(positions: Float32Array) {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  const count = positions.length / 3;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index];
    const y = positions[index + 1];
    const z = positions[index + 2];
    cx += x;
    cy += y;
    cz += z;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  cx /= count;
  cy /= count;
  cz /= count;
  let radius = 0;
  for (let index = 0; index < positions.length; index += 3) {
    radius += Math.hypot(positions[index] - cx, positions[index + 1] - cy, positions[index + 2] - cz);
  }
  return {
    cx,
    cy,
    cz,
    radius: radius / count,
    diagonal: Math.hypot(maxX - minX, maxY - minY, maxZ - minZ),
  };
}

function field(positions: Float32Array, indices: Uint32Array, graph: ReturnType<typeof links>) {
  const count = positions.length / 3;
  const normal = new Float32Array(positions.length);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a];
    const vy = positions[c + 1] - positions[a + 1];
    const vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const at of [a, b, c]) {
      normal[at] += nx;
      normal[at + 1] += ny;
      normal[at + 2] += nz;
    }
  }
  const curve = new Float32Array(count);
  const pocket = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    const start = graph.offsets[index];
    const end = graph.offsets[index + 1];
    const span = end - start;
    if (!span) continue;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let edge = start; edge < end; edge += 1) {
      const at = graph.neighbors[edge] * 3;
      x += positions[at];
      y += positions[at + 1];
      z += positions[at + 2];
    }
    const at = index * 3;
    const lx = x / span - positions[at];
    const ly = y / span - positions[at + 1];
    const lz = z / span - positions[at + 2];
    const length = Math.hypot(normal[at], normal[at + 1], normal[at + 2]) || 1;
    curve[index] = Math.hypot(lx, ly, lz);
    pocket[index] = (lx * normal[at] + ly * normal[at + 1] + lz * normal[at + 2]) / length / (curve[index] || 1);
  }
  return { curve, pocket };
}

function percentile(values: Float32Array, rank: number) {
  const ordered = Array.from(values).sort((a, b) => a - b);
  return ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * rank))] ?? 0;
}

function reform(
  source: Float32Array,
  indices: Uint32Array,
  graph: ReturnType<typeof links>,
  shape: ReturnType<typeof field>,
  rim: Uint8Array,
  level: typeof LEVEL,
) {
  const count = source.length / 3;
  const pocketCut = percentile(shape.curve, level.pocket);
  const weight = new Float32Array(count);
  let held = 0;
  for (let index = 0; index < count; index += 1) {
    const pinned = rim[index] === 1 || shape.pocket[index] > 0.72 && shape.curve[index] >= pocketCut;
    weight[index] = pinned ? 0 : 1;
    if (pinned) held += 1;
  }
  for (let index = 0; index < count; index += 1) {
    if (!weight[index]) continue;
    const start = graph.offsets[index];
    const end = graph.offsets[index + 1];
    let beside = false;
    for (let neighbor = start; neighbor < end; neighbor += 1) {
      if (!weight[graph.neighbors[neighbor]]) beside = true;
    }
    if (beside) weight[index] = 0.35;
  }
  const edge = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    const start = graph.offsets[index];
    const end = graph.offsets[index + 1];
    let length = 0;
    let samples = 0;
    for (let neighbor = start; neighbor < end; neighbor += 1) {
      const at = graph.neighbors[neighbor] * 3;
      length += Math.hypot(source[at] - source[index * 3], source[at + 1] - source[index * 3 + 1], source[at + 2] - source[index * 3 + 2]);
      samples += 1;
    }
    edge[index] = samples ? length / samples : 0.3;
  }
  let read = source.slice();
  let write = new Float32Array(source.length);
  const broad = new Float32Array(source.length);
  const scratch = new Float32Array(source.length);
  const blur = (from: Float32Array, into: Float32Array) => {
    for (let index = 0; index < count; index += 1) {
      const at = index * 3;
      const start = graph.offsets[index];
      const end = graph.offsets[index + 1];
      if (start === end) {
        into[at] = from[at];
        into[at + 1] = from[at + 1];
        into[at + 2] = from[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      for (let neighbor = start; neighbor < end; neighbor += 1) {
        const vertex = graph.neighbors[neighbor] * 3;
        x += from[vertex];
        y += from[vertex + 1];
        z += from[vertex + 2];
      }
      const span = end - start;
      into[at] = x / span;
      into[at + 1] = y / span;
      into[at + 2] = z / span;
    }
  };
  const step = (factor: number) => {
    blur(read, broad);
    for (let ring = 1; ring < level.rings; ring += 1) {
      blur(broad, scratch);
      broad.set(scratch);
    }
    for (let index = 0; index < count; index += 1) {
      const at = index * 3;
      if (!weight[index]) {
        write[at] = read[at];
        write[at + 1] = read[at + 1];
        write[at + 2] = read[at + 2];
        continue;
      }
      let dx = factor * (broad[at] - read[at]);
      let dy = factor * (broad[at + 1] - read[at + 1]);
      let dz = factor * (broad[at + 2] - read[at + 2]);
      const limit = Math.max(1.6, edge[index] * 4);
      const reach = Math.hypot(dx, dy, dz);
      if (reach > limit) {
        const clamp = limit / reach;
        dx *= clamp;
        dy *= clamp;
        dz *= clamp;
      }
      write[at] = read[at] + dx;
      write[at + 1] = read[at + 1] + dy;
      write[at + 2] = read[at + 2] + dz;
    }
    const swap = read;
    read = write;
    write = swap;
  };
  for (let pass = 0; pass < level.passes; pass += 1) {
    step(level.step);
    if (level.restore) step(level.restore);
  }
  let moved = 0;
  let maxMove = 0;
  for (let index = 0; index < count; index += 1) {
    const at = index * 3;
    const distance = Math.hypot(read[at] - source[at], read[at + 1] - source[at + 1], read[at + 2] - source[at + 2]);
    moved += distance;
    maxMove = Math.max(maxMove, distance);
  }
  const before = measure(source);
  const after = measure(read);
  return {
    positions: read,
    held,
    meanFt: moved / count,
    maxFt: maxMove,
    radiusRatio: after.radius / before.radius,
    diagonalRatio: after.diagonal / before.diagonal,
    centerShiftFt: Math.hypot(after.cx - before.cx, after.cy - before.cy, after.cz - before.cz),
  };
}

function main() {
  const part = readSmoothedPart(CLUSTER);
  const positions = decode(part.positions, true) as Float32Array;
  const indices = decode(part.indices, false) as Uint32Array;
  const count = positions.length / 3;
  const graph = links(indices, count);
  const rim = boundary(indices, count);
  for (let index = 0; index < count; index += 1) {
    if (!rim.mark[index]) continue;
    const start = graph.offsets[index];
    const end = graph.offsets[index + 1];
    for (let neighbor = start; neighbor < end; neighbor += 1) rim.mark[graph.neighbors[neighbor]] = 1;
  }
  const shape = field(positions, indices, graph);
  const parts = components(indices);
  const result = reform(positions, indices, graph, shape, rim.mark, LEVEL);
  const variants = {
    reformed: {
      passes: LEVEL.passes,
      step: LEVEL.step,
      rings: LEVEL.rings,
      positions: encode(result.positions),
      meanFt: Number(result.meanFt.toFixed(3)),
      maxFt: Number(result.maxFt.toFixed(3)),
      held: result.held,
      radiusRatio: Number(result.radiusRatio.toFixed(4)),
      diagonalRatio: Number(result.diagonalRatio.toFixed(4)),
      centerShiftFt: Number(result.centerShiftFt.toFixed(3)),
    },
  };
  console.log(JSON.stringify({ id: LEVEL.id, meanFt: result.meanFt, maxFt: result.maxFt, held: result.held, radiusRatio: result.radiusRatio, diagonalRatio: result.diagonalRatio, centerShiftFt: result.centerShiftFt, openings: rim.open, components: parts }));
  writeFileSync(RECORD, JSON.stringify({
    contract: "interpretation-laplacian-reformation-v1",
    status: "provisional",
    approved: false,
    baseline: "refined",
    occupancyId: CLUSTER,
    indices: part.indices,
    openings: rim.open,
    components: parts,
    note: "Wide-neighborhood fairing of the refined baseline. Ridges are free. Pockets and openings stay. The bounding box is not restored. Cumulative is unchanged.",
    variants,
  }));
}

main();
