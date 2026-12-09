/**
 * Compiles a deck with the existing slide assembler.
 * A slide is included only when its background and its media are current.
 * Otherwise no PowerPoint file is written.
 */
export async function compilePptx({ slides, outputDir, assemble }) {
  const blocking = (slides ?? []).filter((slide) => slide.backgroundStatus !== "current" || (slide.media ?? []).some((item) => item.status !== "current"));
  if (!slides?.length || blocking.length) {
    return {
      ok: false,
      written: [],
      reason: `${blocking.length || slides?.length || 0} slides are missing or not current. No PowerPoint was written.`,
    };
  }
  const written = [];
  for (const [index, slide] of slides.entries()) {
    const deck = `${outputDir}/slide-${String(index + 1).padStart(2, "0")}.pptx`;
    await assemble({
      deck,
      background: slide.background,
      pictures: slide.pictures ?? [],
      videos: slide.videos ?? [],
    });
    written.push(deck);
  }
  return { ok: true, written, reason: "Each current slide was assembled in workflow order." };
}

/** Backgrounds are the PNG sheets. Media on the same page must also be current. */
export function slidesFromAssets(assets) {
  const pngs = assets.filter((asset) => asset.family === "png");
  return pngs.map((background) => ({
    page: background.page,
    background: background.artifact,
    backgroundStatus: background.status,
    media: assets.filter((asset) => asset.id.startsWith("media:") && asset.page === background.page),
    pictures: [],
    videos: [],
  }));
}
