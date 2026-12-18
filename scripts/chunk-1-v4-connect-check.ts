/**
 * Diagnose stage-3b-connect.obj: weld, components, and a plan footprint.
 * Does not edit chunks.json or the mesh.
 */
import { crc32, deflateSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { meshVolume, readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const ids = [
  "occ-z15--1h", "occ-z15--1", "occ-z15--3", "occ-z15--5",
  "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23", "occ-z16--1q", "occ-z16--1r",
  "occ-z17--2b", "occ-z17--29", "occ-z17--26", "occ-z17--27", "occ-z17--2g", "occ-z17--2f",
  "occ-z17--2e", "occ-z17--2c", "occ-z17--2i", "occ-z17--2h",
];

function weld(mesh: Mesh, tol: number): Mesh {
  const p = mesh.positions;
  const map = new Map<string, number>();
  const remap = new Int32Array(p.length / 3);
  const positions: number[] = [];
  const q = (value: number) => Math.round(value / tol);
  for (let i = 0; i < p.length; i += 3) {
    const key = `${q(p[i])},${q(p[i + 1])},${q(p[i + 2])}`;
    let id = map.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      map.set(key, id);
      positions.push(p[i], p[i + 1], p[i + 2]);
    }
    remap[i / 3] = id;
  }
  const indices: number[] = [];
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = remap[ix[i]], b = remap[ix[i + 1]], c = remap[ix[i + 2]];
    if (a !== b && b !== c && c !== a) indices.push(a, b, c);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function componentsOf(mesh: Mesh): Mesh[] {
  const count = mesh.positions.length / 3;
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    let x = a;
    while (parent[x] !== r) { const n = parent[x]; parent[x] = r; x = n; }
    return r;
  };
  const ix = mesh.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const ra = find(ix[i]), rb = find(ix[i + 1]), rc = find(ix[i + 2]);
    if (ra !== rb) parent[rb] = ra;
    if (ra !== rc) parent[rc] = ra;
  }
  const groups = new Map<number, number[]>();
  const order: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const root = find(ix[i]);
    let list = groups.get(root);
    if (!list) { list = []; groups.set(root, list); order.push(root); }
    list.push(ix[i], ix[i + 1], ix[i + 2]);
  }
  return order.map((root) => {
    const faces = groups.get(root)!;
    const map = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    for (const vertex of faces) {
      let next = map.get(vertex);
      if (next === undefined) {
        next = positions.length / 3;
        map.set(vertex, next);
        positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
      }
      indices.push(next);
    }
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  });
}

function bounds(mesh: Mesh) {
  const p = mesh.positions;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function center(mesh: Mesh) {
  let x = 0, y = 0, z = 0, n = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) { x += p[i]; y += p[i + 1]; z += p[i + 2]; n += 1; }
  return { x: x / n, y: y / n, z: z / n };
}

function sliceSegments(mesh: Mesh, yPlane: number) {
  const p = mesh.positions, ix = mesh.indices;
  const segs: { x0: number; z0: number; x1: number; z1: number }[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const verts = [ix[t], ix[t + 1], ix[t + 2]];
    const hit: { x: number; z: number }[] = [];
    for (let e = 0; e < 3; e += 1) {
      const a = verts[e] * 3, b = verts[(e + 1) % 3] * 3;
      const ya = p[a + 1], yb = p[b + 1];
      if ((ya - yPlane) * (yb - yPlane) > 0) continue;
      if (ya === yb) continue;
      const u = (yPlane - ya) / (yb - ya);
      if (u < -1e-6 || u > 1 + 1e-6) continue;
      hit.push({ x: p[a] + (p[b] - p[a]) * u, z: p[a + 2] + (p[b + 2] - p[a + 2]) * u });
    }
    if (hit.length < 2) continue;
    if (Math.hypot(hit[0].x - hit[1].x, hit[0].z - hit[1].z) > 30) continue;
    segs.push({ x0: hit[0].x, z0: hit[0].z, x1: hit[1].x, z1: hit[1].z });
  }
  return segs;
}

