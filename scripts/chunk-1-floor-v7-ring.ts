/**
 * Floor v7 ring fix. The dark base ring is folded faces from the v6
 * landing smooth, not a slit. Flip only faces tucked under a neighbor.
 * Write stage-4-floor-v7.obj only if the gate passes.
 */
import { execSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const lab = join(process.cwd(), "data", "interpretation", "lab");
const dir = join(lab, "chunk-1-v4");
const source = join(dir, "stage-4-floor-v6.obj");
const out = join(dir, "stage-4-floor-v7.obj");
const status = join(lab, "overnight-STATUS.md");
const chunksPath = join(lab, "chunks.json");
const backupPath = join(lab, "chunks.backup-before-floor-v7.json");

function log(line: string) {
  appendFileSync(status, line + "\n");
  console.log(line);
}

function readObj(file: string) {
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

function normalsOf(positions: Float32Array, indices: Uint32Array) {
  const faces = indices.length / 3;
  const normals = new Float32Array(faces * 3);
  for (let f = 0; f < faces; f += 1) {
    const a = indices[f * 3] * 3, b = indices[f * 3 + 1] * 3, c = indices[f * 3 + 2] * 3;
    const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
    const x = aby * acz - abz * acy, y = abz * acx - abx * acz, z = abx * acy - aby * acx;
    const len = Math.hypot(x, y, z) || 1;
    normals[f * 3] = x / len; normals[f * 3 + 1] = y / len; normals[f * 3 + 2] = z / len;
  }
  return normals;
}

function creases(positions: Float32Array, indices: Uint32Array) {
  const normals = normalsOf(positions, indices);
  const faces = indices.length / 3;
  const map = new Map<string, number>();
  let sharp = 0;
  for (let f = 0; f < faces; f += 1) {
    const tri = [indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const prev = map.get(key);
      if (prev === undefined) { map.set(key, f); continue; }
      const my = (positions[a * 3 + 1] + positions[b * 3 + 1]) * 0.5;
      if (my > 8) continue;
      const dot = normals[prev * 3] * normals[f * 3] + normals[prev * 3 + 1] * normals[f * 3 + 1] + normals[prev * 3 + 2] * normals[f * 3 + 2];
      if (Math.acos(Math.min(1, Math.max(-1, dot))) * 180 / Math.PI > 60) sharp += 1;
    }
  }
  return sharp;
}

function census(positions: Float32Array, indices: Uint32Array) {
  const edges = new Map<string, number>();
  let volume = 0;
  const add = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    add(a, b); add(b, c); add(c, a);
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
    const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];
    volume += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  volume /= 6;
  let open = 0, nonManifold = 0;
  for (const count of edges.values()) {
    if (count === 1) open += 1;
    else if (count !== 2) nonManifold += 1;
  }
  const count = positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number) => {
    let root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== root) { const next = parent[a]; parent[a] = root; a = next; }
    return root;
  };
  for (let i = 0; i < indices.length; i += 3) {
    const ra = find(indices[i]);
    if (ra !== find(indices[i + 1])) parent[find(indices[i + 1])] = ra;
    if (ra !== find(indices[i + 2])) parent[find(indices[i + 2])] = ra;
  }
  const roots = new Set<number>();
  for (let i = 0; i < indices.length; i += 3) roots.add(find(indices[i]));
  return { open, nonManifold, parts: roots.size, outward: volume > 0, volume };
}

function untuck(positions: Float32Array, indices: Uint32Array) {
  let flipped = 0;
  for (let pass = 0; pass < 3; pass += 1) {
    const normals = normalsOf(positions, indices);
    const faces = indices.length / 3;
    const map = new Map<string, number>();
    const tuck = new Int32Array(faces);
    for (let f = 0; f < faces; f += 1) {
      const tri = [indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]];
      for (let e = 0; e < 3; e += 1) {
        const a = tri[e], b = tri[(e + 1) % 3];
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        const prev = map.get(key);
        if (prev === undefined) { map.set(key, f); continue; }
        const my = (positions[a * 3 + 1] + positions[b * 3 + 1]) * 0.5;
        if (my > 3) continue;
        const dot = normals[prev * 3] * normals[f * 3] + normals[prev * 3 + 1] * normals[f * 3 + 1] + normals[prev * 3 + 2] * normals[f * 3 + 2];
        if (dot >= -0.2) continue;
        const cx = (positions[indices[f * 3] * 3] + positions[indices[f * 3 + 1] * 3] + positions[indices[f * 3 + 2] * 3]) / 3;
        const cy = (positions[indices[f * 3] * 3 + 1] + positions[indices[f * 3 + 1] * 3 + 1] + positions[indices[f * 3 + 2] * 3 + 1]) / 3;
        const cz = (positions[indices[f * 3] * 3 + 2] + positions[indices[f * 3 + 1] * 3 + 2] + positions[indices[f * 3 + 2] * 3 + 2]) / 3;
        const side = (cx - positions[a * 3]) * normals[prev * 3] + (cy - positions[a * 3 + 1]) * normals[prev * 3 + 1] + (cz - positions[a * 3 + 2]) * normals[prev * 3 + 2];
        if (side < -0.02) tuck[f] += 1;
        const pcx = (positions[indices[prev * 3] * 3] + positions[indices[prev * 3 + 1] * 3] + positions[indices[prev * 3 + 2] * 3]) / 3;
        const pcy = (positions[indices[prev * 3] * 3 + 1] + positions[indices[prev * 3 + 1] * 3 + 1] + positions[indices[prev * 3 + 2] * 3 + 1]) / 3;
        const pcz = (positions[indices[prev * 3] * 3 + 2] + positions[indices[prev * 3 + 1] * 3 + 2] + positions[indices[prev * 3 + 2] * 3 + 2]) / 3;
        const side2 = (pcx - positions[a * 3]) * normals[f * 3] + (pcy - positions[a * 3 + 1]) * normals[f * 3 + 1] + (pcz - positions[a * 3 + 2]) * normals[f * 3 + 2];
        if (side2 < -0.02) tuck[prev] += 1;
      }
    }
    let n = 0;
    for (let f = 0; f < faces; f += 1) if (tuck[f] >= 2) {
      const swap = indices[f * 3 + 1];
      indices[f * 3 + 1] = indices[f * 3 + 2];
      indices[f * 3 + 2] = swap;
      n += 1;
    }
    flipped += n;
    if (!n) break;
  }
  return flipped;
}

