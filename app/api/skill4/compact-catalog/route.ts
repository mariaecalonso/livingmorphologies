import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROOT = path.join(process.cwd(), "data", "skill4", "experiments", "compact-catalog");

export function GET(request: Request) {
  const url = new URL(request.url);
  const pairId = url.searchParams.get("pair");
  const id = url.searchParams.get("id");
  if (pairId && id) {
    const file = path.join(ROOT, "meshes", pairId, `${id.replaceAll(":", "__")}.json`);
    if (!existsSync(file)) return Response.json({ error: "not found" }, { status: 404 });
    const body = JSON.parse(readFileSync(file, "utf8")) as {
      mesh?: unknown;
      connections?: { id: string; validatedHybrid: unknown }[];
    };
    if (url.searchParams.get("connectors") === "1") {
      return Response.json({
        id,
        connections: (body.connections ?? []).map((connection) => ({
          id: connection.id,
          validatedHybrid: connection.validatedHybrid,
        })),
      });
    }
    return Response.json(body);
  }
  if (!existsSync(path.join(ROOT, "catalog.json"))) {
    return Response.json({ clusters: [], batch: { running: false, phase: "not generated" } });
  }
  const catalog = JSON.parse(readFileSync(path.join(ROOT, "catalog.json"), "utf8")) as {
    clusters: unknown[];
    seated?: number;
    rejects?: Record<string, number>;
  };
  return Response.json({
    clusters: catalog.clusters,
    batch: { running: false, phase: "" },
    seated: catalog.seated ?? catalog.clusters.length,
  });
}
