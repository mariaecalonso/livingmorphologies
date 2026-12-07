import { readPlacedMesh } from "@/lib/interpretation/engine/source-mesh";

function closest(positions: Float32Array, indices: Uint32Array, px: number, py: number, pz: number) {
  let best = Infinity;
  let nx = 0;
  let ny = 1;
  let nz = 0;
  let qx = px;
  let qy = py;
  let qz = pz;
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const ia = indices[triangle] * 3;
    const ib = indices[triangle + 1] * 3;
    const ic = indices[triangle + 2] * 3;
    const ax = positions[ia];
    const ay = positions[ia + 1];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const by = positions[ib + 1];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cy = positions[ic + 1];
    const cz = positions[ic + 2];
    const minX = Math.min(ax, bx, cx);
    const maxX = Math.max(ax, bx, cx);
    if (px < minX - best || px > maxX + best) continue;
    const minY = Math.min(ay, by, cy);
    const maxY = Math.max(ay, by, cy);
    if (py < minY - best || py > maxY + best) continue;
    const minZ = Math.min(az, bz, cz);
    const maxZ = Math.max(az, bz, cz);
    if (pz < minZ - best || pz > maxZ + best) continue;
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const apx = px - ax;
    const apy = py - ay;
    const apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    let sx = ax;
    let sy = ay;
    let sz = az;
    if (!(d1 <= 0 && d2 <= 0)) {
      const d3 = abx * (px - bx) + aby * (py - by) + abz * (pz - bz);
      const d4 = acx * (px - bx) + acy * (py - by) + acz * (pz - bz);
      if (d3 >= 0 && d4 <= d3) {
        sx = bx; sy = by; sz = bz;
      } else {
        const vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0) {
          const v = d1 / (d1 - d3);
          sx = ax + abx * v; sy = ay + aby * v; sz = az + abz * v;
        } else {
          const d5 = abx * (px - cx) + aby * (py - cy) + abz * (pz - cz);
          const d6 = acx * (px - cx) + acy * (py - cy) + acz * (pz - cz);
          if (d6 >= 0 && d5 <= d6) {
            sx = cx; sy = cy; sz = cz;
          } else {
            const vb = d5 * d2 - d1 * d6;
            if (vb <= 0 && d2 >= 0 && d6 <= 0) {
              const w = d2 / (d2 - d6);
              sx = ax + acx * w; sy = ay + acy * w; sz = az + acz * w;
            } else {
              const va = d3 * d6 - d5 * d4;
              if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
                const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
                sx = bx + (cx - bx) * w; sy = by + (cy - by) * w; sz = bz + (cz - bz) * w;
              } else {
                const denom = 1 / (va + vb + vc);
                const v = vb * denom;
                const w = vc * denom;
                sx = ax + abx * v + acx * w;
                sy = ay + aby * v + acy * w;
                sz = az + abz * v + acz * w;
              }
            }
          }
        }
      }
    }
    const dx = px - sx;
    const dy = py - sy;
    const dz = pz - sz;
    const distance = Math.hypot(dx, dy, dz);
    if (distance < best) {
      best = distance;
      qx = sx; qy = sy; qz = sz;
      const nnx = aby * acz - abz * acy;
      const nny = abz * acx - abx * acz;
      const nnz = abx * acy - aby * acx;
      const length = Math.hypot(nnx, nny, nnz) || 1;
      nx = nnx / length; ny = nny / length; nz = nnz / length;
    }
  }
  return { distance: best, nx, ny, nz, qx, qy, qz };
}

const left = readPlacedMesh("occ-z16--1u");
const right = readPlacedMesh("occ-z16--21");
if (!left || !right) throw new Error("missing");
let samples = 0;
let facing = 0;
let buried = 0;
let minD = Infinity;
let sx = 0;
let sy = 0;
let sz = 0;
let minX = Infinity;
let maxX = -Infinity;
let minZ = Infinity;
let maxZ = -Infinity;
let minY = Infinity;
let maxY = -Infinity;
const angles: number[] = [];
for (let index = 0; index < left.positions.length; index += 3 * 6) {
  const x = left.positions[index];
  const y = left.positions[index + 1];
  const z = left.positions[index + 2];
  if (Math.hypot(x - 33.4, y - 13.8, z + 567.5) > 18) continue;
  const hit = closest(right.positions, right.indices, x, y, z);
  if (hit.distance > 1.2) continue;
  samples += 1;
  minD = Math.min(minD, hit.distance);
  sx += x; sy += y; sz += z;
  minX = Math.min(minX, x); maxX = Math.max(maxX, x);
  minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  const side = (x - hit.qx) * hit.nx + (y - hit.qy) * hit.ny + (z - hit.qz) * hit.nz;
  if (side < -0.04) buried += 1;
  if (hit.distance < 0.35) {
    let anx = 0; let any = 0; let anz = 0; let count = 0;
    for (let triangle = 0; triangle < left.indices.length; triangle += 3) {
      if (left.indices[triangle] * 3 !== index && left.indices[triangle + 1] * 3 !== index && left.indices[triangle + 2] * 3 !== index) continue;
      const ia = left.indices[triangle] * 3;
      const ib = left.indices[triangle + 1] * 3;
      const ic = left.indices[triangle + 2] * 3;
      const ux = left.positions[ib] - left.positions[ia];
      const uy = left.positions[ib + 1] - left.positions[ia + 1];
      const uz = left.positions[ib + 2] - left.positions[ia + 2];
      const vx = left.positions[ic] - left.positions[ia];
      const vy = left.positions[ic + 1] - left.positions[ia + 1];
      const vz = left.positions[ic + 2] - left.positions[ia + 2];
      anx += uy * vz - uz * vy;
      any += uz * vx - ux * vz;
      anz += ux * vy - uy * vx;
      count += 1;
      if (count > 6) break;
    }
    const length = Math.hypot(anx, any, anz) || 1;
    const dot = (anx / length) * hit.nx + (any / length) * hit.ny + (anz / length) * hit.nz;
    angles.push(Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI);
    if (dot < 0.2) facing += 1;
  }
}
angles.sort((a, b) => a - b);
console.log(JSON.stringify({
  samples,
  minD,
  buried,
  facing,
  span: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
  center: samples ? { x: sx / samples, y: sy / samples, z: sz / samples } : null,
  angleP50: angles[Math.floor(angles.length * 0.5)] ?? null,
  angleP10: angles[Math.floor(angles.length * 0.1)] ?? null,
  angleCount: angles.length,
}, null, 2));
