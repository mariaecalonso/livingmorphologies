import { NextResponse } from "next/server";
import { generateDrawing } from "@/lib/drawing/compose";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const form = await request.formData();
  const sliceId = String(form.get("sliceId") ?? "");
  const generated = sliceId ? generateDrawing(sliceId) : null;
  if (!generated?.record || !generated.svg) {
    return NextResponse.json({ error: "That saved slice is not in the evaluated catalogue." }, { status: 404 });
  }
  const params = new URLSearchParams();
  params.set("slice", sliceId);
  if (form.get("wall") === "1") params.set("wall", "1");
  if (form.get("frame") === "1") params.set("frame", "1");
  return NextResponse.redirect(new URL(`/lab/drawing?${params.toString()}`, request.url), 303);
}
