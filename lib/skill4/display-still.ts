import { deflateSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { IsoMesh } from "../scan/isomesh";
import { decodeGeometry } from "./adapt";
import { loadSkill3HandoffRecord } from "./skill3-handoff";
import { readHybridThumb } from "./hybrid-thumb-mesh";
import { rotateByBasis, tileBasis, type Mat3 } from "./tile-basis";
import type { FinalClusterSummary, FinalClustersCatalogDocument } from "./final-cluster-pairs";

/** Catalog thumbs match the expanded panel: solid white tiles, teal–orange connectors. */
export const DISPLAY_STILL_VERSION = "v4";
/** Method plates stay on the soft white Process look. */
export const PLATE_STILL_VERSION = "v3";
/** Morphology plates use the catalogue isometric camera. */
export const MORPHOLOGY_STILL_VERSION = "v5";

const ROOT = path.join(process.cwd(), "data", "skill4", "display-stills", DISPLAY_STILL_VERSION);
const PLATE_ROOT = path.join(process.cwd(), "data", "skill4", "display-stills", PLATE_STILL_VERSION);
const MORPHOLOGY_ROOT = path.join(process.cwd(), "data", "skill4", "display-stills", MORPHOLOGY_STILL_VERSION);
const CATALOG = path.join(process.cwd(), "data", "skill4", "final-clusters-catalog.json");
const THUMB = { width: 320, height: 200, dilate: 1, lit: true };
const PLATE = { width: 1440, height: 900, dilate: 0, lit: true };

export type StillFrame = "thumb" | "plate";
const YAW = 0.85;
const PITCH = -0.95;
/** Same elevated isometric frame as the 15-archetype catalogue. */
const MORPHOLOGY_YAW = Math.PI / 4;
const MORPHOLOGY_PITCH = 0.62;

const SOLID_WHITE: Rgb = [255, 255, 255];
const CONNECTOR_TEAL: Rgb = [15, 115, 119];
const CONNECTOR_ORANGE: Rgb = [199, 126, 95];
const CONNECTOR_EDGE_ALPHA = 0.42 * 0.78;

type Rgb = [number, number, number];
type Pose = FinalClusterSummary["tiles"][number];

let catalogCache: FinalClustersCatalogDocument | null = null;

function catalog() {
  if (catalogCache) return catalogCache;
  catalogCache = JSON.parse(readFileSync(CATALOG, "utf8")) as FinalClustersCatalogDocument;
  return catalogCache;
}

function meshOf(archetypeId: string): IsoMesh | null {
  const record = loadSkill3HandoffRecord(archetypeId);
  return record ? decodeGeometry(record.geometry) : null;
}

function floatsFrom(encoded: string) {
  const bytes = Buffer.from(encoded, "base64");
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function intsFrom(encoded: string) {
  const bytes = Buffer.from(encoded, "base64");
  return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function crc32(buf: Buffer) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function png(width: number, height: number, rgba: Buffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    rgba.copy(raw, row + 1, y * width * 4, (y + 1) * width * 4);
  }
  const chunk = (type: string, data: Buffer) => {
    const name = Buffer.from(type);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
    return Buffer.concat([length, name, data, sum]);
  };
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

type TriLook = "solid" | "ghost" | "volume";
type Tri = {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
  color: Rgb;
  shade: number;
  alpha: number;
  look: TriLook;
};

const KEY = (() => {
  const light = project(0.42, 0.74, 0.52);
  const length = Math.hypot(light.x, light.y, light.z) || 1;
  return { x: light.x / length, y: light.y / length, z: light.z / length };
})();

function litShade(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  const length = Math.hypot(nx, ny, nz) || 1;
  nx /= length;
  ny /= length;
  nz /= length;
  let facing = -nz;
  if (facing < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
    facing = -facing;
  }
  const lambert = Math.max(0, nx * KEY.x + ny * KEY.y + nz * KEY.z);
  const grazing = (1 - Math.min(1, facing)) ** 1.7;
  return (0.46 + lambert * 0.62) * (1 - grazing * 0.35);
}

function project(x: number, y: number, z: number, yaw = YAW, pitch = PITCH) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const y2 = y * cp - z1 * sp;
  const z2 = y * sp + z1 * cp;
  return { x: x1, y: y2, z: z2 };
}

function meshRampLocal(mesh: IsoMesh) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const positions = mesh.positions;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const spanZ = maxZ - minZ;
  const span = Math.max(spanX, spanY, spanZ, 1e-6);
  return {
    origin: { x: minX, y: minY, z: minZ },
    dir: {
      x: spanX >= spanY && spanX >= spanZ ? 1 / span : 0,
      y: spanY > spanX && spanY >= spanZ ? 1 / span : 0,
      z: spanZ > spanX && spanZ > spanY ? 1 / span : 0,
    },
  };
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function pushMesh(
  tris: Tri[],
  mesh: IsoMesh,
  basis: Mat3,
  translate: { x: number; y: number; z: number },
  color: Rgb,
  lit: boolean,
  look: TriLook = "solid",
  alpha = 1,
  ramp: ReturnType<typeof meshRampLocal> | null = null,
  view: { yaw: number; pitch: number } = { yaw: YAW, pitch: PITCH },
) {
  const positions = mesh.positions;
  const indices = mesh.indices;
  const step = lit ? 1 : Math.max(1, Math.floor(indices.length / 3 / 48000));
  for (let triangle = 0; triangle < indices.length; triangle += 3 * step) {
    const locals = [0, 1, 2].map((offset) => {
      const index = indices[triangle + offset] * 3;
      const placed = rotateByBasis(basis, {
        x: positions[index],
        y: positions[index + 1],
        z: positions[index + 2],
      });
      return {
        x: placed.x + translate.x,
        y: placed.y + translate.y,
        z: placed.z + translate.z,
      };
    });
    const corners = locals.map((point) => project(point.x, point.y, point.z, view.yaw, view.pitch));
    const shade = lit
      ? litShade(corners[0].x, corners[0].y, corners[0].z, corners[1].x, corners[1].y, corners[1].z, corners[2].x, corners[2].y, corners[2].z)
      : 1;
    let fill = color;
    let cover = alpha;
    if (ramp) {
      const cx = (locals[0].x + locals[1].x + locals[2].x) / 3;
      const cy = (locals[0].y + locals[1].y + locals[2].y) / 3;
      const cz = (locals[0].z + locals[1].z + locals[2].z) / 3;
      const along = Math.min(1, Math.max(0,
        (cx - ramp.origin.x) * ramp.dir.x
        + (cy - ramp.origin.y) * ramp.dir.y
        + (cz - ramp.origin.z) * ramp.dir.z,
      ));
      const heart = 1 - Math.abs(along * 2 - 1);
      let fade = heart * heart * (3 - 2 * heart);
      fade = fade * fade * (3 - 2 * fade);
      fill = mixRgb(CONNECTOR_TEAL, CONNECTOR_ORANGE, along);
      cover = alpha * (1 - fade * 0.7);
    }
    tris.push({
      ax: corners[0].x, ay: corners[0].y, az: corners[0].z,
      bx: corners[1].x, by: corners[1].y, bz: corners[1].z,
      cx: corners[2].x, cy: corners[2].y, cz: corners[2].z,
      color: fill,
      shade,
      alpha: cover,
      look,
    });
  }
}

function raster(tris: Tri[], frame: StillFrame) {
  const spec = frame === "plate" ? PLATE : THUMB;
  const { width, height } = spec;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const tri of tris) {
    for (const x of [tri.ax, tri.bx, tri.cx]) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    for (const y of [tri.ay, tri.by, tri.cy]) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return png(width, height, Buffer.alloc(width * height * 4));
  const pad = 0.08;
  const spanX = Math.max(1e-4, maxX - minX);
  const spanY = Math.max(1e-4, maxY - minY);
  const scale = Math.min((width * (1 - pad * 2)) / spanX, (height * (1 - pad * 2)) / spanY);
  const originX = (width - spanX * scale) / 2;
  const originY = (height - spanY * scale) / 2;
  const sx = (x: number) => originX + (x - minX) * scale;
  const sy = (y: number) => height - (originY + (y - minY) * scale);
  const rgba = Buffer.alloc(width * height * 4);
  const depth = new Float32Array(width * height);
  depth.fill(Infinity);
  const paint = (list: Tri[]) => {
    list.sort((a, b) => (a.az + a.bz + a.cz) - (b.az + b.bz + b.cz));
    for (const tri of list) {
      const ax = sx(tri.ax);
      const ay = sy(tri.ay);
      const bx = sx(tri.bx);
      const by = sy(tri.by);
      const cx = sx(tri.cx);
      const cy = sy(tri.cy);
      const minPx = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
      const maxPx = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)));
      const minPy = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      const maxPy = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)));
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 0.05) continue;
      const shaded = { ...tri, shade: spec.lit ? tri.shade : (area < 0 ? 0.72 : 1) };
      let wrote = false;
      for (let y = minPy; y <= maxPy; y += 1) {
        for (let x = minPx; x <= maxPx; x += 1) {
          const px = x + 0.5;
          const py = y + 0.5;
          const w0 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / area;
          const w1 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) continue;
          wrote = true;
          const z = tri.az * w2 + tri.bz * w0 + tri.cz * w1;
          stamp(rgba, depth, y * width + x, z, shaded);
        }
      }
      if (!wrote) {
        const cx0 = Math.max(0, Math.min(width - 1, Math.round((ax + bx + cx) / 3)));
        const cy0 = Math.max(0, Math.min(height - 1, Math.round((ay + by + cy) / 3)));
        stamp(rgba, depth, cy0 * width + cx0, (tri.az + tri.bz + tri.cz) / 3, shaded);
      }
    }
  };
  paint(tris.filter((tri) => tri.look !== "volume"));
  paint(tris.filter((tri) => tri.look === "volume"));
  if (spec.dilate > 0) dilate(rgba, width, height, spec.dilate);
  return png(width, height, rgba);
}

