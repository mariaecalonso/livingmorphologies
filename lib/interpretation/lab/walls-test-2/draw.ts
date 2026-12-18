import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import type { Mesh } from "./load-clusters";

export type Cam = {
  eye: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  forward: [number, number, number];
  ortho: boolean;
  scale: number;
  cx: number;
  cy: number;
};

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function writePng(file: string, width: number, height: number, rgb: Buffer) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0;
    rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4);
    data.copy(out, 8);
    let c = 0xffffffff;
    const body = Buffer.concat([Buffer.from(type), data]);
    for (let i = 0; i < body.length; i += 1) c = CRC[(c ^ body[i]) & 255] ^ (c >>> 8);
    out.writeInt32BE((c ^ 0xffffffff) | 0, 8 + data.length);
    return out;
  };
  writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

const GLYPH: Record<string, string[]> = {
  A: ["01110", "10001", "11111", "10001", "10001", "10001", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  R: ["11110", "10001", "11110", "10100", "10010", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  G: ["01111", "10000", "10111", "10001", "10001", "10001", "01110"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00010", "00100", "01000", "10000", "11111"],
  "3": ["11110", "00001", "01110", "00001", "00001", "10001", "01110"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

export function label(rgb: Buffer, width: number, text: string, x: number, y: number) {
  let cursor = x;
  for (const char of text) {
    const rows = GLYPH[char] ?? GLYPH[" "];
    for (let gy = 0; gy < rows.length; gy += 1) for (let gx = 0; gx < 5; gx += 1) {
      if (rows[gy][gx] !== "1") continue;
      for (let sy = 0; sy < 2; sy += 1) for (let sx = 0; sx < 2; sx += 1) {
        const px = cursor + gx * 2 + sx;
        const py = y + gy * 2 + sy;
        if (px < 0 || py < 0 || px >= width) continue;
        const o = (py * width + px) * 3;
        if (o < 0 || o + 2 >= rgb.length) continue;
        rgb[o] = 231; rgb[o + 1] = 226; rgb[o + 2] = 216;
      }
    }
    cursor += 12;
  }
}

function sub(a: number[], b: number[]) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a: number[], b: number[]) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: number[], b: number[]) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a: number[]) { const L = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / L, a[1] / L, a[2] / L]; }

export function lookCamera(eye: [number, number, number], target: [number, number, number], upHint: [number, number, number], ortho: boolean, scale: number, width: number, height: number): Cam {
  const forward = norm(sub(target, eye));
  const right = norm(cross(forward, upHint));
  const up = norm(cross(right, forward));
  return { eye, right: right as [number, number, number], up: up as [number, number, number], forward: forward as [number, number, number], ortho, scale, cx: width / 2, cy: height / 2 };
}

function paint(rgb: Buffer, depth: Float32Array, width: number, height: number, cam: Cam, mesh: Mesh, color: [number, number, number], alpha: number) {
  const { positions, indices } = mesh;
  const light = norm([0.32, 0.86, 0.28]);
  const project = (x: number, y: number, z: number) => {
    const rx = x - cam.eye[0], ry = y - cam.eye[1], rz = z - cam.eye[2];
    const sx = rx * cam.right[0] + ry * cam.right[1] + rz * cam.right[2];
    const sy = rx * cam.up[0] + ry * cam.up[1] + rz * cam.up[2];
    const sz = rx * cam.forward[0] + ry * cam.forward[1] + rz * cam.forward[2];
    if (cam.ortho) return { x: cam.cx + sx * cam.scale, y: cam.cy - sy * cam.scale, z: sz, ok: sz > -1e6 };
    if (sz < 0.25) return { x: 0, y: 0, z: sz, ok: false };
    return { x: cam.cx + (sx / sz) * cam.scale, y: cam.cy - (sy / sz) * cam.scale, z: sz, ok: true };
  };
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] * 3, ib = indices[i + 1] * 3, ic = indices[i + 2] * 3;
    const a = [positions[ia], positions[ia + 1], positions[ia + 2]];
    const b = [positions[ib], positions[ib + 1], positions[ib + 2]];
    const c = [positions[ic], positions[ic + 1], positions[ic + 2]];
    const pa = project(a[0], a[1], a[2]), pb = project(b[0], b[1], b[2]), pc = project(c[0], c[1], c[2]);
    if (!pa.ok || !pb.ok || !pc.ok) continue;
    const n = norm(cross(sub(b, a), sub(c, a)));
    const lambert = 0.32 + 0.68 * Math.abs(dot(n, light));
    const cr = color[0] * lambert, cg = color[1] * lambert, cb = color[2] * lambert;
    const minX = Math.max(0, Math.floor(Math.min(pa.x, pb.x, pc.x)));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(pa.x, pb.x, pc.x)));
    const minY = Math.max(0, Math.floor(Math.min(pa.y, pb.y, pc.y)));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(pa.y, pb.y, pc.y)));
    const area = (pb.x - pa.x) * (pc.y - pa.y) - (pc.x - pa.x) * (pb.y - pa.y);
    if (Math.abs(area) < 1e-5) continue;
    for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
      const w0 = ((pb.x - x) * (pc.y - y) - (pc.x - x) * (pb.y - y)) / area;
      const w1 = ((pc.x - x) * (pa.y - y) - (pa.x - x) * (pc.y - y)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < -0.001 || w1 < -0.001 || w2 < -0.001) continue;
      const z = w0 * pa.z + w1 * pb.z + w2 * pc.z;
      const di = y * width + x;
      if (z >= depth[di]) continue;
      if (alpha < 0.99 && depth[di] < 1e8 && z > depth[di] - 0.05) continue;
      depth[di] = z;
      const o = di * 3;
      rgb[o] = rgb[o] * (1 - alpha) + cr * alpha;
      rgb[o + 1] = rgb[o + 1] * (1 - alpha) + cg * alpha;
      rgb[o + 2] = rgb[o + 2] * (1 - alpha) + cb * alpha;
    }
  }
}

