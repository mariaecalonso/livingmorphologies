import type { LineWeight } from "./document";
import { CLEAN_POCHE } from "./document";

export type RepresentationScope = "whole-building" | "selected-chunks" | "room-program";

export type RepresentationProfile = {
  id: RepresentationScope;
  label: string;
  note: string;
  /** Contour spacing in feet. Existing linework densities: balanced is 4, detailed is 2. */
  contourSpacing: number;
  /** Sections shallower than this stay flat. Floor plans do not use it. */
  depthMinSpanFt: number;
  /** Layers that start hidden. A saved visibility value replaces the matching key. */
  hiddenLayers: readonly string[];
};

/** Scope defaults. A manual visibility or graphic override replaces only the keys it sets. */
export const REPRESENTATION_PROFILES: Record<RepresentationScope, RepresentationProfile> = {
  "whole-building": {
    id: "whole-building",
    label: "Whole Building",
    note: "Morphology, enclosure, and the organization of the whole.",
    contourSpacing: 4,
    depthMinSpanFt: 6,
    hiddenLayers: ["furniture", "entourage", "program-labels", "dimensions", "section-references"],
  },
  "selected-chunks": {
    id: "selected-chunks",
    label: "Selected Chunks",
    note: "Relationships between the selected parts, and their local detail.",
    contourSpacing: 2,
    depthMinSpanFt: 3,
    hiddenLayers: ["entourage"],
  },
  "room-program": {
    id: "room-program",
    label: "Room Program",
    note: "Occupation and the architectural detail of the room.",
    contourSpacing: 4,
    depthMinSpanFt: 2,
    hiddenLayers: ["contours"],
  },
};

export type RepresentationSettings = {
  background: string;
  cutMass: string;
  occupied: string;
  enclosure: string;
  surfaceNear: string;
  surfaceFar: string;
  fontFamily: string;
  typeScale: number;
  typeWeight: number;
  typeTracking: number;
  typeColor: string;
  screenPx: Record<LineWeight, number>;
  exportMm: Record<LineWeight, number>;
  depthMiddle: number;
  depthFar: number;
  /** Scope default, unless a saved representation sets its own span. */
  depthMinSpanFt: number;
  depthLowQuantile: number;
  depthHighQuantile: number;
  contourSpacing: number;
  maxDeviationFt: number;
  maxAreaFraction: number;
};

export type RepresentationOverride = Partial<Omit<RepresentationSettings, "screenPx" | "exportMm">> & {
  screenPx?: Partial<Record<LineWeight, number>>;
  exportMm?: Partial<Record<LineWeight, number>>;
};

const HEX = /^#[0-9a-fA-F]{6}$/;

function clamp(value: number, low: number, high: number) {
  return Math.min(high, Math.max(low, value));
}

export function representationProfile(scope: string | null | undefined): RepresentationProfile {
  if (scope === "whole-building" || scope === "selected-chunks" || scope === "room-program") return REPRESENTATION_PROFILES[scope];
  return REPRESENTATION_PROFILES["room-program"];
}

export function profileLayerDefaults(scope: string | null | undefined): Partial<Record<string, boolean>> {
  const hidden: Partial<Record<string, boolean>> = {};
  for (const id of representationProfile(scope).hiddenLayers) hidden[id] = false;
  return hidden;
}

export function defaultRepresentation(scope?: string | null): RepresentationSettings {
  const profile = representationProfile(scope);
  return {
    background: CLEAN_POCHE.background,
    cutMass: CLEAN_POCHE.cutMass,
    occupied: CLEAN_POCHE.occupied,
    enclosure: CLEAN_POCHE.enclosure,
    surfaceNear: CLEAN_POCHE.surfaceNear,
    surfaceFar: CLEAN_POCHE.surfaceFar,
    fontFamily: CLEAN_POCHE.fontFamily,
    typeScale: 1,
    typeWeight: 400,
    typeTracking: 1,
    typeColor: "",
    screenPx: { ...CLEAN_POCHE.screenPx },
    exportMm: { ...CLEAN_POCHE.exportMm },
    depthMiddle: CLEAN_POCHE.depth.middle,
    depthFar: CLEAN_POCHE.depth.far,
    depthMinSpanFt: profile.depthMinSpanFt,
    depthLowQuantile: CLEAN_POCHE.depth.lowQuantile,
    depthHighQuantile: CLEAN_POCHE.depth.highQuantile,
    contourSpacing: profile.contourSpacing,
    maxDeviationFt: 0.35,
    maxAreaFraction: 0.02,
  };
}

function color(value: unknown, fallback: string) {
  return typeof value === "string" && HEX.test(value) ? value : fallback;
}

function number(value: unknown, fallback: number, low: number, high: number) {
  return typeof value === "number" && Number.isFinite(value) ? clamp(value, low, high) : fallback;
}

/** Merges a saved override onto the preset. Lattice, pinch, and rejection checks are not fields here. */
export function resolveRepresentation(override: RepresentationOverride | null | undefined, scope?: string | null): RepresentationSettings {
  const base = defaultRepresentation(scope);
  if (!override) return base;
  const screenPx = { ...base.screenPx };
  const exportMm = { ...base.exportMm };
  for (const key of Object.keys(base.screenPx) as LineWeight[]) {
    screenPx[key] = number(override.screenPx?.[key], base.screenPx[key], 0, 12);
    exportMm[key] = number(override.exportMm?.[key], base.exportMm[key], 0, 2);
  }
  return {
    background: color(override.background, base.background),
    cutMass: color(override.cutMass, base.cutMass),
    occupied: color(override.occupied, base.occupied),
    enclosure: color(override.enclosure, base.enclosure),
    surfaceNear: color(override.surfaceNear, base.surfaceNear),
    surfaceFar: color(override.surfaceFar, base.surfaceFar),
    fontFamily: base.fontFamily,
    typeScale: number(override.typeScale, base.typeScale, 0.75, 1.5),
    typeWeight: number(override.typeWeight, base.typeWeight, 200, 700),
    typeTracking: number(override.typeTracking, base.typeTracking, 0.5, 2),
    typeColor: color(override.typeColor, ""),
    screenPx,
    exportMm,
    depthMiddle: number(override.depthMiddle, base.depthMiddle, 0.2, 1),
    depthFar: number(override.depthFar, base.depthFar, 0.2, 1),
    depthMinSpanFt: number(override.depthMinSpanFt, base.depthMinSpanFt, 0.5, 40),
    depthLowQuantile: number(override.depthLowQuantile, base.depthLowQuantile, 0.05, 0.4),
    depthHighQuantile: number(override.depthHighQuantile, base.depthHighQuantile, 0.6, 0.95),
    contourSpacing: number(override.contourSpacing, base.contourSpacing, 0, 20),
    maxDeviationFt: number(override.maxDeviationFt, base.maxDeviationFt, 0.05, 2),
    maxAreaFraction: number(override.maxAreaFraction, base.maxAreaFraction, 0.005, 0.08),
  };
}

export function representationOverrideOf(value: unknown): RepresentationOverride | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const settings = resolveRepresentation(value as RepresentationOverride);
  return settings;
}
