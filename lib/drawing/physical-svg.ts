import { applyLayerVisibility } from "./layers";

/** Paper scales the architectural SVG can be written at. The stored sheet stays in feet at the 1:100 reference. */
export const EXPORT_SCALES = [50, 100, 200, 500] as const;
export type ExportScale = (typeof EXPORT_SCALES)[number];

export const MM_PER_FOOT = 304.8;

export function exportScaleOf(value: unknown): ExportScale {
  const scale = typeof value === "number" ? value : Number(value);
  return (EXPORT_SCALES as readonly number[]).includes(scale) ? scale as ExportScale : 100;
}

export function paperMillimetres(feet: number, scale: number) {
  return feet * (MM_PER_FOOT / scale);
}

function round(value: number) {
  return String(Math.round(value * 1e6) / 1e6);
}

/**
 * Writes one SVG page in paper millimetres.
 * Sheet feet stay in one group. The group scale converts them.
 * Stroke and type attributes are adjusted first, so the millimetre weight does not change with the paper scale.
 * Layer visibility and the hidden computational boundary are left in place.
 */
export function physicalSvg(svg: string, scale: unknown, research: boolean | null) {
  const chosen = exportScaleOf(scale);
  let next = svg.replace(/ vector-effect="non-scaling-stroke"/g, "");
  if (research === false) next = applyLayerVisibility(next, { "architectural-annotation": false });
  const box = next.match(/viewBox="([-\d.eE]+)\s+([-\d.eE]+)\s+([-\d.eE]+)\s+([-\d.eE]+)"/);
  if (!box) return next;
  const minX = Number(box[1]);
  const minY = Number(box[2]);
  const width = Number(box[3]);
  const height = Number(box[4]);
  if (![minX, minY, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return next;
  const baked = Number(next.match(/data-export-scale="([0-9.]+)"/)?.[1] ?? 100) || 100;
  const strokeFactor = chosen / baked;
  const mmPerFoot = MM_PER_FOOT / chosen;
  const scaleAttr = (name: string) => {
    const pattern = new RegExp(`${name}="([0-9.]+)"`, "g");
    next = next.replace(pattern, (_match, value: string) => `${name}="${round(Number(value) * strokeFactor)}"`);
  };
  scaleAttr("stroke-width");
  scaleAttr("font-size");
  scaleAttr("letter-spacing");
  const widthMm = width * mmPerFoot;
  const heightMm = height * mmPerFoot;
  const transform = `translate(${round(-minX * mmPerFoot)} ${round(-minY * mmPerFoot)}) scale(${round(mmPerFoot)})`;
  next = next.replace(/<svg\b([^>]*)>/, (_match, attrs: string) => {
    let opening = attrs
      .replace(/viewBox="[^"]*"/, `viewBox="0 0 ${round(widthMm)} ${round(heightMm)}"`)
      .replace(/width="[^"]*"/, `width="${round(widthMm)}mm"`)
      .replace(/height="[^"]*"/, `height="${round(heightMm)}mm"`)
      .replace(/data-export-scale="[^"]*"/, `data-export-scale="${chosen}"`);
    if (!/width=/.test(opening)) opening += ` width="${round(widthMm)}mm"`;
    if (!/height=/.test(opening)) opening += ` height="${round(heightMm)}mm"`;
    if (!/data-export-scale=/.test(opening)) opening += ` data-export-scale="${chosen}"`;
    return `<svg${opening}><g id="model-feet" data-paper-scale="1:${chosen}" data-mm-per-foot="${round(mmPerFoot)}" transform="${transform}">`;
  });
  return next.replace(/<\/svg>\s*$/, "</g></svg>");
}
