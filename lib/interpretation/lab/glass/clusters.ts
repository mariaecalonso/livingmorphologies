import { readFileSync } from "node:fs";
import path from "node:path";
import { chunkById } from "@/lib/interpretation/lab/read-chunks";
import { poseFinishedMesh, type ClusterSitePose } from "@/lib/skill5/placed-cluster";

export type ClusterFootprint = {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
};

type Occupancy = {
  occupancyId?: string;
  programId?: string;
  finishedClusterId?: string;
  transform?: ClusterSitePose;
};

/** Plan box of each placed cluster. One mesh is decoded at a time and then dropped. */
export function clusterFootprints(chunkId: string, log?: (message: string) => void): ClusterFootprint[] {
  const chunk = chunkById(chunkId);
  if (!chunk) throw new Error(`No chunk is named ${chunkId}.`);
  const wanted = new Set(chunk.clusterIds);
  const document = JSON.parse(readFileSync(path.join(process.cwd(), "data", "skill5", "cluster-assemblies.json"), "utf8")) as {
    selectedAssemblyId?: string;
    assemblies?: { assemblyId?: string; occupancy?: Occupancy[] }[];
  };
  const assembly = document.assemblies?.find((item) => item.assemblyId === document.selectedAssemblyId) ?? document.assemblies?.[0];
  const rows = (assembly?.occupancy ?? []).filter((item) => item.occupancyId && wanted.has(item.occupancyId) && item.transform && item.programId && item.finishedClusterId);
  const footprints: ClusterFootprint[] = [];
  for (const row of rows) {
    log?.(`cluster ${row.occupancyId}`);
    const file = path.join(process.cwd(), "data", "skill4", "final-clusters", row.programId!, `${row.finishedClusterId!.replaceAll(":", "__")}.json`);
    const text = readFileSync(file, "utf8");
    const encoded = text.match(/"positions":"([^"]+)"/)?.[1];
    if (!encoded) throw new Error(`${row.occupancyId} has no mesh positions.`);
    const binary = Buffer.from(encoded, "base64");
    const values = new Float32Array(Math.floor(binary.byteLength / 4));
    Buffer.from(values.buffer).set(binary.subarray(0, values.byteLength));
    const posed = poseFinishedMesh(values, row.transform!);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let index = 0; index < posed.length; index += 3) {
      const x = posed[index];
      const z = posed[index + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    footprints.push({ id: row.occupancyId!, minX, maxX, minZ, maxZ });
  }
  if (footprints.length === 0) throw new Error(`${chunkId} has no placed clusters.`);
  return footprints;
}

/** Nearest cluster in plan. Distance is zero when the point lies in the footprint. */
export function clusterTouching(footprints: ClusterFootprint[], x: number, z: number) {
  let id = "";
  let distanceFt = Infinity;
  for (const box of footprints) {
    const dx = x < box.minX ? box.minX - x : x > box.maxX ? x - box.maxX : 0;
    const dz = z < box.minZ ? box.minZ - z : z > box.maxZ ? z - box.maxZ : 0;
    const distance = Math.hypot(dx, dz);
    if (distance < distanceFt - 1e-6 || (Math.abs(distance - distanceFt) <= 1e-6 && box.id < id)) {
      distanceFt = distance;
      id = box.id;
    }
  }
  return { id, distanceFt };
}
