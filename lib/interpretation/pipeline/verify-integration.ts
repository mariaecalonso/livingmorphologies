/**
 * End-to-end double approval through the pipeline API.
 * Run: npx tsx lib/interpretation/pipeline/verify-integration.ts
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ArchitecturalIntent } from "./contracts";
import { emptySubjects } from "./contracts";

const root = mkdtempSync(path.join(tmpdir(), "interpretation-pipeline-api-"));
process.env.INTERPRETATION_PIPELINE_STORE = root;

async function main() {
  const route = await import("../../../app/api/interpretation/pipeline/route");
  const protect: ArchitecturalIntent = {
    id: "staff:protect-air",
    category: "PROTECT",
    name: "Keep the staff air",
    scope: "room",
    scopeIds: ["private-staff-lobby"],
    zoneIds: ["z15"],
    subjects: {
      ...emptySubjects(),
      sourceRegions: [{ occupancyId: "occ-z15--3", regionId: "overhead" }],
      protectedVolumes: [{ id: "air", zoneIds: ["z15"], statement: "habitable air" }],
    },
  };
  const extend: ArchitecturalIntent = {
    id: "staff:extend-overhead",
    category: "EXTEND",
    name: "Extend one overhead",
    scope: "room",
    scopeIds: ["private-staff-lobby"],
    zoneIds: ["z15"],
    subjects: {
      ...emptySubjects(),
      sourceRegions: [{ occupancyId: "occ-z15--3", regionId: "overhead" }],
      enclosureDomains: [{ id: "court", zoneIds: ["z15"], occupancyIds: [] }],
    },
  };

  const view = await (await route.GET()).json() as {
    workflow: { id: string; standing: string }[];
    executionPipeline: string[];
    voidVerification: { standing: string; requirements: { id: string; present: boolean }[]; headerFields: string[]; observed: { minSolidGapFt: number | null; statedMinimumGapFt: number | null } | null };
    capabilities: { id: string; available: boolean }[];
  };
  assert.deepEqual(view.executionPipeline, ["intention-approval", "orchestration", "validation", "geometry-approval"]);
  assert.equal(view.workflow.find((stage) => stage.id === "engine")?.standing, "implemented");
  assert.equal(view.workflow.find((stage) => stage.id === "atlas")?.standing, "pending-integration");
  assert.equal(view.workflow.find((stage) => stage.id === "orchestration")?.standing, "implemented");
  assert.equal(view.voidVerification.standing, "pose-unverified");
  assert.equal(view.voidVerification.requirements.every((item) => item.present === false), true);
  assert.equal(view.voidVerification.headerFields.includes("poses"), false);
  assert.equal(view.voidVerification.headerFields.includes("solidCount"), true);
  assert.equal(typeof view.voidVerification.observed?.minSolidGapFt, "number");
  assert.equal(view.voidVerification.observed?.statedMinimumGapFt, 2.5);
  assert.equal(view.capabilities.find((capability) => capability.id === "unavailable.EXTEND")?.available, false);
  assert.equal(view.capabilities.find((capability) => capability.id === "engine.perimeter")?.available, true);
  assert.equal(view.capabilities.find((capability) => capability.id === "pipeline.constraint")?.available, true);

  const refused = await route.POST(post({ action: "register-capability", id: "remote.extend" }));
  assert.equal(refused.status, 405);

  const missingOwner = await route.POST(post({ action: "resolve-zone", zoneId: "z18", actor: "verify" }));
  assert.equal(missingOwner.status, 409);

  assert.equal((await route.POST(post({ action: "bind" }))).status, 200);
  assert.equal((await route.POST(post({ action: "approve-intent", intent: protect, actor: "verify", at: "2026-11-28T13:00:00.000Z" }))).status, 200);
  assert.equal((await route.POST(post({ action: "approve-intent", intent: extend, actor: "verify", at: "2026-11-28T13:00:01.000Z" }))).status, 200);
  const filedProtect = await (await route.POST(post({ action: "file-intent", intent: protect }))).json() as { instruction: { id: string; status: string } };
  const filedExtend = await (await route.POST(post({ action: "file-intent", intent: extend }))).json() as { instruction: { id: string; status: string } };
  assert.equal(filedProtect.instruction.status, "ready");
  assert.equal(filedExtend.instruction.status, "ready");

  const undeclared = await (await route.POST(post({
    action: "run",
    instructionId: filedExtend.instruction.id,
    mode: "production",
    at: "2026-11-28T13:01:00.000Z",
  }))).json() as { job: { status: string; reasons: string[]; geometryGenerated: boolean } };
  assert.equal(undeclared.job.status, "blocked");
  assert.match(undeclared.job.reasons[0] ?? "", /Architectural dependency required/);
  assert.equal(undeclared.job.geometryGenerated, false);

  const declared = await route.POST(post({
    action: "declare-dependency",
    predecessorId: filedProtect.instruction.id,
    successorId: filedExtend.instruction.id,
    reason: "The extension must keep the approved habitable air.",
    actor: "verify",
    at: "2026-11-28T13:02:00.000Z",
  }));
  assert.equal(declared.status, 200);

  const waiting = await (await route.POST(post({
    action: "run",
    instructionId: filedExtend.instruction.id,
    mode: "production",
    at: "2026-11-28T13:03:00.000Z",
  }))).json() as { job: { status: string; reasons: string[] } };
  assert.equal(waiting.job.status, "blocked");
  assert.match(waiting.job.reasons[0] ?? "", /Waiting on/);

  const provisional = await (await route.POST(post({
    action: "run",
    instructionId: filedProtect.instruction.id,
    mode: "production",
    at: "2026-11-28T13:04:00.000Z",
  }))).json() as { job: { status: string; revisionId: string; geometryGenerated: boolean } };
  assert.equal(provisional.job.status, "provisional");
  assert.equal(provisional.job.geometryGenerated, false);

  const accepted = await (await route.POST(post({
    action: "decide",
    revisionId: provisional.job.revisionId,
    decision: "accept",
    actor: "verify",
    at: "2026-11-28T13:05:00.000Z",
  }))).json() as { context: { constraintsInForce: { intentId: string | null }[]; acceptedGeometry: unknown[]; engineBases: { execution: string }[]; excludedFromCurrent: unknown[] } };
  assert.equal(accepted.context.constraintsInForce.some((item) => item.intentId === "staff:protect-air"), true);
  assert.equal(accepted.context.acceptedGeometry.length, 0);
  assert.equal(accepted.context.engineBases.every((item) => item.execution === "source"), true);

  const after = await (await route.POST(post({
    action: "run",
    instructionId: filedExtend.instruction.id,
    mode: "production",
    at: "2026-11-28T13:06:00.000Z",
  }))).json() as { job: { status: string; geometryGenerated: boolean; productionAcceptance: string; reasons: string[] } };
  assert.equal(after.job.status, "blocked");
  assert.match(after.job.reasons[0] ?? "", /void outer shell/);
  assert.equal(after.job.geometryGenerated, false);
  assert.equal(after.job.productionAcceptance, "blocked");

  const snapshot = await (await route.GET()).json() as { context: { constraintsInForce: unknown[] }; inputs: { ownershipConflicts: { zoneId: string; roomIds: string[] }[] } };
  assert.equal(snapshot.context.constraintsInForce.length, 1);
  assert.deepEqual(
    snapshot.inputs.ownershipConflicts.map((conflict) => `${conflict.zoneId}:${conflict.roomIds.join("+")}`),
    [
      "z18:product-design-studio+prototyping-fabrication-lab",
      "z19:product-design-studio+prototyping-fabrication-lab",
    ],
  );
  console.log("interpretation pipeline integration ok");
}

function post(body: unknown) {
  return new Request("http://pipeline.local/api/interpretation/pipeline", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
