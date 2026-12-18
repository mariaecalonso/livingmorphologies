import { CLEAN_POCHE, exportStrokeFeet, type DrawingSheet, type LineWeight, type SheetMark, type SheetPath } from "./document";
import type { RepresentationSettings } from "./representation";
import type { SheetPoint } from "./sheet";

function num(value: number) {
  if (!Number.isFinite(value)) throw new Error("A sheet coordinate is not finite.");
  return String(Math.round(value * 1e4) / 1e4);
}

/** Stored sheets quoted the font family with a raw quote. Readers repair it; the file stays as written. */
export function repairStoredFont(svg: string) {
  return svg.replaceAll("font-family=\"\"acumin-variable\", Helvetica, Arial, sans-serif\"", "font-family=\"&quot;acumin-variable&quot;, Helvetica, Arial, sans-serif\"");
}

function xml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;");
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

const OPEN_LAYERS = new Set(["chains", "beyond-cut", "contours", "dimensions", "architectural-annotation"]);

function strokeAttrs(weight: LineWeight | null, opacity?: number) {
  if (!weight) return ` stroke-width="0"`;
  const fade = typeof opacity === "number" && opacity < 0.999 ? ` stroke-opacity="${num(opacity)}"` : "";
  return ` data-line-weight="${weight}" stroke-width="${num(exportStrokeFeet(weight))}"${fade}`;
}

function dashAttr(path: SheetPath) {
  const dash = (path as SheetPath & { dash?: unknown }).dash;
  if (!Array.isArray(dash) || !dash.length || dash.some((item) => typeof item !== "number" || !Number.isFinite(item) || item < 0)) return "";
  return ` stroke-dasharray="${dash.map((item) => num(item)).join(" ")}"`;
}

