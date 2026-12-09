/** Exhibition layout experiment. Reads derived footprints only. Does not alter meshes or the approved selection. */

export function exhibitionCache<T>(load: () => T): T {
  const holder = globalThis as { __clusterExhibitionLayout?: T };
  if (!holder.__clusterExhibitionLayout) holder.__clusterExhibitionLayout = load();
  return holder.__clusterExhibitionLayout;
}

export const MM_PER_INCH = 25.4;
export const SCALE_MM_PER_UNIT = 2.25;
export const ACRYLIC_THICKNESS = "1.4–1.5 mm";

export const SHEET_SIZES = [
  { id: "8x10", widthIn: 8, heightIn: 10 },
  { id: "12x12", widthIn: 12, heightIn: 12 },
  { id: "12x16", widthIn: 12, heightIn: 16 },
  { id: "16x20", widthIn: 16, heightIn: 20 },
] as const;

export type SheetSizeId = (typeof SHEET_SIZES)[number]["id"];

export const CATEGORY_NAMES: Record<string, string> = {
  "workspace-workspace": "Workspace × Workspace",
  "gathering-gathering": "Gathering × Gathering",
  "lobby-lobby": "Lobby × Lobby",
  "workspace-gathering": "Workspace × Gathering",
  "lobby-gathering": "Lobby × Gathering",
  "workspace-lobby": "Lobby × Workspace",
  mixed: "Lobby × Workspace × Gathering",
};

export type Spacing = {
  edge: number;
  gap: number;
  gutter: number;
  labelGap: number;
  labelH: number;
  labelW: number;
  plateH: number;
  plateGap: number;
  plateMinW: number;
};

export const CLEAR_SPACING: Spacing = {
  edge: 12,
  gap: 10,
  gutter: 18,
  labelGap: 4,
  labelH: 8,
  labelW: 36,
  plateH: 16,
  plateGap: 6,
  plateMinW: 72,
};

export const COMPACT_SPACING: Spacing = {
  edge: 10,
  gap: 8,
  gutter: 10,
  labelGap: 3.5,
  labelH: 8,
  labelW: 34,
  plateH: 14,
  plateGap: 5,
  plateMinW: 68,
};

export const SPACIOUS_SPACING: Spacing = {
  edge: 18,
  gap: 18,
  gutter: 28,
  labelGap: 5,
  labelH: 8,
  labelW: 38,
  plateH: 18,
  plateGap: 8,
  plateMinW: 78,
};

export type Pt = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

export type FootprintCluster = {
  id: string;
  categoryId: string;
  mark: string;
  a07Count: number;
  source: string;
  heightMm: number;
  footprintMm: { width: number; depth: number; areaMm2: number; rings: number[][][] };
};

export type FootprintFile = {
  scaleMmPerUnit: number;
  previousExportMmPerUnit: number;
  clusters: FootprintCluster[];
};

export type PreparedCluster = {
  id: string;
  categoryId: string;
  mark: string;
  name: string;
  suffix: string;
  source: string;
  a07Count: number;
  heightMm: number;
  areaMm2: number;
  planWidth: number;
  planDepth: number;
  ring: Pt[];
};

export type LayoutSheet = {
  id: string;
  sizeId: SheetSizeId;
  widthMm: number;
  heightMm: number;
};

export type ClusterPlacement = {
  clusterId: string;
  sheetId: string;
  x: number;
  y: number;
  rotation: number;
};

export type PlatePlacement = {
  categoryId: string;
  sheetId: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type ExhibitionLayout = {
  id: string;
  title: string;
  summary: string;
  spacing: Spacing;
  sheets: LayoutSheet[];
  placements: ClusterPlacement[];
  plates: PlatePlacement[];
};

export type WarningKind = "collision" | "spacing" | "boundary";

export type LayoutWarning = {
  kind: WarningKind;
  sheetId: string;
  message: string;
  clusterIds: string[];
};

type Box = { id: string; rot: number; w: number; h: number; cx: number; cy: number };

type Block = {
  categoryId: string;
  w: number;
  h: number;
  plate: { x: number; y: number; w: number; h: number };
  places: { id: string; x: number; y: number; rotation: number }[];
};

const ROTATIONS = [0, 90];

export function sheetInches(sizeId: SheetSizeId) {
  return SHEET_SIZES.find((size) => size.id === sizeId) ?? SHEET_SIZES[0];
}

export function sheetMillimeters(widthIn: number, heightIn: number) {
  return { widthMm: widthIn * MM_PER_INCH, heightMm: heightIn * MM_PER_INCH };
}

export function formatInches(widthIn: number, heightIn: number) {
  return `${widthIn} × ${heightIn} in`;
}

export function formatMillimeters(widthMm: number, heightMm: number) {
  return `${Math.round(widthMm)} × ${Math.round(heightMm)} mm`;
}

export function prepareClusters(file: FootprintFile): PreparedCluster[] {
  return file.clusters.map((cluster) => {
    const outer = cluster.footprintMm.rings[0].map(([x, y]) => ({ x, y }));
    const center = polygonCentroid(outer);
    return {
      id: cluster.id,
      categoryId: cluster.categoryId,
      mark: cluster.mark,
      name: CATEGORY_NAMES[cluster.categoryId] ?? cluster.mark,
      suffix: cluster.id.split(":")[1] ?? cluster.id,
      source: cluster.source,
      a07Count: cluster.a07Count,
      heightMm: cluster.heightMm,
      areaMm2: cluster.footprintMm.areaMm2,
      planWidth: cluster.footprintMm.width,
      planDepth: cluster.footprintMm.depth,
      ring: outer.map((point) => ({ x: point.x - center.x, y: point.y - center.y })),
    };
  });
}

export function polygonCentroid(points: Pt[]): Pt {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    const cross = current.x * next.y - next.x * current.y;
    area += cross;
    cx += (current.x + next.x) * cross;
    cy += (current.y + next.y) * cross;
  }
  area *= 0.5;
  if (Math.abs(area) < 1e-6) {
    const average = points.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }), { x: 0, y: 0 });
    return { x: average.x / points.length, y: average.y / points.length };
  }
  return { x: cx / (6 * area), y: cy / (6 * area) };
}

