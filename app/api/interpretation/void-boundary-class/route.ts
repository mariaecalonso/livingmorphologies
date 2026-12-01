import { readFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { VOID_BOUNDARY_CLASS_CONTRACT } from "@/lib/interpretation/void-boundary-class";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
const FILE = path.join(process.cwd(), "data", "interpretation", "void-boundary-class.json");

export async function GET() {
  try {
    const body = JSON.parse(readFileSync(FILE, "utf8")) as { contract?: string };
    if (body.contract !== VOID_BOUNDARY_CLASS_CONTRACT) {
      return NextResponse.json({ error: "The boundary classification is not the current reading." }, { status: 404, headers });
    }
    return NextResponse.json(body, { headers });
  } catch {
    return NextResponse.json({ error: "The void boundary has not been classified." }, { status: 404, headers });
  }
}
