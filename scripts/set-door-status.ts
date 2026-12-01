/**
 * Apply a door instruction list to circulation-plan.json, then carve S2g.
 *
 * Usage: npx tsx scripts/set-door-status.ts "approve D01-D03, remove D07 and D12, merge D04 into D01"
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { markdownFromPlan, type Door, type Merge } from "./circulation-plan";

const PLAN = path.join(process.cwd(), "data", "interpretation", "circulation-plan.json");
const MARKDOWN = path.join(process.cwd(), "data", "interpretation", "circulation-plan.md");

type Plan = {
  assumptions: string[];
  zones: { id: string; name: string; rooms: string[]; relation: string }[];
  routes: { id: string; from: string; to: string; status: string; length: number; wallThickness: number; kind: string }[];
  doors: Door[];
  proposedMerges: Merge[];
};

function expand(token: string) {
  const range = /^D(\d+)\s*[-–]\s*D(\d+)$/i.exec(token.trim());
  if (!range) return [token.trim().toUpperCase()];
  const from = Number(range[1]);
  const to = Number(range[2]);
  const ids: string[] = [];
  for (let index = Math.min(from, to); index <= Math.max(from, to); index += 1) ids.push(`D${String(index).padStart(2, "0")}`);
  return ids;
}

function idsIn(clause: string) {
  const ids: string[] = [];
  for (const match of clause.matchAll(/D\d+(?:\s*[-–]\s*D\d+)?/gi)) ids.push(...expand(match[0]));
  return [...new Set(ids)];
}

function larger(left: Door, right: Door) {
  if (left.kind !== right.kind) return left.kind === "main" ? left : right;
  return left.width >= right.width ? left : right;
}

function main() {
  const text = process.argv.slice(2).join(" ").trim();
  if (!text) throw new Error("Usage: tsx scripts/set-door-status.ts \"approve D01-D03, remove D07 and D12, merge D04 into D01\"");
  const plan = JSON.parse(readFileSync(PLAN, "utf8")) as Plan;
  const byId = new Map(plan.doors.map((door) => [door.id, door]));
  const requireDoor = (id: string) => {
    const door = byId.get(id);
    if (!door) throw new Error(`${id} is not in the plan.`);
    return door;
  };
  for (const clause of text.split(",")) {
    const approve = /^\s*approve\b/i.exec(clause);
    const remove = /^\s*remove\b/i.exec(clause);
    const merge = /^\s*merge\s+(D\d+)\s+into\s+(D\d+)/i.exec(clause);
    if (merge) {
      const absorbed = requireDoor(merge[1].toUpperCase());
      const keeper = requireDoor(merge[2].toUpperCase());
      const winner = larger(absorbed, keeper);
      keeper.kind = winner.kind;
      keeper.width = winner.width;
      keeper.height = winner.height;
      absorbed.status = "merged";
      absorbed.mergedInto = keeper.id;
      continue;
    }
    if (approve) {
      for (const id of idsIn(clause)) requireDoor(id).status = "approved";
      continue;
    }
    if (remove) {
      for (const id of idsIn(clause)) requireDoor(id).status = "removed";
      continue;
    }
    throw new Error(`Cannot read "${clause.trim()}". Use approve, remove, or merge A into B.`);
  }
  writeFileSync(PLAN, `${JSON.stringify(plan, null, 2)}\n`);
  writeFileSync(MARKDOWN, markdownFromPlan(plan));
  const carve = spawnSync("npx", ["tsx", "scripts/carve-doors.ts", "S2g", PLAN], {
    cwd: process.cwd(),
    stdio: "inherit",
    shell: true,
    env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=8192" },
  });
  if (carve.status !== 0) process.exit(carve.status ?? 1);
  const counts = { approved: 0, removed: 0, merged: 0, proposed: 0 };
  for (const door of plan.doors) counts[door.status] += 1;
  console.log(JSON.stringify(counts));
}

main();