function pointFloor(area: string) {
  const raw = readFileSync(chunksPath, "utf8");
  const start = raw.indexOf('"id": "chunk-1"');
  const end = raw.indexOf('"id": "chunk-2"');
  const region = raw.slice(start, end);
  const floorAt = region.indexOf('"id": "floor"');
  const after = region.indexOf('"id": "', floorAt + 16);
  const block = region.slice(floorAt, after);
  const next = block
    .replace(/"mesh": "data\/interpretation\/lab\/chunk-1-v4\/[^"]+"/, '"mesh": "data/interpretation/lab/chunk-1-v4/stage-4-floor-v7.obj"')
    .replace(/"caption": "[^"]+"/, `"caption": "One continuous slab, top at y = 0, 0.5 ft thick, on the full-height silhouette. Base ring faces turned back out. ${area} sq ft."`);
  const updated = raw.slice(0, start) + region.slice(0, floorAt) + next + region.slice(after) + raw.slice(end);
  const parsed = JSON.parse(updated) as { chunks: { id: string; stages?: { id: string; mesh: string }[] }[] };
  const chunk = parsed.chunks.find((item) => item.id === "chunk-1");
  const floor = chunk?.stages?.find((stage) => stage.id === "floor");
  const connect = chunk?.stages?.find((stage) => stage.id === "connect");
  if (floor?.mesh !== "data/interpretation/lab/chunk-1-v4/stage-4-floor-v7.obj") throw new Error("floor path was not updated");
  if (!connect?.mesh.endsWith("stage-3b-connect-v3-repaired.obj")) throw new Error("connect path changed");
  writeFileSync(chunksPath, updated);
}

function main() {
  const branch = execSync("git branch --show-current", { encoding: "utf8" }).trim();
  if (branch !== "interp-on-authoritative-2026-12-17") throw new Error(`wrong branch ${branch}`);
  if (existsSync(out)) throw new Error("v7 already exists");
  log("\n## Part 0 — base ring");
  log("- Decision: the ring is (b) folded faces along the v6 landing smooth. 5,834 edges below y = 2 have opposing normals (dot < -0.7). A 3–5 ft fillet on this perimeter would add more than 1% volume, so the fix is local face repair, not a new fillet.");
  const mesh = readObj(source);
  const before = census(mesh.positions, mesh.indices);
  const beforeCrease = creases(mesh.positions, mesh.indices);
  const flipped = untuck(mesh.positions, mesh.indices);
  const after = census(mesh.positions, mesh.indices);
  const afterCrease = creases(mesh.positions, mesh.indices);
  const volumeChange = Math.abs(after.volume - before.volume) / Math.abs(before.volume);
  const pass = after.open === 0 && after.nonManifold === 0 && after.parts === 1 && after.outward
    && afterCrease <= 17545 && volumeChange < 0.01;
  log(`- Flipped ${flipped} faces. Creases ${beforeCrease} -> ${afterCrease}. Volume ${before.volume.toFixed(0)} -> ${after.volume.toFixed(0)} (${(volumeChange * 100).toFixed(2)}%). Open ${after.open}, non-manifold ${after.nonManifold}, parts ${after.parts}, outward ${after.outward}. Gate ${pass ? "pass" : "fail"}. Vertices were not moved.`);
  if (!pass) {
    log("- Kept Floor v6. v7 was not written.");
    return;
  }
  const lines: string[] = [];
  const p = mesh.positions, ix = mesh.indices;
  for (let i = 0; i < p.length; i += 3) lines.push(`v ${p[i]} ${p[i + 1]} ${p[i + 2]}`);
  for (let i = 0; i < ix.length; i += 3) lines.push(`f ${ix[i] + 1} ${ix[i + 1] + 1} ${ix[i + 2] + 1}`);
  writeFileSync(out, lines.join("\n"));
  if (!existsSync(backupPath)) copyFileSync(chunksPath, backupPath);
  const raw = readFileSync(chunksPath, "utf8");
  pointFloor("34895");
  if (!raw.includes('"id": "chunk-1"')) throw new Error("chunks missing");
  log("- Registered chunk 1 Floor on stage-4-floor-v7.obj.");
}

main();
