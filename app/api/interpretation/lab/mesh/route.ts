import { NextResponse } from "next/server";
import { INTERPRETATION_STATIC_PREFIX, readTrackedOrStaticAsync, repoRelative } from "@/lib/production-files";
import { chunkById } from "@/lib/interpretation/lab/read-chunks";
import { packParts } from "@/lib/interpretation/lab/stage-pack";
import { loadStageMesh } from "@/lib/interpretation/lab/stage-mesh";
import { warmChunkStage, warmInterpretationLab } from "@/lib/interpretation/lab/warm-production";

export const runtime = "nodejs";
export const revalidate = 300;

const headers = { "Cache-Control": "public, max-age=300, s-maxage=300" };

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const chunkId = url.searchParams.get("chunk") ?? "";
    const stageId = url.searchParams.get("stage") ?? "";
    await warmInterpretationLab();
    const chunk = chunkById(chunkId);
    if (!chunk) return NextResponse.json({ error: "That chunk is not in the catalogue." }, { status: 404, headers });
    const stage = chunk.stages.find((item) => item.id === stageId) ?? null;
    await warmChunkStage(chunk, stage);
    const skin = url.searchParams.get("skin");
    if (skin === "ghost") {
      if (!chunk.skinGhost) return NextResponse.json({ empty: true }, { headers });
      await readTrackedOrStaticAsync(repoRelative(chunk.skinGhost), INTERPRETATION_STATIC_PREFIX).catch(() => null);
      const loaded = loadStageMesh(chunk, {
        id: "skin-ghost",
        label: "Skin",
        mesh: chunk.skinGhost,
        skin: "ghost",
      });
      if (loaded.kind !== "mesh") return NextResponse.json({ empty: true }, { headers });
      const buffer = packParts(loaded.parts);
      return new NextResponse(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), {
        headers: { ...headers, "Content-Type": "application/octet-stream", "X-Stage-Mesh": "skin-ghost" },
      });
    }
    if (!stage) return NextResponse.json({ error: "That stage is not on the chunk." }, { status: 404, headers });
    if (stage.mesh) await readTrackedOrStaticAsync(repoRelative(stage.mesh), INTERPRETATION_STATIC_PREFIX).catch(() => null);
    const loaded = loadStageMesh(chunk, stage);
    if (loaded.kind === "empty") return NextResponse.json({ empty: true }, { headers });
    if (loaded.kind === "stub") return NextResponse.json({ stub: true, label: loaded.label, anchor: loaded.anchor }, { headers });
    const buffer = packParts(loaded.parts);
    return new NextResponse(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), {
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "X-Stage-Mesh": stage.id,
      },
    });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The stage mesh could not be read.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
}
