import type { FaceFrame, FaceId } from "@/lib/skill4/contract";
import type { PlaneSpec, SlicePlaneRecord, Vec3 } from "./types";

const UP: Vec3 = { x: 0, y: 1, z: 0 };

function unit(value: Vec3): Vec3 {
  const length = Math.hypot(value.x, value.y, value.z);
  if (length < 1e-8) throw new Error("A cutting plane needs a direction.");
  return { x: value.x / length, y: value.y / length, z: value.z / length };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

/** FaceId is only the label extractFaceProfile requires. The cut is origin, normal, and u/v, in feet. */
export function cuttingFrame(spec: PlaneSpec, anchor: Vec3): { frame: FaceFrame; plane: SlicePlaneRecord } {
  if (!Number.isFinite(spec.offsetFt) || !Number.isFinite(spec.rotationY)) throw new Error("Plane offset and rotation must be finite.");
  if (spec.type === "horizontal") {
    const origin = { x: anchor.x, y: spec.offsetFt, z: anchor.z };
    const normal = { x: 0, y: 1, z: 0 };
    const frame: FaceFrame = { id: "T" satisfies FaceId, origin, normal, u: { x: 1, y: 0, z: 0 }, v: { x: 0, y: 0, z: 1 }, extent: { u: 1, v: 1 } };
    return { frame, plane: { origin, normal, rotationY: 0, offsetFt: spec.offsetFt } };
  }
  const normal = unit({ x: Math.sin(spec.rotationY), y: 0, z: Math.cos(spec.rotationY) });
  const origin = { x: anchor.x + normal.x * spec.offsetFt, y: anchor.y, z: anchor.z + normal.z * spec.offsetFt };
  const frame: FaceFrame = { id: "N" satisfies FaceId, origin, normal, u: UP, v: unit(cross(normal, UP)), extent: { u: 1, v: 1 } };
  return { frame, plane: { origin, normal, rotationY: spec.rotationY, offsetFt: spec.offsetFt } };
}
