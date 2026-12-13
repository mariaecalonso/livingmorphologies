/**
 * Envelope handoff for Architectural Interpretation.
 * Writes a versioned inner-skin OBJ and manifest. Does not modify the Primary Enclosure.
 *
 * npx tsx lib/enclosure/envelope-handoff.ts
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, type WriteStream } from "node:fs";
import path from "node:path";
import { readFinalDisplayShellBinary } from "./final-display-shell-server";

export const ENVELOPE_HANDOFF_DIR = path.join("data", "envelope", "handoff");
export const ENVELOPE_HANDOFF_MANIFEST = "envelope-handoff.json";

const STAND_IN_BIN = path.join("data", "interpretation", "enclosure-reference", "v1", "primary.bin");

export type EnvelopeHandoffFrame = {
  x: "+X east";
  y: "+Y up";
  z: "+Z north";
  origin: "site model";
};

export const ENVELOPE_HANDOFF_FRAME: EnvelopeHandoffFrame = {
  x: "+X east",
  y: "+Y up",
  z: "+Z north",
  origin: "site model",
};

export type EnvelopeHandoffCheck = { pass: boolean; detail: string };

export type EnvelopeHandoffChecks = {
  closedMesh: EnvelopeHandoffCheck;
  inwardNormals: EnvelopeHandoffCheck;
  noSelfIntersections: EnvelopeHandoffCheck;
  unitsAndFrame: EnvelopeHandoffCheck;
  insideSite: EnvelopeHandoffCheck;
  result: "pass" | "fail";
};

export type EnvelopeHandoffManifest = {
  version: number;
  date: string;
  status: "provisional" | "approved";
  units: "feet";
  frame: EnvelopeHandoffFrame;
  triangleCount: number;
  boundingBox: { min: [number, number, number]; max: [number, number, number] };
  sha256: string;
  file: string;
  source: "work-in-progress" | "stand-in";
  checks: EnvelopeHandoffChecks | null;
};

export type HandoffMesh = { positions: Float32Array; indices: Uint32Array };

const log = (message: string) => console.log(`[envelope-handoff] ${message}`);

export function envelopeHandoffDir(root = process.cwd()) {
  return path.join(root, ENVELOPE_HANDOFF_DIR);
}

export function envelopeInnerSkinName(version: number) {
  return `envelope-inner-skin-v${version}.obj`;
}

export function listEnvelopeHandoffVersions(root = process.cwd()) {
  const dir = envelopeHandoffDir(root);
  if (!existsSync(dir)) return [];
  const versions: number[] = [];
  for (const name of readdirSync(dir)) {
    const match = /^envelope-inner-skin-v(\d+)\.obj$/.exec(name);
    if (match) versions.push(Number(match[1]));
  }
  versions.sort((a, b) => a - b);
  return versions;
}

export function readEnvelopeHandoffManifest(root = process.cwd()): EnvelopeHandoffManifest | null {
  const file = path.join(envelopeHandoffDir(root), ENVELOPE_HANDOFF_MANIFEST);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as EnvelopeHandoffManifest;
}

function localDate() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function round6(value: number) {
  return Math.round(value * 1e6) / 1e6;
}

function boundsOf(positions: Float32Array) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index];
    const y = positions[index + 1];
    const z = positions[index + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return {
    min: [round6(minX), round6(minY), round6(minZ)] as [number, number, number],
    max: [round6(maxX), round6(maxY), round6(maxZ)] as [number, number, number],
  };
}

function readStandInMesh(): HandoffMesh {
  const file = path.join(process.cwd(), STAND_IN_BIN);
  if (!existsSync(file)) throw new Error(`Stand-in reference is absent: ${STAND_IN_BIN}`);
  const bytes = readFileSync(file);
  if (bytes.byteLength < 8) throw new Error("Stand-in reference is truncated.");
  const vertices = bytes.readUInt32LE(0);
  const indexCount = bytes.readUInt32LE(4);
  const positionBytes = vertices * 3 * 4;
  const indexBytes = indexCount * 4;
  if (bytes.byteLength < 8 + positionBytes + indexBytes) throw new Error("Stand-in reference is truncated.");
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  Buffer.from(bytes.buffer, bytes.byteOffset + 8, positionBytes).copy(Buffer.from(positions.buffer));
  Buffer.from(bytes.buffer, bytes.byteOffset + 8 + positionBytes, indexBytes).copy(Buffer.from(indices.buffer));
  return { positions, indices };
}

/**
 * Inner sheet of the dual membrane. Outer vertices are allocated first, so the
 * higher index in each basis pair is the inner skin. Wall beads stay off this sheet.
 */
