import type { ArchitecturalIntent, GeometryInstruction, GeometrySubjects, IntentApproval, ScopeApproval, ZoneResolution } from "./contracts";
import { emptySubjects, intentRevision, isInterventionCategory, PipelineError, stableHash } from "./contracts";
import type { PipelineInputs } from "./inputs";
import { readAtlasDocument } from "./inputs";

const ZONE_ID = /z\d+/g;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0))];
}

function zoneTokens(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return [...new Set(value.match(ZONE_ID) ?? [])];
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const MEASURED_SCALAR: Record<string, string> = {
  facingGapFt: "facing-gap",
  sampleGapFt: "sample-gap",
  rimSf: "rim",
  overheadSf: "overhead",
  wallSf: "wall",
  columnSf: "column",
  elevatedGapFt: "elevated-gap",
  closestSampledGapFt: "closest-gap",
  areaSf: "area",
  baseFt: "base",
  heightFt: "height",
  samplesLow: "samples-low",
  samplesHigh: "samples-high",
};

const MEASURED_MAP: Record<string, string> = {
  facingSurfaceSf: "facing-surface",
  localOverheadSf: "local-overhead",
  surfaceSf: "surface",
};

const ROLE_READING_GAP = "Morphological role reading of these solids.";
const MESH_EXTENT_GAP = "The extent of this volume has not been measured on the refined meshes.";

function pushMeasured(subjects: GeometrySubjects, id: string, value: number) {
  if (subjects.targets.some((target) => target.id === id)) return;
  subjects.targets.push({ id, value, unresolved: null, origin: "measured" });
}

function measurementScope(record: Record<string, unknown>, trail: string[]): string[] {
  const scope = [...trail];
  if (typeof record.occupancyId === "string" && !scope.includes(record.occupancyId)) scope.push(record.occupancyId);
  if (typeof record.zoneId === "string" && !scope.includes(record.zoneId)) scope.push(record.zoneId);
  return scope;
}

function walkMeasurements(value: unknown, trail: string[], subjects: GeometrySubjects, depth: number) {
  if (depth > 8) return;
  const entries = Array.isArray(value) ? value : [value];
  for (const entry of entries) {
    const record = asRecord(entry);
    if (!record) continue;
    const scope = measurementScope(record, trail);
    for (const [key, child] of Object.entries(record)) {
      if (key === "heightsFt" && Array.isArray(child)) {
        child.forEach((item, index) => {
          const height = finite(item);
          if (height !== null) pushMeasured(subjects, [...scope, `height-${index}`].join(":"), height);
        });
        continue;
      }
      const scalar = MEASURED_SCALAR[key];
      if (scalar) {
        const measured = finite(child);
        if (measured !== null) pushMeasured(subjects, [...scope, scalar].join(":"), measured);
        continue;
      }
      const mapKey = MEASURED_MAP[key];
      const map = asRecord(child);
      if (mapKey && map) {
        for (const [name, area] of Object.entries(map)) {
          const measured = finite(area);
          if (measured !== null) pushMeasured(subjects, [...scope, mapKey, name].join(":"), measured);
        }
        continue;
      }
      if (Array.isArray(child) || asRecord(child)) walkMeasurements(child, [...scope, key], subjects, depth + 1);
    }
  }
}

function gapOrigin(message: string): "engine" | "unmeasured" {
  if (
    /void outer shell/i.test(message)
    || /curve/i.test(message)
    || /portion inside this zone/i.test(message)
    || message === MESH_EXTENT_GAP
  ) return "engine";
  return "unmeasured";
}

type RoomMeasures = {
  zones: Record<string, unknown>[];
  roleSurface: Record<string, unknown> | null;
};

function measuresOf(room: Record<string, unknown> | null): RoomMeasures {
  const measured = asRecord(room?.measuredConditions);
  const role = asRecord(measured?.roleReading);
  return {
    zones: Array.isArray(measured?.zones) ? measured.zones.flatMap((item) => {
      const zone = asRecord(item);
      return zone ? [zone] : [];
    }) : [],
    roleSurface: role?.standing === "measured" ? asRecord(role.surfaceSf) : null,
  };
}

function subjectsOf(
  geometry: Record<string, unknown> | null,
  body: Record<string, unknown>,
  measures: RoomMeasures,
  category: string,
): GeometrySubjects {
  const subjects = emptySubjects();
  const occupancyIds = [
    ...stringList(geometry?.occupancyIds),
    ...(typeof geometry?.occupancyId === "string" ? [geometry.occupancyId] : []),
  ];
  const namedOccupancy = new Set<string>();
  if (Array.isArray(geometry?.sourceRegions)) {
    for (const item of geometry.sourceRegions) {
      const region = asRecord(item);
      if (!region || typeof region.occupancyId !== "string") continue;
      subjects.sourceRegions.push({
        occupancyId: region.occupancyId,
        regionId: typeof region.regionId === "string" ? region.regionId : null,
      });
      namedOccupancy.add(region.occupancyId);
    }
  }
  for (const occupancyId of [...new Set(occupancyIds)]) {
    if (namedOccupancy.has(occupancyId)) continue;
    subjects.sourceRegions.push({ occupancyId, regionId: null });
  }
  if (typeof geometry?.toward === "string" && geometry.toward.length > 0) {
    subjects.towardOccupancyIds.push(geometry.toward);
  }
  subjects.towardOccupancyIds.push(...stringList(geometry?.towardOccupancyIds));
  subjects.towardOccupancyIds = [...new Set(subjects.towardOccupancyIds)];

  const approaches = Array.isArray(geometry?.approaches) ? geometry.approaches : [];
  approaches.forEach((item, index) => {
    const approach = asRecord(item);
    if (!approach) return;
    const zones = typeof approach.zones === "string" ? approach.zones : "";
    subjects.enclosureDomains.push({
      id: typeof approach.roomId === "string" ? `approach-${approach.roomId}-${index}` : `approach-${index}`,
      zoneIds: zoneTokens(zones),
      occupancyIds: [],
    });
  });
  if (Array.isArray(geometry?.enclosureDomains)) {
    for (const item of geometry.enclosureDomains) {
      const domain = asRecord(item);
      if (!domain || typeof domain.id !== "string") continue;
      subjects.enclosureDomains.push({
        id: domain.id,
        zoneIds: stringList(domain.zoneIds),
        occupancyIds: stringList(domain.occupancyIds),
        polygon: planRing(domain.polygon),
      });
    }
  }
  const duties = Array.isArray(body.mustRemainUnobstructed) ? body.mustRemainUnobstructed : [];
  duties.forEach((item, index) => {
    if (typeof item !== "string" || item.length === 0) return;
    subjects.protectedVolumes.push({ id: `duty-${index}`, zoneIds: [], statement: item });
  });
  if (Array.isArray(geometry?.protectedVolumes)) {
    for (const item of geometry.protectedVolumes) {
      const volume = asRecord(item);
      if (!volume || typeof volume.id !== "string") continue;
      subjects.protectedVolumes.push({
        id: volume.id,
        zoneIds: stringList(volume.zoneIds),
        statement: typeof volume.statement === "string" ? volume.statement : "",
        polygon: planRing(volume.polygon),
        minY: typeof volume.minY === "number" ? volume.minY : null,
        maxY: typeof volume.maxY === "number" ? volume.maxY : null,
      });
    }
  }
  subjects.readings = subjects.sourceRegions.map((region) => ({
    occupancyId: region.occupancyId,
    regionId: region.regionId,
  }));
  approaches.forEach((item) => {
    const approach = asRecord(item);
    if (!approach || typeof approach.roomId !== "string") return;
    const gap = approach.closestSampledGapFt;
    subjects.relationships.push({
      roomId: approach.roomId,
      zoneIds: zoneTokens(typeof approach.zones === "string" ? approach.zones : ""),
      closestSampledGapFt: typeof gap === "number" && Number.isFinite(gap) ? gap : null,
    });
  });
  walkMeasurements(geometry, [], subjects, 0);
  if (category === "PRESERVE" && measures.roleSurface) {
    for (const [role, area] of Object.entries(measures.roleSurface)) {
      const measured = finite(area);
      if (measured !== null) pushMeasured(subjects, `role:${role}`, measured);
    }
  }
  if (category === "PROTECT") {
    const zoneIds = subjects.protectedVolumes.flatMap((volume) => volume.zoneIds);
    for (const zoneId of [...new Set(zoneIds)]) {
      const zone = measures.zones.find((item) => item.id === zoneId);
      if (!zone) continue;
      for (const [key, alias] of [["areaSf", "area"], ["baseFt", "base"], ["heightFt", "height"]] as const) {
        const measured = finite(zone[key]);
        if (measured !== null) pushMeasured(subjects, `zone:${zoneId}:${alias}`, measured);
      }
    }
    const volumeText = typeof geometry?.volume === "string" ? geometry.volume : "";
    const recordedAir = volumeText.match(/([\d,]+)\s*sf/i);
    if (recordedAir) pushMeasured(subjects, "walking-air", Number(recordedAir[1].replace(/,/g, "")));
  }
  const missing = Array.isArray(body.missing) ? body.missing : [];
  missing.forEach((item, index) => {
    if (typeof item !== "string" || item.length === 0) return;
    if (item === ROLE_READING_GAP && measures.roleSurface) return;
    subjects.targets.push({ id: `missing-${index}`, value: null, unresolved: item, origin: gapOrigin(item) });
  });
  if (Array.isArray(geometry?.openings)) {
    for (const item of geometry.openings) {
      const opening = asRecord(item);
      if (!opening || typeof opening.id !== "string") continue;
      const segment = asRecord(opening.segment);
      const start = asRecord(segment?.start);
      const end = asRecord(segment?.end);
      subjects.openings.push({
        id: opening.id,
        zoneIds: stringList(opening.zoneIds),
        occupancyIds: stringList(opening.occupancyIds),
        segment: start && end && typeof start.x === "number" && typeof start.z === "number" && typeof end.x === "number" && typeof end.z === "number"
          ? { start: { x: start.x, z: start.z }, end: { x: end.x, z: end.z } }
          : null,
      });
    }
  }
  return subjects;
}

export function intentFromAtlasRoom(roomId: string, value: unknown, room?: unknown): ArchitecturalIntent {
  const body = asRecord(value);
  if (!body || typeof body.id !== "string" || typeof body.name !== "string") {
    throw new PipelineError("intent-shape", "An Atlas intervention needs an id and a name.");
  }
  if (!isInterventionCategory(body.category)) {
    throw new PipelineError("unknown-category", `The intervention category "${String(body.category)}" is outside the six approved categories.`);
  }
  const geometry = asRecord(body.geometry);
  const subjects = subjectsOf(geometry, body, measuresOf(asRecord(room)), body.category);
  const prefix = body.id;
  subjects.enclosureDomains = subjects.enclosureDomains.map((domain) => ({ ...domain, id: `${prefix}:${domain.id}` }));
  subjects.protectedVolumes = subjects.protectedVolumes.map((volume) => ({ ...volume, id: `${prefix}:${volume.id}` }));
  subjects.openings = subjects.openings.map((opening) => ({ ...opening, id: `${prefix}:${opening.id}` }));
  subjects.targets = subjects.targets.map((target) => ({ ...target, id: `${prefix}:${target.id}` }));
  const zoneIds = [
    ...zoneTokens(typeof geometry?.zones === "string" ? geometry.zones : ""),
    ...stringList(geometry?.zoneIds),
    ...subjects.enclosureDomains.flatMap((domain) => domain.zoneIds),
    ...subjects.protectedVolumes.flatMap((volume) => volume.zoneIds),
    ...subjects.openings.flatMap((opening) => opening.zoneIds),
  ];
  return {
    id: body.id,
    category: body.category,
    name: body.name,
    scope: "room",
    scopeIds: [roomId],
    zoneIds: [...new Set(zoneIds)],
    subjects,
  };
}

export function readAtlasIntent(intentId: string): ArchitecturalIntent {
  const document = asRecord(readAtlasDocument());
  const rooms = Array.isArray(document?.rooms) ? document.rooms : [];
  for (const item of rooms) {
    const room = asRecord(item);
    if (!room || typeof room.roomId !== "string" || !Array.isArray(room.proposedInterventions)) continue;
    for (const intervention of room.proposedInterventions) {
      const body = asRecord(intervention);
      if (body?.id === intentId) return intentFromAtlasRoom(room.roomId, intervention, room);
    }
  }
  throw new PipelineError("intent-missing", `The Atlas has no intervention ${intentId}.`);
}

export function readAtlasIntents(): ArchitecturalIntent[] {
  const document = asRecord(readAtlasDocument());
  const rooms = Array.isArray(document?.rooms) ? document.rooms : [];
  const intents: ArchitecturalIntent[] = [];
  for (const item of rooms) {
    const room = asRecord(item);
    if (!room || typeof room.roomId !== "string" || !Array.isArray(room.proposedInterventions)) continue;
    for (const intervention of room.proposedInterventions) intents.push(intentFromAtlasRoom(room.roomId, intervention, room));
  }
  return intents;
}

function planRing(value: unknown) {
  if (!Array.isArray(value)) return null;
  const ring = value.flatMap((item) => {
    const point = asRecord(item);
    if (!point || typeof point.x !== "number" || typeof point.z !== "number") return [];
    return [{ x: point.x, z: point.z }];
  });
  return ring.length >= 3 ? ring : null;
}

function hasSubjects(subjects: GeometrySubjects): boolean {
  return subjects.sourceRegions.length > 0
    || subjects.enclosureDomains.length > 0
    || subjects.protectedVolumes.length > 0
    || subjects.openings.length > 0
    || subjects.towardOccupancyIds.length > 0;
}

export function compileInstruction(
  intent: ArchitecturalIntent,
  inputs: Pick<PipelineInputs, "assemblyId" | "assemblyRevision" | "voidStanding" | "zones" | "occupancy" | "ownershipConflicts">,
  approvals: { intents: readonly IntentApproval[]; zones: readonly ZoneResolution[]; scopes: readonly ScopeApproval[] },
): GeometryInstruction {
  if (!isInterventionCategory(intent.category)) {
    throw new PipelineError("unknown-category", "The instruction category is outside the six approved categories.");
  }
  const revision = intentRevision(intent);
  const withhold: GeometryInstruction["withhold"] = [];
  const approved = approvals.intents.some((item) => item.intentId === intent.id && item.intentRevision === revision);
  if (!approved) {
    withhold.push({
      code: "intent-not-approved",
      message: "The architectural intention is not approved for this revision.",
    });
  }
  if ((intent.scope === "group" || intent.scope === "building") && !approvals.scopes.some((item) => item.scope === intent.scope && intent.scopeIds.includes(item.scopeId))) {
    withhold.push({
      code: "scope-not-approved",
      message: `The ${intent.scope} scope is not approved.`,
    });
  }
  const knownZones = new Set(inputs.zones.map((zone) => zone.id));
  for (const zoneId of intent.zoneIds) {
    if (!knownZones.has(zoneId)) {
      withhold.push({ code: "unknown-zone", message: `${zoneId} is not in the designer zoning for this assembly.`, zoneId });
    }
  }
  const knownOccupancy = new Set(inputs.occupancy.map((item) => item.occupancyId));
  const occupancyIds = [
    ...intent.subjects.sourceRegions.map((region) => region.occupancyId),
    ...intent.subjects.towardOccupancyIds,
    ...intent.subjects.enclosureDomains.flatMap((domain) => domain.occupancyIds),
    ...intent.subjects.openings.flatMap((opening) => opening.occupancyIds),
  ];
  for (const occupancyId of [...new Set(occupancyIds)]) {
    if (!knownOccupancy.has(occupancyId)) {
      withhold.push({ code: "unknown-occupancy", message: `${occupancyId} is not a placed solid on the selected assembly.` });
    }
  }
  for (const conflict of inputs.ownershipConflicts) {
    if (!intent.zoneIds.includes(conflict.zoneId)) continue;
    const resolution = approvals.zones.find((item) => item.zoneId === conflict.zoneId);
    if (resolution && conflict.roomIds.includes(resolution.roomId)) continue;
    withhold.push({
      code: "zone-ownership-unresolved",
      message: `${conflict.zoneId} (${conflict.zoneName}) is assigned to ${conflict.roomIds.join(" and ")}.`,
      zoneId: conflict.zoneId,
      roomIds: conflict.roomIds,
    });
  }
  if (!hasSubjects(intent.subjects)) {
    withhold.push({ code: "empty-subjects", message: "The intention names no source region, enclosure domain, protected volume, or opening." });
  }
  for (const target of intent.subjects.targets ?? []) {
    if (!target.unresolved) continue;
    withhold.push({ code: "targets-unresolved", message: target.unresolved });
  }
  for (const relationship of intent.subjects.relationships ?? []) {
    if (relationship.closestSampledGapFt !== null) continue;
    withhold.push({
      code: "targets-unresolved",
      message: `The approach to ${relationship.roomId} has no measured gap.`,
    });
  }
  return {
    contract: "interpretation-geometry-instruction-v1",
    id: `gi-${stableHash({ intent: intent.id, revision }).slice(0, 12)}`,
    intentId: intent.id,
    category: intent.category,
    name: intent.name,
    scope: intent.scope,
    scopeIds: [...intent.scopeIds],
    zoneIds: [...intent.zoneIds],
    subjects: intent.subjects,
    capabilityId: typeof intent.capabilityId === "string" && intent.capabilityId.length > 0 ? intent.capabilityId : null,
    status: withhold.length === 0 ? "ready" : "withheld",
    withhold,
    lineage: {
      assemblyId: inputs.assemblyId,
      assemblyRevision: inputs.assemblyRevision,
      intentRevision: revision,
      voidStanding: inputs.voidStanding,
    },
  };
}
