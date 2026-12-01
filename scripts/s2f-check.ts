import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { booleanVolume, isoMeshToBooleanMesh, loadBooleanKernel } from "@/lib/skill4/boolean-adapter";
import { loadRefinedMeshes } from "@/lib/interpretation/reformation/components";
import { capFaces, writeObj } from "@/lib/interpretation/reformation/extract";
import type { IsoMesh } from "@/lib/scan/isomesh";

const BLOCK = path.join(process.cwd(), "data", "interpretation", "reformed", "studio-block");
const OUT = path.join(BLOCK, "S2f");
const PRIOR = path.join(BLOCK, "S2e");
const LABELS = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"];

type Mesh = { positions: Float32Array; indices: Uint32Array };

function readObj(file: string): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.trim().split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      indices.push(Number(part[1]) - 1, Number(part[2]) - 1, Number(part[3]) - 1);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function asIso(mesh: Mesh): IsoMesh {
  const normals = new Float32Array(mesh.positions.length);
  for (let index = 1; index < normals.length; index += 3) normals[index] = 1;
  return { positions: mesh.positions, indices: mesh.indices, normals, triangles: mesh.indices.length / 3 };
}

function angularity(mesh: Mesh) {
  const { positions, indices } = mesh;
  const faces = indices.length / 3;
  const normals = new Float32Array(faces * 3);
  const area = new Float32Array(faces);
  const use = new Uint8Array(faces);
  let surface = 0;
  for (let face = 0; face < faces; face += 1) {
    const ia = indices[face * 3] * 3;
    const ib = indices[face * 3 + 1] * 3;
    const ic = indices[face * 3 + 2] * 3;
    const nx = (positions[ib + 1] - positions[ia + 1]) * (positions[ic + 2] - positions[ia + 2]) - (positions[ib + 2] - positions[ia + 2]) * (positions[ic + 1] - positions[ia + 1]);
    const ny = (positions[ib + 2] - positions[ia + 2]) * (positions[ic] - positions[ia]) - (positions[ib] - positions[ia]) * (positions[ic + 2] - positions[ia + 2]);
    const nz = (positions[ib] - positions[ia]) * (positions[ic + 1] - positions[ia + 1]) - (positions[ib + 1] - positions[ia + 1]) * (positions[ic] - positions[ia]);
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[face * 3] = nx / length;
    normals[face * 3 + 1] = ny / length;
    normals[face * 3 + 2] = nz / length;
    area[face] = length * 0.5;
    const cy = (positions[ia + 1] + positions[ib + 1] + positions[ic + 1]) / 3;
    if (cy > 1) {
      use[face] = 1;
      surface += area[face];
    }
  }
  const edges = new Map<string, number[]>();
  const add = (a: number, b: number, face: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const list = edges.get(key);
    if (list) list.push(face);
    else edges.set(key, [face]);
  };
  for (let face = 0; face < faces; face += 1) {
    if (!use[face]) continue;
    add(indices[face * 3], indices[face * 3 + 1], face);
    add(indices[face * 3 + 1], indices[face * 3 + 2], face);
    add(indices[face * 3 + 2], indices[face * 3], face);
  }
  let total = 0;
  let sharp = 0;
  let turn = 0;
  for (const [key, at] of edges) {
    if (at.length !== 2) continue;
    const [a, b] = key.split(":").map(Number);
    const length = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
    const dot = normals[at[0] * 3] * normals[at[1] * 3] + normals[at[0] * 3 + 1] * normals[at[1] * 3 + 1] + normals[at[0] * 3 + 2] * normals[at[1] * 3 + 2];
    const angle = Math.acos(Math.min(1, Math.max(-1, dot)));
    total += length;
    if (angle * 180 / Math.PI > 30) sharp += length;
    turn += angle * length;
  }
  return { curvature: surface > 0 ? turn / surface : 0, sharp: total > 0 ? sharp / total : 0 };
}

function concat(meshes: Mesh[]): Mesh {
  let positionCount = 0;
  let indexCount = 0;
  for (const mesh of meshes) {
    positionCount += mesh.positions.length;
    indexCount += mesh.indices.length;
  }
  const positions = new Float32Array(positionCount);
  const indices = new Uint32Array(indexCount);
  let positionCursor = 0;
  let indexCursor = 0;
  let offset = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, positionCursor);
    for (let index = 0; index < mesh.indices.length; index += 1) indices[indexCursor + index] = mesh.indices[index] + offset;
    positionCursor += mesh.positions.length;
    indexCursor += mesh.indices.length;
    offset += mesh.positions.length / 3;
  }
  return { positions, indices };
}

