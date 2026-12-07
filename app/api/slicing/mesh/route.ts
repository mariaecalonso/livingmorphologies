import { NextResponse } from "next/server";
import { loadBuildingV0 } from "@/lib/slicing/building-v0-source";
import { cachedPreview } from "@/lib/slicing/cache";
import { packMeshes } from "@/lib/slicing/mesh-binary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const building = new URL(request.url).searchParams.get("model") === "building-v0";
    const buffer = packMeshes(building ? loadBuildingV0() : cachedPreview());
    return new NextResponse(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/octet-stream",
        "X-Slicing-Source": building ? "building-v0" : "preview-a07",
      },
    });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The preview meshes could not be packed.";
    return NextResponse.json({ error: message }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}
