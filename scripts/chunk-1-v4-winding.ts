/**
 * Read-only winding census for chunk-1-v4 cluster and smooth meshes.
 * Writes data/interpretation/lab/chunk-1-v4/winding-report.json only.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPosedCluster, type Mesh } from "../lib/interpretation/lab/walls-test-2/load-clusters";
import { readObj } from "../lib/interpretation/lab/walls-test-3/smooth";

const ids = [
  "occ-z15--3", "occ-z15--1h", "occ-z15--5", "occ-z15--1",
  "occ-z16--1r", "occ-z16--1q", "occ-z16--1u", "occ-z16--21", "occ-z16--22", "occ-z16--23",
  "occ-z17--2b", "occ-z17--27", "occ-z17--26", "occ-z17--2g", "occ-z17--2f", "occ-z17--2i", "occ-z17--2h",
  "occ-z17--29", "occ-z17--2e", "occ-z17--2c",
];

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
    if (list) list.push(i);
    else groups.set(root, [i]);
  }
  return [...groups.values()].map((faces) => {
    const used = new Map<number, number>();
    const indices: number[] = [];
    const positions: number[] = [];
    for (const face of faces) {
      for (let k = 0; k < 3; k += 1) {
        const v = ix[face + k];
        let n = used.get(v);
        if (n === undefined) {
          n = used.size;
          used.set(v, n);
          positions.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
        }
        indices.push(n);
      }
    }
    return { faces, mesh: { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) } as Mesh };
  });
}

function signedAboutCenter(mesh: Mesh) {
  const p = mesh.positions;
  let cx = 0, cy = 0, cz = 0;
  const n = p.length / 3;
  for (let i = 0; i < p.length; i += 3) { cx += p[i]; cy += p[i + 1]; cz += p[i + 2]; }
  cx /= n; cy /= n; cz /= n;
  const ix = mesh.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz;
    const bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz;
    const cx2 = p[c] - cx, cy2 = p[c + 1] - cy, cz2 = p[c + 2] - cz;
    v += ax * (by * cz2 - bz * cy2) - ay * (bx * cz2 - bz * cx2) + az * (bx * cy2 - by * cx2);
  }
  return { volume: v / 6, east: cx, up: cy, north: cz };
}

function rayInside(mesh: Mesh, x: number, y: number, z: number) {
  const p = mesh.positions;
  const ix = mesh.indices;
  let hits = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ay = p[a + 1], by = p[b + 1], cy = p[c + 1];
    if ((ay > y) === (by > y) && (by > y) === (cy > y)) continue;
    const az = p[a + 2], bz = p[b + 2], cz = p[c + 2];
    const d = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    if (Math.abs(d) < 1e-8) continue;
    const t = ((y - ay) * (cz - az) - (z - az) * (cy - ay)) / d;
    if (t < 0 || t > 1) continue;
    const u = ((by - ay) * (z - az) - (bz - az) * (y - ay)) / d;
    if (u < 0 || t + u > 1) continue;
    const hx = p[a] + (p[b] - p[a]) * t + (p[c] - p[a]) * u;
    if (hx > x) hits += 1;
  }
  return hits % 2 === 1;
}

function rayTest(mesh: Mesh) {
  const p = mesh.positions;
  const ix = mesh.indices;
  const areas: { i: number; area: number }[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const area = Math.hypot(nx, ny, nz);
    if (area > 1e-6) areas.push({ i, area });
  }
  areas.sort((a, b) => b.area - a.area);
  const step = Math.max(1, Math.floor(areas.length / 16));
  let outward = 0, inward = 0;
  for (let s = 0; s < areas.length && outward + inward < 16; s += step) {
    const i = areas[s].i;
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2];
    let nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    nx /= len; ny /= len; nz /= len;
    const px = (p[a] + p[b] + p[c]) / 3 + nx * 0.3;
    const py = (p[a + 1] + p[b + 1] + p[c + 1]) / 3 + ny * 0.3;
    const pz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3 + nz * 0.3;
    if (rayInside(mesh, px, py, pz)) inward += 1;
    else outward += 1;
  }
  return { samples: outward + inward, outward, inward, normalsOutward: outward >= inward };
}

const dir = join(process.cwd(), "data", "interpretation", "lab", "chunk-1-v4");
const posed = ids.map((id) => {
  const c = signedAboutCenter(loadPosedCluster(id));
  return { id, east: c.east, north: c.north };
});

function nearest(east: number, north: number) {
  let best = posed[0], dist = Infinity;
  for (const item of posed) {
    const d = Math.hypot(item.east - east, item.north - north);
    if (d < dist) { dist = d; best = item; }
  }
  return { id: best.id, matchFt: Math.round(dist * 10) / 10 };
}

function census(file: string) {
  const mesh = readObj(join(dir, file));
  const parts = componentsOf(mesh);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const rows = parts.map((part, index) => {
    const signed = signedAboutCenter(part.mesh);
    const ray = rayTest(part.mesh);
    minX = Math.min(minX, signed.east); maxX = Math.max(maxX, signed.east);
    minZ = Math.min(minZ, signed.north); maxZ = Math.max(maxZ, signed.north);
    const match = nearest(signed.east, signed.north);
    return {
      index,
      ...match,
      triangles: part.mesh.indices.length / 3,
      signedVolume: Math.round(signed.volume * 10) / 10,
      outwardByVolume: signed.volume > 0,
      east: Math.round(signed.east * 10) / 10,
      north: Math.round(signed.north * 10) / 10,
      up: Math.round(signed.up * 10) / 10,
      ...ray,
      inverted: signed.volume < 0 || !ray.normalsOutward,
    };
  });
  for (const row of rows) {
    const ex = maxX === minX ? 0.5 : (row.east - minX) / (maxX - minX);
    const nz = maxZ === minZ ? 0.5 : (row.north - minZ) / (maxZ - minZ);
    row.screen = ex > 0.62 ? "lower" : ex < 0.38 ? "upper" : "middle";
    row.screen += nz > 0.62 ? "-right" : nz < 0.38 ? "-left" : "-center";
  }
  return { file, components: rows.length, inverted: rows.filter((row) => row.inverted), rows };
}

const files = [
  "stage-2-clusters.obj",
  "stage-3-smooth.obj",
  "occ-z17--29-smooth.obj",
  "occ-z17--2e-smooth.obj",
  "occ-z17--2c-smooth.obj",
  "reused-smooth/occ-z15--3.obj",
  "reused-smooth/occ-z15--1h.obj",
  "reused-smooth/occ-z15--5.obj",
  "reused-smooth/occ-z15--1.obj",
  "reused-smooth/occ-z16--1r.obj",
  "reused-smooth/occ-z16--1q.obj",
  "reused-smooth/occ-z16--1u+occ-z16--21.obj",
  "reused-smooth/occ-z16--22+occ-z16--23.obj",
  "reused-smooth/occ-z17--2b.obj",
  "reused-smooth/occ-z17--27.obj",
  "reused-smooth/occ-z17--26.obj",
  "reused-smooth/occ-z17--2g.obj",
  "reused-smooth/occ-z17--2f.obj",
  "reused-smooth/occ-z17--2i.obj",
  "reused-smooth/occ-z17--2h.obj",
  "reused-smooth/component-13.obj",
  "reused-smooth/component-14.obj",
];

const report = files.map((file) => {
  console.log(file);
  const result = census(file);
  console.log(`  components ${result.components} inverted ${result.inverted.length}`);
  for (const row of result.inverted) console.log(`  inverted ${row.index} ${row.id} ${row.screen} vol ${row.signedVolume} ray ${row.inward}/${row.samples}`);
  return result;
});
writeFileSync(join(dir, "winding-report.json"), JSON.stringify(report, null, 2));
console.log("wrote winding-report.json");