function stamp(rgba: Buffer, depth: Float32Array, pixel: number, z: number, tri: Tri) {
  const offset = pixel * 4;
  if (tri.look === "solid") {
    if (z >= depth[pixel]) return;
    depth[pixel] = z;
    writeSolid(rgba, offset, tri.color, tri.shade);
    return;
  }
  if (tri.look === "ghost") {
    if (z >= depth[pixel]) return;
    depth[pixel] = z;
    writeGhost(rgba, offset, tri.color, tri.shade);
    return;
  }
  if (z > depth[pixel]) return;
  if (!rgba[offset + 3]) depth[pixel] = z;
  writeVolume(rgba, offset, tri.color, tri.shade, tri.alpha);
}

/** Opaque lit body like the catalog expanded panel / Vertical Propagation solid. */
function writeSolid(rgba: Buffer, offset: number, color: Rgb, shade: number) {
  const lit = Math.min(1, Math.max(0.34, 0.38 + (shade - 0.46) * 0.4));
  rgba[offset] = Math.min(255, Math.round(color[0] * lit));
  rgba[offset + 1] = Math.min(255, Math.round(color[1] * lit));
  rgba[offset + 2] = Math.min(255, Math.round(color[2] * lit));
  rgba[offset + 3] = 255;
}

/** Soft white shell like Process ghost meshes: lit body, translucent alpha, bright rim. */
function writeGhost(rgba: Buffer, offset: number, color: Rgb, shade: number) {
  const lit = Math.min(1.35, Math.max(0.35, shade));
  const rim = Math.min(1, Math.max(0, lit - 0.55) / 0.8);
  const alpha = Math.round(Math.min(220, 70 + lit * 120 + rim * 55));
  const lift = 0.82 + lit * 0.18;
  rgba[offset] = Math.min(255, Math.round(color[0] * lift));
  rgba[offset + 1] = Math.min(255, Math.round(color[1] * lift));
  rgba[offset + 2] = Math.min(255, Math.round(color[2] * lift));
  rgba[offset + 3] = alpha;
}