function pathMarkup(path: SheetPath, close: boolean) {
  const shut = !path.open && (close || Boolean(path.fill));
  const data = path.rings.map((loop) => ringPath(loop, shut)).join("");
  const fill = path.fill ?? "none";
  const stroke = path.stroke ?? "none";
  const rule = path.fillRule ? ` fill-rule="${path.fillRule}"` : "";
  const element = path.elementId ? ` data-element="${xml(path.elementId)}"` : "";
  const paint = path.paint ? ` data-paint="${path.paint}"` : "";
  return `<path id="${path.id}"${element}${paint} d="${data}" fill="${fill}" stroke="${stroke}"${dashAttr(path)}${strokeAttrs(path.lineWeight, path.opacity)} stroke-linejoin="round" stroke-linecap="round"${rule}/>`;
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

function elementAttr(mark: SheetMark) {
  return mark.elementId ? ` data-element="${xml(mark.elementId)}"` : "";
}

function markMarkup(mark: SheetMark, font: string) {
  if (mark.kind === "text") {
    const at = page(mark.at);
    return `<text id="${mark.id}"${elementAttr(mark)} x="${num(at.x)}" y="${num(at.y)}" fill="${mark.color}" font-family="${xml(font)}" font-weight="400" font-size="${num(mark.sizeFt)}" letter-spacing="${num(mark.sizeFt * 0.14)}" text-anchor="${mark.anchor}">${xml(mark.text)}</text>`;
  }
  if (mark.kind === "scale") {
    const start = page(mark.at);
    const end = page({ x: mark.at.x + mark.feet, y: mark.at.y });
    const tick = Math.max(mark.feet * 0.04, 1.5);
    const labelAt = page({ x: mark.at.x, y: mark.at.y - tick * 3 });
    const labelScale = mark.labelScale ?? 1;
    return `<path id="${mark.id}"${elementAttr(mark)} d="M${num(start.x)} ${num(start.y + tick)} L${num(start.x)} ${num(start.y - tick)} M${num(start.x)} ${num(start.y)} L${num(end.x)} ${num(end.y)} M${num(end.x)} ${num(end.y + tick)} L${num(end.x)} ${num(end.y - tick)}" fill="none" stroke="${mark.color}"${strokeAttrs("scale")} stroke-linecap="round"/><text${elementAttr(mark)} x="${num(labelAt.x)}" y="${num(labelAt.y)}" fill="${mark.color}" font-family="${xml(font)}" font-weight="400" font-size="${num(tick * 2.2 * labelScale)}" letter-spacing="${num(tick * 0.2 * labelScale)}" text-anchor="start">${xml(mark.label)}</text>`;
  }
  const tip = page(mark.to);
  const size = Math.hypot(mark.to.x - mark.from.x, mark.to.y - mark.from.y);
  const label = page({ x: mark.to.x + (mark.to.x >= mark.from.x ? size * 0.12 : 0), y: mark.to.y + (mark.to.y > mark.from.y ? size * 0.08 : 0) });
  return `<path id="${mark.id}"${elementAttr(mark)} d="M${num(page(mark.from).x)} ${num(page(mark.from).y)} L${arrowHead(mark.from, mark.to)}" fill="none" stroke="${mark.color}"${strokeAttrs("arrow")} stroke-linecap="round"/><text${elementAttr(mark)} x="${num(label.x)}" y="${num(label.y)}" fill="${mark.color}" font-family="${xml(font)}" font-weight="400" font-size="${num(size * 0.28)}" text-anchor="start">${xml(mark.label)}</text>`;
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
  const overlayFrame = new Set(["furniture", "entourage", "program-labels", "dimensions", "section-references", "architectural-annotation"]);
  const subject = sheet.layers.some((layer) => layer.id === "subject-poche" && layer.paths.length);
  for (const layer of sheet.layers) {
    if (subject && !framed.has(layer.id)) {
      if (!overlayFrame.has(layer.id) || (!layer.paths.length && !layer.marks.length)) continue;
    }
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
  const depth = sheet.depth
    ? ` data-depth-samples="${sheet.depth.samples}" data-depth-low="${num(sheet.depth.lowFt)}" data-depth-high="${num(sheet.depth.highFt)}" data-depth-span="${num(sheet.depth.spanFt)}" data-depth-flat="${sheet.depth.flat ? "true" : "false"}"${sheet.depth.nearFt == null ? "" : ` data-depth-near="${num(sheet.depth.nearFt)}" data-depth-far="${num(sheet.depth.farFt ?? 0)}"`}`
    : "";
  const refinement = ` data-refine-rings="${sheet.refinement.rings}" data-refine-refined="${sheet.refinement.refined}" data-refine-kept="${sheet.refinement.kept}" data-refine-max-ft="${num(sheet.refinement.maxDeviationFt)}" data-refine-mean-ft="${num(sheet.refinement.meanDeviationFt)}" data-refine-area-delta="${num(sheet.refinement.areaDeltaFt2)}" data-refine-area-ratio="${num(sheet.refinement.areaDeltaRatio)}" data-refine-perimeter-delta="${num(sheet.refinement.perimeterDeltaFt)}" data-refine-reasons="${xml(Object.entries(sheet.refinement.reasons).map(([name, count]) => `${name}:${count}`).join(","))}"`;
  const authoritative = `<g id="computational-boundary" data-role="authoritative" display="none">${sheet.authoritative.map((path) => pathMarkup(path, true)).join("")}</g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(box.minX)} ${num(box.minY)} ${num(box.width)} ${num(box.height)}" width="100%" height="100%" role="img" aria-label="${title}" data-drawing-contract="${sheet.contract}" data-drawing-status="${sheet.status}" data-style="clean-poche" data-representation="export" data-export-scale="${CLEAN_POCHE.exportScale}" data-source-slice="${xml(sheet.source.sliceId)}" data-source-kind="${sheet.source.sourceKind}" data-source-revision="${xml(sheet.source.sourceRevision)}"${drawingId}${depth}${refinement}>
<title>${title}</title>
<desc>${xml(sheet.caption)}. The evaluated cut is stored unchanged in computational-boundary. The visible cut is the drawing-level presentation boundary.</desc>
<rect x="${num(box.minX)}" y="${num(box.minY)}" width="${num(box.width)}" height="${num(box.height)}" fill="${sheet.background}"/>
${layers}
${authoritative}
</svg>`;
}

/**
 * Screen strokes for the 7407 × 2160 presentation canvas.
 * Widths stay in presentation pixels and do not scale with the viewBox.
 * Stored export geometry and its millimetre weights are left unchanged.
 */
export function presentOnScreen(svg: string, screenPx: Partial<Record<LineWeight, number>> = CLEAN_POCHE.screenPx) {
  const shown = svg.replace(/data-line-weight="([a-z-]+)" stroke-width="[^"]+"/g, (match, weight: string) => {
    const pixels = screenPx[weight as LineWeight];
    if (typeof pixels !== "number") return match;
    return `data-line-weight="${weight}" stroke-width="${pixels}" vector-effect="non-scaling-stroke"`;
  });
  return shown.replace('data-representation="export"', 'data-representation="screen"');
}