export function rotatePoint(point: Pt, degrees: number): Pt {
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { x: point.x * cos - point.y * sin, y: point.x * sin + point.y * cos };
}

export function worldRing(cluster: PreparedCluster, placement: ClusterPlacement): Pt[] {
  return cluster.ring.map((point) => {
    const turned = rotatePoint(point, placement.rotation);
    return { x: placement.x + turned.x, y: placement.y + turned.y };
  });
}

export function boundsOf(points: Pt[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

export function labelRect(ring: Pt[], spacing: Spacing): Rect {
  const bounds = boundsOf(ring);
  const width = Math.max(spacing.labelW, Math.min(bounds.w + 8, 52));
  return {
    x: bounds.minX + bounds.w / 2 - width / 2,
    y: bounds.maxY + spacing.labelGap,
    w: width,
    h: spacing.labelH,
  };
}

export function rectPoints(rect: Rect): Pt[] {
  return [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h },
    { x: rect.x, y: rect.y + rect.h },
  ];
}

export function pointInRing(point: Pt, ring: Pt[]) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[index];
    const b = ring[previous];
    const hit = a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y + 0) + a.x;
    if (hit) inside = !inside;
  }
  return inside;
}

function segmentsIntersect(a: Pt, b: Pt, c: Pt, d: Pt) {
  const cross = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const ab = cross(a, b, c);
  const cd = cross(a, b, d);
  const ac = cross(c, d, a);
  const bd = cross(c, d, b);
  return ab * cd < 0 && ac * bd < 0;
}

export function ringsOverlap(a: Pt[], b: Pt[]) {
  const boxA = boundsOf(a);
  const boxB = boundsOf(b);
  if (boxA.maxX < boxB.minX || boxB.maxX < boxA.minX || boxA.maxY < boxB.minY || boxB.maxY < boxA.minY) return false;
  for (let i = 0; i < a.length; i += 1) {
    const a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j += 1) {
      if (segmentsIntersect(a[i], a2, b[j], b[(j + 1) % b.length])) return true;
    }
  }
  return pointInRing(a[0], b) || pointInRing(b[0], a);
}

function segmentDistance(a: Pt, b: Pt, c: Pt, d: Pt) {
  const samples = 8;
  let min = Infinity;
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    min = Math.min(min, pointSegmentDistance(p, c, d));
  }
  return min;
}

function pointSegmentDistance(point: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length < 1e-8 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length));
  return Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t));
}

export function ringGap(a: Pt[], b: Pt[]) {
  if (ringsOverlap(a, b)) return 0;
  const boxA = boundsOf(a);
  const boxB = boundsOf(b);
  const dx = Math.max(0, Math.max(boxA.minX - boxB.maxX, boxB.minX - boxA.maxX));
  const dy = Math.max(0, Math.max(boxA.minY - boxB.maxY, boxB.minY - boxA.maxY));
  if (dx > 30 || dy > 30) return Math.hypot(dx, dy);
  let min = Infinity;
  for (let i = 0; i < a.length; i += 1) {
    const a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j += 1) min = Math.min(min, segmentDistance(a[i], a2, b[j], b[(j + 1) % b.length]));
  }
  return min;
}

export function tallClusters(clusters: PreparedCluster[]) {
  return clusters.filter((cluster) => cluster.heightMm > 2.6 * Math.min(cluster.planWidth, cluster.planDepth));
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((tail) => [item, ...tail]),
  );
}

function cartesian(lists: number[][]): number[][] {
  return lists.reduce<number[][]>((acc, list) => acc.flatMap((prev) => list.map((value) => [...prev, value])), [[]]);
}

