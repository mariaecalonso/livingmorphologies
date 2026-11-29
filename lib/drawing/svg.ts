import { CLEAN_POCHE, type DrawingSheet, type SheetMark, type SheetPath } from "./document";
import type { SheetPoint } from "./sheet";

function num(value: number) {
  if (!Number.isFinite(value)) throw new Error("A sheet coordinate is not finite.");
  return String(Math.round(value * 1e4) / 1e4);
}

function xml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Sheet +Y is up. SVG +Y is down, so the page coordinate flips at export. */
function page(point: SheetPoint) {
  return { x: point.x, y: -point.y };
}

function ringPath(ring: SheetPoint[], close: boolean) {
  const commands = ring.map((point, index) => {
    const drawn = page(point);
    return `${index === 0 ? "M" : "L"}${num(drawn.x)} ${num(drawn.y)}`;
  });
  if (close) commands.push("Z");
  return commands.join("");
}

/** Paper weights in feet, from the Clean Poché preset. */
const PAPER_FT = CLEAN_POCHE.weights;

const OPEN_LAYERS = new Set(["chains", "beyond-cut", "furniture", "entourage", "architectural-annotation"]);

function pathMarkup(path: SheetPath, close: boolean) {
  const data = path.rings.map((loop) => ringPath(loop, close)).join("");
  const fill = path.fill ?? "none";
  const stroke = path.stroke ?? "none";
  const width = path.lineWeight ? PAPER_FT[path.lineWeight] : 0;
  const rule = path.fillRule ? ` fill-rule="${path.fillRule}"` : "";
  return `<path id="${path.id}" d="${data}" fill="${fill}" stroke="${stroke}" stroke-width="${num(width)}" stroke-linejoin="round" stroke-linecap="round"${rule}/>`;
}

function arrowHead(from: SheetPoint, to: SheetPoint) {
  const start = page(from);
  const end = page(to);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  const size = Math.min(8, length * 0.28);
  const baseX = end.x - ux * size;
  const baseY = end.y - uy * size;
  return `${num(end.x)} ${num(end.y)} L${num(baseX + uy * size * 0.45)} ${num(baseY - ux * size * 0.45)} M${num(end.x)} ${num(end.y)} L${num(baseX - uy * size * 0.45)} ${num(baseY + ux * size * 0.45)}`;
}

function markMarkup(mark: SheetMark, font: string) {
  if (mark.kind === "text") {
    const at = page(mark.at);
    return `<text id="${mark.id}" x="${num(at.x)}" y="${num(at.y)}" fill="${mark.color}" font-family="${xml(font)}" font-size="${num(mark.sizeFt)}" letter-spacing="${num(mark.sizeFt * 0.14)}" text-anchor="${mark.anchor}">${xml(mark.text)}</text>`;
  }
  if (mark.kind === "scale") {
    const start = page(mark.at);
    const end = page({ x: mark.at.x + mark.feet, y: mark.at.y });
    const tick = Math.max(mark.feet * 0.04, 1.5);
    const labelAt = page({ x: mark.at.x, y: mark.at.y - tick * 3 });
    return `<path id="${mark.id}" d="M${num(start.x)} ${num(start.y + tick)} L${num(start.x)} ${num(start.y - tick)} M${num(start.x)} ${num(start.y)} L${num(end.x)} ${num(end.y)} M${num(end.x)} ${num(end.y + tick)} L${num(end.x)} ${num(end.y - tick)}" fill="none" stroke="${mark.color}" stroke-width="${num(PAPER_FT.scale)}" stroke-linecap="round"/><text x="${num(labelAt.x)}" y="${num(labelAt.y)}" fill="${mark.color}" font-family="${xml(font)}" font-size="${num(tick * 2.2)}" letter-spacing="${num(tick * 0.2)}" text-anchor="start">${xml(mark.label)}</text>`;
  }
  const tip = page(mark.to);
  const size = Math.hypot(mark.to.x - mark.from.x, mark.to.y - mark.from.y);
  const label = page({ x: mark.to.x + (mark.to.x >= mark.from.x ? size * 0.12 : 0), y: mark.to.y + (mark.to.y > mark.from.y ? size * 0.08 : 0) });
  return `<path id="${mark.id}" d="M${num(page(mark.from).x)} ${num(page(mark.from).y)} L${arrowHead(mark.from, mark.to)}" fill="none" stroke="${mark.color}" stroke-width="${num(PAPER_FT.arrow)}" stroke-linecap="round"/><text x="${num(label.x)}" y="${num(label.y)}" fill="${mark.color}" font-family="${xml(font)}" font-size="${num(size * 0.28)}" text-anchor="start">${xml(mark.label)}</text>`;
}

