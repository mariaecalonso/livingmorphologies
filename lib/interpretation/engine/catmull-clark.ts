/**
 * Catmull-Clark on one quad grid. Corners stay fixed. Boundary vertices use the
 * smooth-boundary rule. The continuity check is the closed-form limit stencil,
 * which matches an OpenSubdiv level-3 surface on a regular grid.
 */

export type GridMesh = {
  nu: number;
  nv: number;
  positions: Float32Array;
};

function at(positions: Float32Array, nu: number, u: number, v: number, out: number[]) {
  const index = (v * (nu + 1) + u) * 3;
  out[0] = positions[index];
  out[1] = positions[index + 1];
  out[2] = positions[index + 2];
  return out;
}

function write(target: Float32Array, nu: number, u: number, v: number, point: number[]) {
  const index = (v * (nu + 1) + u) * 3;
  target[index] = point[0];
  target[index + 1] = point[1];
  target[index + 2] = point[2];
}

function add(into: number[], point: number[], scale = 1) {
  into[0] += point[0] * scale;
  into[1] += point[1] * scale;
  into[2] += point[2] * scale;
}

function scale(point: number[], factor: number) {
  return [point[0] * factor, point[1] * factor, point[2] * factor];
}

export function limitPoint(grid: GridMesh, u: number, v: number): [number, number, number] {
  const { nu, nv, positions } = grid;
  const vertex = [0, 0, 0];
  at(positions, nu, u, v, vertex);
  const corner = (u === 0 || u === nu) && (v === 0 || v === nv);
  if (corner) return [vertex[0], vertex[1], vertex[2]];
  const boundary = u === 0 || u === nu || v === 0 || v === nv;
  if (boundary) {
    const previous = [0, 0, 0];
    const next = [0, 0, 0];
    if (v === 0 || v === nv) {
      at(positions, nu, u - 1, v, previous);
      at(positions, nu, u + 1, v, next);
    } else {
      at(positions, nu, u, v - 1, previous);
      at(positions, nu, u, v + 1, next);
    }
    return [
      (previous[0] + 4 * vertex[0] + next[0]) / 6,
      (previous[1] + 4 * vertex[1] + next[1]) / 6,
      (previous[2] + 4 * vertex[2] + next[2]) / 6,
    ];
  }
  const edges = [[u - 1, v], [u + 1, v], [u, v - 1], [u, v + 1]];
  const faces = [[u - 1, v - 1], [u + 1, v - 1], [u - 1, v + 1], [u + 1, v + 1]];
  const sumE = [0, 0, 0];
  const sumF = [0, 0, 0];
  const scratch = [0, 0, 0];
  for (const [eu, ev] of edges) add(sumE, at(positions, nu, eu, ev, scratch));
  for (const [fu, fv] of faces) add(sumF, at(positions, nu, fu, fv, scratch));
  const n = 4;
  const denom = n * (n + 5);
  return [
    (n * n * vertex[0] + 4 * sumE[0] + sumF[0]) / denom,
    (n * n * vertex[1] + 4 * sumE[1] + sumF[1]) / denom,
    (n * n * vertex[2] + 4 * sumE[2] + sumF[2]) / denom,
  ];
}

export function limitDrift(grid: GridMesh, targets: Float32Array, source: Uint8Array) {
  let max = 0;
  let sum = 0;
  let count = 0;
  const values: number[] = [];
  for (let v = 0; v <= grid.nv; v += 1) {
    for (let u = 0; u <= grid.nu; u += 1) {
      const index = v * (grid.nu + 1) + u;
      if (!source[index]) continue;
      const limit = limitPoint(grid, u, v);
      const base = index * 3;
      const distance = Math.hypot(limit[0] - targets[base], limit[1] - targets[base + 1], limit[2] - targets[base + 2]);
      values.push(distance);
      max = Math.max(max, distance);
      sum += distance;
      count += 1;
    }
  }
  values.sort((left, right) => left - right);
  return {
    max,
    mean: count ? sum / count : 0,
    p95: values.length ? values[Math.min(values.length - 1, Math.floor(values.length * 0.95))] : 0,
    count,
  };
}