const PAINT_FILL = { "cut-mass": "cutMass", occupied: "occupied", "surface-near": "surfaceNear", "surface-far": "surfaceFar" } as const;
const PAINT_STROKE = { enclosure: "enclosure" } as const;

/** Recolors a stored sheet. Rings, coordinates, and the hidden computational boundary stay where they are. */
export function applyRepresentation(svg: string, settings: RepresentationSettings) {
  let next = svg.replace(/(<rect\b[^>]*?)\sfill="[^"]*"/, `$1 fill="${settings.background}"`);
  for (const [paint, key] of Object.entries(PAINT_FILL) as [keyof typeof PAINT_FILL, keyof RepresentationSettings][]) {
    next = next.replace(new RegExp(`(<path\\b(?=[^>]*data-paint="${paint}")(?=[^>]*\\bfill=")[^>]*?)fill="[^"]*"`, "g"), `$1fill="${settings[key]}"`);
  }
  for (const [paint, key] of Object.entries(PAINT_STROKE) as [keyof typeof PAINT_STROKE, keyof RepresentationSettings][]) {
    next = next.replace(new RegExp(`(<path\\b(?=[^>]*data-paint="${paint}")(?=[^>]*\\bstroke=")[^>]*?)stroke="[^"]*"`, "g"), `$1stroke="${settings[key]}"`);
  }
  next = next.replace(/data-line-weight="([a-z-]+)" stroke-width="[^"]+"/g, (match, weight: string) => {
    const mm = settings.exportMm[weight as LineWeight];
    if (typeof mm !== "number") return match;
    const feet = (mm * CLEAN_POCHE.exportScale) / 304.8;
    return `data-line-weight="${weight}" stroke-width="${String(Math.round(feet * 1e4) / 1e4)}"`;
  });
  if (settings.typeScale !== 1) {
    next = next.replace(/font-size="([0-9.]+)"/g, (_match, size: string) => `font-size="${String(Math.round(Number(size) * settings.typeScale * 1e4) / 1e4)}"`);
  }
  next = next.replace(/<text\b([^>]*)>/g, (tag) => {
    let attrs = /font-weight="[^"]*"/.test(tag) ? tag.replace(/font-weight="[^"]*"/, `font-weight="${settings.typeWeight}"`) : tag.replace("<text", `<text font-weight="${settings.typeWeight}"`);
    if (settings.typeTracking !== 1) {
      attrs = attrs.replace(/letter-spacing="([0-9.]+)"/, (_match, spacing: string) => `letter-spacing="${String(Math.round(Number(spacing) * settings.typeTracking * 1e4) / 1e4)}"`);
    }
    if (settings.typeColor) attrs = attrs.replace(/fill="[^"]*"/, `fill="${settings.typeColor}"`);
    return attrs;
  });
  return next;
}

/** Markup for one editable overlay layer. The drawing revision file is left unchanged. */
export function overlayGroupMarkup(id: string, paths: SheetPath[], marks: SheetMark[]) {
  const close = !OPEN_LAYERS.has(id);
  const body = paths.map((path) => pathMarkup(path, close || Boolean(path.fill))).join("") + marks.map((mark) => markMarkup(mark, CLEAN_POCHE.fontFamily)).join("");
  return `<g id="${id}" data-layer="${id}" data-status="editable" data-consumes="drawing-overlay">${body}</g>`;
}

/** Inserts placed notes into the sheet annotation group without removing its title, scale, or compass. */
export function appendLayerMarks(svg: string, id: string, marks: SheetMark[]) {
  if (!marks.length) return svg;
  const inner = marks.map((mark) => markMarkup(mark, CLEAN_POCHE.fontFamily)).join("");
  const pattern = new RegExp(`(<g id="${id}"[^>]*>)([\\s\\S]*?)(</g>)`);
  if (!pattern.test(svg)) return svg.replace("</svg>", `<g id="${id}" data-layer="${id}">${inner}</g></svg>`);
  return svg.replace(pattern, `$1$2${inner}$3`);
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
