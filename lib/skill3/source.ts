import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvolutionRun } from "../skill2/evolution";
import { buildSkill2HandoffRecord, openValidatedHandoff, type Skill2HandoffRecord } from "../skill2/handoff";
import type { Skill2Handoff } from "../skill2/types";
import { parseRunKey } from "./run-key";

export { parseRunKey };

/**
 * One archived Skill 2 candidate. `runKey` is `${archetypeId}@${controllerSeed}`.
 * Either the archetype id or the run key selects the stored run.
 */
export type Skill3SourceRequest = {
  archetypeId?: string;
  runKey?: string;
  candidateId: number;
};

const ARCHETYPE_ID = /^[a-z0-9-]+$/;

/** One static file per archetype so the pose archive's previews are not part of this read. */
function evolutionRunFile(archetypeId: string) {
  switch (archetypeId) {
    case "vertical-void":
      return join(process.cwd(), "data", "evolution", "vertical-void", "run.json");
    case "compressed-sequential":
      return join(process.cwd(), "data", "evolution", "compressed-sequential", "run.json");
    case "continuous-hall":
      return join(process.cwd(), "data", "evolution", "continuous-hall", "run.json");
    case "topographic-ground-field":
      return join(process.cwd(), "data", "evolution", "topographic-ground-field", "run.json");
    case "linear-gallery":
      return join(process.cwd(), "data", "evolution", "linear-gallery", "run.json");
    case "open-hall":
      return join(process.cwd(), "data", "evolution", "open-hall", "run.json");
    case "terraced":
      return join(process.cwd(), "data", "evolution", "terraced", "run.json");
    case "flat-deep-plan":
      return join(process.cwd(), "data", "evolution", "flat-deep-plan", "run.json");
    case "void-edge":
      return join(process.cwd(), "data", "evolution", "void-edge", "run.json");
    case "undulated":
      return join(process.cwd(), "data", "evolution", "undulated", "run.json");
    case "stepped-amphitheater":
      return join(process.cwd(), "data", "evolution", "stepped-amphitheater", "run.json");
    case "void-field":
      return join(process.cwd(), "data", "evolution", "void-field", "run.json");
    case "inserted-horizontal-plate":
      return join(process.cwd(), "data", "evolution", "inserted-horizontal-plate", "run.json");
    case "contained-room-within-volume":
      return join(process.cwd(), "data", "evolution", "contained-room-within-volume", "run.json");
    case "linear-edge-gallery":
      return join(process.cwd(), "data", "evolution", "linear-edge-gallery", "run.json");
    default:
      throw new Error(`invalid archetype id ${archetypeId}`);
  }
}

export function readEvolutionRun(archetypeId: string): EvolutionRun {
  if (!ARCHETYPE_ID.test(archetypeId)) throw new Error(`invalid archetype id ${archetypeId}`);
  const file = evolutionRunFile(archetypeId);
  if (!existsSync(file)) throw new Error(`no Skill 2 run for ${archetypeId}`);
  const run = JSON.parse(readFileSync(file, "utf8")) as EvolutionRun;
  if (run.archetypeId !== archetypeId) {
    throw new Error(`run archetype ${run.archetypeId} does not match ${archetypeId}`);
  }
  return run;
}

/** Loads an archived candidate and builds its Skill 2 handoff record. */
export function loadSkill2Handoff(request: Skill3SourceRequest): Skill2HandoffRecord {
  return buildSkill2HandoffRecord(resolveEvolutionRun(request), request.candidateId);
}

/**
 * Live Skill 3 load. One `simulateGenome` pass. The handoff state is that
 * pass, after the archive checks and the replay mismatch checks.
 */
export function loadValidatedSkill2Handoff(request: Skill3SourceRequest): { record: Skill2HandoffRecord; handoff: Skill2Handoff } {
  return openValidatedHandoff(resolveEvolutionRun(request), request.candidateId);
}

function resolveEvolutionRun(request: Skill3SourceRequest): EvolutionRun {
  const fromKey = request.runKey ? parseRunKey(request.runKey) : null;
  const archetypeId = request.archetypeId ?? fromKey?.archetypeId;
  if (!archetypeId) throw new Error("archetype id or run key is required");
  if (fromKey && request.archetypeId && request.archetypeId !== fromKey.archetypeId) {
    throw new Error(`archetype ${request.archetypeId} does not match run key ${request.runKey}`);
  }
  const run = readEvolutionRun(archetypeId);
  if (fromKey && run.controllerSeed !== fromKey.controllerSeed) {
    throw new Error(`run key ${request.runKey} does not match controller seed ${run.controllerSeed}`);
  }
  return run;
}
