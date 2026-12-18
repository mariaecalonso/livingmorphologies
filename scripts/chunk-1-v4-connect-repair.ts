/**
 * Local repair of chunk 1 Connect v3. Reads stage-3b-connect-v3.obj, writes
 * stage-3b-connect-v3-repaired.obj, and points only chunk 1's Connect stage at it.
 */
import { copyFileSync, createWriteStream, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Mesh = { positions: Float32Array; indices: Uint32Array };

const lab = join(process.cwd(), "data", "interpretation", "lab");
const dir = join(lab, "chunk-1-v4");
const sourcePath = join(dir, "stage-3b-connect-v3.obj");
const destPath = join(dir, "stage-3b-connect-v3-repaired.obj");
const reportPath = join(dir, "connect-v3-repair-report.json");
const chunksPath = join(lab, "chunks.json");
const backupPath = join(lab, "chunks.backup-before-floor-v2.json");
const WELD = 1e-4;
const MOVE = 0.1;
const HOLE = 4;

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const p = line.split(" ");
      positions.push(Number(p[1]), Number(p[2]), Number(p[3]));
    } else if (line.startsWith("f ")) {
      const p = line.trim().split(/\s+/);
      indices.push(Number(p[1]) - 1, Number(p[2]) - 1, Number(p[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function writeObj(file: string, mesh: Mesh) {
  return new Promise<void>((resolve, reject) => {
    const stream = createWriteStream(file);
    stream.on("error", reject);
    stream.on("finish", () => resolve());
    const put = (chunk: string) => stream.write(chunk) ? Promise.resolve() : new Promise<void>((resume) => stream.once("drain", () => resume()));
    void (async () => {
      const p = mesh.positions;
      let batch = "";
      for (let i = 0; i < p.length; i += 3) {
        batch += `v ${p[i].toFixed(5)} ${p[i + 1].toFixed(5)} ${p[i + 2].toFixed(5)}\n`;
        if (batch.length > 1_000_000) { await put(batch); batch = ""; }
      }
      const ix = mesh.indices;
      for (let i = 0; i < ix.length; i += 3) {
        batch += `f ${ix[i] + 1} ${ix[i + 1] + 1} ${ix[i + 2] + 1}\n`;
        if (batch.length > 1_000_000) { await put(batch); batch = ""; }
      }
      if (batch) await put(batch);
      stream.end();
    })().catch(reject);
  });
}

function signedVolume(mesh: Mesh) {
  const p = mesh.positions;
  let x = 0, y = 0, z = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  if (!n) return 0;
  const cx = x / n, cy = y / n, cz = z / n;
  const ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz;
    const bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz;
    const cxv = p[c] - cx, cyv = p[c + 1] - cy, czv = p[c + 2] - cz;
    v += ax * (by * czv - bz * cyv) - ay * (bx * czv - bz * cxv) + az * (bx * cyv - by * cxv);
  }
  return v / 6;
}

function absoluteVolume(mesh: Mesh) {
  return Math.abs(signedVolume(mesh));
}

function weld(mesh: Mesh, tol: number): Mesh {
  const p = mesh.positions;
  const map = new Map<string, number>();
  const remap = new Int32Array(p.length / 3);
  const positions: number[] = [];
  const q = (value: number) => Math.round(value / tol);
  let maxMove = 0;
  for (let i = 0; i < p.length; i += 3) {
    const key = `${q(p[i])},${q(p[i + 1])},${q(p[i + 2])}`;
    let id = map.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      map.set(key, id);
      positions.push(p[i], p[i + 1], p[i + 2]);
    } else {
      const dx = p[i] - positions[id * 3];
      const dy = p[i + 1] - positions[id * 3 + 1];
      const dz = p[i + 2] - positions[id * 3 + 2];
      maxMove = Math.max(maxMove, Math.hypot(dx, dy, dz));
    }
    remap[i / 3] = id;
  }
  const indices: number[] = [];
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = remap[ix[i]], b = remap[ix[i + 1]], c = remap[ix[i + 2]];
    if (a !== b && b !== c && c !== a) indices.push(a, b, c);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices), maxMove } as Mesh & { maxMove: number };
}

