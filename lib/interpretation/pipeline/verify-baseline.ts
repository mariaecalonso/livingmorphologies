/**
 * Cumulative viewport selection and refined experimental inputs.
 * Run: npx tsx lib/interpretation/pipeline/verify-baseline.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { developCapability, developFromInstruction, developMorphology } from "@/lib/interpretation/engine/develop";
import { perimeterFromInstruction } from "@/lib/interpretation/engine/perimeter";
import { readPlacedMesh } from "@/lib/interpretation/engine/source-mesh";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import type { GeometryInstruction, RevisionRecord } from "./contracts";
import { emptySubjects } from "./contracts";
import { readRefinedSolid } from "./provisional-model";
import { loadStore, writeMesh } from "./store";
import { atlasGeometrySelection } from "./viewport-selection";
import { operationInputs } from "./working";

function hashFile(file: string) {
  return createHash("sha1").update(readFileSync(file)).digest("hex");
}

function sameMesh(left: { positions: Float32Array; indices: Uint32Array }, right: { positions: Float32Array; indices: Uint32Array }) {
  if (left.positions.length !== right.positions.length || left.indices.length !== right.indices.length) return false;
  for (let index = 0; index < left.positions.length; index += 1) if (left.positions[index] !== right.positions[index]) return false;
  for (let index = 0; index < left.indices.length; index += 1) if (left.indices[index] !== right.indices[index]) return false;
  return true;
}

function instruction(id: string, occupancyIds: string[], category: GeometryInstruction["category"] = "DEVELOP"): GeometryInstruction {
  return {
    contract: "interpretation-geometry-instruction-v1",
    id,
    intentId: "intent",
    category,
    name: id,
    scope: "room",
    scopeIds: [],
    zoneIds: [],
    subjects: {
      ...emptySubjects(),
      sourceRegions: occupancyIds.map((occupancyId) => ({ occupancyId, regionId: null })),
      openings: [{
        id: "mouth",
        zoneIds: [],
        occupancyIds,
        segment: { start: { x: 0, z: 0 }, end: { x: 8, z: 0 } },
      }],
      enclosureDomains: [{ id: "court", zoneIds: [], occupancyIds, polygon: [{ x: 0, z: 0 }, { x: 20, z: 0 }, { x: 20, z: 20 }] }],
    },
    capabilityId: category === "EXTEND" ? "engine.perimeter" : "engine.develop",
    status: "ready",
    withhold: [],
    lineage: { assemblyId: "A07", assemblyRevision: "rev", intentRevision: "rev", voidStanding: "pose-unverified" },
  };
}

function sourceRevision(id: string, occupancyId: string): RevisionRecord {
  return {
    id,
    standing: "original",
    parentRevisionId: null,
    instructionId: null,
    elementKey: `occupancy:${occupancyId}`,
    execution: "source",
    capabilityId: null,
    validated: true,
    unvalidatedReason: null,
    stale: false,
    parameterHash: null,
    lineage: null,
    supersededBy: null,
    occupancyIds: [occupancyId],
    produces: null,
    baseRevisionIds: [],
    replacedHeads: [],
    replacedWorking: [],
    meshRef: `source:program/${occupancyId}`,
  };
}

async function main() {
  const watched = [
    path.join(process.cwd(), "data", "interpretation", "spaces-draft.json"),
    path.join(process.cwd(), "data", "interpretation", "smoothed-morphology.json"),
    path.join(process.cwd(), "data", "skill5", "cluster-assemblies.json"),
    path.join(process.cwd(), "data", "skill5", "downstream-pipeline.json"),
    path.join(process.cwd(), "data", "skill5", ".void-cache", "098f48dc5827c19f42f836eccc256976d0cd0564.json"),
    path.join(process.cwd(), "data", "interpretation", "decision-atlas.json"),
    path.join(process.cwd(), "data", "interpretation", "room-locations.json"),
  ].filter((file) => existsSync(file));
  const before = watched.map((file) => [file, hashFile(file)] as const);

  const endorsedPreview = atlasGeometrySelection({
    mode: "provisional",
    revision: { standing: "endorsed", execution: "experiment", meshRef: "abc" },
  });
  assert.equal(endorsedPreview.cumulativeModel, true);
  assert.equal(endorsedPreview.experimentMeshRef, null);
  const experimentPreview = atlasGeometrySelection({
    mode: "provisional",
    revision: { standing: "provisional", execution: "experiment", meshRef: "abc" },
  });
  assert.equal(experimentPreview.cumulativeModel, true);
  assert.equal(experimentPreview.experimentMeshRef, "abc");
  const proposedPreview = atlasGeometrySelection({
    mode: "proposed",
    revision: { standing: "provisional", execution: "experiment", meshRef: "abc" },
  });
  assert.equal(proposedPreview.cumulativeModel, false);
  assert.equal(proposedPreview.experimentMeshRef, "abc");
  assert.deepEqual(atlasGeometrySelection({ mode: "refined", revision: experimentPreview && { standing: "provisional", execution: "experiment", meshRef: "abc" } }), {
    cumulativeModel: false,
    experimentMeshRef: null,
    acceptedMeshRef: null,
  });
  assert.equal(atlasGeometrySelection({
    mode: "accepted",
    revision: { standing: "accepted", execution: "production", meshRef: "def" },
  }).acceptedMeshRef, "def");

  const assembly = selectedClusterAssembly();
  assert.ok(assembly);
  const parts = path.join(process.cwd(), "data", "interpretation", "smoothed-parts");
  const occupancyId = readdirSync(parts)
    .filter((name) => name.endsWith(".json") && assembly.occupancy.some((record) => `${record.occupancyId}.json` === name))
    .sort((left, right) => statSync(path.join(parts, left)).size - statSync(path.join(parts, right)).size)[0]
    ?.replace(/\.json$/, "");
  assert.ok(occupancyId);
  const refined = readRefinedSolid(assembly.assemblyId, occupancyId);
  assert.equal("missing" in refined, false);
  if ("missing" in refined) return;
  const raw = readPlacedMesh(occupancyId);
  assert.ok(raw);
  assert.equal(sameMesh(refined, { positions: raw.positions, indices: raw.indices }), false);

  const root = mkdtempSync(path.join(tmpdir(), "interpretation-baseline-"));
  const store = loadStore(root);
  store.document.assemblyId = assembly.assemblyId;
  store.document.revisions.push(sourceRevision("rev-source", occupancyId));
  store.document.heads[`occupancy:${occupancyId}`] = "rev-source";
  const develop = instruction("develop-1", [occupancyId]);
  develop.subjects.readings = [{ occupancyId, regionId: null }];
  const first = operationInputs(store, develop, "experiment", "pose-unverified", []);
  assert.equal(first.context.geometry.contract, "interpretation-geometric-input-v1");
  assert.equal(first.context.geometry.enclosureReference.contract, "interpretation-enclosure-reference-v1");
  assert.equal(first.context.geometry.enclosureReference.approved, false);
  assert.equal(first.context.geometry.enclosureReference.exterior.triangles, 97968);
  assert.equal(first.context.geometry.enclosureReference.onDemand.shell.triangles, 3492104);
  assert.equal(first.context.geometry.voidShell.standing, "pose-unverified");
  assert.equal(first.context.geometry.voidShell.verified, false);
  assert.ok((first.context.geometry.voidShell.mesh?.indices.length ?? 0) > 3);
  assert.equal(first.context.geometry.solids[0]?.basis, "refined");
  assert.equal(first.context.geometry.approvedIntentions.length, 0);
  assert.ok(first.context.geometry.spatialIntentions.some((item) => item.kind === "open-courtyard"));
  assert.ok(first.context.geometry.spatialIntentions.every((item) => item.approved === false));
  assert.equal(first.context.geometry.endorsedElements.length, 0);
  assert.ok(first.context.geometry.rooms.some((room) => room.zones.length > 0));
  assert.equal(first.context.geometry.readings[0]?.ok, true);
  assert.equal(first.context.geometry.readings[0]?.triangles, refined.indices.length / 3);
  const base = first.context.bases[0];
  assert.equal(base?.origin, "source");
  assert.ok(base?.mesh);
  assert.equal(sameMesh(base.mesh!, refined), true);

  const executed = developCapability().execute?.(first.context);
  assert.equal(executed?.status, "produced");
  const expected = developMorphology(refined.positions, refined.indices);
  assert.equal(sameMesh(executed!.mesh!, { positions: expected.positions, indices: expected.indices }), true);

  const missing = developFromInstruction(instruction("missing", ["not-a-solid"]), []);
  assert.equal(missing.status, "failed");
  assert.match(missing.message, /no refined copy/);
  assert.equal(missing.mesh, null);
  const absent = operationInputs(store, instruction("missing-input", ["not-a-solid"]), "experiment", "pose-unverified", []);
  assert.equal(absent.context.bases[0]?.mesh, null);

  const endorsedPositions = new Float32Array([4, 0, 0, 5, 0, 0, 4, 1, 0]);
  const endorsedIndices = new Uint32Array([0, 1, 2]);
  const endorsedRef = writeMesh(store, endorsedPositions, endorsedIndices);
  store.document.revisions.push({
    ...sourceRevision("rev-endorsed", occupancyId),
    standing: "endorsed",
    execution: "experiment",
    produces: "derived-copy",
    meshRef: endorsedRef,
    validated: false,
    unvalidatedReason: "Experimental execution is not a production result.",
  });
  store.document.workingHeads[`occupancy:${occupancyId}`] = "rev-endorsed";
  const next = operationInputs(store, develop, "experiment", "pose-unverified", []);
  assert.equal(next.context.bases[0]?.origin, "working");
  assert.equal(sameMesh(next.context.bases[0]!.mesh!, { positions: endorsedPositions, indices: endorsedIndices }), true);
  const continued = developCapability().execute?.(next.context);
  const fromEndorsed = developMorphology(endorsedPositions, endorsedIndices);
  assert.equal(continued?.status, "produced");
  assert.equal(sameMesh(continued!.mesh!, { positions: fromEndorsed.positions, indices: fromEndorsed.indices }), true);
  assert.equal(sameMesh(continued!.mesh!, { positions: expected.positions, indices: expected.indices }), false);

  store.document.instructions.push(instruction("protect-1", [occupancyId], "PROTECT"));
  store.document.revisions.push({
    ...sourceRevision("rev-protect", occupancyId),
    standing: "endorsed",
    execution: "experiment",
    produces: "constraint",
    elementKey: "constraint:protect-1",
    instructionId: "protect-1",
    meshRef: null,
  });
  store.document.workingHeads["constraint:protect-1"] = "rev-protect";
  store.document.revisions.push({
    ...sourceRevision("rev-glaze", occupancyId),
    standing: "endorsed",
    execution: "experiment",
    produces: "glazing",
    elementKey: "glazing:glaze-1",
    meshRef: endorsedRef,
  });
  store.document.workingHeads["glazing:glaze-1"] = "rev-glaze";
  const accumulated = operationInputs(store, develop, "experiment", "pose-unverified", []);
  assert.equal(accumulated.context.geometry.solids[0]?.basis, "endorsed");
  assert.equal(accumulated.context.geometry.constraints.some((item) => item.elementKey === "constraint:protect-1" && item.standing === "endorsed"), true);
  assert.equal(accumulated.context.geometry.endorsedElements.some((item) => item.elementKey === "glazing:glaze-1"), true);
  assert.equal(accumulated.context.geometry.voidShell.verified, false);

  const production = operationInputs(store, develop, "production", "pose-unverified", []);
  assert.equal(production.context.workingGeometry.length, 0);
  assert.equal(production.context.bases[0]?.origin, "source");
  assert.equal(production.context.geometry.solids[0]?.basis, "refined");
  assert.equal(production.context.geometry.endorsedElements.length, 0);
  assert.equal(production.context.geometry.constraints.length, 0);
  assert.equal(production.context.geometry.voidShell.mesh, accumulated.context.geometry.voidShell.mesh);
  assert.equal(sameMesh(production.context.bases[0]!.mesh!, refined), true);

  const extend = perimeterFromInstruction(instruction("extend", ["not-a", "not-b"], "EXTEND"));
  assert.equal(extend.status, "failed");
  assert.match(extend.message, /no refined copy/);
  assert.equal(extend.mesh, null);

  for (const [file, hash] of before) assert.equal(hashFile(file), hash);
  console.log(JSON.stringify({
    occupancyId,
    refinedBaseline: true,
    endorsedInheritance: true,
    productionUsesRefinedSource: true,
    geometricInput: true,
    voidMeshUnverified: true,
    cumulativeSeparateFromExperiment: true,
  }));
  console.log("interpretation baseline ok");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