export function extractInnerSkin(envelope: {
  positions: Float32Array;
  indices: Uint32Array;
  rim: Float32Array;
  basis: Int32Array;
}): HandoffMesh | null {
  const { positions, indices, rim, basis } = envelope;
  const vertexCount = positions.length / 3;
  log(`classifying inner sheet from ${vertexCount} vertices`);
  const groups = new Map<number, number[]>();
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    if ((basis[vertex] ?? -1) < 0 || (rim[vertex] ?? 0) > 0.5) continue;
    const list = groups.get(basis[vertex]);
    if (list) list.push(vertex);
    else groups.set(basis[vertex], [vertex]);
  }
  const inner = new Uint8Array(vertexCount);
  let paired = 0;
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    paired += 1;
    let low = members[0];
    let high = members[0];
    for (const vertex of members) {
      if (vertex < low) low = vertex;
      if (vertex > high) high = vertex;
    }
    if (members.length === 2) {
      inner[high] = 1;
      continue;
    }
    const ax = positions[low * 3];
    const ay = positions[low * 3 + 1];
    const az = positions[low * 3 + 2];
    const bx = positions[high * 3];
    const by = positions[high * 3 + 1];
    const bz = positions[high * 3 + 2];
    for (const vertex of members) {
      if (vertex === low) continue;
      const x = positions[vertex * 3];
      const y = positions[vertex * 3 + 1];
      const z = positions[vertex * 3 + 2];
      const outer = (x - ax) ** 2 + (y - ay) ** 2 + (z - az) ** 2;
      const towardInner = (x - bx) ** 2 + (y - by) ** 2 + (z - bz) ** 2;
      if (towardInner <= outer) inner[vertex] = 1;
    }
  }
  log(`inner-skin pairs ${paired} of ${groups.size} sheet bases`);
  if (paired < 1000) return null;
  const keep: number[] = [];
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    if (!inner[a] || !inner[b] || !inner[c]) continue;
    if (a === b || b === c || c === a) continue;
    const ax = positions[a * 3];
    const ay = positions[a * 3 + 1];
    const az = positions[a * 3 + 2];
    const abx = positions[b * 3] - ax;
    const aby = positions[b * 3 + 1] - ay;
    const abz = positions[b * 3 + 2] - az;
    const acx = positions[c * 3] - ax;
    const acy = positions[c * 3 + 1] - ay;
    const acz = positions[c * 3 + 2] - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    if (nx * nx + ny * ny + nz * nz < 1e-12) continue;
    keep.push(a, b, c);
  }
  if (keep.length < 12) return null;
  const used = new Uint8Array(vertexCount);
  for (const id of keep) used[id] = 1;
  const remap = new Int32Array(vertexCount).fill(-1);
  const packed: number[] = [];
  let cursor = 0;
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    if (!used[vertex]) continue;
    remap[vertex] = cursor;
    cursor += 1;
    packed.push(positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
  }
  const packedIndices = new Uint32Array(keep.length);
  for (let index = 0; index < keep.length; index += 1) packedIndices[index] = remap[keep[index]];
  log(`inner skin ${cursor} vertices, ${keep.length / 3} triangles before closing`);
  return closeAndPointInward({ positions: Float32Array.from(packed), indices: packedIndices });
}

function signedVolume(positions: Float32Array, indices: Uint32Array) {
  let volume = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    volume += positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1]);
    volume += positions[a + 1] * (positions[b + 2] * positions[c] - positions[b] * positions[c + 2]);
    volume += positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c]);
  }
  return volume / 6;
}

function flipAll(indices: Uint32Array) {
  for (let index = 0; index < indices.length; index += 3) {
    const swap = indices[index + 1];
    indices[index + 1] = indices[index + 2];
    indices[index + 2] = swap;
  }
}

