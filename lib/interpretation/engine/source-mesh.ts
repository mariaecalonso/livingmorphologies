import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { finalClusterMeshPath } from "@/lib/skill4/final-cluster-placement";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { poseFinishedMesh, type PlacedCluster } from "@/lib/skill5/placed-cluster";

export type PlacedSourceMesh = {
  occupancyId: string;
  zoneId: string;
  positions: Float32Array;
  indices: Uint32Array;
};

function unpackFloats(value: string) {
  const binary = Buffer.from(value, "base64");
  return new Float32Array(binary.buffer, binary.byteOffset, Math.floor(binary.byteLength / 4));
}

function readStoredMesh(programId: string, clusterId: string) {
  const finalCluster = finalClusterMeshPath(programId, clusterId);
  const finished = path.join(process.cwd(), "data", "skill4", "finished", programId, `${clusterId.replaceAll(":", "__")}.json`);
  const file = existsSync(finalCluster) ? finalCluster : finished;
  if (!existsSync(file)) return null;
  const body = JSON.parse(readFileSync(file, "utf8")) as { mesh?: { positions?: string; indices?: string } };
  if (!body.mesh?.positions || !body.mesh.indices) return null;
  const indexBytes = Buffer.from(body.mesh.indices, "base64");
  return {
    positions: unpackFloats(body.mesh.positions),
    indices: new Uint32Array(indexBytes.buffer, indexBytes.byteOffset, Math.floor(indexBytes.byteLength / 4)),
  };
}

/** Read-only posed A07 mesh. Does not write a copy and does not modify the assembly. */
export function readPlacedMesh(occupancyId: string): PlacedSourceMesh | null {
  const assembly = selectedClusterAssembly();
  if (!assembly) return null;
  const record = assembly.occupancy.find((item) => item.occupancyId === occupancyId);
  if (!record) return null;
  const stored = readStoredMesh(record.programId, record.finishedClusterId);
  if (!stored) return null;
  return {
    occupancyId,
    zoneId: record.zoneId,
    positions: poseFinishedMesh(stored.positions, record.transform),
    indices: stored.indices,
  };
}

export function placedOccupancy(): readonly PlacedCluster[] {
  return selectedClusterAssembly()?.occupancy ?? [];
}
