import { createWriteStream } from "node:fs";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { isoMeshToBooleanMesh } from "@/lib/skill4/boolean-adapter";
import { simplifyManifold } from "@/lib/skill4/film-wrap";

const FACE_TARGET = 150_000;

export type ExtractedSurface = {
  mesh: IsoMesh;
  status: string;
  faces: number;
  rawFaces: number;
  simplified: boolean;
};

type Field = {
  values: Float32Array;
  originX: number;
  originY: number;
  originZ: number;
  voxel: number;
  nx: number;
  ny: number;
  nz: number;
};

function sample(field: Field, x: number, y: number, z: number) {
  const fx = (x - field.originX) / field.voxel - 0.5;
  const fy = (y - field.originY) / field.voxel - 0.5;
  const fz = (z - field.originZ) / field.voxel - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const z0 = Math.floor(fz);
  const tx = fx - x0;
  const ty = fy - y0;
  const tz = fz - z0;
  const at = (ix: number, iy: number, iz: number) => {
    const x = Math.min(field.nx - 1, Math.max(0, ix));
    const y = Math.min(field.ny - 1, Math.max(0, iy));
    const z = Math.min(field.nz - 1, Math.max(0, iz));
    return field.values[x + field.nx * (y + field.ny * z)];
  };
  const c00 = at(x0, y0, z0) * (1 - tx) + at(x0 + 1, y0, z0) * tx;
  const c10 = at(x0, y0 + 1, z0) * (1 - tx) + at(x0 + 1, y0 + 1, z0) * tx;
  const c01 = at(x0, y0, z0 + 1) * (1 - tx) + at(x0 + 1, y0, z0 + 1) * tx;
  const c11 = at(x0, y0 + 1, z0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1, z0 + 1) * tx;
  return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
}

export function maxDistanceOutside(field: Field, positions: Float32Array) {
  let max = 0;
  for (let index = 0; index < positions.length; index += 3) {
    const signed = sample(field, positions[index], positions[index + 1], positions[index + 2]);
    if (signed < 0) max = Math.max(max, -signed);
  }
  return max;
}

export async function extractSurface(field: Field, faceTarget = FACE_TARGET, limit?: { minY?: number; maxY?: number; voxel?: number }): Promise<ExtractedSurface> {
  const factory = (await import("manifold-3d")).default;
  const wasm = await factory();
  wasm.setup();
  const voxel = limit?.voxel ?? field.voxel;
  const minY = Math.max(field.originY, limit?.minY ?? field.originY);
  const maxY = Math.min(field.originY + field.ny * field.voxel, limit?.maxY ?? field.originY + field.ny * field.voxel);
  const bounds = {
    min: [field.originX, minY, field.originZ] as [number, number, number],
    max: [field.originX + field.nx * field.voxel, maxY, field.originZ + field.nz * field.voxel] as [number, number, number],
  };
  const solid = wasm.Manifold.levelSet((point) => sample(field, point[0], point[1], point[2]), bounds, voxel, 0);
  const status = solid.status();
  if (status !== "NoError" || solid.isEmpty()) {
    solid.delete();
    return { mesh: { positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), triangles: 0 }, status, faces: 0, rawFaces: 0, simplified: false };
  }
  const raw = solid.getMesh();
  solid.delete();
  const stride = raw.numProp || 3;
  const count = raw.vertProperties.length / stride;
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    positions[index * 3] = raw.vertProperties[index * stride];
    positions[index * 3 + 1] = raw.vertProperties[index * stride + 1];
    positions[index * 3 + 2] = raw.vertProperties[index * stride + 2];
  }
  const indices = Uint32Array.from(raw.triVerts);
  let mesh: IsoMesh = { positions, normals: new Float32Array(positions.length), indices, triangles: indices.length / 3 };
  const rawFaces = mesh.triangles;
  const capped = capFaces(mesh, faceTarget, field.voxel);
  const checked = await isoMeshToBooleanMesh(capped.mesh);
  checked.mesh?.release();
  return { mesh: capped.mesh, status: checked.status === "ready" ? "manifold" : checked.status, faces: capped.mesh.triangles, rawFaces, simplified: capped.simplified };
}

export function capFaces(mesh: IsoMesh, faceTarget: number, voxel: number) {
  let edge = voxel;
  let simplified = false;
  let stuck = 0;
  let passes = 0;
  while (mesh.triangles > faceTarget && stuck < 4 && passes < 8 && edge <= voxel * 16) {
    passes += 1;
    const before = mesh.triangles;
    mesh = simplifyManifold(mesh, edge);
    simplified = true;
    if (mesh.triangles < before) stuck = 0;
    else {
      edge += voxel;
      stuck += 1;
    }
  }
  return { mesh: { ...mesh, triangles: mesh.indices.length / 3 }, simplified };
}

export function writeObj(file: string, mesh: IsoMesh) {
  return new Promise<void>((resolve, reject) => {
    const stream = createWriteStream(file);
    stream.on("error", reject);
    stream.on("finish", () => resolve());
    const { positions, indices } = mesh;
    let chunk = "";
    for (let index = 0; index < positions.length; index += 3) {
      chunk += `v ${positions[index]} ${positions[index + 1]} ${positions[index + 2]}\n`;
      if (chunk.length > 1_000_000) {
        stream.write(chunk);
        chunk = "";
      }
    }
    for (let index = 0; index < indices.length; index += 3) {
      chunk += `f ${indices[index] + 1} ${indices[index + 1] + 1} ${indices[index + 2] + 1}\n`;
      if (chunk.length > 1_000_000) {
        stream.write(chunk);
        chunk = "";
      }
    }
    stream.end(chunk);
  });
}