function sections(meshes: Mesh[], openings: { x: number; z: number; clearHeight?: number }[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxY = 0;
  for (const mesh of meshes) {
    for (let index = 0; index < mesh.positions.length; index += 3) {
      minX = Math.min(minX, mesh.positions[index]);
      maxX = Math.max(maxX, mesh.positions[index]);
      minZ = Math.min(minZ, mesh.positions[index + 2]);
      maxZ = Math.max(maxZ, mesh.positions[index + 2]);
      maxY = Math.max(maxY, mesh.positions[index + 1]);
    }
  }
  const planes: { axis: "x" | "z"; value: number }[] = [];
  for (let step = 1; step <= 10; step += 1) {
    planes.push({ axis: "x", value: minX + (maxX - minX) * step / 11 });
    planes.push({ axis: "z", value: minZ + (maxZ - minZ) * step / 11 });
  }
  let connected = 0;
  let total = 0;
  const loose: { axis: string; at: number; x: number; z: number; gap: number; area: number; why: string }[] = [];
  for (const plane of planes) {
    const segments: [number, number, number, number][] = [];
    for (const mesh of meshes) {
      const { positions, indices } = mesh;
      const horizontal = plane.axis === "x" ? 2 : 0;
      const cut = plane.axis === "x" ? 0 : 2;
      for (let face = 0; face < indices.length; face += 3) {
        const ids = [indices[face], indices[face + 1], indices[face + 2]];
        const hits: { u: number; y: number }[] = [];
        for (let edge = 0; edge < 3; edge += 1) {
          const a = ids[edge] * 3;
          const b = ids[(edge + 1) % 3] * 3;
          const ah = positions[a + cut];
          const bh = positions[b + cut];
          if ((ah - plane.value) * (bh - plane.value) > 0 || ah === bh) continue;
          const t = (plane.value - ah) / (bh - ah);
          if (t < -1e-6 || t > 1 + 1e-6) continue;
          hits.push({
            u: positions[a + horizontal] + (positions[b + horizontal] - positions[a + horizontal]) * t,
            y: positions[a + 1] + (positions[b + 1] - positions[a + 1]) * t,
          });
        }
        if (hits.length >= 2) segments.push([hits[0].u, hits[0].y, hits[1].u, hits[1].y]);
      }
    }
    if (!segments.length) continue;
    const cell = 0.5;
    let minU = Infinity;
    let maxU = -Infinity;
    for (const [u0, , u1] of segments) {
      minU = Math.min(minU, u0, u1);
      maxU = Math.max(maxU, u0, u1);
    }
    const u0 = Math.floor(minU / cell) * cell;
    const y0 = -2;
    const nu = Math.max(1, Math.ceil((maxU - u0) / cell));
    const ny = Math.max(1, Math.ceil((maxY + 1 - y0) / cell));
    const solid = new Uint8Array(nu * ny);
    for (let row = 0; row < ny; row += 1) {
      const y = y0 + (row + 0.5) * cell;
      const crossings: number[] = [];
      for (const [a, ay, b, by] of segments) {
        if ((ay - y) * (by - y) > 0 || ay === by) continue;
        const t = (y - ay) / (by - ay);
        crossings.push(a + (b - a) * t);
      }
      crossings.sort((left, right) => left - right);
      const unique: number[] = [];
      for (const crossing of crossings) if (!unique.length || crossing - unique[unique.length - 1] > 0.05) unique.push(crossing);
      for (let pair = 0; pair + 1 < unique.length; pair += 2) {
        const from = Math.max(0, Math.floor((unique[pair] - u0) / cell));
        const to = Math.min(nu - 1, Math.floor((unique[pair + 1] - u0) / cell));
        for (let column = from; column <= to; column += 1) solid[column + nu * row] = 1;
      }
    }
    const seen = new Uint8Array(solid.length);
    for (let index = 0; index < solid.length; index += 1) {
      if (!solid[index] || seen[index]) continue;
      const stack = [index];
      const member = [index];
      seen[index] = 1;
      let touches = false;
      let minRow = Infinity;
      let su = 0;
      let above = 0;
      while (stack.length) {
        const current = stack.pop()!;
        const column = current % nu;
        const row = Math.floor(current / nu);
        const y = y0 + (row + 0.5) * cell;
        if (y <= 0.3) touches = true;
        else above += 1;
        minRow = Math.min(minRow, y);
        su += u0 + (column + 0.5) * cell;
        for (const [du, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nextU = column + du;
          const nextY = row + dy;
          if (nextU < 0 || nextY < 0 || nextU >= nu || nextY >= ny) continue;
          const next = nextU + nu * nextY;
          if (!solid[next] || seen[next]) continue;
          seen[next] = 1;
          stack.push(next);
          member.push(next);
        }
      }
      const area = above * cell * cell;
      if (area < 0.25) continue;
      total += area;
      if (touches) connected += area;
      else {
        const u = su / member.length;
        const gap = Math.max(0, minRow);
        const x = plane.axis === "x" ? plane.value : u;
        const z = plane.axis === "z" ? plane.value : u;
        const near = openings.find((opening) => Math.hypot((opening.x ?? 0) - x, (opening.z ?? 0) - z) < 12 && Math.abs((opening.clearHeight ?? gap) - gap) < 4);
        const why = near ? "door or passage" : gap > 12 ? "high arch" : "exception";
        loose.push({ axis: plane.axis, at: plane.value, x, z, gap, area, why });
      }
    }
  }
  return { share: total > 0 ? connected / total : 1, connected, total, loose };
}

async function main() {
  if (process.env.CHUNK_ONLY === "1") {
    await writeChunk();
    return;
  }
  const catalog = JSON.parse(readFileSync(path.join(OUT, "components.json"), "utf8")) as { components: { number: number; occupancyIds: string[] }[] };
  const openings = JSON.parse(readFileSync(path.join(OUT, "openings.json"), "utf8")) as { openings?: { x: number; z: number; clearHeight?: number }[] };
  const rows = [];
  let withinCurvature = 0;
  for (const label of LABELS) {
    const component = catalog.components.find((item) => item.number === Number(label));
    if (!component) throw new Error(`component ${label} missing`);
    const current = readObj(path.join(OUT, `component-${label}.obj`));
    const prior = readObj(path.join(PRIOR, `component-${label}.obj`));
    const original = angularity(concat(loadRefinedMeshes(component.occupancyIds).map((mesh) => ({ positions: mesh.positions, indices: mesh.indices }))));
    const now = angularity(current);
    const ratio = original.curvature > 0 ? now.curvature / original.curvature : 1;
    if (ratio <= 1.3) withinCurvature += 1;
    const base = await booleanVolume(asIso(prior)) ?? 0;
    const added = (await booleanVolume(asIso(current)) ?? 0) - base;
    const gain = base > 0 ? added / base : 0;
    const row = { component: label, curvature: ratio, sharp: now.sharp, volumeAdded: added, volumeGain: gain, flag: gain > 0.4 ? "over +40%" : "" };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  const meshes = LABELS.map((label) => readObj(path.join(OUT, `component-${label}.obj`)));
  const cut = sections(meshes, openings.openings ?? []);
  console.log(JSON.stringify({ curvatureWithin130: withinCurvature, sharpMax: Math.max(...rows.map((row) => row.sharp)), sectionShare: cut.share, loose: cut.loose.length }));
  for (const piece of cut.loose) console.log(JSON.stringify(piece));
  await writeChunk();
}

async function writeChunk() {
  const wasm = await loadBooleanKernel();
  const files = ["floor.obj", ...LABELS.map((label) => `component-${label}.obj`)];
  let acc: { add: (other: typeof acc) => typeof acc; delete: () => void; status: () => string; getMesh: () => { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array } } | null = null;
  for (const file of files) {
    const mesh = readObj(path.join(OUT, file));
    const piece = wasm.Manifold.ofMesh(new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices }));
    if (piece.status() !== "NoError") throw new Error(`${file} is ${piece.status()}`);
    if (!acc) {
      acc = piece;
      continue;
    }
    const next = acc.add(piece);
    acc.delete();
    piece.delete();
    if (next.status() !== "NoError") throw new Error(`chunk union failed at ${file}: ${next.status()}`);
    acc = next;
  }
  if (!acc) throw new Error("empty chunk");
  const raw = acc.getMesh();
  const stride = raw.numProp;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let vertex = 0; vertex < count; vertex += 1) {
    positions[vertex * 3] = raw.vertProperties[vertex * stride];
    positions[vertex * 3 + 1] = raw.vertProperties[vertex * stride + 1];
    positions[vertex * 3 + 2] = raw.vertProperties[vertex * stride + 2];
  }
  acc.delete();
  let chunk = { positions, indices: raw.triVerts };
  let iso = asIso(chunk);
  if (iso.triangles > 600_000) iso = asIso(capFaces(iso, 600_000, 0.5).mesh);
  const probe = await isoMeshToBooleanMesh(iso);
  const status = probe.status === "ready" ? "manifold" : probe.status;
  probe.mesh?.release();
  if (status === "manifold") await writeObj(path.join(OUT, "chunk.obj"), iso);
  const body = JSON.parse(readFileSync(path.join(OUT, "components.json"), "utf8")) as { chunkFile: string; chunkFaces: number; chunkManifold: string };
  body.chunkFile = "chunk.obj";
  body.chunkFaces = iso.triangles;
  body.chunkManifold = status;
  writeFileSync(path.join(OUT, "components.json"), `${JSON.stringify(body, null, 2)}\n`);
  console.log(JSON.stringify({ chunk: status, faces: iso.triangles }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
