import { NextResponse } from "next/server";
import { buildStudyArrangements, STUDY_CLUSTERS, type AxisBounds, type StudyRole } from "@/lib/interpretation/study-arrangements";
import { loadFinishedOccupancyMesh, posedAnalysisPositions } from "@/lib/interpretation/selected-assembly";
import { readDevelopmentCheckpoint } from "@/lib/skill5/development-checkpoint";

export const dynamic = "force-dynamic";

type ClusterPayload = {
  role: StudyRole;
  programId: string;
  clusterId: string;
  span: [number, number, number];
  indices: string;
  positions: Record<"compact" | "spatial" | "terraced", string>;
};

let cache: { production: "no-source"; clusters: ClusterPayload[]; arrangements: ReturnType<typeof buildStudyArrangements> } | null = null;

function encode(data: ArrayBufferView) {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

function boundsOf(positions: Float32Array): AxisBounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[index + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  return { min, max };
}

export async function GET() {
  try {
    const checkpoint = readDevelopmentCheckpoint();
    if (checkpoint.selectedAssemblyId) {
      return NextResponse.json({
        production: "selected",
        assemblyId: checkpoint.selectedAssemblyId,
        arrangements: null,
      }, { headers: { "Cache-Control": "no-store" } });
    }
    if (!cache) {
      const loaded = STUDY_CLUSTERS.map((cluster) => {
        const mesh = loadFinishedOccupancyMesh(cluster.programId, cluster.clusterId);
        if (!mesh) throw new Error(`${cluster.clusterId} has no finished mesh.`);
        const identity = posedAnalysisPositions(mesh.positions, { x: 0, y: 0, z: 0, rotationY: 0 });
        return { cluster, mesh, identity, bounds: boundsOf(identity) };
      });
      const bounds = Object.fromEntries(loaded.map((item) => [item.cluster.role, item.bounds])) as Record<StudyRole, AxisBounds>;
      const arrangements = buildStudyArrangements(bounds);
      if (arrangements.some((arrangement) => arrangement.pairs.some((item) => item.intersects))) {
        throw new Error("A study arrangement intersects. It was not sent to the viewer.");
      }
      const poseFor = (id: "compact" | "spatial" | "terraced", role: StudyRole) => {
        const arrangement = arrangements.find((item) => item.id === id);
        if (!arrangement) throw new Error(`Missing ${id}.`);
        return arrangement.poses[role];
      };
      cache = {
        production: "no-source",
        arrangements,
        clusters: loaded.map((item) => ({
          role: item.cluster.role,
          programId: item.cluster.programId,
          clusterId: item.cluster.clusterId,
          span: item.bounds.max.map((value, axis) => Number((value - item.bounds.min[axis]).toFixed(2))) as [number, number, number],
          indices: encode(item.mesh.indices),
          positions: {
            compact: encode(posedAnalysisPositions(item.mesh.positions, poseFor("compact", item.cluster.role))),
            spatial: encode(posedAnalysisPositions(item.mesh.positions, poseFor("spatial", item.cluster.role))),
            terraced: encode(posedAnalysisPositions(item.mesh.positions, poseFor("terraced", item.cluster.role))),
          },
        })),
      };
    }
    return NextResponse.json(cache, { headers: { "Cache-Control": "no-store" } });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The study arrangements did not load.";
    return NextResponse.json({ error: message }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
