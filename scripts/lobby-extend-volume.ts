/**
 * Provisional EXTEND: a volumetric overhead across the three lobby pockets.
 * The stored void sets the domain. The refined crowns set the outer form.
 * A02 protected air is left open. The earlier experiments are not replaced.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { readAtlasIntent } from "@/lib/interpretation/pipeline/compile";
import { entersHabitableEnvelope } from "@/lib/interpretation/pipeline/constraint-geometry";

const VOID_FILE = "data/skill5/.void-cache/098f48dc5827c19f42f836eccc256976d0cd0564.json";
const POCKET_FILE = "C:/Users/renat/AppData/Local/Temp/lobby-resolution/pockets.json";
const PREVIEW = "C:/Users/renat/AppData/Local/Temp/lobby-extend";
const RECORD = "data/interpretation/lobby-extend-volume-provisional.json";
const LOBBY = ["occ-z15--1", "occ-z15--3", "occ-z15--5", "occ-z15--1h"];
const SPACES = ["P3", "P4", "P9"];
const CELL = 6;
const STEP = 2.4;

function floats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function indicesOf(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Uint32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}
function key(ix: number, iy: number, iz: number) {
  return `${ix},${iy},${iz}`;
}
function pointInRing(x: number, z: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi) inside = !inside;
  }
  return inside;
}

function writeMeshes(file: string, meshes: { name: string; positions: Float32Array; indices: Uint32Array }[]) {
  let bytes = 4;
  for (const mesh of meshes) {
    const nameBytes = Buffer.byteLength(mesh.name);
    bytes += 16 + nameBytes + (4 - (nameBytes % 4)) % 4 + mesh.positions.byteLength + mesh.indices.byteLength;
  }
  const out = Buffer.alloc(bytes);
  out.writeUInt32LE(meshes.length, 0);
  let cursor = 4;
  for (const mesh of meshes) {
    const name = Buffer.from(mesh.name);
    out.writeUInt32LE(name.length, cursor);
    out.writeUInt32LE(mesh.positions.length / 3, cursor + 4);
    out.writeUInt32LE(mesh.indices.length, cursor + 8);
    out.writeUInt32LE(0, cursor + 12);
    cursor += 16;
    name.copy(out, cursor);
    cursor += name.length + (4 - (name.length % 4)) % 4;
    Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength).copy(out, cursor);
    cursor += mesh.positions.byteLength;
    Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength).copy(out, cursor);
    cursor += mesh.indices.byteLength;
  }
  writeFileSync(file, out);
}

async function main() {
  const intent = readAtlasIntent("private-staff-lobby:protect-volume");
  const volumes = intent.subjects.protectedVolumes.filter((volume) => volume.polygon && volume.polygon.length >= 3 && volume.minY != null && volume.maxY != null);
  console.log("protected", volumes.map((volume) => `${volume.zoneIds[0]} y ${volume.minY}-${volume.maxY}`).join(" | "));
  const pockets = (JSON.parse(readFileSync(POCKET_FILE, "utf8")) as { pockets: { id: string; ring: number[][] }[] }).pockets
    .filter((pocket) => SPACES.includes(pocket.id));
  const crowns: { x: number; y: number; z: number; nx: number; ny: number; nz: number; id: string }[] = [];
  const crownHash = new Map<string, number[]>();
  const display: { name: string; positions: Float32Array; indices: Uint32Array; moved: Float32Array }[] = [];
  for (const id of LOBBY) {
    const part = readSmoothedPart(id);
    const positions = floats(part.positions);
    const indices = indicesOf(part.indices);
    display.push({ name: id, positions, indices, moved: new Float32Array(positions) });
    for (let triangle = 0; triangle < indices.length; triangle += 24) {
      const a = indices[triangle] * 3;
      const b = indices[triangle + 1] * 3;
      const c = indices[triangle + 2] * 3;
      const ax = positions[a]; const ay = positions[a + 1]; const az = positions[a + 2];
      const bx = positions[b]; const by = positions[b + 1]; const bz = positions[b + 2];
      const cx = positions[c]; const cy = positions[c + 1]; const cz = positions[c + 2];
      const x = (ax + bx + cx) / 3;
      const y = (ay + by + cy) / 3;
      const z = (az + bz + cz) / 3;
      let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const span = Math.hypot(nx, ny, nz);
      if (span < 1e-6 || ny / span < 0.42 || y < 8) continue;
      nx /= span; ny /= span; nz /= span;
      const index = crowns.length;
      crowns.push({ x, y, z, nx, ny, nz, id });
      const bucket = key(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
      const list = crownHash.get(bucket);
      if (list) list.push(index);
      else crownHash.set(bucket, [index]);
    }
  }
  const body = JSON.parse(readFileSync(VOID_FILE, "utf8")) as { voidMesh: { positions: string; indices: string } };
  const voidPositions = floats(body.voidMesh.positions);
  const voidIndices = indicesOf(body.voidMesh.indices);
  const voidHash = new Map<string, number[]>();
  for (let triangle = 0; triangle < voidIndices.length; triangle += 3) {
    const a = voidIndices[triangle] * 3;
    const b = voidIndices[triangle + 1] * 3;
    const c = voidIndices[triangle + 2] * 3;
    const x = (voidPositions[a] + voidPositions[b] + voidPositions[c]) / 3;
    const y = (voidPositions[a + 1] + voidPositions[b + 1] + voidPositions[c + 1]) / 3;
    const z = (voidPositions[a + 2] + voidPositions[b + 2] + voidPositions[c + 2]) / 3;
    if (x < -60 || x > 70 || z < -590 || z > -400 || y < 8 || y > 32) continue;
    const bucket = key(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
    const list = voidHash.get(bucket);
    if (list) list.push(triangle);
    else voidHash.set(bucket, [triangle]);
  }

  function voidOverhead(x: number, z: number) {
    const ix = Math.floor(x / CELL);
    const iz = Math.floor(z / CELL);
    for (let dx = -2; dx <= 2; dx += 1) {
      for (let dy = 2; dy <= 5; dy += 1) {
        for (let dz = -2; dz <= 2; dz += 1) {
          const list = voidHash.get(key(ix + dx, dy, iz + dz));
          if (!list) continue;
          for (const triangle of list) {
            const y = (voidPositions[voidIndices[triangle] * 3 + 1] + voidPositions[voidIndices[triangle + 1] * 3 + 1] + voidPositions[voidIndices[triangle + 2] * 3 + 1]) / 3;
            const vx = (voidPositions[voidIndices[triangle] * 3] + voidPositions[voidIndices[triangle + 1] * 3] + voidPositions[voidIndices[triangle + 2] * 3]) / 3;
            const vz = (voidPositions[voidIndices[triangle] * 3 + 2] + voidPositions[voidIndices[triangle + 1] * 3 + 2] + voidPositions[voidIndices[triangle + 2] * 3 + 2]) / 3;
            if (Math.hypot(vx - x, vz - z) < 9 && y >= 14 && y <= 32) return true;
          }
        }
      }
    }
    return false;
  }
  function crownAt(x: number, z: number) {
    let weight = 0;
    let elevation = 0;
    let thickness = 0;
    const ix = Math.floor(x / CELL);
    const iz = Math.floor(z / CELL);
    for (let dx = -5; dx <= 5; dx += 1) {
      for (let dy = -1; dy <= 3; dy += 1) {
        for (let dz = -5; dz <= 5; dz += 1) {
          const list = crownHash.get(key(ix + dx, 2 + dy, iz + dz));
          if (!list) continue;
          for (const index of list) {
            const crown = crowns[index];
            const dxp = x - crown.x;
            const dzp = z - crown.z;
            const plan = Math.hypot(dxp, dzp);
            if (plan > 36 || plan < 0.5) continue;
            const facing = (crown.nx * dxp + crown.nz * dzp) / plan;
            if (facing < 0.04) continue;
            const predicted = crown.y - (crown.nx * dxp + crown.nz * dzp) / Math.max(0.35, crown.ny);
            if (Math.abs(predicted - crown.y) > 6) continue;
            const influence = facing / (plan * plan + 24);
            weight += influence;
            elevation += influence * predicted;
            const local = crown.ny > 0.7 ? 2.2 : 3.6;
            thickness += influence * local;
          }
        }
      }
    }
    if (weight < 1e-6) return null;
    return { elevation: elevation / weight, thickness: Math.max(1.6, Math.min(4.2, thickness / weight)) };
  }

  const x0 = -48;
  const z0 = -574;
  const nx = 44;
  const nz = 68;
  const slot = new Int32Array(nx * nz);
  slot.fill(-1);
  const positions: number[] = [];
  let columns = 0;
  for (let ix = 0; ix < nx; ix += 1) {
    for (let iz = 0; iz < nz; iz += 1) {
      const x = x0 + ix * STEP;
      const z = z0 + iz * STEP;
      const inside = pockets.some((pocket) => pointInRing(x, z, pocket.ring));
      const near = pockets.some((pocket) => {
        let best = Infinity;
        for (let i = 0, j = pocket.ring.length - 1; i < pocket.ring.length; j = i, i += 1) {
          const ax = pocket.ring[j][0];
          const az = pocket.ring[j][1];
          const bx = pocket.ring[i][0];
          const bz = pocket.ring[i][1];
          const abx = bx - ax;
          const abz = bz - az;
          const t = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / (abx * abx + abz * abz + 1e-12)));
          best = Math.min(best, Math.hypot(x - (ax + abx * t), z - (az + abz * t)));
        }
        return best <= 6;
      });
      if (!inside && !near) continue;
      if (!voidOverhead(x, z)) continue;
      const form = crownAt(x, z);
      if (!form) continue;
      let inner = form.elevation - form.thickness * 0.42;
      let outer = form.elevation + form.thickness * 0.7;
      for (const volume of volumes) {
        if (entersHabitableEnvelope({ x, y: (volume.minY ?? 0) + 0.1, z }, volume)) inner = Math.max(inner, volume.maxY ?? inner);
      }
      if (outer < inner + 1.5) outer = inner + 1.5;
      if (inner < 12 || outer > 30) continue;
      if (volumes.some((volume) => entersHabitableEnvelope({ x, y: (inner + outer) / 2, z }, volume))) continue;
      slot[ix * nz + iz] = positions.length / 3;
      positions.push(x, inner, z, x, outer, z);
      columns += 1;
    }
  }
  console.log("columns", columns);
  const indices: number[] = [];
  const at = (ix: number, iz: number, layer: number) => {
    const id = slot[ix * nz + iz];
    return id < 0 ? -1 : id + layer;
  };
  for (let ix = 0; ix < nx - 1; ix += 1) {
    for (let iz = 0; iz < nz - 1; iz += 1) {
      const a0 = at(ix, iz, 0);
      const b0 = at(ix + 1, iz, 0);
      const c0 = at(ix + 1, iz + 1, 0);
      const d0 = at(ix, iz + 1, 0);
      if (a0 < 0 || b0 < 0 || c0 < 0 || d0 < 0) continue;
      const a1 = a0 + 1;
      const b1 = b0 + 1;
      const c1 = c0 + 1;
      const d1 = d0 + 1;
      indices.push(a0, d0, c0, a0, c0, b0, a1, b1, c1, a1, c1, d1);
      if (at(ix - 1, iz, 0) < 0) indices.push(a0, a1, d1, a0, d1, d0);
      if (at(ix + 2, iz, 0) < 0) indices.push(b0, c0, c1, b0, c1, b1);
      if (at(ix, iz - 1, 0) < 0) indices.push(a0, b0, b1, a0, b1, a1);
      if (at(ix, iz + 2, 0) < 0) indices.push(d0, d1, c1, d0, c1, c0);
    }
  }
  for (let pass = 0; pass < 2; pass += 1) {
    const next = positions.slice();
    for (let ix = 1; ix < nx - 1; ix += 1) {
      for (let iz = 1; iz < nz - 1; iz += 1) {
        const id = slot[ix * nz + iz];
        if (id < 0) continue;
        let inner = 0;
        let outer = 0;
        let count = 0;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const other = slot[(ix + dx) * nz + (iz + dz)];
          if (other < 0) continue;
          inner += positions[other * 3 + 1];
          outer += positions[(other + 1) * 3 + 1];
          count += 1;
        }
        if (count < 2) continue;
        next[id * 3 + 1] = positions[id * 3 + 1] * 0.72 + (inner / count) * 0.28;
        next[(id + 1) * 3 + 1] = positions[(id + 1) * 3 + 1] * 0.72 + (outer / count) * 0.28;
      }
    }
    positions.splice(0, positions.length, ...next);
  }
  for (let ix = 0; ix < nx; ix += 1) {
    for (let iz = 0; iz < nz; iz += 1) {
      const id = slot[ix * nz + iz];
      if (id < 0) continue;
      const x = positions[id * 3];
      const z = positions[id * 3 + 2];
      for (const volume of volumes) {
        if (entersHabitableEnvelope({ x, y: positions[id * 3 + 1] - 0.05, z }, volume)) {
          positions[id * 3 + 1] = volume.maxY ?? positions[id * 3 + 1];
        }
      }
      if (positions[(id + 1) * 3 + 1] < positions[id * 3 + 1] + 1.5) positions[(id + 1) * 3 + 1] = positions[id * 3 + 1] + 1.5;
    }
  }

  let attached = 0;
  let maxAttach = 0;
  for (const mesh of display) {
    const normals = new Float32Array(mesh.positions.length);
    const counts = new Float32Array(mesh.positions.length / 3);
    for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
      const a = mesh.indices[triangle] * 3;
      const b = mesh.indices[triangle + 1] * 3;
      const c = mesh.indices[triangle + 2] * 3;
      const ux = mesh.positions[b] - mesh.positions[a];
      const uy = mesh.positions[b + 1] - mesh.positions[a + 1];
      const uz = mesh.positions[b + 2] - mesh.positions[a + 2];
      const vx = mesh.positions[c] - mesh.positions[a];
      const vy = mesh.positions[c + 1] - mesh.positions[a + 1];
      const vz = mesh.positions[c + 2] - mesh.positions[a + 2];
      const nxv = uy * vz - uz * vy;
      const nyv = uz * vx - ux * vz;
      const nzv = ux * vy - uy * vx;
      normals[a] += nxv; normals[a + 1] += nyv; normals[a + 2] += nzv;
      normals[b] += nxv; normals[b + 1] += nyv; normals[b + 2] += nzv;
      normals[c] += nxv; normals[c + 1] += nyv; normals[c + 2] += nzv;
      counts[mesh.indices[triangle]] += 1;
      counts[mesh.indices[triangle + 1]] += 1;
      counts[mesh.indices[triangle + 2]] += 1;
    }
    for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += 1) {
      if (counts[vertex] === 0) continue;
      const span = Math.hypot(normals[vertex * 3], normals[vertex * 3 + 1], normals[vertex * 3 + 2]) || 1;
      const nyv = normals[vertex * 3 + 1] / span;
      if (nyv < 0.28) continue;
      const x = mesh.positions[vertex * 3];
      const y = mesh.positions[vertex * 3 + 1];
      const z = mesh.positions[vertex * 3 + 2];
      const ix = Math.round((x - x0) / STEP);
      const iz = Math.round((z - z0) / STEP);
      if (ix < 1 || iz < 1 || ix >= nx - 1 || iz >= nz - 1) continue;
      const id = slot[ix * nz + iz];
      if (id < 0) continue;
      const outer = positions[(id + 1) * 3 + 1];
      const shift = outer - y;
      if (shift < 0.15 || shift > 2.6) continue;
      const nextY = y + shift;
      if (volumes.some((volume) => entersHabitableEnvelope({ x, y: nextY, z }, volume))) continue;
      mesh.moved[vertex * 3 + 1] = nextY;
      attached += 1;
      maxAttach = Math.max(maxAttach, shift);
    }
  }
  console.log("attached", attached, "max", maxAttach.toFixed(2));

  mkdirSync(PREVIEW, { recursive: true });
  writeMeshes(`${PREVIEW}/original.bin`, display.map((mesh) => ({ name: mesh.name, positions: mesh.positions, indices: mesh.indices })));
  writeMeshes(`${PREVIEW}/scene.bin`, display.map((mesh) => ({ name: mesh.name, positions: mesh.moved, indices: mesh.indices })));
  writeMeshes(`${PREVIEW}/arch.bin`, [{ name: "overhead", positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }]);
  writeFileSync(RECORD, JSON.stringify({
    contract: "lobby-extend-volume-provisional-v1",
    status: "provisional",
    approved: false,
    acceptedModel: false,
    operation: "EXTEND",
    domain: "Plan points inside the three measured lobby pockets where the stored void has an overhead surface. The void is not copied.",
    form: "Inner and outer elevations follow the surrounding refined crown planes. Thickness is larger beside a steep crown and at least 1.5 ft.",
    protected: volumes.map((volume) => ({ zoneIds: volume.zoneIds, minY: volume.minY, maxY: volume.maxY })),
    measurement: { columns, triangles: indices.length / 3, attachedVertices: attached, maxAttachmentFt: Number(maxAttach.toFixed(2)) },
    assumptions: [
      "The three largest measured open floors are the lobby pockets.",
      "A soffit inside an A02 zone is held at that zone's maxY. Air below maxY stays open.",
      "DEVELOP moves only upward-facing vertices onto the outer surface, and only when the move is between 0.15 and 2.6 ft.",
      "This is not registered with A03. The void cache is not rewritten.",
    ],
  }, null, 2));
  console.log("triangles", indices.length / 3);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
