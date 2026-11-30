import type { DrawingElement, DrawingElementKind } from "./symbols";

/**
 * Provisional plan and section symbols.
 * Sizes are feet about the insertion origin.
 * Furniture is linework. Figures are solid silhouettes.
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
  plan: [
    { closed: true, rings: [circle(0.75)] },
    line([{ x: 0, y: 0 }, { x: 0, y: 0.75 }]),
  ],
  section: [
    { closed: true, rings: [circle(0.32, 5.45)] },
    line([{ x: 0, y: 0 }, { x: 0, y: 5.1 }]),
    line([{ x: -0.55, y: 3.6 }, { x: 0.55, y: 3.6 }]),
    line([{ x: -0.35, y: 0 }, { x: 0, y: 2.6 }, { x: 0.35, y: 0 }]),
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
  plan: [
    { closed: true, rings: [circle(0.55)] },
    line([{ x: -0.7, y: 0.2 }, { x: 0.7, y: 0.2 }]),
  ],
  section: [
    { closed: true, rings: [circle(0.28, 3.9)] },
    line([{ x: 0, y: 1.4 }, { x: 0, y: 3.55 }]),
    line([{ x: 0, y: 1.4 }, { x: 1.3, y: 1.4 }, { x: 1.3, y: 0 }]),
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
  plan: [
    { closed: true, rings: [circle(0.7)] },
    line([{ x: -0.45, y: -0.2 }, { x: 0.55, y: 0.35 }]),
  ],
  section: [
    { closed: true, rings: [circle(0.32, 5.45)] },
    line([{ x: 0, y: 2.4 }, { x: 0, y: 5.1 }]),
    line([{ x: -0.7, y: 3.5 }, { x: 0.65, y: 4 }]),
    line([{ x: -0.45, y: 0 }, { x: 0, y: 2.5 }]),
    line([{ x: 0.5, y: 0 }, { x: 0.1, y: 2.4 }]),
  ],
};

export const DRAWING_ASSETS: readonly DrawingAsset[] = [
  desk, chair, table, lounge, bench, storage, rack, standing, seated, walking,
];

const byId = new Map(DRAWING_ASSETS.map((asset) => [asset.id, asset]));
const byKind = new Map(DRAWING_ASSETS.map((asset) => [asset.kind, asset]));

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

/** Small vector preview for the library button. Not placed on a sheet. */
export function assetPreview(asset: DrawingAsset) {
  const rings = asset.plan.flatMap((view) => view.rings);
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
  const scale = 22 / span;
  const ox = 36 - ((minX + maxX) / 2) * scale;
  const oy = 16 + ((minY + maxY) / 2) * scale;
  const paths = asset.plan.map((view) => {
    const d = view.rings.map((loop) => loop.map((point, index) => {
      const x = ox + point.x * scale;
      const y = oy - point.y * scale;
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
    }).join(" ") + (view.closed ? " Z" : "")).join(" ");
    const fill = asset.graphic === "silhouette" && view.closed ? "#6a6a66" : "none";
    const stroke = fill === "none" ? "#9a9a9a" : "none";
    return `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="1"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 32" width="72" height="32">${paths}</svg>`;
}
