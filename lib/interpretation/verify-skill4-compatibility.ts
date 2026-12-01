/**
 * Skill 4 finished-cluster compatibility for Architectural Interpretation.
 * In-memory poses only. Does not write a selected assembly or a stored mesh.
 * Run: npx tsx lib/interpretation/verify-skill4-compatibility.ts
 */
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { analyzeBuilding, type Finding } from "./analyze-building";
import {
  ASSEMBLY_CONTRACT,
  IDENTITY_ROTATION,
  type BuildingRequest,
  type LoadedCluster,
  type Vec3,
} from "./building";
import { readAssembly } from "./opportunities";
import { readDevelopmentCheckpoint } from "@/lib/skill5/development-checkpoint";
import { loadFinishedOccupancyMesh, posedAnalysisPositions } from "./selected-assembly";

/**
 * Representative site poses, feet. Site frame is X east, Y up, Z north.
 * Lobby and workspace share the ground. Gathering is yawed 90 degrees and lifted 12 feet,
 * and it sits in plan between the other two so their interval is blocked.
 */
const STUDY_POSES = {
  lobby: { x: 0, y: 0, z: 0, rotationY: 0 },
  workspace: { x: 90, y: 0, z: 0, rotationY: 0 },
  gathering: { x: 40, y: 12, z: 0, rotationY: 90 },
} as const;

const SAMPLES = [
  { key: "lobby" as const, programId: "public-lobby", clusterId: "public-lobby__0" },
  { key: "workspace" as const, programId: "product-design-studio", clusterId: "product-design-studio__0" },
  { key: "gathering" as const, programId: "waterfront-gathering", clusterId: "waterfront-gathering__0" },
];

const checkpointBefore = readDevelopmentCheckpoint().selectedAssemblyId;
const filesBefore = new Map<string, number>();

function finding(report: { findings: Finding[] }, id: string): Finding {
  const match = report.findings.find((item) => item.id === id);
  assert.ok(match, `missing finding ${id}`);
  return match;
}

function edgeLength(positions: ArrayLike<number>, index: number, other: number): number {
  const ax = positions[index * 3];
  const ay = positions[index * 3 + 1];
  const az = positions[index * 3 + 2];
  const bx = positions[other * 3];
  const by = positions[other * 3 + 1];
  const bz = positions[other * 3 + 2];
  return Math.hypot(ax - bx, ay - by, az - bz);
}

function bounds(positions: ArrayLike<number>) {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[index + axis]);
      max[axis] = Math.max(max[axis], positions[index + axis]);
    }
  }
  return { min, max };
}

function topology(indices: Uint32Array) {
  const counts = new Map<string, number>();
  let degenerate = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const corners = [indices[index], indices[index + 1], indices[index + 2]];
    if (corners[0] === corners[1] || corners[1] === corners[2] || corners[0] === corners[2]) degenerate += 1;
    for (let edge = 0; edge < 3; edge += 1) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let boundary = 0;
  let nonManifold = 0;
  for (const count of counts.values()) {
    if (count === 1) boundary += 1;
    else if (count !== 2) nonManifold += 1;
  }
  return { degenerate, boundary, nonManifold };
}

