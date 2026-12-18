/**
 * How long the sheet exporters wait before the representative still.
 * These are holds, not the duration of the moving graphic.
 */
export const SHEET_HOLD_MS = {
  "Site Analysis": 14000,
  "Site Strategy Lab Simulation": 14000,
  "Zoning Simulation": 10000,
  "Hybrid Process": 8000,
  "Hybrid Simulation": 14000,
  "Hybrid Catalog": 16000,
  "Cluster Placement": 12000,
  "Final enclosure": 10000,
  Interpretation: 16000,
  "Void and Enclosure": 15000,
  "Lab Simulation": 8000,
  Video: 8000,
  "Final View": 10000,
  Process: 12000,
  Iterations: 15000,
  Slicing: 10000,
  Drawings: 22000,
  Rendering: 12000,
};

export function sheetHoldMs(title) {
  if (title === "Workflow") return 2800;
  if (title.startsWith("Final View")) return SHEET_HOLD_MS["Final View"];
  return SHEET_HOLD_MS[title] ?? 1200;
}
