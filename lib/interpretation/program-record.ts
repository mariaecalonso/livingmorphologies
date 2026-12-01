import { BRANCHES } from "@/lib/catalog";
import { readActiveProgram, type ExteriorProgramPlace, type RetiredProgramRoom, type RoomRequirements } from "@/lib/interpretation/active-program";
import { PROGRAM_AREA_SF } from "@/lib/skill4/program-area";
import { criteriaMatrix } from "@/lib/skill5/architectural-dna";
import { loadClientActivitiesRecord } from "@/lib/skill5/load-client-documents";
import type { ActivitySource } from "@/lib/skill5/client-compatibility";
import type { GroupId, Rating } from "@/lib/types";
import { open } from "node:fs/promises";
import path from "node:path";

export type AreaPair = { min: number; max: number };

export type ProgramCriterion = {
  criterionId: string;
  label: string;
  family: GroupId;
  familyTitle: string;
  familySubtitle: string;
  shared: boolean;
  value: Rating;
  level: "Low" | "Medium" | "High";
  levelDescription: string;
  levels: { value: Rating; label: "Low" | "Medium" | "High"; description: string }[];
  weight: 1 | 2 | 3;
  source: ActivitySource;
  reason: string;
};

export type AuthoritativeRoom = {
  id: string;
  name: string;
  spaces: string;
  access: string;
  operations: string;
  contexts: string[];
  criteria: ProgramCriterion[];
  codeArea: AreaPair | null;
  storedArea: AreaPair | null;
  /** Design target for Spaces and Architecture. It does not erase the two preserved sources. */
  approvedArea: AreaPair | null;
  areasDisagree: boolean;
  requirements: RoomRequirements;
  location: "not-recorded";
};

export type AuthoritativeProgram = {
  rooms: AuthoritativeRoom[];
  retired: RetiredProgramRoom[];
  exterior: ExteriorProgramPlace[];
  /** Studio-wide figures. They are not the capacity of one room. */
  projectOccupancy: { daytime: string; evening: string; note: string } | null;
};

const FAMILY_SUBTITLE = new Map(BRANCHES.map((branch) => [branch.id, branch.subtitle]));

function criterionIndex() {
  const index = new Map<string, Omit<ProgramCriterion, "value" | "level" | "levelDescription" | "weight" | "source" | "reason">>();
  for (const group of criteriaMatrix()) {
    const family = group.id as GroupId;
    for (const item of group.criteria) {
      if (index.has(item.id)) continue;
      index.set(item.id, {
        criterionId: item.id,
        label: item.label,
        family,
        familyTitle: group.title,
        familySubtitle: FAMILY_SUBTITLE.get(family) ?? "",
        shared: item.shared,
        levels: item.levels.map((level) => ({ value: level.value, label: level.label, description: level.description })),
      });
    }
  }
  return index;
}

async function storedArea(programId: string): Promise<AreaPair | null> {
  const file = path.join(process.cwd(), "data", "skill4", "finished-programs", `${programId}.json`);
  const handle = await open(file, "r").catch(() => null);
  if (!handle) return null;
  try {
    const buffer = Buffer.alloc(1200);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const header = buffer.subarray(0, bytesRead).toString("utf8");
    const min = header.match(/"targetMin"\s*:\s*(\d+)/);
    const max = header.match(/"targetMax"\s*:\s*(\d+)/);
    if (!min || !max) return null;
    return { min: Number(min[1]), max: Number(max[1]) };
  } finally {
    await handle.close();
  }
}

/**
 * The twelve interior rooms Architectural Interpretation is allowed to use.
 * Client-record rooms keep the stored ecoLogicStudio requirements.
 * Secondary Public Lobby keeps its approved Interpretation record.
 * Desired ratings are guidance. This does not score tiles or rank compatibility.
 */
export async function readAuthoritativeProgram(): Promise<AuthoritativeProgram> {
  const active = readActiveProgram();
  const loaded = loadClientActivitiesRecord();
  const byId = new Map(loaded.document.activities.map((activity) => [activity.id, activity]));
  const definitions = criterionIndex();
  const rooms: AuthoritativeRoom[] = [];
  for (const entry of active.rooms) {
    if (entry.requirements === "interpretation-record") {
      const criteria: ProgramCriterion[] = [];
      for (const desire of entry.desires) {
        const definition = definitions.get(desire.criterionId);
        const level = definition?.levels.find((item) => item.value === desire.value);
        if (!definition || !level) throw new Error(`Secondary Public Lobby has no catalog criterion for ${desire.criterionId}.`);
        criteria.push({
          ...definition,
          value: desire.value,
          level: level.label,
          levelDescription: level.description,
          weight: desire.weight,
          source: desire.source,
          reason: desire.reason,
        });
      }
      rooms.push({
        id: entry.id,
        name: entry.name ?? entry.id,
        spaces: entry.spaces ?? "",
        access: entry.access ?? "",
        operations: entry.operations ?? "",
        contexts: [...entry.contexts],
        criteria,
        codeArea: entry.codeArea,
        storedArea: entry.storedArea,
        approvedArea: entry.codeArea,
        areasDisagree: Boolean(entry.codeArea && entry.storedArea && (entry.codeArea.min !== entry.storedArea.min || entry.codeArea.max !== entry.storedArea.max)),
        requirements: "interpretation-record",
        location: "not-recorded",
      });
      continue;
    }
    const activity = byId.get(entry.id);
    if (!activity) throw new Error(`The client brief has no record for ${entry.id}.`);
    const codeArea = PROGRAM_AREA_SF[entry.id] ?? null;
    const stored = await storedArea(entry.id);
    const decided = active.areaTargets.rooms.find((room) => room.id === entry.id);
    if (decided && (!codeArea || codeArea.min !== decided.min || codeArea.max !== decided.max)) {
      throw new Error(`${entry.id} no longer matches the November 23 area target recorded for Interpretation.`);
    }
    const sourcesAgree = Boolean(codeArea && stored && codeArea.min === stored.min && codeArea.max === stored.max);
    const approvedArea = decided ? { min: decided.min, max: decided.max } : sourcesAgree ? codeArea : null;
    if (!approvedArea) throw new Error(`${entry.id} has no approved design area.`);
    const criteria: ProgramCriterion[] = [];
    for (const desire of activity.desires) {
      const definition = definitions.get(desire.criterionId);
      if (!definition) continue;
      const level = definition.levels.find((item) => item.value === desire.value);
      if (!level) continue;
      criteria.push({
        ...definition,
        value: desire.value,
        level: level.label,
        levelDescription: level.description,
        weight: desire.weight,
        source: desire.source,
        reason: desire.reason,
      });
    }
    rooms.push({
      id: entry.id,
      name: activity.name,
      spaces: activity.spaces,
      access: activity.access,
      operations: activity.operations,
      contexts: [...activity.contexts],
      criteria,
      codeArea,
      storedArea: stored,
      approvedArea,
      areasDisagree: Boolean(codeArea && stored && (codeArea.min !== stored.min || codeArea.max !== stored.max)),
      requirements: "client-record",
      location: "not-recorded",
    });
  }
  return {
    rooms,
    retired: active.retired,
    exterior: active.exterior,
    projectOccupancy: loaded.document.occupancy,
  };
}
