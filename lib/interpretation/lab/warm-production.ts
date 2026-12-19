/**
 * Pull published interpretation gzip copies into memory when the serverless
 * disk does not carry the tracked research files.
 */
import { INTERPRETATION_STATIC_PREFIX, readTrackedOrStaticAsync, repoRelative } from "@/lib/production-files";
import { readClusterAssembly, selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { readBoundaryIdentity } from "./load-boundary";
import { readChunkCatalogue } from "./read-chunks";
import type { ChunkRecord, StageRecord } from "./types";

const LAB_FILES = [
  "data/interpretation/lab/chunks.json",
  "data/interpretation/lab/boundary-config.json",
  "data/interpretation/lab/building-footprints.json",
  "data/skill5/cluster-assemblies.json",
  "data/skill5/.void-cache/098f48dc5827c19f42f836eccc256976d0cd0564.json",
  "data/skill5/.void-cache/pose-76e5e96f15f6be6cabef9435648d78450203ea9b.json",
] as const;

async function warmRelative(relative: string) {
  await readTrackedOrStaticAsync(relative, INTERPRETATION_STATIC_PREFIX).catch(() => null);
}

export async function warmInterpretationLab() {
  await Promise.all(LAB_FILES.map((relative) => warmRelative(relative)));
  try {
    const identity = readBoundaryIdentity();
    if (identity.path) await warmRelative(repoRelative(identity.path));
  } catch {
    /* Boundary identity is optional for catalogue reads. */
  }
}

function clusterMeshRelative(programId: string, clusterId: string) {
  return `data/skill4/final-clusters/${programId}/${clusterId.replaceAll(":", "__")}.json`;
}

export async function warmChunkStage(chunk: ChunkRecord, stage: StageRecord | null) {
  await warmInterpretationLab();
  if (chunk.skinGhost) await warmRelative(repoRelative(chunk.skinGhost));
  if (stage?.mesh) await warmRelative(repoRelative(stage.mesh));
  const assembly = selectedClusterAssembly() ?? readClusterAssembly("A07");
  if (!assembly) return;
  const wanted = new Set(chunk.clusterIds);
  await Promise.all(assembly.occupancy.flatMap((record) => {
    if (!wanted.has(record.occupancyId) || !record.programId || !record.finishedClusterId) return [];
    return [warmRelative(clusterMeshRelative(record.programId, record.finishedClusterId))];
  }));
}

export async function warmChunkCatalogueMeshes() {
  await warmInterpretationLab();
  const catalogue = readChunkCatalogue();
  await Promise.all(catalogue.chunks.flatMap((chunk) => {
    if (/legacy/i.test(chunk.id)) return [];
    const stage = [...chunk.stages].reverse().find((item) => item.mesh) ?? null;
    return [warmChunkStage(chunk, stage)];
  }));
}

export async function warmDrawingProduction() {
  await warmInterpretationLab();
  await Promise.all([
    warmRelative("data/interpretation/smoothed-morphology.json"),
    warmRelative("data/interpretation/room-locations.json"),
    warmRelative("data/interpretation/spaces-draft.json"),
    warmRelative("data/interpretation/lab/chunk-1-final/manifest.json"),
    warmRelative("data/interpretation/lab/chunk-2-final/manifest.json"),
    warmRelative("data/interpretation/lab/chunk-3-final/manifest.json"),
  ]);
  const { readFinalManifest, chunkFinalManifestPath } = await import("@/lib/slicing/chunk-final-model");
  await Promise.all(["chunk-1", "chunk-2", "chunk-3"].flatMap((chunkId) => {
    try {
      return readFinalManifest(chunkFinalManifestPath(chunkId)).map((piece) => warmRelative(repoRelative(piece.file)));
    } catch {
      return [];
    }
  }));
}

export async function warmEnclosureDisplayMeshes() {
  await warmRelative("data/skill5/cluster-assemblies.json");
  const assembly = selectedClusterAssembly();
  if (!assembly) return;
  await Promise.all(assembly.occupancy.flatMap((record) => {
    if (!record.programId || !record.finishedClusterId) return [];
    return [warmRelative(clusterMeshRelative(record.programId, record.finishedClusterId))];
  }));
}