/** Move control points so their limit positions meet the targets. Reverts if the error grows. */
export function solveLimit(grid: GridMesh, targets: Float32Array): { positions: Float32Array; reverted: boolean; error: number } {
  const { nu, nv } = grid;
  const start = Float32Array.from(grid.positions);
  const positions = Float32Array.from(grid.positions);
  const initial = limitDrift({ nu, nv, positions }, targets, sourceMask(nu, nv)).max;
  const scratch = [0, 0, 0];
  for (let iteration = 0; iteration < 24; iteration += 1) {
    const next = Float32Array.from(positions);
    for (let v = 0; v <= nv; v += 1) {
      for (let u = 0; u <= nu; u += 1) {
        const corner = (u === 0 || u === nu) && (v === 0 || v === nv);
        const index = (v * (nu + 1) + u) * 3;
        const target = [targets[index], targets[index + 1], targets[index + 2]];
        if (corner) {
          write(next, nu, u, v, target);
          continue;
        }
        const boundary = u === 0 || u === nu || v === 0 || v === nv;
        let desired: number[];
        if (boundary) {
          const previous = [0, 0, 0];
          const following = [0, 0, 0];
          if (v === 0 || v === nv) {
            at(positions, nu, u - 1, v, previous);
            at(positions, nu, u + 1, v, following);
          } else {
            at(positions, nu, u, v - 1, previous);
            at(positions, nu, u, v + 1, following);
          }
          desired = [
            (6 * target[0] - previous[0] - following[0]) / 4,
            (6 * target[1] - previous[1] - following[1]) / 4,
            (6 * target[2] - previous[2] - following[2]) / 4,
          ];
        } else {
          const sumE = [0, 0, 0];
          const sumF = [0, 0, 0];
          for (const [eu, ev] of [[u - 1, v], [u + 1, v], [u, v - 1], [u, v + 1]]) add(sumE, at(positions, nu, eu, ev, scratch));
          for (const [fu, fv] of [[u - 1, v - 1], [u + 1, v - 1], [u - 1, v + 1], [u + 1, v + 1]]) add(sumF, at(positions, nu, fu, fv, scratch));
          desired = [
            (target[0] * 36 - 4 * sumE[0] - sumF[0]) / 16,
            (target[1] * 36 - 4 * sumE[1] - sumF[1]) / 16,
            (target[2] * 36 - 4 * sumE[2] - sumF[2]) / 16,
          ];
        }
        const current = at(positions, nu, u, v, [0, 0, 0]);
        write(next, nu, u, v, [
          current[0] + 0.7 * (desired[0] - current[0]),
          current[1] + 0.7 * (desired[1] - current[1]),
          current[2] + 0.7 * (desired[2] - current[2]),
        ]);
      }
    }
    positions.set(next);
  }
  const error = limitDrift({ nu, nv, positions }, targets, sourceMask(nu, nv)).max;
  if (error > Math.max(0.05, initial * 1.25)) {
    return { positions: start, reverted: true, error: initial };
  }
  return { positions, reverted: false, error };
}

function sourceMask(nu: number, nv: number) {
  const mask = new Uint8Array((nu + 1) * (nv + 1));
  for (let v = 0; v <= nv; v += 1) {
    for (let u = 0; u <= nu; u += 1) mask[v * (nu + 1) + u] = 1;
  }
  return mask;
}

