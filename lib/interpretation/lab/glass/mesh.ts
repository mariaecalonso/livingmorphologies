import { readFileSync, writeFileSync } from "node:fs";

export type Mesh = {
  positions: Float32Array;
  indices: Uint32Array;
};

export function readObj(file: string): Mesh {
  const text = readFileSync(file, "utf8");
  const positions: number[] = [];
  const indices: number[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i !== text.length && text.charCodeAt(i) !== 10) continue;
    let end = i;
    if (end > start && text.charCodeAt(end - 1) === 13) end -= 1;
    const head = text.charCodeAt(start);
    if (head === 118 && text.charCodeAt(start + 1) === 32) {
      const parts = text.slice(start, end).split(" ");
      positions.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    } else if (head === 102 && text.charCodeAt(start + 1) === 32) {
      const parts = text.slice(start, end).trim().split(/\s+/);
      const ids: number[] = [];
      for (let p = 1; p < parts.length; p += 1) {
        const token = parts[p];
        const slash = token.indexOf("/");
        const raw = slash >= 0 ? token.slice(0, slash) : token;
        const index = Number(raw);
        if (Number.isFinite(index) && index > 0) ids.push(index - 1);
      }
      for (let t = 1; t + 1 < ids.length; t += 1) indices.push(ids[0], ids[t], ids[t + 1]);
    }
    start = i + 1;
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

export function writeObj(file: string, pieces: { name: string; positions: Float32Array; indices: Uint32Array }[]) {
  const lines: string[] = ["# chunk glass", "o glass"];
  let offset = 1;
  for (const piece of pieces) {
    lines.push(`g ${piece.name}`);
    const p = piece.positions;
    for (let i = 0; i < p.length; i += 3) {
      lines.push(`v ${p[i].toFixed(5)} ${p[i + 1].toFixed(5)} ${p[i + 2].toFixed(5)}`);
    }
    const ix = piece.indices;
    for (let i = 0; i < ix.length; i += 3) {
      lines.push(`f ${ix[i] + offset} ${ix[i + 1] + offset} ${ix[i + 2] + offset}`);
    }
    offset += p.length / 3;
  }
  lines.push("");
  writeFileSync(file, lines.join("\n"));
}

export function boundsOf(mesh: Mesh) {
  const p = mesh.positions;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

export type SolidAudit = {
  openEdges: number;
  nonManifoldEdges: number;
  signedVolume: number;
  outward: boolean;
  closed: boolean;
};

/** Every edge shared by two oppositely wound faces, and a positive signed volume. */
export function auditSolid(positions: Float32Array, indices: Uint32Array): SolidAudit {
  const uses = new Map<number, number>();
  const count = positions.length / 3;
  let openEdges = 0;
  let nonManifoldEdges = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      if (a === b) {
        nonManifoldEdges += 1;
        continue;
      }
      const low = a < b ? a : b;
      const high = a < b ? b : a;
      const key = low * count + high;
      const delta = a < b ? 1 : 65536;
      uses.set(key, (uses.get(key) ?? 0) + delta);
    }
  }
  for (const flag of uses.values()) {
    const forward = flag & 65535;
    const back = flag >>> 16;
    const sum = forward + back;
    if (sum === 2 && forward === 1 && back === 1) continue;
    if (sum === 1) openEdges += 1;
    else nonManifoldEdges += 1;
  }
  let volume = 0;
  const p = positions;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    volume += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]);
    volume -= p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]);
    volume += p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  volume /= 6;
  const closed = openEdges === 0 && nonManifoldEdges === 0 && indices.length > 0;
  return { openEdges, nonManifoldEdges, signedVolume: volume, outward: volume > 0, closed };
}

export function flipFaces(indices: Uint32Array) {
  for (let i = 0; i < indices.length; i += 3) {
    const swap = indices[i + 1];
    indices[i + 1] = indices[i + 2];
    indices[i + 2] = swap;
  }
}