export function renderView(width: number, height: number, cam: Cam, solid: Mesh | null, ghost: Mesh | null, ground: Mesh | null) {
  const rgb = Buffer.alloc(width * height * 3);
  const depth = new Float32Array(width * height);
  depth.fill(1e9);
  if (ground) paint(rgb, depth, width, height, cam, ground, [42, 46, 48], 1);
  if (solid) paint(rgb, depth, width, height, cam, solid, [214, 210, 202], 1);
  if (ghost) paint(rgb, depth, width, height, cam, ghost, [73, 215, 222], 0.38);
  return rgb;
}

export function groundGrid(minX: number, maxX: number, minZ: number, maxZ: number): Mesh {
  const x0 = Math.floor(minX / 10) * 10;
  const x1 = Math.ceil(maxX / 10) * 10;
  const z0 = Math.floor(minZ / 10) * 10;
  const z1 = Math.ceil(maxZ / 10) * 10;
  const positions: number[] = [];
  const indices: number[] = [];
  const add = (x: number, z: number, dx: number, dz: number) => {
    const b = positions.length / 3;
    const y = 0;
    positions.push(x, y, z, x + dx, y, z, x + dx, y, z + dz, x, y, z + dz);
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  for (let x = x0; x <= x1; x += 10) add(x - 0.04, z0, 0.08, z1 - z0);
  for (let z = z0; z <= z1; z += 10) add(x0, z - 0.04, x1 - x0, 0.08);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

export function blit(dest: Buffer, destW: number, src: Buffer, srcW: number, srcH: number, x: number, y: number) {
  for (let row = 0; row < srcH; row += 1) src.copy(dest, ((y + row) * destW + x) * 3, row * srcW * 3, (row + 1) * srcW * 3);
}