/** Translucent teal–orange connector, matching the catalog volume shader. */
function writeVolume(rgba: Buffer, offset: number, color: Rgb, shade: number, alpha: number) {
  const lit = 0.82 + Math.min(1, Math.max(0, shade)) * 0.18;
  const srcA = Math.min(1, Math.max(0, alpha));
  const srcR = Math.min(255, Math.round(color[0] * lit));
  const srcG = Math.min(255, Math.round(color[1] * lit));
  const srcB = Math.min(255, Math.round(color[2] * lit));
  const dstA = rgba[offset + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 1e-4) {
    rgba[offset] = 0;
    rgba[offset + 1] = 0;
    rgba[offset + 2] = 0;
    rgba[offset + 3] = 0;
    return;
  }
  rgba[offset] = Math.round((srcR * srcA + rgba[offset] * dstA * (1 - srcA)) / outA);
  rgba[offset + 1] = Math.round((srcG * srcA + rgba[offset + 1] * dstA * (1 - srcA)) / outA);
  rgba[offset + 2] = Math.round((srcB * srcA + rgba[offset + 2] * dstA * (1 - srcA)) / outA);
  rgba[offset + 3] = Math.round(outA * 255);
}

function dilate(rgba: Buffer, width: number, height: number, passes: number) {
  for (let pass = 0; pass < passes; pass += 1) {
    const copy = Buffer.from(rgba);
      for (let y = 1; y < height - 1; y += 1) {
        for (let x = 1; x < width - 1; x += 1) {
          const offset = (y * width + x) * 4;
        if (copy[offset + 3]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const near = ((y + dy) * width + (x + dx)) * 4;
          if (!copy[near + 3]) continue;
          r += copy[near];
          g += copy[near + 1];
          b += copy[near + 2];
          n += 1;
        }
        if (n < 2) continue;
        rgba[offset] = Math.round(r / n);
        rgba[offset + 1] = Math.round(g / n);
        rgba[offset + 2] = Math.round(b / n);
        rgba[offset + 3] = 150;
      }
    }
  }
}

