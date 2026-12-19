import { NextResponse } from "next/server";
import { chunkIdFromSource, isChunkSlicingSource, loadChunkSlicingModel } from "@/lib/slicing/chunk-model-source";
import { cachedPreview } from "@/lib/slicing/cache";
import { warmA07Preview } from "@/lib/slicing/preview-source";
import { chunkById, lastBuiltStage } from "@/lib/interpretation/lab/read-chunks";
import { warmChunkStage, warmDrawingProduction } from "@/lib/interpretation/lab/warm-production";
import { packMeshes } from "@/lib/slicing/mesh-binary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const model = new URL(request.url).searchParams.get("model");
    if (model && isChunkSlicingSource(model)) {
      await warmDrawingProduction();
      const chunk = chunkById(chunkIdFromSource(model));
      if (chunk) await warmChunkStage(chunk, lastBuiltStage(chunk));
    } else {
      await warmA07Preview();
    }
    const source = model && isChunkSlicingSource(model) ? loadChunkSlicingModel(model) : cachedPreview();
    const buffer = packMeshes(source);
    const label = model && isChunkSlicingSource(model) ? model : "preview-a07";
    return new NextResponse(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), {
      headers: {
        "Cache-Control": "public, max-age=300, s-maxage=300",
        "Content-Type": "application/octet-stream",
        "X-Slicing-Source": label,
      },
    });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The preview meshes could not be packed.";
    return NextResponse.json({ error: message }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}
