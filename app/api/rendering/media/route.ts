import { assertCatalogueWritable, catalogueError, catalogueJson } from "@/lib/render/http";
import { IMAGE_BYTE_LIMIT, VIDEO_BYTE_LIMIT, importMedia, type RenderCategory, type RenderProgram } from "@/lib/render/catalogue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CATEGORIES = new Set(["exterior", "interior", "details"]);
const PROGRAMS = new Set(["lobby", "workspace", "gathering", "circulation"]);

export async function POST(request: Request) {
  try {
    assertCatalogueWritable();
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return catalogueJson({ error: "Choose an image or a video." }, 400);
    if (file.size <= 0) return catalogueJson({ error: "The file is empty." }, 400);
    if (file.size > VIDEO_BYTE_LIMIT) return catalogueJson({ error: "Media must be 45 MB or smaller." }, 413);
    const geometry = form.get("geometry");
    if (geometry instanceof File && geometry.size > IMAGE_BYTE_LIMIT) return catalogueJson({ error: "Images must be 8 MB or smaller." }, 413);
    const program = form.get("program");
    if (typeof program === "string" && program.length > 0 && !PROGRAMS.has(program)) {
      return catalogueJson({ error: "An interior view needs a program: Lobby, Workspace, Gathering, or Circulation." }, 400);
    }
    const category = form.get("category");
    if (typeof category === "string" && category.length > 0 && !CATEGORIES.has(category)) {
      return catalogueJson({ error: "That category is not in the catalogue." }, 400);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const geometryBytes = geometry instanceof File && geometry.size > 0 ? new Uint8Array(await geometry.arrayBuffer()) : null;
    const order = form.get("order");
    const visibility = form.get("showInPresentation");
    const id = form.get("id");
    const saved = await importMedia({
      id: typeof id === "string" && id.length > 0 ? id : null,
      bytes,
      geometry: geometryBytes,
      title: typeof form.get("title") === "string" ? String(form.get("title")) : undefined,
      category: typeof category === "string" && CATEGORIES.has(category) ? category as RenderCategory : undefined,
      program: program === null || program === "" ? undefined : typeof program === "string" && PROGRAMS.has(program) ? program as RenderProgram : undefined,
      description: typeof form.get("description") === "string" ? String(form.get("description")) : undefined,
      groupId: typeof form.get("groupId") === "string" ? String(form.get("groupId")) : undefined,
      showInPresentation: visibility === "false" ? false : visibility === "true" ? true : undefined,
      order: typeof order === "string" && order.length > 0 ? Number(order) : undefined,
    });
    return catalogueJson(saved, saved.created ? 201 : 200);
  } catch (error) {
    return catalogueError(error);
  }
}
