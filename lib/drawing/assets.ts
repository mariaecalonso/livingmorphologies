import { defaultFurnitureParameters, furnitureAssetViews, furniturePreviewSvg, isParametricAsset, type FurnitureFamily, type FurnitureView } from "./furniture-geometry";
import type { DrawingElement, DrawingElementKind } from "./symbols";

/**
 * Provisional plan and section symbols.
 * Sizes are feet about the insertion origin.
 * Furniture and equipment are linework. Figures are filled silhouettes.
 * A placed element stores the asset id. Nothing is drawn until it is placed.
 */
export const ASSET_LIBRARY_STATUS = "provisional" as const;

export type AssetProgram = "work" | "meet" | "lounge" | "support" | "figure";
export type AssetCategory = "furniture" | "equipment" | "figure";

export type AssetLoop = { x: number; y: number }[];

export type AssetView = {
  closed: boolean;
  rings: AssetLoop[];
};

export type DrawingAsset = {
  id: string;
  kind: DrawingElementKind;
  program: AssetProgram;
  category: AssetCategory;
  label: string;
  widthFt: number;
  depthFt: number;
  heightFt: number;
  origin: "center";
  graphic: "line" | "silhouette";
  plan: AssetView[];
  section: AssetView[];
};

function ring(points: AssetLoop): AssetLoop {
  if (points.length < 2) return points;
  const first = points[0];
  const last = points[points.length - 1];
  if (first.x === last.x && first.y === last.y) return points;
  return [...points, first];
}

function rect(width: number, depth: number): AssetLoop {
  const x = width / 2;
  const y = depth / 2;
  return ring([
    { x: -x, y: -y },
    { x, y: -y },
    { x, y },
    { x: -x, y },
  ]);
}

function circle(radius: number, cy = 0, steps = 16): AssetLoop {
  const points: AssetLoop = [];
  for (let index = 0; index < steps; index += 1) {
    const angle = (index / steps) * Math.PI * 2;
    points.push({ x: Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius });
  }
  return ring(points);
}

function line(points: AssetLoop): AssetView {
  return { closed: false, rings: [points] };
}

function filled(points: AssetLoop): AssetView {
  return { closed: true, rings: [ring(points)] };
}

function outline(points: AssetLoop, extra: AssetLoop[] = []): AssetView {
  return { closed: true, rings: [points, ...extra] };
}

const desk: DrawingAsset = {
  id: "furniture.desk",
  kind: "desk",
  program: "work",
  category: "furniture",
  label: "Desk",
  widthFt: 5,
  depthFt: 2.5,
  heightFt: 2.5,
  origin: "center",
  graphic: "line",
  plan: [outline(rect(5, 2.5), [[{ x: -2.2, y: 0 }, { x: 2.2, y: 0 }]])],
  section: [
    line([{ x: -2.5, y: 2.5 }, { x: 2.5, y: 2.5 }]),
    line([{ x: -2.2, y: 0 }, { x: -2.2, y: 2.5 }]),
    line([{ x: 2.2, y: 0 }, { x: 2.2, y: 2.5 }]),
  ],
};

const chair: DrawingAsset = {
  id: "furniture.chair",
  kind: "chair",
  program: "work",
  category: "furniture",
  label: "Chair",
  widthFt: 1.5,
  depthFt: 1.5,
  heightFt: 3.1,
  origin: "center",
  graphic: "line",
  plan: [outline(rect(1.5, 1.5), [[{ x: -0.65, y: 0.75 }, { x: 0.65, y: 0.75 }]])],
  section: [
    line([{ x: -0.75, y: 0 }, { x: -0.75, y: 1.5 }, { x: 0.75, y: 1.5 }, { x: 0.75, y: 0 }]),
    line([{ x: -0.7, y: 1.5 }, { x: -0.7, y: 3.1 }]),
  ],
};

const table: DrawingAsset = {
  id: "furniture.meeting-table",
  kind: "meeting-table",
  program: "meet",
  category: "furniture",
  label: "Meeting table",
  widthFt: 8,
  depthFt: 3.5,
  heightFt: 2.5,
  origin: "center",
  graphic: "line",
  plan: [outline(rect(8, 3.5))],
  section: [
    line([{ x: -4, y: 2.5 }, { x: 4, y: 2.5 }]),
    line([{ x: -3.4, y: 0 }, { x: -3.4, y: 2.5 }]),
    line([{ x: 3.4, y: 0 }, { x: 3.4, y: 2.5 }]),
  ],
};

const lounge: DrawingAsset = {
  id: "furniture.lounge",
  kind: "lounge",
  program: "lounge",
  category: "furniture",
  label: "Lounge",
  widthFt: 6,
  depthFt: 2.5,
  heightFt: 2.5,
  origin: "center",
  graphic: "line",
  plan: [outline(rect(6, 2.5), [[{ x: -2.7, y: 1.25 }, { x: 2.7, y: 1.25 }]])],
  section: [
    line([{ x: -3, y: 1.3 }, { x: 3, y: 1.3 }]),
    line([{ x: -2.6, y: 0 }, { x: -2.6, y: 1.3 }]),
    line([{ x: 2.6, y: 0 }, { x: 2.6, y: 1.3 }]),
    line([{ x: -2.7, y: 1.3 }, { x: -2.7, y: 2.5 }]),
  ],
};