function writePng(path: string, width: number, height: number, rgb: Uint8Array) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(body.length - 4, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, 4 + body.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, row + 1);
  }
  writeFileSync(path, Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

async function main() {
  const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
  const catalogue = JSON.parse(readFileSync(join(dir, "..", "chunks.json"), "utf8"));
  const chunk = catalogue.chunks.find((item: { id: string }) => item.id === "chunk-1");
  const stage = chunk.stages.find((item: { id: string }) => item.id === "connect");
  console.log(`chunks.json connect mesh: ${stage.mesh}`);
  try {
    const response = await fetch("http://localhost:43141/api/interpretation/lab");
    const body = await response.json() as { chunks: { id: string; stages: { id: string; mesh: string | null }[] }[] };
    const api = body.chunks.find((item) => item.id === "chunk-1")?.stages.find((item) => item.id === "connect");
    console.log(`lab API connect mesh: ${api?.mesh ?? "missing"} status ${response.status}`);
  } catch (error) {
    console.log(`lab API: ${error instanceof Error ? error.message : error}`);
  }

  const connect = readObj(join(dir, "stage-3b-connect-c2.obj"));
  const before = componentsOf(connect).length;
  const welded = weld(connect, 1e-4);
  const parts = componentsOf(welded).sort((a, b) => meshVolume(b) - meshVolume(a));
  console.log(`components before weld ${before} after 1e-4 ${parts.length} faces ${welded.indices.length / 3}`);

  const c5 = readObj(join(dir, "stage-3-smooth-c5.obj"));
  const c5parts = componentsOf(c5);
  const { loadPosedCluster } = await import("../lib/interpretation/lab/walls-test-2/load-clusters");
  const posed = ids.map((id) => ({ id, c: center(loadPosedCluster(id)) }));
  const labels = c5parts.map((part) => {
    const c = center(part);
    let best = posed[0], dist = Infinity;
    for (const item of posed) {
      const d = Math.hypot(item.c.x - c.x, item.c.y - c.y, item.c.z - c.z);
      if (d < dist) { dist = d; best = item; }
    }
    return { id: best.id, c };
  });

  const boxes = parts.map((part) => bounds(part));
  const owner = new Map<string, number>();
  for (const item of labels) {
    let best = -1, bestVol = Infinity;
    boxes.forEach((box, index) => {
      if (item.c.x < box.minX - 2 || item.c.x > box.maxX + 2 || item.c.y < box.minY - 2 || item.c.y > box.maxY + 2 || item.c.z < box.minZ - 2 || item.c.z > box.maxZ + 2) return;
      const vol = meshVolume(parts[index]);
      if (vol < bestVol) { bestVol = vol; best = index; }
    });
    if (best >= 0) owner.set(item.id, best);
  }
  parts.forEach((part, index) => {
    const box = boxes[index];
    const owned = labels.filter((item) => owner.get(item.id) === index);
    const thin = Math.min(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ);
    console.log(`#${index} vol ${Math.round(meshVolume(part))} thin ${thin.toFixed(2)} box [${box.minX.toFixed(1)} ${box.minY.toFixed(1)} ${box.minZ.toFixed(1)}] [${box.maxX.toFixed(1)} ${box.maxY.toFixed(1)} ${box.maxZ.toFixed(1)}] clusters ${owned.map((item) => item.id.split("--")[1]).join(" ") || "none"}`);
  });

  const yPlane = 4.01;
  const box = bounds(c5);
  const width = 1600;
  const spanX = box.maxX - box.minX || 1;
  const spanZ = box.maxZ - box.minZ || 1;
  const height = Math.max(2, Math.round(width * spanZ / spanX));
  const rgb = new Uint8Array(width * height * 3);
  const paint = (segments: { x0: number; z0: number; x1: number; z1: number }[], fill: boolean, color: [number, number, number]) => {
    const rows: number[][] = Array.from({ length: height }, () => []);
    const px = (x: number) => Math.round((x - box.minX) / spanX * (width - 1));
    const pz = (z: number) => Math.round((z - box.minZ) / spanZ * (height - 1));
    for (const seg of segments) {
      const z0 = pz(seg.z0), z1 = pz(seg.z1);
      const steps = Math.max(1, Math.abs(z1 - z0));
      for (let s = 0; s <= steps; s += 1) {
        const u = s / steps;
        const row = Math.max(0, Math.min(height - 1, Math.round(z0 + (z1 - z0) * u)));
        const x = seg.x0 + (seg.x1 - seg.x0) * u;
        rows[row].push(px(x));
      }
    }
    for (let row = 0; row < height; row += 1) {
      const hits = rows[row].sort((a, b) => a - b);
      const uniq: number[] = [];
      for (const hit of hits) if (!uniq.length || hit - uniq[uniq.length - 1] > 1) uniq.push(hit);
      if (!fill) {
        for (const x of uniq) {
          if (x < 0 || x >= width) continue;
          const i = (row * width + x) * 3;
          rgb[i] = color[0]; rgb[i + 1] = color[1]; rgb[i + 2] = color[2];
        }
        continue;
      }
      for (let h = 0; h + 1 < uniq.length; h += 2) {
        const x0 = Math.max(0, uniq[h]), x1 = Math.min(width - 1, uniq[h + 1]);
        for (let x = x0; x <= x1; x += 1) {
          const i = (row * width + x) * 3;
          rgb[i] = color[0]; rgb[i + 1] = color[1]; rgb[i + 2] = color[2];
        }
      }
    }
  };
  console.log("slicing C5");
  paint(sliceSegments(c5, yPlane), false, [140, 140, 140]);
  console.log("slicing Connect");
  paint(sliceSegments(welded, yPlane), true, [255, 255, 255]);
  const png = join(dir, "connect-plan-check.png");
  writePng(png, width, height, rgb);
  console.log(`wrote ${png} ${width}x${height}`);
}

void main();