/** Agree neighboring windings, cap boundary loops, then face the normals inward. */
export function closeAndPointInward(mesh: HandoffMesh): HandoffMesh {
  const indices = new Uint32Array(mesh.indices);
  const triCount = indices.length / 3;
  const vertexCount = mesh.positions.length / 3;
  const twin = new Int32Array(triCount * 3).fill(-1);
  const opposes = new Uint8Array(triCount * 3);
  const forward = new Map<number, number>();
  for (let triangle = 0; triangle < triCount; triangle += 1) {
    for (let edge = 0; edge < 3; edge += 1) {
      const half = triangle * 3 + edge;
      const a = indices[triangle * 3 + edge];
      const b = indices[triangle * 3 + ((edge + 1) % 3)];
      const reverse = forward.get(b * vertexCount + a);
      if (reverse !== undefined && twin[reverse] < 0) {
        twin[half] = reverse;
        twin[reverse] = half;
        opposes[half] = 1;
        opposes[reverse] = 1;
        continue;
      }
      const same = forward.get(a * vertexCount + b);
      if (same !== undefined && twin[same] < 0) {
        twin[half] = same;
        twin[same] = half;
        continue;
      }
      forward.set(a * vertexCount + b, half);
    }
  }
  forward.clear();
  const flip = new Uint8Array(triCount);
  const seen = new Uint8Array(triCount);
  const stack: number[] = [];
  for (let seed = 0; seed < triCount; seed += 1) {
    if (seen[seed]) continue;
    seen[seed] = 1;
    stack.push(seed);
    while (stack.length) {
      const triangle = stack.pop() as number;
      for (let edge = 0; edge < 3; edge += 1) {
        const half = triangle * 3 + edge;
        const other = twin[half];
        if (other < 0) continue;
        const neighbor = Math.floor(other / 3);
        const want = flip[triangle] ^ (opposes[half] ? 0 : 1);
        if (!seen[neighbor]) {
          seen[neighbor] = 1;
          flip[neighbor] = want;
          stack.push(neighbor);
        }
      }
    }
  }
  for (let triangle = 0; triangle < triCount; triangle += 1) {
    if (!flip[triangle]) continue;
    const at = triangle * 3;
    const swap = indices[at + 1];
    indices[at + 1] = indices[at + 2];
    indices[at + 2] = swap;
  }
  const closed = capBoundary(mesh.positions, indices);
  if (signedVolume(closed.positions, closed.indices) > 0) flipAll(closed.indices);
  log(`closed inner skin ${closed.positions.length / 3} vertices, ${closed.indices.length / 3} triangles`);
  return closed;
}

