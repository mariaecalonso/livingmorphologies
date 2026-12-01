import { NextResponse } from "next/server";
import { CatalogueError, catalogueIsWritable, type CataloguePaths } from "@/lib/render/catalogue";

export function catalogueJson(body: unknown, status = 200, writable = true) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Render-Catalogue-Writable": writable ? "true" : "false",
    },
  });
}

export function catalogueError(error: unknown) {
  if (error instanceof CatalogueError) return catalogueJson({ error: error.message }, error.status, error.status !== 403);
  return catalogueJson({ error: "The render catalogue could not be saved." }, 500, true);
}

export function assertCatalogueWritable(paths?: CataloguePaths) {
  if (!catalogueIsWritable(paths)) {
    throw new CatalogueError("This server cannot store render media. Import on a writable machine, then commit public/rendering.", 403);
  }
}
