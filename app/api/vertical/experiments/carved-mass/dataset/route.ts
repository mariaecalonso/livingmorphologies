import { carvedMassDataset } from "@/lib/server-routes/vertical-dataset";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export function GET(request: Request) {
  return carvedMassDataset(request);
}
