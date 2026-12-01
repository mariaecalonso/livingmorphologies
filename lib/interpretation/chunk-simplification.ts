/**
 * Provisional form simplifications of the five-room chunk.
 * The file is a comparison. It does not replace the slab or the cumulative model.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const CHUNK_SIMPLIFICATION_CONTRACT = "chunk-form-simplification-v1" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "chunk-simplification.json");

export type ChunkSimplificationPart = {
  occupancyId: string;
  zoneId: string;
  roomId: string;
  positions: string;
  indices: string;
  triangles: number;
};

type Stored = {
  contract?: string;
  status?: string;
  approved?: boolean;
  slab?: string;
  variants?: Record<string, ChunkSimplificationPart[]>;
};

export function readChunkSimplification(level: "moderate" | "strong"): ChunkSimplificationPart[] {
  if (!existsSync(FILE)) return [];
  const body = JSON.parse(readFileSync(FILE, "utf8")) as Stored;
  if (body.contract !== CHUNK_SIMPLIFICATION_CONTRACT || body.status !== "provisional" || body.approved !== false) return [];
  if (body.slab !== "unchanged") return [];
  const parts = body.variants?.[level];
  if (!Array.isArray(parts)) return [];
  return parts.filter((part) => part.occupancyId && part.positions && part.indices);
}
