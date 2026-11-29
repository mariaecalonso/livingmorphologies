/**
 * Presentation compass for Slicing, and later Drawing and Rendering.
 * Stored site feet stay +X east, +Y up, +Z north. Nothing here rewrites a plane.
 *
 * The sheet matches Cluster Integration's west-up plan (see lib/skill5/render-frame.ts):
 * west toward the top of a floor plan, north toward the right. A07 is long on north,
 * so a longitudinal section looks from the east and a transverse section looks from the south.
 * Camera yaw and pitch below are for a display that reflects stored north once, the same
 * way the site render frame does. Source coordinates are not reflected.
 */

export type BuildingView = "plan" | "perspective" | "longitudinal" | "transverse";

export type SectionKind = "longitudinal" | "transverse" | "free";

export type Aim = { yaw: number; pitch: number; overhead: boolean };

const PERSPECTIVE_EAST = 0.86;
const PERSPECTIVE_SOUTH = 0.4;
const PERSPECTIVE_UP = 0.46;

export const PRESENTATION_AIMS: Record<BuildingView, Aim> = {
  plan: { yaw: 0, pitch: Math.PI / 2, overhead: true },
  perspective: {
    yaw: Math.atan2(PERSPECTIVE_EAST, PERSPECTIVE_SOUTH),
    pitch: Math.atan2(PERSPECTIVE_UP, Math.hypot(PERSPECTIVE_EAST, PERSPECTIVE_SOUTH)),
    overhead: false,
  },
  longitudinal: { yaw: Math.PI / 2, pitch: 0.12, overhead: false },
  transverse: { yaw: 0, pitch: 0.12, overhead: false },
};

export function viewCaption(view: BuildingView): string {
  if (view === "plan") return "West up · N →";
  if (view === "perspective") return "Eye southeast · N →";
  if (view === "longitudinal") return "Look west · N →";
  return "Look north · E →";
}

export function sectionKind(normal: { x: number; y: number; z: number }): SectionKind {
  const east = Math.abs(normal.x);
  const north = Math.abs(normal.z);
  if (east >= 0.7 && east > north) return "longitudinal";
  if (north >= 0.7 && north > east) return "transverse";
  return "free";
}

/** Paper +X for a section, in stored feet. Longitudinal keeps north to the right. Transverse keeps east to the right. */
export function sectionRight(normal: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const kind = sectionKind(normal);
  if (kind === "longitudinal") return { x: 0, y: 0, z: 1 };
  if (kind === "transverse") return { x: 1, y: 0, z: 0 };
  const length = Math.hypot(normal.x, normal.z) || 1;
  const towardNorth = normal.x / length >= 0;
  return towardNorth
    ? { x: -normal.z / length, y: 0, z: normal.x / length }
    : { x: normal.z / length, y: 0, z: -normal.x / length };
}

export function drawingCaption(type: "horizontal" | "vertical", normal: { x: number; y: number; z: number } | null): string {
  if (type === "horizontal") return "W ↑ · N →";
  const kind = sectionKind(normal ?? { x: 1, y: 0, z: 0 });
  if (kind === "longitudinal") return "N → · look west";
  if (kind === "transverse") return "E → · look north";
  return "Section";
}

export function paperPoint(
  type: "horizontal" | "vertical",
  point: { x: number; y: number; z: number },
  normal: { x: number; y: number; z: number } | null,
  turn: 0 | 90,
): { x: number; y: number } {
  const right = sectionRight(normal ?? { x: 1, y: 0, z: 0 });
  const paper = type === "horizontal"
    ? { x: point.z, y: -point.x }
    : { x: point.x * right.x + point.z * right.z, y: point.y };
  return turn === 90 ? { x: paper.y, y: -paper.x } : paper;
}
