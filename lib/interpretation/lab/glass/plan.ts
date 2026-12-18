import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Mesh } from "./mesh";
import type { Station } from "./ribbon";

const GLASS = [0x49, 0xd7, 0xde];
const MASS = [0x8d, 0x84, 0x78];
const GROUND = [0x10, 0x10, 0x10];

function crc32(buf: Buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, sum]);
}

function writePng(file: string, width: number, height: number, rgb: Uint8Array) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (stride + 1);
    raw[row] = 0;
    raw.set(rgb.subarray(y * stride, y * stride + stride), row + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  writeFileSync(file, png);
}

type Bounds = { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };

/** Top view: mass footprint in warm grey, glass runs in teal. North is up. */
export function writeGlassPlan(file: string, mass: Mesh, runs: { stations: Station[] }[], bounds: Bounds) {
  const spanX = Math.max(1, bounds.maxX - bounds.minX);
  const spanZ = Math.max(1, bounds.maxZ - bounds.minZ);
  const scale = 5;
  const pad = 24;
  const width = Math.ceil(spanX * scale) + pad * 2;
  const height = Math.ceil(spanZ * scale) + pad * 2;
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < rgb.length; i += 3) {
    rgb[i] = GROUND[0];
    rgb[i + 1] = GROUND[1];
    rgb[i + 2] = GROUND[2];
  }
  const project = (x: number, z: number) => [
    pad + (x - bounds.minX) * scale,
    pad + (bounds.maxZ - z) * scale,
  ];
  const paint = (x: number, y: number, color: number[]) => {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= width || py >= height) return;
    const o = (py * width + px) * 3;
    rgb[o] = color[0];
    rgb[o + 1] = color[1];
    rgb[o + 2] = color[2];
  };
  const fillTri = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, color: number[]) => {
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(area) < 0.5) return;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));
    const inv = 1 / area;
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) * inv;
        const w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) * inv;
        if (w0 >= 0 && w1 >= 0 && 1 - w0 - w1 >= 0) {
          const o = (y * width + x) * 3;
          rgb[o] = color[0];
          rgb[o + 1] = color[1];
          rgb[o + 2] = color[2];
        }
      }
    }
  };
  const p = mass.positions;
  const ix = mass.indices;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const [x0, y0] = project(p[a], p[a + 2]);
    const [x1, y1] = project(p[b], p[b + 2]);
    const [x2, y2] = project(p[c], p[c + 2]);
    fillTri(x0, y0, x1, y1, x2, y2, MASS);
  }
  const stroke = (x0: number, y0: number, x1: number, y1: number) => {
    const length = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(length));
    for (let s = 0; s <= steps; s += 1) {
      const x = x0 + ((x1 - x0) * s) / steps;
      const y = y0 + ((y1 - y0) * s) / steps;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          if (dx * dx + dy * dy <= 5) paint(x + dx, y + dy, GLASS);
        }
      }
    }
  };
  for (const run of runs) {
    const stations = run.stations;
    for (let i = 0; i < stations.length - 1; i += 1) {
      const a = stations[i];
      const b = stations[i + 1];
      const reachA = 0.125 * a.miter;
      const reachB = 0.125 * b.miter;
      const a0 = project(a.x + a.nx * reachA, a.z + a.nz * reachA);
      const a1 = project(a.x - a.nx * reachA, a.z - a.nz * reachA);
      const b0 = project(b.x + b.nx * reachB, b.z + b.nz * reachB);
      const b1 = project(b.x - b.nx * reachB, b.z - b.nz * reachB);
      fillTri(a0[0], a0[1], b0[0], b0[1], b1[0], b1[1], GLASS);
      fillTri(a0[0], a0[1], b1[0], b1[1], a1[0], a1[1], GLASS);
      const c0 = project(a.x, a.z);
      const c1 = project(b.x, b.z);
      stroke(c0[0], c0[1], c1[0], c1[1]);
    }
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writePng(file, width, height, rgb);
}
