import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { openDrawing } from "@/lib/drawing/compose";
import { drawingSourceId, drawingStore } from "@/lib/drawing/geometry-source";
import { exportScaleOf } from "@/lib/drawing/physical-svg";
import { architecturalSvg, renderPresentationSvg, sheetForItem } from "@/lib/drawing/presentation-sheet";
import { PRESENTATIONS_PATH, readPresentations } from "@/lib/drawing/presentations";
import { readDrawingRecords } from "@/lib/drawing/records";
import { inspectSvg } from "@/lib/drawing/svg";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function attachment(body: string | Buffer, type: string, name: string, sha: string) {
  const payload = typeof body === "string" ? body : new Uint8Array(body);
  return new NextResponse(payload, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
      "X-Artifact-Sha": sha,
    },
  });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") ?? "architectural";
  const research = url.searchParams.get("research");
  const researchVisible = research === "0" ? false : research === "1" ? true : null;

  const source = drawingSourceId(url.searchParams.get("source"));
  const store = drawingStore(source);
  if (kind === "presentation" || kind === "png") {
    const composition = readPresentations(store.presentationFile ?? PRESENTATIONS_PATH).compositions.find((item) => item.id === url.searchParams.get("composition"));
    if (!composition) return NextResponse.json({ error: "That presentation is not saved." }, { status: 404 });
    const sheets = composition.items.slice(0, composition.kind === "comparative" ? 2 : 1).map((item) => sheetForItem(item, store.artifactDir));
    if (sheets.some((sheet) => !sheet)) return NextResponse.json({ error: "A pinned drawing revision is missing." }, { status: 404 });
    const svg = renderPresentationSvg(composition, sheets.filter((sheet): sheet is string => !!sheet));
    if (kind === "presentation") {
      return attachment(svg, "image/svg+xml; charset=utf-8", `${composition.id}.svg`, createHash("sha256").update(svg).digest("hex"));
    }
    const raster = url.searchParams.get("raster") === "2" ? 2 : 1;
    try {
      const sharp = (await import("sharp")).default;
      const png = await sharp(Buffer.from(svg), { density: 72 * raster })
        .resize(7407 * raster, 2160 * raster, { fit: "fill" })
        .png()
        .toBuffer();
      return attachment(png, "image/png", `${composition.id}${raster === 2 ? "@2x" : ""}.png`, createHash("sha256").update(png).digest("hex"));
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "PNG rendering failed.";
      return NextResponse.json({ error: message, svgAvailable: true }, { status: 501 });
    }
  }

  const drawingId = url.searchParams.get("drawingId") ?? "";
  const sliceId = url.searchParams.get("sliceId")
    ?? (drawingId ? readDrawingRecords(store.drawingFile).find((record) => record.drawingId === drawingId)?.sourceSliceId : "")
    ?? "";
  const opened = sliceId ? openDrawing(sliceId, store) : null;
  if (!opened?.record || !opened.svg) {
    return NextResponse.json({ error: "No saved drawing for that slice." }, { status: 404 });
  }
  const paper = exportScaleOf(url.searchParams.get("scale"));
  const svg = architecturalSvg(opened.svg, researchVisible, paper);
  const inspected = inspectSvg(svg);
  if (!inspected.ok) return NextResponse.json({ error: inspected.reason }, { status: 422 });
  const name = `${opened.record.drawingId}-r${opened.record.revision}-1to${paper}.svg`;
  return attachment(svg, "image/svg+xml; charset=utf-8", name, createHash("sha256").update(svg).digest("hex"));
}
