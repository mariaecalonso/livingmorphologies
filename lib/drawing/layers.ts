import type { DrawingSheet } from "./document";

/**
 * Presentation layers. Each one is an SVG group.
 * Visibility is stored with the drawing overlay and does not recut the slice.
 */
export const DRAWING_LAYER_CONTROLS = [
  { id: "subject-poche", label: "Cut mass" },
  { id: "occupied-interior", label: "Occupied interior" },
  { id: "enclosure", label: "Enclosure" },
  { id: "subject-cut", label: "Primary silhouettes" },
  { id: "chains", label: "Open cut lines" },
  { id: "beyond-cut", label: "Beyond-cut geometry" },
  { id: "contours", label: "Morphological contours" },
  { id: "context", label: "Context and landscape" },
  { id: "furniture", label: "Furniture" },
  { id: "entourage", label: "Human figures" },
  { id: "program-labels", label: "Program labels" },
  { id: "dimensions", label: "Dimensions" },
  { id: "annotation", label: "Annotations" },
  { id: "section-references", label: "Section references" },
  { id: "architectural-annotation", label: "Research notes" },
] as const;

export const LAYER_GROUPS = [
  { id: "architecture", label: "Architecture", layers: ["subject-poche", "occupied-interior", "enclosure", "subject-cut", "chains", "beyond-cut"] },
  { id: "representation", label: "Representation", layers: ["contours", "context"] },
  { id: "occupation", label: "Occupation", layers: ["furniture", "entourage"] },
  { id: "documentation", label: "Documentation", layers: ["program-labels", "dimensions", "annotation", "section-references"] },
  { id: "research", label: "Research", layers: ["architectural-annotation"] },
] as const;

export type DrawingLayerId = (typeof DRAWING_LAYER_CONTROLS)[number]["id"];

const GROUP_IDS: DrawingSheet["layers"][number]["id"][] = [
  "beyond-cut",
  "contours",
  "context",
  "subject-poche",
  "subject-cut",
  "chains",
  "annotation",
  "furniture",
  "entourage",
  "program-labels",
  "dimensions",
  "section-references",
  "architectural-annotation",
];

/** Older stored sheets gain the groups added after they were generated. The artifact file is not rewritten. */
export function ensureSheetGroups(svg: string) {
  let next = svg;
  for (const id of GROUP_IDS) {
    if (next.includes(`id="${id}"`)) continue;
    next = next.replace("</svg>", `<g id="${id}" data-layer="${id}"></g></svg>`);
  }
  return next;
}

/** Hidden groups stay in the file so a vector editor can turn them back on. */
export function applyLayerVisibility(svg: string, visibility: Partial<Record<string, boolean>> | undefined) {
  if (!visibility) return svg;
  let next = svg;
  for (const [id, visible] of Object.entries(visibility)) {
    if (visible !== false) continue;
    const pattern = new RegExp(`<g id="${id}"(?![^>]*\\sdisplay=)`);
    next = next.replace(pattern, `<g id="${id}" display="none"`);
  }
  return next;
}
