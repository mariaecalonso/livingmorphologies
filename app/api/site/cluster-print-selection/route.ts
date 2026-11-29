import { printSelectionCatalog } from "@/lib/skill5/cluster-print-selection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  try {
    return Response.json(printSelectionCatalog());
  } catch (error) {
    const message = error instanceof Error ? error.message : "The print selection could not be read.";
    return Response.json({ error: message }, { status: 500 });
  }
}