function components(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number) => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) {
      const next = parent[a];
      parent[a] = root;
      a = next;
    }
    return root;
  };
  const ix = mesh.indices;
  const unite = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let i = 0; i < ix.length; i += 3) {
    unite(ix[i], ix[i + 1]);
    unite(ix[i], ix[i + 2]);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    let list = groups.get(root);
    if (!list) { list = []; groups.set(root, list); }
    list.push(ix[i], ix[i + 1], ix[i + 2]);
  }
  return [...groups.values()].map((faces) => {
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
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  }).sort((a, b) => absoluteVolume(b) - absoluteVolume(a));
}

function edgeKey(a: number, b: number) {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function faceNormal(p: Float32Array, a: number, b: number, c: number) {
  const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
  const bx = p[b * 3] - ax, by = p[b * 3 + 1] - ay, bz = p[b * 3 + 2] - az;
  const cx = p[c * 3] - ax, cy = p[c * 3 + 1] - ay, cz = p[c * 3 + 2] - az;
  const x = by * cz - bz * cy, y = bz * cx - bx * cz, z = bx * cy - by * cx;
  const area = 0.5 * Math.hypot(x, y, z);
  const l = Math.hypot(x, y, z) || 1;
  return { x: x / l, y: y / l, z: z / l, area, cx: (ax + p[b * 3] + p[c * 3]) / 3, cy: (ay + p[b * 3 + 1] + p[c * 3 + 1]) / 3, cz: (az + p[b * 3 + 2] + p[c * 3 + 2]) / 3 };
}

function edgeUse(mesh: Mesh) {
  const ix = mesh.indices;
  const map = new Map<string, { count: number; dirs: { face: number; from: number; to: number }[] }>();
  const add = (face: number, from: number, to: number) => {
    if (from === to) return;
    const key = edgeKey(from, to);
    let slot = map.get(key);
    if (!slot) { slot = { count: 0, dirs: [] }; map.set(key, slot); }
    slot.count += 1;
    slot.dirs.push({ face, from, to });
  };
  for (let i = 0; i < ix.length; i += 3) add(i / 3, ix[i], ix[i + 1]), add(i / 3, ix[i + 1], ix[i + 2]), add(i / 3, ix[i + 2], ix[i]);
  return map;
}

function round3(value: number) {
  return Math.round(value * 1000) / 1000;
}

function diagnose(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const degenerates: { area: number; position: number[] }[] = [];
  const areas: { area: number; position: number[]; face: number; normal: number[] }[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const info = faceNormal(p, ix[i], ix[i + 1], ix[i + 2]);
    areas.push({ area: info.area, position: [info.cx, info.cy, info.cz], face: i / 3, normal: [info.x, info.y, info.z] });
    if (!(info.area > 1e-8)) degenerates.push({ area: info.area, position: [round3(info.cx), round3(info.cy), round3(info.cz)] });
  }
  const edges = edgeUse(mesh);
  const nonManifold: { faces: number; length: number; position: number[] }[] = [];
  const boundary: { from: number; to: number; face: number; nx: number; ny: number; nz: number }[] = [];
  for (const [key, slot] of edges) {
    const [a, b] = key.split(",").map(Number);
    const len = Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
    if (slot.count === 1) {
      const dir = slot.dirs[0];
      const info = areas[dir.face];
      boundary.push({ from: dir.from, to: dir.to, face: dir.face, nx: info.normal[0], ny: info.normal[1], nz: info.normal[2] });
    } else if (slot.count > 2) {
      nonManifold.push({
        faces: slot.count,
        length: round3(len),
        position: [round3((p[a * 3] + p[b * 3]) / 2), round3((p[a * 3 + 1] + p[b * 3 + 1]) / 2), round3((p[a * 3 + 2] + p[b * 3 + 2]) / 2)],
      });
    }
  }
  const loops = traceLoops(boundary, p);
  const inconsistent = inconsistentFaces(mesh, areas);
  return {
    openEdges: boundary.length,
    loops,
    nonManifold,
    degenerates,
    inconsistent,
    components: components(mesh).length,
    outward: signedVolume(mesh) > 0,
    volume: absoluteVolume(mesh),
  };
}

function traceLoops(boundary: { from: number; to: number; nx: number; ny: number; nz: number }[], p: Float32Array) {
  const outgoing = new Map<number, { to: number; nx: number; ny: number; nz: number }[]>();
  for (const edge of boundary) {
    let list = outgoing.get(edge.from);
    if (!list) { list = []; outgoing.set(edge.from, list); }
    list.push(edge);
  }
  const used = new Set<string>();
  const loops: { vertices: number; perimeter: number; diagonal: number; position: number[]; closed: boolean }[] = [];
  for (const edge of boundary) {
    const startKey = `${edge.from},${edge.to}`;
    if (used.has(startKey)) continue;
    const loop: number[] = [];
    let nx = 0, ny = 0, nz = 0, nrm = 0;
    let current: { from: number; to: number; nx: number; ny: number; nz: number } | undefined = edge;
    let guard = 0;
    let closed = false;
    while (current && guard < boundary.length + 2) {
      const key = `${current.from},${current.to}`;
      if (used.has(key)) break;
      used.add(key);
      loop.push(current.from);
      nx += current.nx; ny += current.ny; nz += current.nz; nrm += 1;
      if (current.to === edge.from) { closed = true; break; }
      const nexts = outgoing.get(current.to) ?? [];
      current = nexts.find((item) => !used.has(`${item.from},${item.to}`));
      guard += 1;
    }
    if (loop.length < 3) continue;
    let perimeter = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < loop.length; i += 1) {
      const a = loop[i] * 3;
      const b = loop[(i + 1) % loop.length] * 3;
      perimeter += Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]);
      cx += p[a]; cy += p[a + 1]; cz += p[a + 2];
      minX = Math.min(minX, p[a]); minY = Math.min(minY, p[a + 1]); minZ = Math.min(minZ, p[a + 2]);
      maxX = Math.max(maxX, p[a]); maxY = Math.max(maxY, p[a + 1]); maxZ = Math.max(maxZ, p[a + 2]);
    }
    void nrm; void nx; void ny; void nz;
    loops.push({
      vertices: loop.length,
      perimeter: round3(perimeter),
      diagonal: round3(Math.hypot(maxX - minX, maxY - minY, maxZ - minZ)),
      position: [round3(cx / loop.length), round3(cy / loop.length), round3(cz / loop.length)],
      closed,
    });
  }
  return loops;
}

