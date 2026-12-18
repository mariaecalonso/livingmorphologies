import { existsSync } from "node:fs";
import { NextResponse } from "next/server";
import { assertCatalogueWritable, catalogueError, catalogueJson } from "@/lib/render/http";
import {
  catalogueIsWritable,
  defaultCataloguePaths,
  deleteRender,
  readCatalogue,
  resolveMediaFile,
  staticMediaUrl,
} from "@/lib/render/catalogue";
import { mediaFileResponse } from "@/lib/render/media-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const paths = defaultCataloguePaths();
    const catalogue = readCatalogue(paths.catalogueFile);
    const record = catalogue.renders.find((item) => item.id === id);
    if (!record) return catalogueJson({ error: "That render is not in the catalogue." }, 404);
    const geometry = new URL(request.url).searchParams.get("part") === "geometry";
    const stored = geometry ? record.geometryImage : record.media;
    if (!stored) return catalogueJson({ error: "That render has no geometry still." }, 404);
    if (!catalogueIsWritable()) {
      const redirect = NextResponse.redirect(new URL(staticMediaUrl(stored.file, record.updatedAt), request.url), 307);
      redirect.headers.set("Cache-Control", "public, max-age=86400, s-maxage=86400");
      redirect.headers.set("X-Render-Catalogue-Writable", "false");
      return redirect;
    }
    const filePath = resolveMediaFile(paths.mediaDir, stored.file);
    if (!existsSync(filePath)) return catalogueJson({ error: "That media file is missing." }, 404);
    return mediaFileResponse(filePath, stored.mime, request.headers.get("range"));
  } catch (error) {
    return catalogueError(error);
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertCatalogueWritable();
    const { id } = await context.params;
    return catalogueJson(await deleteRender(id));
  } catch (error) {
    return catalogueError(error);
  }
}
