/** Read-only census of chunk-1-v4/stage-7-complete.obj. Writes nothing. */
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";

const file = "data/interpretation/lab/chunk-1-v4/stage-7-complete.obj";

function signed(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]);
    v -= p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]);
    v += p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

function centroidVolume(mesh: Mesh) {
  const p = mesh.positions;
  let x = 0, y = 0, z = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  const cx = x / n, cy = y / n, cz = z / n;
  const shifted = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) { shifted[i] = p[i] - cx; shifted[i + 1] = p[i + 1] - cy; shifted[i + 2] = p[i + 2] - cz; }
  return signed({ positions: shifted, indices: mesh.indices });
}

function components(mesh: Mesh) {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const unite = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) unite(ix[i], ix[i + 1]), unite(ix[i], ix[i + 2]);
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    const list = groups.get(root);
    if (list) list.push(ix[i], ix[i + 1], ix[i + 2]);
    else groups.set(root, [ix[i], ix[i + 1], ix[i + 2]]);
  }
  const parts: Mesh[] = [];
  for (const faces of groups.values()) {
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let id = map.get(vertex);
      if (id === undefined) {
        id = positions.length / 3;
        map.set(vertex, id);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(id);
    }
    parts.push({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
  }
  return parts;
}

function edgeCensus(mesh: Mesh) {
  const uses = new Map<string, number>();
  const ix = mesh.indices;
  let degenerate = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const tri = [ix[i], ix[i + 1], ix[i + 2]];
    if (tri[0] === tri[1] || tri[1] === tri[2] || tri[2] === tri[0]) degenerate += 1;
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  let open = 0, nonManifold = 0;
  for (const count of uses.values()) {
    if (count === 1) open += 1;
    else if (count > 2) nonManifold += 1;
  }
  return { open, nonManifold, degenerate, edges: uses.size };
}

function loops(mesh: Mesh) {
  const next = new Map<number, number[]>();
  const ix = mesh.indices;
  const uses = new Map<string, number>();
  for (let i = 0; i < ix.length; i += 3) {
    const tri = [ix[i], ix[i + 1], ix[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  for (let i = 0; i < ix.length; i += 3) {
    const tri = [ix[i], ix[i + 1], ix[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (uses.get(key) !== 1) continue;
      const list = next.get(a);
      if (list) list.push(b);
      else next.set(a, [b]);
    }
  }
  const seen = new Set<string>();
  const found: { edges: number; length: number }[] = [];
  const p = mesh.positions;
  for (const start of next.keys()) {
    const queue = [start];
    let edges = 0;
    let length = 0;
    let any = false;
    while (queue.length) {
      const node = queue.pop()!;
      for (const to of next.get(node) ?? []) {
        const key = node < to ? `${node},${to}` : `${to},${node}`;
        if (seen.has(key)) continue;
        seen.add(key);
        any = true;
        edges += 1;
        length += Math.hypot(p[node * 3] - p[to * 3], p[node * 3 + 1] - p[to * 3 + 1], p[node * 3 + 2] - p[to * 3 + 2]);
        queue.push(to);
      }
    }
    if (any) found.push({ edges, length });
  }
  return found;
}

const mesh = readObj(file);
console.log(`loaded verts ${mesh.positions.length / 3} tris ${mesh.indices.length / 3}`);
const census = edgeCensus(mesh);
console.log(`global ${JSON.stringify(census)}`);
const parts = components(mesh);
const rows = parts.map((part, index) => {
  const volume = centroidVolume(part);
  const edges = edgeCensus(part);
  return {
    index,
    triangles: part.indices.length / 3,
    volume: Math.round(volume * 10) / 10,
    absVolume: Math.round(Math.abs(volume) * 10) / 10,
    flipped: volume < 0,
    open: edges.open,
    nonManifold: edges.nonManifold,
  };
}).sort((a, b) => a.absVolume - b.absVolume);
const tiny = rows.filter((row) => row.absVolume < 10);
console.log(JSON.stringify({
  components: rows.length,
  flipped: rows.filter((row) => row.flipped).length,
  openComponents: rows.filter((row) => row.open > 0).length,
  nonManifoldComponents: rows.filter((row) => row.nonManifold > 0).length,
  tiny: tiny.length,
  tinyList: tiny,
  sumAbs: Math.round(rows.reduce((total, row) => total + row.absVolume, 0)),
  largest: rows.slice(-8).reverse(),
}, null, 2));
const boundary = loops(mesh);
boundary.sort((a, b) => b.length - a.length);
const buckets = { under1: 0, under4: 0, under12: 0, over12: 0 };
for (const loop of boundary) {
  if (loop.length < 1) buckets.under1 += 1;
  else if (loop.length < 4) buckets.under4 += 1;
  else if (loop.length < 12) buckets.under12 += 1;
  else buckets.over12 += 1;
}
console.log(JSON.stringify({
  loops: boundary.length,
  buckets,
  longest: boundary.slice(0, 12).map((loop) => ({ edges: loop.edges, lengthFt: Math.round(loop.length * 10) / 10 })),
}, null, 2));