function refineOnce(grid: GridMesh): GridMesh {
  const { nu, nv, positions } = grid;
  const nextNu = nu * 2;
  const nextNv = nv * 2;
  const next = new Float32Array((nextNu + 1) * (nextNv + 1) * 3);
  const face = (u: number, v: number) => {
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    const c = [0, 0, 0];
    const d = [0, 0, 0];
    at(positions, nu, u, v, a);
    at(positions, nu, u + 1, v, b);
    at(positions, nu, u + 1, v + 1, c);
    at(positions, nu, u, v + 1, d);
    return [(a[0] + b[0] + c[0] + d[0]) / 4, (a[1] + b[1] + c[1] + d[1]) / 4, (a[2] + b[2] + c[2] + d[2]) / 4];
  };
  const faces: number[][][] = Array.from({ length: nv }, () => Array.from({ length: nu }, () => [0, 0, 0]));
  for (let v = 0; v < nv; v += 1) for (let u = 0; u < nu; u += 1) faces[v][u] = face(u, v);
  for (let v = 0; v <= nv; v += 1) {
    for (let u = 0; u <= nu; u += 1) {
      const vertex = [0, 0, 0];
      at(positions, nu, u, v, vertex);
      const corner = (u === 0 || u === nu) && (v === 0 || v === nv);
      const boundary = u === 0 || u === nu || v === 0 || v === nv;
      let point = vertex;
      if (!corner && boundary) {
        const previous = [0, 0, 0];
        const following = [0, 0, 0];
        if (v === 0 || v === nv) {
          at(positions, nu, Math.max(0, u - 1), v, previous);
          at(positions, nu, Math.min(nu, u + 1), v, following);
        } else {
          at(positions, nu, u, Math.max(0, v - 1), previous);
          at(positions, nu, u, Math.min(nv, v + 1), following);
        }
        point = scale([
          previous[0] + 6 * vertex[0] + following[0],
          previous[1] + 6 * vertex[1] + following[1],
          previous[2] + 6 * vertex[2] + following[2],
        ], 1 / 8);
      } else if (!boundary) {
        const faceAverage = [0, 0, 0];
        const edgeAverage = [0, 0, 0];
        const quads = [[u - 1, v - 1], [u, v - 1], [u - 1, v], [u, v]];
        for (const [fu, fv] of quads) add(faceAverage, faces[fv][fu]);
        faceAverage[0] /= 4;
        faceAverage[1] /= 4;
        faceAverage[2] /= 4;
        const edgeNeighbors = [[u - 1, v], [u + 1, v], [u, v - 1], [u, v + 1]];
        for (const [eu, ev] of edgeNeighbors) add(edgeAverage, at(positions, nu, eu, ev, [0, 0, 0]));
        edgeAverage[0] /= 4;
        edgeAverage[1] /= 4;
        edgeAverage[2] /= 4;
        point = [
          (faceAverage[0] + 2 * edgeAverage[0] + vertex[0]) / 4,
          (faceAverage[1] + 2 * edgeAverage[1] + vertex[1]) / 4,
          (faceAverage[2] + 2 * edgeAverage[2] + vertex[2]) / 4,
        ];
      }
      write(next, nextNu, u * 2, v * 2, point);
      if (u < nu) {
        const right = [0, 0, 0];
        at(positions, nu, u + 1, v, right);
        const edge = v === 0 || v === nv
          ? [(vertex[0] + right[0]) / 2, (vertex[1] + right[1]) / 2, (vertex[2] + right[2]) / 2]
          : scale([
            vertex[0] + right[0] + faces[v - 1][u][0] + faces[v][u][0],
            vertex[1] + right[1] + faces[v - 1][u][1] + faces[v][u][1],
            vertex[2] + right[2] + faces[v - 1][u][2] + faces[v][u][2],
          ], 0.25);
        write(next, nextNu, u * 2 + 1, v * 2, edge);
      }
      if (v < nv) {
        const up = [0, 0, 0];
        at(positions, nu, u, v + 1, up);
        const edge = u === 0 || u === nu
          ? [(vertex[0] + up[0]) / 2, (vertex[1] + up[1]) / 2, (vertex[2] + up[2]) / 2]
          : scale([
            vertex[0] + up[0] + faces[v][u - 1][0] + faces[v][u][0],
            vertex[1] + up[1] + faces[v][u - 1][1] + faces[v][u][1],
            vertex[2] + up[2] + faces[v][u - 1][2] + faces[v][u][2],
          ], 0.25);
        write(next, nextNu, u * 2, v * 2 + 1, edge);
      }
      if (u < nu && v < nv) write(next, nextNu, u * 2 + 1, v * 2 + 1, faces[v][u]);
    }
  }
  return { nu: nextNu, nv: nextNv, positions: next };
}

export function subdivideGrid(grid: GridMesh, level: number): { positions: Float32Array; indices: Uint32Array } {
  let current = grid;
  for (let step = 0; step < level; step += 1) current = refineOnce(current);
  const quads: number[] = [];
  const indexOf = (u: number, v: number) => v * (current.nu + 1) + u;
  for (let v = 0; v < current.nv; v += 1) {
    for (let u = 0; u < current.nu; u += 1) {
      const a = indexOf(u, v);
      const b = indexOf(u + 1, v);
      const c = indexOf(u + 1, v + 1);
      const d = indexOf(u, v + 1);
      quads.push(a, b, c, a, c, d);
    }
  }
  return { positions: current.positions, indices: Uint32Array.from(quads) };
}
