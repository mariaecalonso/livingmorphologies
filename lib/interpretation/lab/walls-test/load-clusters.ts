import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath } from "../../../skill4/final-cluster-placement";
import { readClusterAssembly } from "../../../skill5/cluster-assemblies";
import { poseFinishedMesh, type ClusterSitePose } from "../../../skill5/placed-cluster";

export type Mesh = { positions: Float32Array; indices: Uint32Array };

function floatsFrom(value: string) {
  const binary = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(binary.byteLength);
  Buffer.from(copy).set(binary);
  return new Float32Array(copy);
}

function indicesFrom(value: string) {
  const binary = Buffer.from(value, "base64");
  const copy = new ArrayBuffer(binary.byteLength - (binary.byteLength % 4));
  Buffer.from(copy).set(binary.subarray(0, copy.byteLength));
  return new Uint32Array(copy);
}

/** Original finished-cluster mesh, posed on the site. Not the smoothed stage mesh. */
export function loadPosedCluster(occupancyId: string): Mesh & { poseY: number } {
  const assembly = readClusterAssembly("A07");
  if (!assembly) throw new Error("A07 is not in cluster-assemblies.json");
  const record = assembly.occupancy.find((item) => item.occupancyId === occupancyId);
  if (!record) throw new Error(`A07 has no ${occupancyId}`);
  const file = finalClusterMeshPath(record.programId, record.finishedClusterId);
  const finished = path.join(process.cwd(), "data", "skill4", "finished", record.programId, `${record.finishedClusterId.replaceAll(":", "__")}.json`);
  const used = existsSync(file) ? file : finished;
  const body = JSON.parse(readFileSync(used, "utf8")) as { mesh?: { positions?: string; indices?: string } };
  if (!body.mesh?.positions || !body.mesh.indices) throw new Error(`${occupancyId} has no mesh`);
  const positions = poseFinishedMesh(floatsFrom(body.mesh.positions), record.transform as ClusterSitePose);
  return { positions, indices: indicesFrom(body.mesh.indices), poseY: record.transform.y };
}

export function mergeMeshes(meshes: Mesh[]): Mesh {
  let vertexCount = 0;
  let indexCount = 0;
  for (const mesh of meshes) {
    vertexCount += mesh.positions.length / 3;
    indexCount += mesh.indices.length;
  }
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  let vertex = 0;
  let index = 0;
  for (const mesh of meshes) {
    const base = vertex;
    positions.set(mesh.positions, vertex * 3);
    vertex += mesh.positions.length / 3;
    for (let i = 0; i < mesh.indices.length; i += 1) indices[index++] = base + mesh.indices[i];
  }
  return { positions, indices };
}