function basisOf(tile: Pose): Mat3 {
  const rotation = tile.rotation?.length === 9 ? tile.rotation as unknown as Mat3 : undefined;
  return tileBasis({ rotation, rotationQuarter: tile.rotationQuarter as 0 | 1 | 2 | 3, mirror: tile.mirror });
}

export function stillFile(kind: "morphology" | "cluster", id: string, pairId = "", frame: StillFrame = "thumb") {
  const name = kind === "morphology" ? `${id}.png` : `${pairId}__${id.replaceAll(":", "__")}.png`;
  const root = kind === "morphology" ? MORPHOLOGY_ROOT : frame === "plate" ? PLATE_ROOT : ROOT;
  return path.join(root, kind, name);
}

export function renderMorphologyStill(archetypeId: string, frame: StillFrame = "thumb") {
  const mesh = meshOf(archetypeId);
  if (!mesh) return null;
  const tris: Tri[] = [];
  pushMesh(
    tris,
    mesh,
    tileBasis({ rotationQuarter: 0, mirror: null }),
    { x: 0, y: 0, z: 0 },
    SOLID_WHITE,
    true,
    "solid",
    1,
    null,
    { yaw: MORPHOLOGY_YAW, pitch: MORPHOLOGY_PITCH },
  );
  return raster(tris, frame);
}

export function renderClusterStill(pairId: string, id: string, frame: StillFrame = "thumb") {
  const cluster = catalog().clusters.find((item) => item.pairId === pairId && item.id === id);
  if (!cluster) return null;
  const solids: Tri[] = [];
  const volumes: Tri[] = [];
  for (const tile of cluster.tiles) {
    const mesh = meshOf(tile.archetypeId);
    if (!mesh) return null;
    pushMesh(solids, mesh, basisOf(tile), tile.transform, SOLID_WHITE, true, "solid");
  }
  for (const connection of readHybridThumb(pairId, id) ?? []) {
    const packed = connection.validatedHybrid;
    if (!packed || packed.triangles < 1) continue;
    const mesh: IsoMesh = {
      positions: floatsFrom(packed.positions),
      normals: floatsFrom(packed.normals),
      indices: intsFrom(packed.indices),
      triangles: packed.triangles,
    };
    pushMesh(
      volumes,
      mesh,
      tileBasis({ rotationQuarter: 0, mirror: null }),
      { x: 0, y: 0, z: 0 },
      CONNECTOR_ORANGE,
      true,
      "volume",
      CONNECTOR_EDGE_ALPHA,
      meshRampLocal(mesh),
    );
  }
  return raster([...solids, ...volumes], frame);
}

export function readDisplayStill(kind: "morphology" | "cluster", id: string, pairId = "", frame: StillFrame = "thumb") {
  const file = stillFile(kind, id, pairId, frame);
  if (existsSync(file)) return readFileSync(file);
  const rendered = kind === "morphology" ? renderMorphologyStill(id, frame) : renderClusterStill(pairId, id, frame);
  if (!rendered) return null;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, rendered);
  return rendered;
}