function goes(ix: Uint32Array, face: number, flipped: number, from: number, to: number) {
  const order = faceOrder(ix, face, flipped);
  return (order[0] === from && order[1] === to) || (order[1] === from && order[2] === to) || (order[2] === from && order[0] === to);
}

function propagation(mesh: Mesh) {
  const ix = mesh.indices;
  const faceCount = ix.length / 3;
  const areas = new Float64Array(faceCount);
  for (let face = 0; face < faceCount; face += 1) areas[face] = faceNormal(mesh.positions, ix[face * 3], ix[face * 3 + 1], ix[face * 3 + 2]).area;
  const neighbors = Array.from({ length: faceCount }, () => [] as { other: number; from: number; to: number }[]);
  for (const slot of edgeUse(mesh).values()) {
    if (slot.count !== 2) continue;
    const [u, v] = slot.dirs;
    neighbors[u.face].push({ other: v.face, from: u.from, to: u.to });
    neighbors[v.face].push({ other: u.face, from: v.from, to: v.to });
  }
  const flip = new Uint8Array(faceCount);
  const seen = new Uint8Array(faceCount);
  const order = Array.from({ length: faceCount }, (_, index) => index).sort((a, b) => areas[b] - areas[a]);
  for (const start of order) {
    if (seen[start]) continue;
    const queue = [start];
    const members: number[] = [];
    seen[start] = 1;
    while (queue.length) {
      const face = queue.pop()!;
      members.push(face);
      for (const link of neighbors[face]) {
        if (seen[link.other]) continue;
        const faceGoes = goes(ix, face, flip[face], link.from, link.to);
        const otherGoes = goes(ix, link.other, 0, link.from, link.to);
        flip[link.other] = otherGoes === !faceGoes ? 0 : 1;
        seen[link.other] = 1;
        queue.push(link.other);
      }
    }
    let flips = 0;
    for (const face of members) if (flip[face]) flips += 1;
    if (flips * 2 > members.length) for (const face of members) flip[face] ^= 1;
  }
  return { flip, areas, seed: order[0] ?? 0 };
}

function selfCheck() {
  const positions = Float32Array.from([0, 0, 0, 2, 0, 0, 0, 1, 0, 2, 1, 0]);
  const consistent: Mesh = { positions, indices: Uint32Array.from([0, 1, 3, 0, 3, 2]) };
  const inconsistent: Mesh = { positions, indices: Uint32Array.from([0, 1, 3, 0, 2, 3]) };
  const good = propagation(consistent);
  const bad = propagation(inconsistent);
  if (good.flip[0] + good.flip[1] !== 0) throw new Error("winding check marked a consistent pair");
  if (bad.flip[0] + bad.flip[1] !== 1) throw new Error("winding check missed a flipped face");
}