function orientedBox(cluster: PreparedCluster, rotation: number, spacing: Spacing): Box {
  const ring = cluster.ring.map((point) => rotatePoint(point, rotation));
  const bounds = boundsOf(ring);
  const label = labelRect(ring, spacing);
  const minX = Math.min(bounds.minX, label.x);
  const minY = Math.min(bounds.minY, label.y);
  const maxX = Math.max(bounds.maxX, label.x + label.w);
  const maxY = Math.max(bounds.maxY, label.y + label.h);
  return {
    id: cluster.id,
    rot: rotation,
    w: maxX - minX,
    h: maxY - minY,
    cx: -minX,
    cy: -minY,
  };
}

function shelfPack(boxes: Box[], maxW: number, gap: number) {
  let x = 0;
  let y = 0;
  let rowH = 0;
  let usedW = 0;
  const placed: { box: Box; x: number; y: number }[] = [];
  for (const box of boxes) {
    if (box.w > maxW + 0.2) return null;
    if (x > 0 && x + box.w > maxW + 0.2) {
      y += rowH + gap;
      x = 0;
      rowH = 0;
    }
    placed.push({ box, x, y });
    x += box.w + gap;
    usedW = Math.max(usedW, x - gap);
    rowH = Math.max(rowH, box.h);
  }
  return { w: usedW, h: y + rowH, placed };
}

function bestBlock(clusters: PreparedCluster[], maxW: number, spacing: Spacing): Block | null {
  let best: { score: number; packed: NonNullable<ReturnType<typeof shelfPack>> } | null = null;
  for (const order of permutations(clusters)) {
    for (const combo of cartesian(order.map(() => ROTATIONS))) {
      const boxes = order.map((cluster, index) => orientedBox(cluster, combo[index], spacing));
      const packed = shelfPack(boxes, maxW, spacing.gap);
      if (!packed) continue;
      const score = packed.h * 10000 + packed.w;
      if (!best || score < best.score) best = { score, packed };
    }
  }
  if (!best) return null;
  const contentW = best.packed.w;
  const plateW = Math.max(contentW, spacing.plateMinW);
  const shiftX = (plateW - contentW) / 2;
  const originY = spacing.plateH + spacing.plateGap;
  return {
    categoryId: clusters[0].categoryId,
    w: plateW,
    h: originY + best.packed.h,
    plate: { x: 0, y: 0, w: plateW, h: spacing.plateH },
    places: best.packed.placed.map((item) => ({
      id: item.box.id,
      x: shiftX + item.x + item.box.cx,
      y: originY + item.y + item.box.cy,
      rotation: item.box.rot,
    })),
  };
}

type Oriented = { widthMm: number; heightMm: number; widthIn: number; heightIn: number };

function orientations(sizeId: SheetSizeId): Oriented[] {
  const spec = sheetInches(sizeId);
  const a = sheetMillimeters(spec.widthIn, spec.heightIn);
  const b = sheetMillimeters(spec.heightIn, spec.widthIn);
  if (spec.widthIn === spec.heightIn) return [{ widthMm: a.widthMm, heightMm: a.heightMm, widthIn: spec.widthIn, heightIn: spec.heightIn }];
  return [
    { widthMm: a.widthMm, heightMm: a.heightMm, widthIn: spec.widthIn, heightIn: spec.heightIn },
    { widthMm: b.widthMm, heightMm: b.heightMm, widthIn: spec.heightIn, heightIn: spec.widthIn },
  ];
}

function innerOf(oriented: Oriented, spacing: Spacing) {
  return { w: oriented.widthMm - spacing.edge * 2, h: oriented.heightMm - spacing.edge * 2 };
}

type PlacedBlock = { block: Block; x: number; y: number };

type ShelfRow = { y: number; h: number; x: number };
type OpenSheet = { oriented: Oriented; blocks: PlacedBlock[]; rows: ShelfRow[] };

