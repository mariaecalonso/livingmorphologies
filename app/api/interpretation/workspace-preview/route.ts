import { NextResponse } from "next/server";
import { developCrownRecess, orientClosedCopy } from "@/lib/interpretation/develop";
import { connectedRegions } from "@/lib/interpretation/regions";
import { loadFinishedOccupancyMesh, posedAnalysisPositions } from "@/lib/interpretation/selected-assembly";

export const dynamic = "force-dynamic";

/** Temporary review surface. Reads the Milestone 3 study. Does not write the checkpoint or any mesh file. */
const PROGRAM = "waterfront-gathering";
const CLUSTER = "waterfront-gathering__0";
const POSE = { x: 0, y: 0, z: 0, rotationY: 0 };
const RECESS_RADIUS = 2.1;
const RECESS_OUTSIDE = 0.15;

type PreviewBody = {
  preview: true;
  production: "no-source";
  programId: string;
  clusterId: string;
  regionId: string;
  area: number;
  slopeDeg: number;
  z: number;
  chordFeet: number;
  depthFeet: number;
  radiusFeet: number;
  outsideFeet: number;
  sourceVolume: number;
  derivedVolume: number;
  removed: number;
  genus: number;
  components: number;
  limitations: string[];
  sourcePositions: string;
  sourceIndices: string;
  markIndices: string;
  derivedPositions: string;
  derivedIndices: string;
};

let cache: PreviewBody | null = null;

function encode(data: ArrayBufferView) {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

export async function GET() {
  try {
    if (!cache) {
      const loaded = loadFinishedOccupancyMesh(PROGRAM, CLUSTER);
      if (!loaded) return NextResponse.json({ error: "The gathering mesh is not on disk." }, { status: 404 });
      const positions = posedAnalysisPositions(loaded.positions, POSE);
      const oriented = orientClosedCopy(positions, loaded.indices);
      const developed = await developCrownRecess(PROGRAM, CLUSTER, POSE);
      if (!developed.derived || !developed.region || !developed.repair) {
        return NextResponse.json({ error: developed.failure ?? "The study recess is not available." }, { status: 500 });
      }
      const regions = connectedRegions("working-copy", loaded.file, positions, oriented.indices, false);
      const crown = regions.find((region) => region.id === developed.region?.regionId);
      const normal = crown?.normal ?? developed.region.normal;
      const centroid = crown?.centroid ?? developed.region.centroid;
      const chosen = (crown?.triangleIds ?? []).filter((triangle) => {
        const a = oriented.indices[triangle * 3];
        const b = oriented.indices[triangle * 3 + 1];
        const c = oriented.indices[triangle * 3 + 2];
        const point = [0, 1, 2].map((axis) => (positions[a * 3 + axis] + positions[b * 3 + axis] + positions[c * 3 + axis]) / 3);
        const offset = point.map((value, axis) => value - centroid[axis]);
        const along = offset[0] * normal[0] + offset[1] * normal[1] + offset[2] * normal[2];
        const planar = Math.hypot(offset[0] - normal[0] * along, offset[1] - normal[1] * along, offset[2] - normal[2] * along);
        return planar <= RECESS_RADIUS;
      });
      const mark = new Uint32Array(chosen.length * 3);
      chosen.forEach((triangle, index) => {
        mark[index * 3] = oriented.indices[triangle * 3];
        mark[index * 3 + 1] = oriented.indices[triangle * 3 + 1];
        mark[index * 3 + 2] = oriented.indices[triangle * 3 + 2];
      });
      cache = {
        preview: true,
        production: "no-source",
        programId: PROGRAM,
        clusterId: CLUSTER,
        regionId: developed.region.regionId,
        area: Number(developed.region.area.toFixed(1)),
        slopeDeg: Number(developed.region.slopeDeg.toFixed(1)),
        z: Number(developed.region.centroid[2].toFixed(2)),
        chordFeet: Number(developed.region.chordFeet.toFixed(2)),
        depthFeet: developed.depthFeet ?? 1,
        radiusFeet: RECESS_RADIUS,
        outsideFeet: RECESS_OUTSIDE,
        sourceVolume: Number(developed.repair.kernelVolume.toFixed(1)),
        derivedVolume: Number(developed.derived.volume.toFixed(1)),
        removed: Number(developed.derived.volumeRemoved.toFixed(1)),
        genus: developed.derived.genus,
        components: developed.derived.components,
        limitations: developed.limitations,
        sourcePositions: encode(positions),
        sourceIndices: encode(oriented.indices),
        markIndices: encode(mark),
        derivedPositions: encode(developed.derived.positions),
        derivedIndices: encode(developed.derived.indices),
      };
    }
    return NextResponse.json(cache, { headers: { "Cache-Control": "no-store" } });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The workspace preview did not load.";
    return NextResponse.json({ error: message }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
