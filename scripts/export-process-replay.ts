import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import handoff from "../data/skill3/final-selection.json";
import { buildProcessReplay, processReplayPath } from "../lib/skill3/process-replay";

const selections = (handoff as { selections: { archetypeId: string; candidateId: number; continuationId: string }[] }).selections;

for (const selection of selections) {
  const branch = Number(selection.continuationId.slice(1));
  if (!Number.isInteger(branch) || branch < 1 || branch > 24) {
    console.log(`skip ${selection.archetypeId} ${selection.continuationId}: outside the 24 continuation recipes`);
    continue;
  }
  const path = processReplayPath(selection.archetypeId, selection.candidateId, selection.continuationId);
  if (existsSync(path)) {
    console.log(`kept ${path}`);
    continue;
  }
  const replay = buildProcessReplay(selection);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(replay));
  const retained = replay.decisions.filter((decision) => decision.reason).length;
  console.log(`export ${selection.archetypeId} ${selection.continuationId}: generated ${replay.decisions.length}, retained ${retained}`);
}
