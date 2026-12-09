/**
 * Producer registry.
 * verified: an isolated check passed, or a sealed presentation check already passed.
 * implemented: the runner can call it, and a page-level check is still required.
 * unsupported: no runner is claimed.
 */
export const PRODUCERS = {
  "workflow-pdfs": {
    status: "implemented",
    covers: "pdf",
    note: "Existing sheet capture. Execution stages one selected sheet and does not write the finished archive.",
  },
  "workflow-pngs": {
    status: "implemented",
    covers: "png",
    note: "Existing 4× sheet capture. Execution stages one selected sheet and does not write the finished archive.",
  },
  "compile-pdf": {
    status: "verified",
    covers: "compiled-pdf",
    note: "Copies PDF pages in order and keeps page size, vector operators, image streams, and bookmarks. Isolated fixture passed. The workflow document is written only when every member PDF is current.",
  },
  "compile-pptx": {
    status: "verified",
    covers: "compiled-pptx",
    note: "Refusal and slide order were verified against the assembler interface. A current slide is handed to assembleDeck. The workflow deck was not assembled.",
  },
  "embed-gif": {
    status: "verified",
    covers: "gif",
    note: "Original GIF bytes, embedded, looping, on the sealed workflow overview slide.",
  },
  "mp4-final-hold": {
    status: "verified",
    covers: "mp4",
    note: "Archival MP4, synchronized viewports, and the timed final-frame still.",
  },
  "image-sequence": {
    status: "verified",
    covers: "image-sequence",
    note: "Original catalogue images, authored beats, contain framing, and the final-image hold.",
  },
  "physarum-sequence": {
    status: "implemented",
    covers: "video",
    note: "Reads the authored Physarum clip list, delays, and film end. It does not encode the full movie.",
  },
  "retrieve-original": {
    status: "verified",
    covers: "gif, video",
    note: "Copies one source GIF, MP4, or WebM and checks its hash. Isolated GIF copy passed. A stage description is not a file.",
  },
  "record-canvas": {
    status: "verified",
    covers: "canvas-loop, svg",
    note: "Isolated canvas frames changed, and an SVG print kept vector drawing. Workflow pages are not bound to it yet.",
  },
  "record-webgl": {
    status: "verified",
    covers: "webgl-sequence",
    note: "Isolated WebGL clear was read back from the drawing buffer. Workflow sequences are not bound to it yet.",
  },
  "record-simulation": {
    status: "verified",
    covers: "simulation",
    note: "The same seed repeats the same frame hashes. Website simulations are not bound to it yet.",
  },
  "record-interactive": {
    status: "verified",
    covers: "interactive",
    note: "An isolated click sequence reached its held state. Workflow interactions are not bound to it yet.",
  },
};

export function producerCatalogue() {
  return Object.entries(PRODUCERS).map(([id, value]) => ({ id, ...value }));
}

export function producerForKind(kind) {
  if (kind === "gif" || kind === "video") return "retrieve-original";
  if (kind === "canvas-loop" || kind === "svg") return "record-canvas";
  if (kind === "webgl-sequence") return "record-webgl";
  if (kind === "simulation") return "record-simulation";
  if (kind === "interactive") return "record-interactive";
  if (kind === "slideshow") return "image-sequence";
  return null;
}
