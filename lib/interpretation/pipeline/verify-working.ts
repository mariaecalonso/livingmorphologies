/**
 * Cumulative provisional development.
 * Run: npx tsx lib/interpretation/pipeline/verify-working.ts
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ArchitecturalIntent, CapabilityProduces, GeometryInstruction, RegisteredCapability } from "./contracts";
import { emptySubjects, intentRevision } from "./contracts";
import { acceptedContext } from "./context";
import type { PipelineInputs } from "./inputs";
import { bindInputs, decideGeometry, declareDependency, fileInstruction, recordIntentApproval, recordOriginals, runJob } from "./lifecycle";
import { createRegistry, registerCapability, selectOperation } from "./registry";
import { loadStore, readMesh } from "./store";
import { operationInputs } from "./working";

const root = mkdtempSync(path.join(tmpdir(), "interpretation-working-"));
process.env.INTERPRETATION_PIPELINE_STORE = root;

function subjects(occupancyId: string) {
  return { ...emptySubjects(), sourceRegions: [{ occupancyId, regionId: null }] };
}

function intent(id: string, category: ArchitecturalIntent["category"], occupancyId: string): ArchitecturalIntent {
  const zoneId = occupancyId === "occ-c" ? "z3" : occupancyId === "occ-b" ? "z2" : "z1";
  return {
    id,
    category,
    name: id,
    scope: "room",
    scopeIds: [occupancyId],
    zoneIds: [zoneId],
    subjects: subjects(occupancyId),
  };
}

function copying(id: string, category: "DEVELOP" | "EXTEND" | "GLAZE", produces: CapabilityProduces): RegisteredCapability {
  return {
    id,
    categories: [category],
    scopes: ["room", "group", "building"],
    requires: ["verified-void-shell"],
    produces,
    defaultForCategory: [category],
    available: true,
    execute: (context) => {
      const base = context.bases.find((item) => item.elementKey.startsWith("occupancy:"));
      const positions = base?.mesh ? new Float32Array(base.mesh.positions) : new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      if (base?.origin === "working" && base.mesh) positions[0] += 1;
      positions[2] = context.workingGeometry.length;
      if (produces === "new-solid") positions[0] = 9;
      const indices = base?.mesh ? new Uint32Array(base.mesh.indices) : new Uint32Array([0, 1, 2]);
      return {
        status: "produced",
        mesh: { positions, indices },
        parameters: { origin: base?.origin ?? "source", working: context.workingGeometry.length },
        message: "Working copy.",
      };
    },
  };
}

function approve(store: ReturnType<typeof loadStore>, item: ArchitecturalIntent, at: string) {
  return recordIntentApproval(store, { intentId: item.id, intentRevision: intentRevision(item), actor: "verify", at });
}

function file(store: ReturnType<typeof loadStore>, item: ArchitecturalIntent, inputs: PipelineInputs) {
  return fileInstruction(store, item, inputs);
}

function post(body: unknown) {
  return new Request("http://pipeline.local/api/interpretation/pipeline", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function main() {
  const bare = createRegistry();
  assert.equal(bare.find((capability) => capability.id === "unavailable.GLAZE")?.available, false);
  const glazeProbe = {
    id: "probe",
    category: "GLAZE",
    scope: "room",
    capabilityId: null,
    subjects: subjects("occ-a"),
  } as GeometryInstruction;
  assert.equal(selectOperation(bare, glazeProbe, "experiment", "verified").status, "unavailable");

  const registry = (["DEVELOP", "EXTEND", "GLAZE"] as const).reduce((current, category) => {
    const produces = category === "DEVELOP" ? "derived-copy" as const : category === "GLAZE" ? "glazing" as const : "new-solid" as const;
    return registerCapability(current, copying(`test.${category.toLowerCase()}`, category, produces));
  }, bare);

  const inputs: PipelineInputs = {
    contract: "interpretation-pipeline-inputs-v1",
    assemblyId: "A07",
    assemblyRevision: "rev-working",
    networkId: "net",
    methodology: {
      organization: "zoning-and-site-strategy",
      geometry: "a07-morphology-and-habitable-clearance",
      groundFloor: "zoning-extent",
      areaRole: "reference-benchmark",
      statement: "Zoning and site strategy determine the intended spatial organization. A07 morphology and habitable-space requirements guide the geometry. The ground floor remains the clear ground inside the selected zoning. Approved program area ranges stay reference benchmarks, and their stored values stay unchanged. Usable area is measured after a space is developed. Square footage does not trim, expand, or reject geometry.",
    },
    occupancy: [
      { occupancyId: "occ-a", zoneId: "z1", programId: "p", finishedClusterId: "c" },
      { occupancyId: "occ-b", zoneId: "z2", programId: "p", finishedClusterId: "c2" },
      { occupancyId: "occ-c", zoneId: "z3", programId: "p", finishedClusterId: "c3" },
    ],
    zones: [
      { id: "z1", name: "One", kind: "workspace" },
      { id: "z2", name: "Two", kind: "workspace" },
      { id: "z3", name: "Three", kind: "workspace" },
    ],
    roomZones: [],
    voidStanding: "pose-unverified",
    voidMessage: "pose",
    ownershipConflicts: [],
    duplicateZoneIds: [],
    roomZonesMissingFromZoning: [],
  };

  let store = bindInputs(loadStore(root), inputs);
  store = recordOriginals(store);
  const sourceOccupancy = store.document.heads["occupancy:occ-c"];

  const protect = intent("keep-c", "PROTECT", "occ-c");
  store = approve(store, protect, "2026-11-28T15:00:00.000Z");
  let filed = file(store, protect, inputs);
  store = filed.store;
  const protectId = filed.instruction.id;
  let ran = runJob(store, registry, { instructionId: protectId, mode: "production", at: "2026-11-28T15:00:01.000Z" });
  store = ran.store;
  assert.equal(ran.job.status, "provisional");
  let decided = decideGeometry(store, { revisionId: ran.job.revisionId!, decision: "accept", actor: "verify", at: "2026-11-28T15:00:02.000Z", voidStanding: "pose-unverified" });
  store = decided.store;
  const acceptedHeads = { ...store.document.heads };
  const acceptedConstraintId = ran.job.revisionId!;
  assert.equal(store.document.heads[`constraint:${protectId}`], acceptedConstraintId);
  assert.equal(store.document.heads["occupancy:occ-c"], sourceOccupancy);

  const first = intent("develop-a", "DEVELOP", "occ-a");
  const roof = intent("roof-a", "EXTEND", "occ-a");
  const other = intent("develop-b", "DEVELOP", "occ-b");
  const glaze = intent("glaze-b", "GLAZE", "occ-b");
  const second = intent("develop-a-again", "DEVELOP", "occ-a");
  for (const item of [first, roof, other, glaze, second]) store = approve(store, item, "2026-11-28T15:01:00.000Z");

  const taken = new Map<string, GeometryInstruction>();
  for (const item of [first, roof, other, glaze]) {
    filed = file(store, item, inputs);
    store = filed.store;
    taken.set(item.id, filed.instruction);
    assert.equal(filed.instruction.status, "ready");
  }
  const developA = taken.get(first.id)!;
  const roofInstruction = taken.get(roof.id)!;
  const developB = taken.get(other.id)!;
  const glazeInstruction = taken.get(glaze.id)!;

  let declared = declareDependency(store, {
    predecessorId: developA.id,
    successorId: roofInstruction.id,
    reason: "The roof is built on the developed solid.",
    actor: "verify",
    at: "2026-11-28T15:01:30.000Z",
  });
  store = declared.store;

  ran = runJob(store, registry, { instructionId: developA.id, mode: "experiment", at: "2026-11-28T15:02:00.000Z" });
  store = ran.store;
  assert.equal(ran.job.validation, "unvalidated");
  assert.equal(ran.job.productionAcceptance, "blocked");
  const firstRevision = ran.job.revisionId!;
  const firstMesh = readMesh(store, store.document.revisions.find((revision) => revision.id === firstRevision)?.meshRef ?? null);
  assert.equal(firstMesh?.positions[0], 0);
  assert.equal(firstMesh?.positions[2], 0);
  assert.throws(
    () => decideGeometry(store, { revisionId: firstRevision, decision: "accept", actor: "verify", at: "2026-11-28T15:02:01.000Z", voidStanding: "verified" }),
    /Experimental geometry/,
  );

  ran = runJob(store, registry, { instructionId: roofInstruction.id, mode: "experiment", at: "2026-11-28T15:02:03.000Z" });
  store = ran.store;
  assert.equal(ran.job.status, "blocked");
  assert.match(ran.job.reasons[0] ?? "", /Waiting on/);

  const route = await import("../../../app/api/interpretation/pipeline/route");
  assert.equal((await route.POST(post({ action: "decide", revisionId: firstRevision, decision: "endorse", actor: "verify", at: "2026-11-28T15:02:04.000Z" }))).status, 200);
  store = loadStore(root);
  assert.equal(store.document.workingHeads["occupancy:occ-a"], firstRevision);
  assert.deepEqual(store.document.heads, acceptedHeads);
  assert.equal(acceptedContext(store).acceptedGeometry.length, 0);
  assert.equal(acceptedContext(store).engineBases.every((head) => head.execution === "source"), true);

  ran = runJob(store, registry, { instructionId: roofInstruction.id, mode: "experiment", at: "2026-11-28T15:02:05.000Z" });
  store = ran.store;
  assert.equal(ran.job.status, "provisional");
  const roofRevision = ran.job.revisionId!;
  const roofMesh = readMesh(store, store.document.revisions.find((revision) => revision.id === roofRevision)?.meshRef ?? null);
  assert.equal(roofMesh?.positions[0], 9);
  assert.equal(roofMesh?.positions[2], 1);
  decided = decideGeometry(store, { revisionId: roofRevision, decision: "endorse", actor: "verify", at: "2026-11-28T15:02:05.000Z" });
  store = decided.store;
  assert.equal(store.document.workingHeads[`part:${roofInstruction.id}`], roofRevision);
  assert.equal(store.document.workingHeads["occupancy:occ-a"], firstRevision);

  declared = declareDependency(store, {
    predecessorId: developB.id,
    successorId: glazeInstruction.id,
    reason: "The glazing follows the development of the second solid.",
    actor: "verify",
    at: "2026-11-28T15:02:50.000Z",
  });
  store = declared.store;
  ran = runJob(store, registry, { instructionId: developB.id, mode: "experiment", at: "2026-11-28T15:03:00.000Z" });
  store = ran.store;
  const solidB = ran.job.revisionId!;
  decided = decideGeometry(store, { revisionId: solidB, decision: "endorse", actor: "verify", at: "2026-11-28T15:03:01.000Z" });
  store = decided.store;
  ran = runJob(store, registry, { instructionId: glazeInstruction.id, mode: "experiment", at: "2026-11-28T15:03:03.000Z" });
  store = ran.store;
  assert.equal(ran.job.status, "provisional");
  const glazeRevision = ran.job.revisionId!;
  const solidBMesh = store.document.revisions.find((revision) => revision.id === solidB)?.meshRef;
  decided = decideGeometry(store, { revisionId: glazeRevision, decision: "endorse", actor: "verify", at: "2026-11-28T15:03:04.000Z" });
  store = decided.store;
  assert.equal(store.document.workingHeads[`glazing:${glazeInstruction.id}`], glazeRevision);
  assert.equal(store.document.workingHeads["occupancy:occ-b"], solidB);
  assert.equal(store.document.revisions.find((revision) => revision.id === solidB)?.meshRef, solidBMesh);

  filed = file(store, second, inputs);
  store = filed.store;
  const developAgain = filed.instruction;
  ran = runJob(store, registry, { instructionId: developAgain.id, mode: "experiment", at: "2026-11-28T15:04:00.000Z" });
  store = ran.store;
  assert.match(ran.job.reasons[0] ?? "", /Architectural dependency required/);
  declared = declareDependency(store, {
    predecessorId: developA.id,
    successorId: developAgain.id,
    reason: "The second development continues the first solid.",
    actor: "verify",
    at: "2026-11-28T15:04:01.000Z",
  });
  store = declared.store;
  declared = declareDependency(store, {
    predecessorId: roofInstruction.id,
    successorId: developAgain.id,
    reason: "The continued solid acknowledges the roof already built on it.",
    actor: "verify",
    at: "2026-11-28T15:04:02.000Z",
  });
  store = declared.store;
  ran = runJob(store, registry, { instructionId: developAgain.id, mode: "production", at: "2026-11-28T15:04:03.000Z" });
  store = ran.store;
  assert.equal(ran.job.status, "blocked");
  assert.match(ran.job.reasons[0] ?? "", /Waiting on/);

  const productionView = operationInputs(store, developAgain, "production", "pose-unverified", []);
  assert.equal(productionView.context.workingGeometry.length, 0);
  assert.equal(productionView.context.bases[0]?.origin, "source");

  ran = runJob(store, registry, { instructionId: developAgain.id, mode: "experiment", at: "2026-11-28T15:04:05.000Z" });
  store = ran.store;
  assert.equal(ran.job.status, "provisional");
  const secondRevision = ran.job.revisionId!;
  const secondRecord = store.document.revisions.find((revision) => revision.id === secondRevision);
  const secondMesh = readMesh(store, secondRecord?.meshRef ?? null);
  assert.equal(secondMesh?.positions[0], 1);
  assert.ok((secondMesh?.positions[2] ?? 0) >= 3);
  assert.equal(secondRecord?.parentRevisionId, firstRevision);
  assert.equal(secondRecord?.baseRevisionIds.includes(firstRevision), true);
  assert.equal(secondRecord?.baseRevisionIds.includes(roofRevision), true);
  assert.equal(readMesh(store, store.document.revisions.find((revision) => revision.id === firstRevision)?.meshRef ?? null)?.positions[0], 0);

  decided = decideGeometry(store, { revisionId: secondRevision, decision: "endorse", actor: "verify", at: "2026-11-28T15:04:06.000Z" });
  store = decided.store;
  assert.equal(store.document.workingHeads["occupancy:occ-a"], secondRevision);
  assert.equal(store.document.revisions.find((revision) => revision.id === firstRevision)?.standing, "superseded");
  assert.equal(store.document.revisions.find((revision) => revision.id === roofRevision)?.stale, true);
  assert.equal(store.document.workingHeads[`part:${roofInstruction.id}`], undefined);
  assert.equal(store.document.workingHeads["occupancy:occ-b"], solidB);
  assert.equal(store.document.workingHeads[`glazing:${glazeInstruction.id}`], glazeRevision);
  assert.deepEqual(store.document.heads, acceptedHeads);
  assert.throws(
    () => decideGeometry(store, { revisionId: secondRevision, decision: "accept", actor: "verify", at: "2026-11-28T15:04:07.000Z", voidStanding: "verified" }),
    /provisional/,
  );

  const retracted = await route.POST(post({ action: "retract", elementKey: "occupancy:occ-a", actor: "verify", at: "2026-11-28T15:05:00.000Z" }));
  assert.equal(retracted.status, 200);
  store = loadStore(root);
  assert.equal(store.document.workingHeads["occupancy:occ-a"], firstRevision);
  assert.equal(store.document.revisions.find((revision) => revision.id === firstRevision)?.standing, "endorsed");
  assert.equal(store.document.revisions.find((revision) => revision.id === roofRevision)?.stale, true);
  assert.equal(store.document.revisions.find((revision) => revision.id === glazeRevision)?.stale, false);
  assert.equal(store.document.workingHeads[`glazing:${glazeInstruction.id}`], glazeRevision);
  assert.deepEqual(store.document.heads, acceptedHeads);
  assert.equal(store.document.revisions.find((revision) => revision.id === acceptedConstraintId)?.standing, "accepted");

  store = bindInputs(store, { ...inputs, assemblyRevision: "rev-working-2" });
  assert.equal(store.document.workingHeads["occupancy:occ-a"], undefined);
  assert.equal(store.document.workingHeads["occupancy:occ-b"], undefined);
  assert.equal(store.document.workingHeads[`glazing:${glazeInstruction.id}`], undefined);
  assert.equal(store.document.revisions.find((revision) => revision.id === firstRevision)?.stale, true);
  assert.equal(store.document.revisions.find((revision) => revision.id === acceptedConstraintId)?.stale, true);
  assert.equal(store.document.heads[`constraint:${protectId}`], acceptedConstraintId);

  console.log("interpretation pipeline working ok");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
