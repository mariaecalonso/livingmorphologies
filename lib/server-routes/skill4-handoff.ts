import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { loadSkill3HandoffRecord } from "@/lib/skill4/skill3-handoff";

const HANDOFF_CACHE = path.join(process.cwd(), "data", "skill4", "handoff-cache");

/** One registered Skill 03 module. The lab page does not embed the full set. */
export function skill4HandoffGet(request: Request) {
  const archetypeId = new URL(request.url).searchParams.get("archetype") ?? "";
  if (!/^[a-z0-9-]+$/.test(archetypeId)) {
    return NextResponse.json({ error: "An archetype id is required." }, { status: 400 });
  }
  const file = path.join(HANDOFF_CACHE, `${archetypeId}.json`);
  if (!existsSync(file)) {
    const record = loadSkill3HandoffRecord(archetypeId);
    if (!record) return NextResponse.json({ error: "That Skill 03 module is not in the handoff." }, { status: 404 });
  }
  if (!existsSync(file)) return NextResponse.json({ error: "That Skill 03 module is not in the handoff." }, { status: 404 });
  const stat = statSync(file);
  const etag = `"handoff-${archetypeId}-${stat.mtimeMs}"`;
  if (request.headers.get("if-none-match") === etag) {
    return new NextResponse(null, { status: 304, headers: { ETag: etag, "Cache-Control": "private, max-age=86400" } });
  }
  return new NextResponse(new Uint8Array(readFileSync(file)), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "private, max-age=86400",
      ETag: etag,
    },
  });
}
