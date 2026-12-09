/**
 * Live sheet geometry. Coordinates are CSS pixels of #demo-workflow, origin top-left.
 * Call this after the component that owns the graphic has mounted.
 */

export async function measureSheet(page) {
  return page.evaluate(() => {
    const root = document.querySelector("#demo-workflow");
    if (!root) return { sheet: { w: 0, h: 0 }, items: [] };
    const base = root.getBoundingClientRect();
    const seen = new Set();
    const items = [];
    const consider = (node) => {
      if (!(node instanceof Element) || seen.has(node)) return;
      const rect = node.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 12) return;
      if (node.closest("#demo-workflow header")) return;
      seen.add(node);
      const style = getComputedStyle(node);
      const src = node instanceof HTMLImageElement || node instanceof HTMLVideoElement
        ? (node.currentSrc || node.getAttribute("src") || "")
        : "";
      items.push({
        tag: node.tagName.toLowerCase(),
        className: String(node.getAttribute("class") || "").slice(0, 100),
        label: node.getAttribute("aria-label") || "",
        src: src.slice(0, 240),
        x: Math.round(rect.left - base.left),
        y: Math.round(rect.top - base.top),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
        animation: style.animationName === "none" ? "" : style.animationName,
      });
    };
    for (const node of root.querySelectorAll("canvas, video, img")) consider(node);
    for (const node of root.querySelectorAll("svg")) {
      if (node.getAttribute("aria-hidden") === "true") continue;
      const rect = node.getBoundingClientRect();
      if (rect.width < 36 || rect.height < 36) continue;
      consider(node);
    }
    for (const node of root.querySelectorAll("*")) {
      const name = getComputedStyle(node).animationName;
      if (name && name !== "none") consider(node);
    }
    return { sheet: { w: Math.round(base.width), h: Math.round(base.height) }, items };
  });
}

/** Wait until every selector matches a node with a real box, then measure. */
export async function measureWhenReady(page, selectors, { timeout = 20000 } = {}) {
  if (selectors.length) {
    await page.waitForFunction((needed) => needed.every((selector) => {
      const node = document.querySelector(selector);
      if (!node) return false;
      const rect = node.getBoundingClientRect();
      return rect.width >= 12 && rect.height >= 12;
    }), { timeout }, selectors);
  }
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));
  return measureSheet(page);
}
