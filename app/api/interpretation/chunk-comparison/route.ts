import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { readSmoothedPart } from "@/lib/interpretation/smoothed-morphology";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
const REFORM = path.join(process.cwd(), "data", "interpretation", "laplacian-reformation.json");

const VARIANTS = ["refined", "reformed"] as const;
type Variant = (typeof VARIANTS)[number];

function reform() {
  if (!existsSync(REFORM)) return [];
  const body = JSON.parse(readFileSync(REFORM, "utf8")) as {
    occupancyId?: string;
    indices?: string;
    variants?: Record<string, { positions?: string }>;
  };
  const positions = body.variants?.reformed?.positions;
  if (!body.occupancyId || !body.indices || !positions) return [];
  return [{ occupancyId: body.occupancyId, positions, indices: body.indices }];
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const variant = url.searchParams.get("variant");
  const occupancy = url.searchParams.get("occupancy");
  if (!VARIANTS.includes(variant as Variant)) {
    return NextResponse.json({ error: "The comparison variant is missing." }, { status: 400, headers });
  }
  const focus = (parts: { occupancyId: string; positions: string; indices: string }[]) => (
    occupancy ? parts.filter((part) => part.occupancyId === occupancy) : parts
  );
  if (variant === "refined") {
    try {
      const part = readSmoothedPart("occ-z16--1y");
      return NextResponse.json({
        variant,
        parts: focus([{ occupancyId: part.id, positions: part.positions, indices: part.indices }]),
      }, { headers });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The refined baseline could not be read.";
      return NextResponse.json({ error: message }, { status: 404, headers });
    }
  }
  return NextResponse.json({ variant, parts: focus(reform()) }, { headers });
}