function inconsistentFaces(mesh: Mesh, areas: { area: number; position: number[]; normal: number[] }[]) {
  const { flip } = propagation(mesh);
  const found: { area: number; position: number[] }[] = [];
  for (let i = 0; i < flip.length; i += 1) if (flip[i]) found.push({ area: round3(areas[i].area), position: areas[i].position.map(round3) });
  return found;
}

function faceOrder(ix: Uint32Array, face: number, flipped: number) {
  const a = ix[face * 3], b = ix[face * 3 + 1], c = ix[face * 3 + 2];
  return flipped ? [a, c, b] : [a, b, c];
}

function orientOutward(mesh: Mesh): Mesh {
  const { flip } = propagation(mesh);
  const ix = mesh.indices;
  const next = new Uint32Array(ix.length);
  for (let face = 0; face < flip.length; face += 1) {
    const order = faceOrder(ix, face, flip[face]);
    next[face * 3] = order[0];
    next[face * 3 + 1] = order[1];
    next[face * 3 + 2] = order[2];
  }
  if (signedVolume({ positions: mesh.positions, indices: next }) < 0) {
    for (let i = 0; i < next.length; i += 3) {
      const tmp = next[i + 1];
      next[i + 1] = next[i + 2];
      next[i + 2] = tmp;
    }
  }
  return { positions: mesh.positions, indices: next };
}

function dropDegenerate(mesh: Mesh): Mesh {
  const p = mesh.positions;
  const ix = mesh.indices;
  const groups = new Map<string, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    if (a === b || b === c || c === a) continue;
    const info = faceNormal(p, a, b, c);
    if (!(info.area > 1e-8)) continue;
    const s = [a, b, c].sort((u, v) => u - v).join(",");
    let list = groups.get(s);
    if (!list) { list = []; groups.set(s, list); }
    list.push(i);
  }
  const indices: number[] = [];
  for (const list of groups.values()) {
    const i = list[0];
    indices.push(ix[i], ix[i + 1], ix[i + 2]);
  }
  return { positions: p, indices: Uint32Array.from(indices) };
}

function splitFans(mesh: Mesh): Mesh {
  const ix = mesh.indices;
  const faceCount = ix.length / 3;
  const incident: number[][] = Array.from({ length: mesh.positions.length / 3 }, () => []);
  for (let face = 0; face < faceCount; face += 1) {
    incident[ix[face * 3]].push(face);
    incident[ix[face * 3 + 1]].push(face);
    incident[ix[face * 3 + 2]].push(face);
  }
  const edges = edgeUse(mesh);
  const manifold = new Set<string>();
  for (const [key, slot] of edges) if (slot.count === 2) manifold.add(key);
  const positions = Array.from(mesh.positions);
  const indices = Uint32Array.from(ix);
  for (let vertex = 0; vertex < incident.length; vertex += 1) {
    const faces = incident[vertex];
    if (faces.length < 2) continue;
    const local = new Map<number, number>();
    faces.forEach((face, index) => local.set(face, index));
    const parent = faces.map((_, index) => index);
    const find = (a: number): number => {
      let root = a;
      while (parent[root] !== root) root = parent[root];
      while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
      return root;
    };
    for (let i = 0; i < faces.length; i += 1) for (let j = i + 1; j < faces.length; j += 1) {
      const A = [ix[faces[i] * 3], ix[faces[i] * 3 + 1], ix[faces[i] * 3 + 2]];
      const B = [ix[faces[j] * 3], ix[faces[j] * 3 + 1], ix[faces[j] * 3 + 2]];
      for (const u of A) if (u !== vertex && B.includes(u) && manifold.has(edgeKey(vertex, u))) {
        const ra = find(i), rb = find(j);
        if (ra !== rb) parent[rb] = ra;
      }
    }
    const fans = new Map<number, number[]>();
    for (let i = 0; i < faces.length; i += 1) {
      const root = find(i);
      let list = fans.get(root);
      if (!list) { list = []; fans.set(root, list); }
      list.push(faces[i]);
    }
    if (fans.size < 2) continue;
    let first = true;
    for (const fan of fans.values()) {
      if (first) { first = false; continue; }
      const id = positions.length / 3;
      positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      for (const face of fan) for (let k = 0; k < 3; k += 1) if (indices[face * 3 + k] === vertex) indices[face * 3 + k] = id;
    }
  }
  return { positions: Float32Array.from(positions), indices };
}