const bench: DrawingAsset = {
  id: "furniture.bench",
  kind: "bench",
  program: "lounge",
  category: "furniture",
  label: "Bench",
  widthFt: 6,
  depthFt: 1.6,
  heightFt: 1.5,
  origin: "center",
  graphic: "line",
  plan: [outline(rect(6, 1.6))],
  section: [
    line([{ x: -3, y: 1.5 }, { x: 3, y: 1.5 }]),
    line([{ x: -2.6, y: 0 }, { x: -2.6, y: 1.5 }]),
    line([{ x: 2.6, y: 0 }, { x: 2.6, y: 1.5 }]),
  ],
};

const storage: DrawingAsset = {
  id: "furniture.storage",
  kind: "storage",
  program: "support",
  category: "furniture",
  label: "Storage",
  widthFt: 3,
  depthFt: 1.5,
  heightFt: 3,
  origin: "center",
  graphic: "line",
  plan: [outline(rect(3, 1.5), [[{ x: -1.5, y: 0 }, { x: 1.5, y: 0 }]])],
  section: [
    outline(rect(3, 3).map((point) => ({ x: point.x, y: point.y + 1.5 }))),
    line([{ x: -1.5, y: 1.5 }, { x: 1.5, y: 1.5 }]),
  ],
};

const rack: DrawingAsset = {
  id: "equipment.rack",
  kind: "equipment",
  program: "support",
  category: "equipment",
  label: "Equipment",
  widthFt: 3,
  depthFt: 2,
  heightFt: 4,
  origin: "center",
  graphic: "line",
  plan: [outline(rect(3, 2), [[{ x: -1, y: -0.6 }, { x: 1, y: -0.6 }, { x: 1, y: 0.6 }, { x: -1, y: 0.6 }, { x: -1, y: -0.6 }]])],
  section: [
    outline(rect(3, 4).map((point) => ({ x: point.x, y: point.y + 2 }))),
    line([{ x: -1.2, y: 1.2 }, { x: 1.2, y: 1.2 }]),
    line([{ x: -1.2, y: 2.4 }, { x: 1.2, y: 2.4 }]),
  ],
};

const standing: DrawingAsset = {
  id: "figure.standing",
  kind: "person",
  program: "figure",
  category: "figure",
  label: "Standing",
  widthFt: 1.5,
  depthFt: 1.5,
  heightFt: 5.77,
  origin: "center",
  graphic: "silhouette",
  plan: [{ closed: true, rings: [circle(0.75)] }],
  section: [
    { closed: true, rings: [circle(0.32, 5.45)] },
    filled([
      { x: -0.22, y: 0 },
      { x: 0.22, y: 0 },
      { x: 0.28, y: 2.7 },
      { x: 0.42, y: 4.15 },
      { x: 0.22, y: 5.05 },
      { x: -0.22, y: 5.05 },
      { x: -0.42, y: 4.15 },
      { x: -0.28, y: 2.7 },
    ]),
  ],
};

const seated: DrawingAsset = {
  id: "figure.seated",
  kind: "person-seated",
  program: "figure",
  category: "figure",
  label: "Seated",
  widthFt: 1.6,
  depthFt: 1.6,
  heightFt: 4.2,
  origin: "center",
  graphic: "silhouette",
  plan: [{ closed: true, rings: [circle(0.55)] }],
  section: [
    { closed: true, rings: [circle(0.28, 3.92)] },
    filled([
      { x: -0.24, y: 1.45 },
      { x: 0.95, y: 1.45 },
      { x: 1.15, y: 0.7 },
      { x: 1.2, y: 0 },
      { x: 0.82, y: 0 },
      { x: 0.78, y: 0.7 },
      { x: 0.18, y: 1.15 },
      { x: 0.16, y: 3.55 },
      { x: -0.2, y: 3.55 },
      { x: -0.24, y: 1.45 },
    ]),
  ],
};

const walking: DrawingAsset = {
  id: "figure.walking",
  kind: "person-walking",
  program: "figure",
  category: "figure",
  label: "Walking",
  widthFt: 1.5,
  depthFt: 1.5,
  heightFt: 5.77,
  origin: "center",
  graphic: "silhouette",
  plan: [{ closed: true, rings: [circle(0.7)] }],
  section: [
    { closed: true, rings: [circle(0.32, 5.45)] },
    filled([
      { x: -0.5, y: 0 },
      { x: -0.16, y: 0 },
      { x: -0.02, y: 2.5 },
      { x: 0.18, y: 2.5 },
      { x: 0.5, y: 0 },
      { x: 0.78, y: 0 },
      { x: 0.32, y: 2.75 },
      { x: 0.36, y: 4.2 },
      { x: 0.2, y: 5.05 },
      { x: -0.2, y: 5.05 },
      { x: -0.36, y: 4.15 },
      { x: -0.12, y: 2.65 },
    ]),
  ],
};

