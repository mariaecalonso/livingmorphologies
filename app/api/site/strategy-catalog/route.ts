import { readFile } from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FILE = path.join(process.cwd(), "data", "skill5", "archive", "herald-arrival-retired.json");

/** Studies kept off the live Site Strategy selection. Branches are enough to draw them. */
function slimArchive(raw: unknown) {
  if (!raw || typeof raw !== "object") return { iterations: [] };
  const body = raw as Record<string, unknown>;
  if (!Array.isArray(body.iterations)) return { iterations: [] };
  return {
    iterations: body.iterations.map((item) => {
      if (!item || typeof item !== "object") return item;
      const row = item as Record<string, unknown>;
      const branches = row.branches;
      if (!Array.isArray(branches) || branches.length === 0) return item;
      return { ...row, trailCells: [] };
    }),
  };
}

export async function GET() {
  try {
    const raw = await readFile(FILE, "utf8");
    return NextResponse.json(slimArchive(JSON.parse(raw) as unknown), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ iterations: [] });
  }
}
