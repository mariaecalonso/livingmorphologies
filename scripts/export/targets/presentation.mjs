/**
 * On-demand PowerPoint assembly.
 * This module is the contract. It does not write a deck or a media archive.
 *
 * A slide is the 1920 × 560 sheet, which is 24:7. The high-resolution PNG is the
 * background. Moving graphics are embedded overlays. Their boxes are measured
 * on the live sheet after the owning component is ready. Coordinates stored in
 * the inventory are an audit and are not placement.
 * One-shot video quality is selected in video-quality.mjs. Archival is the default.
 * A one-shot video can carry a still of its final frame. That still appears when
 * the film ends and remains until the viewer advances the slide.
 * A catalogue sequence stays a set of original pictures. Each picture appears
 * for its authored interval, and the last one remains until the viewer advances.
 */

export const SHEET = { width: 1920, height: 560 };
export const SHEET_RATIO = [24, 7];
export const PNG_SCALE = 4;
export const EMU_PER_INCH = 914400;

/**
 * Slide size in English Metric Units.
 * The width is 13⅓ inches. The height is that width times 7/24, in EMU,
 * so the two sides are not rounded from separate inch measurements.
 */
export function slideEmus() {
  const widthEmu = (EMU_PER_INCH / 3) * 40;
  const heightEmu = (widthEmu / SHEET_RATIO[0]) * SHEET_RATIO[1];
  if (!Number.isInteger(widthEmu) || !Number.isInteger(heightEmu)) {
    throw new Error("Slide size is not an integer EMU pair at 24:7.");
  }
  return { widthEmu, heightEmu };
}

export function slideInches() {
  const { widthEmu, heightEmu } = slideEmus();
  return { widthIn: widthEmu / EMU_PER_INCH, heightIn: heightEmu / EMU_PER_INCH };
}

/** Points for PowerPoint. Height is the width times 7/24, taken from the EMU pair. */
export function slidePoints() {
  const { widthEmu, heightEmu } = slideEmus();
  const pointsPerEmu = 72 / EMU_PER_INCH;
  const widthPt = widthEmu * pointsPerEmu;
  const heightPt = heightEmu * pointsPerEmu;
  if (!Number.isInteger(widthPt) || !Number.isInteger(heightPt)) {
    throw new Error("Slide point size is not an integer 24:7 pair.");
  }
  return { widthPt, heightPt };
}

/**
 * Map a live CSS box onto the slide.
 * The inventory box is accepted only so a caller cannot pass it by accident:
 * it is ignored.
 */
export function placeOverlay(liveBox, inventoryBox) {
  void inventoryBox;
  if (!liveBox || liveBox.w < 1 || liveBox.h < 1) {
    throw new Error("An overlay needs a live box measured after the component is ready.");
  }
  if (liveBox.x < -2 || liveBox.y < -2 || liveBox.x + liveBox.w > SHEET.width + 2 || liveBox.y + liveBox.h > SHEET.height + 2) {
    throw new Error("The live box does not sit on the 1920 × 560 sheet.");
  }
  const { widthEmu, heightEmu } = slideEmus();
  const scaleX = widthEmu / SHEET.width;
  const scaleY = heightEmu / SHEET.height;
  if (scaleX !== scaleY) throw new Error("Slide scales differ. The 24:7 size is not isotropic with the sheet.");
  return {
    x: Math.round(liveBox.x * scaleX),
    y: Math.round(liveBox.y * scaleY),
    cx: Math.round(liveBox.w * scaleX),
    cy: Math.round(liveBox.h * scaleY),
  };
}

/** The same box on the 4× plate, with both edges taken from the sheet fraction. */
export function platePixels(liveBox, scale = PNG_SCALE) {
  return {
    x: Math.round(liveBox.x * scale),
    y: Math.round(liveBox.y * scale),
    w: Math.round(liveBox.w * scale),
    h: Math.round(liveBox.h * scale),
  };
}

/**
 * Match a playback record to a node measured on the current sheet.
 * Source file names and aria labels are the match. Stored coordinates are not.
 */
export function matchLiveBox(item, measuredItems) {
  const file = fileToken(item.source);
  if (file) {
    const hit = measuredItems.find((node) => node.src && node.src.includes(file));
    if (hit) return { x: hit.x, y: hit.y, w: hit.w, h: hit.h, matchedBy: "source" };
  }
  if (item.label) {
    const hit = measuredItems.find((node) => node.label === item.label);
    if (hit) return { x: hit.x, y: hit.y, w: hit.w, h: hit.h, matchedBy: "label" };
  }
  return null;
}

function fileToken(source) {
  if (typeof source !== "string") return "";
  const match = source.match(/([\w.-]+\.(?:gif|mp4|webm|png|webp))/i);
  return match ? match[1] : "";
}

/**
 * Nodes to hide while the clean plate is captured.
 * The archived PNG still shows the representative frame. A slide that also
 * embeds that motion would paint the still underneath the overlay.
 */
export function cleanPlateSelectors(items) {
  return items.map((item) => ({
    id: item.id,
    omit: true,
    reason: "Hide this region on the plate so the embedded media is the only copy of the motion.",
  }));
}

export async function hideAnimatedRegions(page, selectors) {
  return page.evaluate((selectors) => {
    const hidden = [];
    for (const selector of selectors) {
      for (const node of document.querySelectorAll(selector)) {
        hidden.push({ selector, visibility: node.style.visibility });
        node.style.visibility = "hidden";
        node.setAttribute("data-export-omitted", "true");
      }
    }
    return hidden.length;
  }, selectors);
}

export async function restoreAnimatedRegions(page) {
  await page.evaluate(() => {
    for (const node of document.querySelectorAll("[data-export-omitted]")) {
      node.style.visibility = "";
      node.removeAttribute("data-export-omitted");
    }
  });
}

/**
 * One slide, the Workflow overview, two existing GIF films.
 * Confirms live boxes, a clean plate, embedded media, looping, and 24:7.
 * Not a deck, and not a newly recorded simulation.
 */
export const VERIFICATION_SLIDE = {
  pageId: "overview",
  title: "Workflow",
  mediaIds: ["wf-film-research", "wf-film-generative"],
  readySelectors: [
    '#demo-workflow img[src*="physarum-growth"]',
    '#demo-workflow img[src*="void-growth-2"]',
  ],
  omitSelectors: [
    '#demo-workflow img[src*="physarum-growth"]',
    '#demo-workflow img[src*="void-growth-2"]',
  ],
  output: "A scratch directory outside exports/workflow and exports/workflow/png.",
  checks: [
    "The slide width-to-height ratio is 24:7.",
    "Both GIFs are package parts inside the pptx, not links to a path on disk.",
    "Each overlay uses the box measured after the image has a natural size. The inventory box is not read.",
    "The clean plate hides those two images before the screenshot, so the representative frame is not painted under the loop.",
    "Both overlays loop from the start of the slide. Their native frame timing is unchanged.",
    "The finished PDF and PNG archives are not opened for writing.",
  ],
};

export function playbackForSlide(item) {
  return {
    startMs: item.powerpoint?.startMs ?? 0,
    loop: Boolean(item.loop),
    hold: item.powerpoint?.hold ?? (item.loop ? "loop" : "last-frame"),
    durationMs: item.durationMs,
    embed: true,
  };
}
