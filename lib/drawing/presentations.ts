import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CompositionFrame, DrawingScope, SheetWindow } from "./framing";
import { PRESENTATION_HEIGHT, PRESENTATION_WIDTH } from "./framing";
import type { RepresentationOverride } from "./representation";
import type { DrawingElement } from "./symbols";

/**
 * A saved composition is a snapshot.
 * Later overlay edits and later drawing revisions do not rewrite it.
 * Saving again appends a new snapshot. It does not replace the earlier one.
 */
export const DRAWING_PRESENTATION_CONTRACT = "skill5-drawing-presentation-v1" as const;
export { PRESENTATION_HEIGHT, PRESENTATION_WIDTH };
export const PRESENTATIONS_PATH = path.join(process.cwd(), "data", "skill5", "drawing-presentations.json");

export type CompositionKind = "single" | "narrative" | "comparative";

export type ScaleGroup = {
  id: string;
  name: string;
  scope: DrawingScope;
  pixelsPerFoot: number;
};

export type CompositionItem = {
  drawingId: string;
  sliceId: string;
  revision: number;
  drawingType: "floor-plan" | "section";
  scope: string;
  /** Full sheet window in page feet. Fit reads this, not the live studio view. */
  sourceView: SheetWindow;
  elements: DrawingElement[];
  visibility: Partial<Record<string, boolean>>;
  representation?: RepresentationOverride;
  frame: CompositionFrame;
  caption: string;
};

export type DrawingComposition = {
  id: string;
  name: string;
  kind: CompositionKind;
  items: CompositionItem[];
  /** Presentation pixels per model foot. Comparative items use this same number. */
  pixelsPerFoot: number;
  scaleGroupId: string | null;
  /** Earlier snapshot this one was saved from. That snapshot is not changed. */
  revisedFrom: string | null;
  title: string;
  narrative: string;
  createdAt: string;
  updatedAt: string;
};

export type PresentationSequence = {
  id: string;
  name: string;
  compositionIds: string[];
};

export type PresentationCatalogue = {
  contract: typeof DRAWING_PRESENTATION_CONTRACT;
  scaleGroups: ScaleGroup[];
  compositions: DrawingComposition[];
  sequences: PresentationSequence[];
};

function empty(): PresentationCatalogue {
  return { contract: DRAWING_PRESENTATION_CONTRACT, scaleGroups: [], compositions: [], sequences: [] };
}

function isSize(value: unknown, origin: "min" | "slot") {
  if (!value || typeof value !== "object") return false;
  const box = value as { minX?: unknown; minY?: unknown; x?: unknown; y?: unknown; width?: unknown; height?: unknown };
  const x = origin === "min" ? box.minX : box.x;
  const y = origin === "min" ? box.minY : box.y;
  return [x, y, box.width, box.height].every((item) => typeof item === "number" && Number.isFinite(item)) && Number(box.width) > 0 && Number(box.height) > 0;
}

function isFrame(value: unknown): value is CompositionFrame {
  if (!value || typeof value !== "object") return false;
  const frame = value as CompositionFrame;
  return typeof frame.pixelsPerFoot === "number" && frame.pixelsPerFoot > 0 && isSize(frame.slot, "slot") && isSize(frame.view, "min");
}

function isItem(value: unknown): value is CompositionItem {
  if (!value || typeof value !== "object") return false;
  const item = value as CompositionItem;
  return typeof item.drawingId === "string" && typeof item.sliceId === "string" && typeof item.revision === "number" && Array.isArray(item.elements) && isFrame(item.frame) && isSize(item.sourceView, "min");
}

function isScaleGroup(value: unknown): value is ScaleGroup {
  if (!value || typeof value !== "object") return false;
  const group = value as ScaleGroup;
  return typeof group.id === "string"
    && (group.scope === "whole-building" || group.scope === "selected-chunks" || group.scope === "room-program")
    && typeof group.pixelsPerFoot === "number"
    && group.pixelsPerFoot > 0;
}

export function readPresentations(file = PRESENTATIONS_PATH): PresentationCatalogue {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PresentationCatalogue>;
    if (parsed.contract !== DRAWING_PRESENTATION_CONTRACT) return empty();
    return {
      contract: DRAWING_PRESENTATION_CONTRACT,
      scaleGroups: Array.isArray(parsed.scaleGroups) ? parsed.scaleGroups.filter(isScaleGroup) : [],
      compositions: Array.isArray(parsed.compositions)
        ? parsed.compositions.filter((item): item is DrawingComposition => !!item && typeof item.id === "string" && typeof item.pixelsPerFoot === "number" && Array.isArray(item.items) && item.items.every(isItem))
        : [],
      sequences: Array.isArray(parsed.sequences)
        ? parsed.sequences.filter((item): item is PresentationSequence => !!item && typeof item.id === "string" && Array.isArray(item.compositionIds))
        : [],
    };
  } catch {
    return empty();
  }
}

export function writePresentations(catalogue: PresentationCatalogue, file = PRESENTATIONS_PATH) {
  const stored: PresentationCatalogue = {
    contract: DRAWING_PRESENTATION_CONTRACT,
    scaleGroups: catalogue.scaleGroups,
    compositions: catalogue.compositions,
    sequences: catalogue.sequences,
  };
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  rmSync(file, { force: true });
  renameSync(temporary, file);
  return stored;
}

/** Adds a snapshot. An existing id is left where it is and this copy receives a new id. */
export function appendComposition(composition: DrawingComposition, file = PRESENTATIONS_PATH) {
  const catalogue = readPresentations(file);
  let id = composition.id;
  if (catalogue.compositions.some((item) => item.id === id)) id = `${id}-${catalogue.compositions.length.toString(36)}`;
  return writePresentations({ ...catalogue, compositions: [...catalogue.compositions, { ...composition, id }] }, file);
}

export function upsertScaleGroup(group: ScaleGroup, file = PRESENTATIONS_PATH) {
  const catalogue = readPresentations(file);
  const index = catalogue.scaleGroups.findIndex((item) => item.id === group.id);
  const next = [...catalogue.scaleGroups];
  if (index >= 0) next[index] = group;
  else next.push(group);
  return writePresentations({ ...catalogue, scaleGroups: next }, file);
}

export function upsertSequence(sequence: PresentationSequence, file = PRESENTATIONS_PATH) {
  const catalogue = readPresentations(file);
  const index = catalogue.sequences.findIndex((item) => item.id === sequence.id);
  const next = [...catalogue.sequences];
  if (index >= 0) next[index] = sequence;
  else next.push(sequence);
  return writePresentations({ ...catalogue, sequences: next }, file);
}
