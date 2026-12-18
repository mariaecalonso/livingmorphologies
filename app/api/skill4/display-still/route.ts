import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DISPLAY_STILL_VERSION, MORPHOLOGY_STILL_VERSION, PLATE_STILL_VERSION, readDisplayStill, stillFile, type StillFrame } from "@/lib/skill4/display-still";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind");
  const id = url.searchParams.get("id") ?? "";
  const pair = url.searchParams.get("pair") ?? "";
  if ((kind !== "morphology" && kind !== "cluster") || !id || (kind === "cluster" && !pair)) {
    return new Response("missing still", { status: 400 });
  }
  const frame: StillFrame = url.searchParams.get("frame") === "plate" ? "plate" : "thumb";
  const file = stillFile(kind, id, pair, frame);
  if (!existsSync(file) && process.env.VERCEL) {
    const rel = path.relative(path.join(process.cwd(), "data"), file).replaceAll("\\", "/");
    return Response.redirect(new URL(`/${rel}`, request.url), 307);
  }
  const png = existsSync(file) ? readFileSync(file) : readDisplayStill(kind, id, pair, frame);
  if (!png) return new Response("still unavailable", { status: 404 });
  const version = kind === "morphology" ? MORPHOLOGY_STILL_VERSION : frame === "plate" ? PLATE_STILL_VERSION : DISPLAY_STILL_VERSION;
  return new Response(new Uint8Array(png), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=86400",
      ETag: `"still-${version}-${frame}-${kind}-${pair}-${id}"`,
    },
  });
}
