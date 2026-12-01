/**
 * Milestone 3: one crown recess on a Skill 4 shrinkwrap, and connection decisions
 * for an in-memory placement. Does not write meshes or the development checkpoint.
 * Run: npx tsx lib/interpretation/verify-milestone3.ts
 */
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { analyzeBuilding, solidField } from "./analyze-building";
import { ASSEMBLY_CONTRACT, IDENTITY_ROTATION, type BuildingRequest, type LoadedCluster, type Vec3 } from "./building";
import { assessPlacedConnections, developCrownRecess } from "./develop";
import { readDevelopmentCheckpoint } from "@/lib/skill5/development-checkpoint";
import { loadFinishedOccupancyMesh, posedAnalysisPositions } from "./selected-assembly";

const POSES = {
  lobby: { x: 0, y: 0, z: 0, rotationY: 0 },
  workspace: { x: 90, y: 0, z: 0, rotationY: 0 },
  gathering: { x: 40, y: 12, z: 0, rotationY: 90 },
} as const;

function cluster(id: string, programId: string, clusterId: string, pose: { x: number; y: number; z: number; rotationY: number }): LoadedCluster {
  const loaded = loadFinishedOccupancyMesh(programId, clusterId);
  assert.ok(loaded, clusterId);
  const positions = posedAnalysisPositions(loaded.positions, pose);
  return {
    id,
    meshFile: loaded.file,
    positions,
    indices: loaded.indices,
    triangles: loaded.indices.length / 3,
    tiles: [],
    occupancy: {
      occupancyId: `study-${id}`,
      zoneId: `study-${id}`,
      programId,
      finishedClusterId: clusterId,
      transform: { ...pose },
      modules: [],
    },
    validation: {
      state: "upstream",
      penetrations: null,
      maxPenetration: null,
      cavities: null,
      genus: null,
      volume: null,
      minZ: null,
      grazes: null,
      note: "In-memory Milestone 3 study. Not a Selected Assembly.",
    },
  };
}

function requestOf(clusters: LoadedCluster[]): BuildingRequest {
  return {
    contract: ASSEMBLY_CONTRACT,
    id: "milestone3-study",
    role: "upstream",
    disclaimer: "In-memory study. Not the Selected Assembly for Development.",
    frame: {
      horizontal: ["X", "Y"],
      vertical: "Z",
      unit: "foot",
      skill6UnitToFoot: 1,
      moduleRegistrationFeet: 20,
      moduleIsStoryCount: false,
      axisConversionApplied: true,
      scaleApplied: false,
    },
    placementRule: {
      source: "upstream",
      description: "Documented study poses. No connector is written.",
      separationFeet: null,
      order: clusters.map((item) => item.id),
    },
    placements: clusters.map((item) => ({
      clusterId: item.id,
      rotation: IDENTITY_ROTATION,
      scale: [1, 1, 1] as Vec3,
      translation: [0, 0, 0] as Vec3,
    })),
    clusters,
  };
}

async function main() {
  const checkpointBefore = readDevelopmentCheckpoint().selectedAssemblyId;
const source = loadFinishedOccupancyMesh("waterfront-gathering", "waterfront-gathering__0");
assert.ok(source);
const stamp = statSync(source.file).mtimeMs;
const indexSnapshot = Uint32Array.from(source.indices.subarray(0, 12));

const developed = await developCrownRecess("waterfront-gathering", "waterfront-gathering__0", { x: 0, y: 0, z: 0, rotationY: 0 });
assert.equal(developed.failure, null, developed.failure ?? "");
assert.equal(developed.generated, true);
assert.equal(developed.operation, "crown-recess");
assert.ok(developed.repair);
assert.equal(developed.repair.boundaryEdges, 0);
assert.equal(developed.repair.nonManifoldEdges, 0);
assert.equal(developed.repair.orientationConflicts, 0);
assert.equal(developed.repair.kernelStatus, "NoError");
assert.ok(developed.repair.kernelVolume > 1000);
assert.ok(Math.abs(developed.repair.algebraicVolume - developed.repair.kernelVolume) / developed.repair.kernelVolume < 0.05);
assert.ok(developed.region);
assert.ok(developed.region.area >= 24);
assert.ok(developed.region.slopeDeg <= 12);
assert.ok(developed.region.zSpan <= 2);
assert.ok(developed.region.chordFeet >= 4);
assert.equal(developed.depthFeet, 1);
assert.ok(developed.derived);
assert.equal(developed.derived.components, 1);
assert.equal(developed.derived.genus, developed.repair.genus);
assert.ok(developed.derived.volumeRemoved > 8);
assert.ok(developed.derived.volumeRemoved < developed.region.area * 1.8);
assert.ok(developed.derived.triangles > 100);
assert.notEqual(developed.derived.indices.buffer, source.indices.buffer);

const field = solidField(developed.derived.positions, developed.derived.indices);
const normal = developed.region.normal;
const centroid = developed.region.centroid;
const at = (distance: number): [number, number, number] => [
  centroid[0] - normal[0] * distance,
  centroid[1] - normal[1] * distance,
  centroid[2] - normal[2] * distance,
];
assert.equal(field(at(0.4)), -1, "the shallow setback is open");
assert.equal(field(at(2.2)), 1, "mass remains beyond the recess");

assert.equal(statSync(source.file).mtimeMs, stamp);
assert.deepEqual(Array.from(source.indices.subarray(0, 12)), Array.from(indexSnapshot));

const arranged = analyzeBuilding(requestOf([
  cluster("lobby", "public-lobby", "public-lobby__0", POSES.lobby),
  cluster("workspace", "product-design-studio", "product-design-studio__0", POSES.workspace),
  cluster("gathering", "waterfront-gathering", "waterfront-gathering__0", POSES.gathering),
]));
const connections = assessPlacedConnections(arranged);
assert.equal(connections.length, 3);
assert.ok(connections.every((item) => item.generated === false && item.existingConnection === false));
const blocked = connections.find((item) => item.clusterIds[0] === "lobby" && item.clusterIds[1] === "workspace");
assert.ok(blocked);
assert.equal(blocked.decision, "blocked");
assert.equal(blocked.blockedBy, "gathering");
const steep = connections.find((item) => item.clusterIds[0] === "lobby" && item.clusterIds[1] === "gathering");
assert.ok(steep);
assert.equal(steep.decision, "preserve-candidate");
assert.ok((steep.groundDeltaFeet ?? 0) > 8);
assert.ok((steep.horizontalGapFeet ?? 0) > 0);
assert.equal(connections.some((item) => item.generated), false);

assert.equal(readDevelopmentCheckpoint().selectedAssemblyId, checkpointBefore);
console.log([
  `region ${developed.region.regionId}`,
  `area ${developed.region.area.toFixed(1)} sq ft`,
  `slope ${developed.region.slopeDeg.toFixed(1)}°`,
  `z ${developed.region.centroid[2].toFixed(2)}`,
  `chord ${developed.region.chordFeet.toFixed(2)} ft`,
  `removed ${developed.derived.volumeRemoved.toFixed(1)} ft³`,
  `volume ${developed.repair.kernelVolume.toFixed(1)} → ${developed.derived.volume.toFixed(1)}`,
  `genus ${developed.derived.genus}`,
  `triangles ${developed.derived.triangles}`,
].join(" | "));
console.log(connections.map((item) => `${item.clusterIds.join(" / ")} ${item.decision} gap ${item.horizontalGapFeet ?? "—"} rise ${item.groundDeltaFeet ?? "—"}`).join("\n"));
  console.log("milestone 3 checks passed");
}

void main();
