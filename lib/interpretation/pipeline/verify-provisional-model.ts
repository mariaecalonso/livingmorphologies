/**
 * Provisional integrated model contract.
 * Run: npx tsx lib/interpretation/pipeline/verify-provisional-model.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decodeMesh } from "@/lib/interpretation/decode";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { displayedGroundPlate } from "@/lib/interpretation/spaces-floor-mesh";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";
import { readPlacedMesh } from "@/lib/interpretation/engine/source-mesh";
import type { RevisionRecord } from "./contracts";
import { assembleProvisionalModel, PROVISIONAL_FLOOR_MESH_REF, readProvisionalModel, readStoredSharedFloor, type RefinedSolid } from "./provisional-model";
import { loadStore, writeMesh } from "./store";
import { validateForAcceptance } from "./validate";

function hashFile(file: string) {
  return createHash("sha1").update(readFileSync(file)).digest("hex");
}

function revision(partial: Pick<RevisionRecord, "id" | "elementKey" | "execution" | "standing" | "meshRef" | "occupancyIds" | "produces"> & Partial<RevisionRecord>): RevisionRecord {
  return {
    parentRevisionId: null,
    instructionId: null,
    validated: false,
    unvalidatedReason: "Experimental execution is not a production result.",
    stale: false,
    capabilityId: null,
    parameterHash: null,
    lineage: null,
    supersededBy: null,
    baseRevisionIds: [],
    replacedHeads: [],
    replacedWorking: [],
    ...partial,
  };
}

function triangle(origin: number): RefinedSolid {
  return {
    positions: new Float32Array([origin, 0, 0, origin + 1, 0, 0, origin, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    meshRef: "",
  };
}

function refined(occupancyId: string): RefinedSolid {
  const origin = occupancyId === "occ-a" ? 1 : occupancyId === "occ-c" ? 5 : 3;
  return { ...triangle(origin), meshRef: `refined:${occupancyId}` };
}

function sameMesh(left: { positions: Float32Array; indices: Uint32Array }, right: { positions: Float32Array; indices: Uint32Array }) {
  if (left.positions.length !== right.positions.length || left.indices.length !== right.indices.length) return false;
  for (let index = 0; index < left.positions.length; index += 1) if (left.positions[index] !== right.positions[index]) return false;
  for (let index = 0; index < left.indices.length; index += 1) if (left.indices[index] !== right.indices[index]) return false;
  return true;
}

async function main() {
  const watched = [
    path.join(process.cwd(), "data", "interpretation", "spaces-draft.json"),
    path.join(process.cwd(), "data", "interpretation", "smoothed-morphology.json"),
    path.join(process.cwd(), "data", "skill5", "cluster-assemblies.json"),
    path.join(process.cwd(), "data", "skill5", "downstream-pipeline.json"),
  ].filter((file) => existsSync(file));
  const before = watched.map((file) => [file, hashFile(file)] as const);

  const floor = readStoredSharedFloor();
  assert.ok(floor && floor.cells.length > 0, "the stored shared floor is present");
  assert.equal(floor.cellFt, 2);

  const root = mkdtempSync(path.join(tmpdir(), "interpretation-provisional-"));
  const store = loadStore(root);
  store.document.assemblyId = "A07";
  store.document.assemblyRevision = "rev-model";
  const developed = writeMesh(store, triangle(7).positions, triangle(7).indices);
  const roof = writeMesh(store, triangle(9).positions, triangle(9).indices);
  const glaze = writeMesh(store, triangle(4).positions, triangle(4).indices);
  store.document.revisions.push(
    revision({ id: "rev-source-a", elementKey: "occupancy:occ-a", execution: "source", standing: "original", meshRef: "source:p/a", occupancyIds: ["occ-a"], produces: null, validated: true, unvalidatedReason: null }),
    revision({ id: "rev-source-b", elementKey: "occupancy:occ-b", execution: "source", standing: "original", meshRef: "source:p/b", occupancyIds: ["occ-b"], produces: null, validated: true, unvalidatedReason: null }),
    revision({ id: "rev-develop", elementKey: "occupancy:occ-a", execution: "experiment", standing: "endorsed", meshRef: developed, occupancyIds: ["occ-a"], produces: "derived-copy", parentRevisionId: "rev-source-a", capabilityId: "engine.develop" }),
    revision({ id: "rev-roof", elementKey: "part:roof", execution: "experiment", standing: "endorsed", meshRef: roof, occupancyIds: ["occ-a"], produces: "new-solid", capabilityId: "engine.perimeter" }),
    revision({ id: "rev-glaze", elementKey: "glazing:glass", execution: "experiment", standing: "endorsed", meshRef: glaze, occupancyIds: ["occ-b"], produces: "glazing" }),
    revision({ id: "rev-keep", elementKey: "constraint:keep", execution: "experiment", standing: "endorsed", meshRef: null, occupancyIds: ["occ-b"], produces: "constraint" }),
    revision({ id: "rev-stale", elementKey: "occupancy:occ-c", execution: "experiment", standing: "endorsed", meshRef: developed, occupancyIds: ["occ-c"], produces: "derived-copy", stale: true }),
  );
  store.document.heads["occupancy:occ-a"] = "rev-source-a";
  store.document.heads["occupancy:occ-b"] = "rev-source-b";
  store.document.workingHeads["occupancy:occ-a"] = "rev-develop";
  store.document.workingHeads["part:roof"] = "rev-roof";
  store.document.workingHeads["glazing:glass"] = "rev-glaze";
  store.document.workingHeads["constraint:keep"] = "rev-keep";
  store.document.workingHeads["occupancy:occ-c"] = "rev-stale";

  const occupancy = [
    { occupancyId: "occ-a", zoneId: "z1", programId: "p", finishedClusterId: "a" },
    { occupancyId: "occ-b", zoneId: "z2", programId: "p", finishedClusterId: "b" },
    { occupancyId: "occ-c", zoneId: "z3", programId: "p", finishedClusterId: "c" },
  ];
  const plateSource = encodeMesh(new Float32Array([0, 0, 0, 2, 0, 0, 0, 0.45, 0]), new Uint32Array([0, 1, 2]));
  const floorPlate = { positions: plateSource.positions, indices: plateSource.indices, meshRef: PROVISIONAL_FLOOR_MESH_REF as typeof PROVISIONAL_FLOOR_MESH_REF };
  const model = assembleProvisionalModel({
    assemblyId: "A07",
    assemblyRevision: "rev-model",
    occupancy,
    store,
    readSource: refined,
    floorPlate,
    missingFloor: null,
    workingApplied: true,
  });

  assert.equal(model.contract, "interpretation-provisional-model-v1");
  assert.equal(model.acceptance, "provisional");
  assert.equal(model.productionModel.fulfilled, false);
  assert.equal(model.productionModel.outputGeometryRef, null);
  assert.deepEqual(model.coordinates, { frame: "site", x: "east", y: "up", z: "north", unit: "foot" });
  assert.deepEqual(model.omittedSourceIds, ["occ-a"]);
  const ids = model.elements.map((element) => element.id);
  assert.deepEqual(ids, ["solid:occ-a", "solid:occ-b", "solid:occ-c", "glazing:glass", "part:roof", "shared-floor"]);
  assert.equal(new Set(ids).size, ids.length);
  const solidA = model.elements[0];
  assert.equal(solidA.material, "modified-cluster");
  assert.equal(solidA.replacesOccupancyId, "occ-a");
  assert.equal(solidA.revisionId, "rev-develop");
  assert.equal(solidA.capabilityId, "engine.develop");
  assert.equal(decodeMesh(solidA.geometry!).positions[0], 7);
  const solidB = model.elements[1];
  assert.equal(solidB.material, "refined-cluster");
  assert.equal(solidB.execution, "refined");
  assert.equal(solidB.produces, "refined");
  assert.equal(solidB.revisionId, null);
  assert.equal(solidB.parentRevisionId, "rev-source-b");
  assert.equal(solidB.meshRef, "refined:occ-b");
  assert.equal(decodeMesh(solidB.geometry!).positions[0], 3);
  const solidC = model.elements[2];
  assert.equal(solidC.material, "refined-cluster");
  assert.equal(solidC.meshRef, "refined:occ-c");
  assert.equal(decodeMesh(solidC.geometry!).positions[0], 5);
  assert.deepEqual(model.missingRefined, []);
  assert.equal(model.elements.find((element) => element.id === "part:roof")?.material, "architectural-element");
  assert.equal(model.elements.find((element) => element.id === "glazing:glass")?.material, "glazing");
  const sharedFloor = model.elements.find((element) => element.id === "shared-floor");
  assert.equal(sharedFloor?.material, "shared-floor");
  assert.equal(sharedFloor?.meshRef, PROVISIONAL_FLOOR_MESH_REF);
  assert.equal(sharedFloor?.geometry?.positions, floorPlate.positions);
  assert.equal(sharedFloor?.geometry?.indices, floorPlate.indices);
  assert.equal(sharedFloor?.geometry?.triangles, 1);
  assert.equal(model.missingFloor, null);
  assert.equal(model.elements.some((element) => element.id.startsWith("constraint:")), false);
  assert.equal(store.document.heads["occupancy:occ-a"], "rev-source-a");

  const untouched = assembleProvisionalModel({
    assemblyId: "A07",
    assemblyRevision: "other",
    occupancy,
    store,
    readSource: refined,
    floorPlate: null,
    missingFloor: "The zoning-union plate for the ground proposal is not available.",
    workingApplied: false,
  });
  assert.equal(untouched.workingApplied, false);
  assert.deepEqual(untouched.omittedSourceIds, []);
  assert.equal(untouched.elements.filter((element) => element.material === "refined-cluster").length, 3);
  assert.equal(untouched.elements.find((element) => element.id === "shared-floor")?.geometry, null);
  assert.equal(untouched.missingFloor, "The zoning-union plate for the ground proposal is not available.");
  assert.equal(untouched.productionModel.fulfilled, false);

  const gap = assembleProvisionalModel({
    assemblyId: "A07",
    assemblyRevision: "rev-model",
    occupancy: [occupancy[1]],
    store,
    readSource: () => ({ missing: "occ-b is not in the refined layer." }),
    floorPlate: null,
    missingFloor: "The zoning-union plate for the ground proposal is not available.",
    workingApplied: false,
  });
  assert.deepEqual(gap.missingRefined, [{ occupancyId: "occ-b", reason: "occ-b is not in the refined layer." }]);
  assert.equal(gap.elements[0].geometry, null);
  assert.equal(gap.elements[0].meshRef, null);
  assert.equal(gap.elements[0].material, "refined-cluster");

  const blocked = validateForAcceptance({
    instructionId: "develop",
    category: "DEVELOP",
    mode: "experiment",
    voidStanding: "pose-unverified",
    geometryGenerated: true,
    ownershipUnresolved: false,
  });
  assert.equal(blocked.productionAcceptance, "blocked");
  assert.equal(blocked.validated, false);

  const live = await readProvisionalModel();
  assert.equal(live.acceptance, "provisional");
  assert.equal(live.productionModel.fulfilled, false);
  assert.equal(live.productionModel.outputGeometryRef, null);
  assert.deepEqual(live.missingRefined, []);
  const solids = live.elements.filter((element) => element.material === "refined-cluster");
  assert.equal(solids.length, 54);
  let differedFromRaw = 0;
  for (const solid of solids) {
    assert.equal(solid.occupancyId && solid.meshRef, `refined:${solid.occupancyId}`);
    assert.equal(solid.execution, "refined");
    assert.equal(solid.revisionId, null);
    assert.equal(solid.meshRef?.startsWith("source:"), false);
    const part = readSmoothedPart(solid.occupancyId!);
    const positionBytes = Buffer.from(part.positions, "base64");
    const indexBytes = Buffer.from(part.indices, "base64");
    const expected = {
      positions: new Float32Array(positionBytes.buffer.slice(positionBytes.byteOffset, positionBytes.byteOffset + positionBytes.byteLength)),
      indices: new Uint32Array(indexBytes.buffer.slice(indexBytes.byteOffset, indexBytes.byteOffset + indexBytes.byteLength)),
    };
    const actual = decodeMesh(solid.geometry!);
    assert.equal(sameMesh(actual, expected), true, solid.occupancyId!);
    const raw = readPlacedMesh(solid.occupancyId!);
    if (raw && !sameMesh(actual, { positions: raw.positions, indices: raw.indices })) differedFromRaw += 1;
  }
  assert.equal(differedFromRaw, 54);

  const emittedFloor = live.elements.find((element) => element.id === "shared-floor");
  assert.equal(emittedFloor?.id, "shared-floor");
  assert.equal(emittedFloor?.meshRef, PROVISIONAL_FLOOR_MESH_REF);
  assert.equal(live.missingFloor, null);
  const draft = JSON.parse(readFileSync(path.join(process.cwd(), "data", "interpretation", "spaces-draft.json"), "utf8")) as {
    cellFt: number;
    zoneIds: string[];
    proposals: { id?: string; status?: string; cells?: { ix: number; iz: number; y: number }[] }[];
  };
  const displayed = await displayedGroundPlate(draft);
  assert.ok(displayed, "Proposed Only has a zoning-union plate");
  assert.equal(emittedFloor?.geometry?.positions, displayed.positions);
  assert.equal(emittedFloor?.geometry?.indices, displayed.indices);
  const floorTriangles = Buffer.from(displayed.indices, "base64").byteLength / 12;
  assert.equal(emittedFloor?.geometry?.triangles, floorTriangles);
  console.log(JSON.stringify({
    refinedSolids: solids.length,
    floorMatch: true,
    floorTriangles,
    floorMeshRef: emittedFloor?.meshRef,
    coordinates: live.coordinates,
    acceptance: live.acceptance,
    productionFulfilled: live.productionModel.fulfilled,
    outputGeometryRef: live.productionModel.outputGeometryRef,
  }));

  for (const [file, hash] of before) assert.equal(hashFile(file), hash);
  console.log("interpretation provisional model ok");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
