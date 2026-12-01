import { readDevelopmentCheckpoint } from "@/lib/skill5/development-checkpoint";
import { buildStudyArrangements, STUDY_CLUSTERS, type AxisBounds, type StudyRole } from "./study-arrangements";
import { loadFinishedOccupancyMesh, posedAnalysisPositions } from "./selected-assembly";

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

const loaded = STUDY_CLUSTERS.map((cluster) => {
  const mesh = loadFinishedOccupancyMesh(cluster.programId, cluster.clusterId);
  if (!mesh) throw new Error(`missing ${cluster.clusterId}`);
  const identity = posedAnalysisPositions(mesh.positions, { x: 0, y: 0, z: 0, rotationY: 0 });
  const bounds = boundsOf(identity);
  const span = bounds.max.map((value, axis) => value - bounds.min[axis]);
  console.log(`${cluster.role} ${cluster.clusterId} span ${span.map((value) => value.toFixed(2)).join(" × ")} ft`);
  return { role: cluster.role, bounds };
});
const bounds = Object.fromEntries(loaded.map((item) => [item.role, item.bounds])) as Record<StudyRole, AxisBounds>;
const arrangements = buildStudyArrangements(bounds);
for (const arrangement of arrangements) {
  console.log(`\n${arrangement.label}`);
  for (const role of ["Lobby", "Workspace", "Gathering"] as const) {
    const pose = arrangement.poses[role];
    console.log(`  ${role} x ${pose.x.toFixed(2)} y ${pose.y.toFixed(2)} z ${pose.z.toFixed(2)} yaw ${pose.rotationY}`);
  }
  for (const item of arrangement.pairs) {
    if (item.intersects) throw new Error(`${arrangement.label} ${item.roles.join("–")} intersects`);
    if (item.gapFeet < 4) throw new Error(`${arrangement.label} ${item.roles.join("–")} gap ${item.gapFeet}`);
    console.log(`  ${item.roles.join(" – ")} gap ${item.gapFeet.toFixed(2)} ft on ${item.separatedOn.join("+")} ground Δ ${item.groundDeltaFeet.toFixed(2)}`);
  }
}
const checkpoint = readDevelopmentCheckpoint();
if (checkpoint.selectedAssemblyId) console.log(`checkpoint selected ${checkpoint.selectedAssemblyId}`);
else console.log("checkpoint no-source");
console.log("study arrangements pass");
