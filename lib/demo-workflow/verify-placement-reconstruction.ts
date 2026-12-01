import { readFileSync } from "node:fs";
import { buildPlacementReconstruction, frameAt, reconstructionMismatches, reconstructionUsesExploration } from "./placement-reconstruction";
import type { ClusterAssemblyRecord } from "@/lib/skill5/placed-cluster";

const saved = JSON.parse(readFileSync("data/skill5/cluster-assemblies.json", "utf8")) as {
  selectedAssemblyId: string;
  assemblies: ClusterAssemblyRecord[];
};
const assembly = saved.assemblies.find((item) => item.assemblyId === saved.selectedAssemblyId);
if (!assembly) throw new Error("The selected assembly is missing.");

const used = new Set(assembly.occupancy.map((item) => `${item.programId}:${item.finishedClusterId}`));
const catalog = ["gathering-gathering", "lobby-lobby", "workspace-workspace", "mixed", "workspace-gathering"].flatMap((programId, index) => (
  [0, 1, 2].map((slot) => ({ programId, clusterId: `reconstruction-foreign-${index}-${slot}` }))
)).filter((item) => !used.has(`${item.programId}:${item.clusterId}`));

const script = buildPlacementReconstruction(assembly.occupancy, assembly.zones, catalog);
const exploration = reconstructionUsesExploration(script);
const at = (ms: number) => frameAt(script, ms);
const early = at(0);
const opening = at(2_000);
const mid = at(10_000);
const developing = at(20_000);
const arrived = at(27_000);
const present = at(29_500);
const finalFrame = at(script.tuning.durationMs);
const mismatches = reconstructionMismatches(finalFrame.occupancy, assembly.occupancy);
const arrivedMismatches = reconstructionMismatches(arrived.occupancy, assembly.occupancy);
const presentMismatches = reconstructionMismatches(present.occupancy, assembly.occupancy);
const developingMismatches = reconstructionMismatches(developing.occupancy, assembly.occupancy);
const views = new Set(script.cameras.map((beat) => beat.view));
const yawSpan = Math.abs(at(29_500).camera.yaw - at(27_000).camera.yaw);
const aimed = script.moves.flatMap((move) => {
  const pose = move.put?.transform ?? move.pose?.transform;
  if (!pose || move.t >= 27_000) return [];
  const camera = at(move.t).camera;
  return [Math.hypot(camera.x - pose.x, camera.z - pose.z)];
});
const farAims = aimed.filter((distance) => distance > 120);
const verticalMove = script.moves.find((move) => move.caption.includes("setting a cluster down"));
const horizontalMove = script.moves.find((move) => move.caption.includes("rotating"));
const verticalCamera = verticalMove ? at(verticalMove.t).camera : null;
const horizontalCamera = horizontalMove ? at(horizontalMove.t).camera : null;

const failures = [
  saved.selectedAssemblyId !== "A07" ? `selected assembly is ${saved.selectedAssemblyId}` : "",
  script.tuning.durationMs !== 30_000 ? `duration ${script.tuning.durationMs}` : "",
  script.moves.filter((move) => move.t > 8_000 && move.t < 15_000 && move.caption.includes("not in the final")).length < 1 ? "experimentation stops once the composition starts" : "",
  script.moves.filter((move) => move.t > 15_000 && move.t < 23_000 && move.caption.includes("removing a trial")).length < 1 ? "no trials remain while the later clusters are placed" : "",
  script.moves.filter((move) => move.t > 23_000 && move.caption.includes("removing a trial")).length > script.moves.filter((move) => move.t > 5_000 && move.t < 15_000 && move.caption.includes("removing a trial")).length ? "late trials outnumber the earlier ones" : "",
  script.moves.filter((move) => move.caption.includes("revisiting")).length < 4 ? "placed clusters are not revisited" : "",
  early.occupancy.length !== 0 ? "the sequence does not start empty" : "",
  at(650).occupancy.some((item) => script.foreignClusterIds.includes(item.finishedClusterId)) ? "" : "the opening does not test a cluster outside the saved composition",
  (() => {
    const firstDrop = script.moves.find((move) => move.drop)?.t ?? 0;
    let emptyStart = -1;
    let worst = 0;
    for (let time = firstDrop; time <= 6_000; time += 20) {
      const empty = at(time).occupancy.length === 0;
      if (empty && emptyStart < 0) emptyStart = time;
      if (!empty && emptyStart >= 0) {
        worst = Math.max(worst, time - emptyStart);
        emptyStart = -1;
      }
    }
    if (emptyStart >= 0) worst = Math.max(worst, 6_000 - emptyStart);
    return worst > 80 ? `the site stays empty for ${worst}ms after the first deletion` : "";
  })(),
  opening.occupancy.filter((item) => assembly.occupancy.some((saved) => saved.occupancyId === item.occupancyId)).length < 1 ? "the opening does not continue into placement" : "",
  mid.occupancy.filter((item) => assembly.occupancy.some((saved) => saved.occupancyId === item.occupancyId)).length < 8 ? "the primary composition is not established by 10 seconds" : "",
  developingMismatches.length === 0 ? "the model is already final at 20 seconds" : "",
  script.settledMs > 27_000 ? `last placement is ${script.settledMs}` : "",
  script.settledMs < 23_000 ? `the fine adjustments finish too early at ${script.settledMs}` : "",
  script.moves.some((move) => move.t >= 27_000) ? "a placement still changes during the final presentation" : "",
  arrivedMismatches.length > 0 ? `27s mismatches ${arrivedMismatches.slice(0, 12).join(", ")}` : "",
  presentMismatches.length > 0 ? `presentation mismatches ${presentMismatches.slice(0, 8).join(", ")}` : "",
  arrived.occupancy.some((item) => item.occupancyId.startsWith("reconstruction-trial-")) ? "a trial remains at 27 seconds" : "",
  !exploration.sawForeign ? "no catalog cluster outside the saved composition" : "",
  !exploration.sawDelete ? "no cluster is removed" : "",
  !exploration.sawShift ? "no saved cluster changes pose before it settles" : "",
  exploration.held.length > 0 ? `hold mismatches ${exploration.held.slice(0, 8).join(", ")}` : "",
  mismatches.length > 0 ? `final mismatches ${mismatches.slice(0, 12).join(", ")}` : "",
  views.size < 2 ? "the camera never changes view" : "",
  farAims.length > 0 ? `${farAims.length} edits are framed more than 120 ft from the cluster` : "",
  !verticalCamera || verticalCamera.view !== "perspective" || verticalCamera.pitch < 8 ? "a lift is not shown in perspective" : "",
  !horizontalCamera || horizontalCamera.view !== "plan" ? "a rotation is not shown in plan" : "",
  at(27_500).camera.closeness > 0.2 ? "the closing view stays on a local cluster" : "",
  yawSpan < 12 || yawSpan > 40 ? `the closing orbit turns ${yawSpan.toFixed(0)} degrees` : "",
  finalFrame.caption.includes("recording of the manual") ? "" : "the closing caption does not identify the reconstruction",
].filter(Boolean);

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log(`A07 reconstruction verified: ${assembly.occupancy.length} clusters, ${script.moves.length} moves, settled at ${(script.settledMs / 1000).toFixed(2)}s, ${script.foreignClusterIds.length} foreign clusters, 27s and 30s mismatches 0.`);