function fillLoops(mesh: Mesh): Mesh {
  const edges = edgeUse(mesh);
  const boundary: { from: number; to: number; nx: number; ny: number; nz: number }[] = [];
  for (const slot of edges.values()) if (slot.count === 1) {
    const dir = slot.dirs[0];
    const info = faceNormal(mesh.positions, mesh.indices[dir.face * 3], mesh.indices[dir.face * 3 + 1], mesh.indices[dir.face * 3 + 2]);
    boundary.push({ from: dir.from, to: dir.to, nx: info.x, ny: info.y, nz: info.z });
  }
  if (!boundary.length) return mesh;
  const outgoing = new Map<number, { to: number; nx: number; ny: number; nz: number }[]>();
  for (const edge of boundary) {
    let list = outgoing.get(edge.from);
    if (!list) { list = []; outgoing.set(edge.from, list); }
    list.push(edge);
  }
  const used = new Set<string>();
  const extra: number[] = [];
  for (const edge of boundary) {
    if (used.has(`${edge.from},${edge.to}`)) continue;
    const loop: number[] = [];
    let nx = 0, ny = 0, nz = 0;
    let current: { from: number; to: number; nx: number; ny: number; nz: number } | undefined = edge;
    let guard = 0;
    while (current && guard < boundary.length + 2) {
      const key = `${current.from},${current.to}`;
      if (used.has(key)) break;
      used.add(key);
      loop.push(current.from);
      nx += current.nx; ny += current.ny; nz += current.nz;
      if (current.to === edge.from) break;
      current = (outgoing.get(current.to) ?? []).find((item) => !used.has(`${item.from},${item.to}`));
      guard += 1;
    }
    if (loop.length < 3 || current?.to !== edge.from && loop[0] !== edge.from) {
      if (loop.length < 3 || current?.to !== edge.from) continue;
    }
    if (loop.length < 3 || !(outgoing.get(loop[loop.length - 1]) ?? []).some((item) => item.to === loop[0])) continue;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const vertex of loop) {
      minX = Math.min(minX, mesh.positions[vertex * 3]); minY = Math.min(minY, mesh.positions[vertex * 3 + 1]); minZ = Math.min(minZ, mesh.positions[vertex * 3 + 2]);
      maxX = Math.max(maxX, mesh.positions[vertex * 3]); maxY = Math.max(maxY, mesh.positions[vertex * 3 + 1]); maxZ = Math.max(maxZ, mesh.positions[vertex * 3 + 2]);
    }
    if (Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) > HOLE) continue;
    extra.push(...triangulate(mesh.positions, loop, nx, ny, nz));
  }
  if (!extra.length) return mesh;
  const indices = new Uint32Array(mesh.indices.length + extra.length);
  indices.set(mesh.indices);
  indices.set(extra, mesh.indices.length);
  return { positions: mesh.positions, indices };
}