function capBoundary(positions: Float32Array, indices: Uint32Array): HandoffMesh {
  const vertexCount = positions.length / 3;
  const directed = new Map<number, number>();
  for (let index = 0; index < indices.length; index += 3) {
    const ids = [indices[index], indices[index + 1], indices[index + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const key = ids[edge] * vertexCount + ids[(edge + 1) % 3];
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  const next = new Map<number, number[]>();
  for (const [key, count] of directed) {
    if (count !== 1) continue;
    const a = Math.floor(key / vertexCount);
    const b = key - a * vertexCount;
    if ((directed.get(b * vertexCount + a) ?? 0) !== 0) continue;
    const list = next.get(a);
    if (list) list.push(b);
    else next.set(a, [b]);
  }
  const used = new Set<string>();
  const loops: number[][] = [];
  for (const [start, outs] of next) {
    for (const first of outs) {
      const mark = `${start}:${first}`;
      if (used.has(mark)) continue;
      const loop = [start];
      let current = first;
      used.add(mark);
      let guard = 0;
      while (current !== start && guard < directed.size + 2) {
        loop.push(current);
        const options = next.get(current) ?? [];
        let follow = -1;
        for (const candidate of options) {
          const step = `${current}:${candidate}`;
          if (!used.has(step)) {
            follow = candidate;
            used.add(step);
            break;
          }
        }
        if (follow < 0) break;
        current = follow;
        guard += 1;
      }
      if (current === start && loop.length >= 3) loops.push(loop);
    }
  }
  if (loops.length === 0) return { positions, indices };
  let extra = 0;
  for (const loop of loops) extra += loop.length;
  log(`capping ${loops.length} boundary loops (${extra} edges)`);
  const nextPositions = new Float32Array((vertexCount + loops.length) * 3);
  nextPositions.set(positions);
  const nextIndices = new Uint32Array(indices.length + extra * 3);
  nextIndices.set(indices);
  let vertex = vertexCount;
  let cursor = indices.length;
  for (const loop of loops) {
    let cx = 0, cy = 0, cz = 0;
    for (const id of loop) {
      cx += positions[id * 3];
      cy += positions[id * 3 + 1];
      cz += positions[id * 3 + 2];
    }
    const scale = 1 / loop.length;
    nextPositions[vertex * 3] = cx * scale;
    nextPositions[vertex * 3 + 1] = cy * scale;
    nextPositions[vertex * 3 + 2] = cz * scale;
    for (let index = 0; index < loop.length; index += 1) {
      const a = loop[index];
      const b = loop[(index + 1) % loop.length];
      nextIndices[cursor] = b;
      nextIndices[cursor + 1] = a;
      nextIndices[cursor + 2] = vertex;
      cursor += 3;
    }
    vertex += 1;
  }
  return { positions: nextPositions, indices: nextIndices };
}

function writeChunk(stream: WriteStream, chunk: string) {
  if (stream.write(chunk)) return Promise.resolve();
  return new Promise<void>((resolve) => stream.once("drain", () => resolve()));
}

async function writeObj(file: string, version: number, mesh: HandoffMesh) {
  const stream = createWriteStream(file);
  const failed = new Promise<never>((_, reject) => stream.once("error", reject));
  const write = (chunk: string) => Promise.race([writeChunk(stream, chunk), failed]);
  await write(`# envelope-inner-skin-v${version}\n`);
  await write("# units feet\n");
  await write("# frame +X east, +Y up, +Z north, origin site model\n");
  const { positions, indices } = mesh;
  let pending = "";
  for (let index = 0; index < positions.length; index += 3) {
    pending += `v ${round6(positions[index])} ${round6(positions[index + 1])} ${round6(positions[index + 2])}\n`;
    if (pending.length > 1_000_000) {
      await write(pending);
      pending = "";
    }
  }
  for (let index = 0; index < indices.length; index += 3) {
    pending += `f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}\n`;
    if (pending.length > 1_000_000) {
      await write(pending);
      pending = "";
    }
  }
  if (pending) await write(pending);
  await Promise.race([
    new Promise<void>((resolve) => stream.end(() => resolve())),
    failed,
  ]);
}

function hashFile(file: string) {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Write the next inner-skin version. Refuses to replace an OBJ that is already there.
 * The manifest always describes this delivery. Earlier OBJ files stay in the folder.
 */
export async function deliverEnvelopeHandoff(root = process.cwd()) {
  const dir = envelopeHandoffDir(root);
  mkdirSync(dir, { recursive: true });
  const versions = listEnvelopeHandoffVersions(root);
  const version = versions.length === 0 ? 1 : versions[versions.length - 1] + 1;
  const fileName = envelopeInnerSkinName(version);
  const objFile = path.join(dir, fileName);
  if (existsSync(objFile)) throw new Error(`Refusing to overwrite ${fileName}.`);

  let mesh: HandoffMesh | null = null;
  let source: EnvelopeHandoffManifest["source"] = "work-in-progress";
  const shell = readFinalDisplayShellBinary();
  if (shell && shell.positions.length / 3 === shell.vertexCount && shell.basis.length === shell.vertexCount) {
    log(`reading work-in-progress shell, ${shell.vertexCount} vertices`);
    mesh = extractInnerSkin(shell);
  }
  if (!mesh) {
    log("work-in-progress inner skin is not available; copying the locked reference stand-in");
    mesh = readStandInMesh();
    source = "stand-in";
  }
  const temporary = `${objFile}.${process.pid}.tmp`;
  let sha256: string;
  try {
    await writeObj(temporary, version, mesh);
    sha256 = await hashFile(temporary);
  } catch (error) {
    if (existsSync(temporary)) unlinkSync(temporary);
    throw error;
  }
  renameSync(temporary, objFile);
  const manifest: EnvelopeHandoffManifest = {
    version,
    date: localDate(),
    status: "provisional",
    units: "feet",
    frame: ENVELOPE_HANDOFF_FRAME,
    triangleCount: mesh.indices.length / 3,
    boundingBox: boundsOf(mesh.positions),
    sha256,
    file: fileName,
    source,
    checks: null,
  };
  const manifestFile = path.join(dir, ENVELOPE_HANDOFF_MANIFEST);
  const manifestTemp = `${manifestFile}.${process.pid}.tmp`;
  writeFileSync(manifestTemp, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(manifestTemp, manifestFile);
  log(`wrote ${ENVELOPE_HANDOFF_DIR}/${fileName} (${source})`);
  return manifest;
}

const entry = process.argv[1]?.replace(/\\/g, "/") ?? "";
if (entry.endsWith("lib/enclosure/envelope-handoff.ts")) {
  deliverEnvelopeHandoff().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