function extents(sheet: DrawingSheet) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const include = (point: SheetPoint) => {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  };
  const framed = new Set(["subject-poche", "subject-cut", "annotation"]);
  const subject = sheet.layers.some((layer) => layer.id === "subject-poche" && layer.paths.length);
  for (const layer of sheet.layers) {
    if (subject && !framed.has(layer.id)) continue;
    for (const path of layer.paths) for (const ring of path.rings) for (const point of ring) include(point);
    for (const mark of layer.marks) {
      if (mark.kind === "text") include(mark.at);
      if (mark.kind === "scale") {
        include(mark.at);
        include({ x: mark.at.x + mark.feet, y: mark.at.y });
      }
      if (mark.kind === "arrow") {
        include(mark.from);
        include(mark.to);
      }
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, width: 1, height: 1 };
  const span = Math.max(maxX - minX, maxY - minY, 1);
  const pad = Math.max(6, Math.min(16, span * 0.04));
  const x = minX - pad;
  const y = -(maxY + pad);
  const width = maxX - minX + pad * 2;
  const height = maxY - minY + pad * 2 + pad;
  return { minX: x, minY: y, width, height };
}

export function renderSheetSvg(sheet: DrawingSheet) {
  const box = extents(sheet);
  const layers = sheet.layers.map((layer) => {
    const paths = layer.paths.map((path) => pathMarkup(path, Boolean(path.fill) || !OPEN_LAYERS.has(layer.id))).join("");
    const marks = layer.marks.map((mark) => markMarkup(mark, sheet.fontFamily)).join("");
    const status = layer.status ? ` data-status="${layer.status}"` : "";
    const consumes = layer.consumes ? ` data-consumes="${layer.consumes}"` : "";
    return `<g id="${layer.id}" data-layer="${layer.id}"${status}${consumes}>${paths}${marks}</g>`;
  }).join("");
  const title = xml(`${sheet.name} · ${sheet.label}`);
  const drawingId = sheet.source.drawingId ? ` data-drawing-id="${xml(sheet.source.drawingId)}" data-drawing-revision="${sheet.source.revision ?? ""}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(box.minX)} ${num(box.minY)} ${num(box.width)} ${num(box.height)}" width="100%" height="100%" role="img" aria-label="${title}" data-drawing-contract="${sheet.contract}" data-drawing-status="${sheet.status}" data-style="clean-poche" data-source-slice="${xml(sheet.source.sliceId)}" data-source-kind="${sheet.source.sourceKind}" data-source-revision="${xml(sheet.source.sourceRevision)}"${drawingId}>
<title>${title}</title>
<desc>${xml(sheet.caption)}. The evaluated cut is unchanged. Beyond-cut lines are a separate layer.</desc>
<rect x="${num(box.minX)}" y="${num(box.minY)}" width="${num(box.width)}" height="${num(box.height)}" fill="${sheet.background}"/>
${layers}
</svg>`;
}

/** Markup for one editable overlay layer. The drawing revision file is left unchanged. */
export function overlayGroupMarkup(id: "furniture" | "entourage" | "architectural-annotation", paths: SheetPath[], marks: SheetMark[]) {
  const body = paths.map((path) => pathMarkup(path, Boolean(path.fill))).join("") + marks.map((mark) => markMarkup(mark, CLEAN_POCHE.fontFamily)).join("");
  return `<g id="${id}" data-layer="${id}" data-status="editable" data-consumes="drawing-overlay">${body}</g>`;
}

/** Confirms the stored sheet is one SVG document and reports the layers it drew. */
export function inspectSvg(svg: string) {
  const stack: string[] = [];
  const layers: string[] = [];
  let paths = 0;
  const tags = svg.matchAll(/<\/?([A-Za-z]+)([^>]*)\/?>/g);
  for (const tag of tags) {
    const name = tag[1].toLowerCase();
    const closing = tag[0].startsWith("</");
    const empty = tag[0].endsWith("/>");
    if (name === "path" && !closing) paths += 1;
    if (!closing && name === "g") {
      const id = /id="([^"]+)"/.exec(tag[2]);
      if (id) layers.push(id[1]);
    }
    if (closing) {
      const open = stack.pop();
      if (open !== name) return { ok: false as const, reason: `A ${name} tag closes ${open ?? "nothing"}.`, paths, layers, drawingId: null, revision: null };
      continue;
    }
    if (!empty) stack.push(name);
  }
  if (stack.length) return { ok: false as const, reason: "The SVG leaves a tag open.", paths, layers, drawingId: null, revision: null };
  if (!svg.startsWith("<svg") || !svg.endsWith("</svg>")) return { ok: false as const, reason: "The file is not a single SVG document.", paths, layers, drawingId: null, revision: null };
  const drawingId = /data-drawing-id="([^"]*)"/.exec(svg)?.[1] ?? null;
  const revision = /data-drawing-revision="([^"]*)"/.exec(svg)?.[1] ?? null;
  const required = ["beyond-cut", "context", "subject-poche", "subject-cut", "chains", "annotation"];
  if (!required.every((id) => layers.includes(id))) return { ok: false as const, reason: "A sheet layer is missing.", paths, layers, drawingId, revision };
  return { ok: true as const, reason: "", paths, layers, drawingId, revision };
}