function triangulate(p: Float32Array, loop: number[], nx: number, ny: number, nz: number) {
  const n = normalize(nx, ny, nz);
  const t = tangent(n);
  const b = cross(n, t);
  const flat = loop.map((vertex) => {
    const x = p[vertex * 3], y = p[vertex * 3 + 1], z = p[vertex * 3 + 2];
    return [x * t[0] + y * t[1] + z * t[2], x * b[0] + y * b[1] + z * b[2]];
  });
  const idx = loop.map((_, index) => index);
  const tris: number[][] = [];
  let guard = 0;
  while (idx.length > 3 && guard < loop.length * loop.length) {
    let clipped = false;
    for (let i = 0; i < idx.length; i += 1) {
      const i0 = idx[(i + idx.length - 1) % idx.length];
      const i1 = idx[i];
      const i2 = idx[(i + 1) % idx.length];
      if (!isEar(flat, idx, i0, i1, i2)) continue;
      tris.push([loop[i0], loop[i1], loop[i2]]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
    guard += 1;
  }
  if (idx.length > 3) {
    for (let i = 1; i < idx.length - 1; i += 1) tris.push([loop[idx[0]], loop[idx[i]], loop[idx[i + 1]]]);
  } else if (idx.length === 3) tris.push([loop[idx[0]], loop[idx[1]], loop[idx[2]]]);
  const indices: number[] = [];
  for (const tri of tris) {
    const info = faceNormal(p, tri[0], tri[1], tri[2]);
    if (info.x * n[0] + info.y * n[1] + info.z * n[2] < 0) indices.push(tri[0], tri[2], tri[1]);
    else indices.push(tri[0], tri[1], tri[2]);
  }
  return indices;
}

function normalize(x: number, y: number, z: number) {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}
function tangent(n: number[]) {
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
  if (ax <= ay && ax <= az) return normalize(0, -n[2], n[1]);
  if (ay <= ax && ay <= az) return normalize(-n[2], 0, n[0]);
  return normalize(-n[1], n[0], 0);
}
function cross(a: number[], b: number[]) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function isEar(flat: number[][], idx: number[], i0: number, i1: number, i2: number) {
  const a = flat[i0], b = flat[i1], c = flat[i2];
  const crossZ = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (crossZ <= 1e-12) return false;
  for (const k of idx) {
    if (k === i0 || k === i1 || k === i2) continue;
    if (inside(flat[k], a, b, c)) return false;
  }
  return true;
}
function inside(p: number[], a: number[], b: number[], c: number[]) {
  const sign = (u: number[], v: number[], w: number[]) => (u[0] - w[0]) * (v[1] - w[1]) - (v[0] - w[0]) * (u[1] - w[1]);
  const d1 = sign(p, a, b), d2 = sign(p, b, c), d3 = sign(p, c, a);
  const neg = d1 < -1e-12 || d2 < -1e-12 || d3 < -1e-12;
  const pos = d1 > 1e-12 || d2 > 1e-12 || d3 > 1e-12;
  return !(neg && pos);
}

function collapseShortNonManifold(mesh: Mesh): Mesh {
  const p = mesh.positions;
  const origin = Float32Array.from(p);
  const parent = Int32Array.from({ length: p.length / 3 }, (_, index) => index);
  const find = (a: number) => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const point = (vertex: number) => {
    const root = find(vertex);
    return [p[root * 3], p[root * 3 + 1], p[root * 3 + 2]] as const;
  };
  for (const [key, slot] of edgeUse(mesh)) {
    if (slot.count <= 2) continue;
    const [a0, b0] = key.split(",").map(Number);
    const a = find(a0), b = find(b0);
    if (a === b) continue;
    const pa = point(a), pb = point(b);
    const length = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
    if (length > 0.2) continue;
    const mid = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2];
    const shift = (vertex: number) => Math.hypot(mid[0] - origin[vertex * 3], mid[1] - origin[vertex * 3 + 1], mid[2] - origin[vertex * 3 + 2]);
    if (shift(a) > MOVE || shift(b) > MOVE) continue;
    p[a * 3] = mid[0]; p[a * 3 + 1] = mid[1]; p[a * 3 + 2] = mid[2];
    parent[b] = a;
  }
  const remap = new Int32Array(parent.length).fill(-1);
  const positions: number[] = [];
  for (let vertex = 0; vertex < parent.length; vertex += 1) {
    const root = find(vertex);
    if (remap[root] < 0) {
      remap[root] = positions.length / 3;
      positions.push(p[root * 3], p[root * 3 + 1], p[root * 3 + 2]);
    }
    remap[vertex] = remap[root];
  }
  const indices: number[] = [];
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = remap[ix[i]], b = remap[ix[i + 1]], c = remap[ix[i + 2]];
    if (a !== b && b !== c && c !== a) indices.push(a, b, c);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function pruneNonManifoldSlivers(mesh: Mesh): Mesh {
  const ix = mesh.indices;
  const areas = new Float64Array(ix.length / 3);
  for (let face = 0; face < areas.length; face += 1) areas[face] = faceNormal(mesh.positions, ix[face * 3], ix[face * 3 + 1], ix[face * 3 + 2]).area;
  const drop = new Set<number>();
  for (const slot of edgeUse(mesh).values()) {
    if (slot.count <= 2) continue;
    const faces = [...new Set(slot.dirs.map((dir) => dir.face))];
    const ranked = faces.map((face) => ({ face, area: areas[face] })).sort((a, b) => b.area - a.area);
    for (const item of ranked.slice(2)) if (item.area < 0.5) drop.add(item.face);
  }
  if (!drop.size) return mesh;
  const indices: number[] = [];
  for (let face = 0; face < areas.length; face += 1) if (!drop.has(face)) indices.push(ix[face * 3], ix[face * 3 + 1], ix[face * 3 + 2]);
  return { positions: mesh.positions, indices: Uint32Array.from(indices) };
}

function repairGroup(mesh: Mesh) {
  const beforeVol = absoluteVolume(mesh);
  let current = dropDegenerate(mesh);
  current = orientOutward(current);
  if (Math.abs(absoluteVolume(current) - beforeVol) / beforeVol > 0.005) {
    throw new Error("winding repair moved the volume by more than 0.5 percent");
  }
  for (let pass = 0; pass < 4; pass += 1) {
    const edges = edgeUse(current);
    let open = 0, nonManifold = 0;
    for (const slot of edges.values()) {
      if (slot.count === 1) open += 1;
      else if (slot.count > 2) nonManifold += 1;
    }
    if (!open && !nonManifold) break;
    if (nonManifold) {
      current = collapseShortNonManifold(current);
      current = pruneNonManifoldSlivers(current);
      current = dropDegenerate(current);
      let still = 0;
      for (const slot of edgeUse(current).values()) if (slot.count > 2) still += 1;
      if (still) current = splitFans(current);
    }
    current = fillLoops(current);
    current = orientOutward(current);
    current = dropDegenerate(current);
  }
  const parts = components(current).map((part) => {
    if (signedVolume(part) < 0) {
      const ix = part.indices;
      for (let i = 0; i < ix.length; i += 3) {
        const tmp = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = tmp;
      }
    }
    return part;
  });
  const main = parts[0];
  const mainVolume = absoluteVolume(main);
  const kept = parts.filter((part, index) => index === 0 || absoluteVolume(part) > mainVolume * 0.002);
  return kept.length === 1 ? kept[0] : merge(kept);
}

function merge(meshes: Mesh[]): Mesh {
  let vertices = 0, faces = 0;
  for (const mesh of meshes) { vertices += mesh.positions.length / 3; faces += mesh.indices.length; }
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(faces);
  let v = 0, f = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, v * 3);
    for (let i = 0; i < mesh.indices.length; i += 1) indices[f++] = v + mesh.indices[i];
    v += mesh.positions.length / 3;
  }
  return { positions, indices };
}

