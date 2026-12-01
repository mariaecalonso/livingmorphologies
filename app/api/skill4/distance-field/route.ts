import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROOT = path.join(process.cwd(), "data", "skill4", "experiments", "distance-field");

export function GET(request: Request) {
  const role = new URL(request.url).searchParams.get("role") ?? "";
  if (!["small", "medium", "large", "compact", "cross"].includes(role)) {
    const report = path.join(ROOT, "report.json");
    if (!existsSync(report)) return Response.json({ ready: false });
    return Response.json(JSON.parse(readFileSync(report, "utf8")));
  }
  const file = path.join(ROOT, `${role}-0.5.json`);
  if (!existsSync(file)) return Response.json({ error: "not generated" }, { status: 404 });
  return Response.json(JSON.parse(readFileSync(file, "utf8")));
}
