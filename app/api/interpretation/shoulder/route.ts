import { readFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

/** Read-only saved shoulder. Does not rebuild the shell. */
export async function GET() {
  try {
    const file = path.join(process.cwd(), "data", "interpretation", "extend-shell-shoulder.json");
    const body = JSON.parse(readFileSync(file, "utf8")) as {
      contract?: string;
      experimental?: boolean;
      pair?: string[];
      positions?: string;
      indices?: string;
    };
    if (!body.positions || !body.indices) {
      return NextResponse.json({ error: "The saved shoulder has no triangles." }, { status: 404, headers });
    }
    return NextResponse.json({
      contract: body.contract ?? "extend-shell-shoulder-v1",
      experimental: body.experimental === true,
      pair: body.pair ?? [],
      positions: body.positions,
      indices: body.indices,
    }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The saved shoulder could not be read.";
    return NextResponse.json({ error: message }, { status: 500, headers });
  }
}
