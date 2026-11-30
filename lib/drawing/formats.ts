/**
 * What the stored sheet can become.
 * SVG is the file Drawing writes. PDF and DXF are not written.
 */
export function exportFormatAssessment() {
  return {
    svg: {
      status: "exported" as const,
      note: "Generation stores the export SVG, with paper weights in sheet feet. The studio shows those same paths with presentation-pixel strokes. Export reads the stored file and does not draw again.",
    },
    pdf: {
      status: "feasible-not-exported" as const,
      note: "The sheet is already two-dimensional paths, fills, and text in feet. A PDF page can replay those operators. This project has no PDF library, and the Acumin labels would need an embedded font before a PDF could match the sheet. PDF is not an export route.",
    },
    dxf: {
      status: "feasible-not-exported" as const,
      note: "Each open or closed path can become an ASCII DXF polyline on the layer of its drawing role, in feet, with no new library. DXF is not an export route.",
    },
  };
}