function parametric(id: FurnitureFamily, kind: DrawingElementKind, program: AssetProgram, label: string): DrawingAsset {
  const parameters = defaultFurnitureParameters(id);
  return {
    id,
    kind,
    program,
    category: "furniture",
    label,
    widthFt: parameters.lengthFt,
    depthFt: parameters.depthFt,
    heightFt: parameters.heightFt,
    origin: "center",
    graphic: "line",
    plan: furnitureAssetViews(id, parameters, "plan"),
    section: furnitureAssetViews(id, parameters, "section"),
  };
}

const curvedBench = parametric("furniture.curved-bench", "curved-bench", "lounge", "Curved bench");
const communalTable = parametric("furniture.communal-table", "communal-table", "meet", "Communal table");
const curvedCounter = parametric("furniture.curved-counter", "curved-counter", "work", "Curved counter");
const modularLounge = parametric("furniture.modular-lounge", "modular-lounge", "lounge", "Modular lounge");
const exhibitionIsland = parametric("furniture.exhibition-island", "exhibition-island", "meet", "Exhibition island");
const workstation = parametric("furniture.workstation", "workstation", "work", "Workstation");

export const DRAWING_ASSETS: readonly DrawingAsset[] = [
  desk, chair, table, lounge, bench, storage, rack,
  curvedBench, communalTable, curvedCounter, modularLounge, exhibitionIsland, workstation,
  standing, seated, walking,
];

const byId = new Map(DRAWING_ASSETS.map((asset) => [asset.id, asset]));
const byKind = new Map(DRAWING_ASSETS.map((asset) => [asset.kind, asset]));

export type AssetInventoryItem = {
  id: string;
  category: AssetCategory;
  label: string;
  widthFt: number;
  depthFt: number;
  heightFt: number;
  graphic: DrawingAsset["graphic"];
  plan: "filled" | "line";
  section: "filled" | "line";
  refinement: string;
};

function viewKind(views: AssetView[], graphic: DrawingAsset["graphic"]): "filled" | "line" {
  return graphic === "silhouette" && views.length > 0 && views.every((view) => view.closed) ? "filled" : "line";
}

/** The library as it stands, with the refinement each asset still needs. Dimensions stay in feet. */
export function assetInventory(): AssetInventoryItem[] {
  return DRAWING_ASSETS.map((asset) => ({
    id: asset.id,
    category: asset.category,
    label: asset.label,
    widthFt: asset.widthFt,
    depthFt: asset.depthFt,
    heightFt: asset.heightFt,
    graphic: asset.graphic,
    plan: viewKind(asset.plan, asset.graphic),
    section: viewKind(asset.section, asset.graphic),
    refinement: asset.category === "figure"
      ? "Filled silhouette. The body profile can be refined without changing the stated size."
      : isParametricAsset(asset.id)
        ? "Linework from one solid. Length, depth, height, curvature, and module count stay independent."
        : "Linework. The profile can be refined without changing the stated size.",
  }));
}

export function assetById(id: string) {
  return byId.get(id) ?? null;
}

export function assetForElement(element: Pick<DrawingElement, "kind" | "assetId">) {
  if (element.assetId) return byId.get(element.assetId) ?? byKind.get(element.kind) ?? null;
  return byKind.get(element.kind) ?? null;
}

export function assetsByProgram(program: AssetProgram) {
  return DRAWING_ASSETS.filter((asset) => asset.program === program);
}

/** Library button preview. Plan is the default. Section uses the stored section rings and is not placed on a sheet. */
export function assetPreview(asset: DrawingAsset, view: "plan" | "section" | FurnitureView = "plan") {
  if (isParametricAsset(asset.id)) return furniturePreviewSvg(asset.id, defaultFurnitureParameters(asset.id), view === "plan" || view === "section" ? view : view);
  const views = view === "section" ? asset.section : asset.plan;
  const rings = views.flatMap((item) => item.rings);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const loop of rings) {
    for (const point of loop) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
  }
  if (!Number.isFinite(minX)) return "";
  const span = Math.max(maxX - minX, maxY - minY, 0.1);
  const box = view === "section" ? { width: 48, height: 72, pad: 60 } : { width: 72, height: 32, pad: 22 };
  const scale = box.pad / span;
  const ox = box.width / 2 - ((minX + maxX) / 2) * scale;
  const oy = box.height / 2 + ((minY + maxY) / 2) * scale;
  const paths = views.map((item) => {
    const d = item.rings.map((loop) => loop.map((point, index) => {
      const x = ox + point.x * scale;
      const y = oy - point.y * scale;
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
    }).join(" ") + (item.closed ? " Z" : "")).join(" ");
    const fill = asset.graphic === "silhouette" && item.closed ? "#6a6a66" : "none";
    const stroke = fill === "none" ? "#9a9a9a" : "none";
    const weight = view === "section" ? "1.4" : "1";
    return `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${weight}"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box.width} ${box.height}" width="${box.width}" height="${box.height}">${paths}</svg>`;
}
