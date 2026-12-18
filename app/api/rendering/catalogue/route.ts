import { NextResponse } from "next/server";
import { assertCatalogueWritable, catalogueError, catalogueJson } from "@/lib/render/http";
import {
  associateModelRevision,
  catalogueIsWritable,
  clearModelRevision,
  defaultCataloguePaths,
  readCatalogue,
  reorderCategory,
  updateRender,
  type RenderCategory,
  type RenderPatch,
  type RenderProgram,
} from "@/lib/render/catalogue";
import { resolveDownstreamPipeline } from "@/lib/skill5/downstream-pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CATEGORIES = new Set(["exterior", "interior", "details"]);
const PROGRAMS = new Set(["lobby", "workspace", "gathering", "circulation"]);

export async function GET(request: Request) {
  try {
    if (!catalogueIsWritable()) {
      const redirect = NextResponse.redirect(new URL("/rendering/catalogue.json", request.url), 307);
      redirect.headers.set("Cache-Control", "public, max-age=300, s-maxage=300");
      redirect.headers.set("X-Render-Catalogue-Writable", "false");
      return redirect;
    }
    return catalogueJson(readCatalogue(defaultCataloguePaths().catalogueFile));
  } catch (error) {
    return catalogueError(error);
  }
}

export async function PUT(request: Request) {
  try {
    assertCatalogueWritable();
    const body = await request.json() as Record<string, unknown>;
    const action = body.action;
    const id = typeof body.id === "string" ? body.id : "";
    if (action === "update") {
      if (body.category != null && (typeof body.category !== "string" || !CATEGORIES.has(body.category))) {
        return catalogueJson({ error: "That category is not in the catalogue." }, 400);
      }
      if (body.program != null && (typeof body.program !== "string" || !PROGRAMS.has(body.program))) {
        return catalogueJson({ error: "An interior view needs a program: Lobby, Workspace, Gathering, or Circulation." }, 400);
      }
      const saved = await updateRender(id, patchFrom(body));
      return catalogueJson(saved);
    }
    if (action === "reorder") {
      const category = body.category;
      const ids = Array.isArray(body.ids) ? body.ids.filter((item): item is string => typeof item === "string") : [];
      if (typeof category !== "string" || !CATEGORIES.has(category)) {
        return catalogueJson({ error: "That category is not in the catalogue." }, 400);
      }
      const saved = await reorderCategory(category as RenderCategory, ids);
      return catalogueJson(saved);
    }
    if (action === "associate") {
      const live = resolveDownstreamPipeline().finalEnclosedModel.modelRevisionId;
      const saved = await associateModelRevision(id, live);
      return catalogueJson(saved);
    }
    if (action === "clear-association") {
      const saved = await clearModelRevision(id);
      return catalogueJson(saved);
    }
    return catalogueJson({ error: "That catalogue action is not available." }, 400);
  } catch (error) {
    return catalogueError(error);
  }
}

function patchFrom(body: Record<string, unknown>): RenderPatch {
  const patch: RenderPatch = {};
  if (typeof body.title === "string") patch.title = body.title;
  if (typeof body.category === "string" && CATEGORIES.has(body.category)) patch.category = body.category as RenderCategory;
  if (body.program === null) patch.program = null;
  if (typeof body.program === "string" && PROGRAMS.has(body.program)) patch.program = body.program as RenderProgram;
  if (typeof body.description === "string") patch.description = body.description;
  if (body.groupId === null || typeof body.groupId === "string") patch.groupId = body.groupId as string | null;
  if (typeof body.order === "number") patch.order = body.order;
  if (typeof body.showInPresentation === "boolean") patch.showInPresentation = body.showInPresentation;
  return patch;
}
