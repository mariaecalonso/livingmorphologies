import type { EvaluatedSheet } from "@/lib/slicing/evaluated-slice";
import type { Vec3 } from "@/lib/slicing/types";

export type SheetPoint = { x: number; y: number };

function dot(vector: Vec3, x: number, y: number, z: number) {
  return vector.x * x + vector.y * y + vector.z * z;
}

/** Places a received site point on the sheet. The plane origin is only the sheet zero. */
export function projectToSheet(point: Vec3, origin: Vec3, sheet: Pick<EvaluatedSheet, "right" | "up">): SheetPoint {
  const x = point.x - origin.x;
  const y = point.y - origin.y;
  const z = point.z - origin.z;
  return { x: dot(sheet.right, x, y, z), y: dot(sheet.up, x, y, z) };
}
