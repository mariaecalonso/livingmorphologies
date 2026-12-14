/**
 * Producer registry.
 * verified: the method passed an isolated check, or a sealed presentation method was accepted.
 * implemented: the runner can call it, and a page-level check is still required.
 * unsupported: no runner is claimed.
 * verification "method" is not an artifact receipt. A missing file stays missing.
 */
export const PRODUCERS = {
  "workflow-pdfs": {
    status: "implemented",
    verification: "method",
    covers: "pdf",
    note: "Existing sheet capture. Execution stages one selected sheet and does not write the finished archive.",
  },
  "workflow-pngs": {
    status: "implemented",
    verification: "method",
    covers: "png",
    note: "Existing 4× sheet capture. Execution stages one selected sheet and does not write the finished archive.",
  },
  "compile-pdf": {
    status: "verified",
    verification: "method",
    covers: "compiled-pdf",
    note: "Copies PDF pages in order and keeps page size, vector operators, image streams, and bookmarks. Isolated fixture passed. The workflow document is written only when every member PDF is current.",
  },
  "compile-pptx": {
    status: "verified",
    verification: "method",
    covers: "compiled-pptx",
    note: "Refusal and slide order were verified against the assembler interface. A current slide is handed to assembleDeck. The workflow deck was not assembled.",
  },
  "embed-gif": {
    status: "verified",
    verification: "method",
    covers: "gif",
    note: "Original GIF bytes, embedded, looping, on the sealed workflow overview slide.",
  },
  "mp4-final-hold": {
    status: "verified",
    verification: "method",
    covers: "mp4",
    note: "Archival MP4, synchronized viewports, and the timed final-frame still.",
  },
  "image-sequence": {
    status: "verified",
    verification: "method",
    covers: "image-sequence",
    note: "Original catalogue images, authored beats, contain framing, and the final-image hold.",
  },
  "physarum-sequence": {
    status: "implemented",
    verification: "method",
    covers: "video",
    note: "Reads the authored Physarum clip list, delays, and film end. It does not encode the full movie.",
  },
  "retrieve-original": {
    status: "verified",
    verification: "method",
    covers: "gif, video",
    note: "Copies one source GIF, MP4, or WebM and checks its hash. Isolated GIF copy passed. A stage description is not a file.",
  },
  "record-canvas": {
    status: "verified",
    verification: "method",
    covers: "canvas-loop, svg",
    note: "Isolated canvas frames changed, and an SVG print kept vector drawing. Workflow pages are not bound to it yet.",
  },
  "record-webgl": {
    status: "verified",
    verification: "method",
    covers: "webgl-sequence",
    note: "Isolated WebGL clear was read back from the drawing buffer. Workflow sequences are not bound to it yet.",
  },
  "record-simulation": {
    status: "verified",
    verification: "method",
    covers: "simulation",
    note: "The same seed repeats the same frame hashes. Website simulations are not bound to it yet.",
  },
  "record-interactive": {
    status: "verified",
    verification: "method",
    covers: "interactive",
    note: "An isolated click sequence reached its held state. Workflow interactions are not bound to it yet.",
  },
  "designers-notes-pdfs": {
    status: "implemented",
    verification: "method",
    covers: "pdf",
    note: "Captures one Designer's Notes sheet. It is not a Workflow chapter and it does not write the finished archive.",
  },
  "designers-notes-pngs": {
    status: "implemented",
    verification: "method",
    covers: "png",
    note: "Captures one Designer's Notes sheet at the same 4× scale as a Workflow PNG.",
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
