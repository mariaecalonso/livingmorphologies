/**
 * Preview of the current enclosure with openings smaller than about 1.5 mm closed.
 * Does not replace the fabrication STLs.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { buildPorousEnvelope } from "@/lib/enclosure/primary-enclosure";
import { prepareDisplayedEnclosureQuick, polishDisplayedEnclosure, writeShellNormals } from "@/lib/enclosure/display-shell";
import { NETWORK_THICKNESS_FT, seatNetworkMembraneThickness, solidifyDualMembrane } from "@/lib/enclosure/solidify-membrane";
import { loadTestSubstrate } from "@/lib/enclosure/test-substrate";

const OUT = path.join(process.cwd(), "exports", "envelope-site-massing", "printed-openings-preview.png");
const VOXEL = 1.5;
const CLOSE_FT = 1.5;
const log = (message: string) => console.log(`[print-preview] ${message}`);

type Grid = { nx: number; ny: number; nz: number; originX: number; originY: number; originZ: number; cells: Float32Array };
const at = (grid: Grid, x: number, y: number, z: number) => x + grid.nx * (y + grid.ny * z);

function chamfer(source: Float32Array, grid: Grid) {
  const { nx, ny, nz } = grid;
  const dist = new Float32Array(source.length);
  dist.fill(1e6);
  for (let i = 0; i < source.length; i += 1) if (source[i] > 0.5) dist[i] = 0;
  const relax = (x: number, y: number, z: number, dir: 1 | -1) => {
    const i = at(grid, x, y, z);
    let best = dist[i];
    const consider = (dx: number, dy: number, dz: number, weight: number) => {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) return;
      const next = dist[at(grid, xx, yy, zz)] + weight;
      if (next < best) best = next;
    };
    consider(dir, 0, 0, 1);
    consider(0, dir, 0, 1);
    consider(0, 0, dir, 1);
    consider(dir, dir, 0, 1.42);
    consider(dir, 0, dir, 1.42);
    consider(0, dir, dir, 1.42);
    dist[i] = best;
  };
  for (let z = 0; z < nz; z += 1) for (let y = 0; y < ny; y += 1) for (let x = 0; x < nx; x += 1) relax(x, y, z, -1);
  for (let z = nz - 1; z >= 0; z -= 1) for (let y = ny - 1; y >= 0; y -= 1) for (let x = nx - 1; x >= 0; x -= 1) relax(x, y, z, 1);
  return dist;
}

async function main() {
  const substrate = loadTestSubstrate(log);
  const envelope = buildPorousEnvelope(substrate.surface, substrate.openness, substrate.span, substrate.seeds.map((seed) => seed.point));
  if (!envelope) throw new Error("The primary enclosure did not build.");
  const quick = prepareDisplayedEnclosureQuick(envelope);
  const thick = solidifyDualMembrane({ ...envelope, positions: quick.positions, normals: quick.normals });
  log("polishing");
  polishDisplayedEnclosure(thick.positions, thick.indices, thick.span, thick.normals);
  seatNetworkMembraneThickness(thick.positions, thick.normals, thick.span, thick.basis, NETWORK_THICKNESS_FT, thick.rim);
  writeShellNormals(thick.positions, thick.indices, thick.normals);
  const { positions, indices } = thick;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  const pad = 6;
  const originX = Math.floor((minX - pad) / VOXEL) * VOXEL;
  const originY = Math.floor((minY - pad) / VOXEL) * VOXEL;
  const originZ = Math.floor((minZ - pad) / VOXEL) * VOXEL;
  const nx = Math.ceil((maxX + pad - originX) / VOXEL) + 1;
  const ny = Math.ceil((maxY + pad - originY) / VOXEL) + 1;
  const nz = Math.ceil((maxZ + pad - originZ) / VOXEL) + 1;
  const grid: Grid = { nx, ny, nz, originX, originY, originZ, cells: new Float32Array(nx * ny * nz) };
  log(`grid ${nx}×${ny}×${nz}`);
  const mark = (x: number, y: number, z: number) => {
    const ix = Math.round((x - originX) / VOXEL);
    const iy = Math.round((y - originY) / VOXEL);
    const iz = Math.round((z - originZ) / VOXEL);
    if (ix < 1 || iy < 1 || iz < 1 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return;
    grid.cells[at(grid, ix, iy, iz)] = 1;
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const ux = positions[b] - ax, uy = positions[b + 1] - ay, uz = positions[b + 2] - az;
    const vx = positions[c] - ax, vy = positions[c + 1] - ay, vz = positions[c + 2] - az;
    const steps = Math.max(1, Math.ceil(Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz)) / (VOXEL * 0.75)));
    for (let i = 0; i <= steps; i += 1) for (let j = 0; j <= steps - i; j += 1) {
      const u = i / steps, v = j / steps;
      mark(ax + ux * u + vx * v, ay + uy * u + vy * v, az + uz * u + vz * v);
    }
  }
  const radius = Math.max(1, Math.round(CLOSE_FT / VOXEL));
  const dilatedDist = chamfer(grid.cells, grid);
  const dilated = new Float32Array(grid.cells.length);
  for (let i = 0; i < dilated.length; i += 1) if (dilatedDist[i] <= radius) dilated[i] = 1;
  const empty = new Float32Array(dilated.length);
  for (let i = 0; i < dilated.length; i += 1) empty[i] = dilated[i] ? 0 : 1;
  const fromEmpty = chamfer(empty, grid);
  for (let i = 0; i < grid.cells.length; i += 1) grid.cells[i] = dilated[i] && fromEmpty[i] > radius ? 1 : 0;
  log("level set");
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const sample = (x: number, y: number, z: number) => {
    const fx = (x - originX) / VOXEL, fy = (y - originY) / VOXEL, fz = (z - originZ) / VOXEL;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) return 0;
    const dx = fx - ix, dy = fy - iy, dz = fz - iz;
    let acc = 0;
    for (let oz = 0; oz <= 1; oz += 1) for (let oy = 0; oy <= 1; oy += 1) for (let ox = 0; ox <= 1; ox += 1) {
      const w = (ox ? dx : 1 - dx) * (oy ? dy : 1 - dy) * (oz ? dz : 1 - dz);
      acc += w * grid.cells[at(grid, ix + ox, iy + oy, iz + oz)];
    }
    return acc;
  };
  const solid = wasm.Manifold.levelSet(
    (point: [number, number, number]) => sample(point[0], point[1], point[2]) - 0.5,
    { min: [originX, originY, originZ], max: [originX + (nx - 1) * VOXEL, originY + (ny - 1) * VOXEL, originZ + (nz - 1) * VOXEL] },
    2.2,
    0,
    0.4,
  );
  if (solid.status() !== "NoError") throw new Error(solid.status());
  const raw = solid.getMesh();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const mesh = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    mesh[i * 3] = raw.vertProperties[i * stride];
    mesh[i * 3 + 1] = raw.vertProperties[i * stride + 1];
    mesh[i * 3 + 2] = raw.vertProperties[i * stride + 2];
  }
  log(`triangles ${raw.triVerts.length / 3}`);
  const width = 1600, height = 900;
  const project = (x: number, y: number, z: number) => [z + x * 0.55, y * 1.7 + x * 0.12, y + z * 0.05];
  let pminX = Infinity, pmaxX = -Infinity, pminY = Infinity, pmaxY = -Infinity;
  for (let i = 0; i < mesh.length; i += 12) {
    const [sx, sy] = project(mesh[i], mesh[i + 1], mesh[i + 2]);
    if (sx < pminX) pminX = sx; if (sx > pmaxX) pmaxX = sx;
    if (sy < pminY) pminY = sy; if (sy > pmaxY) pmaxY = sy;
  }
  const scale = Math.min((width - 80) / (pmaxX - pminX), (height - 80) / (pmaxY - pminY));
  const cx = (pminX + pmaxX) / 2, cy = (pminY + pmaxY) / 2;
  const px = (v: number) => Math.round(width / 2 + (v - cx) * scale);
  const py = (v: number) => Math.round(height / 2 - (v - cy) * scale);
  const pixels = Buffer.alloc(width * height * 4);
  const depth = new Float32Array(width * height).fill(-1e9);
  const tris = raw.triVerts;
  for (let t = 0; t < tris.length; t += 3) {
    const ids = [tris[t], tris[t + 1], tris[t + 2]];
    const q = ids.map((id) => {
      const [sx, sy, sd] = project(mesh[id * 3], mesh[id * 3 + 1], mesh[id * 3 + 2]);
      return [px(sx), py(sy), sd];
    });
    const area = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1]);
    if (Math.abs(area) < 0.4) continue;
    const ax = mesh[ids[0] * 3], ay = mesh[ids[0] * 3 + 1], az = mesh[ids[0] * 3 + 2];
    const ux = mesh[ids[1] * 3] - ax, uy = mesh[ids[1] * 3 + 1] - ay, uz = mesh[ids[1] * 3 + 2] - az;
    const vx = mesh[ids[2] * 3] - ax, vy = mesh[ids[2] * 3 + 1] - ay, vz = mesh[ids[2] * 3 + 2] - az;
    const nxv = uy * vz - uz * vy, nyv = uz * vx - ux * vz, nzv = ux * vy - uy * vx;
    const len = Math.hypot(nxv, nyv, nzv) || 1;
    const shade = Math.max(150, Math.min(255, 175 + (nyv / len) * 70 + (nxv / len) * 25));
    const minx = Math.max(0, Math.min(q[0][0], q[1][0], q[2][0]));
    const maxx = Math.min(width - 1, Math.max(q[0][0], q[1][0], q[2][0]));
    const miny = Math.max(0, Math.min(q[0][1], q[1][1], q[2][1]));
    const maxy = Math.min(height - 1, Math.max(q[0][1], q[1][1], q[2][1]));
    for (let y = miny; y <= maxy; y += 1) for (let x = minx; x <= maxx; x += 1) {
      const w0 = ((q[1][0] - x) * (q[2][1] - y) - (q[2][0] - x) * (q[1][1] - y)) / area;
      const w1 = ((q[2][0] - x) * (q[0][1] - y) - (q[0][0] - x) * (q[2][1] - y)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const z = w0 * q[0][2] + w1 * q[1][2] + w2 * q[2][2];
      const slot = x + width * y;
      if (z < depth[slot]) continue;
      depth[slot] = z;
      const o = slot * 4;
      pixels[o] = shade; pixels[o + 1] = shade; pixels[o + 2] = shade; pixels[o + 3] = 255;
    }
  }
  await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toFile(OUT);
  writeFileSync(OUT, await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer());
  log(`wrote ${OUT}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