function studyCluster(sample: (typeof SAMPLES)[number]): LoadedCluster {
  const loaded = loadFinishedOccupancyMesh(sample.programId, sample.clusterId);
  assert.ok(loaded, `missing finished mesh ${sample.programId}/${sample.clusterId}`);
  filesBefore.set(loaded.file, statSync(loaded.file).mtimeMs);
  assert.equal(loaded.indices.length % 3, 0);
  assert.ok(loaded.indices.length >= 12);
  const vertices = loaded.positions.length / 3;
  let maxIndex = 0;
  for (let index = 0; index < loaded.indices.length; index += 1) maxIndex = Math.max(maxIndex, loaded.indices[index]);
  assert.ok(maxIndex < vertices);
  for (let index = 0; index < loaded.positions.length; index += 100) assert.ok(Number.isFinite(loaded.positions[index]));
  const edges = topology(loaded.indices);
  assert.equal(edges.degenerate, 0, `${sample.key} has degenerate triangles`);
  assert.equal(edges.boundary, 0, `${sample.key} is not closed`);
  assert.equal(edges.nonManifold, 0, `${sample.key} is non-manifold`);

  const pose = STUDY_POSES[sample.key];
  const positions = posedAnalysisPositions(loaded.positions, pose);
  const storedTriangle = [loaded.indices[0], loaded.indices[1], loaded.indices[2]];
  assert.equal(positions.length, loaded.positions.length);
  assert.notEqual(positions.buffer, loaded.positions.buffer);
  assert.deepEqual([loaded.indices[0], loaded.indices[1], loaded.indices[2]], storedTriangle);
  const far = Math.min(vertices - 1, 400);
  const storedLength = edgeLength(loaded.positions, 0, far);
  const posedLength = edgeLength(positions, 0, far);
  assert.ok(storedLength > 0.5);
  assert.ok(Math.abs(storedLength - posedLength) < 0.05, `${sample.key} edge ${storedLength} → ${posedLength}`);

  const unrotated = bounds(posedAnalysisPositions(loaded.positions, { ...pose, rotationY: 0 }));
  const rotated = bounds(positions);
  assert.ok(Math.abs(rotated.min[2] - pose.y) < 0.02, `${sample.key} ground ${rotated.min[2]}`);
  const centerX = (rotated.min[0] + rotated.max[0]) / 2;
  const centerY = (rotated.min[1] + rotated.max[1]) / 2;
  assert.ok(Math.abs(centerX - pose.x) < 0.05, `${sample.key} easting ${centerX}`);
  assert.ok(Math.abs(centerY - pose.z) < 0.05, `${sample.key} northing ${centerY}`);
  if (pose.rotationY === 90) {
    const spanX = rotated.max[0] - rotated.min[0];
    const spanY = rotated.max[1] - rotated.min[1];
    const storedX = unrotated.max[0] - unrotated.min[0];
    const storedY = unrotated.max[1] - unrotated.min[1];
    assert.ok(Math.abs(spanX - storedY) < 0.2 && Math.abs(spanY - storedX) < 0.2, `${sample.key} yaw did not swap plan spans`);
    assert.ok(Math.abs(spanX - storedX) > 1, `${sample.key} yaw left the plan unchanged`);
  }

  return {
    id: sample.key,
    meshFile: loaded.file,
    positions,
    indices: loaded.indices,
    triangles: loaded.indices.length / 3,
    tiles: [{
      instanceId: `${sample.key}:module`,
      archetypeId: sample.programId,
      moduleId: sample.clusterId,
      typologyId: sample.programId,
      name: sample.programId,
      pose: { quarterZ: 0, mirrorX: false, basis: IDENTITY_ROTATION, translation: [0, 0, 0] },
    }],
    occupancy: {
      occupancyId: `study-${sample.key}`,
      zoneId: `study-zone-${sample.key}`,
      programId: sample.programId,
      finishedClusterId: sample.clusterId,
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
      note: "In-memory Skill 4 study pose. Not a Selected Assembly.",
    },
  };
}

function requestOf(id: string, clusters: LoadedCluster[]): BuildingRequest {
  return {
    contract: ASSEMBLY_CONTRACT,
    id,
    role: "upstream",
    disclaimer: "In-memory Skill 4 study assembly. Not the Selected Assembly for Development.",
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
      description: "Identity translation. Yaw and site position are already baked. This study is not written to the development checkpoint.",
      separationFeet: null,
      order: clusters.map((cluster) => cluster.id),
    },
    placements: clusters.map((cluster) => ({
      clusterId: cluster.id,
      rotation: IDENTITY_ROTATION,
      scale: [1, 1, 1] as Vec3,
      translation: [0, 0, 0] as Vec3,
    })),
    clusters,
  };
}

const clusters = SAMPLES.map((sample) => studyCluster(sample));
assert.equal(new Set(clusters.map((cluster) => cluster.id)).size, 3);
assert.equal(new Set(clusters.map((cluster) => cluster.positions.buffer)).size, 3);
assert.equal(new Set(clusters.map((cluster) => cluster.occupancy?.finishedClusterId)).size, 3);

const separated = analyzeBuilding(requestOf("skill4-study-separated", [clusters[0], clusters[1]]));
assert.equal(separated.generatedArchitecture, false);
assert.equal(separated.frame.scaleApplied, false);
assert.equal(separated.frame.axisConversionApplied, true);
assert.ok(separated.placements.every((placement) => placement.scale.every((value) => value === 1)));
assert.ok(separated.placements.every((placement) => placement.translation.every((value) => value === 0)));
assert.equal(separated.failures.some((failure) => failure.code === "parity-unreliable"), false, JSON.stringify(separated.failures));
for (const source of separated.sources) {
  const orientation = finding(separated, `${source.id}:orientation`);
  assert.ok(Number(orientation.values.signedVolume) > 0, `${source.id} volume ${orientation.values.signedVolume}`);
  assert.equal(orientation.values.reflectedFrame, 1);
  assert.equal(orientation.values.boundaryEdges, 0);
  const slope = finding(separated, `${source.id}:slope`);
  assert.equal(slope.confidence, "high");
  assert.equal(finding(separated, `${source.id}:void-reading`).confidence, "unsupported");
  const voidFinding = finding(separated, `${source.id}:void`);
  assert.equal(typeof voidFinding.values.enclosedCells, "number");
  assert.match(voidFinding.limitation ?? "", /not a room/i);
}
const openPair = finding(separated, "lobby__workspace:clearance");
assert.equal(openPair.values.openInterval, 1);
assert.equal(openPair.values.blockedBy, null);
assert.ok(Number(openPair.values.lowerFeet) > 5);
const openRelation = finding(separated, "lobby__workspace:relation");
assert.equal(openRelation.values.intervalClass, "open");
assert.equal(openRelation.values.architecturalJoint, 0);
assert.ok(Math.abs(Number(openRelation.values.groundDeltaFeet)) < 0.05);
assert.equal(finding(separated, "lobby__workspace:reading").confidence, "unsupported");