function blockFor(group: PreparedCluster[], maxW: number, spacing: Spacing, cache: Map<string, Block | null>) {
  const key = `${group.map((cluster) => cluster.id).join("+")}|${Math.round(maxW)}|${spacing.gap}|${spacing.edge}|${spacing.labelGap}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const block = maxW < 12 ? null : bestBlock(group, maxW, spacing);
  cache.set(key, block);
  return block;
}

function candidateWidths(innerW: number, rows: ShelfRow[]) {
  const widths = new Set<number>([Math.floor(innerW)]);
  if (innerW > 180) widths.add(Math.floor(innerW * 0.5));
  for (const row of rows) {
    const remain = Math.floor(innerW - row.x);
    if (remain > 36) widths.add(remain);
  }
  return [...widths];
}

function placeGroup(open: OpenSheet, group: PreparedCluster[], spacing: Spacing, maxPerSheet: number, cache: Map<string, Block | null>) {
  if (open.blocks.length >= maxPerSheet) return false;
  const inner = innerOf(open.oriented, spacing);
  const candidates: { block: Block; x: number; y: number; fresh: boolean; score: number }[] = [];
  for (const width of candidateWidths(inner.w, open.rows)) {
    const block = blockFor(group, width, spacing, cache);
    if (!block || block.w > inner.w + 0.2 || block.h > inner.h + 0.2) continue;
    for (const row of open.rows) {
      if (row.x + block.w <= inner.w + 0.2 && block.h <= row.h + 0.2) {
        candidates.push({ block, x: row.x, y: row.y, fresh: false, score: row.y * 8 + row.x });
      }
    }
    const y = open.rows.length === 0 ? 0 : open.rows[open.rows.length - 1].y + open.rows[open.rows.length - 1].h + spacing.gutter;
    if (y + block.h <= inner.h + 0.2 && block.w <= inner.w + 0.2) {
      candidates.push({ block, x: 0, y, fresh: true, score: 10000 + y });
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  const choice = candidates[0];
  if (!choice) return false;
  open.blocks.push({ block: choice.block, x: choice.x, y: choice.y });
  if (choice.fresh) open.rows.push({ y: choice.y, h: choice.block.h, x: choice.block.w + spacing.gutter });
  else {
    const row = open.rows.find((entry) => Math.abs(entry.y - choice.y) < 0.2);
    if (row) row.x = Math.max(row.x, choice.x + choice.block.w + spacing.gutter);
  }
  return true;
}

function materialize(
  id: string,
  title: string,
  summary: string,
  spacing: Spacing,
  sizeId: SheetSizeId,
  packed: OpenSheet[],
  clusters: PreparedCluster[],
): ExhibitionLayout {
  const sheets: LayoutSheet[] = [];
  const placements: ClusterPlacement[] = [];
  const plates: PlatePlacement[] = [];
  packed.forEach((open, index) => {
    const sheetBlocks = open.blocks;
    const sheetId = `${id}-${index + 1}`;
    const draftPlacements: ClusterPlacement[] = [];
    const draftPlates: PlatePlacement[] = [];
    for (const placed of sheetBlocks) {
      draftPlates.push({
        categoryId: placed.block.categoryId,
        sheetId,
        x: placed.x + placed.block.plate.x,
        y: placed.y + placed.block.plate.y,
        w: placed.block.plate.w,
        h: placed.block.plate.h,
      });
      for (const place of placed.block.places) {
        draftPlacements.push({
          clusterId: place.id,
          sheetId,
          x: placed.x + place.x,
          y: placed.y + place.y,
          rotation: place.rotation,
        });
      }
    }
    const oriented = open.oriented;
    const geometry = contentBounds(draftPlacements, draftPlates, spacing, new Map(clusters.map((cluster) => [cluster.id, cluster])));
    const dx = geometry ? (oriented.widthMm - geometry.w) / 2 - geometry.minX : spacing.edge;
    const dy = geometry ? (oriented.heightMm - geometry.h) / 2 - geometry.minY : spacing.edge;
    sheets.push({ id: sheetId, sizeId, widthMm: oriented.widthMm, heightMm: oriented.heightMm });
    for (const placement of draftPlacements) placements.push({ ...placement, x: placement.x + dx, y: placement.y + dy });
    for (const plate of draftPlates) plates.push({ ...plate, x: plate.x + dx, y: plate.y + dy });
  });
  return { id, title, summary, spacing, sheets, placements, plates };
}

function contentBounds(
  placements: ClusterPlacement[],
  plates: PlatePlacement[],
  spacing: Spacing,
  byId: Map<string, PreparedCluster>,
) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (points: Pt[]) => {
    for (const point of points) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
  };
  for (const plate of plates) include(rectPoints(plate));
  for (const placement of placements) {
    const cluster = byId.get(placement.clusterId);
    if (!cluster) continue;
    const ring = worldRing(cluster, placement);
    include(ring);
    include(rectPoints(labelRect(ring, spacing)));
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, w: maxX - minX, h: maxY - minY };
}

function buildOnSize(
  layoutId: string,
  title: string,
  summary: string,
  groups: PreparedCluster[][],
  sizeId: SheetSizeId,
  spacing: Spacing,
  maxPerSheet: number,
): ExhibitionLayout | null {
  const cache = new Map<string, Block | null>();
  const ranked = groups
    .map((group) => {
      const fits = orientations(sizeId)
        .map((oriented) => {
          const inner = innerOf(oriented, spacing);
          const block = blockFor(group, inner.w, spacing, cache);
          if (!block || block.w > inner.w + 0.2 || block.h > inner.h + 0.2) return null;
          return block.w * block.h;
        })
        .filter((area): area is number => area !== null);
      return { group, area: fits.length ? Math.min(...fits) : null };
    })
    .sort((a, b) => (b.area ?? 0) - (a.area ?? 0));
  if (ranked.some((entry) => entry.area === null)) return null;
  const sheets: OpenSheet[] = [];
  let failed = false;
  ranked.forEach((entry, entryIndex) => {
    if (failed) return;
    let placed = false;
    for (const sheet of sheets) {
      if (placeGroup(sheet, entry.group, spacing, maxPerSheet, cache)) {
        placed = true;
        break;
      }
    }
    if (placed) return;
    let opened: { sheet: OpenSheet; score: number } | null = null;
    for (const oriented of orientations(sizeId)) {
      const inner = innerOf(oriented, spacing);
      const block = blockFor(entry.group, inner.w, spacing, cache);
      if (!block || block.w > inner.w + 0.2 || block.h > inner.h + 0.2) continue;
      const sheet: OpenSheet = {
        oriented,
        blocks: [{ block, x: 0, y: 0 }],
        rows: [{ y: 0, h: block.h, x: block.w + spacing.gutter }],
      };
      let joins = 0;
      for (const later of ranked.slice(entryIndex + 1)) {
        const copy = structuredClone(sheet);
        if (placeGroup(copy, later.group, spacing, maxPerSheet, cache)) joins += 1;
      }
      const score = joins * 1000 + (inner.w * inner.h - block.w * block.h);
      if (!opened || score > opened.score) opened = { sheet, score };
    }
    if (!opened) {
      failed = true;
      return;
    }
    sheets.push(opened.sheet);
  });
  if (failed || sheets.length === 0) return null;
  return materialize(layoutId, title, summary, spacing, sizeId, sheets, groups.flat());
}

function categoriesOf(clusters: PreparedCluster[]) {
  const order: string[] = [];
  const groups = new Map<string, PreparedCluster[]>();
  for (const cluster of clusters) {
    if (!groups.has(cluster.categoryId)) {
      groups.set(cluster.categoryId, []);
      order.push(cluster.categoryId);
    }
    groups.get(cluster.categoryId)?.push(cluster);
  }
  return order.map((id) => groups.get(id) ?? []);
}

function smallestFit(group: PreparedCluster[], spacing: Spacing) {
  for (const size of SHEET_SIZES) {
    const layout = buildOnSize("fit", "", "", [group], size.id, spacing, 1);
    if (layout) return size.id;
  }
  return null;
}

export function buildExhibitionLayouts(clusters: PreparedCluster[]): ExhibitionLayout[] {
  const groups = categoriesOf(clusters);
  const onePerSheet = groups.flatMap((group) => {
    const sizeId = smallestFit(group, CLEAR_SPACING);
    if (!sizeId) return [];
    const layout = buildOnSize(`category-${group[0].categoryId}`, "", "", [group], sizeId, CLEAR_SPACING, 1);
    return layout ? [layout] : [];
  });
  const categoryLayout = mergeLayouts(
    "one-category",
    "One category per sheet",
    "Each of the seven categories keeps its own acrylic sheet, on the smallest stock that fits its three clusters, lettering, and labels.",
    CLEAR_SPACING,
    onePerSheet,
  );

  const sharedSize = SHEET_SIZES.map((size) => size.id).find((sizeId) =>
    groups.every((group) => smallestFit(group, CLEAR_SPACING) && buildOnSize("probe", "", "", [group], sizeId, CLEAR_SPACING, 1)),
  ) ?? "16x20";
  const shared = buildOnSize(
    "shared",
    "Several categories per sheet",
    `Category groups stay intact and share ${formatInches(sheetInches(sharedSize).widthIn, sheetInches(sharedSize).heightIn)} sheets wherever the margin between categories still reads.`,
    groups,
    sharedSize,
    CLEAR_SPACING,
    7,
  );

  const largeGroups = groups.filter((group) => smallestFit(group, CLEAR_SPACING) === "16x20");
  const otherGroups = groups.filter((group) => smallestFit(group, CLEAR_SPACING) !== "16x20");
  const mixedMedium = (["12x12", "12x16", "16x20"] as SheetSizeId[])
    .map((sizeId) => buildOnSize(`mixed-${sizeId}`, "", "", otherGroups, sizeId, CLEAR_SPACING, 4))
    .find((layout) => layout) ?? null;
  const mixedLarge = largeGroups.length
    ? buildOnSize("mixed-large", "", "", largeGroups, "16x20", CLEAR_SPACING, 2)
    : null;
  const mixed = mergeLayouts(
    "mixed",
    "Mixed sheet sizes",
    "Lobby × Lobby keeps a 16 × 20 in sheet. The other categories share the smallest sheet size that can hold more than one group, so the stock is mixed and the small prints are not stranded on the large acrylic.",
    CLEAR_SPACING,
    [mixedLarge, mixedMedium].filter((layout): layout is ExhibitionLayout => Boolean(layout)),
  );

  const minimumPacked = buildOnSize(
    "minimum",
    "Minimum number of sheets",
    "Every category stays whole. Most groups share 16 × 20 in sheets. A leftover group steps down to the smallest sheet that still holds it, so the count stays low without a nearly empty large sheet.",
    groups,
    "16x20",
    COMPACT_SPACING,
    7,
  );
  const minimum = minimumPacked ? tightenSheets(minimumPacked, clusters, COMPACT_SPACING) : null;

  const spaciousParts = groups.flatMap((group) => {
    const fitting = SHEET_SIZES
      .map((size) => ({ size, layout: buildOnSize("space", "", "", [group], size.id, SPACIOUS_SPACING, 1) }))
      .filter((entry): entry is { size: (typeof SHEET_SIZES)[number]; layout: ExhibitionLayout } => Boolean(entry.layout));
    if (fitting.length === 0) return [];
    const smallest = fitting[0];
    const area = clusters.filter((cluster) => cluster.categoryId === group[0].categoryId).reduce((sum, cluster) => sum + cluster.areaMm2, 0);
    const sheetArea = smallest.layout.sheets[0].widthMm * smallest.layout.sheets[0].heightMm;
    const stepped = area / sheetArea > 0.34 && fitting[1] ? fitting[1] : smallest;
    return [stepped.layout];
  });
  const spacious = mergeLayouts(
    "spacious",
    "Spacious exhibition",
    "One category per sheet, with a wider edge, a wider gap, and a larger sheet when the smallest stock would feel crowded. Tall prints keep more acrylic around the base.",
    SPACIOUS_SPACING,
    spaciousParts,
  );

  return [categoryLayout, shared, mixed, minimum, spacious].filter((layout): layout is ExhibitionLayout => {
    if (layout == null) return false;
    return layout.placements.length === clusters.length;
  });
}

function tightenSheets(layout: ExhibitionLayout, clusters: PreparedCluster[], spacing: Spacing) {
  const parts: ExhibitionLayout[] = [];
  for (const sheet of layout.sheets) {
    const ids = new Set(layout.placements.filter((placement) => placement.sheetId === sheet.id).map((placement) => placement.clusterId));
    const groups = categoriesOf(clusters.filter((cluster) => ids.has(cluster.id)));
    let rebuilt: ExhibitionLayout | null = null;
    for (const size of SHEET_SIZES) {
      const next = buildOnSize(`${layout.id}-sheet`, "", "", groups, size.id, spacing, groups.length);
      if (next && next.sheets.length === 1) {
        rebuilt = next;
        break;
      }
    }
    if (rebuilt) parts.push(rebuilt);
  }
  const merged = mergeLayouts(layout.id, layout.title, layout.summary, spacing, parts);
  return merged ?? layout;
}

function mergeLayouts(id: string, title: string, summary: string, spacing: Spacing, parts: ExhibitionLayout[]): ExhibitionLayout | null {
  if (parts.length === 0) return null;
  const sheets: LayoutSheet[] = [];
  const placements: ClusterPlacement[] = [];
  const plates: PlatePlacement[] = [];
  parts.forEach((part, partIndex) => {
    part.sheets.forEach((sheet, sheetIndex) => {
      const nextId = `${id}-${partIndex + 1}-${sheetIndex + 1}`;
      sheets.push({ ...sheet, id: nextId });
      for (const placement of part.placements.filter((item) => item.sheetId === sheet.id)) {
        placements.push({ ...placement, sheetId: nextId });
      }
      for (const plate of part.plates.filter((item) => item.sheetId === sheet.id)) {
        plates.push({ ...plate, sheetId: nextId });
      }
    });
  });
  return { id, title, summary, spacing, sheets, placements, plates };
}

export type SheetStats = {
  sheetId: string;
  sizeId: SheetSizeId;
  widthIn: number;
  heightIn: number;
  widthMm: number;
  heightMm: number;
  footprintArea: number;
  reservedArea: number;
  utilization: number;
};

export function layoutStats(layout: ExhibitionLayout, clusters: PreparedCluster[]) {
  const byId = new Map(clusters.map((cluster) => [cluster.id, cluster]));
  const sheets: SheetStats[] = layout.sheets.map((sheet) => {
    const footprintArea = layout.placements
      .filter((placement) => placement.sheetId === sheet.id)
      .reduce((sum, placement) => sum + (byId.get(placement.clusterId)?.areaMm2 ?? 0), 0);
    const reserved = reservedArea(layout, sheet.id, clusters);
    const sheetArea = sheet.widthMm * sheet.heightMm;
    return {
      sheetId: sheet.id,
      sizeId: sheet.sizeId,
      widthIn: Math.round((sheet.widthMm / MM_PER_INCH) * 10) / 10,
      heightIn: Math.round((sheet.heightMm / MM_PER_INCH) * 10) / 10,
      widthMm: sheet.widthMm,
      heightMm: sheet.heightMm,
      footprintArea,
      reservedArea: reserved,
      utilization: footprintArea / sheetArea,
    };
  });
  const sheetArea = sheets.reduce((sum, sheet) => sum + sheet.widthMm * sheet.heightMm, 0);
  const footprintArea = sheets.reduce((sum, sheet) => sum + sheet.footprintArea, 0);
  return {
    sheets,
    sheetCount: sheets.length,
    sheetArea,
    footprintArea,
    utilization: sheetArea > 0 ? footprintArea / sheetArea : 0,
    counts: countSizes(layout),
  };
}

function reservedArea(layout: ExhibitionLayout, sheetId: string, clusters: PreparedCluster[]) {
  const byId = new Map(clusters.map((cluster) => [cluster.id, cluster]));
  let area = 0;
  for (const plate of layout.plates.filter((plate) => plate.sheetId === sheetId)) area += plate.w * plate.h;
  for (const placement of layout.placements.filter((item) => item.sheetId === sheetId)) {
    const cluster = byId.get(placement.clusterId);
    if (!cluster) continue;
    const ring = worldRing(cluster, placement);
    area += labelRect(ring, layout.spacing).w * labelRect(ring, layout.spacing).h;
  }
  return area;
}

function countSizes(layout: ExhibitionLayout) {
  const counts = new Map<SheetSizeId, number>();
  for (const sheet of layout.sheets) counts.set(sheet.sizeId, (counts.get(sheet.sizeId) ?? 0) + 1);
  return SHEET_SIZES.map((size) => ({ id: size.id, count: counts.get(size.id) ?? 0 }));
}

export function evaluateLayout(layout: ExhibitionLayout, clusters: PreparedCluster[]): LayoutWarning[] {
  const byId = new Map(clusters.map((cluster) => [cluster.id, cluster]));
  const warnings: LayoutWarning[] = [];
  for (const sheet of layout.sheets) {
    const placements = layout.placements.filter((item) => item.sheetId === sheet.id);
    const plates = layout.plates.filter((item) => item.sheetId === sheet.id);
    const bodies = placements.flatMap((placement) => {
      const cluster = byId.get(placement.clusterId);
      if (!cluster) return [];
      const ring = worldRing(cluster, placement);
      return [{ id: placement.clusterId, ring, label: labelRect(ring, layout.spacing) }];
    });
    for (const body of bodies) {
      const outside = [...body.ring, ...rectPoints(body.label)].some((point) => point.x < -0.2 || point.y < -0.2 || point.x > sheet.widthMm + 0.2 || point.y > sheet.heightMm + 0.2);
      const margin = [...body.ring, ...rectPoints(body.label)].some((point) =>
        point.x < layout.spacing.edge - 0.2 || point.y < layout.spacing.edge - 0.2 || point.x > sheet.widthMm - layout.spacing.edge + 0.2 || point.y > sheet.heightMm - layout.spacing.edge + 0.2,
      );
      if (outside) warnings.push({ kind: "boundary", sheetId: sheet.id, clusterIds: [body.id], message: `${labelOf(byId, body.id)} crosses the acrylic edge.` });
      else if (margin) warnings.push({ kind: "boundary", sheetId: sheet.id, clusterIds: [body.id], message: `${labelOf(byId, body.id)} enters the ${layout.spacing.edge} mm edge margin.` });
    }
    for (const plate of plates) {
      const points = rectPoints(plate);
      const outside = points.some((point) => point.x < -0.2 || point.y < -0.2 || point.x > sheet.widthMm + 0.2 || point.y > sheet.heightMm + 0.2);
      const margin = points.some((point) => point.x < layout.spacing.edge - 0.2 || point.y < layout.spacing.edge - 0.2 || point.x > sheet.widthMm - layout.spacing.edge + 0.2 || point.y > sheet.heightMm - layout.spacing.edge + 0.2);
      const name = CATEGORY_NAMES[plate.categoryId] ?? plate.categoryId;
      if (outside) warnings.push({ kind: "boundary", sheetId: sheet.id, clusterIds: [], message: `${name} lettering crosses the acrylic edge.` });
      else if (margin) warnings.push({ kind: "boundary", sheetId: sheet.id, clusterIds: [], message: `${name} lettering enters the edge margin.` });
    }
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const gap = ringGap(bodies[i].ring, bodies[j].ring);
        if (gap <= 0.4) {
          warnings.push({ kind: "collision", sheetId: sheet.id, clusterIds: [bodies[i].id, bodies[j].id], message: `${labelOf(byId, bodies[i].id)} overlaps ${labelOf(byId, bodies[j].id)}.` });
        } else if (gap < layout.spacing.gap - 0.4) {
          warnings.push({ kind: "spacing", sheetId: sheet.id, clusterIds: [bodies[i].id, bodies[j].id], message: `${labelOf(byId, bodies[i].id)} and ${labelOf(byId, bodies[j].id)} are ${gap.toFixed(1)} mm apart. The layout asks for ${layout.spacing.gap} mm.` });
        }
        if (ringsOverlap(bodies[i].ring, rectPoints(bodies[j].label)) || ringsOverlap(bodies[j].ring, rectPoints(bodies[i].label)) || ringsOverlap(rectPoints(bodies[i].label), rectPoints(bodies[j].label))) {
          warnings.push({ kind: "collision", sheetId: sheet.id, clusterIds: [bodies[i].id, bodies[j].id], message: `${labelOf(byId, bodies[i].id)} and ${labelOf(byId, bodies[j].id)} collide with a reserved label.` });
        }
      }
      for (const plate of plates) {
        if (ringsOverlap(bodies[i].ring, rectPoints(plate)) || ringsOverlap(rectPoints(bodies[i].label), rectPoints(plate))) {
          warnings.push({ kind: "collision", sheetId: sheet.id, clusterIds: [bodies[i].id], message: `${labelOf(byId, bodies[i].id)} overlaps ${CATEGORY_NAMES[plate.categoryId] ?? "category"} lettering.` });
        }
      }
    }
  }
  return warnings;
}

function labelOf(byId: Map<string, PreparedCluster>, id: string) {
  const cluster = byId.get(id);
  return cluster ? `${cluster.mark} ${cluster.suffix}` : id;
}

export function uniformSizeStudy(clusters: PreparedCluster[]) {
  const groups = categoriesOf(clusters);
  return SHEET_SIZES.map((size) => {
    const layout = buildOnSize(`uniform-${size.id}`, size.id, "", groups, size.id, CLEAR_SPACING, 7);
    const unfit = groups
      .filter((group) => !buildOnSize("probe", "", "", [group], size.id, CLEAR_SPACING, 1))
      .map((group) => CATEGORY_NAMES[group[0].categoryId] ?? group[0].categoryId);
    const stats = layout ? layoutStats(layout, clusters) : null;
    return {
      sizeId: size.id,
      widthIn: size.widthIn,
      heightIn: size.heightIn,
      sheets: stats?.sheetCount ?? null,
      utilization: stats?.utilization ?? null,
      unfit,
    };
  });
}

export function recommendLayout(layouts: ExhibitionLayout[], clusters: PreparedCluster[]) {
  const scored = layouts.map((layout) => {
    const stats = layoutStats(layout, clusters);
    const warnings = evaluateLayout(layout, clusters);
    const boundary = warnings.filter((warning) => warning.kind === "boundary").length;
    const collision = warnings.filter((warning) => warning.kind === "collision").length;
    return { layout, stats, warnings, boundary, collision };
  });
  const viable = scored.filter((entry) => entry.boundary === 0 && entry.collision === 0 && entry.layout.placements.length === clusters.length);
  const pool = viable.length > 0 ? viable : scored;
  const ranked = [...pool].sort((a, b) => {
    const areaA = a.stats.sheetArea / (MM_PER_INCH * MM_PER_INCH);
    const areaB = b.stats.sheetArea / (MM_PER_INCH * MM_PER_INCH);
    const balanceA = a.stats.sheetCount * 1000 + areaA * 0.35 - a.layout.spacing.gap * 3 - a.layout.spacing.edge;
    const balanceB = b.stats.sheetCount * 1000 + areaB * 0.35 - b.layout.spacing.gap * 3 - b.layout.spacing.edge;
    return balanceA - balanceB;
  });
  const choice = ranked[0];
  const tall = tallClusters(clusters);
  const spacious = scored.find((entry) => entry.layout.id === "spacious");
  const areaIn = Math.round(choice.stats.sheetArea / (MM_PER_INCH * MM_PER_INCH));
  const lines = [
    `${choice.layout.title} is the working proposal. It uses ${choice.stats.sheetCount} sheets, about ${areaIn} square inches of acrylic, at ${Math.round(choice.stats.utilization * 100)}% footprint coverage. Clusters stay ${choice.layout.spacing.gap} mm apart and ${choice.layout.spacing.edge} mm clear of every edge.`,
  ];
  if (spacious && choice.layout.id !== "spacious") {
    const spaciousArea = Math.round(spacious.stats.sheetArea / (MM_PER_INCH * MM_PER_INCH));
    lines.push(`The spacious set uses ${spacious.stats.sheetCount} sheets, about ${spaciousArea} square inches. Choose it if the tall prints need more acrylic around the base. It is calmer and it costs more sheet stock.`);
  }
  if (tall.length > 0) {
    lines.push(`Stability: ${tall.map((cluster) => `${cluster.mark} ${cluster.suffix} is ${cluster.heightMm.toFixed(0)} mm tall on a ${Math.min(cluster.planWidth, cluster.planDepth).toFixed(0)} mm base`).join(". ")}. Those stay inset from the edge in every proposal. Do not slide them into the margin.`);
  }
  lines.push("This is a proposal. The exhibition layout is not final.");
  return { id: choice.layout.id, text: lines.join(" ") };
}
