import { readFileSync, writeFileSync } from "node:fs";
import { signedMeshVolume } from "../lib/skill4/compact-measures";
import { smoothStitchedSurface } from "../lib/skill4/film-wrap";
import type { IsoMesh } from "../lib/scan/isomesh";

function unpack(packed: { triangles: number; positions: string; normals: string; indices: string }): IsoMesh {
  const view = (value: string, kind: Float32ArrayConstructor | Uint32ArrayConstructor) => {
    const binary = Buffer.from(value, "base64");
    return new kind(binary.buffer, binary.byteOffset, binary.byteLength / kind.BYTES_PER_ELEMENT);
  };
  return {
    triangles: packed.triangles,
    positions: view(packed.positions, Float32Array) as Float32Array,
    normals: view(packed.normals, Float32Array) as Float32Array,
    indices: view(packed.indices, Uint32Array) as Uint32Array,
  };
}

function pack(mesh: IsoMesh) {
  const bytes = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
  return { triangles: mesh.triangles, positions: bytes(mesh.positions), normals: bytes(mesh.normals), indices: bytes(mesh.indices) };
}

function census(mesh: IsoMesh) {
  const edges = new Map<string, number>();
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const ids = [mesh.indices[triangle], mesh.indices[triangle + 1], mesh.indices[triangle + 2]];
    for (let edge = 0; edge < 3; edge += 1) {
      const a = ids[edge];
      const b = ids[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  let nonManifold = 0;
  edges.forEach((uses) => {
    if (uses === 1) open += 1;
    else if (uses !== 2) nonManifold += 1;
  });
  return { open, nonManifold };
}

for (const role of ["medium", "cross"]) {
  const file = `data/skill4/experiments/distance-field/${role}-0.5.json`;
  const body = JSON.parse(readFileSync(file, "utf8"));
  const distance = unpack(body.distance);
  const started = Date.now();
  const smooth = smoothStitchedSurface(distance, 0.5, 8);
  const ms = Date.now() - started;
  body.smooth = pack(smooth);
  writeFileSync(file, JSON.stringify(body));
  let sum = 0;
  let max = 0;
  for (let index = 0; index < distance.positions.length; index += 3) {
    const move = Math.hypot(distance.positions[index] - smooth.positions[index], distance.positions[index + 1] - smooth.positions[index + 1], distance.positions[index + 2] - smooth.positions[index + 2]);
    sum += move;
    if (move > max) max = move;
  }
  console.log(JSON.stringify({
    id: body.id,
    ms,
    triangles: smooth.triangles,
    stitchedVolume: Number(signedMeshVolume(distance).toFixed(1)),
    smoothedVolume: Number(signedMeshVolume(smooth).toFixed(1)),
    meanMove: Number((sum / (distance.positions.length / 3)).toFixed(3)),
    maxMove: Number(max.toFixed(3)),
    ...census(smooth),
  }));
}