const arranged = analyzeBuilding(requestOf("skill4-study-arranged", clusters));
assert.equal(arranged.sources.length, 3);
assert.equal(arranged.failures.some((failure) => failure.code === "parity-unreliable"), false, JSON.stringify(arranged.failures));
const gatheringGround = arranged.sources.find((source) => source.id === "gathering");
const lobbyGround = arranged.sources.find((source) => source.id === "lobby");
assert.ok(gatheringGround && lobbyGround);
assert.ok(Math.abs(gatheringGround.worldBounds.min[2] - 12) < 0.05);
assert.ok(Math.abs(lobbyGround.worldBounds.min[2]) < 0.05);
assert.ok(gatheringGround.worldBounds.max[0] - gatheringGround.worldBounds.min[0] < lobbyGround.worldBounds.max[1] - lobbyGround.worldBounds.min[1]);
const blocked = finding(arranged, "lobby__workspace:clearance");
assert.equal(blocked.values.openInterval, 0);
assert.equal(blocked.values.blockedBy, "gathering");
assert.equal(blocked.values.lowerFeet, null);
const blockedRelation = finding(arranged, "lobby__workspace:relation");
assert.equal(blockedRelation.values.intervalClass, "blocked");
assert.equal(blockedRelation.values.architecturalJoint, 0);
const lifted = finding(arranged, "lobby__gathering:relation");
assert.ok(Math.abs(Number(lifted.values.groundDeltaFeet) - 12) < 0.05);
assert.ok(Number(lifted.values.verticalOverlapFeet) > 0);
assert.equal(lifted.values.architecturalJoint, 0);
assert.equal(finding(arranged, "lobby__workspace:reading").confidence, "unsupported");
assert.equal(arranged.findings.some((item) => /floor plate|inserted slab|bridge generated|occupiable floor/i.test(item.summary)), false);

const reading = readAssembly(requestOf("skill4-study-reading", clusters));
assert.equal(reading.generatesGeometry, false);
assert.ok(reading.opportunities.every((item) => item.generatesGeometry === false));
assert.ok(reading.opportunities.some((item) => item.id === "gap:lobby:workspace:blocked" && item.status === "rejected"));
assert.ok(reading.opportunities.every((item) => item.type !== "lateral-connection" || item.status !== "candidate" || !item.clusterIds.includes("lobby") || !item.clusterIds.includes("workspace")));
assert.equal(reading.opportunities.some((item) => item.type === "mezzanine" && item.status === "candidate"), false);
assert.ok(reading.regions.some((region) => region.clusterId === "gathering"));

assert.equal(readDevelopmentCheckpoint().selectedAssemblyId, checkpointBefore);
for (const [file, mtime] of filesBefore) assert.equal(statSync(file).mtimeMs, mtime);

console.log(SAMPLES.map((sample) => `${sample.key} ${sample.programId}/${sample.clusterId} yaw ${STUDY_POSES[sample.key].rotationY} ground ${STUDY_POSES[sample.key].y}`).join("\n"));
console.log(arranged.sources.map((source) => {
  const span = source.worldBounds.max.map((value, axis) => value - source.worldBounds.min[axis]);
  return `${source.id} ground ${source.worldBounds.min[2].toFixed(2)} span ${span.map((value) => value.toFixed(1)).join(" × ")} tris ${source.triangles}`;
}).join("\n"));
console.log(arranged.findings.filter((item) => item.topic === "relationship" && item.support === "measured").map((item) => `${item.id} ${item.values.intervalClass} gap ${item.values.boundsGapFeet} ground Δ ${item.values.groundDeltaFeet}`).join("\n"));
console.log(arranged.findings.filter((item) => item.topic === "void" && item.support === "measured").map((item) => `${item.id} enclosed ${item.values.enclosedCells} overhang ${item.values.overhangSamples}`).join("\n"));
console.log(arranged.findings.filter((item) => item.id.endsWith(":orientation")).map((item) => `${item.id} volume ${item.values.signedVolume} inverted ${item.values.invertedFaces}`).join("\n"));
console.log("skill 4 compatibility checks passed");
