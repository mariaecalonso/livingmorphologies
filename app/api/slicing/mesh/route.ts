import { NextResponse } from "next/server";
import { cachedPreview } from "@/lib/slicing/cache";
import { packMeshes } from "@/lib/slicing/mesh-binary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const buffer = packMeshes(cachedPreview());
    return new NextResponse(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/octet-stream",
        "X-Slicing-Source": "preview-a07",
      },
    });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The preview meshes could not be packed.";
    return NextResponse.json({ error: message }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}