function census(mesh: Mesh) {
  const edges = edgeUse(mesh);
  let open = 0, nonManifold = 0;
  for (const slot of edges.values()) {
    if (slot.count === 1) open += 1;
    else if (slot.count > 2) nonManifold += 1;
  }
  const parts = components(mesh);
  return {
    openEdges: open,
    nonManifold,
    components: parts.length,
    outward: parts.every((part) => signedVolume(part) > 0),
    volume: parts.reduce((sum, part) => sum + absoluteVolume(part), 0),
  };
}

function sample<T>(items: T[], count = 12) {
  return items.slice(0, count);
}

function spanOfChunk(raw: string, id: string) {
  const marker = `"id": "${id}"`;
  const at = raw.indexOf(marker);
  if (at < 0) throw new Error(`${id} is not in chunks.json`);
  let start = at;
  while (start > 0 && raw[start] !== "{") start -= 1;
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < raw.length; i += 1) {
    const char = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") { inString = true; continue; }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return { start, end: i + 1 };
    }
  }
  throw new Error("Could not find the end of chunk-2");
}

function pointConnect(meshPath: string) {
  if (!existsSync(backupPath)) copyFileSync(chunksPath, backupPath);
  const raw = readFileSync(chunksPath, "utf8");
  const start = raw.indexOf('"id": "chunk-1"');
  const end = raw.indexOf('"id": "chunk-2"');
  if (start < 0 || end < start) throw new Error("chunk 1 bounds missing");
  const region = raw.slice(start, end);
  const connectAt = region.indexOf('"id": "connect"');
  const after = region.indexOf('"id": "', connectAt + 16);
  if (connectAt < 0 || after < 0) throw new Error("chunk 1 Connect stage missing");
  const block = region.slice(connectAt, after);
  if (!/"mesh": "data\/interpretation\/lab\/chunk-1-v4\/stage-3b-connect[^"]+"/.test(block)) {
    throw new Error("chunk 1 Connect mesh is not a v3 connect file");
  }
  const next = block.replace(
    /"mesh": "data\/interpretation\/lab\/chunk-1-v4\/stage-3b-connect[^"]+"/,
    `"mesh": "${meshPath}"`,
  );
  const updated = raw.slice(0, start) + region.slice(0, connectAt) + next + region.slice(after) + raw.slice(end);
  const parsed = JSON.parse(updated) as { chunks: { id: string; stages?: { id: string; mesh: string }[] }[] };
  const chunk = parsed.chunks.find((item) => item.id === "chunk-1");
  const connect = chunk?.stages?.find((stage) => stage.id === "connect");
  if (connect?.mesh !== meshPath) throw new Error("Connect path was not updated");
  writeFileSync(chunksPath, updated);
}

