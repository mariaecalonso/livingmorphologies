/**
 * Writes stage-2-clusters-outward.obj.
 * Flips faces of inside-out components only. Vertex lines and every other face stay byte-identical.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
const sourceName = "stage-2-clusters.obj";
const targetName = "stage-2-clusters-outward.obj";

function componentsOf(mesh: Mesh) {
  const parent = new Int32Array(mesh.positions.length / 3);
  for (let i = 0; i < parent.length; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  const unite = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) { unite(ix[i], ix[i + 1]); unite(ix[i], ix[i + 2]); }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    const list = groups.get(root);
    if (list) list.push(i / 3);
    else groups.set(root, [i / 3]);
  }
  return [...groups.values()];
}

function signedVolume(mesh: Mesh, faces: number[]) {
  const p = mesh.positions;
  const ix = mesh.indices;
  let cx = 0, cy = 0, cz = 0, n = 0;
  const seen = new Set<number>();
  for (const face of faces) for (let k = 0; k < 3; k += 1) {
    const v = ix[face * 3 + k];
    if (seen.has(v)) continue;
    seen.add(v);
    cx += p[v * 3]; cy += p[v * 3 + 1]; cz += p[v * 3 + 2];
    n += 1;
  }
  cx /= n; cy /= n; cz /= n;
  let v = 0;
  for (const face of faces) {
    const a = ix[face * 3] * 3, b = ix[face * 3 + 1] * 3, c = ix[face * 3 + 2] * 3;
    const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz;
    const bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz;
    const cx2 = p[c] - cx, cy2 = p[c + 1] - cy, cz2 = p[c + 2] - cz;
    v += ax * (by * cz2 - bz * cy2) - ay * (bx * cz2 - bz * cx2) + az * (bx * cy2 - by * cx2);
  }
  return v / 6;
}

const mesh = readObj(join(dir, sourceName));
const flip = new Set<number>();
for (const faces of componentsOf(mesh)) {
  const volume = signedVolume(mesh, faces);
  if (volume < 0) for (const face of faces) flip.add(face);
}
console.log(`flipping ${flip.size} faces`);
const lines = readFileSync(join(dir, sourceName), "utf8").split("\n");
let face = 0;
let changed = 0;
const out = lines.map((line) => {
  if (!line.startsWith("f ")) return line;
  const current = face;
  face += 1;
  if (!flip.has(current)) return line;
  const parts = line.trim().split(/\s+/);
  changed += 1;
  return `f ${parts[2]} ${parts[1]} ${parts[3]}`;
});
if (changed !== flip.size) throw new Error(`flipped ${changed} face lines, expected ${flip.size}`);
writeFileSync(join(dir, targetName), out.join("\n"));
const again = readObj(join(dir, targetName));
for (const faces of componentsOf(again)) {
  const volume = signedVolume(again, faces);
  if (volume < 0) throw new Error(`still inverted, volume ${volume}`);
}
console.log(`wrote ${targetName}; every component volume is positive`);
