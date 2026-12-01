/**
 * Foundation checks for the Architectural Interpretation pipeline.
 * Run: npx tsx lib/interpretation/pipeline/verify.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ArchitecturalIntent, GeometrySubjects, RegisteredCapability } from "./contracts";
import { INTERVENTION_CATEGORIES, emptySubjects, intentRevision } from "./contracts";
import { compileInstruction, readAtlasIntent, readAtlasIntents } from "./compile";
import { mayDevelopRegion, openSkyZones, preserveChanged, staffLobbyConstraintScope, zoneEnvelope } from "./constraint-geometry";
import { auditStaffDevelop, enforcedStaffScope } from "./staff-enforcement";
import { enclosureHandoff } from "./enclosure-handoff";
import { readPipelineInputs } from "./inputs";
import { buildMultiProfileOverhead } from "@/lib/interpretation/lobby/multi-profile-overhead";
import { publishedEnclosureConstraints } from "./enclosure-constraints";
import { EXTERIOR_ROOF_STOPPED, OPERATION_SCOPE, readSpatialIntentions, SPATIAL_INTENTION_KINDS, THREE_ROOM_TRIAL } from "./scope";
import { declareDependency, approveScope, bindInputs, decideGeometry, fileInstruction, recordIntentApproval, recordOriginals, resolveZoneOwner, runJob, undoAcceptance } from "./lifecycle";
import { orderInstructions } from "./order";
import { createRegistry, listedCategories, registerCapability, selectOperation } from "./registry";
import { loadStore } from "./store";
import { validateForAcceptance } from "./validate";
import type { PipelineInputs } from "./inputs";

function hashFile(file: string) {
  return createHash("sha1").update(readFileSync(file)).digest("hex");
}

function subjects(partial: Partial<GeometrySubjects>): GeometrySubjects {
  return { ...emptySubjects(), ...partial };
}

function intent(partial: Partial<ArchitecturalIntent> & Pick<ArchitecturalIntent, "id" | "category" | "name">): ArchitecturalIntent {
  return {
    scope: "room",
    scopeIds: ["private-staff-lobby"],
    zoneIds: ["z15"],
    subjects: subjects({ protectedVolumes: [{ id: `${partial.id}:duty`, zoneIds: [], statement: "habitable interior" }] }),
    ...partial,
  };
}

function fixtureInputs(conflicts: PipelineInputs["ownershipConflicts"] = []): Pick<PipelineInputs, "assemblyId" | "assemblyRevision" | "voidStanding" | "zones" | "occupancy" | "ownershipConflicts"> {
  return {
    assemblyId: "A07",
    assemblyRevision: "rev-a",
    voidStanding: "pose-unverified",
    zones: [
      { id: "z15", name: "Lobby", kind: "lobby" },
      { id: "z18", name: "Workspace 9", kind: "workspace" },
      { id: "z19", name: "Workspace 10", kind: "workspace" },
    ],
    occupancy: [
      { occupancyId: "occ-z15--3", zoneId: "z15", programId: "lobby-lobby", finishedClusterId: "lobby-lobby:0" },
      { occupancyId: "occ-z15--5", zoneId: "z15", programId: "lobby-lobby", finishedClusterId: "lobby-lobby:1" },
      { occupancyId: "occ-z15--1", zoneId: "z15", programId: "lobby-lobby", finishedClusterId: "lobby-lobby:2" },
    ],
    ownershipConflicts: conflicts,
  };
}

function approve(store: ReturnType<typeof loadStore>, item: ArchitecturalIntent, at: string) {
  return recordIntentApproval(store, { intentId: item.id, intentRevision: intentRevision(item), actor: "verify", at });
}

async function main() {
const atlasPath = path.join(process.cwd(), "data", "interpretation", "decision-atlas.json");
const assemblyPath = path.join(process.cwd(), "data", "skill5", "cluster-assemblies.json");
const zoningPath = path.join(process.cwd(), "data", "skill5", "designer-zoning.json");
const floorPath = path.join(process.cwd(), "data", "interpretation", "spaces-draft.json");
const before = [atlasPath, assemblyPath, zoningPath, floorPath].map((file) => [file, hashFile(file)] as const);

assert.deepEqual([...INTERVENTION_CATEGORIES], ["PROTECT", "PRESERVE", "DEVELOP", "EXTEND", "CONNECT", "CARVE", "GLAZE"]);

const registry = createRegistry();
assert.deepEqual(listedCategories(registry), [...INTERVENTION_CATEGORIES]);
for (const category of INTERVENTION_CATEGORIES) {
  const slot = registry.find((capability) => capability.id === `unavailable.${category}`);
  assert.equal(slot?.available, false);
  assert.equal(slot?.execute, undefined);
}
assert.equal(registry.filter((capability) => capability.available).map((capability) => capability.id).join(","), "pipeline.constraint");

const inputs = await readPipelineInputs();
assert.equal(inputs.assemblyId, "A07");
assert.equal(inputs.occupancy.length, 54);
assert.equal(inputs.methodology.organization, "zoning-and-site-strategy");
assert.equal(inputs.methodology.geometry, "a07-morphology-and-habitable-clearance");
assert.equal(inputs.methodology.groundFloor, "zoning-extent");
assert.equal(inputs.methodology.areaRole, "reference-benchmark");
assert.notEqual(inputs.voidStanding, "verified");
assert.deepEqual(inputs.duplicateZoneIds, []);
assert.deepEqual(
  inputs.ownershipConflicts.map((conflict) => `${conflict.zoneId}:${conflict.zoneName}:${conflict.kind}:${conflict.roomIds.join("+")}`),
  [
    "z18:Workspace 9:workspace:product-design-studio+prototyping-fabrication-lab",
    "z19:Workspace 10:workspace:product-design-studio+prototyping-fabrication-lab",
  ],
);

const protect = readAtlasIntent("public-lobby:protect-volume");
assert.equal(protect.category, "PROTECT");
assert.ok(protect.subjects.enclosureDomains.length > 1, "a protect intention keeps every approach");
assert.ok(protect.subjects.protectedVolumes.length > 1);
assert.equal(protect.subjects.towardOccupancyIds.length, 0);

const extend = readAtlasIntent("private-staff-lobby:extend-facing-overheads");
assert.equal(extend.category, "EXTEND");
assert.ok(extend.subjects.readings.some((reading) => reading.occupancyId === "occ-z15--3" && reading.regionId === "facing-overhead"));
assert.ok(extend.subjects.readings.some((reading) => reading.occupancyId === "occ-z15--5" && reading.regionId === "rim"));
assert.deepEqual(extend.subjects.towardOccupancyIds, ["occ-z15--3", "occ-z15--5"]);
assert.equal(extend.subjects.targets.find((target) => target.id.endsWith("elevated-gap"))?.value, 33.1);
assert.deepEqual(extend.subjects.targets.filter((target) => target.id.includes("height-")).map((target) => target.value), [13.1, 17.9]);
assert.equal(extend.subjects.openings.length, 0);
const extendFiled = compileInstruction(extend, fixtureInputs(), { intents: [], zones: [], scopes: [] });
assert.equal(extendFiled.status, "withheld");
assert.ok(extendFiled.withhold.some((reason) => reason.code === "targets-unresolved" && /curve/i.test(reason.message)));
assert.ok(!extendFiled.withhold.some((reason) => /invent/i.test(reason.message)));

const staffProtect = readAtlasIntent("private-staff-lobby:protect-volume");
assert.ok(staffProtect.subjects.relationships.some((link) => link.roomId === "biological-research-lab" && link.closestSampledGapFt === 0.2));
assert.equal(staffProtect.subjects.targets.some((target) => target.unresolved), false);
assert.equal(staffProtect.subjects.targets.find((target) => target.id.endsWith("walking-air"))?.value, 1530);
assert.equal(staffProtect.subjects.protectedVolumes.every((volume) => !volume.polygon), true);
const staffScope = staffLobbyConstraintScope();
assert.equal(staffScope.appliedBuildingWide, false);
assert.equal(staffScope.preserve.entireSolid, false);
assert.equal(mayDevelopRegion(staffScope, "occ-z15--3", "facing-overhead"), true);
assert.equal(mayDevelopRegion(staffScope, "occ-z15--3", "column"), false);
assert.equal(mayDevelopRegion(staffScope, "occ-z15--3", null), false);
assert.equal(staffScope.protect.habitable.areaSf, 1530);
assert.equal(staffScope.protect.habitable.polygon, null);
assert.equal(staffScope.protect.habitable.located, false);
assert.ok(staffScope.protect.zoningEnvelopes.every((zone) => zone.habitable === false && zone.standing === "provisional"));
assert.notEqual(staffScope.protect.zoningEnvelopes.find((zone) => zone.zoneId === "z15")?.areaSf, 1530);
assert.equal(staffScope.protect.voidShell.locatesHabitableSpace, false);
assert.ok(staffScope.spatialIntentions.some((item) => item.kind === "protected-habitable-volume" && item.approved === false));
assert.equal(staffScope.spatialIntentions.find((item) => item.kind === "entrance")?.occupancyIds.length, 0);
const enforced = enforcedStaffScope();
assert.ok(enforced.preservationMasks && enforced.preservationMasks.length === 4);
assert.ok(enforced.preservationMasks.every((mask) => mask.standing === "provisional" && mask.columnLocated === false && mask.triangles > 0));
assert.equal(enforced.protect.habitableCandidate?.standing, "provisional");
assert.ok((enforced.protect.habitableCandidate?.solidCells ?? 0) > 0);
assert.ok((enforced.protect.habitableCandidate?.airCells ?? 0) > 0);
assert.equal(enforced.protect.habitableCandidate?.recordedAirSf, 1530);
assert.notEqual(enforced.protect.habitableCandidate?.airSf, 1530);
const audit = auditStaffDevelop("occ-z15--3");
assert.equal(audit.capabilityId, "engine.develop");
assert.equal(audit.status, "produced");
assert.equal(audit.violations.some((item) => item.code === "preserved-support-moved"), false);
assert.equal(audit.extend.tested, false);
assert.equal(audit.extend.status, "failed");
assert.equal(audit.connect.status, "unavailable");
const curve = extend.subjects.targets.find((target) => /curve joining/i.test(target.unresolved ?? ""));
assert.equal(curve?.origin, "engine");
assert.equal(curve?.value, null);

const lobbyExtend = readAtlasIntent("public-lobby:extend-occ-z33--d");
assert.equal(lobbyExtend.subjects.targets.find((target) => target.id.endsWith("facing-gap"))?.value, 29);
assert.equal(lobbyExtend.subjects.targets.find((target) => target.id.endsWith(":rim"))?.value, 151);
assert.equal(lobbyExtend.subjects.targets.find((target) => target.id.endsWith(":overhead"))?.value, 0);
assert.equal(lobbyExtend.subjects.openings.length, 0);
assert.equal(lobbyExtend.subjects.sourceRegions.some((region) => region.regionId === null), false);
assert.ok(new Set(lobbyExtend.subjects.sourceRegions.map((region) => region.occupancyId)).size === 2);

const lobbyPreserve = readAtlasIntent("public-lobby:preserve-solids");
assert.equal(lobbyPreserve.subjects.targets.find((target) => target.id.endsWith("role:seat"))?.value, 1520);
assert.equal(lobbyPreserve.subjects.targets.find((target) => target.id.endsWith("role:seat"))?.origin, "measured");
assert.equal(lobbyPreserve.subjects.targets.some((target) => target.unresolved === "Morphological role reading of these solids."), false);
assert.equal(lobbyPreserve.subjects.sourceRegions.length, 14);

const lobbyProtect = readAtlasIntent("public-lobby:protect-volume");
const meshExtent = lobbyProtect.subjects.targets.find((target) => target.unresolved === "The extent of this volume has not been measured on the refined meshes.");
assert.equal(meshExtent?.origin, "engine");
assert.equal(meshExtent?.value, null);
assert.equal(lobbyProtect.subjects.targets.find((target) => target.id.endsWith("zone:z33:area"))?.value, 7707);
assert.equal(lobbyProtect.subjects.protectedVolumes.every((volume) => !volume.polygon), true);
assert.equal(lobbyProtect.subjects.openings.length, 0);

const neighborDevelop = readAtlasIntent("architecture-design-studio:develop-from-neighbors");
assert.ok(new Set(neighborDevelop.subjects.sourceRegions.map((region) => region.occupancyId)).size >= 8);
assert.ok(neighborDevelop.subjects.targets.some((target) => target.origin === "measured" && target.id.includes("samples-low")));
assert.ok(neighborDevelop.subjects.targets.some((target) => target.origin === "engine" && /portion inside this zone/i.test(target.unresolved ?? "")));
assert.ok(neighborDevelop.subjects.targets.some((target) => target.origin === "unmeasured" && /Usable area/i.test(target.unresolved ?? "")));

const atlasIntents = readAtlasIntents();
const roleGaps = atlasIntents.filter((item) => item.category === "PRESERVE" && item.subjects.targets.some((target) => target.unresolved === "Morphological role reading of these solids."));
assert.deepEqual(roleGaps.map((item) => item.id), []);
const meshGaps = atlasIntents.filter((item) => item.subjects.targets.some((target) => target.unresolved === "The extent of this volume has not been measured on the refined meshes."));
assert.equal(meshGaps.length, 11);
assert.equal(meshGaps.some((item) => item.id === "private-staff-lobby:protect-volume"), false);
assert.ok(meshGaps.every((item) => item.subjects.protectedVolumes.every((volume) => !volume.polygon)));
const ownership = new Map<string, string[]>();
for (const item of atlasIntents) {
  const filed = compileInstruction(item, inputs, { intents: [], zones: [], scopes: [] });
  const zones = filed.withhold.filter((reason) => reason.code === "zone-ownership-unresolved").map((reason) => reason.zoneId ?? "");
  if (zones.length > 0) ownership.set(item.id, zones.sort());
}
assert.deepEqual(
  [...ownership.entries()].sort(([left], [right]) => left.localeCompare(right)),
  [
    ["architecture-design-studio:protect-volume", ["z18"]],
    ["interdisciplinary-collaboration-hub:protect-volume", ["z18"]],
    ["private-staff-lobby:protect-volume", ["z18"]],
    ["product-design-studio:protect-volume", ["z18", "z19"]],
    ["prototyping-fabrication-lab:protect-volume", ["z18", "z19"]],
    ["public-exhibition-gallery:protect-volume", ["z19"]],
    ["waterfront-gathering:protect-volume", ["z19"]],
  ],
);
const zoning = zoneEnvelope("z33");
assert.ok(zoning && zoning.polygon.length >= 3 && zoning.maxY > zoning.minY);
assert.equal(staffScope.protect.habitable.polygon, null);
assert.equal(preserveChanged(new Float32Array([1, 2, 3]), new Float32Array([1, 2, 3])), false);
assert.equal(preserveChanged(new Float32Array([1, 2, 3]), new Float32Array([1, 2, 4])), true);
assert.deepEqual(openSkyZones().map((zone) => zone.zoneId).sort(), ["z34", "z36", "z37", "z38", "z39"]);

const multi = intent({
  id: "staff:connect-field",
  category: "CONNECT",
  name: "Connect three source regions around one opening",
  scope: "group",
  scopeIds: ["staff-interior"],
  zoneIds: ["z15"],
  subjects: subjects({
    sourceRegions: [
      { occupancyId: "occ-z15--3", regionId: "rim-a" },
      { occupancyId: "occ-z15--5", regionId: "rim-b" },
      { occupancyId: "occ-z15--1", regionId: "flank" },
    ],
    enclosureDomains: [{ id: "court", zoneIds: ["z15"], occupancyIds: [] }],
    openings: [{ id: "mouth", zoneIds: ["z15"], occupancyIds: ["occ-z15--1"] }],
    protectedVolumes: [{ id: "air", zoneIds: ["z15"], statement: "habitable air" }],
  }),
});
const compiledMulti = compileInstruction(multi, fixtureInputs(), { intents: [], zones: [], scopes: [] });
assert.equal(compiledMulti.status, "withheld");
assert.ok(compiledMulti.withhold.some((reason) => reason.code === "intent-not-approved"));
assert.ok(compiledMulti.withhold.some((reason) => reason.code === "scope-not-approved"));
assert.equal(compiledMulti.subjects.sourceRegions.length, 3);
assert.equal(compiledMulti.subjects.openings.length, 1);

const root = mkdtempSync(path.join(tmpdir(), "interpretation-pipeline-"));
let store = loadStore(root);
store = bindInputs(store, { ...inputs, ownershipConflicts: inputs.ownershipConflicts });
store = recordOriginals(store);
assert.equal(store.document.revisions.filter((revision) => revision.execution === "source").length, 54);
assert.equal(store.document.revisions.every((revision) => revision.meshRef?.startsWith("source:")), true);
assert.equal(existsSync(path.join(root, "meshes")), false);

const sharedOccupancy = subjects({
  sourceRegions: [{ occupancyId: "occ-z15--3", regionId: "overhead" }],
  protectedVolumes: [{ id: "air", zoneIds: ["z15"], statement: "habitable air" }],
});
const protectIntent = intent({
  id: "staff:protect-air",
  category: "PROTECT",
  name: "Keep the staff air",
  subjects: sharedOccupancy,
});
const extendIntent = intent({
  id: "staff:extend-overhead",
  category: "EXTEND",
  name: "Extend one overhead into the court",
  subjects: subjects({
    sourceRegions: [{ occupancyId: "occ-z15--3", regionId: "overhead" }],
    enclosureDomains: [{ id: "court", zoneIds: ["z15"], occupancyIds: [] }],
    openings: [{ id: "mouth", zoneIds: ["z15"], occupancyIds: [] }],
  }),
});
store = approve(store, protectIntent, "2026-11-28T12:00:00.000Z");
store = approve(store, extendIntent, "2026-11-28T12:00:01.000Z");
let filed = fileInstruction(store, protectIntent, fixtureInputs());
store = filed.store;
const protectInstruction = filed.instruction;
assert.equal(protectInstruction.status, "ready");
filed = fileInstruction(store, extendIntent, fixtureInputs());
store = filed.store;
const extendInstruction = filed.instruction;
assert.equal(extendInstruction.status, "ready");
const extensionSelection = selectOperation(registry, extendInstruction, "production", "pose-unverified");
assert.equal(extensionSelection.status, "unavailable");

const unordered = orderInstructions([protectInstruction, extendInstruction]);
assert.equal(unordered.edges.length, 0);
assert.equal(unordered.unorderedOverlaps.length, 1);
assert.deepEqual(unordered.categorySuggestion, [protectInstruction.id, extendInstruction.id]);

let ran = runJob(store, registry, { instructionId: extendInstruction.id, mode: "production", at: "2026-11-28T12:00:30.000Z" });
store = ran.store;
assert.equal(ran.job.status, "blocked");
assert.match(ran.job.reasons[0] ?? "", /Architectural dependency required/);
assert.equal(ran.job.geometryGenerated, false);

const declared = declareDependency(store, {
  predecessorId: protectInstruction.id,
  successorId: extendInstruction.id,
  reason: "The overhead extension must keep the approved habitable air.",
  actor: "verify",
  at: "2026-11-28T12:00:45.000Z",
});
store = declared.store;
const ordered = orderInstructions(store.document.instructions, store.document.dependencies);
assert.equal(ordered.edges[0]?.from, protectInstruction.id);
assert.equal(ordered.edges[0]?.to, extendInstruction.id);
assert.equal(ordered.unorderedOverlaps.length, 0);

ran = runJob(store, registry, { instructionId: extendInstruction.id, mode: "production", at: "2026-11-28T12:01:00.000Z" });
store = ran.store;
assert.equal(ran.job.status, "blocked");
assert.equal(ran.job.geometryGenerated, false);
assert.match(ran.job.reasons[0] ?? "", /Waiting on/);

ran = runJob(store, registry, { instructionId: protectInstruction.id, mode: "production", at: "2026-11-28T12:02:00.000Z" });
store = ran.store;
assert.equal(ran.job.status, "provisional");
assert.equal(ran.job.geometryGenerated, false);
assert.equal(ran.job.capabilityId, "pipeline.constraint");
assert.ok(ran.job.revisionId);
let decided = decideGeometry(store, { revisionId: ran.job.revisionId!, decision: "accept", actor: "verify", at: "2026-11-28T12:03:00.000Z", voidStanding: "pose-unverified" });
store = decided.store;
assert.equal(store.document.heads[`constraint:${protectInstruction.id}`], ran.job.revisionId);
const acceptedConstraint = store.document.revisions.find((revision) => revision.id === ran.job.revisionId);
assert.equal(acceptedConstraint?.meshRef, null);
assert.equal(acceptedConstraint?.standing, "accepted");

ran = runJob(store, registry, { instructionId: extendInstruction.id, mode: "experiment", at: "2026-11-28T12:04:00.000Z" });
store = ran.store;
assert.equal(ran.job.status, "unavailable");
assert.equal(ran.job.geometryGenerated, false);
assert.equal(ran.job.validation, "unvalidated");
assert.equal(ran.job.productionAcceptance, "blocked");
assert.equal(existsSync(path.join(root, "meshes")), false);

const marker: RegisteredCapability = {
  id: "test.unvalidated-marker",
  categories: ["EXTEND"],
  scopes: ["room", "group", "building"],
  requires: ["verified-void-shell"],
  produces: "new-solid",
  defaultForCategory: ["EXTEND"],
  available: true,
  execute: () => ({
    status: "produced",
    mesh: { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
    parameters: { marker: true },
    message: "Caller-supplied marker. Not a geometry method.",
  }),
};
const withMarker = registerCapability(registry, marker);
const productionBlocked = selectOperation(withMarker, extendInstruction, "production", "pose-unverified");
assert.equal(productionBlocked.status, "blocked");
const experimentSelected = selectOperation(withMarker, extendInstruction, "experiment", "pose-unverified");
assert.equal(experimentSelected.status, "selected");
ran = runJob(store, withMarker, { instructionId: extendInstruction.id, mode: "experiment", at: "2026-11-28T12:05:00.000Z" });
store = ran.store;
assert.equal(ran.job.geometryGenerated, true);
assert.equal(ran.job.validation, "unvalidated");
assert.equal(ran.job.productionAcceptance, "blocked");
assert.equal(store.document.revisions.find((revision) => revision.id === ran.job.revisionId)?.execution, "experiment");
assert.throws(
  () => decideGeometry(store, { revisionId: ran.job.revisionId!, decision: "accept", actor: "verify", at: "2026-11-28T12:06:00.000Z", voidStanding: "verified" }),
  /Experimental geometry/,
);
assert.equal(store.document.heads[`occupancy:occ-z15--3`]?.startsWith("rev-"), true);
assert.notEqual(store.document.heads[`occupancy:occ-z15--3`], ran.job.revisionId);

const emptyResult: RegisteredCapability = {
  ...marker,
  id: "test.empty-result",
  defaultForCategory: ["EXTEND"],
  execute: () => ({ status: "failed", mesh: null, parameters: {}, message: "No mesh." }),
};
ran = runJob(store, registerCapability(createRegistry(), emptyResult), { instructionId: extendInstruction.id, mode: "experiment", at: "2026-11-28T12:07:00.000Z" });
store = ran.store;
assert.equal(ran.job.status, "failed");
assert.equal(ran.job.revisionId, null);
assert.throws(
  () => registerCapability(createRegistry(), { ...marker, id: "test.missing-execute", execute: undefined }),
  /execute function/,
);

const zoneIntent = intent({
  id: "product:develop-z18",
  category: "DEVELOP",
  name: "Develop Workspace 9",
  scope: "room",
  scopeIds: ["product-design-studio"],
  zoneIds: ["z18"],
  subjects: subjects({ enclosureDomains: [{ id: "z18-field", zoneIds: ["z18"], occupancyIds: [] }] }),
});
store = approve(store, zoneIntent, "2026-11-28T12:08:00.000Z");
filed = fileInstruction(store, zoneIntent, fixtureInputs(inputs.ownershipConflicts));
store = filed.store;
assert.equal(filed.instruction.status, "withheld");
assert.deepEqual(filed.instruction.withhold.find((reason) => reason.code === "zone-ownership-unresolved")?.roomIds, [
  "product-design-studio",
  "prototyping-fabrication-lab",
]);
store = resolveZoneOwner(store, { zoneId: "z18", roomId: "product-design-studio", actor: "verify", at: "2026-11-28T12:09:00.000Z" }, inputs.ownershipConflicts);
filed = fileInstruction(store, zoneIntent, fixtureInputs(inputs.ownershipConflicts));
store = filed.store;
assert.equal(filed.instruction.status, "ready");
const developSelection = selectOperation(registry, filed.instruction, "production", inputs.voidStanding);
assert.equal(developSelection.status, "unavailable");

assert.throws(
  () => decideGeometry(store, { revisionId: acceptedConstraint!.id, decision: "reject", actor: "verify", at: "2026-11-28T12:10:00.000Z" }),
  /provisional/,
);
const undone = undoAcceptance(store, { elementKey: `constraint:${protectInstruction.id}`, actor: "verify", at: "2026-11-28T12:11:00.000Z" });
store = undone.store;
assert.equal(store.document.heads[`constraint:${protectInstruction.id}`], undefined);
assert.equal(store.document.revisions.find((revision) => revision.id === acceptedConstraint!.id)?.standing, "superseded");
ran = runJob(store, registry, { instructionId: protectInstruction.id, mode: "production", at: "2026-11-28T12:12:00.000Z" });
store = ran.store;
decided = decideGeometry(store, { revisionId: ran.job.revisionId!, decision: "reject", actor: "verify", at: "2026-11-28T12:13:00.000Z" });
store = decided.store;
assert.equal(store.document.revisions.find((revision) => revision.id === ran.job.revisionId)?.standing, "rejected");
assert.equal(store.document.heads[`constraint:${protectInstruction.id}`], undefined);

const carve = intent({ id: "staff:carve", category: "CARVE", name: "Carve an opening", subjects: subjects({ openings: [{ id: "carve-mouth", zoneIds: ["z15"], occupancyIds: [] }] }) });
store = approve(store, carve, "2026-11-28T12:14:00.000Z");
filed = fileInstruction(store, carve, fixtureInputs());
store = filed.store;
assert.equal(filed.instruction.status, "ready");
assert.equal(selectOperation(registry, filed.instruction, "production", "verified").status, "unavailable");
const careless: RegisteredCapability = {
  id: "test.no-shell-requirement",
  categories: ["CARVE"],
  scopes: ["room", "group", "building"],
  requires: [],
  produces: "opening",
  defaultForCategory: ["CARVE"],
  available: true,
  execute: () => ({
    status: "produced",
    mesh: { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
    parameters: {},
    message: "Caller-supplied marker.",
  }),
};
ran = runJob(store, registerCapability(createRegistry(), careless), { instructionId: filed.instruction.id, mode: "production", at: "2026-11-28T12:14:30.000Z" });
store = ran.store;
assert.equal(ran.job.geometryGenerated, true);
assert.equal(ran.job.productionAcceptance, "blocked");
assert.equal(ran.job.validation, "unvalidated");
assert.throws(
  () => decideGeometry(store, { revisionId: ran.job.revisionId!, decision: "accept", actor: "verify", at: "2026-11-28T12:14:40.000Z", voidStanding: "pose-unverified" }),
  /void outer shell/i,
);

const eligible = validateForAcceptance({
  instructionId: extendInstruction.id,
  category: "EXTEND",
  mode: "production",
  voidStanding: "verified",
  geometryGenerated: true,
  ownershipUnresolved: false,
});
assert.equal(eligible.validated, true);
assert.equal(eligible.productionAcceptance, "eligible");
assert.equal(eligible.issues.some((issue) => issue.code === "area-benchmark" && issue.severity === "record"), true);
const unvalidated = validateForAcceptance({
  instructionId: extendInstruction.id,
  category: "EXTEND",
  mode: "experiment",
  voidStanding: "pose-unverified",
  geometryGenerated: true,
  ownershipUnresolved: false,
});
assert.equal(unvalidated.validated, false);
assert.equal(unvalidated.experimentAllowed, true);
assert.equal(unvalidated.productionAcceptance, "blocked");

const source = store.document.revisions.find((revision) => revision.execution === "source");
store = bindInputs(store, { ...inputs, assemblyRevision: `${inputs.assemblyRevision}|again` });
assert.equal(store.document.revisions.find((revision) => revision.id === source?.id)?.stale, true);
store = recordOriginals(store);
assert.equal(store.document.revisions.filter((revision) => revision.execution === "source" && !revision.stale).length, 54);

store = approve(store, multi, "2026-11-28T12:15:00.000Z");
filed = fileInstruction(store, multi, fixtureInputs());
assert.equal(filed.instruction.status, "withheld");
store = approveScope(store, { scope: "group", scopeId: "staff-interior", actor: "verify", at: "2026-11-28T12:16:00.000Z" });
filed = fileInstruction(store, multi, fixtureInputs());
assert.equal(filed.instruction.status, "ready");
assert.equal(filed.instruction.subjects.sourceRegions.length, 3);

const handoff = enclosureHandoff();
assert.equal(handoff.fulfilled, false);
assert.equal(handoff.production.outputGeometryRef, null);
assert.equal(handoff.excluded.includes("exterior-roof"), true);
assert.deepEqual([...handoff.spatialIntentions.kinds], [...SPATIAL_INTENTION_KINDS]);
const intentions = readSpatialIntentions();
assert.equal(intentions.every((item) => item.approved === false), true);
assert.equal(SPATIAL_INTENTION_KINDS.every((kind) => intentions.some((item) => item.kind === kind)), true);
assert.match(intentions.find((item) => item.kind === "open-courtyard")?.note ?? "", /provisional/i);
assert.match(intentions.find((item) => item.id === "private-staff-lobby:entrance")?.note ?? "", /not a designed door/i);
const enclosureConstraints = publishedEnclosureConstraints();
assert.equal(enclosureConstraints.approved, false);
assert.equal(enclosureConstraints.roof, "excluded");
assert.equal(enclosureConstraints.accessMaxYFt, 8);
assert.equal(enclosureConstraints.rooms.length, 3);
assert.equal(enclosureConstraints.internalBoundaries.length, 3);
assert.match(intentions.find((item) => item.id === "interdisciplinary-collaboration-hub:enclosed-interior")?.note ?? "", /no assigned cluster/i);
assert.equal(intentions.some((item) => item.kind === "circulation" && /invented/.test(item.note)), true);
assert.match(OPERATION_SCOPE.EXTEND, /roof is not generated/i);
assert.equal(THREE_ROOM_TRIAL.exteriorRoof, "stopped");
assert.equal(THREE_ROOM_TRIAL.geometry, "floor-to-wall");
const configuration = JSON.parse(readFileSync(path.join(process.cwd(), THREE_ROOM_TRIAL.record), "utf8")) as { status?: string; approved?: boolean; exteriorRoof?: string };
assert.equal(configuration.status, "continued");
assert.equal(configuration.approved, false);
assert.equal(configuration.exteriorRoof, "stopped");
const stoppedRoof = buildMultiProfileOverhead({ samples: [], pockets: [], spine: [] });
assert.equal(stoppedRoof.status, "failed");
assert.equal(stoppedRoof.overhead, null);
assert.equal(stoppedRoof.reason, EXTERIOR_ROOF_STOPPED);

for (const [file, hash] of before) assert.equal(hashFile(file), hash);
console.log("interpretation pipeline foundation ok");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
