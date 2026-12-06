/**
 * Low-resolution stills of the 161 production clusters.
 * Reads the stored meshes and writes PNGs. Does not rewrite catalog geometry.
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const WIDTH = 160;
const HEIGHT = 96;
const ROOT = join(process.cwd(), "data", "skill4", "final-clusters");
const OUT = join(process.cwd(), "public", "placement", "clusters");

function decode(value: string, kind: "f32" | "u32") {
  const bytes = Buffer.from(value, "base64");
  if (kind === "f32") return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function png(rgba: Uint8Array, width: number, height: number) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), row + 1);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length - 4);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c;
}
function crc32(buffer: Buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function raster(positions: Float32Array, indices: Uint32Array) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const yaw = 0.8;
  const pitch = -1.05;
  const cyaw = Math.cos(yaw);
  const syaw = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const projected = new Float32Array(indices.length * 3);
  let span = 1;
  for (let i = 0; i < indices.length; i += 1) {
    const v = indices[i] * 3;
    const x = positions[v] - cx;
    const y = positions[v + 1] - cy;
    const z = positions[v + 2] - cz;
    const x1 = x * cyaw + z * syaw;
    const z1 = -x * syaw + z * cyaw;
    const y2 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    projected[i * 3] = x1;
    projected[i * 3 + 1] = y2;
    projected[i * 3 + 2] = z2;
    span = Math.max(span, Math.abs(x1), Math.abs(y2));
  }
  const scale = (Math.min(WIDTH, HEIGHT) * 0.42) / span;
  const color = new Uint8ClampedArray(WIDTH * HEIGHT);
  const depth = new Float32Array(WIDTH * HEIGHT);
  depth.fill(Infinity);
  for (let t = 0; t < indices.length; t += 3) {
    const a = t * 3;
    const ax = WIDTH / 2 + projected[a] * scale;
    const ay = HEIGHT / 2 - projected[a + 1] * scale;
    const az = projected[a + 2];
    const bx = WIDTH / 2 + projected[a + 3] * scale;
    const by = HEIGHT / 2 - projected[a + 4] * scale;
    const bz = projected[a + 5];
    const cxp = WIDTH / 2 + projected[a + 6] * scale;
    const cyp = HEIGHT / 2 - projected[a + 7] * scale;
    const czp = projected[a + 8];
    const abx = bx - ax;
    const aby = by - ay;
    const acx = cxp - ax;
    const acy = cyp - ay;
    const area = abx * acy - aby * acx;
    if (Math.abs(area) < 0.15) continue;
    const shade = Math.max(48, Math.min(236, 150 + (area > 0 ? 70 : -20)));
    const minPX = Math.max(0, Math.floor(Math.min(ax, bx, cxp)));
    const maxPX = Math.min(WIDTH - 1, Math.ceil(Math.max(ax, bx, cxp)));
    const minPY = Math.max(0, Math.floor(Math.min(ay, by, cyp)));
    const maxPY = Math.min(HEIGHT - 1, Math.ceil(Math.max(ay, by, cyp)));
    const inv = 1 / area;
    for (let py = minPY; py <= maxPY; py += 1) {
      for (let px = minPX; px <= maxPX; px += 1) {
        const dx = px + 0.5 - ax;
        const dy = py + 0.5 - ay;
        const w1 = (dx * acy - dy * acx) * inv;
        const w2 = (abx * dy - aby * dx) * inv;
        const w0 = 1 - w1 - w2;
        if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) continue;
        const z = az * w0 + bz * w1 + czp * w2;
        const index = py * WIDTH + px;
        if (z >= depth[index]) continue;
        depth[index] = z;
        color[index] = shade;
      }
    }
  }
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let i = 0; i < color.length; i += 1) {
    const shade = color[i];
    if (shade === 0) continue;
    rgba[i * 4] = shade;
    rgba[i * 4 + 1] = shade;
    rgba[i * 4 + 2] = Math.min(255, shade + 6);
    rgba[i * 4 + 3] = 255;
  }
  return png(rgba, WIDTH, HEIGHT);
}

mkdirSync(OUT, { recursive: true });
const files: string[] = [];
const pairs = readdirSync(ROOT, { withFileTypes: true }).filter((entry) => entry.isDirectory());
let count = 0;
for (const pair of pairs) {
  const directory = join(ROOT, pair.name);
  for (const name of readdirSync(directory)) {
    if (!name.endsWith(".json")) continue;
    const body = JSON.parse(readFileSync(join(directory, name), "utf8")) as {
      mesh?: { positions?: string; indices?: string };
    };
    if (!body.mesh?.positions || !body.mesh.indices) {
      console.log("SKIP", name);
      continue;
    }
    const positions = decode(body.mesh.positions, "f32") as Float32Array;
    const indices = decode(body.mesh.indices, "u32") as Uint32Array;
    const file = name.replace(/\.json$/, ".png");
    writeFileSync(join(OUT, file), raster(positions, indices));
    files.push(file);
    count += 1;
    console.log(count, file);
  }
}
writeFileSync(join(OUT, "manifest.json"), JSON.stringify(files));
console.log("WROTE", count);