function centerOf(mesh: Mesh) {
  const p = mesh.positions;
  let x = 0, y = 0, z = 0, n = 0;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return [round3(x / n), round3(y / n), round3(z / n)];
}

async function main() {
  const started = Date.now();
  selfCheck();
  if (!existsSync(backupPath)) copyFileSync(chunksPath, backupPath);
  console.log("reading v3");
  const welded = weld(readObj(sourcePath), WELD) as Mesh & { maxMove: number };
  const groups = components(welded);
  const sourceVolume = groups.reduce((sum, group) => sum + absoluteVolume(group), 0);
  const before = groups.map((group, index) => {
    const found = diagnose(group);
    return {
      group: index,
      centre: centerOf(group),
      maxWeldMoveFt: round3(welded.maxMove),
      openEdges: found.openEdges,
      loops: found.loops,
      nonManifold: found.nonManifold,
      degenerates: found.degenerates,
      inconsistent: found.inconsistent,
      components: found.components,
      outward: found.outward,
      volume: round3(found.volume),
    };
  });
  console.log("BEFORE");
  for (const row of before) {
    console.log(`group ${row.group} open ${row.openEdges} loops ${row.loops.length} nonManifold ${row.nonManifold.length} degenerate ${row.degenerates.length} flipped ${row.inconsistent.length} parts ${row.components} outward ${row.outward} vol ${row.volume}`);
  }
  const repaired = groups.map((group) => repairGroup(group));
  const afterParts = repaired.map((group) => {
    const row = census(group);
    const flipped = inconsistentFaces(group, group.indices.length / 3 ? Array.from({ length: group.indices.length / 3 }, (_, face) => {
      const info = faceNormal(group.positions, group.indices[face * 3], group.indices[face * 3 + 1], group.indices[face * 3 + 2]);
      return { area: info.area, position: [info.cx, info.cy, info.cz], normal: [info.x, info.y, info.z] };
    }) : []).length;
    return { ...row, flipped, volume: round3(row.volume) };
  });
  const merged = merge(repaired);
  const after = census(merged);
  const volumeChange = (after.volume - sourceVolume) / sourceVolume;
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const groupOk = afterParts.every((part, index) => {
    const beforeVol = before[index].volume;
    const gap = Math.abs(part.volume - beforeVol) / Math.max(beforeVol, 1);
    return part.components === 1 && part.outward && part.openEdges === 0 && part.nonManifold === 0 && part.flipped === 0 && gap < 0.005;
  });
  const ok = after.openEdges === 0 && after.nonManifold === 0 && after.components === groups.length && after.outward && Math.abs(volumeChange) < 0.005 && groupOk;
  const report = {
    seconds,
    maxWeldMoveFt: round3(welded.maxMove),
    volumeBefore: round3(sourceVolume),
    volumeAfter: round3(after.volume),
    volumeChange: round3(volumeChange),
    before: before.map((row) => ({
      group: row.group,
      centre: row.centre,
      openEdges: row.openEdges,
      loops: row.loops.length,
      nonManifold: row.nonManifold.length,
      degenerates: row.degenerates.length,
      inconsistentWinding: row.inconsistent.length,
      components: row.components,
      outward: row.outward,
      volume: row.volume,
    })),
    after: { ...after, volume: round3(after.volume), groups: afterParts },
    verified: ok,
  };
  console.log("AFTER", JSON.stringify(report.after), "volume", report.volumeChange, "ok", ok, "s", seconds);
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  if (!ok) throw new Error("repair did not meet the gates");
  await writeObj(destPath, merged);
  pointConnect("data/interpretation/lab/chunk-1-v4/stage-3b-connect-v3-repaired.obj");
  console.log("wrote", destPath);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
